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

/**
 * POST /api/ai/events/:id/resolve
 *
 * Closing an alert out. The body is optional — an operator who just finishes
 * the thing sends nothing — so there is no `.min(1)` here: requiring a field
 * would make the plain Resolve button a 400.
 *
 * `note` has a stated ceiling rather than being "a string": the note is stored
 * inside the event's JSON payload beside the detection's own fields, and an
 * unbounded paste would be written there, read back on every list of 200
 * events, and shipped into the CSV export. 500 characters is a sentence or two
 * about what was done, which is what the field is for.
 *
 * Empty and null are both accepted and both mean "no note", so a form that
 * clears its textarea does not have to know which spelling the API prefers.
 */
const resolveEvent = Joi.object({
  note: Joi.string().trim().max(500).allow('', null),
}).messages({
  'string.max': 'A resolution note is at most 500 characters.',
});

/**
 * POST /api/ai/events/:id/assign
 *
 * `userId` is required and must be a UUID, stated as a format and not as "a
 * string": the id is compared against the account's own members, and a value
 * nothing rejects ("", "me", "null") would reach that comparison, fail to
 * match, and be reported to the operator as "that user is not in this
 * account" — a confusing answer to a malformed request.
 *
 * Whether the user is IN the caller's account is not checked here. That needs
 * the database, so the controller answers 422 for a real UUID belonging to
 * somebody else's account; this schema only guarantees the shape.
 */
const assignEvent = Joi.object({
  userId: Joi.string().trim().guid({ version: ['uuidv1', 'uuidv4'] }).required(),
}).messages({
  'string.guid': 'userId must be the id of a user in this account.',
  'any.required': 'userId is required: name the person the alert goes to.',
});

module.exports = { updatePerson, resolveEvent, assignEvent, PERSON_ROLES, WATCH_LEVELS };
