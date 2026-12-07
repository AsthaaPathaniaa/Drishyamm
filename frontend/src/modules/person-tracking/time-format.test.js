import { test } from 'node:test';
import assert from 'node:assert/strict';

import { secondsBetween, secondsToHuman } from './time-format.js';

test('a duration reads in the largest unit that fits', () => {
  assert.equal(secondsToHuman(0), '0s');
  assert.equal(secondsToHuman(45), '45s');
  assert.equal(secondsToHuman(60), '1m 0s');
  assert.equal(secondsToHuman(150), '2m 30s');
  // A whole working day in view: the old minutes-only form said "620m 35s".
  assert.equal(secondsToHuman(620 * 60 + 35), '10h 20m');
  assert.equal(secondsToHuman(3600), '1h 0m');
});

test('a duration is never negative or NaN on screen', () => {
  assert.equal(secondsToHuman(-5), '0s');
  assert.equal(secondsToHuman(undefined), '0s');
  assert.equal(secondsToHuman('abc'), '0s');
});

test('secondsBetween floors at zero and survives a bad date', () => {
  assert.equal(secondsBetween('2026-11-05T10:00:00Z', '2026-11-05T10:01:00Z'), 60);
  assert.equal(secondsBetween('2026-11-05T10:01:00Z', '2026-11-05T10:00:00Z'), 0);
  assert.equal(secondsBetween('nope', 'also nope'), 0);
});
