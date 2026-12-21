/**
 * Known people: editing a person, and the two alert levels, through the gateway.
 *
 * Four things have to hold here, and three of them fail silently:
 *
 *   1. only someone with AI rights can CHANGE a person. A viewer who can see
 *      the people list must not be able to put a name on the blacklist, and
 *      must not be able to smuggle a watch level in while adding somebody;
 *   2. the face service's refusals survive the hop with their meaning intact.
 *      A rename refusal (409 / 429) means "every other field DID save" -- a
 *      page that flattened it into "save failed" would be lying about what is
 *      on disk, and the operator would redo an edit that already happened;
 *   3. a Watchlist hit arrives as a WARNING called "Watchlist match", and a
 *      Blacklist hit stays critical. Before this, every face alert was
 *      critical and every one of them said the same word, so an operator could
 *      not tell from the alert whether to keep an eye out or to act;
 *   4. an alert with no level at all is still critical. Those are the alerts
 *      raised before levels existed, and every one of them was a blacklist
 *      hit. Reading them as warnings would soften the whole history at once.
 *
 * And one thing that must NOT hold: the reason a person is on a list never
 * reaches a push notification, an email or a printed report.
 */

jest.mock('../src/models', () => ({
  AIEvent: {}, Camera: { findAll: jest.fn() }, CameraGroup: {}, RestrictedZone: {},
}));
jest.mock('../src/services/entitlements.service', () => ({
  assertAiLicence: jest.fn(),
  assertFeature: jest.fn(),
  getAiEntitledUserIds: jest.fn(),
}));
jest.mock('../src/config/redis', () => ({ getClient: () => null }));

const mockGet = jest.fn();
const mockPatch = jest.fn();
const mockDelete = jest.fn();
jest.mock('axios', () => ({
  get: (...a) => mockGet(...a),
  patch: (...a) => mockPatch(...a),
  delete: (...a) => mockDelete(...a),
  post: jest.fn(),
  create: () => ({ get: jest.fn(), post: jest.fn() }),
}));

const jwt = require('jsonwebtoken');
const config = require('../src/config/env');
const { aiTenantId } = require('../src/utils/aiTenant');
const { ROLES } = require('../src/utils/constants');
const ctrl = require('../src/controllers/ai.controller');
const { updatePerson: updateSchema } = require('../src/validations/ai.validation');
const alertEngine = require('../src/services/alertEngine');
const V = require('../src/services/reportPdf/vocabulary');

const SECRET = 'ai-shared-secret-that-is-at-least-32-chars!!';
const PERSON = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

let savedSecret;
beforeEach(() => {
  jest.clearAllMocks();
  savedSecret = config.aiJwt.secret;
  config.aiJwt.secret = SECRET;
});
afterEach(() => { config.aiJwt.secret = savedSecret; });

/** Run a proxy handler; resolves with what it sent back, or the error it threw. */
function call(handler, req = {}) {
  const full = { params: {}, query: {}, body: {}, user: { id: 'owner-1' }, ...req };
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      headers: {},
      status(c) { this.statusCode = c; return this; },
      set(k, v) { this.headers[String(k).toLowerCase()] = v; return this; },
      json(body) { resolve({ res, body }); return this; },
      send(body) { resolve({ res, body }); return this; },
    };
    Promise.resolve(handler(full, res, (err) => resolve({ res, err }))).catch(reject);
  });
}

/** The tenant smart-cam-ai would read off a forwarded Authorization header. */
function tenantOf(headers) {
  expect(headers.Authorization).toMatch(/^Bearer /);
  return jwt.verify(headers.Authorization.slice(7), SECRET, {
    algorithms: ['HS256'], audience: config.aiJwt.audience, issuer: config.aiJwt.issuer,
  }).tid;
}

/** An axios error shaped like a response from upstream. */
const upstream = (status, data) => Object.assign(new Error(`status ${status}`), {
  response: { status, data },
});

// ───────────────────────── the edit reaches the AI ─────────────────────────

