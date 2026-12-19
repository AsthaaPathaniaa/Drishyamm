/**
 * Attendance, through the gateway: one organisation's people, and only theirs.
 *
 * The activity-monitor service is single-tenant — its store aggregates every
 * monitored camera in the deployment — so the gateway is the only thing
 * standing between one account's attendance page and everybody else's. It does
 * that by working out which PEOPLE were seen on the caller's own cameras and
 * dropping the rest.
 *
 * Until now it worked that out by NAME, which is the defect this pins: two
 * organisations that each employ a Priya Sharma showed each other's Priya. Not
 * a leaked row in a log — her arrival time, her hours and whether she is on
 * site right now, on a stranger's screen. Rows now carry the person's id, and
 * the filter uses it wherever it is there.
 *
 * Rows written before the id existed carry only a name, so that path has to
 * keep working too, and the whole thing has to FAIL CLOSED: if the crossings
 * feed cannot be read, the caller sees nothing rather than everything.
 */

jest.mock('../src/models', () => ({
  AIEvent: {}, Camera: { findAll: jest.fn() }, CameraGroup: {}, RestrictedZone: {},
}));
jest.mock('../src/services/entitlements.service', () => ({
  assertAiLicence: jest.fn(), assertFeature: jest.fn(), getAiEntitledUserIds: jest.fn(),
}));
jest.mock('../src/config/redis', () => ({ getClient: () => null }));

const mockGet = jest.fn();
jest.mock('axios', () => ({
  get: (...a) => mockGet(...a),
  post: jest.fn(), patch: jest.fn(), delete: jest.fn(),
  create: () => ({ get: jest.fn(), post: jest.fn() }),
}));

const { Camera } = require('../src/models');
const ctrl = require('../src/controllers/ai.controller');

const PRIYA_OURS = '11111111-1111-1111-1111-111111111111';
const PRIYA_THEIRS = '22222222-2222-2222-2222-222222222222';

beforeEach(() => {
  jest.clearAllMocks();
  // The caller owns one camera: cam-ours.
  Camera.findAll.mockResolvedValue([{ monitorId: 'cam-ours' }]);
});

/** Run a handler and capture its answer. */
function call(handler, req = {}) {
  const full = { params: {}, query: {}, body: {}, user: { id: 'owner-1' }, ...req };
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(body) { resolve({ res, body }); return this; },
      send(body) { resolve({ res, body }); return this; },
    };
    Promise.resolve(handler(full, res, (err) => resolve({ res, err }))).catch(reject);
  });
}

/** Answer the two upstream calls the attendance proxy makes, in order. */
function upstream({ attendance, crossings }) {
  mockGet.mockImplementation((url) => {
    if (String(url).includes('/activity/crossings')) return Promise.resolve({ data: { crossings } });
    if (String(url).includes('/activity/attendance')) return Promise.resolve({ data: attendance });
    return Promise.resolve({ data: {} });
  });
}

