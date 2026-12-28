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

import {
  UNNAMED_CAMERA, cameraNameFor, placeLabel as sitedLabel, resolveCamera,
} from '../camera-ref.js';

// The gap that separates two stays. Below it, the person never left — the face
// just stopped being matchable (turned away, too small, blurred). Sent to the
// service as `window_sec`, and used for the live store's thinning so both sides
// group by the same rule.
export const PRESENCE_GAP_SEC = 300;

// Inside one stay, a quiet spell this long is worth telling the operator about:
// it is where a stay could hide a short absence. Shown as "n breaks", never
// used to split the stay.
// A gap inside one stay wide enough to mean something happened — the person
// stood out of sight, or the camera lost them — rather than the index simply
// not having written for a while.
//
// Only a fallback: a grouped response carries break_gap_sec and that wins, so
// this is what an ungrouped or demo result counts with. It matches the
// service's journey_block_break_gap_sec default rather than deciding anything.
//
// 60 because the appearance throttle ships disabled, so records arrive every
// second or two and a quiet minute is a real absence. This was briefly 240, to
// clear the regular writes of a THROTTLED track -- one record every
// APPEARANCE_MIN_INTERVAL_SEC (180) for a track already identified, which at 60
// would report a break every three minutes on a stay where nobody moved. The
// throttle then shipped off and the raised number stayed, so a genuine
// two-minute absence went unreported to guard against a rhythm nothing was
// producing.
//
// Must stay below PRESENCE_GAP_SEC (300): a gap wider than that ends the stay
// instead of marking a break in it.
export const BREAK_GAP_SEC = 60;

// How close two stays on DIFFERENT cameras have to be to be one visit.
//
// The service groups by camera before it compares any times
// (journey/cluster.py: by_camera.setdefault(...) comes first), so two cameras
// watching one doorway can never report one stay however simultaneous they
// are. Three visits past two overlapping cameras arrive as six stays, and
// every total built from them counts the same minutes twice.
//
// Five seconds, matching the live timeline's own merge window, so the two
// views cannot disagree about what one visit is. Two constants for one idea is
// how they drift apart.
export const OVERLAP_MERGE_SEC = 5;

// A record is captured, then written to the search index a moment later. Past
// this much lag the two are different facts worth showing separately: a search
// run at 14:03 cannot return a 14:02 sighting that lands at 14:06, and an
// operator reading only the capture time sees that absence as the person not
// being there. Below it, the gap is pipeline noise and one time is clearer.
// Mirrors the service's journey_save_delay_notice_sec.
export const SAVE_DELAY_NOTICE_SEC = 30;

/**
 * Seconds between a stay being captured and becoming searchable, or null when
 * there is nothing worth saying: no save time recorded (older records), or a
 * lag inside SAVE_DELAY_NOTICE_SEC.
 *
 * A negative delay means a camera clock ahead of ours, not a record saved
 * before it happened — reported as null rather than as a time going backwards.
 */
export function saveDelaySec(block, thresholdSec = SAVE_DELAY_NOTICE_SEC) {
  const saved = block?.savedAtMs;
  const captured = block?.startMs;
  if (saved == null || captured == null) return null;
  const delay = Math.round((saved - captured) / 1000);
  return delay > thresholdSec ? delay : null;
}

// How close to "now" a window has to end before its last stretch is still
// being written. Generous on purpose: the point is to decide whether the
// question "is this window settled?" is worth asking at all, not to predict
// the lag.
export const WINDOW_EDGE_FRESH_SEC = 600;

/**
 * Whether the end of a search window is recent enough that the index may not
 * have caught up, and by how much — measured, not assumed.
 *
 * The defect this answers is not the missing minute. It is the page saying a
 * day is complete when the pipeline is still writing the end of it: a search at
 * 14:30 cannot see a 14:29:40 sighting that lands in the index at 14:30:10, and
 * reports "last seen 09:51" as though nothing came after. An investigator reads
 * that as "she left", which is a conclusion the data never supported.
 *
 * Cutting the window short instead — searching only up to 14:29 — trades real
 * records for a guess about the pipeline, and the guess is wrong on exactly the
 * busy day when it matters. So the window keeps every record and the page stops
 * over-claiming.
 *
 * `worstDelaySec` is taken from this result's own blocks: every record carries
 * when it became searchable, so the lag is in the data already and needs no
 * extra query. Null when no block recorded one (older records), in which case
 * the notice stays general rather than inventing a number.
 *
 * Returns null when the window ended long enough ago to be settled — most
 * searches — so the page says nothing at all.
 */
