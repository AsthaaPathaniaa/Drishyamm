const Joi = require('joi');

/**
 * Schemas for the vehicle watchlist's CRUD routes. All of them are NEW, so all
 * of them carry a schema -- nothing here retrofits a route the frontend is
 * already calling, which is what turns a working request into a 400.
 */

/**
 * WHY this vehicle is on the list, stated as VALUES and not as "a string".
 *
 * This is the field the alert carries and the field an operator reads to decide
 * how to react: `vip` means hold the barrier open, `stolen` means do not
 * approach. A level nothing rejects would be stored, read back, and shown to a
 * guard as though somebody had chosen it -- and `.valid()` here is what stops a
 * typo in a script ("blacklisted", "VIP ") from becoming a fifth level nothing
 * downstream knows how to colour or describe.
 *
 * Mirrors the ENUM on the column (models/VehicleWatchlist.js, migration 048) so
 * a value this schema allows can always be written, and the browser's own
 * labels in modules/vehicle/vehicle-watchlist-levels.js so the four names mean
 * the same thing on both sides of the wire.
 */
const WATCH_LEVELS = ['blacklist', 'stolen', 'vip', 'police_interest'];

/**
 * The plate, as a person types it.
 *
 * Validated LOOSELY on purpose, and normalised in the controller rather than
 * here. The rule this must not impose is a national plate FORMAT: the operator
 * typing it may be copying a foreign registration, a trade plate or a partial
 * off a witness statement, and a regex that only accepts Indian civilian plates
 * would reject the row and leave the vehicle unwatched -- a 400 on a security
 * decision somebody has already made. So the guarantees are only the ones that
 * must hold for the column and the index: there is something there, and it is
 * short enough to store.
 *
 * `max(20)` is on the TYPED string; normalisation strips the separators, so
 * "MH 12 AB 1234" (13) becomes "MH12AB1234" (10) and fits the STRING(16)
 * column. A string that is all punctuation passes here and is rejected by the
 * controller, which is the only place that can see what it normalises to.
 */
const plate = Joi.string().trim().min(1).max(20);

const createEntry = Joi.object({
  plate: plate.required(),
  watchLevel: Joi.string().valid(...WATCH_LEVELS).required(),
  // Required, because a plate on a watchlist with no reason is a row nobody can
  // act on: the guard walking to the gate is told a vehicle is flagged and not
  // what for. 500 characters matches the column and is a sentence or two,
  // which is what the field is for -- an unbounded paste would be carried on
  // every alert this plate raises and into the CSV export.
  reason: Joi.string().trim().min(1).max(500).required(),
  // Optional, and explicitly nullable: the keeper's name or a case reference,
  // which most rows will not have. Empty and null both mean "none" so a form
  // that clears its field does not have to know which spelling the API prefers.
  ownerNote: Joi.string().trim().max(500).allow('', null),
}).messages({
  'any.required': 'A plate, a watch level and a reason are all required.',
  'any.only': `watchLevel must be one of: ${WATCH_LEVELS.join(', ')}.`,
  'string.max': 'That is longer than this field allows.',
});

/**
 * PATCH -- change why a plate is on the list, never which plate it is.
 *
 * `plate` is absent from this schema deliberately. Editing the plate on an
 * existing row would silently move the reason, the level and the "added by" of
 * one vehicle onto a different vehicle, and the audit trail would show an edit
 * rather than the removal and addition that actually happened. To watch a
 * different plate, remove this row and add that one: two decisions, two audit
 * lines.
 *
 * Every field is optional so the screen can save one at a time, and `.min(1)`
 * rejects an empty body -- which would otherwise change nothing and still be
 * written to the audit log as an edit that happened.
 */
const updateEntry = Joi.object({
  watchLevel: Joi.string().valid(...WATCH_LEVELS),
  reason: Joi.string().trim().min(1).max(500),
  ownerNote: Joi.string().trim().max(500).allow('', null),
}).min(1).messages({
  'object.min': 'Nothing to update: send at least one field.',
  'any.only': `watchLevel must be one of: ${WATCH_LEVELS.join(', ')}.`,
});

/**
 * GET -- the list, filtered.
 *
 * `plate` here is a SEARCH box, not a lookup key, so it is allowed to be a
 * fragment. `watchLevel` is stated as values for the same reason as above: a
 * filter for a level that cannot exist would quietly return an empty list and
 * read as "no vehicles on that list" rather than as a bad request.
 */
const listQuery = Joi.object({
  plate: Joi.string().trim().max(20).allow(''),
  watchLevel: Joi.string().valid(...WATCH_LEVELS),
}).messages({
  'any.only': `watchLevel must be one of: ${WATCH_LEVELS.join(', ')}.`,
});

module.exports = { createEntry, updateEntry, listQuery, WATCH_LEVELS };
