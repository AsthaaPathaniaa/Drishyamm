/**
 * Tests for the Alerts list's grouping (alert-grouping.js).
 *
 * Runs on Node's built-in test runner (`npm test`). alert-grouping.js has no
 * imports, which is why the grouping lives beside the page rather than inside
 * it.
 *
 * Two of these assert a PREMISE rather than the feature, because the feature
 * is only safe while the premise holds: that an unknown face carries no person
 * id and so can never be grouped, and that grouping is a view — the number of
 * underlying sightings is the same before and after.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { groupAlerts, groupSummary, personIdOf } from './alert-grouping.js';

const AASTHA = '3f0a1b2c-1111-4aaa-8bbb-000000000001';
const RAVI = '3f0a1b2c-2222-4aaa-8bbb-000000000002';

const at = (hhmm) => new Date(`2026-12-31T${hhmm}:00+05:30`);

let seq = 0;
/** One sighting, in the `{ raw, vm }` shape the page holds. */
function sighting({ person = null, name = null, time = '16:10', camera = 'Gate', severity = 'critical' } = {}) {
  seq += 1;
  const when = at(time);
  return {
    raw: {
      id: `evt-${String(seq).padStart(3, '0')}`,
      severity,
      ts: when.toISOString(),
      monitorId: camera.toLowerCase(),
      payload: { personId: person, matchedName: name },
    },
    vm: { when, cameraLabel: camera, subject: name || 'Unrecognised person', tone: 'critical' },
  };
}

const clock = (d) => d.toLocaleTimeString('en-GB', {
  hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata',
});

/** Every sighting handed in comes back inside exactly one group. */
const totalMembers = (groups) => groups.reduce((n, g) => n + g.members.length, 0);

test('three sightings of one named person inside the gap make one group of three', () => {
  const items = [
    sighting({ person: AASTHA, name: 'Aastha', time: '16:18', camera: 'Office' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:14', camera: 'Lobby' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:10', camera: 'Gate' }),
  ];

  const groups = groupAlerts(items);

  assert.equal(groups.length, 1);
  const [g] = groups;
  assert.equal(g.count, 3);
  assert.equal(g.grouped, true);
  assert.equal(g.person, 'Aastha');
  assert.equal(g.personId, AASTHA);
  // The distinct cameras, in the order they were first seen — which is
  // chronological, not the order the newest-first page lists them in.
  assert.deepEqual(g.cameras, ['Gate', 'Lobby', 'Office']);
  assert.equal(clock(g.firstTs), '16:10');
  assert.equal(clock(g.lastTs), '16:18');
  assert.equal(g.severity, 'critical');
  assert.equal(totalMembers(groups), 3);
});

test('a fourth sighting 20 minutes later starts a second visit', () => {
  const items = [
    sighting({ person: AASTHA, name: 'Aastha', time: '16:38', camera: 'Gate' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:18', camera: 'Office' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:14', camera: 'Lobby' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:10', camera: 'Gate' }),
  ];

  const groups = groupAlerts(items);

  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.count), [1, 3]);
  // The 20-minute gap is past the 15-minute default, and the group order
  // follows the page's order: the newest sighting's group comes first.
  assert.equal(clock(groups[0].firstTs), '16:38');
  assert.equal(clock(groups[1].lastTs), '16:18');
  assert.equal(totalMembers(groups), 4);
});

