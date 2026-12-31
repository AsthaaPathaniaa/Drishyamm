/**
 * Finishing an alert: resolving it, and giving it to somebody.
 *
 * Every `ai_events` row has carried acknowledged_at/_by and resolved_at/_by
 * since migration 039, but only two routes ever wrote them: the ack (any
 * event) and the zone-breach resolve (restricted-zone breaches only). So an
 * alert anywhere else could be marked SEEN and never FINISHED, and no alert
 * could be given to a person — which is why the list filled with rows that
 * looked live for ever and belonged to nobody.
 *
 * What these check is the behaviour that is easy to get wrong rather than the
 * happy path alone: that a resolution carries its acknowledgement, that the
 * SECOND person to close the same alert does not overwrite the first person's
 * name, and that a real user from another account is refused.
 */

jest.mock('../src/models', () => require('./helpers/aiEventStore').models);
jest.mock('../src/services/entitlements.service', () => ({
  assertAiLicence: jest.fn(),
  assertFeature: jest.fn(),
  getAiEntitledUserIds: jest.fn(async () => []),
  // The account the caller belongs to, and everybody in it. The real pair hits
  // the users table; here the test states the account directly.
  resolveOwnerId: jest.fn(async (id) => (id === 'user-mate' ? 'user-1' : id)),
  accountUserIds: jest.fn(async (ownerId) => (ownerId === 'user-1' ? ['user-1', 'user-mate'] : [ownerId])),
}));
jest.mock('../src/config/redis', () => ({ getClient: () => null }));

const { store, reset } = require('./helpers/aiEventStore');
const ctrl = require('../src/controllers/ai.controller');

const ME = 'user-1';           // the account owner, and the caller
const MATE = 'user-mate';      // a colleague in the SAME account
const OUTSIDER = 'user-9';     // a real user, in somebody else's account

let seq = 0;
function alert(over = {}) {
  seq += 1;
  const row = {
    id: `evt-${String(seq).padStart(4, '0')}`,
    userId: ME,
    eventType: 'zone.intrusion',
    severity: 'critical',
    monitorId: 'cam-a',
    ts: new Date('2026-12-31T04:30:00Z'),
    acknowledgedAt: null,
    acknowledgedBy: null,
    resolvedAt: null,
    resolvedBy: null,
    assignedTo: null,
    assignedAt: null,
    snapshotKey: null,
    payload: { zoneId: 'zone-1', zoneName: 'Server room' },
    ...over,
  };
  store.events.push(row);
  return row;
}

/** Run a handler; resolves with the JSON body, or the error it passed on. */
function call(handler, { body = {}, params = {}, query = {}, user = { id: ME } } = {}) {
  const res = {
    statusCode: 200, body: undefined,
    status(c) { this.statusCode = c; return this; },
    setHeader() {},
  };
  return new Promise((resolve, reject) => {
    res.json = (b) => { res.body = b; resolve({ res }); return res; };
    Promise.resolve(handler({ body, params, query, user }, res, (err) => resolve({ res, err })))
      .catch(reject);
  });
}

beforeEach(() => {
  reset();
  store.users = [
    { id: ME, name: 'Anil', username: 'anil', email: 'anil@example.com' },
    { id: MATE, name: 'Suresh', username: 'suresh', email: 'suresh@example.com' },
    { id: OUTSIDER, name: 'Somebody Else', username: 'else', email: 'else@example.com' },
  ];
});

describe('POST /api/ai/events/:id/resolve', () => {
  test('writes BOTH pairs, so no reader sees a resolved-but-unacknowledged row', async () => {
    const row = alert();
    const { res } = await call(ctrl.resolveEvent, { params: { id: row.id }, body: {} });

    expect(res.body.success).toBe(true);
    expect(row.resolvedAt).toBeInstanceOf(Date);
    expect(row.resolvedBy).toBe(ME);
    // The premise this route exists for: finishing a thing means having seen
    // it, so the acknowledgement is written in the same update.
    expect(row.acknowledgedAt).toBeInstanceOf(Date);
    expect(row.acknowledgedBy).toBe(ME);
    expect(row.acknowledgedAt.getTime()).toBe(row.resolvedAt.getTime());
    // And the id is answered as a name, because "resolved by 7f3a-…" is not
    // something an operator can read out at a handover.
    expect(res.body.data.resolvedByName).toBe('Anil');
  });

  test('keeps an acknowledgement that was already there, with its own time', async () => {
    const seen = new Date('2026-12-30T10:00:00Z');
    const row = alert({ acknowledgedAt: seen, acknowledgedBy: MATE });
    await call(ctrl.resolveEvent, { params: { id: row.id } });

    // The person who first looked at it keeps the credit, and the time it was
    // first seen stays true — resolving is not a second sighting.
    expect(row.acknowledgedBy).toBe(MATE);
    expect(row.acknowledgedAt.getTime()).toBe(seen.getTime());
    expect(row.resolvedBy).toBe(ME);
  });

  test('a second resolve is idempotent: 200, and the FIRST resolver stands', async () => {
    const closed = new Date('2026-12-30T11:00:00Z');
    const row = alert({
      acknowledgedAt: closed, acknowledgedBy: MATE, resolvedAt: closed, resolvedBy: MATE,
    });

    const { res } = await call(ctrl.resolveEvent, { params: { id: row.id }, body: { note: 'me too' } });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    // Two operators closing the same row seconds apart is ordinary. The second
    // one must not overwrite the first one's name, or the log stops being a
    // record of who did what.
    expect(row.resolvedBy).toBe(MATE);
    expect(row.resolvedAt.getTime()).toBe(closed.getTime());
    expect(res.body.data.resolvedByName).toBe('Suresh');
    // ...and the late note does not land on top of the finished row either.
    expect(row.payload.resolutionNote).toBeUndefined();
  });

  test('a note is stored on the payload, beside the detection\'s own fields', async () => {
    const row = alert();
    await call(ctrl.resolveEvent, { params: { id: row.id }, body: { note: '  Gate was propped open by a delivery  ' } });

    expect(row.payload.resolutionNote).toBe('Gate was propped open by a delivery');
    // Nothing the detector wrote is lost to the note.
    expect(row.payload.zoneName).toBe('Server room');
  });

  test('another account\'s event is not found, not forbidden', async () => {
    const row = alert({ userId: 'user-2' });
    const { res, err } = await call(ctrl.resolveEvent, { params: { id: row.id } });

    expect(err?.statusCode).toBe(404);
    expect(res.body).toBeUndefined();
    expect(row.resolvedAt).toBeNull();
  });
});

