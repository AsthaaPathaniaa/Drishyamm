/**
 * The one decision the AI setup drawer has to make about its SECOND call.
 *
 * Saving a camera's AI settings and switching head counting on are two routes
 * (PATCH .../lifecycle writes settings.ai; PUT .../headcount writes
 * settings.headcount), so the drawer saves twice. The second call is the one
 * that can contradict the first.
 *
 * Counting is gated on the camera's master AI switch, and the backend REFUSES
 * to switch that master on for a tick: 409 AI_CONSENT_REQUIRED, because "I
 * ticked counting" is not the same sentence as "yes, run AI on this camera"
 * (see aiLifecycle.service.js, which is the authority). The retry's consent is
 * `enableAi: true` -- and this drawer must never send it. This form is where an
 * operator turns the master on themselves; a flag behind their back would be
 * the same decision taken quietly.
 *
 * Which leaves one combination that can ONLY fail: a submit that leaves AI off
 * while asking for counting to start. It used to be sent anyway and reported
 * afterwards as "the AI settings were saved, but head counting could not be
 * changed" -- a true sentence about a request that never had a chance. The
 * drawer already knows what it is about to save, so it answers the question
 * before the network does.
 *
 * Pure, with no imports, so it runs under `node --test`.
 */

/**
 * Said in the drawer, beside the two controls that disagree, because both of
 * them are the fix: there is nothing to reopen and nothing to retry.
 */
export const HEADCOUNT_NEEDS_AI = "Head counting needs this camera's AI on. "
  + 'Switch AI on above, or untick counting.';

/**
 * Will the camera's master AI switch be ON once this payload is saved?
 *
 * Mirrors the backend's `isAiEnabled` (enabled AND mode !== 'off') read
 * against the row the lifecycle route is about to write, NOT the row the
 * drawer was opened on: the whole point is that a submit turning AI on makes
 * the counting call legitimate, and asking the stale row would refuse it.
 *
 * `mode` is resolved the way the controller resolves it -- `patch.mode ||
 * previousAi.mode || 'continuous'` -- so a payload that omits `mode` on a
 * camera whose stored mode is 'off' is read as still off, which is what the
 * save would actually leave behind.
 */
export function aiOnAfterSave(payload, camera) {
  if (payload?.enabled !== true) return false;
  const mode = payload?.mode || camera?.ai?.mode || 'continuous';
  return mode !== 'off';
}

/**
 * What this submit should do about head counting, as
 * `{ send, enabled, refuse }`:
 *
 *   send    make the second call at all. False when the tick did not change
 *           (nothing to write) or when the combination cannot succeed.
 *   enabled what to send as `enabled`, so the caller does not re-derive it.
 *   refuse  the sentence to show instead of calling, or null.
 *
 * A refusal is returned rather than thrown, and is decided BEFORE the first
 * call: a submit that can only end in an error should not have written the
 * camera's AI settings on the way there.
 *
 * Switching counting OFF is never refused, whatever the master is doing. The
 * backend only asks about starting (`startAi = enabled && !isAiEnabled`), and
 * un-ticking a camera is not a request to run anything on it -- refusing it
 * here would strand a camera ticked-but-not-counting with no way to untick it.
 *
 * @param camera          the GET /ai/cameras row the drawer was opened on
 * @param payload         the lifecycle body this submit is about to send
 * @param headcountEnabled what the counting tick now says, or undefined when
 *                        this submit is not about counting at all
 */
export function planHeadcountChange({ camera, payload, headcountEnabled } = {}) {
  const idle = { send: false, enabled: undefined, refuse: null };
  if (headcountEnabled === undefined) return idle;
  if (headcountEnabled === (camera?.headcount?.enabled === true)) return idle;

  if (headcountEnabled === true && !aiOnAfterSave(payload, camera)) {
    return { send: false, enabled: true, refuse: HEADCOUNT_NEEDS_AI };
  }
  return { send: true, enabled: headcountEnabled, refuse: null };
}

/* ── What the switch is offering to count ────────────────────────────────── */

/** Every person in the picture, because no shape narrows it. */
export const WHOLE_VIEW_LABEL = 'Count the whole view';
/**
 * Only the people standing inside the shapes drawn on this camera's picture.
 *
 * "Detection area", never a bare "area": an AREA in this product is the
 * occupancy unit on Camera setup -- a room with cameras in it -- and this is a
 * shape on ONE camera's picture. The two were a word apart on screens an
 * operator moves between in the same sitting.
 */
export const IN_AREAS_LABEL = 'Count people inside the detection areas drawn';

/** Shown under the row, so the operator can read what the switch will do. */
export const WHOLE_VIEW_NOTE = 'No detection area drawn on this camera’s picture, so the whole view is counted.';
export const IN_AREAS_NOTE = 'Counts people inside the detection areas drawn on this camera’s picture.';

