/**
 * What must not go quietly wrong about keeping a search across navigation.
 *
 * The round trip is the whole point: a photo that comes back as different
 * bytes, or a filter the controls cannot show, fails in a way that looks like
 * it worked — the page renders, the operator searches again, and the answer is
 * about a slightly different question than the one they asked.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  KEPT_SEARCH_KEY,
  LIVE_WINDOW_OPTIONS,
  LOOK_BACK_OPTIONS,
  MIN_SIMILARITY,
  buildKeptSearch,
  clearKeptSearch,
  fileFromPhoto,
  fromKeptSearch,
  keptSearchNotice,
  searchAge,
  STALE_AFTER_SEC,
  photoFromFile,
  readKeptSearch,
  writeKeptSearch,
} from './kept-search.js';

// A sessionStorage stand-in with a byte budget, because the step-down ladder
// only exists for the browser that refuses the write.
function fakeStorage(limitBytes = Infinity) {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (v.length > limitBytes) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, v);
    },
    removeItem: (k) => map.delete(k),
  };
}

const PHOTO = { name: 'face.jpg', type: 'image/jpeg', data: 'AAECAwQ=' };
const FILTERS = { windowDays: 7, minSimilarity: 0.4, liveWindowMin: 15 };
const SIGHTINGS = [{ sighting_id: 's1', camera_code: 'CAM-01', started_at: '2026-12-15T09:00:00Z' }];

const snapshot = (over = {}) => buildKeptSearch({
  photo: PHOTO, ...FILTERS, phase: 'reviewed', sightings: SIGHTINGS, searchResult: { total_matched: 3 }, ...over,
});

// ── the photo ────────────────────────────────────────────────────────────

test('a photo survives the round trip byte for byte', async () => {
  // Not a readable image, deliberately: this code must not care what the bytes
  // mean, only that the face service receives exactly what was uploaded.
  const bytes = new Uint8Array(5000);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 31) % 256;
  const file = new File([bytes], 'subject.heic', { type: 'image/heic' });

  const back = fileFromPhoto(await photoFromFile(file));

  assert.equal(back.name, 'subject.heic');
  assert.equal(back.type, 'image/heic');
  assert.equal(back.size, bytes.length);
  assert.deepEqual(new Uint8Array(await back.arrayBuffer()), bytes);
});

test('a photo that cannot be decoded restores as nothing, never as a broken File', () => {
  assert.equal(fileFromPhoto({ name: 'f.jpg', type: 'image/jpeg', data: 'not base64!!' }), null);
  assert.equal(fileFromPhoto(null), null);
  assert.equal(fileFromPhoto({ name: 'f.jpg' }), null);
});

// ── what is kept ─────────────────────────────────────────────────────────

test('a finished search keeps its results', () => {
  const s = snapshot();
  assert.equal(s.photo, PHOTO);
  assert.equal(s.result.phase, 'reviewed');
  assert.deepEqual(s.result.sightings, SIGHTINGS);
  assert.equal(s.liveWasOn, false);
});

test('a live watch keeps the photo and filters but not the watch', () => {
  const s = snapshot({ liveMode: true });
  assert.equal(s.result, null, 'a session store the ref holds cannot be rebuilt from one poll');
  assert.equal(s.photo, PHOTO);
  assert.equal(s.liveWasOn, true);
  assert.deepEqual(s.filters, FILTERS);
});

test('results are not kept without the photo that found them', () => {
  // Reachable: the photo is read asynchronously, so a search can land before
  // the bytes are stored — and a Blob that will not read never stores them.
  // Restoring the stays alone would hand back findings whose Search, Live and
  // Review controls are all disabled for want of a file.
  assert.equal(snapshot({ photo: null }).result, null);
  assert.equal(snapshot({ photo: null }).photo, null);
});

test('demo data is never kept', () => {
  const s = snapshot({ demoMode: true });
  assert.equal(s.photo, null);
  assert.equal(s.result, null);
  assert.equal(s.liveWasOn, false);
});

test('a search still in flight is not kept as one', () => {
  // Premise: 'searching' is a phase the page can be in WITH stays already on
  // screen — `reviewSessionAsDay` sets it while the live session's stops are
  // still rendered. So this is not the empty case: there is a result to keep,
  // and it is the phase alone that says not to. Restoring it would spin for an
  // answer whose request died with the page, behind a disabled Search button.
  assert.equal(snapshot({ phase: 'searching' }).result, null);
  assert.equal(snapshot({ phase: 'idle' }).result, null);
});

// ── reading it back ──────────────────────────────────────────────────────

test('a written search reads back whole', () => {
  const storage = fakeStorage();
  assert.equal(writeKeptSearch(snapshot(), storage), null);

  const back = readKeptSearch(storage);
  assert.deepEqual(back.photo, PHOTO);
  assert.deepEqual(back.filters, FILTERS);
  assert.equal(back.result.phase, 'reviewed');
  assert.deepEqual(back.result.sightings, SIGHTINGS);
  assert.equal(back.dropped, null);
});

test('every filter the controls offer can be restored', () => {
  // The premise behind the validator: it rejects anything the <select>s cannot
  // show, so the lists it checks against must be the lists they render.
  for (const o of LOOK_BACK_OPTIONS) {
    const back = fromKeptSearch(snapshot({ windowDays: o.days }));
    assert.equal(back.filters.windowDays, o.days);
  }
  for (const o of LIVE_WINDOW_OPTIONS) {
    const back = fromKeptSearch(snapshot({ liveWindowMin: o.minutes }));
    assert.equal(back.filters.liveWindowMin, o.minutes);
  }
  // Auto-widen moves the window to 30 days on the operator's behalf, so 30 has
  // to be a value that comes back — otherwise the widened search is restored
  // under the narrow window it already failed at.
  assert.ok(LOOK_BACK_OPTIONS.some((o) => o.days === 30));
});

test('a filter no control can show is dropped, and the rest of the search is not', () => {
  const back = fromKeptSearch(snapshot({ windowDays: 90, minSimilarity: 2 }));
  assert.equal(back.filters.windowDays, undefined, 'a select with no matching option renders blank');
  assert.equal(back.filters.minSimilarity, undefined, 'a value off the slider cannot be dragged back');
  assert.equal(back.filters.liveWindowMin, 15);
  assert.deepEqual(back.photo, PHOTO);
  assert.equal(back.result.phase, 'reviewed');
});

test('the strictness slider accepts its own ends', () => {
  assert.equal(fromKeptSearch(snapshot({ minSimilarity: MIN_SIMILARITY.min })).filters.minSimilarity, MIN_SIMILARITY.min);
  assert.equal(fromKeptSearch(snapshot({ minSimilarity: MIN_SIMILARITY.max })).filters.minSimilarity, MIN_SIMILARITY.max);
});

test('a render with no job id comes back as the search it was rendered from', () => {
  for (const phase of ['stitching', 'ready']) {
    const back = fromKeptSearch(snapshot({ phase, job: null }));
    assert.equal(back.result.phase, 'reviewed', `${phase} with no job would claim a render that is not there`);
    assert.equal(back.result.job, null);
  }
  const live = fromKeptSearch(snapshot({ phase: 'stitching', job: { job_id: 'j-1' } }));
  assert.equal(live.result.phase, 'stitching');
  assert.equal(live.result.job.job_id, 'j-1');
});

test('junk, a foreign version and an empty store read as nothing', () => {
  assert.equal(fromKeptSearch(null), null);
  assert.equal(fromKeptSearch('nope'), null);
  assert.equal(fromKeptSearch({ ...snapshot(), v: 99 }), null);
  assert.equal(readKeptSearch(fakeStorage()), null);
  const corrupt = fakeStorage();
  corrupt.setItem(KEPT_SEARCH_KEY, '{oops');
  assert.equal(readKeptSearch(corrupt), null);
});

test('an empty page is not announced as a kept search', () => {
  const s = buildKeptSearch({ ...FILTERS });
  const back = fromKeptSearch(s);
  assert.equal(back.result, null);
  assert.equal(back.photo, null);
  assert.equal(keptSearchNotice(back), null, 'defaults are not news');
});

// ── when it does not fit ─────────────────────────────────────────────────

test('over quota, the results go and the photo stays', () => {
  const big = snapshot({ sightings: Array.from({ length: 400 }, (_, i) => ({ sighting_id: `s${i}`, padding: 'x'.repeat(100) })) });
  const full = JSON.stringify(big).length;
  const storage = fakeStorage(Math.floor(full / 2));

  assert.equal(writeKeptSearch(big, storage), 'results');

  const back = readKeptSearch(storage);
  assert.deepEqual(back.photo, PHOTO, 'the photo is the one thing the operator cannot rebuild with a click');
  assert.equal(back.result, null);
  assert.equal(back.dropped, 'results');
  assert.match(keptSearchNotice(back), /Search cameras/);
});

test('over quota again, the filters still survive and the page says the photo is gone', () => {
  const storage = fakeStorage(160);   // room for the filters, not the photo
  assert.equal(writeKeptSearch(snapshot(), storage), 'photo');

  const back = readKeptSearch(storage);
  assert.equal(back.photo, null);
  assert.equal(back.result, null);
  assert.equal(back.filters.windowDays, 7);
  assert.equal(back.dropped, 'photo');
  assert.match(keptSearchNotice(back), /Upload it again/);
});

test('when nothing fits, no earlier snapshot is left behind', () => {
  const storage = fakeStorage();
  writeKeptSearch(snapshot(), storage);
  assert.ok(storage.getItem(KEPT_SEARCH_KEY));

  const tiny = fakeStorage(0);
  tiny.map.set(KEPT_SEARCH_KEY, storage.getItem(KEPT_SEARCH_KEY));
  assert.equal(writeKeptSearch(snapshot({ windowDays: 30 }), tiny), 'all');
  assert.equal(tiny.getItem(KEPT_SEARCH_KEY), null, 'a stale photo under a page that moved on is worse than none');
});

test('blocked storage is not an error', () => {
  assert.equal(writeKeptSearch(snapshot(), null), null);
  assert.equal(readKeptSearch(null), null);
  clearKeptSearch(null);
});

// ── clearing ─────────────────────────────────────────────────────────────

test('clearing leaves nothing of the subject behind', () => {
  const storage = fakeStorage();
  writeKeptSearch(snapshot(), storage);
  clearKeptSearch(storage);
  assert.equal(storage.getItem(KEPT_SEARCH_KEY), null);
  assert.equal(readKeptSearch(storage), null);
});

// ── what the page says ───────────────────────────────────────────────────

test('a restored watch says why its stops are not there', () => {
  const back = fromKeptSearch(snapshot({ liveMode: true }));
  assert.match(keptSearchNotice(back), /Live tracking/);
  assert.equal(back.result, null);
});

test('a restored search says it is the one that was left open', () => {
  const at = Date.UTC(2026, 11, 15, 14, 0, 0);
  const back = fromKeptSearch(snapshot({ resultAt: at }));
  assert.match(keptSearchNotice(back, at + 60_000), /search you left open/);
  assert.equal(keptSearchNotice(null), null);
});

// ── how old the restored answer is ───────────────────────────────────────
//
// The premise first: before this, a search restored two minutes after it ran
// and one restored fifteen hours later produced the SAME sentence. The tests
// below are only meaningful because that was true.

test('a fresh restore names its time; a stale one leads with its age', () => {
  const at = Date.UTC(2026, 11, 15, 14, 0, 0);
  const fresh = fromKeptSearch(snapshot({ resultAt: at }));

  // Half an hour later: still the reassuring wording, but now dated.
  const soon = keptSearchNotice(fresh, at + 30 * 60_000);
  assert.match(soon, /search you left open/);
  assert.match(soon, /found at /, 'a fresh restore still says when');

  // Next morning: the age comes first, because that is the news.
  const later = keptSearchNotice(fresh, at + 19 * 3600_000);
  assert.match(later, /^These results are from yesterday at /);
  assert.match(later, /do not include anything since/);
  assert.doesNotMatch(later, /search you left open/,
    'a day-old answer must not open by reassuring the reader it is theirs');
});

test('two hours is the line, and it is the time that decides, not the date', () => {
  const at = Date.UTC(2026, 11, 15, 23, 50, 0);
  // Twenty past midnight: a different calendar day, half an hour old. A
  // date-based rule would call this stale, which would be wrong.
  assert.equal(searchAge(at, at + 30 * 60_000).stale, false);
  // Two hours exactly, same day: stale.
  assert.equal(searchAge(at, at + STALE_AFTER_SEC * 1000).stale, true);
  assert.equal(searchAge(at, at + STALE_AFTER_SEC * 1000 - 1).stale, false);
});

test('an unknown age is reported as unknown, never as just now', () => {
  // A snapshot written by the build before the stamp existed.
  const old = fromKeptSearch({ ...snapshot(), result: { ...snapshot().result, at: undefined } });
  assert.equal(old.result.at, null);
  const age = searchAge(old.result.at);
  assert.equal(age.known, false);
  assert.equal(age.stale, true, 'if we cannot date it we must not vouch for it');
  assert.match(keptSearchNotice(old), /from earlier/);
});

test('a clock that has gone backwards does not produce a future search', () => {
  const now = Date.UTC(2026, 11, 15, 14, 0, 0);
  const age = searchAge(now + 6 * 3600_000, now);
  assert.equal(age.known, false, 'a result stamped in the future is not a fresh one');
  assert.equal(age.stale, true);
});

test('the stamp follows the result, not the snapshot', () => {
  const at = Date.UTC(2026, 11, 15, 9, 0, 0);
  // The page rewrites its snapshot whenever anything changes. Moving the
  // strictness slider the next morning must not restamp yesterday's answer:
  // that is the exact bug that would make a stale result read as current.
  const nudged = buildKeptSearch({
    photo: PHOTO, ...FILTERS, minSimilarity: 0.55,
    phase: 'reviewed', sightings: SIGHTINGS, searchResult: { total_matched: 3 },
    resultAt: at,
  });
  assert.equal(fromKeptSearch(nudged).result.at, at);
});
