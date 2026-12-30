/**
 * Tests for the presence model. Node's built-in runner:
 *   node --test src/modules/person-tracking/presence/presence-model.test.js
 */
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { groupStops } from '../live-session.js';
import { cameraLabelFor, resolveCamera } from '../camera-ref.js';
import { segmentTitle, cameraOf } from '../journey/journey-model.js';
import {
  BREAK_GAP_SEC,
  DAY_STARTS_AT_HOUR,
  NO_SITE,
  SAVE_DELAY_NOTICE_SEC,
  SERIES_SLOTS,
  PRESENCE_GAP_SEC,
  buildPresence,
  countBreaks,
  axisForDay,
  dayAxis,
  dayKey,
  dayStartMs,
  hoursIntoDay,
  mergeOverlapping,
  needsSiteNote,
  OVERLAP_MERGE_SEC,
  placeLabel,
  siteLine,
  sampleFilmstrip,
  saveDelaySec,
  windowEdge,
  WINDOW_EDGE_FRESH_SEC,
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

test('a minute-long turn-away is reported as a break', () => {
  // This assertion has been reversed twice, and the round trip is the point.
  //
  // Originally these ~60 s turn-aways WERE breaks. Then BREAK_GAP_SEC rose to
  // 240 to clear the cadence of a THROTTLED track -- one row every
  // APPEARANCE_MIN_INTERVAL_SEC (180) for a track already identified, whose
  // regular gaps would otherwise read as breaks for someone standing perfectly
  // still -- and this test was flipped to assert zero, recording that loss.
  //
  // The throttle then shipped disabled, and the raised threshold stayed. So the
  // loss was being paid with nothing bought: rows arrive every few seconds, a
  // quiet minute is a genuine absence, and the page said nothing about it.
  // BREAK_GAP_SEC is 60 again and the absences are visible again.
  //
  // What makes going back safe is that the pairing is now warned rather than
  // assumed: enabling the throttle without raising this is reported by
  // config_notes() and on /healthz. See test_settings_consistency.py.
  const day = workingDay();
  const model = buildPresence(collapse(day, PRESENCE_GAP_SEC), day, {});
  const totalBreaks = model.blocks.reduce((n, b) => n + b.breaks, 0);
  assert.ok(totalBreaks > 100,
    `the day's turn-aways are absences and must be reported: got ${totalBreaks}`);
  // The twenty-minute absences are NOT in that count: wider than
  // PRESENCE_GAP_SEC, they end the stay rather than marking a break inside it.
  assert.equal(model.blocks.length, 5, 'four real absences split the day into five stays');
});

test('an absence wider than the threshold is still a break, not a new stay', () => {
  // The other half: a gap in (BREAK_GAP_SEC, PRESENCE_GAP_SEC] is reported
  // inside one stay rather than splitting it -- 61-300 s with the threshold at
  // 60. A wider gap ends the stay, which is why the band has an upper edge.
  const day = [cand(DAY_START), cand(DAY_START + 250_000), cand(DAY_START + 255_000)];
  const model = buildPresence(collapse(day, PRESENCE_GAP_SEC), day, {});
  assert.equal(model.blocks.length, 1, 'a 250 s gap does not end the stay');
  assert.equal(model.blocks[0].breaks, 1);
});

// ── countBreaks ─────────────────────────────────────────────────────────────

test('a break is a gap longer than the threshold, not merely equal to it', () => {
  const at = (sec) => cand(DAY_START + sec * 1000);
  assert.equal(countBreaks([at(0), at(BREAK_GAP_SEC)]), 0);
  assert.equal(countBreaks([at(0), at(BREAK_GAP_SEC + 1)]), 1);
  // Sized off the threshold rather than hard-coded, so moving it does not
  // silently turn this into an assertion about nothing.
  const g = BREAK_GAP_SEC + 1;
  assert.equal(countBreaks([at(0), at(g), at(2 * g), at(2 * g + 1)]), 2);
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

// ── save delay ──────────────────────────────────────────────────────────────

test('a stay carries the time it became searchable', () => {
  const recs = [cand(DAY_START, { cam: 'cam-a' })];
  const sightings = collapse(recs, PRESENCE_GAP_SEC);
  sightings[0].saved_at = new Date(DAY_START + 4 * 60_000).toISOString();
  const block = buildPresence(sightings, recs).days[0].blocks[0];
  assert.equal(block.savedAtMs, DAY_START + 4 * 60_000);
  assert.equal(saveDelaySec(block), 240);
});

test('a lag within the notice threshold is not worth two times', () => {
  // The common case: the index is a few seconds behind. Showing "captured
  // 14:02 · appeared 14:02" would be noise on every card.
  const block = { startMs: DAY_START, savedAtMs: DAY_START + SAVE_DELAY_NOTICE_SEC * 1000 };
  assert.equal(saveDelaySec(block), null, 'exactly on the threshold stays quiet');
  assert.equal(saveDelaySec({ startMs: DAY_START, savedAtMs: DAY_START + 31_000 }), 31);
});

test('no recorded save time reads as nothing to report, not as no delay', () => {
  // Records written before the service logged save times. Treating a missing
  // value as zero would claim a delay of none, which is a different claim.
  const recs = [cand(DAY_START, { cam: 'cam-a' })];
  const block = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs).days[0].blocks[0];
  assert.equal(block.savedAtMs, null);
  assert.equal(saveDelaySec(block), null);
});

test('a camera clock ahead of ours is not reported as a negative delay', () => {
  assert.equal(saveDelaySec({ startMs: DAY_START, savedAtMs: DAY_START - 600_000 }), null);
});

// ── camera names ────────────────────────────────────────────────────────────

test('cameraNameOf names the camera, and its absence falls back to the sighting', () => {
  const recs = [cand(DAY_START, { cam: 'cam-a' }), cand(DAY_START + 10_000, { cam: 'cam-b' })];
  const sightings = collapse(recs, PRESENCE_GAP_SEC);
  // The premise: these sightings DO carry a camera_name, so a passing test
  // has to show the mapping overriding it rather than agreeing with it.
  assert.deepEqual(sightings.map((x) => x.camera_name), ['Main Gate', 'Back Door']);

  // Only GATE-01 is in the camera list; DOOR-02 was deleted or belongs to
  // another tenant, so it keeps the name the sighting arrived with.
  const model = buildPresence(sightings, recs, {
    cameraNameOf: (x) => (x.camera_code === 'GATE-01' ? 'Gate 2 (renamed)' : null),
  });
  assert.deepEqual(
    model.days[0].blocks.map((b) => b.cameraLabel),
    ['Gate 2 (renamed)', 'Back Door'],
  );
});

test('a sighting card cannot print a key as a camera name', () => {
  // Every screen that names a camera goes through the one resolver, so a stay
  // card is held to the same rule as a journey stop: a monitor id in the name
  // column is a key wearing a name's clothes and is not printed as a name.
  const ID = '04b149863bc7441cafee03b7';
  const recs = [cand(DAY_START, { cam: 'cam-a' })];
  const sightings = collapse(recs, PRESENCE_GAP_SEC).map((x) => ({ ...x, camera_name: ID }));

  const bare = buildPresence(sightings, recs);
  assert.equal(bare.days[0].blocks[0].cameraLabel, 'Unnamed camera');

  // And the page's own lookup is held to it too: a VMS row auto-created with
  // the monitor id in its name column used to go straight to the screen.
  const viaPage = buildPresence(sightings, recs, { cameraNameOf: () => ID });
  assert.equal(viaPage.days[0].blocks[0].cameraLabel, 'Unnamed camera');
  assert.equal(viaPage.days[0].blocks[0].cameras[0].cameraLabel, 'Unnamed camera');
});

test('with no resolvers a stay still names its camera and reads as site-less', () => {
  const recs = [cand(DAY_START, { cam: 'cam-a' })];
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs);
  assert.equal(model.days[0].blocks[0].cameraLabel, 'Main Gate');
  assert.equal(model.days[0].blocks[0].site, NO_SITE);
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

test('a two-day result puts first seen and last seen on different calendar days', () => {
  // These two were the strip of figures that printed a bare "09:02" and
  // "18:37" at the top of a three-day result as if they were one person's one
  // day. The strip is gone; the pair stays, because PresenceLine reads exactly
  // this comparison to decide whether to append "· more than one day" to the
  // counts, which is the one thing the result as a whole can honestly say
  // about its own span. If this ever came back same-day, a Monday-to-Wednesday
  // search would silently read as a single day again.
  const recs = [
    cand(DAY_START, { cam: 'cam-a' }),                   // Thu 09:00
    cand(DAY_START + 10_000, { cam: 'cam-a' }),
    cand(DAY_START + 2 * 86_400_000, { cam: 'cam-b' }),  // Sat 09:00, two days later
  ];
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  const { firstSeenMs, lastSeenMs } = model.summary;

  assert.equal(firstSeenMs, DAY_START, 'first seen is the earliest record in the result');
  assert.equal(lastSeenMs, DAY_START + 2 * 86_400_000, 'last seen is the latest, not the end of day one');
  assert.notEqual(dayKey(firstSeenMs), dayKey(lastSeenMs));
  // The component's own test, character for character.
  assert.notEqual(
    new Date(firstSeenMs).toDateString(),
    new Date(lastSeenMs).toDateString(),
    'the counts line would not say "more than one day" for a three-day span',
  );
  // dayCount is days the person was SEEN, not calendar days spanned: the
  // Friday in between has no sighting and gets no row. That is why the span
  // cannot be read off dayCount and the comparison needs the dates.
  assert.equal(model.summary.dayCount, 2);
  assert.equal(model.days.length, 2);
});

test('a single-day result is same-day, so the counts line says nothing about days', () => {
  // The other half of the condition: saying "more than one day" on every
  // result would make an ordinary one-day search claim a span it does not
  // have.
  const recs = [cand(DAY_START), cand(DAY_START + 3_600_000)];
  const { firstSeenMs, lastSeenMs } = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {}).summary;
  assert.equal(dayKey(firstSeenMs), dayKey(lastSeenMs));
  assert.equal(new Date(firstSeenMs).toDateString(), new Date(lastSeenMs).toDateString());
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

test("a day's own first and last are its first block's start and its last block's end", () => {
  // The day panel's "First seen" and "Last seen" are these two, and nothing
  // else. They used to be the result's min and max, printed on the results
  // page above a three-day search, where the first belonged to Monday and the
  // last to Wednesday and the pair described no day at all. Moving them onto
  // the open day is only honest if the day's blocks are in time order and its
  // last block is the one that ends last -- which is what this pins. A later
  // stay at an EARLIER camera is the case that would break a naive read.
  const recs = [
    cand(DAY_START, { cam: 'cam-a' }),                   // gate, 09:00
    cand(DAY_START + 3_600_000, { cam: 'cam-b' }),       // back door, 10:00
    cand(DAY_START + 7_200_000, { cam: 'cam-a' }),       // back at the gate, 11:00
  ];
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  const [day] = model.days;
  const first = day.blocks[0];
  const last = day.blocks[day.blocks.length - 1];

  assert.equal(first.startMs, DAY_START, 'the day starts when its earliest stay starts');
  assert.equal(last.startMs, DAY_START + 7_200_000, 'the last block is the latest, not the last camera seen for the first time');
  assert.ok(last.endMs >= first.endMs);
  assert.equal(
    Math.min(...day.blocks.map((b) => b.startMs)), first.startMs,
    'no block starts before the first one the panel reads',
  );
  assert.equal(
    Math.max(...day.blocks.map((b) => b.endMs)), last.endMs,
    'no block ends after the last one the panel reads',
  );
  // One day, so the panel prints clock times with no date above them: the
  // date is the panel's own title.
  assert.equal(day.continuesFromPreviousDay, false);
  assert.equal(day.continuesIntoNextDay, false);
});

test('a camera with no site still names its stays, and the site count ignores it', () => {
  // An hour apart, so these are two stays and not one visit two cameras saw:
  // this test is about sites, and overlap has its own.
  const recs = [cand(DAY_START, { cam: 'cam-a' }), cand(DAY_START + 3_600_000, { cam: 'cam-b' })];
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

// ── the two durations, and whose break rule applies ────────────────────────

/**
 * A continuous stay: a record a minute, so consecutive gaps stay well under
 * PRESENCE_GAP_SEC and the whole run groups as ONE stay. Records 30 minutes
 * apart would be thirty-minute-apart *stays* of zero length each, which is
 * how the first draft of these tests measured nothing.
 */
function stayOf(startMs, minutes, cam = 'cam-a') {
  const out = [];
  for (let m = 0; m <= minutes; m += 1) out.push(cand(startMs + m * 60_000, { cam }));
  return out;
}

test('the span and the time seen are both reported, and they differ', () => {
  // The pair that used to appear in two places on the page, unlabelled, one
  // above the other: "9h across the journey" over "Total time seen 1h".
  // Both correct, read as a contradiction. They are now adjacent and named.
  const recs = [
    ...stayOf(at(1, 9, 0), 30),        // 09:00-09:30 on camera
    ...stayOf(at(1, 17, 30), 30),      // 17:30-18:00 on camera
  ];
  const { summary, blocks } = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});

  assert.equal(blocks.length, 2, 'premise: two stays, eight hours apart');
  assert.equal(summary.spanSec, 9 * 3600, 'first sighting to last, gaps included');
  assert.equal(summary.totalSeenSec, 2 * 30 * 60, 'the stays added up');
  assert.ok(summary.spanSec > summary.totalSeenSec,
    'the span must exceed the time seen whenever the person was ever out of view');
  // The eight hours nothing was watching are the difference, and the reason
  // one number cannot stand in for the other.
  assert.equal(summary.spanSec - summary.totalSeenSec, 8 * 3600);
});

test('one unbroken stay makes the two numbers equal', () => {
  // The only case where they agree, and the reason they cannot be collapsed
  // into one number: it is a special case, not the rule.
  const recs = stayOf(at(1, 9, 0), 20);
  const { summary, blocks } = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  assert.equal(blocks.length, 1);
  assert.equal(summary.spanSec, 20 * 60);
  assert.equal(summary.spanSec, summary.totalSeenSec);
});

test('the span is never negative and survives a single instant', () => {
  const recs = [cand(at(1, 9, 0))];
  const { summary } = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  assert.equal(summary.spanSec, 0);
  assert.equal(summary.totalSeenSec, 0);
});

test('breaks are counted at the gap the SERVER sends, not the local constant', () => {
  // The divergence this closes: BREAK_GAP_SEC is this module's copy of a
  // service setting. Retune the service and the same stay reports one count
  // from the server's grouping and another from the browser's.
  const recs = [
    cand(at(1, 9, 0)),
    cand(at(1, 9, 2)),         // 120 s gap: a break at 60, not at 240
    cand(at(1, 9, 4)),         // another
  ];
  const sightings = collapse(recs, PRESENCE_GAP_SEC);

  const strict = buildPresence(sightings, recs, { breakGapSec: 60 });
  const lenient = buildPresence(sightings, recs, { breakGapSec: 240 });

  assert.equal(strict.blocks[0].breaks, 2, 'at 60 s both gaps are breaks');
  assert.equal(lenient.blocks[0].breaks, 0, 'at 240 s neither is');
  assert.notEqual(strict.blocks[0].breaks, lenient.blocks[0].breaks,
    'the fixture must be sensitive to the gap or this proves nothing');
  assert.equal(strict.summary.breakGapSec, 60, 'the rule used is reported');
  assert.equal(lenient.summary.breakGapSec, 240);
});

test('with no gap from the server the local constant is used', () => {
  // Live mode groups in the browser and has no server response to follow.
  const recs = [cand(at(1, 9, 0)), cand(at(1, 9, 2))];
  const sightings = collapse(recs, PRESENCE_GAP_SEC);
  for (const opts of [{}, { breakGapSec: undefined }, { breakGapSec: null }]) {
    assert.equal(buildPresence(sightings, recs, opts).summary.breakGapSec, BREAK_GAP_SEC);
  }
});

test('a nonsense gap from the server falls back rather than counting nothing', () => {
  // A zero or negative gap would make every gap a break; a non-number would
  // make countBreaks compare against NaN and report none. Neither is a rule.
  const recs = [cand(at(1, 9, 0)), cand(at(1, 9, 2))];
  const sightings = collapse(recs, PRESENCE_GAP_SEC);
  for (const bad of [0, -1, NaN, 'soon']) {
    assert.equal(buildPresence(sightings, recs, { breakGapSec: bad }).summary.breakGapSec,
      BREAK_GAP_SEC, `a gap of ${String(bad)} must not be used as a rule`);
  }
});

// ── the shared axis ─────────────────────────────────────────────────────────

// Local times so the generated days are those calendar days in every zone.
const at = (dayOfMonth, h, m = 0) => new Date(2026, 11, dayOfMonth, h, m, 0).getTime();
const stay = (id, cam, fromMs, toMs) => ({
  sighting_id: id,
  camera_id: cam,
  camera_name: cam === 'cam-a' ? 'Main Gate' : 'Back Door',
  started_at: new Date(fromMs).toISOString(),
  ended_at: new Date(toMs).toISOString(),
  best_similarity: 0.5,
});

/** What fraction of a day's row the day's stays actually cover, as the bar draws it. */
function barWidthPct(day, axis) {
  const bounds = axisForDay(day, axis);
  const span = bounds.endMs - bounds.startMs;
  const first = Math.min(...day.blocks.map((b) => b.startMs));
  const last = Math.max(...day.blocks.map((b) => b.endMs));
  return ((last - first) / span) * 100;
}

test('the premise: dayAxis draws a two-hour day as wide as a nine-hour one', () => {
  // Each day scaled to its own range means every bar fills its whole row. This
  // is the defect, stated as a test so the fix below has something to be a fix to.
  const long = buildPresence([stay('s1', 'cam-a', at(1, 9), at(1, 18))], []).days[0];
  const short = buildPresence([stay('s2', 'cam-a', at(2, 10), at(2, 12))], []).days[0];
  // On its own axis each one covers the whole row, whatever its real length.
  for (const day of [long, short]) {
    const span = day.axis.endMs - day.axis.startMs;
    const covered = ((day.blocks[0].endMs - day.blocks[0].startMs) / span) * 100;
    assert.ok(covered === 100, `expected a full row on dayAxis, got ${covered}%`);
  }
});

test('resultAxis spans every day in the result', () => {
  const model = buildPresence([
    stay('s1', 'cam-a', at(1, 9), at(1, 18)),          // 09:00-18:00
    stay('s2', 'cam-a', at(2, 10), at(2, 12)),         // 10:00-12:00
    stay('s3', 'cam-b', at(3, 7, 20), at(3, 19, 40)),  // 07:20-19:40 — the widest day
  ], []);
  const axis = model.resultAxis;
  assert.equal(axis.startHour, 7, 'floor of the earliest local hour, across all days');
  assert.equal(axis.endHour, 20, 'ceiling of the latest local hour, across all days');
  assert.equal(axis.hours, 13);

  // Every block of every day falls inside the shared range — a bar can only be
  // drawn on an axis that contains it.
  for (const day of model.days) {
    const bounds = axisForDay(day, axis);
    for (const b of day.blocks) {
      assert.ok(b.startMs >= bounds.startMs && b.endMs <= bounds.endMs,
        `${day.day} block outside the shared axis`);
    }
  }
});

test('on the shared axis three days of different lengths look different', () => {
  // The whole point, and the stated done-when.
  const model = buildPresence([
    stay('s1', 'cam-a', at(1, 9), at(1, 18)),       // 9h
    stay('s2', 'cam-a', at(2, 10), at(2, 12)),      // 2h
    stay('s3', 'cam-a', at(3, 14), at(3, 14, 30)),  // 30m
  ], []);
  const widths = model.days.map((d) => barWidthPct(d, model.resultAxis));
  assert.ok(widths[0] > widths[1] * 2, `9h should dwarf 2h, got ${widths}`);
  assert.ok(widths[1] > widths[2] * 2, `2h should dwarf 30m, got ${widths}`);
  // and the longest day still fills its row, so no space is wasted
  assert.equal(Math.round(widths[0]), 100);
});

test('the shared axis spans only the hours used, never a padded 00:00-24:00', () => {
  // A 9-to-6 site padded to a full day would spend two thirds of every bar on
  // empty night, squeezing the working day into the middle.
  const model = buildPresence([
    stay('s1', 'cam-a', at(1, 9), at(1, 17)),
    stay('s2', 'cam-a', at(2, 10), at(2, 18)),
  ], []);
  assert.equal(model.resultAxis.startHour, 9);
  assert.equal(model.resultAxis.endHour, 18);
  assert.notEqual(model.resultAxis.hours, 24);
});

test('a single-day result leaves the bar unchanged', () => {
  // One day has nothing to be compared against, so the shared axis must come
  // out as that day's own axis — not as a narrower or wider range that would
  // move its blocks.
  const model = buildPresence([
    stay('s1', 'cam-a', at(1, 9), at(1, 12)),
    stay('s2', 'cam-b', at(1, 14), at(1, 17, 30)),
  ], []);
  assert.equal(model.days.length, 1);
  const day = model.days[0];
  assert.deepEqual(axisForDay(day, model.resultAxis), day.axis);
});

test('an instant still gets an hour of shared axis to be drawn in', () => {
  const model = buildPresence([stay('s1', 'cam-a', at(1, 9), at(1, 9))], []);
  assert.equal(model.resultAxis.hours, 1);
  const bounds = axisForDay(model.days[0], model.resultAxis);
  assert.equal(bounds.endMs - bounds.startMs, 3600_000);
});

/**
 * Every zone-dependent promise this module makes, checked in zones that break
 * the assumptions India lets us get away with.
 *
 * Why a child process per zone: a timestamp's local hour is fixed when the
 * process starts, so TZ cannot be changed from inside a test. Why these four:
 *
 *   Asia/Kolkata        +05:30, no DST — where this actually runs, and proof
 *                       the test is not passing only because of a lucky zone.
 *   America/New_York    the ordinary one-hour spring forward and fall back.
 *   Australia/Lord_Howe DST of THIRTY minutes. Any code that assumes a shift
 *                       is a whole hour is wrong here and nowhere else.
 *   Pacific/Chatham     +12:45. A zone whose offset is not even a half hour.
 *
 * The four invariants are the ones the bar rests on. The axis one is the
 * visible bug: a block outside the axis built from its own offsets is a bar
 * drawn past the end of its row.
 */
const ZONES = ['Asia/Kolkata', 'America/New_York', 'Australia/Lord_Howe', 'Pacific/Chatham'];

const SWEEP = `
  const m = await import(${JSON.stringify(new URL('./presence-model.js', import.meta.url).href)});
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const sight = (id, a, b) => ({ sighting_id: id, camera_id: 'c', camera_name: 'c',
    started_at: new Date(a).toISOString(), ended_at: new Date(b).toISOString() });
  let roundtrip = 0, axis = 0, dayKeyMiss = 0, monotonic = 0, worst = null;
  // Oct 2025 to Dec 2026 covers both hemispheres' transitions in every zone above.
  for (const d = new Date(2025, 9, 1); d < new Date(2026, 11, 31); d.setDate(d.getDate() + 1)) {
    const noon = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0).getTime();
    const dayStart = m.dayStartMs(noon);
    if (m.dayKey(dayStart) !== m.dayKey(noon)) { dayKeyMiss += 1; worst = worst || ['dayKey', new Date(noon).toString()]; }
    let prev = -Infinity;
    for (let min = 0; min < 26 * 60; min += 13) {
      const t = dayStart + min * 60000;
      const h = m.hoursIntoDay(dayStart, t);
      const lo = m.addLocalHours(dayStart, h);
      const hi = m.addLocalHours(dayStart, h + 1);
      if (!(lo <= t && t < hi)) { roundtrip += 1; worst = worst || ['roundtrip', new Date(t).toString(), h]; }
      if (h < prev) { monotonic += 1; worst = worst || ['monotonic', new Date(t).toString()]; }
      prev = h;
    }
    const model = m.buildPresence([
      sight('a', dayStart + 3600e3, dayStart + 4 * 3600e3),
      sight('b', dayStart + 9.5 * 3600e3, dayStart + 18.25 * 3600e3),
      sight('c', dayStart + 23.6 * 3600e3, dayStart + 24.4 * 3600e3),
    ], []);
    for (const day of model.days) {
      const ax = m.axisForDay(day, model.resultAxis);
      for (const b of day.blocks) {
        if (b.startMs < ax.startMs || b.endMs > ax.endMs) { axis += 1; worst = worst || ['axis', day.day]; }
      }
    }
  }
  console.log(JSON.stringify({ zone, roundtrip, axis, dayKeyMiss, monotonic, worst }));
`;

for (const tz of ZONES) {
  test(`the day axis holds in ${tz}`, () => {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', SWEEP], {
      env: { ...process.env, TZ: tz },
      encoding: 'utf8',
    });
    const r = JSON.parse(out.match(/\{.*\}/s)[0]);
    // Never pass by accident: a child that ignored TZ proves nothing. Node
    // reports some zones under an older name (Asia/Kolkata as Asia/Calcutta).
    assert.notEqual(r.zone, undefined, 'the child did not report its zone');
    assert.equal(
      r.zone === tz || (tz === 'Asia/Kolkata' && r.zone === 'Asia/Calcutta'),
      true,
      `the child ran in ${r.zone}, not ${tz} — this proved nothing`,
    );
    assert.equal(r.roundtrip, 0, `an hour offset named a mark that does not contain it: ${JSON.stringify(r.worst)}`);
    assert.equal(r.axis, 0, `a block fell outside the axis built from its own offsets: ${JSON.stringify(r.worst)}`);
    assert.equal(r.dayKeyMiss, 0, `a day's start landed on a different day: ${JSON.stringify(r.worst)}`);
    assert.equal(r.monotonic, 0, `an hour offset went backwards as time advanced: ${JSON.stringify(r.worst)}`);
  });
}

test('hour offsets are counted on the local clock, not by dividing the epoch', () => {
  // The reason floorLocalHour exists: in UTC+05:30 dividing a timestamp by an
  // hour puts every boundary on the half hour.
  const start = dayStartMs(at(1, 13, 37));
  assert.equal(hoursIntoDay(start, at(1, 0)), 0);
  assert.equal(hoursIntoDay(start, at(1, 9, 59)), 9);
  assert.equal(hoursIntoDay(start, at(1, 10, 0)), 10);
  // Past midnight keeps counting rather than wrapping to zero.
  assert.equal(hoursIntoDay(start, at(2, 0, 20)), 24);
});

// ── the day boundary ────────────────────────────────────────────────────────

test('the day boundary is one exported constant, and dayKey follows it', () => {
  assert.equal(DAY_STARTS_AT_HOUR, 0, 'a day means a calendar day');
  // At hour 0 the key is the plain local date, which is what it always was.
  assert.equal(dayKey(at(5, 23, 30)), '2026-12-05');
  assert.equal(dayKey(at(5, 0, 1)), '2026-12-05');
  assert.equal(dayStartMs(at(5, 23, 30)), at(5, 0, 0));
  assert.equal(dayStartMs(at(5, 0, 1)), at(5, 0, 0));
});

test('a 23:40-00:20 stay is flagged as crossing, not counted as two visits', () => {
  const model = buildPresence([stay('s1', 'cam-a', at(1, 23, 40), at(2, 0, 20))], []);
  assert.equal(model.blocks.length, 1, 'one visit stays one visit');
  assert.equal(model.days.length, 1, 'listed under the day it began');
  assert.equal(model.blocks[0].continuesIntoNextDay, true);
  assert.equal(model.days[0].continuesIntoNextDay, true);
  assert.equal(model.summary.blockCount, 1);
  assert.equal(model.summary.totalSeenSec, 40 * 60, 'forty minutes, counted once');
  // The axis has to reach past midnight or the tail would be drawn outside it.
  assert.equal(model.resultAxis.endHour, 25);
  const bounds = axisForDay(model.days[0], model.resultAxis);
  assert.ok(model.blocks[0].endMs <= bounds.endMs);
});

test('a visit handed over already split at midnight is re-read as one', () => {
  // A query bounded at midnight returns two stays at one camera, 23:50-23:59
  // and 00:00-00:15. Nothing may merge them — which minutes belong to which
  // date is not ours to decide — but the rows must not read as two arrivals.
  const model = buildPresence([
    stay('s1', 'cam-a', at(1, 23, 50), at(1, 23, 59, 59)),
    stay('s2', 'cam-a', at(2, 0, 0), at(2, 0, 15)),
  ], []);
  assert.equal(model.blocks.length, 2, 'the stays themselves are untouched');
  assert.equal(model.days.length, 2);
  const [first, second] = model.blocks.sort((a, b) => a.startMs - b.startMs);
  assert.equal(first.continuesIntoNextDay, true);
  assert.equal(second.continuesFromPreviousDay, true);
  assert.equal(model.days[1].continuesFromPreviousDay, true);
});

test('two stays either side of midnight further apart than the gap stay separate', () => {
  // The counter-case: more than PRESENCE_GAP_SEC apart means they would have
  // been two stays with or without a date between them, so neither is flagged.
  const model = buildPresence([
    stay('s1', 'cam-a', at(1, 22, 0), at(1, 23, 0)),
    stay('s2', 'cam-a', at(2, 1, 0), at(2, 2, 0)),      // two hours later
  ], []);
  for (const b of model.blocks) {
    assert.equal(b.continuesIntoNextDay, false);
    assert.equal(b.continuesFromPreviousDay, false);
  }
});

test('a midnight-adjacent pair on DIFFERENT cameras is not one visit', () => {
  // Same camera is the premise: leaving the gate at 23:59 and appearing at the
  // back door at 00:01 is two stops, which is the thing the journey is for.
  const model = buildPresence([
    stay('s1', 'cam-a', at(1, 23, 55), at(1, 23, 59)),
    stay('s2', 'cam-b', at(2, 0, 1), at(2, 0, 5)),
  ], []);
  for (const b of model.blocks) {
    assert.equal(b.continuesIntoNextDay, false);
    assert.equal(b.continuesFromPreviousDay, false);
  }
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


// ── windowEdge: the page stops claiming a day it has not finished reading ────
//
// A search at 14:30 cannot see a 14:29:40 sighting whose row lands in the index
// at 14:30:10, and would report "last seen 09:51" as though nothing came after.
// The fix is not to search less -- that trades real records for a guess about
// the pipeline -- but to stop the page over-claiming.

const EDGE_SUMMARY = (worstSaveDelaySec = null) => ({ worstSaveDelaySec });

test('a window that ended minutes ago is flagged as still settling', () => {
  const now = Date.UTC(2026, 11, 8, 14, 30, 0);
  const edge = windowEdge(EDGE_SUMMARY(130), { windowEndMs: now, nowMs: now });
  assert.ok(edge, 'a window ending now must be flagged');
  assert.equal(edge.worstDelaySec, 130);
  assert.equal(edge.unsettledFromMs, now - 130_000, 'back by the worst observed delay');
});

test('an older window says nothing at all', () => {
  const now = Date.UTC(2026, 11, 8, 14, 30, 0);
  const lastWeek = now - 7 * 24 * 3600 * 1000;
  assert.equal(windowEdge(EDGE_SUMMARY(130), { windowEndMs: lastWeek, nowMs: now }), null);
});

test('the boundary is the freshness window, not an arbitrary minute', () => {
  const now = Date.UTC(2026, 11, 8, 14, 30, 0);
  const justInside = now - (WINDOW_EDGE_FRESH_SEC - 60) * 1000;
  const justOutside = now - (WINDOW_EDGE_FRESH_SEC + 60) * 1000;
  assert.ok(windowEdge(EDGE_SUMMARY(30), { windowEndMs: justInside, nowMs: now }));
  assert.equal(windowEdge(EDGE_SUMMARY(30), { windowEndMs: justOutside, nowMs: now }), null);
});

test('with no save times recorded the notice stays general instead of inventing one', () => {
  const now = Date.UTC(2026, 11, 8, 14, 30, 0);
  const edge = windowEdge(EDGE_SUMMARY(null), { windowEndMs: now, nowMs: now });
  assert.ok(edge, 'still worth saying the window is fresh');
  assert.equal(edge.worstDelaySec, null);
  assert.equal(edge.unsettledFromMs, null, 'no measured delay means no claimed cutoff');
});

test('the notice is pinned to the window, not to how long the page has been open', () => {
  // The same result, read ten minutes later. The edge it describes has not
  // moved: a result left on screen must not start claiming a staler cutoff.
  const end = Date.UTC(2026, 11, 8, 14, 30, 0);
  const a = windowEdge(EDGE_SUMMARY(130), { windowEndMs: end, nowMs: end });
  const b = windowEdge(EDGE_SUMMARY(130), { windowEndMs: end, nowMs: end + 60_000 });
  assert.deepEqual(a, b);
});

test('a missing window end is not guessed at', () => {
  assert.equal(windowEdge(EDGE_SUMMARY(130), { windowEndMs: null }), null);
  assert.equal(windowEdge(null, { windowEndMs: Date.now() }), null);
});

test('the worst save delay in a result is what the summary carries, not the average', () => {
  // One slow camera is the whole point: an average would hide it, and the
  // question the notice answers is how far back the page can still be wrong.
  const t0 = DAY_START;
  const recs = [
    { ...cand(t0), saved_at: new Date(t0 + 5_000).toISOString() },
    { ...cand(t0 + 3600_000, { cam: 'cam-b' }), saved_at: new Date(t0 + 3600_000 + 240_000).toISOString() },
  ];
  const sightings = collapse(recs, PRESENCE_GAP_SEC).map((s, i) => ({
    ...s, saved_at: recs[i].saved_at,
  }));
  const { worstSaveDelaySec } = buildPresence(sightings, recs, {}).summary;
  assert.equal(worstSaveDelaySec, 240, 'the slow camera, not the mean of the two');
});

test('a result where nothing recorded a save time reports no delay rather than zero', () => {
  const recs = [cand(DAY_START), cand(DAY_START + 10_000)];
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  assert.equal(model.summary.worstSaveDelaySec, null,
    'absent is not the same as instant');
});

// ── one place, however many cameras saw it ───────────────────────────────
//
// The premise, asserted first because everything below is only interesting
// while it holds: the service groups by camera BEFORE it compares any time
// (journey/cluster.py, by_camera.setdefault), so two cameras watching one
// doorway hand back two stays for one visit and no amount of correct
// clustering downstream can put them back together.

test('the premise: the service reports one visit twice when two cameras see it', () => {
  // One person, in view of both cameras, for the same four minutes.
  const recs = [];
  for (let i = 0; i <= 4; i += 1) {
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-a' }));
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-b', sim: 0.9 }));
  }
  const stays = collapse(recs, PRESENCE_GAP_SEC);
  assert.equal(stays.length, 2, 'the service really does report this as two stays');
});

test('two cameras over the same minutes are one stay naming both', () => {
  const recs = [];
  for (let i = 0; i <= 4; i += 1) {
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-a' }));
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-b', sim: 0.9 }));
  }
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});

  assert.equal(model.summary.blockCount, 1, 'one visit is one stay');
  const stay = model.blocks[0];
  assert.deepEqual(
    stay.cameras.map((c) => c.cameraLabel).sort(),
    ['Back Door', 'Main Gate'],
    'a merged stay names every camera that saw it',
  );
  // The clearest face wins the cover, and it is cam-b here (0.9 against 0.5).
  assert.equal(stay.cameraLabel, 'Back Door');
  assert.equal(stay.records.length, recs.length, 'no camera\u2019s records are dropped');
  // In time order across both cameras, not one camera\u2019s then the other\u2019s.
  const times = stay.records.map((r) => Date.parse(r.occurred_at));
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test('total time seen counts the minutes once, not once per camera', () => {
  const recs = [];
  for (let i = 0; i <= 4; i += 1) {
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-a' }));
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-b' }));
  }
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  // Four minutes of visit. Before the merge this reported eight.
  assert.equal(model.summary.totalSeenSec, 240);
  assert.equal(model.summary.spanSec, 240, 'the span was always right and must stay right');
});

test('three cameras on one door merge transitively, even where the ends do not touch', () => {
  // A 09:00-09:04, B 09:03-09:07, C 09:06-09:10. A and C never overlap.
  const recs = [];
  for (let i = 0; i <= 4; i += 1) recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-a' }));
  for (let i = 3; i <= 7; i += 1) recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-b' }));
  for (let i = 6; i <= 10; i += 1) recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-c' }));
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  assert.equal(model.summary.blockCount, 1);
  assert.equal(model.blocks[0].cameras.length, 3);
  assert.equal(model.summary.totalSeenSec, 600, 'ten minutes, not eighteen');
});

test('genuine returns are left alone: a real gap is still two stays', () => {
  const recs = [
    cand(DAY_START, { cam: 'cam-a' }),
    cand(DAY_START + 60_000, { cam: 'cam-a' }),
    cand(DAY_START + 3 * 3_600_000, { cam: 'cam-b' }),
    cand(DAY_START + 3 * 3_600_000 + 60_000, { cam: 'cam-b' }),
  ];
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  assert.equal(model.summary.blockCount, 2, 'leaving and coming back is two stays');
  assert.equal(model.summary.totalSeenSec, 120);
});

test('every camera keeps its place in the day legend after a merge', () => {
  // The merge must not hide evidence. A camera that never wins the cover
  // still watched the day and still belongs in its legend, with a colour.
  const recs = [];
  for (let i = 0; i <= 4; i += 1) {
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-a' }));
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-b', sim: 0.9 }));
  }
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  const legend = model.days[0].cameras;
  assert.equal(legend.length, 2);
  assert.deepEqual(legend.map((c) => c.cameraLabel).sort(), ['Back Door', 'Main Gate']);
  assert.deepEqual(legend.map((c) => c.colorIndex).sort(), [0, 1], 'each gets its own colour');
  assert.equal(model.summary.locationCount, 2, 'a merge does not make a camera disappear');
});

test('a merged stay has an id of its own, not one borrowed from its cover', () => {
  // /stay/:id has to name the stay on screen. Borrowing the cover's id would
  // make two merges collide the moment the clearest face changed camera.
  const recs = [];
  for (let i = 0; i <= 4; i += 1) {
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-a' }));
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-b', sim: 0.9 }));
  }
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  const stay = model.blocks[0];
  assert.match(stay.id, /\+/, 'the id names every stay it was built from');
  assert.equal(stay.mergedFrom, 2);
});

test('a gap one camera did not see is not a break, because the other camera did', () => {
  // cam-a goes quiet for two minutes -- longer than BREAK_GAP_SEC -- while
  // cam-b has the person in view throughout. Counting breaks on cam-a alone
  // would report an absence that never happened.
  const recs = [];
  recs.push(cand(DAY_START, { cam: 'cam-a' }));
  recs.push(cand(DAY_START + 180_000, { cam: 'cam-a' }));
  for (let i = 0; i <= 3; i += 1) recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-b' }));
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  assert.equal(model.summary.blockCount, 1);
  assert.equal(model.blocks[0].breaks, 0, 'the pooled records have no gap over the threshold');
});

test('mergeOverlapping never joins two stays that start on different days', () => {
  // One ends at 23:59:58, the next starts at 00:00:01 -- three seconds apart,
  // well inside the merge window, and on opposite sides of midnight. Merging
  // them would file one stay under the 5th and leave the 6th with nothing,
  // which is a day quietly deleted from the result.
  const a0 = new Date(2026, 10, 5, 23, 59, 50).getTime();
  const b0 = new Date(2026, 10, 6, 0, 0, 1).getTime();
  const blocks = [
    { id: 'a', startMs: a0, endMs: a0 + 8_000, durationSec: 8,
      cameraKey: 'cam-a', cameraLabel: 'A', site: NO_SITE, bestSimilarity: 0.5,
      cameras: [{ cameraKey: 'cam-a', cameraLabel: 'A', site: NO_SITE }], records: [] },
    { id: 'b', startMs: b0, endMs: b0 + 29_000, durationSec: 29,
      cameraKey: 'cam-b', cameraLabel: 'B', site: NO_SITE, bestSimilarity: 0.9,
      cameras: [{ cameraKey: 'cam-b', cameraLabel: 'B', site: NO_SITE }], records: [] },
  ];
  assert.equal(mergeOverlapping(blocks).length, 2);
  // Same two stays an hour into one day DO merge: it is the date that stops
  // them, not the closeness.
  const sameDay = blocks.map((b, i) => ({ ...b, startMs: DAY_START + i * 9_000, endMs: DAY_START + i * 9_000 + 8_000 }));
  assert.equal(mergeOverlapping(sameDay).length, 1);
});

test('a long stay with a short one inside it stays one group', () => {
  // Sorted by start, the short stay ends first. Taking the reach from the
  // LAST member rather than the furthest end would end the group here and
  // split one visit in two.
  const base = DAY_START;
  const blocks = [
    { id: 'long', startMs: base, endMs: base + 600_000, durationSec: 600,
      cameraKey: 'cam-a', cameraLabel: 'A', site: NO_SITE, bestSimilarity: 0.9,
      cameras: [{ cameraKey: 'cam-a', cameraLabel: 'A', site: NO_SITE }], records: [] },
    { id: 'short', startMs: base + 60_000, endMs: base + 120_000, durationSec: 60,
      cameraKey: 'cam-b', cameraLabel: 'B', site: NO_SITE, bestSimilarity: 0.5,
      cameras: [{ cameraKey: 'cam-b', cameraLabel: 'B', site: NO_SITE }], records: [] },
    { id: 'tail', startMs: base + 601_000, endMs: base + 660_000, durationSec: 59,
      cameraKey: 'cam-c', cameraLabel: 'C', site: NO_SITE, bestSimilarity: 0.4,
      cameras: [{ cameraKey: 'cam-c', cameraLabel: 'C', site: NO_SITE }], records: [] },
  ];
  const out = mergeOverlapping(blocks);
  assert.equal(out.length, 1, 'all three are one visit');
  assert.equal(out[0].durationSec, 660);
});

test('a merged stay keeps every camera\u2019s sighting, so its clip is whole', () => {
  // The clip and the report are built from block.sightings. A merged stay that
  // carried only its cover\u2019s would render a video of one camera and call it
  // the visit -- evidence lost by the very step meant to stop losing it.
  const recs = [];
  for (let i = 0; i <= 4; i += 1) {
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-a' }));
    recs.push(cand(DAY_START + i * 60_000, { cam: 'cam-b', sim: 0.9 }));
  }
  const model = buildPresence(collapse(recs, PRESENCE_GAP_SEC), recs, {});
  const stay = model.blocks[0];
  assert.equal(stay.sightings.length, 2, 'both service sightings survive the merge');
  assert.deepEqual(
    stay.sightings.map((s) => s.camera_id).sort(),
    ['cam-a', 'cam-b'],
  );
  // An unmerged stay is the same shape, so no caller has to ask which it is.
  const solo = buildPresence(
    collapse([cand(DAY_START, { cam: 'cam-a' })], PRESENCE_GAP_SEC),
    [cand(DAY_START, { cam: 'cam-a' })], {},
  );
  assert.equal(solo.blocks[0].sightings.length, 1);
});

/**
 * The two person screens, on one sighting.
 *
 * "Where they went" and the person tracker's stay list are the same
 * appearances seen two ways, and an operator reads them side by side. Each
 * used to build its own heading, so one could say "Main Gate" where the other
 * said "Office 13 > Main Gate" -- and nothing on either screen tells a reader
 * whether that is two cameras or one. The shape now comes from one function
 * in `camera-ref`, and this is the test that notices if it stops.
 */
test('a stop on the journey is headed exactly as the stay beside it', () => {
  // One sighting, as each screen receives it. The gateway writes
  // `camera_place` and `camera_name`; the person tracker resolves the same
  // camera through the groups payload and passes the two halves in.
  const stop = { camera_place: 'Office 13', camera_name: 'Main Gate - CAM 01' };

  const onTheJourney = segmentTitle({ stop, ...cameraOf(stop) });
  const onTheTracker = placeLabel('Office 13', 'Main Gate - CAM 01');

  assert.equal(onTheJourney, 'Office 13 > Main Gate - CAM 01');
  assert.equal(onTheTracker, onTheJourney);
  assert.equal(cameraLabelFor(resolveCamera(stop)), onTheJourney);
});

test('and a camera nobody has placed reads as itself on both', () => {
  const stop = { camera_name: 'Main Gate - CAM 01' };

  // NO_SITE is the tracker's sentinel for "no site resolved". Neither screen
  // prints it: a stand-in in front of the camera's name would read as a place
  // somebody chose, on both.
  assert.equal(placeLabel(NO_SITE, 'Main Gate - CAM 01'), 'Main Gate - CAM 01');
  assert.equal(placeLabel(null, 'Main Gate - CAM 01'), 'Main Gate - CAM 01');
  assert.equal(segmentTitle({ stop, ...cameraOf(stop) }), 'Main Gate - CAM 01');
});


// ── Where a camera is, said once ─────────────────────────────────────────────
//
// The rule these two functions split between them: a camera nobody has placed
// is admitted ONCE, on the stay the operator opened, and never on the rows of
// a list. Most cameras in this product are on no recorder today, so the note
// on every row is the note on every row -- and a column of identical words is
// skipped, including on the day somebody does need to read it.

test('a stay on a placed camera names its site in the list', () => {
  assert.equal(siteLine({ cameras: [{ cameraLabel: 'Main Gate', site: 'Office 13' }] }), 'Office 13');
  // One site said once when the cameras share it, not once per camera.
  assert.equal(siteLine({
    cameras: [
      { cameraLabel: 'Front Door', site: 'Lobby' },
      { cameraLabel: 'Side Door', site: 'Lobby' },
    ],
  }), 'Lobby');
});

test('two sites are both named: there the site is what tells the cameras apart', () => {
  assert.equal(siteLine({
    cameras: [
      { cameraLabel: 'Front Door', site: 'Lobby' },
      { cameraLabel: 'Bay 2', site: 'Yard' },
    ],
  }), 'Lobby + Yard');
});

test('an unplaced camera adds no words to a row, and an unplaced stay no line', () => {
  // THE DEFECT: this used to read "not in a camera group" -- on this row and
  // on every other row of the day, because the estate has no recorders set up.
  assert.equal(siteLine({ cameras: [{ cameraLabel: 'Main Gate', site: NO_SITE }] }), '');
  // The placed half of a mixed stay still shows; only the gap is silent, so a
  // real site is never dropped to keep a row tidy.
  assert.equal(siteLine({
    cameras: [
      { cameraLabel: 'Front Door', site: 'Lobby' },
      { cameraLabel: 'Main Gate', site: NO_SITE },
    ],
  }), 'Lobby');
});

test('the stay that IS open says it, because that is where the fix is offered', () => {
  assert.equal(needsSiteNote({ cameras: [{ cameraLabel: 'Main Gate', site: NO_SITE }] }), true);
  // Nothing to admit on a placed camera: the heading above already says where.
  assert.equal(needsSiteNote({ cameras: [{ cameraLabel: 'Main Gate', site: 'Office 13' }] }), false);
  // Mixed: one camera of this stay IS placed, so the stay happened somewhere
  // the heading can name, and a flat "No site set" would contradict it.
  assert.equal(needsSiteNote({
    cameras: [
      { cameraLabel: 'Front Door', site: 'Lobby' },
      { cameraLabel: 'Main Gate', site: NO_SITE },
    ],
  }), false);
});

test('a camera this account no longer has gets no note, because nothing clears it', () => {
  // No name AND no site is the signature of a camera that is not on this
  // account: the tracker resolves both from the same groups payload. Camera
  // setup cannot put it back, so "Set it up" would be a link to nowhere --
  // which is worse than silence, because it reads as a task.
  assert.equal(needsSiteNote({ cameras: [{ cameraLabel: 'Unnamed camera', site: NO_SITE }] }), false);
  assert.equal(needsSiteNote({ cameras: [{ cameraLabel: null, site: NO_SITE }] }), false);
});

test('a block that carries no cameras array is read the same way', () => {
  // buildPresence always gives one, but a block built elsewhere (live mode,
  // an older cached result) carries the single-camera fields instead. Reading
  // only `cameras` there would make every such stay look placed.
  assert.equal(siteLine({ cameraLabel: 'Main Gate', site: 'Office 13' }), 'Office 13');
  assert.equal(needsSiteNote({ cameraLabel: 'Main Gate', site: NO_SITE }), true);
});
