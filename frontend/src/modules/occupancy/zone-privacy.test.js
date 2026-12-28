/**
 * "Anonymous counting only" has to STOP faces being matched, or it is a
 * promise printed on a screen with nothing behind it.
 *
 * What these pin, in the order they would break:
 *
 *   the rule      anonymous -> face off, identified and ratio -> face on, and
 *                 anything else -> NO OPINION. A default for an unknown mode
 *                 is how a control starts or stops face matching on somebody's
 *                 camera without being asked to.
 *   strictest     two zones on one camera, one anonymous, resolve to OFF
 *                 whichever order they are read in. A privacy promise may only
 *                 fail toward "no faces matched".
 *   asked once    the gate names a camera when the flag differs and goes quiet
 *                 when it does not, so an ordinary save -- a rename, a corner
 *                 moved -- does not re-ask a question already answered.
 *   not ours      a camera whose MASTER AI switch is off is never in the gate.
 *                 This control does not switch cameras on, and a camera that
 *                 is off is already matching nobody.
 *
 * The draft wins over the stored copy. The mode being picked right now is the
 * one the save is about, and reading the disk copy instead would ask about the
 * previous answer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  armedOnCamera, faceWantedFor, faceWantedOnCamera,
  privacyConsentCopy, privacyEffectNote, privacyFaceGate,
} from './zone-privacy.js';

/** A zone as room-settings stores one: an id, the cameras it is drawn on, a mode. */
const zone = (id, cameras, privacy) => ({ id, cameras, privacy, boundaries: {} });

/** The same, but one that ALARMS on entry -- so it needs a producer. */
const armedZone = (id, cameras, privacy) => ({
  ...zone(id, cameras, privacy), access: { mode: 'lockout', roles: [] },
});

/** A `GET /ai/cameras` row: master on unless said otherwise, face as given. */
const cam = (monitorId, { master = true, face = true, body = false } = {}) => ({
  id: `cam-${monitorId}`,
  monitorId,
  ai: {
    enabled: master,
    mode: master ? 'continuous' : 'off',
    faceRecognition: face,
    zoneBodyDetection: body,
  },
});

const registry = (...rows) => Object.fromEntries(rows.map((r) => [r.monitorId, r]));

/* ── the rule ─────────────────────────────────────────────────────────────── */

test('anonymous means no face matching; identified and ratio mean face matching', () => {
  assert.equal(faceWantedFor('anonymous'), false);
  assert.equal(faceWantedFor('identified'), true);
  assert.equal(faceWantedFor('ratio'), true);
});

test('a mode this build does not know is no opinion, never a default', () => {
  for (const unknown of [undefined, null, '', 'pseudonymous', 'off', 0, {}]) {
    assert.equal(faceWantedFor(unknown), null, `${JSON.stringify(unknown)} must not decide`);
  }
});

/* ── strictest wins ───────────────────────────────────────────────────────── */

test('one anonymous zone on a camera turns face matching off for all of them', () => {
  const zones = {
    a: zone('a', ['m1'], 'identified'),
    b: zone('b', ['m1'], 'anonymous'),
  };
  assert.equal(faceWantedOnCamera(zones, 'm1'), false);
});

test('the anonymous zone wins whichever order the zones are read in', () => {
  // zonesOnCamera sorts by id, so the two orderings are two different inputs.
  const first = { a: zone('a', ['m1'], 'anonymous'), b: zone('b', ['m1'], 'identified') };
  const second = { a: zone('a', ['m1'], 'identified'), b: zone('b', ['m1'], 'anonymous') };
  assert.equal(faceWantedOnCamera(first, 'm1'), false);
  assert.equal(faceWantedOnCamera(second, 'm1'), false);
});

test('a paused zone still has a say, so resuming it never finds faces being matched', () => {
  const zones = {
    a: { ...zone('a', ['m1'], 'anonymous'), enabled: false },
    b: zone('b', ['m1'], 'identified'),
  };
  assert.equal(faceWantedOnCamera(zones, 'm1'), false);
});

test('no zone on the camera stating a mode is no opinion', () => {
  const zones = { a: zone('a', ['m1'], undefined), b: zone('b', ['m2'], 'anonymous') };
  assert.equal(faceWantedOnCamera(zones, 'm1'), null);
});

