/**
 * Which zones have nothing to count.
 *
 * A strict lockout admits nobody, so there is no occupancy to report. Saving
 * one used to switch head counting ON for every camera it was drawn on,
 * because `enable: zone.cameras` was written for counting areas -- where a
 * zone with no number is useless -- and carried over to a kind of zone it was
 * never about.
 *
 * What that cost: converting a counting area into a no-entry zone left head
 * counting running, holding one of the detector's eight slots for a number
 * nobody would ever read, on a camera whose whole point was that nobody
 * should be there.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { alarmOnlyZone, alarmsOnEntry } from './access-data.js';

const zone = (mode) => ({ id: 'z1', cameras: ['m1'], access: { mode } });

test('a strict lockout has nothing to count', () => {
  assert.equal(alarmOnlyZone(zone('lockout')), true);
});

test('every other mode still counts', () => {
  // Public is the ordinary counting area. Restricted is an allow-list zone,
  // which is not offered today but still counts occupancy when it returns --
  // people ARE admitted, they are just named.
  assert.equal(alarmOnlyZone(zone('public')), false);
  assert.equal(alarmOnlyZone(zone('restricted')), false);
});

test('a zone with no access record counts, rather than falling silent', () => {
  // Absent means "not a lockout". Every zone saved before access modes
  // existed carries nothing here, and reading that as a lockout would switch
  // head counting off across a deployment on the next save of each zone.
  assert.equal(alarmOnlyZone({ id: 'z1', cameras: ['m1'] }), false);
  assert.equal(alarmOnlyZone({ access: {} }), false);
  assert.equal(alarmOnlyZone({}), false);
  assert.equal(alarmOnlyZone(null), false);
  assert.equal(alarmOnlyZone(undefined), false);
});

test('it is the mode, not a truthy string', () => {
  // Guards the obvious slip: any non-empty mode reading as a lockout would
  // stop counting areas counting.
  assert.equal(alarmOnlyZone(zone('Lockout')), false);
  assert.equal(alarmOnlyZone(zone('lock')), false);
  assert.equal(alarmOnlyZone(zone(true)), false);
});

// ── alarmsOnEntry ───────────────────────────────────────────────────────────
//
// Whether a zone alarms on entry or only counts. The server already decides
// this on the save path -- toApi() sends `alertOnEntry: access.mode !==
// 'public'` -- and the rail used to decide it again inline. Two copies of one
// question is how a rail diagnoses a zone as a counting area while the record
// it just saved alarms on entry; these tests pin the single answer.

test('public counts and does not alarm', () => {
  assert.equal(alarmsOnEntry(zone('public')), false);
});

test('restricted alarms on entry', () => {
  // People ARE admitted here -- the named ones -- so it still counts. What
  // makes it alarming is that anyone else raises a breach.
  assert.equal(alarmsOnEntry(zone('restricted')), true);
});

test('a strict lockout alarms on entry', () => {
  assert.equal(alarmsOnEntry(zone('lockout')), true);
});

test('a zone with no access record does not alarm', () => {
  // The one place this must NOT simply mirror the server's bare comparison:
  // `undefined !== 'public'` is true, so a plain copy would promise an alarm
  // from every zone saved before access modes existed. Nothing is armed on
  // those, and telling an operator one of them alarms is the worse error --
  // they would stop watching a door that nothing is watching either.
  assert.equal(alarmsOnEntry({ id: 'z1', cameras: ['m1'] }), false);
  assert.equal(alarmsOnEntry({ access: {} }), false);
  assert.equal(alarmsOnEntry({ access: { mode: '' } }), false);
  assert.equal(alarmsOnEntry({}), false);
  assert.equal(alarmsOnEntry(null), false);
  assert.equal(alarmsOnEntry(undefined), false);
});

test('an alarm-only zone also alarms on entry', () => {
  // The two helpers answer different questions and must not be confused: a
  // lockout alarms AND has nothing to count, while a restricted zone alarms
  // and still counts.
  const lockout = zone('lockout');
  assert.equal(alarmOnlyZone(lockout) && alarmsOnEntry(lockout), true);

  const restricted = zone('restricted');
  assert.equal(alarmOnlyZone(restricted), false);
  assert.equal(alarmsOnEntry(restricted), true);
});
