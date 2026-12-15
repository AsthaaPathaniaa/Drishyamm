/**
 * Tests for the landing rule. Node's built-in runner:
 *   node --test src/modules/person-tracking/search-landing.test.js
 *
 * These assert the decision; PersonTracker's JSX only reads it and writes a
 * sentence into its live region.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isSearchLanding } from './search-landing.js';

// The phases PersonTracker actually moves through. Asserted as a premise: if a
// phase is added or renamed, `isSearchLanding` is reading a string that no
// longer happens, and these tests should fail rather than keep passing on a
// transition the page stopped making.
const PHASES = ['idle', 'searching', 'reviewed', 'stitching', 'ready'];

test('a finished search is a landing — the moment the page has something to say', () => {
  assert.ok(isSearchLanding('searching', 'reviewed'));
});

test('nothing else is a landing', () => {
  for (const prev of PHASES) {
    for (const next of PHASES) {
      if (prev === 'searching' && next === 'reviewed') continue;
      assert.ok(
        !isSearchLanding(prev, next),
        `${prev} → ${next} must not announce an answer`,
      );
    }
  }
});

test('a live poll never announces', () => {
  // Live polling leaves the phase on 'reviewed' and replaces `sightings` every
  // few seconds. Keying this off the data instead of the transition is what
  // would make the page talk over the operator while they read.
  assert.ok(!isSearchLanding('reviewed', 'reviewed'));
});

test('turning live on does not announce, though it does reach reviewed', () => {
  // applyLiveMode sets phase 'reviewed' immediately so the waiting state has a
  // panel to appear in. That is a mode change, not an answer arriving.
  assert.ok(!isSearchLanding('idle', 'reviewed'));
  assert.ok(!isSearchLanding('ready', 'reviewed'));
});

test('a failed search announces nothing', () => {
  // searchFailed lands on 'idle' and draws the error inside the form, which is
  // on screen and keeps focus — there is no new page to explain.
  assert.ok(!isSearchLanding('searching', 'idle'));
});
