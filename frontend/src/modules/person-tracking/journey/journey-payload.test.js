import { test } from 'node:test';
import assert from 'node:assert/strict';

import { EMPTY_JOURNEY, normalizeJourney } from './journey-payload.js';
import { buildNodes, terminalNodes } from './journey-model.js';

/** A stop as /journey/map sends them. */
const stop = (over = {}) => ({
  label: 'Main Gate - CAM 01',
  camera_code: 'cam-a',
  zone: 'Entry',
  first_seen_at: '2026-12-16T10:14:00Z',
  last_seen_at: '2026-12-16T10:14:34Z',
  duration_sec: 34,
  ...over,
});

test('a failed call leaves no route at all — not a sample one', () => {
  // This is the whole point. The page used to paint four stops through a
  // building whenever the call failed; those stops are movement that never
  // happened, on the one page read to establish that someone moved.
  assert.deepEqual(EMPTY_JOURNEY.stops, []);
  assert.equal(EMPTY_JOURNEY.subject, null);
  assert.deepEqual(EMPTY_JOURNEY.timeline, []);
  // Nothing derives a card, a timeline end or a "last seen" from it either.
  const nodes = buildNodes(EMPTY_JOURNEY.stops);
  assert.deepEqual(nodes, []);
  const { first, last } = terminalNodes(nodes);
  assert.equal(first, null);
  assert.equal(last, null);
});

test('no camera, zone or time from the old sample survives anywhere in the empty state', () => {
  // The sample's stops were real-looking deployment nouns: "Server Room -
  // CAM 12", "Restricted", "10:14 AM". A screenshot of the empty page must
  // contain none of them.
  const text = JSON.stringify(EMPTY_JOURNEY);
  for (const ghost of ['CAM 01', 'CAM 04', 'CAM 09', 'CAM 12', 'Reception', 'Server Room', 'Restricted', '10:14']) {
    assert.ok(!text.includes(ghost), `the empty journey still mentions ${ghost}`);
  }
});

test('a real response is passed through as itself', () => {
  const data = {
    subject: { id: 'p1', full_name: 'Ravi Kumar' },
    summary: { events: 2, alerts: 0 },
    stops: [stop(), stop({ label: 'Lobby - CAM 02', camera_code: 'cam-b' })],
    timeline: [{ at: '2026-12-16T10:14:00Z' }],
  };
  const out = normalizeJourney(data);
  assert.equal(out.subject.full_name, 'Ravi Kumar');
  assert.equal(out.stops.length, 2);
  assert.equal(out.summary.events, 2);
  assert.equal(out.timeline.length, 1);
});

test('a person with no sightings does not borrow the demo person or demo times', () => {
  // The normaliser used to fall back to the sample subject and spread the
  // sample summary under the real one, so this exact response — a successful
  // call for somebody the cameras never saw — came out as the demo face,
  // the demo name and "10:14 AM – Live now, 15 min". No error, no chip:
  // fabricated times presented as an answer.
  const out = normalizeJourney({ subject: null, summary: {}, stops: [], timeline: [] });
  assert.equal(out.subject, null);
  assert.equal(out.summary.first_seen_label, undefined);
  assert.equal(out.summary.last_seen_label, undefined);
  assert.equal(out.summary.total_duration_label, undefined);
  assert.deepEqual(out.stops, []);
});

test('a malformed or empty answer cannot crash the page, and still shows no route', () => {
  for (const data of [undefined, null, {}, { stops: null }, { stops: 'four' }, { summary: 'none' }]) {
    const out = normalizeJourney(data);
    assert.ok(Array.isArray(out.stops), `stops not an array for ${JSON.stringify(data)}`);
    assert.equal(out.stops.length, 0);
    assert.ok(Array.isArray(out.timeline));
    assert.equal(typeof out.summary, 'object');
    assert.equal(out.subject, null);
  }
});

test('the summary comes from the service alone: a stale one is replaced, not merged', () => {
  // `summary` is the headline above the chain. Merging a previous answer's
  // summary under a new one leaves an alert count from the person before.
  const out = normalizeJourney({ summary: { alerts: 0 }, stops: [stop()] });
  assert.deepEqual(out.summary, { alerts: 0 });
});