describe('two organisations with a person of the same name', () => {
  test('only our Priya is returned, though both are called Priya Sharma', async () => {
    upstream({
      crossings: [
        // Seen on OUR camera — this is the Priya we are entitled to.
        { stream: 'cam-ours', name: 'Priya Sharma', person_key: PRIYA_OURS, direction: 'in', ts: 1 },
        // Seen on somebody else's camera, same name, different person.
        { stream: 'cam-theirs', name: 'Priya Sharma', person_key: PRIYA_THEIRS, direction: 'in', ts: 2 },
      ],
      attendance: {
        people: [
          { person_key: PRIYA_OURS, name: 'Priya Sharma', currently_inside: true, total_inside_sec: 100 },
          { person_key: PRIYA_THEIRS, name: 'Priya Sharma', currently_inside: false, total_inside_sec: 9999 },
        ],
        inside: [{ person_key: PRIYA_THEIRS, name: 'Priya Sharma' }],
        recent: [],
      },
    });

    const { body } = await call(ctrl.activityAttendance);

    expect(body.people).toHaveLength(1);
    expect(body.people[0].person_key).toBe(PRIYA_OURS);
    // The other organisation's Priya is not here under any guise — not her
    // hours, and not her "on site now".
    expect(body.people[0].total_inside_sec).toBe(100);
    expect(body.inside).toHaveLength(0);
    expect(body.inside_count).toBe(0);
  });

  test('a row with only a name still reaches the organisation that owns it', async () => {
    // Written before attendance carried person ids. It must not vanish.
    upstream({
      crossings: [{ stream: 'cam-ours', name: 'Rahul Sharma', direction: 'in', ts: 1 }],
      attendance: { people: [{ name: 'Rahul Sharma', currently_inside: false }], inside: [], recent: [] },
    });

    const { body } = await call(ctrl.activityAttendance);

    expect(body.people).toHaveLength(1);
    expect(body.people[0].name).toBe('Rahul Sharma');
  });

  test('a person seen only on somebody else’s camera is dropped', async () => {
    upstream({
      crossings: [{ stream: 'cam-theirs', name: 'Rahul Sharma', person_key: 'r-1', direction: 'in', ts: 1 }],
      attendance: { people: [{ person_key: 'r-1', name: 'Rahul Sharma' }], inside: [], recent: [] },
    });

    const { body } = await call(ctrl.activityAttendance);
    expect(body.people).toHaveLength(0);
  });

  test('a row with neither a key nor a name belongs to nobody', async () => {
    upstream({
      crossings: [{ stream: 'cam-ours', name: 'Rahul Sharma', person_key: 'r-1', direction: 'in', ts: 1 }],
      attendance: { people: [{ total_inside_sec: 500 }], inside: [], recent: [] },
    });

    const { body } = await call(ctrl.activityAttendance);
    expect(body.people).toHaveLength(0);
  });

  test('a renamed person is still ours, because the key did not change', async () => {
    // The crossings feed has already been refreshed to her current name; the
    // attendance row has not caught up yet. Matched on the name alone she would
    // disappear from her own organisation's page for a cycle.
    upstream({
      crossings: [{ stream: 'cam-ours', name: 'Priya Sharma', person_key: PRIYA_OURS, direction: 'in', ts: 1 }],
      attendance: { people: [{ person_key: PRIYA_OURS, name: 'Priya Shrama' }], inside: [], recent: [] },
    });

    const { body } = await call(ctrl.activityAttendance);
    expect(body.people).toHaveLength(1);
    expect(body.people[0].person_key).toBe(PRIYA_OURS);
  });
});

describe('the scoping fails closed', () => {
  test('an unreadable crossings feed shows nobody, not everybody', async () => {
    mockGet.mockImplementation((url) => {
      if (String(url).includes('/activity/crossings')) return Promise.reject(new Error('down'));
      return Promise.resolve({
        data: {
          people: [{ person_key: PRIYA_THEIRS, name: 'Priya Sharma' }],
          inside: [], recent: [],
        },
      });
    });

    const { body } = await call(ctrl.activityAttendance);

    expect(body.people).toHaveLength(0);
  });

  test('an account with no cameras sees no people', async () => {
    Camera.findAll.mockResolvedValue([]);
    upstream({
      crossings: [{ stream: 'cam-ours', name: 'Priya Sharma', person_key: PRIYA_OURS, direction: 'in', ts: 1 }],
      attendance: { people: [{ person_key: PRIYA_OURS, name: 'Priya Sharma' }], inside: [], recent: [] },
    });

    const { body } = await call(ctrl.activityAttendance);
    expect(body.people).toHaveLength(0);
  });
});

describe('the other feeds are scoped the same way', () => {
  test('the merged event log keeps our person and drops theirs', async () => {
    mockGet.mockImplementation((url) => {
      if (String(url).includes('/activity/crossings')) {
        return Promise.resolve({
          data: {
            crossings: [{ stream: 'cam-ours', name: 'Priya Sharma', person_key: PRIYA_OURS, direction: 'in', ts: 1 }],
          },
        });
      }
      return Promise.resolve({
        data: {
          events: [
            // No camera on either — only the person says whose it is.
            { ts: 1, kind: 'attendance', subject: 'Priya Sharma', person_key: PRIYA_OURS },
            { ts: 2, kind: 'attendance', subject: 'Priya Sharma', person_key: PRIYA_THEIRS },
          ],
        },
      });
    });

    const { body } = await call(ctrl.activityEvents);

    expect(body.events).toHaveLength(1);
    expect(body.events[0].person_key).toBe(PRIYA_OURS);
  });

  test('phone-usage sessions are scoped by person too', async () => {
    mockGet.mockImplementation((url) => {
      if (String(url).includes('/activity/crossings')) {
        return Promise.resolve({
          data: {
            crossings: [{ stream: 'cam-ours', name: 'Priya Sharma', person_key: PRIYA_OURS, direction: 'in', ts: 1 }],
          },
        });
      }
      return Promise.resolve({
        data: {
          sessions: [
            { person_key: PRIYA_OURS, name: 'Priya Sharma', duration_sec: 60 },
            { person_key: PRIYA_THEIRS, name: 'Priya Sharma', duration_sec: 3600 },
          ],
        },
      });
    });

    const { body } = await call(ctrl.activitySessions);

    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0].duration_sec).toBe(60);
  });
});
