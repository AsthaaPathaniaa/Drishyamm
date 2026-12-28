/**
 * Tests for the gate status derivation — whether a gate's 0 / 0 means "nobody
 * walked through" or "nothing is watching".
 *
 * Runs on Node's built-in test runner (`npm test`). The fixtures are shaped
 * exactly like GET /ai/footfall/cameras rows (see the AI service's
 * api/routes/footfall.py), including the detail that `session` is always
 * present and it is `last_update_age_sec` that goes null.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { GATE_STALE_SEC, buildLineZones, gateStatus } from './occupancy-data.js';

/** One row of GET /ai/footfall/cameras. */
const cam = ({ session, today, ...over } = {}) => ({
  camera_id: 'ff-uuid-1',
  camera_code: 'MON7',
  camera_name: 'Front entrance',
  camera_status: 'online',
  footfall_enabled: true,
  line: { a: [0.1, 0.6], b: [0.9, 0.6] },
  direction: 'right_is_in',
  ...over,
  today: { in: 0, out: 0, falls: 0, ...today },
  // What the AI service sends for a camera the pipeline has never fed: the
  // block is there, the age is null.
  session: {
    in: 0, out: 0, falls: 0, active_tracks: 0, last_update_age_sec: null, ...session,
  },
});

test('a counter that has never been fed is not counting, and says why', () => {
  const s = gateStatus(cam());
  assert.equal(s.state, 'off');
  assert.equal(s.counting, false);
  assert.equal(s.label, 'Not counting');
  assert.equal(s.detail, 'AI is off for this camera');
  assert.equal(s.ageSec, null);
});

test('a missing session block reads the same way as a null age', () => {
  // Nothing sends this today, but a gate must never be called "counting"
  // because a field it depends on was absent.
  assert.equal(gateStatus({ camera_id: 'x' }).state, 'off');
  assert.equal(gateStatus({ camera_id: 'x', session: undefined }).state, 'off');
  assert.equal(gateStatus(null).state, 'off');
  assert.equal(gateStatus(undefined).state, 'off');
});

test('a fed counter is counting, and age 0 is not mistaken for no age', () => {
  // Number(null) is 0, so a null age and a just-updated one are one keystroke
  // apart. They mean opposite things.
  assert.equal(gateStatus(cam({ session: { last_update_age_sec: 0 } })).state, 'counting');
  assert.equal(gateStatus(cam({ session: { last_update_age_sec: 0 } })).counting, true);
  assert.equal(gateStatus(cam({ session: { last_update_age_sec: 1.4 } })).state, 'counting');
  assert.equal(gateStatus(cam({ session: { last_update_age_sec: 59.9 } })).state, 'counting');
  assert.equal(gateStatus(cam({ session: { last_update_age_sec: 12 } })).detail, '');
});

test('the stale boundary is exactly GATE_STALE_SEC, inclusive', () => {
  assert.equal(GATE_STALE_SEC, 60);
  assert.equal(gateStatus(cam({ session: { last_update_age_sec: GATE_STALE_SEC } })).state, 'counting');
  assert.equal(gateStatus(cam({ session: { last_update_age_sec: GATE_STALE_SEC + 0.1 } })).state, 'stale');
});

test('a stale counter says how long it has been, in a readable unit', () => {
  const soon = gateStatus(cam({ session: { last_update_age_sec: 75 } }));
  assert.equal(soon.state, 'stale');
  assert.equal(soon.counting, false);
  assert.equal(soon.label, 'No recent picture');
  assert.match(soon.detail, /75s/);
  assert.equal(soon.ageSec, 75);
  assert.match(gateStatus(cam({ session: { last_update_age_sec: 240 } })).detail, /4 min/);
});

test('a non-numeric age is treated as no age, never as fresh', () => {
  assert.equal(gateStatus(cam({ session: { last_update_age_sec: 'soon' } })).state, 'off');
  assert.equal(gateStatus(cam({ session: { last_update_age_sec: NaN } })).state, 'off');
});

