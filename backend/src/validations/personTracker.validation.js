const Joi = require('joi');

/**
 * Schemas for the person-tracker proxy.
 *
 * Only the NEW route is here. /search is deliberately absent: it is an existing
 * route, and a schema stricter than what the frontend already sends turns a
 * working request into a 400. Its new grouping fields are bounded by the AI
 * service instead, where `gap_sec` is ge=1 le=86400 and `page_size` le=1000.
 */

/**
 * POST /api/person-tracker/query — exchange a face photo for a reusable ticket.
 *
 * The route carries a multipart file and no text fields, so this states that:
 * an empty body. With the shared middleware's stripUnknown, a caller's stray
 * fields are dropped here rather than forwarded upstream, which is the point —
 * nothing should be able to smuggle a field that a later version of the
 * upstream route might start reading.
 *
 * The photo itself is not validated here and cannot be: multer has already
 * moved it to req.file, and the controller rejects a request without one. Size
 * and type are the upload middleware's job.
 */
const createQuery = Joi.object({});

module.exports = { createQuery };
