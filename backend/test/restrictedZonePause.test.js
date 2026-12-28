/**
 * Pausing a restricted zone, instead of deleting it to make it stop.
 *
 * `restricted_zones.enabled` is the pause, and everything below the UI already
 * honoured it: `isArmed()` is "enabled AND inside its arm window"
 * (zoneArming.js), the intrusion engine exits early on anything that is not
 * armed, both of its zone queries filter `enabled: true`, and the camera
 * selector therefore never asks for that camera's frames on the zone's behalf.
 * What was missing was a way for an operator to say so, and the two rules on
 * this side that a pause depends on.
 *
 * THE RULE WORTH READING FIRST, because it is the one a refactor would take
 * out as a redundant condition: `update` patches `enabled` ONLY when a boolean
 * arrives. Every other field in that handler is a partial update, so a client
 * renaming a zone or nudging its boundary sends no `enabled` at all -- and if
 * an absent key meant "live", a rename from a browser tab that loaded before
 * the pause would resume a zone nobody asked to resume, with nothing on screen
 * to say it had happened. The frontend half of that same property is pinned in
 * frontend/src/modules/occupancy/zone-setup/zone-pause.test.js.
 *
 * The second rule is the asymmetry around arming: a zone being RE-ENABLED goes
 * through the same two checks a new armed zone does -- the camera must have
 * something detecting people on it, and the account must have a restricted
 * zone licence free -- while pausing one goes through neither. Pausing cannot
 * create an obligation; resuming can.
 */

// ── fake tables ─────────────────────────────────────────────────────────────
// Shaped like zoneCameraName.test.js's, which exercises the same controller:
// `cameras` is filtered by the `where` the controller sends, and the zone row
// carries the `update` a Sequelize instance offers.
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
// How many zones are already ARMED on this camera. 0 is what makes the route
// ask for a licence, so each test states the number its own case needs.
let armedOnCamera = 0;
const mockZoneCount = jest.fn(async () => armedOnCamera);

jest.mock('../src/models', () => ({
  Camera: { findAll: (...a) => mockCameraFindAll(...a), findOne: (...a) => mockCameraFindOne(...a) },
  RestrictedZone: {
    findAll: (...a) => mockZoneFindAll(...a),
    findOne: (...a) => mockZoneFindOne(...a),
    create: (...a) => mockZoneCreate(...a),
    count: (...a) => mockZoneCount(...a),
  },
}));

const mockAssertLicence = jest.fn();
jest.mock('../src/services/entitlements.service', () => ({
  assertAiLicence: (...a) => mockAssertLicence(...a),
}));

// Whether the camera has anything detecting people on it. A zone is not a
// detector -- it subscribes to boxes somebody else publishes -- so a camera
// with neither producer cannot carry an armed zone.
let mockHasProducer = true;
jest.mock('../src/services/zoneProducer.service', () => ({
  zoneHasProducer: () => mockHasProducer,
  NO_PRODUCER_REASON: 'Nothing on this camera is detecting people yet.',
}));

// Whether the intrusion pipeline's cached list of armed cameras is fresh.
// Stale means a zone saved right now is not in it, so it is stored and not yet
// guarding -- which the route reports as a notice rather than a failure.
let mockArmedList = { stale: false, ids: [] };
jest.mock('../src/services/zoneIntrusion.service', () => ({
  armedListStatus: () => mockArmedList,
}));

const { list, create, update } = require('../src/controllers/restrictedZone.controller');

const USER = 'user-1';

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

/** One stored zone, as the table holds it. */
const storedZone = (overrides = {}) => {
  const row = {
    id: 'z-1',
    userId: USER,
    monitorId: 'mon-1',
    cameraName: 'Dock cam 2',
    name: 'Server room',
    enabled: true,
    alertOnEntry: true,
    priority: 'critical',
    ...overrides,
  };
  row.toJSON = () => ({ ...row, toJSON: undefined, update: undefined });
  row.update = jest.fn(async (patch) => { Object.assign(row, patch); return row; });
  return row;
};

/** The patch the handler wrote, or undefined if it never wrote one. */
const patchOf = (row) => row.update.mock.calls[0]?.[0];

beforeEach(() => {
  jest.clearAllMocks();
  cameras = [{ userId: USER, monitorId: 'mon-1', name: 'Dock cam 2', settings: {} }];
  zoneStore.length = 0;
  zoneStore.push(storedZone());
  armedOnCamera = 1;
  mockHasProducer = true;
  mockArmedList = { stale: false, ids: [] };
});

// ── pausing and resuming ────────────────────────────────────────────────────

test('a zone can be paused without being deleted, and keeps everything else', async () => {
  const res = await run(update, { params: { id: 'z-1' }, body: { enabled: false } });
  expect(patchOf(zoneStore[0])).toEqual(expect.objectContaining({ enabled: false }));
  expect(res.body.zone.enabled).toBe(false);
  // The point of a pause rather than a delete: the row is all still there.
  expect(res.body.zone.name).toBe('Server room');
  expect(res.body.zone.alertOnEntry).toBe(true);
});

test('a paused zone is resumed by the same field', async () => {
  zoneStore[0] = storedZone({ enabled: false });
  const res = await run(update, { params: { id: 'z-1' }, body: { enabled: true } });
  expect(res.body.zone.enabled).toBe(true);
});

