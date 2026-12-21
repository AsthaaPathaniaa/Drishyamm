/**
 * The person-tracker search, kept across navigation for one browser session.
 *
 * The page held the whole investigation in local state: the photo, the stays,
 * the raw records, the filters. React throws all of it away the moment the
 * operator leaves /person-tracker — and leaving is normal work. They find the
 * person, open Playback to watch one of the stays, come back, and the page is
 * an empty dropzone again: the photo gone, so even re-running the search means
 * finding the image on disk a second time.
 *
 * ── What actually has to be stored ──────────────────────────────────────
 *
 * Not `previewUrl`. That is a blob: URL minted by URL.createObjectURL and it
 * dies twice over — the effect that made it revokes it on unmount, and the URL
 * is scoped to the document that created it, so a stored one would be a dead
 * link after a remount even if nothing revoked it. The preview is DERIVED from
 * the File, which is why nothing here stores it: restore the File and the
 * existing effect mints a fresh preview on its own.
 *
 * And the File itself is not optional. It is not only what the dropzone shows;
 * it is what `runSearch`, the live poll and `reviewSessionAsDay` post. Restore
 * the results without it and the operator gets a page of findings whose every
 * control is disabled — results they cannot refresh, extend or watch live.
 *
 * So the photo's BYTES are stored, base64 in sessionStorage (which holds
 * strings only), and the File is rebuilt from them. Byte-exact, deliberately:
 * a re-encoded or downscaled copy is a different image to the face service, so
 * searching again after a return would quietly answer about a slightly
 * different person than the results already on screen.
 *
 * ── Session, not forever ────────────────────────────────────────────────
 *
 * sessionStorage, not localStorage: a face photo of someone under
 * investigation is not something to leave on a shared control-room machine
 * until somebody thinks to clear it. The tab is the lifetime an operator
 * expects, and `clearKeptSearch()` ends it earlier on logout and on login —
 * sessionStorage outlives a sign-out, so without that the next operator in the
 * same tab would open the page on the last one's subject.
 *
 * ── A live watch is not kept ────────────────────────────────────────────
 *
 * Deliberately. A watch accumulates its stops in a ref across polls while
 * `searchResult` holds only the latest poll, so storing both and restoring
 * them into the day view pairs a session's stays with one poll's records — the
 * very mismatch `reviewSessionAsDay` exists to avoid. Restoring it as a live
 * watch is no better: polling resumes over a rolling window, so anything the
 * person did while the operator was on another page is simply absent, and the
 * circles would draw that hole as a continuous route. What is kept is the
 * photo and the filters, which is one click from a new watch — and an operator
 * who wants the watch itself to survive has "Review as a day", which turns it
 * into a real search, and a real search IS kept.
 *
 * ── When it does not fit ────────────────────────────────────────────────
 *
 * sessionStorage is about 5 MB per origin and this page is not its only
 * tenant (playback keeps its camera thumbnails there too), while an upload may
 * be 10 MB and a busy day's records several more. A write that does not fit
 * throws, so `writeKeptSearch` steps down rather than losing everything: full
 * snapshot, then photo and filters without the results, then filters alone.
 * What was dropped is stored alongside what survived, so the page can say
 * which part is missing instead of showing a half-restored search as if it
 * were whole — and each thing it says points at a control on the page that
 * puts it right.
 *
 * Pure functions, no React and no DOM beyond the storage object passed in, so
 * node --test can exercise the parts that must not go wrong silently.
 */

import { shortDay, shortTime } from './time-format.js';

export const KEPT_SEARCH_KEY = 'personTracker.search.v1';
const VERSION = 1;

/**
 * How long a restored search may go unqualified.
 *
 * The page already said a result was the one left open. It never said WHEN,
 * and timeless is the wrong tense for evidence: a search run two minutes ago
 * and one run fifteen hours ago restored identically, and read identically.
 * An operator coming in at 09:00 to a tab left open overnight sees a full
 * day's findings with nothing to suggest they end at yesterday teatime.
 *
 * Two hours, because the unit that matters is a shift rather than a day: a
 * calendar-day rule would call 23:50 stale at 00:30, half an hour later, and
 * would call 08:00 fresh at 19:00. Time since the search is the honest test.
 */
