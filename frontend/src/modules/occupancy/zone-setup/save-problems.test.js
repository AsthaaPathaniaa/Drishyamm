/**
 * What may stand between a zone and being saved -- and what may not.
 *
 * The detector check (`zoneDetectorProblem`) is the client half of a backend
 * 409: a zone cannot be ARMED on a camera where nothing detects people,
 * because nothing there could ever raise a breach. True, and it was being
 * asked of every zone saved, including the ordinary counting zones that are
 * most of them.
 *
 * What that cost: an operator drawing a head-count zone on a perfectly good
 * camera was refused, and told to switch on "Catch people with no visible
 * face" -- which spends one of the detector's eight slots to fix a problem
 * the zone never had. The head-count detector carries its own person model
 * and counts from its own stream.
 *
 * contracts/headcount-camera-row.json is the proof rather than an opinion:
 * the canonical counting camera in that contract has faceRecognition false
 * and zoneBodyDetection false, with two zones enabled on it. The save path
 * was refusing the shape the contract pins.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { zoneSaveProblems } from './save-problems.js';

const SQUARE = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]];

/**
 * A camera with AI on and NEITHER people-producing detector.
 *
 * `ai`, not `settings.ai`: these rows come from `GET /ai/cameras`, which is a
 * different shape from the backend's head-count emission in the contract file
 * -- same two flags, one level up. The flag VALUES are the contract's.
 */
const ANON = { id: 'cam-uuid-1', ai: { enabled: true, mode: 'continuous', faceRecognition: false, zoneBodyDetection: false } };

const zone = (mode) => ({
  id: 'z1',
  name: 'Reception',
  cameras: ['m1'],
  boundaries: { m1: SQUARE },
  access: mode === undefined ? undefined : { mode },
});

const nameOf = (m) => (m === 'm1' ? 'Lobby cam' : m);
const problemsFor = (mode) => zoneSaveProblems({
  draft: zone(mode), saved: {}, nameOf, camByMonitor: { m1: ANON },
});

test('a counting zone saves on a camera with no face and no body detection', () => {
  // The whole point. Head counting needs neither flag, so neither is a reason
  // to refuse the save.
  assert.deepEqual(problemsFor('public'), []);
});

test('the same zone under a strict lockout is still blocked, and says which camera', () => {
  // A lockout alarms on entry and nothing else: with no producer there is
  // nobody to detect and the breach it exists for can never fire. The backend
  // refuses this with a 409, so refusing it here saves a round trip.
  const problems = problemsFor('lockout');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Lobby cam/);
  assert.match(problems[0], /face recognition off and no body detection/);
});

test('a restricted zone is blocked too -- it alarms, so it needs a producer', () => {
  assert.equal(problemsFor('restricted').length, 1);
});

test('a zone with no access record saves: it is not armed, so nothing is owed', () => {
  // Every zone stored before access modes existed reads this way. Treating
  // absent as armed would block re-saving any of them.
  assert.deepEqual(problemsFor(undefined), []);
  assert.deepEqual(zoneSaveProblems({
    draft: { id: 'z1', name: 'Reception', cameras: ['m1'], boundaries: { m1: SQUARE }, access: {} },
    saved: {}, nameOf, camByMonitor: { m1: ANON },
  }), []);
});

test('an alarming zone on a camera that CAN see people is not blocked', () => {
  const bodyOn = { id: 'cam-uuid-2', ai: { enabled: true, mode: 'continuous', faceRecognition: false, zoneBodyDetection: true } };
  assert.deepEqual(zoneSaveProblems({
    draft: zone('lockout'), saved: {}, nameOf, camByMonitor: { m1: bodyOn },
  }), []);
});

