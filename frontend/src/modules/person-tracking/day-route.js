/**
 * The address of a day, and of one stay inside it.
 *
 * The day view had no address at all. Which day was expanded lived in a
 * useState inside DaySection, and which stay's drawer was open lived in
 * `openBlockId` further up — so an operator could find the one day that
 * mattered out of a fortnight, and have no way to say which day that was. The
 * back button left the page instead of closing the drawer, reloading reopened
 * the first day, and "look at the 12th" had to be said in words.
 *
 * ── Two pages, not one scroll ───────────────────────────────────────────
 *
 *   /person-tracker                      the form: photo, look-back,
 *                                        strictness, cameras, Search.
 *   /person-tracker/results              the answer, whichever mode is on —
 *                                        the live circles, a finished search,
 *                                        or "nothing above 40%".
 *   …/results/day/:day[/stay/:id]        an open day, and a stay inside it.
 *
 * Search is therefore a navigation, and back is the browser's own arrow.
 * pageForRoute() at the bottom of this file is the whole rule.
 *
 * ── The split with kept-search.js ───────────────────────────────────────
 *
 * The URL and the kept session are one state layer with two stores, and what
 * goes where is decided by what each can safely hold:
 *
 *   the URL      WHICH VIEW — the open day and the open stay. Small, not
 *                personal, and worth a history entry.
 *   the session  WHO AND WHAT — the subject's photo and the stays that were
 *                found. A face photo cannot go in a URL: too large, and a URL
 *                is written into history, server logs, referrer headers and
 *                whatever chat window the link is pasted into. The person
 *                under investigation is exactly the thing not to put there.
 *
 * The filters stay out of the URL too, for a second reason: they change while
 * being used. Dragging the strictness slider across its range would write a
 * dozen history entries, and the back button would then step through
 * percentages instead of leaving the page. kept-search.js holds them, where
 * changing one costs nothing.
 *
 * ── So what does a shared link do? ──────────────────────────────────────
 *
 * It names a day. In the tab that made it — a reload, a bookmark, the back
 * button — the kept search is still there and the day opens. Sent to someone
 * else, or opened in a new tab (sessionStorage is per tab), there is no search
 * behind it: the page says so and the day it asked for is remembered, so the
 * moment that person uploads the photo and searches, the day they were pointed
 * at is the day that opens. A link that carried the subject itself would need
 * a saved search on the server, which is a different feature (cases) and not
 * something to half-build in a URL.
 *
 * Pure, so node --test can cover the parsing and the "what is this link
 * asking for, and can we honour it" rule that the page is built on.
 */
// Imported with their extensions, unlike the rest of this folder: `node
// --test` resolves ESM the way the spec says and will not guess at '.js', and
// this module is tested there. Vite is happy with either.
import { dayKey } from './presence/presence-model.js';
import { shortDay } from './time-format.js';

export const PERSON_TRACKER_PATH = '/person-tracker';

const RESULTS_SEGMENT = 'results';
const DAY_SEGMENT = 'day';
const STAY_SEGMENT = 'stay';

/**
 * The answer's own page.
 *
 * The form and the answer used to be one scroll. Step 1 — photo, look-back,
 * strictness, cameras — is a tall card, and the results rendered underneath
 * it, so on a laptop pressing Search spun the button, finished, and changed
 * nothing the operator could see; and the way back to the form was a floating
 * button that scrolled. Both halves become ordinary once the answer is a page:
 * Search goes somewhere, and the browser's own back arrow comes back.
 *
 * Which is also the rule for history. Landing here is a PUSH — it is the entry
 * the back arrow spends — and every correction the page makes to its own
 * address afterwards is a replace, so back never steps through a day opening
 * and shutting on the way out.
 */
export const RESULTS_PATH = `${PERSON_TRACKER_PATH}/${RESULTS_SEGMENT}`;

/** The two pages behind /person-tracker/*, as pageForRoute() names them. */
export const FORM_PAGE = 'form';
export const RESULTS_PAGE = 'results';

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A day key as local midnight.
 *
 * Built part by part on purpose. `new Date('2026-12-12')` is parsed as UTC, so
 * west of Greenwich it is the evening of the 11th — and presence-model's
 * dayKey() is a LOCAL calendar date, so a round trip through the URL would
 * hand back the wrong day and every heading would be a day out. Returns null
 * for anything that is not a real date, so 2026-02-30 in a hand-typed URL is
 * treated as no day rather than silently becoming 2 March.
 */
export function dayKeyToMs(day) {
  const m = DAY_PATTERN.exec(String(day ?? ''));
  if (!m) return null;
  const [, y, mo, d] = m.map(Number);
  const at = new Date(y, mo - 1, d);
  if (at.getFullYear() !== y || at.getMonth() !== mo - 1 || at.getDate() !== d) return null;
  return at.getTime();
}

const isDayKey = (day) => dayKeyToMs(day) != null;

/** "Thu 5 Nov" for a day key, for anything the page says about a link. */
export const dayKeyLabel = (day) => {
  const ms = dayKeyToMs(day);
  return ms == null ? String(day) : shortDay(ms);
};

/**
 * Where a day lives, and where a stay inside it lives.
 *
 * With no day this is the results page itself: a stack with nothing open, or
 * an answer that has no days in it at all. "No matches above 40%" is a result
 * and needs an address like any other — without one, the search that found
 * nothing would have nowhere to go, and the operator would press Search and
 * be left looking at the form, which is the exact fault this page fixes.
 */
