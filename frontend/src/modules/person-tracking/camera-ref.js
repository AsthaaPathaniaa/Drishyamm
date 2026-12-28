/**
 * One camera reference, resolved once, for every screen that both NAMES a
 * camera and LINKS to it.
 *
 * The defect this exists to make impossible
 * -----------------------------------------
 * A journey stop used to be named from one set of fields and linked from
 * another. The name came from the face service's camera fields (`label`,
 * `camera_name`); the link was built from `monitor_id`. Nothing checked that
 * the two described the same camera, so a stop could read as "Main Gate" and
 * open the recording for a different camera entirely — the worst kind of
 * wrong, because it looks right and is used as evidence.
 *
 * The rule, in one sentence: the id a screen links to must be the id the name
 * was resolved FROM, or there is no link.
 *
 * Where the name comes from, and why that decides the id
 * -----------------------------------------------------
 * The Express gateway (`attachCameraNames`) is what puts a real name on a
 * journey row. It joins THIS account's camera table on one key, `camera_code`,
 * which is the monitor id, and then either writes the name it found into every
 * name field or DELETES those fields. So on any row that has been through the
 * gateway:
 *
 *   `camera_code` is the key the name was resolved from — the link key.
 *   a name present  => the camera is on this account, and the pairing is ours.
 *   a name absent   => the camera is NOT on this account (deleted, or someone
 *                      else's). Its id would build a link that looks live and
 *                      lands on a Playback page for a camera that is not there.
 *
 * That is why a nameless gateway row gets no id back from here. A row that
 * carries no `camera_code` at all did not come through the gateway — it is one
 * of this account's own camera rows, read straight from the VMS — and there a
 * missing name only means nobody has named the camera yet, so the id stands.
 *
 * `monitor_id` is a second spelling of the same key that some payloads carry.
 * Where a record holds both and they DISAGREE it is describing two cameras,
 * and no pairing on it can be trusted: the name stays (it is a real name for
 * `camera_code`'s camera) and the id goes, so the screen labels the stop and
 * offers nothing to open.
 *
 * Pure: no React, no fetching, no formatting for the screen. `name` and
 * `place` come back ABSENT (null) rather than invented, because the caller is
 * the only one that knows how to say "we do not know" in its own layout.
 */

/** Shown where a camera has no name of its own. Never an id, never a number
 *  invented on the spot — both read as a fact and neither is one. */
export const UNNAMED_CAMERA = 'Unnamed camera';

/**
 * Shown where nobody has said where a camera is. A note, not a place.
 *
 * "Site" rather than "area" because that is the thing an operator can
 * actually set: a camera's place is the recorder it is a channel of, and the
 * site that recorder sits under. Areas are the occupancy unit and have
 * nothing to do with it, so naming them here would send a reader to a screen
 * that cannot change this line.
 */
export const NO_SITE_SET = 'No site set';

/**
 * A value that is a key rather than a name.
 *
 * Camera rows in the face service are auto-created with the monitor id in the
 * name field, so an id reaches the browser wearing a name's clothes and gets
 * printed on the video panel. Sixteen or more hex characters is the same test
 * the service applies on its own side (`_is_human_camera_label`); the two must
 * agree, or one of them labels a camera the other refuses to.
 *
 * Nothing that passes this may be rendered. It may still be used as a KEY,
 * which is what it is.
 */
export const looksLikeId = (value) => {
  const text = String(value ?? '').trim().replace(/[-_]/g, '');
  return text.length >= 16 && /^[0-9a-f]+$/i.test(text);
};

/** A field as a usable string, or null. Numbers count: a monitor id may arrive
 *  as one, and `0` is still a key. Empty and whitespace do not. */
const str = (value) => {
  if (value == null || typeof value === 'object') return null;
  const text = String(value).trim();
  return text === '' ? null : text;
};

/** The first field that holds something a person can read. */
const human = (record, fields) => {
  for (const field of fields) {
    const text = str(record?.[field]);
    if (text && !looksLikeId(text)) return text;
  }
  return null;
};

