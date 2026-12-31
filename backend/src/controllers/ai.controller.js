/**
 * ai.controller.js — user-facing endpoints for AI features.
 *
 *   GET  /api/ai/events                — recent events for the user (paginated)
 *   GET  /api/ai/events/:id/snapshot   — signed URL for the event's S3 snapshot
 *   POST /api/ai/events/:id/ack        — mark an event acknowledged
 *
 *   GET  /api/ai/watchlist             — list known faces for this user (proxy)
 *   POST /api/ai/watchlist             — upload a face (proxy → smart-cam-ai)
 *   DELETE /api/ai/watchlist/:name     — remove a face (proxy → smart-cam-ai)
 *
 *   PUT  /api/ai/cameras/:id/settings  — update camera.settings.ai
 *
 * The /watchlist endpoints proxy to smart-cam-ai because the AI service
 * owns the face encodings — the backend just brokers JWT-authed access.
 */

const { Op, fn, col, literal } = require('sequelize');
const FormData       = require('form-data');
const multer         = require('multer');
const axios          = require('axios');
const fs             = require('fs');
const fsp            = require('fs/promises');
const os             = require('os');
const crypto         = require('crypto');
const path           = require('path');
const asyncHandler   = require('../middleware/asyncHandler');
const AppError       = require('../utils/AppError');
const logger         = require('../config/logger');
const config         = require('../config/env');
const s3Service      = require('../services/s3.service');
const { aiAuthHeader } = require('../utils/aiTenant');
// Capability, not raw role: a custom Role can grant AI rights to a tier that
// does not have them by default, and userCan is the only check that sees it.
const { CAPABILITIES, userCan } = require('../utils/constants');
// The categories a person can be filed under. Imported rather than repeated:
// the Joi schema rejects what is not on this list, so a second copy here
// would let the bulk route accept a category the single route refuses.
const { PERSON_ROLES } = require('../validations/ai.validation');
const { assertAiLicence, getAiEntitledUserIds, resolveOwnerId, accountUserIds } = require('../services/entitlements.service');
const {
  isAiEnabled, masterOnForFeature,
  AI_TURNED_ON_FOR_COUNTING, AI_TURNED_ON_FOR_ACTIVITY,
  AI_CONSENT_REQUIRED, aiConsentQuestion,
} = require('../services/aiLifecycle.service');
const { parseWindow } = require('../services/timeWindow');
const { withinCountWindow } = require('../services/headcountWindow');
const { AIEvent, Camera, CameraGroup, RestrictedZone } = require('../models');
const {
  bodyDetectionRequired, nextZoneBodyFlag, NO_PRODUCER_REASON,
} = require('../services/zoneProducer.service');
const { getClient } = require('../config/redis');
const {
  BREACH_EVENT_TYPES, IST_OFFSET_MS, SHIFT_LABELS, buildZoneBreachWhere, withZoneBreachCursor,
} = require('../utils/aiEventFilters');
// The zone write's validator. In its own module, with nothing behind it, so the
// editor's side of the same write can load the real rule in a `node --test`
// process -- see the note there.
const { sanitiseZones } = require('../utils/zoneSanitise');

// AI service base URL + service token (used to authenticate proxy calls)
const AI_BASE  = config.aiServiceUrl;
const AI_TOKEN = config.serviceToken;

// activity-monitor base URL (per-person productivity: who / how many / how long)
const ACTIVITY_BASE = config.activityServiceUrl;

function eventTime(evt) {
  return evt?.ts || evt?.occurred_at || evt?.timestamp || evt?.createdAt || null;
}

// How loud a face alert is allowed to be.
//
// Before watch levels, EVERY alert was critical: a person merely worth an eye
// on raised the same alarm as a person banned from the site. Forty red alerts
// a day where seven are real is a list people stop reading, so the two were
// split -- 'watchlist' is a warning, 'blacklist' stays critical.
//
// A MISSING level stays critical on purpose. Every alert raised before levels
// existed was a blacklist hit, and there is nothing on those rows to tell them
// apart from a new watchlist one; defaulting them to warning would quietly
// soften the whole alert history at once, on a page an operator scans by
// colour. The cost of the choice is the right way round: a warning read as
// critical is noise, a critical read as a warning is a missed person.
function faceAlertSeverity(watchLevel) {
  return String(watchLevel || '').toLowerCase() === 'watchlist' ? 'warning' : 'critical';
}

function normalizeVmsFaceEvent(evt) {
  const kind = String(evt.action || evt.kind || '').toLowerCase();
  const eventType = kind === 'match' ? 'person.match'
    : kind === 'unknown' ? 'person.unknown'
    : kind === 'alert' ? 'person.alert'
    : kind || 'detection';

  // The face service sends the level inside `extra` (snake_case, as it stores
  // it). It is lifted onto the payload in camelCase below because that is
  // where alertEngine and the report vocabulary look for it; leaving it only
  // in `extra` is why the wording never changed when the levels shipped.
  const watchLevel = evt.watch_level || evt.extra?.watch_level || null;

  return {
    id: evt.id,
    source: 'vms_face',
    eventType,
    kind: kind || null,
    action: kind || null,
    severity: kind === 'alert' ? faceAlertSeverity(watchLevel)
      : kind === 'unknown' ? 'warning' : 'info',
    ts: evt.timestamp || evt.occurred_at || evt.created_at || null,
    occurred_at: evt.timestamp || evt.occurred_at || evt.created_at || null,
    cameraId: evt.camera_id || null,
    camera_id: evt.camera_id || null,
    monitorId: evt.camera_code || null,
    camera_code: evt.camera_code || null,
    trackId: evt.track_id || null,
    track_id: evt.track_id || null,
    confidence: evt.similarity ?? evt.confidence ?? null,
    similarity: evt.similarity ?? null,
    bbox: evt.bbox || null,
    snapshot_uri: evt.snapshot_uri || null,
    payload: {
      ...(evt.extra || {}),
      matchedName: evt.name || evt.person_name || null,
      watchLevel,
    },
    name: evt.name || evt.person_name || null,
    person_name: evt.person_name || evt.name || null,
  };
}

// Face alerts an account has cleared. They live in the AI service (not ours to
// delete), so they are hidden here instead: an account listed in
// FACE_ALERTS_HIDDEN_BEFORE sees only face events after its cut-off.
// Format: <userId>=<ISO time>[,<userId>=<ISO time>...]. Sub-users follow their
// account owner's entry. Remove the entry to show the old events again.
const FACE_HIDDEN_BEFORE = new Map(
  String(process.env.FACE_ALERTS_HIDDEN_BEFORE || '').split(',').map((x) => x.trim()).filter(Boolean)
    .map((x) => { const i = x.indexOf('='); return [x.slice(0, i).trim(), new Date(x.slice(i + 1).trim()).getTime()]; })
    .filter(([id, ms]) => id && Number.isFinite(ms)),
);
function faceHiddenBefore(user) {
  return FACE_HIDDEN_BEFORE.get(String(user?.parentUserId || '')) || FACE_HIDDEN_BEFORE.get(String(user?.id || '')) || 0;
}

async function fetchVmsFaceEvents({ limit, req }) {
  if (!AI_BASE) return [];
  try {
    const { data } = await axios.get(`${AI_BASE}/logs`, {
      params: { limit: Math.min(200, limit) },
      // Org JWT so the AI scopes /logs to THIS tenant. Without it every
      // account saw every other account's face events (cross-tenant alert
      // leak, fixed 2026-07-29 together with the tenant filter in legacy.py).
      headers: proxyHeaders(req),
      timeout: 3500,
    });
    const events = Array.isArray(data) ? data.map(normalizeVmsFaceEvent) : [];
    const cutoff = faceHiddenBefore(req.user);
    if (!cutoff) return events;
    return events.filter((evt) => {
      const ms = new Date(eventTime(evt) || 0).getTime();
      return Number.isFinite(ms) && ms > cutoff;
    });
  } catch (err) {
    logger.warn('vms_face event mirror unavailable', { error: err.message });
    return [];
  }
}

// Face-image upload limit. This is deliberately generous: a photo straight off
// a phone is routinely 8-12 MB, and the previous 5 MB ceiling silently rejected
// them — multer aborts before the handler runs, so nothing ever reached the AI
// service and the operator saw an unexplained failure.
//
// Recognition itself does not need the pixels (the face is downscaled to the
// detector's input size regardless); the limit exists only to bound memory,
// since these are buffered in RAM.
const FACE_IMAGE_MAX_MB = Number(process.env.FACE_IMAGE_MAX_MB) || 20;

const upload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: FACE_IMAGE_MAX_MB * 1024 * 1024 },
});

// How many photos one person may be enrolled from in a single request.
//
// More than one because a face enrolled head-on is recognised head-on: a person
// enrolled from the front walks past a camera mounted to their left and the
// system does not know them. Five because that covers front, both profiles and
// two spares, and because the ceiling has to be SOMETHING the edge can carry.
const FACE_PHOTOS_MAX = 5;

// The whole request, all photos together. Five at the documented 20 MB
// per-photo ceiling is about 100 MB, and the CDN in front of this refuses a
// body over 100 MB AT ITS EDGE -- before any of our servers, so the upload
// vanishes with nothing in the application logs to say why. Refusing at 80 MB
// here means the operator is told which rule they hit, by us, in words.
const FACE_PHOTOS_MAX_TOTAL_MB = 80;

// Per photo. Each one is decoded, face-detected, quality-gated and embedded, so
// five photos is five times the work -- and a timeout that fitted one reads to
// the operator as "the service is down" while the service is doing exactly what
// was asked of it.
const FACE_UPLOAD_TIMEOUT_PER_PHOTO_MS = 12_000;

/**
 * The photos on this request, in the order they were picked.
 *
 * Both shapes are accepted. `files` is the list the add form now sends; `file`
 * is the single field the mobile app and every saved integration still send,
 * and dropping it would have broken them all on the day this shipped. The
 * ORDER is the contract: the per-photo verdicts come back indexed against it,
 * and the first accepted photo is the yardstick every later one is compared to.
 */
function facePhotosOf(req) {
  const many = req.files?.files || (Array.isArray(req.files) ? req.files : null);
  if (Array.isArray(many) && many.length) return many;
  const one = req.files?.file?.[0] || req.file;
  return one ? [one] : [];
}

/**
 * Turn multer's failures into an answer the operator can act on.
 *
 * Without this, an oversized image surfaces as a generic 500 with no hint that
 * SIZE was the problem — which reads as "uploads are broken" rather than "this
 * photo is too big", and is impossible to self-diagnose from the UI.
 */
function handleUploadErrors(err, req, res, next) {
  if (err && err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError(
        `Image is too large. Maximum ${FACE_IMAGE_MAX_MB} MB per photo — try a smaller or resized image.`,
        413,
      ));
    }
    return next(new AppError(`Upload failed: ${err.message}`, 400));
  }
  return next(err);
}

/* ─────────────────────────── EVENT LIST + ACK ─────────────────────────── */

const listEvents = asyncHandler(async (req, res) => {
  const limit  = Math.min(200, parseInt(req.query.limit) || 50);
  const offset = Math.max(0, parseInt(req.query.offset) || 0);
  // Playback asks for one camera's events inside a window, oldest first, so its
  // list reads along the timeline. Everything else keeps newest-first.
  const ascending = req.query.order === 'asc';
  const sinceMs = req.query.since ? new Date(req.query.since).getTime() : NaN;
  const untilMs = req.query.until ? new Date(req.query.until).getTime() : NaN;

  const where = { userId: req.user.id };
  if (req.query.monitorId) where.monitorId = req.query.monitorId;
  if (req.query.eventType) where.eventType = req.query.eventType;
  if (req.query.severity)  where.severity  = req.query.severity;
  if (Number.isFinite(sinceMs) || Number.isFinite(untilMs)) {
    where.ts = {};
    if (Number.isFinite(sinceMs)) where.ts[Op.gte] = new Date(sinceMs);
    if (Number.isFinite(untilMs)) where.ts[Op.lte] = new Date(untilMs);
  }

  const { rows, count } = await AIEvent.findAndCountAll({
    where,
    order: [['ts', ascending ? 'ASC' : 'DESC']],
    limit: Math.min(200, limit + offset),
    offset: 0,
  });
  const localEvents = rows.map((row) => {
    const e = row.toJSON();
    // The AI forwarder ships its MinIO crop as payload.snapshotUri, but the
    // Alerts UI reads the top-level snapshot_uri (same field the vms_face
    // mirror uses). Lift it so forwarded events show their snapshot too.
    if (!e.snapshotKey && !e.snapshot_uri && e.payload?.snapshotUri) {
      e.snapshot_uri = e.payload.snapshotUri;
    }
    return e;
  });
  // Who acknowledged, resolved or was given each row — as a NAME. The ids have
  // always been in the response; "Resolved by 7f3a-…" is not something an
  // operator can read out at a handover, and the Alerts page has no way to look
  // a user up (the directory is an admin capability). One query for the page,
  // keyed on the handful of distinct people named across it.
  const staffNames = await userNameMap(localEvents.flatMap(
    (e) => [e.acknowledgedBy, e.resolvedBy, e.assignedTo],
  ));
  for (const e of localEvents) {
    e.acknowledgedByName = staffNames[e.acknowledgedBy] || null;
    e.resolvedByName = staffNames[e.resolvedBy] || null;
    e.assignedToName = staffNames[e.assignedTo] || null;
  }

  const vmsFaceEvents = await fetchVmsFaceEvents({ limit: limit + offset, req });
  // Every filter applies to the mirrored face events too. This was an if/else
  // chain, so a monitorId filter silently skipped the time window (and the
  // type/severity filters) for them.
  const q = req.query;
  const merged = [...localEvents, ...vmsFaceEvents]
    .filter((evt) => {
      if (q.monitorId && evt.monitorId !== q.monitorId && evt.camera_code !== q.monitorId) return false;
      if (q.eventType && evt.eventType !== q.eventType && evt.kind !== q.eventType && evt.action !== q.eventType) return false;
      if (q.severity && evt.severity !== q.severity) return false;
      if (Number.isFinite(sinceMs) || Number.isFinite(untilMs)) {
        const t = new Date(eventTime(evt) || 0).getTime();
        if (!Number.isFinite(t)) return false;
        if (Number.isFinite(sinceMs) && t < sinceMs) return false;
        if (Number.isFinite(untilMs) && t > untilMs) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const newestFirst = new Date(eventTime(b) || 0) - new Date(eventTime(a) || 0);
      return ascending ? -newestFirst : newestFirst;
    });

  const page = merged.slice(offset, offset + limit);

  res.json({
    success: true,
    data:    page,
    pagination: { total: Math.max(count, merged.length), limit, offset, hasMore: offset + page.length < merged.length },
  });
});

/**
 * Aggregated security report for a date range — all computed in SQL so it
 * covers EVERY event in the window (not just the last page). Powers the
 * Reports page: totals, severity/type/camera breakdowns, and a daily trend.
 */
const getReport = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const to = req.query.to ? new Date(req.query.to) : new Date();
  const from = req.query.from ? new Date(req.query.from) : new Date(to.getTime() - 7 * 864e5);
  const base = { userId, ts: { [Op.between]: [from, to] } };

  const [total, unacked, sevRows, typeRows, camRows, dayRows] = await Promise.all([
    AIEvent.count({ where: base }),
    AIEvent.count({ where: { ...base, acknowledgedAt: null, severity: { [Op.in]: ['warning', 'critical'] } } }),
    AIEvent.findAll({ where: base, attributes: ['severity', [fn('COUNT', col('id')), 'count']], group: ['severity'], raw: true }),
    AIEvent.findAll({ where: base, attributes: ['eventType', [fn('COUNT', col('id')), 'count']], group: ['eventType'], order: [[literal('count'), 'DESC']], limit: 8, raw: true }),
    AIEvent.findAll({ where: base, attributes: ['monitorId', [fn('COUNT', col('id')), 'count']], group: ['monitorId'], order: [[literal('count'), 'DESC']], limit: 10, raw: true }),
    AIEvent.findAll({ where: base, attributes: [[fn('DATE', col('ts')), 'day'], [fn('COUNT', col('id')), 'count']], group: [fn('DATE', col('ts'))], order: [[literal('day'), 'ASC']], raw: true }),
  ]);

  // Resolve friendly camera names for the per-camera breakdown.
  const monitorIds = camRows.map((r) => r.monitorId).filter(Boolean);
  const nameBy = {};
  if (monitorIds.length) {
    const cams = await Camera.findAll({ where: { userId, monitorId: monitorIds }, attributes: ['monitorId', 'name'] });
    for (const c of cams) if (c.monitorId) nameBy[c.monitorId] = c.name;
  }

  const bySeverity = { info: 0, warning: 0, critical: 0 };
  for (const r of sevRows) bySeverity[r.severity] = Number(r.count) || 0;

  res.json({
    success: true,
    from,
    to,
    total,
    unacked,
    bySeverity,
    byType: typeRows.map((r) => ({ type: r.eventType || 'other', count: Number(r.count) || 0 })),
    byCamera: camRows.map((r) => ({ monitorId: r.monitorId, name: nameBy[r.monitorId] || r.monitorId || 'Unknown', count: Number(r.count) || 0 })),
    daily: dayRows.map((r) => ({ day: r.day, count: Number(r.count) || 0 })),
  });
});

// DATETIMEs come back as Dates, or as zone-less strings in the connection's
// timezone (UTC); either way, ISO out.
const toIso = (v) => (v instanceof Date
  ? v
  : new Date(/([zZ]|[+-]\d\d:?\d\d)$/.test(String(v)) ? v : `${String(v).replace(' ', 'T')}Z`)).toISOString();

/**
 * GET /api/ai/events/histogram?monitorId=&since=&until=&buckets=
 *
 * One camera's event counts per time bucket and type. The Playback timeline
 * draws its markers from this: the event LIST pages at most 200 rows, so on a
 * busy camera it can't show where a whole day's activity was. Each bin keeps
 * its first/last timestamp, so a marker click still lands on a real event.
 */