test('buildLineZones carries the status onto every gate row', () => {
  const zones = buildLineZones({
    cameras: [
      cam({ camera_id: 'a', camera_code: 'A', today: { in: 40, out: 38 }, session: { last_update_age_sec: 3 } }),
      cam({ camera_id: 'b', camera_code: 'B', today: { in: 12, out: 9 } }),
      cam({ camera_id: 'c', camera_code: 'C', today: { in: 1, out: 0 }, session: { last_update_age_sec: 600 } }),
    ],
  }, {
    A: { name: 'Front door', groupName: 'Main block' },
  });
  const by = Object.fromEntries(zones.map((z) => [z.monitorId, z]));
  assert.equal(by.A.status.state, 'counting');
  assert.equal(by.B.status.state, 'off');
  assert.equal(by.C.status.state, 'stale');
  // The numbers themselves are untouched: the All-gates total and the
  // dashboard tiles still add up today's real history.
  assert.equal(by.B.in, 12);
  assert.equal(by.B.out, 9);
  assert.equal(by.B.inside, 3);
  assert.equal(by.A.label, 'Front door');
});

test('a gate that is switched off is still not listed at all', () => {
  // Unchanged behaviour, pinned because the status work is next to it: the
  // matrix is gates, and a camera with footfall off is not a gate.
  const zones = buildLineZones({ cameras: [cam({ footfall_enabled: false })] });
  assert.equal(zones.length, 0);
});

// ── Rooms: is the camera counting, and does the card say so? ────────────────
//
// THE DROP THESE PIN. A room card printed "No data" beside its own live
// number. `offline` was `streams.every((s) => s.status !== 'online')`, and the
// head-count worker publishes five statuses -- starting, online, reconnecting,
// stopped, error -- of which only one is that word. So a stream re-establishing
// its RTSP session, which still publishes counts, forced the room to `idle`,
// and `idle` was labelled "No data" while the card rendered `6 / 11` from the
// same payload. Four separate situations shared that one sentence; they are
// now four.

import {
  COUNT_FRESH_SEC, STATUS_LABEL, buildRegionZones, feedState, regionStatus,
} from './occupancy-data.js';

/** One head-count stream, the way GET /streams serialises one. */
const stream = (over = {}) => ({
  id: 'm1',
  name: 'Lobby cam',
  status: 'online',
  counts: { heads: 6 },
  zone_counts: {},
  count_age_s: 2,
  count_reliable: true,
  connected: true,
  seconds_since_last_frame: 0.4,
  ...over,
});

const roomOf = (s, rooms = {}) => buildRegionZones([s], {}, rooms)[0];

test('feedState: the five statuses the detector actually publishes', () => {
  assert.equal(feedState(stream({ status: 'online' })), 'counting');
  assert.equal(feedState(stream({ status: 'stopped' })), 'dark');
  assert.equal(feedState(stream({ status: 'error' })), 'dark');
  // The two that used to read as a dead camera. Both are still being fed.
  assert.equal(feedState(stream({ status: 'reconnecting' })), 'counting');
  assert.equal(feedState(stream({ status: 'starting' })), 'counting');
  assert.equal(feedState(null), 'dark');
});

test('feedState: a fresh count beats any status string, including an unknown one', () => {
  // The safety net. A status nobody anticipated must not silently join the
  // dead while the detector is still handing us numbers.
  assert.equal(feedState(stream({ status: 'degraded', count_age_s: 1 })), 'counting');
  assert.equal(feedState(stream({ status: undefined, count_age_s: 1 })), 'counting');
});

