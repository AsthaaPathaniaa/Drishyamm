/**
 * The Live mode's patience, and when it stops.
 *
 * WHY THIS EXISTS
 *
 * An operator opened a counting area, saw no live video, pressed "Retry live"
 * and got nothing -- not even a message -- while the page quietly asked the
 * recorder to start that camera twice a minute for as long as the tab stayed
 * open. Three separate faults behind one symptom:
 *
 *   1. A warm player taken from the browser's cache can come back DEAD, report
 *      itself as playing, and never paint a frame or raise an error. Nothing
 *      was watching for "said playing, showed nothing".
 *   2. There was no stopping rule. A camera whose stream cannot start was
 *      retried every 30 s for ever, each attempt able to open a recorder pull.
 *   3. A slow link was treated like a failure, so a stream that needed five
 *      seconds got thrown away at four and restarted -- which made it slower
 *      still, one /stream/start per turn of the loop.
 *
 * So the rule here is a PROGRESS rule, not a deadline: the stopwatch runs only
 * while NOTHING at all has arrived. Once a frame has been painted, a slow
 * stream is left alone however slow it is. And every attempt is counted, so a
 * camera that cannot stream says so and stops instead of trickling.
 *
 * WHAT THIS CANNOT SEE, and the chapter assumed it could. A stream that
 * freezes AFTER it started -- a dead frame left on screen, no error raised --
 * is not detectable from here. `onState` reports (state, error, frame), and
 * `frame` is the video's WIDTH and HEIGHT: it changes when the resolution
 * changes, not when a new picture arrives. So there is no per-frame signal at
 * this layer, and the only honest watchdogs are the ones below: nothing
 * painted at all, and the player's own error. A real freeze watchdog needs a
 * progress tick (a `timeupdate` listener, or the video's `currentTime`) added
 * to PlayerFrame, which is shared code and therefore chapter 13's prompt C.
 * RelayPlayer already covers the worst case inside itself: when the main
 * stream stalls for 3 s it shows the sub-stream, which never stopped.
 *
 * Pure, so it runs under `node --test`.
 */

/** Nothing at all has arrived in this long -> throw the attempt away. */
export const LIVE_WARM_MS = 3000;
/** Between a player giving up and trying again. Each try is a /stream/start. */
export const LIVE_RETRY_MS = 30_000;
/** Then the page says live is unavailable and stops asking. */
export const MAX_LIVE_ATTEMPTS = 3;

/**
 * What the Live mode should be doing.
 *
 * @param state    the player's own report: 'loading' | 'playing' | 'error'.
 *                 PlayerFrame already holds 'loading' until a frame is painted,
 *                 so 'playing' here means pixels, not intent.
 * @param painted  a frame has been painted at least once in this attempt
 * @param sinceStart ms since this attempt began
 * @param attempts how many attempts have already been spent
 * @returns {{ show: 'live'|'picture', chip: 'connecting'|'live'|'unavailable',
 *            action: 'wait'|'restart'|'retry'|'stop' }}
 *          `restart` = evict the cached instance and start again NOW (what a
 *          dead warm entry needs). `retry` = the player gave up; start again
 *          after LIVE_RETRY_MS. `stop` = say so and ask for nothing more.
 */
export function liveStatus({ state = 'loading', painted = false, sinceStart = 0, attempts = 0 } = {}) {
  const spent = attempts >= MAX_LIVE_ATTEMPTS;

  // Frames are arriving. Slow, stuttering, sub-stream -- all fine, all left
  // alone. This is the branch that stops the old churn loop.
  if (state === 'playing' && painted) return { show: 'live', chip: 'live', action: 'wait' };

  // The player gave up and said so.
  if (state === 'error') {
    return spent
      ? { show: 'picture', chip: 'unavailable', action: 'stop' }
      : { show: 'picture', chip: 'connecting', action: 'retry' };
  }

  // Still starting, and nothing has been painted. Past LIVE_WARM_MS that is the
  // dead-warm-instance case: the entry says it is playing and no pixels exist,
  // so the only cure is to throw it away and start clean.
  if (!painted && sinceStart >= LIVE_WARM_MS) {
    return spent
      ? { show: 'picture', chip: 'unavailable', action: 'stop' }
      : { show: 'picture', chip: 'connecting', action: 'restart' };
  }

  return { show: 'picture', chip: 'connecting', action: 'wait' };
}

/**
 * Is the picture on screen the camera's small sub-stream?
 *
 * The relay plays the sub-stream first and reveals the main stream only once
 * main's own picture advances, so a healthy session can sit on sub for a while
 * on a poor link. Unlabelled, that reads as a broken camera and gets reported
 * as one. The frame size the player already reports against the camera's
 * registered width is enough to tell: a sub-stream is typically 640 px against
 * a main stream of 1920 or 2560, so three quarters is a wide, safe line -- a
 * main stream never lands under it, and no camera has a sub-stream near it.
 */
export function isReducedQuality({ frame, width } = {}) {
  if (!frame?.width || !width) return false;
  return frame.width < width * 0.75;
}

/**
 * The chip over the Live mode's picture or video.
 *
 * @returns {{ label: string, title: string, tone: 'ok'|'wait'|'bad' }|null}
 */
export function liveChip({ chip, reduced = false } = {}) {
  if (chip === 'live') {
    return reduced
      ? {
        label: 'Live · reduced quality',
        title: 'Live, on the camera\'s smaller stream. It steps up to full quality when the link and the recorder can carry it.',
        tone: 'wait',
      }
      : { label: 'Live', title: 'Live, at full quality.', tone: 'ok' };
  }
  if (chip === 'connecting') {
    return {
      label: 'Connecting…',
      title: 'Starting live video. The saved picture is shown until it plays.',
      tone: 'wait',
    };
  }
  if (chip === 'unavailable') {
    return {
      label: 'Live unavailable',
      title: 'Live video could not be started for this camera. The saved picture is shown instead; use Retry live to try again.',
      tone: 'bad',
    };
  }
  return null;
}

/**
 * Should picking this camera warm its cheap path?
 *
 * Once per camera per page session, online cameras only, and never as a retry.
 * The warm is a `/stream/start?quality=low`, which starts the camera's SUB path
 * and never a main-channel session -- the cheapest thing the recorder has to
 * give, closed by Stream Service 20 s after its last reader.
 *
 * What this deliberately does NOT do is skip the warm when the recorder is at
 * its viewing budget, which the chapter asked for: `NVR_VIEW_BUDGET` lives in
 * the snapshot service and is not reported to the browser by any endpoint, so
 * there is nothing here to read. What protects the recorder today is in the
 * backend and applies to every start: one new session per 300 ms per recorder,
 * highest priority first, and nothing opened at all while it is unreachable.
 * This warm-up now takes the lowest of those priorities, because the open goes
 * out as `?warm=1` (services/warmOpen.js), and a real start for the same camera
 * promotes it rather than queueing behind it. WARM_ON_PICK in ZoneSetup still
 * turns the whole thing off in one line if a busy site ever wants it gone.
 */
export function shouldWarmPick({ monitorId, online, warmed } = {}) {
  if (!monitorId || online !== true) return false;
  return !(warmed instanceof Set ? warmed.has(monitorId) : false);
}