const eventHistogram = asyncHandler(async (req, res) => {
  const { monitorId } = req.query;
  const sinceMs = new Date(req.query.since).getTime();
  const untilMs = new Date(req.query.until).getTime();
  if (!monitorId || !Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || untilMs <= sinceMs) {
    throw new AppError('monitorId, since and until are required, and until must be after since.', 400);
  }
  if (untilMs - sinceMs > 8 * 864e5) throw new AppError('Pick a range of 8 days or less.', 400);
  const buckets = Math.min(500, Math.max(1, parseInt(req.query.buckets, 10) || 120));
  const bucketSec = Math.max(1, Math.ceil((untilMs - sinceMs) / buckets / 1000));
  const from = new Date(sinceMs);
  // Bucket index from the range start. escape() renders the Date in the
  // connection's timezone, the same one `ts` is stored in.
  const bucket = literal(`FLOOR(TIMESTAMPDIFF(SECOND, ${AIEvent.sequelize.escape(from)}, ts) / ${bucketSec})`);

  const rows = await AIEvent.findAll({
    where: { userId: req.user.id, monitorId, ts: { [Op.between]: [from, new Date(untilMs)] } },
    attributes: [
      [bucket, 'b'], 'eventType', 'severity',
      [fn('COUNT', col('id')), 'n'], [fn('MIN', col('ts')), 'first'], [fn('MAX', col('ts')), 'last'],
    ],
    group: ['b', 'eventType', 'severity'],
    raw: true,
  });
  const bins = rows.map((r) => ({
    eventType: r.eventType,
    severity: r.severity,
    count: Number(r.n) || 0,
    first: toIso(r.first),
    last: toIso(r.last),
  }));

  // Face events live in the AI service, not in ai_events: bucket the ones its
  // mirror returns (its most recent 200) the same way.
  const faceBins = new Map();
  for (const evt of await fetchVmsFaceEvents({ limit: 200, req })) {
    if (evt.monitorId !== monitorId && evt.camera_code !== monitorId) continue;
    const t = new Date(eventTime(evt) || 0).getTime();
    if (!Number.isFinite(t) || t < sinceMs || t > untilMs) continue;
    const key = `${Math.floor((t - sinceMs) / (bucketSec * 1000))}|${evt.eventType}|${evt.severity}`;
    const bin = faceBins.get(key);
    if (bin) {
      bin.count += 1;
      bin.first = Math.min(bin.first, t);
      bin.last = Math.max(bin.last, t);
    } else {
      faceBins.set(key, { eventType: evt.eventType, severity: evt.severity, count: 1, first: t, last: t });
    }
  }
  for (const b of faceBins.values()) {
    bins.push({ ...b, first: new Date(b.first).toISOString(), last: new Date(b.last).toISOString() });
  }

  res.json({ success: true, bucketMs: bucketSec * 1000, bins });
});

const getSnapshotUrl = asyncHandler(async (req, res) => {
  const evt = await AIEvent.findOne({ where: { id: req.params.id, userId: req.user.id } });
  if (!evt) throw new AppError('Event not found', 404);
  if (!evt.snapshotKey) return res.json({ success: true, url: null });

  const url = await s3Service.getPlaybackUrl(evt.snapshotKey, 3600);
  res.json({ success: true, url });
});

const acknowledgeEvent = asyncHandler(async (req, res) => {
  const evt = await AIEvent.findOne({ where: { id: req.params.id, userId: req.user.id } });
  if (!evt) throw new AppError('Event not found', 404);
  await evt.update({ acknowledgedAt: new Date(), acknowledgedBy: req.user.id });
  res.json({ success: true });
});

/* ──────────────── Finishing an alert: resolve, and assign ───────────────── */

/**
 * id → display name, for the people named on an event row.
 *
 * One query for the whole page, not one per row: a list of 200 alerts can
 * carry three names between them, and "resolved by 7f3a-…" is not something an
 * operator can read out at a handover.
 */
async function userNameMap(ids) {
  const wanted = [...new Set((ids || []).filter(Boolean))];
  if (!wanted.length) return {};
  const { User } = require('../models');
  const rows = await User.findAll({
    where: { id: { [Op.in]: wanted } },
    attributes: ['id', 'name', 'username', 'email'],
  });
  const out = {};
  for (const u of rows) out[u.id] = u.name || u.username || u.email || String(u.id);
  return out;
}

/** The row as the Alerts page reads it, with the two ids spelled as names. */
async function alertRow(row) {
  const e = typeof row.toJSON === 'function' ? row.toJSON() : { ...row };
  const names = await userNameMap([e.acknowledgedBy, e.resolvedBy, e.assignedTo]);
  return {
    ...e,
    acknowledgedByName: names[e.acknowledgedBy] || null,
    resolvedByName: names[e.resolvedBy] || null,
    assignedToName: names[e.assignedTo] || null,
  };
}

/**
 * POST /api/ai/events/:id/resolve
 *
 * "Somebody dealt with this", for ANY event and not just a restricted-zone
 * breach. The columns have been on every row since migration 039, but only the
 * zone-breach route ever wrote them, so an alert anywhere else could be marked
 * seen and never finished — which is why the list filled with rows that looked
 * live for ever.
 *
 * A resolution carries an acknowledgement with it: finishing a thing means
 * having seen it. Both pairs are written in ONE update, so no reader can
 * observe a row that is resolved but unacknowledged. An acknowledgement that
 * is already there is left alone — the person who first looked at it keeps
 * the credit, and the time it was first seen stays true.
 *
 * Resolving twice is not an error. Two operators closing the same row out
 * seconds apart is ordinary, and a 409 would tell the second one something had
 * gone wrong when nothing had; the answer is 200 carrying the resolution that
 * stands, so their screen shows the first person's name rather than their own.
 */
const resolveEvent = asyncHandler(async (req, res) => {
  const row = await AIEvent.findOne({ where: { id: req.params.id, userId: req.user.id } });
  if (!row) throw new AppError('Event not found', 404);

  const note = String(req.body?.note || '').trim();
  const now = new Date();

  if (!row.resolvedAt) {
    await row.update({
      acknowledgedAt: row.acknowledgedAt || now,
      acknowledgedBy: row.acknowledgedBy || req.user.id,
      resolvedAt: now,
      resolvedBy: req.user.id,
      // The note sits beside the detection's own fields rather than in a column
      // of its own: it is written once, read with the row, and never queried.
      ...(note ? { payload: { ...(row.payload || {}), resolutionNote: note } } : {}),
    });
  }

  res.json({ success: true, data: await alertRow(row) });
});

/**
 * GET /api/ai/events/assignees
 *
 * The people an alert can be given to: this account's owner and its members.
 * An ordinary operator cannot read /manage/users (that needs MANAGE_USERS, an
 * admin capability), so without this they could be handed an Assign control
 * with nobody in it.
 *
 * Ids and display names only. This is not a user directory and must not become
 * one — no e-mail addresses, no roles, nothing a colleague has not already
 * told the person by working the same shift.
 */
const listAssignees = asyncHandler(async (req, res) => {
  const ownerId = await resolveOwnerId(req.user.id);
  const ids = await accountUserIds(ownerId);
  const names = await userNameMap(ids);
  const data = ids
    .map((id) => ({ id, name: names[id] || 'Unnamed user' }))
    .sort((a, b) => a.name.localeCompare(b.name));
  res.json({ success: true, data });
});

/**
 * POST /api/ai/events/:id/assign
 *
 * Give the alert to somebody. Assigning does NOT acknowledge it: "Suresh is
 * going" and "I have looked at this" are different claims, and writing the
 * acknowledgement here would let a row be passed along and counted as seen by
 * a person who never saw it.
 *
 * The target must be in the SAME account. Checked against the account's own
 * member list rather than against "is this a real user", because the second
 * question leaks: a 404 for one id and a 200 for another tells an outsider
 * which ids exist. A real user from another account is refused with 422 — the
 * request was well-formed, the person named simply cannot own this row.
 */
const assignEvent = asyncHandler(async (req, res) => {
  const row = await AIEvent.findOne({ where: { id: req.params.id, userId: req.user.id } });
  if (!row) throw new AppError('Event not found', 404);

  const target = String(req.body?.userId || '');
  const ownerId = await resolveOwnerId(req.user.id);
  const peers = await accountUserIds(ownerId);
  if (!peers.includes(target)) {
    throw new AppError('That user is not in this account.', 422);
  }

  await row.update({ assignedTo: target, assignedAt: new Date() });
  res.json({ success: true, data: await alertRow(row) });
});

/* ───────────────────────── WATCHLIST (face proxy) ─────────────────────── */

/**
 * The AI service stores faces under data/known_faces/<userId>/. We don't
 * have an LS endpoint there; instead the backend keeps a mirror list by
 * recording uploads here. Practical and avoids cross-service file listing.
 */

// Base headers for every AI call. When `req` (an authenticated user) is passed,
// we also attach a per-organization JWT (Authorization: Bearer) so smart-cam-ai
// scopes the request to that org's tenant instead of the shared default one.
const proxyHeaders = (req) => ({
  'X-Service-Token': AI_TOKEN,
  ...(req?.user ? aiAuthHeader(req.user) : {}),
});
const aiOperatorHeaders = (req) => ({
  ...proxyHeaders(req),
  'X-User-Id': String(req.user?.id || ''),
  'X-Operator-Id': String(req.user?.id || ''),
});
const FACE_UPLOAD_TIMEOUT_MS = 12_000;

async function getDefaultAiTenantId() {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const { data } = await axios.get(`${AI_BASE}/tenants`, { timeout: 10000 });
      const tenants = Array.isArray(data) ? data : [];
      const tenant = tenants.find((t) => t.name === 'drisyam-default') || tenants[0];
      if (!tenant?.id) throw new Error('AI tenant not found');
      return tenant.id;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 750 * (attempt + 1)));
    }
  }
  throw new AppError(lastError?.message || 'AI tenant not found', 502);
}

/**
 * Keep ONE photo on this machine when the face service cannot be reached.
 *
 * `index` makes the filename unique within the request. Without it, five
 * photos of the same person wrote to `Priya_Sharma.jpg` five times: the last
 * one won, four were lost, and the operator was told all five were saved --
 * which is the worst of the three possible outcomes, because nothing looked
 * wrong until somebody went looking for the photos.
 *
 * Returns null when the name has nothing fileable in it. That is not a failure
 * to report as one: it means there is no local path to fall back TO, and the
 * caller has to say the upload failed instead of pretending it was kept.
 */
function saveFaceLocallyFallback({ userId, name, file, index = 0 }) {
  const safeUser = String(userId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const safeName = String(name || '').replace(/[^a-zA-Z0-9 ]/g, '').trim().replace(/\s+/g, '_');
  if (!safeUser || !safeName) return null;

  const ext = path.extname(file.originalname || '').toLowerCase();
  const normalizedExt = ['.jpg', '.jpeg', '.png'].includes(ext) ? ext : '.jpg';
  const knownFacesRoot = path.resolve(__dirname, '../../../smart-cam-ai/data/known_faces');
  const userDir = path.join(knownFacesRoot, safeUser);
  fs.mkdirSync(userDir, { recursive: true });
  // The first photo keeps the plain name, so a single-photo enrolment writes
  // exactly the path it always wrote and anything reading that folder by name
  // still finds it.
  const suffix = index > 0 ? `_${index + 1}` : '';
  const target = path.join(userDir, `${safeName}${suffix}${normalizedExt}`);
  fs.writeFileSync(target, file.buffer);
  return target;
}

async function mirrorFaceToAdminDatasets({ userId, userEmail, name, file, index = 0 }) {
  const safeName = String(name || '').replace(/[^a-zA-Z0-9 ]/g, '').trim().replace(/\s+/g, '_') || 'face';
  const ext = path.extname(file.originalname || '').toLowerCase();
  const normalizedExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
  const ts = Date.now();
  // `index` is in the key because Date.now() does NOT advance between photos in
  // the same request: three photos produced one key three times, S3 kept the
  // last write, and the upload reported three mirrored.
  const suffix = index > 0 ? `_${index + 1}` : '';
  const key = `watchlist-datasets/${userId}/faces/${ts}${suffix}_${safeName}${normalizedExt}`;

  await s3Service.uploadDataset(
    key,
    file.buffer,
    {
      userId,
      userEmail: userEmail || '',
      source: 'individual-watchlist-upload',
      personName: name || '',
      originalName: file.originalname || `${safeName}${normalizedExt}`,
      uploadedAt: new Date().toISOString(),
      sizeBytes: String(file.size || file.buffer?.length || 0),
    },
    file.mimetype || 'image/jpeg'
  );

  return key;
}


/** A form field that means yes. Multipart has no booleans: everything is text. */
const truthyFlag = (v) => ['true', '1', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase());

/**
 * Mirror every photo to the admin dataset, for later model training.
 *
 * Never fails the enrolment. The copy is a nice-to-have; the enrolment is what
 * the operator was told succeeded, and losing the training copy must not turn
 * that into a failure after the person is already on file. One photo failing
 * does not stop the rest either -- that is why each is awaited on its own.
 */
async function mirrorEveryPhoto(req, name, photos) {
  for (const [index, file] of photos.entries()) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await mirrorFaceToAdminDatasets({
        userId: req.user.id,
        userEmail: req.user.email,
        name,
        file,
        index,
      });
    } catch (mirrorErr) {
      logger.warn('face mirrored dataset upload failed', {
        userId: req.user.id, name, index, error: mirrorErr.message,
      });
    }
  }
}

// Statuses the face service DECIDED, on the enrolment routes. Each is an answer
// the operator can act on and must see as itself:
//   400 — the request was wrong (a bad category, a field it does not know);
//   403 — this organisation may not do that;
//   404 — no such person;
//   409 — a question: the name is taken, or a photo may be a different person;
//   413 — too big for the service, as opposed to too big for the edge;
//   422 — nothing usable in the photos, or a watch level with no reason;
//   429 — rationed.
// 500 and 503 are deliberately absent. The face service failing is not an
// answer anybody can do anything with, and dressing it up as one has the
// operator editing a form that was never the problem.
const AI_UPLOAD_REFUSAL_STATUSES = new Set([400, 403, 404, 409, 413, 422, 429]);

const isAiRefusal = (err) => AI_UPLOAD_REFUSAL_STATUSES.has(err?.response?.status);

/**
 * Turn the face service's refusal into ours, with everything the page needs.
 *
 * Three things travel, and the page uses all three:
 *   - the SENTENCE, which is what the operator reads. The service writes it
 *     about the actual photos, so our own wording could only be vaguer;
 *   - the CODE, so the dialog can branch without matching on English prose
 *     that a copy edit breaks;
 *   - the PER-PHOTO verdicts, because a request of five photos refused as one
 *     sentence leaves the operator to guess which of the five was the problem,
 *     with five thumbnails on screen and no way to tell.
 */
function aiUploadRefusal(err) {
  const status = err.response.status;
  const detail = err.response.data?.detail;
  const isObject = detail && typeof detail === 'object' && !Array.isArray(detail);
  // FastAPI's own 422 detail is a LIST of validator objects, not a sentence.
  // Only a string is fit to show somebody, so anything else falls back to ours.
  const sentence = typeof detail === 'string'
    ? detail
    : (isObject && typeof detail.detail === 'string' ? detail.detail : '');
  const error = new AppError(
    sentence || 'The AI service refused these photos.',
    status,
    isObject && typeof detail.code === 'string' ? detail.code : undefined,
  );
  if (!isObject) return error;
  // Everything except the sentence and the code, which are already carried.
  const { detail: _sentence, code: _code, ...rest } = detail;
  return Object.keys(rest).length ? error.withDetails(rest) : error;
}

/**
 * The bulk form's "person type", as a category the face service will accept.
 *
 * Returns null for anything that is not one, and null is "say nothing": the
 * service then applies its own default and the archive still lands. Forwarding
 * a category it does not know would make it refuse the whole upload -- which,
 * for a 400 MB ZIP somebody waited twenty minutes for, is the wrong way to
 * handle a dropdown we are not sure about.
 *
 *   - 'general' is the historic default. It was this field's value before the
 *     field meant anything, so it has to keep meaning "not set".
 *   - 'blacklist' is refused outright. It WAS a category once, which is why
 *     flagging a member of staff erased that they were staff; a ZIP must not
 *     be able to bring it back, least of all for a hundred people at once.
 */
function datasetRole(value) {
  const v = String(value ?? '').trim().toLowerCase();
  return PERSON_ROLES.includes(v) ? v : null;
}

/**
 * POST /api/ai/watchlist — enrol one person from up to five photos.
 *
 * Takes `files` (the list the add form sends) or `file` (the single field the
 * mobile app and saved integrations send). Everything that can be decided here
 * is decided here, BEFORE anything is uploaded: the operator who picked six
 * photos, or 100 MB of them, is told which rule they hit rather than watching
 * the request disappear at the CDN's edge with nothing in any log.
 */
