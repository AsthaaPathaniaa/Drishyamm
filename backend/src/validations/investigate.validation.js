const Joi = require('joi');

/**
 * Schemas for NEW investigation routes only. The existing /api/investigate
 * routes are deliberately absent: a schema stricter than what the frontend
 * already sends would turn a working request into a 400 (CLAUDE.md).
 */

const jobId = Joi.string().guid({ version: ['uuidv4'] }).required();

/**
 * POST /api/investigate/backfill — index a camera's past recordings (I-1).
 * The range limit (24 h by default) and "must start in the past" are the AI
 * service's to enforce, since it owns the setting; here only the shape.
 */
const startBackfill = {
  body: Joi.object({
    monitorId: Joi.string().trim().max(128).required(),
    from: Joi.date().iso().required(),
    to: Joi.date().iso().greater(Joi.ref('from')).required(),
  }),
};

/** GET /api/investigate/backfill?monitorId= — this camera's recent jobs (all cameras when omitted). */
const listBackfill = {
  query: Joi.object({
    monitorId: Joi.string().trim().max(128),
  }),
};

/** GET / DELETE /api/investigate/backfill/:jobId */
const backfillJob = {
  params: Joi.object({ jobId }),
};

module.exports = { startBackfill, listBackfill, backfillJob };
