/**
 * Tests for the Alerts page's tab strip (alert-filters.js).
 *
 * Runs on Node's built-in test runner (`npm test`). alert-filters.js has no
 * imports, which is why the predicate lives beside the page rather than inside
 * it: the strip decides what an operator sees, and nothing else on the page
 * can be checked without a browser.
 *
 * The behaviour under test is the one the three new filters exist for — a
 * closed alert leaves the Open list — plus the premise it rests on: a camera
 * row is a fact and not a task, so it is never assigned, never resolved, and
 * never hidden from the landing view.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { STATE_FILTERS, matchesAlertFilter } from './alert-filters.js';

const ME = 'user-1';
const MATE = 'user-2';

/** An alert row: the backend event, and the view model describe() built. */
const row = (raw = {}, vm = {}) => ({
  raw: { acknowledgedAt: null, resolvedAt: null, assignedTo: null, ...raw },
  vm: { system: false, tone: 'warn', isUnknown: false, ...vm },
});

/** A camera / NVR row, which comes from the platform's own store. */
const systemRow = (vm = {}) => ({ raw: { id: 'sys-1' }, vm: { system: true, problem: true, ...vm } });

const show = (item, filter, me = ME) => matchesAlertFilter(item, filter, me);

test('Open hides a resolved alert, and keeps everything still to do', () => {
  const open = row();
  const seen = row({ acknowledgedAt: '2026-12-31T04:00:00Z' });
  const closed = row({
    acknowledgedAt: '2026-12-31T04:00:00Z',
    resolvedAt: '2026-12-31T04:05:00Z',
    resolvedBy: ME,
  });

  assert.equal(show(open, 'open'), true);
  // Acknowledged is not finished: somebody saw it, nobody closed it.
  assert.equal(show(seen, 'open'), true);
  assert.equal(show(closed, 'open'), false);
  // And it is not lost — it is one click away.
  assert.equal(show(closed, 'resolved'), true);
  assert.equal(show(open, 'resolved'), false);
});

test('an offline camera still shows on the landing view', () => {
  // Open is where the page now lands. A camera row has no resolution, so if
  // the filter tested `resolvedAt` alone it would be correct by accident; this
  // asserts the intent, which is that nothing visible before this filter
  // existed disappeared when it became the default.
  assert.equal(show(systemRow(), 'open'), true);
  assert.equal(show(systemRow({ problem: false }), 'open'), true);
});

test('a camera row is a fact, not a task: never mine, never resolved', () => {
  assert.equal(show(systemRow(), 'mine'), false);
  assert.equal(show(systemRow(), 'resolved'), false);
  assert.equal(show(systemRow(), 'system'), true);
  // ...and an alert never answers the camera tab.
  assert.equal(show(row(), 'system'), false);
});

test('Mine is the rows given to the signed-in operator, and only those', () => {
  assert.equal(show(row({ assignedTo: ME }), 'mine'), true);
  assert.equal(show(row({ assignedTo: MATE }), 'mine'), false);
  assert.equal(show(row({ assignedTo: null }), 'mine'), false);
  // Before the user has loaded, `me` is null. An unassigned row must not read
  // as "assigned to nobody, therefore mine" and fill the tab with everything.
  assert.equal(matchesAlertFilter(row({ assignedTo: null }), 'mine', null), false);
  assert.equal(matchesAlertFilter(row({ assignedTo: ME }), 'mine', null), false);
});

test('the filters the page already had still behave the same way', () => {
  // needsReview: an alert until somebody looks at it, a camera while the thing
  // is still wrong.
  assert.equal(show(row({}, { tone: 'critical' }), 'needsReview'), true);
  assert.equal(show(row({ acknowledgedAt: '2026-12-31T04:00:00Z' }, { tone: 'critical' }), 'needsReview'), false);
  assert.equal(show(row({}, { tone: 'good' }), 'needsReview'), false);
  assert.equal(show(systemRow({ problem: true }), 'needsReview'), true);
  assert.equal(show(systemRow({ problem: false }), 'needsReview'), false);

  assert.equal(show(row({}, { tone: 'critical' }), 'watchlist'), true);
  assert.equal(show(row({}, { isUnknown: true }), 'unknown'), true);
  assert.equal(show(row({}, { tone: 'good', isUnknown: false }), 'recognised'), true);
  assert.equal(show(row({}, { tone: 'good', isUnknown: true }), 'recognised'), false);
});

test('an unknown filter widens rather than emptying the page', () => {
  // A stale link or an old stored preference must not blank the list.
  assert.equal(show(row(), 'all'), true);
  assert.equal(show(row(), 'whatever-this-is'), true);
  assert.equal(show(systemRow(), 'all'), true);
  assert.equal(matchesAlertFilter(null, 'all'), false);
});

test('the three state filters are named, so the page and the test agree', () => {
  assert.deepEqual(STATE_FILTERS, ['open', 'mine', 'resolved']);
});
