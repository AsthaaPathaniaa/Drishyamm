/**
 * The zone's `kind` survives the READ, not only the write.
 *
 * `sanitiseZones` lets the field through the save (its round trip with the
 * editor is pinned in frontend/.../zone-kind-contract.test.js). This is the
 * other half: every screen gets its zones from a camera GET, so a field stored
 * and not returned is worse than one that never existed -- the editor would go
 * on sending it, the database would go on holding it, and every list would go
 * on showing a zone with no kind, with nothing anywhere saying why.
 *
 * Asserted through the real serialiser rather than a route, because that
 * function is what both camera GETs and the camera list build their rows with.
 *
 * It must come back as a COPY, with no authority. Nothing here arms anything:
 * the intrusion engine reads the `alertOnEntry` column on the zone's own row
 * (zoneIntrusion.service.js), never this.
 */
process.env.ALERT_TIMEZONE = 'UTC';

jest.mock('../src/models', () => ({
  Camera: { findAll: jest.fn(), findOne: jest.fn() },
  RestrictedZone: { findAll: jest.fn() },
}));

const { serializeAiCamera, sanitiseZones } = require('../src/controllers/ai.controller');

/** A camera holding the zones exactly as the save path left them. */
const cameraWith = (zones) => ({
  id: 'cam-uuid-1',
  userId: 'owner-1',
  monitorId: '7',
  name: 'Reception',
  status: 'online',
  settings: { ai: { enabled: true, mode: 'continuous' }, headcount: { enabled: true, threshold: 0, zones } },
});

/** What the write stores for one drawn zone of the given kind. */
const stored = (kind) => sanitiseZones([{
  id: 'zone-1', name: 'Server room', enabled: true, kind,
  points: [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4]],
}]);

describe('a camera GET returns the kind of each zone', () => {
  test('a guard zone reads back as a guard zone', () => {
    const written = stored('guard');
    // The premise: the write kept it. Without this the assertion below could
    // pass on a row that never had a kind to lose.
    expect(written[0].kind).toBe('guard');

    const row = serializeAiCamera(cameraWith(written));
    expect(row.headcount.zones).toHaveLength(1);
    expect(row.headcount.zones[0].kind).toBe('guard');
  });

  test('a counting zone reads back as a counting zone', () => {
    const row = serializeAiCamera(cameraWith(stored('counting')));
    expect(row.headcount.zones[0].kind).toBe('counting');
  });

  test('a zone stored before the field existed reads back without inventing one', () => {
    // Straight into the stored settings, bypassing the write: this is what is
    // in the database for every zone pushed so far. The reader must not turn
    // it into a guard zone, and must not fail over its absence.
    const row = serializeAiCamera(cameraWith([
      { id: 'zone-old', name: 'Lobby', enabled: true, points: [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4]] },
    ]));
    expect(row.headcount.zones[0].kind).toBeUndefined();
    expect(row.headcount.zones[0].name).toBe('Lobby');
  });

  test('the shape the client reads is the shape that was stored, field for field', () => {
    const written = stored('guard');
    const row = serializeAiCamera(cameraWith(written));
    expect(row.headcount.zones).toEqual(written);
  });
});
