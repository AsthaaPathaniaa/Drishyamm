const Joi = require('joi');

/**
 * Schemas for the AI proxy's NEW routes only.
 *
 * Nothing that already exists is retrofitted. A schema stricter than what the
 * frontend already sends turns a working request into a 400, and the watchlist
 * upload and dataset routes have callers in the wild.
 */

// The categories a person can be filed under. Stated as values rather than
// "a string", because a category nothing rejects is stored, read back, and
// shown to a guard as though somebody chose it. These mirror PersonRole in
// the face service (vms_face/domain/enums.py); `blacklist` is deliberately
// absent — it is the legacy value that migration 0010 moved onto watch_level,
// and nothing should be able to write it again.
const PERSON_ROLES = ['student', 'staff', 'faculty', 'security', 'visitor', 'unknown'];

// How hard the system reacts when this person is recognised. Separate from the
// category on purpose: before this split, flagging a member of staff meant
// overwriting the fact that they were staff.
const WATCH_LEVELS = ['none', 'watchlist', 'blacklist'];

/**
 * PATCH /api/ai/watchlist/persons/:personId
 *
 * Every field is optional, and that is load-bearing: the page saves one field
 * at a time, and the face service treats "absent" differently from "null".
 * Absent leaves a value alone; null clears it. So no field here may carry a
 * Joi default — a default would turn every save into a save of everything.
 *
 * `.min(1)` on the whole object rejects an empty body, which would otherwise
 * reach the AI service, change nothing, and still be written to the audit log
 * as an edit that happened.
 *
 * What is NOT validated here: whether a watch level is allowed to be set
 * without a reason. That rule needs to see the person as they are now — a
 * level can be added to somebody who already has a reason on file — so it
 * lives in the face service, which returns 422, and this proxy passes that
 * through untouched.
 */
const updatePerson = Joi.object({
  full_name: Joi.string().trim().min(1).max(256),
  role: Joi.string().valid(...PERSON_ROLES),
  external_id: Joi.string().trim().max(128).allow(null, ''),
  metadata: Joi.object().unknown(true).allow(null),
  watch_level: Joi.string().valid(...WATCH_LEVELS),
  // Allowed to be null or empty so a level can be cleared in the same request
  // that clears its reason. The face service decides whether that combination
  // is legal.
  watch_note: Joi.string().trim().max(2000).allow(null, ''),
})
  .min(1)
  .messages({
    'object.min': 'Nothing to update: send at least one field.',
  });

module.exports = { updatePerson, PERSON_ROLES, WATCH_LEVELS };