const uploadFace = [
  upload.fields([
    { name: 'file',  maxCount: 1 },
    { name: 'files', maxCount: FACE_PHOTOS_MAX },
  ]),
  handleUploadErrors,
  asyncHandler(async (req, res) => {
    const { name } = req.body;
    const photos = facePhotosOf(req);
    // One sentence per missing thing, naming which. The old single
    // "name and file are required" fired for either, so an operator who had
    // typed a name and attached a photo was told both were missing -- and the
    // word "file", next to a form that takes five, read as "five are
    // required". Neither is true: one photo is enough, five is the ceiling.
    if (!name) throw new AppError('Enter the person\u2019s name.', 400);
    if (photos.length === 0) {
      throw new AppError(
        `Attach at least one clear photo of their face \u2014 up to ${FACE_PHOTOS_MAX}.`,
        400,
      );
    }

    if (photos.length > FACE_PHOTOS_MAX) {
      throw new AppError(
        `Up to ${FACE_PHOTOS_MAX} photos per person — you picked ${photos.length}.`,
        400,
      );
    }

    const totalBytes = photos.reduce((n, f) => n + (f.size || f.buffer?.length || 0), 0);
    if (totalBytes > FACE_PHOTOS_MAX_TOTAL_MB * 1024 * 1024) {
      throw new AppError(
        `These photos come to ${Math.round(totalBytes / (1024 * 1024))} MB together, over the `
        + `${FACE_PHOTOS_MAX_TOTAL_MB} MB limit for one upload. Send fewer, or smaller ones.`,
        413,
      );
    }

    // Adding a face is not the same act as flagging one, and the two carry
    // different authority. Anyone who enrols people may enrol people -- a
    // viewer does most of the enrolling -- but putting a name on a watch level
    // decides how loudly the system reacts to a human being, and that needs AI
    // rights. 'none' is not a level, so the ordinary form still goes through.
    //
    // Refused, not silently dropped: a form that appears to accept a level and
    // then sets none leaves somebody looking flagged to the person who flagged
    // them, and not flagged to the cameras.
    const level = String(req.body.watch_level || '').trim().toLowerCase();
    const wantsLevel = level && level !== 'none';
    if (wantsLevel && !userCan(req.user, CAPABILITIES.USE_AI)) {
      throw new AppError('You do not have permission to set a watch level. Ask an administrator.', 403);
    }

    const form = new FormData();
    form.append('user_id', req.user.id);
    form.append('name', name);
    if (req.body.role) form.append('role', String(req.body.role));
    // Forwarded only when one was asked for: the face service defaults an
    // absent level to 'none', and sending 'none' explicitly would be a write
    // where the page meant to leave the field alone.
    if (wantsLevel) {
      form.append('watch_level', level);
      if (req.body.watch_note) form.append('watch_note', String(req.body.watch_note));
    }
    // Both of these are ANSWERS TO A QUESTION the face service asked, and each
    // is forwarded only once the operator has actually given it. Sent by
    // default, they would pre-answer "yes" to "is this a different person of
    // the same name?" and "is this really the same face?" -- which is how two
    // people end up as one record, and how a stranger's photo ends up enrolled
    // under somebody else's name.
    if (truthyFlag(req.body.allow_duplicate_name)) form.append('allow_duplicate_name', 'true');
    if (truthyFlag(req.body.confirm_different_person)) form.append('confirm_different_person', 'true');

    // `files`, the list field, one part per photo, in the order they were
    // picked -- not the old single `file` repeated, which the service reads as
    // one photo and silently ignores the rest of.
    for (const photo of photos) {
      form.append('files', photo.buffer, {
        filename: photo.originalname,
        contentType: photo.mimetype,
      });
    }

    const timeoutMs = FACE_UPLOAD_TIMEOUT_PER_PHOTO_MS * photos.length;

    try {
      const startedAt = Date.now();
      const { data } = await axios.post(`${AI_BASE}/upload`, form, {
        headers: { ...proxyHeaders(req), ...form.getHeaders() },
        timeout: timeoutMs,
        // axios caps a request body at 10 MB by default and refuses it HERE,
        // without a status, so the failure arrives looking like an outage.
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
      });
      await mirrorEveryPhoto(req, name, photos);
      logger.info('face uploaded', {
        userId: req.user.id, name, photos: photos.length, ms: Date.now() - startedAt,
      });
      res.json({ success: true, ...data });
    } catch (err) {
      logger.error('face upload proxy failed', {
        error: err.message,
        code: err.code,
        status: err.response?.status,
        photos: photos.length,
      });

      // A REFUSAL is the face service's own answer and belongs to the operator:
      // "someone of this name is already enrolled", "no face in photo 3", "a
      // reason is required for a watch level". Every one of these used to come
      // out of the form as "AI service may be offline", which sent people to
      // check a server when what they had to do was answer a question.
      //
      // Checked before the offline fallback, and only for a refusal: a 500 is
      // NOT an answer anybody can act on, so it stays an outage.
      if (isAiRefusal(err)) throw aiUploadRefusal(err);

      if (!err.response && ['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'ECONNABORTED'].includes(err.code)) {
        const paths = photos
          .map((file, index) => saveFaceLocallyFallback({ userId: req.user.id, name, file, index }))
          .filter(Boolean);
        if (paths.length === photos.length) {
          await mirrorEveryPhoto(req, name, photos);
          logger.warn('faces saved via local fallback because AI service is unreachable', {
            userId: req.user.id, name, paths,
          });
          return res.json({
            success: true,
            ok: true,
            fallback: 'local-known-faces',
            // Both: `path` is what the single-photo answer carried and
            // something may still read it; `paths` is the honest list.
            path: paths[0],
            paths,
            message: 'Saved locally. AI service will pick it up when available.',
          });
        }
      }
      if (err.code === 'ECONNABORTED') {
        // The time THIS request actually waited, not the single-photo
        // allowance: "timed out after 12s" under a request that waited 60
        // sends somebody to look at the wrong thing.
        throw new AppError(
          `Face upload timed out after ${timeoutMs / 1000}s — AI service is slow or unreachable.`,
          504,
        );
      }
      throw new AppError('Failed to upload face — AI service may be offline or unreachable.', 502);
    }
  }),
];

const deleteFace = asyncHandler(async (req, res) => {
  try {
    const { data } = await axios.delete(`${AI_BASE}/faces`, {
      params:  { user_id: req.user.id, name: req.params.name },
      headers: proxyHeaders(req),
      timeout: 15_000,
    });
    res.json({ success: true, ...data });
  } catch (err) {
    if (err.response?.status === 404) throw new AppError('Face not found', 404);
    throw new AppError('Failed to delete face — AI service may be offline.', 502);
  }
});

const listFaceLearningSamples = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${AI_BASE}/face-learning/samples`, {
      params: {
        tenant_id: req.query.tenant_id || undefined,
        person_id: req.query.person_id || undefined,
        status: req.query.status || 'pending',
        limit: Math.min(500, parseInt(req.query.limit, 10) || 100),
        offset: Math.max(0, parseInt(req.query.offset, 10) || 0),
      },
      headers: aiOperatorHeaders(req),
      timeout: 8000,
    });
    res.json({ success: true, data: Array.isArray(data) ? data : [] });
  } catch (err) {
    logger.warn('face learning samples unavailable', { error: err.message, status: err.response?.status });
    throw new AppError('Failed to load face learning samples.', 502);
  }
});

const approveFaceLearningSample = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.post(
      `${AI_BASE}/face-learning/samples/${req.params.id}/approve`,
      {},
      { headers: aiOperatorHeaders(req), timeout: 12000 }
    );
    res.json({ success: true, data });
  } catch (err) {
    logger.warn('face learning approve failed', { id: req.params.id, error: err.message, status: err.response?.status });
    const status = err.response?.status === 404 ? 404 : err.response?.status === 409 ? 409 : 502;
    throw new AppError(err.response?.data?.detail || 'Failed to approve face learning sample.', status);
  }
});

const rejectFaceLearningSample = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.post(
      `${AI_BASE}/face-learning/samples/${req.params.id}/reject`,
      { reason: req.body?.reason || 'operator rejected sample' },
      { headers: aiOperatorHeaders(req), timeout: 8000 }
    );
    res.json({ success: true, data });
  } catch (err) {
    logger.warn('face learning reject failed', { id: req.params.id, error: err.message, status: err.response?.status });
    const status = err.response?.status === 404 ? 404 : err.response?.status === 409 ? 409 : 502;
    throw new AppError(err.response?.data?.detail || 'Failed to reject face learning sample.', status);
  }
});

const getFaceLearningSnapshot = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const response = await axios.get(`${AI_BASE}/face-learning/samples/${req.params.id}/snapshot`, {
      headers: aiOperatorHeaders(req),
      responseType: 'stream',
      timeout: 12000,
    });
    res.setHeader('Content-Type', response.headers['content-type'] || 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=300');
    response.data.pipe(res);
  } catch (err) {
    logger.warn('face learning snapshot failed', { id: req.params.id, error: err.message, status: err.response?.status });
    const status = err.response?.status === 404 ? 404 : 502;
    throw new AppError('Failed to load face learning snapshot.', status);
  }
});

/* ────────────────────── PER-CAMERA AI SETTINGS ────────────────────────── */

function readAiSettings(camera) {
  const current = camera.settings || {};
  return current.ai || {};
}

// The ai-object form of the same question `isAiEnabled` answers for a camera.
// It delegates rather than restating `enabled === true && mode !== 'off'`,
// because that pair had drifted into two copies -- here and in the reconcile
// loop -- and two copies of "is this camera's AI on?" is exactly how a service
// ends up disobeying the operator's switch.
function aiEnabled(ai) {
  return isAiEnabled({ settings: { ai: ai || {} } });
}

/**
 * Is FACE RECOGNITION on? The master switch AND the face flag, where absent
 * means on.
 *
 * This is what the face LICENCE is spent on. It used to be spent on
 * `ai.enabled` alone, which was the same question while face AI was the only
 * consumer of that flag. Now that the master governs every feature, a camera
 * can be AI-on with face off -- counting heads, matching nobody -- and such a
 * camera must not hold a face-recognition licence it is not using.
 */
function faceOn(ai) {
  return aiEnabled(ai) && (ai || {}).faceRecognition !== false;
}

/** The face flag a patch is asking for, falling back to what is stored. */
function nextFaceFlag(patch, previousAi) {
  return patch?.faceRecognition !== undefined
    ? patch.faceRecognition !== false
    : (previousAi || {}).faceRecognition !== false;
}

/**
 * monitorId -> how many ARMED restricted zones this account has on it.
 *
 * Needed because a restricted zone is a row in `/restricted-zones`, NOT a
 * shape on `settings.ai.detectionZones`. The two are drawn on near-identical
 * canvases on different pages and are easy to confuse: `detectionZones` is
 * where the AI pipeline looks for faces, and saves without arming anything.
 * Anything deciding what a camera's ZONES are has to ask this.
 */
async function getArmedZonesByMonitor(userId) {
  const zones = await RestrictedZone.findAll({
    where: { userId, enabled: true },
    attributes: ['monitorId'],
  });
  const out = {};
  for (const z of zones) {
    if (z.monitorId) out[z.monitorId] = (out[z.monitorId] || 0) + 1;
  }
  return out;
}

/**
 * The `zoneBodyDetection` to STORE, with the no-producer invariant applied.
 *
 * Normally it is simply what the patch asks for, defaulting to what is stored
 * and to false when neither says (see zoneProducer.service.js: this switch is
 * opt-in because a second detector per camera costs GPU on every frame).
 *
 * The exception is not optional. A camera with face recognition OFF has no
 * face pipeline, so a restricted zone on it has NO producer at all: it would
 * sit armed in the UI, hold a licence, and watch nothing. Rather than refuse
 * the save -- an operator switching face off has asked for anonymity, which is
 * a legitimate thing to want -- body detection is FORCED ON and the reason is
 * returned so the UI can say what happened. Refusing is the right answer at
 * the other end, where a zone is armed on a camera that is already anonymous;
 * that lives in restrictedZone.controller.js.
 *
 * Only cameras that actually carry an armed zone are touched. An anonymous
 * camera with no zone has nothing to feed and must not be made to run a
 * detector it has no use for.
 *
 * @returns {{ value: boolean, forced: boolean }}
 */
async function resolveZoneBodyFlag({ userId, camera, patch, previousAi, enabled }) {
  if (nextZoneBodyFlag(patch, previousAi)) return { value: true, forced: false };

  // The AI settings this save is about to produce, as the producer rules read
  // them. `mode` is 'off' exactly when `enabled` is false in both writers.
  const resulting = {
    enabled,
    mode: enabled ? 'continuous' : 'off',
    faceRecognition: nextFaceFlag(patch, previousAi),
  };
  if (!bodyDetectionRequired(resulting)) return { value: false, forced: false };

  const armed = await RestrictedZone.count({
    where: { userId, monitorId: camera.monitorId, enabled: true },
  });
  return armed > 0 ? { value: true, forced: true } : { value: false, forced: false };
}

function aiLifecycleStatus(ai, runtime) {
  if (!aiEnabled(ai)) return 'off';
  if (runtime?.running) return runtime.detecting ? 'detecting' : 'starting';
  if (ai.lastError) return 'attention';
  return 'pending';
}

// Detection zones come in three shapes:
//   • 'line'    — a 2-point straight boundary; `side` picks the watched half.
//   • 'box'     — a rectangle stored as its 4 corner points.
//   • 'polygon' — a freeform 3..24-point outline.
const ZONE_SHAPE_MIN_POINTS = { line: 2, box: 3, polygon: 3 };

function normalizeDetectionZones(raw) {
  const source = Array.isArray(raw) ? raw : [];
  return source.slice(0, 8).map((zone, index) => {
    const shape = ['polygon', 'box', 'line'].includes(zone?.shape) ? zone.shape : 'polygon';
    const points = Array.isArray(zone?.points) ? zone.points : [];
    let cleanPoints = points
      .slice(0, 24)
      .map((point) => ({
        x: clampNumber(point?.x, 0, 1, null),
        y: clampNumber(point?.y, 0, 1, null),
      }))
      .filter((point) => point.x !== null && point.y !== null);
    if (cleanPoints.length < ZONE_SHAPE_MIN_POINTS[shape]) return null;
    if (shape === 'line') cleanPoints = cleanPoints.slice(0, 2);
    const applyTo = Array.isArray(zone?.applyTo)
      ? zone.applyTo.filter((value) => ['face', 'person'].includes(value))
      : ['face', 'person'];
    return {
      id: String(zone?.id || `zone-${index + 1}`).slice(0, 64),
      name: String(zone?.name || `Detection Zone ${index + 1}`).slice(0, 80),
      enabled: zone?.enabled !== false,
      shape,
      side: zone?.side === 'right' ? 'right' : 'left',
      applyTo: applyTo.length ? [...new Set(applyTo)] : ['face', 'person'],
      points: cleanPoints,
    };
  }).filter(Boolean);
}

async function getAiRuntimeByMonitor() {
  try {
    const { data } = await axios.get(`${AI_BASE}/status`, { timeout: 3500 });
    return data?.cameras || {};
  } catch (err) {
    logger.warn('AI runtime status unavailable', { error: err.message });
    return {};
  }
}

async function reconcileAiRuntime(camera, ai, user) {
  const enabled = aiEnabled(ai);
  const body = new URLSearchParams({ monitor_id: camera.monitorId });
  if (enabled) {
    body.set('target_fps', String(Math.max(1, Math.min(12, Number(ai.fps || 8)))));
    body.set('detection_input_size', String(Math.max(320, Math.min(1280, Number(ai.detectionInputSize || 960)))));
    body.set('detection_zones', JSON.stringify(normalizeDetectionZones(ai.detectionZones)));
  }
  const path = enabled ? '/set-camera' : '/stop-camera';

  // Attach the org JWT so smart-cam-ai creates/runs this camera under the
  // owner's tenant — this is what makes the live pipeline match faces against
  // THIS organization's gallery (Camera.tenant_id → gallery query), not the
  // shared default. `user` carries parentUserId so sub-users map to the org.
  const authUser = user || { id: camera.userId };
  try {
    const { data } = await axios.post(`${AI_BASE}${path}`, body, {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Service-Token': AI_TOKEN,
        ...aiAuthHeader(authUser),
      },
      timeout: enabled ? 12_000 : 8_000,
    });
    return { ok: true, action: enabled ? 'start' : 'stop', data };
  } catch (err) {
    logger.warn('AI lifecycle reconcile failed', {
      monitorId: camera.monitorId,
      enabled,
      error: err.message,
      status: err.response?.status,
    });
    return {
      ok: false,
      action: enabled ? 'start' : 'stop',
      error: 'AI service is not reachable right now. Settings were saved and will need retry.',
    };
  }
}

function serializeAiCamera(camera, runtimeByMonitor = {}, armedZonesByMonitor = {}) {
  const ai = readAiSettings(camera);
  const runtime = runtimeByMonitor[camera.monitorId] || {};
  return {
    id: camera.id,
    monitorId: camera.monitorId,
    name: camera.name,
    groupName: camera.group?.name || null,
    channel: camera.channel,
    status: camera.status,
    ai: {
      enabled: aiEnabled(ai),
      mode: ai.mode || (ai.enabled ? 'continuous' : 'off'),
      fps: Number(ai.fps || 8),
      detectionInputSize: Number(ai.detectionInputSize || 960),
      purpose: ai.purpose || '',
      priority: ai.priority || 'normal',
      unknownAlerts: ai.unknownAlerts !== false,
      watchlistAlerts: ai.watchlistAlerts !== false,
      journeyMapping: ai.journeyMapping !== false,
      // Both feature flags the ZONE producers hang off, sent explicitly.
      //
      // `faceRecognition` was missing from this payload, which made the flag
      // invisible to the client: every reader (aiCamera.js faceRecognitionOn,
      // the feature list, AI Feed's overlay gate) tests `!== false`, so a
      // camera with face switched OFF read back as ON and the UI said faces
      // were being matched on a camera matching none. Nothing downstream can
      // decide anything about an anonymous camera until it is sent.
      //
      // `zoneBodyDetection` is the new per-camera zone-guard switch. ABSENT
      // MEANS FALSE here, unlike the flags above it, because it is opted into
      // rather than inherited -- see zoneProducer.service.js.
      faceRecognition: ai.faceRecognition !== false,
      zoneBodyDetection: ai.zoneBodyDetection === true,
      detectionZones: normalizeDetectionZones(ai.detectionZones),
      createdAt: ai.createdAt || null,
      updatedAt: ai.updatedAt || null,
      disabledAt: ai.disabledAt || null,
      lastError: ai.lastError || null,
    },
    // ARMED restricted zones on this camera, counted from /restricted-zones.
    // The client cannot derive this: `ai.detectionZones` above is where the
    // pipeline looks for faces, not what an operator drew as a zone, and the
    // UI needs the real answer to decide whether a zone-only control (body
    // detection) has any effect on this camera at all.
    restrictedZones: { armed: Number(armedZonesByMonitor[camera.monitorId] || 0) },
    headcount: {
      enabled: camera.settings?.headcount?.enabled === true,
      threshold: Number(camera.settings?.headcount?.threshold) || 0,
      // Counting areas must come back to the client, or the UI cannot show that
      // a camera is scoped, cannot draw the outline over the live tile, and the
      // editor opens blank instead of loading the shape already drawn.
      zones: Array.isArray(camera.settings?.headcount?.zones)
        ? camera.settings.headcount.zones : [],
      imgsz: Number(camera.settings?.headcount?.imgsz) || null,
      // COUNTING HOURS. The window itself goes back so the page can render the
      // control and name the hours in a sentence; `countingNow` is the ANSWER,
      // computed by the same function the camera selector filters on
      // (headcountWindow.withinCountWindow).
      //
      // The browser is told the answer rather than left to work it out. Doing
      // it client-side would need a second copy of the midnight-wrap maths and
      // the server's ALERT_TIMEZONE, and a page that disagreed with the
      // selector about whether a camera is on duty would be a page that cannot
      // explain its own missing tile -- which is the defect this whole module
      // was written to remove.
      schedule: camera.settings?.headcount?.schedule || null,
      countWindow: camera.settings?.headcount?.countWindow || null,
      countingNow: withinCountWindow(camera.settings?.headcount),
    },
    runtime: {
      running: runtime.running === true,
      detecting: runtime.detecting === true,
      fps: Number(runtime.fps || 0),
      persons: Number(runtime.persons || 0),
      frames: Number(runtime.frames || 0),
      error: runtime.error || null,
    },
    lifecycle: aiLifecycleStatus(ai, runtime),
  };
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function defaultMappingForCamera(camera, index = 0) {
  const ai = readAiSettings(camera);
  const current = camera.settings || {};
  const mapping = current.mapping || {};
  const zone = mapping.zone || ai.purpose || camera.group?.location || camera.group?.name || 'Unassigned area';
  const x = clampNumber(mapping.x, 5, 95, 14 + ((index * 19) % 74));
  const y = clampNumber(mapping.y, 10, 90, 22 + ((index * 23) % 62));
  return {
    enabled: mapping.enabled !== false,
    site: String(mapping.site || camera.group?.location || 'Primary site').slice(0, 120),
    building: String(mapping.building || camera.group?.name || 'Main block').slice(0, 120),
    floor: String(mapping.floor || 'Floor 1').slice(0, 80),
    zone: String(zone).slice(0, 120),
    risk: ['public', 'staff', 'restricted', 'outdoor'].includes(mapping.risk) ? mapping.risk : inferRisk(zone),
    coverage: String(mapping.coverage || inferCoverage(ai)).slice(0, 120),
    x,
    y,
    notes: String(mapping.notes || '').slice(0, 300),
    updatedAt: mapping.updatedAt || null,
  };
}

function inferRisk(zone) {
  const text = String(zone || '').toLowerCase();
  if (text.includes('restricted') || text.includes('server') || text.includes('cash')) return 'restricted';
  if (text.includes('parking') || text.includes('outdoor')) return 'outdoor';
  if (text.includes('staff') || text.includes('office')) return 'staff';
  return 'public';
}

function inferCoverage(ai) {
  const parts = ['Face detection'];
  if (ai.journeyMapping !== false) parts.push('journey');
  if (ai.watchlistAlerts !== false) parts.push('watchlist');
  return parts.join(' + ');
}

function serializeMappedCamera(camera, runtimeByMonitor = {}, index = 0, eventCounts = {}) {
  const ai = readAiSettings(camera);
  const runtime = runtimeByMonitor[camera.monitorId] || {};
  const mapping = defaultMappingForCamera(camera, index);
  const status = runtime.running ? 'live'
    : camera.supervisorState === 'streaming' || camera.status === 'online' ? 'ready'
    : camera.supervisorState === 'degraded' || camera.supervisorState === 'quarantined' ? 'issue'
    : 'offline';

  return {
    id: camera.id,
    monitorId: camera.monitorId,
    name: camera.name,
    groupName: camera.group?.name || null,
    channel: camera.channel,
    status,
    streamStatus: camera.supervisorState || camera.status || 'unknown',
    viewers: Number(runtime.persons || 0),
    ai: {
      enabled: aiEnabled(ai),
      lifecycle: aiLifecycleStatus(ai, runtime),
      journeyMapping: ai.journeyMapping !== false,
      watchlistAlerts: ai.watchlistAlerts !== false,
      unknownAlerts: ai.unknownAlerts !== false,
    },
    runtime: {
      running: runtime.running === true,
      detecting: runtime.detecting === true,
      fps: Number(runtime.fps || 0),
      persons: Number(runtime.persons || 0),
      error: runtime.error || null,
    },
    mapping,
    events24h: Number(eventCounts[camera.monitorId] || 0),
  };
}

async function getEventCounts24h(userId) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await AIEvent.findAll({
    where: { userId, ts: { [Op.gte]: since } },
    attributes: ['monitorId', [fn('COUNT', col('id')), 'count']],
    group: ['monitorId'],
    raw: true,
  });
  return rows.reduce((acc, row) => {
    acc[row.monitorId] = Number(row.count || 0);
    return acc;
  }, {});
}

// Building-wide + per-camera people-count aggregate. Polls smart-cam-ai's
// /api/people-count, which uses the cache's smoothed totals (MAX of YOLO
// person count, tracker active-tracks, and face-bbox count) so the numbers
// don't flicker.
const peopleCount = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${AI_BASE}/api/people-count`, {
      headers: aiOperatorHeaders(req),
      timeout: 5000,
    });
    // /api/people-count is a GLOBAL live snapshot (the legacy route is not
    // tenant-scoped). Restrict it to THIS operator's cameras so each
    // organization only sees its OWN headcount — mirrors journey camera scoping
    // — and recompute the roll-up totals from the scoped set.
    let out = data;
    try {
      const cams = await Camera.findAll({ where: { userId: req.user.id }, attributes: ['monitorId', 'name'] });
      const nameByCode = {};
      for (const c of cams) if (c.monitorId) nameByCode[c.monitorId] = c.name || c.monitorId;
      const mine = new Set(Object.keys(nameByCode));
      const list = Array.isArray(data?.cameras) ? data.cameras : [];
      const scoped = list
        .filter((c) => mine.has(c.monitor_id || c.code))
        .map((c) => ({ ...c, name: nameByCode[c.monitor_id || c.code] || c.name }));
      const sum = (k) => scoped.reduce((a, c) => a + (Number(c[k]) || 0), 0);
      out = {
        ...data,
        cameras: scoped,
        running_cameras: scoped.filter((c) => c.running).length,
        total: sum('total'),
        known: sum('known'),
        unknown: sum('unknown'),
        smoothed_total: sum('smoothed_total'),
      };
    } catch (e) {
      logger.warn('people-count tenant scoping skipped', { err: e.message });
    }

    // Overlay the dedicated head-count model. For every camera the user enabled
    // head counting on, use the model's live gauge: attach `heads` to rows the
    // face pipeline already returned, and ADD rows for head-count-only cameras
    // (face AI off) so the page reflects the head-count model wherever it's on.
    try {
      const redis = getClient();
      const owned = await Camera.findAll({
        where: { userId: req.user.id },
        attributes: ['monitorId', 'name', 'settings'],
      });
      const enabled = owned.filter((c) => c.monitorId && c.settings?.headcount?.enabled === true);
      if (redis && enabled.length) {
        out.cameras = Array.isArray(out.cameras) ? out.cameras : [];
        const byCode = new Map(out.cameras.map((c) => [c.monitor_id || c.code, c]));
        const gauges = await redis.mget(enabled.map((c) => `occupancy:live:${c.monitorId}`));
        let headsTotal = 0;
        let headsAny = false;
        enabled.forEach((c, i) => {
          const raw = gauges[i];
          if (!raw) return;
          let g; try { g = JSON.parse(raw); } catch { return; }
          const h = Number(g.heads) || 0;
          headsTotal += h; headsAny = true;
          const existing = byCode.get(c.monitorId);
          if (existing) {
            existing.heads = h;
          } else {
            out.cameras.push({
              monitor_id: c.monitorId, code: c.monitorId, name: c.name,
              heads: h, total: h, smoothed_total: h, known: 0, unknown: 0,
              running: g.connected !== false, headcount: true,
            });
          }
        });
        if (headsAny) out.heads_total = headsTotal;
      }
    } catch (e) {
      logger.warn('headcount model overlay skipped', { err: e.message });
    }

    res.json({ success: true, data: out });
  } catch (err) {
    logger.warn('people-count fetch failed', { error: err.message, status: err.response?.status });
    throw new AppError('Failed to load people count.', 502);
  }
});

