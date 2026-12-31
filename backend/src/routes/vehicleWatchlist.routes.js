const { Router } = require('express');
const authenticate = require('../middleware/authenticate');
const withAccount = require('../middleware/withAccount');
const requireAiCapability = require('../middleware/requireAiCapability');
const requireFeature = require('../middleware/requireFeature');
const requireCapability = require('../middleware/requireCapability');
const { CAPABILITIES } = require('../utils/constants');
const validate = require('../middleware/validate');
const schemas = require('../validations/vehicleWatchlist.validation');
const ctrl = require('../controllers/vehicleWatchlist.controller');

/**
 * /api/vehicle-watchlist — the plates an account wants to be told about.
 *
 * FOUR GATES, and each answers a different question. The browser hides this
 * screen from accounts without ANPR (core/nav/entitlements.js) and that is UX
 * only; these are the boundary.
 *
 *   authenticate          who is asking
 *   withAccount           which ACCOUNT they are asking for -- loads
 *                         parentUserId, so the controller scopes rows to the
 *                         organisation without a second query
 *   requireAiCapability   the plan includes AI at all (Basic VMS -> 403)
 *   requireFeature('anpr')  this account bought number plates
 *
 * ...and then, on the three routes that CHANGE the list, a fifth:
 *
 *   requireCapability(USE_AI)  THIS operator may change who gets intercepted
 *
 * The read/write split is the point. Reading the list is something a guard on
 * the floor does -- the plate they just saw is on the list, and they want to
 * know what for -- so an Operator or Viewer may read it. Adding a plate decides
 * that a vehicle gets stopped, and removing one decides that it stops getting
 * stopped; both are AI configuration, not alert handling, which is why they sit
 * behind use_ai (the same capability that guards changing who the cameras
 * recognise) rather than behind ack_alerts.
 *
 * requireCapability and not authorize('admin'): it re-reads the user, so a
 * custom Role keeps the capabilities it was granted, the legacy 'user' tier
 * behaves as an admin without being spelled 'admin', and a token issued before
 * an account was deactivated stops working at once instead of at its expiry.
 * ai.routes.js makes the same choice for the face watchlist, for the same
 * reasons.
 */
const router = Router();

router.use(authenticate);
router.use(withAccount);
router.use(requireAiCapability);
router.use(requireFeature('anpr'));

const WRITE = requireCapability(CAPABILITIES.USE_AI);

// The query is validated too, not just the body: `watchLevel` is a filter on a
// four-value column, and a filter for a fifth value would return an empty list
// that reads as "no vehicles on that list" rather than as a bad request.
router.get   ('/',    validate({ query: schemas.listQuery }), ctrl.list);
router.post  ('/',    WRITE, validate(schemas.createEntry), ctrl.create);
router.patch ('/:id', WRITE, validate(schemas.updateEntry), ctrl.update);
router.delete('/:id', WRITE, ctrl.remove);

module.exports = router;
