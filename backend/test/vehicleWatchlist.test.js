/**
 * A blacklisted VEHICLE now alerts, the way a blacklisted person always did.
 *
 * Before this, the vehicle watchlist screen read its rows from a fixture file
 * compiled into the browser bundle: there was no plate stored anywhere, so a
 * plate that was read could not be compared against anything. The screen looked
 * like it worked -- you could add a plate and see it in the table -- and
 * nothing in the system had any idea the vehicle was wanted.
 *
 * These drive the REAL ingest handler (POST /api/internal/ai/events, the route
 * every plate read arrives on) with the models stood in for, because the
 * behaviour that matters is the wiring: a read comes in, exactly one question is
 * asked of the database, and either an alert exists afterwards or it does not.
 *
 * The four rules checked here are the ones that are easy to get wrong and
 * silent when wrong:
 *
 *   - an exact match mints ONE alert, carrying the level and the reason;
 *   - a plate ONE CHARACTER away mints NOTHING, and the read survives;
 *   - another account's plate is not matched;
 *   - three spellings of one plate are one plate;
 *   - and the lookup costs ONE query per read, not one per row of the table.
 */

jest.mock('../src/config/env', () => ({ serviceToken: 'test-token' }));
jest.mock('../src/config/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));
jest.mock('../src/config/redis', () => ({ getClient: () => null }));
jest.mock('../src/events/bus', () => ({
  emit: jest.fn(),
  EVENTS: { AI_EVENT_DETECTED: 'ai.event.detected', AI_LIVE_OVERLAY: 'ai.live.overlay' },
}));
jest.mock('../src/middleware/serviceAuth', () => (req, res, next) => next());
jest.mock('../src/services/aiFeatureCameras.service', () => ({
  zoneGuardCameras: jest.fn(async () => []), headcountCameras: jest.fn(async () => []),
}));
jest.mock('../src/services/drishyamStreaming.service', () => ({
  getRtspEgressUrl: () => '', deriveSubPath: () => null,
}));
// S3 is not reached (no snapshot in these bodies) but is imported at module scope.
jest.mock('../src/services/s3.service', () => ({ putObject: jest.fn(async () => {}) }));
// Redis is absent above, so claimEventRow would fail open to `create: true`
// anyway; stating it here keeps the dedup behaviour explicit and lets the
// "one alert per episode" assumption be set per test.
jest.mock('../src/services/alertEngine', () => ({
  claimEventRow: jest.fn(async () => ({ create: true, key: null })),
  markOpenRow: jest.fn(async () => {}),
  maybeAlert: jest.fn(async () => {}),
}));
jest.mock('../src/models', () => ({
  AIEvent: { create: jest.fn(), findByPk: jest.fn() },
  Camera: { findOne: jest.fn(async () => null), findAll: jest.fn(async () => []) },
  User: { findByPk: jest.fn() },
  VehicleWatchlist: { findOne: jest.fn() },
}));

const { AIEvent, User, VehicleWatchlist } = require('../src/models');
const alertEngine = require('../src/services/alertEngine');
const router = require('../src/routes/internal.routes');
const watchlistService = require('../src/services/vehicleWatchlist.service');

// ── The accounts ─────────────────────────────────────────────────────────────
const OWNER = 'acct-owner';     // the account the watchlist belongs to
const SUBUSER = 'acct-sub';     // a sub-user of OWNER; cameras may sit here
const OTHER = 'other-owner';    // a different account entirely

const WATCHED = 'MH12AB1234';   // the plate on OWNER's list
const NEAR_MISS = 'MH12AB1284'; // one character away -- a DIFFERENT vehicle

/** The POST /ai/events handler, pulled off the real router. */
function ingestHandler() {
  for (const layer of router.stack) {
    if (layer.route?.path === '/ai/events' && layer.route.methods?.post) {
      return layer.route.stack[layer.route.stack.length - 1].handle;
    }
  }
  throw new Error('POST /ai/events is not on the internal router any more');
}
const handler = ingestHandler();

/**
 * Post one plate read and wait for the handler to be DONE.
 *
 * Waiting on `res.json` and not on the handler's return value is the whole
 * point: asyncHandler returns undefined (it swallows the promise into
 * `.catch(next)`), so awaiting the call itself returns the moment the first
 * await inside it yields -- which is before anything has been written. A test
 * harness that did that would assert on an empty table and report the feature
 * missing while it worked.
 */
function read({ userId = OWNER, plate, eventType = 'vehicle.lpr', payloadKey = 'plate' } = {}) {
  const body = {
    userId, monitorId: 'cam-gate', eventType, severity: 'info',
    ts: '2026-12-31T09:00:00.000Z',
    payload: plate === undefined ? {} : { [payloadKey]: plate },
  };
  const res = {
    statusCode: 200, body: undefined,
    status(c) { this.statusCode = c; return this; },
  };
  return new Promise((resolve, reject) => {
    res.json = (b) => { res.body = b; resolve(res); return res; };
    handler({ body }, res, (err) => (err ? reject(err) : resolve(res)));
  });
}

/** Every AIEvent.create call that was a vehicle.watchlist alert. */
const mintedAlerts = () => AIEvent.create.mock.calls
  .map(([row]) => row).filter((row) => row.eventType === 'vehicle.watchlist');

/** Every AIEvent.create call that was the plate read itself. */
const storedReads = () => AIEvent.create.mock.calls
  .map(([row]) => row).filter((row) => row.eventType !== 'vehicle.watchlist');

beforeEach(() => {
  jest.clearAllMocks();
  watchlistService._clearOwnerCache();

  // Both ids resolve to OWNER: SUBUSER via parentUserId, OWNER as itself. This
  // is the mapping the service exists to do -- a camera owned by a sub-user
  // must still match a plate the account owner added.
  User.findByPk.mockImplementation(async (id) => {
    if (id === SUBUSER) return { id: SUBUSER, parentUserId: OWNER };
    if (id === OWNER) return { id: OWNER, parentUserId: null };
    if (id === OTHER) return { id: OTHER, parentUserId: null };
    return null;
  });

  // OWNER's watchlist holds exactly one plate. The mock answers the EXACT
  // query the service sends, so a lookup that asked a looser question (a LIKE,
  // a scan of the account's plates) would find nothing here either.
  VehicleWatchlist.findOne.mockImplementation(async ({ where }) => (
    where.userId === OWNER && where.plate === WATCHED
      ? { id: 'wl-1', plate: WATCHED, watchLevel: 'stolen', reason: 'Reported stolen 2026-12-02', ownerNote: 'Keeper: A. Sharma' }
      : null
  ));

  let n = 0;
  AIEvent.create.mockImplementation(async (row) => {
    n += 1;
    return { ...row, id: `evt-${n}`, toJSON: () => ({ ...row, id: `evt-${n}` }) };
  });
  alertEngine.claimEventRow.mockResolvedValue({ create: true, key: null });
});

// ── 1. The thing that did not exist ──────────────────────────────────────────

test('an exact match mints one alert, carrying the level and the reason', async () => {
  await read({ plate: WATCHED });

  const alerts = mintedAlerts();
  expect(alerts).toHaveLength(1);
  const [alert] = alerts;
  // The level is what tells an operator how to react -- `stolen` means do not
  // approach -- so an alert that lost it would be unactionable.
  expect(alert.payload.watchLevel).toBe('stolen');
  expect(alert.payload.reason).toBe('Reported stolen 2026-12-02');
  expect(alert.payload.plate).toBe(WATCHED);
  // critical, which the browser reads as severity `high` and routes to Alerts.
  expect(alert.severity).toBe('critical');
  // Points back at the read, so the alert can be opened against its picture.
  expect(alert.payload.readEventId).toBe('evt-1');
  // The keeper's name is NOT on the alert: it is free text about a named
  // person, and the alert is read by whoever is standing at the gate.
  expect(alert.payload).not.toHaveProperty('ownerNote');
});

test('the plate read is still recorded, and the alert is a SECOND row', async () => {
  await read({ plate: WATCHED });

  // Two rows: the read (a fact about a vehicle passing a camera) and the alert
  // (a task for somebody). Re-grading the read instead would have moved every
  // ordinary read of a watched vehicle off the Vehicle pages.
  expect(storedReads()).toHaveLength(1);
  expect(storedReads()[0].eventType).toBe('vehicle.lpr');
  expect(storedReads()[0].severity).toBe('info');
  expect(mintedAlerts()).toHaveLength(1);
});

// ── 2. The rule that protects the wrong car ──────────────────────────────────

test('a plate one character away mints nothing, and the read survives', async () => {
  await read({ plate: NEAR_MISS });

  // MH12AB1284 is not a typo of MH12AB1234, it is a different car, and it
  // belongs to somebody who has done nothing. A near miss must never be
  // dressed up as a confirmed hit.
  expect(mintedAlerts()).toHaveLength(0);
  // ...and the read is recorded as usual: it is still a plate read, and the
  // evidence that this vehicle passed this camera is what a review asks for.
  expect(storedReads()).toHaveLength(1);
  expect(storedReads()[0].payload.plate).toBe(NEAR_MISS);

  // The assertion that actually pins "no near misses": the clause sent to the
  // database is a plain EQUALITY on the read plate. A fuzzy implementation
  // would also mint nothing against this mock -- it answers only the exact
  // plate -- so checking the absence of an alert alone would pass for the wrong
  // reason. A LIKE, a prefix or an edit-distance clause fails here.
  const [[arg]] = VehicleWatchlist.findOne.mock.calls;
  expect(arg.where).toEqual({ userId: OWNER, plate: NEAR_MISS });
  expect(typeof arg.where.plate).toBe('string');
  expect(Object.getOwnPropertySymbols(arg.where)).toHaveLength(0);
});

test('a read with no plate at all asks the watchlist nothing', async () => {
  await read({ eventType: 'vehicle.detected' });   // detection without OCR
  expect(VehicleWatchlist.findOne).not.toHaveBeenCalled();
  expect(mintedAlerts()).toHaveLength(0);
  expect(storedReads()).toHaveLength(1);
});

// ── 3. One account's list is not another's ───────────────────────────────────

test('a plate on another account is not matched', async () => {
  await read({ userId: OTHER, plate: WATCHED });

  // The exact plate OWNER is watching, read by a camera belonging to a
  // different organisation. Nothing is raised, and nothing of OWNER's reason
  // or level leaks into the other account's event stream.
  expect(mintedAlerts()).toHaveLength(0);
  expect(VehicleWatchlist.findOne).toHaveBeenCalledWith(
    expect.objectContaining({ where: { userId: OTHER, plate: WATCHED } }),
  );
});

test("a camera owned by a sub-user still matches the account owner's list", async () => {
  await read({ userId: SUBUSER, plate: WATCHED });

  // The premise: cameras may sit under the owner OR under a sub-user, so the
  // userId a read arrives with is not necessarily the id the watchlist row was
  // stored under. Looking it up under the event's own userId would give a
  // watchlist that covers some cameras and not others, with no error anywhere.
  expect(mintedAlerts()).toHaveLength(1);
  expect(VehicleWatchlist.findOne).toHaveBeenCalledWith(
    expect.objectContaining({ where: { userId: OWNER, plate: WATCHED } }),
  );
});

// ── 4. Three spellings, one plate ────────────────────────────────────────────

test('three spellings of one plate all match', async () => {
  // How a person types it, how an OCR engine emits it, and how a producer that
  // keeps the hyphens emits it. Compared as typed these are three different
  // strings; without one shared normaliser on both sides, a plate added by
  // hand would never match the read that came off the gate.
  for (const spelling of ['MH 12 AB 1234', 'mh12ab1234', 'MH-12-AB-1234']) {
    jest.clearAllMocks();
    AIEvent.create.mockImplementation(async (row) => ({ ...row, id: 'evt-x', toJSON: () => ({ ...row, id: 'evt-x' }) }));
    alertEngine.claimEventRow.mockResolvedValue({ create: true, key: null });

    await read({ plate: spelling });

    expect(mintedAlerts()).toHaveLength(1);
    // Stored and alerted on in the normalised form, so the alert, the table and
    // the search box all say the same thing about the same vehicle.
    expect(mintedAlerts()[0].payload.plate).toBe(WATCHED);
  }
});

test('the plate is found wherever the producer put it in the payload', async () => {
  // Producers disagree about the field name, and the Vehicle pages already read
  // all of these. Reading only `payload.plate` would mean a read the Vehicle
  // page displays correctly is invisible to the watchlist -- which reads as the
  // watchlist being broken rather than as a field-name mismatch.
  for (const key of ['plate', 'plateNumber', 'plate_number', 'licensePlate', 'lp']) {
    jest.clearAllMocks();
    AIEvent.create.mockImplementation(async (row) => ({ ...row, id: 'evt-x', toJSON: () => ({ ...row, id: 'evt-x' }) }));
    alertEngine.claimEventRow.mockResolvedValue({ create: true, key: null });

    await read({ plate: WATCHED, payloadKey: key });
    expect(mintedAlerts()).toHaveLength(1);
  }
});

// ── 5. What a busy gate costs ────────────────────────────────────────────────

test('one database query per read, however many plates are on the list', async () => {
  await read({ plate: WATCHED });

  // ONE question, asked as an equality on both indexed columns. The failure
  // this pins is the obvious implementation -- read the account's plates and
  // compare them here -- which is fine on the ten rows a demo has and is a
  // table read per plate read on the thousand an enforcement customer has.
  expect(VehicleWatchlist.findOne).toHaveBeenCalledTimes(1);
  const [[arg]] = VehicleWatchlist.findOne.mock.calls;
  expect(arg.where).toEqual({ userId: OWNER, plate: WATCHED });
  // No findAll anywhere: a scan would satisfy "one query" and defeat the point.
  expect(VehicleWatchlist.findAll).toBeUndefined();
});

test('a run of reads does not cost a user lookup each', async () => {
  for (let i = 0; i < 5; i += 1) await read({ plate: WATCHED });

  // Resolving the camera's account owner is a second query, and a car idling at
  // a barrier produces a read a second. It is memoised with a short TTL, so the
  // five reads cost one owner lookup and five watchlist lookups -- not ten
  // queries.
  expect(User.findByPk).toHaveBeenCalledTimes(1);
  expect(VehicleWatchlist.findOne).toHaveBeenCalledTimes(5);
});

test('a car idling at a gate is one alert that counts up, not one per read', async () => {
  // First read opens the episode...
  await read({ plate: WATCHED });
  expect(mintedAlerts()).toHaveLength(1);

  // ...and the next read of the same plate folds into the open row. Without
  // this, two minutes at a barrier is a hundred and twenty identical alerts and
  // the operator stops reading the list.
  const open = { id: 'evt-2', payload: { plate: WATCHED, count: 1 }, update: jest.fn(async () => {}) };
  alertEngine.claimEventRow.mockResolvedValue({ create: false, rowId: 'evt-2' });
  AIEvent.findByPk.mockResolvedValue(open);

  await read({ plate: WATCHED });

  expect(mintedAlerts()).toHaveLength(1);              // still just the one
  expect(open.update).toHaveBeenCalledTimes(1);
  expect(open.update.mock.calls[0][0].payload.count).toBe(2);
});

// ── 6. The lookup never costs the read ───────────────────────────────────────

test('a watchlist lookup that throws keeps the plate read', async () => {
  VehicleWatchlist.findOne.mockRejectedValue(new Error('db down'));

  const res = await read({ plate: WATCHED });

  // Losing the alert is bad. Losing the evidence that the vehicle was ever
  // there is worse, and it is the evidence a review asks for.
  expect(storedReads()).toHaveLength(1);
  expect(mintedAlerts()).toHaveLength(0);
  expect(res.statusCode).toBe(202);
});
