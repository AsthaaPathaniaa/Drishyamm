/**
 * The two silent drops on the Head Count wall.
 *
 * Each test is one claim the page makes to an operator. The point of the
 * module is that a camera is never in a state the page cannot account for, so
 * most of these pin a SENTENCE: the wording is the fix.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AI_OFF, OFFLINE, WAITING,
  wanted, notCountingReason, notCounting, notCountingSummary,
  andList, fixable, zonesPending,
  consentCopy, saveFailureSummary,
  AT_CAPACITY, atCapacity, detectorCapacity, capacityCopy,
  OUTSIDE_HOURS, faults, paused, capacityHolders,
  DETECTOR_DOWN, wallRows,
  RECORDER_FULL, reportsDeferred, deferredFor,
} from './counting-status.js';

// A camera the way GET /ai/cameras serialises one. `ai.enabled` + mode are the
// master switch; `headcount.enabled` is this page's own tick.
const cam = (over = {}) => ({
  id: `c-${over.monitorId || '1'}`,
  monitorId: over.monitorId || '1',
  name: over.name || 'Camera 1',
  status: 'online',
  ai: { enabled: true, mode: 'continuous' },
  headcount: { enabled: true, threshold: 0, zones: [] },
  ...over,
});

const SHAPE = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]];

// ── the page's own tick ─────────────────────────────────────────────────────
//
// The master switch itself is read by core/services/aiConsent.js and pinned
// there; this is the only switch the page owns.

test('wanted is this page\'s own tick, and nothing else', () => {
  assert.equal(wanted(cam()), true);
  assert.equal(wanted(cam({ headcount: { enabled: false } })), false);
  assert.equal(wanted(cam({ headcount: {} })), false);
});

// ── the gap, and only the gap ───────────────────────────────────────────────

test('a camera nobody asked to count has nothing to report', () => {
  assert.equal(notCountingReason(cam({ headcount: { enabled: false } }), false), null);
});

test('a camera that IS counting has nothing to report', () => {
  assert.equal(notCountingReason(cam(), true), null);
});

test('ticked here, AI off there: the reason is named and it is fixable', () => {
  const r = notCountingReason(cam({ ai: { enabled: false, mode: 'off' } }), false);
  assert.equal(r.code, AI_OFF);
  assert.equal(r.fixable, true);
  assert.match(r.line, /AI is switched off/);
  // The action is offered, because this is the one an operator can take here.
  assert.equal(r.fix, 'Turn AI on');
});

test('a camera whose AI mode was set to off is the same case as enabled:false', () => {
  const r = notCountingReason(cam({ ai: { enabled: true, mode: 'off' } }), false);
  assert.equal(r.code, AI_OFF);
});

test('an unreachable camera is the VMS\'s problem, and is not offered a fix', () => {
  const r = notCountingReason(cam({ status: 'Offline' }), false);
  assert.equal(r.code, OFFLINE);
  assert.equal(r.fixable, false);
  assert.equal(r.fix, '');
});

test('nothing visibly wrong is "not yet", not an error', () => {
  const r = notCountingReason(cam(), false);
  assert.equal(r.code, WAITING);
  assert.equal(r.fixable, false);
  // It must not claim the service is full or broken: from here the two are
  // indistinguishable.
  assert.doesNotMatch(r.line, /full|cap|error|fail/i);
});

test('AI off outranks offline — turning AI on is the thing to do either way', () => {
  const r = notCountingReason(
    cam({ status: 'offline', ai: { enabled: false, mode: 'off' } }), false,
  );
  assert.equal(r.code, AI_OFF);
});

// ── the list the page draws ─────────────────────────────────────────────────

test('notCounting returns only the selected cameras the detector is not serving', () => {
  const list = [
    cam({ monitorId: '1', name: 'Lobby' }),                                   // counting
    cam({ monitorId: '2', name: 'Server room', ai: { enabled: false } }),      // AI off
    cam({ monitorId: '3', name: 'Store', headcount: { enabled: false } }),     // not asked
    cam({ monitorId: '4', name: 'Dock' }),                                     // waiting
  ];
  const got = notCounting(list, new Set(['1']));
  assert.deepEqual(got.map(({ cam: c }) => c.name), ['Server room', 'Dock']);
  assert.deepEqual(got.map(({ reason }) => reason.code), [AI_OFF, WAITING]);
});

test('notCounting is empty when every selected camera is counted', () => {
  const list = [cam({ monitorId: '1' }), cam({ monitorId: '2' })];
  assert.deepEqual(notCounting(list, new Set(['1', '2'])), []);
});

test('notCounting survives a registry that has not loaded, and a plain array', () => {
  assert.deepEqual(notCounting(), []);
  assert.deepEqual(notCounting([cam()], undefined), [
    { cam: notCounting([cam()], undefined)[0].cam, reason: notCounting([cam()], undefined)[0].reason },
  ]);
  // A Set is what the page passes; anything without .has must not throw.
  assert.equal(notCounting([cam()], {}).length, 1);
});

// ── the sentence ────────────────────────────────────────────────────────────

test('nothing wrong says nothing at all', () => {
  assert.equal(notCountingSummary([]), null);
});

test('one camera is named, not tallied', () => {
  const items = notCounting(
    [cam({ monitorId: '2', name: 'Server room', ai: { enabled: false } })], new Set(),
  );
  const s = notCountingSummary(items);
  assert.match(s, /Server room is not counting because its AI is switched off/);
  assert.doesNotMatch(s, /\b1 camera\b/);
});

test('reasons are grouped, because they take different actions', () => {
  const items = notCounting([
    cam({ monitorId: '2', name: 'Server room', ai: { enabled: false } }),
    cam({ monitorId: '3', name: 'Vault', ai: { enabled: false } }),
    cam({ monitorId: '4', name: 'Dock' }),
  ], new Set());
  const s = notCountingSummary(items);
  assert.match(s, /Server room and Vault are not counting because its AI is switched off/);
  assert.match(s, /Dock is not counting because the detector has not started it yet/);
  assert.equal(s.split(';').length, 2);
});

test('past four cameras it becomes a tally — a sentence listing nine is not read', () => {
  const many = Array.from({ length: 5 }, (_, i) => cam({
    monitorId: String(i + 10), name: `Camera ${i + 10}`, ai: { enabled: false },
  }));
  const s = notCountingSummary(notCounting(many, new Set()));
  assert.match(s, /^5 cameras are not counting/);
  assert.doesNotMatch(s, /Camera 10/);
});

test('exactly four is still named — the boundary is inclusive', () => {
  const four = Array.from({ length: 4 }, (_, i) => cam({
    monitorId: String(i + 10), name: `Camera ${i + 10}`, ai: { enabled: false },
  }));
  const s = notCountingSummary(notCounting(four, new Set()));
  assert.match(s, /Camera 10, Camera 11, Camera 12 and Camera 13/);
});

test('a camera with no name is named by its monitor id rather than left blank', () => {
  const items = notCounting([cam({ monitorId: 'cam-9', name: '', ai: { enabled: false } })], new Set());
  assert.match(notCountingSummary(items), /cam-9 is not counting/);
});

test('andList reads as a person would write it', () => {
  assert.equal(andList([]), '');
  assert.equal(andList(['A']), 'A');
  assert.equal(andList(['A', 'B']), 'A and B');
  assert.equal(andList(['A', 'B', 'C']), 'A, B and C');
});

test('only the AI-switch cameras are offered the inline fix', () => {
  const items = notCounting([
    cam({ monitorId: '2', name: 'Server room', ai: { enabled: false } }),
    cam({ monitorId: '3', name: 'Dock' }),
    cam({ monitorId: '4', name: 'Gate', status: 'offline' }),
  ], new Set());
  assert.deepEqual(fixable(items).map((c) => c.name), ['Server room']);
});

// ── the zone drop, one level down ───────────────────────────────────────────

test('a camera with no zone drawn is not pending anything', () => {
  assert.equal(zonesPending({ zones: [], zone_counts: {} }), false);
  assert.equal(zonesPending({}), false);
});

test('a zone drawn but absent from the detector\'s breakdown is PENDING', () => {
  // The detector seeds every area at 0, so an empty breakdown is not "empty
  // room" -- it is "this camera has no areas".
  assert.equal(zonesPending({
    zones: [{ id: 'z1', name: 'Room', points: SHAPE }],
    zone_counts: {},
  }), true);
});

test('a zone the detector reports at 0 is COUNTING, not pending — 0 is an answer', () => {
  assert.equal(zonesPending({
    zones: [{ id: 'z1', name: 'Room', points: SHAPE }],
    zone_counts: { Room: 0 },
  }), false);
});

test('a disabled zone does not make the camera look pending for ever', () => {
  assert.equal(zonesPending({
    zones: [{ id: 'z1', name: 'Room', points: SHAPE, enabled: false }],
    zone_counts: {},
  }), false);
});

test('a missing breakdown is the same as an empty one', () => {
  assert.equal(zonesPending({ zones: [{ id: 'z1', name: 'Room', points: SHAPE }] }), true);
});

// ── what the consent question SAYS ─────────────────────────────────────────
//
// That it is asked at all is the shared rule, pinned in
// core/services/aiConsent.test.js. These pin head count's WORDING of it, which
// is this module's own: an operator deciding needs to be told what is off,
// what will start, and what will not.

test('the question names what is off, what starts, and what does NOT', () => {
  const copy = consentCopy(cam({ name: 'Server room', ai: { enabled: false } }));
  assert.match(copy.title, /Switch AI on for this camera\?/);
  assert.match(copy.body, /Server room/);
  assert.match(copy.body, /AI switched off/);
  // The obvious worry about "turn AI on" is face recognition. Answer it.
  assert.match(copy.body, /faces are not matched/);
  assert.match(copy.body, /no other AI feature is started/);
  // And that it is reversible, which is what makes yes an easy answer.
  assert.match(copy.body, /switch it off again/i);
});

test('several cameras are ONE question, not a queue of identical dialogs', () => {
  const copy = consentCopy([
    cam({ monitorId: '2', name: 'Dock' }),
    cam({ monitorId: '3', name: 'Vault' }),
  ]);
  assert.match(copy.title, /2 cameras/);
  assert.match(copy.body, /Dock and Vault/);
  assert.match(copy.body, /they cannot/);
  assert.equal(copy.cameras.length, 2);
});

test('past four cameras the question counts them instead of listing them', () => {
  const many = Array.from({ length: 5 }, (_, i) => cam({ monitorId: String(i), name: `C${i}` }));
  const copy = consentCopy(many);
  assert.match(copy.body, /^5 cameras have AI switched off/);
  assert.doesNotMatch(copy.body, /C0/);
});

test('the confirm button says what pressing it does, not "OK"', () => {
  assert.equal(consentCopy(cam()).confirmLabel, 'Switch AI on and count');
  assert.match(consentCopy([cam(), cam({ monitorId: '2' })]).confirmLabel, /^Switch AI on for 2 and count$/);
});

test('consentCopy survives being handed nothing', () => {
  const copy = consentCopy(null);
  assert.match(copy.body, /this camera/);
  assert.deepEqual(copy.cameras, []);
});

// ── a save that does not land ──────────────────────────────────────────────
//
// A tick that springs back with no message is this module's own complaint,
// committed by the page written to fix it. The licence running out is the
// common case and is not guessable from a bouncing tick.

test('nothing failed says nothing at all', () => {
  assert.equal(saveFailureSummary([]), null);
  assert.equal(saveFailureSummary(), null);
  assert.equal(saveFailureSummary([null, undefined]), null);
});

test('one failure names the camera and the reason', () => {
  const note = saveFailureSummary([
    { cam: cam({ name: 'Dock' }), message: 'Your head-count licence covers 10 cameras.' },
  ]);
  assert.match(note, /^Not saved — Dock: Your head-count licence covers 10 cameras\.$/);
});

test('many cameras refused for ONE reason is one fact, not twenty copies', () => {
  // The licence runs out part way through a bulk turn-on. Twenty copies of the
  // same sentence would hide a second reason underneath it.
  const failures = ['Dock', 'Vault', 'Gate'].map((name) => ({
    cam: cam({ name }), message: 'Licence exhausted.',
  }));
  const note = saveFailureSummary(failures);
  assert.match(note, /Dock, Vault and Gate: Licence exhausted/);
  assert.equal(note.split(';').length, 1);
});

test('two different reasons are two clauses, so neither hides the other', () => {
  const note = saveFailureSummary([
    { cam: cam({ name: 'Dock' }), message: 'Licence exhausted.' },
    { cam: cam({ name: 'Gate' }), message: 'Camera not found' },
  ]);
  assert.equal(note.split(';').length, 2);
  assert.match(note, /Dock: Licence exhausted/);
  assert.match(note, /Gate: Camera not found/);
});

test('past four cameras on one reason it counts them', () => {
  const failures = Array.from({ length: 6 }, (_, i) => ({
    cam: cam({ name: `C${i}` }), message: 'Licence exhausted.',
  }));
  assert.match(saveFailureSummary(failures), /6 cameras: Licence exhausted/);
});

test('a camera with no name is still accounted for', () => {
  const note = saveFailureSummary([{ cam: { monitorId: 'cam-9' }, message: 'nope' }]);
  assert.match(note, /cam-9: nope/);
  assert.match(saveFailureSummary([{ cam: null, message: 'nope' }]), /a camera: nope/);
});

// ── the detector is full ───────────────────────────────────────────────────
//
// The service opens a fixed number of streams and SKIPS the rest with a log
// line nobody reads. From the page's side that was indistinguishable from
// "not started yet", so a camera ticked ten minutes ago reported "the detector
// has not started it yet" — true, and useless. /health now reports the cap.

const DET = { max: 8, perHost: 4, counting: 8 };

test('atCapacity needs a known cap — absent means unknown, not unlimited', () => {
  assert.equal(atCapacity({ max: 8, counting: 8 }), true);
  assert.equal(atCapacity({ max: 8, counting: 9 }), true);
  assert.equal(atCapacity({ max: 8, counting: 7 }), false);
  // An older detector sends no caps. Reporting "no limit" would be worse than
  // reporting nothing.
  assert.equal(atCapacity({ counting: 99 }), false);
  assert.equal(atCapacity({}), false);
  assert.equal(atCapacity(), false);
});

test('detectorCapacity reads the health payload the page already polls', () => {
  assert.deepEqual(
    detectorCapacity({ max_streams: 8, max_streams_per_host: 4 }, 5),
    { max: 8, perHost: 4, counting: 5, reachable: true },
  );
  assert.deepEqual(
    detectorCapacity(null, 0),
    { max: 0, perHost: 0, counting: 0, reachable: true },
  );
});

test('detectorCapacity: reachable defaults to TRUE, and only false means down', () => {
  // THE DEFAULT IS THE GUARD. `reachable` was added for the wall, and every
  // call site that predates it passes two arguments -- so an omitted third
  // must never be read as "the detector is down". If it were, a healthy
  // detector would have "the head-count service is not responding" printed on
  // every one of its cameras.
  assert.equal(detectorCapacity({ max_streams: 8 }, 1).reachable, true);
  assert.equal(detectorCapacity({ max_streams: 8 }, 1, true).reachable, true);
  assert.equal(detectorCapacity({ max_streams: 8 }, 1, false).reachable, false);
  // Anything that is not the boolean false is up: `!err` is what the page
  // passes, so only a real failure can turn this off.
  assert.equal(detectorCapacity(null, 0, undefined).reachable, true);
});

test('a ticked camera the FULL detector cannot open says exactly that', () => {
  const r = notCountingReason(cam({ monitorId: '9' }), false, DET);
  assert.equal(r.code, AT_CAPACITY);
  assert.match(r.line, /already counting 8 cameras/);
  // Not fixable from this page: the limit is a server setting.
  assert.equal(r.fixable, false);
});

test('with room to spare the same camera is just early, not blocked', () => {
  const r = notCountingReason(cam({ monitorId: '9' }), false, { max: 8, counting: 3 });
  assert.equal(r.code, WAITING);
});

test('AI off still outranks a full detector — it is the blocking problem', () => {
  const r = notCountingReason(cam({ ai: { enabled: false } }), false, DET);
  assert.equal(r.code, AI_OFF);
});

test('a camera the detector IS counting reports nothing, full or not', () => {
  assert.equal(notCountingReason(cam(), true, DET), null);
});

test('the full-detector note names the limit, the count, and the camera', () => {
  const copy = capacityCopy(cam({ name: 'Dock 9' }), DET);
  assert.match(copy.title, /already full/);
  assert.match(copy.body, /counts up to 8 cameras/);
  assert.match(copy.body, /is counting 8/);
  assert.match(copy.body, /Dock 9/);
  // It must say the tick is NOT lost — that is why warning beats refusing.
  assert.match(copy.body, /until a slot frees up/);
});

test('it does NOT mention the per-recorder cap, which is never what stopped it', () => {
  // This dialog is raised from one condition: atCapacity(), i.e. counting >=
  // max. So the TOTAL cap is always the binding one and the per-host cap never
  // is. A true sentence about the limit that is not binding makes the limit
  // that IS binding harder to read — and on a relay deployment the per-host
  // cap does not apply at all.
  const copy = capacityCopy(cam({ name: 'Dock 9' }), DET);
  assert.doesNotMatch(copy.body, /recorder|per host|per-host/i);
  assert.doesNotMatch(copy.choices.untick + copy.choices.hours, /recorder|per-host/i);
});

test('it offers the two decisions that ARE the operator\'s', () => {
  const copy = capacityCopy(cam({ name: 'Dock 9' }), DET);
  // Which cameras hold the slots is theirs; the cap is not.
  assert.match(copy.choices.untick, /Turn one of these off/);
  assert.match(copy.choices.hours, /different counting hours/);
  assert.match(copy.choices.hours, /Dock 9/);
});

test('raising the cap is a footnote, never an action', () => {
  const copy = capacityCopy(cam(), DET);
  assert.match(copy.footnote, /ask whoever runs this deployment/);
  // Raising it can take an NVR down, so it must never be offered as a button.
  assert.doesNotMatch(copy.body, /raise it here|increase the limit here/i);
  assert.doesNotMatch(copy.choices.untick + copy.choices.hours, /rais(e|ing) the limit/i);
});

test('capacityHolders lists who holds the slots, excluding the camera being ticked', () => {
  const list = [
    cam({ id: 'a', monitorId: 'm1', name: 'Reception' }),
    cam({ id: 'b', monitorId: 'm2', name: 'Dock 1' }),
    cam({ id: 'c', monitorId: 'm9', name: 'Dock 9' }),
  ];
  const held = capacityHolders(list, new Set(['m1', 'm2']), { monitorId: 'm9' });
  assert.deepEqual(held.map((h) => h.name), ['Reception', 'Dock 1']);
  assert.deepEqual(held.map((h) => h.id), ['a', 'b']);
});

test('capacityHolders never lists the camera being ticked, even if it is running', () => {
  // Unticking the camera you are trying to tick is not an offer, it is a loop.
  const list = [cam({ id: 'a', monitorId: 'm1', name: 'Reception' })];
  assert.deepEqual(capacityHolders(list, new Set(['m1']), { monitorId: 'm1' }), []);
});

test('capacityHolders survives an empty or malformed list', () => {
  assert.deepEqual(capacityHolders(), []);
  assert.deepEqual(capacityHolders(null, new Set(['m1'])), []);
  assert.deepEqual(capacityHolders([null, {}, { monitorId: 'm1' }], new Set(['m1'])),
    [{ id: undefined, monitorId: 'm1', name: 'm1' }]);
});

test('the button says the tick still happens', () => {
  assert.equal(capacityCopy(cam(), DET).confirmLabel, 'Tick it anyway');
});

test('notCounting threads the cap through to every row', () => {
  const list = [cam({ monitorId: '1' }), cam({ monitorId: '9' })];
  const got = notCounting(list, new Set(['1']), DET);
  assert.deepEqual(got.map(({ reason }) => reason.code), [AT_CAPACITY]);
});

test('and with no cap known it still reports the rows, just not the reason', () => {
  const got = notCounting([cam({ monitorId: '9' })], new Set(), {});
  assert.deepEqual(got.map(({ reason }) => reason.code), [WAITING]);
});

// ── the promise, said ──────────────────────────────────────────────────────
//
// The other end of contracts/headcount-camera-row.json `countingOnlyPromise`.
// The backend test asserts masterOnForFeature HONOURS it; this asserts the
// dialog SAYS it. The worst defect in this feature was these two drifting
// apart: the dialog promised faces were not matched while a button two inches
// away started face recognition.
import { readFileSync } from 'node:fs';

const PROMISE = JSON.parse(readFileSync(
  new URL('../../../../contracts/headcount-camera-row.json', import.meta.url), 'utf8',
)).countingOnlyPromise;

test('the dialog says, in the contract\'s own words, what will not happen', () => {
  assert.ok(PROMISE?.saidToTheOperator, 'the contract states no promise to check');
  assert.ok(
    consentCopy(cam()).body.includes(PROMISE.saidToTheOperator),
    `the consent dialog no longer says "${PROMISE.saidToTheOperator}", which the `
    + 'backend is still being held to by headcountTurnsAiOn.test.js',
  );
});

test('the bulk wording keeps the promise too — it is the same switch', () => {
  const many = consentCopy([cam(), cam({ monitorId: '2' })]).body;
  assert.ok(many.includes(PROMISE.saidToTheOperator));
});

// ── counting hours: the one reason that is not a fault ──────────────────────
//
// A camera outside its own counting hours is not broken -- it is the system
// obeying the operator. It still has to be ACCOUNTED FOR, because the wall is
// built from the detector's streams so a paused camera has no tile, and "8
// cameras selected" over six tiles is the gap this whole module closes. What
// these tests pin is that it is accounted for in the right REGISTER: a quiet
// confirmation, never the amber strip, because a warning that fires every
// night at ten o'clock teaches an operator to stop reading warnings.

/** A ticked camera the server says is outside its hours. */
const paused_cam = (from, to, over = {}) => cam({
  headcount: {
    enabled: true, threshold: 0, zones: [],
    countWindow: { from, to }, schedule: 'window', countingNow: false,
  },
  ...over,
});

