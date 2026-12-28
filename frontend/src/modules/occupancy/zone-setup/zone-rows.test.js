/**
 * Tests for the "By zone" list.
 *
 * Runs on Node's built-in test runner (`npm test`). The one thing worth
 * reading first: `saved` and `regionZones` answer DIFFERENT questions, and the
 * bug these pin was the rail asking the second one for the first one's answer.
 * buildRegionZones is live-only by design, so a zone nobody is counting is
 * absent from it -- and was therefore absent from a list of what exists. The
 * last test here pins that filter in place, because keeping the headcount
 * panel exactly as it is was the point of fixing the rail instead.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { COUNTING_ONLY_LABEL, PAUSED_LABEL, accessStepPath, zoneRows } from './zone-rows.js';
import { buildRegionZones } from '../occupancy-data.js';
import { BROKEN_LABEL, BROKEN_NO_CAMERA, normalizeZones } from '../zone-model.js';

const BOX = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]];

// Inside, then outside, the 09:00-18:00 window both zones below keep.
const DAY = new Date(2026, 0, 5, 9, 30);
const NIGHT = new Date(2026, 0, 5, 23, 30);

/**
 * A site with the two shapes that matter: a lobby somebody is counting, and a
 * server room on a camera with no head-count stream at all -- drawn, named,
 * saved, armed, locked out of hours, and invisible to buildRegionZones.
 */
const SAVED = {
  lobby: {
    id: 'lobby', name: 'Lobby', maxCapacity: 50, cameras: ['m1'], boundaries: { m1: BOX },
  },
  server: {
    id: 'server', name: 'Server room', maxCapacity: 4, cameras: ['m9'], boundaries: { m9: BOX },
    profile: 'restricted', access: { mode: 'lockout' }, offHoursLock: true, hours: ['09:00', '18:00'],
  },
};

const STREAMS = [{ id: 'm1', status: 'online', name: 'Lobby cam', counts: { heads: 12 } }];

const rowsAt = (at, over = {}) => zoneRows({
  saved: SAVED,
  regionZones: buildRegionZones(STREAMS, {}, SAVED, at),
  at,
  ...over,
});

test('a saved zone whose cameras have no head-count stream is still in the list', () => {
  const ids = rowsAt(DAY).map((z) => z.id);
  // The bug: this used to be ['lobby'] only.
  assert.deepEqual(ids, ['lobby', 'server']);

  const server = rowsAt(DAY).find((z) => z.id === 'server');
  assert.equal(server.label, 'Server room');
  assert.equal(server.configured, true);
  // Its own fields, not a live card's: the capacity it was saved with, what
  // it DOES, and the cameras it is drawn on.
  assert.equal(server.capacity, 4);
  // Its ACCESS MODE, not its profile. This assertion read
  // 'Restricted / Secure Zone' -- the profile -- and that was the defect
  // written down: this zone is a lockout, and the row said so nowhere. See
  // the subtitle tests below.
  assert.equal(server.subtitle, 'Strict lockout (max = 0)');
  assert.deepEqual(server.cameras, ['m9']);
});

test('no count is null -- never 0, which would read as "nobody is in there"', () => {
  const server = rowsAt(DAY).find((z) => z.id === 'server');
  assert.equal(server.count, null);
  assert.notEqual(server.count, 0);
  // And a zone that IS counting an empty room still says 0, which is the
  // distinction the whole row exists to make.
  const empty = zoneRows({
    saved: SAVED,
    regionZones: buildRegionZones([{ id: 'm9', status: 'online', counts: { heads: 0 } }], {}, SAVED, DAY),
    at: DAY,
  }).find((z) => z.id === 'server');
  assert.equal(empty.count, 0);
});

test('an uncounted zone keeps its lock, and does not sort in with the empty ones', () => {
  assert.equal(rowsAt(DAY).find((z) => z.id === 'server').locked, false);
  // Out of hours, with nothing counting it, the lockout still shows. This is
  // the row the rail was losing, so losing its lock instead would be no fix.
  assert.equal(rowsAt(NIGHT).find((z) => z.id === 'server').locked, true);
  // Both are configured, so this is the by-name tier: the count, and the lack
  // of one, have no say in the order.
  assert.deepEqual(rowsAt(NIGHT).map((z) => z.label), ['Lobby', 'Server room']);
});

test('a zone with a live stream is unchanged in label, count, capacity and position', () => {
  const [lobby] = rowsAt(DAY);
  assert.equal(lobby.id, 'lobby');
  assert.equal(lobby.label, 'Lobby');
  assert.equal(lobby.count, 12);
  assert.equal(lobby.capacity, 50);
  assert.equal(lobby.locked, false);
  assert.equal(lobby.configured, true);
  assert.deepEqual(lobby.cameras, ['m1']);
});

