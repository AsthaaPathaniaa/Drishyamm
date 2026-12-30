/**
 * The detection an operator clicked on, carried from Live detections to the
 * add-a-person form.
 *
 * THE DEFECT THIS EXISTS FOR. "Add to Watchlist" on a live detection opened a
 * form that asked for a photo from disk, while the face that had just been
 * detected sat on screen a few pixels away. The one picture the operator
 * actually wanted was the one the flow threw away, and the only way to enrol
 * the person they were looking at was to go and find another picture of them.
 *
 * What travels between the two pages is described here, and nothing else: the
 * page that sends it must not need to know how the form reads it, and the form
 * must not have to re-derive the camera or the time from an event shape that
 * belongs to another module. The picture itself is NOT carried -- only where
 * to fetch it from -- because a seed is put in the router's history state and a
 * few hundred kilobytes of JPEG has no business being stored there.
 *
 * Pure (no React, no DOM, no network), so it runs under `node --test`.
 */

/**
 * Below this many pixels across, a face can be ENROLLED but will never be
 * MATCHED: the recogniser's own gate (`match_min_face_px` in the face
 * service's settings) refuses to even compare a face smaller than this.
 *
 * Said on the form, because it is the gap between what an operator believes
 * they have done and what the system will do. A detection from the far end of
 * a car park enrols happily, and then the person walks past that same camera
 * every day and is a stranger every time, with nothing anywhere saying why.
 * Keep in step with the face service; a drift here only makes the warning
 * early or late, never wrong about the direction.
 */
export const MATCH_MIN_FACE_PX = 80;

/**
 * A number, or null for anything that is not one.
 *
 * Null, blank and undefined are refused BEFORE Number(), which turns all three
 * into 0 -- a finite number, and one this module would then have believed. A
 * face whose size the event never stated would have been reported to the
 * operator as "only about 0 pixels across", which is a figure nobody can act
 * on and a warning on a photo that may be perfectly good.
 */
function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * How many pixels across the detected face was, or null when the event does
 * not say.
 *
 * Null rather than a guess. Some payloads carry the box as a fraction of the
 * frame (0..1) rather than in pixels, and a box of 0.14 read as pixels would
 * warn that every face is too small -- a warning on every detection is a
 * warning nobody reads. A box is only believed to be in pixels when the frame
 * size is known and the box is bigger than a couple of units.
 */
export function faceWidthPx(event) {
  const bbox = Array.isArray(event?.bbox) ? event.bbox.map(num) : null;
  if (!bbox || bbox.length < 4 || bbox.some((v) => v === null)) return null;
  const frame = event?.frame;
  if (!num(frame?.w) || !num(frame?.h)) return null;
  const w = bbox[2] - bbox[0];
  const h = bbox[3] - bbox[1];
  if (!(w > 2) || !(h > 2)) return null;
  return Math.round(Math.max(w, h));
}

/**
 * Fold one Live-detections event into a seed, or null when there is nothing to
 * seed with.
 *
 * Null is an ordinary answer, not a failure: plenty of events have no stored
 * picture at all (the stream draws the category icon for those), and the form
 * has to fall back to asking for a file exactly as it did before. The caller
 * decides what to do about it; this says only whether a picture exists.
 */
export function seedFromEvent(event) {
  if (!event) return null;
  const src = event.snapshot?.src || null;
  const eventId = event.snapshot?.eventId || null;
  if (!src && !eventId) return null;
  const at = event.ts instanceof Date
    ? event.ts.toISOString()
    : (typeof event.ts === 'string' ? event.ts : null);
  return {
    src,
    eventId: src ? null : String(eventId),
    cameraName: String(event.cameraName || event.monitorId || '').trim() || 'Unnamed camera',
    at,
    facePx: faceWidthPx(event),
  };
}

/** The clock time of a seed, in the viewer's own locale. '' when unknown. */
export function seedTimeLabel(seed) {
  if (!seed?.at) return '';
  const d = new Date(seed.at);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * What the thumbnail says about itself.
 *
 * The camera and the time, because this photo is the one thing on the form
 * the operator did not choose: a picture that simply appeared, with no label,
 * is a picture they cannot check before it becomes somebody's identity.
 */
export function seedCaption(seed) {
  if (!seed) return '';
  const time = seedTimeLabel(seed);
  return time ? `${seed.cameraName} · ${time}` : seed.cameraName;
}

/**
 * The file name the seeded photo is sent under. The operator never typed it,
 * so it has to say where the picture came from -- it is what the per-photo
 * verdict is reported against if the service refuses it.
 */
export function seedFileName(seed) {
  const camera = String(seed?.cameraName || 'camera')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'camera';
  const stamp = String(seed?.at || '').replace(/[-:]/g, '').replace(/\..*$/, '') || 'detection';
  return `detection-${camera}-${stamp}.jpg`;
}

/**
 * The sentence warning that this face is too small to ever be matched, or null
 * when it is big enough or the event does not say how big it was.
 */
export function matchSizeWarning(seed) {
  const px = num(seed?.facePx);
  if (px === null || px >= MATCH_MIN_FACE_PX) return null;
  return `The face in this picture is only about ${px} pixels across. It can be enrolled, but the cameras do not attempt a match on a face under ${MATCH_MIN_FACE_PX} pixels — add a closer photo of this person as well, or this record will never recognise them.`;
}

/** Could not fetch the picture: say so, and point at the way round it. */
export const SEED_FETCH_FAILED =
  'Could not load the picture from that detection — it may have been cleared by the snapshot expiry. Pick a photo instead.';
