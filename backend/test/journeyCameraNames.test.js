/**
 * Which camera a journey stop is named after.
 *
 * The AI face service keeps its OWN camera table and fills it in itself: when
 * AI is switched on for a monitor it inserts a row with the monitor id in both
 * the code and the NAME column, and never updates the name again. So it has
 * never held a camera's name, and it used to paper over that by numbering the
 * cameras of each response — "Camera 01", "Camera 02", in the order they
 * happened to appear. Those numbers were not the operator's camera numbers and
 * changed between two journeys of the same person.
 *
 * The name lives in THIS database. It is resolved here, where the answer
 * leaves, and four things have to hold — each of which fails quietly:
 *
 *   1. the name on the stop is the one from the `cameras` table;
 *   2. the lookup is SCOPED TO THE CALLER. `monitor_id` is unique per user,
 *      not globally (the unique index is user_id + monitor_id), so two
 *      accounts can hold the same id. An unscoped join hands one tenant the
 *      other's camera name — a disclosure, and worse than no name at all;
 *   3. a camera this account no longer has gets NO name, so the page says
 *      "Unnamed camera". Not the monitor id, which is a database key, and not
 *      an empty string, which renders as a blank label;
 *   4. ONE camera query per response, however many stops the journey has.
 */

// ── fake cameras table: filtered by the `where` the controller sends ─────────
//
// A row here is a camera with, optionally, the recorder it is a channel of
// (`groupName`) and the site that recorder sits under (`siteName`) -- the
// same two hops the real query makes. The stub honours the `include` it is
// given rather than always answering with them, so a test can see whether the
// controller actually asked for the place.
const cameras = [];
const mockFindAll = jest.fn(async ({ where = {}, include = [] }) => {
  const match = (row, w) => Object.entries(w).every(([k, v]) => (
    Array.isArray(v) ? v.includes(row[k]) : row[k] === v
  ));
  const groupJoin = include.find((i) => i.as === 'group') || null;
  const wantsSite = (groupJoin?.include || []).some((i) => i.as === 'site');
  return cameras.filter((c) => match(c, where)).map((c) => ({
    monitorId: c.monitorId,
    name: c.name,
    group: groupJoin && c.groupName
      ? { name: c.groupName, site: wantsSite && c.siteName ? { name: c.siteName } : null }
      : null,
  }));
});

jest.mock('../src/models', () => ({
  AIEvent: {}, Camera: { findAll: (...a) => mockFindAll(...a) }, CameraGroup: {}, RestrictedZone: {}, Site: {},
}));
jest.mock('../src/services/entitlements.service', () => ({
  assertAiLicence: jest.fn(), assertFeature: jest.fn(), getAiEntitledUserIds: jest.fn(),
}));
jest.mock('../src/config/redis', () => ({ getClient: () => null }));

const mockGet = jest.fn();
// Every WRITE the gateway could make to the face service lands here. The
// place is read-only by design, so this stays at zero in the tests below.
const mockPost = jest.fn();
const mockPut = jest.fn();
jest.mock('axios', () => ({
  get: (...a) => mockGet(...a),
  post: (...a) => mockPost(...a),
  put: (...a) => mockPut(...a),
  patch: jest.fn(),
  create: () => ({ get: jest.fn(), post: jest.fn() }),
}));

const ctrl = require('../src/controllers/ai.controller');
const { attachCameraNames } = require('../src/controllers/personTracker.controller');

const MON_A = '04b149863bc7441cafee03b7';
const MON_B = '7f2c118e9a43420db6ee55c1';

beforeEach(() => {
  jest.clearAllMocks();
  cameras.length = 0;
});

/** Run a proxy handler; resolves with the JSON body it sent. */
function call(handler, { query = {}, user = { id: 'owner-1' } } = {}) {
  return new Promise((resolve, reject) => {
    const res = { status() { return this; }, json(body) { resolve(body); return this; } };
    Promise.resolve(handler({ query, user }, res, (err) => resolve({ err }))).catch(reject);
  });
}

/** A stop as /journey/map now sends them: a key, and no name. */
const stop = (code, at = '2026-12-21T16:06:15Z') => ({
  camera_id: `cam-${code}`, camera_code: code, camera_name: null,
  zone: null, first_seen_at: at, last_seen_at: at, event_count: 1,
});