export function windowEdge(summary, { windowEndMs, nowMs = Date.now() } = {}) {
  if (!summary || windowEndMs == null) return null;
  const sinceEnd = (nowMs - windowEndMs) / 1000;
  if (!(sinceEnd < WINDOW_EDGE_FRESH_SEC)) return null;

  const worst = summary.worstSaveDelaySec ?? null;
  return {
    // The notice is about the end of the window, so it is pinned to the window,
    // not to "now": a result left open on screen does not start claiming a
    // staler edge the longer nobody touches it.
    atMs: windowEndMs,
    worstDelaySec: worst,
    // Only meaningful with a measured delay. Deliberately the WORST delay in
    // the result and not the average: the question is how far back the page
    // can still be wrong, and an average hides the slow camera.
    unsettledFromMs: worst != null ? windowEndMs - worst * 1000 : null,
  };
}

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

// The SENTINEL for a camera whose site we cannot resolve -- not a label, and
// never printed. A camera reaches this page through the AI service, which
// carries no site; the page maps it back by camera code, and one that is
// missing from that list (deleted, or another tenant's) gets this rather than
// a guessed site. Blocks carry it so a day can count its real sites without
// treating "unset" as one.
//
// Nothing renders this string. There is exactly one sentence in this product
// for "nobody has said where this camera is" -- `NO_SITE_SET` in camera-ref,
// "No site set" -- and it is said on the one stay open on screen (StayPanel),
// not on every row of a list. Two spellings of the same admission is how the
// journey and the tracker came to word it differently for the same camera.
export const NO_SITE = 'Site not set';

/**
 * "Site > Camera" on one line — the place first, so a reader going down a list
 * of stays sees where before which lens. One formatter for every surface that
 * names a stop (stay rows, timeline bars, the printable report), so the shape
 * cannot drift between them. A camera whose site never resolved reads as its
 * own name rather than carrying a placeholder.
 *
 * The shape itself lives in `camera-ref`, shared with the journey screen: the
 * stops on "Where they went" are these same sightings, and the two pages are
 * read side by side. This wrapper only unwraps the NO_SITE sentinel, which is
 * a presence-model idea — blocks carry it so a day can count its real sites
 * without treating "unset" as one.
 */
export const placeLabel = (site, camera) => sitedLabel(
  site && site !== NO_SITE ? site : null,
  camera,
);

/** Every camera on a stay, as a list, whichever shape the block arrived in. */
const camerasOf = (block) => (block?.cameras?.length
  ? block.cameras
  : [{ cameraKey: block?.cameraKey, cameraLabel: block?.cameraLabel, site: block?.site }]);

/**
 * The site line under a stay in a LIST — "Lobby", "Lobby + Yard", or nothing.
 *
 * Nothing is the point. A camera nobody has placed contributes no words at
 * all, and a stay where none of its cameras is placed gets an empty string,
 * which the row then leaves out entirely.
 *
 * It used to print "not in a camera group" on every such row. A day's results
 * are dozens of rows deep and most cameras in this product are on no recorder
 * yet, so that was the same five words repeated down the whole column — which
 * is read as decoration rather than as a thing to fix, and it crowded out the
 * one fact the line exists for. The admission is made ONCE instead, on the
 * stay the operator has opened (StayPanel), where there is a link that clears
 * it. Said in a list it is noise; said on the open stay it is a task.
 *
 * Two different sites still both appear: there the site is the thing telling
 * the cameras apart, and dropping one would merge two places into one line.
 */
export function siteLine(block) {
  const sites = [...new Set(camerasOf(block).map((c) => c.site))];
  return sites.filter((x) => x && x !== NO_SITE).join(' + ');
}

/**
 * Does this stay need the admission that nobody has said where its camera is?
 *
 * Two conditions, and the second is what keeps the note honest:
 *
 *   no site on ANY camera of the stay — otherwise the heading already says
 *     where it happened, and the note would contradict it.
 *   at least one camera we can NAME — a camera with neither a name nor a site
 *     is one this account no longer has (deleted, or another tenant's). Its
 *     place is not a setting anybody forgot, Camera setup cannot put it back,
 *     and a "set it up" link would be a dead end.
 *
 * The same pair of rules the journey applies on its played stop, so the two
 * person screens admit the same gap about the same camera.
 */
