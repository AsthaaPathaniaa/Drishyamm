/**
 * The rule a drawing surface follows: one picture, and never a second.
 *
 * The defect these pin is not "the picture is blurry" -- it is that a SECOND
 * request was made at all. A picture already on screen was replaced four
 * seconds later by a 640 px sub-stream frame, on a surface magnifying it to
 * 70% of the screen height. So the assertions below are mostly about asking
 * for NOTHING: `nextAsk` returning null is the fix.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextAsk, noPicture, pictureChip, savedPictureNote } from './zone-picture.js';

const held = (over = {}) => ({
  url: 'blob:x', at: new Date('2026-11-14T21:40:00Z'), stale: false, fromCache: true, error: null, ...over,
});

test('the first ask is for a picture the server already holds', () => {
  // Nothing back yet. A cached-only ask can never make the recorder do work,
  // which is why it is the one a surface may always make.
  assert.equal(nextAsk(null), 'cached');
  assert.equal(nextAsk(undefined), 'cached');
});

test('a picture on screen is never replaced', () => {
  // THE DEFECT. A held picture asked again, got the soft one, and swapped it.
  assert.equal(nextAsk(held()), null);
  // Not even when the server says the one it gave us is old: a stale picture of
  // a scene that does not move is still the right thing to draw on, and the
  // operator has a dated "Update saved picture" for the case where it is not.
  assert.equal(nextAsk(held({ stale: true })), null);
  // Not even once a grab has answered with one.
  assert.equal(nextAsk(held({ fromCache: false })), null);
});

test('nothing held means grab one, and the answer is final', () => {
  // The cached-only ask missed: the server holds no picture for this camera,
  // so there is none to protect and a grab is the only way to get one.
  assert.equal(nextAsk({ fromCache: true, error: 404 }), 'grab');
  // That grab answered with a picture -> stop. (Covered above, restated here
  // because this is the pair that used to loop.)
  assert.equal(nextAsk(held({ fromCache: false })), null);
  // Or it answered with a 409 explaining why there is none -> also stop. A
  // surface that kept asking would be one /stream/snapshot per interval for as
  // long as the editor stayed open.
  assert.equal(nextAsk({ fromCache: false, error: 409, reason: 'never_connected' }), null);
});

test('the chip names the picture and dates it', () => {
  const chip = pictureChip({ snap: held(), offline: false });
  assert.equal(chip.label, 'Reference picture');
  assert.equal(chip.at.toISOString(), '2026-11-14T21:40:00.000Z');
  assert.equal(chip.stale, false);
  assert.match(chip.title, /Update saved picture/);
});

test('an offline camera says so instead of looking current', () => {
  const chip = pictureChip({ snap: held({ stale: true }), offline: true });
  assert.equal(chip.label, 'Offline');
  assert.equal(chip.stale, true);
  assert.match(chip.title, /offline/i);
});

test('a stale picture of an online camera says it is not recent', () => {
  // Online and stale is the confusing case: the camera is reachable, so an
  // operator reasonably reads the picture as current. The title has to say
  // otherwise, or a zone gets drawn against a scene that has since moved.
  const chip = pictureChip({ snap: held({ stale: true }), offline: false });
  assert.equal(chip.label, 'Reference picture');
  assert.match(chip.title, /not a recent one/);
});

test('no chip without a picture', () => {
  assert.equal(pictureChip({ snap: null, offline: false }), null);
  assert.equal(pictureChip({ snap: { error: 409, fromCache: false }, offline: true }), null);
  assert.equal(pictureChip(), null);
});

test('"no picture" is only said once a grab has answered', () => {
  // A cached-only miss is "not held", not "none exists": it becomes a grab on
  // the next render. Saying "No picture yet" here would be contradicted a
  // moment later by the picture itself.
  assert.equal(noPicture({ fromCache: true, error: 404 }), null);
  assert.equal(noPicture(held()), null);
  assert.equal(noPicture(null), null);
});

test('the 409 reasons each read as themselves, and offer Camera health', () => {
  const never = noPicture({ fromCache: false, error: 409, reason: 'never_connected' });
  assert.equal(never.title, 'Never connected');
  assert.equal(never.health, true);

  const expired = noPicture({ fromCache: false, error: 409, reason: 'expired' });
  // Not "No recent picture": an overdue picture is served now, so this answer
  // means none is saved at all.
  assert.equal(expired.title, 'No picture saved');
  assert.equal(expired.health, true);

  // Anything else -- a 500, a dropped connection -- is not a camera diagnosis,
  // so it does not send the operator to Camera health for a fault that may be
  // ours.
  const other = noPicture({ fromCache: false, error: 500 });
  assert.equal(other.title, 'No picture yet');
  assert.equal(other.health, false);
});

// The point of the message, and the reason it was rewritten. A missing picture
// does NOT stop a zone being drawn: the drawing layer sits above the picture
// and is independent of it, so a boundary can be placed and saved on an empty
// surface. The old copy ended "so there is nothing to draw on", which read as
// a dead end and sent operators off a page that still worked. Pinned as a
// promise about what the words may claim, not as an exact sentence, so the
// wording can be improved without the test having to be rewritten.
test('a missing picture never tells the operator the work is impossible', () => {
  const reasons = ['never_connected', 'expired', null];
  for (const reason of reasons) {
    const none = noPicture({ fromCache: false, error: reason ? 409 : 500, reason });
    assert.ok(none, `expected a message for ${reason}`);
    assert.doesNotMatch(
      none.detail,
      /nothing to draw on|cannot be drawn|not be drawn/i,
      `"${none.detail}" tells the operator to give up`,
    );
  }

  // The two the operator can act on say so outright.
  for (const reason of ['never_connected', 'expired']) {
    const none = noPicture({ fromCache: false, error: 409, reason });
    assert.match(none.detail, /can still be drawn/i);
  }

  // "Still trying to reach the camera" is a wait, not a dead end: it promises
  // nothing about drawing because a picture may land a moment later.
  const waiting = noPicture({ fromCache: false, error: 500 });
  assert.equal(waiting.title, 'No picture yet');
});

test('the menu says when the picture it would replace was taken', () => {
  const note = savedPictureNote(held());
  assert.equal(note.kind, 'taken');
  assert.equal(note.at.toISOString(), '2026-11-14T21:40:00.000Z');

  // A real answer with no picture: "Update saved picture" would be taking the
  // first one, and the menu should say so rather than show a blank date.
  assert.deepEqual(savedPictureNote({ error: 409, reason: 'expired', fromCache: false }), { kind: 'none' });

  // Not asked yet, and a cached-only miss that is about to become a grab: both
  // say nothing. Claiming "no picture saved" here would be contradicted by the
  // picture arriving a moment later.
  assert.equal(savedPictureNote(null), null);
  assert.equal(savedPictureNote({ error: 404, fromCache: true }), null);
});