describe('a stop is named from this database', () => {
  test('a journey over two cameras takes both names, and the place beside them', async () => {
    cameras.push(
      { userId: 'owner-1', monitorId: MON_A, name: 'Main Gate - CAM 01', groupName: 'Office 13' },
      { userId: 'owner-1', monitorId: MON_B, name: 'Reception - CAM 02', groupName: 'Office 13' },
    );
    mockGet.mockResolvedValue({ data: { stops: [stop(MON_A), stop(MON_B)], timeline: [] } });

    const body = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });

    expect(body.stops.map((s) => s.camera_name)).toEqual(['Main Gate - CAM 01', 'Reception - CAM 02']);
    // `label` is what the route map prints on the stop. It is written from the
    // same value, so the card and the table can never name two cameras.
    expect(body.stops.map((s) => s.label)).toEqual(['Main Gate - CAM 01', 'Reception - CAM 02']);
    expect(body.stops.map((s) => s.camera_place)).toEqual(['Office 13', 'Office 13']);
    // The key still travels: the playback deep link is built from it.
    expect(body.stops.map((s) => s.camera_code)).toEqual([MON_A, MON_B]);
  });

  test('the timeline is named too, from the same single query', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Main Gate - CAM 01' });
    mockGet.mockResolvedValue({
      data: { stops: [stop(MON_A)], timeline: [{ camera_code: MON_A, camera_name: null }] },
    });

    const body = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });

    expect(body.timeline[0].camera_name).toBe('Main Gate - CAM 01');
    expect(mockFindAll).toHaveBeenCalledTimes(1);
  });

  test('a camera with no group still gets its name', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Spare Cam' });
    mockGet.mockResolvedValue({ data: { stops: [stop(MON_A)] } });

    const body = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });

    expect(body.stops[0].camera_name).toBe('Spare Cam');
    expect(body.stops[0]).not.toHaveProperty('camera_place');
  });
});

/**
 * Where the stop happened.
 *
 * The place is NOT stored on the journey, on the face service's camera row or
 * anywhere else: it is read, on every response, out of the two tables the
 * operator already edits -- the recorder a camera is a channel of, and the
 * site that recorder sits under. That is the whole reason this is reversible.
 * Move a camera to another recorder and its next journey says so, with no
 * migration and nothing to backfill.
 *
 * The chain (site, else recorder) is the one the person tracker walks on the
 * client for the SAME sightings. If the two ever stop matching, one person's
 * two screens name two different places for one appearance, and an operator
 * has no way to tell that from two different people.
 */
describe('where the stop happened', () => {
  test('a camera moved to another recorder reports the new one, next journey', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Main Gate - CAM 01', groupName: 'Office 13' });
    mockGet.mockImplementation(async () => ({ data: { stops: [stop(MON_A)] } }));

    const before = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });
    expect(before.stops[0].camera_place).toBe('Office 13');

    // The operator re-groups the camera in Camera Setup. Nothing else happens:
    // no write to the face service, no job, no backfill of past journeys.
    cameras[0].groupName = 'Warehouse A';

    const after = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });
    expect(after.stops[0].camera_place).toBe('Warehouse A');
    // Two journeys, two reads of the face service, and NOT ONE write to it.
    // That is what makes the move reversible: the face service never held a
    // copy of the place, so there is nothing there to go stale or to undo.
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
  });

  test('a recorder under a site is named by the site, as the person tracker names it', async () => {
    // The person tracker maps a camera to group.siteId -> the site's name, and
    // falls back to the recorder's own name. Both halves, in one journey.
    cameras.push(
      { userId: 'owner-1', monitorId: MON_A, name: 'Main Gate - CAM 01', groupName: 'NVR 1', siteName: 'HQ' },
      { userId: 'owner-1', monitorId: MON_B, name: 'Reception - CAM 02', groupName: 'NVR 2' },
    );
    mockGet.mockResolvedValue({ data: { stops: [stop(MON_A), stop(MON_B)] } });

    const body = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });

    expect(body.stops.map((s) => s.camera_place)).toEqual(['HQ', 'NVR 2']);
  });

  test('a camera on no recorder gets no place field — not an empty one', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Spare Cam' });
    mockGet.mockResolvedValue({ data: { stops: [stop(MON_A)] } });

    const body = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });

    // Absent, so the page can say "No site set" and offer the control that
    // sets it. '' would render as a place with no name; a placeholder string
    // would read as a place somebody chose.
    expect(body.stops[0]).not.toHaveProperty('camera_place');
    expect(Object.values(body.stops[0])).not.toContain('');
  });

  test('the place costs no query of its own, however many stops there are', async () => {
    cameras.push(
      { userId: 'owner-1', monitorId: MON_A, name: 'Main Gate', groupName: 'NVR 1', siteName: 'HQ' },
      { userId: 'owner-1', monitorId: MON_B, name: 'Reception', groupName: 'NVR 1', siteName: 'HQ' },
    );
    const stops = Array.from({ length: 40 }, (_, i) => (
      stop(i % 2 ? MON_A : MON_B, `2026-12-21T16:${String(i).padStart(2, '0')}:00Z`)
    ));
    mockGet.mockResolvedValue({ data: { stops, timeline: [] } });

    const body = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });

    expect(mockFindAll).toHaveBeenCalledTimes(1);
    expect(body.stops.every((s) => s.camera_place === 'HQ')).toBe(true);
    // The name and the place come back together, in one statement, down the
    // joins. A second query per stop would make a long journey cost more the
    // further the person walked.
    const [args] = mockFindAll.mock.calls[0];
    const group = args.include.find((i) => i.as === 'group');
    expect(group.required).toBe(false);
    expect(group.include[0]).toMatchObject({ as: 'site', required: false });
  });
});