test('the visit gap is a parameter, not a constant', () => {
  const items = [
    sighting({ person: AASTHA, name: 'Aastha', time: '16:38' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:10' }),
  ];

  // 28 minutes apart: two visits at the 15-minute default, one at 30 minutes.
  assert.equal(groupAlerts(items).length, 2);
  assert.equal(groupAlerts(items, { gapSec: 1800 }).length, 1);
  // A gap of zero groups nothing, and still loses no sighting.
  const none = groupAlerts(items, { gapSec: 0 });
  assert.equal(none.length, 2);
  assert.equal(totalMembers(none), 2);
});

test('three unknown sightings make three groups of one', () => {
  const items = [
    sighting({ person: null, time: '16:18', camera: 'Office' }),
    sighting({ person: null, time: '16:14', camera: 'Lobby' }),
    sighting({ person: null, time: '16:10', camera: 'Gate' }),
  ];

  const groups = groupAlerts(items);

  // An unknown face has only a per-camera track, so two unknown sightings on
  // two cameras can never safely be called one person.
  assert.equal(groups.length, 3);
  for (const g of groups) {
    assert.equal(g.count, 1);
    assert.equal(g.grouped, false);
    assert.equal(g.personId, null);
    assert.equal(g.person, null);
  }
  assert.equal(totalMembers(groups), 3);
});

test('an unknown is never grouped with another unknown on the SAME camera either', () => {
  // The tempting shortcut: same camera, seconds apart, so "obviously" one
  // person. It is not — and track id, bbox and spatial cell are the three ways
  // this gets got wrong, so none of them is read.
  const items = [
    sighting({ person: null, time: '16:10', camera: 'Gate' }),
    sighting({ person: null, time: '16:10', camera: 'Gate' }),
  ];
  items[0].raw.trackId = 't001';
  items[1].raw.trackId = 't001';
  items[0].raw.bbox = [10, 10, 50, 50];
  items[1].raw.bbox = [10, 10, 50, 50];

  assert.equal(groupAlerts(items).length, 2);
});

test('two different people in the same minutes stay two groups', () => {
  const items = [
    sighting({ person: RAVI, name: 'Ravi', time: '16:16', camera: 'Lobby' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:14', camera: 'Lobby' }),
    sighting({ person: RAVI, name: 'Ravi', time: '16:12', camera: 'Gate' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:10', camera: 'Gate' }),
  ];

  const groups = groupAlerts(items);

  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.person), ['Ravi', 'Aastha']);
  assert.equal(totalMembers(groups), 4);
});

test('a head-count breach is not a person, however its dedup subject reads', () => {
  // backend/src/routes/internal.routes.js writes `personId: 'cam:<monitorId>'`
  // on an occupancy breach, with matchedName "14 people (limit 10)". Grouped
  // on that, every breach on one camera becomes one "visit" by a person named
  // after the count.
  const items = [
    sighting({ person: 'cam:gate-01', name: '14 people (limit 10)', time: '16:12', camera: 'Gate', severity: 'warning' }),
    sighting({ person: 'cam:gate-01', name: '12 people (limit 10)', time: '16:10', camera: 'Gate', severity: 'warning' }),
  ];

  assert.equal(personIdOf(items[0]), null);
  const groups = groupAlerts(items);
  assert.equal(groups.length, 2);
  for (const g of groups) assert.equal(g.person, null);
});

test('a vehicle watchlist match is not a person either', () => {
  // backend/src/routes/internal.routes.js writes `personId: 'plate:<plate>'`
  // on a watchlist hit, with matchedName set to the plate, so the alert engine
  // can fold a car idling at a barrier into one open row. Grouped on that, a
  // car crossing two cameras would be shown as a visit by a person called
  // MH12AB1234.
  const items = [
    sighting({ person: 'plate:MH12AB1234', name: 'MH12AB1234', time: '16:12', camera: 'Lobby' }),
    sighting({ person: 'plate:MH12AB1234', name: 'MH12AB1234', time: '16:10', camera: 'Gate' }),
  ];

  assert.equal(personIdOf(items[0]), null);
  const groups = groupAlerts(items);
  assert.equal(groups.length, 2);
  for (const g of groups) assert.equal(g.person, null);
});

test('a person id of "unknown" or an empty string is not an identity', () => {
  assert.equal(personIdOf(sighting({ person: 'unknown' })), null);
  assert.equal(personIdOf(sighting({ person: '  ' })), null);
  assert.equal(personIdOf(sighting({ person: null })), null);
  assert.equal(personIdOf(sighting({ person: AASTHA })), AASTHA);
  assert.equal(personIdOf(null), null);
});

test('grouping is a VIEW: no sighting is merged away, whichever way it is sorted', () => {
  const build = () => [
    sighting({ person: AASTHA, name: 'Aastha', time: '16:18', camera: 'Office' }),
    sighting({ person: null, time: '16:16', camera: 'Lobby' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:14', camera: 'Lobby' }),
    sighting({ person: RAVI, name: 'Ravi', time: '16:12', camera: 'Gate' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:10', camera: 'Gate' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '15:30', camera: 'Gate' }),
  ];

  const newestFirst = build();
  const oldestFirst = [...build()].reverse();

  const a = groupAlerts(newestFirst);
  const b = groupAlerts(oldestFirst);

  // Six sightings in, six sightings out, both ways round.
  assert.equal(totalMembers(a), 6);
  assert.equal(totalMembers(b), 6);
  // And every original row is still reachable inside exactly one group.
  const ids = (groups) => groups.flatMap((g) => g.members.map((m) => m.raw.id)).sort();
  assert.deepEqual(ids(a), newestFirst.map((i) => i.raw.id).sort());
  // The split is the same regardless of sort order: Aastha's 15:30 sighting is
  // its own visit, her 16:10–16:18 three are one, Ravi is one, the unknown is
  // one — four groups either way.
  assert.equal(a.length, 4);
  assert.equal(b.length, 4);
});

test('a group takes the severity of its most severe member, and reads from it', () => {
  const items = [
    sighting({ person: AASTHA, name: 'Aastha', time: '16:14', camera: 'Lobby', severity: 'info' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:10', camera: 'Gate', severity: 'critical' }),
  ];

  const [g] = groupAlerts(items);

  assert.equal(g.severity, 'critical');
  // A row renders from its most severe member, so a critical sighting is never
  // shown behind an informational headline.
  assert.equal(g.lead.raw.severity, 'critical');
});

test('the summary line is one an operator can say out loud', () => {
  const items = [
    sighting({ person: AASTHA, name: 'Aastha', time: '16:18', camera: 'Office' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:14', camera: 'Lobby' }),
    sighting({ person: AASTHA, name: 'Aastha', time: '16:10', camera: 'Gate' }),
  ];

  const [g] = groupAlerts(items);
  assert.equal(groupSummary(g, clock), '3 sightings, Gate + Lobby + Office, 16:10–16:18');

  // A single sighting reads without a range.
  const [one] = groupAlerts([sighting({ person: RAVI, name: 'Ravi', time: '16:10', camera: 'Gate' })]);
  assert.equal(groupSummary(one, clock), '1 sightings, Gate, 16:10');
});

test('an empty or junk list produces no groups rather than throwing', () => {
  assert.deepEqual(groupAlerts([]), []);
  assert.deepEqual(groupAlerts(null), []);
  assert.deepEqual(groupAlerts([null, undefined]), []);
});
