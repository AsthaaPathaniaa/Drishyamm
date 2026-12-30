/**
 * Which result view the page shows, and when discarding one needs asking.
 *
 * The page had two timelines rendering on every result. JourneySummary draws
 * the stops as circles and ends its recap with "N across the journey" — the
 * span from the first stop to the last. The day view, directly below, showed
 * "Total time seen" — the stays added up. Both numbers are right and they are
 * answers to different questions, so side by side they read as the page
 * contradicting itself. (That strip of figures has since been removed for its
 * own reasons — see presence/PresenceLine.jsx — but the two views still name
 * the same stops twice, which is reason enough on its own.)
 *
 * So they are exclusive by mode, and each mode keeps the view that suits it:
 *
 *  - LIVE (polling, or replaying the demo) shows the circles. A rolling
 *    15-minute window grouped by day is one day with one bar, which explains
 *    nothing; the circles show a route filling in, which is the whole point of
 *    watching. Live has nothing else to show.
 *  - FINISHED (a past search) shows the day view. A search can span weeks, and
 *    a day at a time with the stays in order is what answers "where did they go
 *    after the gate".
 *
 * Kept here as plain functions rather than inline conditions so the rule can be
 * tested: this repo's tests run on node with no DOM, so a rule living in JSX is
 * a rule nothing checks.
 */

/** Live: the stops as circles, filling in as they arrive. */
export const LIVE = 'live';
/**
 * Live, nothing seen yet.
 *
 * A real mode that deliberately paints NO panel of its own. It used to draw
 * one — a box beginning "Watching for this person", directly under a red LIVE
 * strip that began with the same four words. The strip now carries the whole
 * sentence, including how long the quiet has lasted, and this mode's job is
 * simply to keep the result views off the screen while there is no result.
 * So: neither showsCircles nor showsDayView, and no third thing.
 */
export const LIVE_WAITING = 'live-waiting';
/** Finished: the counts line + day timeline + raw records. */
export const DAY = 'day';
/** Finished, nothing matched. */
export const NO_MATCHES = 'no-matches';
/** Nothing to draw (no presence model built yet). */
export const NONE = 'none';

/**
 * The one view for the current mode.
 *
 * `hasPresence` is whether the presence model built — it needs at least one
 * usable sighting, so a sighting count above zero does not guarantee it.
 */
export function resultView({ liveActive = false, sightingCount = 0, hasPresence = false } = {}) {
  if (liveActive) return sightingCount > 0 ? LIVE : LIVE_WAITING;
  if (sightingCount === 0) return NO_MATCHES;
  return hasPresence ? DAY : NONE;
}

/** Does this view draw JourneySummary's circles? */
export const showsCircles = (view) => view === LIVE;

/** Does this view draw the counts line + DayTimeline? */
export const showsDayView = (view) => view === DAY;

/**
 * Whether flipping the Live toggle would throw away something the operator
 * would miss — the test for whether to ask first.
 *
 * Stops on screen count whichever mode produced them: a live session's stops
 * are findings too, so turning live OFF discards real work. A finished search
 * that matched nothing is not worth a dialog, which is why this counts
 * sightings rather than merely "a search has run".
 */
export function needsDiscardConfirm({ sightingCount = 0 } = {}) {
  return sightingCount > 0;
}

/**
 * What "nothing on screen" is, applied on every mode switch.
 *
 * The toggle used to only flip the flag, so a finished search sat under a LIVE
 * header until the first poll returned (up to ~3 s), and a finished live
 * session's stops leaked into the next search's results.
 *
 * `resetLiveStore` is the caller's job — the rolling store is a ref, not state.
 *
 * Which stay is open is NOT here, though it used to be. It is an address now
 * (/person-tracker/day/:day/stay/:stay — see day-route.js), so clearing it is
 * a navigation rather than a setState, and nothing may put a second copy of it
 * back in this object: two answers to "which stay is open" is how the URL and
 * the screen start disagreeing about what is on it.
 */
export const CLEARED_RESULT = Object.freeze({
  sightings: [],
  searchResult: null,
  job: null,
  mapData: null,
  notice: null,
});