describe('the lookup belongs to the caller', () => {
  test('the same monitor id in two accounts resolves to each caller\'s own camera', async () => {
    // Legitimately the same id twice: the unique index is user_id + monitor_id.
    cameras.push(
      { userId: 'owner-1', monitorId: MON_A, name: 'Ours - Main Gate' },
      { userId: 'owner-2', monitorId: MON_A, name: 'Theirs - Loading Bay' },
    );
    // A FRESH payload per call: the handler names the stops in place, so one
    // shared object would have the second answer overwrite the first and the
    // test would pass whatever the scoping did.
    mockGet.mockImplementation(async () => ({ data: { stops: [stop(MON_A)] } }));

    const mine = await call(ctrl.journeyMap, { query: { person_id: 'p1' }, user: { id: 'owner-1' } });
    const theirs = await call(ctrl.journeyMap, { query: { person_id: 'p1' }, user: { id: 'owner-2' } });

    expect(mine.stops[0].camera_name).toBe('Ours - Main Gate');
    expect(theirs.stops[0].camera_name).toBe('Theirs - Loading Bay');
    // The whole fix, in the `where`: without userId the first row wins for
    // everybody, and which one that is depends on insert order.
    expect(mockFindAll.mock.calls[0][0].where).toMatchObject({ userId: 'owner-1' });
    expect(mockFindAll.mock.calls[1][0].where).toMatchObject({ userId: 'owner-2' });
  });

  test('no signed-in account names nothing, rather than asking unscoped', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Main Gate' });
    mockGet.mockResolvedValue({ data: { stops: [stop(MON_A)] } });

    const body = await call(ctrl.journeyMap, { query: { person_id: 'p1' }, user: {} });

    expect(body.stops[0]).not.toHaveProperty('camera_name');
    expect(mockFindAll).not.toHaveBeenCalled();
  });
});

describe('a camera this account no longer has', () => {
  test('gets no name at all — not the monitor id, not an empty string', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Main Gate - CAM 01' });
    // MON_B was deleted from Camera Setup; the AI still has its own row for it.
    mockGet.mockResolvedValue({
      data: { stops: [stop(MON_A), stop(MON_B)], timeline: [] },
    });

    const body = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });
    const gone = body.stops[1];

    expect(gone).not.toHaveProperty('camera_name');
    expect(gone).not.toHaveProperty('label');
    expect(gone).not.toHaveProperty('camera_place');
    // Absent, so the page prints "Unnamed camera". Both of the near misses are
    // worse: the id reads as an answer, '' renders as a blank label.
    expect(Object.values(gone)).not.toContain('');
    expect(gone.camera_code).toBe(MON_B);
  });

  test('a name the AI service invented for itself is removed, never kept', async () => {
    // Defence in depth: the face service is not supposed to send a name any
    // more, but if an older build does, this account's table is the only
    // authority on what its cameras are called.
    mockGet.mockResolvedValue({
      data: { stops: [{ ...stop(MON_A), camera_name: 'Camera 01', label: 'Camera 01' }] },
    });

    const body = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });

    expect(body.stops[0]).not.toHaveProperty('camera_name');
    expect(body.stops[0]).not.toHaveProperty('label');
  });
});