// ── Footfall (customer footfall counter) ───────────────────────────────
//
// Thin pass-throughs over smart-cam-ai's /footfall/* routes. The AI service
// owns the counter state, the persistence and tenant scoping; the Node
// backend is just an authenticated front door so the frontend doesn't have
// to talk to two different origins. Errors from the upstream surface as
// 502 + the upstream's body, mirroring the pattern peopleCount uses.

const footfallCameras = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${AI_BASE}/footfall/cameras`, {
      headers: aiOperatorHeaders(req),
      // `tz` is the caller's IANA zone, and it decides where "today" starts
      // upstream. Dropping it here would leave every account on the UTC day
      // (05:30 IST), which is the whole point of the parameter.
      params: req.query?.tz ? { tz: String(req.query.tz) } : undefined,
      timeout: 5000,
    });
    res.json({ success: true, data });
  } catch (err) {
    logger.warn('footfall cameras fetch failed', { error: err.message, status: err.response?.status });
    throw new AppError('Failed to load footfall cameras.', 502);
  }
});

const footfallTimeseries = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    // Forward the operator-supplied query params verbatim — granularity /
    // from / to / camera_id are all validated upstream, so we don't need
    // a separate Joi schema here.
    const { data } = await axios.get(`${AI_BASE}/footfall/timeseries`, {
      headers: aiOperatorHeaders(req),
      params: req.query,
      timeout: 8000,
    });
    res.json({ success: true, data });
  } catch (err) {
    logger.warn('footfall timeseries fetch failed', { error: err.message, status: err.response?.status });
    throw new AppError('Failed to load footfall timeseries.', 502);
  }
});

const footfallGetConfig = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.get(
      `${AI_BASE}/footfall/cameras/${encodeURIComponent(req.params.id)}/config`,
      { headers: aiOperatorHeaders(req), timeout: 5000 },
    );
    res.json({ success: true, data });
  } catch (err) {
    logger.warn('footfall config fetch failed', { error: err.message, status: err.response?.status });
    throw new AppError('Failed to load footfall config.', err.response?.status === 404 ? 404 : 502);
  }
});

const footfallPutConfig = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.put(
      `${AI_BASE}/footfall/cameras/${encodeURIComponent(req.params.id)}/config`,
      req.body || {},
      { headers: aiOperatorHeaders(req), timeout: 5000 },
    );
    res.json({ success: true, data });
  } catch (err) {
    logger.warn('footfall config save failed', { error: err.message, status: err.response?.status });
    throw new AppError('Failed to save footfall config.', err.response?.status === 404 ? 404 : 502);
  }
});

// Stream the CSV through this proxy so the browser-facing URL stays under
// /api/ai/* (single origin, single auth) and we keep AI internal-only.
// Buffer-free pipe — at 30 days * 100 cams * 1440 mins = 4.3M rows max, but
// streaming means we don't allocate it client-side or in our Node memory.
const footfallExportCsv = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const upstream = await axios.get(`${AI_BASE}/footfall/export.csv`, {
      headers: aiOperatorHeaders(req),
      params: req.query,
      responseType: 'stream',
      timeout: 60_000,
    });
    res.setHeader('Content-Type', upstream.headers['content-type'] || 'text/csv');
    if (upstream.headers['content-disposition']) {
      res.setHeader('Content-Disposition', upstream.headers['content-disposition']);
    }
    upstream.data.pipe(res);
  } catch (err) {
    logger.warn('footfall csv export failed', { error: err.message, status: err.response?.status });
    throw new AppError('Failed to export footfall CSV.', 502);
  }
});

// ── Face reconstruction (CodeFormer + Real-ESRGAN) ────────────────────
//
// Thin proxy to the separate face-reconstruct service on port 8002. We
// proxy instead of letting the browser hit :8002 directly because:
//   1. single origin = no CORS preflight on every Enhance click
//   2. consistent auth posture (authenticate middleware applies here)
//   3. operators reach it via the same /api/ai/* family they already
//      know — no new hostnames to remember
//
// Body: multipart form with `file` (image) and optional `fidelity_weight`
// (0..1, default 0.5). Upstream answers with JSON {triage, before, after}
// where before/after are base64 PNGs. We pipe the response straight back.
const FACE_RECONSTRUCT_BASE =
  process.env.FACE_RECONSTRUCT_BASE || 'http://face-reconstruct:8002';

const enhanceFace = [
  upload.single('file'),
  handleUploadErrors,
  asyncHandler(async (req, res) => {
    if (!req.file) throw new AppError('image file is required', 400);

    const fidelity = req.body?.fidelity_weight ?? '0.5';
    const form = new FormData();
    form.append('file', req.file.buffer, {
      filename: req.file.originalname || 'face.jpg',
      contentType: req.file.mimetype || 'image/jpeg',
    });
    form.append('fidelity_weight', String(fidelity));

    try {
      const { data } = await axios.post(
        `${FACE_RECONSTRUCT_BASE}/api/reconstruct`,
        form,
        {
          headers: form.getHeaders(),
          maxContentLength: 50 * 1024 * 1024,
          maxBodyLength: 50 * 1024 * 1024,
          timeout: 30_000,
        },
      );
      res.json({ success: true, data });
    } catch (err) {
      const upstreamMsg = err.response?.data?.detail || err.message;
      logger.warn('face enhance failed', {
        error: upstreamMsg,
        status: err.response?.status,
      });
      throw new AppError(
        `Face enhancement failed: ${upstreamMsg}`,
        err.response?.status === 400 ? 400 : 502,
      );
    }
  }),
];

const listCameraMapping = asyncHandler(async (req, res) => {
  const cameras = await Camera.findAll({
    where: { userId: req.user.id },
    include: [{ model: CameraGroup, as: 'group', attributes: ['id', 'name', 'location'] }],
    order: [[{ model: CameraGroup, as: 'group' }, 'name', 'ASC'], ['channel', 'ASC'], ['name', 'ASC']],
  });

  const [runtimeByMonitor, eventCounts] = await Promise.all([
    getAiRuntimeByMonitor(),
    getEventCounts24h(req.user.id),
  ]);

  const data = cameras.map((camera, index) => serializeMappedCamera(camera, runtimeByMonitor, index, eventCounts));
  const zones = [...new Set(data.map((camera) => camera.mapping.zone).filter(Boolean))];
  const restrictedZones = new Set(data
    .filter((camera) => camera.mapping.risk === 'restricted')
    .map((camera) => camera.mapping.zone));

  res.json({
    success: true,
    data,
    zones,
    summary: {
      total: data.length,
      mapped: data.filter((camera) => camera.mapping.enabled && camera.mapping.zone !== 'Unassigned area').length,
      live: data.filter((camera) => camera.status === 'live' || camera.status === 'ready').length,
      aiEnabled: data.filter((camera) => camera.ai.enabled).length,
      coverageGaps: data.filter((camera) => !camera.mapping.enabled || camera.mapping.zone === 'Unassigned area').length,
      restrictedZones: restrictedZones.size,
      events24h: data.reduce((sum, camera) => sum + camera.events24h, 0),
    },
  });
});

const updateCameraMapping = asyncHandler(async (req, res) => {
  const camera = await Camera.findOne({
    where: { id: req.params.id, userId: req.user.id },
    include: [{ model: CameraGroup, as: 'group', attributes: ['id', 'name', 'location'] }],
  });
  if (!camera) throw new AppError('Camera not found', 404);

  const current = camera.settings || {};
  const previous = current.mapping || {};
  const patch = req.body || {};
  const nextMapping = {
    ...previous,
    enabled: patch.enabled !== undefined ? patch.enabled === true : previous.enabled !== false,
    site: String(patch.site ?? previous.site ?? camera.group?.location ?? 'Primary site').slice(0, 120),
    building: String(patch.building ?? previous.building ?? camera.group?.name ?? 'Main block').slice(0, 120),
    floor: String(patch.floor ?? previous.floor ?? 'Floor 1').slice(0, 80),
    zone: String(patch.zone ?? previous.zone ?? '').slice(0, 120) || 'Unassigned area',
    risk: ['public', 'staff', 'restricted', 'outdoor'].includes(patch.risk) ? patch.risk : (previous.risk || inferRisk(patch.zone || previous.zone)),
    coverage: String(patch.coverage ?? previous.coverage ?? '').slice(0, 120) || inferCoverage(readAiSettings(camera)),
    x: clampNumber(patch.x ?? previous.x, 5, 95, 50),
    y: clampNumber(patch.y ?? previous.y, 10, 90, 50),
    notes: String(patch.notes ?? previous.notes ?? '').slice(0, 300),
    updatedAt: new Date().toISOString(),
  };

  await camera.update({ settings: { ...current, mapping: nextMapping } });
  await camera.reload({ include: [{ model: CameraGroup, as: 'group', attributes: ['id', 'name', 'location'] }] });

  const runtimeByMonitor = await getAiRuntimeByMonitor();
  res.json({
    success: true,
    data: serializeMappedCamera(camera, runtimeByMonitor, 0, {}),
  });
});

const listCameraAiSettings = asyncHandler(async (req, res) => {
  const cameras = await Camera.findAll({
    where: { userId: req.user.id },
    include: [{ model: CameraGroup, as: 'group', attributes: ['id', 'name', 'location'] }],
    order: [[{ model: CameraGroup, as: 'group' }, 'name', 'ASC'], ['channel', 'ASC'], ['name', 'ASC']],
  });

  const [runtimeByMonitor, armedZones] = await Promise.all([
    getAiRuntimeByMonitor(),
    getArmedZonesByMonitor(req.user.id),
  ]);
  const data = cameras.map((camera) => serializeAiCamera(camera, runtimeByMonitor, armedZones));
  res.json({
    success: true,
    data,
    summary: {
      total: data.length,
      enabled: data.filter((camera) => camera.ai.enabled).length,
      running: data.filter((camera) => camera.runtime.running).length,
      detecting: data.filter((camera) => camera.runtime.detecting).length,
    },
  });
});

const updateCameraSettings = asyncHandler(async (req, res) => {
  const camera = await Camera.findOne({
    where: { id: req.params.id, userId: req.user.id },
    include: [{ model: CameraGroup, as: 'group', attributes: ['id', 'name', 'location'] }],
  });
  if (!camera) throw new AppError('Camera not found', 404);

  const current = camera.settings || {};
  const aiPatch = req.body?.ai || req.body || {};
  const previousAi = current.ai || {};
  const aiPatchOrBody = aiPatch;
  const enabled = aiPatch.enabled !== undefined ? aiPatch.enabled === true : previousAi.enabled === true;
  // Switching AI ON spends one face-recognition camera licence. Only the
  // off→on edge is checked: editing an already-on camera, or switching it
  // off, must keep working even on an over-licence account.
  // The face licence is spent on FACE RECOGNITION, not on the master switch:
  // a camera that is AI-on with face off is counting, not recognising.
  if (enabled && nextFaceFlag(aiPatchOrBody, previousAi) && !faceOn(previousAi)) {
    await assertAiLicence(req.user.id, 'face', 1);
  }
  const now = new Date().toISOString();
  // Resolved before nextAi is built: it may FORCE the flag on, and the reason
  // has to reach the operator rather than being applied silently to a
  // security control. See resolveZoneBodyFlag.
  const zoneBody = await resolveZoneBodyFlag({
    userId: req.user.id, camera, patch: aiPatch, previousAi, enabled,
  });
  const nextAi = {
    ...previousAi,
    ...aiPatch,
    enabled,
    mode: enabled ? (aiPatch.mode || previousAi.mode || 'continuous') : 'off',
    fps: Math.max(1, Math.min(12, Number(aiPatch.fps || previousAi.fps || 8))),
    detectionInputSize: Math.max(320, Math.min(1280, Number(aiPatch.detectionInputSize || previousAi.detectionInputSize || 960))),
    detectionZones: normalizeDetectionZones(aiPatch.detectionZones !== undefined ? aiPatch.detectionZones : previousAi.detectionZones),
    unknownAlerts: aiPatch.unknownAlerts !== undefined ? aiPatch.unknownAlerts === true : previousAi.unknownAlerts !== false,
    watchlistAlerts: aiPatch.watchlistAlerts !== undefined ? aiPatch.watchlistAlerts === true : previousAi.watchlistAlerts !== false,
    journeyMapping: aiPatch.journeyMapping !== undefined ? aiPatch.journeyMapping === true : previousAi.journeyMapping !== false,
    // Face recognition as a feature under the master. Written explicitly so
    // the stored value says what it means; absent still reads as ON, so
    // cameras saved before this split need no migration.
    faceRecognition: nextFaceFlag(aiPatch, previousAi),
    // Zone-guard, per camera. Written explicitly (`...aiPatch` above would
    // otherwise pass a non-boolean straight through) and never left absent, so
    // the stored value says what it means.
    zoneBodyDetection: zoneBody.value,
    updatedAt: now,
    createdAt: previousAi.createdAt || now,
    disabledAt: enabled ? null : now,
    lastError: null,
  };

  const reconcile = await reconcileAiRuntime(camera, nextAi, req.user);
  if (!reconcile.ok) {
    nextAi.lastError = reconcile.error;
  }

  const next    = {
    ...current,
    ai: nextAi,
  };

  await camera.update({ settings: next });

  const runtimeByMonitor = await getAiRuntimeByMonitor();
  await camera.reload({ include: [{ model: CameraGroup, as: 'group', attributes: ['id', 'name', 'location'] }] });

  return res.json({
    success: true,
    data: {
      id: camera.id,
      settings: camera.settings,
      camera: serializeAiCamera(camera, runtimeByMonitor, await getArmedZonesByMonitor(req.user.id)),
    },
    reconcile,
    // What was changed BEYOND what was asked for. Empty when the save did
    // exactly what the patch said, which is the usual case.
    notices: zoneBody.forced ? [NO_PRODUCER_REASON] : [],
  });

  // Best-effort: tell smart-cam-ai to reconcile so the change is picked up
  // immediately without waiting for the next poll cycle.
  axios.post(`${AI_BASE}/reload`, null, { headers: proxyHeaders(req), timeout: 5_000 })
    .catch(() => { /* AI service not reachable — it'll catch up on next poll */ });

  res.json({ success: true, data: { id: camera.id, settings: camera.settings } });
});

// PUT /api/ai/cameras/:id/headcount — per-camera head-count toggle + threshold.
// Head-count is a product-wide feature the user turns on for whichever cameras
// they choose; the head-count service polls the camera registry and counts the
// enabled ones (settings.headcount.enabled). threshold>0 arms an occupancy alert.
const setCameraHeadcount = asyncHandler(async (req, res) => {
  const camera = await Camera.findOne({ where: { id: req.params.id, userId: req.user.id } });
  if (!camera) throw new AppError('Camera not found', 404);

  const current = camera.settings || {};
  const prev = current.headcount || {};
  const enabled = req.body?.enabled !== undefined ? req.body.enabled === true : prev.enabled === true;
  if (enabled && prev.enabled !== true) await assertAiLicence(req.user.id, 'headcount', 1);
  const threshold = req.body?.threshold !== undefined
    ? Math.max(0, Math.round(Number(req.body.threshold) || 0))
    : (Number(prev.threshold) || 0);

  // Counting zones: normalised polygons naming the area that should be counted,
  // so the number means "people in this room" rather than "people this lens can
  // see". Only replaced when the caller actually sends them — spreading `prev`
  // matters because this endpoint is also the on/off toggle, and rebuilding the
  // object from scratch would silently delete an operator's zones every time
  // they flipped the switch.
  const zones = req.body?.zones !== undefined
    ? sanitiseZones(req.body.zones)
    : (Array.isArray(prev.zones) ? prev.zones : []);

  // Detail level = the model's input size, and the strongest range control we
  // have: measured on 10 Aug 2026, raising it from 640 to 1280 found 71% more
  // people in identical footage, all of them distant ones. It costs roughly 2x
  // the processing per frame, so it is per camera rather than global — spend it
  // on the big rooms. Only sizes the model actually accepts are stored.
  const ALLOWED_DETAIL = [416, 512, 640, 800, 960, 1280];
  const detail = req.body?.imgsz !== undefined
    ? (ALLOWED_DETAIL.includes(Number(req.body.imgsz)) ? Number(req.body.imgsz) : null)
    : (prev.imgsz ?? null);

  // COUNTING HOURS -- the operator's control over what this camera costs.
  //
  // A door nobody walks through between 22:00 and 07:00 was holding a decode
  // and a YOLO worker open for nine hours a night, and one of the detector's
  // eight stream slots with it. The hours are applied in the camera SELECTOR,
  // so a camera outside them drops out of the registry list and the detector
  // stops its worker within one poll. See aiFeatureCameras.headcountCameras.
  //
  // THE TICK AND THE HOURS ARE DIFFERENT SENTENCES. Un-ticking a camera says
  // "do not count this"; a window says "count this, during these hours". So
  // the hours never clear the tick and the tick never clears the hours -- an
  // operator who sets 09:00-17:00, un-ticks for a week and ticks again gets
  // their hours back, because losing a typed-in schedule to an unrelated
  // click is the kind of silent loss this page has been fixing all week.
  //
  // A BAD WINDOW IS NO WINDOW, NOT A REFUSAL. parseWindow returns null for
  // anything that is not two real times, and null means "count always". The
  // field is optional and arrives alongside the tick, the threshold and the
  // zones: failing the whole save over a mistyped time would throw away work
  // the operator can see, to protect a field they may not have touched.
  // Counting always is also the recoverable direction -- it spends GPU, where
  // the other way round loses hours of numbers that cannot be got back.
  const windowSent = req.body?.countWindow !== undefined;
  const countWindow = windowSent
    ? parseWindow(req.body.countWindow)
    : parseWindow(prev.countWindow);
  // `schedule` only means anything with a window to obey or ignore, so it is
  // dropped with the window rather than left behind pointing at nothing.
  let schedule;
  if (countWindow) {
    const sent = req.body?.schedule;
    if (sent !== undefined) schedule = sent === 'always' ? 'always' : 'window';
    else schedule = prev.schedule === 'always' ? 'always' : 'window';
  }

  // THE TICK IS THE WHOLE SWITCH -- ONCE SOMEBODY HAS AGREED TO IT.
  //
  // Counting is gated on the camera's master AI switch like every other
  // feature, and this endpoint is the only switch an operator is given for
  // counting (the Head Count page's tick, and Zone Setup's save, both land
  // here). So counting cannot start while the master is off, and a camera used
  // to sit ticked here and excluded by aiFeatureCameras `eligible`, counting
  // nothing, with no page able to say why.
  //
  // But switching the master on is not this endpoint's decision to take on its
  // own: using a camera for AI at all is a privacy and a cost choice, and "I
  // ticked counting" is not the same sentence as "yes, run AI on this camera".
  // So it is REFUSED and named, and `enableAi: true` on the retry is the
  // consent -- see AI_CONSENT_REQUIRED. The counting flag is not written
  // either: a save that half-lands here would leave the camera ticked and
  // still not counting, which is the exact state this whole path exists to
  // make impossible.
  //
  // Turning counting OFF never comes here. Other features hang off the master,
  // and un-ticking a camera is not a request to stop them.
  const now = new Date().toISOString();
  const startAi = enabled && !isAiEnabled(camera);
  if (startAi && req.body?.enableAi !== true) {
    throw new AppError(
      aiConsentQuestion('counted', camera.name || 'This camera'),
      409,
      AI_CONSENT_REQUIRED,
    );
  }

  const next = {
    ...current,
    ...(startAi ? { ai: masterOnForFeature(current.ai, now) } : {}),
    headcount: {
      ...prev, enabled, threshold, zones,
      ...(detail ? { imgsz: detail } : { imgsz: undefined }),
      // Both written every time, so clearing the window really clears it: left
      // to `...prev` a removed window would survive its own deletion.
      countWindow: countWindow || undefined,
      schedule,
      updatedAt: now,
    },
  };
  await camera.update({ settings: next });

  return res.json({
    success: true,
    data: { id: camera.id, headcount: next.headcount, ai: next.ai || current.ai || {} },
    // Said where the tick was, because the tick did more than it said. One
    // notice, only on the save that actually changed the master switch.
    notices: startAi ? [AI_TURNED_ON_FOR_COUNTING] : [],
  });
});

// Turn one or more cameras ON (or OFF) for person tracking. ON = AI detection
// enabled + journeyMapping on, so the camera produces appearances and is
// included in person-tracker/journey search. OFF = journeyMapping cleared
// (live AI detection is left as-is). Body: { cameraIds: [..], enabled?: bool }.
const setPersonTrackerCameras = asyncHandler(async (req, res) => {
  const enabled = req.body?.enabled !== false; // default true
  const ids = Array.isArray(req.body?.cameraIds) ? req.body.cameraIds : [];
  if (!ids.length) throw new AppError('cameraIds (non-empty array) is required', 400);

  // ON switches the face engine on, so the cameras that are not already
  // running it each spend a face-recognition licence. Checked up front so a
  // batch is refused whole rather than half-applied.
  if (enabled) {
    const owned = await Camera.findAll({ where: { id: ids, userId: req.user.id }, attributes: ['id', 'settings'] });
    // Counts only cameras where face recognition will actually START: it
    // sets the master and leaves the face flag alone, so a camera with face
    // explicitly off spends no face licence.
    const turningOn = owned.filter((c) => {
      const ai = c.settings?.ai || {};
      return ai.faceRecognition !== false && !faceOn(ai);
    }).length;
    await assertAiLicence(req.user.id, 'face', turningOn);
  }

  const results = [];
  for (const id of ids) {
    const camera = await Camera.findOne({
      where: { id, userId: req.user.id },
      include: [{ model: CameraGroup, as: 'group', attributes: ['id', 'name', 'location'] }],
    });
    if (!camera) { results.push({ id, ok: false, error: 'not found' }); continue; }

    const current = camera.settings || {};
    const previousAi = current.ai || {};
    const now = new Date().toISOString();
    const nextAi = {
      ...previousAi,
      enabled: enabled ? true : previousAi.enabled === true,
      mode: enabled ? (previousAi.mode || 'continuous') : (previousAi.mode || 'off'),
      journeyMapping: enabled,
      updatedAt: now,
      createdAt: previousAi.createdAt || now,
      disabledAt: (enabled || previousAi.enabled === true) ? null : now,
      lastError: null,
    };
    const reconcile = await reconcileAiRuntime(camera, nextAi, req.user);
    if (!reconcile.ok) nextAi.lastError = reconcile.error;
    await camera.update({ settings: { ...current, ai: nextAi } });
    results.push({ id, monitorId: camera.monitorId, ok: reconcile.ok, journeyMapping: nextAi.journeyMapping });
  }

  axios.post(`${AI_BASE}/reload`, null, { headers: proxyHeaders(req), timeout: 5_000 }).catch(() => {});
  res.json({ success: true, count: results.length, enabled, data: results });
});

const updateCameraAiLifecycle = asyncHandler(async (req, res) => {
  const camera = await Camera.findOne({
    where: { id: req.params.id, userId: req.user.id },
    include: [{ model: CameraGroup, as: 'group', attributes: ['id', 'name', 'location'] }],
  });
  if (!camera) throw new AppError('Camera not found', 404);

  const current = camera.settings || {};
  const previousAi = current.ai || {};
  const patch = req.body || {};
  const aiPatchOrBody = patch;
  const enabled = patch.enabled === true;
  // The face licence is spent on FACE RECOGNITION, not on the master switch:
  // a camera that is AI-on with face off is counting, not recognising.
  if (enabled && nextFaceFlag(aiPatchOrBody, previousAi) && !faceOn(previousAi)) {
    await assertAiLicence(req.user.id, 'face', 1);
  }
  const now = new Date().toISOString();
  const zoneBody = await resolveZoneBodyFlag({
    userId: req.user.id, camera, patch, previousAi, enabled,
  });

  const nextAi = {
    ...previousAi,
    enabled,
    mode: enabled ? (patch.mode || previousAi.mode || 'continuous') : 'off',
    fps: Math.max(1, Math.min(12, Number(patch.fps || previousAi.fps || 8))),
    detectionInputSize: Math.max(320, Math.min(1280, Number(patch.detectionInputSize || previousAi.detectionInputSize || 960))),
    detectionZones: normalizeDetectionZones(patch.detectionZones !== undefined ? patch.detectionZones : previousAi.detectionZones),
    purpose: String(patch.purpose ?? previousAi.purpose ?? '').slice(0, 120),
    priority: ['normal', 'high', 'critical'].includes(patch.priority) ? patch.priority : (previousAi.priority || 'normal'),
    unknownAlerts: patch.unknownAlerts !== undefined ? patch.unknownAlerts === true : previousAi.unknownAlerts !== false,
    watchlistAlerts: patch.watchlistAlerts !== undefined ? patch.watchlistAlerts === true : previousAi.watchlistAlerts !== false,
    journeyMapping: patch.journeyMapping !== undefined ? patch.journeyMapping === true : previousAi.journeyMapping !== false,
    faceRecognition: nextFaceFlag(patch, previousAi),
    zoneBodyDetection: zoneBody.value,
    updatedAt: now,
    createdAt: previousAi.createdAt || now,
    disabledAt: enabled ? null : now,
    lastError: null,
  };

  const reconcile = await reconcileAiRuntime(camera, nextAi, req.user);
  if (!reconcile.ok) {
    nextAi.lastError = reconcile.error;
  }

  await camera.update({
    settings: {
      ...current,
      ai: nextAi,
    },
  });

  const runtimeByMonitor = await getAiRuntimeByMonitor();
  await camera.reload({ include: [{ model: CameraGroup, as: 'group', attributes: ['id', 'name', 'location'] }] });

  res.json({
    success: true,
    data: serializeAiCamera(camera, runtimeByMonitor, await getArmedZonesByMonitor(req.user.id)),
    reconcile,
    notices: zoneBody.forced ? [NO_PRODUCER_REASON] : [],
  });
});

/* ──────────────────── BULK DATASET UPLOAD ──────────────────────────────── */

const uploadDataset = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 500 * 1024 * 1024 }, // 500 MB max
  fileFilter: (req, file, cb) => {
    const ok = file.mimetype === 'application/zip'
      || file.mimetype === 'application/x-zip-compressed'
      || file.originalname.toLowerCase().endsWith('.zip');
    cb(ok ? null : new AppError('Only .zip files are accepted.', 400), ok);
  },
}).single('dataset');

const handleUploadDataset = asyncHandler(async (req, res) => {
  // Run multer manually so we can wrap in asyncHandler. Translate its errors —
  // a raw MulterError surfaces as a generic failure that gives the operator no
  // way to tell "this ZIP is too big" from "uploads are broken".
  await new Promise((resolve, reject) =>
    uploadDataset(req, res, (err) => {
      if (!err) return resolve();
      if (err.name === 'MulterError') {
        return reject(err.code === 'LIMIT_FILE_SIZE'
          ? new AppError('ZIP is too large. Maximum 500 MB — split it into smaller batches.', 413)
          : new AppError(`Upload failed: ${err.message}`, 400));
      }
      return reject(err);
    })
  );

  if (!req.file) throw new AppError('No ZIP file received.', 400);

  return finalizeDataset(req, res, {
    buffer:       req.file.buffer,
    originalName: req.file.originalname,
    mimetype:     req.file.mimetype,
    size:         req.file.size,
  });
});

/**
 * Everything that happens once a complete ZIP is in hand, regardless of whether
 * it arrived in one request or was reassembled from chunks: archive it to S3,
 * push it to the AI service for enrollment, and answer the caller.
 *
 * Shared so the single-shot and chunked paths cannot drift — a dataset must be
 * treated identically however it got here.
 */
async function finalizeDataset(req, res, file) {
  const category  = (req.body.category || 'general').slice(0, 50);
  const batchName = (req.body.batchName || file.originalName).slice(0, 100);
  const ts        = Date.now();
  const safeName  = String(file.originalName).replace(/[^a-zA-Z0-9._-]/g, '_');
  const key       = `watchlist-datasets/${req.user.id}/${ts}_${safeName}`;

  // 1) Archive the raw ZIP to S3 (audit / re-ingest backup).
  await s3Service.uploadDataset(key, file.buffer, {
    userId:      req.user.id,
    userEmail:   req.user.email,
    category,
    batchName,
    originalName: file.originalName,
    uploadedAt:  new Date().toISOString(),
    sizeBytes:   String(file.size),
  });

  // 2) Enroll every face in the ZIP into THIS organization's tenant so the live
  // pipeline starts recognising them — the AI extracts the archive (one folder
  // per person) and enrolls each image under the org tenant carried by the JWT.
  let enroll = null;
  try {
    const form = new FormData();
    form.append('file', file.buffer, {
      filename: file.originalName || 'dataset.zip',
      contentType: file.mimetype || 'application/zip',
    });
    // The form's "person type". It used to be written into the archive's S3
    // metadata and go no further, so a ZIP uploaded as "Students" created a
    // hundred people filed as "not set" -- and the upload reported success, so
    // nothing on the screen said otherwise.
    //
    // A watch level is NOT forwarded, and there is no code path here that
    // could: one mis-click on a dropdown must not be able to put a whole batch
    // on a watch list. Flagging is one person at a time, on purpose.
    const role = datasetRole(category);
    if (role) form.append('role', role);
    const { data } = await axios.post(`${AI_BASE}/upload-dataset`, form, {
      headers: { ...proxyHeaders(req), ...form.getHeaders() },
      timeout: 180_000, // large archives take a while to embed
      maxContentLength: 200 * 1024 * 1024,
      maxBodyLength: 200 * 1024 * 1024,
    });
    enroll = data;
    logger.info('dataset enrolled into AI tenant', {
      userId: req.user.id, persons: data?.persons, enrolled: data?.enrolled, skipped: data?.skipped,
    });
  } catch (err) {
    logger.warn('dataset AI enrollment failed (archive still saved)', {
      userId: req.user.id, error: err.message, status: err.response?.status,
    });
  }

  res.json({
    success: true,
    dataset: {
      key,
      category,
      batchName,
      originalName: file.originalName,
      sizeBytes: file.size,
      uploadedAt: new Date().toISOString(),
    },
    enroll, // { persons, enrolled, skipped, by_person, errors } or null if AI unreachable
  });
}

/* ───────────────────── CHUNKED DATASET UPLOAD ─────────────────────
 *
 * WHY THIS EXISTS
 * The CDN in front of the app rejects any request body over 100 MB at its edge,
 * so a large training archive can never arrive as one request no matter what
 * our own limits say. The client therefore slices the file and sends parts that
 * each fit comfortably under that ceiling; we append them to a file on disk and
 * process the result exactly as if it had arrived whole.
 *
 * WHY DISK, NOT MEMORY
 * Chunks are appended straight to a temp file. Buffering a multi-hundred-MB
 * archive in RAM per concurrent upload is how a backend gets OOM-killed, and
 * this endpoint is reachable by any authenticated operator.
 *
 * SAFETY
 * Sessions live under a per-user directory keyed by a server-issued UUID, so one
 * operator cannot read or extend another's upload; the id is validated as a UUID
 * before it is ever used in a path, and the chunk index must be a plain integer,
 * so neither can escape the directory. Total size and chunk count are capped, and
 * stale sessions are swept, so an abandoned upload cannot fill the disk.
 */
const CHUNK_ROOT       = path.join(os.tmpdir(), 'drishyam-dataset-uploads');
const CHUNK_MAX_BYTES  = 25 * 1024 * 1024;         // per chunk — well under the edge limit
const DATASET_MAX_BYTES = 500 * 1024 * 1024;       // total assembled archive
const CHUNK_MAX_COUNT  = Math.ceil(DATASET_MAX_BYTES / (5 * 1024 * 1024)); // generous ceiling
const CHUNK_SESSION_TTL_MS = 6 * 60 * 60 * 1000;   // abandoned sessions swept after 6h

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const chunkUpload = multer({
  storage: multer.memoryStorage(),                 // one chunk at a time, bounded below
  limits:  { fileSize: CHUNK_MAX_BYTES },
}).single('chunk');

/** Resolve a session directory, refusing anything that isn't a plain UUID. */
function chunkSessionDir(userId, uploadId) {
  if (!UUID_RE.test(String(uploadId || ''))) throw new AppError('Invalid upload id.', 400);
  return path.join(CHUNK_ROOT, String(userId), String(uploadId));
}

/** Delete sessions older than the TTL. Best-effort; never throws into a request. */
async function sweepStaleChunkSessions() {
  try {
    const users = await fsp.readdir(CHUNK_ROOT).catch(() => []);
    const cutoff = Date.now() - CHUNK_SESSION_TTL_MS;
    for (const user of users) {
      const userDir = path.join(CHUNK_ROOT, user);
      const sessions = await fsp.readdir(userDir).catch(() => []);
      for (const s of sessions) {
        const dir = path.join(userDir, s);
        const st = await fsp.stat(dir).catch(() => null);
        if (st && st.mtimeMs < cutoff) await fsp.rm(dir, { recursive: true, force: true });
      }
    }
  } catch (err) {
    logger.debug('chunk sweep failed', { error: err.message });
  }
}

/** POST /ai/watchlist/dataset/chunk/init → { uploadId } */
const initChunkedDataset = asyncHandler(async (req, res) => {
  const size = Number(req.body?.size) || 0;
  if (size > DATASET_MAX_BYTES) {
    throw new AppError(
      `Archive is too large. Maximum ${Math.floor(DATASET_MAX_BYTES / (1024 * 1024))} MB.`, 413,
    );
  }
  const uploadId = crypto.randomUUID();
  await fsp.mkdir(chunkSessionDir(req.user.id, uploadId), { recursive: true });
  sweepStaleChunkSessions();               // opportunistic, not awaited
  logger.info('chunked dataset upload started', { userId: req.user.id, uploadId, size });
  res.json({ success: true, uploadId, chunkSize: CHUNK_MAX_BYTES });
});

/** POST /ai/watchlist/dataset/chunk — fields: uploadId, index; file field: chunk */
const uploadDatasetChunk = [
  (req, res, next) => chunkUpload(req, res, (err) => {
    if (!err) return next();
    if (err.name === 'MulterError') {
      return next(err.code === 'LIMIT_FILE_SIZE'
        ? new AppError('Chunk exceeds the maximum part size.', 413)
        : new AppError(`Chunk upload failed: ${err.message}`, 400));
    }
    return next(err);
  }),
  asyncHandler(async (req, res) => {
    const { uploadId } = req.body;
    const index = Number(req.body?.index);

    if (!req.file) throw new AppError('No chunk received.', 400);
    if (!Number.isInteger(index) || index < 0 || index >= CHUNK_MAX_COUNT) {
      throw new AppError('Invalid chunk index.', 400);
    }

    const dir = chunkSessionDir(req.user.id, uploadId);
    // The session must already exist — this both proves /init ran and prevents a
    // caller inventing an id to write somewhere unexpected.
    if (!fs.existsSync(dir)) throw new AppError('Upload session not found or expired.', 410);

    await fsp.writeFile(path.join(dir, `${index}.part`), req.file.buffer);
    res.json({ success: true, index, received: req.file.size });
  }),
];

/** POST /ai/watchlist/dataset/chunk/complete — fields: uploadId, filename, totalChunks */
const completeChunkedDataset = asyncHandler(async (req, res) => {
  const { uploadId, filename } = req.body;
  const totalChunks = Number(req.body?.totalChunks);

  if (!Number.isInteger(totalChunks) || totalChunks <= 0 || totalChunks > CHUNK_MAX_COUNT) {
    throw new AppError('Invalid chunk count.', 400);
  }

  const dir = chunkSessionDir(req.user.id, uploadId);
  if (!fs.existsSync(dir)) throw new AppError('Upload session not found or expired.', 410);

  try {
    // Verify every part is present BEFORE assembling — a missing part would
    // otherwise produce a silently corrupt archive that fails much later, during
    // enrollment, where the real cause is no longer obvious.
    const parts = [];
    let total = 0;
    for (let i = 0; i < totalChunks; i += 1) {
      const p = path.join(dir, `${i}.part`);
      const st = await fsp.stat(p).catch(() => null);
      if (!st) throw new AppError(`Upload incomplete — part ${i + 1} of ${totalChunks} is missing. Please retry.`, 400);
      total += st.size;
      parts.push(p);
    }
    if (total > DATASET_MAX_BYTES) {
      throw new AppError(`Assembled archive exceeds ${Math.floor(DATASET_MAX_BYTES / (1024 * 1024))} MB.`, 413);
    }

    // Assemble in order, then hand off to the same path a single-shot upload takes.
    const buffers = [];
    for (const p of parts) buffers.push(await fsp.readFile(p));
    const buffer = Buffer.concat(buffers);

    const originalName = String(filename || 'dataset.zip').slice(0, 200);
    if (!originalName.toLowerCase().endsWith('.zip')) {
      throw new AppError('Only .zip archives are accepted.', 400);
    }

    logger.info('chunked dataset assembled', {
      userId: req.user.id, uploadId, totalChunks, bytes: buffer.length,
    });

    return await finalizeDataset(req, res, {
      buffer,
      originalName,
      mimetype: 'application/zip',
      size: buffer.length,
    });
  } finally {
    // Always reclaim the parts, success or failure — otherwise a failed archive
    // keeps its full size on disk indefinitely.
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

const listDatasets = asyncHandler(async (req, res) => {
  const objects = await s3Service.listObjects(`watchlist-datasets/${req.user.id}/`);

  const datasets = await Promise.all(objects.map(async (obj) => {
    const url = await s3Service.getFileDownloadUrl(obj.Key, obj.Key.split('/').pop(), 3600);
    const parts = obj.Key.split('/');
    return {
      key:          obj.Key,
      filename:     parts[parts.length - 1],
      sizeBytes:    obj.Size,
      lastModified: obj.LastModified,
      downloadUrl:  url,
    };
  }));

  res.json({ success: true, datasets: datasets.sort((a, b) =>
    new Date(b.lastModified) - new Date(a.lastModified)
  )});
});

// GET /api/ai/watchlist → the org's enrolled watchlist people (name + image
// count), scoped to the caller's tenant by the org JWT. Powers the grid.
const listWatchlist = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${AI_BASE}/faces`, {
      headers: proxyHeaders(req),
      timeout: 10_000,
    });
    res.json({ success: true, ...data });
  } catch (err) {
    logger.warn('watchlist list proxy failed', { error: err.message, status: err.response?.status });
    throw new AppError('Failed to load watchlist — AI service may be offline.', 502);
  }
});

