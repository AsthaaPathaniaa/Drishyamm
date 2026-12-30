/**
 * What the camera list already told us about each camera's reference picture.
 *
 * THE DEFECT this exists for. Every surface that shows a camera asks the
 * server for a still, and a camera with no saved picture answers "nothing
 * held" -- one request per camera per visit whose only content is "no". A
 * sixteen-camera page therefore opened sixteen requests to learn something the
 * camera list it had already loaded could have said in the same breath.
 *
 * So the list says it: each camera carries `lastSnapshot`, which is when its
 * picture was taken and how big it is, or null for none. This module is where
 * that answer is kept between the list and the pages, because the two never
 * meet -- the list is a react-query cache and the stills are a plain module
 * cache shared by every mount.
 *
 * Pure, so it runs under `node --test`.
 */

// monitorId -> { capturedAt, width, height } | null (null = the list says none)
const known = new Map();

/**
 * Record what a camera list says. Cameras the list does not mention are left
 * alone: a filtered list is not evidence that the rest have no picture.
 * @param {Array<{ mid?: string, monitorId?: string, lastSnapshot?: object }>} cameras
 */
export function noteSavedPictures(cameras) {
  if (!Array.isArray(cameras)) return;
  for (const cam of cameras) {
    const id = cam?.mid || cam?.monitorId;
    // A list from an older server has no `lastSnapshot` key at all. Treating
    // that as "no picture" would stop the request on every camera, so an
    // absent key says nothing and only an explicit null says none.
    if (!id || !('lastSnapshot' in (cam || {}))) continue;
    known.set(id, cam.lastSnapshot || null);
  }
}

/** One camera's answer changed: it just had a picture taken. */
export function noteSavedPicture(monitorId, info) {
  if (monitorId) known.set(monitorId, info || null);
}

/**
 * True only when the list has been seen AND said this camera has no picture.
 * Not knowing is not the same as knowing there is none: an unknown camera is
 * still asked about, exactly as before.
 */
export function hasNoSavedPicture(monitorId) {
  return known.has(monitorId) && known.get(monitorId) === null;
}

/** When the camera's picture was taken, or null. For tests and callers alike. */
export function savedPictureAt(monitorId) {
  return known.get(monitorId)?.capturedAt || null;
}

export function _reset() { known.clear(); }