describe('editing a person reaches the right organisation', () => {
  test('the edit is forwarded with that organisation’s token', async () => {
    mockPatch.mockResolvedValue({ data: { id: PERSON, role: 'security' } });

    const { body } = await call(ctrl.updatePerson, {
      params: { personId: PERSON },
      body: { role: 'security' },
      user: { id: 'owner-1' },
    });

    const [url, payload, opts] = mockPatch.mock.calls[0];
    expect(url).toContain(`/persons/${PERSON}`);
    expect(payload).toEqual({ role: 'security' });
    expect(tenantOf(opts.headers)).toBe(aiTenantId({ id: 'owner-1' }));
    expect(body).toEqual({ id: PERSON, role: 'security' });
  });

  test('two organisations never get each other’s tenant', async () => {
    mockPatch.mockResolvedValue({ data: {} });
    await call(ctrl.updatePerson, { params: { personId: PERSON }, body: { role: 'staff' }, user: { id: 'owner-1' } });
    await call(ctrl.updatePerson, { params: { personId: PERSON }, body: { role: 'staff' }, user: { id: 'owner-2' } });

    const a = tenantOf(mockPatch.mock.calls[0][2].headers);
    const b = tenantOf(mockPatch.mock.calls[1][2].headers);
    expect(a).not.toBe(b);
  });

  test('a sub-user edits inside the parent organisation', async () => {
    mockPatch.mockResolvedValue({ data: {} });
    await call(ctrl.updatePerson, {
      params: { personId: PERSON },
      body: { role: 'staff' },
      user: { id: 'sub-9', parentUserId: 'owner-1' },
    });
    expect(tenantOf(mockPatch.mock.calls[0][2].headers)).toBe(aiTenantId({ id: 'owner-1' }));
  });

  test('a person id with a slash in it cannot escape the path', async () => {
    mockPatch.mockResolvedValue({ data: {} });
    await call(ctrl.updatePerson, { params: { personId: '../tenants' }, body: { role: 'staff' } });
    expect(mockPatch.mock.calls[0][0]).not.toMatch(/\/tenants$/);
    expect(mockPatch.mock.calls[0][0]).toContain('%2F');
  });
});

// ───────────────────── the refusals keep their meaning ─────────────────────

describe('the face service’s refusals survive the hop', () => {
  test.each([
    [404, 'person not found'],
    [422, 'a reason is required when putting someone on the watchlist or blacklist'],
  ])('%i passes through with its sentence', async (status, detail) => {
    mockPatch.mockRejectedValue(upstream(status, { detail }));
    const { err } = await call(ctrl.updatePerson, { params: { personId: PERSON }, body: { role: 'staff' } });
    expect(err.statusCode).toBe(status);
    expect(err.message).toBe(detail);
  });

  test('a rename refusal keeps its sentence out of an object detail', async () => {
    // The face service sends an object here, not a string, because it also has
    // to say which fields DID save. The sentence inside it is the part an
    // operator reads, and must not be replaced with our own generic wording.
    mockPatch.mockRejectedValue(upstream(409, {
      detail: {
        detail: 'renaming is not available yet: attendance still identifies people by name',
        saved: ['role'],
        not_saved: ['full_name'],
      },
    }));
    const { err } = await call(ctrl.updatePerson, {
      params: { personId: PERSON },
      body: { full_name: 'Ravi Kumaar', role: 'security' },
    });
    expect(err.statusCode).toBe(409);
    expect(err.message).toContain('renaming is not available yet');
  });

  test('a rename refusal carries a code the page can branch on', async () => {
    // 409 and 429 here mean "everything except the name saved", which is not
    // what a 409 usually means. The page has to tell them apart from any other
    // conflict without matching on English prose a copy edit would break.
    mockPatch.mockRejectedValue(upstream(409, { detail: { detail: 'not yet' } }));
    const a = await call(ctrl.updatePerson, { params: { personId: PERSON }, body: { full_name: 'X' } });
    expect(a.err.code).toBe('PERSON_RENAME_DISABLED');

    mockPatch.mockRejectedValue(upstream(429, { detail: { detail: 'next at 2026-12-19T06:00:00+00:00' } }));
    const b = await call(ctrl.updatePerson, { params: { personId: PERSON }, body: { full_name: 'X' } });
    expect(b.err.code).toBe('PERSON_RENAME_TOO_SOON');
    expect(b.err.message).toContain('2026-12-19');
  });

  test('an outage is a 502 and never a refusal', async () => {
    for (const status of [500, 503]) {
      mockPatch.mockRejectedValue(upstream(status, {}));
      const { err } = await call(ctrl.updatePerson, { params: { personId: PERSON }, body: { role: 'staff' } });
      expect(err.statusCode).toBe(502);
    }
    mockPatch.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }));
    const { err } = await call(ctrl.updatePerson, { params: { personId: PERSON }, body: { role: 'staff' } });
    expect(err.statusCode).toBe(502);
  });

  test('a 403 never becomes a 502', async () => {
    // The page shows a different sentence for "no access" than for "service
    // down"; flattening one into the other tells an operator to wait out an
    // outage that is not happening.
    mockPatch.mockRejectedValue(upstream(403, { detail: 'forbidden' }));
    const { err } = await call(ctrl.updatePerson, { params: { personId: PERSON }, body: { role: 'staff' } });
    expect(err.statusCode).toBe(403);
  });
});

