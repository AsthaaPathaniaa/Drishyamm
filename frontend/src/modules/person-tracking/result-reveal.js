/**
 * Where the page puts the operator's eyes when a search lands, and how they
 * get back to the form afterwards.
 *
 * The defect: Step 1 (upload, look-back, strictness, live toggle, camera
 * picker, Search) is a tall card, and the results render *below* it. On a
 * laptop the Sightings heading starts below the fold, so pressing Search
 * spun the button, finished, and changed nothing the operator could see.
 * They were told the search had failed by a page that had in fact answered.
 * The page had no scroll handling at all, so nothing moved and nothing said
 * otherwise.
 *
 * Two rules live here, and a third that exists only to be said out loud.
 *
 *  1. A search landing is the ONE moment worth moving the page for. Not a
 *     live poll (every 2.5s), not a demo replay step, not stitch progress —
 *     those change the result while the operator is reading it, and scrolling
 *     on each one would be the page snatching the page back every few
 *     seconds. `isSearchLanding` is therefore a transition, searching →
 *     reviewed, not a test of the data.
 *  2. Even on a landing, moving a heading the operator can already see is
 *     the same fight in miniature. `needsReveal` says no in that case, which
 *     is why a desktop wide enough to show Step 1 and the heading together
 *     never jumps.
 *
 * The third: `showsBackToSearch` deliberately keys off whether the Search
 * button itself is on screen, not off a scroll distance in pixels. The
 * question the operator is asking is "can I start another search from here?",
 * and the honest answer is whether the control is reachable — a threshold in
 * px answers a different question and drifts the moment the card's height
 * changes.
 *
 * Kept out of the JSX so it can be tested: this repo's tests run on node with
 * no DOM, so a rule written as a condition inside a component is a rule
 * nothing checks. The DOM calls these decide (scrollIntoView, focus) stay in
 * PersonTracker.
 */

/** Phases this page moves through; see PersonTracker's header comment. */
const SEARCHING = 'searching';
const REVIEWED = 'reviewed';

/**
 * A heading sitting in the last sliver of the scrollport is visible and
 * useless — nothing under it is. Treat that as "not revealed yet" so the
 * reveal puts the stays under the heading on screen too, not just the words.
 */
export const REVEAL_FOOT_PX = 96;

/**
 * Did the page just finish a search?
 *
 * Only searching → reviewed. Every other way into `reviewed` is a mode
 * change rather than an answer arriving: the live toggle hands the results
 * panel to the live view straight away (so the waiting state has somewhere to
 * appear), and the demo loads already-grouped stops. Neither is a search the
 * operator pressed a button for and is waiting on, so neither moves the page.
 *
 * A search that matched nothing still lands: "no matches above 40%" is an
 * answer, it renders in the same panel, and an operator who cannot see it is
 * in exactly the position this whole module exists to fix.
 */
export function isSearchLanding(prevPhase, phase) {
  return prevPhase === SEARCHING && phase === REVIEWED;
}

/**
 * Should the page scroll, given where the results heading already is?
 *
 * All four numbers are viewport pixels — the heading's top edge from
 * getBoundingClientRect, and the scroll container's own top and bottom (the
 * app scrolls `main`, not the window, so the scrollport is not the viewport).
 *
 * Reveal when the heading is below the fold (the laptop case) and also when
 * it is above it: a search replaces what was on screen, so an operator who
 * was reading the *previous* result is now scrolled into content that no
 * longer exists. Pulling them to the new heading is not fighting them; the
 * thing they were reading is gone.
 *
 * With a measurement missing — a ref not attached yet, a layout not done —
 * reveal. A scroll the operator did not need is a smaller harm than a result
 * they never find.
 */
export function needsReveal({ headingTop, viewTop, viewBottom, foot = REVEAL_FOOT_PX } = {}) {
  if (![headingTop, viewTop, viewBottom].every((n) => Number.isFinite(n))) return true;
  if (headingTop < viewTop) return true;
  return headingTop > viewBottom - foot;
}

/**
 * Should the floating way back to the form be on screen?
 *
 * Only once there is a result to be buried under (`hasResults` is the same
 * condition that renders the results panel) and only while the Search button
 * is off screen. Shown beside a visible Search button it would be a second
 * button for the first button, which is clutter, not help.
 */
export function showsBackToSearch({ hasResults = false, searchInView = true } = {}) {
  return Boolean(hasResults) && !searchInView;
}

/**
 * Smooth, unless the operator has asked the system for less motion — a long
 * programmatic glide down a page is exactly what that setting is about.
 * `index.css` already honours the preference for the toast and insights
 * animations; this keeps the page consistent with it.
 */
export function revealBehavior(reducedMotion = false) {
  return reducedMotion ? 'auto' : 'smooth';
}

/** The DOM read behind `revealBehavior`. Safe where matchMedia is absent. */
export function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