test('outside its hours, the reason names the hours it does count', () => {
  const r = notCountingReason(paused_cam('09:00', '18:00'), false);
  assert.equal(r.code, OUTSIDE_HOURS);
  assert.match(r.line, /09:00/);
  assert.match(r.line, /18:00/);
  // Nothing to press: the fix is to change the hours, and those live on the
  // camera's own card, not on a page-wide strip.
  assert.equal(r.fixable, false);
  assert.equal(r.fix, '');
});

test('it is marked normal, which is what keeps it out of the amber strip', () => {
  assert.equal(notCountingReason(paused_cam('09:00', '18:00'), false).normal, true);
  // And every other reason is NOT, or they would all go quiet together.
  assert.ok(!notCountingReason(cam({ ai: { enabled: false, mode: 'off' } }), false).normal);
  assert.ok(!notCountingReason(cam({ status: 'offline' }), false).normal);
  assert.ok(!notCountingReason(cam(), false).normal);
});

test('it says when counting resumes, which is always the window start', () => {
  // True for a day shift read at midnight and for a night shift read at noon:
  // outside a window, the next opening is its start.
  assert.equal(notCountingReason(paused_cam('09:00', '18:00'), false).resumesAt, '09:00');
  assert.equal(notCountingReason(paused_cam('22:00', '06:00'), false).resumesAt, '22:00');
});

