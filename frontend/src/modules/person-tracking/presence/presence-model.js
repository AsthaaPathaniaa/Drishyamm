/**
 * Presence model — turns sightings + their raw records into the view the
 * results step renders: day > stays, in the order they happened.
 *
 * Why this exists: the service clusters candidates into sightings with a gap
 * window, and the page used to leave that window unset. The service default is
 * 30 s (journey/cluster.py, _DEFAULT_CLUSTER_WINDOW_SEC), so a person standing
 * in one doorway all day came back as hundreds of "stops" — one per time the
 * face was briefly unusable for longer than half a minute. A day at one camera
 * has to read as the handful of stays it actually was, so the page asks for a
 * PRESENCE_GAP_SEC window and this module groups what comes back.
 *
 * Pure functions, no React and no JSX: frontend tests run on `node --test`.
 */

// The gap that separates two stays. Below it, the person never left — the face
// just stopped being matchable (turned away, too small, blurred). Sent to the
// service as `window_sec`, and used for the live store's thinning so both sides
// group by the same rule.
export const PRESENCE_GAP_SEC = 300;

// Inside one stay, a quiet spell this long is worth telling the operator about:
// it is where a stay could hide a short absence. Shown as "n breaks", never
// used to split the stay.
export const BREAK_GAP_SEC = 60;

// The filmstrip takes one frame per slice, so a long stay is a readable strip
// rather than a thousand near-identical crops.
export const FILMSTRIP_SLICE_SEC = 600;

// Raw records are shown a page at a time behind "Show all records".
export const RECORDS_PAGE_SIZE = 100;

// How many cameras on one day's bar can carry their own colour. Four is not a
// taste decision: past it there is no fifth hue that stays apart from the other
// four for a red/green-blind viewer at a lightness that also clears 3:1 on the
// bar's own background. Cameras past the fourth share the neutral slot.
export const SERIES_SLOTS = 4;

// Label for a camera whose site we cannot resolve. A camera reaches this page
// through the AI service, which carries no site; the page maps it back by
// camera code. One that is missing from that list (deleted, or another
// tenant's) gets this rather than a guessed site.
export const NO_SITE = 'Site not set';

