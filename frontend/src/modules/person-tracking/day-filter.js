/**
 * Narrowing a result to a range of days — and being honest that it narrows.
 *
 * ── What this is not ────────────────────────────────────────────────────
 *
 * It is not a search. The form's look-back window decides what was looked at;
 * this decides what of that is on screen. The distinction is the whole module,
 * because a From–To control at the top of a page of results LOOKS like it
 * fetches, and an operator who believes that will read "no days in this range"
 * as "this person was not seen" rather than "this search never looked there".
 *
 * So three rules, each closing one way that could mislead:
 *
 *   1. The range cannot be set outside the window the search covered. A
 *      control that accepts a date it can never answer about is a promise the
 *      page cannot keep.
 *   2. The page always says how many of how many are shown. A filter left set
 *      from twenty minutes ago silently hides days, and the operator reports
 *      what they can see.
 *   3. An empty range names the window that WAS searched, and offers to search
 *      the one that was asked for. An empty filter result must never look like
 *      an empty search result.
 *
 * Day keys are the unit throughout: 'YYYY-MM-DD', as presence-model.dayKey
 * writes them. They compare correctly as plain strings and carry no timezone
 * arithmetic, which a range built from timestamps would.
 */

/** The days a result actually holds, oldest first. Empty when there are none. */
export function dayBounds(days) {
  if (!days?.length) return null;
  const keys = days.map((d) => d.day).sort();
  return { first: keys[0], last: keys[keys.length - 1], count: keys.length };
}

/**
 * A range the result can answer about.
 *
 * Both ends are pulled inside the searched window rather than rejected: an
 * operator dragging a date picker past the edge means "as far as you can go",
 * and refusing the whole range would make the control feel broken. A reversed
 * range is swapped, not emptied — the two fields were filled in the other
 * order, which is a slip, not a request for nothing.
 */
export function clampRange(range, bounds) {
  if (!bounds) return { from: null, to: null };
  let from = range?.from || null;
  let to = range?.to || null;
  if (from && to && from > to) [from, to] = [to, from];
  if (from && from < bounds.first) from = bounds.first;
  if (to && to > bounds.last) to = bounds.last;
  // A range covering everything is no filter at all, and showing it as one
  // would leave "7 of 7 shown" and a Clear button on a page nobody filtered.
  if (from === bounds.first && to === bounds.last) return { from: null, to: null };
  return { from, to };
}

/** True when a range actually narrows anything. */
export function isFiltering(range) {
  return Boolean(range?.from || range?.to);
}

/** The days inside the range, in the order they were given. */
export function filterDays(days, range) {
  if (!days?.length || !isFiltering(range)) return days || [];
  return days.filter((d) => (
    (!range.from || d.day >= range.from) && (!range.to || d.day <= range.to)
  ));
}

/**
 * What the control says beside itself: "4 of 7 days shown", or nothing when
 * nothing is hidden. This is rule 2, and it is not decoration — without it a
 * stale filter is invisible.
 */
export function shownLabel(total, shown) {
  if (!Number.isFinite(total) || !Number.isFinite(shown)) return null;
  if (shown >= total) return `${total} day${total === 1 ? '' : 's'}`;
  return `${shown} of ${total} day${total === 1 ? '' : 's'} shown`;
}

/**
 * What to say when the range holds no days, and whether a wider search would
 * help. `reach: 'outside'` means the operator asked about dates this search
 * never looked at — the case where offering a new search is the whole point.
 */
export function emptyFilterNotice(range, bounds) {
  if (!bounds) return null;
  if (!isFiltering(range)) return null;
  const asksBefore = range.from && range.from > bounds.last;
  const asksAfter = range.to && range.to < bounds.first;
  return {
    reach: asksBefore || asksAfter ? 'outside' : 'inside',
    searched: { from: bounds.first, to: bounds.last },
    asked: { from: range.from || bounds.first, to: range.to || bounds.last },
  };
}
