/**
 * Which cameras' overlay boxes somebody needs.
 *
 * The zone engine's ONLY input is the ephemeral overlay channel
 * (zoneIntrusion.service.js: `on(EVENTS.AI_LIVE_OVERLAY, handleFrame)`), and
 * the face service does not POST to that channel for cameras nobody is
 * watching in a browser:
 *
 *     # backend_forwarder.py
 *     if gating and watched is not None and monitor_id not in watched:
 *         continue
 *
 * `overlay_viewer_gating` defaults to True. So before this change a restricted
 * zone on a face-only camera fired only while an operator had that camera's
 * live view open, and was blind overnight -- the hour it was drawn for.
 *
 * The watched set comes from GET /api/internal/ai/viewers. These tests pin the
 * widening of that answer, and above all the failure mode: an empty list is
 * read by the AI side as "nobody needs anything", which would silence every
 * overlay in the deployment. It must never be the answer to an error.
 */
jest.mock('../src/models', () => ({
  RestrictedZone: { findAll: jest.fn() },
  // zoneIntrusion pulls these in at module scope.
  AIEvent: { create: jest.fn() },
  Camera: { findAll: jest.fn() },
}));
jest.mock('../src/config/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));
jest.mock('../src/events/bus', () => ({
  on: jest.fn(),
  emit: jest.fn(),
  EVENTS: { AI_LIVE_OVERLAY: 'ai.live.overlay' },
}));

const { RestrictedZone } = require('../src/models');
const logger = require('../src/config/logger');
const zoneIntrusion = require('../src/services/zoneIntrusion.service');

const { armedMonitorIds, overlayNeededMonitorIds, _internals } = zoneIntrusion;
const rows = (...ids) => ids.map((monitorId) => ({ monitorId }));

beforeEach(() => {
  jest.clearAllMocks();
  _internals.resetArmedCache();
});

// The Date.now spy below outlives clearAllMocks (that resets calls, not the
// implementation), so a frozen clock would leak into the next test.
afterEach(() => { jest.restoreAllMocks(); });

/**
 * Age the armed cache. ZONE_RELOAD_MS is 60s and not exported, so the clock is
 * moved rather than waited out; the service reads the time through Date.now().
 */
const advanceClock = (ms) => {
  const base = Date.now();
  jest.spyOn(Date, 'now').mockImplementation(() => base + ms);
};
const PAST_RELOAD = 10 * 60_000;   // comfortably past ZONE_RELOAD_MS (60s)

describe('armedMonitorIds', () => {
  test('asks only for cameras whose zone is ENABLED', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    await armedMonitorIds();
    const arg = RestrictedZone.findAll.mock.calls[0][0];
    expect(arg.where).toEqual({ enabled: true });
    // A disabled zone is kept for a re-enable, not deleted, so "every row"
    // would keep boxes flowing for zones an operator has switched off.
    expect(arg.attributes).toEqual(['monitorId']);
  });

  test('a camera whose only zone is DISABLED is absent', async () => {
    // Filtered by the query, so the mock has to honour `where` or this test
    // would pass against an implementation that asked for every row. A
    // disabled zone is kept for a re-enable rather than deleted, so "every
    // zone" would keep boxes flowing for zones an operator switched off.
    const all = [
      { monitorId: 'armed-cam', enabled: true },
      { monitorId: 'disabled-cam', enabled: false },
    ];
    RestrictedZone.findAll.mockImplementation(({ where }) =>
      Promise.resolve(all.filter((z) => z.enabled === where.enabled)));
    expect(await armedMonitorIds()).toEqual(['armed-cam']);
  });

  test('de-duplicates a camera carrying several zones', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a', 'cam-a', 'cam-b'));
    expect((await armedMonitorIds()).sort()).toEqual(['cam-a', 'cam-b']);
  });

  test('drops rows with no monitorId rather than adding an empty id', async () => {
    RestrictedZone.findAll.mockResolvedValue([{ monitorId: 'cam-a' }, { monitorId: null }, {}, null]);
    expect(await armedMonitorIds()).toEqual(['cam-a']);
  });

  test('caches, because every AI shard polls this every couple of seconds', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    await armedMonitorIds();
    await armedMonitorIds();
    await armedMonitorIds();
    expect(RestrictedZone.findAll).toHaveBeenCalledTimes(1);
  });

  test('a reset re-reads, so a newly armed zone is picked up', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    expect(await armedMonitorIds()).toEqual(['cam-a']);
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a', 'cam-b'));
    _internals.resetArmedCache();
    expect((await armedMonitorIds()).sort()).toEqual(['cam-a', 'cam-b']);
  });
});

