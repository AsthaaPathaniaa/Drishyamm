import assert from 'node:assert/strict';
import test from 'node:test';

import {
  NO_SITE_SET,
  UNNAMED_CAMERA,
  cameraLabelFor,
  cameraNameFor,
  looksLikeId,
  playbackHref,
  resolveCamera,
} from './camera-ref.js';

const ID = '04b149863bc7441cafee03b7';
const OTHER_ID = '9f2c77ab10de4e51bb8c0a66';
const AT = '2026-12-21T16:06:15Z';

// ── The premise ─────────────────────────────────────────────────────────────

test('THE PREMISE: name and link used to be read from different fields', () => {
  // This is the shape that produced the defect. The gateway resolved the name
  // by joining on `camera_code`, so the name describes THAT camera; the screen
  // built its link from `monitor_id`, which here is a different camera. Read
  // the two fields separately and the stop says "Main Gate" and opens the
  // other one.
  const twoCameras = { camera_code: ID, monitor_id: OTHER_ID, camera_name: 'Main Gate - CAM 01' };
  assert.equal(twoCameras.camera_name, 'Main Gate - CAM 01');
  assert.notEqual(twoCameras.monitor_id, twoCameras.camera_code);

  // One resolver, one answer: the label stands, and there is nothing to open.
  const ref = resolveCamera(twoCameras);
  assert.equal(ref.name, 'Main Gate - CAM 01');
  assert.equal(ref.monitorId, null, 'two keys for one camera: neither pairing can be trusted');
  assert.equal(playbackHref(ref, AT), null);
});

// ── What the prompt asks the screens to guarantee ───────────────────────────

test('a stop with a name but no monitor id renders unlinked', () => {
  const ref = resolveCamera({ label: 'Reception - CAM 04', first_seen_at: AT });
  assert.equal(ref.name, 'Reception - CAM 04');
  assert.equal(ref.monitorId, null, 'no key at all, so no link');
  assert.equal(playbackHref(ref, AT), null, 'the screen gets no href and prints a plain label');
  // The label is still shown: an unlinked name is information, a link to
  // nowhere is a trap.
  assert.equal(cameraNameFor(ref), 'Reception - CAM 04');
});

test('a stop with both renders a link whose monitor matches the name it resolved from', () => {
  const stop = { camera_code: ID, camera_name: 'Main Gate - CAM 01', label: 'Main Gate - CAM 01' };
  const ref = resolveCamera(stop);
  assert.deepEqual(ref, { monitorId: ID, name: 'Main Gate - CAM 01', place: null });
  // The id in the href is the SAME field the gateway joined the name on.
  assert.equal(ref.monitorId, stop.camera_code);
  assert.equal(playbackHref(ref, AT), `/playback?monitor=${ID}&t=${encodeURIComponent(AT)}`);
});

// ── Name: absent, never invented ────────────────────────────────────────────

test('a name is absent rather than invented', () => {
  // The gateway deletes every name field for a camera this account no longer
  // has, and leaves the key it joined on.
  const deleted = resolveCamera({ camera_code: ID, first_seen_at: AT });
  assert.equal(deleted.name, null, 'absent, not the id and not an empty string');
  assert.equal(deleted.monitorId, null, 'a camera we cannot vouch for has nothing to open');
  assert.equal(cameraNameFor(deleted), UNNAMED_CAMERA, 'the screen says so in words');

  // An id in the name field is a key wearing a name's clothes; it is not a name.
  const idAsName = resolveCamera({ camera_code: ID, camera_name: ID, label: ID });
  assert.equal(idAsName.name, null);
  assert.equal(idAsName.monitorId, null);

  // A monitor id that is not plain hex reads as a name to nothing but a human.
  // There is no code rung among the name fields at all, so it never prints.
  const oddId = resolveCamera({ camera_code: 'GATE-01', monitor_id: 'GATE-01' });
  assert.equal(oddId.name, null);
  assert.equal(oddId.monitorId, null);
});

test('the name fields are read in the gateway order, and only those', () => {
  assert.equal(resolveCamera({ label: 'A', camera_name: 'B', name: 'C' }).name, 'A');
  assert.equal(resolveCamera({ camera_name: 'B', name: 'C' }).name, 'B');
  // /journey/map names its stops `name`.
  assert.equal(resolveCamera({ name: 'C' }).name, 'C');
  // `camera_code` is the key, never a name, however readable it looks.
  assert.equal(resolveCamera({ camera_code: 'GATE-01' }).name, null);
  // An empty name is not a name: it renders as a blank label, which reads as a
  // camera with no name rather than as one we could not find.
  assert.equal(resolveCamera({ camera_code: ID, camera_name: '  ' }).name, null);
});

// ── The id: whose key it is, and when it survives ───────────────────────────

