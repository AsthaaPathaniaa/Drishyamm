import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MATCH_MIN_FACE_PX, faceWidthPx, matchSizeWarning, seedCaption, seedFileName, seedFromEvent,
} from './detection-seed.js';

/**
 * Carrying the clicked detection to the add form.
 *
 * The defect behind it: "Add to Watchlist" on a live detection asked the
 * operator to find a photo on disk while the detected face was on screen in
 * front of them. What is pinned here is what the two pages agree on -- is
 * there a picture at all, which camera and when, and whether the face was big
 * enough to ever be matched -- because each of those, wrong, either loses the
 * picture or makes a promise the cameras will not keep.
 */

const event = (over = {}) => ({
  ts: new Date('2026-12-30T09:05:00Z'),
  cameraName: 'Front Gate',
  monitorId: 'cam-7',
  snapshot: { src: 'https://api.example/api/ai/snapshot?uri=s3://x', cropped: true },
  bbox: [100, 100, 220, 260],
  frame: { w: 1920, h: 1080 },
  ...over,
});

/* ── is there a picture ─────────────────────────────────────────────────── */

test('an event with a stored crop seeds from that crop', () => {
  const seed = seedFromEvent(event());
  assert.equal(seed.src, 'https://api.example/api/ai/snapshot?uri=s3://x');
  assert.equal(seed.eventId, null);
  assert.equal(seed.cameraName, 'Front Gate');
});

test('an event whose picture needs signing seeds by event id instead', () => {
  const seed = seedFromEvent(event({ snapshot: { src: null, eventId: 'evt-9' } }));
  assert.equal(seed.src, null);
  assert.equal(seed.eventId, 'evt-9');
});

// Null is the ordinary answer for the many events that have no picture: the
// form must then ask for a file exactly as it did before, not show an empty
// tile or refuse to open.
test('an event with no picture at all seeds nothing', () => {
  assert.equal(seedFromEvent(event({ snapshot: null })), null);
  assert.equal(seedFromEvent(null), null);
});

test('a camera with no name still identifies itself by its monitor', () => {
  const seed = seedFromEvent(event({ cameraName: '' }));
  assert.equal(seed.cameraName, 'cam-7');
});

/* ── how big was the face ───────────────────────────────────────────────── */

test('the face size is the longer side of the box, in whole pixels', () => {
  assert.equal(faceWidthPx(event()), 160);
});

// A box given as a fraction of the frame read as pixels would warn that every
// face is too small, and a warning on every detection is one nobody reads.
test('a box given as a fraction of the frame is not read as pixels', () => {
  assert.equal(faceWidthPx(event({ bbox: [0.1, 0.1, 0.18, 0.25] })), null);
});

test('no box and no frame means no claim about the size', () => {
  assert.equal(faceWidthPx(event({ bbox: null })), null);
  assert.equal(faceWidthPx(event({ frame: null })), null);
});

test('a face under the match floor is warned about, by its own figure', () => {
  const seed = seedFromEvent(event({ bbox: [100, 100, 150, 154] }));
  const said = matchSizeWarning(seed);
  assert.match(said, /54 pixels/);
  assert.match(said, new RegExp(String(MATCH_MIN_FACE_PX)));
});

test('a big enough face, and an unknown one, are not warned about', () => {
  assert.equal(matchSizeWarning(seedFromEvent(event())), null);
  assert.equal(matchSizeWarning(seedFromEvent(event({ bbox: null }))), null);
});

/* ── what the tile says about itself ────────────────────────────────────── */

test('the caption names the camera, and the time when it is known', () => {
  assert.match(seedCaption(seedFromEvent(event())), /Front Gate/);
  assert.equal(seedCaption(seedFromEvent(event({ ts: 'not a time' }))), 'Front Gate');
});

test('the file name says where the picture came from', () => {
  const name = seedFileName(seedFromEvent(event()));
  assert.match(name, /^detection-front-gate-/);
  assert.match(name, /\.jpg$/);
});