/* ── the gate ─────────────────────────────────────────────────────────────── */

test('picking anonymous on a face-matching camera is asked about, by name', () => {
  const draft = zone('z1', ['m1'], 'anonymous');
  const gate = privacyFaceGate({ draft, saved: {}, camByMonitor: registry(cam('m1', { face: true })) });
  assert.equal(gate.length, 1);
  assert.equal(gate[0].monitorId, 'm1');
  assert.equal(gate[0].cameraId, 'cam-m1');
  assert.equal(gate[0].to, false);
});

test('picking identified on an anonymous camera is asked about too', () => {
  const draft = zone('z1', ['m1'], 'identified');
  const gate = privacyFaceGate({ draft, saved: {}, camByMonitor: registry(cam('m1', { face: false })) });
  assert.equal(gate.length, 1);
  assert.equal(gate[0].to, true);
});

test('a camera already set that way is not asked about, so an ordinary save goes through', () => {
  const draft = zone('z1', ['m1'], 'anonymous');
  assert.equal(privacyFaceGate({
    draft, saved: {}, camByMonitor: registry(cam('m1', { face: false })),
  }), null);
});

test('a camera whose master AI is off is never in the gate', () => {
  const draft = zone('z1', ['m1'], 'identified');
  assert.equal(privacyFaceGate({
    draft, saved: {}, camByMonitor: registry(cam('m1', { master: false, face: false })),
  }), null);
});

test('a camera with no registry row is passed over rather than guessed at', () => {
  const draft = zone('z1', ['m1', 'ghost'], 'anonymous');
  const gate = privacyFaceGate({ draft, saved: {}, camByMonitor: registry(cam('m1')) });
  assert.equal(gate.length, 1);
  assert.equal(gate[0].monitorId, 'm1');
});

test('a zone with no privacy mode changes nothing', () => {
  const draft = zone('z1', ['m1'], undefined);
  assert.equal(privacyFaceGate({ draft, saved: {}, camByMonitor: registry(cam('m1')) }), null);
});

test('the draft wins over its stored copy: the mode just picked is the one asked about', () => {
  const draft = zone('z1', ['m1'], 'anonymous');
  const saved = { z1: zone('z1', ['m1'], 'identified') };
  const gate = privacyFaceGate({ draft, saved, camByMonitor: registry(cam('m1', { face: true })) });
  assert.equal(gate.length, 1);
  assert.equal(gate[0].to, false);
});

test('another zone on the same camera is counted in: identified loses to its anonymous neighbour', () => {
  const draft = zone('z1', ['m1'], 'identified');
  const saved = { z2: zone('z2', ['m1'], 'anonymous') };
  const gate = privacyFaceGate({ draft, saved, camByMonitor: registry(cam('m1', { face: true })) });
  assert.equal(gate.length, 1);
  assert.equal(gate[0].to, false, 'the stricter neighbour decides the camera');
});

test('a zone spanning cameras is one decision about all of them', () => {
  const draft = zone('z1', ['m1', 'm2', 'm3'], 'anonymous');
  const gate = privacyFaceGate({
    draft,
    saved: {},
    camByMonitor: registry(cam('m1', { face: true }), cam('m2', { face: true }), cam('m3', { face: false })),
  });
  assert.equal(gate.length, 2, 'only the two that would change');
  assert.deepEqual(gate.map((c) => c.monitorId), ['m1', 'm2']);
});

/* ── what the operator is told ────────────────────────────────────────────── */

test('the question names the licence when it would start matching faces', () => {
  const copy = privacyConsentCopy([{ monitorId: 'm1', cameraId: 'c', to: true }], () => 'Lobby');
  assert.match(copy.body, /Lobby/);
  assert.match(copy.body, /licence/);
  assert.equal(copy.confirmLabel, 'Start matching faces');
});

test('the question names what stops when it would stop matching faces', () => {
  const copy = privacyConsentCopy([{ monitorId: 'm1', cameraId: 'c', to: false }], () => 'Lobby');
  assert.match(copy.body, /no face is matched/i);
  assert.match(copy.body, /alert that names a person/i);
  assert.equal(copy.confirmLabel, 'Stop matching faces');
});