describe('POST /api/ai/events/:id/assign', () => {
  test('gives the alert to a colleague WITHOUT acknowledging it', async () => {
    const row = alert();
    const { res } = await call(ctrl.assignEvent, { params: { id: row.id }, body: { userId: MATE } });

    expect(res.body.data.assignedToName).toBe('Suresh');
    expect(row.assignedTo).toBe(MATE);
    expect(row.assignedAt).toBeInstanceOf(Date);
    // "Suresh is going" and "I have looked at this" are different claims.
    // Writing the acknowledgement here would let a row be passed along and
    // counted as seen by somebody who never saw it.
    expect(row.acknowledgedAt).toBeNull();
    expect(row.acknowledgedBy).toBeNull();
  });

  test('a real user in another account is refused with 422', async () => {
    const row = alert();
    const { res, err } = await call(ctrl.assignEvent, { params: { id: row.id }, body: { userId: OUTSIDER } });

    // 422, not 404: the request was well-formed and the person exists — they
    // simply cannot own this row. A 404 would also leak which ids are real.
    expect(err?.statusCode).toBe(422);
    expect(res.body).toBeUndefined();
    expect(row.assignedTo).toBeNull();
  });

  test('a sub-user assigns UP to the account owner, from their own row', async () => {
    // Two premises worth stating, because both are easy to assume wrong.
    //
    // First, these routes scope to the caller's own user_id, exactly as the
    // acknowledge route beside them has always done — so a member acts on
    // THEIR rows, not on the owner's. (Whether event ownership should be
    // per-account rather than per-user is a real question, but it is the same
    // question for /events, /events/:id/ack and the breach list, and changing
    // it here alone would make this one route disagree with all of them.)
    //
    // Second, the ACCOUNT is resolved from the caller, so a member's allowed
    // targets include the owner above them and not just themselves.
    const mine = alert({ userId: MATE });
    const { res } = await call(ctrl.assignEvent, {
      params: { id: mine.id }, body: { userId: ME }, user: { id: MATE },
    });

    expect(res.body.data.assignedTo).toBe(ME);
    expect(mine.assignedTo).toBe(ME);
  });

  test('a member cannot touch the owner\'s row: the scope is per user, as on ack', async () => {
    const owners = alert({ userId: ME });
    const { err } = await call(ctrl.assignEvent, {
      params: { id: owners.id }, body: { userId: MATE }, user: { id: MATE },
    });

    expect(err?.statusCode).toBe(404);
    expect(owners.assignedTo).toBeNull();
  });
});

describe('GET /api/ai/events/assignees', () => {
  test('lists the account, by name, and nothing else about anybody', async () => {
    const { res } = await call(ctrl.listAssignees);

    expect(res.body.data).toEqual([
      { id: ME, name: 'Anil' },
      { id: MATE, name: 'Suresh' },
    ]);
    // Not a user directory: no e-mail address, no role, nothing a colleague
    // has not already learned by working the same shift.
    for (const row of res.body.data) {
      expect(Object.keys(row).sort()).toEqual(['id', 'name']);
    }
  });
});

describe('the Joi schemas on the two new routes', () => {
  const { resolveEvent, assignEvent } = require('../src/validations/ai.validation');

  test('a resolution note has a stated ceiling, and no body is still valid', () => {
    expect(resolveEvent.validate({}).error).toBeUndefined();
    expect(resolveEvent.validate({ note: '' }).error).toBeUndefined();
    expect(resolveEvent.validate({ note: null }).error).toBeUndefined();
    expect(resolveEvent.validate({ note: 'x'.repeat(500) }).error).toBeUndefined();
    // 501 characters is refused at the edge, not stored and truncated later.
    const tooLong = resolveEvent.validate({ note: 'x'.repeat(501) });
    expect(tooLong.error).toBeDefined();
    expect(tooLong.error.message).toMatch(/at most 500 characters/);
  });

  test('assign states the shape of a user id rather than "a string"', () => {
    expect(assignEvent.validate({ userId: '8f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f' }).error).toBeUndefined();
    // A value nothing rejects would reach the account check and be reported as
    // "not in this account", which is a confusing answer to a malformed id.
    for (const bad of [{}, { userId: '' }, { userId: 'me' }, { userId: 'null' }, { userId: 42 }]) {
      expect(assignEvent.validate(bad).error).toBeDefined();
    }
  });
});
