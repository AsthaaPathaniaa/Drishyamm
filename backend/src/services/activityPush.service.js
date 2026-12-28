/**
 * Telling the activity monitor which cameras to analyse — as a RECONCILE.
 *
 * This used to be fire-and-forget, and it was the one real reliability hole in
 * the AI control plane. `pushActivityCameras` was called from exactly two
 * places — an operator toggling the feature, and the admin console switching it
 * off on excess cameras — and on failure it logged a warning and returned. No
 * retry, no queue, and no push at startup. So:
 *
 *   * a toggle made while the activity service was restarting was LOST, and the
 *     database and the service disagreed indefinitely;
 *   * a backend restart never re-stated the set;
 *   * changing a camera's AI switch, or an owner's plan lapsing, never reached
 *     it at all, because neither path calls this;
 *   * and the service PERSISTS whatever set it last received, so a wrong set
 *     survived reboots with nothing anywhere that would ever correct it.
 *
 * Face AI never had any of those problems, for one reason: a loop re-states its
 * desired set every 15 seconds and never trusts its own last instruction. This
 * module makes the activity set work the same way. The service's endpoint is
 * already a full-set reconcile, so re-stating an unchanged set is a no-op.
 *
 * Still called directly on a toggle, so a save takes effect at once rather than
 * within one interval. The loop is the safety net, not the mechanism.
 */
const axios = require('axios');

const config = require('../config/env');
const logger = require('../config/logger');
const { activityCameras } = require('./aiFeatureCameras.service');

const ACTIVITY_BASE = config.activityServiceUrl;

// Re-posting an identical list every 15 s would be pointless chatter, so the
// push is skipped when nothing changed -- but only SELF_HEAL_EVERY times in a
// row. The exception matters: the service could have been restarted, rolled
// back or hand-edited since, and a reconcile that only ever reacts to local
// change cannot discover that. Every Nth tick it states the truth regardless.
const SELF_HEAL_EVERY = Number(process.env.ACTIVITY_SELF_HEAL_EVERY || 20);

let _lastPostedKey = null;
let _skippedSincePost = 0;

/** A stable identity for a desired set, so "has it changed?" is one compare. */
function keyOf(cameras) {
  return cameras.map((c) => c.id).sort().join(',');
}

/** The ids behind a key, for naming what moved. */
function idsOf(key) {
  return key === null ? [] : key.split(',').filter(Boolean);
}

/**
 * WHICH cameras came and went, not just how many.
 *
 * A count that moves from 7 to 7 looks like nothing happened, and "8 → 7" does
 * not say which camera stopped being analysed. That is the one question asked
 * of this log: an operator reports that a room stopped reporting activity, and
 * the answer is whether this loop dropped that camera and when. Both lists are
 * capped, because the first push after a deploy can legitimately be the whole
 * fleet and a log line is not a camera inventory.
 */
function movement(previousKey, nextKey, cap = 20) {
  const before = new Set(idsOf(previousKey));
  const after = new Set(idsOf(nextKey));
  const added = [...after].filter((id) => !before.has(id));
  const removed = [...before].filter((id) => !after.has(id));
  const trim = (list) => (list.length > cap ? [...list.slice(0, cap), `+${list.length - cap} more`] : list);
  return { added: trim(added), removed: trim(removed) };
}

/** Reset on demand -- tests need this, and so does a deliberate re-push. */
function forgetLastPosted() {
  _lastPostedKey = null;
  _skippedSincePost = 0;
}

/**
 * Compute the desired activity-camera set and send it.
 *
 * @param {{force?: boolean}} [opts] force skips the unchanged-set check, which
 *   is what a toggle wants: the operator is waiting on the answer.
 * @returns {Promise<{ok: boolean, pushed?: number, skipped?: boolean, error?: string}>}
 *   Never throws -- the caller is either a request handler that has already
 *   saved, or a loop that must survive to its next tick.
 */
async function pushActivityCameras({ force = false } = {}) {
  if (!ACTIVITY_BASE) return { ok: false, error: 'activity service not configured' };

  let desired;
  try {
    desired = await activityCameras();
  } catch (err) {
    logger.warn('activity cameras: could not compute the desired set', { error: err.message });
    return { ok: false, error: err.message };
  }

  const key = keyOf(desired);
  if (!force && key === _lastPostedKey && _skippedSincePost < SELF_HEAL_EVERY) {
    _skippedSincePost += 1;
    return { ok: true, pushed: desired.length, skipped: true };
  }

  try {
    const { data } = await axios.post(
      `${ACTIVITY_BASE}/activity/cameras`,
      { cameras: desired },
      { timeout: 8000 },
    );
    // Logged only when the set actually moved, so the loop is silent when
    // nothing is happening -- which is almost always.
    if (key !== _lastPostedKey) {
      // previousCount null marks the FIRST statement after a restart, where
      // "added" is every camera and means nothing moved -- so it is left out.
      const first = _lastPostedKey === null;
      logger.info('activity cameras pushed', {
        count: desired.length,
        previousCount: first ? null : idsOf(_lastPostedKey).length,
        ...(first ? {} : movement(_lastPostedKey, key)),
      });
    }
    _lastPostedKey = key;
    _skippedSincePost = 0;
    return { ok: true, pushed: desired.length, data };
  } catch (err) {
    // Deliberately does NOT remember this set: the next tick must try again.
    logger.warn('activity cameras push failed', { error: err.message });
    return { ok: false, error: err.message, pushed: desired.length };
  }
}

module.exports = { pushActivityCameras, forgetLastPosted, _internals: { movement } };
