/**
 * Tests for the AI setup drawer's decision about its head-count call.
 *
 * Runs on Node's built-in test runner (`npm test`). What is checked: the
 * combination that can only be refused is caught before any call is made, the
 * common case (one submit turns AI on AND ticks counting) still makes both
 * calls, un-ticking is never refused whatever the master is doing, and a
 * submit that does not touch counting is left alone.
 *
 * The decision is tested through `planHeadcountChange` rather than through the
 * drawer, because that function IS the decision -- the drawer does nothing
 * with it but set a sentence or make a call.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync } from 'node:fs';

import {
  HEADCOUNT_NEEDS_AI, IN_AREAS_LABEL, IN_AREAS_NOTE, WHOLE_VIEW_LABEL, WHOLE_VIEW_NOTE,
  aiOffWarningCopy, aiOnAfterSave, countingAreasLink, countingScope, countingStopsOnAiOff,
  planHeadcountChange,
} from './ai-setup-headcount.js';

/** One row as GET /ai/cameras serialises it (serializeAiCamera, backend). */
const row = ({ ai, headcount, ...over } = {}) => ({
  id: 'cam-db-uuid',
  monitorId: 'MON7',
  name: 'Front entrance',
  ...over,
  ai: { enabled: false, mode: 'off', faceRecognition: true, ...ai },
  headcount: { enabled: false, threshold: 0, zones: [], ...headcount },
});

/** What the drawer's Save button builds: AI on, continuous. */
const enablePayload = (over = {}) => ({ enabled: true, mode: 'continuous', fps: 4, ...over });
/** What its "Turn AI off" button builds. */
const disablePayload = (over = {}) => ({ enabled: false, mode: 'off', fps: 4, ...over });

test('AI left off while counting is ticked is refused, with nothing sent', () => {
  const plan = planHeadcountChange({
    camera: row(), payload: disablePayload(), headcountEnabled: true,
  });
  assert.equal(plan.send, false);
  assert.equal(plan.refuse, HEADCOUNT_NEEDS_AI);
});

