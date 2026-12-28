/**
 * What the journey search proxy forwards, and what it names.
 *
 * The controller is thin, which is exactly why these two things break quietly.
 *
 * 1. The grouping fields (group/gap_sec/page/page_size) are forwarded from a
 *    list. A field missing from that list does not fail — smart-cam-ai simply
 *    defaults it, so the operator gets an ungrouped day with no error anywhere.
 *    The first tests pin the list, and pin that nothing is invented when the
 *    caller asks for nothing (live mode polls this route and must keep getting
 *    the flat response).
 *
 * 2. Camera names are attached from MySQL, which is authoritative — scoped to
 *    the caller, because monitor_id is unique per USER and not globally. A
 *    grouped response carries blocks AND the page's raw records; naming only
 *    the records would leave every block card showing a raw monitor_id. A
 *    camera this account does not have gets NO name, so the page says
 *    "Unnamed camera" rather than printing the id as though it answered the
 *    question.
 */
const mockPost = jest.fn();
jest.mock('axios', () => ({
  create: () => ({ post: (...a) => mockPost(...a), get: jest.fn() }),
}));
jest.mock('../src/models', () => ({ Camera: { findAll: jest.fn() } }));
jest.mock('../src/utils/aiTenant', () => ({ aiAuthHeader: () => ({ Authorization: 'Bearer t' }) }));

const { Camera } = require('../src/models');
const pt = require('../src/controllers/personTracker.controller');

// The controller exports [multerMiddleware, handler]; only the handler is under
// test — the upload itself is multer's job, so the file is faked.
const handler = pt.search[pt.search.length - 1];

// asyncHandler returns undefined, so there is nothing to await: resolve when
// the handler answers, and reject if it hands Express an error instead.
function run(body, { upstream = {} } = {}) {
  mockPost.mockResolvedValue({ data: upstream });
  const req = {
    body,
    file: { buffer: Buffer.from('jpg'), originalname: 'face.jpg', mimetype: 'image/jpeg' },
    user: { id: 7 },
  };
  return new Promise((resolve, reject) => {
    const res = { status: jest.fn(() => res), json: jest.fn(() => resolve({ res })) };
    handler(req, res, (e) => reject(e || new Error('next() with no error')));
  });
}

/** As run(), without a photo — the query_id path. */
function runNoFile(body, { upstream = {} } = {}) {
  mockPost.mockResolvedValue({ data: upstream });
  return new Promise((resolve, reject) => {
    const res = { status: jest.fn(() => res), json: jest.fn(() => resolve({ res })) };
    handler({ body, file: null, user: { id: 7 } }, res,
            (e) => reject(e || new Error('next() with no error')));
  });
}

/** The form fields the controller actually appended, as a plain object. */
function sentFields() {
  const fd = mockPost.mock.calls[0][1];
  const out = {};
  // form-data keeps its parts on a private buffer list; read the serialised
  // body rather than reaching into internals.
  const body = fd.getBuffer().toString('utf8');
  for (const m of body.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)/g)) out[m[1]] = m[2];
  return out;
}

beforeEach(() => {
  jest.clearAllMocks();
  Camera.findAll.mockResolvedValue([]);
});

