/**
 * Tests for the result-view rule. Node's built-in runner:
 *   node --test src/modules/person-tracking/view-mode.test.js
 *
 * The rule lives in view-mode.js rather than inline in PersonTracker's JSX
 * precisely so these can exist: this repo's tests run on node with no DOM and
 * no component-rendering library, so a condition written in JSX is a condition
 * nothing checks. These assert the decision the JSX then reads.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CLEARED_RESULT,
  DAY,
  LIVE,
  LIVE_WAITING,
  NO_MATCHES,
  NONE,
  needsDiscardConfirm,
  resultView,
  showsCircles,
  showsDayView,
} from './view-mode.js';

// Every combination the page can actually be in.
const EVERY_STATE = [];
for (const liveActive of [true, false]) {
  for (const sightingCount of [0, 1, 7]) {
    for (const hasPresence of [true, false]) {
      EVERY_STATE.push({ liveActive, sightingCount, hasPresence });
    }
  }
}

// ── the defect this rule exists for ─────────────────────────────────────────

test('no state ever shows both timelines', () => {
  // The whole point. Two timelines on one result named the same stops twice
  // and put "N across the journey" (first stop to last) directly above
  // "Total time seen" (the stays added up) — two right answers reading as a
  // contradiction.
  for (const state of EVERY_STATE) {
    const view = resultView(state);
    assert.ok(
      !(showsCircles(view) && showsDayView(view)),
      `both views for ${JSON.stringify(state)}`,
    );
  }
});

test('every state resolves to exactly one named view', () => {
  const known = new Set([LIVE, LIVE_WAITING, DAY, NO_MATCHES, NONE]);
  for (const state of EVERY_STATE) {
    assert.ok(known.has(resultView(state)), `unnamed view for ${JSON.stringify(state)}`);
  }
});

// ── live on ─────────────────────────────────────────────────────────────────

test('live on shows the circles and hides the day view', () => {
  const view = resultView({ liveActive: true, sightingCount: 3, hasPresence: true });
  assert.equal(view, LIVE);
  assert.ok(showsCircles(view));
  assert.ok(!showsDayView(view), 'the day view must not render while live');
});

test('live keeps the circles even when a presence model could be built', () => {
  // The presence model builds fine from live stops — it is simply the wrong
  // view for a rolling 15-minute window, which is one day with one bar.
  for (const hasPresence of [true, false]) {
    assert.equal(resultView({ liveActive: true, sightingCount: 2, hasPresence }), LIVE);
  }
});

test('live with nothing seen yet is a waiting state, not an empty panel', () => {
  const view = resultView({ liveActive: true, sightingCount: 0 });
  assert.equal(view, LIVE_WAITING);
  assert.ok(!showsCircles(view), 'nothing to draw circles from yet');
  assert.ok(!showsDayView(view));
  assert.notEqual(view, NO_MATCHES, 'a live session with no stops yet has not failed');
});

// ── live off ────────────────────────────────────────────────────────────────

test('live off shows the day view and hides the circles', () => {
  const view = resultView({ liveActive: false, sightingCount: 3, hasPresence: true });
  assert.equal(view, DAY);
  assert.ok(showsDayView(view));
  assert.ok(!showsCircles(view), 'the circles must not render on a finished search');
});

test('a finished search that matched nothing says so', () => {
  assert.equal(resultView({ liveActive: false, sightingCount: 0 }), NO_MATCHES);
});

test('stays with no presence model draw nothing rather than a half view', () => {
  // buildPresence returns null when no sighting has a usable start time.
  const view = resultView({ liveActive: false, sightingCount: 4, hasPresence: false });
  assert.equal(view, NONE);
  assert.ok(!showsCircles(view));
  assert.ok(!showsDayView(view));
});

test('replaying the demo counts as live', () => {
  // liveActive is liveMode OR replaying: the demo reveals stops one at a time,
  // which is the circles' case, and becomes a finished search when it ends.
  assert.equal(resultView({ liveActive: true, sightingCount: 1, hasPresence: true }), LIVE);
  assert.equal(resultView({ liveActive: false, sightingCount: 6, hasPresence: true }), DAY);
});

test('called with nothing it draws nothing rather than guessing', () => {
  assert.equal(resultView(), NO_MATCHES);
  assert.equal(resultView({}), NO_MATCHES);
});

// ── asking before discarding ────────────────────────────────────────────────

test('the confirm appears only when there are stays to lose', () => {
  assert.ok(needsDiscardConfirm({ sightingCount: 1 }));
  assert.ok(needsDiscardConfirm({ sightingCount: 40 }));
  assert.ok(!needsDiscardConfirm({ sightingCount: 0 }), 'nothing on screen, nothing to ask about');
  assert.ok(!needsDiscardConfirm({}), 'no results yet');
  assert.ok(!needsDiscardConfirm(), 'first load');
});

test('a live session s own stops are worth asking about too', () => {
  // Turning live OFF discards real findings, so the question is about stays on
  // screen, not about which mode found them.
  assert.ok(needsDiscardConfirm({ sightingCount: 5 }));
});

// ── what the switch clears ──────────────────────────────────────────────────

test('the mode switch clears every piece of the previous result', () => {
  // The toggle used to only flip the flag: a finished search then sat under a
  // LIVE header until the first poll answered, and a finished live session's
  // stops leaked into the next search.
  assert.deepEqual(CLEARED_RESULT.sightings, []);
  assert.equal(CLEARED_RESULT.searchResult, null);
  assert.equal(CLEARED_RESULT.job, null, 'a stitch job from the old result must not persist');
  assert.equal(CLEARED_RESULT.mapData, null);
  // Was `openBlockId: null`. That assertion now pins the wrong thing: which
  // stay is open moved into the URL (day-route.js), so a key here would be a
  // second copy of it that the page never reads — and a mode switch that
  // spread this object would look like it had closed the drawer while the
  // address still said it was open.
  assert.ok(!('openBlockId' in CLEARED_RESULT), 'the open stay is an address now, cleared by navigating');
  assert.equal(CLEARED_RESULT.notice, null, 'an auto-widen notice about the old search');
});

test('a cleared result shows no timeline at all', () => {
  // Whatever the mode, the moment after the switch nothing stale is drawn.
  for (const liveActive of [true, false]) {
    const view = resultView({
      liveActive,
      sightingCount: CLEARED_RESULT.sightings.length,
      hasPresence: false,
    });
    assert.ok(!showsCircles(view));
    assert.ok(!showsDayView(view));
  }
});

test('the cleared shape cannot be mutated by a caller', () => {
  assert.throws(() => { CLEARED_RESULT.searchResult = { candidates: [] }; }, TypeError);
});

// ── "Review as a day" ───────────────────────────────────────────────────────
//
// The button ends the live session and searches the span that was watched. It
// adds no mode: the rule below already says what the page shows once live is
// off and a result has arrived. These pin that the handover lands where it
// should, because the button's whole purpose is reaching this state without
// the operator losing the watch and re-searching by hand.

test('leaving live with a result in hand lands on the day view, not on circles', () => {
  const view = resultView({ liveActive: false, sightingCount: 7, hasPresence: true });
  assert.equal(view, DAY);
  assert.ok(showsDayView(view));
  assert.ok(!showsCircles(view), 'the two timelines must never be on screen together');
});

test('the search behind the button runs while live is already off', () => {
  // Live is cleared first and the result arrives after, so there is a moment
  // with no stops and no presence. It must read as "nothing to draw" rather
  // than as "no matches" — the search has not answered yet.
  const midFlight = resultView({ liveActive: false, sightingCount: 0, hasPresence: false });
  assert.equal(midFlight, NO_MATCHES);
  // Which is why PersonTracker holds phase 'searching' across the handover:
  // the results panel is not rendered from this rule until the phase says so.
});

test('a watch with nothing in it offers nothing to lay out', () => {
  // The button is hidden in this state: there is no span to search and no stop
  // to keep, so the only honest action is the Live toggle itself.
  assert.equal(resultView({ liveActive: true, sightingCount: 0 }), LIVE_WAITING);
  assert.ok(!needsDiscardConfirm({ sightingCount: 0 }), 'nothing to lose, nothing to ask');
});

test('a watch that found stops is worth keeping, which is what the button is for', () => {
  assert.equal(resultView({ liveActive: true, sightingCount: 7 }), LIVE);
  assert.ok(needsDiscardConfirm({ sightingCount: 7 }),
    'turning live off here discards real findings — the dialog points at the button');
});
