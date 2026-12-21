import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CURRENT, DONE, PENDING,
  RENDER, RESULT, REVIEW, UPLOAD,
  STEP_FLOW, connectorFilled, stepStates,
} from './step-state.js';

/** The step with that key, so a test reads as a sentence about one step. */
const at = (states, key) => states.find((s) => s.key === key);

test('the rail is four steps, in the order the operator meets them', () => {
  assert.deepEqual(STEP_FLOW, [UPLOAD, REVIEW, RENDER, RESULT]);
  assert.deepEqual(stepStates({ phase: 'idle' }).map((s) => s.key), STEP_FLOW);
});

test('an empty page asks for a photo, and nothing is spinning', () => {
  // Waiting on the operator is not the machine being busy. A rail that spins
  // here tells them to wait for something that is waiting for them.
  const s = stepStates({ phase: 'idle' });
  assert.equal(at(s, UPLOAD).status, CURRENT);
  assert.equal(at(s, UPLOAD).busy, false);
  assert.equal(at(s, UPLOAD).note, 'Choose a photo');
  assert.equal(at(s, REVIEW).status, PENDING);
});

test('a running search lights Review, not Upload', () => {
  // THE BUG THIS FILE WAS WRITTEN FOR. phaseToStep returned 0 for `searching`
  // as well as for `idle`, so through the slowest thing the page does the rail
  // highlighted the step the operator had just finished. A test asserting the
  // old return value would have passed and pinned it.
  const s = stepStates({ phase: 'searching' });
  assert.equal(at(s, UPLOAD).status, DONE, 'the photo is chosen; that step is behind them');
  assert.equal(at(s, REVIEW).status, CURRENT);
  assert.equal(at(s, REVIEW).busy, true, 'and it spins, because the cameras are being read');
  assert.equal(at(s, REVIEW).note, 'Scanning cameras');
});

test('live tracking keeps Review running instead of ticking it off', () => {
  // The live poll settles the phase to `reviewed`, which everywhere else means
  // "the search finished". Drawn from the phase alone, a rail watching the
  // cameras continuously looked identical to one that made a single pass and
  // stopped -- and which of the two is happening is the thing an operator in
  // live mode most needs to see.
  const live = stepStates({ phase: 'reviewed', liveMode: true });
  assert.equal(at(live, REVIEW).status, CURRENT);
  assert.equal(at(live, REVIEW).busy, true);
  assert.equal(at(live, REVIEW).continuous, true, 'and says it will keep going');
  assert.equal(at(live, REVIEW).note, 'Watching for new sightings');

  const once = stepStates({ phase: 'reviewed', liveMode: false });
  assert.equal(at(once, REVIEW).status, DONE, 'a one-shot search does tick off');
  assert.equal(at(once, REVIEW).continuous, false);
});

test('a one-shot search hands the rail to Render', () => {
  const s = stepStates({ phase: 'reviewed' });
  assert.equal(at(s, RENDER).status, CURRENT);
  assert.equal(at(s, RENDER).busy, false, 'nothing is rendering until they ask for it');
  assert.equal(at(s, RESULT).status, PENDING);
});

test('a render under way is never drawn as not started', () => {
  // The bar and the percentage are on the results page. The operator who walks
  // back to the form mid-render must not be told the render has not begun.
  const s = stepStates({ phase: 'stitching' });
  assert.equal(at(s, RENDER).status, CURRENT);
  assert.equal(at(s, RENDER).busy, true);
  assert.equal(at(s, RENDER).note, 'Rendering video');
});

test('a finished render leaves the operator on Result', () => {
  const s = stepStates({ phase: 'ready' });
  assert.equal(at(s, RENDER).status, DONE);
  assert.equal(at(s, RESULT).status, CURRENT);
  assert.equal(at(s, RESULT).busy, false);
  assert.equal(at(s, RESULT).note, 'Results ready');
});

test('live mode during the first pass still reads as watching', () => {
  // Toggled on before the first search: the phase is `searching`, and the note
  // should be the continuous one, not the one-pass one.
  const s = stepStates({ phase: 'searching', liveMode: true });
  assert.equal(at(s, REVIEW).continuous, true);
  assert.equal(at(s, REVIEW).note, 'Watching for new sightings');
});

test('live mode does not reopen a render or a finished video', () => {
  // Live tracking and a stitch can overlap. The live flag must not drag the
  // rail backwards to Review while a render the operator asked for is running.
  for (const phase of ['stitching', 'ready']) {
    const s = stepStates({ phase, liveMode: true });
    assert.equal(at(s, REVIEW).status, DONE, `${phase}: Review stays behind them`);
    assert.notEqual(at(s, REVIEW).status, CURRENT);
  }
});

test('a phase nobody recognises costs a highlight, not the page', () => {
  // A later build adding a phase without coming here. The rail is furniture
  // around the work; it must answer rather than throw.
  assert.deepEqual(stepStates({ phase: 'uploading' }), stepStates({ phase: 'idle' }));
  assert.deepEqual(stepStates({}), stepStates({ phase: 'idle' }));
  assert.deepEqual(stepStates(), stepStates({ phase: 'idle' }));
});

test('every step always carries a label', () => {
  // The component reads `label` straight out; an undefined one is a blank
  // circle on the rail rather than a crash, which is the kind of defect that
  // ships.
  for (const phase of ['idle', 'searching', 'reviewed', 'stitching', 'ready', 'nonsense']) {
    for (const s of stepStates({ phase })) {
      assert.ok(s.label, `${phase}/${s.key} has a label`);
    }
  }
});

test('the connector is filled by the step behind it being done', () => {
  // Not by an index comparison: `i < current` filled the line leading INTO a
  // step that had not started whenever a phase skipped one.
  const searching = stepStates({ phase: 'searching' });
  assert.equal(connectorFilled(searching, 0), true, 'Upload is done, so its line is filled');
  assert.equal(connectorFilled(searching, 1), false, 'Review is running, so the next line is not');

  const idle = stepStates({ phase: 'idle' });
  assert.equal(connectorFilled(idle, 0), false, 'nothing is behind the operator yet');

  const ready = stepStates({ phase: 'ready' });
  assert.equal(connectorFilled(ready, 0), true);
  assert.equal(connectorFilled(ready, 1), true);
  assert.equal(connectorFilled(ready, 2), true);
  assert.equal(connectorFilled(ready, 9), false, 'past the end is false, not an exception');
});