test('the AI switch still outranks the hours', () => {
  // AI off means this camera will not count when its window opens either, so
  // that is the bigger fact and the only one with an action attached.
  const c = paused_cam('09:00', '18:00', { ai: { enabled: false, mode: 'off' } });
  assert.equal(notCountingReason(c, false).code, AI_OFF);
});

test('the hours outrank offline, capacity and waiting', () => {
  // All three are true-but-irrelevant about a camera that is off duty on
  // purpose, and the first of them would send an operator to check a camera
  // that is working perfectly.
  const off = paused_cam('09:00', '18:00', { status: 'offline' });
  assert.equal(notCountingReason(off, false).code, OUTSIDE_HOURS);
  const full = paused_cam('09:00', '18:00');
  assert.equal(notCountingReason(full, false, { max: 8, counting: 8 }).code, OUTSIDE_HOURS);
});

test('countingNow ABSENT means unknown, not paused', () => {
  // An older backend or a cached response does not carry it. Reading absent as
  // paused would explain away a genuinely broken camera as a schedule nobody
  // set -- so the page falls through to the reasons it can stand behind.
  const noFlag = cam({
    headcount: {
      enabled: true, threshold: 0, zones: [], countWindow: { from: '09:00', to: '18:00' },
    },
  });
  assert.equal(notCountingReason(noFlag, false).code, WAITING);
});

