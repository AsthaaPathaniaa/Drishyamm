import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COUNTING, SOLO_PREFIX, areaCoverage, isSolo, membershipPayload, needsReview, soloKey,
} from './coverage.js';

/** A SpaceCamera row, as the API returns one. */
const member = (cameraId, overlapGroup = null, extra = {}) => ({
  cameraId, overlapGroup, weight: 1.0, enabled: true, ...extra,
});

// ── the premise ─────────────────────────────────────────────────────────────

test('a unique group key counts as its own group, exactly as NULL does', () => {
  // The whole no-migration argument rests on this: fuse.js groups by
  // overlapGroup and treats NULL as `solo:<monitorId>`, so a key only this
  // camera holds must behave the same way. If it ever stopped doing so, every
  // "reviewed, stands alone" camera would silently start being merged.
  const solo = areaCoverage([member('a', soloKey('a')), member('b', soloKey('b'))]);
  assert.equal(solo.groups.length, 2, 'two solo keys are two groups');
  assert.deepEqual(solo.groups.map((g) => g.overlapping), [false, false]);

  const nulls = areaCoverage([member('a'), member('b')]);
  assert.equal(nulls.groups.length, 2, 'two NULLs are also two groups');
  assert.deepEqual(nulls.groups.map((g) => g.overlapping), [false, false]);
});

// ── the three states NULL used to flatten into one ──────────────────────────

test('nobody has looked yet reads as not reviewed, not as no overlap', () => {
  const c = areaCoverage([member('a'), member('b')]);
  assert.equal(c.state, COUNTING.NOT_REVIEWED);
  assert.equal(c.reviewed, false);
});

test('looked at, and they do overlap', () => {
  const c = areaCoverage([member('a', 'desk'), member('b', 'desk')]);
  assert.equal(c.state, COUNTING.COUNTED_ONCE);
  assert.equal(c.groups.length, 1);
  assert.deepEqual(c.groups[0].cameraIds, ['a', 'b']);
  assert.equal(c.groups[0].overlapping, true);
});

test('looked at, and nothing overlaps — adding up is the right answer', () => {
  const c = areaCoverage([member('a', soloKey('a')), member('b', soloKey('b'))]);
  assert.equal(c.state, COUNTING.NO_OVERLAP, 'an answer, not an outstanding question');
  assert.equal(c.reviewed, true);
});

test('a half-answered area is still unanswered', () => {
  // One camera declared, one untouched. Reporting this as reviewed would hide
  // the very camera the operator has not got to yet.
  const c = areaCoverage([member('a', 'desk'), member('b', 'desk'), member('c')]);
  assert.equal(c.state, COUNTING.NOT_REVIEWED);
  assert.equal(c.reviewed, false);
});

test('one camera is asked nothing: it cannot double-count itself', () => {
  assert.equal(areaCoverage([member('a')]).state, COUNTING.NOT_NEEDED);
  assert.equal(areaCoverage([]).state, COUNTING.NOT_NEEDED);
  assert.equal(areaCoverage(null).state, COUNTING.NOT_NEEDED);
});

// ── grouping ────────────────────────────────────────────────────────────────

test('two overlapping pairs in one hall stay two pairs', () => {
  const c = areaCoverage([
    member('a', 'east'), member('b', 'east'),
    member('c', 'west'), member('d', 'west'),
  ]);
  assert.equal(c.state, COUNTING.COUNTED_ONCE);
  assert.equal(c.groups.length, 2);
  assert.deepEqual(c.groups.map((g) => g.cameraIds), [['a', 'b'], ['c', 'd']]);
});

test('unreviewed cameras are never pooled with each other', () => {
  // Three unanswered cameras are three open questions, not one group of three
  // that the page has decided see the same ground.
  const c = areaCoverage([member('a'), member('b'), member('c')]);
  assert.equal(c.groups.length, 3);
  assert.ok(c.groups.every((g) => g.overlapping === false));
});

test('group order follows the member list, not group size', () => {
  // Ranking by size would reshuffle the rows whenever a camera moved, so the
  // same area would read differently on two visits.
  const c = areaCoverage([
    member('solo', 'gate'),
    member('a', 'desk'), member('b', 'desk'),
  ]);
  assert.deepEqual(c.groups.map((g) => g.key), ['gate', 'desk']);
});

test('a disabled camera is left out, because the count leaves it out', () => {
  // fuse.js filters `enabled !== false` before it groups. An area whose only
  // overlapping pair is switched off is not counting them once — it is not
  // counting them at all, and the tab must not claim a fix that is not in force.
  const c = areaCoverage([
    member('a', 'desk'), member('b', 'desk', { enabled: false }),
  ]);
  assert.equal(c.cameraCount, 1);
  assert.equal(c.state, COUNTING.NOT_NEEDED, 'one live camera, nothing to tell apart');
});

// ── the banner ──────────────────────────────────────────────────────────────

test('only areas with a real question outstanding are counted for review', () => {
  const spaces = [
    { name: 'Reception', members: [member('a', 'desk'), member('b', 'desk')] },
    { name: 'Warehouse', members: [member('c'), member('d')] },
    { name: 'Server Room', members: [member('e')] },
    { name: 'Dock', members: [member('f', soloKey('f')), member('g', soloKey('g'))] },
  ];
  assert.deepEqual(needsReview(spaces).map((s) => s.name), ['Warehouse']);
});

// ── saving ──────────────────────────────────────────────────────────────────

test('saving writes a solo key for every camera left on its own', () => {
  const out = membershipPayload({ a: 'desk', b: 'desk', c: null }, [
    member('a'), member('b'), member('c'),
  ]);
  assert.deepEqual(out.map((m) => m.cameraId), ['a', 'b', 'c']);
  assert.equal(out[0].overlapGroup, 'desk');
  assert.equal(out[1].overlapGroup, 'desk');
  assert.ok(isSolo(out[2].overlapGroup), 'the unanswered one becomes an answer');
  assert.ok(out[2].overlapGroup.startsWith(SOLO_PREFIX));
});

test('a weight set through the API survives a save from this editor', () => {
  // The editor never shows `weight` — the partial-coverage correction. Writing
  // a default would quietly undo whatever an installer set, which is how a save
  // screen erases the settings it does not display.
  const out = membershipPayload({ a: 'desk' }, [member('a', null, { weight: 1.6 })]);
  assert.equal(out[0].weight, 1.6);
});

test('a camera with no stored weight is sent without one, not with 1.0', () => {
  // So the column keeps its own default rather than this screen asserting it.
  const out = membershipPayload({ a: 'desk' }, []);
  assert.equal('weight' in out[0], false);
});

test('a solo key stays inside the column it has to fit', () => {
  // space_cameras.overlap_group is STRING(32). A key longer than that is
  // truncated by MySQL, and two truncated keys can collide into one group —
  // which would merge two cameras nobody said overlap, hiding people.
  const key = soloKey('0f8a1c2e-4b5d-4f6a-9c8b-1d2e3f4a5b6c');
  assert.ok(key.length <= 32, `${key} is ${key.length} characters`);
  assert.ok(isSolo(key));
});