test('the name and boundary checks still run for a counting zone', () => {
  // The detector check is the only one that became conditional. These are
  // about a silently wrong COUNT, which is exactly a counting zone's problem.
  const unnamed = zoneSaveProblems({
    draft: { ...zone('public'), name: '' }, saved: {}, nameOf, camByMonitor: { m1: ANON },
  });
  assert.equal(unnamed.length, 1);
  assert.match(unnamed[0], /Give the zone a name/);

  // Two zones sharing a camera, this one with no boundary drawn on it.
  const shared = zoneSaveProblems({
    draft: { id: 'z1', name: 'Reception', cameras: ['m1'], boundaries: {}, access: { mode: 'public' } },
    saved: { z2: { id: 'z2', name: 'Waiting area', cameras: ['m1'], boundaries: { m1: SQUARE } } },
    nameOf,
    camByMonitor: { m1: ANON },
  });
  assert.ok(shared.some((p) => /draw this zone's boundary/.test(p)));
});

test('a camera with AI off is not reported here, armed or not', () => {
  // AI off is the operator's own choice rather than a detector fault, and the
  // editor asks about it separately (zoneEntry) right after this list is
  // found empty. Reporting it twice would send them to two different places.
  const aiOff = { id: 'cam-uuid-3', ai: { enabled: false, mode: 'off', faceRecognition: false, zoneBodyDetection: false } };
  assert.deepEqual(zoneSaveProblems({
    draft: zone('lockout'), saved: {}, nameOf, camByMonitor: { m1: aiOff },
  }), []);
});

test('an unknown camera is not judged: the server is the authority', () => {
  assert.deepEqual(zoneSaveProblems({
    draft: zone('lockout'), saved: {}, nameOf, camByMonitor: {},
  }), []);
});

/* ── the master switch, for a zone that only counts ─────────────────────────
 *
 * The detector check above becoming conditional opened a hole: an AI-off
 * camera has no producer either, so `zoneEntry` used to sweep it up and ask
 * about detectors. Right outcome from the wrong question -- and once only
 * alarming zones are asked that question, a counting zone on an AI-off camera
 * would save, show a green tick and count nothing, for ever.
 *
 * The backend is unambiguous about it: headcountCameras() selects through
 * `eligible()`, which filters on `isAiEnabled`.
 */
import { COUNTING_ONLY_AI, countingAiGate } from './save-problems.js';
import { buildEnablePayload } from '../../../core/services/aiCamera.js';

const AI_OFF = { id: 'cam-off', monitorId: 'm1', name: 'Lobby cam', ai: { enabled: false } };
// Enabled, but parked at mode 'off' -- off by the backend's own rule.
const PARKED = { id: 'cam-parked', monitorId: 'm2', name: 'Stairwell', ai: { enabled: true, mode: 'off' } };
const AI_ON = { id: 'cam-on', monitorId: 'm3', name: 'Reception', ai: { enabled: true, mode: 'continuous', faceRecognition: false } };

const counting = (cameras) => ({ id: 'z1', name: 'Reception', cameras, access: { mode: 'public' } });

test('a counting zone on an AI-off camera raises the consent question', () => {
  assert.deepEqual(countingAiGate(counting(['m1']), { m1: AI_OFF }), [AI_OFF]);
});

test('a camera parked at mode off counts as off, as the backend reads it', () => {
  // `isAiEnabled` is enabled AND a mode that is not 'off'. Reading the flag
  // alone would let this one through to a zone that never counts.
  assert.deepEqual(countingAiGate(counting(['m2']), { m2: PARKED }), [PARKED]);
});

test('every off camera is asked about at once, not one dialog each', () => {
  // consentCopy takes a list for exactly this reason: a four-camera zone with
  // three switched off is one decision about three cameras.
  const gate = countingAiGate(counting(['m1', 'm2', 'm3']), { m1: AI_OFF, m2: PARKED, m3: AI_ON });
  assert.deepEqual(gate, [AI_OFF, PARKED]);
});

test('nothing is asked when the switches are already on', () => {
  assert.equal(countingAiGate(counting(['m3']), { m3: AI_ON }), null);
});

test('an ALARMING zone is not asked this: it goes to the detector question', () => {
  // That dialog carries the master switch with whichever detector is chosen,
  // so asking both would be two dialogs for one answer.
  const armed = { id: 'z1', name: 'Server room', cameras: ['m1'], access: { mode: 'lockout' } };
  assert.equal(countingAiGate(armed, { m1: AI_OFF }), null);
});

test('a camera not in the registry is not asked about', () => {
  // Nothing is known about it, and the save path's own failure reporting is
  // the honest place for a camera the page cannot see.
  assert.equal(countingAiGate(counting(['m9']), { m1: AI_OFF }), null);
});

// ── the promise, honoured ──────────────────────────────────────────────────
//
// The third end of contracts/headcount-camera-row.json `countingOnlyPromise`.
// The backend test asserts masterOnForFeature honours it; counting-status.test
// asserts the dialog SAYS it; this asserts the payload THIS page sends when an
// operator answers that dialog here.
//
// The contract exists because the worst defect in this feature was the dialog
// promising "faces are not matched" while a button beside it went through a
// route that started face recognition and spent a licence. This page now shows
// that dialog, so it is a route that can break the promise the same way.
import { readFileSync } from 'node:fs';

const PROMISE = JSON.parse(readFileSync(
  new URL('../../../../../contracts/headcount-camera-row.json', import.meta.url), 'utf8',
)).countingOnlyPromise;

test('the counting payload switches AI on with faces explicitly OFF', () => {
  const payload = buildEnablePayload(AI_OFF, COUNTING_ONLY_AI);
  assert.equal(payload.enabled, true);
  assert.equal(payload.faceRecognition, false);
  // Against the contract rather than against these two literals, so weakening
  // the promise fails here and in the backend test together.
  for (const [flag, value] of Object.entries(PROMISE.ai)) {
    assert.equal(payload[flag], value, `the contract promises ${flag}: ${value}`);
  }
});

test('it starts NOTHING else -- no second detector, no activity monitoring', () => {
  const payload = buildEnablePayload(AI_OFF, COUNTING_ONLY_AI);
  // `notStarted` is the contract's list. zoneBodyDetection is PRESENT in the
  // payload and false -- buildEnablePayload always states it, at the camera's
  // current value -- which is what "not started" has to mean on a body that
  // replaces the stored settings. An absent key would let the server apply its
  // own default, which is the opposite of a promise.
  for (const flag of PROMISE.notStarted) {
    assert.notEqual(payload[flag], true, `the contract promises ${flag} is not started`);
  }
  assert.equal(payload.zoneBodyDetection, false);
  assert.equal('activityMonitoring' in payload, false);
});

test('a camera that HAD body detection keeps it: this payload starts nothing and stops nothing', () => {
  // The promise is about what gets switched ON. Switching a stored choice off
  // behind an operator's back would be the same class of surprise.
  const hadBody = { id: 'c', monitorId: 'm1', ai: { enabled: false, zoneBodyDetection: true } };
  assert.equal(buildEnablePayload(hadBody, COUNTING_ONLY_AI).zoneBodyDetection, true);
});

test('the overrides state faceRecognition, because absent used to mean ON', () => {
  // buildEnablePayload throws on an absent value. This pins that COUNTING_ONLY_AI
  // is a complete answer to it rather than something a call site has to top up.
  assert.equal(COUNTING_ONLY_AI.faceRecognition, false);
  assert.doesNotThrow(() => buildEnablePayload(AI_OFF, COUNTING_ONLY_AI));
});