const ms = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** Local calendar day of a timestamp, as a sortable key. */
export function dayKey(msValue) {
  const d = new Date(msValue);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Quiet spells longer than `gapSec` between consecutive records of one stay.
 *
 * Counted from the raw records, not from the stay's span: the span only says
 * when it started and ended. Fewer than two records cannot show a gap, so a
 * stay built from a single frame reports none rather than guessing.
 */
export function countBreaks(records, gapSec = BREAK_GAP_SEC) {
  if (!records || records.length < 2) return 0;
  const times = records.map((r) => ms(r.occurred_at)).filter((t) => t != null).sort((a, b) => a - b);
  let breaks = 0;
  for (let i = 1; i < times.length; i += 1) {
    if (times[i] - times[i - 1] > gapSec * 1000) breaks += 1;
  }
  return breaks;
}

/**
 * Frames for the drawer: the first, the last, and the best-matching record of
 * every slice in between, in time order and never the same record twice.
 *
 * First and last are always in, even when their match score is poor — they are
 * the evidence of when the stay began and ended, which is the question the
 * drawer is open to answer.
 */
export function sampleFilmstrip(records, sliceSec = FILMSTRIP_SLICE_SEC) {
  const withTime = (records || [])
    .map((r) => ({ r, t: ms(r.occurred_at) }))
    .filter((x) => x.t != null)
    .sort((a, b) => a.t - b.t);
  if (withTime.length <= 2) return withTime.map((x) => x.r);

  const startT = withTime[0].t;
  const bestBySlice = new Map();
  for (const x of withTime) {
    const slice = Math.floor((x.t - startT) / (sliceSec * 1000));
    const held = bestBySlice.get(slice);
    if (!held || (x.r.similarity || 0) > (held.r.similarity || 0)) bestBySlice.set(slice, x);
  }

  const picked = new Map();          // keyed so first/last cannot repeat a slice pick
  const key = (x) => String(x.r.appearance_id ?? `${x.t}`);
  picked.set(key(withTime[0]), withTime[0]);
  for (const x of bestBySlice.values()) picked.set(key(x), x);
  picked.set(key(withTime[withTime.length - 1]), withTime[withTime.length - 1]);

  return [...picked.values()].sort((a, b) => a.t - b.t).map((x) => x.r);
}

// Hour boundaries have to be found with the local clock, not by rounding the
// epoch: India runs at UTC+05:30, so flooring a timestamp to a multiple of an
// hour would put every tick on the half hour. Stepping the hour field also
// keeps a DST change from producing a 23- or 25-hour "hour".
function floorLocalHour(msValue) {
  const d = new Date(msValue);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

function nextLocalHour(msValue) {
  const d = new Date(floorLocalHour(msValue));
  d.setHours(d.getHours() + 1);
  return d.getTime();
}

/** An hour-aligned axis wide enough to draw a day's blocks on, min one hour. */
export function dayAxis(blocks) {
  const first = Math.min(...blocks.map((b) => b.startMs));
  const last = Math.max(...blocks.map((b) => b.endMs));
  const startMs = floorLocalHour(first);
  let endMs = floorLocalHour(last) === last ? last : nextLocalHour(last);
  if (endMs <= startMs) endMs = nextLocalHour(startMs);
  return { startMs, endMs };
}

const cameraLabelOf = (s) => s.camera_name || s.camera_code || 'Unnamed camera';

/**
 * Build the nested presence model.
 *
 * `sightings` are the service's clusters; `candidates` the raw records the
 * clusters were built from. A record belongs to the block on its camera whose
 * span contains it — the service clustered these same records, so on one
 * camera the spans cannot overlap and the owner is unambiguous.
 *
 * `siteOf(sighting)` resolves a site label; anything it cannot answer becomes
 * NO_SITE. Returns null when there is nothing to show, so a caller can render
 * its own empty state.
 */
export function buildPresence(sightings, candidates = [], { siteOf } = {}) {
  const usable = (sightings || [])
    .map((s) => ({ s, startMs: ms(s.started_at), endMs: ms(s.ended_at ?? s.started_at) }))
    .filter((x) => x.startMs != null);
  if (!usable.length) return null;

  // Raw records bucketed by camera, so each block only scans its own camera.
  const byCamera = new Map();
  for (const c of candidates || []) {
    const t = ms(c.occurred_at);
    if (t == null) continue;
    const k = String(c.camera_id);
    if (!byCamera.has(k)) byCamera.set(k, []);
    byCamera.get(k).push({ c, t });
  }
  for (const list of byCamera.values()) list.sort((a, b) => a.t - b.t);

  const blocks = usable.map(({ s, startMs, endMs: rawEnd }) => {
    const endMs = rawEnd != null && rawEnd >= startMs ? rawEnd : startMs;
    const pool = byCamera.get(String(s.camera_id)) || [];
    const records = pool.filter((x) => x.t >= startMs && x.t <= endMs).map((x) => x.c);
    return {
      id: String(s.sighting_id),
      sighting: s,
      site: (siteOf ? siteOf(s) : null) || NO_SITE,
      cameraKey: String(s.camera_id),
      cameraLabel: cameraLabelOf(s),
      startMs,
      endMs,
      durationSec: Math.round((endMs - startMs) / 1000),
      bestSimilarity: s.best_similarity || 0,
      snapshotUri: s.best_snapshot_uri || null,
      cover: s.cover || null,              // demo data carries its crop inline
      // candidate_count is the service's own count for the cluster; records is
      // what actually reached the browser. They differ when the search cap cut
      // the tail, so keep both rather than implying the page has them all.
      candidateCount: s.candidate_count ?? records.length,
      records,
      breaks: countBreaks(records),
    };
  });

  // Colour slots follow the camera, in the order the person first reached one —
  // never by how long they stayed. Ranking by magnitude would repaint every
  // camera whenever a filter changed the set, so the same door would be a
  // different colour on two searches of the same week.
  const cameraOrder = [];
  for (const b of [...blocks].sort((x, y) => x.startMs - y.startMs)) {
    if (!cameraOrder.includes(b.cameraKey)) cameraOrder.push(b.cameraKey);
  }
  for (const b of blocks) {
    const slot = cameraOrder.indexOf(b.cameraKey);
    // -1 is the shared neutral slot. The legend still names the camera and
    // every stay carries it as text, so nothing rests on telling two greys
    // apart — the colour is a second channel here, not the only one.
    b.colorIndex = slot < SERIES_SLOTS ? slot : -1;
  }

  // day > stays, every camera on the same bar, in the order they happened.
  // The question an operator actually asks is "where did they go after the
  // gate", and that is a sentence about one day across cameras — not a
  // separate history per door, which is what grouping by camera produced.
  const dayMap = new Map();
  for (const b of blocks) {
    const k = dayKey(b.startMs);
    if (!dayMap.has(k)) dayMap.set(k, []);
    dayMap.get(k).push(b);
  }

  const days = [...dayMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, dayBlocks]) => {
      const ordered = [...dayBlocks].sort((a, b) => a.startMs - b.startMs);
      // Legend entries in the order the cameras appear, so reading down the
      // legend walks the day in the same direction as the bar.
      const cams = new Map();
      for (const b of ordered) {
        if (!cams.has(b.cameraKey)) {
          cams.set(b.cameraKey, {
            cameraKey: b.cameraKey,
            cameraLabel: b.cameraLabel,
            site: b.site,
            colorIndex: b.colorIndex,
            stays: 0,
            seenSec: 0,
          });
        }
        const cam = cams.get(b.cameraKey);
        cam.stays += 1;
        cam.seenSec += b.durationSec;
      }
      return {
        day,
        startMs: ordered[0].startMs,
        blocks: ordered,
        axis: dayAxis(ordered),
        seenSec: ordered.reduce((n, b) => n + b.durationSec, 0),
        cameras: [...cams.values()],
      };
    });

  const allRecords = [...byCamera.values()].flat().sort((a, b) => a.t - b.t).map((x) => x.c);

  return {
    summary: {
      firstSeenMs: Math.min(...blocks.map((b) => b.startMs)),
      lastSeenMs: Math.max(...blocks.map((b) => b.endMs)),
      locationCount: new Set(blocks.map((b) => b.cameraKey)).size,
      siteCount: new Set(blocks.filter((b) => b.site !== NO_SITE).map((b) => b.site)).size,
      dayCount: days.length,
      // Time the person was actually in view: the stays added up, NOT the span
      // from first to last, which would also count the hours they were away.
      totalSeenSec: blocks.reduce((n, b) => n + b.durationSec, 0),
      blockCount: blocks.length,
      recordCount: allRecords.length,
    },
    days,
    blocks,
    records: allRecords,
  };
}