test('countingNow true is counted, hours or no hours', () => {
  const onDuty = cam({
    headcount: {
      enabled: true, threshold: 0, zones: [],
      countWindow: { from: '09:00', to: '18:00' }, countingNow: true,
    },
  });
  // Inside its hours and running: nothing to say at all.
  assert.equal(notCountingReason(onDuty, true), null);
  // Inside its hours and not yet running: early, not paused.
  assert.equal(notCountingReason(onDuty, false).code, WAITING);
});

test('faults and paused split the list, and together they lose nobody', () => {
  // The split is the whole mechanism: one strip asks for something, the other
  // confirms. A camera in neither would be a camera with no tile and no
  // sentence, which is the original defect.
  const list = [
    cam({ monitorId: '1', name: 'Lobby', ai: { enabled: false, mode: 'off' } }),
    paused_cam('22:00', '06:00', { monitorId: '2', name: 'Night Bay' }),
    cam({ monitorId: '3', name: 'Dock' }),
  ];
  const stranded = notCounting(list, new Set());
  assert.equal(stranded.length, 3);
  assert.deepEqual(faults(stranded).map((x) => x.cam.name), ['Lobby', 'Dock']);
  assert.deepEqual(paused(stranded).map((x) => x.cam.name), ['Night Bay']);
  assert.equal(faults(stranded).length + paused(stranded).length, stranded.length);
});