test('a counting camera with no zone drawn on it is still listed, and still unconfigured', () => {
  // buildRegionZones gives that camera a whole-view card; it has always been a
  // row here, and nothing in `saved` describes it.
  const streams = [...STREAMS, { id: 'm3', status: 'online', name: 'Dock', counts: { heads: 2 } }];
  const rows = zoneRows({ saved: SAVED, regionZones: buildRegionZones(streams, {}, SAVED, DAY), at: DAY });
  const dock = rows.find((z) => z.id === 'm3');
  assert.equal(dock.configured, false);
  assert.equal(dock.subtitle, 'Not configured');
  assert.equal(dock.count, 2);
  // Unconfigured FIRST, whatever its name -- Number(false) sorts ahead of
  // Number(true). That is the order this list has always had; it is pinned
  // here only so the rebuilt row set cannot quietly change it.
  assert.deepEqual(rows.map((z) => z.id), ['m3', 'lobby', 'server']);
});

test('an unsaved draft appears exactly once, and only while it is unsaved', () => {
  const draft = { id: 'zone-new1', name: 'Store', maxCapacity: 8, cameras: ['m9'] };
  const rows = rowsAt(DAY, { draft });
  assert.deepEqual(rows.filter((z) => z.id === draft.id).length, 1);
  const row = rows.find((z) => z.id === draft.id);
  // Deletable: the rail's `removable` rule is `saved[id] || id === pendingId`,
  // and this row is the pending one.
  assert.equal(row.configured, false);
  assert.equal(row.label, 'Store');
  assert.equal(row.capacity, 8);
  assert.equal(row.count, null);

  // A draft of a zone that IS saved is not pushed a second time: the stored
  // row above already stands for it.
  const editing = { id: 'server', name: 'Server room (renamed)', maxCapacity: 4, cameras: ['m9'] };
  const ids = rowsAt(DAY, { draft: editing }).map((z) => z.id);
  assert.deepEqual(ids, ['lobby', 'server']);

  // Nor is a draft on a camera that already has a whole-view card.
  const onCam = zoneRows({
    saved: SAVED,
    regionZones: buildRegionZones([...STREAMS, { id: 'm3', status: 'online', counts: { heads: 1 } }], {}, SAVED, DAY),
    draft: { id: 'm3', name: '', cameras: ['m3'] },
    at: DAY,
  });
  assert.deepEqual(onCam.filter((z) => z.id === 'm3').length, 1);
});

test('an unnamed draft reads as a new zone rather than blank', () => {
  const row = rowsAt(DAY, { draft: { id: 'zone-new2', name: '', cameras: ['m1'] } })
    .find((z) => z.id === 'zone-new2');
  assert.equal(row.label, 'New zone');
  assert.equal(row.capacity, 0);
});

test('the search matches labels, and keeps the order', () => {
  assert.deepEqual(rowsAt(DAY, { query: 'serv' }).map((z) => z.id), ['server']);
  assert.deepEqual(rowsAt(DAY, { query: '  LOB ' }).map((z) => z.id), ['lobby']);
  assert.deepEqual(rowsAt(DAY, { query: 'zzz' }), []);
  assert.deepEqual(rowsAt(DAY, { query: '' }).map((z) => z.id), ['lobby', 'server']);
});

test('buildRegionZones still drops a zone nothing is counting (the panel is right to)', () => {
  // The headcount panel and every site total read this array, and buildMacro
  // sums `capacity` across it: a zone that can never fill must not be in it.
  // The rail's fix must stay on the rail's side of that line.
  const zones = buildRegionZones(STREAMS, {}, SAVED, DAY);
  assert.deepEqual(zones.map((z) => z.id), ['lobby']);
  assert.equal(zones[0].count, 12);
  assert.equal(zones[0].capacity, 50);
  // Nothing in zoneRows mutates the cards it was handed.
  zoneRows({ saved: SAVED, regionZones: zones, at: DAY });
  assert.deepEqual(zones.map((z) => z.id), ['lobby']);
  assert.equal(zones[0].count, 12);
});