test('the refusal says what to do, and names both ways out', () => {
  // The operator is standing in front of the two controls that disagree, so
  // the sentence has to point at them rather than at a failed request.
  assert.match(HEADCOUNT_NEEDS_AI, /needs this camera's AI on/);
  assert.match(HEADCOUNT_NEEDS_AI, /Switch AI on above/);
  assert.match(HEADCOUNT_NEEDS_AI, /untick counting/);
  // And it is not the old after-the-fact report, which described a request
  // that never had a chance of succeeding.
  assert.doesNotMatch(HEADCOUNT_NEEDS_AI, /could not be changed/);
});

test('the consent flag is never part of the answer', () => {
  // `enableAi: true` is the backend's consent token for switching a camera's
  // master AI on. This drawer must not hold it: the form itself is where an
  // operator turns the master on, and a flag sent behind that is the same
  // decision taken quietly. An absent key is the assertion -- see
  // aiLifecycle.service.js AI_CONSENT_REQUIRED.
  for (const headcountEnabled of [true, false]) {
    for (const payload of [enablePayload(), disablePayload()]) {
      const plan = planHeadcountChange({ camera: row(), payload, headcountEnabled });
      assert.equal('enableAi' in plan, false);
    }
  }
});

test('one submit that turns AI on and ticks counting still saves both', () => {
  // The common case, and the reason the refusal is read off the PAYLOAD and
  // not off the camera row: the row still says AI is off, and the save that is
  // about to go out is what turns it on.
  const plan = planHeadcountChange({
    camera: row(), payload: enablePayload(), headcountEnabled: true,
  });
  assert.equal(plan.send, true);
  assert.equal(plan.enabled, true);
  assert.equal(plan.refuse, null);
});

test('a camera already running AI ticks counting as before', () => {
  const plan = planHeadcountChange({
    camera: row({ ai: { enabled: true, mode: 'continuous' } }),
    payload: enablePayload(),
    headcountEnabled: true,
  });
  assert.equal(plan.send, true);
  assert.equal(plan.refuse, null);
});

test('un-ticking counting is never refused, even with AI off', () => {
  // The backend only asks about STARTING counting (`startAi = enabled &&
  // !isAiEnabled`). Refusing this would strand a camera ticked for counting
  // with its AI off and no way to untick it.
  const plan = planHeadcountChange({
    camera: row({ headcount: { enabled: true } }),
    payload: disablePayload(),
    headcountEnabled: false,
  });
  assert.equal(plan.send, true);
  assert.equal(plan.enabled, false);
  assert.equal(plan.refuse, null);
});

test('a tick that did not change makes no call and no complaint', () => {
  // Including the contradictory-looking case: counting is already on in the
  // database and this submit is not asking to change it, so there is nothing
  // to refuse and nothing to send.
  const unchangedOn = planHeadcountChange({
    camera: row({ headcount: { enabled: true } }),
    payload: disablePayload(),
    headcountEnabled: true,
  });
  assert.deepEqual(unchangedOn, { send: false, enabled: undefined, refuse: null });

  const unchangedOff = planHeadcountChange({
    camera: row(), payload: enablePayload(), headcountEnabled: false,
  });
  assert.deepEqual(unchangedOff, { send: false, enabled: undefined, refuse: null });
});

test('a submit that is not about counting is left entirely alone', () => {
  // "Turn AI off" passes no tick at all. It must not acquire a counting call,
  // and must not be refused for a question it never asked.
  const plan = planHeadcountChange({
    camera: row({ headcount: { enabled: true } }), payload: disablePayload(),
  });
  assert.deepEqual(plan, { send: false, enabled: undefined, refuse: null });
  assert.deepEqual(
    planHeadcountChange({ camera: row(), payload: enablePayload(), headcountEnabled: undefined }),
    { send: false, enabled: undefined, refuse: null },
  );
});

test('the master switch is read as the backend reads it: enabled AND not off', () => {
  // Mirrors isAiEnabled (aiLifecycle.service.js). `enabled: true` with
  // mode 'off' is not AI on, and reading only `enabled` would send the call
  // that cannot succeed.
  assert.equal(aiOnAfterSave(enablePayload(), row()), true);
  assert.equal(aiOnAfterSave(disablePayload(), row()), false);
  assert.equal(aiOnAfterSave({ enabled: true, mode: 'off' }, row()), false);
  // Truthy-but-not-true is not consent to anything: the lifecycle route reads
  // `patch.enabled === true`, so anything else saves the master OFF.
  assert.equal(aiOnAfterSave({ enabled: 1, mode: 'continuous' }, row()), false);
  assert.equal(aiOnAfterSave({ enabled: 'true', mode: 'continuous' }, row()), false);
  assert.equal(aiOnAfterSave(undefined, row()), false);
  assert.equal(aiOnAfterSave({}, undefined), false);
});

test('a payload with no mode resolves it the way the save will', () => {
  // The controller writes `mode: patch.mode || previousAi.mode ||
  // 'continuous'`. So a payload that omits `mode` leaves a camera stored as
  // 'off' still off -- and counting on it still cannot start.
  assert.equal(aiOnAfterSave({ enabled: true }, row({ ai: { mode: 'off' } })), false);
  assert.equal(aiOnAfterSave({ enabled: true }, row({ ai: { mode: 'continuous' } })), true);
  // No stored mode at all: the controller's own default applies.
  assert.equal(aiOnAfterSave({ enabled: true }, { ai: {} }), true);
  // And the refusal follows that reading rather than guessing.
  assert.equal(
    planHeadcountChange({
      camera: row({ ai: { mode: 'off' } }), payload: { enabled: true }, headcountEnabled: true,
    }).refuse,
    HEADCOUNT_NEEDS_AI,
  );
});

/* ── The switch is offered whether or not a shape exists ─────────────────── */

test('a camera with nothing drawn is offered the whole view, not a dead end', () => {
  // THE PREMISE. Counting with no area is a real configuration, not an
  // unfinished one: ai/head-count zones.py counts every track when no zone is
  // configured. So the row has to be able to say so.
  const scope = countingScope({ hasArea: false });
  assert.equal(scope.label, WHOLE_VIEW_LABEL);
  assert.equal(scope.note, WHOLE_VIEW_NOTE);
  // And it must say WHOLE VIEW, not "no area" alone -- the operator is being
  // told what will happen, not what is missing.
  assert.match(scope.note, /whole view/i);
  // The wording never claims an area that is not there.
  assert.doesNotMatch(scope.label, /inside|area/i);
});

test('a camera with areas drawn is offered those areas instead', () => {
  const scope = countingScope({ hasArea: true });
  assert.equal(scope.label, IN_AREAS_LABEL);
  assert.equal(scope.note, IN_AREAS_NOTE);
  assert.match(scope.label, /inside/i);
  // Not the whole view: counting a drawn camera over its whole picture is the
  // reading the operator did NOT ask for.
  assert.doesNotMatch(scope.note, /whole view/i);
});

test('a note is returned before the switch is touched, not after', () => {
  // The sentence answers "what would this do?", which is a question an
  // operator has BEFORE the click. It takes no `counting` argument at all, so
  // it cannot be made to appear only once counting has started.
  for (const hasArea of [true, false]) {
    assert.equal(typeof countingScope({ hasArea }).note, 'string');
    assert.ok(countingScope({ hasArea }).note.length > 0);
  }
  // And a missing argument is the un-drawn camera, not a crash: the drawer
  // reads `drawn[key]`, which is undefined for a feature with no entry.
  assert.deepEqual(countingScope(), countingScope({ hasArea: false }));
  assert.deepEqual(countingScope({}), countingScope({ hasArea: false }));
  assert.deepEqual(countingScope({ hasArea: undefined }), countingScope({ hasArea: false }));
});

test('the counting-areas link changes its verb, never its existence', () => {
  // Both states return a label, so the caller has nothing to render "instead"
  // of the link. A camera that already has areas is the one whose areas get
  // changed, so it keeps the way in.
  assert.equal(countingAreasLink(false), 'Draw detection areas');
  assert.equal(countingAreasLink(true), 'Edit detection areas');
  assert.ok(countingAreasLink(undefined));
  assert.notEqual(countingAreasLink(true), countingAreasLink(false));
});

/* ── The drawer renders both, in both states ─────────────────────────────── */

/**
 * Read from source, because the switch's PRESENCE is the defect being closed
 * and a pure function cannot assert it. The old row put the switch inside the
 * `drawn[f.key] ?` branch, so a camera with nothing drawn had no control; the
 * test that matters is that the head-count row is no longer inside that
 * branch at all.
 */
const drawerSource = () => readFileSync(new URL('./AiSetupDrawer.jsx', import.meta.url), 'utf8');

/**
 * Is the switch a plain sibling element, rather than the branch of a ternary?
 *
 * Structural rather than textual: everything between the end of the element
 * before it and the switch itself must be whitespace. A `{... ? (` wrapper
 * leaves its own characters there, so nesting the switch inside any
 * conditional fails this -- which is the defect being closed, and the test
 * below runs the check against the old row to prove it.
 */
function switchIsDirectChild(block) {
  const at = block.indexOf('<Switch');
  if (at === -1) return false;
  const prevClose = block.lastIndexOf('>', at);
  if (prevClose === -1) return false;
  return block.slice(prevClose + 1, at).trim() === '';
}

/** The head-count row's own block, up to the `}` that closes it. */
function headCountBlock(src) {
  const at = src.indexOf("if (f.key === 'head_count')");
  assert.notEqual(at, -1, 'the head-count row is handled on its own');
  const after = src.slice(at);
  return after.slice(0, after.indexOf('\n            }') + 1);
}

test('the head-count switch is rendered without asking whether a shape exists', () => {
  const block = headCountBlock(drawerSource());
  // The switch and the link are both in the row, unconditionally.
  assert.match(block, /<Switch/);
  assert.match(block, /<Link/);
  assert.match(block, /countingScope\(\{ hasArea: drawn\[f\.key\] \}\)/);
  assert.match(block, /countingAreasLink\(drawn\[f\.key\]\)/);
  // `drawn` may only decide WORDING and styling here, never presence.
  assert.equal(switchIsDirectChild(block), true);
  // The aria-label comes from the scope, so the switch cannot describe areas
  // a camera does not have.
  assert.match(block, /label=\{scope\.label\}/);
  // The note is shown on the row rather than hidden in a tooltip.
  assert.match(block, /note=\{scope\.note\}/);
});

test('the presence check would have failed against the row this replaced', () => {
  // Proves the guard above is not vacuous. This is the shape the row had: the
  // switch nested inside `drawn[f.key] ?`, so a camera with nothing drawn got
  // a link and no control. `switchIsDirectChild` has to reject it.
  const before = `
    <FeatureLine key={f.key} feature={f}>
      {drawn[f.key] ? (
        <span className="flex shrink-0 items-center gap-3">
          <Link to={featureSetupPath(f, camera)} className="x">Ready</Link>
          {f.key === 'head_count' ? (
            <Switch label="Count people inside this area" />
          ) : null}
        </span>
      ) : (
        <SetupLink camera={camera} feature={f} />
      )}
    </FeatureLine>
  `;
  assert.equal(switchIsDirectChild(before), false);
});

test('footfall and restricted zones are deliberately left without a switch', () => {
  // Not an omission. A gate line has no whole-view reading, and a restricted
  // zone IS its polygon -- /restricted-zones stores no record for "the whole
  // camera" -- so a switch here would save and arm nothing.
  const src = drawerSource();
  const block = headCountBlock(src);
  const rest = src.slice(src.indexOf(block) + block.length);
  const fallthrough = rest.slice(0, rest.indexOf('\n          })'));
  assert.doesNotMatch(fallthrough, /<Switch/);
  // They keep a link in BOTH states, which is the half of the change that
  // does apply to them.
  assert.match(fallthrough, /<Link/);
  assert.match(fallthrough, /<SetupLink/);
});

/* ── turning the master OFF while counting is on ────────────────────────────
 *
 * The asked direction. What is checked: the question is raised only for a
 * camera that is counting RIGHT NOW (a stored tick, not a draft one), an
 * absent or false tick is never asked about, and the sentence names both the
 * camera and what survives -- because the fear that turning AI off discards a
 * drawn counting area is the reason an operator would avoid the switch, and
 * the copy is the only thing that answers it.
 */

test('the question is asked only when a count is actually running', () => {
  assert.equal(countingStopsOnAiOff(row({ headcount: { enabled: true } })), true);
  assert.equal(countingStopsOnAiOff(row({ headcount: { enabled: false } })), false);
  // A camera nobody asked to count switches off with no question: a dialog
  // that always appears is a dialog nobody reads.
  assert.equal(countingStopsOnAiOff(row()), false);
  assert.equal(countingStopsOnAiOff(undefined), false);
});

test('a tick that is merely truthy is not a running count', () => {
  // Strictly `=== true`, matching `wanted` in modules/headcount/counting-status.
  // A row that arrives with enabled: 1 or 'yes' is a row whose shape changed,
  // and guessing its meaning is how two pages come to disagree.
  assert.equal(countingStopsOnAiOff(row({ headcount: { enabled: 1 } })), false);
  assert.equal(countingStopsOnAiOff(row({ headcount: { enabled: 'true' } })), false);
});

test('the dialog names the camera, what stops, and what is kept', () => {
  const copy = aiOffWarningCopy(row({ name: 'Gate 2', headcount: { enabled: true } }));
  assert.match(copy.body, /Gate 2/);
  // Not only counting stops -- saying so is what stops this reading as a
  // head-count-only switch.
  assert.match(copy.body, /every other AI feature/);
  // The reversibility promise. Without it the operator has to guess whether
  // the area they drew survives, and the safe guess is "don't touch it".
  assert.match(copy.body, /detection area stays drawn/);
  assert.match(copy.body, /as soon as you switch AI back on/);
  // "Cancel" would not say what leaving means.
  assert.equal(copy.cancelLabel, 'Keep AI on');
  assert.match(copy.confirmLabel, /stop counting/);
});

test('a camera with no name still gets a sentence that reads', () => {
  assert.match(aiOffWarningCopy({ monitorId: 'cam-9' }).body, /^cam-9 is counting/);
  assert.match(aiOffWarningCopy(undefined).body, /^This camera is counting/);
});

test('the drawer asks before it disables, and only then', () => {
  // The decision belongs to ai-setup-headcount.js, but the GUARD has to be in
  // the click handler or the question never gets asked. Read as source: a
  // render test would pass with the dialog wired to nothing.
  const src = readFileSync(new URL('./AiSetupDrawer.jsx', import.meta.url), 'utf8');
  assert.match(src, /if \(countingStopsOnAiOff\(camera\)\) \{/);
  assert.match(src, /setAskingAiOff\(true\);/);
  // And the confirm path must actually send the disable call.
  assert.match(src, /await submit\(buildDisablePayload\(camera\)\);/);
});