// ───────────────────────────── the photo ───────────────────────────────────

describe('the photo', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex');

  test('it is relayed with its type and a private cache header', async () => {
    mockGet.mockResolvedValue({ data: png, headers: { 'content-type': 'image/png' } });
    const { res, body } = await call(ctrl.getPersonPhoto, { params: { personId: PERSON } });
    expect(mockGet.mock.calls[0][0]).toContain(`/persons/${PERSON}/photo`);
    expect(tenantOf(mockGet.mock.calls[0][1].headers)).toBe(aiTenantId({ id: 'owner-1' }));
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toContain('private');
    expect(Buffer.from(body)).toEqual(png);
  });

  test('an unexpected type is not relayed as something a browser renders', async () => {
    mockGet.mockResolvedValue({
      data: Buffer.from('<svg onload=alert(1)>'),
      headers: { 'content-type': 'image/svg+xml' },
    });
    const { res } = await call(ctrl.getPersonPhoto, { params: { personId: PERSON } });
    expect(res.headers['content-type']).toBe('application/octet-stream');
  });

  test('another organisation’s photo is a 404, not an image', async () => {
    mockGet.mockRejectedValue(upstream(404, { detail: 'person not found' }));
    const { err } = await call(ctrl.getPersonPhoto, { params: { personId: PERSON } });
    expect(err.statusCode).toBe(404);
  });

  test('a service outage is not reported as "no photo"', async () => {
    // Both would show an empty avatar, but only one of them is worth retrying,
    // and only one of them should page anybody.
    mockGet.mockRejectedValue(upstream(500, {}));
    const { err } = await call(ctrl.getPersonPhoto, { params: { personId: PERSON } });
    expect(err.statusCode).toBe(502);
  });
});

// ───────────────────────── delete by id, not by name ───────────────────────

describe('deleting one person by id', () => {
  test('it reaches the AI with the organisation’s token', async () => {
    mockDelete.mockResolvedValue({ status: 204 });
    const { body } = await call(ctrl.deletePersonById, { params: { personId: PERSON } });
    expect(mockDelete.mock.calls[0][0]).toContain(`/persons/${PERSON}`);
    expect(tenantOf(mockDelete.mock.calls[0][1].headers)).toBe(aiTenantId({ id: 'owner-1' }));
    expect(body).toEqual({ success: true, personId: PERSON });
  });

  test('a failed delete is reported, not swallowed', async () => {
    // The page used to drop the person from the list whatever happened, while
    // the cameras went on recognising them.
    mockDelete.mockRejectedValue(upstream(500, {}));
    const { err } = await call(ctrl.deletePersonById, { params: { personId: PERSON } });
    expect(err.statusCode).toBe(502);
  });
});

// ──────────────────── who may flag someone while adding ────────────────────

