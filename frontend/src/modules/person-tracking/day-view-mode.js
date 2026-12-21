/**
 * Cards or grid: how the days are laid out, and where that choice lives.
 *
 * ── Why this is not in the URL ──────────────────────────────────────────
 *
 * The address says WHERE you are — which day is open, which stay. A layout
 * preference is not a place. Put it in the URL and the browser's back arrow
 * changes the shape of the page instead of closing what was opened, which is
 * the one gesture the two-page results view exists to make predictable. It
 * would also travel in a shared link, so sending a colleague a day would
 * impose your layout on them.
 *
 * ── Why localStorage and not sessionStorage ─────────────────────────────
 *
 * The kept search uses sessionStorage deliberately: a photo of someone under
 * investigation must not outlive the tab on a shared control-room machine.
 * None of that applies to a choice between two layouts, and an operator who
 * sets a preference expects it tomorrow. The two stores are chosen for
 * different reasons, not copied from each other.
 *
 * Pure, DOM-free beyond the storage object passed in, so `node --test` covers
 * the part that must not go wrong silently: a stored value nobody recognises.
 */

export const DAY_VIEW_KEY = 'personTracker.dayView.v1';

export const CARDS = 'cards';
export const GRID = 'grid';

/**
 * Cards first, and it is the default.
 *
 * A day is a thing to look at before it is a row to scan: the bar says the
 * shape of the day before any number is read. The grid earns its place when
 * there are too many days for that to work, which is a minority of searches.
 */
export const DAY_VIEW_MODES = Object.freeze([
  { mode: CARDS, label: 'Cards' },
  { mode: GRID, label: 'Grid' },
]);

export const DEFAULT_DAY_VIEW = CARDS;

/** This browser's store, or null where storage is blocked (private mode, policy). */
export function browserStore() {
  try { return window.localStorage; } catch { return null; }
}

/**
 * The mode in force. Anything unrecognised is the default, not an error and
 * not a blank page: a value written by a later build, or edited by hand, costs
 * the preference and nothing else.
 */
export function readViewMode(storage = browserStore()) {
  let raw = null;
  try { raw = storage?.getItem(DAY_VIEW_KEY); } catch { return DEFAULT_DAY_VIEW; }
  return DAY_VIEW_MODES.some((m) => m.mode === raw) ? raw : DEFAULT_DAY_VIEW;
}

/** Remember the choice. A mode this build does not know is not written. */
export function writeViewMode(mode, storage = browserStore()) {
  if (!DAY_VIEW_MODES.some((m) => m.mode === mode)) return false;
  try { storage?.setItem(DAY_VIEW_KEY, mode); return true; } catch { return false; }
}

/**
 * Whether the switch is worth showing at all.
 *
 * With one day there is nothing to lay out, and a control that changes nothing
 * visible is a control that teaches the operator it does nothing.
 */
export function offersViewChoice(dayCount) {
  return Number.isFinite(dayCount) && dayCount > 1;
}