export const STALE_AFTER_SEC = 7200;

/**
 * When a restored result was found, and whether that is long enough ago to say
 * so plainly. `at` is null for a result written before this was stored, which
 * is not the same as "just now": an unknown age is reported as unknown.
 */
export function searchAge(at, now = Date.now()) {
  if (!Number.isFinite(at) || at > now + 60_000) return { known: false, stale: true, label: 'earlier' };
  const agoSec = Math.max(0, Math.floor((now - at) / 1000));
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const wasYesterday = new Date(at).toDateString() === yesterday.toDateString();

  let label;
  if (agoSec < 60) label = 'a moment ago';
  else if (sameDay) label = `at ${shortTime(new Date(at).toISOString())} today`;
  else if (wasYesterday) label = `yesterday at ${shortTime(new Date(at).toISOString())}`;
  else label = `on ${shortDay(at)} at ${shortTime(new Date(at).toISOString())}`;

  return { known: true, stale: agoSec >= STALE_AFTER_SEC, label, agoSec };
}

// The filter choices the controls actually offer. Both the <select>s and the
// validator below read these, so a new window length cannot be added to one
// and not the other — which would look like it worked and then be dropped on
// the way back, leaving a select with a value no option matches (it renders
// blank, and the next search runs on a window the operator never chose).
export const LOOK_BACK_OPTIONS = Object.freeze([
  { days: 1, label: '24 hours' },
  { days: 3, label: '3 days' },
  { days: 7, label: '7 days (default)' },
  { days: 14, label: '14 days' },
  { days: 30, label: '30 days' },
]);

export const LIVE_WINDOW_OPTIONS = Object.freeze([
  { minutes: 5, label: 'Last 5 minutes' },
  { minutes: 15, label: 'Last 15 minutes' },
  { minutes: 30, label: 'Last 30 minutes' },
  { minutes: 60, label: 'Last 1 hour' },
]);

// The strictness slider's own range. Kept here with the restore rule that
// has to agree with it: a stored value outside the track cannot be moved back
// by dragging, so it is rejected rather than restored.
export const MIN_SIMILARITY = Object.freeze({ min: 0.3, max: 0.9, step: 0.05 });

// Phases worth coming back to.
//
// 'searching' is not one of them: its request died with the page, so restoring
// it would show a spinner with nothing behind it and a disabled Search button —
// a page waiting for an answer that can never arrive. It comes back as 'idle',
// with the photo and filters still set, which is one click from the search it
// was in the middle of.
const RESTORABLE_PHASES = new Set(['reviewed', 'stitching', 'ready']);

/** This tab's store, or null where storage is blocked (private mode, policy). */
export function browserSession() {
  try { return window.sessionStorage; } catch { return null; }
}

// ── the photo ──────────────────────────────────────────────────────────

// String.fromCharCode is applied to the chunk, so the chunk has to stay inside
// the argument limit; 32 KB is the usual safe size.
const CHUNK = 0x8000;

/**
 * A File as it can be stored: name, type and base64 bytes. Async because
 * reading a Blob is, which is why the page reads the photo once when it is
 * accepted rather than at save time — a save that had to await could not be
 * driven by an effect that runs as the operator walks out of the page.
 */
export async function photoFromFile(file) {
  if (!file) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return {
    name: file.name || 'photo',
    type: file.type || 'image/jpeg',
    data: btoa(binary),
  };
}

/** The File back again — the same bytes, name and type that were uploaded. */
export function fileFromPhoto(photo) {
  if (!photo || typeof photo.data !== 'string') return null;
  try {
    const binary = atob(photo.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], photo.name || 'photo', { type: photo.type || 'image/jpeg' });
  } catch {
    // Truncated or hand-edited storage. The photo is simply not restored,
    // which the page says out loud; it never substitutes a broken File that
    // the next search would upload as the subject.
    return null;
  }
}

// ── what gets written ──────────────────────────────────────────────────

