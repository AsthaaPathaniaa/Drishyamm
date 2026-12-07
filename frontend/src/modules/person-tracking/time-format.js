/**
 * Time and duration wording for the person-tracking pages. Pure, JSX-free, so
 * `node --test` can cover it and every view phrases a duration the same way.
 */

/** "10:42 AM" — the at-a-glance clock time. */
export function shortTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return String(iso);
  }
}

/** "Thu 5 Nov" — a day heading, from a timestamp in ms. */
export function shortDay(msValue) {
  try {
    return new Date(msValue).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  } catch {
    return String(msValue);
  }
}

/** Full date and time, for a records table and the raw detail. */
export function formatTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return String(iso);
  }
}

/**
 * Seconds from `a` to `b`, never negative.
 *
 * The NaN guard is the point: Math.max(0, NaN) is NaN, not 0, so an
 * unparseable timestamp used to reach the screen as "NaNs" on a sighting card
 * rather than as a dash.
 */
export function secondsBetween(a, b) {
  const from = Date.parse(a);
  const to = Date.parse(b);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.max(0, (to - from) / 1000);
}

/**
 * "45s", "2m 30s", "10h 20m".
 *
 * The hours case matters now that one row can be a whole day's stay: without
 * it a ten-hour presence read "620m 35s", which nobody can picture. Minutes
 * are dropped from the hours form on purpose — at that length the seconds are
 * noise, and the block's start and end times are shown beside it anyway.
 */
export function secondsToHuman(s) {
  const sec = Math.max(0, Math.round(Number(s) || 0));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m ${sec - m * 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m - h * 60}m`;
}
