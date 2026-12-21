/**
 * What each step of the upload → review → render → result rail is doing.
 *
 * Extracted from PersonTracker.jsx, where it was four `if`s returning an index
 * inside a 2300-line component and so could not be tested. Two of the answers
 * it gave were wrong, and both were wrong in the same direction: the rail
 * claimed a stage was finished while the work was still running.
 *
 * ── The two defects this file exists to stop ────────────────────────────
 *
 * 1. A running search highlighted Upload. `phaseToStep` mapped both `idle` and
 *    `searching` to step 0, so for the whole of a search — the slowest thing
 *    the page does — the rail lit the step the operator had just finished and
 *    left Review grey. The one moment the operator looks at a progress rail is
 *    while they are waiting, and it was pointing at the wrong thing.
 *
 * 2. Live tracking read as a finished search. The live poll settles the phase
 *    to `reviewed` (see the live effect in PersonTracker.jsx), which drew
 *    Review with a tick. So a rail that was watching the cameras continuously
 *    looked exactly like one that had made a single pass and stopped — the
 *    difference an operator most needs to see is whether anything is still
 *    looking.
 *
 * ── Why `status` and `busy` are two fields and not one ──────────────────
 *
 * The old code had `active`, which meant both "you are here" and "the machine
 * is working". Those want different drawing: a step waiting on the operator
 * should not spin, or the page looks busy when it is in fact idle and waiting
 * for them. `status` says where you are, `busy` says whether to spin.
 *
 * ── What this file deliberately does not decide ─────────────────────────
 *
 * Whether the rail should carry Render and Result at all. The rail renders
 * only on the form page (`!onResultsPage`), and stitching and the finished
 * video both live on the results page, so in the ordinary flow those two steps
 * are only ever drawn as "not yet". That is a product question, not a mapping
 * one; this file reports the phases faithfully and the answer can change above
 * it without touching these rules.
 *
 * Pure and DOM-free, so `node --test` covers it. Icons stay in the component:
 * they are drawing, and importing lucide here would put React in a test.
 */

export const UPLOAD = 'upload';
export const REVIEW = 'review';
export const RENDER = 'render';
export const RESULT = 'result';

/** Where you are. Not whether work is happening — that is `busy`. */
export const DONE = 'done';
export const CURRENT = 'current';
export const PENDING = 'pending';

/**
 * The rail, in order.
 *
 * Labels live here rather than in the component because they are the same kind
 * of thing as the rules below and change with them; `day-view-mode.js` keeps
 * its labels the same way.
 */
export const STEP_FLOW = Object.freeze([UPLOAD, REVIEW, RENDER, RESULT]);

const LABEL = Object.freeze({
  [UPLOAD]: 'Upload',
  [REVIEW]: 'Review',
  [RENDER]: 'Render',
  [RESULT]: 'Result',
});

/**
 * The phases of the page's state machine, in the order they happen.
 *
 * `searching` sits between `idle` and `reviewed` because that is where the
 * work is, even though the old mapping collapsed it into `idle`.
 */
const PHASES = Object.freeze(['idle', 'searching', 'reviewed', 'stitching', 'ready']);

/**
 * Short, plain, and about the cameras rather than the code. No camera name and
 * no refresh time: the LIVE banner on the results page and the toggle on the
 * form already carry those, and the same fact in two places on one screen
 * reads as two facts that happen to agree.
 */
const NOTE = Object.freeze({
  idle: 'Choose a photo',
  searching: 'Scanning cameras',
  watching: 'Watching for new sightings',
  stitching: 'Rendering video',
  ready: 'Results ready',
});

/**
 * One step's state.
 *
 * `continuous` is the live case: the step is running and will keep running
 * until the operator stops it, as against a pass that ends on its own. A
 * caller that ignores it draws a plain running step, which is wrong but not
 * misleading; a caller that ignores `busy` draws a still step, same.
 */
function step(key, status, { busy = false, continuous = false, note = null } = {}) {
  return { key, label: LABEL[key], status, busy, continuous, note };
}

/**
 * The whole rail for a given phase.
 *
 * An unknown phase is treated as `idle` rather than throwing: a rail is
 * furniture around the operator's work, and a build that adds a phase without
 * coming here should cost a highlight, not the page.
 */
export function stepStates({ phase, liveMode = false } = {}) {
  const at = PHASES.includes(phase) ? phase : 'idle';

  // Live tracking is the one case where the phase alone lies. The poll settles
  // to `reviewed`, which is "search finished" everywhere else on the page, so
  // without this the rail would tick Review off while the cameras are still
  // being watched.
  const watching = liveMode && (at === 'reviewed' || at === 'searching');

  if (at === 'idle') {
    return [
      step(UPLOAD, CURRENT, { note: NOTE.idle }),
      step(REVIEW, PENDING),
      step(RENDER, PENDING),
      step(RESULT, PENDING),
    ];
  }

  if (at === 'searching' || watching) {
    return [
      step(UPLOAD, DONE),
      step(REVIEW, CURRENT, {
        busy: true,
        continuous: watching,
        note: watching ? NOTE.watching : NOTE.searching,
      }),
      step(RENDER, PENDING),
      step(RESULT, PENDING),
    ];
  }

  if (at === 'reviewed') {
    return [
      step(UPLOAD, DONE),
      step(REVIEW, DONE),
      step(RENDER, CURRENT),
      step(RESULT, PENDING),
    ];
  }

  if (at === 'stitching') {
    // Drawn as running even though the bar and the percentage are on the other
    // page. The rail must not say "not started" about work that is under way,
    // whichever page the operator wandered back to.
    return [
      step(UPLOAD, DONE),
      step(REVIEW, DONE),
      step(RENDER, CURRENT, { busy: true, note: NOTE.stitching }),
      step(RESULT, PENDING),
    ];
  }

  return [
    step(UPLOAD, DONE),
    step(REVIEW, DONE),
    step(RENDER, DONE),
    step(RESULT, CURRENT, { note: NOTE.ready }),
  ];
}

/**
 * Whether the line drawn after step `i` is filled.
 *
 * The line means "this much is behind you", so it follows the step before it
 * being done — not the index of a current step, which is what the old
 * `i < current` compared and which drew a filled line into a step that had not
 * started whenever the current step was skipped over.
 */
export function connectorFilled(states, i) {
  return states[i]?.status === DONE;
}