test('feedState: without a fresh count, a non-online stream is reconnecting, not dark', () => {
  const old = { status: 'reconnecting', count_age_s: COUNT_FRESH_SEC + 1, seconds_since_last_frame: 120 };
  assert.equal(feedState(stream(old)), 'reconnecting');
  // No age at all is the same answer: unknown is not the same as stopped.
  assert.equal(
    feedState(stream({ status: 'reconnecting', count_age_s: null, seconds_since_last_frame: null })),
    'reconnecting',
  );
});

test('feedState: a stopped stream is dark however fresh its last number was', () => {
  // Fresh-count-wins must not resurrect a stream the detector has let go.
  assert.equal(feedState(stream({ status: 'stopped', count_age_s: 0 })), 'dark');
});

test('a reconnecting camera with six people does not say "No data"', () => {
  // The reported symptom, end to end: 6 / 11 on the card, "No data" beside it.
  const room = roomOf(stream({ status: 'reconnecting', counts: { heads: 6 } }),
    { m1: { id: 'm1', name: 'Lobby', cameras: ['m1'], maxCapacity: 11 } });
  assert.equal(room.count, 6);
  assert.equal(room.capacity, 11);
  assert.equal(room.offline, false);
  assert.equal(room.counting, true);
  assert.notEqual(room.status, 'idle');
  assert.equal(STATUS_LABEL[room.status], 'Normal');
});

test('an empty room that is being counted reads Empty, not No data', () => {
  const room = roomOf(stream({ counts: { heads: 0 } }));
  assert.equal(room.count, 0);
  assert.equal(room.counting, true);
  assert.equal(room.status, 'empty');
  assert.equal(STATUS_LABEL.empty, 'Empty');
});

test('a dropped feed keeps its last number and says it is reconnecting', () => {
  const room = roomOf(stream({
    status: 'reconnecting', counts: { heads: 6 }, count_age_s: 600, seconds_since_last_frame: 600,
  }));
  // The number stays on the card: a last-known six is more use than a blank.
  assert.equal(room.count, 6);
  assert.equal(room.counting, false);
  assert.equal(room.offline, false);
  assert.equal(room.status, 'stale');
  assert.equal(STATUS_LABEL.stale, 'Reconnecting');
});

test('a stopped camera is the only one that reads as an absence of data', () => {
  const room = roomOf(stream({ status: 'stopped' }));
  assert.equal(room.offline, true);
  assert.equal(room.status, 'idle');
  assert.equal(STATUS_LABEL.idle, 'Not counting');
});

test('one live camera keeps a multi-camera room live', () => {
  // Unchanged rule, re-pinned through the new test: one live view of a hall
  // is still a live count of part of it.
  const room = buildRegionZones(
    [stream({ id: 'm1', status: 'stopped', counts: { heads: 0 } }),
      stream({ id: 'm2', status: 'online', counts: { heads: 4 } })],
    {},
    { hall: { id: 'hall', name: 'Hall', cameras: ['m1', 'm2'], maxCapacity: 20 } },
  )[0];
  assert.equal(room.count, 4);
  assert.equal(room.offline, false);
  assert.equal(room.counting, true);
});

test('regionStatus: zero is a measurement, and the bands are untouched', () => {
  assert.equal(regionStatus({ count: 0, capacity: 10, minCapacity: 0 }), 'empty');
  assert.equal(regionStatus({ count: 0, capacity: 0, minCapacity: 0 }), 'empty');
  // Under-staffed still wins over empty: a room with a minimum that is empty
  // is a staffing problem, not a quiet one.
  assert.equal(regionStatus({ count: 0, capacity: 10, minCapacity: 2 }), 'under');
  assert.equal(regionStatus({ count: 1, capacity: 10, minCapacity: 0 }), 'ok');
  assert.equal(regionStatus({ count: 8, capacity: 10, minCapacity: 0 }), 'busy');
  assert.equal(regionStatus({ count: 9, capacity: 10, minCapacity: 0 }), 'full');
  assert.equal(regionStatus({ count: 10, capacity: 10, minCapacity: 0 }), 'breach');
});
