/**
 * Tests for the pause: the one thing standing between a restricted zone being
 * live and being deleted.
 *
 * Runs on Node's built-in test runner (`npm test`). restricted-zones-api.js
 * reaches the network, so it cannot be loaded here -- which is exactly why the
 * rule it applies lives in zone-pause.js and is pinned from this side. The
 * other half, that the ROUTE leaves the column alone when no boolean arrives,
 * is pinned in backend/test/restrictedZonePause.test.js; neither test is worth
 * much without the other, because the property they describe together is "an
 * edit made from a stale tab does not resume a zone somebody paused".
 *
 * The premise worth stating: the server's column is `enabled`, true means the
 * zone is armed, and the engine reads it as `zone.enabled && inside its arm
 * window` (backend/src/services/zoneArming.js). Everything below is about
 * disagreeing with that as little as possible.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isPaused, pauseFromApi, pauseToApi, storedPause } from './zone-pause.js';

// A stored zone, as this browser caches it: `zoneId` is the server's id, and
// its presence is what makes the next save an update rather than a create.
const stored = (extra = {}) => ({ id: 'server-room', zoneId: 'z-1', name: 'Server room', ...extra });

// ── reading a record ────────────────────────────────────────────────────────

test('paused is said out loud, never inferred from silence', () => {
  assert.equal(isPaused(stored({ enabled: false })), true);
  assert.equal(isPaused(stored({ enabled: true })), false);
  // Every zone saved before this flag round-tripped. The column defaults to
  // true and the engine has been arming them all along, so a screen marking
  // them paused would be inventing a state the server does not hold.
  assert.equal(isPaused(stored()), false);
  assert.equal(isPaused(undefined), false);
});

// ── what a save sends ───────────────────────────────────────────────────────

test('a new zone states that it is live, rather than leaning on the column default', () => {
  // No zoneId: this is a create. `alert_on_entry` is the field in this same
  // table that shipped with a column default pointing the opposite way to the
  // editor (migration 043), and the two disagreed in silence for months.
  assert.deepEqual(pauseToApi({ id: 'new' }), { enabled: true });
});

test('a new zone drawn while paused is created paused', () => {
  assert.deepEqual(pauseToApi({ id: 'new', enabled: false }), { enabled: false });
});

test('an edit of a record that never learned the flag says nothing about it', () => {
  // THE PROPERTY THIS WHOLE FILE EXISTS FOR. A tab that loaded before the
  // zone was paused still holds no answer; sending "live" for it would resume
  // a zone as a side effect of nudging its boundary. The route patches
  // `enabled` only when a boolean arrives, so an absent key is a pause that
  // survives the edit.
  assert.deepEqual(pauseToApi(stored()), {});
  assert.equal('enabled' in pauseToApi(stored()), false);
});

test('an edit of a record that knows sends what it knows, both ways', () => {
  assert.deepEqual(pauseToApi(stored({ enabled: false })), { enabled: false });
  assert.deepEqual(pauseToApi(stored({ enabled: true })), { enabled: true });
});

test('a value that is not a boolean is not guessed at', () => {
  // A string "false" is truthy, and a record carrying one has been written to
  // by something that does not know what this field is. Coercing it is how a
  // zone comes to be resumed by a save nobody connected to resuming.
  assert.deepEqual(pauseToApi(stored({ enabled: 'false' })), {});
  assert.deepEqual(pauseToApi(stored({ enabled: 1 })), {});
});

// ── what comes back ─────────────────────────────────────────────────────────

test('the server row is read the way the engine reads it', () => {
  assert.deepEqual(pauseFromApi({ enabled: true }), { enabled: true });
  assert.deepEqual(pauseFromApi({ enabled: false }), { enabled: false });
  // A legacy NULL row. `isArmed` is `zone.enabled && ...`, so NULL does NOT
  // guard -- and the dangerous direction here is one way round: a zone that
  // reads live while nothing is watching the room.
  assert.deepEqual(pauseFromApi({ enabled: null }), { enabled: false });
  // MySQL hands a tinyint back as a number often enough to be worth pinning.
  assert.deepEqual(pauseFromApi({ enabled: 0 }), { enabled: false });
  assert.deepEqual(pauseFromApi({ enabled: 1 }), { enabled: true });
});

test('a response that says nothing about the flag leaves the record alone', () => {
  // fromApi returns a PARTIAL room merged over the local record, and one
  // caller builds its answer out of its own request payload (putZone's
  // fallback) -- which, by the rule above, may carry no `enabled` at all.
  // Answering `false` there would pause a zone on this browser that the
  // server still has live.
  assert.deepEqual(pauseFromApi({ id: 'z-1', name: 'Server room' }), {});
  assert.deepEqual(pauseFromApi(null), {});
});

test('a pause survives the round trip', () => {
  // The defect in one line: the flag left on a create, and nothing read it
  // back, so a zone paused anywhere came back live on the next sync.
  const paused = { ...stored(), ...pauseFromApi({ enabled: false }) };
  assert.equal(isPaused(paused), true);
  assert.deepEqual(pauseToApi(paused), { enabled: false });
});

// ── who owns the field ──────────────────────────────────────────────────────

test('the store answers for the pause, not the draft that was seeded before it', () => {
  // The editor's draft was copied out of the store when the zone was opened.
  // If the rail pauses that zone while it is open, the draft's copy is stale
  // from that moment, and saving the zone afterwards would resume it.
  const draft = { ...stored(), enabled: true, name: 'Server room (renamed)' };
  const saved = stored({ enabled: false });
  const sent = { ...draft, ...storedPause(saved) };
  assert.equal(sent.name, 'Server room (renamed)');   // the edit is kept
  assert.equal(isPaused(sent), true);                 // the pause is not undone
});

test('a store with no answer hands the question on rather than inventing one', () => {
  assert.deepEqual(storedPause(stored()), {});
  assert.deepEqual(storedPause(undefined), {});
  // Which leaves a brand new zone -- nothing stored for it yet -- stating
  // `enabled: true` through pauseToApi, as a create should.
  assert.deepEqual(pauseToApi({ id: 'new', ...storedPause(undefined) }), { enabled: true });
});
