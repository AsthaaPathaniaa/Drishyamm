import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ASC, BY_CAMERAS, BY_DAY, BY_SEEN, BY_STAYS, DEFAULT_SORT, DESC,
  isDefaultSort, nextSort, sortColumn, sortDays, sortSummary,
} from './day-sort.js';

// seenSec is deliberately NOT in day order, so a test that passes by accident
// (because the list was already sorted) cannot hide behind the default.
const DAYS = [
  { day: '2026-12-10', seenSec: 60, blocks: [1, 2], cameras: [1] },
  { day: '2026-12-11', seenSec: 600, blocks: [1], cameras: [1, 2, 3] },
  { day: '2026-12-12', seenSec: 60, blocks: [1, 2, 3], cameras: [1, 2] },
];
const order = (list) => list.map((d) => d.day);

test('the premise: the days do not arrive in seen order', () => {
  // If this ever fails the other tests stop proving anything, because the
  // input would already be in the order they assert.
  assert.notDeepEqual(order(DAYS), order([...DAYS].sort((a, b) => b.seenSec - a.seenSec)));
});

test('the default order is the order the result arrived in', () => {
  assert.deepEqual(order(sortDays(DAYS, DEFAULT_SORT)), ['2026-12-10', '2026-12-11', '2026-12-12']);
  assert.ok(isDefaultSort(DEFAULT_SORT));
  assert.ok(isDefaultSort(null), 'no sort yet is the default, not an error');
  assert.ok(!isDefaultSort({ key: BY_SEEN, dir: DESC }));
});

test('each column sorts by its own figure', () => {
  assert.deepEqual(order(sortDays(DAYS, { key: BY_SEEN, dir: DESC })), ['2026-12-11', '2026-12-10', '2026-12-12']);
  assert.deepEqual(order(sortDays(DAYS, { key: BY_STAYS, dir: DESC })), ['2026-12-12', '2026-12-10', '2026-12-11']);
  assert.deepEqual(order(sortDays(DAYS, { key: BY_CAMERAS, dir: DESC })), ['2026-12-11', '2026-12-12', '2026-12-10']);
  assert.deepEqual(order(sortDays(DAYS, { key: BY_DAY, dir: DESC })), ['2026-12-12', '2026-12-11', '2026-12-10']);
});

test('equal figures keep calendar order, whichever way the column points', () => {
  // 10 Dec and 12 Dec are both 60s. They must not swap when the arrow flips,
  // or the list looks like it reordered itself on data that did not change.
  const down = order(sortDays(DAYS, { key: BY_SEEN, dir: DESC }));
  const up = order(sortDays(DAYS, { key: BY_SEEN, dir: ASC }));
  assert.ok(down.indexOf('2026-12-10') < down.indexOf('2026-12-12'));
  assert.ok(up.indexOf('2026-12-10') < up.indexOf('2026-12-12'));
});

test('sorting never mutates the list it was given', () => {
  const before = order(DAYS);
  sortDays(DAYS, { key: BY_SEEN, dir: DESC });
  assert.deepEqual(order(DAYS), before, 'days is the memoised result every other view reads');
});

test('a missing figure counts as zero rather than freezing the order', () => {
  const ragged = [{ day: '2026-12-10' }, { day: '2026-12-11', seenSec: 5 }];
  assert.deepEqual(order(sortDays(ragged, { key: BY_SEEN, dir: DESC })), ['2026-12-11', '2026-12-10']);
  assert.deepEqual(order(sortDays(ragged, { key: BY_STAYS, dir: DESC })), ['2026-12-10', '2026-12-11']);
});

test('picking the sorted column flips it; picking a new one asks its own question', () => {
  assert.deepEqual(nextSort({ key: BY_DAY, dir: ASC }, BY_DAY), { key: BY_DAY, dir: DESC });
  assert.deepEqual(nextSort({ key: BY_DAY, dir: DESC }, BY_DAY), { key: BY_DAY, dir: ASC });
  // Longest first, not shortest: the second click is the one people forget.
  assert.deepEqual(nextSort(DEFAULT_SORT, BY_SEEN), { key: BY_SEEN, dir: DESC });
  assert.deepEqual(nextSort(DEFAULT_SORT, BY_STAYS), { key: BY_STAYS, dir: DESC });
  // A date is read forwards.
  assert.deepEqual(nextSort({ key: BY_SEEN, dir: DESC }, BY_DAY), { key: BY_DAY, dir: ASC });
});

test('an unknown column changes nothing', () => {
  const now = { key: BY_SEEN, dir: DESC };
  assert.deepEqual(nextSort(now, 'whatever'), now);
  assert.deepEqual(order(sortDays(DAYS, { key: 'whatever', dir: ASC })), order(DAYS));
  assert.equal(sortColumn('whatever'), null);
  assert.equal(sortSummary({ key: 'whatever', dir: ASC }), null);
});

test('the state reads as a phrase, not a flag', () => {
  assert.equal(sortSummary({ key: BY_SEEN, dir: DESC }), 'Seen, longest first');
  assert.equal(sortSummary({ key: BY_SEEN, dir: ASC }), 'Seen, shortest first');
  assert.equal(sortSummary({ key: BY_DAY, dir: ASC }), 'Day, oldest first');
  assert.equal(sortSummary({ key: BY_CAMERAS, dir: DESC }), 'Cameras, most first');
  assert.equal(sortSummary(null), 'Day, oldest first');
});

test('the column the operator reads is Appearances, whatever the key is called', () => {
  // The results view says "appearance" everywhere an operator reads; the code
  // still says stay, including this sort key. The two are deliberate (see the
  // note at the top of presence/PresenceSummary.jsx), so the one thing worth
  // pinning is that the key never leaks into the control or into the sentence
  // a screen reader is given.
  assert.equal(sortColumn(BY_STAYS).label, 'Appearances');
  assert.equal(sortSummary({ key: BY_STAYS, dir: DESC }), 'Appearances, most first');
  assert.equal(sortSummary({ key: BY_STAYS, dir: ASC }), 'Appearances, fewest first');
  assert.ok(
    !/stay/i.test(sortSummary({ key: BY_STAYS, dir: DESC })),
    'the sort key is state, not words the operator should ever see',
  );
});

test('empty and missing input sort to an empty list', () => {
  assert.deepEqual(sortDays([], DEFAULT_SORT), []);
  assert.deepEqual(sortDays(null, DEFAULT_SORT), []);
  assert.deepEqual(sortDays(undefined, { key: BY_SEEN, dir: DESC }), []);
});
