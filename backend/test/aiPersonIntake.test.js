/**
 * Adding people, through the gateway: the category survives the trip, and a
 * refusal arrives as a refusal.
 *
 * Three defects are pinned here, and all three were invisible from the screen:
 *
 *   1. the bulk form's "person type" never left this process. It was written
 *      into the archive's S3 metadata and dropped, so a ZIP uploaded as
 *      "Students" created a hundred people filed as "not set" -- and the
 *      operator had no way to tell, because the upload reported success;
 *   2. every refusal from the face service came out of the add form as "AI
 *      service may be offline". So "someone of this name is already enrolled"
 *      sent the operator to check a server, when the answer they needed to
 *      give was "it is a different person";
 *   3. the offline fallback has to stay reachable. The add form saves the
 *      photo locally when the face service is genuinely unreachable, and a
 *      careless passthrough would swallow that path and lose the photo.
 *
 * And one rule with no second chance: a bulk upload can set a CATEGORY and
 * never a watch level. One mis-click must not be able to flag a whole batch.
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
jest.mock('../src/services/s3.service', () => ({
  uploadDataset: jest.fn().mockResolvedValue({}),
}));

const mockPost = jest.fn();
jest.mock('axios', () => ({
  get: jest.fn(),
  patch: jest.fn(),
  delete: jest.fn(),
  post: (...a) => mockPost(...a),
  create: () => ({ get: jest.fn(), post: jest.fn() }),
}));

const config = require('../src/config/env');
const ctrl = require('../src/controllers/ai.controller');

const SECRET = 'ai-shared-secret-that-is-at-least-32-chars!!';

let savedSecret;
beforeEach(() => {
  jest.clearAllMocks();
  savedSecret = config.aiJwt.secret;
  config.aiJwt.secret = SECRET;
});
afterEach(() => { config.aiJwt.secret = savedSecret; });

/** Run a handler (or the last step of a middleware array) and capture its answer. */
function call(handler, req = {}) {
  const step = Array.isArray(handler) ? handler[handler.length - 1] : handler;
  const full = {
    params: {}, query: {}, body: {},
    user: { id: 'owner-1', role: 'admin' },
    ...req,
  };
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      set() { return this; },
      json(body) { resolve({ res, body }); return this; },
      send(body) { resolve({ res, body }); return this; },
    };
    Promise.resolve(step(full, res, (err) => resolve({ res, err }))).catch(reject);
  });
}

/** An axios error shaped like a response from upstream. */
const upstream = (status, data) => Object.assign(new Error(`status ${status}`), {
  response: { status, data },
});

/** An axios error shaped like the face service not being there at all. */
const offline = (code) => Object.assign(new Error(code), { code });

const PHOTO = {
  buffer: Buffer.from('not-really-a-jpeg'),
  originalname: 'priya.jpg',
  mimetype: 'image/jpeg',
  size: 17,
};

/* ─────────────────────── the bulk category ─────────────────────── */

describe('the bulk form’s category becomes a real category', () => {
  test('every option the form offers maps to a category', () => {
    for (const value of ['student', 'staff', 'faculty', 'security', 'visitor']) {
      expect(ctrl.datasetRole(value)).toBe(value);
    }
  });

  test('capitals and padding do not lose the choice', () => {
    expect(ctrl.datasetRole('  Staff ')).toBe('staff');
  });

  test('the historic default forwards nothing rather than a bad category', () => {
    // 'general' was what this field held before it meant anything. Sent on, the
    // face service would refuse the whole upload; dropped, it applies its own
    // default and the ZIP still lands.
    expect(ctrl.datasetRole('general')).toBeNull();
    expect(ctrl.datasetRole('')).toBeNull();
    expect(ctrl.datasetRole(undefined)).toBeNull();
  });

  test('blacklist is not a category a batch can be filed under', () => {
    // It was one once, which is why flagging a member of staff erased that
    // they were staff. A ZIP must not be able to reintroduce it.
    expect(ctrl.datasetRole('blacklist')).toBeNull();
  });

  test('the category reaches the face service with the archive', async () => {
    mockPost.mockResolvedValue({ data: { persons: 3, enrolled: 9, skipped: 0 } });

    await call(
      (req, res) => ctrl.finalizeDataset(req, res, {
        buffer: Buffer.from('PK-not-a-zip'),
        originalName: 'grade-10.zip',
        mimetype: 'application/zip',
        size: 12,
      }),
      { body: { category: 'student', batchName: 'Grade 10' }, user: { id: 'owner-1', email: 'a@b.c' } },
    );

    const [url, form] = mockPost.mock.calls[0];
    expect(url).toContain('/upload-dataset');
    // FormData has no getter for a field, so read the encoded body.
    const sent = form.getBuffer().toString('utf8');
    expect(sent).toContain('name="role"');
    expect(sent).toContain('student');
  });

  test('a bulk upload never carries a watch level', async () => {
    mockPost.mockResolvedValue({ data: {} });

    await call(
      (req, res) => ctrl.finalizeDataset(req, res, {
        buffer: Buffer.from('PK-not-a-zip'), originalName: 'x.zip', mimetype: 'application/zip', size: 12,
      }),
      // Even if somebody posts one, it must not be forwarded: one dropdown
      // cannot be allowed to put a hundred people on a watch list.
      { body: { category: 'staff', watch_level: 'blacklist', watch_note: 'all of them' } },
    );

    const sent = mockPost.mock.calls[0][1].getBuffer().toString('utf8');
    expect(sent).not.toContain('watch_level');
    expect(sent).not.toContain('watch_note');
  });

  test('an unreachable face service still leaves the archive saved', async () => {
    mockPost.mockRejectedValue(offline('ECONNREFUSED'));

    const { body } = await call(
      (req, res) => ctrl.finalizeDataset(req, res, {
        buffer: Buffer.from('PK'), originalName: 'x.zip', mimetype: 'application/zip', size: 2,
      }),
      { body: { category: 'staff' } },
    );

    // The ZIP is archived before it is enrolled, on purpose: an operator who
    // uploaded 400 MB must not be told to do it again because the face service
    // happened to be restarting.
    expect(body.success).toBe(true);
    expect(body.enroll).toBeNull();
    expect(body.dataset.category).toBe('staff');
  });
});

