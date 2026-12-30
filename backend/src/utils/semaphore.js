/**
 * semaphore.js — in-process concurrency limiter.
 *
 * Used to cap the number of simultaneous FFmpeg processes so a burst of
 * thumbnail requests (e.g. 50 clips loading at once) cannot exhaust server
 * memory or CPU.  Excess requests queue up and run as slots become free.
 *
 * Usage:
 *   const sem = createSemaphore(6);       // max 6 concurrent
 *   await sem.acquire();                  // waits if at capacity
 *   try {
 *     // ... do work ...
 *   } finally {
 *     sem.release();                      // always release, even on error
 *   }
 *
 * A caller that must not wait for ever passes a timeout and checks the answer:
 *
 *   if (!await sem.acquire({ timeoutMs: 1500 })) return somethingElse();
 *   try { ... } finally { sem.release(); }
 *
 * This is zero-dependency — no external packages needed.
 */

function createSemaphore(maxConcurrent) {
  let active = 0;
  const queue = [];   // pending waiters: call one to hand it the slot

  /**
   * Take a slot, waiting if they are all busy.
   *
   * @param {object} [opts]
   * @param {number} [opts.timeoutMs]  Give up after this long and resolve
   *        FALSE instead of waiting any longer. Without it the wait is
   *        unbounded, which is what every existing caller already relies on --
   *        a thumbnail that queues behind others is correct. With it, a caller
   *        that has something useful to do instead of waiting (serve a saved
   *        picture, say) can decline the queue rather than hold a request open
   *        behind nine other cameras on the same recorder.
   * @returns {Promise<boolean>} true when the slot is held and MUST be
   *          released; false when the wait timed out and there is nothing to
   *          release.
   */
  function acquire({ timeoutMs } = {}) {
    return new Promise((resolve) => {
      if (active < maxConcurrent) {
        active++;
        resolve(true);
        return;
      }
      if (!(timeoutMs > 0)) {
        queue.push(() => { resolve(true); });
        return;
      }
      let settled = false;
      const waiter = () => {
        if (settled) return false;      // gave up already: release() moves on
        settled = true;
        clearTimeout(timer);
        resolve(true);
        return true;
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const at = queue.indexOf(waiter);
        if (at >= 0) queue.splice(at, 1);
        resolve(false);                 // no slot taken, so nothing to release
      }, timeoutMs);
      if (timer.unref) timer.unref();   // never keep the process alive for a wait
      queue.push(waiter);
    });
  }

  function release() {
    active--;
    // Hand the slot to the first waiter still interested. One that timed out
    // between being queued and now declines it, and the slot passes on -- which
    // is why this is a loop rather than a single shift().
    while (queue.length > 0) {
      const next = queue.shift();
      active++;
      if (next() !== false) return;
      active--;
    }
  }

  return { acquire, release, get active() { return active; }, get queued() { return queue.length; } };
}

// Shared semaphore for FFmpeg thumbnail spawns.
// 6 concurrent gives reasonable throughput without hammering the CPU.
// Increase if the server has many cores; decrease if you see high CPU load.
const ffmpegThumbnailSemaphore = createSemaphore(6);

module.exports = { createSemaphore, ffmpegThumbnailSemaphore };
