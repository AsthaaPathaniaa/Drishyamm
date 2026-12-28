/**
 * What a zone says its camera is called.
 *
 * `restricted_zones.cameraName` is a copy of the camera's name taken when the
 * zone was saved. It is KEPT -- a zone whose camera has been deleted holds the
 * only name anybody has left -- but it is not the truth while the camera is
 * there to be asked, and the server now answers with the camera's own name and
 * flags which of the two it sent (`cameraPresent`).
 *
 * These tests pin this side of that: the browser prefers the live camera
 * lists, falls back to the saved copy for a camera the lists cannot find, marks
 * it when the server has said the camera is gone, and never stores a monitor
 * id or a marked label back into the column.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REMOVED_NOTE, cameraLabel, cameraNameFor, savedCameraNames,
} from './camera-name.js';

// One stored zone as the browser keeps it: the app's own record, with the two
// fields the server adds about the camera.
const room = (over = {}) => ({
  id: 'z-1', name: 'Loading bay', cameras: ['mon-1'], cameraName: 'Dock cam 2', cameraPresent: true, ...over,
});

// ── savedCameraNames ────────────────────────────────────────────────────────

test('the saved name is keyed on the zone primary camera', () => {
  const names = savedCameraNames({ 'z-1': room({ cameras: ['mon-1', 'mon-2'] }) });
  assert.deepEqual(names['mon-1'], { name: 'Dock cam 2', removed: false });
  // The server's row holds ONE camera, and the copy is that camera's name. The
  // zone's other views must not inherit their neighbour's name.
  assert.equal(names['mon-2'], undefined);
});

test('a camera the server says is gone is marked', () => {
  const names = savedCameraNames({ 'z-1': room({ cameraPresent: false }) });
  assert.deepEqual(names['mon-1'], { name: 'Dock cam 2', removed: true });
});

test('a record that says nothing about the camera is not treated as deleted', () => {
  // Saved in this browser before the field existed, or by an optimistic write
  // that never heard back. "Not told" must not read as "deleted".
  const noFlag = room();
  delete noFlag.cameraPresent;
  const names = savedCameraNames({ 'z-1': noFlag });
  assert.equal(names['mon-1'].removed, false);
});

test('a monitor id stored in the name column is not a name', () => {
  // What the old save path wrote when the browser could not name the camera.
  const names = savedCameraNames({ 'z-1': room({ cameraName: 'mon-1' }) });
  assert.equal(names['mon-1'], undefined);
});

test('a zone with no stored name contributes nothing', () => {
  assert.deepEqual(savedCameraNames({ 'z-1': room({ cameraName: null }) }), {});
  assert.deepEqual(savedCameraNames({}), {});
  assert.deepEqual(savedCameraNames(null), {});
});

test('the record that knows the camera is gone wins over one that does not', () => {
  const names = savedCameraNames({
    'z-1': room({ id: 'z-1' }),
    'z-2': room({ id: 'z-2', cameraPresent: false }),
  });
  assert.deepEqual(names['mon-1'], { name: 'Dock cam 2', removed: true });
});

// ── cameraLabel ─────────────────────────────────────────────────────────────

test('the live name always wins, however old the saved copy', () => {
  const saved = { name: 'Dock cam 2', removed: false };
  // Renamed on the camera: the zone follows the camera, not its own copy.
  assert.equal(cameraLabel('mon-1', 'Loading bay cam', saved), 'Loading bay cam');
});

test('a camera the lists cannot name falls back to the saved copy', () => {
  assert.equal(cameraLabel('mon-1', null, { name: 'Dock cam 2', removed: false }), 'Dock cam 2');
});

test('a deleted camera is named AND marked', () => {
  const label = cameraLabel('mon-1', null, { name: 'Dock cam 2', removed: true });
  assert.equal(label, `Dock cam 2 ${REMOVED_NOTE}`);
  // The point of the mark: the name alone would claim the camera is still
  // there, and an operator would go looking for it.
  assert.match(label, /Dock cam 2/);
});

test('with nothing to go on, the id is the last resort and never a blank', () => {
  assert.equal(cameraLabel('mon-1', null, null), 'mon-1');
  assert.equal(cameraLabel('', null, null), '');
});

// ── cameraNameFor ───────────────────────────────────────────────────────────

test('the name sent on a save is the resolver answer', () => {
  assert.equal(cameraNameFor((m) => (m === 'mon-1' ? 'Dock cam 2' : null), 'mon-1'), 'Dock cam 2');
});

test('a monitor id is never stored as a camera name', () => {
  // Every resolver on the page answers with the id for a camera it cannot
  // find; storing that would replace the last real name with a database key.
  assert.equal(cameraNameFor((m) => m, 'mon-1'), null);
});

test('a marked label is never stored either', () => {
  assert.equal(cameraNameFor(() => `Dock cam 2 ${REMOVED_NOTE}`, 'mon-1'), null);
});

test('no resolver and no camera means no name, not a crash', () => {
  assert.equal(cameraNameFor(null, 'mon-1'), null);
  assert.equal(cameraNameFor((m) => m, ''), null);
  assert.equal(cameraNameFor(() => '', 'mon-1'), null);
});
