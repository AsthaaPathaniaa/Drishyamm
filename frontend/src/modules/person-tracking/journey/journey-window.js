/**
 * How far back "Where they went" looks, as a value the page can change.
 *
 * The window used to be a constant in the component: 168 hours, every time.
 * That is what made the truncation banner a dead end — it told the operator
 * the service had cut their journey short at 400 camera records and offered
 * nothing to do about it, because there was no control to offer. Fewer
 * records in the window is the only lever that exists, and the window is it.
 *
 * Pure, and in its own file, so the choices and the step-down rule can be
 * tested with `npm test` rather than by clicking the banner.
 */

/** The window a journey opens with: a week, which is what `since_hours` meant. */
export const DEFAULT_WINDOW_HOURS = 168;

/**
 * The windows an operator may pick, widest first.
 *
 * A short list of named spans rather than a free number: "6" in a box is a
 * question (six what, from when), and the service accepts 1..720 hours, so a
 * typed value can also be rejected by the API after the page has already
 * drawn it.
 */
export const WINDOW_CHOICES = [
  { hours: 168, label: 'Last 7 days', short: '7 days' },
  { hours: 72, label: 'Last 3 days', short: '3 days' },
  { hours: 24, label: 'Last 24 hours', short: '24 hours' },
  { hours: 6, label: 'Last 6 hours', short: '6 hours' },
  { hours: 1, label: 'Last hour', short: '1 hour' },
];

/**
 * A URL value -> a window this page can actually ask for.
 *
 * Anything unknown becomes the default rather than being passed through: the
 * window travels in the address bar, and a hand-edited `?hours=9999` would
 * otherwise reach the service as a 422 the page cannot explain, or reach it
 * as a window no control on the page can show as selected.
 */
export function parseWindowHours(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_WINDOW_HOURS;
  return WINDOW_CHOICES.some((c) => c.hours === n) ? n : DEFAULT_WINDOW_HOURS;
}

/** How a window reads: "Last 24 hours". */
export function windowLabel(hours) {
  return (WINDOW_CHOICES.find((c) => c.hours === parseWindowHours(hours)) || WINDOW_CHOICES[0]).label;
}

/**
 * The next window DOWN, or null at the shortest one.
 *
 * This is what the truncation banner offers: one press, one step shorter, so
 * the operator narrows towards a complete journey instead of guessing. Null
 * at the floor is deliberate — an hour's window that still fills the cap is
 * not a window problem, and a button that cannot help should not be drawn.
 */
export function narrowerWindow(hours) {
  const current = parseWindowHours(hours);
  const i = WINDOW_CHOICES.findIndex((c) => c.hours === current);
  return WINDOW_CHOICES[i + 1] || null;
}
