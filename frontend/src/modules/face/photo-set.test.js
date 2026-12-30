import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PHOTOS, MAX_IMAGE_BYTES, MAX_TOTAL_BYTES, MAX_TOTAL_MB, PHOTO_HINT,
  addPhotos, addPhotosOutcome, canRemovePhoto, readPhotoResults,
  rejectWording, removePhoto, savedAnyone, savedSummary,
} from './photo-set.js';

/**
 * Several photos per person, from the browser's side.
 *
 * The defect behind all of this: the add form took ONE photo, so a face was
 * enrolled from one angle and recognised from that angle -- the person walking
 * past a camera mounted to their left was a stranger to the system. What is
 * pinned here is the part that loses the operator's work if it is wrong: which
 * of five photos was refused and why, and whether a refused request left a
 * person behind.
 */

// A stand-in for a File: the fields addPhotos reads, and nothing else.
const file = (name, { type = 'image/jpeg', size = 1024, lastModified = 1 } = {}) =>
  ({ name, type, size, lastModified });

/* ── choosing files ─────────────────────────────────────────────────────── */

test('five photos is the ceiling, and the sixth is named rather than dropped', () => {
  const picked = [1, 2, 3, 4, 5, 6].map((n) => file(`p${n}.jpg`, { lastModified: n }));
  const { photos, rejected } = addPhotos([], picked);
  assert.equal(photos.length, MAX_PHOTOS);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason, 'limit');
  // Named, because the operator picked these out of a folder and knows them
  // by name. "Only 5 photos can be added" without saying which was left out
  // makes them compare six thumbnails against five.
  assert.match(rejected[0].message, /p6\.jpg/);
});

test('files are added to the set already on screen, not replacing it', () => {
  const { photos: first } = addPhotos([], [file('a.jpg', { lastModified: 1 })]);
  const { photos } = addPhotos(first, [file('b.jpg', { lastModified: 2 })]);
  assert.deepEqual(photos.map((p) => p.file.name), ['a.jpg', 'b.jpg']);
});

test('a non-image and an oversized photo are each refused by name', () => {
  const { photos, rejected } = addPhotos([], [
    file('notes.pdf', { type: 'application/pdf' }),
    file('huge.jpg', { size: MAX_IMAGE_BYTES + 1 }),
  ]);
  assert.equal(photos.length, 0);
  assert.deepEqual(rejected.map((r) => r.reason), ['type', 'size']);
  assert.match(rejected[1].message, /huge\.jpg/);
});

test('the same file picked twice is refused, because a copy of a vector is not a second angle', () => {
  const one = file('priya.jpg', { lastModified: 99 });
  const { photos, rejected } = addPhotos([], [one, { ...one }]);
  assert.equal(photos.length, 1);
  assert.equal(rejected[0].reason, 'duplicate');
});

test('two different photos that happen to share a name both survive', () => {
  // Two folders can each hold photo.jpg, which is why the key is not the name.
  const { photos } = addPhotos([], [
    file('photo.jpg', { lastModified: 1 }),
    file('photo.jpg', { lastModified: 2, size: 2048 }),
  ]);
  assert.equal(photos.length, 2);
  assert.notEqual(photos[0].key, photos[1].key);
});

test('removing is by key, so it survives the list shifting underneath it', () => {
  const { photos } = addPhotos([], [1, 2, 3].map((n) => file(`p${n}.jpg`, { lastModified: n })));
  const left = removePhoto(photos, photos[1].key);
  assert.deepEqual(left.map((p) => p.file.name), ['p1.jpg', 'p3.jpg']);
});

test('the hint names the three views, because "up to 5" does not', () => {
  assert.match(PHOTO_HINT, /front/i);
  assert.match(PHOTO_HINT, /left/i);
  assert.match(PHOTO_HINT, /right/i);
});

test('a set that would exceed the whole-request ceiling is refused by name', () => {
  // Five photos at the per-file maximum is about 100 MB, and the CDN refuses
  // any single body over 100 MB at the edge -- before our servers, so nothing
  // in the logs would say why. Refused here, where it can be explained.
  // Just under the PER-FILE ceiling each, so the only rule that can bite is
  // the total: 19 MB x 4 fits in 80, the fifth does not.
  const big = (n) => file(`big${n}.jpg`, { size: 19 * 1024 * 1024, lastModified: n });
  const { photos, rejected } = addPhotos([], [1, 2, 3, 4, 5].map(big));
  assert.equal(photos.length, 4);
  assert.equal(rejected[0].reason, 'total');
  assert.match(rejected[0].message, /big5\.jpg/);
  assert.match(rejected[0].message, new RegExp(String(MAX_TOTAL_MB)));
});

test('the whole-request ceiling is below the CDN limit, not five times the per-file one', () => {
  assert.ok(MAX_TOTAL_BYTES < 100 * 1024 * 1024);
  assert.ok(MAX_TOTAL_BYTES < MAX_PHOTOS * MAX_IMAGE_BYTES);
});

/* ── reading the answer back ────────────────────────────────────────────── */

test('per-photo verdicts are read from either the success body or an error detail', () => {
  const fromSuccess = readPhotoResults({
    photos: [
      { index: 0, filename: 'a.jpg', accepted: true, enrollment_id: 'e1' },
      { index: 1, filename: 'b.jpg', accepted: false, reason: 'no_face', detail: 'no face detected' },
    ],
  });
  assert.equal(fromSuccess.length, 2);
  assert.equal(fromSuccess[0].enrollmentId, 'e1');
  assert.equal(fromSuccess[1].reason, 'no_face');

  const fromError = readPhotoResults({ details: { photos: [{ index: 0, filename: 'a.jpg', accepted: false, enrollmentId: null }] } });
  assert.equal(fromError.length, 1);
  assert.equal(fromError[0].accepted, false);
});