describe('overlayNeededMonitorIds', () => {
  test('a camera with an armed zone is included with nobody watching it', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('zone-cam'));
    expect(await overlayNeededMonitorIds([])).toEqual(['zone-cam']);
  });

  test('a browser-watched camera with no zone is still included', async () => {
    RestrictedZone.findAll.mockResolvedValue([]);
    expect(await overlayNeededMonitorIds(['watched-cam'])).toEqual(['watched-cam']);
  });

  test('a camera that is both appears once, not twice', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('both'));
    expect(await overlayNeededMonitorIds(['both'])).toEqual(['both']);
  });

  test('the union is returned, in no particular order', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('zone-cam', 'both'));
    const out = await overlayNeededMonitorIds(['watched-cam', 'both']);
    expect(out.sort()).toEqual(['both', 'watched-cam', 'zone-cam']);
  });

  test('FAILS TO THE BROWSER SET, never to an empty list', async () => {
    // An empty answer is read by the AI forwarder as "nobody needs anything",
    // which would stop the overlay for every camera in the deployment -- the
    // live view as well as the zones. A database blip must not do that.
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    expect(await overlayNeededMonitorIds(['watched-cam'])).toEqual(['watched-cam']);
  });

  test('the failure is logged once, not once per poll', async () => {
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    await overlayNeededMonitorIds([]);
    await overlayNeededMonitorIds([]);
    await overlayNeededMonitorIds([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  test('and is logged again after a recovery, so a second outage is visible', async () => {
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    await overlayNeededMonitorIds([]);
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    _internals.resetArmedCache();
    await overlayNeededMonitorIds([]);
    RestrictedZone.findAll.mockRejectedValue(new Error('db down again'));
    _internals.resetArmedCache();
    await overlayNeededMonitorIds([]);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  test('a missing or malformed watched set does not throw', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('zone-cam'));
    expect(await overlayNeededMonitorIds()).toEqual(['zone-cam']);
    expect(await overlayNeededMonitorIds(null)).toEqual(['zone-cam']);
    expect(await overlayNeededMonitorIds(['', null, 'ok'])).toEqual(['ok', 'zone-cam']);
  });
});

/**
 * The DISARM bug: a refresh failure used to lose the armed list.
 *
 * armedMonitorIds returned its cache only while fresh and otherwise threw, and
 * overlayNeededMonitorIds answered with the browser-watched set alone. So for
 * as long as a database blip lasted, every camera carrying an armed zone that
 * nobody happened to have open in a browser was dropped from /ai/viewers --
 * the AI forwarder stopped posting its boxes, the engine saw nothing, and the
 * zone could not fire. The failure window was unbounded: the list came back
 * only when the database did.
 *
 * A stale armed list is wrong about at most a zone drawn during the outage. No
 * armed list is wrong about all of them, and quietly.
 */
describe('armedMonitorIds through a database outage', () => {
  test('a FRESH cache is served without a query at all', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    expect(await armedMonitorIds()).toEqual(['cam-a']);

    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    advanceClock(30_000);                                 // still inside ZONE_RELOAD_MS
    expect(await armedMonitorIds()).toEqual(['cam-a']);
    expect(RestrictedZone.findAll).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();           // nothing went wrong yet
  });

  test('a STALE cache is served when the refresh query throws', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    await armedMonitorIds();

    advanceClock(PAST_RELOAD);
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    // Neither a throw nor an empty list: the last known answer.
    expect(await armedMonitorIds()).toEqual(['cam-a']);
    // And it DID try -- the cache is not pinned, so recovery is automatic.
    expect(RestrictedZone.findAll).toHaveBeenCalledTimes(2);
  });

  test('so the armed camera NOBODY IS WATCHING keeps its boxes', async () => {
    // The whole point of the fail-safe, at the level the AI service sees.
    RestrictedZone.findAll.mockResolvedValue(rows('zone-cam'));
    await overlayNeededMonitorIds(['watched-cam']);

    advanceClock(PAST_RELOAD);
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    const out = await overlayNeededMonitorIds(['watched-cam']);
    expect(out.sort()).toEqual(['watched-cam', 'zone-cam']);
  });

  test('the stale answer recovers the moment the database answers again', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    await armedMonitorIds();

    advanceClock(PAST_RELOAD);
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    expect(await armedMonitorIds()).toEqual(['cam-a']);

    RestrictedZone.findAll.mockResolvedValue(rows('cam-a', 'cam-b'));
    expect((await armedMonitorIds()).sort()).toEqual(['cam-a', 'cam-b']);
  });

  test('the staleness is logged once per streak, and again after a recovery', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    await armedMonitorIds();

    advanceClock(PAST_RELOAD);
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    await armedMonitorIds();
    await armedMonitorIds();
    await armedMonitorIds();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toMatch(/stale/i);

    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    await armedMonitorIds();                   // success clears the streak
    RestrictedZone.findAll.mockRejectedValue(new Error('db down again'));
    advanceClock(PAST_RELOAD * 2);
    await armedMonitorIds();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  test('a successfully loaded EMPTY list still counts as a filled cache', async () => {
    // A deployment with no armed zones at all. `ids: []` is the right answer
    // here, not a signal that the cache has never loaded.
    RestrictedZone.findAll.mockResolvedValue([]);
    expect(await armedMonitorIds()).toEqual([]);

    advanceClock(PAST_RELOAD);
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    await expect(armedMonitorIds()).resolves.toEqual([]);
  });

  test('an EMPTY cache rethrows, so the caller can fall back', async () => {
    // Cold start into an outage: there is no last known list to serve, and
    // armedMonitorIds says so rather than passing off [] as an answer.
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    await expect(armedMonitorIds()).rejects.toThrow('db down');
  });

  test('and THEN the overlay answer is the browser set alone', async () => {
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    expect(await overlayNeededMonitorIds(['watched-cam'])).toEqual(['watched-cam']);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toMatch(/nobody is watching/i);
  });
});

