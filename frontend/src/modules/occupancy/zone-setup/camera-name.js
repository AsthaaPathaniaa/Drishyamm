/**
 * What the camera a zone is drawn on is CALLED -- one answer, in one place.
 *
 * Three sources can name a camera on this page, and they do not agree:
 *
 *   the camera list   `GET /ai/cameras` and the site registry. The camera's
 *                     name as it is now. The right answer whenever it has one.
 *   the zone's copy   `restricted_zones.cameraName`, written when the zone was
 *                     saved. The server serves it ONLY when the camera row is
 *                     gone, and says so with `cameraPresent: false`.
 *   the monitor id    a 24-character database key. Not a name, and shown to
 *                     nobody if either of the above can answer.
 *
 * Before this, a camera the lists could not find was printed as its monitor
 * id -- "Zones on 6630ab12c4de5f7801a2b3c4" -- which is what an operator saw
 * on every zone of a camera that had been deleted. The zone, its boundary and
 * its alarm rules were all still there and readable; the one thing nobody
 * could tell was which camera they were drawn on.
 *
 * A camera that is KNOWN to be gone is named and marked, never named silently:
 * an unmarked old name is a claim that the camera is still there, which is the
 * defect this file exists to stop, one step further on.
 *
 * Pure, so it runs under `node --test`.
 */

/**
 * The mark on the name of a camera the account no longer has. Short because it
 * goes inside sentences ("Zones on Dock cam 2 (removed)"), and in brackets
 * because it is a note about the name rather than part of it.
 */
export const REMOVED_NOTE = '(removed)';

/**
 * monitorId -> `{ name, removed }` from the stored zones.
 *
 * `removed` is only true when the SERVER said the camera row is gone
 * (`cameraPresent: false`). A record that predates that field, or one saved
 * optimistically in this browser, says nothing about it -- and "not told" must
 * not read as "deleted", or every zone saved offline would be marked.
 *
 * Keyed on the zone's PRIMARY camera, because that is the one the server's row
 * holds: a zone drawn across three views is one row, stored against
 * `cameras[0]` (room-settings' saveRoom), and the copy is that camera's name.
 * Attaching it to the other two would name them after their neighbour.
 */
export function savedCameraNames(rooms = {}) {
  const out = {};
  for (const room of Object.values(rooms || {})) {
    const monitorId = room?.cameras?.[0] || room?.monitorId;
    if (!monitorId || !room.cameraName) continue;
    const name = String(room.cameraName);
    // The id itself is not a name. Older records were saved before this field
    // was fixed and can hold one, as can a zone saved against a camera the
    // browser could not name at the time.
    if (name === String(monitorId)) continue;
    const removed = room.cameraPresent === false;
    // First writer wins, EXCEPT that a record which knows the camera is gone
    // beats one that does not: two zones on one camera carry the same name,
    // and the marked copy is the one with something to say.
    if (!out[monitorId] || (removed && !out[monitorId].removed)) out[monitorId] = { name, removed };
  }
  return out;
}

/**
 * One camera's label: its live name, else the name its zones were saved with
 * (marked when the camera is known to be gone), else the id as a last resort.
 *
 * @param monitorId  the camera's monitor id
 * @param liveName   what the camera lists call it now, if anything
 * @param saved      this camera's entry from `savedCameraNames`, if any
 */
export function cameraLabel(monitorId, liveName, saved) {
  if (liveName) return String(liveName);
  if (saved?.name) return saved.removed ? `${saved.name} ${REMOVED_NOTE}` : saved.name;
  return monitorId ? String(monitorId) : '';
}

/**
 * The name to SEND for a camera, from the page's own resolver -- or null.
 *
 * Used on the save path, where the only thing worth storing beside a zone is a
 * real camera name. A resolver answers with the monitor id for a camera it
 * cannot find and with a marked name for one that has been deleted; neither is
 * a camera's name, and storing either would corrupt the copy that exists to be
 * the last real name the camera had.
 */
export function cameraNameFor(nameOf, monitorId) {
  if (!monitorId || typeof nameOf !== 'function') return null;
  const name = nameOf(monitorId);
  if (!name) return null;
  const text = String(name);
  if (text === String(monitorId) || text.endsWith(REMOVED_NOTE)) return null;
  return text;
}