export function dayPath(day, stay = null) {
  if (!isDayKey(day)) return RESULTS_PATH;
  const base = `${RESULTS_PATH}/${DAY_SEGMENT}/${day}`;
  if (stay == null || stay === '') return base;
  return `${base}/${STAY_SEGMENT}/${encodeURIComponent(String(stay))}`;
}

/**
 * What the URL is asking for, from the splat tail of /person-tracker/*.
 *
 * One route with a splat, not three sibling routes pointing at the same
 * component: React Router matches a different <Route> as a different position
 * in the tree, so sibling routes would UNMOUNT and remount the page on every
 * day the operator opened — losing the search, the live store and the scroll
 * position to what is meant to be opening a row.
 *
 * Anything unrecognised parses as "no day". A tail is whatever someone typed,
 * pasted or truncated, and a half-understood address must not become a
 * half-opened page.
 */
export function parseDayRoute(tail) {
  const parts = String(tail ?? '').split('/').filter(Boolean);
  // Addresses written before the results page existed name a day directly:
  // /person-tracker/day/2026-12-12. They were always an address for an answer,
  // so they are still read as one. Dropping them on the form instead would
  // lose the day they name without saying anything.
  const rest = parts[0] === RESULTS_SEGMENT ? parts.slice(1) : parts;
  const onResults = parts[0] === RESULTS_SEGMENT || rest[0] === DAY_SEGMENT;
  if (rest[0] !== DAY_SEGMENT || !isDayKey(rest[1])) return { onResults, day: null, stay: null };
  const day = rest[1];
  if (rest[2] !== STAY_SEGMENT || !rest[3]) return { onResults, day, stay: null };
  let stay = null;
  try { stay = decodeURIComponent(rest[3]); } catch { stay = null; }
  return { onResults, day, stay: stay || null };
}

/**
 * Which of the two pages an address names — the form, or the answer.
 *
 * The answer's address is honoured only when there is an answer to put on it.
 * A results link opened in a new tab has no search behind it (the photo and
 * the stays live in sessionStorage, per tab, on purpose), and an empty results
 * page would be a dead end: a back arrow to nothing and no way to supply what
 * it needs. Sending that case to the form is not a redirect away from the
 * link — `asked` is kept, dayRouteNotice() says what the link wanted, and the
 * day opens the moment a search lands.
 *
 * There is deliberately no "searching" state here. A search can only be
 * started from the form — that is where the photo, the window and the button
 * are — so the spinner always has a page under it already, and the answer's
 * page is only ever reached by an answer arriving on it.
 */
export function pageForRoute(asked, { hasAnswer = false } = {}) {
  if (!asked?.onResults) return FORM_PAGE;
  return hasAnswer ? RESULTS_PAGE : FORM_PAGE;
}

/**
 * What of the ask can actually be shown, against the result on screen.
 *
 * The day and stay are given back only when the result really contains them.
 * The alternative — opening the nearest day, or the first one — is the quiet
 * kind of wrong this codebase keeps finding: the operator followed a link to
 * the 12th, is looking at the 13th, and nothing on the page says so.
 *
 * `missing` is which part of the ask could not be honoured, so the page can
 * say it in one line and the operator can pick a day themselves.
 *
 * A stay id is checked and not assumed: ids come back with each search and a
 * re-run over the same window need not rebuild the same clusters, so a stay
 * bookmarked yesterday may genuinely not exist in today's answer. The day,
 * which is a date, always does.
 */
export function resolveDayRoute(asked, { days = [], stays = [] } = {}) {
  const want = asked || { day: null, stay: null };
  if (!want.day) return { day: null, stay: null, missing: null };
  if (!days.includes(want.day)) return { day: null, stay: null, missing: 'day' };
  if (want.stay && !stays.includes(want.stay)) return { day: want.day, stay: null, missing: 'stay' };
  return { day: want.day, stay: want.stay || null, missing: null };
}

/**
 * The one line the page says about a link it could not fully honour, or null
 * when there is nothing to say.
 *
 * Each line ends at a control that is on screen: upload and Search when the
 * search is not in this browser, the day rows themselves when the search is
 * here but that day is not in it. Nothing here is an apology — a banner that
 * states a problem the operator cannot act on is the page complaining.
 */
export function dayRouteNotice({ asked, missing, hasResult, searching = false } = {}) {
  if (!asked?.day || !missing) return null;
  // Mid-search there is no result yet by definition. Saying the search is not
  // in this browser while it is in flight would be wrong a second later.
  if (searching) return null;
  if (!hasResult) {
    return `This link opens ${dayKeyLabel(asked.day)} of a search for one person. `
      + 'The photo and the results are not kept outside the tab they were run in — '
      + 'upload the photo and search, and that day will open.';
  }
  if (missing === 'day') {
    return `${dayKeyLabel(asked.day)} is not in this search. `
      + 'Open a day below, or widen the look-back window and search again.';
  }
  return 'That appearance is not in this search — appearances are grouped afresh '
    + 'each time one runs. The day it was on is open below.';
}

/**
 * The first day of a result, as a day key — the day that opens when a search
 * lands and the URL is not already asking for one.
 *
 * Uses presence-model's own dayKey so it cannot disagree with the grouping the
 * stack is built from: both answer "which day is this time on" with one rule,
 * including the boundary hour a night shift depends on.
 */
export function firstDayKey(stays) {
  let earliest = null;
  for (const s of stays || []) {
    const t = Date.parse(s?.started_at);
    if (Number.isFinite(t) && (earliest == null || t < earliest)) earliest = t;
  }
  return earliest == null ? null : dayKey(earliest);
}
