/**
 * Several photos per person, through the gateway.
 *
 * The defect: the add form took ONE photo, and a face enrolled from one angle
 * is recognised from that angle -- a person enrolled front-on walks past a
 * camera mounted to their left and the system does not know them. The face
 * service has always stored a list of photos per person; the gateway forwarded
 * one file and had no route that could remove a bad one.
 *
 * Five things have to hold here, and four of them fail silently:
 *
 *   1. every photo reaches the face service, IN THE ORDER THEY WERE PICKED.
 *      The order is the contract for the per-photo verdicts, and the first
 *      accepted photo is the yardstick every later one is compared against;
 *   2. the timeout grows with the number of photos. The work does -- each one
 *      is decoded, detected, quality-gated and embedded -- and a fixed timeout
 *      that fitted one photo reads to the operator as "the service is down"
 *      while the service is busy doing exactly what was asked;
 *   3. a refusal arrives as a refusal, WITH its per-photo detail. A
 *      five-photo request refused as one sentence leaves the operator unable
 *      to tell which photo the system objected to;
 *   4. every photo is mirrored to the admin dataset under its own key. One key
 *      for five photos kept one and reported five;
 *   5. removing a photo is as privileged as adding one, and another
 *      organisation's photo is not reachable at all.
 */

const mockFindByPk = jest.fn();
jest.mock('../src/models', () => ({
  AIEvent: {}, Camera: { findAll: jest.fn() }, CameraGroup: {}, RestrictedZone: {},
  // requireCapability loads the FRESH user, which is the whole reason it is
  // used here instead of a role label on the token.
  User: { findByPk: (...a) => mockFindByPk(...a) },
  Role: {},
}));
jest.mock('../src/services/entitlements.service', () => ({
  assertAiLicence: jest.fn(),
  assertFeature: jest.fn(),
  getAiEntitledUserIds: jest.fn(),
}));
jest.mock('../src/config/redis', () => ({ getClient: () => null }));

const mockUploadDataset = jest.fn().mockResolvedValue({});
jest.mock('../src/services/s3.service', () => ({
  uploadDataset: (...a) => mockUploadDataset(...a),
}));

const mockWriteFile = jest.fn();
jest.mock('fs', () => {
  const real = jest.requireActual('fs');
  return { ...real, mkdirSync: jest.fn(), writeFileSync: (...a) => mockWriteFile(...a) };
});

const mockPost = jest.fn();
const mockGet = jest.fn();
const mockDelete = jest.fn();
jest.mock('axios', () => ({
  get: (...a) => mockGet(...a),
  patch: jest.fn(),
  delete: (...a) => mockDelete(...a),
  post: (...a) => mockPost(...a),
  create: () => ({ get: jest.fn(), post: jest.fn() }),
}));

const jwt = require('jsonwebtoken');
const config = require('../src/config/env');
const { aiTenantId } = require('../src/utils/aiTenant');
const { CAPABILITIES } = require('../src/utils/constants');
const ctrl = require('../src/controllers/ai.controller');

const SECRET = 'ai-shared-secret-that-is-at-least-32-chars!!';
const PERSON = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const PHOTO_ID = '2b1c0a84-9f3e-4a6f-8f4b-6d1f0a7c2e55';

let savedSecret;
beforeEach(() => {
  jest.clearAllMocks();
  mockUploadDataset.mockResolvedValue({});
  savedSecret = config.aiJwt.secret;
  config.aiJwt.secret = SECRET;
});
afterEach(() => { config.aiJwt.secret = savedSecret; });

function call(handler, req = {}) {
  const step = Array.isArray(handler) ? handler[handler.length - 1] : handler;
  const full = {
    params: {}, query: {}, body: {},
    user: { id: 'owner-1', role: 'admin', email: 'a@b.c' },
    ...req,
  };
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200, headers: {},
      status(c) { this.statusCode = c; return this; },
      set(k, v) { this.headers[String(k).toLowerCase()] = v; return this; },
      json(body) { resolve({ res, body }); return this; },
      send(body) { resolve({ res, body }); return this; },
    };
    Promise.resolve(step(full, res, (err) => resolve({ res, err }))).catch(reject);
  });
}

