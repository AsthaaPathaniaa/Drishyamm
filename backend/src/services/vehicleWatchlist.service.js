/**
 * vehicleWatchlist.service.js — "is this plate on the list?", asked once per read.
 *
 * This is the read side of the vehicle watchlist. The write side is
 * controllers/vehicleWatchlist.controller.js; both normalise through the same
 * utils/plateNormalise.js, which is the only reason a plate typed by a person
 * and a plate read by a camera can be compared at all.
 *
 * TWO RULES ARE LOAD-BEARING HERE, and both fail silently when broken.
 *
 * 1. ONE QUERY PER READ, as an index seek.
 *    A gate camera produces a read a second while a car idles in front of it.
 *    Reading the account's plates and comparing them in JavaScript would cost a
 *    full table read per read -- fine on the ten rows a demo has, and a
 *    database the shape of a traffic jam on the thousand an enforcement
 *    customer has. So the question asked is the narrow one: (this account,
 *    this exact plate), answered by the unique (user_id, plate) index as a
 *    single-row seek. Nothing in this file may grow into a loop over rows.
 *
 * 2. EXACT MATCH ONLY. NO NEAR MISSES.
 *    "MH12AB1234" and "MH12AB1284" are not a typo, they are two cars, and one
 *    of them belongs to somebody who has done nothing. Fuzzy matching here
 *    would send a guard to intercept the wrong vehicle and would do it with the
 *    confident wording of a confirmed hit. A read one character away from a
 *    watchlisted plate is RECORDED AS USUAL -- it is still a plate read on the
 *    Vehicle pages -- and raises nothing. If somebody decides the OCR is
 *    mis-reading a particular character, the fix is to add that spelling to the
 *    watchlist as its own row, which is a decision a person makes and can undo,
 *    not a rule the system applies to every plate in the country.
 */

const logger = require('../config/logger');
const { normalisePlate } = require('../utils/plateNormalise');

/**
 * monitor/camera userId -> the account owner that userId belongs to.
 *
 * Why this exists: cameras may sit under the owner OR under a sub-user
 * (entitlements.service.js accountUserIds says so in as many words), so the
 * `userId` an AI event arrives with is not necessarily the id the watchlist row
 * was stored under. Looking up the plate under the event's own userId would
 * mean a camera owned by a sub-user never matched a plate the account owner
 * added -- a watchlist that silently covers some cameras and not others, which
 * is worse than one that does not work at all.
 *
 * Why it is cached: resolving the owner is a second query, and rule 1 above is
 * about what a busy gate costs. It is a primary-key read of a column that
 * changes when somebody is moved between accounts -- rare, and a stale answer
 * for at most CACHE_MS means one account's plate briefly not matching, never
 * one account matching against another's list (the owner id is still a real
 * owner id, just possibly the previous one). A short TTL, not a permanent
 * memo, so that move does take effect without a restart.
 */
const OWNER_CACHE_MS = 60_000;
const _ownerCache = new Map();

async function ownerIdFor(userId) {
  if (!userId) return null;
  const key = String(userId);
  const hit = _ownerCache.get(key);
  if (hit && Date.now() - hit.at < OWNER_CACHE_MS) return hit.ownerId;

  const { User } = require('../models');
  // paranoid: false -- a soft-deleted user still owns rows, and failing to
  // resolve them would silently stop matching that account's plates.
  const u = await User.findByPk(key, { attributes: ['id', 'parentUserId'], paranoid: false });
  const ownerId = (u && u.parentUserId) || (u ? String(u.id) : null);
  _ownerCache.set(key, { ownerId, at: Date.now() });
  return ownerId;
}

/** Test seam: drop the memoised owner ids. */
function _clearOwnerCache() { _ownerCache.clear(); }

/**
 * Look one plate up on one account's watchlist.
 *
 * @param {object} args
 * @param {string} args.userId  the userId the READ arrived with (camera owner
 *                              or sub-user); resolved to the account owner here
 * @param {string} args.plate   the plate, in any spelling; normalised here
 * @returns {Promise<null|{id,plate,watchLevel,reason,ownerNote}>}
 *          null when the plate is unreadable, the account has no list, or --
 *          the ordinary case -- this plate is not on it.
 *
 * Never throws. A watchlist lookup that fails must not fail the ingest of the
 * read itself: losing the alert is bad, losing the evidence that the vehicle
 * was ever there is worse. A failure is logged, loudly enough to be found,
 * because "no alerts at all" and "no cars on the list" look identical from the
 * outside.
 */
async function matchPlate({ userId, plate }) {
  const normalised = normalisePlate(plate);
  if (!userId || !normalised) return null;

  try {
    const ownerId = await ownerIdFor(userId);
    if (!ownerId) return null;

    const { VehicleWatchlist } = require('../models');
    // THE one query. Equality on both indexed columns -- no LIKE, no OR, no
    // range: anything else here stops being a seek and starts being a scan.
    const row = await VehicleWatchlist.findOne({
      where: { userId: ownerId, plate: normalised },
      attributes: ['id', 'plate', 'watchLevel', 'reason', 'ownerNote'],
      raw: true,
    });
    if (!row) return null;
    return {
      id: row.id,
      plate: row.plate,
      watchLevel: row.watchLevel,
      reason: row.reason,
      ownerNote: row.ownerNote ?? null,
    };
  } catch (err) {
    logger.warn('vehicle watchlist lookup failed -- plate read kept, no alert raised', {
      error: err.message, plate: normalised,
    });
    return null;
  }
}

module.exports = { matchPlate, ownerIdFor, _clearOwnerCache, OWNER_CACHE_MS };
