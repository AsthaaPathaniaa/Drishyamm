/**
 * The order of the save note's cases.
 *
 * The one that matters: a zone saved but NOT YET GUARDING must not read as a
 * clean save. The row lands, the server says success, and the intrusion
 * pipeline has not heard of it -- so the default green "Saved" would be a
 * true sentence that leaves the operator believing a room is protected when
 * it is not yet.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resultNote } from './result-note.js';

const SAVED = 'Zone saved.';
const NOT_ARMED = 'Saved, but not guarding yet: the server cannot refresh its '
  + 'list of armed zones.';

test('a clean save is green and says so', () => {
  assert.deepEqual(
    resultNote({ result: { serverSaved: true }, savedText: SAVED }),
    { text: SAVED, tone: 'ok' },
  );
});

test('a zone that is saved but not guarding replaces the tick, in amber', () => {
  const note = resultNote({ result: { notices: [NOT_ARMED] }, savedText: SAVED });
  assert.equal(note.text, NOT_ARMED);
  // Amber: it asks the operator to wait before trusting the zone.
  assert.equal(note.tone, 'warn');
  // And the cheerful line is GONE, not appended underneath it.
  assert.doesNotMatch(note.text, /Zone saved\./);
});

test('a real failure outranks the not-guarding notice', () => {
  // Both can be true at once: the server stored the zone while a camera write
  // failed. An operator whose work was refused must not read "Saved" in any
  // form, so the error wins.
  const note = resultNote({
    result: { error: 'the access rules could not be saved', notices: [NOT_ARMED] },
    savedText: SAVED,
  });
  assert.match(note.text, /could not be saved/);
  assert.equal(note.tone, 'warn');
});

test('an explicit message still beats the default', () => {
  const note = resultNote({ result: { message: 'Zone deleted.' }, savedText: SAVED });
  assert.deepEqual(note, { text: 'Zone deleted.', tone: 'ok' });
});

test('no result shows whatever the page was already flashing', () => {
  assert.deepEqual(resultNote({ flash: 'Drawing...' }), { text: 'Drawing...', tone: 'ok' });
  assert.deepEqual(resultNote({}), { text: null, tone: 'ok' });
  assert.deepEqual(resultNote(), { text: null, tone: 'ok' });
});

test('a result with nothing to say says nothing', () => {
  // Not the empty string, which would render an empty amber box.
  assert.equal(resultNote({ result: {} }).text, null);
  // An empty notices array is the normal healthy shape, not a message.
  assert.deepEqual(
    resultNote({ result: { notices: [] }, savedText: SAVED }),
    { text: SAVED, tone: 'ok' },
  );
  // And a notices array of blanks is still nothing to say.
  assert.deepEqual(
    resultNote({ result: { notices: [null, ''] }, savedText: SAVED }),
    { text: SAVED, tone: 'ok' },
  );
});

test('several notices read as one note, not a stack', () => {
  // The same join ZoneSetup already uses for an error plus what the detector
  // dialog carried: one note under one button.
  const note = resultNote({ result: { notices: ['First thing.', 'Second thing.'] } });
  assert.equal(note.text, 'First thing. Second thing.');
  assert.equal(note.tone, 'warn');
});