export function needsSiteNote(block) {
  const cameras = camerasOf(block);
  if (cameras.some((c) => c.site && c.site !== NO_SITE)) return false;
  return cameras.some((c) => c.cameraLabel && c.cameraLabel !== UNNAMED_CAMERA);
}

/**
 * What a stay is called, however many cameras reported it.
 *
 * A merged stay that named only the camera whose picture is on screen would
 * have quietly dropped the other one, which is the single thing a merge must
 * not do: the operator would have no way to tell a one-camera visit from a
 * two-camera one, and no way to know the second camera's frames are in the
 * drawer. Where the cameras share a site the site is said once -- "Lobby >
 * Front Door + Side Door", not "Lobby > Front Door + Lobby > Side Door".
 */
export function stayLabel(block) {
  const cams = block?.cameras?.length ? block.cameras : null;
  if (!cams) return placeLabel(block?.site, block?.cameraLabel);
  if (cams.length === 1) return placeLabel(cams[0].site, cams[0].cameraLabel);

  const sites = new Set(cams.map((c) => c.site));
  const names = cams.map((c) => c.cameraLabel).join(' + ');
  if (sites.size === 1) return placeLabel([...sites][0], names);
  return cams.map((c) => placeLabel(c.site, c.cameraLabel)).join(' + ');
}

const ms = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/**
 * The local hour a "day" starts at. 0 = midnight, which is what a calendar
 * means by a day and what an operator asking "what did they do on Tuesday"
 * means too.
 *
 * It is a named constant rather than an implied midnight because the boundary
 * is a real decision with a cost: a stay that runs across it belongs to two
 * days, and a site whose shift runs 22:00-06:00 has every night cut in half by
 * it. Nothing here moves the boundary to hide that — a crossing stay is kept
 * whole and flagged (continuesIntoNextDay / continuesFromPreviousDay) so the
 * row says what happened instead of reading as two shorter visits. Changing
 * this to 6 would group a night shift onto one row; dayKey, the day anchor and
 * the crossing flags all follow from here, so they cannot disagree about where
 * the line is.
 */
export const DAY_STARTS_AT_HOUR = 0;