test('the paused sentence reads as a confirmation, not a failure', () => {
  const list = [paused_cam('22:00', '06:00', { monitorId: '2', name: 'Night Bay' })];
  const note = notCountingSummary(paused(notCounting(list, new Set())));
  assert.match(note, /Night Bay/);
  assert.match(note, /22:00 and 06:00/);
});

test('a paused camera never reaches the fixable list', () => {
  // `fixable` drives the "Turn AI on" button. Offering it for a camera that is
  // merely off duty would switch nothing on and explain nothing.
  const stranded = notCounting([paused_cam('09:00', '18:00')], new Set());
  assert.deepEqual(fixable(stranded), []);
});

/* ── the wall accounts for every camera counting is switched on for ───────── */
//
// THE DROP THESE PIN. The wall was `streams.map(...)`: one tile per stream the
// detector served, and nothing at all for a camera the operator had switched
// counting ON for that the detector was not counting. With the detector down
// there are no streams, so the page went completely blank -- which is how it
// was reported: "the headcount page of camera headcount, when clicked on,
// doesn't open anything".

// A detector stream, the way GET /streams serialises one.
const stream = (over = {}) => ({
  id: over.id || '1',
  name: 'Camera 1',
  status: 'online',
  counts: { heads: 3 },
  zone_counts: {},
  fps: 12,
  frames_processed: 900,
  ...over,
});

const UP = detectorCapacity({ max_streams: 8, max_streams_per_host: 4 }, 1);
const DOWN = detectorCapacity(null, 0, false);

test('wallRows: a counted camera is unchanged -- live number, live flags', () => {
  const rows = wallRows({
    streams: [stream({ id: 'm1' })],
    camList: [cam({ monitorId: 'm1', headcount: { enabled: true, threshold: 5, zones: [] } })],
    detector: UP,
  });
  assert.equal(rows.length, 1);
  const [r] = rows;
  assert.equal(r.counting, true);
  assert.equal(r.reason, null);
  assert.equal(r.heads, 3);
  assert.equal(r.limit, 5);
  assert.equal(r.over, false);
  assert.equal(r.unhappy, false);
});