test('a zone with no camera left is LISTED, marked, and not called configured', () => {
  // normalizeZone keeps this record rather than deleting the zone from every
  // surface at once; the rail is the one place it can be seen and removed.
  const saved = normalizeZones({
    ...SAVED,
    'zone-x': { id: 'zone-x', name: 'Orphan', maxCapacity: 9, cameras: [], boundaries: {} },
  });
  const rows = zoneRows({ saved, regionZones: buildRegionZones(STREAMS, {}, saved, DAY), at: DAY });
  const orphan = rows.find((z) => z.id === 'zone-x');
  assert.ok(orphan, 'a zone with no camera must still be listed');
  assert.equal(orphan.label, 'Orphan');
  assert.equal(orphan.broken, BROKEN_NO_CAMERA);
  // It says what is wrong instead of a profile that no longer means anything,
  // and it does not take the green tick a working zone gets.
  assert.equal(orphan.subtitle, BROKEN_LABEL[BROKEN_NO_CAMERA]);
  assert.equal(orphan.configured, false);
  assert.deepEqual(orphan.cameras, []);
  assert.equal(orphan.count, null);

  // Unconfigured sorts first, so the row needing attention is at the top.
  assert.deepEqual(rows.map((z) => z.id), ['zone-x', 'lobby', 'server']);
  // And the working zones are untouched by its presence.
  assert.equal(rows.find((z) => z.id === 'lobby').count, 12);
  assert.equal(rows.find((z) => z.id === 'server').broken, null);
});

// -- WHY a zone is not working --------------------------------------------
//
// The row carries a diagnosis, and the ONLY thing worth pinning about it is
// the ORDER. Several blocks can be true of one zone at once and only the
// first is shown, so these tests set up two at a time on purpose: a camera
// whose AI is off AND an account without the feature, a camera with no
// detector AND its AI off. Pass them in the wrong order and an operator is
// sent to a switch that would change nothing.

// A camera registry, keyed by monitor id, in the shape `GET /ai/cameras`
// returns: `id` is the AI camera id the fix link needs, which is NOT the
// monitor id this map is keyed by.
const REGISTRY = {
  // Counting away: master on, faces producing boxes.
  m1: { id: 'cam-1', ai: { enabled: true, mode: 'detect', faceRecognition: true } },
  // Armed, but the master switch is off.
  m9: { id: 'cam-9', ai: { enabled: false } },
};
const ok = (id) => ({ id, ai: { enabled: true, mode: 'detect', faceRecognition: true } });
const aiOff = (id) => ({ id, ai: { enabled: false } });
// enabled, but parked at mode 'off' -- off by the backend's own rule.
const parked = (id) => ({ id, ai: { enabled: true, mode: 'off', faceRecognition: true } });
// On, and nothing produces boxes: faces off, body detection not opted into.
//
// `restrictedZones.armed` is part of every real registry row (the backend's
// serializeAiCamera counts it from /restricted-zones) and it is what says this
// camera CARRIES the armed zone. The no-eyes diagnosis asks for it, because
// the panel its fix link opens only offers the body-detection switch on a
// camera that has a zone -- so a row without it is a row the rail must say
// nothing about. See the multi-camera test below.
const blind = (id, armed = 1) => ({
  id, ai: { enabled: true, mode: 'detect', faceRecognition: false }, restrictedZones: { armed },
});

const FULL = { headcount: true, restricted_zone: true };
const rowFor = (id, over = {}) => zoneRows({
  saved: SAVED,
  regionZones: buildRegionZones(STREAMS, {}, SAVED, DAY),
  at: DAY,
  ...over,
}).find((z) => z.id === id);

test('with no registry and no plan, nothing is diagnosed -- silence, not accusation', () => {
  // A rail rendered before `GET /ai/cameras` and the user have loaded. Saying
  // "Not in your plan" here would tell every customer they had not bought the
  // feature, on every first paint.
  for (const z of rowsAt(DAY)) assert.equal(z.blocked, null);
  // And an EMPTY plan object is "unknown", not "missing": only an explicit
  // false is a plan block.
  assert.equal(rowFor('server', { camByMonitor: REGISTRY, plan: {} }).blocked.code, 'ai-off');
});

test('a plan block comes FIRST, and carries no camera to go and fix', () => {
  // The server room is a no-entry zone on a camera whose AI is also off. Both
  // are true; only the one the operator cannot clear is worth saying.
  const z = rowFor('server', { camByMonitor: REGISTRY, plan: { restricted_zone: false } });
  assert.equal(z.blocked.code, 'plan');
  assert.equal(z.blocked.label, 'Not in your plan');
  // No cameraId => the rail offers no fix link. A button that cannot work is
  // the thing this whole change exists to stop.
  assert.equal(z.blocked.cameraId, null);
});

