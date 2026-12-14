/**
 * BOTH SIDES OF THE ZONE WRITE, in one process.
 *
 * A zone pushed to a camera carries `kind` -- 'guard' or 'counting' -- so a
 * reader can tell a no-entry zone from a counting area without looking it up
 * by id from somewhere else. Two functions decide whether that field exists:
 *
 *   cameraPayload   (here)                       PUTS the kind on the polygon
 *   sanitiseZones   (backend/src/utils)          lets it through the write
 *
 * `sanitiseZones` rebuilds every zone from a named field list and drops
 * everything else, so the field dies at the write unless it is named there. A
 * test on either side alone cannot see that: the editor's test would prove the
 * kind is sent and the backend's that a kind is kept, while the product dropped
 * it in between. That is exactly how the last format change cost this product a
 * silent restricted-zone engine for months (backend/src/utils/overlayFrame.js).
 *
 * So this file asserts an EQUALITY ACROSS THE BOUNDARY: a payload built by the
 * real editor function, put through the real validator, comes back with the
 * kind it went in with. Both implementations are imported -- no copy of either
 * rule lives here, because a copy pins the copy.
 *
 * WHY THE TEST IS ON THIS SIDE. `node --test` cannot load ai.controller.js (it
 * reaches express, the models and the env), so the validator lives in a module
 * with nothing behind it and is imported directly. It is still the function the
 * endpoint calls: the controller requires the same file and re-exports it.
 *
 * NOT TESTED HERE, because it is not this field's job: that anything ARMS. The
 * kind is a display copy of the server's `alertOnEntry` row and may be stale --
 * see the note beside the field in zoneSanitise.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cameraPayload, normalizeZones } from './zone-model.js';
import { alarmsOnEntry } from './zone-setup/access-data.js';
import { COUNTING, GUARD } from './zone-setup/zone-kind.js';
// The backend's real validator. A CommonJS file with no requires of its own,
// which is why it can be loaded from here at all.
import { sanitiseZones } from '../../../../backend/src/utils/zoneSanitise.js';

const BOX = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]];

/** One saved zone on camera '7', in the mode given. */
const saved = (mode) => normalizeZones({
  'zone-1': {
    id: 'zone-1',
    name: 'Server room',
    cameras: ['7'],
    boundaries: { 7: BOX },
    ...(mode ? { access: { mode } } : {}),
  },
});

/** The write: what the editor pushes, as the endpoint stores it. */
const written = (zones) => sanitiseZones(cameraPayload(zones, '7').zones);

test('a guard zone round trips: the kind the editor sends is the kind that is stored', () => {
  const zones = saved('lockout');
  // THE PREMISE FIRST. If this zone did not alarm, the assertion below would
  // pass on a counting zone agreeing with itself and prove nothing.
  assert.equal(alarmsOnEntry(zones['zone-1']), true, 'the premise: this zone alarms on entry');

  const [sent] = cameraPayload(zones, '7').zones;
  assert.equal(sent.kind, GUARD);

  const [stored] = written(zones);
  assert.equal(stored.kind, GUARD, 'the write dropped the kind the editor sent');
  assert.equal(stored.kind, sent.kind);
});

test('a counting zone round trips too, so the field is carried rather than assumed', () => {
  const zones = saved('public');
  assert.equal(alarmsOnEntry(zones['zone-1']), false, 'the premise: this zone only counts');

  const [sent] = cameraPayload(zones, '7').zones;
  assert.equal(sent.kind, COUNTING);
  assert.equal(written(zones)[0].kind, COUNTING);
});

test('an ABSENT kind arrives as counting -- every zone already pushed has none', () => {
  // Not a zone the editor can build today: it is the shape of every zone saved
  // before this field existed, replayed through the write. Defaulting it to
  // 'guard' would relabel every counting area in the product on deploy.
  const [stored] = sanitiseZones([{ id: 'zone-old', name: 'Lobby', points: BOX }]);
  assert.equal(stored.kind, COUNTING);
});

test('a nonsense kind arrives as counting, rather than being passed through', () => {
  // Anything the field is not: an unknown word, the wrong type, the right word
  // in the wrong case. A value nobody recognises must not reach a screen that
  // will try to read it, and 'guard' is never the guess.
  for (const kind of ['sentry', 'Guard', 'GUARD', '', 0, 1, true, null, {}, ['guard']]) {
    const [stored] = sanitiseZones([{ id: 'z', name: 'Lobby', points: BOX, kind }]);
    assert.equal(stored.kind, COUNTING, `${JSON.stringify(kind)} was passed through`);
  }
});

test('the kind is the only field the write gained: the detector sees the same shape otherwise', () => {
  // A guard against this change widening the pushed zone by accident. The
  // detector parses these keys (ai/head-count/src/headcount/zones.py) and the
  // contract fixture pins them for all three languages.
  const [stored] = written(saved('lockout'));
  assert.deepEqual(Object.keys(stored).sort(), ['enabled', 'id', 'kind', 'name', 'points']);
});