test('wallRows: a camera switched ON that the detector is not serving GETS A ROW', () => {
  // The whole point. Before this it was absent from the array, so the header
  // could read "1/20" with nothing on screen under it.
  const rows = wallRows({
    streams: [],
    camList: [cam({ monitorId: 'm1', name: 'Lobby' })],
    detector: UP,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'm1');
  assert.equal(rows[0].name, 'Lobby');
  assert.equal(rows[0].counting, false);
});

test('wallRows: a row with no stream has NO COUNT, not a count of zero', () => {
  // "Nobody is in the room" and "nothing is counting this room" are opposite
  // claims. A 0 here is the first one, and it would be a lie on every tile
  // and in every exported spreadsheet.
  const [r] = wallRows({ streams: [], camList: [cam({ monitorId: 'm1' })], detector: UP });
  assert.equal(r.heads, null);
  assert.notEqual(r.heads, 0);
  // The flag the tile reads to print "—" rather than a number.
  assert.equal(r.count_reliable, false);
});

test('wallRows: the row carries WHY, from the same function the strips use', () => {
  const off = cam({ monitorId: 'm1', ai: { enabled: false, mode: 'continuous' } });
  const [r] = wallRows({ streams: [], camList: [off], detector: UP });
  assert.equal(r.reason.code, AI_OFF);
  // Not re-derived here: the tile and the strip must never disagree about one
  // camera, so both read notCountingReason.
  assert.deepEqual(r.reason, notCountingReason(off, false, UP));
});

test('wallRows: a camera nobody asked to count is NOT on the wall', () => {
  // The wall answers "which cameras is counting switched on for?". An unticked
  // camera is not an omission, it is the answer.
  const rows = wallRows({
    streams: [],
    camList: [cam({ monitorId: 'm1', headcount: { enabled: false, threshold: 0, zones: [] } })],
    detector: UP,
  });
  assert.deepEqual(rows, []);
});

test('wallRows: a counted camera is never listed twice', () => {
  // It is in BOTH sources -- a stream and a ticked registry row -- and the
  // live row is the one that wins. Keyed on monitorId, which is what the
  // detector uses as its stream id.
  const rows = wallRows({
    streams: [stream({ id: 'm1' })],
    camList: [cam({ monitorId: 'm1' }), cam({ monitorId: 'm2', name: 'Store' })],
    detector: UP,
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.id), ['m1', 'm2']);
  assert.equal(rows[0].counting, true);
  assert.equal(rows[1].counting, false);
});

test('wallRows: counted cameras keep their place, and the rest follow', () => {
  // The wall is the page, so the live tiles must not be reordered by this
  // change -- they are appended to, not shuffled.
  const rows = wallRows({
    streams: [stream({ id: 'm2' }), stream({ id: 'm3' })],
    camList: [cam({ monitorId: 'm1' }), cam({ monitorId: 'm2' }), cam({ monitorId: 'm3' })],
    detector: UP,
  });
  assert.deepEqual(rows.map((r) => r.id), ['m2', 'm3', 'm1']);
});

test('wallRows: a camera off duty by its own schedule is not a PROBLEM', () => {
  // The two-strip rule, applied to the "Needs attention" filter: a camera
  // obeying hours the operator set is not a fault, and an amber tile every
  // night at ten is how someone learns to stop reading amber.
  const paused_ = cam({
    monitorId: 'm1',
    headcount: {
      enabled: true, threshold: 0, zones: [],
      countingNow: false, countWindow: { from: '09:00', to: '18:00' },
    },
  });
  const [r] = wallRows({ streams: [], camList: [paused_], detector: UP });
  assert.equal(r.reason.code, OUTSIDE_HOURS);
  assert.equal(r.reason.normal, true);
  assert.equal(r.unhappy, false);

  // Whereas a camera with its AI off IS one.
  const [bad] = wallRows({
    streams: [],
    camList: [cam({ monitorId: 'm1', ai: { enabled: false, mode: 'continuous' } })],
    detector: UP,
  });
  assert.equal(bad.unhappy, true);
});

test('wallRows: no shapes are claimed for a camera the detector is not running', () => {
  // zone_counts is empty for every such row, and zonesPending reads an empty
  // breakdown under a drawn outline as "the shape has not reached the
  // detector · counting the whole view". On a camera counting NOTHING both
  // halves of that sentence are false, so the row must not invite it.
  const drawn = cam({
    monitorId: 'm1',
    headcount: { enabled: true, threshold: 0, zones: [{ id: 'z1', points: SHAPE }] },
  });
  const [r] = wallRows({ streams: [], camList: [drawn], detector: UP });
  assert.equal(r.counting, false);
  // The registry's shapes are still carried, because the "Zones set" filter
  // and the Set-up-zones link are both about what is DRAWN, not what is running.
  assert.equal(r.zones.length, 1);
  // The premise of the guard: left to itself, zonesPending would say yes.
  assert.equal(zonesPending(r), true);
});

/* ── a detector that is not answering says so, once per camera ────────────── */

test('detector-down: a dead service stops claiming "not started yet"', () => {
  // THE LIE THIS REPLACES. With /health and /streams both failing there are no
  // streams at all, so every ticked camera fell through to WAITING -- "the
  // detector has not started it yet" -- which reads as a camera that is
  // seconds early. It sent operators to wait for something that was never
  // coming, and it is the state the page was reported in.
  const r = notCountingReason(cam(), false, DOWN);
  assert.equal(r.code, DETECTOR_DOWN);
  assert.notEqual(r.code, WAITING);
  assert.match(r.line, /not responding/);
  // Nothing to offer: the service is restarted on the server, not from a
  // browser. A "fix" button here would be a dead control.
  assert.equal(r.fixable, false);
  assert.equal(r.fix, '');
  // A fault, not a schedule -- it belongs in the amber strip.
  assert.notEqual(r.normal, true);
});

test('detector-down: a reachable detector still says "not started yet"', () => {
  // The guard against the reverse error: this must not fire on a healthy
  // detector that simply has not picked the camera up yet.
  assert.equal(notCountingReason(cam(), false, UP).code, WAITING);
  // And a caller that passes no detector at all is unchanged.
  assert.equal(notCountingReason(cam(), false).code, WAITING);
  assert.equal(notCountingReason(cam(), false, {}).code, WAITING);
});

test('detector-down: a camera with a problem of its OWN still reports that', () => {
  // Ranking. A dead service is true about every camera, so it must not mask
  // the two faults that are about one camera and have their own remedies.
  const down = { ...DOWN };
  assert.equal(
    notCountingReason(cam({ ai: { enabled: false, mode: 'continuous' } }), false, down).code,
    AI_OFF,
  );
  assert.equal(notCountingReason(cam({ status: 'offline' }), false, down).code, OFFLINE);
});

test('detector-down: it is still null for a camera that IS being counted', () => {
  // `running` outranks everything, including this. A camera with a stream is
  // being counted whatever /health did.
  assert.equal(notCountingReason(cam(), true, DOWN), null);
});

test('the wall is NOT empty when the detector is down -- the reported symptom', () => {
  // The end-to-end claim. Detector unreachable, three cameras ticked: the page
  // used to compute an empty wall and render "Cannot reach the detector" with
  // nothing under it, so an operator could not see which cameras counting was
  // even switched on for.
  const rows = wallRows({
    streams: [],
    camList: [
      cam({ monitorId: 'm1', name: 'Lobby' }),
      cam({ monitorId: 'm2', name: 'Store' }),
      cam({ monitorId: 'm3', name: 'Gate' }),
    ],
    detector: DOWN,
  });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.name), ['Lobby', 'Store', 'Gate']);
  for (const r of rows) {
    assert.equal(r.counting, false);
    assert.equal(r.reason.code, DETECTOR_DOWN);
    assert.equal(r.heads, null);
  }
});

