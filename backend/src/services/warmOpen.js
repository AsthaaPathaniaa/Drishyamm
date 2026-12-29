/**
 * A stream start that nobody is watching yet waits behind the people who are.
 *
 * WHY THIS EXISTS
 *
 * The counting-areas editor starts a camera's cheap sub path the moment an
 * operator PICKS that camera, before they ask to watch anything, so the Live
 * tab opens on a stream that is already flowing instead of a spinner. That
 * prefetch is only safe if it cannot push a real viewer down the queue.
 *
 * The recorder is the scarce resource in this system, and the backend already
 * rations new sessions properly: one open per NVR_OPEN_GAP_MS per recorder,
 * highest priority first, with a queued background open promotable the moment
 * somebody actually arrives for it (transcoder.service's paceNvrOpen, its
 * OPEN_PRIORITY table and ticket.bump). Everything that mechanism needs was
 * already built. What was missing is a way for an HTTP caller to SAY it is a
 * prefetch -- `/stream/start` had no such flag, so a prefetch arrived at
 * priority `view`, the same place as a camera somebody is looking at.
 *
 * So: `?warm=1` on /stream/start takes its turn here at `warm` priority before
 * any path is touched. If a real start for the same camera arrives while that
 * turn is still queued, the waiting ticket is promoted to `view` rather than
 * being left behind its own viewer.
 *
 * WHAT THIS DOES NOT CHANGE. Nothing about which paths are opened, what is
 * transcoded, or what the caller gets back -- only the order of the queue. A
 * warm open that waits is still an open; this is pacing, not admission
 * control.
 */
const transcoderService = require('./transcoder.service');
const logger = require('../config/logger');

// monitorId → the ticket of a warm open still waiting its turn. One per camera:
// a second warm for the same camera is the same prefetch arriving twice.
const waiting = new Map();

/**
 * Wait for this camera's turn to open a new recorder session, as a prefetch.
 * Resolves when the turn comes (or at once when the camera has no recorder).
 */
async function takeWarmTurn(monitorId) {
  if (!monitorId) return;
  const ticket = {};
  waiting.set(monitorId, ticket);
  const startedAt = Date.now();
  try {
    await transcoderService.paceNvrOpen(monitorId, {
      priority: transcoderService.OPEN_PRIORITY.warm,
      ticket,
    });
  } finally {
    waiting.delete(monitorId);
  }
  const waitedMs = Date.now() - startedAt;
  // Worth a line: a warm-up that waited a long time is the signal that a site
  // is busy enough for the prefetch itself to be worth turning off.
  if (waitedMs > 1000) logger.info('stream warm open waited', { monitorId, waitedMs });
}

/**
 * A real start arrived for this camera: promote any warm turn still queued for
 * it, so the prefetch does not sit behind the viewer it was meant to serve.
 * @returns {boolean} whether a queued warm open was promoted.
 */
function promoteWarmTurn(monitorId) {
  const ticket = monitorId ? waiting.get(monitorId) : null;
  if (!ticket?.bump) return false;
  ticket.bump(transcoderService.OPEN_PRIORITY.view);
  return true;
}

/** Is a warm open for this camera still queued? (Tests, and diagnostics.) */
function isWarmQueued(monitorId) {
  return Boolean(monitorId && waiting.has(monitorId));
}

module.exports = { takeWarmTurn, promoteWarmTurn, isWarmQueued };
