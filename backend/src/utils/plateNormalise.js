/**
 * plateNormalise.js — ONE spelling of a number plate, for both sides of the
 * watchlist.
 *
 * A plate reaches this system twice and never in the same shape. A human types
 * it off a notice or a phone call — "MH 12 AB 1234" — and a camera's OCR emits
 * it as "mh12ab1234" or "MH-12-AB-1234", depending on the producer. Those are
 * one vehicle. Compared as typed they are three different strings, so a plate
 * put on the watchlist by hand would never match the read that came off the
 * gate, and the whole feature would look like it was working (the row is there,
 * the camera saw the car) while alerting on nothing.
 *
 * So this is deliberately ONE function used by BOTH sides — the CRUD routes
 * that store a plate and the ingest path that looks one up. Two copies of
 * "uppercase and strip the punctuation" is the same defect waiting: they drift,
 * and the only symptom is an alert that does not arrive.
 *
 * The frontend has the identical rule in modules/vehicle/vehicle-data.js, where
 * it powers the plate search box. It stays a copy rather than an import because
 * the browser bundle and the API do not share a module graph; if either changes
 * the other must change with it, which is why both say so in a comment.
 */

/**
 * The stored / compared form of a plate: uppercase, letters and digits only.
 *
 * Spaces, hyphens, dots and anything else a person or an OCR engine puts
 * between the groups are removed rather than mapped, because they carry no
 * information about which vehicle this is. What is NOT done here is any attempt
 * to repair a misread character (0 for O, 1 for I, 8 for B). That would make
 * two different vehicles compare equal, which is the one mistake this feature
 * must never make — see the near-miss rule in services/vehicleWatchlist.service.js.
 *
 * @param {unknown} value  anything; a non-string becomes ''
 * @returns {string} the normalised plate, or '' when there was nothing to read
 */
function normalisePlate(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Where a plate hides in an AI event's payload.
 *
 * Producers disagree about the field name — the face/ANPR workers, the parking
 * gate and the NVR's own LPR each chose a different one — and the vehicle hub
 * in the browser already reads all of these (modules/vehicle/vehicle-data.js
 * normaliseRead). Reading only `payload.plate` here would mean a read that the
 * Vehicle page displays correctly is invisible to the watchlist: the operator
 * sees the plate on screen and gets no alert, which reads as the watchlist
 * being broken rather than as a field-name mismatch.
 *
 * Returns the NORMALISED plate, or null when the event carried no readable
 * one. Null is a real state — a vehicle detected without OCR — and is not the
 * same as an empty plate, so callers must not treat '' as "look this up".
 *
 * @param {object} payload  the event's payload object
 * @returns {string|null}
 */
function plateFromPayload(payload) {
  const p = payload || {};
  for (const key of ['plate', 'plateNumber', 'plate_number', 'lp', 'licensePlate', 'license_plate', 'text', 'ocr']) {
    const raw = p[key];
    if (raw === undefined || raw === null || raw === '') continue;
    const plate = normalisePlate(raw);
    if (plate) return plate;
  }
  return null;
}

module.exports = { normalisePlate, plateFromPayload };
