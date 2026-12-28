/**
 * What a restricted zone's camera is called.
 *
 * `restricted_zones.cameraName` is a copy of the camera's name, written when
 * the zone was saved and never refreshed. Two things follow, and both were
 * true before this change:
 *
 *   1. rename the camera and the copy keeps the old name for ever, so anything
 *      reading the column names a camera that no longer goes by that name --
 *      on a no-entry zone, where the name is how an operator finds the camera;
 *   2. the copy was whatever the client sent, and the zone editor sent the
 *      ZONE's name in that field, so the column held "Server room" (a zone)
 *      and not "Dock cam 2" (a camera).
 *
 * The column is KEPT, because a zone whose camera has been deleted holds the
 * only name anybody has left. These tests pin the three rules that make it a
 * fallback instead of a second truth:
 *
 *   - while the camera exists, the API answers with the camera's CURRENT name;
 *   - when the camera is gone, it answers with the stored copy and says so
 *     (`cameraPresent: false`), so a screen can mark it rather than implying
 *     the camera is still there;
 *   - no write ever overwrites the stored copy of a camera that is gone, and
 *     no migration rewrites the table -- a deleted camera's zone would be the
 *     row a backfill destroyed.
 *
 * Plus the two rules every camera-name lookup in this repo has to hold: ONE
 * query per response, and SCOPED TO THE CALLER (monitor_id is unique per user,
 * not globally, so an unscoped lookup leaks one tenant's camera name to
 * another). The same rules are written out in personTracker.controller.js.
 */

// ── fake tables ─────────────────────────────────────────────────────────────
//
// `cameras` is filtered by the `where` the controller sends, so a test can see
// whether the lookup was scoped; `zoneRow` is one restricted zone with the
// `update` a Sequelize instance offers.
let cameras = [];
const mockCameraFindAll = jest.fn(async ({ where = {} }) => cameras.filter((c) => (
  Object.entries(where).every(([k, v]) => (Array.isArray(v) ? v.includes(c[k]) : c[k] === v))
)));
const mockCameraFindOne = jest.fn(async ({ where = {} }) => cameras.find((c) => (
  Object.entries(where).every(([k, v]) => (Array.isArray(v) ? v.includes(c[k]) : c[k] === v))
)) || null);

const zoneStore = [];
const mockZoneFindAll = jest.fn(async () => zoneStore);
const mockZoneFindOne = jest.fn(async () => zoneStore[0] || null);
const mockZoneCreate = jest.fn(async (values) => ({ ...values, id: 'z-new', toJSON: () => ({ ...values, id: 'z-new' }) }));
const mockZoneCount = jest.fn(async () => 1);   // a camera already armed: no licence call

jest.mock('../src/models', () => ({
  Camera: { findAll: (...a) => mockCameraFindAll(...a), findOne: (...a) => mockCameraFindOne(...a) },
  RestrictedZone: {
    findAll: (...a) => mockZoneFindAll(...a),
    findOne: (...a) => mockZoneFindOne(...a),
    create: (...a) => mockZoneCreate(...a),
    count: (...a) => mockZoneCount(...a),
  },
}));
jest.mock('../src/services/entitlements.service', () => ({ assertAiLicence: jest.fn() }));
// The zone's producer check is not what these tests are about; a camera with a
// producer keeps the save path open.
jest.mock('../src/services/zoneProducer.service', () => ({
  zoneHasProducer: () => true,
  NO_PRODUCER_REASON: 'no producer',
}));
// `notices` asks this service whether the armed list is stale. It is not the
// subject here and must not reach the real timer-driven module.
jest.mock('../src/services/zoneIntrusion.service', () => ({
  armedListStatus: () => ({ stale: false, ids: [] }),
}));

const { list, create, update } = require('../src/controllers/restrictedZone.controller');

const USER = 'user-1';

// asyncHandler returns nothing, so the response is awaited through `json`, as
// every other controller test here does.
const run = (handler, req) => new Promise((resolve, reject) => {
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { resolve({ status: this.statusCode, body }); return this; },
  };
  handler(
    { user: { id: USER }, query: {}, params: {}, body: {}, ...req },
    res,
    (err) => (err ? reject(err) : resolve({ status: res.statusCode })),
  );
});

/** One stored zone, as the table holds it: with the copy taken at save time. */
const storedZone = (overrides = {}) => {
  const row = {
    id: 'z-1',
    userId: USER,
    monitorId: 'mon-1',
    cameraName: 'Dock cam 2',       // the name the camera had when it was saved
    name: 'Loading bay',
    enabled: true,
    priority: 'high',
    ...overrides,
  };
  row.toJSON = () => ({ ...row, toJSON: undefined, update: undefined });
  row.update = jest.fn(async (patch) => { Object.assign(row, patch); return row; });
  return row;
};

beforeEach(() => {
  jest.clearAllMocks();
  cameras = [{ userId: USER, monitorId: 'mon-1', name: 'Dock cam 2', settings: {} }];
  zoneStore.length = 0;
  zoneStore.push(storedZone());
});

// ── reading a zone ──────────────────────────────────────────────────────────