/**
 * The page's state as a snapshot. Decides what is worth keeping; writing it is
 * `writeKeptSearch`'s job and reading it back is `readKeptSearch`'s.
 */
export function buildKeptSearch({
  demoMode = false,
  liveMode = false,
  photo = null,
  windowDays,
  minSimilarity,
  liveWindowMin,
  phase = 'idle',
  sightings = [],
  searchResult = null,
  job = null,
  mapData = null,
  // When the search that produced `sightings` actually answered. The page owns
  // this, and it must NOT be Date.now() here: buildKeptSearch runs on every
  // change to the page -- a nudge of the strictness slider rewrites the
  // snapshot -- so a clock read at write time would stamp a fifteen-hour-old
  // result as fresh the moment anything was touched.
  resultAt = null,
} = {}) {
  const filters = { windowDays, minSimilarity, liveWindowMin };

  // Demo data is synthetic and labelled as such on every panel that shows it.
  // Restoring it would bring it back without the presenter who asked for it,
  // and a demo stay that outlives its session is exactly the thing that could
  // be read as a real hit. The demo is a click away; it is not kept.
  if (demoMode) return { v: VERSION, photo: null, filters, result: null, liveWasOn: false };

  // Results are kept only with the photo that found them.
  //
  // Not tidiness: every way back into an investigation posts the File — Search
  // cameras, Live tracking, Review as a day — so stays restored without one
  // are findings the operator cannot extend, refresh or follow, under a
  // dropzone that says "Upload a face first". It is also the order the quota
  // ladder below already works in, for the same reason: the photo is the one
  // part they cannot get back with a click.
  //
  // The case this closes is not hypothetical. Reading the photo is
  // asynchronous, so there is a moment after an upload when the page has a
  // File and no stored copy of it, and a Blob that will not read leaves it
  // that way for good.
  const hasResult = sightings.length > 0 || searchResult != null;
  const keepResult = Boolean(photo) && !liveMode && RESTORABLE_PHASES.has(phase) && hasResult;

  return {
    v: VERSION,
    photo,
    filters,
    result: keepResult ? { phase, sightings, searchResult, job, mapData, at: resultAt } : null,
    liveWasOn: Boolean(liveMode),
  };
}

/**
 * Write the snapshot, stepping down until something fits.
 *
 * Returns what had to be dropped ('results', 'photo', or 'all' when even the
 * filters would not go in), or null when the whole snapshot was written. The
 * same word is stored with the snapshot, because the page that needs to say so
 * is the one that reads it back, a navigation later.
 */
export function writeKeptSearch(snapshot, storage = browserSession()) {
  if (!storage || !snapshot) return null;

  const attempts = [{ payload: snapshot, dropped: null }];
  // Results are the heavy part — up to 5,000 raw records — and the only part
  // the operator can rebuild with one click, as long as the photo survived.
  if (snapshot.result) {
    attempts.push({ payload: { ...snapshot, result: null, dropped: 'results' }, dropped: 'results' });
  }
  if (snapshot.photo) {
    attempts.push({ payload: { ...snapshot, photo: null, result: null, dropped: 'photo' }, dropped: 'photo' });
  }

  for (const { payload, dropped } of attempts) {
    try {
      storage.setItem(KEPT_SEARCH_KEY, JSON.stringify(payload));
      return dropped;
    } catch { /* over quota — try the next, smaller shape */ }
  }

  // Nothing fit. Leave no earlier snapshot behind: a stale photo under a page
  // that has moved on is worse than an empty one.
  clearKeptSearch(storage);
  return 'all';
}

export function clearKeptSearch(storage = browserSession()) {
  try { storage?.removeItem(KEPT_SEARCH_KEY); } catch { /* blocked storage */ }
}

// ── what gets read back ────────────────────────────────────────────────

const validPhoto = (p) => !!p && typeof p.data === 'string' && p.data.length > 0;

