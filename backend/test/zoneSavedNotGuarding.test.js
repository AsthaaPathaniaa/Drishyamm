/**
 * A zone that is SAVED but not yet GUARDING says so.
 *
 * The intrusion pipeline reads a cached list of cameras carrying armed zones
 * (zoneIntrusion.service.js). While that list cannot refresh -- a database
 * outage -- the fail-safe there keeps serving the last good one, so every
 * EXISTING zone keeps working. A zone created during the outage is in the
 * database and absent from that list, so its camera is sent no overlay boxes
 * and the zone cannot fire until the refresh succeeds.
 *
 * The save is NOT refused: the gap closes itself, usually within seconds,
 * because the service does not reset its refresh clock on failure. Losing an
 * operator's work over a fault that clears itself would be the worse trade.
 *
 * What was missing is that nobody was told. A zone not yet in force looked
 * exactly like one that is -- the same "Saved" -- which is the same silent
 * state this whole area of the code has been fixing. So the route returns a
 * `notice`, and the zone editor shows it instead of a bare tick.
 */

jest.mock('../src/models', () => ({
  Camera: { findOne: jest.fn() },
  RestrictedZone: { count: jest.fn(), create: jest.fn(), findOne: jest.fn() },
}));
jest.mock('../src/services/entitlements.service', () => ({ assertAiLicence: jest.fn() }));
jest.mock('../src/services/zoneIntrusion.service', () => ({ armedListStatus: jest.fn() }));

const { Camera, RestrictedZone } = require('../src/models');
const { armedListStatus } = require('../src/services/zoneIntrusion.service');
const { create, update } = require('../src/controllers/restrictedZone.controller');

const req = (body = {}, params = {}) => ({ user: { id: 'owner-1' }, body, params });

/** Resolves on whichever exit the handler takes -- see restrictedZoneProducer. */
function run(handler, request) {
  const out = { statusCode: null, body: null };
  let err = null;
  let settle;
  const answered = new Promise((resolve) => { settle = resolve; });
  const response = {
    status(code) { out.statusCode = code; return response; },
    json(payload) { out.body = payload; settle(); return response; },
  };
  handler(request, response, (e) => { err = e; settle(); });
  return answered.then(() => ({ response: out, err }));
}

const NEW_ZONE = { monitorId: 'cam-new', name: 'Server room' };

beforeEach(() => {
  jest.clearAllMocks();
  // A camera with a producer and a licence already spent, so nothing else in
  // the route can refuse: these tests are only about the notice.
  Camera.findOne.mockResolvedValue({ id: 'cam-id', settings: { ai: { enabled: true, mode: 'continuous', faceRecognition: true } } });
  RestrictedZone.count.mockResolvedValue(1);
  RestrictedZone.create.mockImplementation(async (row) => ({ ...row, id: 'z1' }));
  armedListStatus.mockReturnValue({ stale: false, since: null, ids: [] });
});

const noticeOf = (body) => body && body.notice;

describe('creating a zone', () => {
  test('a healthy list says nothing extra', async () => {
    const { response } = await run(create, req(NEW_ZONE));
    expect(response.statusCode).toBe(201);
    expect(response.body.success).toBe(true);
    // No key at all, rather than a null one: every existing caller reads this
    // response and a new always-present field is a new thing to explain.
    expect('notice' in response.body).toBe(false);
  });

  test('a stale list says the zone is saved but not guarding yet', async () => {
    armedListStatus.mockReturnValue({ stale: true, since: 1, ids: ['cam-other'] });
    const { response } = await run(create, req(NEW_ZONE));
    // Still a 201. The row landed, and the operator keeps their work.
    expect(response.statusCode).toBe(201);
    expect(response.body.success).toBe(true);
    expect(noticeOf(response.body)).toMatch(/^Saved, but not guarding yet/);
    // Says WHY, and that it needs no action -- the gap clears itself.
    expect(noticeOf(response.body)).toMatch(/cannot refresh its list of armed zones/);
    expect(noticeOf(response.body)).toMatch(/starts guarding on its own/);
  });

  test('a camera ALREADY on the list is not warned about', async () => {
    // Boxes are already flowing for this camera, so a second zone drawn on it
    // fires at once. Warning here would be false, and a false warning is how
    // an operator learns to ignore the true one.
    armedListStatus.mockReturnValue({ stale: true, since: 1, ids: ['cam-new'] });
    const { response } = await run(create, req(NEW_ZONE));
    expect('notice' in response.body).toBe(false);
  });

  test('a zone saved switched OFF is not warned about', async () => {
    // It is not meant to be guarding, so "not guarding yet" would be noise.
    armedListStatus.mockReturnValue({ stale: true, since: 1, ids: [] });
    const { response } = await run(create, req({ ...NEW_ZONE, enabled: false }));
    expect('notice' in response.body).toBe(false);
  });

  test('a broken status reporter never costs the operator the save', async () => {
    // The thing that REPORTS on a save must not be able to fail it.
    armedListStatus.mockImplementation(() => { throw new Error('boom'); });
    const { response, err } = await run(create, req(NEW_ZONE));
    expect(err).toBeNull();
    expect(response.statusCode).toBe(201);
    expect(response.body.success).toBe(true);
    expect('notice' in response.body).toBe(false);
  });
});

describe('updating a zone', () => {
  const stored = (over = {}) => ({
    id: 'z1', monitorId: 'cam-new', enabled: true, update: jest.fn(), ...over,
  });

  test('re-enabling during an outage is warned about too', async () => {
    // A zone switched back on is as absent from the stale list as a new one.
    const zone = stored({ enabled: false });
    zone.update.mockImplementation(async (patch) => { Object.assign(zone, patch); });
    RestrictedZone.findOne.mockResolvedValue(zone);
    armedListStatus.mockReturnValue({ stale: true, since: 1, ids: [] });

    const { response } = await run(update, req({ enabled: true }, { id: 'z1' }));
    expect(response.body.success).toBe(true);
    expect(noticeOf(response.body)).toMatch(/not guarding yet/);
  });

  test('switching a zone OFF during an outage says nothing', async () => {
    const zone = stored({ enabled: true });
    zone.update.mockImplementation(async (patch) => { Object.assign(zone, patch); });
    RestrictedZone.findOne.mockResolvedValue(zone);
    armedListStatus.mockReturnValue({ stale: true, since: 1, ids: [] });

    const { response } = await run(update, req({ enabled: false }, { id: 'z1' }));
    expect('notice' in response.body).toBe(false);
  });

  test('a healthy list leaves an ordinary edit unchanged', async () => {
    const zone = stored();
    zone.update.mockResolvedValue(undefined);
    RestrictedZone.findOne.mockResolvedValue(zone);

    const { response } = await run(update, req({ name: 'Vault' }, { id: 'z1' }));
    expect(response.body.success).toBe(true);
    expect('notice' in response.body).toBe(false);
  });
});