test('a save doing both says both, in one question', () => {
  const copy = privacyConsentCopy([
    { monitorId: 'm1', cameraId: 'c1', to: false },
    { monitorId: 'm2', cameraId: 'c2', to: true },
  ], (m) => m);
  assert.match(copy.body, /switched OFF on m1/);
  assert.match(copy.body, /switched ON on m2/);
  assert.equal(copy.confirmLabel, 'Apply to both');
});

test('the note under the picker names the cameras a save would change', () => {
  const draft = zone('z1', ['m1'], 'anonymous');
  const note = privacyEffectNote({
    draft, saved: {}, camByMonitor: registry(cam('m1', { face: true })), nameOf: () => 'Lobby',
  });
  assert.match(note, /stop matching faces on Lobby/);
});

test('the note says so when nothing would change, rather than going quiet', () => {
  const draft = zone('z1', ['m1'], 'anonymous');
  const note = privacyEffectNote({
    draft, saved: {}, camByMonitor: registry(cam('m1', { face: false })), nameOf: () => 'Lobby',
  });
  assert.match(note, /changes nothing/);
});

test('the note names a camera left out because its AI is off', () => {
  const draft = zone('z1', ['m1'], 'anonymous');
  const note = privacyEffectNote({
    draft,
    saved: {},
    camByMonitor: registry(cam('m1', { master: false, face: true })),
    nameOf: () => 'Lobby',
  });
  assert.match(note, /AI switched off/);
});

/* ── the producer an armed zone cannot lose ──────────────────────────────── */

test('a zone that alarms on entry is what makes the camera armed', () => {
  assert.equal(armedOnCamera({ a: armedZone('a', ['m1'], 'anonymous') }, 'm1'), true);
  assert.equal(armedOnCamera({ a: zone('a', ['m1'], 'anonymous') }, 'm1'), false);
});

test('switching faces off on an ARMED zone carries body detection with it', () => {
  // The case neither end of the backend covers on its own: the zone is being
  // armed by THIS save, so the face write sees no armed row to force body
  // detection for, and the zone create that follows is refused with a 409.
  const draft = armedZone('z1', ['m1'], 'anonymous');
  const gate = privacyFaceGate({
    draft, saved: {}, camByMonitor: registry(cam('m1', { face: true, body: false })),
  });
  assert.equal(gate[0].to, false);
  assert.equal(gate[0].body, true, 'the armed zone would otherwise be watching nothing');
});

test('body detection is not re-sent for a camera that already has it', () => {
  const draft = armedZone('z1', ['m1'], 'anonymous');
  const gate = privacyFaceGate({
    draft, saved: {}, camByMonitor: registry(cam('m1', { face: true, body: true })),
  });
  assert.equal(gate[0].body, false);
});

test('a COUNTING zone going anonymous needs no second detector', () => {
  // The head-count detector carries its own person model, so asking a counting
  // zone to switch on body detection spends a detector slot to fix nothing --
  // the same mistake save-problems.js was corrected for.
  const draft = zone('z1', ['m1'], 'anonymous');
  const gate = privacyFaceGate({ draft, saved: {}, camByMonitor: registry(cam('m1', { face: true })) });
  assert.equal(gate[0].body, false);
});

test('switching faces ON never asks for body detection', () => {
  const draft = armedZone('z1', ['m1'], 'identified');
  const gate = privacyFaceGate({
    draft, saved: {}, camByMonitor: registry(cam('m1', { face: false, body: false })),
  });
  assert.equal(gate[0].to, true);
  assert.equal(gate[0].body, false);
});

test('an armed NEIGHBOUR on the camera counts too', () => {
  // The flag is the camera's, so a counting zone going anonymous can strand a
  // restricted zone drawn on the same view.
  const draft = zone('z1', ['m1'], 'anonymous');
  const saved = { z2: armedZone('z2', ['m1'], undefined) };
  const gate = privacyFaceGate({
    draft, saved, camByMonitor: registry(cam('m1', { face: true, body: false })),
  });
  assert.equal(gate[0].body, true);
});

test('the question says body detection is being switched on, rather than doing it quietly', () => {
  const copy = privacyConsentCopy(
    [{ monitorId: 'm1', cameraId: 'c', to: false, body: true }], () => 'Dock',
  );
  assert.match(copy.body, /Catch people with no visible face/);
  assert.match(copy.body, /watching nothing/);
});
