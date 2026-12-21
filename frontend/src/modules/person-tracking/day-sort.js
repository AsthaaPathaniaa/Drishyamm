/**
 * The order the days are listed in.
 *
 * The grid's whole reason to exist is that its columns line up, so "which day
 * was the longest" is answered by running an eye down one column. That only
 * works while the eye is doing the work; past a dozen rows it stops working,
 * and the column the operator is reading is exactly the one they want the list
 * ordered by. So the columns are the sort keys, and nothing else is.
 *
 * Three rules this file exists to keep:
 *
 *  1. The default is the order the result arrived in -- oldest day first, the
 *     order buildPresence() assembles. Nothing is reordered until someone asks
 *     for it, because a list that sorts itself has told the operator something
 *     about the data that is really something about the list.
 *
 *  2. A new column starts in the direction its question is asked in. "How long
 *     was this person here" is asked longest-first; a date is read forwards.
 *     Sorting by seen and getting the four-second days first means two clicks
 *     every time, and the second click is the one people forget.
 *
 *  3. Equal values keep their day order. Four days of "2 appearances" must not
 *     shuffle between renders -- a list that reorders when nothing changed
 *     reads as live data arriving.
 *
 * Pure on purpose: no React, so the order can be tested without rendering a
 * day. Imports carry the .js extension because node --test resolves it and
 * Vite does not care.
 */

export const BY_DAY = 'day';
export const BY_SEEN = 'seen';
export const BY_STAYS = 'stays';
export const BY_CAMERAS = 'cameras';

export const ASC = 'asc';
export const DESC = 'desc';

/**
 * The sortable columns, in the order the grid draws them.
 *
 * `firstDir` is rule 2: the direction a column starts in when it is picked.
 * `asking` completes the sentence "Sorted by ..." in the control, so the
 * operator reads what the list is, not which flag is set.
 */
export const SORT_COLUMNS = [
  { key: BY_DAY, label: 'Day', firstDir: ASC, asking: { asc: 'oldest first', desc: 'newest first' } },
  { key: BY_SEEN, label: 'Seen', firstDir: DESC, asking: { asc: 'shortest first', desc: 'longest first' } },
  // Operator-facing label only. BY_STAYS stays 'stays': it is a sort key in
  // component state, named nowhere the operator can see it.
  { key: BY_STAYS, label: 'Appearances', firstDir: DESC, asking: { asc: 'fewest first', desc: 'most first' } },
  { key: BY_CAMERAS, label: 'Cameras', firstDir: DESC, asking: { asc: 'fewest first', desc: 'most first' } },
];

export const DEFAULT_SORT = { key: BY_DAY, dir: ASC };

const COLUMN = new Map(SORT_COLUMNS.map((c) => [c.key, c]));

/** The column, or null for a key this module does not sort by. */
export function sortColumn(key) {
  return COLUMN.get(key) ?? null;
}

/** Is this the order the result arrived in, i.e. nothing has been asked for? */
export function isDefaultSort(sort) {
  return !sort || (sort.key === DEFAULT_SORT.key && sort.dir === DEFAULT_SORT.dir);
}

/**
 * What picking `key` should do next: flip the direction when it is already the
 * sorted column, otherwise start that column in the direction its question is
 * asked in. An unknown key changes nothing, so a stale control cannot empty
 * the order.
 */
export function nextSort(current, key) {
  const col = sortColumn(key);
  if (!col) return current ?? DEFAULT_SORT;
  const now = current ?? DEFAULT_SORT;
  if (now.key === key) return { key, dir: now.dir === ASC ? DESC : ASC };
  return { key, dir: col.firstDir };
}

/** "Seen, longest first" -- the whole state in one readable phrase. */
export function sortSummary(sort) {
  const now = sort ?? DEFAULT_SORT;
  const col = sortColumn(now.key);
  if (!col) return null;
  const dir = now.dir === ASC ? ASC : DESC;
  return `${col.label}, ${col.asking[dir]}`;
}

/** The figure a column reads off a day. Missing figures count as zero, never
 *  as undefined: undefined compares false both ways and quietly freezes the
 *  order around the row it is on. */
function figure(day, key) {
  if (key === BY_SEEN) return Number.isFinite(day?.seenSec) ? day.seenSec : 0;
  if (key === BY_STAYS) return day?.blocks?.length ?? 0;
  if (key === BY_CAMERAS) return day?.cameras?.length ?? 0;
  return 0;
}

/**
 * The days in the asked-for order. Returns a new array; the input is left
 * alone, because `days` is the memoised result every other view reads.
 */
export function sortDays(days, sort) {
  const list = Array.isArray(days) ? days : [];
  const now = sort ?? DEFAULT_SORT;
  if (!sortColumn(now.key)) return [...list];
  const flip = now.dir === DESC ? -1 : 1;

  // The day key is the tiebreaker for every column, including itself: rule 3.
  // It is a sortable 'YYYY-MM-DD' string, so comparing it is comparing dates.
  const byDay = (a, b) => (a.day === b.day ? 0 : a.day < b.day ? -1 : 1);

  if (now.key === BY_DAY) return [...list].sort((a, b) => flip * byDay(a, b));

  return [...list].sort((a, b) => {
    const d = figure(a, now.key) - figure(b, now.key);
    // The tiebreak is NOT flipped. Two days of equal length stay in calendar
    // order whichever way the column points, so only the column the operator
    // asked about moves.
    return d === 0 ? byDay(a, b) : flip * d;
  });
}
