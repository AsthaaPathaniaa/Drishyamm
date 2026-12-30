/**
 * A page must not ask sixteen times for an answer the camera list already gave
 * -- and must not go silent about a camera the list never mentioned.
 */
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  noteSavedPictures, noteSavedPicture, hasNoSavedPicture, savedPictureAt, _reset,
} from './saved-pictures.js';

beforeEach(() => _reset());

test('the list saying null means do not ask', () => {
  noteSavedPictures([{ mid: 'a', lastSnapshot: null }]);
  assert.equal(hasNoSavedPicture('a'), true);
});

test('the list saying a picture exists means carry on asking for it', () => {
  noteSavedPictures([{ mid: 'a', lastSnapshot: { capturedAt: '2026-12-29T08:00:00.000Z', width: 1280, height: 720 } }]);
  assert.equal(hasNoSavedPicture('a'), false);
  assert.equal(savedPictureAt('a'), '2026-12-29T08:00:00.000Z');
});

test('a camera the list never mentioned is still asked about', () => {
  // THE TRAP: a filtered or paged list is not evidence about the cameras it
  // left out, and silence there would blank their pictures.
  noteSavedPictures([{ mid: 'a', lastSnapshot: null }]);
  assert.equal(hasNoSavedPicture('b'), false);
});

test('a server that does not report lastSnapshot at all says nothing', () => {
  // An older backend sends the list without the key. Reading that as "no
  // picture" would stop the request for every camera on the page.
  noteSavedPictures([{ mid: 'a', name: 'Gate' }]);
  assert.equal(hasNoSavedPicture('a'), false);
});

test('taking a picture by hand clears the "do not ask" answer', () => {
  noteSavedPictures([{ mid: 'a', lastSnapshot: null }]);
  noteSavedPicture('a', { capturedAt: '2026-12-29T09:00:00.000Z' });
  assert.equal(hasNoSavedPicture('a'), false);
});

test('monitorId is accepted as well as mid, and junk is ignored', () => {
  noteSavedPictures([{ monitorId: 'z', lastSnapshot: null }, null, {}, { lastSnapshot: null }]);
  assert.equal(hasNoSavedPicture('z'), true);
  noteSavedPictures(null);
  noteSavedPictures('nonsense');
  assert.equal(hasNoSavedPicture('z'), true);
});
