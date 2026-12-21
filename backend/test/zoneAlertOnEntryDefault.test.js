/**
 * `alertOnEntry` had two defaults, pointing opposite ways.
 *
 *   the COLUMN   RestrictedZone.js declared `defaultValue: true`
 *   the EDITOR   defaultAccess() is `mode: 'public'`, which
 *                restricted-zones-api.js toApi sends as
 *                `alertOnEntry: access.mode !== 'public'` -- false
 *
 * So a zone created through the API with the flag omitted alarmed on entry,
 * the same zone drawn in the browser did not, and the zone list showed the two
 * identically. No user could reach it, because the save path always sends the
 * flag; a script, a test or a later caller that omitted it got whichever
 * answer its side of the wire believed in.
 *
 * The fix is two halves, and these tests pin both:
 *
 *   1  the column default moved to false, so the two sides AGREE. Pinned by
 *      reading the model's own declaration, below -- which is the only place
 *      the old contradiction was visible without a database.
 *   2  the controller STATES the flag on every create, so the default is not
 *      consulted at all. Pinned by asserting the key is present in what
 *      reaches `RestrictedZone.create`, not merely that its value is right:
 *      a payload that omitted the key would pass a value assertion by
 *      falling through to the very default this is about.
 *
 * Half 1 alone fixes today's symptom and leaves the invisible rule in place.
 * Half 2 is what removes it, which is why the "key is present" assertions
 * matter more than the values beside them.
 */

jest.mock('../src/models', () => ({
  Camera: { findOne: jest.fn() },
  RestrictedZone: { count: jest.fn(), create: jest.fn(), findOne: jest.fn() },
}));
jest.mock('../src/services/entitlements.service', () => ({
  assertAiLicence: jest.fn(),
}));

const { Camera, RestrictedZone } = require('../src/models');
const { assertAiLicence } = require('../src/services/entitlements.service');
const { create, update } = require('../src/controllers/restrictedZone.controller');

/**
 * The model's attribute declarations, without a database.
 *
 * The module is a factory taking `sequelize`, so a stub that captures what it
 * passes to `define` is the whole of what is needed. Required by its own path
 * rather than through '../src/models', which is mocked above for the
 * controller's sake -- this half of the test is about the real declaration.
 */
const attributes = (() => {
  let captured = null;
  const stub = {
    define: (name, attrs) => {
      captured = attrs;
      return {};
    },
  };
  require('../src/models/RestrictedZone')(stub);
  return captured;
})();

/** A camera with the face pipeline running, so a zone may be armed on it. */
const cameraWithProducer = { id: 'cam-id', settings: { ai: { enabled: true, mode: 'continuous', faceRecognition: true } } };

const req = (body = {}, params = {}) => ({ user: { id: 'owner-1' }, body, params });

/**
 * Call one controller and wait for it to answer.
 *
 * `asyncHandler` does not RETURN the promise it wraps, so awaiting the handler
 * resolves immediately and proves nothing. This resolves on whichever exit the
 * handler actually takes. (Same helper as restrictedZoneProducer.test.js, for
 * the same reason.)
 */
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

/** What reached the model on the one create this test made. */
const written = () => RestrictedZone.create.mock.calls[0][0];

beforeEach(() => {
  jest.clearAllMocks();
  Camera.findOne.mockResolvedValue(cameraWithProducer);
  RestrictedZone.count.mockResolvedValue(0);
  RestrictedZone.create.mockImplementation(async (row) => ({ id: 'zone-1', ...row }));
  assertAiLicence.mockResolvedValue(undefined);
});

/* ─────────── Half 1: the two sides now agree ───────────────────────────── */

describe('the column default', () => {
  test('is FALSE -- a zone does not alarm unless it was asked to', () => {
    // THE VALUE, and why it is this one. `false` means "counts, does not raise
    // an entry alert", which is:
    //
    //   what the editor writes for a zone nobody has configured
    //     (defaultAccess() is `mode: 'public'` -> toApi -> alertOnEntry false),
    //   so it is what this table is already full of; and
    //
    //   the safe direction for the thing being defaulted. Alarming spends a
    //   restricted-zone licence and raises `zone.intrusion` events against a
    //   room nobody set up. A zone that stays quiet when nothing was asked of
    //   it is a zone that does nothing; a zone that alarms when nothing was
    //   asked of it is a zone doing something nobody can account for.
    //
    // The old value was `true`, which is what made the API and the browser
    // disagree about an identical zone.
    expect(attributes.alertOnEntry.defaultValue).toBe(false);
  });

  test('is NOT NULL, so there is no third answer', () => {
    // The engine reads `zone.alertOnEntry === false` (zoneIntrusion.service.js),
    // so NULL ALARMS -- a third reading of the same question, and the one
    // legacy rows carried. Migration 043 fills those in as `true` (preserving
    // what they do today) and then forbids NULL.
    expect(attributes.alertOnEntry.allowNull).toBe(false);
  });

  test('matches what the controller writes when the request is silent', async () => {
    // THE DEFECT, as one assertion. These two numbers were `true` and `false`,
    // and every symptom followed from that. Whichever way a future change
    // moves one of them, this fails unless it moves the other.
    await run(create, req({ monitorId: 'cam-a', name: 'Server room' }));
    expect(written().alertOnEntry).toBe(attributes.alertOnEntry.defaultValue);
  });
});