test('the two plan keys are not interchangeable: each blocks only its own kind of zone', () => {
  const noCounting = { camByMonitor: REGISTRY, plan: { headcount: false, restricted_zone: true } };
  // The lobby only counts, so losing head count blocks it...
  assert.equal(rowFor('lobby', noCounting).blocked.code, 'plan');
  // ...and the no-entry zone is untouched by it: it alarms, it does not count,
  // and its own camera's AI is off, which is what it should say instead.
  assert.equal(rowFor('server', noCounting).blocked.code, 'ai-off');

  const noZones = { camByMonitor: REGISTRY, plan: { headcount: true, restricted_zone: false } };
  assert.equal(rowFor('server', noZones).blocked.code, 'plan');
  assert.equal(rowFor('lobby', noZones).blocked, null);
});

test('AI off names the camera, so the fix link opens the right one', () => {
  const z = rowFor('server', { camByMonitor: REGISTRY, plan: FULL });
  assert.equal(z.blocked.code, 'ai-off');
  assert.equal(z.blocked.label, 'AI is off');
  // The AI camera id from the registry row, not the monitor id 'm9'.
  assert.equal(z.blocked.cameraId, 'cam-9');
});

test("a camera parked at mode 'off' reads as AI off, not as a missing detector", () => {
  // The slip this pins: reading `ai.enabled` alone. The flag is true here, so
  // a naive check calls the AI on, finds no producer and says "nothing is
  // detecting here" -- pointing at the detector switch on a camera whose
  // master switch is the thing that is off.
  const z = rowFor('server', { camByMonitor: { m9: parked('cam-9') }, plan: FULL });
  assert.equal(z.blocked.code, 'ai-off');
  // And on a COUNTING zone, where no-eyes is never checked, the naive version
  // reported nothing at all.
  const lobby = rowFor('lobby', { camByMonitor: { m1: parked('cam-1') }, plan: FULL });
  assert.equal(lobby.blocked.code, 'ai-off');
});

test('an armed zone with no producer says nothing is detecting; a counting one does not', () => {
  const z = rowFor('server', { camByMonitor: { m9: blind('cam-9') }, plan: FULL });
  assert.equal(z.blocked.code, 'no-eyes');
  assert.equal(z.blocked.cameraId, 'cam-9');
  // Head counting runs off the counter, not the face or body producers, so
  // the same camera under a counting zone is not faulted for it.
  const lobby = rowFor('lobby', { camByMonitor: { m1: blind('cam-1') }, plan: FULL });
  assert.equal(lobby.blocked, null);
});

test('no-eyes is only said about a camera the zone is actually armed on', () => {
  // A zone drawn on two views is ONE row in /restricted-zones, stored against
  // `cameras[0]` -- so the second camera reports `armed: 0`. It used to be
  // faulted anyway, and its Fix link opened a panel with no such switch in it,
  // because that panel hides the body toggle on a camera with no zone. The
  // engine does not read this zone on that camera either (zones are looked up
  // by monitorId), so the detector there could not have made it fire.
  const saved = {
    pair: {
      id: 'pair', name: 'Vault', cameras: ['m1', 'm9'], boundaries: { m1: BOX, m9: BOX },
      access: { mode: 'lockout' },
    },
  };
  const rowsOf = (byMon) => zoneRows({
    saved, regionZones: [], at: DAY, camByMonitor: byMon, plan: FULL,
  })[0];

  // Primary armed and producing; the second view blind but carrying no zone.
  assert.equal(rowsOf({ m1: ok('cam-1'), m9: blind('cam-9', 0) }).blocked, null);

  // The camera that DOES carry it is still diagnosed, and is the one named.
  const onPrimary = rowsOf({ m1: blind('cam-1'), m9: blind('cam-9', 0) });
  assert.equal(onPrimary.blocked.code, 'no-eyes');
  assert.equal(onPrimary.blocked.cameraId, 'cam-1');

  // AI off is NOT narrowed this way: the master switch is per camera, the
  // panel always offers it, and a zone write to that camera is refused while
  // it is off whichever view carries the stored row.
  assert.equal(rowsOf({ m1: ok('cam-1'), m9: aiOff('cam-9') }).blocked.code, 'ai-off');
});

test('body detection alone is enough to feed an armed zone', () => {
  const body = { m9: { id: 'cam-9', ai: { enabled: true, mode: 'detect', faceRecognition: false, zoneBodyDetection: true } } };
  assert.equal(rowFor('server', { camByMonitor: body, plan: FULL }).blocked, null);
});

test('a working camera is not diagnosed at all', () => {
  const z = rowFor('lobby', { camByMonitor: REGISTRY, plan: FULL });
  assert.equal(z.blocked, null);
});