const upstream = (status, data) => Object.assign(new Error(`status ${status}`), {
  response: { status, data },
});
const offline = (code) => Object.assign(new Error(code), { code });

const photo = (name) => ({
  buffer: Buffer.from(`bytes-of-${name}`),
  originalname: name,
  mimetype: 'image/jpeg',
  size: 20,
});

/** The multipart field names a FormData carried, in order. */
function fieldsSent(form) {
  const body = form.getBuffer ? form.getBuffer().toString('latin1') : '';
  return [...body.matchAll(/name="([^"]+)"/g)].map((m) => m[1]);
}

/** The filenames a FormData carried, in order. */
function filesSent(form) {
  const body = form.getBuffer ? form.getBuffer().toString('latin1') : '';
  return [...body.matchAll(/filename="([^"]+)"/g)].map((m) => m[1]);
}

const uploadHandler = ctrl.uploadFace[ctrl.uploadFace.length - 1];
const addPhotoHandler = ctrl.addPersonPhoto[ctrl.addPersonPhoto.length - 1];

/* ───────────────────── every photo reaches the service ───────────────────── */

describe('all five photos are forwarded, in the order they were picked', () => {
  test('three photos go out as three `files` parts in order', async () => {
    mockPost.mockResolvedValue({ data: { ok: true, accepted: 3, rejected: 0, photos: [] } });

    await call(uploadHandler, {
      body: { name: 'Priya Sharma', role: 'staff' },
      files: { files: [photo('front.jpg'), photo('left.jpg'), photo('right.jpg')] },
    });

    const [url, form] = mockPost.mock.calls[0];
    expect(url).toMatch(/\/upload$/);
    expect(filesSent(form)).toEqual(['front.jpg', 'left.jpg', 'right.jpg']);
    // `files`, the list field -- not three copies of the old single `file`,
    // which the service would read as one photo and silently ignore the rest.
    expect(fieldsSent(form).filter((f) => f === 'files')).toHaveLength(3);
  });

  test('the old single `file` field still works for callers that send it', async () => {
    // The mobile app and every saved integration send `file`. Dropping it
    // would have broken them on the day this shipped.
    mockPost.mockResolvedValue({ data: { ok: true } });
    await call(uploadHandler, { body: { name: 'Ravi' }, file: photo('ravi.jpg') });
    expect(filesSent(mockPost.mock.calls[0][1])).toEqual(['ravi.jpg']);
  });

  test('the organisation’s own token travels with the upload', async () => {
    mockPost.mockResolvedValue({ data: { ok: true } });
    await call(uploadHandler, {
      body: { name: 'Priya' },
      files: { files: [photo('a.jpg')] },
    });
    const opts = mockPost.mock.calls[0][2];
    const tid = jwt.verify(opts.headers.Authorization.slice(7), SECRET, {
      algorithms: ['HS256'], audience: config.aiJwt.audience, issuer: config.aiJwt.issuer,
    }).tid;
    expect(tid).toBe(aiTenantId({ id: 'owner-1' }));
  });

  test('a request with no photo at all is refused here, not upstream', async () => {
    const { err } = await call(uploadHandler, { body: { name: 'Priya' } });
    expect(err.statusCode).toBe(400);
    expect(mockPost).not.toHaveBeenCalled();
  });

  test('five photos that come to more than 80 MB are refused with 413, not sent to a CDN that will', async () => {
    // Five photos at the per-file maximum is about 100 MB, and the CDN in
    // front of this refuses a body over 100 MB at the edge -- before any of our
    // servers, so nothing in the logs would say why the upload vanished.
    const big = (n) => ({ ...photo(`big${n}.jpg`), size: 19 * 1024 * 1024 });
    const { err } = await call(uploadHandler, {
      body: { name: 'Priya' },
      files: { files: [1, 2, 3, 4, 5].map(big) },
    });
    expect(err.statusCode).toBe(413);
    expect(err.message).toMatch(/80 MB/);
    expect(mockPost).not.toHaveBeenCalled();
  });

  test('more than five photos is refused before anything is uploaded', async () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => photo(`p${n}.jpg`));
    const { err } = await call(uploadHandler, { body: { name: 'Priya' }, files: { files: six } });
    expect(err.statusCode).toBe(400);
    expect(err.message).toMatch(/5 photos/);
    expect(mockPost).not.toHaveBeenCalled();
  });
});