/* ─────────── Half 2: the default is never consulted ───────────────────── */

describe('create', () => {
  test('a body with no alertOnEntry still STORES a stated value: false', async () => {
    const { response, err } = await run(create, req({ monitorId: 'cam-a', name: 'Server room' }));
    expect(err).toBeNull();
    expect(response.statusCode).toBe(201);

    // PRESENT, which is the half that removes the invisible rule. A payload
    // that left the key out would store `false` too -- by falling through to
    // the column default -- and would read as a pass here while the rule it
    // depends on was still in force and still invisible.
    expect('alertOnEntry' in written()).toBe(true);
    expect(written().alertOnEntry).toBe(false);
    // Not undefined, which Sequelize treats as "not given" and which would
    // reach the default just as an absent key does.
    expect(written().alertOnEntry).not.toBeUndefined();
  });

  test('an explicit true is stored as true', async () => {
    await run(create, req({ monitorId: 'cam-a', name: 'Vault', alertOnEntry: true }));
    expect(written().alertOnEntry).toBe(true);
  });

  test('an explicit false is stored as false', async () => {
    await run(create, req({ monitorId: 'cam-a', name: 'Lobby', alertOnEntry: false }));
    expect(written().alertOnEntry).toBe(false);
  });

  test('only a real boolean true arms a zone', async () => {
    // A string, a 1, or anything else is not a decision to alarm. Coercing
    // them would put a third reading of the field into the one path that was
    // just made to have exactly one.
    for (const value of ['true', 1, 'yes', {}, [], 'false', 0, null]) {
      jest.clearAllMocks();
      RestrictedZone.count.mockResolvedValue(0);
      RestrictedZone.create.mockImplementation(async (row) => ({ id: 'z', ...row }));
      // eslint-disable-next-line no-await-in-loop
      await run(create, req({ monitorId: 'cam-a', name: 'Zone', alertOnEntry: value }));
      expect(written().alertOnEntry).toBe(false);
    }
  });
});

/* ─────────── update stays a PARTIAL update ─────────────────────────────── */

describe('update', () => {
  const stored = (over = {}) => ({
    id: 'zone-1', monitorId: 'cam-a', enabled: true, alertOnEntry: true, ...over,
    update: jest.fn(async function patch(p) { Object.assign(this, p); return this; }),
  });

  test('a patch with no alertOnEntry does not touch it', async () => {
    // The reason this handler is NOT like `create`. Every field here is a
    // partial update, so a caller renaming a zone sends no `alertOnEntry` --
    // and writing the flag unconditionally would silently disarm a no-entry
    // zone as a side effect of a rename. The column default is already never
    // consulted on this path: the row exists and has a value.
    const zone = stored({ alertOnEntry: true });
    RestrictedZone.findOne.mockResolvedValue(zone);

    await run(update, req({ name: 'Server room B' }, { id: 'zone-1' }));

    const patch = zone.update.mock.calls[0][0];
    expect('alertOnEntry' in patch).toBe(false);
    expect(zone.alertOnEntry).toBe(true);
  });

  test('a patch that states it, changes it', async () => {
    const zone = stored({ alertOnEntry: true });
    RestrictedZone.findOne.mockResolvedValue(zone);

    await run(update, req({ alertOnEntry: false }, { id: 'zone-1' }));

    expect(zone.update.mock.calls[0][0].alertOnEntry).toBe(false);
    expect(zone.alertOnEntry).toBe(false);
  });

  test('an unusable value is ignored rather than guessed at', async () => {
    // "false" as a string is the dangerous one: truthy, and a caller sending
    // it believes they disarmed the zone. Ignoring it leaves the zone as it
    // was, which is the state the caller can still see and correct.
    const zone = stored({ alertOnEntry: true });
    RestrictedZone.findOne.mockResolvedValue(zone);

    await run(update, req({ alertOnEntry: 'false' }, { id: 'zone-1' }));

    expect('alertOnEntry' in zone.update.mock.calls[0][0]).toBe(false);
    expect(zone.alertOnEntry).toBe(true);
  });
});
