/**
 * vehicleWatchlist.controller.js — the plates an account wants to be told about.
 *
 * The write side of the vehicle watchlist. The read side -- "is this plate on
 * the list?", asked once per camera read -- is services/vehicleWatchlist.service.js.
 * Both normalise through utils/plateNormalise.js, and that single shared helper
 * is the only reason a plate typed here can match a plate read by a camera.
 *
 * Every row is scoped to the ACCOUNT OWNER, not to the signed-in user: a
 * watchlist is a thing an organisation keeps, so the plate the day shift adds
 * must alert the night shift. `withAccount` has already put parentUserId on
 * req.user, so no extra query is needed to find it.
 */
const asyncHandler = require('../middleware/asyncHandler');
const AppError = require('../utils/AppError');
const { VehicleWatchlist } = require('../models');
const { normalisePlate } = require('../utils/plateNormalise');
const { audit } = require('../utils/audit');
const { Op } = require('sequelize');

/** The account this request belongs to. */
const accountOf = (req) => req.user.parentUserId || req.user.id;

/**
 * One row as the API serves it.
 *
 * `plate` goes out NORMALISED, which is also how it is stored. Formatting it
 * for display ("MH 12 AB 1234") is the browser's job and is done where the
 * grouping rule already lives (modules/vehicle/vehicle-data.js prettyPlate);
 * sending a prettified plate would mean the value the API returns is not the
 * value the API accepts back, and a round-trip through the screen would stop
 * matching itself.
 */
const serve = (row) => ({
  id: row.id,
  plate: row.plate,
  watchLevel: row.watchLevel,
  reason: row.reason,
  ownerNote: row.ownerNote ?? null,
  addedBy: row.addedBy ?? null,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/**
 * GET /api/vehicle-watchlist
 *
 * The whole account's list, newest first. Not paged: a watchlist is a list a
 * human maintains by hand and is measured in tens or hundreds, not in the
 * millions of rows plate READS are measured in -- those are ai_events and are
 * paged. If an account ever grows a watchlist that needs paging, that is the
 * point to add it, not before.
 *
 * `plate` filters as a FRAGMENT, normalised first, so searching "mh 12" finds
 * MH12AB1234. Searching the typed string would fail against the stored form,
 * which is the same defect the shared helper exists to prevent -- in the search
 * box it merely looks like the plate is not there.
 */
const list = asyncHandler(async (req, res) => {
  const where = { userId: accountOf(req) };
  const fragment = normalisePlate(req.query.plate);
  if (fragment) where.plate = { [Op.like]: `%${fragment}%` };
  if (req.query.watchLevel) where.watchLevel = req.query.watchLevel;

  const rows = await VehicleWatchlist.findAll({
    where, order: [['createdAt', 'DESC']],
  });
  res.json({ success: true, data: rows.map(serve) });
});

/**
 * POST /api/vehicle-watchlist
 *
 * Normalisation happens HERE and not in the Joi schema, because this is the
 * first place that can tell the difference between "a plate" and "punctuation":
 * the schema accepts any non-empty string on purpose (it must not impose a
 * national plate format on an operator typing a foreign or partial
 * registration), so "---" passes validation and is rejected here.
 *
 * A duplicate is a 409 and NOT a silent success. Two rows for one vehicle would
 * mint two alerts per read and let somebody remove one and believe the plate
 * was off the list; answering "already on the list" tells the operator the
 * thing they actually want to know.
 */
const create = asyncHandler(async (req, res) => {
  const userId = accountOf(req);
  const plate = normalisePlate(req.body.plate);
  if (!plate) {
    throw new AppError('That is not a plate: it has no letters or digits in it.', 400);
  }

  const existing = await VehicleWatchlist.findOne({ where: { userId, plate } });
  if (existing) {
    // Audited as a failure: somebody TRIED to add this plate. On a security
    // control the attempt is part of the record even when nothing changed.
    audit('vehicle.watchlist.added', {
      req, targetType: 'vehicle_plate', targetId: plate, outcome: 'failure',
      meta: { reason: 'already on this list', existingId: existing.id },
    });
    throw new AppError(`${plate} is already on this watchlist.`, 409);
  }

  const row = await VehicleWatchlist.create({
    userId,
    plate,
    watchLevel: req.body.watchLevel,
    reason: req.body.reason,
    ownerNote: req.body.ownerNote || null,
    addedBy: req.user.id,
  });

  // WHO added WHICH plate, as the face watchlist does. The plate is the target
  // id rather than the row id: the question asked of this log months later is
  // "when did MH12AB1234 go on the list and who put it there", and a UUID
  // nobody can read does not answer it. The reason is recorded too -- it is
  // the justification for a vehicle being watched, which is the part a review
  // asks about.
  audit('vehicle.watchlist.added', {
    req, targetType: 'vehicle_plate', targetId: plate,
    meta: { entryId: row.id, watchLevel: row.watchLevel, reason: row.reason },
  });

  res.status(201).json({ success: true, data: serve(row) });
});

/**
 * PATCH /api/vehicle-watchlist/:id
 *
 * Changes why a plate is watched, never which plate is watched -- the schema
 * does not accept `plate` at all. See the schema for why.
 */
const update = asyncHandler(async (req, res) => {
  const row = await VehicleWatchlist.findOne({
    where: { id: req.params.id, userId: accountOf(req) },
  });
  if (!row) throw new AppError('That vehicle is not on this watchlist.', 404);

  const before = { watchLevel: row.watchLevel, reason: row.reason };
  const patch = {};
  if (req.body.watchLevel !== undefined) patch.watchLevel = req.body.watchLevel;
  if (req.body.reason !== undefined) patch.reason = req.body.reason;
  if (req.body.ownerNote !== undefined) patch.ownerNote = req.body.ownerNote || null;
  await row.update(patch);

  audit('vehicle.watchlist.updated', {
    req, targetType: 'vehicle_plate', targetId: row.plate,
    meta: { entryId: row.id, before, after: { watchLevel: row.watchLevel, reason: row.reason } },
  });

  res.json({ success: true, data: serve(row) });
});

/**
 * DELETE /api/vehicle-watchlist/:id
 *
 * A hard delete, and the row's details go into the audit log on the way out.
 * Taking a vehicle OFF a watchlist is the half of this feature that has to be
 * trustworthy -- an operator who removes a plate and still gets alerts has no
 * way to make it stop -- so there is no soft-delete state in which a plate is
 * "removed" and still matched. What the plate was watched for survives in the
 * audit line, which is where the question "why did we ever stop watching this"
 * gets answered.
 */
const remove = asyncHandler(async (req, res) => {
  const row = await VehicleWatchlist.findOne({
    where: { id: req.params.id, userId: accountOf(req) },
  });
  if (!row) throw new AppError('That vehicle is not on this watchlist.', 404);

  const { plate, watchLevel, reason } = row;
  await row.destroy();

  audit('vehicle.watchlist.removed', {
    req, targetType: 'vehicle_plate', targetId: plate,
    meta: { entryId: req.params.id, watchLevel, reason },
  });

  res.json({ success: true, data: { id: req.params.id, plate } });
});

module.exports = { list, create, update, remove, serve };