/* ─────────────────────────── the timeout scales ─────────────────────────── */

describe('the timeout grows with the number of photos', () => {
  test('five photos get five times the single-photo allowance', async () => {
    mockPost.mockResolvedValue({ data: { ok: true } });
    await call(uploadHandler, { body: { name: 'A' }, files: { files: [photo('1.jpg')] } });
    const one = mockPost.mock.calls[0][2].timeout;

    mockPost.mockClear();
    await call(uploadHandler, {
      body: { name: 'B' },
      files: { files: [1, 2, 3, 4, 5].map((n) => photo(`${n}.jpg`)) },
    });
    expect(mockPost.mock.calls[0][2].timeout).toBe(one * 5);
  });

  test('a timeout still saves the photos locally, all of them', async () => {
    // A timed-out upload is an unreachable service, and the offline fallback
    // is what stops the operator's photos being lost. Five photos, five files
    // -- the single-photo version wrote one path five times.
    mockPost.mockRejectedValue(offline('ECONNABORTED'));
    const { body } = await call(uploadHandler, {
      body: { name: 'Priya Sharma' },
      files: { files: [1, 2, 3, 4, 5].map((n) => photo(`${n}.jpg`)) },
    });
    expect(body.paths).toHaveLength(5);
  });

  test('when the photos cannot be filed locally, the timeout says how long it waited', async () => {
    // "timed out after 12s" under a request that waited 60 is a sentence that
    // sends somebody to look at the wrong thing. A name with nothing fileable
    // in it is the case where there is no local path to fall back to.
    mockPost.mockRejectedValue(offline('ECONNABORTED'));
    const { err } = await call(uploadHandler, {
      body: { name: '???' },
      files: { files: [1, 2, 3, 4, 5].map((n) => photo(`${n}.jpg`)) },
    });
    expect(err.statusCode).toBe(504);
    expect(err.message).toMatch(/60s/);
  });

  test('five photos are not refused by an axios body cap before they leave', async () => {
    mockPost.mockResolvedValue({ data: { ok: true } });
    await call(uploadHandler, {
      body: { name: 'A' },
      files: { files: [1, 2, 3, 4, 5].map((n) => photo(`${n}.jpg`)) },
    });
    expect(mockPost.mock.calls[0][2].maxBodyLength).toBe(Infinity);
  });
});

/* ───────────────────── refusals keep their per-photo detail ──────────────── */

