/**
 * Converting a counting area into a lockout leaves head counting ON, and the
 * operator has to be told WHICH camera and whether it is safe to stop.
 *
 * The two halves are tested apart because they fail differently: a missed
 * report is a camera counting for nobody for ever, and a wrongly offered
 * button is somebody else's working zone silently stopped. The second is the
 * worse one, so the "must not offer" cases outnumber the rest.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { countingLeftOn, keptText, stoppableText } from './counting-left-on.js';

const LOCKOUT = { mode: 'lockout', roles: [] };
const COUNTING = { mode: 'public', roles: [] };

/** A zone record as room-settings stores it. */
const zone = (id, access, cameras = ['m1'], over = {}) => ({
  id, name: id, cameras, access, boundaries: {}, ...over,
});

/** A registry row as the occupancy page builds it, keyed by monitorId. */
const cam = (id, counting) => ({ id, headcount: { enabled: counting } });

const nameOf = (m) => ({ m1: 'Server room cam', m2: 'Lobby cam' }[m] || m);

const call = (z, rooms, registry) => countingLeftOn({
  zone: z, rooms, camByMonitor: registry, nameOf,
});

/* ───────────────────────── when it says nothing ────────────────────────── */

test('a COUNTING zone whose camera counts is the system working', () => {
  const z = zone('z1', COUNTING);
  // The whole point of a counting zone. Reporting this would be a false
  // warning, and a false warning is how the true one gets ignored.
  assert.equal(call(z, { z1: z }, { m1: cam('cam-1', true) }), null);
});

test('a lockout whose camera is already off says nothing', () => {
  const z = zone('z1', LOCKOUT);
  assert.equal(call(z, { z1: z }, { m1: cam('cam-1', false) }), null);
});

test('a camera the registry does not know is not reported as counting', () => {
  // Absent is not the same as on. Claiming a camera is counting when nothing
  // was ever read about it would send the operator to switch off a camera
  // that may already be off.
  const z = zone('z1', LOCKOUT);
  assert.equal(call(z, { z1: z }, {}), null);
});

test('a headcount block with no `enabled` is not treated as on', () => {
  const z = zone('z1', LOCKOUT);
  assert.equal(call(z, { z1: z }, { m1: { id: 'cam-1', headcount: {} } }), null);
});

test('a zone with no access record at all says nothing', () => {
  // Every zone saved before access modes existed carries none, and none of
  // them is a lockout.
  const z = { id: 'z1', name: 'old', cameras: ['m1'], boundaries: {} };
  assert.equal(call(z, { z1: z }, { m1: cam('cam-1', true) }), null);
});

/* ────────────────────────── when it offers to stop ─────────────────────── */

test('a lockout alone on a counting camera is offered the off switch', () => {
  const z = zone('z1', LOCKOUT);
  const out = call(z, { z1: z }, { m1: cam('cam-1', true) });

  assert.deepEqual(out.kept, []);
  assert.equal(out.stoppable.length, 1);
  // The camera id is what the off switch is sent to -- without it the button
  // cannot work, so it is part of the answer rather than looked up later.
  assert.deepEqual(out.stoppable[0], {
    monitorId: 'm1', cameraName: 'Server room cam', cameraId: 'cam-1',
  });
});

test('the zone just saved never counts as the zone holding its own camera', () => {
  // `rooms` is the POST-save set, so the lockout is in there. If it were not
  // excluded it would hold its own camera for ever and the button would never
  // be offered to anybody.
  const z = zone('z1', LOCKOUT);
  const out = call(z, { z1: z }, { m1: cam('cam-1', true) });
  assert.equal(out.stoppable.length, 1);
});

test('another LOCKOUT on the same camera does not hold it', () => {
  // Two lockouts and no counter: nobody is reading the number, so it can go.
  const z = zone('z1', LOCKOUT);
  const other = zone('z2', LOCKOUT);
  const out = call(z, { z1: z, z2: other }, { m1: cam('cam-1', true) });
  assert.equal(out.stoppable.length, 1);
  assert.deepEqual(out.kept, []);
});

test('several cameras are reported one by one, not as a tally', () => {
  const z = zone('z1', LOCKOUT, ['m1', 'm2']);
  const out = call(z, { z1: z }, { m1: cam('cam-1', true), m2: cam('cam-2', true) });
  assert.deepEqual(out.stoppable.map((e) => e.cameraName), ['Server room cam', 'Lobby cam']);
});

test('only the cameras actually counting are named', () => {
  const z = zone('z1', LOCKOUT, ['m1', 'm2']);
  const out = call(z, { z1: z }, { m1: cam('cam-1', true), m2: cam('cam-2', false) });
  assert.deepEqual(out.stoppable.map((e) => e.monitorId), ['m1']);
});

/* ─────────────────── when it must NOT offer the off switch ─────────────── */

test('a camera another COUNTING zone uses is named, never offered', () => {
  // The dangerous case. Switching counting off here would stop a working
  // zone that has nothing to do with this save.
  const z = zone('z1', LOCKOUT);
  const other = zone('z2', COUNTING, ['m1'], { name: 'Reception' });
  const out = call(z, { z1: z, z2: other }, { m1: cam('cam-1', true) });

  assert.deepEqual(out.stoppable, []);
  assert.equal(out.kept.length, 1);
  assert.equal(out.kept[0].zoneName, 'Reception');
  // Named so the operator can judge it, with no id, because there is no
  // button to send one to.
  assert.equal(out.kept[0].cameraId, undefined);
});

test('the holding zone is named even when it is unnamed', () => {
  const z = zone('z1', LOCKOUT);
  const other = { id: 'z2', name: '', cameras: ['m1'], access: COUNTING, boundaries: {} };
  const out = call(z, { z1: z, z2: other }, { m1: cam('cam-1', true) });
  assert.equal(out.kept[0].zoneName, 'another zone');
});

test('a counting camera with no id is reported WITHOUT a button', () => {
  // Nothing to send the off switch to. Reporting it is still right -- the
  // count is running -- but a button that cannot work is worse than none.
  const z = zone('z1', LOCKOUT);
  const out = call(z, { z1: z }, { m1: { headcount: { enabled: true } } });
  assert.deepEqual(out.stoppable, []);
  assert.equal(out.kept[0].zoneName, null);
  assert.equal(out.kept[0].cameraName, 'Server room cam');
});

test('one camera can be stoppable while another is held', () => {
  const z = zone('z1', LOCKOUT, ['m1', 'm2']);
  const other = zone('z2', COUNTING, ['m2'], { name: 'Reception' });
  const out = call(z, { z1: z, z2: other }, { m1: cam('cam-1', true), m2: cam('cam-2', true) });

  assert.deepEqual(out.stoppable.map((e) => e.monitorId), ['m1']);
  assert.deepEqual(out.kept.map((e) => e.monitorId), ['m2']);
});

/* ───────────────────────────── the sentences ───────────────────────────── */

test('the offer says what is happening and why it is pointless', () => {
  const text = stoppableText({ cameraName: 'Server room cam' });
  assert.match(text, /^Server room cam is still counting people\./);
  assert.match(text, /nothing reads that number/);
});

test('a held camera says which zone is holding it, and to leave it', () => {
  const text = keptText({ cameraName: 'Lobby cam', zoneName: 'Reception' });
  assert.match(text, /Lobby cam/);
  assert.match(text, /Reception/);
  assert.match(text, /leave it on/);
});

test('a camera with no id is sent to the page that can switch it off', () => {
  // No button here, so the sentence has to carry the whole fix.
  const text = keptText({ cameraName: 'Lobby cam', zoneName: null });
  assert.match(text, /Head Count page/);
});