/* ─────────────────────── the duplicate name ─────────────────────── */

describe('a name that is already enrolled stops the upload', () => {
  test('the refusal arrives as a refusal, with a code the page can act on', async () => {
    mockPost.mockRejectedValue(upstream(409, {
      detail: {
        detail: 'someone called Priya Sharma is already enrolled -- say whether this is the same person or a different one with the same name',
        code: 'PERSON_NAME_TAKEN',
      },
    }));

    const { err } = await call(ctrl.uploadFace, {
      body: { name: 'Priya Sharma' },
      file: PHOTO,
    });

    expect(err.statusCode).toBe(409);
    expect(err.code).toBe('PERSON_NAME_TAKEN');
    expect(err.message).toContain('Priya Sharma');
    // The thing it must NOT say.
    expect(err.message).not.toMatch(/offline|unreachable/i);
  });

  test('the operator’s answer is forwarded only once they have given it', async () => {
    mockPost.mockResolvedValue({ data: { ok: true, person_id: 'p1' } });

    await call(ctrl.uploadFace, { body: { name: 'Priya Sharma' }, file: PHOTO });
    expect(mockPost.mock.calls[0][1].getBuffer().toString('utf8'))
      .not.toContain('allow_duplicate_name');

    mockPost.mockClear();
    await call(ctrl.uploadFace, {
      body: { name: 'Priya Sharma', allow_duplicate_name: 'true' },
      file: PHOTO,
    });
    expect(mockPost.mock.calls[0][1].getBuffer().toString('utf8'))
      .toContain('allow_duplicate_name');
  });

  test('a watch level with no reason comes back as the sentence, not as an outage', async () => {
    mockPost.mockRejectedValue(upstream(422, {
      detail: 'a reason is required when putting someone on the watchlist or blacklist',
    }));

    const { err } = await call(ctrl.uploadFace, {
      body: { name: 'A B', watch_level: 'watchlist' },
      file: PHOTO,
    });

    expect(err.statusCode).toBe(422);
    expect(err.message).toContain('a reason is required');
  });

  test('a real outage is still reported as one, and is not mistaken for a refusal', async () => {
    // 500 is deliberately NOT in the passthrough set: the face service failing
    // is not an answer the operator can do anything with, and dressing it up as
    // one would have them editing a form that was never the problem.
    mockPost.mockRejectedValue(upstream(500, { detail: 'boom' }));

    const { err } = await call(ctrl.uploadFace, { body: { name: 'A B' }, file: PHOTO });

    expect(err.statusCode).toBe(502);
    expect(err.message).toMatch(/offline|unreachable/i);
    expect(err.message).not.toContain('boom');
  });
});

/* ─────────────────── adding a photo to someone on file ─────────────────── */

describe('adding a photo to a person who already exists', () => {
  test('it goes to that person’s gallery, by id', async () => {
    mockPost.mockResolvedValue({ data: { id: 'enr-1' } });

    const { body } = await call(ctrl.addPersonPhoto, {
      params: { personId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
      file: PHOTO,
    });

    expect(mockPost.mock.calls[0][0])
      .toContain('/persons/7c9e6679-7425-40de-944b-e07fc1f90ae7/enrollments');
    expect(body.success).toBe(true);
  });

  test('a person id cannot escape the path', async () => {
    mockPost.mockResolvedValue({ data: {} });
    await call(ctrl.addPersonPhoto, { params: { personId: '../tenants' }, file: PHOTO });
    expect(mockPost.mock.calls[0][0]).toContain('%2F');
    expect(mockPost.mock.calls[0][0]).not.toMatch(/\/tenants\/enrollments$/);
  });

  test('no photo is a 400, not a silent success', async () => {
    const { err } = await call(ctrl.addPersonPhoto, { params: { personId: 'p1' } });
    expect(err.statusCode).toBe(400);
    expect(mockPost).not.toHaveBeenCalled();
  });

  test('a face the service cannot use says so', async () => {
    mockPost.mockRejectedValue(upstream(422, { detail: 'no face found in the image' }));
    const { err } = await call(ctrl.addPersonPhoto, { params: { personId: 'p1' }, file: PHOTO });
    expect(err.statusCode).toBe(422);
    expect(err.message).toContain('no face found');
  });
});
