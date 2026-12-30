/**
 * Starting a camera's stream BEFORE the operator asks to watch it.
 *
 * Opening the Live mode used to begin at the moment the player mounted, so
 * every part of the start-up -- the request, Stream Service pulling the camera,
 * the first segments -- happened while the operator watched a spinner. None of
 * it overlapped the clicks they had already made.
 *
 * Two moments are used instead, and they are deliberately different sizes:
 *
 *   a camera is PICKED  -> warm the cheap path. `/stream/start?quality=low`
 *                          starts the camera's SUB path only and never a
 *                          main-channel session, which is the cheapest thing
 *                          the recorder has to give. Stream Service closes it
 *                          20 s after its last reader, so a camera picked and
 *                          never watched costs one short sub pull.
 *   the Live button is  -> start the real thing. By then the operator's pointer
 *   HOVERED or FOCUSED     is on the control; the click is a few hundred
 *                          milliseconds away, and that is enough for the relay
 *                          to have something to play.
 *
 * Both are fire-and-forget and neither is ever retried: a warm-up that fails is
 * a warm-up that did not happen, and the Live mode will start the stream itself
 * when it mounts. An error here must never reach the operator, because they did
 * not ask for anything.
 *
 * This does NOT use acquireStream for the pick, deliberately: that would build
 * an HLS.js instance under the key `<camera>:low`, which nothing on this page
 * ever mounts, and push a real instance out of the 32-entry cache. The pick
 * only needs the SERVER to have the path open.
 */
import api from '@/core/services/api';
import { acquireStream } from '@/core/services/streamCache';
import { shouldWarmPick } from './zone-live';

// Once per camera per page session. Module-level, so moving between zones on
// the same camera does not warm it again.
const warmed = new Set();
const intended = new Set();

/**
 * A camera was picked: warm its sub path if it is worth warming.
 * @returns {boolean} whether a request was made (for tests and for honesty in
 *          the console -- "nothing happened" should be visible as such).
 */
export function warmOnPick({ monitorId, online } = {}) {
  if (!shouldWarmPick({ monitorId, online, warmed })) return false;
  warmed.add(monitorId);
  // `warm: 1` is what gives this open the recorder's lowest queue priority, so
  // it cannot sit in front of a camera somebody is actually looking at. The
  // backend promotes it to a viewer's priority if a real start for the same
  // camera arrives while it is still waiting (services/warmOpen.js).
  api.get(`/stream/start/${encodeURIComponent(monitorId)}`, { params: { quality: 'low', warm: 1 } })
    .catch(() => { /* a warm-up nobody asked for never reports a failure */ });
  return true;
}

/**
 * The operator is about to enter the Live mode: start the stream it will mount.
 *
 * `quality: 'high'` is the same value the Live mode mounts with, and that
 * matters: streamCache keys instances by `monitorId:quality`, so warming under
 * any other key would leave the mount to start from scratch. It is also what
 * RelayPlayer reads as "subscribe to main as well as sub" (`wantMain`), so
 * anything lower would warm the wrong half of the ladder.
 *
 * Once per camera per mode entry: `done()` is called when the Live mode is
 * left, so coming back warms again.
 */
export function warmOnIntent(monitorId) {
  if (!monitorId || intended.has(monitorId)) return false;
  intended.add(monitorId);
  acquireStream(monitorId, { quality: 'high' })
    .catch(() => { /* the mount will try again, and report properly */ });
  return true;
}

/** The Live mode was left: the next approach to the button may warm again. */
export function clearIntent(monitorId) {
  if (monitorId) intended.delete(monitorId);
}
