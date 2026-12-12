/**
 * Tests for the live-tracking session store. Node's built-in runner:
 *   node --test src/modules/person-tracking/live-session.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  accumulate,
  capStore,
  createStore,
  formatAgo,
  groupStops,
  mergeCandidates,
  queryCachingUnavailable,
  staleAgeSec,
} from './live-session.js';

const T0 = Date.parse('2026-11-05T10:00:00Z');

// One candidate `sec` seconds after T0 on `cam`.
function cand(id, sec, { cam = 'cam-a', sim = 0.5, track = null } = {}) {
  return {
    appearance_id: id,
    camera_id: cam,
    track_id: track,
    occurred_at: new Date(T0 + sec * 1000).toISOString(),
    similarity: sim,
  };
}

const ids = (store) => [...store.keys()].sort();

// ── mergeCandidates ─────────────────────────────────────────────────────────

test('merge is idempotent', () => {
  const batch = [cand('a', 0), cand('b', 5), cand('c', 10)];
  const once = mergeCandidates(createStore(), batch);
  const twice = mergeCandidates(once, batch);
  assert.deepEqual(ids(twice), ids(once));
  assert.deepEqual([...twice.values()], [...once.values()]);
});

test('merge never shrinks — a record missing from a later poll stays', () => {
  let store = mergeCandidates(createStore(), [cand('a', 0), cand('b', 5)]);
  store = mergeCandidates(store, [cand('c', 900)]);   // window moved on: a, b aged out
  store = mergeCandidates(store, []);                 // an empty poll
  assert.deepEqual(ids(store), ['a', 'b', 'c']);
});

test('merge dedupes by appearance_id and keeps the newer copy', () => {
  let store = mergeCandidates(createStore(), [cand('a', 0, { sim: 0.4 })]);
  store = mergeCandidates(store, [cand('a', 0, { sim: 0.6 }), cand('a', 0, { sim: 0.6 })]);
  assert.equal(store.size, 1);
  assert.equal(store.get('a').similarity, 0.6);
});

test('merge does not mutate its input and skips records without an id', () => {
  const base = mergeCandidates(createStore(), [cand('a', 0)]);
  const next = mergeCandidates(base, [cand('b', 1), { camera_id: 'x' }, null]);
  assert.deepEqual(ids(base), ['a']);
  assert.deepEqual(ids(next), ['a', 'b']);
});

test('merge keys numeric and string ids the same way', () => {
  const store = mergeCandidates(mergeCandidates(createStore(), [cand(7, 0)]), [cand('7', 0)]);
  assert.equal(store.size, 1);
});

// ── groupStops ──────────────────────────────────────────────────────────────

test('stops split on a gap over the window, per camera, joined by track_id', () => {
  const stops = groupStops([
    cand('a', 0), cand('b', 20), cand('c', 100),             // cam-a: 2 stops
    cand('d', 0, { cam: 'cam-b', track: 't1' }),
    cand('e', 300, { cam: 'cam-b', track: 't1' }),            // same track: 1 stop
  ]);
  const shape = stops.map((s) => s.map((c) => c.appearance_id).join('')).sort();
  assert.deepEqual(shape, ['ab', 'c', 'de']);
});

// ── capStore ────────────────────────────────────────────────────────────────

test('cap is a no-op under the limit', () => {
  const store = mergeCandidates(createStore(), [cand('a', 0), cand('b', 1)]);
  assert.equal(capStore(store, 5), store);
});

test('cap drops the oldest unprotected records first', () => {
  // One stop, a record every second. Best is in the middle.
  const batch = Array.from({ length: 10 }, (_, i) => cand(`r${i}`, i, { sim: i === 5 ? 0.9 : 0.5 }));
  const capped = capStore(mergeCandidates(createStore(), batch), 6);
  assert.equal(capped.size, 6);
  assert.deepEqual(ids(capped), ['r0', 'r5', 'r6', 'r7', 'r8', 'r9']);
});

test('cap keeps first, last and best of every stop, and the stop count', () => {
  const batch = [];
  for (let s = 0; s < 3; s += 1) {
    const cam = `cam-${s}`;
    for (let i = 0; i < 20; i += 1) batch.push(cand(`${cam}-${i}`, s * 1000 + i, { cam, sim: i === 7 ? 0.9 : 0.5 }));
  }
  const store = mergeCandidates(createStore(), batch);
  const capped = capStore(store, 9);
  assert.equal(capped.size, 9);
  for (let s = 0; s < 3; s += 1) {
    for (const i of [0, 7, 19]) assert.ok(capped.has(`cam-${s}-${i}`), `cam-${s}-${i} kept`);
  }
  assert.equal(groupStops([...capped.values()]).length, groupStops([...store.values()]).length);
});

test('cap never splits a stop by opening a gap wider than the window', () => {
  // Records every 20 s: dropping any one leaves a 40 s hole > 30 s window.
  const batch = Array.from({ length: 6 }, (_, i) => cand(`r${i}`, i * 20));
  const store = mergeCandidates(createStore(), batch);
  const capped = capStore(store, 2);
  assert.equal(capped.size, 6);   // all protected: stay over the cap rather than split
  assert.equal(groupStops([...capped.values()]).length, 1);
});

test('cap does not mutate its input', () => {
  const store = mergeCandidates(createStore(), Array.from({ length: 10 }, (_, i) => cand(`r${i}`, i)));
  capStore(store, 3);
  assert.equal(store.size, 10);
});

test('accumulate stays idempotent with the cap applied', () => {
  const batch = Array.from({ length: 50 }, (_, i) => cand(`r${i}`, i));
  const once = accumulate(createStore(), batch, 10);
  const twice = accumulate(once, [], 10);
  assert.deepEqual(ids(twice), ids(once));
  assert.equal(once.size, 10);
});

// ── staleness ───────────────────────────────────────────────────────────────

test('a stop is stale only once its newest record leaves the live window', () => {
  const windowMs = 15 * 60_000;
  const newest = new Date(T0).toISOString();
  assert.equal(staleAgeSec(newest, T0 + 14 * 60_000, windowMs), null);
  assert.equal(staleAgeSec(newest, T0 + 20 * 60_000, windowMs), 1200);
  assert.equal(staleAgeSec('not a date', T0, windowMs), null);
});

test('formatAgo reads as minutes', () => {
  assert.equal(formatAgo(45), '45s');
  assert.equal(formatAgo(16 * 60 + 30), '16 min');
  assert.equal(formatAgo(125 * 60), '2h 5m');
});

// ── thinning follows the window the page actually uses ──────────────────────

test('accumulate thins by the window it is given, not the 30 s default', () => {
  // Records 60 s apart: one stop under a 300 s window, six stops under 30 s.
  const batch = Array.from({ length: 6 }, (_, i) => cand(`r${i}`, i * 60));
  const store = mergeCandidates(createStore(), batch);
  assert.equal(groupStops([...store.values()], 300).length, 1);
  assert.equal(groupStops([...store.values()], 30).length, 6);

  // At 30 s every record is its own stop, so all six are first-and-last and
  // protected — the store stays over the cap.
  assert.equal(accumulate(createStore(), batch, 3).size, 6);
  // At 300 s they are one stop, so the middle records can go and the cap holds.
  const thinned = accumulate(createStore(), batch, 3, 300);
  assert.equal(thinned.size, 3);
  // Thinning must not change the stop count under the window it thinned by.
  assert.equal(groupStops([...thinned.values()], 300).length, 1);
  assert.ok(thinned.has('r0') && thinned.has('r5'), 'first and last kept');
});

// ── live mode under the appearance throttle ─────────────────────────────────
//
// The service now indexes one record every APPEARANCE_MIN_INTERVAL_SEC (180)
// for a track it has already identified, instead of one every 12 s. Live mode
// merges what each poll returns into a rolling store and clusters it on
// PRESENCE_GAP_SEC (300). These pin the relationship the throttle depends on:
// as long as the write interval stays under the clustering gap, a person who
// stands still is still ONE stop that stays on screen. If the interval ever
// rose above the gap, every throttled write would become its own stop and the
// operator would watch one motionless person turn into a list.

const THROTTLE_INTERVAL_SEC = 180;   // mirrors settings.appearance_min_interval_sec
const PRESENCE_GAP = 300;            // mirrors PRESENCE_GAP_SEC

test('a person standing still is one stop at the throttled write rate', () => {
  // An hour of standing in view, as the index now records it.
  const hour = [];
  for (let i = 0; i * THROTTLE_INTERVAL_SEC <= 3600; i += 1) {
    hour.push(cand(`r${i}`, i * THROTTLE_INTERVAL_SEC));
  }
  assert.ok(hour.length >= 20, 'an hour of throttled writes');
  const stops = groupStops(hour, PRESENCE_GAP);
  assert.equal(stops.length, 1, 'the whole hour reads as one continuous stay');
  assert.equal(stops[0].length, hour.length, 'every record belongs to it');
});

test('the throttle interval has to stay under the clustering gap', () => {
  // The premise behind the test above, stated so a future change to either
  // number fails here instead of fragmenting the live view.
  assert.ok(
    THROTTLE_INTERVAL_SEC < PRESENCE_GAP,
    'a write interval at or above the gap would split one stay into many stops',
  );
  // And the demonstration: at an interval above the gap, it does split.
  const tooSlow = [cand('a', 0), cand('b', PRESENCE_GAP + 1), cand('c', 2 * (PRESENCE_GAP + 1))];
  assert.equal(groupStops(tooSlow, PRESENCE_GAP).length, 3);
});

test('a throttled session survives thinning without losing its stop', () => {
  // capStore drops records to stay under the cap. With far fewer records now,
  // a session reaches the cap much later — but when it does, thinning must
  // still never change the number of stops.
  const store = createStore();
  const hour = [];
  for (let i = 0; i < 20; i += 1) hour.push(cand(`r${i}`, i * THROTTLE_INTERVAL_SEC));
  const full = accumulate(store, hour, undefined, PRESENCE_GAP);
  const thinned = capStore(full, 5, PRESENCE_GAP);
  assert.equal(
    groupStops([...thinned.values()], PRESENCE_GAP).length,
    groupStops([...full.values()], PRESENCE_GAP).length,
    'thinning changes the hit count, never the stops',
  );
});

// ── query-cache fallback ───────────────────────────────────────────────
// POST /person-tracker/query is an optimisation: it lets a live session send
// a query_id instead of re-uploading the photo every 3 seconds. Search did
// not need Redis before it existed, so no failure of the cache may stop live
// tracking — and no failure OF THE PHOTO may be mistaken for one.

test('a service with no /query route falls back instead of failing', () => {
  assert.equal(queryCachingUnavailable(404), true);
});

test('a service whose Redis is down falls back instead of failing', () => {
  // The route answers 503 when it cannot write the cache. Before this, that
  // was an unhandled 500 and live tracking stopped: a Redis blip took out a
  // search path that never needed Redis.
  for (const st of [500, 502, 503, 504]) {
    assert.equal(queryCachingUnavailable(st), true, `${st} should fall back`);
  }
});

test('a photo with no face is NOT treated as the cache being unavailable', () => {
  // The trap: fall back here and the session polls an unusable photo forever
  // instead of telling the operator there is no face in it.
  assert.equal(queryCachingUnavailable(422), false);
});

test('no other client error is mistaken for a missing cache', () => {
  for (const st of [400, 401, 403, 410, 413, 429]) {
    assert.equal(queryCachingUnavailable(st), false, `${st} must propagate`);
  }
});

test('a request that got no answer at all does not claim the cache is off', () => {
  // Nothing responded, so the search would fail the same way. Pretending the
  // cache is merely unavailable would hide a dead service behind slow polling.
  for (const st of [undefined, null, 0, '503']) {
    assert.equal(queryCachingUnavailable(st), false, `${String(st)} must propagate`);
  }
});