describe('what the page costs', () => {
  test('one camera query, however many stops the journey has', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Main Gate' });
    const stops = Array.from({ length: 40 }, (_, i) => stop(i % 2 ? MON_A : MON_B, `2026-12-21T16:${String(i).padStart(2, '0')}:00Z`));
    mockGet.mockResolvedValue({ data: { stops, timeline: stops.map((s) => ({ ...s })) } });

    await call(ctrl.journeyMap, { query: { person_id: 'p1' } });

    // Eighty rows, two distinct cameras, ONE query — and the ids are deduped,
    // so the IN list is the cameras visited, not the stops made.
    expect(mockFindAll).toHaveBeenCalledTimes(1);
    expect(mockFindAll.mock.calls[0][0].where.monitorId).toEqual([MON_B, MON_A]);
  });

  test('a journey with no stops asks the database nothing', async () => {
    mockGet.mockResolvedValue({ data: { stops: [], timeline: [] } });
    await call(ctrl.journeyMap, { query: { person_id: 'p1' } });
    expect(mockFindAll).not.toHaveBeenCalled();
  });
});

describe('two searches agree about the cameras they share', () => {
  test('a camera is named the same in every response it appears in', async () => {
    cameras.push(
      { userId: 'owner-1', monitorId: MON_A, name: 'Main Gate - CAM 01' },
      { userId: 'owner-1', monitorId: MON_B, name: 'Reception - CAM 02' },
    );
    // Two windows that share both cameras and meet them in opposite orders.
    // The AI service used to number the cameras of each answer in the order it
    // met them, so the same camera was "Camera 01" in one search and "Camera
    // 02" in the next, and comparing a morning journey with an afternoon one
    // compared two numberings rather than two journeys.
    mockGet
      .mockImplementationOnce(async () => ({ data: { stops: [stop(MON_B), stop(MON_A)] } }))
      .mockImplementationOnce(async () => ({ data: { stops: [stop(MON_A), stop(MON_B)] } }));

    const morning = await call(ctrl.journeyMap, { query: { person_id: 'p1', since_hours: '2' } });
    const afternoon = await call(ctrl.journeyMap, { query: { person_id: 'p1', since_hours: '24' } });

    const named = (body) => Object.fromEntries(body.stops.map((s) => [s.camera_code, s.camera_name]));
    expect(named(morning)).toEqual(named(afternoon));
    expect(named(morning)).toEqual({
      [MON_A]: 'Main Gate - CAM 01',
      [MON_B]: 'Reception - CAM 02',
    });
  });

  test('and a camera missing from one window is still unnamed in both', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Main Gate - CAM 01' });
    mockGet
      .mockImplementationOnce(async () => ({ data: { stops: [stop(MON_A), stop(MON_B)] } }))
      .mockImplementationOnce(async () => ({ data: { stops: [stop(MON_B)] } }));

    const wide = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });
    const narrow = await call(ctrl.journeyMap, { query: { person_id: 'p1' } });

    // Whether it shares the answer with a named camera or appears alone, the
    // deleted camera reads the same way: no name. Under the allocator it was
    // "Camera 02" in the first answer and "Camera 01" in the second.
    expect(wide.stops[1]).not.toHaveProperty('camera_name');
    expect(narrow.stops[0]).not.toHaveProperty('camera_name');
  });
});

describe('the same resolver, used directly', () => {
  test('two arrays of one response share a single query', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Main Gate' });
    const candidates = [{ camera_code: MON_A }];
    const blocks = [{ camera_code: MON_A }];

    await attachCameraNames([...candidates, ...blocks], 'owner-1');

    expect(mockFindAll).toHaveBeenCalledTimes(1);
    expect(candidates[0].camera_name).toBe('Main Gate');
    expect(blocks[0].camera_name).toBe('Main Gate');
  });

  test('map.json pins are named in their own field', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Main Gate' });
    const pins = [{ camera_code: MON_A, name: MON_A }, { camera_code: MON_B, name: MON_B }];

    await attachCameraNames(pins, 'owner-1', ['name', 'camera_name']);

    expect(pins[0].name).toBe('Main Gate');
    // The AI's own `name` for the pin was the monitor id. It goes.
    expect(pins[1]).not.toHaveProperty('name');
  });

  test('a row with no camera code is left alone rather than guessed at', async () => {
    cameras.push({ userId: 'owner-1', monitorId: MON_A, name: 'Main Gate' });
    const rows = [{ camera_code: MON_A }, { camera_id: 'cam-x' }];

    await attachCameraNames(rows, 'owner-1');

    expect(rows[0].camera_name).toBe('Main Gate');
    expect(rows[1]).not.toHaveProperty('camera_name');
  });
});
