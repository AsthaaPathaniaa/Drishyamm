/**
 * Tests for the presence model. Node's built-in runner:
 *   node --test src/modules/person-tracking/presence/presence-model.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { groupStops } from '../live-session.js';
import {
  BREAK_GAP_SEC,
  NO_SITE,
  SERIES_SLOTS,
  PRESENCE_GAP_SEC,
  buildPresence,
  countBreaks,
  dayAxis,
  dayKey,
  sampleFilmstrip,
} from './presence-model.js';

// A local 9am so the generated day is one calendar day in every time zone.
const DAY_START = new Date(2026, 10, 5, 9, 0, 0).getTime();

let seq = 0;
function cand(tMs, { cam = 'cam-a', sim = 0.5, track = null } = {}) {
  seq += 1;
  return {
    appearance_id: `a${seq}`,
    camera_id: cam,
    camera_code: cam === 'cam-a' ? 'GATE-01' : 'DOOR-02',
    camera_name: cam === 'cam-a' ? 'Main Gate' : 'Back Door',
    track_id: track,
    occurred_at: new Date(tMs).toISOString(),
    similarity: sim,
    snapshot_uri: `s3://crop/${seq}.jpg`,
  };
}

// Mirrors the service's cluster.collapse() / _finalise() so a test can turn
// records into sightings the same way the API would. groupStops() is the rule
// the live store already shares with journey/cluster.py.
function collapse(candidates, windowSec) {
  return groupStops(candidates, windowSec).map((stop, i) => {
    const best = stop.reduce((a, c) => ((c.similarity || 0) > (a.similarity || 0) ? c : a), stop[0]);
    const times = stop.map((c) => Date.parse(c.occurred_at));
    return {
      sighting_id: `s${i}`,
      camera_id: best.camera_id,
      camera_code: best.camera_code,
      camera_name: best.camera_name,
      started_at: new Date(Math.min(...times)).toISOString(),
      ended_at: new Date(Math.max(...times)).toISOString(),
      best_snapshot_uri: best.snapshot_uri,
      best_similarity: best.similarity,
      candidate_count: stop.length,
    };
  });
}

/**
 * One person at one camera for a working day: the face is matchable every few
 * seconds, drops out for about a minute whenever they turn away, and is gone
 * for twenty minutes four times (the real breaks).
 */
function workingDay(target = 5000) {
  const RECORD_EVERY = 5;
  const RUN_SEC = 120;        // matchable spell
  const AWAY_SEC = 60;        // turned away: longer than the 30 s default, shorter than 300
  const LONG_BREAK_SEC = 1200;
  const longBreakAfterRun = [40, 80, 120, 160];   // four real absences
  const out = [];
  let t = DAY_START;
  let run = 0;
  while (out.length < target) {
    for (let s = 0; s < RUN_SEC && out.length < target; s += RECORD_EVERY) {
      out.push(cand(t + s * 1000, { sim: s === 60 ? 0.9 : 0.5 }));
    }
    t += RUN_SEC * 1000;
    run += 1;
    t += (longBreakAfterRun.includes(run) ? LONG_BREAK_SEC : AWAY_SEC) * 1000;
  }
  return out;
}

// ── the premise, and the fix ─────────────────────────────────────────────────

test('the premise: the service default splits one day at one camera into hundreds of stops', () => {
  const day = workingDay();
  assert.ok(day.length >= 4900, `about 5,000 records, got ${day.length}`);
  // 30 s is journey/cluster.py's _DEFAULT_CLUSTER_WINDOW_SEC — what the page
  // used to get by sending no window at all.
  const stops = collapse(day, 30);
  assert.ok(stops.length > 100, `expected hundreds of stops at 30 s, got ${stops.length}`);
});

test('PRESENCE_GAP_SEC renders that same day as ten blocks or fewer, one snapshot each', () => {
  const day = workingDay();
  const sightings = collapse(day, PRESENCE_GAP_SEC);
  const model = buildPresence(sightings, day, { siteOf: () => 'Head office' });

  assert.ok(model.summary.blockCount <= 10, `expected <= 10 blocks, got ${model.summary.blockCount}`);
  assert.equal(model.summary.locationCount, 1);
  assert.equal(model.days.length, 1, 'one calendar day');
  assert.equal(model.days[0].cameras.length, 1);

  for (const b of model.blocks) {
    assert.ok(b.snapshotUri, 'every block has exactly one cover snapshot');
    // The whole point: a block stands for many records but shows one picture.
    assert.ok(b.records.length > 1);
    assert.ok(sampleFilmstrip(b.records).length < b.records.length);
  }
  // Every record reached a block — none silently dropped on the way in.
  assert.equal(model.blocks.reduce((n, b) => n + b.records.length, 0), day.length);
});

test('a block keeps the short absences inside it as breaks instead of splitting on them', () => {
  const day = workingDay();
  const model = buildPresence(collapse(day, PRESENCE_GAP_SEC), day, {});
  const totalBreaks = model.blocks.reduce((n, b) => n + b.breaks, 0);
  // The 60 s turn-aways are what used to split the day. They are now reported.
  assert.ok(totalBreaks > 100, `expected the turn-aways to survive as breaks, got ${totalBreaks}`);
});