// The query parameters each route forwards. A list, not `req.query` verbatim:
// these routes reach an API whose other parameters (max_depth, and anything it
// grows) are not the browser's to set, and a page that could pass arbitrary
// query to the AI is a page that can ask it questions this gate never saw.
const PERSONNEL_SEARCH_PARAMS = ['q', 'role', 'limit', 'offset', 'active_only'];
const JOURNEY_MAP_PARAMS = ['person_id', 'camera_id', 'track_id', 'q', 'since_hours', 'limit'];

/** Only the named parameters, as strings; blanks dropped so the AI defaults them. */
function pickParams(query, allowed) {
  const out = {};
  for (const key of allowed) {
    const value = query?.[key];
    if (value === undefined || value === null || value === '') continue;
    out[key] = String(value);
  }
  return out;
}

// Statuses smart-cam-ai decided itself and the operator must see as themselves:
// who you are (401), what your organisation may read (403), a person or seed
// camera that is not there (404), and a parameter it refused (422). Anything
// else — a timeout, a refused connection, a 500 — is this deployment's problem
// and not the operator's, so it becomes a 502 and the page says "not reachable"
// rather than "no access". The two readings ask for different things: one is
// waited out, the other needs an administrator.
// 409 and 429 are here for the person-edit route: the face service refuses a
// rename while attendance still identifies people by name (409) and rations it
// once allowed (429). Both are decisions the operator has to be told about
// verbatim, not outages to be turned into a 502.
const AI_PASS_THROUGH = new Set([401, 403, 404, 409, 422, 429]);