test('a zone whose cameras are not in the registry yet is not diagnosed', () => {
  // Known-unknown: the zone exists, the registry has no row for its camera.
  // Nothing can be said about a camera nobody has described.
  assert.equal(rowFor('server', { camByMonitor: { m1: ok('cam-1') }, plan: FULL }).blocked, null);
});

test('the diagnosis names the FIRST camera with the problem, not a tally', () => {
  // A zone spanning two cameras, the second one off. The operator fixes them
  // one at a time, so the row points at one; a count would say how much is
  // wrong without saying where to start.
  const saved = {
    pair: {
      id: 'pair', name: 'Loading bay', cameras: ['m1', 'm9'], boundaries: { m1: BOX, m9: BOX },
      access: { mode: 'lockout' },
    },
  };
  const rows = zoneRows({
    saved,
    regionZones: [],
    at: DAY,
    camByMonitor: { m1: ok('cam-1'), m9: aiOff('cam-9') },
    plan: FULL,
  });
  assert.equal(rows[0].blocked.code, 'ai-off');
  assert.equal(rows[0].blocked.cameraId, 'cam-9');
});

test('`restricted` is the access mode, not the profile -- and public is not restricted', () => {
  // The server room is saved with access.mode 'lockout'.
  assert.equal(rowFor('server', { camByMonitor: REGISTRY, plan: FULL }).restricted, true);
  // The lobby has no access record at all, as every zone saved before access
  // modes existed does. Absent must NOT read as armed.
  assert.equal(rowFor('lobby', { camByMonitor: REGISTRY, plan: FULL }).restricted, false);

  const open = { open: { id: 'open', name: 'Atrium', cameras: ['m1'], access: { mode: 'public' } } };
  const row = zoneRows({ saved: open, regionZones: [], at: DAY, camByMonitor: REGISTRY, plan: FULL })[0];
  assert.equal(row.restricted, false);
  // A public zone counts, so it is the head-count key that gates it.
  assert.equal(zoneRows({
    saved: open, regionZones: [], at: DAY, camByMonitor: REGISTRY, plan: { headcount: false },
  })[0].blocked.code, 'plan');
});

/**
 * The subtitle, which is the only line on the row that can say what the zone
 * DOES.
 *
 * The profile used to win it outright, and every zone has one: `defaultRoom()`
 * applies ROOM_PROFILES[0] to all of them, so the rail printed "Workplace"
 * over a room nobody may enter and the access mode never reached the screen at
 * all. An operator could not tell a counting area from a no-entry zone by
 * looking at the list -- which is the one distinction it has to carry, and the
 * one a zone list is read for.
 */
test('a counting zone subtitles as its MODE, not as its profile', () => {
  const counting = {
    hall: {
      id: 'hall', name: 'Main hall', cameras: ['m1'],
      // The shape every zone this page creates has: a profile from
      // `defaultRoom()` and an access record from `defaultAccess()`.
      profile: 'workplace', access: { mode: 'public' },
    },
  };
  const row = zoneRows({ saved: counting, regionZones: [], at: DAY })[0];
  assert.equal(row.subtitle, 'Counting only — no entry alarm');
  // The regression, stated as itself: 'Workplace' is what the row printed for
  // every zone, whatever it was for.
  assert.notEqual(row.subtitle, 'Workplace');
});

test('a lockout zone subtitles as lockout, however it is profiled', () => {
  // Profiled 'workplace' -- the default -- while armed as a lockout, which is
  // exactly the zone the old order hid: the profile is the least informative
  // field on it and it was the only one shown.
  const locked = {
    vault: {
      id: 'vault', name: 'Vault', cameras: ['m1'],
      profile: 'workplace', access: { mode: 'lockout' },
    },
  };
  const row = zoneRows({ saved: locked, regionZones: [], at: DAY })[0];
  assert.equal(row.subtitle, 'Strict lockout (max = 0)');
  assert.notEqual(row.subtitle, 'Workplace');
  // And the row's own answer to the same question agrees with what it prints.
  // The subtitle reads the mode the line above `restricted` computed; it does
  // not ask a second time, so these two cannot disagree.
  assert.equal(row.restricted, true);
});

test('a zone with NO access record still falls back to its profile', () => {
  // Every zone saved before access modes existed. The profile is the only
  // thing it has to say for itself, and it is the subtitle those rows already
  // showed -- so keeping it behind the mode is what makes this change
  // additive rather than a line going blank.
  const old = { lobby: { id: 'lobby', name: 'Lobby', cameras: ['m1'], profile: 'transit' } };
  assert.equal(
    zoneRows({ saved: old, regionZones: [], at: DAY })[0].subtitle,
    'Transit / Lobby',
  );
  // An unrecognised mode is no mode: a value this build does not know must
  // fall through to the profile rather than print nothing.
  const odd = {
    lobby: { id: 'lobby', name: 'Lobby', cameras: ['m1'], profile: 'transit', access: { mode: 'nonsense' } },
  };
  assert.equal(
    zoneRows({ saved: odd, regionZones: [], at: DAY })[0].subtitle,
    'Transit / Lobby',
  );
});

