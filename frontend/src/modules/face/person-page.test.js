import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PAGE_SIZE, canLoadMore, mergePeople, nextWindow, pageWindows, remaining, sameSearch,
} from './person-page.js';

const person = (id, name = `P${id}`) => ({ id: String(id), name });
const people = (from, to) => Array.from({ length: to - from }, (_, i) => person(from + i));

test('a list of 120 can be loaded in full, in three pages', () => {
  // The done-when, as arithmetic. 50 shown, 120 said to exist, and before this
  // there was nothing to click: the list and the counter disagreed on screen.
  assert.equal(canLoadMore(120, 50), true);
  assert.deepEqual(nextWindow(1), { limit: 50, offset: 50 });
  assert.equal(remaining(120, 50), 70);
  assert.equal(canLoadMore(120, 100), true);
  assert.deepEqual(nextWindow(2), { limit: 50, offset: 100 });
  // The third page returns 20, and the button goes away.
  assert.equal(canLoadMore(120, 120), false);
  assert.equal(remaining(120, 120), 0);
});

test('a refresh re-reads everything loaded, not just the first page', () => {
  // The rule that keeps a refresh from undoing a Load more. Re-reading one
  // page would snap a list somebody expanded to 150 back to 50, under their
  // cursor, five seconds after they expanded it.
  assert.deepEqual(pageWindows(3), [
    { limit: 50, offset: 0 },
    { limit: 50, offset: 50 },
    { limit: 50, offset: 100 },
  ]);
  assert.equal(pageWindows(3).length, 3);
  // Every window is within the service's cap of 100.
  for (const w of pageWindows(5)) assert.ok(w.limit <= 100, 'limit exceeds what the service accepts');
});

test('there is always at least one request, whatever it is asked for', () => {
  for (const pages of [undefined, null, 0, -4, NaN, 'two']) {
    assert.equal(pageWindows(pages).length, 1);
    assert.deepEqual(pageWindows(pages)[0], { limit: PAGE_SIZE, offset: 0 });
  }
});

test('the same person arriving on two pages is one row', () => {
  // Pages are separate reads of a list that changes between them: enrol
  // somebody whose name sorts early and every later page shifts down by one,
  // so the person at the boundary arrives twice. Two rows with one id is a
  // duplicate on screen and a duplicate React key.
  const first = people(0, 50);
  const second = [person(49), ...people(50, 100)];   // 49 repeats after a shift
  const merged = mergePeople(first, second);
  assert.equal(merged.length, 100);
  assert.equal(new Set(merged.map((p) => p.id)).size, 100);
});

test('merging keeps the order the service sent, and never re-sorts', () => {
  // The service sorts by name; sorting again here is a second opinion about a
  // decided order, and a list that re-orders itself under a cursor every five
  // seconds is exactly the jump this avoids.
  const merged = mergePeople([person(3, 'Carla'), person(1, 'Ana')], [person(2, 'Bo')]);
  assert.deepEqual(merged.map((p) => p.name), ['Carla', 'Ana', 'Bo']);
});

test('a person with no id is kept rather than quietly dropped', () => {
  const merged = mergePeople([{ name: 'No Id' }, person(1)], [{ name: 'Also None' }]);
  assert.equal(merged.length, 3);
});

test('malformed or missing pages do not break the join', () => {
  assert.deepEqual(mergePeople(), []);
  assert.deepEqual(mergePeople(null, undefined, []), []);
  assert.deepEqual(mergePeople([null, undefined, person(1)]).map((p) => p.id), ['1']);
});

test('no button when the total is unknown, and none when everything is loaded', () => {
  // A total the service did not send must not produce a button that fetches
  // nothing and never goes away.
  for (const total of [undefined, null, NaN, 'lots']) assert.equal(canLoadMore(total, 50), false);
  assert.equal(canLoadMore(50, 50), false);
  assert.equal(canLoadMore(49, 50), false);
  assert.equal(canLoadMore(51, 50), true);
});

test('remaining never goes negative, however the counts disagree', () => {
  // A refresh can return more people than the total it was told about a tick
  // earlier. "−3 more" is worse than no label.
  assert.equal(remaining(40, 50), 0);
  assert.equal(remaining(120, 50), 70);
});

test('changing the query or the role is a different search', () => {
  // An offset belongs to the search that produced it. Carried across a change,
  // "offset 100" asks for the hundredth match of a search that may have
  // twelve, and the list comes back empty with nothing to explain it.
  assert.equal(sameSearch({ query: 'ravi', role: '' }, { query: 'ravi', role: '' }), true);
  assert.equal(sameSearch({ query: 'ravi', role: '' }, { query: 'ravina', role: '' }), false);
  assert.equal(sameSearch({ query: 'ravi', role: '' }, { query: 'ravi', role: 'staff' }), false);
  // Whitespace the operator cannot see is not a different search.
  assert.equal(sameSearch({ query: 'ravi' }, { query: '  ravi  ' }), true);
  assert.equal(sameSearch(undefined, { query: '', role: '' }), true);
});