describe('a refusal arrives as a refusal, with the verdict for each photo', () => {
  test('nothing usable is a 422 carrying the reason for each photo', async () => {
    mockPost.mockRejectedValue(upstream(422, {
      detail: {
        detail: 'none of these photos could be used, so nobody was added',
        code: 'NO_USABLE_PHOTO',
        reasons: ['wall.jpg: no face detected in enrollment image'],
        photos: [
          { index: 0, filename: 'wall.jpg', accepted: false, reason: 'no_face', detail: 'no face detected in enrollment image' },
        ],
      },
    }));

    const { err } = await call(uploadHandler, {
      body: { name: 'Priya' },
      files: { files: [photo('wall.jpg')] },
    });

    expect(err.statusCode).toBe(422);
    expect(err.code).toBe('NO_USABLE_PHOTO');
    expect(err.details.photos).toHaveLength(1);
    expect(err.details.photos[0].reason).toBe('no_face');
    expect(err.details.reasons[0]).toMatch(/wall\.jpg/);
  });

  test('a possible different person is a 409 carrying the similarity', async () => {
    mockPost.mockRejectedValue(upstream(409, {
      detail: {
        detail: 'one of these photos may be a different person',
        code: 'PHOTO_DIFFERENT_PERSON',
        similarity: 0.21,
        threshold: 0.45,
        photos: [
          { index: 0, filename: 'a.jpg', accepted: true },
          { index: 1, filename: 'b.jpg', accepted: false, reason: 'different_person', similarity: 0.21 },
        ],
      },
    }));

    const { err } = await call(uploadHandler, {
      body: { name: 'Priya' },
      files: { files: [photo('a.jpg'), photo('b.jpg')] },
    });

    expect(err.statusCode).toBe(409);
    expect(err.code).toBe('PHOTO_DIFFERENT_PERSON');
    expect(err.details.similarity).toBe(0.21);
    expect(err.details.threshold).toBe(0.45);
    expect(err.details.photos[1].reason).toBe('different_person');
  });

  test('a taken name is still told apart from a different-person refusal', async () => {
    mockPost.mockRejectedValue(upstream(409, {
      detail: { detail: 'someone called Priya is already enrolled', code: 'PERSON_NAME_TAKEN', person_id: PERSON },
    }));
    const { err } = await call(uploadHandler, { body: { name: 'Priya' }, files: { files: [photo('a.jpg')] } });
    expect(err.code).toBe('PERSON_NAME_TAKEN');
  });

  test('"add anyway" is only forwarded when the operator actually said it', async () => {
    mockPost.mockResolvedValue({ data: { ok: true } });
    await call(uploadHandler, { body: { name: 'A' }, files: { files: [photo('a.jpg')] } });
    expect(fieldsSent(mockPost.mock.calls[0][1])).not.toContain('confirm_different_person');

    mockPost.mockClear();
    await call(uploadHandler, {
      body: { name: 'A', confirm_different_person: 'true' },
      files: { files: [photo('a.jpg')] },
    });
    expect(fieldsSent(mockPost.mock.calls[0][1])).toContain('confirm_different_person');
  });

  test('an outage is still an outage and not a refusal', async () => {
    // The offline fallback has to stay reachable; a careless passthrough would
    // swallow it and lose the photos.
    mockPost.mockRejectedValue(offline('ECONNREFUSED'));
    const { body } = await call(uploadHandler, {
      body: { name: 'Priya Sharma' },
      files: { files: [photo('a.jpg'), photo('b.jpg')] },
    });
    expect(body.fallback).toBe('local-known-faces');
    expect(body.paths).toHaveLength(2);
    // Two files, two distinct paths. One path written twice kept one photo and
    // reported both.
    expect(new Set(body.paths).size).toBe(2);
    expect(mockWriteFile).toHaveBeenCalledTimes(2);
  });
});

/* ───────────────────────── the admin dataset mirror ──────────────────────── */