// The name fields, in the order the gateway writes them. `camera_code` is NOT
// one of them, though it used to be read as a last resort: it is the key, and
// the gateway leaves the name absent in exactly the case we have just admitted
// we could not resolve. `name` is what /journey/map calls the field.
const NAME_FIELDS = ['label', 'camera_name', 'name'];

// Where the camera is: ONE field, written by the Express gateway, which reads
// the camera's recorder and that recorder's site out of this account's own
// tables on every response.
//
// It used to be a list -- `camera_group`, then the face service's `zone`, then
// `site` -- and a list is how two screens come to disagree. The face service's
// `zone` column is the trap: it is on its camera table, `/journey/map` selects
// it, and NOTHING in this product ever writes it. So it is permanently empty,
// and the only thing a fallback to it could ever do is make the page look like
// it had consulted a second source. Decided 26 Dec 2026: the recorder is the
// place, because it is already filled in and re-grouping a camera moves the
// label with it.
const PLACE_FIELDS = ['camera_place'];

/**
 * record -> `{ monitorId, name, place }`.
 *
 * Accepts a journey stop, a person-tracker sighting, or a camera row from this
 * account's own list — one record describing one camera, whichever shape it
 * arrives in. Every screen that labels a camera and links to it takes BOTH
 * from this one answer, so the two cannot describe different cameras.
 *
 *   monitorId  the id to open Playback on, or null for no link at all.
 *   name       the camera's own name, or null. Never an id, never invented.
 *   place      the site or recorder the camera is on, or null. Null is a real
 *              answer -- nobody has placed this camera -- and the caller says
 *              so in words rather than being handed one.
 */
export function resolveCamera(record) {
  const source = record && typeof record === 'object' ? record : {};

  // The key the name was resolved from, then the other spellings of it.
  const code = str(source.camera_code);
  const monitor = str(source.monitor_id) ?? str(source.monitorId);
  const key = code ?? monitor ?? str(source.code);

  const name = human(source, NAME_FIELDS);
  const place = human(source, PLACE_FIELDS);

  // Two keys for one camera, disagreeing: the record cannot say which camera
  // the name belongs to, so it gets labelled and nothing gets opened.
  const conflicted = Boolean(code && monitor && code !== monitor);
  // A row that came through the gateway (it has `camera_code`) and came back
  // with no name is a camera this account does not have.
  const unvouched = Boolean(code) && name == null;

  return {
    monitorId: conflicted || unvouched ? null : key,
    name,
    place,
  };
}

/**
 * The Playback deep link for a resolved reference, or null.
 *
 * Null is the whole point: a caller asks for the href and renders a plain
 * label when it does not get one, instead of each screen deciding for itself
 * whether a missing id is still worth a link. `at` is the moment to open on —
 * an ISO timestamp from the sighting; without it Playback opens at the top of
 * whatever it has.
 */
export function playbackHref(ref, at) {
  const monitorId = str(ref?.monitorId);
  if (!monitorId) return null;
  const when = str(at);
  return `/playback?monitor=${encodeURIComponent(monitorId)}${when ? `&t=${encodeURIComponent(when)}` : ''}`;
}

/** The name to PRINT: the camera's own, or the admission that it has none. */
export const cameraNameFor = (ref) => ref?.name || UNNAMED_CAMERA;

/**
 * "Office 13 > Main Gate - CAM 01" — one stop, named where it happened.
 *
 * Place first, because someone reading down a list of stops wants WHERE
 * before WHICH LENS. One formatter for both person screens: the journey's
 * stops and the person tracker's stays are the same sightings seen two ways,
 * and when each built its own string they drifted — one would say "Main Gate"
 * where the other said "Office 13 > Main Gate", and a reader comparing them
 * could not tell whether that was two cameras or one.
 *
 * No place means the camera's name alone, never a placeholder in front of it:
 * "No site set > Main Gate" reads as a place called "No site set".
 */
export const placeLabel = (place, camera) => (place ? `${place} > ${camera}` : camera);

/** A resolved reference, printed the same way: "Office 13 > Main Gate". */
export const cameraLabelFor = (ref) => placeLabel(ref?.place, cameraNameFor(ref));
