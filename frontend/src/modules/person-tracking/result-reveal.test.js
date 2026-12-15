/**
 * Tests for the reveal rules. Node's built-in runner:
 *   node --test src/modules/person-tracking/result-reveal.test.js
 *
 * These assert the decision; PersonTracker's JSX only reads it and calls
 * scrollIntoView. The rules live in result-reveal.js precisely so this file
 * can exist — the repo's tests run on node with no DOM, so a condition
 * written inside a component is a condition nothing checks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  REVEAL_FOOT_PX,
  isSearchLanding,
  needsReveal,
  prefersReducedMotion,
  revealBehavior,
  showsBackToSearch,
} from './result-reveal.js';

// The phases PersonTracker actually moves through. Asserted as a premise:
// if a phase is added or renamed, `isSearchLanding` is reading a string that
// no longer happens, and these tests should fail rather than keep passing on
// a transition the page stopped making.
const PHASES = ['idle', 'searching', 'reviewed', 'stitching', 'ready'];

// ── the defect this module exists for ───────────────────────────────────────

test('a finished search is a landing — the case where results sit below the fold', () => {
  assert.ok(isSearchLanding('searching', 'reviewed'));
});

test('nothing else is a landing', () => {
  for (const prev of PHASES) {
    for (const next of PHASES) {
      if (prev === 'searching' && next === 'reviewed') continue;
      assert.ok(
        !isSearchLanding(prev, next),
        `${prev} → ${next} must not move the page`,
      );
    }
  }
});

test('a live poll never moves the page', () => {
  // Live polling leaves the phase on 'reviewed' and replaces `sightings`
  // every 2.5s. Keying the reveal off the data instead of this transition is
  // what would make the page snatch itself back while the operator reads.
  assert.ok(!isSearchLanding('reviewed', 'reviewed'));
});

test('turning live on does not move the page, though it does reach reviewed', () => {
  // applyLiveMode sets phase 'reviewed' immediately so the waiting state has
  // a panel to appear in. That is a mode change, not an answer arriving.
  assert.ok(!isSearchLanding('idle', 'reviewed'));
  assert.ok(!isSearchLanding('ready', 'reviewed'));
});

test('a failed search does not move the page', () => {
  // searchFailed lands on 'idle' and draws the error inside Step 1, which is
  // already on screen — there is nothing below the fold to go to.
  assert.ok(!isSearchLanding('searching', 'idle'));
});

// ── not fighting the operator ───────────────────────────────────────────────

const VIEW = { viewTop: 64, viewBottom: 864 };  // a scrollport under the topbar

test('results below the fold are revealed', () => {
  assert.ok(needsReveal({ headingTop: 1020, ...VIEW }));
});

test('a heading already comfortably in view is left alone', () => {
  assert.ok(!needsReveal({ headingTop: 300, ...VIEW }));
});

test('a heading in the last sliver counts as not yet revealed', () => {
  // Visible, and useless: the stays under it are all off screen. Without this
  // the wide-desktop case "passes" while showing the operator a heading and
  // nothing else.
  const justAbove = VIEW.viewBottom - Math.floor(REVEAL_FOOT_PX / 2);
  assert.ok(needsReveal({ headingTop: justAbove, ...VIEW }));
  assert.ok(!needsReveal({ headingTop: VIEW.viewBottom - REVEAL_FOOT_PX - 1, ...VIEW }));
});

test('a new result pulls back an operator scrolled into the old one', () => {
  // The heading is above the scrollport: they are deep in results that this
  // search has just replaced. Leaving them there strands them in content
  // that no longer describes anything.
  assert.ok(needsReveal({ headingTop: -400, ...VIEW }));
});

test('an unmeasurable page is revealed rather than left', () => {
  assert.ok(needsReveal({}), 'no measurements at all');
  assert.ok(needsReveal({ headingTop: NaN, ...VIEW }));
  assert.ok(needsReveal({ headingTop: 300, viewTop: undefined, viewBottom: 864 }));
});

// ── the way back up ─────────────────────────────────────────────────────────

test('the way back appears only once results can bury the form', () => {
  assert.ok(showsBackToSearch({ hasResults: true, searchInView: false }));
});

test('no results, no floating control', () => {
  // Step 1 is the whole page before a search; a control pointing at it would
  // point at what is already filling the screen.
  assert.ok(!showsBackToSearch({ hasResults: false, searchInView: false }));
  assert.ok(!showsBackToSearch({ hasResults: false, searchInView: true }));
});

test('a reachable Search button hides it', () => {
  assert.ok(!showsBackToSearch({ hasResults: true, searchInView: true }));
});

test('it defaults to hidden, so a missing measurement cannot pin it on screen', () => {
  // searchInView starts true and an absent IntersectionObserver leaves it
  // true: the failure mode is "no floating button", not "a button floating
  // over the form it points at".
  assert.ok(!showsBackToSearch({}));
  assert.ok(!showsBackToSearch({ hasResults: true }));
});

// ── motion ──────────────────────────────────────────────────────────────────

test('reduced motion turns the glide into a jump, not into nothing', () => {
  // The operator still arrives at the results; only the animation goes.
  assert.equal(revealBehavior(true), 'auto');
  assert.equal(revealBehavior(false), 'smooth');
  assert.equal(revealBehavior(), 'smooth');
});

test('the preference read is safe with no DOM', () => {
  // This file imports into node, where `window` does not exist. If that read
  // were unguarded the module could not be tested at all.
  assert.equal(prefersReducedMotion(), false);
});