/**
 * The endpoint itself, not just the function behind it.
 *
 * The AI forwarder reads `monitorIds` off this response; a changed shape
 * breaks every camera's overlay silently, so the contract is pinned here
 * rather than left to the two lines in the route. The handler is pulled out
 * of the Express router by path, which is as close to an HTTP test as this
 * suite gets -- supertest is not a dependency.
 */
describe('GET /api/internal/ai/viewers', () => {
  const loadHandler = () => {
    let handler;
    jest.isolateModules(() => {
      jest.doMock('../src/middleware/serviceAuth', () => (_req, _res, next) => next());
      jest.doMock('../src/services/ws.service', () => ({ getWatchedMonitors: () => ['watched-cam'] }));
      const router = require('../src/routes/internal.routes');
      const layer = router.stack.find((l) => l.route && l.route.path === '/ai/viewers');
      expect(layer).toBeDefined();
      handler = layer.route.stack[layer.route.stack.length - 1].handle;
    });
    return handler;
  };

  // asyncHandler does not return its promise, so awaiting the handler resolves
  // before the route's body has run. Wait for the response instead.
  const call = (handler) => new Promise((resolve, reject) => {
    const res = { json: (b) => { resolve(b); return res; }, status: () => res };
    handler({}, res, (err) => reject(err || new Error('next() was called')));
  });

  test('returns { ok, monitorIds } with the union, shape unchanged', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('zone-cam'));
    const body = await call(loadHandler());
    expect(Object.keys(body).sort()).toEqual(['monitorIds', 'ok']);
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.monitorIds)).toBe(true);
    expect(body.monitorIds.sort()).toEqual(['watched-cam', 'zone-cam']);
  });

  test('still answers with the browser set when the zone lookup fails', async () => {
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    const body = await call(loadHandler());
    expect(body).toEqual({ ok: true, monitorIds: ['watched-cam'] });
  });
});

/**
 * Reporting the stale list, so a zone saved during the outage can say that it
 * is not guarding yet.
 *
 * The fail-safe above keeps every EXISTING zone armed, which is the important
 * half. This is the other half: a zone drawn while the list cannot refresh is
 * in the database and absent from the list, so its camera is sent no boxes and
 * it cannot fire. The save is not refused -- the gap clears itself -- but it
 * has to be sayable, and restrictedZone.controller.js asks here.
 */
describe('armedListStatus', () => {
  const { armedListStatus } = zoneIntrusion;

  test('a healthy list is not stale', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    await armedMonitorIds();
    expect(armedListStatus()).toEqual({ stale: false, since: null, ids: ['cam-a'] });
  });

  test('a never-filled cache is not called stale either', () => {
    // Nothing has been served, so there is no stale list to warn about. The
    // caller gets the error from armedMonitorIds instead.
    expect(armedListStatus()).toEqual({ stale: false, since: null, ids: [] });
  });

  test('a failed refresh reports stale, and carries the list still being served', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a', 'cam-b'));
    await armedMonitorIds();
    const filledAt = Date.now();

    advanceClock(PAST_RELOAD);
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    await armedMonitorIds();

    const st = armedListStatus();
    expect(st.stale).toBe(true);
    // The cameras still guarded, so the controller can stay silent about a
    // second zone drawn on one of them.
    expect(st.ids).toEqual(['cam-a', 'cam-b']);
    // Dated from the last SUCCESSFUL load, which is how old the served list
    // actually is -- not from the moment the poll failed.
    expect(st.since).toBe(filledAt);
  });

  test('the stale clock does not restart on each failed poll', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    await armedMonitorIds();
    const filledAt = Date.now();

    advanceClock(PAST_RELOAD);
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    await armedMonitorIds();
    const first = armedListStatus().since;

    // A later poll, still failing. Were `since` reset here, a list hours old
    // would always report as seconds old and the operator would be told the
    // wrong thing about how far behind it is.
    advanceClock(PAST_RELOAD * 2);
    await armedMonitorIds();
    expect(armedListStatus().since).toBe(first);
    expect(armedListStatus().since).toBe(filledAt);
  });

  test('a recovered refresh clears stale', async () => {
    RestrictedZone.findAll.mockResolvedValue(rows('cam-a'));
    await armedMonitorIds();

    advanceClock(PAST_RELOAD);
    RestrictedZone.findAll.mockRejectedValue(new Error('db down'));
    await armedMonitorIds();
    expect(armedListStatus().stale).toBe(true);

    RestrictedZone.findAll.mockResolvedValue(rows('cam-a', 'cam-new'));
    await armedMonitorIds();
    const st = armedListStatus();
    expect(st.stale).toBe(false);
    expect(st.since).toBeNull();
    // And the zone drawn during the outage is now in force.
    expect(st.ids).toEqual(['cam-a', 'cam-new']);
  });
});