// ── countBreaks ─────────────────────────────────────────────────────────────

test('a break is a gap longer than the threshold, not merely equal to it', () => {
  const at = (sec) => cand(DAY_START + sec * 1000);
  assert.equal(countBreaks([at(0), at(BREAK_GAP_SEC)]), 0);
  assert.equal(countBreaks([at(0), at(BREAK_GAP_SEC + 1)]), 1);
  assert.equal(countBreaks([at(0), at(100), at(200), at(201)]), 2);
});

test('fewer than two records cannot show a gap', () => {
  assert.equal(countBreaks([]), 0);
  assert.equal(countBreaks([cand(DAY_START)]), 0);
  assert.equal(countBreaks(undefined), 0);
});

test('breaks are counted in time order even when the records arrive unsorted', () => {
  const a = cand(DAY_START);
  const b = cand(DAY_START + 300_000);
  assert.equal(countBreaks([b, a]), 1);
});

// ── sampleFilmstrip ─────────────────────────────────────────────────────────

test('the filmstrip keeps the first and last frame whatever their match score', () => {
  const records = [
    cand(DAY_START, { sim: 0.31 }),
    cand(DAY_START + 300_000, { sim: 0.99 }),
    cand(DAY_START + 1_800_000, { sim: 0.32 }),
  ];
  const strip = sampleFilmstrip(records);
  assert.equal(strip[0].appearance_id, records[0].appearance_id);
  assert.equal(strip[strip.length - 1].appearance_id, records[2].appearance_id);
});

test('the filmstrip takes the best frame of each slice and repeats none', () => {
  // 30 minutes, a record a minute → 3 slices of 10 minutes.
  const records = Array.from({ length: 31 }, (_, i) =>
    cand(DAY_START + i * 60_000, { sim: i % 10 === 4 ? 0.9 : 0.4 }));
  const strip = sampleFilmstrip(records);
  const ids = strip.map((r) => r.appearance_id);
  assert.equal(new Set(ids).size, ids.length, 'no frame appears twice');
  assert.ok(strip.length <= 6, `a 30-minute stay is a short strip, got ${strip.length}`);
  assert.deepEqual(ids, [...ids].sort((a, b) =>
    Date.parse(records.find((r) => r.appearance_id === a).occurred_at)
    - Date.parse(records.find((r) => r.appearance_id === b).occurred_at)), 'time order');
  // 0.9 scorers sit at minutes 4, 14, 24 — the pick of their slice.
  assert.ok(ids.includes(records[4].appearance_id));
  assert.ok(ids.includes(records[14].appearance_id));
});

test('a stay of one or two frames is its own filmstrip', () => {
  const one = [cand(DAY_START)];
  assert.equal(sampleFilmstrip(one).length, 1);
  assert.equal(sampleFilmstrip([]).length, 0);
});

// ── grouping ────────────────────────────────────────────────────────────────

test('blocks group by day, oldest first, with every camera on the same day', () => {
  const recs = [
    cand(DAY_START, { cam: 'cam-a' }),
    cand(DAY_START + 10_000, { cam: 'cam-a' }),
    cand(DAY_START + 86_400_000, { cam: 'cam-a' }),      // next day, same camera
    cand(DAY_START + 20_000, { cam: 'cam-b' }),
  ];
  const sightings = collapse(recs, PRESENCE_GAP_SEC);
  const model = buildPresence(sightings, recs, {
    siteOf: (s) => (s.camera_code === 'GATE-01' ? 'Head office' : 'Warehouse'),
  });
  assert.equal(model.days.length, 2);
  assert.ok(model.days[0].day < model.days[1].day, 'days read oldest first');
  // Day one holds both cameras: that is the whole point of grouping by day.
  assert.deepEqual(model.days[0].cameras.map((c) => c.cameraLabel), ['Main Gate', 'Back Door']);
  assert.deepEqual(model.days[1].cameras.map((c) => c.cameraLabel), ['Main Gate']);
  assert.equal(model.summary.locationCount, 2);
  assert.equal(model.summary.dayCount, 2);
});

test("a day's stays read in the order they happened, across cameras", () => {
  const recs = [
    cand(DAY_START, { cam: 'cam-a' }),                   // gate first
    cand(DAY_START + 3_600_000, { cam: 'cam-b' }),       // back door an hour later
    cand(DAY_START + 7_200_000, { cam: 'cam-a' }),       // back at the gate
  ];
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  assert.deepEqual(
    model.days[0].blocks.map((b) => b.cameraLabel),
    ['Main Gate', 'Back Door', 'Main Gate'],
  );
  // A camera keeps one colour slot wherever it reappears in the day.
  const slots = new Map(model.days[0].blocks.map((b) => [b.cameraLabel, b.colorIndex]));
  assert.equal(slots.get('Main Gate'), 0);
  assert.equal(slots.get('Back Door'), 1);
});