describe('a watch level cannot be set by someone without AI rights', () => {
  const uploadHandler = ctrl.uploadFace[ctrl.uploadFace.length - 1];
  const file = { buffer: Buffer.from('x'), originalname: 'a.jpg', mimetype: 'image/jpeg', size: 1 };

  test.each([[ROLES.OPERATOR], [ROLES.VIEWER]])('a %s sending a level gets 403', async (role) => {
    const { err } = await call(uploadHandler, {
      body: { name: 'Ravi', watch_level: 'blacklist', watch_note: 'why' },
      file,
      user: { id: 'u1', role },
    });
    expect(err.statusCode).toBe(403);
    // Refused, not silently dropped: a form that appears to accept a level and
    // does not set one leaves a person looking flagged who is not.
    expect(err.message).toMatch(/permission/i);
  });

  test.each([[ROLES.ADMIN], [ROLES.MANAGER], [ROLES.USER]])('a %s may set one', async (role) => {
    const axios = require('axios');
    axios.post = jest.fn().mockResolvedValue({ data: { ok: true } });
    const { err } = await call(uploadHandler, {
      body: { name: 'Ravi', watch_level: 'watchlist', watch_note: 'why' },
      file,
      user: { id: 'u1', role, email: 'a@b.c' },
    });
    expect(err?.statusCode).not.toBe(403);
  });

  test('a viewer may still enrol somebody with no level', async () => {
    // Adding a face is not flagging one. Blocking this would stop ordinary
    // enrolment for the people who do most of it.
    const axios = require('axios');
    axios.post = jest.fn().mockResolvedValue({ data: { ok: true } });
    const { err } = await call(uploadHandler, {
      body: { name: 'Ravi', role: 'staff' },
      file,
      user: { id: 'u1', role: ROLES.VIEWER, email: 'a@b.c' },
    });
    expect(err?.statusCode).not.toBe(403);
  });

  test('"none" is not a level and is not refused', async () => {
    const axios = require('axios');
    axios.post = jest.fn().mockResolvedValue({ data: { ok: true } });
    const { err } = await call(uploadHandler, {
      body: { name: 'Ravi', watch_level: 'none' },
      file,
      user: { id: 'u1', role: ROLES.VIEWER, email: 'a@b.c' },
    });
    expect(err?.statusCode).not.toBe(403);
  });
});

// ───────────────────────── what the body may contain ───────────────────────

describe('the edit body', () => {
  test('an empty body is refused rather than audited as an edit', async () => {
    const { error } = updateSchema.validate({});
    expect(error).toBeTruthy();
    expect(error.message).toMatch(/at least one field/i);
  });

  test('a category nothing rejects would be stored and shown as a choice', () => {
    expect(updateSchema.validate({ role: 'supervisor' }).error).toBeTruthy();
    expect(updateSchema.validate({ role: 'security' }).error).toBeFalsy();
  });

  test('the legacy blacklist category cannot be written again', () => {
    // Migration 0010 moved those people onto a watch level. Writing the old
    // value back would give someone an alarm with no category.
    expect(updateSchema.validate({ role: 'blacklist' }).error).toBeTruthy();
  });

  test('an invented watch level is refused', () => {
    expect(updateSchema.validate({ watch_level: 'urgent' }).error).toBeTruthy();
    expect(updateSchema.validate({ watch_level: 'watchlist' }).error).toBeFalsy();
  });

  test('no field gains a default, so one save is not a save of everything', () => {
    // The face service treats "absent" differently from "null". A Joi default
    // would send every field on every save and wipe whatever the page did not
    // happen to have loaded.
    const { value } = updateSchema.validate({ role: 'staff' });
    expect(Object.keys(value)).toEqual(['role']);
  });

  test('a field can still be cleared', () => {
    expect(updateSchema.validate({ external_id: null }).error).toBeFalsy();
    expect(updateSchema.validate({ watch_note: '' }).error).toBeFalsy();
  });

  test('a blank name is not a name', () => {
    expect(updateSchema.validate({ full_name: '   ' }).error).toBeTruthy();
  });
});

// ─────────────────────────── the two alert levels ──────────────────────────

