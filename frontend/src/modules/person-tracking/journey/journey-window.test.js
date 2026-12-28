/**
 * Tests for the journey's time window.
 *
 * The window is the control the truncation banner implies: the service caps a
 * journey at 400 camera records, and asking for a shorter stretch is the only
 * thing that makes a journey fit under the cap. So the step-down rule and the
 * refusal to pass an unknown window through are both worth pinning.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_WINDOW_HOURS, WINDOW_CHOICES, narrowerWindow, parseWindowHours, windowLabel,
} from './journey-window.js';

test('parseWindowHours: anything the page cannot show becomes the default', () => {
  // The window travels in the URL, so a hand-edited or stale value arrives
  // here. Passing it through would either be rejected by the service as a 422
  // the page cannot explain, or leave the picker showing no selection at all
  // while the journey on screen came from some other window.
  assert.equal(parseWindowHours('24'), 24);
  assert.equal(parseWindowHours(24), 24);
  assert.equal(parseWindowHours('9999'), DEFAULT_WINDOW_HOURS, 'beyond what the service allows');
  assert.equal(parseWindowHours('36'), DEFAULT_WINDOW_HOURS, 'a window with no control for it');
  assert.equal(parseWindowHours(null), DEFAULT_WINDOW_HOURS);
  assert.equal(parseWindowHours(''), DEFAULT_WINDOW_HOURS, 'empty is not zero hours');
  assert.equal(parseWindowHours('last week'), DEFAULT_WINDOW_HOURS);
});

test('the default window is one the picker offers', () => {
  assert.ok(
    WINDOW_CHOICES.some((c) => c.hours === DEFAULT_WINDOW_HOURS),
    'otherwise the picker opens with nothing selected',
  );
});

test('the choices are ordered widest first, and none exceeds what the service takes', () => {
  const hours = WINDOW_CHOICES.map((c) => c.hours);
  assert.deepEqual(hours, [...hours].sort((a, b) => b - a), 'widest first');
  assert.ok(Math.max(...hours) <= 24 * 30, '/journey/map caps since_hours at 30 days');
  assert.ok(Math.min(...hours) >= 1, 'and refuses anything under an hour');
});

test('narrowerWindow: one press, one step shorter', () => {
  // The banner offers a single step rather than a menu: the operator is being
  // told their journey is cut short, which is not the moment to ask them to
  // choose a number.
  assert.equal(narrowerWindow(168).hours, 72);
  assert.equal(narrowerWindow(72).hours, 24);
  assert.equal(narrowerWindow(24).hours, 6);
  assert.equal(narrowerWindow(6).hours, 1);
});

test('narrowerWindow: nothing at all at the shortest window', () => {
  // An hour that still fills the cap is not a window problem, and a button
  // that cannot change the outcome must not be drawn -- the page shows a plain
  // admission in its place instead.
  assert.equal(narrowerWindow(1), null);
});

test('narrowerWindow: an unknown window narrows from the default', () => {
  assert.equal(narrowerWindow('nonsense').hours, 72);
});

test('windowLabel: says the span in words, never in hours', () => {
  assert.equal(windowLabel(24), 'Last 24 hours');
  assert.equal(windowLabel(168), 'Last 7 days');
  assert.equal(windowLabel('nonsense'), 'Last 7 days');
});