/**
 * What the head-count switch says, and what the row says underneath it.
 *
 * THE SWITCH USED TO APPEAR ONLY AFTER A SHAPE HAD BEEN DRAWN. This drawer
 * read "an area exists on this camera" as the precondition for "count on this
 * camera", so a camera with nothing drawn got a link and no control at all --
 * and drawing is OPTIONAL. The detector counts every track it finds when no
 * zone is configured (ai/head-count zones.py `evaluate`: "With no zones
 * configured every track counts (zone filtering is opt-in)"), and the Head
 * Count page has said so in its own description all along ("A camera with no
 * zone counts its whole view").
 *
 * So the commonest thing an operator wants from this panel -- count everyone
 * this camera can see -- was the one thing the panel could not express. The
 * way to get the control was to go to another page and draw a rectangle over
 * the whole picture, which is a shape that means nothing, to be given back a
 * switch that was never about shapes.
 *
 * The shape and the switch are two questions. `hasArea` decides the WORDING
 * and nothing else: a switch that comes and goes with a shape is the defect
 * above, so the caller renders it either way.
 *
 * Both notes are returned whatever the switch says, not only while it is on.
 * The sentence answers "what would this do?", which is the question an
 * operator has BEFORE they touch it; showing it only once counting had
 * started would answer it exactly one click too late.
 *
 * @param hasArea is a detection area drawn on this camera's picture?
 * @returns {{ label: string, note: string }} label for the switch's
 *          aria-label, note for the visible line under the row
 */
export function countingScope({ hasArea = false } = {}) {
  return hasArea
    ? { label: IN_AREAS_LABEL, note: IN_AREAS_NOTE }
    : { label: WHOLE_VIEW_LABEL, note: WHOLE_VIEW_NOTE };
}

/**
 * The link beside the switch, in BOTH states.
 *
 * The Detection areas page used to be reachable from this row only while
 * nothing was drawn (the link was the row's whole right-hand side, replaced
 * by a "Ready" badge the moment a shape existed). That is backwards: a
 * camera with shapes already on it is the one whose shapes someone wants to
 * change, and a camera counting its whole view is the one someone may want
 * to narrow. Either way the answer is the same page.
 *
 * `drawn` only changes the verb, so the link cannot disappear.
 */
export function countingAreasLink(drawn) {
  return drawn ? 'Edit detection areas' : 'Draw detection areas';
}

/* ── turning the master OFF while counting is on ────────────────────────────
 *
 * The mirror of HEADCOUNT_NEEDS_AI above, and the direction nothing asked
 * about. Switching a camera's AI on FOR counting raises a consent dialog,
 * because using a camera for AI is a privacy and a cost choice. Switching it
 * back off, on a camera that is counting right now, took no answer at all:
 * one click on "Turn AI off" and the count stopped.
 *
 * The stop itself is correct and stays. `eligible` on the server drops a
 * camera whose master is off (aiFeatureCameras.service.js), which is the rule
 * that makes one switch govern the services it appears to govern. What was
 * missing is that the operator was never told the click had that second
 * effect. The counting tick lives on ANOTHER page, so the consequence was
 * invisible from here -- and head count's own strip then reported the camera
 * as not counting, explaining a state this drawer had created silently.
 *
 * So it is a QUESTION, not a block: turning AI off is a legitimate thing to
 * want, and a camera the operator is done with must stay switchable-off.
 */

/**
 * Does turning this camera's AI off stop a count that is running?
 *
 * Read from the STORED row rather than the draft: the tick in this drawer
 * governs the second call, and this is about what the camera is doing now.
 * `=== true` strictly, matching `wanted` in modules/headcount/counting-status.
 */
export function countingStopsOnAiOff(camera) {
  return camera?.headcount?.enabled === true;
}

/**
 * What the dialog says, as `{ title, body, confirmLabel, cancelLabel }`.
 *
 * Names the three things an operator needs in order to answer: what stops,
 * that it is not only counting that stops, and what is KEPT -- because the
 * reasonable fear here is that turning AI off discards the detection area they
 * drew, and it does not. The lifecycle route writes `settings.ai` alone, so
 * the tick and the zones survive and counting resumes when the master comes
 * back on. Saying so is what makes "Turn AI off" a reversible decision rather
 * than one an operator avoids out of doubt.
 */
export function aiOffWarningCopy(camera) {
  const name = camera?.name || camera?.monitorId || 'This camera';
  return {
    title: 'Turn AI off and stop counting people?',
    body: `${name} is counting people right now. Turning AI off stops the count, `
      + 'along with every other AI feature on this camera. Nothing is lost — the '
      + 'detection area stays drawn and the camera stays ticked, so counting starts '
      + 'again as soon as you switch AI back on.',
    confirmLabel: 'Turn AI off and stop counting',
    // Not "Cancel": leaving is a real answer, and this says what it means.
    cancelLabel: 'Keep AI on',
  };
}
