/**
 * Which list a recognised person is on — the one spelling of that rule in the
 * browser.
 *
 * It is read in three places that never see each other: the alert wording in
 * services/ai.js, the AI Feed's event registry, and the Known people list. The
 * same rule also exists in the face service (alert_watch_level() in
 * vms_face/domain/enums.py) and in the backend's alert engine
 * (watchListName()), because each of those decides it before the browser does.
 * Five copies would drift; within the browser there is one.
 *
 * Pure, with no imports, so it runs under `node --test`.
 */

/** The levels the backend will accept. */
export const WATCH_LEVEL_VALUES = ['none', 'watchlist', 'blacklist'];

/**
 * What an ALERT THAT ALREADY EXISTS is called.
 *
 * A missing or unreadable level reads as Blacklist. Every face alert raised
 * before watch levels existed was a critical one, so defaulting the other way
 * would retroactively relabel thousands of stored rows as the gentler kind —
 * and an operator scrolling last month's alerts would see a softer history
 * than the one that actually happened.
 *
 * Note this is the OPPOSITE default to reading the level on a person's row,
 * where an unreadable value means "not flagged" (see watchBadge in
 * modules/face/known-people.js). The two point opposite ways on purpose: a
 * list must not invent a flag nobody set, and an alarm must not get quieter
 * because a value could not be read.
 */
export function alertWatchName(level) {
  return String(level ?? '').toLowerCase() === 'watchlist' ? 'Watchlist' : 'Blacklist';
}

/** True when an alert at this level should be the amber one rather than the red one. */
export function isWatchlistLevel(level) {
  return alertWatchName(level) === 'Watchlist';
}