describe('an alert says which list, and how loud', () => {
  const faceEvent = (watchLevel) => ({
    kind: 'alert',
    name: 'Ravi Kumar',
    camera_code: 'cam-1',
    extra: watchLevel === undefined ? {} : { watch_level: watchLevel },
  });

  test('a watchlist hit is a warning', () => {
    expect(ctrl.normalizeVmsFaceEvent(faceEvent('watchlist')).severity).toBe('warning');
  });

  test('a blacklist hit stays critical', () => {
    expect(ctrl.normalizeVmsFaceEvent(faceEvent('blacklist')).severity).toBe('critical');
  });

  test('an alert from before watch levels existed stays critical', () => {
    expect(ctrl.normalizeVmsFaceEvent(faceEvent(undefined)).severity).toBe('critical');
  });

  test('an unrecognised face is unchanged', () => {
    const e = ctrl.normalizeVmsFaceEvent({ kind: 'unknown', camera_code: 'cam-1' });
    expect(e.severity).toBe('warning');
  });

  test('a routine recognised face is still only information', () => {
    const e = ctrl.normalizeVmsFaceEvent({ kind: 'match', camera_code: 'cam-1' });
    expect(e.severity).toBe('info');
  });

  test('the level is carried onto the payload for the wording to read', () => {
    expect(ctrl.normalizeVmsFaceEvent(faceEvent('watchlist')).payload.watchLevel).toBe('watchlist');
  });
});

describe('the alert the operator reads', () => {
  const evt = (watchLevel, severity) => ({
    eventType: 'person.alert',
    severity,
    payload: { matchedName: 'Ravi Kumar', watchLevel },
  });

  test('a watchlist hit is titled Watchlist match', () => {
    expect(alertEngine.titleFor(evt('watchlist', 'warning'))).toContain('Watchlist match');
  });

  test('a blacklist hit is titled Blacklist match', () => {
    // The change that matters: both used to say "Watchlist", so the alert
    // could not tell an operator whether to watch or to act.
    expect(alertEngine.titleFor(evt('blacklist', 'critical'))).toContain('Blacklist match');
  });

  test('an alert with no level reads as Blacklist', () => {
    expect(alertEngine.titleFor(evt(undefined, 'critical'))).toContain('Blacklist match');
  });

  test('the reason never reaches the notification', () => {
    const e = {
      eventType: 'person.alert',
      severity: 'warning',
      payload: { matchedName: 'Ravi Kumar', watchLevel: 'watchlist', watchNote: 'seen tailgating on the 3rd' },
    };
    const text = `${alertEngine.titleFor(e)} ${alertEngine.bodyFor(e, 'Gate camera')}`;
    expect(text).not.toContain('tailgating');
    expect(text).toContain('Ravi Kumar');
  });

  test('an unnamed hit still names the list', () => {
    const e = { eventType: 'person.alert', severity: 'warning', payload: { watchLevel: 'watchlist' } };
    expect(alertEngine.bodyFor(e, 'Gate camera')).toContain('Watchlist');
  });
});

describe('the printed report', () => {
  test('it prints the level the person was actually on', () => {
    expect(V.watchListName({ watchLevel: 'watchlist' })).toBe('Watchlist');
    expect(V.watchListName({ watchLevel: 'blacklist' })).toBe('Blacklist');
    expect(V.watchListName({})).toBe('Blacklist');
  });

  test('a watchlist subject reads as Watchlist in the detail line', () => {
    const detail = V.eventDetail({
      eventType: 'person.alert',
      payload: { matchedName: 'Ravi Kumar', kind: 'alert', watchLevel: 'watchlist' },
    });
    expect(detail).toContain('Ravi Kumar');
    expect(detail).toContain('Watchlist');
  });

  test('a blacklist subject reads as Blacklist', () => {
    const detail = V.eventDetail({
      eventType: 'person.alert',
      payload: { matchedName: 'Ravi Kumar', kind: 'alert', watchLevel: 'blacklist' },
    });
    expect(detail).toContain('Blacklist');
  });

  test('the reason is not printed either', () => {
    const detail = V.eventDetail({
      eventType: 'person.alert',
      payload: {
        matchedName: 'Ravi Kumar', kind: 'alert', watchLevel: 'watchlist',
        watchNote: 'seen tailgating on the 3rd',
      },
    });
    expect(detail).not.toContain('tailgating');
  });
});