test('a zone with neither mode nor profile still says it is configured', () => {
  // Synced from the server: no profile column there, and no access record
  // until it is edited here. "Not configured" beside a green tick would be
  // the row contradicting itself, so it degrades one step instead.
  const synced = { z1: { id: 'z1', name: 'Imported zone', cameras: ['m1'] } };
  const row = zoneRows({ saved: synced, regionZones: [], at: DAY })[0];
  assert.equal(row.subtitle, 'Configured');
  assert.equal(row.configured, true);
  // And a live card with nothing stored behind it is the other way round.
  const live = zoneRows({
    saved: {}, regionZones: [{ id: 'm1', label: 'Lobby cam', cameraIds: ['m1'], count: 3, capacity: 0 }], at: DAY,
  })[0];
  assert.equal(live.subtitle, 'Not configured');
  assert.equal(live.configured, false);
});

test('a broken zone still outranks both: it says what is wrong', () => {
  // The order above the mode is unchanged. A stored record that cannot work
  // must not print a mode that implies it does.
  const broken = {
    gone: {
      id: 'gone', name: 'Old store', cameras: [],
      profile: 'workplace', access: { mode: 'lockout' }, broken: BROKEN_NO_CAMERA,
    },
  };
  const row = zoneRows({ saved: broken, regionZones: [], at: DAY })[0];
  assert.equal(row.subtitle, BROKEN_LABEL[BROKEN_NO_CAMERA]);
  assert.notEqual(row.subtitle, 'Strict lockout (max = 0)');
});

/**
 * "Counting only": the one thing this panel reports that is NOT a fault.
 *
 * A counting zone works. The reason it is reported at all is that what it does
 * not do is invisible -- it raises no entry alert, and nothing said so -- and
 * the reason it is reported NARROWLY is that most zones here are counting
 * areas and are right to be. A line on all of them is noise, and noise on this
 * rail is how the next real fault goes unread.
 */
const counting = (over = {}) => ({
  lobby: {
    id: 'lobby', name: 'Lobby', cameras: ['m1'], boundaries: { m1: BOX },
    profile: 'workplace', access: { mode: 'public' }, ...over,
  },
});

const advise = (saved, over = {}) => zoneRows({
  saved, regionZones: [], at: DAY, camByMonitor: REGISTRY, plan: FULL, ...over,
})[0];

test('a counting zone with no capacity alerts on nothing, and is told so', () => {
  // Not on entry, because it counts. Not on capacity, because there is none
  // to exceed. It is a shape reporting a number nobody is watching -- and the
  // state a zone lands in when it was saved under a lockout, whose capacity
  // the save forced to 0, and then put back into counting mode.
  const row = advise(counting());
  assert.equal(row.blocked.code, 'counting-only');
  assert.equal(row.blocked.label, COUNTING_ONLY_LABEL);
  // The ZONE is named, never a camera: nothing on a camera's panel decides
  // what a zone alarms on, so a camera link here would be a dead one.
  assert.equal(row.blocked.cameraId, null);
  assert.equal(row.blocked.zoneId, 'lobby');
  assert.equal(accessStepPath(row.blocked.zoneId), '/occupancy/zone-setup?zone=lobby&rules=access');
  // Advisory, so the rail keeps the ordinary icon rather than the wrench.
  assert.equal(row.blocked.advisory, true);
  // An explicit 0 is the same answer as none at all.
  assert.equal(advise(counting({ maxCapacity: 0 })).blocked.code, 'counting-only');
});

test('a zone whose profile and capacity say "count people here" stays SILENT', () => {
  // THE CASE THAT MUST NOT FIRE.
  assert.equal(advise(counting({ maxCapacity: 60 })).blocked, null);
  assert.equal(advise(counting({ maxCapacity: 1 })).blocked, null);
  // A string from storage counts as a limit, as it does everywhere else on
  // the row (`Number(room?.maxCapacity)`).
  assert.equal(advise(counting({ maxCapacity: '45' })).blocked, null);
});

