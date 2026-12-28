/**
 * The delete confirm's words.
 *
 * Two things are pinned here, and they pull in opposite directions on purpose.
 *
 *   THE PRICE IS NAMED. Deleting a zone takes seven things: the shape, the
 *   capacity, who may enter, the delay before it alarms, the armed hours, the
 *   row the intrusion engine reads, and the boundary on EVERY camera the zone
 *   spans. The dialog used to name three of them -- and the three it named
 *   were the three an operator could redraw in a minute.
 *
 *   DELETE IS STILL A REAL CHOICE. The button keeps its words and its place,
 *   there is no second question, and the pause is stated once as a fact. A
 *   dialog that argues with the person who opened it is one they learn to
 *   click through, and the next dialog goes the same way.
 *
 * And the draft path is left exactly as it was, which the first test asserts
 * character for character: nothing was created, so there is nothing to lose
 * beyond the drawing and nothing to pause.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { camerasPhrase, deleteZoneCopy } from './delete-zone-copy.js';

/** A saved zone that alarms on entry and is running. */
const live = (over = {}) => ({
  name: 'Server room', unsaved: false, paused: false, canPause: true,
  cameraNames: ['Dock cam 2'], ...over,
});

const body = (target) => deleteZoneCopy(target).sentences.join(' ');

// ── the draft: untouched ────────────────────────────────────────────────────

test('a draft is discarded in exactly the words it always was', () => {
  const copy = deleteZoneCopy({ name: 'New zone', unsaved: true, cameraNames: ['Dock cam 2'] });
  assert.equal(copy.verb, 'Discard');
  assert.equal(copy.title, 'Discard unsaved zone');
  assert.equal(copy.confirmLabel, 'Discard zone');
  assert.equal(
    copy.sentences.join(' '),
    'It has never been saved, so nothing is armed on any camera \u2014 but the boundary '
    + 'drawn on Dock cam 2 is lost, and so is anything typed against it.',
  );
});

test('a draft is never offered a pause: there is nothing to pause', () => {
  // No server row, nothing armed on any camera. A Pause here would be a
  // button that writes to a zone the server has never heard of.
  assert.equal(deleteZoneCopy({ name: 'New zone', unsaved: true, canPause: true }).offersPause, false);
  // And it says nothing about guarding either way.
  assert.doesNotMatch(body({ name: 'New zone', unsaved: true, canPause: true }), /guarding/);
});

// ── the price ───────────────────────────────────────────────────────────────

test('deleting a live zone names everything it costs', () => {
  const words = body(live());
  // The seven, in the operator's language rather than the column names.
  assert.match(words, /the shape drawn on Dock cam 2/);         // polygon + every camera
  assert.match(words, /the limit on how many people may be inside/); // capacity
  assert.match(words, /who is allowed in/);                     // access mode
  assert.match(words, /before it alarms/);                      // dwell
  assert.match(words, /the hours it is armed/);                 // schedule
  assert.match(words, /from the server/);                       // the row the engine reads
  assert.match(words, /only this zone is/);                     // and what is NOT removed
});

test('a zone on several cameras counts them and names them', () => {
  const words = body(live({ cameraNames: ['Dock cam 2', 'Dock cam 3', 'Yard'] }));
  // Counted, because an operator deleting a zone is usually picturing one view.
  assert.match(words, /its 3 cameras \(Dock cam 2, Dock cam 3, Yard\)/);
  assert.match(words, /The cameras keep counting and are not removed/);
  assert.match(body(live()), /The camera keeps counting and is not removed/);
  // A zone whose cameras cannot be named still reads as a sentence.
  assert.match(body(live({ cameraNames: [] })), /the shape drawn on its camera/);
  assert.equal(camerasPhrase([]), 'its camera');
  assert.equal(camerasPhrase(['One']), 'One');
});

// ── what the zone is doing while the dialog is open ─────────────────────────

test('a zone that is guarding says so, and is offered the pause', () => {
  const copy = deleteZoneCopy(live());
  assert.equal(copy.offersPause, true);
  assert.match(copy.sentences[0], /^It is guarding now\./);
  // Stated once, as a fact about pausing -- not as advice, and not as a
  // question that has to be answered before delete can be reached.
  assert.match(body(live()), /Pausing stops it guarding and keeps all of that\./);
});

test('a zone that is already paused is told so, and offered no second pause', () => {
  const copy = deleteZoneCopy(live({ paused: true }));
  assert.equal(copy.offersPause, false);
  assert.match(copy.sentences[0], /It is paused, so nothing is guarding right now\./);
  assert.doesNotMatch(body(live({ paused: true })), /Pausing stops it/);
  // The price is unchanged: a paused zone holds everything a live one does.
  assert.match(body(live({ paused: true })), /the hours it is armed/);
});

test('a counting area is not offered a pause, and is not called a guard', () => {
  // `canPause` is pauseApplies() on the stored record: the flag only decides
  // whether the intrusion engine arms a zone, so pausing a counting area
  // would change nothing an operator can see.
  const copy = deleteZoneCopy(live({ canPause: false }));
  assert.equal(copy.offersPause, false);
  assert.doesNotMatch(body(live({ canPause: false })), /guarding/);
  // It still loses everything, and still says so.
  assert.match(body(live({ canPause: false })), /Everything it holds goes with it/);
});

// ── delete stays a real choice ──────────────────────────────────────────────

test('the delete button is not softened, reworded or moved aside by the offer', () => {
  const withPause = deleteZoneCopy(live());
  const without = deleteZoneCopy(live({ paused: true }));
  for (const copy of [withPause, without]) {
    assert.equal(copy.verb, 'Delete');
    assert.equal(copy.title, 'Delete zone');
    assert.equal(copy.confirmLabel, 'Delete zone');
  }
});

test('the dialog asks one question and does not nag', () => {
  // The opening question is assembled by the component ("Delete <name>?").
  // Nothing this module adds may be a second question, and nothing in it may
  // tell the operator what to do -- those are the two shapes a confirm takes
  // when it starts arguing.
  for (const target of [live(), live({ paused: true }), live({ canPause: false }),
    { name: 'New zone', unsaved: true, cameraNames: ['Dock cam 2'] }]) {
    const words = body(target);
    assert.doesNotMatch(words, /\?/, 'no second question');
    assert.doesNotMatch(words, /are you sure|instead\?|consider|we recommend|rather than deleting/i);
  }
  // Exactly one sentence about pausing, on the one target that is offered it.
  assert.equal(body(live()).match(/Pausing/g).length, 1);
});