// A stitch is restorable only while there is a job id to poll or link to.
// Without one, 'stitching' would leave the page saying "Rendering…" against
// nothing, and 'ready' would offer a video and a report with no URL behind
// them. Both come back as the finished search they were rendered from, where
// Generate is a click away.
function validResult(r) {
  if (!r || typeof r !== 'object') return null;
  if (!Array.isArray(r.sightings)) return null;
  if (!r.sightings.length && r.searchResult == null) return null;
  const phase = RESTORABLE_PHASES.has(r.phase) ? r.phase : null;
  if (!phase) return null;
  const hasJob = typeof r.job?.job_id === 'string' && r.job.job_id.length > 0;
  const renders = phase === 'stitching' || phase === 'ready';
  // A missing or unusable stamp becomes null rather than a guess. The notice
  // then says "earlier" instead of naming a time it does not know, which is
  // the one thing worse than saying nothing.
  const at = Number.isFinite(r.at) && r.at > 0 ? r.at : null;
  return {
    phase: renders && !hasJob ? 'reviewed' : phase,
    sightings: r.sightings,
    searchResult: r.searchResult ?? null,
    job: hasJob ? r.job : null,
    mapData: hasJob ? (r.mapData ?? null) : null,
    at,
  };
}

/**
 * Validate a stored snapshot into what the page may use. Every field is
 * checked on its own and a bad one is simply absent, so a snapshot written by
 * an older build — or edited by hand — costs at most the part that no longer
 * makes sense, never the rest of the search.
 */
export function fromKeptSearch(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== VERSION) return null;

  const filters = {};
  const f = raw.filters || {};
  if (LOOK_BACK_OPTIONS.some((o) => o.days === f.windowDays)) filters.windowDays = f.windowDays;
  if (LIVE_WINDOW_OPTIONS.some((o) => o.minutes === f.liveWindowMin)) filters.liveWindowMin = f.liveWindowMin;
  if (typeof f.minSimilarity === 'number'
    && f.minSimilarity >= MIN_SIMILARITY.min
    && f.minSimilarity <= MIN_SIMILARITY.max) filters.minSimilarity = f.minSimilarity;

  const photo = validPhoto(raw.photo) ? raw.photo : null;
  const result = validResult(raw.result);
  const dropped = raw.dropped === 'results' || raw.dropped === 'photo' ? raw.dropped : null;
  const liveWasOn = raw.liveWasOn === true;

  // Filters alone are not a kept search — that is just the page's own
  // defaults, and announcing it would be a notice about nothing.
  if (!photo && !result && !dropped && !liveWasOn) {
    return Object.keys(filters).length ? { photo: null, filters, result: null, dropped: null, liveWasOn: false } : null;
  }
  return { photo, filters, result, dropped, liveWasOn };
}

export function readKeptSearch(storage = browserSession()) {
  let raw = null;
  try { raw = JSON.parse(storage?.getItem(KEPT_SEARCH_KEY) || 'null'); } catch { return null; }
  return fromKeptSearch(raw);
}

/**
 * What the page says about what came back, or null when there is nothing to
 * say. Every line names the control that settles it — upload, Search, the Live
 * toggle — because a banner describing a gap with no way to close it is just
 * the page complaining.
 */
export function keptSearchNotice(restored, now = Date.now()) {
  if (!restored) return null;
  if (restored.dropped === 'photo') {
    return 'The photo was too large for this browser to keep while you were away. '
      + 'Upload it again to search for this person.';
  }
  if (restored.dropped === 'results') {
    return 'The photo and filters were kept, but the results were too large for this browser to hold. '
      + 'Search cameras to get them back.';
  }
  if (restored.liveWasOn) {
    return 'Live tracking stopped when you left this page, and a watch is not kept. '
      + 'The photo and filters are as you left them — turn Live tracking back on to start a new watch.';
  }
  if (restored.result) {
    const age = searchAge(restored.result.at, now);
    // Stale first, because the order is the message. "This is the search you
    // left open" leads with reassurance; an operator reading a day-old answer
    // needs to be told its age before being told it is theirs.
    if (age.stale) {
      return `These results are from ${age.label} and do not include anything since. `
        + 'Search cameras again to bring them up to date.';
    }
    return `This is the search you left open, found ${age.label} and kept while this tab is open. `
      + 'Search cameras again for anything that has happened since.';
  }
  return null;
}