test('a camera row from this account keeps its id even with no name', () => {
  // No `camera_code`, so this never went through the gateway: it is one of the
  // account's own camera rows. A missing name here means nobody named the
  // camera, not that the camera is missing — the switches are still reachable.
  const unnamed = resolveCamera({ id: 'uuid-1', monitorId: ID, name: null });
  assert.equal(unnamed.name, null);
  assert.equal(unnamed.monitorId, ID, 'ours by construction, so the link stands');

  // `code` is the same key under the name the camera list uses.
  assert.equal(resolveCamera({ code: ID }).monitorId, ID);
});

test('agreeing keys are one key, not two', () => {
  const ref = resolveCamera({ camera_code: ID, monitor_id: ID, camera_name: 'Lobby' });
  assert.equal(ref.monitorId, ID);
  assert.equal(playbackHref(ref, AT), `/playback?monitor=${ID}&t=${encodeURIComponent(AT)}`);
});

test('a numeric monitor id is a key, not a missing one', () => {
  assert.equal(resolveCamera({ monitor_id: 42, name: 'Yard' }).monitorId, '42');
});

// ── place ───────────────────────────────────────────────────────────────────

test('place comes back absent rather than as a placeholder', () => {
  assert.equal(resolveCamera({ camera_code: ID, label: 'Lobby' }).place, null);
  assert.equal(resolveCamera({}).place, null);
  // The gateway's field, and only the gateway's field: it reads the recorder
  // a camera is a channel of, and that recorder's site, out of this account's
  // own tables on every response.
  assert.equal(resolveCamera({ camera_place: 'Office 13' }).place, 'Office 13');
});

test('the face service cannot supply a place, however it spells one', () => {
  // `zone` is on the face service's camera table and `/journey/map` selects
  // it, but NOTHING in this product writes it -- so a fallback to it could
  // only ever make an empty column look like a consulted second opinion.
  // `site` and `group` were the other two guesses. All three are ignored, so
  // the place on a stop is the one the person tracker shows for the same
  // sighting or there is none.
  assert.equal(resolveCamera({ zone: 'Floor 2' }).place, null);
  assert.equal(resolveCamera({ site: 'HQ' }).place, null);
  assert.equal(resolveCamera({ group: 'Office 13' }).place, null);
  assert.equal(resolveCamera({ camera_group: 'Office 13' }).place, null);
  // And the gateway still wins where a stale payload carries both.
  assert.equal(resolveCamera({ camera_place: 'HQ', zone: 'Floor 2' }).place, 'HQ');
});

test('a stop reads "Site > Camera", and a placed-nowhere one reads as itself', () => {
  const placed = resolveCamera({ camera_place: 'Office 13', camera_name: 'Main Gate - CAM 01' });
  assert.equal(cameraLabelFor(placed), 'Office 13 > Main Gate - CAM 01');

  // No prefix at all without a place: "No site set > Main Gate" would read as
  // a place somebody called "No site set".
  const loose = resolveCamera({ camera_name: 'Main Gate - CAM 01' });
  assert.equal(cameraLabelFor(loose), 'Main Gate - CAM 01');
  // The admission is a constant, printed in ONE place -- the heading of the
  // stop being played, next to the link that clears it. There is deliberately
  // no helper that hands it to any other screen: a second caller would be a
  // label with no control behind it.
  assert.equal(loose.place, null);
  assert.equal(NO_SITE_SET, 'No site set');

  // Still the admission, never an id, when the camera has no name either.
  assert.equal(cameraLabelFor(resolveCamera({ camera_place: 'Office 13', camera_code: ID })),
    'Office 13 > Unnamed camera');
});

// ── Edges ───────────────────────────────────────────────────────────────────

test('nothing at all is answered, not thrown', () => {
  assert.deepEqual(resolveCamera(null), { monitorId: null, name: null, place: null });
  assert.deepEqual(resolveCamera(undefined), { monitorId: null, name: null, place: null });
  assert.equal(playbackHref(null, AT), null);
  assert.equal(playbackHref({ monitorId: '' }, AT), null);
});

test('playbackHref encodes the id and the moment, and drops a missing moment', () => {
  const ref = { monitorId: 'cam 1/2', name: 'Gate' };
  assert.equal(playbackHref(ref, AT), `/playback?monitor=cam%201%2F2&t=${encodeURIComponent(AT)}`);
  assert.equal(playbackHref(ref, null), '/playback?monitor=cam%201%2F2');
  assert.equal(playbackHref(ref, ''), '/playback?monitor=cam%201%2F2');
});

test('looksLikeId catches the keys that reach the browser wearing a name', () => {
  assert.equal(looksLikeId(ID), true, 'a monitor id');
  assert.equal(looksLikeId('04b14986-3bc7-441c-afee-03b7'), true, 'dashes do not make it a name');
  assert.equal(looksLikeId('Main Gate'), false);
  assert.equal(looksLikeId('CAM 01'), false);
  assert.equal(looksLikeId('decade'), false, 'hex, but far too short to be a key');
  assert.equal(looksLikeId(null), false);
});
