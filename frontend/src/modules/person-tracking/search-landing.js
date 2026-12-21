/**
 * The one moment a search becomes an answer, and what the page says about it.
 *
 * This module used to decide a scroll. The defect behind it: Step 1 — upload,
 * look-back, strictness, camera picker, Search — is a tall card, and the
 * results rendered *below* it, so on a laptop pressing Search spun the button,
 * finished, and changed nothing the operator could see. They were told the
 * search had failed by a page that had in fact answered.
 *
 * Scrolling them to it was the small fix. The real one is that an answer is a
 * page: Search now navigates to /person-tracker/results (see day-route.js) and
 * the browser's own back arrow is the way back to the form. A navigation puts
 * the answer at the top of the screen by itself, so the measuring, the glide
 * and the floating "New search" button are all gone.
 *
 * What survives is the transition they were all keyed off, because the page
 * still has one thing to do at that instant: SAY what was found, for anyone
 * not watching the screen. A route change is silent to a screen reader.
 *
 * Kept as a plain function so it can be tested — this repo's tests run on node
 * with no DOM, so a condition written inside a component is a condition
 * nothing checks.
 */

const SEARCHING = 'searching';
const REVIEWED = 'reviewed';

/**
 * Did the page just finish a search?
 *
 * Only searching → reviewed. Every other way into `reviewed` is a mode change
 * rather than an answer arriving: the live toggle hands the results panel to
 * the live view straight away (so the waiting state has somewhere to appear),
 * and the demo loads already-grouped stops. Neither is a search the operator
 * pressed a button for and is waiting on.
 *
 * It is a transition and not a test of the data on purpose. Live polling
 * leaves the phase on `reviewed` and replaces the stays every few seconds;
 * keying the announcement off the data would make the page interrupt the
 * operator with a fresh sentence while they are reading.
 *
 * A search that matched nothing still lands: "no matches above 40%" is an
 * answer, it has its own address, and an operator who cannot tell the search
 * finished is in exactly the position this module exists to fix.
 */
export function isSearchLanding(prevPhase, phase) {
  return prevPhase === SEARCHING && phase === REVIEWED;
}