describe('journey search passthrough', () => {
  test('forwards every grouping field the caller sent', async () => {
    await run({
      window_start: '2026-12-01T00:00:00Z',
      window_end: '2026-12-02T00:00:00Z',
      min_similarity: '0.6',
      group: 'true',
      gap_sec: '300',
      page: '2',
      page_size: '50',
    });
    const sent = sentFields();
    expect(sent.group).toBe('true');
    expect(sent.gap_sec).toBe('300');
    expect(sent.page).toBe('2');
    expect(sent.page_size).toBe('50');
    // the fields that already worked still do
    expect(sent.min_similarity).toBe('0.6');
    expect(sent.window_start).toBe('2026-12-01T00:00:00Z');
  });

  test('invents nothing when the caller asks for nothing', async () => {
    // Live mode's request. A default of group=true here would silently change
    // the shape it reads every three seconds.
    await run({});
    const sent = sentFields();
    for (const k of ['group', 'gap_sec', 'page', 'page_size']) {
      expect(sent).not.toHaveProperty(k);
    }
  });

  test('an empty string is not forwarded as a value', async () => {
    await run({ group: '', gap_sec: '' });
    const sent = sentFields();
    expect(sent).not.toHaveProperty('group');
    expect(sent).not.toHaveProperty('gap_sec');
  });

  test('names the cameras on blocks as well as on raw records, in one query', async () => {
    Camera.findAll.mockResolvedValue([{ monitorId: 'GATE-01', name: 'Main Gate' }]);
    const { res } = await run(
      { group: 'true' },
      {
        upstream: {
          blocks: [{ camera_code: 'GATE-01' }],
          candidates: [{ camera_code: 'GATE-01' }],
        },
      },
    );
    const sent = res.json.mock.calls[0][0];
    expect(sent.blocks[0].camera_name).toBe('Main Gate');
    expect(sent.candidates[0].camera_name).toBe('Main Gate');
    // Blocks and records are named together: two arrays, ONE naming query.
    // (The other call this route makes is the camera scoping BEFORE the search
    // — it picks which cameras to search, not what they are called.)
    const naming = Camera.findAll.mock.calls.filter(([a]) => a.where?.monitorId);
    expect(naming).toHaveLength(1);
    // Scoped to the caller. monitor_id is unique per user, not globally, so an
    // unscoped lookup can answer with another account's camera name.
    expect(naming[0][0].where).toMatchObject({ userId: 7 });
  });

  test('an unknown camera gets NO name — not its raw code, not a stale upstream one', async () => {
    // Was: the raw code. A monitor id is a database key; printed where a name
    // belongs it reads as an answer to "which camera was that" and travels
    // into exported reports. Absent is what makes the page say "Unnamed
    // camera", which is the truth about a camera we cannot find.
    Camera.findAll.mockResolvedValue([]);
    const { res } = await run(
      { group: 'true' },
      { upstream: { blocks: [{ camera_code: 'GONE-09', camera_name: 'office 13 - Camera 03' }] } },
    );
    const block = res.json.mock.calls[0][0].blocks[0];
    expect(block).not.toHaveProperty('camera_name');
    expect(block.camera_code).toBe('GONE-09');
  });

  test('forwards a query_id and sends no file with it', async () => {
    // A query_id search has no photo to send: the service already holds the
    // vector. Appending an empty file part would have it refuse the request.
    await runNoFile({ query_id: 'abc-123' });
    const sent = sentFields();
    expect(sent.query_id).toBe('abc-123');
    expect(sent).not.toHaveProperty('file');
  });

  test('a search with neither a photo nor a query_id is refused here', async () => {
    await expect(runNoFile({})).rejects.toThrow(/photo or query_id required/i);
    expect(mockPost).not.toHaveBeenCalled();
  });

  test('a flat response without blocks still passes through', async () => {
    const { res } = await run({}, { upstream: { candidates: [], total_matched: 0 } });
    expect(res.json).toHaveBeenCalledWith({ candidates: [], total_matched: 0 });
  });
});


describe('journey query creation', () => {
  const createHandler = pt.createQuery[pt.createQuery.length - 1];

  function create(file) {
    mockPost.mockResolvedValue({ data: { query_id: 'q1', expires_in_sec: 1800 } });
    return new Promise((resolve, reject) => {
      const res = { status: jest.fn(() => res), json: jest.fn(() => resolve({ res })) };
      createHandler({ body: {}, file, user: { id: 7 } }, res,
                    (e) => reject(e || new Error('next() with no error')));
    });
  }

  test('posts the photo upstream once and returns the id', async () => {
    const { res } = await create({
      buffer: Buffer.from('jpg'), originalname: 'face.jpg', mimetype: 'image/jpeg',
    });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost.mock.calls[0][0]).toBe('/journey/query');
    expect(res.json).toHaveBeenCalledWith({ query_id: 'q1', expires_in_sec: 1800 });
  });

  test('refuses a request with no photo', async () => {
    await expect(create(null)).rejects.toThrow(/face photo required/i);
    expect(mockPost).not.toHaveBeenCalled();
  });
});

// ── the query route's schema (CLAUDE.md: a new route that takes a body) ──────
describe('query route validation', () => {
  const schema = require('../src/validations/personTracker.validation').createQuery;

  test('an empty body passes — the route carries a file, not fields', () => {
    const { error } = schema.validate({}, { abortEarly: false, stripUnknown: true });
    expect(error).toBeUndefined();
  });

  test('stray fields are dropped rather than forwarded upstream', () => {
    // The real effect of the schema. Nothing should be able to smuggle a field
    // that a later version of the upstream route might start reading.
    const { error, value } = schema.validate(
      { tenant_id: 'someone-else', min_similarity: 0.1 },
      { abortEarly: false, stripUnknown: true },
    );
    expect(error).toBeUndefined();
    expect(value).toEqual({});
  });

  test('the schema is wired after multer, not before it', () => {
    // A validate() placed in the route file would run before the multipart body
    // was parsed: req.body would be {} and any schema would pass, which looks
    // like validation and is not. Pinned because moving it to the route file is
    // exactly the "tidy-up" that would silently disable it.
    const createQuery = require('../src/controllers/personTracker.controller').createQuery;
    expect(Array.isArray(createQuery)).toBe(true);
    expect(createQuery.length).toBeGreaterThanOrEqual(3);
  });

  test('/search has no schema, deliberately', () => {
    // The rule's second half: a schema stricter than what the frontend already
    // sends turns a working request into a 400. The AI service bounds the
    // grouping fields instead.
    const schemas = require('../src/validations/personTracker.validation');
    expect(Object.keys(schemas)).toEqual(['createQuery']);
  });
});