test('the summary counts the photos that were KEPT, not the ones that were sent', () => {
  // This is the message that costs the most when it is wrong. "Added with 3
  // photos" after one was refused leaves the operator believing three angles
  // are on file; the camera to the left of the door never recognises her and
  // nothing ever says why.
  const results = readPhotoResults({
    photos: [
      { index: 0, filename: 'a.jpg', accepted: true },
      { index: 1, filename: 'b.jpg', accepted: true },
      { index: 2, filename: 'c.jpg', accepted: false, reason: 'no_face' },
    ],
  });
  const msg = savedSummary('Priya Sharma', results);
  assert.match(msg, /2 photos/);
  assert.match(msg, /1 photo was not used/);
});

test('all three accepted says so without a warning tacked on', () => {
  const results = readPhotoResults({ photos: [0, 1, 2].map((i) => ({ index: i, filename: `p${i}.jpg`, accepted: true })) });
  assert.equal(savedSummary('Asha', results), '“Asha” added with 3 photos.');
});

/* ── refusals ───────────────────────────────────────────────────────────── */

const refusal = (status, code, details) => ({ response: { status, data: { code, message: 'server said so', details } } });

test('a taken name is read from the CODE, so a copy edit cannot move the branch', () => {
  assert.equal(addPhotosOutcome(refusal(409, 'PERSON_NAME_TAKEN')).kind, 'name-taken');
});

test('a possible different person asks the question, and carries the figure', () => {
  const out = addPhotosOutcome(refusal(409, 'PHOTO_DIFFERENT_PERSON', {
    similarity: 0.21, threshold: 0.45,
    photos: [{ index: 1, filename: 'b.jpg', accepted: false, reason: 'different_person', detail: 'only 0.21 alike' }],
  }));
  assert.equal(out.kind, 'different-person');
  assert.equal(out.message, 'This may be a different person. Add anyway?');
  assert.equal(out.similarity, 0.21);
  assert.equal(out.threshold, 0.45);
  assert.equal(out.results.length, 1);
});

test('nothing usable is its own outcome, with a reason per file', () => {
  const out = addPhotosOutcome(refusal(422, 'NO_USABLE_PHOTO', {
    reasons: ['b.jpg: no face detected in enrollment image'],
    photos: [{ index: 0, filename: 'b.jpg', accepted: false, reason: 'no_face' }],
  }));
  assert.equal(out.kind, 'no-usable-photo');
  assert.equal(out.reasons.length, 1);
});

test('the two refusals that save nobody are the two that keep the form on screen', () => {
  // The form keys "do not clear the name and the five thumbnails" on this.
  // Clearing them would make the operator type the name again and re-pick
  // five files in order to fix one of them.
  assert.equal(savedAnyone('no-usable-photo'), false);
  assert.equal(savedAnyone('different-person'), false);
  assert.equal(savedAnyone('name-taken'), true);
  assert.equal(savedAnyone('failed'), true);
});

test('an outage is not mistaken for a refusal', () => {
  const out = addPhotosOutcome({ message: 'Network Error' }, 'Upload failed.');
  assert.equal(out.kind, 'failed');
  assert.deepEqual(out.results, []);
});

test('the server’s own sentence wins over our wording for a refused photo', () => {
  // Only the service knows WHICH quality rule bit -- too small, too dark.
  assert.equal(
    rejectWording({ reason: 'quality', detail: 'face quality rejected: too_small' }),
    'face quality rejected: too_small',
  );
  assert.equal(rejectWording({ reason: 'no_face', detail: null }), 'No face was found in this photo.');
});

/* ── removing a photo ───────────────────────────────────────────────────── */

test('the last photo cannot be removed, and not because of who is asking', () => {
  // A person with no photos stays in the list, stays in the reports and stays
  // in attendance, and is never recognised again. Deleting the person is the
  // other button.
  assert.equal(canRemovePhoto({ canEdit: true, total: 1 }), false);
  assert.equal(canRemovePhoto({ canEdit: true, total: 2 }), true);
});

test('a non-administrator is never offered the remove button', () => {
  assert.equal(canRemovePhoto({ canEdit: false, total: 4 }), false);
});

test('a 409 about the last photo is told apart from a 409 about a different person', () => {
  assert.equal(addPhotosOutcome(refusal(409, 'LAST_PHOTO')).kind, 'last-photo');
});

/* ── where a photo came from ────────────────────────────────────────────── */

// A photo the operator did not pick (today: the live detection they clicked
// on) has to be labelled on the strip. Unlabelled, it is a picture that simply
// appeared on the form and nobody can check it before it becomes somebody's
// identity.
test('a seeded photo carries where it came from; a picked one does not', () => {
  const { photos } = addPhotos([], [file('crop.jpg')], { origin: 'Front Gate · 09:05' });
  assert.equal(photos[0].origin, 'Front Gate · 09:05');
  const { photos: picked } = addPhotos(photos, [file('mine.jpg', { lastModified: 9 })]);
  assert.equal(picked[1].origin, undefined);
  // And the seeded one keeps its label when more photos are added beside it.
  assert.equal(picked[0].origin, 'Front Gate · 09:05');
});