test('a zone that already alarms is never told it only counts', () => {
  // Capacity 0 is NORMAL on a lockout -- the save forces it, because nobody
  // is permitted -- so the capacity signal must never reach an armed zone.
  assert.equal(advise(counting({ access: { mode: 'lockout' }, maxCapacity: 0 })).blocked, null);
  // The site's own server room: a lockout on capacity 0, with its camera
  // working, so there is nothing at all to say about it. (Through REGISTRY it
  // reports `ai-off`, which is a real fault and a different test.)
  assert.equal(
    rowFor('server', { camByMonitor: { ...REGISTRY, m9: ok('cam-9') }, plan: FULL }).blocked,
    null,
  );
});

test('the guard intent names ONE zone, and only while the URL says so', () => {
  // A zone plainly meant to count, reached through the Restricted zone link.
  // The click said "guard" and the stored zone says "counting"; this is the
  // only place that mismatch is visible, because the seeding cannot fix it --
  // a stored zone must keep its own mode when opened.
  const quiet = counting({ maxCapacity: 60 });
  assert.equal(advise(quiet).blocked, null);
  assert.equal(advise(quiet, { guardIntent: 'lobby' }).blocked.code, 'counting-only');
  // Another zone's id says nothing about this one.
  assert.equal(advise(quiet, { guardIntent: 'somewhere-else' }).blocked, null);
  // And an intent on a zone that already alarms is already satisfied.
  assert.equal(
    advise(counting({ access: { mode: 'lockout' } }), { guardIntent: 'lobby' }).blocked,
    null,
  );
});

test('a camera view with nothing drawn on it is not a zone with the wrong mode', () => {
  // buildRegionZones emits a whole-view card for a camera that is counting
  // with no zone on it. Those are rows in this list and always have been, and
  // they have NO stored record -- so they read as counting with no capacity,
  // which is every bit of the signal and none of the meaning. The row already
  // says "Not configured"; telling it to go and change its access mode would
  // point at a zone that does not exist.
  const live = zoneRows({
    saved: {},
    regionZones: [{ id: 'm1', label: 'Lobby cam', cameraIds: ['m1'], count: 3, capacity: 0 }],
    at: DAY, camByMonitor: REGISTRY, plan: FULL,
  })[0];
  assert.equal(live.subtitle, 'Not configured');
  assert.equal(live.blocked, null);
});

test('a broken zone is not told about its access mode', () => {
  // It has no camera left, so it counts nothing and alarms on nothing. The
  // row already says what is wrong and what to do -- delete it -- and a
  // second line about entry alerts would be advice about a zone that cannot
  // run at all.
  const orphan = zoneRows({
    // Through normalizeZones, which is what stamps `broken` on a record with
    // no camera left -- the same way the page loads it.
    saved: normalizeZones({
      gone: { id: 'gone', name: 'Old store', cameras: [], boundaries: {}, access: { mode: 'public' } },
    }),
    regionZones: [], at: DAY, camByMonitor: REGISTRY, plan: FULL,
  })[0];
  assert.equal(orphan.broken, BROKEN_NO_CAMERA);
  assert.equal(orphan.blocked, null);
});

test('a draft is never diagnosed: nothing is wrong with a zone still being drawn', () => {
  const rows = zoneRows({
    saved: {},
    regionZones: [],
    draft: { id: 'draft-1', name: 'New zone', cameras: ['m9'] },
    at: DAY,
    camByMonitor: { m9: aiOff('cam-9') },
    plan: { headcount: false, restricted_zone: false },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].blocked, null);
  assert.equal(rows[0].restricted, false);
});

// ── paused ──────────────────────────────────────────────────────────────────
// A zone can now be stood down without being deleted, and the row has to say
// so: a zone that is not guarding must not look like one that is. The rail
// reads `paused` for the badge, for the icon (which it takes off the green
// tick) and for the wording of the menu item.

test('a stored zone that is switched off reads as paused', () => {
  const rows = rowsAt(DAY, {
    saved: { ...SAVED, server: { ...SAVED.server, enabled: false } },
  });
  const server = rows.find((z) => z.id === 'server');
  assert.equal(server.paused, true);
  // Still a configured, no-entry zone -- the pause says whether it is doing
  // its job, not what its job is. A row that dropped either fact would make a
  // paused lockout indistinguishable from a counting area.
  assert.equal(server.configured, true);
  assert.equal(server.restricted, true);
});

test('a zone nobody has paused is not marked paused, including every zone saved before the flag', () => {
  const rows = rowsAt(DAY);
  // SAVED carries no `enabled` at all: the column defaults to true and the
  // engine arms these zones, so inferring "paused" from silence would put the
  // badge on every zone in an existing deployment.
  assert.deepEqual(rows.map((z) => z.paused), [false, false]);
  assert.equal(rowsAt(DAY, { saved: { ...SAVED, lobby: { ...SAVED.lobby, enabled: true } } })
    .find((z) => z.id === 'lobby').paused, false);
});