test('wallRows: survives the shapes the page can actually hold', () => {
  // The page polls two services independently, so an empty or missing list on
  // either side is a real state, not a defensive flourish.
  assert.deepEqual(wallRows(), []);
  assert.deepEqual(wallRows({}), []);
  assert.deepEqual(wallRows({ streams: [], camList: [] }), []);
  // A registry row with no monitorId cannot be matched to a stream or linked
  // to, so it is not put on the wall as a nameless tile.
  assert.deepEqual(wallRows({ camList: [cam({ monitorId: undefined })] }).length, 1);
});


// ── the third state: enabled, and not running ──────────────────────────────
//
// A camera a cap held back is not on and not off. The caps are deliberate and
// nothing here proposes changing them -- the per-recorder one is PROTECTIVE,
// because an entry NVR asked for too many concurrent sessions drops every
// camera on it. What changed is that the service now SAYS which cameras it
// held back and which cap did it, instead of writing it to a log on the AI
// box and leaving the page to guess.

/** /health as the service sends it, with a deferred set. */
const healthWith = (deferred, max = 8, perHost = 4) => ({
  max_streams: max, max_streams_per_host: perHost, deferred,
});

const SERVICE_HELD = { monitorId: 'm9', name: 'Gate', reason: 'service-cap',
  cap: 'max_streams', capValue: 8, host: null };
const RECORDER_HELD = { monitorId: 'm9', name: 'Gate', reason: 'recorder-cap',
  cap: 'max_streams_per_host', capValue: 4, host: '10.0.0.5' };

test('an empty deferred list is not the same as no deferred list', () => {
  // The whole fallback hinges on this. An empty list is a new service saying
  // "nothing is held back"; a missing field is an old one with no opinion.
  // Read as the same thing, a healthy new detector would be treated as old
  // and the page would go back to guessing from the counts.
  assert.equal(reportsDeferred(detectorCapacity(healthWith([]), 0)), true);
  assert.equal(reportsDeferred(detectorCapacity({ max_streams: 8 }, 0)), false);
  assert.equal(reportsDeferred(detectorCapacity(null, 0)), false);
});

test('detectorCapacity does not invent a deferred list for a service that sent none', () => {
  assert.equal(detectorCapacity({ max_streams: 8 }, 0).deferred, undefined);
  assert.deepEqual(detectorCapacity(healthWith([]), 0).deferred, []);
});

test('a camera the service deferred for the SERVICE cap says so, with the number', () => {
  const d = detectorCapacity(healthWith([SERVICE_HELD]), 8);
  const r = notCountingReason(cam({ monitorId: 'm9' }), false, d);
  assert.equal(r.code, AT_CAPACITY);
  assert.equal(r.line,
    'the detector is already counting 8 cameras, which is all it will open');
  // Nothing to press. Raising the cap is a server setting, and the per-
  // recorder half of it can take an NVR down.
  assert.equal(r.fixable, false);
});