test('EDITING A PAUSED ZONE DOES NOT RESUME IT', async () => {
  // The property this file exists for. A rename carries no `enabled`, and an
  // absent key must leave the column exactly as it is -- otherwise a tab that
  // loaded before the pause resumes the zone by renaming it.
  zoneStore[0] = storedZone({ enabled: false });
  const res = await run(update, { params: { id: 'z-1' }, body: { name: 'Server room B', dwellSec: 9 } });
  const patch = patchOf(zoneStore[0]);
  expect(patch).toEqual(expect.objectContaining({ name: 'Server room B' }));
  expect('enabled' in patch).toBe(false);
  expect(res.body.zone.enabled).toBe(false);
});

test('a live zone is not paused by an edit either', async () => {
  await run(update, { params: { id: 'z-1' }, body: { points: [{ x: 1, y: 2 }] } });
  expect('enabled' in patchOf(zoneStore[0])).toBe(false);
  expect(zoneStore[0].enabled).toBe(true);
});

test('a value that is not a boolean is ignored, never coerced', async () => {
  // "false" from a form-encoded client is truthy. Guessing at it is how a
  // caller comes to believe it paused a zone it did not.
  zoneStore[0] = storedZone({ enabled: true });
  await run(update, { params: { id: 'z-1' }, body: { enabled: 'false' } });
  expect('enabled' in patchOf(zoneStore[0])).toBe(false);
  expect(zoneStore[0].enabled).toBe(true);
});

// ── what pausing and resuming are allowed to cost ───────────────────────────

test('pausing asks nothing of the camera or the licence', async () => {
  mockHasProducer = false;             // the camera could not carry an armed zone
  armedOnCamera = 0;               // and this would be the licensed one
  await run(update, { params: { id: 'z-1' }, body: { enabled: false } });
  expect(mockAssertLicence).not.toHaveBeenCalled();
  expect(zoneStore[0].enabled).toBe(false);
});

test('resuming a zone on a blind camera is refused, with the switch to turn on', async () => {
  zoneStore[0] = storedZone({ enabled: false });
  mockHasProducer = false;
  // 409, not 400: the request is well formed and the operator is allowed to
  // make it -- the CAMERA is in a state that cannot carry an armed zone. The
  // message is what the UI shows, so it has to name the next step.
  await expect(run(update, { params: { id: 'z-1' }, body: { enabled: true } }))
    .rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('detecting people') });
  expect(zoneStore[0].enabled).toBe(false);     // and nothing moved
});

test('resuming the only zone on a camera spends the licence that arming it needs', async () => {
  zoneStore[0] = storedZone({ enabled: false });
  armedOnCamera = 0;               // nothing armed on this camera yet
  await run(update, { params: { id: 'z-1' }, body: { enabled: true } });
  expect(mockAssertLicence).toHaveBeenCalledWith(USER, 'restricted_zone', 1);
});

test('a zone that was already live is not re-checked by a save that leaves it live', async () => {
  mockHasProducer = false;
  armedOnCamera = 0;
  // An edit to a zone that is already armed. Re-running the arming checks here
  // would turn an ordinary rename into a 409 on a zone that is working.
  await run(update, { params: { id: 'z-1' }, body: { name: 'Server room B', enabled: true } });
  expect(mockAssertLicence).not.toHaveBeenCalled();
});

// ── creating ────────────────────────────────────────────────────────────────

test('a zone created paused arms nothing, and is charged for nothing', async () => {
  mockHasProducer = false;
  armedOnCamera = 0;
  await run(create, { body: { monitorId: 'mon-1', name: 'Server room', enabled: false } });
  expect(mockAssertLicence).not.toHaveBeenCalled();
  expect(mockZoneCreate).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
});

test('a zone created with nothing said about the flag is live', async () => {
  await run(create, { body: { monitorId: 'mon-1', name: 'Server room' } });
  expect(mockZoneCreate).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
});

// ── what the operator is told ───────────────────────────────────────────────

test('a resumed zone is told when it is stored but not guarding yet', async () => {
  // The pipeline reads a cached list of cameras carrying armed zones. While
  // that list cannot refresh, a zone switched back on is absent from it: the
  // row says live and nothing is watching for a few seconds. A zone being
  // re-enabled needs that sentence as much as a brand new one does.
  mockArmedList = { stale: true, ids: [] };
  zoneStore[0] = storedZone({ enabled: false });
  const res = await run(update, { params: { id: 'z-1' }, body: { enabled: true } });
  expect(res.body.notices).toHaveLength(1);
  expect(res.body.notices[0]).toMatch(/not guarding yet/);
});

test('pausing is never reported as "not guarding yet"', async () => {
  // It is not news that a zone the operator just switched off is not
  // guarding, and saying it would teach them to read past the sentence.
  mockArmedList = { stale: true, ids: [] };
  const res = await run(update, { params: { id: 'z-1' }, body: { enabled: false } });
  expect(res.body.notices).toEqual([]);
});

test('the list serves the flag, so a screen can show which zones are paused', async () => {
  zoneStore[0] = storedZone({ enabled: false });
  const zone = (await run(list, {})).body.zones[0];
  expect(zone.enabled).toBe(false);
});