// A refusal the page must act on differently from every other refusal of the
// same status: both of these mean "every field EXCEPT the name was saved", and
// a screen that said "save failed" would be lying about what is on disk.
const AI_REFUSAL_CODES = { 409: 'PERSON_RENAME_DISABLED', 429: 'PERSON_RENAME_TOO_SOON' };

function aiProxyError(err, where, codes = AI_REFUSAL_CODES) {
  const status = err.response?.status;
  const detail = err.response?.data?.detail;
  logger.warn('ai proxy failed', { where, status, error: err.message });
  if (AI_PASS_THROUGH.has(status)) {
    // FastAPI's 422 detail is a list of validation objects, not a sentence —
    // only a string is fit to show, so anything else gets our own wording.
    // The rename refusals send an object whose own `detail` IS the sentence,
    // so that one is unwrapped rather than thrown away.
    const sentence = typeof detail === 'string'
      ? detail
      : (detail && typeof detail.detail === 'string' ? detail.detail : '');
    const message = sentence || `${where} was refused by the AI service.`;
    // The AI service's own code wins where it sends one: a 409 means
    // different things on different routes, and the page branches on it.
    const code = (detail && typeof detail.code === 'string' ? detail.code : null) || codes[status];
    return new AppError(message, status, code);
  }
  return new AppError(`${where} failed — the AI service may be offline.`, 502);
}

// GET /api/ai/personnel/search → the organisation's enrolled people, with their
// last sighting. Response relayed verbatim ({ items, total, stats, ... }) — the
// page reads the same shape it read when it called the AI itself.
const searchPersonnel = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${AI_BASE}/personnel/search`, {
      headers: proxyHeaders(req),
      params: pickParams(req.query, PERSONNEL_SEARCH_PARAMS),
      timeout: 10_000,
    });
    res.json(data);
  } catch (err) {
    throw aiProxyError(err, 'Person search');
  }
});

// GET /api/ai/journey/map → one person's route (stops + timeline). Slower than
// the search: it walks up to `limit` detection events and, for a track seed,
// expands the identity across cameras first.
const journeyMap = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${AI_BASE}/journey/map`, {
      headers: proxyHeaders(req),
      params: pickParams(req.query, JOURNEY_MAP_PARAMS),
      timeout: 20_000,
    });
    // Name the stops here, from THIS database, scoped to this account. The AI
    // service answers with the monitor id and no name, because the name was
    // never its to keep: its camera rows are auto-created with the monitor id
    // in the name column. Stops and timeline go in together so the whole
    // journey costs ONE camera query however many stops it has.
    //
    // Required inside the handler, not at the top of the file: the journey
    // proxy builds a shared axios instance as it loads, and loading it from
    // here would pull that into every module that merely imports this
    // controller. Node caches the module, so this costs one lookup.
    const { attachCameraNames } = require('./personTracker.controller');
    await attachCameraNames(
      [...(data?.stops || []), ...(data?.timeline || [])],
      req.user?.id,
    );
    res.json(data);
  } catch (err) {
    throw aiProxyError(err, 'Journey');
  }
});

/* ───────────────────────── ONE ENROLLED PERSON ─────────────────────────── */
// Editing, reading the photo of, and removing a single person. All three take
// a person id in the path, and all three reach the face service, which decides
// everything that needs to see the person as they are now (whether a watch
// level may be set without a reason, whether a rename is allowed yet). This
// layer's job is the tenant, the shape of the request, and keeping the face
// service's answer honest on the way back.

/**
 * The person id, encoded for one path segment.
 *
 * `/persons/${req.params.personId}` is a URL built from user input: an id of
 * `../tenants` would walk up out of /persons and hit a different collection
 * entirely. encodeURIComponent turns the slash into %2F, which stays one
 * segment, and the face service then answers "no such person" as it should.
 */
const personSegment = (personId) => encodeURIComponent(String(personId ?? ''));

// PATCH /api/ai/watchlist/persons/:personId → edit one person.
// Body is whatever the Joi schema let through (see validations/ai.validation),
// forwarded verbatim: the page saves one field at a time, and the face service
// reads "absent" as "leave it alone". Response relayed as-is so the page can
// re-render from the person the service says is now on disk, rather than from
// what it hoped it sent.
const updatePerson = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.patch(
      `${AI_BASE}/persons/${personSegment(req.params.personId)}`,
      req.body,
      { headers: proxyHeaders(req), timeout: 10_000 },
    );
    res.json(data);
  } catch (err) {
    throw aiProxyError(err, 'Person edit');
  }
});

// Content types a face photo may actually be. Anything else is relayed as a
// download rather than as itself: the face service stores what was uploaded,
// and an SVG served back as image/svg+xml is a script running on our own
// origin, with the operator's session attached to it.
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

// GET /api/ai/watchlist/persons/:personId/photo → the person's face, as bytes.
// Through the backend rather than straight from the browser so the AI knows
// which organisation is asking; a browser request carries no org token, so the
// service could not scope the read, and one account's avatar URL answered for
// another's.
const getPersonPhoto = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const upstreamRes = await axios.get(
      `${AI_BASE}/persons/${personSegment(req.params.personId)}/photo`,
      { headers: proxyHeaders(req), responseType: 'arraybuffer', timeout: 10_000 },
    );
    const claimed = String(upstreamRes.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase();
    res.set('Content-Type', PHOTO_TYPES.has(claimed) ? claimed : 'application/octet-stream');
    // private, not public: a face is personal data, and a shared proxy or CDN
    // on the path must not keep a copy to hand to the next account that asks.
    res.set('Cache-Control', 'private, max-age=300');
    res.send(Buffer.from(upstreamRes.data));
  } catch (err) {
    throw aiProxyError(err, 'Person photo');
  }
});

// DELETE /api/ai/watchlist/persons/:personId → remove one person, by id.
// By id and not by name: two people can share a name, and the name route
// removed whichever the service found first.
//
// A failure here is reported rather than swallowed. The page used to drop the
// row whatever came back, so a delete that failed looked done while the
// cameras went on recognising the person and raising alerts on them.
const deletePersonById = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    await axios.delete(
      `${AI_BASE}/persons/${personSegment(req.params.personId)}`,
      { headers: proxyHeaders(req), timeout: 10_000 },
    );
    logger.info('person deleted', { userId: req.user?.id, personId: req.params.personId });
    res.json({ success: true, personId: req.params.personId });
  } catch (err) {
    throw aiProxyError(err, 'Person delete');
  }
});

/* ───────────────── A PERSON'S PHOTOS (the gallery) ────────────────────── */
// A person can be enrolled from several photos -- head-on and in profile are
// different enough that one of them used to need a second person under a
// second name. The face service calls each stored photo an "enrollment"; the
// page calls it a photo, and these three routes are the join between the two
// words. The page's word wins at this boundary, because the page is what an
// operator reads.

// GET /api/ai/watchlist/persons/:personId/photos → every photo on file.
// Wrapped as `{ photos: [...] }` rather than relayed as a bare array: the strip
// reads `data.photos`, and a bare array leaves no room to add a count or a
// limit later without changing every caller.
const listPersonPhotos = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.get(
      `${AI_BASE}/persons/${personSegment(req.params.personId)}/enrollments`,
      { headers: proxyHeaders(req), timeout: 10_000 },
    );
    res.json({ photos: Array.isArray(data) ? data : [] });
  } catch (err) {
    throw aiProxyError(err, 'Person photos');
  }
});

// POST /api/ai/watchlist/persons/:personId/photos → add one more photo.
//
// `confirm_different_person` is forwarded because the face service refuses a
// photo that does not look like the person already on file, and the operator
// must be able to say "it is them, keep it" — the same face at fifteen and at
// fifty is a real case, and so is a bad angle. Forwarded as a string: this is
// a multipart form, and `false` as a JS boolean arrives as the text "false",
// which FastAPI reads as truthy-by-presence on some field types.
const addPersonPhoto = [
  upload.single('file'),
  handleUploadErrors,
  asyncHandler(async (req, res) => {
    if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
    if (!req.file) throw new AppError('A photo file is required', 400);

    const form = new FormData();
    form.append('file', req.file.buffer, {
      filename: req.file.originalname,
      contentType: req.file.mimetype,
    });
    const confirm = String(req.body?.confirm_different_person || '').toLowerCase();
    if (confirm === 'true' || confirm === '1') form.append('confirm_different_person', 'true');

    try {
      const { data } = await axios.post(
        `${AI_BASE}/persons/${personSegment(req.params.personId)}/enrollments`,
        form,
        {
          headers: { ...proxyHeaders(req), ...form.getHeaders() },
          timeout: FACE_UPLOAD_TIMEOUT_MS,
          // Five photos at the documented 20 MB ceiling is about 100 MB, and
          // axios caps a response body long before that by default. The
          // request is the big half here, so both are lifted.
          maxBodyLength: Infinity,
          maxContentLength: Infinity,
        },
      );
      // `success` first, then the enrollment the service made. Every other
      // write on this controller answers with a success flag, and a page that
      // checks one field for "did it work" should not need a different field
      // per route.
      res.json({ success: true, ...(data && typeof data === 'object' ? data : {}) });
    } catch (err) {
      // Same refusal shape as the add form: a 409 here carries the similarity
      // the dialog shows ("this is 21% like the person on file"), and a 422
      // carries why the photo could not be used. aiProxyError would keep the
      // status and throw the numbers away.
      if (isAiRefusal(err)) throw aiUploadRefusal(err);
      throw aiProxyError(err, 'Add photo');
    }
  }),
];

// GET /api/ai/watchlist/persons/:personId/photos/:photoId → one stored photo.
// Read-gated like the avatar: the strip is shown wherever a person is listed.
const getPersonPhotoById = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const upstreamRes = await axios.get(
      `${AI_BASE}/persons/${personSegment(req.params.personId)}/enrollments/${personSegment(req.params.enrollmentId)}/photo`,
      { headers: proxyHeaders(req), responseType: 'arraybuffer', timeout: 10_000 },
    );
    const claimed = String(upstreamRes.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase();
    res.set('Content-Type', PHOTO_TYPES.has(claimed) ? claimed : 'application/octet-stream');
    res.set('Cache-Control', 'private, max-age=300');
    res.send(Buffer.from(upstreamRes.data));
  } catch (err) {
    throw aiProxyError(err, 'Person photo');
  }
});

