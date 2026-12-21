import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  clampRange, dayBounds, emptyFilterNotice, filterDays, isFiltering, shownLabel,
} from './day-filter.js';

const DAYS = ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-15']
  .map((day) => ({ day }));
const BOUNDS = dayBounds(DAYS);

test('the bounds are the days the search actually returned', () => {
  assert.deepEqual(BOUNDS, { first: '2026-12-09', last: '2026-12-15', count: 5 });
  assert.equal(dayBounds([]), null);
  assert.equal(dayBounds(null), null);
});

test('a range narrows the days on the page', () => {
  const r = { from: '2026-12-10', to: '2026-12-12' };
  assert.deepEqual(filterDays(DAYS, r).map((d) => d.day),
    ['2026-12-10', '2026-12-11', '2026-12-12']);
  // One open end is a half-range, not a broken one.
  assert.equal(filterDays(DAYS, { from: '2026-12-12', to: null }).length, 2);
  assert.equal(filterDays(DAYS, { from: null, to: '2026-12-10' }).length, 2);
});

test('no range is no filtering, and the days come back untouched', () => {
  assert.equal(isFiltering({ from: null, to: null }), false);
  assert.equal(filterDays(DAYS, null), DAYS);
});

test('a range is pulled inside the window the search covered', () => {
  // Dragging a picker past the edge means "as far as you can go". Refusing the
  // whole range would make the control feel broken.
  assert.deepEqual(
    clampRange({ from: '2026-01-01', to: '2026-12-11' }, BOUNDS),
    { from: '2026-12-09', to: '2026-12-11' },
  );
  assert.deepEqual(
    clampRange({ from: '2026-12-11', to: '2027-06-01' }, BOUNDS),
    { from: '2026-12-11', to: '2026-12-15' },
  );
});

test('a range covering the whole result is not a filter', () => {
  // Otherwise the page shows "5 of 5 days shown" and a Clear button over a
  // result nobody narrowed.
  assert.deepEqual(
    clampRange({ from: '2026-12-09', to: '2026-12-15' }, BOUNDS),
    { from: null, to: null },
  );
  assert.deepEqual(
    clampRange({ from: '2026-01-01', to: '2027-01-01' }, BOUNDS),
    { from: null, to: null },
  );
});

test('two dates entered in the wrong order are swapped, not emptied', () => {
  assert.deepEqual(
    clampRange({ from: '2026-12-12', to: '2026-12-10' }, BOUNDS),
    { from: '2026-12-10', to: '2026-12-12' },
  );
});

test('the page always says how many of how many are shown', () => {
  // Rule 2, and the whole safety mechanism: without it a filter left set
  // twenty minutes ago hides days and the operator reports what they see.
  assert.equal(shownLabel(7, 4), '4 of 7 days shown');
  assert.equal(shownLabel(7, 7), '7 days', 'nothing hidden, nothing to warn about');
  assert.equal(shownLabel(1, 1), '1 day');
});

test('a range the search never looked at is told so, and offered the search', () => {
  // The defect this prevents: "no days in this range" read as "this person was
  // not seen", when the truth is that nobody looked.
  const outside = emptyFilterNotice({ from: '2026-11-01', to: '2026-11-05' }, BOUNDS);
  assert.equal(outside.reach, 'outside');
  assert.deepEqual(outside.searched, { from: '2026-12-09', to: '2026-12-15' });
  assert.deepEqual(outside.asked, { from: '2026-11-01', to: '2026-11-05' });

  // Inside the window but empty is a different sentence: the search DID look,
  // and found nothing. Offering to search again would be advice, not a fix.
  const inside = emptyFilterNotice({ from: '2026-12-13', to: '2026-12-14' }, BOUNDS);
  assert.equal(inside.reach, 'inside');
});

test('nothing to say when nothing is filtered, or nothing was found', () => {
  assert.equal(emptyFilterNotice({ from: null, to: null }, BOUNDS), null);
  assert.equal(emptyFilterNotice({ from: '2026-12-10', to: null }, null), null);
});
