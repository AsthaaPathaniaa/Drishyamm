/**
 * The Live mode's patience: what it waits for, what it throws away, and when
 * it admits defeat.
 *
 * The test that matters most is the one that asserts NOTHING happens: a stream
 * that is slow but arriving must not be restarted. That restart was the churn
 * loop -- evict, /stream/start, wait, evict -- which made a poor link worse and
 * spent a recorder session every turn.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIVE_WARM_MS, MAX_LIVE_ATTEMPTS, isReducedQuality, liveChip, liveStatus, shouldWarmPick,
} from './zone-live.js';

test('frames arriving means live, whatever else is true', () => {
  const out = liveStatus({ state: 'playing', painted: true, sinceStart: 60_000, attempts: 2 });
  assert.deepEqual(out, { show: 'live', chip: 'live', action: 'wait' });
});

test('a slow but progressing stream is never restarted', () => {
  // THE DEFECT A FLAT DEADLINE WOULD CAUSE. Once pixels exist, the stopwatch
  // is off: a stream that took five seconds over a weak line is a working
  // stream, and throwing it away would start the whole wait again.
  const out = liveStatus({ state: 'playing', painted: true, sinceStart: LIVE_WARM_MS * 10 });
  assert.equal(out.action, 'wait');
  assert.equal(out.show, 'live');
});

test('inside the warm window it simply waits, showing the picture', () => {
  const out = liveStatus({ state: 'loading', painted: false, sinceStart: LIVE_WARM_MS - 1 });
  assert.deepEqual(out, { show: 'picture', chip: 'connecting', action: 'wait' });
});

test('nothing painted by the warm deadline throws the attempt away', () => {
  // The dead warm instance: `acquireStream` handed back a cached entry, the
  // player attached it and called itself playing, and no frame ever arrived.
  // Only evicting and starting clean can fix that, so `restart` is immediate
  // rather than after the 30 s retry wait.
  const out = liveStatus({ state: 'loading', painted: false, sinceStart: LIVE_WARM_MS });
  assert.deepEqual(out, { show: 'picture', chip: 'connecting', action: 'restart' });
});

test('a player that gives up is retried, not restarted at once', () => {
  // It already failed on its own terms, so hammering it immediately only costs
  // the recorder another start. Wait out LIVE_RETRY_MS first.
  const out = liveStatus({ state: 'error', painted: false, attempts: 0 });
  assert.deepEqual(out, { show: 'picture', chip: 'connecting', action: 'retry' });
});

test('three attempts and it says so instead of trickling for ever', () => {
  // The old behaviour was two /stream/start a minute, for ever, on a camera
  // nobody could watch -- on every open editor at once.
  const failed = liveStatus({ state: 'error', attempts: MAX_LIVE_ATTEMPTS });
  assert.deepEqual(failed, { show: 'picture', chip: 'unavailable', action: 'stop' });

  const silent = liveStatus({ state: 'loading', painted: false, sinceStart: LIVE_WARM_MS, attempts: MAX_LIVE_ATTEMPTS });
  assert.deepEqual(silent, { show: 'picture', chip: 'unavailable', action: 'stop' });
});

test('called with nothing, it waits and shows the picture', () => {
  assert.deepEqual(liveStatus(), { show: 'picture', chip: 'connecting', action: 'wait' });
});

test('a sub-sized frame is reduced quality; a main-sized one is not', () => {
  assert.equal(isReducedQuality({ frame: { width: 640, height: 360 }, width: 1920 }), true);
  assert.equal(isReducedQuality({ frame: { width: 1920, height: 1080 }, width: 1920 }), false);
  // A camera registered at 1280 whose main stream arrives at 1280: not reduced.
  assert.equal(isReducedQuality({ frame: { width: 1280, height: 720 }, width: 1280 }), false);
  // Unknown either side: say nothing rather than guess. A wrong "reduced
  // quality" chip on a full-quality stream teaches operators to ignore it.
  assert.equal(isReducedQuality({ frame: { width: 640 }, width: 0 }), false);
  assert.equal(isReducedQuality({ frame: null, width: 1920 }), false);
  assert.equal(isReducedQuality(), false);
});

test('the chip explains a soft picture rather than leaving it a mystery', () => {
  const reduced = liveChip({ chip: 'live', reduced: true });
  assert.equal(reduced.label, 'Live · reduced quality');
  assert.match(reduced.title, /smaller stream/);

  assert.equal(liveChip({ chip: 'live' }).label, 'Live');
  assert.equal(liveChip({ chip: 'connecting' }).label, 'Connecting…');
  assert.equal(liveChip({ chip: 'unavailable' }).label, 'Live unavailable');
  assert.match(liveChip({ chip: 'unavailable' }).title, /Retry live/);
  assert.equal(liveChip({ chip: 'nonsense' }), null);
  assert.equal(liveChip(), null);
});

test('the warm-up fires once per camera, and only for an online one', () => {
  const warmed = new Set();
  assert.equal(shouldWarmPick({ monitorId: 'cam1', online: true, warmed }), true);
  warmed.add('cam1');
  assert.equal(shouldWarmPick({ monitorId: 'cam1', online: true, warmed }), false);
  assert.equal(shouldWarmPick({ monitorId: 'cam2', online: true, warmed }), true);
});

test('an offline or unknown camera is never warmed', () => {
  // Offline: Stream Service cannot pull it, so the start is pure waste.
  // Unknown (the camera list has not loaded): also no, because `undefined` is
  // not "online" -- guessing here would warm cameras that are down.
  const warmed = new Set();
  assert.equal(shouldWarmPick({ monitorId: 'cam1', online: false, warmed }), false);
  assert.equal(shouldWarmPick({ monitorId: 'cam1', online: undefined, warmed }), false);
  assert.equal(shouldWarmPick({ monitorId: null, online: true, warmed }), false);
  assert.equal(shouldWarmPick(), false);
});