test('a camera with no site still names its stays, and the site count ignores it', () => {
  const recs = [cand(DAY_START, { cam: 'cam-a' }), cand(DAY_START, { cam: 'cam-b' })];
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {
    siteOf: (s) => (s.camera_code === 'DOOR-02' ? 'Warehouse' : null),
  });
  assert.deepEqual(model.days[0].cameras.map((c) => c.site).sort(), [NO_SITE, 'Warehouse']);
  // One real site: NO_SITE is a gap in setup, not a place to count.
  assert.equal(model.summary.siteCount, 1);
});

test('colour slots run out rather than repeat: the fifth camera shares the neutral one', () => {
  const recs = [];
  for (let i = 0; i < 6; i += 1) recs.push(cand(DAY_START + i * 3_600_000, { cam: `cam-${i}` }));
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  const slots = model.days[0].blocks.map((b) => b.colorIndex);
  assert.deepEqual(slots.slice(0, SERIES_SLOTS), [0, 1, 2, 3]);
  // Not 0 again: cycling would show two different cameras in one colour and
  // claim they were the same place.
  assert.deepEqual(slots.slice(SERIES_SLOTS), [-1, -1]);
});

test('total time seen adds the stays up and does not count the hours away', () => {
  const recs = [
    cand(DAY_START), cand(DAY_START + 60_000),                       // 60 s stay
    cand(DAY_START + 7_200_000), cand(DAY_START + 7_230_000),        // 30 s stay, 2 h later
  ];
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  assert.equal(model.summary.blockCount, 2);
  assert.equal(model.summary.totalSeenSec, 90);
  // The span is two hours; reporting that as "time seen" would be a lie.
  assert.equal(model.summary.lastSeenMs - model.summary.firstSeenMs, 7_230_000);
});

test('a record is assigned to the block whose span contains it', () => {
  const recs = [cand(DAY_START), cand(DAY_START + 10_000), cand(DAY_START + 7_200_000)];
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  const [early, late] = model.blocks.sort((a, b) => a.startMs - b.startMs);
  assert.equal(early.records.length, 2);
  assert.equal(late.records.length, 1);
  assert.equal(late.breaks, 0);
  assert.equal(late.durationSec, 0, 'a single-frame stay has no measurable length');
});

test('demo sightings carry their own crop and survive with no raw records', () => {
  const model = buildPresence([{
    sighting_id: 'demo-0',
    camera_id: 'demo-cam',
    camera_code: 'Main Gate',
    started_at: new Date(DAY_START).toISOString(),
    ended_at: new Date(DAY_START + 41_000).toISOString(),
    best_similarity: 0.94,
    cover: 'data:image/png;base64,xx',
  }], [], {});
  const block = model.blocks[0];
  assert.equal(block.cover, 'data:image/png;base64,xx');
  assert.equal(block.records.length, 0);
  assert.equal(block.breaks, 0);
  assert.equal(block.durationSec, 41);
  assert.equal(model.summary.recordCount, 0);
  assert.equal(sampleFilmstrip(block.records).length, 0);
});

test('nothing to show returns null rather than an empty shell', () => {
  assert.equal(buildPresence([], []), null);
  assert.equal(buildPresence(null, null), null);
  // A sighting with an unparseable time is not a block.
  assert.equal(buildPresence([{ sighting_id: 'x', camera_id: 'c', started_at: 'never' }], []), null);
});

test('a sighting that ends before it starts is treated as a single instant', () => {
  const model = buildPresence([{
    sighting_id: 'x', camera_id: 'c',
    started_at: new Date(DAY_START).toISOString(),
    ended_at: new Date(DAY_START - 5000).toISOString(),
    best_similarity: 0.5,
  }], []);
  assert.equal(model.blocks[0].durationSec, 0);
  assert.equal(model.summary.totalSeenSec, 0);
});

// ── axis and day key ────────────────────────────────────────────────────────

test('the day axis is hour-aligned and at least an hour wide', () => {
  const block = { startMs: new Date(2026, 10, 5, 9, 20).getTime(), endMs: new Date(2026, 10, 5, 9, 25).getTime() };
  const axis = dayAxis([block]);
  assert.equal(axis.startMs, new Date(2026, 10, 5, 9, 0).getTime());
  assert.equal(axis.endMs, new Date(2026, 10, 5, 10, 0).getTime());
  assert.ok(axis.endMs - axis.startMs >= 3600_000);
});

test('an instant on the hour still gets an hour of axis to be drawn on', () => {
  const t = new Date(2026, 10, 5, 9, 0).getTime();
  const axis = dayAxis([{ startMs: t, endMs: t }]);
  assert.equal(axis.endMs - axis.startMs, 3600_000);
});

test('the day key is the local calendar day', () => {
  assert.equal(dayKey(new Date(2026, 10, 5, 23, 30).getTime()), '2026-11-05');
  assert.equal(dayKey(new Date(2026, 0, 1, 0, 1).getTime()), '2026-01-01');
});