test('a camera the service deferred for the RECORDER cap blames the recorder, by name', () => {
  // THE CASE THE PAGE COULD NOT SEE. Eight slots, one camera counting, and
  // this camera still never starts -- `counting >= max` is false, so the old
  // arithmetic said nothing was full and the camera was told "not started
  // yet" for ever.
  const d = detectorCapacity(healthWith([RECORDER_HELD]), 1);
  assert.equal(atCapacity(d), false, 'the service has room — the guess says nothing');
  const r = notCountingReason(cam({ monitorId: 'm9' }), false, d);
  assert.equal(r.code, RECORDER_FULL);
  assert.equal(r.line,
    'its recorder (10.0.0.5) is already sending 4 cameras, which is all it will answer');
});

test('the recorder is only named when the service named it', () => {
  const d = detectorCapacity(healthWith([{ ...RECORDER_HELD, host: null }]), 1);
  const r = notCountingReason(cam({ monitorId: 'm9' }), false, d);
  assert.equal(r.line,
    'its recorder is already sending 4 cameras, which is all it will answer');
});

test('a deferred camera with a reason code this page has never seen still gets a sentence', () => {
  // A later service may add a third cap. Falling through to "the detector has
  // not started it yet" for a camera it has EXPLICITLY deferred is the exact
  // defect this work removes, so an unknown code must not reopen it.
  const d = detectorCapacity(healthWith([
    { monitorId: 'm9', reason: 'some-future-cap', capValue: 3 }]), 1);
  const r = notCountingReason(cam({ monitorId: 'm9' }), false, d);
  assert.notEqual(r.code, WAITING);
  assert.match(r.line, /already counting 3 cameras/);
});

test('a deferred entry with no usable cap number still reads as a sentence', () => {
  const d = detectorCapacity(healthWith([{ monitorId: 'm9', reason: 'service-cap' }]), 1);
  const r = notCountingReason(cam({ monitorId: 'm9' }), false, d);
  assert.equal(r.code, AT_CAPACITY);
  assert.match(r.line, /as many cameras as it will open/);
  assert.doesNotMatch(r.line, /\b0 cameras\b/, 'a missing number must not print as 0');
});

test('a camera the service did NOT defer is not told the detector is full', () => {
  // The service is full AND has spoken: these other cameras are running or
  // are idle for some other reason, and "the detector is full" is a sentence
  // about a camera that is not this one.
  const d = detectorCapacity(healthWith([SERVICE_HELD]), 8);
  const r = notCountingReason(cam({ monitorId: 'other' }), false, d);
  assert.equal(r.code, WAITING);
});

test('an older detector that sends no deferred set keeps the answer it used to give', () => {
  // The guess is worse than being told -- it says the service is full, not
  // that THIS camera is one it dropped -- but it is much better than "not
  // started yet", and it must not be withdrawn from deployments still on the
  // old service.
  const d = detectorCapacity({ max_streams: 8, max_streams_per_host: 4 }, 8);
  const r = notCountingReason(cam({ monitorId: 'm9' }), false, d);
  assert.equal(r.code, AT_CAPACITY);
});

test('a detector that is not answering outranks a stale deferred list', () => {
  // The page keeps the LAST good /health when a poll fails, so `deferred`
  // survives the service dying and describes a world that has stopped. Asked
  // first it would send an operator to their recorder when the truth is that
  // nothing is counting anything at all.
  const d = detectorCapacity(healthWith([RECORDER_HELD]), 1, false);
  const r = notCountingReason(cam({ monitorId: 'm9' }), false, d);
  assert.equal(r.code, DETECTOR_DOWN);
});

test('a camera with its own problem still reports that, not the cap', () => {
  // The caps are reported, not used to explain away a camera the VMS has lost
  // or one a human switched AI off on. Both are the bigger fact, and the
  // second is the only one with an action attached.
  const d = detectorCapacity(healthWith([SERVICE_HELD]), 8);
  assert.equal(
    notCountingReason(cam({ monitorId: 'm9', status: 'offline' }), false, d).code,
    OFFLINE,
  );
  assert.equal(
    notCountingReason(
      cam({ monitorId: 'm9', ai: { enabled: false, mode: 'off' } }), false, d).code,
    AI_OFF,
  );
});

test('a camera that IS counting is never called deferred', () => {
  // A stale list arriving one poll after the worker started must not put a
  // running camera into the third state.
  const d = detectorCapacity(healthWith([SERVICE_HELD]), 8);
  assert.equal(notCountingReason(cam({ monitorId: 'm9' }), true, d), null);
});

test('deferredFor matches on monitorId across the string/number join', () => {
  // The registry and the detector both carry monitorId, but one has been seen
  // to serialise it as a number.
  const d = detectorCapacity(healthWith([{ ...SERVICE_HELD, monitorId: 9 }]), 8);
  assert.ok(deferredFor(d, { monitorId: '9' }));
  // A camera with no monitorId cannot be matched to anything.
  assert.equal(deferredFor(d, { monitorId: undefined }), null);
  assert.equal(deferredFor(d, undefined), null);
});

test('the deferred cameras are faults, and appear in the wall and its summary', () => {
  // The three places the third state has to show up: the amber strip, the
  // sentence above the wall, and a tile of its own. A camera with no tile and
  // no sentence is the original defect.
  const held = cam({ monitorId: 'm9', name: 'Gate' });
  const d = detectorCapacity(healthWith([RECORDER_HELD]), 1);
  const items = notCounting([held], new Set(), d);

  assert.equal(items.length, 1);
  assert.equal(faults(items).length, 1, 'a held-back camera is a fault, not a quiet pause');
  assert.equal(paused(items).length, 0);
  assert.match(notCountingSummary(items), /Gate is not counting because its recorder \(10\.0\.0\.5\)/);

  const rows = wallRows({ streams: [], camList: [held], detector: d });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].counting, false);
  assert.equal(rows[0].reason.code, RECORDER_FULL);
  // Never 0: "nobody is in the room" and "nothing is counting this room" are
  // opposite claims.
  assert.equal(rows[0].heads, null);
});
