/**
 * What must hold for a day to have an address worth bookmarking.
 *
 * The round trip is the premise everything else rests on: presence-model keys
 * days by LOCAL calendar date, so a path that parses back to a different day
 * fails silently — every heading one out, and nobody looking at the URL to
 * work out why.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { dayKey } from './presence/presence-model.js';
import {
  FORM_PAGE,
  PERSON_TRACKER_PATH,
  RESULTS_PAGE,
  RESULTS_PATH,
  dayKeyLabel,
  dayKeyToMs,
  dayPath,
  dayRouteNotice,
  firstDayKey,
  pageForRoute,
  parseDayRoute,
  resolveDayRoute,
} from './day-route.js';

const tailOf = (path) => path.replace(`${PERSON_TRACKER_PATH}/`, '');

// ── the round trip ───────────────────────────────────────────────────────

test('a day survives the round trip as the same local day', () => {
  // Through the grouping rule the stack is built from, not a date literal:
  // these are the keys the page will be asking for.
  for (const ms of [
    Date.now(),
    new Date(2026, 11, 12, 0, 0, 1).getTime(),    // first second of a day
    new Date(2026, 11, 12, 23, 59, 59).getTime(), // last second of the same day
    new Date(2026, 0, 1, 12).getTime(),           // new year
    new Date(2024, 1, 29, 12).getTime(),          // leap day
  ]) {
    const key = dayKey(ms);
    const back = parseDayRoute(tailOf(dayPath(key)));
    assert.equal(back.day, key, `${new Date(ms)} did not round trip`);
    // And back to a timestamp that is still on that day, which is what the
    // heading is rendered from. `new Date('2026-12-12')` is UTC midnight and
    // would land on the 11th in any western timezone.
    assert.equal(dayKey(dayKeyToMs(key)), key);
  }
});

test('a day key parses as local midnight, never as UTC', () => {
  const ms = dayKeyToMs('2026-12-12');
  const at = new Date(ms);
  assert.equal(at.getFullYear(), 2026);
  assert.equal(at.getMonth(), 11);
  assert.equal(at.getDate(), 12);
  assert.equal(at.getHours(), 0);
});

test('a date that does not exist is no day at all', () => {
  for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '12-12-2026', '2026-12-1', '', null, 'day']) {
    assert.equal(dayKeyToMs(bad), null, `${bad} should not parse`);
    assert.equal(dayPath(bad), RESULTS_PATH, `${bad} should open no day`);
  }
});

// ── the addresses ────────────────────────────────────────────────────────

test('the answer, a day and a stay each have an address', () => {
  assert.equal(dayPath(null), '/person-tracker/results');
  assert.equal(dayPath('2026-12-12'), '/person-tracker/results/day/2026-12-12');
  assert.equal(dayPath('2026-12-12', 'sight-9'), '/person-tracker/results/day/2026-12-12/stay/sight-9');
  // The form is the one address that is not an answer, so nothing builds it
  // from a day: it is the page you come back to.
  assert.equal(PERSON_TRACKER_PATH, '/person-tracker');
});

test('a stay id that needs escaping makes it back intact', () => {
  const id = 'cam 7/appearance#9';
  const back = parseDayRoute(tailOf(dayPath('2026-12-12', id)));
  assert.equal(back.stay, id, 'a slash in an id would otherwise read as another path segment');
  assert.equal(back.day, '2026-12-12');
});

test('a tail nobody wrote on purpose asks for nothing', () => {
  for (const tail of ['', '/', 'something/else', undefined]) {
    assert.deepEqual(parseDayRoute(tail), { onResults: false, day: null, stay: null }, `${tail}`);
  }
  // On the answer's page, but with no day open — which is what a search that
  // found nothing looks like, and what collapsing the last day leaves behind.
  for (const tail of ['results', 'results/', 'results/day', 'results/day/nonsense', 'results/stay/9']) {
    assert.deepEqual(parseDayRoute(tail), { onResults: true, day: null, stay: null }, `${tail}`);
  }
  // A day with a broken stay tail is still a day: the half that parses is
  // honoured rather than throwing the whole address away.
  assert.deepEqual(parseDayRoute('results/day/2026-12-12/stay'), { onResults: true, day: '2026-12-12', stay: null });
  assert.deepEqual(parseDayRoute('results/day/2026-12-12/other/9'), { onResults: true, day: '2026-12-12', stay: null });
  assert.deepEqual(parseDayRoute('/results/day/2026-12-12/'), { onResults: true, day: '2026-12-12', stay: null });
});

test('a link made before the results page still opens its day', () => {
  // /person-tracker/day/X was an address for an answer before the answer had a
  // page of its own. Reading it as "the form" would drop the day it names
  // without saying so — a bookmark that quietly stops working.
  assert.deepEqual(parseDayRoute('day/2026-12-12'), { onResults: true, day: '2026-12-12', stay: null });
  assert.deepEqual(parseDayRoute('day/2026-12-12/stay/s1'), { onResults: true, day: '2026-12-12', stay: 's1' });
  assert.equal(pageForRoute(parseDayRoute('day/2026-12-12'), { hasAnswer: true }), RESULTS_PAGE);
});

// ── which of the two pages ───────────────────────────────────────────────

test('Search goes to the answer, and the form is what back returns to', () => {
  const landed = parseDayRoute(tailOf(dayPath('2026-12-12')));
  assert.equal(pageForRoute(landed, { hasAnswer: true }), RESULTS_PAGE);
  assert.equal(pageForRoute(parseDayRoute(''), { hasAnswer: true }), FORM_PAGE,
    'the form stays the form even with an answer in hand — that is what back is for');
});

test('an answer page with no answer behind it is the form, not a dead end', () => {
  // A results link opened in another tab: sessionStorage is per tab, so the
  // photo and the stays are not there. An empty answer page would be a back
  // arrow to nothing with no way to supply what it needs.
  const asked = parseDayRoute('results/day/2026-12-12');
  assert.equal(pageForRoute(asked, { hasAnswer: false }), FORM_PAGE);
  // And the ask survives being sent there, which is what makes the day open
  // when the photo is finally supplied.
  assert.equal(asked.day, '2026-12-12');
  assert.match(
    dayRouteNotice({ asked, missing: 'day', hasResult: false }),
    /upload the photo and search/,
  );
});

test('the spinner always has a page under it', () => {
  // A search can only be started from the form — the photo, the window and the
  // button are all there — so an address with no answer behind it stays on the
  // form while that search runs, and the push to the answer is what ends it.
  const asked = parseDayRoute('results/day/2026-12-12');
  assert.equal(pageForRoute(asked, { hasAnswer: false }), FORM_PAGE);
  assert.equal(pageForRoute(asked, { hasAnswer: true }), RESULTS_PAGE);
});

// ── honouring the ask ────────────────────────────────────────────────────

const DAYS = ['2026-12-12', '2026-12-13'];
const STAYS = ['s1', 's2'];

test('a day and stay the search holds are shown', () => {
  assert.deepEqual(
    resolveDayRoute({ day: '2026-12-13', stay: 's2' }, { days: DAYS, stays: STAYS }),
    { day: '2026-12-13', stay: 's2', missing: null },
  );
});

test('no ask opens nothing, and that is not a fault', () => {
  const r = resolveDayRoute({ day: null, stay: null }, { days: DAYS, stays: STAYS });
  assert.deepEqual(r, { day: null, stay: null, missing: null });
  assert.equal(dayRouteNotice({ asked: { day: null }, missing: r.missing, hasResult: true }), null);
});

test('a day the search does not hold opens nothing — never the nearest one', () => {
  const r = resolveDayRoute({ day: '2026-12-01', stay: null }, { days: DAYS, stays: STAYS });
  assert.deepEqual(r, { day: null, stay: null, missing: 'day' });
  assert.match(dayRouteNotice({ asked: { day: '2026-12-01' }, missing: 'day', hasResult: true }), /not in this search/);
});

test('a stay that is gone still opens its day', () => {
  // The case this is for: ids are rebuilt by each search, so a stay bookmarked
  // against one run of a window need not exist in the next. The date does.
  const r = resolveDayRoute({ day: '2026-12-12', stay: 'gone' }, { days: DAYS, stays: STAYS });
  assert.deepEqual(r, { day: '2026-12-12', stay: null, missing: 'stay' });
  assert.match(
    dayRouteNotice({ asked: { day: '2026-12-12' }, missing: 'stay', hasResult: true }),
    /grouped afresh/,
  );
});

test('an empty result is not read as "that day is missing"', () => {
  // Same `missing`, a different thing to say: the search is not in this
  // browser at all, which is what a shared link looks like.
  const r = resolveDayRoute({ day: '2026-12-12' }, { days: [], stays: [] });
  assert.equal(r.missing, 'day');
  const said = dayRouteNotice({ asked: { day: '2026-12-12' }, missing: 'day', hasResult: false });
  assert.match(said, /not kept outside the tab/);
  assert.match(said, /upload the photo and search/);
  assert.doesNotMatch(said, /not in this search/);
});

test('nothing is claimed about a search that is still running', () => {
  assert.equal(
    dayRouteNotice({ asked: { day: '2026-12-12' }, missing: 'day', hasResult: false, searching: true }),
    null,
    'a search in flight has no result yet by definition',
  );
});

test('the line names the day the way the page does', () => {
  const key = dayKey(new Date(2026, 10, 5, 9).getTime());
  assert.equal(dayKeyLabel(key), new Date(2026, 10, 5).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }));
  assert.match(dayRouteNotice({ asked: { day: key }, missing: 'day', hasResult: true }), new RegExp(dayKeyLabel(key)));
});

// ── which day opens when a search lands ──────────────────────────────────

test('the first day of a result is the day its earliest stay is on', () => {
  const stays = [
    { sighting_id: 'b', started_at: new Date(2026, 11, 13, 9).toISOString() },
    { sighting_id: 'a', started_at: new Date(2026, 11, 12, 18).toISOString() },
    { sighting_id: 'c', started_at: new Date(2026, 11, 14, 7).toISOString() },
  ];
  assert.equal(firstDayKey(stays), dayKey(new Date(2026, 11, 12, 18).getTime()));
  // Order of the response must not decide it.
  assert.equal(firstDayKey([...stays].reverse()), firstDayKey(stays));
});

test('a stay that runs past midnight opens the day it started on', () => {
  // The premise: presence-model groups a crossing stay under its START day and
  // flags it, rather than splitting it. The address has to agree.
  const start = new Date(2026, 11, 12, 23, 50);
  const stays = [{ sighting_id: 'x', started_at: start.toISOString(), ended_at: new Date(2026, 11, 13, 0, 20).toISOString() }];
  assert.equal(firstDayKey(stays), dayKey(start.getTime()));
});

test('nothing to open is null, not a guess', () => {
  assert.equal(firstDayKey([]), null);
  assert.equal(firstDayKey(null), null);
  assert.equal(firstDayKey([{ sighting_id: 'x', started_at: 'not a date' }]), null);
  // Still an address, and still the answer's page: a search that found nothing
  // has somewhere to go, and says so there.
  assert.equal(dayPath(firstDayKey([])), RESULTS_PATH);
  assert.equal(pageForRoute(parseDayRoute(tailOf(dayPath(firstDayKey([])))), { hasAnswer: true }), RESULTS_PAGE);
});