test('a draft cannot be paused: there is no armed row to switch off', () => {
  const rows = zoneRows({
    saved: {}, regionZones: [], at: DAY,
    draft: { id: 'draft-1', name: 'New zone', cameras: ['m9'] },
  });
  assert.equal(rows[0].paused, false);
});

test('a paused zone says PAUSED before it says what it is for', () => {
  // The subtitle is the row's sentence, and the mode is not the headline on a
  // zone that is switched off: "Strict lockout" alone reads as a working
  // no-entry zone. Paused goes in front of it, and in front of the profile
  // that stands in for it on a zone with no access record.
  const rows = rowsAt(DAY, { saved: { ...SAVED, server: { ...SAVED.server, enabled: false } } });
  const server = rows.find((z) => z.id === 'server');
  assert.equal(server.subtitle, 'Paused \u00b7 Strict lockout (max = 0)');
  // And the live zone beside it is untouched. (SAVED.lobby carries neither an
  // access mode nor a profile, so 'Configured' is its own subtitle -- the
  // point is that nothing was prefixed to it.)
  assert.equal(rows.find((z) => z.id === 'lobby').subtitle, 'Configured');
});

test('a paused zone is diagnosed as paused, not as broken and not as a camera fault', () => {
  const row = zoneRows({
    saved: { server: { ...SAVED.server, enabled: false } },
    regionZones: [], at: DAY, camByMonitor: REGISTRY, plan: FULL,
  })[0];
  assert.equal(row.blocked.code, 'paused');
  assert.equal(row.blocked.label, PAUSED_LABEL);
  assert.match(row.blocked.label, /not guarding/);
  // NOT a fault: nothing is broken and nobody is being asked to fix a camera.
  // The rail reads this to keep the wrench off the row.
  assert.equal(row.blocked.advisory, true);
  assert.equal(row.broken, null);
  // It names the ZONE, because the zone is what gets changed. No camera: no
  // panel in Camera Setup resumes anything.
  assert.equal(row.blocked.zoneId, 'server');
  assert.equal(row.blocked.cameraId, null);
});

test('the pause outranks a camera fault, and a plan block outranks the pause', () => {
  const paused = { server: { ...SAVED.server, enabled: false } };
  // A broken camera under a paused zone: the pause is the reason it is quiet
  // NOW, and the camera is the reason it would be quiet if it ran. Saying the
  // second would send the operator to fix a camera for a zone that would
  // still not guard when they came back.
  //
  // Both camera faults, so neither ordering is pinned by accident: m9's AI is
  // off in REGISTRY, and `blind` is a camera with the master switch on and
  // nothing producing boxes.
  for (const byMon of [REGISTRY, { m9: blind('cam-9') }]) {
    const row = zoneRows({ saved: paused, regionZones: [], at: DAY, camByMonitor: byMon, plan: FULL })[0];
    assert.equal(row.blocked.code, 'paused');
    assert.equal(row.paused, true);
  }
  // And with the pause lifted, the camera fault is exactly what it was.
  const live = zoneRows({
    saved: { server: SAVED.server }, regionZones: [], at: DAY, camByMonitor: REGISTRY, plan: FULL,
  })[0];
  assert.equal(live.blocked.code, 'ai-off');

  // Except where the account cannot arm the zone at all. Resuming is refused
  // by the licence check, so offering Resume there would be a control that
  // cannot work -- the one thing this rail will not do.
  const gated = zoneRows({
    saved: paused, regionZones: [], at: DAY, camByMonitor: REGISTRY,
    plan: { headcount: true, restricted_zone: false },
  })[0];
  assert.equal(gated.blocked.code, 'plan');
  assert.equal(gated.paused, false, 'nothing offers a resume that would be refused');
});

test('a counting zone is never called paused: the flag changes nothing it does', () => {
  // `enabled` is the restricted-zone row's flag. Head counting is configured
  // on the camera and is not touched by it, so a counting area with the flag
  // off goes on counting -- and a row saying Paused over it, with a Resume
  // beside it, would be naming a state nobody can see and offering a switch
  // that changes nothing.
  const rows = rowsAt(DAY, { saved: { ...SAVED, lobby: { ...SAVED.lobby, enabled: false } } });
  const lobby = rows.find((z) => z.id === 'lobby');
  assert.equal(lobby.paused, false);
  assert.equal(lobby.subtitle, 'Configured');   // no prefix, as for any live zone
  assert.notEqual(lobby.blocked?.code, 'paused');
});