test('renaming the camera renames it on the zone', async () => {
  cameras[0].name = 'Loading bay cam';          // renamed after the zone was saved
  const res = await run(list, {});
  expect(res.body.zones[0].cameraName).toBe('Loading bay cam');
  expect(res.body.zones[0].cameraPresent).toBe(true);
});

test('the stored copy is never served while the camera exists', async () => {
  cameras[0].name = 'Loading bay cam';
  const res = await run(list, {});
  // The old copy is still in the row -- it is the fallback, not a thing to
  // delete -- but nothing serves it as the camera's name.
  expect(res.body.zones[0].cameraName).not.toBe('Dock cam 2');
});

test('a deleted camera leaves the zone readable, and says the name is the saved one', async () => {
  cameras = [];                                  // the camera row is gone
  const res = await run(list, {});
  const zone = res.body.zones[0];
  expect(zone.name).toBe('Loading bay');         // the zone is still readable
  expect(zone.cameraName).toBe('Dock cam 2');    // named, not reduced to a key
  expect(zone.cameraPresent).toBe(false);        // and marked as the saved name
});

test('a zone saved before this column was filled is simply unnamed, never the monitor id', async () => {
  cameras = [];
  zoneStore[0] = storedZone({ cameraName: null });
  const zone = (await run(list, {})).body.zones[0];
  expect(zone.cameraName).toBeNull();
  expect(zone.cameraPresent).toBe(false);
});

test('one camera query for the whole list, however many zones', async () => {
  zoneStore.push(storedZone({ id: 'z-2', monitorId: 'mon-2' }), storedZone({ id: 'z-3' }));
  cameras.push({ userId: USER, monitorId: 'mon-2', name: 'Gate cam', settings: {} });
  const res = await run(list, {});
  expect(mockCameraFindAll).toHaveBeenCalledTimes(1);
  expect(res.body.zones.map((z) => z.cameraName)).toEqual(['Dock cam 2', 'Gate cam', 'Dock cam 2']);
});

test('the camera lookup is scoped to the caller', async () => {
  await run(list, {});
  // monitor_id is unique per user, not globally: an unscoped lookup would hand
  // this account another tenant's camera name.
  expect(mockCameraFindAll).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ userId: USER }),
  }));
});

test('another account holding the same monitor id cannot name this zone', async () => {
  cameras = [{ userId: 'someone-else', monitorId: 'mon-1', name: 'Their vault cam', settings: {} }];
  const zone = (await run(list, {})).body.zones[0];
  expect(zone.cameraName).toBe('Dock cam 2');    // this account's own saved copy
  expect(zone.cameraPresent).toBe(false);
});

// ── writing a zone ──────────────────────────────────────────────────────────

test('a new zone stores the camera name, not what the client called it', async () => {
  cameras[0].name = 'Loading bay cam';
  const res = await run(create, {
    // What the zone editor actually sent: the ZONE's name in the camera field.
    body: { monitorId: 'mon-1', name: 'Loading bay', cameraName: 'Loading bay' },
  });
  expect(mockZoneCreate).toHaveBeenCalledWith(expect.objectContaining({ cameraName: 'Loading bay cam' }));
  expect(res.body.zone.cameraName).toBe('Loading bay cam');
  expect(res.body.zone.cameraPresent).toBe(true);
});

test('with no camera row to ask, a new zone keeps the only name it was given', async () => {
  cameras = [];
  await run(create, { body: { monitorId: 'mon-1', name: 'Loading bay', cameraName: 'Dock cam 2', enabled: false } });
  expect(mockZoneCreate).toHaveBeenCalledWith(expect.objectContaining({ cameraName: 'Dock cam 2' }));
});

test('saving a zone refreshes the stored copy from the camera', async () => {
  cameras[0].name = 'Loading bay cam';
  const res = await run(update, { params: { id: 'z-1' }, body: { name: 'Loading bay' } });
  expect(zoneStore[0].update).toHaveBeenCalledWith(expect.objectContaining({ cameraName: 'Loading bay cam' }));
  expect(res.body.zone.cameraName).toBe('Loading bay cam');
});

test('saving a zone whose camera is gone does not touch the stored copy', async () => {
  cameras = [];
  const res = await run(update, {
    params: { id: 'z-1' },
    // A client editing such a zone sends whatever its own stale list says --
    // for a deleted camera, usually the monitor id itself.
    body: { name: 'Loading bay', cameraName: 'mon-1' },
  });
  const patch = zoneStore[0].update.mock.calls[0][0];
  expect(patch).not.toHaveProperty('cameraName');
  expect(zoneStore[0].cameraName).toBe('Dock cam 2');
  expect(res.body.zone.cameraName).toBe('Dock cam 2');
  expect(res.body.zone.cameraPresent).toBe(false);
});

test('a save that changes nothing about the name does not write the column', async () => {
  const res = await run(update, { params: { id: 'z-1' }, body: { priority: 'critical' } });
  expect(zoneStore[0].update.mock.calls[0][0]).not.toHaveProperty('cameraName');
  expect(res.body.zone.cameraName).toBe('Dock cam 2');
});
