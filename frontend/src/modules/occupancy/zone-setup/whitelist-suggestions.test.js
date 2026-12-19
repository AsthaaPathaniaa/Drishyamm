import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SOURCE, enrolledNote, suggestPeople } from './whitelist-suggestions.js';

const face = (over = {}) => ({ person_id: 'p-1', name: 'Ravi Kumar', role: 'staff', images: 2, ...over });
const box = (over = {}) => ({ name: 'Ravi Kumar', unknown: false, ...over });

const names = (list) => list.map((s) => s.name);
const sourceOf = (list, name) => list.find((s) => s.name === name)?.source;

test('enrolled people are offered, whoever enrolled them and on whichever browser', () => {
  // The whole point. These three were invisible before: the old list came from
  // this browser's localStorage, which a bulk ZIP upload never writes and a
  // colleague's machine never shares.
  const out = suggestPeople({
    boxes: [],
    faces: [
      face({ person_id: 'p-1', name: 'Ravi Kumar' }),
      face({ person_id: 'p-2', name: 'Ravina Shah' }),
      face({ person_id: 'p-3', name: 'Imran Sheikh' }),
    ],
  });
  assert.deepEqual(names(out).sort(), ['Imran Sheikh', 'Ravi Kumar', 'Ravina Shah']);
  assert.equal(sourceOf(out, 'Ravi Kumar'), SOURCE.ENROLLED);
});

test('names recognised in this frame are kept, and lead', () => {
  const out = suggestPeople({
    boxes: [box({ name: 'Asha Rao' })],
    faces: [face({ name: 'Ravi Kumar' })],
  });
  assert.equal(names(out)[0], 'Asha Rao');
  assert.equal(sourceOf(out, 'Asha Rao'), SOURCE.SEEN);
  assert.equal(sourceOf(out, 'Ravi Kumar'), SOURCE.ENROLLED);
});

test('an unknown face offers no name — there is no identity to whitelist', () => {
  const out = suggestPeople({
    boxes: [box({ name: 'Unknown', unknown: true }), box({ name: '', unknown: false })],
    faces: [],
  });
  assert.deepEqual(out, []);
});

test('somebody both enrolled and on camera is ONE row, and reads "seen now"', () => {
  const out = suggestPeople({
    boxes: [box({ name: 'Ravi Kumar' })],
    faces: [face({ person_id: 'p-1', name: 'Ravi Kumar' })],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].source, SOURCE.SEEN);
  // The enrolled record is still remembered, so the two never split into two
  // rows for one person as the frame changes.
  assert.equal(out[0].personId, 'p-1');
});

test('a person enrolled with no photo is not offered', () => {
  // The record exists, but no camera can match it. Whitelisting them would
  // read as access granted while the detector goes on seeing a stranger.
  const out = suggestPeople({ faces: [face({ name: 'No Photo Yet', images: 0 })] });
  assert.deepEqual(out, []);
  assert.equal(suggestPeople({ faces: [face({ images: undefined })] }).length, 0);
  assert.equal(suggestPeople({ faces: [face({ images: 1 })] }).length, 1);
});

test('nothing a suggestion carries can change what a whitelist entry saves', () => {
  // StepAccess builds `{ id, name, role }` from the clicked suggestion. An id
  // would surface a UUID as "ID …" in a panel written for a guard; the AI's
  // role ('staff') is not one of the zone's roles ('IT Dept', …) and would
  // look set while granting nothing.
  const out = suggestPeople({
    boxes: [box({ name: 'Asha Rao' })],
    faces: [face({ person_id: 'p-9', name: 'Ravi Kumar', role: 'staff' })],
  });
  for (const s of out) {
    assert.equal(s.id, '');
    assert.equal(s.role, undefined);
  }
});

test('names differing only in case are one person, not two rows', () => {
  const out = suggestPeople({
    boxes: [box({ name: 'ravi kumar' })],
    faces: [face({ name: 'Ravi Kumar' })],
  });
  assert.equal(out.length, 1);
});

test('a missing, empty or malformed answer leaves the page working', () => {
  // The frame is there long before the watchlist request lands, and the
  // request may never land at all.
  for (const args of [undefined, {}, { boxes: null, faces: null }, { faces: [null, {}, { name: '   ' }] }]) {
    assert.deepEqual(suggestPeople(args), []);
  }
  assert.deepEqual(names(suggestPeople({ boxes: [box()], faces: undefined })), ['Ravi Kumar']);
});

test('the note names which half is missing, and never tells the operator the page is broken', () => {
  assert.equal(enrolledNote(null), '');
  for (const kind of ['access', 'failed']) {
    const note = enrolledNote(kind);
    assert.match(note, /recognised on camera are still offered/);
    assert.match(note, /type any name/);
  }
  // A 403 is not an outage: the account has no face watchlist, and waiting
  // will not change that.
  assert.match(enrolledNote('access'), /face watchlist/);
});
