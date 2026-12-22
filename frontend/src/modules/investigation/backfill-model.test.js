import test from 'node:test';
import assert from 'node:assert/strict';

import { backfillRange, isActive, jobLine } from './backfill-model.js';

const H = 3600_000;
const T = Date.parse('2026-12-01T00:00:00Z');

test('the visible range is sent as it is when it is in the past and short enough', () => {
  assert.deepEqual(backfillRange(T, T + 2 * H, T + 10 * H), { from: T, to: T + 2 * H, clipped: false });
});

test('a range running into the future stops at now', () => {
  assert.deepEqual(backfillRange(T, T + 24 * H, T + 3 * H), { from: T, to: T + 3 * H, clipped: false });
});

test('the chosen duration keeps the most recent hours of the range and says so', () => {
  assert.deepEqual(backfillRange(T, T + 30 * H, T + 40 * H), { from: T + 6 * H, to: T + 30 * H, clipped: true });
  assert.deepEqual(backfillRange(T, T + 24 * H, T + 40 * H, 1), { from: T + 23 * H, to: T + 24 * H, clipped: true });
});

test('nothing in the past means nothing to analyse', () => {
  assert.equal(backfillRange(T + H, T + 2 * H, T), null);
  assert.equal(backfillRange(NaN, T, T), null);
});

test('job status in words', () => {
  for (const s of ['checking', 'pulling', 'waiting', 'indexing']) assert.equal(isActive({ status: s }), true);
  assert.equal(isActive({ status: 'ready' }), false);
  assert.equal(isActive(null), false);
  assert.match(jobLine({ status: 'pulling', from_recorder: { pulled_s: 600, planned_s: 3600 } }), /Fetching from the recorder… 10 min of 1 h/);
  assert.match(jobLine({ status: 'waiting', message: 'Waiting for the recorder: busy' }), /busy/);
  assert.match(jobLine({ status: 'indexing', progress: 0.42, tracks: 3 }), /42% · 3 people and vehicles found/);
  assert.match(jobLine({ status: 'ready', tracks: 1, footage_s: 5400, skipped_live: 2, from_recorder: { pulled_s: 3600, empty_s: 300 } }),
    /1\.5 h of footage analysed, 1 person or vehicle found\. 1 h came from the recorder\. The recorder had nothing for 5 min\. 2 stretches were already indexed live/);
  assert.match(jobLine({ status: 'failed', error: 'boom' }), /Failed: boom/);
});