describe('every photo is mirrored under its own key', () => {
  test('three photos make three dataset objects with different keys', async () => {
    mockPost.mockResolvedValue({ data: { ok: true } });
    await call(uploadHandler, {
      body: { name: 'Priya Sharma' },
      files: { files: [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')] },
    });
    expect(mockUploadDataset).toHaveBeenCalledTimes(3);
    const keys = mockUploadDataset.mock.calls.map((c) => c[0]);
    expect(new Set(keys).size).toBe(3);
  });

  test('a mirror failure does not fail the upload', async () => {
    // The dataset copy is for later model training. Losing it must not lose
    // the enrolment the operator was told succeeded.
    mockPost.mockResolvedValue({ data: { ok: true } });
    mockUploadDataset.mockRejectedValue(new Error('s3 down'));
    const { body, err } = await call(uploadHandler, {
      body: { name: 'Priya' },
      files: { files: [photo('a.jpg')] },
    });
    expect(err).toBeUndefined();
    expect(body.success).toBe(true);
  });
});

/* ─────────────────── the photo strip: read, add, remove ─────────────────── */

describe('one person’s photos', () => {
  test('the strip is read through the organisation’s token', async () => {
    mockGet.mockResolvedValue({ data: [{ id: PHOTO_ID, snapshot_uri: 's3://b/k.jpg' }] });
    const { body } = await call(ctrl.listPersonPhotos, { params: { personId: PERSON } });
    expect(mockGet.mock.calls[0][0]).toContain(`/persons/${PERSON}/enrollments`);
    expect(body.photos).toHaveLength(1);
  });

  test('one photo’s bytes come back as an image, never as something that can execute', async () => {
    mockGet.mockResolvedValue({ data: Buffer.from('jpegbytes'), headers: { 'content-type': 'image/jpeg' } });
    const { res } = await call(ctrl.getPersonPhotoById, { params: { personId: PERSON, enrollmentId: PHOTO_ID } });
    expect(res.headers['content-type']).toBe('image/jpeg');
    // Private, and short: this is a photograph of a person, and a shared cache
    // keyed on the URL alone could hand it to the next account that asks.
    expect(res.headers['cache-control']).toMatch(/private/);
  });

  test('an unexpected type is relayed as a download, not as something a page renders', async () => {
    mockGet.mockResolvedValue({ data: Buffer.from('<svg onload=alert(1)>'), headers: { 'content-type': 'image/svg+xml' } });
    const { res } = await call(ctrl.getPersonPhotoById, { params: { personId: PERSON, enrollmentId: PHOTO_ID } });
    expect(res.headers['content-type']).toBe('application/octet-stream');
  });

  test('another organisation’s photo is a 404 and stays a 404', async () => {
    // The face service answers 404 for a person outside the caller's tenant --
    // the same body as a genuine miss, so existence elsewhere is not probeable.
    // Turning it into a 502 here would tell an attacker the difference.
    mockDelete.mockRejectedValue(upstream(404, { detail: 'person not found' }));
    const { err } = await call(ctrl.deletePersonPhoto, { params: { personId: PERSON, enrollmentId: PHOTO_ID } });
    expect(err.statusCode).toBe(404);

    mockGet.mockRejectedValue(upstream(404, { detail: 'photo not found' }));
    const got = await call(ctrl.getPersonPhotoById, { params: { personId: PERSON, enrollmentId: PHOTO_ID } });
    expect(got.err.statusCode).toBe(404);
  });

  test('the last photo cannot be removed, and the refusal keeps its code', async () => {
    mockDelete.mockRejectedValue(upstream(409, {
      detail: { detail: 'this is the only photo on file', code: 'LAST_PHOTO' },
    }));
    const { err } = await call(ctrl.deletePersonPhoto, { params: { personId: PERSON, enrollmentId: PHOTO_ID } });
    expect(err.statusCode).toBe(409);
    expect(err.code).toBe('LAST_PHOTO');
  });

  test('a removal that landed reports what actually happened to the vector', async () => {
    // A vector left behind means the person is STILL matched by the photo the
    // operator just removed -- the one failure here that looks like success.
    mockDelete.mockResolvedValue({ data: { ok: true, vector: true, object: true } });
    const { body } = await call(ctrl.deletePersonPhoto, { params: { personId: PERSON, enrollmentId: PHOTO_ID } });
    expect(body).toMatchObject({ success: true, vector: true, object: true });
  });

  test('a photo id with a slash in it cannot escape the path', async () => {
    mockDelete.mockResolvedValue({ data: {} });
    await call(ctrl.deletePersonPhoto, { params: { personId: PERSON, enrollmentId: '../../tenants' } });
    expect(mockDelete.mock.calls[0][0]).toContain('%2F');
    expect(mockDelete.mock.calls[0][0]).not.toMatch(/\/tenants$/);
  });

  test('adding a photo forwards "add anyway" only when it was given', async () => {
    mockPost.mockResolvedValue({ data: { id: PHOTO_ID } });
    await call(addPhotoHandler, { params: { personId: PERSON }, file: photo('a.jpg') });
    expect(fieldsSent(mockPost.mock.calls[0][1])).not.toContain('confirm_different_person');

    mockPost.mockClear();
    await call(addPhotoHandler, {
      params: { personId: PERSON },
      body: { confirm_different_person: 'true' },
      file: photo('a.jpg'),
    });
    expect(fieldsSent(mockPost.mock.calls[0][1])).toContain('confirm_different_person');
  });

  test('a 409 on add carries the similarity so the dialog can show it', async () => {
    mockPost.mockRejectedValue(upstream(409, {
      detail: { detail: 'may be a different person', code: 'PHOTO_DIFFERENT_PERSON', similarity: 0.19, threshold: 0.45 },
    }));
    const { err } = await call(addPhotoHandler, { params: { personId: PERSON }, file: photo('a.jpg') });
    expect(err.code).toBe('PHOTO_DIFFERENT_PERSON');
    expect(err.details.similarity).toBe(0.19);
  });
});

/* ──────────────────────────── who may do what ───────────────────────────── */

describe('adding and removing a photo need AI rights; reading one does not', () => {
  // The REAL router, and the real middleware run against a real viewer. A test
  // that only read the middleware's name would pass against a gate that had
  // been rewired to check nothing.
  const router = require('../src/routes/ai.routes');
  const layerFor = (method, path) => router.stack.find(
    (l) => l.route && l.route.path === path && l.route.methods[method],
  );

  /** Run a route's middleware in order; resolve with the first refusal. */
  async function refusalFrom(layer, user) {
    const req = { params: {}, query: {}, body: {}, user, get: () => undefined };
    const res = { status() { return this; }, json() { return this; }, set() { return this; }, send() { return this; } };
    for (const step of layer.route.stack) {
      // Stop before the handler itself: it would try to reach the AI service,
      // and what is under test is everything in front of it. Stop before
      // multer too -- parsing a multipart body is not a permission check, and
      // it needs request headers this fake request does not have.
      if (step.handle === layer.route.stack[layer.route.stack.length - 1].handle) break;
      if (step.name === 'multerMiddleware' || step.name === 'handleUploadErrors') break;
      // eslint-disable-next-line no-await-in-loop
      const err = await new Promise((resolve) => {
        try { Promise.resolve(step.handle(req, res, resolve)).catch(resolve); }
        catch (e) { resolve(e); }
      });
      if (err) return err;
    }
    return null;
  }

  const viewer = { id: 'v1', role: 'viewer', isActive: true };

  beforeEach(() => { mockFindByPk.mockResolvedValue(viewer); });

  test.each([
    ['post',   '/watchlist/persons/:personId/photos'],
    ['delete', '/watchlist/persons/:personId/photos/:enrollmentId'],
  ])('a viewer gets 403 on %s %s', async (method, path) => {
    const layer = layerFor(method, path);
    expect(layer).toBeDefined();
    // requireCapability(USE_AI), not authorize('admin'): a custom Role keeps
    // its capabilities in the roles table, the legacy 'user' tier behaves as an
    // admin without being spelled 'admin', and a token issued before an account
    // was deactivated still names its old role. All three defeat a role-label
    // check and none of them defeats this one -- it re-reads the user.
    const err = await refusalFrom(layer, viewer);
    expect(err).toBeTruthy();
    expect(err.statusCode).toBe(403);
  });

  test.each([
    ['get', '/watchlist/persons/:personId/photos'],
    ['get', '/watchlist/persons/:personId/photos/:enrollmentId'],
  ])('a viewer may still READ %s %s', async (method, path) => {
    const layer = layerFor(method, path);
    expect(layer).toBeDefined();
    // A viewer who may see the people list may see the faces on it, or the
    // list is a wall of initials. Three photos of somebody are not more
    // private than one -- they are the same face.
    expect(await refusalFrom(layer, viewer)).toBeNull();
  });

  test('an administrator is let through to add and to remove', async () => {
    mockFindByPk.mockResolvedValue({ id: 'a1', role: 'admin', isActive: true });
    for (const [method, path] of [
      ['post', '/watchlist/persons/:personId/photos'],
      ['delete', '/watchlist/persons/:personId/photos/:enrollmentId'],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      expect(await refusalFrom(layerFor(method, path), { id: 'a1', role: 'admin' })).toBeNull();
    }
  });

  test('a deactivated administrator is refused even with a valid token', async () => {
    // The reason the gate re-reads the user at all.
    mockFindByPk.mockResolvedValue({ id: 'a1', role: 'admin', isActive: false });
    const err = await refusalFrom(layerFor('delete', '/watchlist/persons/:personId/photos/:enrollmentId'), { id: 'a1', role: 'admin' });
    expect(err.statusCode).toBe(403);
  });

  test('USE_AI is the capability being demanded', () => {
    expect(CAPABILITIES.USE_AI).toBeTruthy();
  });
});