// DELETE /api/ai/watchlist/persons/:personId/photos/:photoId → remove one.
// The face service refuses to remove the LAST photo (409): a person with no
// photo is enrolled and unrecognisable, which reads on the page as enrolled
// and working. That refusal passes through with its own sentence.
const deletePersonPhoto = asyncHandler(async (req, res) => {
  if (!AI_BASE) throw new AppError('AI service URL is not configured', 502);
  try {
    const { data } = await axios.delete(
      `${AI_BASE}/persons/${personSegment(req.params.personId)}/enrollments/${personSegment(req.params.enrollmentId)}`,
      { headers: proxyHeaders(req), timeout: 10_000 },
    );
    res.json({ success: true, ...(data && typeof data === 'object' ? data : {}) });
  } catch (err) {
    // The face service's OWN code wins where it sends one -- it says LAST_PHOTO
    // itself. The fallback is here for a 409 that arrives without one, so the
    // page still has something to branch on: on this route a 409 can only mean
    // "that was the only photo".
    if (isAiRefusal(err)) throw aiUploadRefusal(err);
    throw aiProxyError(err, 'Remove photo', { 409: 'PERSON_LAST_PHOTO' });
  }
});

/* ─────────────────── ACTIVITY MONITOR (productivity) ─────────────────── */
// Proxies to the activity-monitor service. That service is single-tenant — its
// store aggregates every monitored camera globally — so WITHOUT the scoping
// below, any account's attendance page showed every other account's people.
// These helpers isolate each response to the caller's OWN cameras:
//   - rows that carry a camera code (crossings.stream, alerts.camera) filter
//     directly against the caller's owned camera set;
//   - rows about a PERSON (attendance.people, activity.people, sessions,
//     history) have no camera field, so we derive the set of people seen on
//     the caller's own cameras from the crossings feed and filter by it.
//     That set is keyed by the person's id wherever the rows carry one; see
//     activityOwnedPeople and ownsPerson for why the id and not the name.
// Scoping fails CLOSED: on any error the caller gets their own (possibly empty)
// view, never the global one.

/** monitorIds (camera codes) owned by the caller's organisation. */
async function activityOwnedCodes(req) {
  const ownerId = req.user.parentUserId || req.user.id;
  const cams = await Camera.findAll({
    where: { userId: ownerId }, attributes: ['monitorId'], raw: true,
  });
  return new Set(cams.map((c) => c.monitorId).filter(Boolean));
}

/**
 * The people seen on the caller's own cameras: their ids, and their names.
 *
 * TWO sets, because a row can arrive carrying either. `person_key` is the
 * person's permanent id, and it is what this scoping is built on now: the set
 * used to hold NAMES ONLY, so two organisations that each employ a Priya
 * Sharma showed each other's Priya -- her arrival time, her hours, and whether
 * she is on site right now, on a stranger's screen. Names are still collected,
 * because rows written before the id existed carry nothing else and would
 * otherwise vanish from their own organisation's page.
 *
 * `ok` says whether the crossings feed could be read at all. Either way the
 * caller sees nobody rather than everybody -- the scoping fails CLOSED -- but
 * "nobody is here" and "we could not work out who is yours" are different
 * sentences, and the page is given the difference so it can say which.
 */
async function activityOwnedPeople(codes) {
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/activity/crossings`, {
      params: { limit: 5000 }, timeout: 8000,
    });
    const keys = new Set();
    const names = new Set();
    for (const r of (data.crossings || [])) {
      if (!r || !codes.has(r.stream)) continue;
      if (r.person_key) keys.add(String(r.person_key));
      if (r.name) names.add(r.name);
    }
    return { keys, names, ok: true };
  } catch {
    // Fail closed: empty sets → the caller sees nothing, not everything.
    return { keys: new Set(), names: new Set(), ok: false };
  }
}

/**
 * Is this row about one of the caller's own people?
 *
 * THE ID DECIDES WHENEVER THE ROW HAS ONE, and the name is not consulted at
 * all in that case. A row carrying somebody else's id is somebody else's row
 * even when the two people are spelled identically, and a row carrying one of
 * ours is ours even when the name on it is stale -- which is what used to make
 * a renamed person disappear from her own page until every feed caught up.
 *
 * No id, only a name: fall back to the name, so rows written before ids
 * existed still reach the organisation that owns them. Neither: the row
 * belongs to nobody. There is nothing tying it to a camera, and keeping it
 * would hand it to every account at once.
 */
function ownsPerson(owned, row, name) {
  if (!row) return false;
  if (row.person_key) return owned.keys.has(String(row.person_key));
  return !!name && owned.names.has(name);
}

/**
 * What a feed adds to its answer when it could not work out whose people these
 * are. Absent on the normal path, so nothing downstream has to read it to
 * behave; present only when the list on screen may be short for a reason the
 * operator cannot see.
 */
const scopeNotice = (owned) => (owned.ok ? {} : { scope_ok: false });

// GET /api/ai/activity/people → per-person totals for today (who / count / minutes)
const activityPeople = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/activity/people`, { timeout: 8000 });
    const owned = await activityOwnedPeople(await activityOwnedCodes(req));
    const people = (data.people || []).filter((p) => ownsPerson(owned, p, p.name));
    res.json({ ...data, people, total: people.length, ...scopeNotice(owned) });
  } catch (err) {
    logger.warn('activity/people proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// GET /api/ai/activity/sessions → completed phone-usage sessions (evidence log)
const activitySessions = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/activity/sessions`, {
      params: { limit: req.query.limit || 100, date: req.query.date },
      timeout: 8000,
    });
    const owned = await activityOwnedPeople(await activityOwnedCodes(req));
    const sessions = (data.sessions || []).filter((s) => ownsPerson(owned, s, s.name));
    res.json({ ...data, sessions, total: sessions.length, ...scopeNotice(owned) });
  } catch (err) {
    logger.warn('activity/sessions proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// GET /api/ai/activity/history → per-person daily totals over the last N days (trends)
const activityHistory = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/activity/history`, {
      params: { days: req.query.days || 7 }, timeout: 8000,
    });
    const owned = await activityOwnedPeople(await activityOwnedCodes(req));
    const people = (data.people || []).filter((p) => ownsPerson(owned, p, p.name));
    res.json({ ...data, people, ...scopeNotice(owned) });
  } catch (err) {
    logger.warn('activity/history proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// GET /api/ai/activity/crossings → complete entry/exit feed (recognised + unknown)
const activityCrossings = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/activity/crossings`, {
      params: { limit: req.query.limit || 200, date: req.query.date }, timeout: 8000,
    });
    const codes = await activityOwnedCodes(req);
    const crossings = (data.crossings || []).filter((r) => codes.has(r.stream));
    res.json({ ...data, crossings, total: crossings.length });
  } catch (err) {
    logger.warn('activity/crossings proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// GET /api/ai/activity/alerts → policy alerts (watchlist / stranger / after-hours) + today's counts
const activityAlerts = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/activity/alerts`, {
      params: { limit: req.query.limit || 100, date: req.query.date, tier: req.query.tier }, timeout: 8000,
    });
    const codes = await activityOwnedCodes(req);
    // Keep alerts on the caller's cameras; keep camera-less alerts only if their
    // subject was seen on an owned camera (never blanket-pass a global alert).
    const owned = await activityOwnedPeople(codes);
    const alerts = (data.alerts || []).filter(
      (a) => (a.camera && codes.has(a.camera)) || (!a.camera && ownsPerson(owned, a, a.subject)),
    );
    res.json({ ...data, alerts, total: alerts.length, ...scopeNotice(owned) });
  } catch (err) {
    logger.warn('activity/alerts proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// POST /api/ai/activity/alerts/:id/ack → mark an alert acknowledged
const activityAckAlert = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.post(`${ACTIVITY_BASE}/activity/alerts/${encodeURIComponent(req.params.id)}/ack`, {}, { timeout: 8000 });
    res.json(data);
  } catch (err) {
    logger.warn('activity/alerts ack proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// POST /api/ai/notify/test-camera-offline → fire a sample camera-offline toast to
// the caller (auto-recovers after 8s) so the real-time notification path can be
// verified without waiting for an actual outage.
const notifyTestCameraOffline = asyncHandler(async (req, res) => {
  const ws = require('../services/ws.service');
  const cam = await Camera.findOne({ where: { userId: req.user.id }, order: [['createdAt', 'DESC']] });
  const monitorId = cam?.monitorId || 'test000000000000000000000000';
  ws.toUser(req.user.id, 'stream.status', {
    monitorId, status: 'offline',
    reason: 'Recorder / NVR unreachable — the site link or NVR appears down',
    reasonCode: 'nvr_unreachable',
  });
  setTimeout(() => ws.toUser(req.user.id, 'stream.status', { monitorId, status: 'online' }), 8000);
  res.json({ ok: true, monitorId, camera: cam?.name || null, note: 'offline toast sent · recovery in 8s' });
});

// ── Real-time person tracker (proxied to activity-monitor's LiveTracker) ──
// GET /api/ai/track/live[?name=] · GET /api/ai/track/graph · POST /api/ai/track/reset
const trackLive = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  const path = req.params.name
    ? `/track/live/${encodeURIComponent(req.params.name)}`
    : '/track/live';
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}${path}`, { timeout: 6000 });
    res.json(data);
  } catch (err) {
    logger.warn('track/live proxy failed', { error: err.message });
    throw new AppError('tracker service unavailable', 502);
  }
});

const trackGraph = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/track/graph`, { timeout: 6000 });
    res.json(data);
  } catch (err) {
    throw new AppError('tracker service unavailable', 502);
  }
});

const trackReset = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.post(`${ACTIVITY_BASE}/track/reset`, {}, { timeout: 6000 });
    res.json(data);
  } catch (err) {
    throw new AppError('tracker service unavailable', 502);
  }
});