/** Local calendar day of a timestamp, as a sortable key. */
export function dayKey(msValue) {
  const d = new Date(msValue);
  // Before the boundary hour, the timestamp belongs to the previous date. At
  // DAY_STARTS_AT_HOUR = 0 this never fires and the key is the plain local date.
  if (d.getHours() < DAY_STARTS_AT_HOUR) d.setDate(d.getDate() - 1);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The start of the day a timestamp belongs to, by the same boundary. */
export function dayStartMs(msValue) {
  const d = new Date(msValue);
  if (d.getHours() < DAY_STARTS_AT_HOUR) d.setDate(d.getDate() - 1);
  d.setHours(DAY_STARTS_AT_HOUR, 0, 0, 0);
  return d.getTime();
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
 * Stays that overlap in time become one stay, whatever camera reported them.
 *
 * The defect this exists for: the service files every hit under its camera
 * before it compares a single timestamp, so two cameras pointed at one
 * doorway cannot produce one stay however simultaneous they are. An operator
 * with two cameras saw six stays for three visits, and "Total time seen" --
 * the stays added up -- reported eight minutes for one four-minute visit.
 *
 * Transitive on purpose: A overlaps B, B overlaps C, and all three are one
 * place even where A and C never touch. Three cameras on one door is a real
 * arrangement, and merging only in pairs would leave it reading as two.
 *
 * What a merged stay must NOT do is hide the evidence it was built from. It
 * names every camera, pools every record in time order and recounts its
 * breaks over the pool -- a gap one camera did not see, because the other one
 * did, was never a break in the visit.
 *
 * Never across a day boundary. A stay spanning midnight would undo the
 * boundary pairing that exists to stop one visit reading as two arrivals, and
 * there is no real case for it: a visit straddling midnight is already two
 * stays at ONE camera, which is a different rule.
 */
export function mergeOverlapping(blocks, mergeSec = OVERLAP_MERGE_SEC, breakGapSec = BREAK_GAP_SEC) {
  if (!blocks || blocks.length < 2) return blocks ? [...blocks] : [];

  const ordered = [...blocks].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const groups = [];
  let group = [ordered[0]];
  // `reach` is the group's furthest end, not its last member's. Sorting is by
  // start, so a long stay followed by a short one inside it would otherwise
  // pull the reach backwards and split a group that is one visit.
  let reach = ordered[0].endMs;

  for (let i = 1; i < ordered.length; i += 1) {
    const b = ordered[i];
    const touches = b.startMs - reach <= mergeSec * 1000;
    if (touches && dayKey(b.startMs) === dayKey(group[0].startMs)) {
      group.push(b);
      reach = Math.max(reach, b.endMs);
    } else {
      groups.push(group);
      group = [b];
      reach = b.endMs;
    }
  }
  groups.push(group);

  return groups.map((g) => (g.length === 1 ? g[0] : fuse(g, breakGapSec)));
}

/** One stay out of several that were the same visit. */
function fuse(group, breakGapSec) {
  const startMs = Math.min(...group.map((b) => b.startMs));
  const endMs = Math.max(...group.map((b) => b.endMs));
  // The cover is the clearest look at the face, which is not necessarily the
  // camera the merged stay is filed under -- so the two are chosen separately
  // and the cover carries its own camera's label where it is shown.
  const best = group.reduce((a, b) => (b.bestSimilarity > a.bestSimilarity ? b : a));

  const cameras = [];
  for (const b of group) {
    if (!cameras.some((c) => c.cameraKey === b.cameraKey)) {
      cameras.push({ cameraKey: b.cameraKey, cameraLabel: b.cameraLabel, site: b.site });
    }
  }

  const records = group
    .flatMap((b) => b.records)
    .sort((a, b) => (ms(a.occurred_at) ?? 0) - (ms(b.occurred_at) ?? 0));

  return {
    ...best,
    // The id must be derived from the group, not borrowed from one member:
    // an address like /stay/:id has to name the stay that is on screen, and
    // reusing the cover's id would make two different merges collide the
    // moment the cover changed.
    id: group.map((b) => b.id).sort().join('+'),
    startMs,
    endMs,
    durationSec: Math.round((endMs - startMs) / 1000),
    cameras,
    // Kept as the cover's, so everything already reading these two fields --
    // the colour slot, the day legend, the stay row's fallback label -- keeps
    // working and shows the camera whose picture is on screen.
    cameraKey: best.cameraKey,
    cameraLabel: best.cameraLabel,
    site: best.site,
    records,
    // Not the cover's alone. `...best` would have spread one sighting here and
    // the clip for a two-camera visit would have played one camera's footage.
    sightings: group.flatMap((b) => b.sightings ?? (b.sighting ? [b.sighting] : [])),
    candidateCount: group.reduce((n, b) => n + (b.candidateCount ?? 0), 0),
    breaks: countBreaks(records, breakGapSec),
    // The earliest save time in the group: the visit became searchable when
    // its first record did, not when its slowest camera caught up.
    savedAtMs: group.map((b) => b.savedAtMs).filter((x) => x != null).sort((a, b) => a - b)[0] ?? null,
    continuesIntoNextDay: group.some((b) => b.continuesIntoNextDay),
    continuesFromPreviousDay: group.some((b) => b.continuesFromPreviousDay),
    mergedFrom: group.length,
  };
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

/**
 * `hours` hour-marks after `fromMs`, walking the local clock one hour at a time.
 *
 * One `setHours(getHours() + n)` would be shorter and is wrong on the day a
 * zone springs forward: 02:00 does not exist, so counting 1-by-1 from midnight
 * reaches 13:00 on the twelfth step while `setHours(+12)` names 12:00. Walking
 * is what makes this the exact inverse of hoursIntoDay below, which is the only
 * property the axis needs: every mark it produces is a real local hour, and no
 * block can land outside the range built from its own offsets. India has no DST,
 * so this costs nothing there and stops being a trap the day a tenant elsewhere
 * is added.
 */
export function addLocalHours(fromMs, hours) {
  const d = new Date(fromMs);
  const step = hours < 0 ? -1 : 1;
  for (let i = 0; i < Math.abs(hours); i += 1) d.setHours(d.getHours() + step);
  return d.getTime();
}

/**
 * Whole hour-marks from a day's start to `t`.
 *
 * Written as the walk back from addLocalHours so the two are inverse by
 * construction rather than by argument. Dividing the elapsed ms by an hour
 * happens to agree with it from a local-midnight anchor, DST days included, but
 * only while addLocalHours walks too — and a reader cannot see that from the
 * division. Can exceed 24: a stay running past midnight is 24-something hours
 * into its own day, not back at zero.
 */
export function hoursIntoDay(dayStart, t) {
  const d = new Date(dayStart);
  let h = 0;
  while (d.getTime() <= t) {
    d.setHours(d.getHours() + 1);
    h += 1;
  }
  return h - 1;
}

/** As above, rounded up: the first hour mark at or after `t`. */
function hoursIntoDayCeil(dayStart, t) {
  const floor = hoursIntoDay(dayStart, t);
  return addLocalHours(dayStart, floor) === t ? floor : floor + 1;
}

/**
 * One axis shared by every day in the result, as hours from a day's own start.
 *
 * dayAxis() gives each day its own range, so every bar fills its whole row and
 * a two-hour day draws the same size as a nine-hour one. At one day that is
 * harmless. At seven it makes the shortest day look like the longest, which is
 * the opposite of what a bar is for — so collapsed days, the ones being
 * compared, are drawn on this instead.
 *
 * It spans only the hours the result actually uses. Padding to 00:00-24:00
 * would be simpler and would waste most of a 9-to-6 site's bar on empty night,
 * squeezing the working day into the middle third.
 *
 * Returned as hour offsets, not timestamps, because the comparison is between
 * times of day on different dates: 09:00 Monday and 09:00 Wednesday have to
 * land in the same place. `endHour` may exceed 24 where a stay crosses
 * midnight, which widens the window rather than wrapping the stay around.
 */
export function resultAxis(days) {
  let startHour = Infinity;
  let endHour = -Infinity;
  for (const day of days || []) {
    for (const b of day.blocks) {
      startHour = Math.min(startHour, hoursIntoDay(day.dayStartMs, b.startMs));
      endHour = Math.max(endHour, hoursIntoDayCeil(day.dayStartMs, b.endMs));
    }
  }
  if (!Number.isFinite(startHour)) return { startHour: 0, endHour: 1, hours: 1 };
  if (endHour <= startHour) endHour = startHour + 1;      // an instant still needs an hour to be drawn in
  return { startHour, endHour, hours: endHour - startHour };
}

/**
 * The shared axis as real timestamps for one day, so a block's geometry is the
 * same arithmetic whichever axis it is drawn on.
 */
export function axisForDay(day, axis) {
  return {
    startMs: addLocalHours(day.dayStartMs, axis.startHour),
    endMs: addLocalHours(day.dayStartMs, axis.endHour),
  };
}

/**
 * The camera's name for a stay, or the admission that it has none.
 *
 * Resolved by the one resolver every screen uses (`camera-ref.js`), so a stay
 * card, a journey stop and the route player cannot disagree about what a
 * camera is called. `camera_code` is NOT a rung: it is the monitor id, a
 * database key, and the gateway leaves the name absent precisely when it could
 * not find the camera in THIS account. Printing the key there would present a
 * thing we could not resolve as a name.
 *
 * `fromPage` is the caller's own lookup (`cameraNameOf`), which maps the
 * monitor id back to this account's camera table. It is handed to the resolver
 * as a name rather than used raw, so a VMS row auto-created with the monitor
 * id in its name column cannot print that id here either.
 */
const cameraLabelOf = (s, fromPage = null) => cameraNameFor(resolveCamera({ ...s, label: fromPage }));

/**
 * Build the nested presence model.
 *
 * `sightings` are the service's clusters; `candidates` the raw records the
 * clusters were built from. A record belongs to the block on its camera whose
 * span contains it — the service clustered these same records, so on one
 * camera the spans cannot overlap and the owner is unambiguous.
 *
 * `siteOf(sighting)` resolves a site label; anything it cannot answer becomes
 * NO_SITE. `cameraNameOf(sighting)` resolves the camera's configured name —
 * a sighting arrives from the AI service carrying a camera code, not a name,
 * so without it a stay is headed by a monitor ID. Both are optional; the
 * sighting's own fields are the fallback. Returns null when there is nothing
 * to show, so a caller can render its own empty state.
 */
export function buildPresence(
  sightings,
  candidates = [],
  { siteOf, cameraNameOf, breakGapSec } = {},
) {
  // The server sends the gap it counted breaks at (SearchBlocksResponse
  // .break_gap_sec). Following it is the point: BREAK_GAP_SEC below is this
  // module's own copy of a service setting, and the moment someone retunes the
  // service the two disagree about the same stay. The constant stays as the
  // fallback for live mode, which groups in the browser and has no server
  // answer to follow.
  const breakGap = Number.isFinite(breakGapSec) && breakGapSec > 0
    ? breakGapSec
    : BREAK_GAP_SEC;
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
      // Every service sighting behind this stay. One for an ordinary stay, and
      // for a merged one every camera's -- the clip and the report are built
      // from these, so a merged stay carrying only its cover's would render a
      // video missing the other camera entirely.
      sightings: [s],
      site: (siteOf ? siteOf(s) : null) || NO_SITE,
      cameraKey: String(s.camera_id),
      cameraLabel: cameraLabelOf(s, cameraNameOf ? cameraNameOf(s) : null),
      // Always a list, even of one. A merged stay names several cameras, and
      // a consumer that had to check whether the field existed would read the
      // unmerged case as "no camera" rather than "one camera".
      cameras: [{
        cameraKey: String(s.camera_id),
        cameraLabel: cameraLabelOf(s, cameraNameOf ? cameraNameOf(s) : null),
        site: (siteOf ? siteOf(s) : null) || NO_SITE,
      }],
      startMs,
      endMs,
      // When the stay's opening record became searchable. null on records
      // written before the service logged it, which is not the same as "no
      // delay" — saveDelaySec() keeps the two apart.
      savedAtMs: ms(s.saved_at),
      durationSec: Math.round((endMs - startMs) / 1000),
      bestSimilarity: s.best_similarity || 0,
      snapshotUri: s.best_snapshot_uri || null,
      cover: s.cover || null,              // demo data carries its crop inline
      // candidate_count is the service's own count for the cluster; records is
      // what actually reached the browser. They differ when the search cap cut
      // the tail, so keep both rather than implying the page has them all.
      candidateCount: s.candidate_count ?? records.length,
      records,
      breaks: countBreaks(records, breakGap),
      // A stay that runs past the day boundary. Set below, because the second
      // half of the pair is only recognisable from its neighbour.
      continuesIntoNextDay: dayKey(endMs) !== dayKey(startMs),
      continuesFromPreviousDay: false,
    };
  });

  // ── One place, however many cameras saw it ──────────────────────────
  //
  // Done here, before the day-boundary pairing, the colour slots and the day
  // grouping, because every one of those counts stays: a merge afterwards
  // would leave a colour slot for a camera that no longer has a row of its
  // own, and a day holding two halves of one visit.
  const merged = mergeOverlapping(blocks, OVERLAP_MERGE_SEC, breakGap);

  // The other way a visit meets the boundary: it arrives already split. A query
  // bounded at midnight, or a service that clusters a day at a time, hands back
  // two stays at one camera — one ending just before the line, one starting
  // just after. Listed under two dates with nothing said, that reads as two
  // visits, and the second one's start time reads as an arrival.
  //
  // The test is the gap, not the clock: two stays closer together than
  // PRESENCE_GAP_SEC would have been one stay if a date had not come between
  // them. Only the labels change — the stays, their spans and every total stay
  // exactly as they were, because which of the two days the time belongs to is
  // not ours to decide.
  const byCameraBlocks = new Map();
  for (const b of merged) {
    if (!byCameraBlocks.has(b.cameraKey)) byCameraBlocks.set(b.cameraKey, []);
    byCameraBlocks.get(b.cameraKey).push(b);
  }
  for (const list of byCameraBlocks.values()) {
    list.sort((a, b) => a.startMs - b.startMs);
    for (let i = 1; i < list.length; i += 1) {
      const prev = list[i - 1];
      const next = list[i];
      const gapSec = (next.startMs - prev.endMs) / 1000;
      if (gapSec >= 0 && gapSec < PRESENCE_GAP_SEC && dayKey(prev.endMs) !== dayKey(next.startMs)) {
        prev.continuesIntoNextDay = true;
        next.continuesFromPreviousDay = true;
      }
    }
  }

  // Colour slots follow the camera, in the order the person first reached one —
  // never by how long they stayed. Ranking by magnitude would repaint every
  // camera whenever a filter changed the set, so the same door would be a
  // different colour on two searches of the same week.
  const cameraOrder = [];
  for (const b of [...merged].sort((x, y) => x.startMs - y.startMs)) {
    for (const c of b.cameras) {
      if (!cameraOrder.includes(c.cameraKey)) cameraOrder.push(c.cameraKey);
    }
  }
  const slotOf = (key) => {
    const i = cameraOrder.indexOf(key);
    return i >= 0 && i < SERIES_SLOTS ? i : -1;
  };
  for (const b of merged) {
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
  for (const b of merged) {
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
        for (const c of b.cameras) {
          if (!cams.has(c.cameraKey)) {
            cams.set(c.cameraKey, {
              cameraKey: c.cameraKey,
              cameraLabel: c.cameraLabel,
              site: c.site,
              colorIndex: slotOf(c.cameraKey),
              stays: 0,
              seenSec: 0,
            });
          }
          const cam = cams.get(c.cameraKey);
          cam.stays += 1;
          // The stay's own duration, not a share of it. Two cameras that
          // watched the same four minutes each watched four minutes; it is
          // the DAY total that must not add them twice, and that is taken
          // from the stays, not from here.
          cam.seenSec += b.durationSec;
        }
      }
      return {
        day,
        startMs: ordered[0].startMs,
        // The day's own start, by DAY_STARTS_AT_HOUR — the origin the shared
        // axis is measured from. Taken from the first stay rather than parsed
        // back out of `day`, so one rule decides which day a time is on.
        dayStartMs: dayStartMs(ordered[0].startMs),
        blocks: ordered,
        axis: dayAxis(ordered),
        continuesIntoNextDay: ordered.some((b) => b.continuesIntoNextDay),
        continuesFromPreviousDay: ordered.some((b) => b.continuesFromPreviousDay),
        seenSec: ordered.reduce((n, b) => n + b.durationSec, 0),
        cameras: [...cams.values()],
      };
    });

  const allRecords = [...byCamera.values()].flat().sort((a, b) => a.t - b.t).map((x) => x.c);

  return {
    summary: {
      // Every figure here is taken from `merged`, not from `blocks`. The
      // difference is the whole point: two cameras on one four-minute visit
      // arrive as two stays, and `blocks.reduce(... durationSec)` reported
      // eight minutes for it. The stay count at least looked odd enough to
      // question; eight minutes just looked like an answer.
      firstSeenMs: Math.min(...merged.map((b) => b.startMs)),
      lastSeenMs: Math.max(...merged.map((b) => b.endMs)),
      // First sighting to last, gaps included — NOT time on camera. Kept
      // beside totalSeenSec rather than instead of it: they answer different
      // questions ("how long were they around" against "how long did a camera
      // actually see them"), and the two were showing up in different places
      // on the page, each unlabelled, reading as a contradiction.
      spanSec: Math.round(
        (Math.max(...merged.map((b) => b.endMs)) - Math.min(...merged.map((b) => b.startMs))) / 1000,
      ),
      // Cameras, still — one per distinct camera across every merged stay, so
      // a merge does not make a door disappear from the count. It is called
      // Locations on screen and it counts cameras, which is honest only while
      // one camera is one place; the place grouping that would fix that is
      // chapter 26's change 6 and needs data the product does not hold.
      locationCount: new Set(merged.flatMap((b) => b.cameras.map((c) => c.cameraKey))).size,
      siteCount: new Set(
        merged.flatMap((b) => b.cameras.map((c) => c.site)).filter((x) => x !== NO_SITE),
      ).size,
      dayCount: days.length,
      // Time the person was actually in view: the stays added up, NOT the span
      // from first to last, which would also count the hours they were away.
      totalSeenSec: merged.reduce((n, b) => n + b.durationSec, 0),
      blockCount: merged.length,
      recordCount: allRecords.length,
      breakGapSec: breakGap,
      // The slowest any stay in this result took to become searchable. Carried
      // so windowEdge() can say how far back the index may still be catching
      // up without asking the service anything. Null when no record carried a
      // save time, which is why absent is not the same as zero.
      worstSaveDelaySec: (() => {
        const seen = merged
          .map((b) => saveDelaySec(b, 0))
          .filter((d) => d != null && d > 0);
        return seen.length ? Math.max(...seen) : null;
      })(),
    },
    days,
    // One scale for every day, so collapsed rows can be compared. Days are
    // already built, so this is measured off their real blocks and anchors.
    resultAxis: resultAxis(days),
    blocks: merged,
    records: allRecords,
  };
}