// GET /api/ai/activity/events → unified event log (attendance + alerts merged)
const activityEvents = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/activity/events`, {
      params: { types: req.query.types, camera: req.query.camera, name: req.query.name, date: req.query.date, limit: req.query.limit || 300 },
      timeout: 8000,
    });
    // Events are attendance + alerts merged; each carries a camera (or a subject
    // name). Scope to the caller's cameras / owned names.
    const codes = await activityOwnedCodes(req);
    const owned = await activityOwnedPeople(codes);
    const events = (data.events || []).filter(
      (e) => (e.camera && codes.has(e.camera)) || (e.stream && codes.has(e.stream))
        || (!e.camera && !e.stream && ownsPerson(owned, e, e.name || e.subject)),
    );
    res.json({ ...data, events, total: events.length, ...scopeNotice(owned) });
  } catch (err) {
    logger.warn('activity/events proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// GET /api/ai/activity/metrics → detection-funnel health (dedup ratio, recognition rate, sanity)
const activityMetrics = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/activity/metrics`, {
      params: { date: req.query.date }, timeout: 8000,
    });
    // per_camera carries a camera code; scope it to the caller's cameras. The
    // global det_total/det_recog roll-ups are dropped rather than shown, since
    // they count every account's traffic.
    const codes = await activityOwnedCodes(req);
    const perCamera = (data.per_camera || []).filter((c) => codes.has(c.camera));
    res.json({
      ...data,
      per_camera: perCamera,
      det_total: perCamera.reduce((s, c) => s + (c.detections || 0), 0),
      det_recognized: perCamera.reduce((s, c) => s + (c.recognized || 0), 0),
    });
  } catch (err) {
    logger.warn('activity/metrics proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// ── Activity / phone-usage cameras (per-camera, whole-product) ─────────
//
// Phone-usage + seated/working monitoring runs on the cameras the operator
// picks — exactly like person-tracking. The per-camera flag lives in
// settings.ai.activityMonitoring; the activity-monitor is told the FULL desired
// set and reconciles its pose/phone workers at runtime (no restart). Every
// camera is pulled from Stream Service (cam_<monitorId>) — the same path vms_face
// already reads — so enabling it adds NO new NVR pull.

// Build the full activity-enabled camera set and push it to the activity-monitor.
// Best-effort: returns a status object, never throws to the request handler.
// Delegated to services/activityPush.service.js, which re-states this set on
// the reconcile loop as well. `force` because an operator is waiting on the
// answer to their own toggle: the loop's unchanged-set skip must not apply.
async function pushActivityCameras() {
  return require('../services/activityPush.service').pushActivityCameras({ force: true });
}

// POST /api/ai/activity-cameras  { cameraIds:[..], enabled?:bool }
// Turn activity/phone-usage monitoring ON or OFF for one or more cameras, then
// reconcile the activity-monitor to the new set.
const setActivityCameras = asyncHandler(async (req, res) => {
  const enabled = req.body?.enabled !== false; // default true
  const ids = Array.isArray(req.body?.cameraIds) ? req.body.cameraIds : [];
  if (!ids.length) throw new AppError('cameraIds (non-empty array) is required', 400);

  if (enabled) {
    const owned = await Camera.findAll({ where: { id: ids, userId: req.user.id }, attributes: ['id', 'settings'] });
    const turningOn = owned.filter((c) => c.settings?.ai?.activityMonitoring !== true).length;
    await assertAiLicence(req.user.id, 'activity', turningOn);
  }

  const results = [];
  let turnedAiOn = 0;
  for (const id of ids) {
    const camera = await Camera.findOne({ where: { id, userId: req.user.id } });
    if (!camera) { results.push({ id, ok: false, error: 'not found' }); continue; }
    const current = camera.settings || {};
    const now = new Date().toISOString();
    // ON MEANS ON, once somebody has agreed to it. Activity monitoring is
    // gated on the camera's master AI switch (aiFeatureCameras `eligible`), and
    // this toggle is the only switch an operator is given for it -- so a camera
    // used to sit ticked for activity and excluded by the master, analysing
    // nothing, with no page able to say why: the same fault head count had.
    //
    // Switching the master on needs consent, like head count. This is a BULK
    // route, so a refusal is per camera and does not fail the batch: the ones
    // that can start do, and the ones that need AI come back flagged for the
    // UI to ask about. Failing all twenty because one needs a question would
    // make the common case hostage to the rare one.
    //
    // Turning activity OFF leaves the master alone: other features hang off it.
    const needsAi = enabled && !isAiEnabled(camera);
    const startAi = needsAi && req.body?.enableAi === true;
    if (needsAi && !startAi) {
      results.push({
        id,
        monitorId: camera.monitorId,
        ok: false,
        needsAi: true,
        name: camera.name,
        error: aiConsentQuestion('monitored for activity', camera.name || 'This camera'),
      });
      continue;
    }
    if (startAi) turnedAiOn += 1;
    const nextAi = {
      ...(startAi ? masterOnForFeature(current.ai, now) : (current.ai || {})),
      activityMonitoring: enabled,
      updatedAt: now,
    };
    await camera.update({ settings: { ...current, ai: nextAi } });
    results.push({
      id, monitorId: camera.monitorId, ok: true, activityMonitoring: enabled, aiTurnedOn: startAi,
    });
  }

  const push = await pushActivityCameras();
  res.json({
    success: true, count: results.length, enabled, data: results, push,
    // Said where the toggle was, because the toggle did more than it said.
    notices: turnedAiOn ? [AI_TURNED_ON_FOR_ACTIVITY] : [],
  });
});

// GET /api/ai/activity-cameras → which cameras are enabled (DB truth) + live
// pipeline status (from the activity-monitor).
const getActivityCameras = asyncHandler(async (req, res) => {
  const cams = await Camera.findAll({
    where: { userId: req.user.id },
    attributes: ['id', 'name', 'monitorId', 'settings'],
    include: [{ model: CameraGroup, as: 'group', attributes: ['id', 'name', 'location'] }],
  });
  const enabled = cams
    .filter((c) => c.settings?.ai?.activityMonitoring === true)
    .map((c) => ({ id: c.id, monitorId: c.monitorId, name: c.name, group: c.group?.name || null }));

  let live = [];
  if (ACTIVITY_BASE) {
    try {
      const { data } = await axios.get(`${ACTIVITY_BASE}/activity/cameras`, { timeout: 5000 });
      live = data?.cameras || [];
    } catch (err) {
      logger.warn('activity cameras status fetch failed', { error: err.message });
    }
  }
  res.json({ success: true, data: { enabled, live } });
});

// GET /api/ai/activity/attendance → who's inside now (name + entry time) + recent in/out
const activityAttendance = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/activity/attendance`, { timeout: 8000 });
    // Attendance people[] carry no camera field, so scope by the people seen
    // on the caller's OWN cameras (derived from crossings). recent[] are
    // crossings and carry a stream code, so scope those directly.
    const codes = await activityOwnedCodes(req);
    const owned = await activityOwnedPeople(codes);
    const people = (data.people || []).filter((p) => ownsPerson(owned, p, p.name));
    const inside = (data.inside || []).filter((p) => ownsPerson(owned, p, p.name));
    const recent = (data.recent || []).filter((r) => codes.has(r.stream));
    // inside_count is recomputed from the FILTERED list: the service's own
    // count is the whole deployment's, and leaving it in place put other
    // organisations' people into this account's "on site now" figure even
    // after their rows had been dropped from the list under it.
    res.json({
      ...data, people, inside, inside_count: inside.length, recent, ...scopeNotice(owned),
    });
  } catch (err) {
    logger.warn('activity/attendance proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// GET /api/ai/activity/line → the drawn in/out line for a stream
const activityGetLine = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    // The activity-monitor keys lines by camera_code and reads the `camera`
    // query param — forward it as such (the SPA passes the monitorId as
    // `stream`/`camera`). Sending `stream=` made it fall back to the default
    // camera and report the wrong (or a null) line.
    const cam = req.query.camera || req.query.stream;
    const { data } = await axios.get(`${ACTIVITY_BASE}/activity/line`, {
      params: { camera: cam, stream: cam }, timeout: 8000,
    });
    res.json(data);
  } catch (err) {
    logger.warn('activity/line get proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// PUT /api/ai/activity/line → save the drawn in/out line
const activitySetLine = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.put(`${ACTIVITY_BASE}/activity/line`, req.body || {}, { timeout: 8000 });
    res.json(data);
  } catch (err) {
    logger.warn('activity/line set proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// GET /api/ai/activity/streams → per-stream live snapshot (people + states + fps)
const activityStreams = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  try {
    const { data } = await axios.get(`${ACTIVITY_BASE}/streams`, { timeout: 8000 });
    res.json(data);
  } catch (err) {
    logger.warn('activity/streams proxy failed', { error: err.message });
    throw new AppError('activity service unavailable', 502);
  }
});

// GET /api/ai/activity/snapshot/:streamId → latest annotated JPEG (image passthrough).
// 204 when there's no frame yet, so the polling <img> doesn't error-spam.
const activitySnapshot = asyncHandler(async (req, res) => {
  if (!ACTIVITY_BASE) throw new AppError('activity service URL is not configured', 502);
  const streamId = encodeURIComponent(req.params.streamId);
  try {
    const r = await axios.get(`${ACTIVITY_BASE}/snapshot/${streamId}`, {
      responseType: 'arraybuffer', timeout: 8000,
    });
    res.set('Content-Type', r.headers['content-type'] || 'image/jpeg');
    res.set('Cache-Control', 'no-store');
    res.send(Buffer.from(r.data));
  } catch (err) {
    res.status(204).end();
  }
});

/* ─────────────────────── RESTRICTED-ZONE BREACHES ─────────────────────── */
/**
 * The No-entry page and the Activity history table both read
 * `GET /api/ai/events`, which returns at most 200 rows of EVERY type and
 * leaves the filtering to the browser. That route is shared, so it stays as
 * it is — but it cannot answer "every breach this week": on a busy account
 * the 200 newest events are face detections and not one intrusion survives.
 *
 * These two endpoints ask the narrow question in SQL instead: `ai_events`
 * rows of type zone.intrusion only, for the calling account only, with every
 * filter and the shift pushed into the query, a true total from the database,
 * and an export that streams the whole range with no row cap.
 */

/** "YYYY-MM-DD HH:mm:ss" in IST — the clock the site runs on. */
function istStamp(v) {
  const ms = v instanceof Date ? v.getTime() : new Date(v).getTime();
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + IST_OFFSET_MS).toISOString().replace('T', ' ').slice(0, 19);
}

// "3 persons" is what the engine writes when it has no identity to report. It
// is a head count, already its own column, so it does not belong under Names.
const GENERATED_NAME = /^\s*\d+\s+persons?\s*$/i;

/**
 * The identities on a breach, if the engine recognised any.
 *
 * `payload.names` is the zone engine's own list — the people it matched in the
 * frame that fired the alert, and nobody else (zoneIntrusion.service). The
 * other fields are read for rows written before that list existed.
 */
function namesOf(payload = {}) {
  const raw = payload.names ?? payload.matchedNames ?? payload.matchedName
    ?? payload.personName ?? payload.person_name;
  const list = (Array.isArray(raw) ? raw : [raw])
    .map((n) => (n === null || n === undefined ? '' : String(n).trim()))
    .filter((n) => n && !GENERATED_NAME.test(n) && !/^unknown$/i.test(n));
  return [...new Set(list)];
}

/** Intruders in the frame the detector could not put a name to. */
function unidentifiedOf(payload = {}) {
  const n = Number(payload.unidentified);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * The Names cell, in words: who was recognised, then how many were not.
 *
 * A row from before the engine recorded names has neither list nor tally, so
 * the head count is the whole of what is known — printing an empty cell there
 * would read as "nobody", which is the opposite of the truth. Mirrors
 * intruderText in frontend/src/modules/event-log/eventlog/intruders.js.
 */
function peopleText(payload = {}) {
  const names = namesOf(payload);
  const unknown = unidentifiedOf(payload);
  if (names.length && unknown) return `${names.join(', ')} + ${unknown} unidentified`;
  if (names.length) return names.join(', ');
  if (unknown) return `${unknown} unidentified`;
  const count = Number(payload.count);
  if (Number.isFinite(count) && count > 0) return `${count} ${count === 1 ? 'person' : 'people'}`;
  return '';
}

/** One breach as the table and the CSV need it, from the stored row. */
function breachRow(e, cameraNames) {
  const payload = e.payload || {};
  // The AI forwarder ships its MinIO crop inside the payload; the UI reads the
  // top-level snapshot_uri. Lift it, exactly as listEvents does.
  if (!e.snapshotKey && !e.snapshot_uri) {
    e.snapshot_uri = payload.snapshotUri || payload.snapshot_uri || null;
  }
  const count = Number(payload.count);
  return {
    ...e,
    zoneId: payload.zoneId ?? null,
    zoneName: payload.zoneName ?? null,
    cameraName: cameraNames[e.monitorId] || e.monitorId || 'Unknown camera',
    peopleCount: Number.isFinite(count) ? count : null,
    names: namesOf(payload),
    unidentified: unidentifiedOf(payload),
    // The one phrasing of "who was in there", so the table, the CSV and the
    // PDF cannot word the same breach three ways.
    peopleText: peopleText(payload),
    // open → acknowledged → resolved, from the server. It used to be read
    // out of the operator's own localStorage, so two people looking at the
    // same breach saw two different states.
    status: breachStatus(e),
  };
}

/** The state of a breach: seen, dealt with, or neither. */
const breachStatus = (e) => (e.resolvedAt ? 'resolved' : e.acknowledgedAt ? 'acknowledged' : 'open');

/**
 * monitorId → camera name, for this account only. With no `monitorIds` it
 * loads every camera the account owns: an export names a camera on every row
 * and must not turn into one lookup per row.
 */
async function cameraNameMap(userId, monitorIds) {
  const where = { userId };
  if (monitorIds) {
    const ids = [...new Set(monitorIds.filter(Boolean))];
    if (!ids.length) return {};
    where.monitorId = ids;
  }
  const cams = await Camera.findAll({ where, attributes: ['monitorId', 'name'], raw: true });
  const out = {};
  for (const c of cams) if (c.monitorId) out[c.monitorId] = c.name;
  return out;
}

/** The zone's name for the CSV header, when the export is filtered to one. */
async function zoneLabel(userId, zoneId) {
  try {
    const { RestrictedZone } = require('../models');
    const z = await RestrictedZone.findOne({
      where: { id: zoneId, userId }, attributes: ['name'], raw: true,
    });
    return z?.name || null;
  } catch (err) {
    logger.warn('zone name lookup failed for export header', { error: err.message });
    return null;
  }
}

const listZoneBreaches = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { sequelize } = AIEvent;
  const { where, filters } = buildZoneBreachWhere({
    userId, query: req.query, escape: (v) => sequelize.escape(v),
  });

  const { rows, count } = await AIEvent.findAndCountAll({
    where,
    // id breaks ties so a page boundary inside one second is stable.
    order: [['ts', 'DESC'], ['id', 'DESC']],
    limit: filters.pageSize,
    offset: (filters.page - 1) * filters.pageSize,
  });

  const cameraNames = await cameraNameMap(userId, rows.map((r) => r.monitorId));
  const total = Number(count) || 0;

  res.json({
    success: true,
    data: rows.map((row) => breachRow(row.toJSON(), cameraNames)),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
      hasMore: filters.page * filters.pageSize < total,
    },
    filters,
  });
});

/**
 * POST /api/ai/zone-breaches/:id/resolve
 *
 * Close a breach out. Scoped to the caller's own rows and to the types these
 * endpoints serve, so a breach id from another organisation is a 404 and not a
 * 403 — there is nothing to tell them about.
 *
 * BOTH KINDS, because the page shows both: an over-capacity row is resolved by
 * the same button on the same table as an entry breach. Pinned to one type,
 * this answered 404 for every capacity row the moment they became visible —
 * a button that looks identical to the one beside it and cannot work.
 *
 * Acknowledging comes first when it has not happened: "resolved but nobody
 * ever looked at it" is not a state the log should be able to show, and the
 * page used to have to make two calls to avoid it.
 */
const resolveZoneBreach = asyncHandler(async (req, res) => {
  const row = await AIEvent.findOne({
    where: {
      id: req.params.id,
      userId: req.user.id,
      eventType: { [Op.in]: BREACH_EVENT_TYPES },
    },
  });
  if (!row) throw new AppError('Breach not found.', 404);

  const now = new Date();
  // Already resolved: say who did it and when, rather than overwriting their
  // name with the name of whoever clicked second.
  if (!row.resolvedAt) {
    await row.update({
      acknowledgedAt: row.acknowledgedAt || now,
      acknowledgedBy: row.acknowledgedBy || req.user.id,
      resolvedAt: now,
      resolvedBy: req.user.id,
    });
  }

  const cameraNames = await cameraNameMap(req.user.id, [row.monitorId]);
  res.json({ success: true, data: breachRow(row.toJSON(), cameraNames) });
});

/**
 * GET /api/ai/zone-breaches/trends
 *
 * Peak hours and the most-affected cameras over the SAME filters as the list.
 *
 * Computed in SQL over every matching row, not in the browser over the page
 * it happens to be holding: the table pages on the server, so a panel built
 * from the rows in hand described 25 breaches while the heading said 500.
 * Hours are the IST hour of the day, the same shift to local time the shift
 * filter applies.
 */
const TOP_CAMERAS = 6;

const zoneBreachTrends = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { sequelize } = AIEvent;
  const { where, filters } = buildZoneBreachWhere({
    userId, query: req.query, escape: (v) => sequelize.escape(v),
  });

  const hourExpr = literal('HOUR(`ts` + INTERVAL 330 MINUTE)');
  const [hourRows, cameraRows, total] = await Promise.all([
    AIEvent.findAll({
      where,
      attributes: [[hourExpr, 'hour'], [fn('COUNT', col('id')), 'count']],
      group: [hourExpr],
      raw: true,
    }),
    AIEvent.findAll({
      where,
      attributes: ['monitorId', [fn('COUNT', col('id')), 'count']],
      group: ['monitorId'],
      order: [[literal('count'), 'DESC']],
      limit: TOP_CAMERAS,
      raw: true,
    }),
    AIEvent.count({ where }),
  ]);

  // Every hour of the day, including the quiet ones — the chart draws 24 bars
  // and a missing hour must read as zero, not as a gap.
  const hours = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    count: 0,
  }));
  for (const r of hourRows) {
    const h = Number(r.hour);
    if (Number.isInteger(h) && h >= 0 && h < 24) hours[h].count = Number(r.count) || 0;
  }
  const peak = hours.reduce((best, h) => (h.count > best.count ? h : best), hours[0]);

  const cameraNames = await cameraNameMap(userId, cameraRows.map((r) => r.monitorId));

  res.json({
    success: true,
    data: {
      total,
      hours,
      peak: peak.count ? peak : null,
      topCameras: cameraRows.map((r) => ({
        id: r.monitorId,
        monitorId: r.monitorId,
        name: cameraNames[r.monitorId] || r.monitorId || 'Unknown camera',
        count: Number(r.count) || 0,
      })),
    },
    filters,
  });
});

/* ── CSV ── */

const BREACH_CSV_COLUMNS = [
  'Time (IST)', 'Zone', 'Camera', 'People count', 'Names', 'Severity', 'Status',
];

// A cell opening with one of these is a formula to Excel, Sheets and Numbers:
// `=HYPERLINK(...)` or `@SUM(...)` in a camera name becomes executable the
// moment an operator opens the export. Prefixing an apostrophe makes it text.
const CSV_FORMULA_LEAD = /^[=+\-@\t\r]/;

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = CSV_FORMULA_LEAD.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

const csvLine = (cells) => `${cells.map(csvCell).join(',')}\r\n`;

/**
 * What each kind of export is called, in the file and in its name.
 *
 * The kind is in the TITLE LINE and in the FILENAME, not only in the rows. A
 * saved CSV of over-capacity events is indistinguishable from one of entry
 * breaches once it is in somebody's downloads folder -- same columns, same
 * severities, same shape -- and the two take different actions, so a file that
 * does not say which it is can be acted on wrongly months later.
 */
const BREACH_CSV_KIND = {
  entry: { title: 'Drishyam - restricted-zone breaches', rows: 'Entry breaches', file: 'zone-breaches' },
  capacity: { title: 'Drishyam - zones over capacity', rows: 'Over capacity', file: 'zone-over-capacity' },
};

const csvKind = (filters) => BREACH_CSV_KIND[filters.kind] || BREACH_CSV_KIND.entry;

/** What this file covers, so a saved export can still be read months later. */
function breachCsvHeader(filters, cameraNames, zoneName) {
  const from = filters.since === null ? 'earliest recorded' : istStamp(filters.since);
  const to = filters.until === null ? 'now' : istStamp(filters.until);
  const cameras = filters.monitorIds.length
    ? filters.monitorIds.map((id) => cameraNames[id] || id).join(', ')
    : 'All cameras';
  const kind = csvKind(filters);
  return [
    [kind.title],
    ['Rows', kind.rows],
    ['Date range (IST)', `${from} to ${to}`],
    ['Shift', SHIFT_LABELS[filters.shift] || 'All shifts'],
    ['Zone', zoneName || filters.zoneId || 'All zones'],
    ['Cameras', cameras],
    ['Severity', filters.severity || 'All severities'],
    ['Status', filters.status || 'All statuses'],
    ['Search', filters.q || '-'],
    ['Exported (IST)', istStamp(Date.now())],
    [],
  ].map(csvLine).join('');
}

function csvFilename(filters) {
  const day = (ms) => (ms === null ? 'start' : istStamp(ms).slice(0, 10));
  return `${csvKind(filters).file}_${day(filters.since)}_${filters.until === null ? 'now' : day(filters.until)}.csv`;
}

/**
 * Write one chunk, waiting for the socket to drain when it is full. Without
 * this the whole range would queue in the process's memory, which is the one
 * thing an uncapped export must not do.
 */
function writeChunk(res, chunk) {
  if (res.write(chunk)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      res.removeListener('drain', done);
      res.removeListener('close', done);
      resolve();
    };
    res.once('drain', done);
    res.once('close', done);   // client gave up: stop waiting, never hang
  });
}

// Rows per query. Big enough that a 500-breach range is one or two round
// trips, small enough that only this many rows are ever held at once.
const BREACH_EXPORT_BATCH = 500;

const exportZoneBreaches = asyncHandler(async (req, res) => {
  const format = String(req.query.format || 'csv').trim().toLowerCase();
  if (format !== 'csv') throw new AppError('Only format=csv is supported.', 400);

  const userId = req.user.id;
  const { sequelize } = AIEvent;
  const { where, filters } = buildZoneBreachWhere({
    userId, query: req.query, escape: (v) => sequelize.escape(v),
  });

  const cameraNames = await cameraNameMap(userId);
  const zoneName = filters.zoneId ? await zoneLabel(userId, filters.zoneId) : null;

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${csvFilename(filters)}"`);
  res.setHeader('Cache-Control', 'private, no-store');

  // Excel reads a CSV in the machine's ANSI codepage unless it sees the BOM,
  // which turns every non-ASCII zone or person name into mojibake.
  await writeChunk(res, '﻿');
  await writeChunk(res, breachCsvHeader(filters, cameraNames, zoneName));
  await writeChunk(res, csvLine(BREACH_CSV_COLUMNS));

  let cursor = null;
  let written = 0;
  try {
    for (;;) {
      if (res.destroyed || res.writableEnded) break;
      // Keyset, not OFFSET: batch 20 of a long range costs the same as batch 1.
      const rows = await AIEvent.findAll({
        where: withZoneBreachCursor(where, cursor),
        order: [['ts', 'DESC'], ['id', 'DESC']],
        limit: BREACH_EXPORT_BATCH,
      });
      if (!rows.length) break;

      let chunk = '';
      for (const row of rows) {
        const r = breachRow(row.toJSON(), cameraNames);
        chunk += csvLine([
          istStamp(r.ts),
          r.zoneName || '',
          r.cameraName,
          r.peopleCount === null ? '' : r.peopleCount,
          r.peopleText,
          r.severity || '',
          r.status,
        ]);
      }
      await writeChunk(res, chunk);
      written += rows.length;

      const last = rows[rows.length - 1];
      cursor = { ts: last.ts, id: last.id };
      if (rows.length < BREACH_EXPORT_BATCH) break;
    }
    logger.info('zone-breach CSV exported', { userId, rows: written });
  } catch (err) {
    // The status line left with the first byte, so there is no error code to
    // return. Say so inside the file rather than truncate it silently.
    logger.error('zone-breach CSV export failed mid-stream', { error: err.message, written });
    await writeChunk(res, csvLine([
      `Export failed after ${written} rows - this file is incomplete. Please retry.`,
    ]));
  }
  res.end();
});

module.exports = {
  // Not a route, and no longer defined here -- it lives in utils/zoneSanitise,
  // re-exported so the tests that reach for it through the controller keep
  // reading the function this endpoint actually calls.
  //
  // Exported so the contract between the zone editor and the head-count
  // detector can be tested across the boundary: the editor builds the
  // polygons, this validates them, the detector parses what survives. Every
  // bug in this feature has lived in a boundary like that one, invisible to a
  // green suite on either side -- see contracts/headcount-camera-row.json.
  sanitiseZones,
  // Not a route either. Exported so the OTHER half of a stored field can be
  // tested: this is the shape every camera GET returns, and a field that
  // survives the write and not the read is worse than one that never existed
  // -- the editor would keep sending it and every screen would keep seeing a
  // zone that has no kind.
  serializeAiCamera,
  listEvents,
  listZoneBreaches,
  exportZoneBreaches,
  resolveZoneBreach,
  zoneBreachTrends,
  eventHistogram,
  getReport,
  getSnapshotUrl,
  activityPeople,
  activitySessions,
  activityHistory,
  activityAttendance,
  activityCrossings,
  activityAlerts,
  activityAckAlert,
  activityMetrics,
  activityEvents,
  trackLive,
  trackGraph,
  trackReset,
  setActivityCameras,
  pushActivityCameras, // used by the admin console when it switches activity off on excess cameras
  getActivityCameras,
  notifyTestCameraOffline,
  activityGetLine,
  activitySetLine,
  activityStreams,
  activitySnapshot,
  acknowledgeEvent,
  resolveEvent,
  assignEvent,
  listAssignees,
  uploadFace,
  deleteFace,
  listFaceLearningSamples,
  approveFaceLearningSample,
  rejectFaceLearningSample,
  getFaceLearningSnapshot,
  peopleCount,
  footfallCameras,
  footfallTimeseries,
  footfallGetConfig,
  footfallPutConfig,
  footfallExportCsv,
  enhanceFace,
  listCameraMapping,
  updateCameraMapping,
  listCameraAiSettings,
  updateCameraSettings,
  setCameraHeadcount,
  setPersonTrackerCameras,
  updateCameraAiLifecycle,
  handleUploadDataset,
  initChunkedDataset,
  uploadDatasetChunk,
  completeChunkedDataset,
  listDatasets,
  listWatchlist,
  searchPersonnel,
  journeyMap,
  updatePerson,
  getPersonPhoto,
  deletePersonById,
  listPersonPhotos,
  addPersonPhoto,
  getPersonPhotoById,
  deletePersonPhoto,
  // Exported so the category rule can be read on its own: it is a mapping
  // with three ways to mean "not set", and the route around it needs an S3
  // bucket to exercise.
  datasetRole,
  finalizeDataset,
  // Exported for the alert-severity tests: the watch-level split lives inside
  // it, and the mirror that calls it talks to a live face service.
  normalizeVmsFaceEvent,
};
