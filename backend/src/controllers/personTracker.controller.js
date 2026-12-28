// Journey proxy controller (formerly the person-tracker proxy).
//
// CENTRALIZED: the forensic journey engine now lives in smart-cam-ai under
// /journey/* (it absorbed the standalone person-tracker service). The backend
// keeps the same /api/person-tracker/* surface (so the SPA is unchanged) but
// forwards upstream to smart-cam-ai. Auth: X-Service-Token + the operator id
// header (smart-cam-ai resolves the tenant from it, or dev-bypass → default).
// See docs/JOURNEY_CENTRALIZATION.md.
const axios = require('axios');
const multer = require('multer');
const FormData = require('form-data');

const asyncHandler = require('../middleware/asyncHandler');
const validate = require('../middleware/validate');
const ptValidation = require('../validations/personTracker.validation');
const AppError = require('../utils/AppError');
const logger = require('../config/logger');
const { aiAuthHeader } = require('../utils/aiTenant');
const { Camera, CameraGroup, Site } = require('../models');

// In-memory multipart upload — same pattern as the AI face-enhance route.
// 10 MB cap: face photos are kilobytes, not megabytes; this is a generous
// safety net against a wedged client that streams junk.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const BASE_URL = process.env.AI_SERVICE_URL || 'http://smart-cam-ai:8001';
const SERVICE_TOKEN = process.env.AI_SERVICE_TOKEN || process.env.PERSON_TRACKER_SERVICE_TOKEN || '';

// Shared axios instance — connection-pooling matters for the polling
// pattern (`GET /journey/stitch/:id` every 2-3s while a job renders).
const ptaxios = axios.create({
  baseURL: BASE_URL,
  timeout: 60_000,
  headers: SERVICE_TOKEN ? { 'X-Service-Token': SERVICE_TOKEN } : {},
});

// Per-request operator header so smart-cam-ai can attribute the journey to the
// authenticated user (matches ai.controller's aiOperatorHeaders pattern).
// Per-request headers so smart-cam-ai scopes the journey to the caller's ORG
// tenant (Authorization JWT) and attributes it to the user. Applied to EVERY
// journey call so search/cluster/stitch/status all resolve the same tenant —
// a job created under one tenant must be fetched under the same one.
const opHeaders = (req) => ({
  ...aiAuthHeader(req.user),
  'X-User-Id': String(req.user?.id || ''),
  'X-Operator-Id': String(req.user?.id || ''),
});

// Cameras the operator enabled for journey tracking (per-camera
// settings.ai.journeyMapping, set in Camera Setup → AI Detection). Returns the
// enabled monitor_ids + whether ANY were turned off, so the journey search only
// scopes when the operator has actually disabled some (avoids over-filtering
// when camera lists are merely out of sync).
async function journeyEnabledCodes(userId) {
  // Scope to THIS operator's cameras — the AI's Postgres camera table holds
  // extra/stale rows (decommissioned + other-tenant cameras) whose codes leak
  // into unscoped results with wrong names. Restricting to the operator's real
  // monitor_ids is also what keeps names resolvable in MySQL.
  const where = userId ? { userId } : {};
  const cams = await Camera.findAll({ where, attributes: ['monitorId', 'settings'] });
  const codes = [];
  let disabled = 0;
  for (const c of cams) {
    const jm = c.settings?.ai?.journeyMapping;
    if (jm === false) { disabled += 1; continue; }
    if (c.monitorId) codes.push(c.monitorId);
  }
  return { codes, someDisabled: disabled > 0 };
}

// Where a camera's name belongs on a journey row. `camera_name` is what the
// cards and tables read; `label` is what the route map prints on a stop and
// splits into "<place> - CAM 03". Both are written from the SAME value so the
// two can never disagree about which camera an operator is looking at.
const NAME_FIELDS = ['camera_name', 'label'];
// map.json names its stops `name` (the Leaflet pin's title) and nothing reads
// `label` there.
const MAP_NAME_FIELDS = ['name', 'camera_name'];

/**
 * Put the camera's REAL name on every journey row, or no name at all.
 *
 * The AI service keeps its own camera table and fills it in itself: switching
 * AI on for a monitor creates a row with the monitor id in both the code and
 * the name column, and nothing ever updates the name. So the AI has never had
 * a camera's name to give us — it used to answer with "Camera 01", "Camera 02"
 * numbered per response, and this function used to fall back to the monitor id
 * itself. A 24-character key is not an answer to "which camera was that", and
 * it travelled into exported reports.
 *
 * The name lives in THIS database, so it is resolved here, where the answer
 * leaves, on the one key both sides share: monitor_id.
 *
 * Three rules, each of which has to hold or the name is worse than none:
 *
 *   1. ONE query per response, over `monitorId IN (...)`. A journey is dozens
 *      of stops; a query per stop makes the page's cost grow with how far the
 *      person walked.
 *   2. SCOPED TO THE CALLER. monitor_id is unique per user, not globally (the
 *      unique index on `cameras` is user_id + monitor_id), so two accounts can
 *      legitimately hold the same id. An unscoped join hands one tenant the
 *      other's camera name, which is a disclosure, not a cosmetic bug.
 *   3. A camera this account no longer has gets NO name: the field is removed,
 *      not set to the monitor id and not set to an empty string. An empty
 *      string renders as a blank label, which reads as a camera with no name
 *      rather than as a camera we cannot find; absent makes the page say
 *      "Unnamed camera", which is the truth.
 *
 * The same query also answers WHERE the camera is, as `camera_place`. The
 * place is the camera's group -- the recorder it is a channel of -- or, where
 * that group has been put under a site, the site's name. That chain is not a
 * preference: it is exactly what the person tracker walks on the client
 * (group.siteId -> site name, else the group's own name), and the two screens
 * describe the same sightings. Resolving it any other way here would let one
 * person's two screens print two different places for one sighting.
 *
 * Nothing is written back: the place is read where the answer leaves, from the
 * tables the operator already edits, so re-grouping a camera moves its label
 * with it on the next journey and no stale copy survives anywhere.
 *
 * Mutates `rows` in place. Rows from several arrays of one response (stops and
 * timeline, candidates and blocks) should be passed together in one call so
 * they cost one query between them.
 */
async function attachCameraNames(rows, userId, nameFields = NAME_FIELDS) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object');
  if (!list.length) return;

  // No signed-in account means nothing can be scoped, so nothing may be named:
  // the alternative is an unscoped lookup, i.e. rule 2 broken.
  const codes = userId ? [...new Set(list.map((r) => r.camera_code).filter(Boolean))] : [];

  const found = new Map();
  if (codes.length) {
    const cams = await Camera.findAll({
      where: { userId, monitorId: codes },
      attributes: ['monitorId', 'name'],
      // Where the camera is, in the SAME query as what it is called -- so a
      // journey of forty stops still costs one round trip.
      //
      // `required: false` on both keeps them LEFT joins. A camera on no
      // recorder, and a recorder under no site, must still come back with
      // their names; an inner join would silently drop those cameras and the
      // stop would lose its name as well as its place.
      include: [{
        model: CameraGroup,
        as: 'group',
        attributes: ['name'],
        required: false,
        include: [{ model: Site, as: 'site', attributes: ['name'], required: false }],
      }],
    });
    for (const c of cams) {
      // `name` is NOT NULL on this table, so a row without one is a fake or a
      // half-written record; it is not a name and is not treated as one.
      if (c?.monitorId && c.name) {
        found.set(String(c.monitorId), {
          name: String(c.name),
          // Site first, recorder second, nothing third. A camera nobody has
          // placed gets null here and no field at all below -- not '' and not
          // a placeholder, either of which would read on the page as a place
          // somebody chose.
          place: c.group?.site?.name || c.group?.name || null,
        });
      }
    }
  }

  for (const r of list) {
    const hit = r.camera_code ? found.get(String(r.camera_code)) : null;
    for (const field of nameFields) {
      if (hit) r[field] = hit.name;
      else delete r[field];           // absent, never '' and never the id
    }
    if (hit?.place) r.camera_place = hit.place;
    else delete r.camera_place;
  }
}


// ── POST /api/person-tracker/query ─────────────────────────────────
// Processes the photo once and returns a query_id to search with. Live
// tracking polls search every few seconds; without this the same photo was
// detected, embedded and body-analysed on every poll for the same vector.
const createQuery = [
  upload.single('file'),
  // After multer, not before it. CLAUDE.md asks for validate(schema) wired in
  // the route, but multer runs inside this array: a validate() in the route file
  // would see req.body before the multipart body had been parsed -- an empty
  // object that passes any schema, which looks like validation and is not.
  validate(ptValidation.createQuery),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new AppError('face photo required', 400);
    const fd = new FormData();
    fd.append('file', req.file.buffer, {
      filename: req.file.originalname || 'face.jpg',
      contentType: req.file.mimetype || 'image/jpeg',
    });
    try {
      const { data } = await ptaxios.post('/journey/query', fd, {
        headers: { ...fd.getHeaders(), ...opHeaders(req) },
        maxContentLength: 20 * 1024 * 1024,
        maxBodyLength: 20 * 1024 * 1024,
      });
      res.json(data);
    } catch (err) {
      throw mapUpstreamError(err, 'createQuery');
    }
  }),
];


// ── POST /api/person-tracker/search ────────────────────────────────
// Forwards the multipart photo + optional filters.
const search = [
  upload.single('file'),
  asyncHandler(async (req, res) => {
    // One or the other: a photo, or a query_id standing in for one already
    // processed. Checked here so a request with neither fails with a clear
    // message instead of a 400 from upstream.
    if (!req.file && !req.body?.query_id) {
      throw new AppError('face photo or query_id required', 400);
    }

    const fd = new FormData();
    if (req.file) {
      fd.append('file', req.file.buffer, {
        filename: req.file.originalname || 'face.jpg',
        contentType: req.file.mimetype || 'image/jpeg',
      });
    }
    // group/gap_sec/page/page_size ask smart-cam-ai to cluster the window into
    // blocks server-side. Forwarded, never defaulted here: with none of them the
    // AI returns the flat candidate list live mode reads, so the caller decides.
    const passthrough = [
      'window_start', 'window_end', 'min_similarity', 'camera_ids', 'camera_codes',
      'group', 'gap_sec', 'page', 'page_size', 'query_id',
    ];
    for (const k of passthrough) {
      if (req.body?.[k] != null && req.body[k] !== '') fd.append(k, String(req.body[k]));
    }
    // Respect the per-camera "Journey mapping" toggle: when the operator didn't
    // pick cameras explicitly (no camera_ids/camera_codes), scope the search to
    // journey-enabled cameras (only if some are turned off — else leave = all).
    if (!req.body?.camera_ids && !req.body?.camera_codes) {
      try {
        // ALWAYS scope to the operator's real cameras (not only when some are
        // disabled). This keeps stale/other-tenant cameras in the AI's Postgres
        // out of results — which is what produced wrong camera names.
        const { codes } = await journeyEnabledCodes(req.user?.id);
        if (codes.length) fd.append('camera_codes', codes.join(','));
      } catch (e) {
        logger.warn('journey camera scoping skipped', { err: e.message });
      }
    }
    try {
      const { data } = await ptaxios.post('/journey/search', fd, {
        headers: { ...fd.getHeaders(), ...opHeaders(req) },
        // These two are NOT a pair, whatever the names suggest. In axios on Node
        // maxContentLength caps the RESPONSE we accept and maxBodyLength caps
        // the REQUEST we send. The request here is one photo, so 20 MB is
        // generous. The response is the whole grouped day: the AI service bounds
        // its raw records (JOURNEY_SEARCH_MAX_WIRE_CANDIDATES), and this is the
        // second line of defence behind that — a 20 MB ceiling turned a correct
        // answer from a busy site into a 502 with no results at all, because the
        // reply was thrown away here after it had been built.
        maxContentLength: 64 * 1024 * 1024,
        maxBodyLength: 20 * 1024 * 1024,
      });
      // A grouped response carries blocks as well as the page's raw records,
      // and both are shown with a camera name — name them both, in ONE call so
      // the two arrays share a single camera query.
      await attachCameraNames(
        [...(data?.candidates || []), ...(data?.blocks || [])],
        req.user?.id,
      );
      res.json(data);
    } catch (err) {
      throw mapUpstreamError(err, 'search');
    }
  }),
];


// ── POST /api/person-tracker/sightings/cluster ─────────────────────
const clusterSightings = asyncHandler(async (req, res) => {
  try {
    const { data } = await ptaxios.post('/journey/cluster', req.body || {}, { headers: opHeaders(req) });
    await attachCameraNames(data?.sightings, req.user?.id);
    res.json(data);
  } catch (err) {
    throw mapUpstreamError(err, 'clusterSightings');
  }
});


// ── POST /api/person-tracker/stitch ────────────────────────────────
const createStitchJob = asyncHandler(async (req, res) => {
  try {
    const { data } = await ptaxios.post('/journey/stitch', req.body || {}, { headers: opHeaders(req) });
    res.status(202).json(data);
  } catch (err) {
    throw mapUpstreamError(err, 'createStitchJob');
  }
});


// ── GET /api/person-tracker/stitch/:jobId ──────────────────────────
const getStitchJobStatus = asyncHandler(async (req, res) => {
  try {
    const { data } = await ptaxios.get(`/journey/stitch/${req.params.jobId}`, { headers: opHeaders(req) });
    res.json(data);
  } catch (err) {
    throw mapUpstreamError(err, 'getStitchJobStatus');
  }
});


// ── GET /api/person-tracker/stitch/:jobId/video ────────────────────
// smart-cam-ai now STREAMS the MP4 bytes (it used to 302 to a presigned MinIO
// URL, but the browser can't reach the internal `minio:9000` host — that broke
// both playback and download). We relay the bytes through here, same as the
// snapshot proxy. video/mp4 content-type lets <video> play it inline.
const downloadVideo = asyncHandler(async (req, res) => {
  try {
    const upstream = await ptaxios.get(`/journey/stitch/${req.params.jobId}/video`, {
      headers: opHeaders(req),
      responseType: 'arraybuffer',
      maxContentLength: 250 * 1024 * 1024,
      maxBodyLength: 250 * 1024 * 1024,
      timeout: 120_000,
      validateStatus: (s) => s >= 200 && s < 500,
    });
    if (upstream.status >= 400) return res.status(upstream.status).end();
    res.set('Content-Type', upstream.headers['content-type'] || 'video/mp4');
    res.set('Content-Disposition',
      upstream.headers['content-disposition'] || `inline; filename="journey-${req.params.jobId}.mp4"`);
    res.set('Accept-Ranges', 'bytes');
    res.set('Cache-Control', 'private, max-age=300');
    return res.status(200).send(Buffer.from(upstream.data));
  } catch (err) {
    throw mapUpstreamError(err, 'downloadVideo');
  }
});


// ── GET /api/person-tracker/stitch/:jobId/report.pdf ───────────────
// Same byte-relay as the video (upstream streams the PDF, not a redirect).
const downloadReport = asyncHandler(async (req, res) => {
  try {
    const upstream = await ptaxios.get(`/journey/stitch/${req.params.jobId}/report.pdf`, {
      headers: opHeaders(req),
      responseType: 'arraybuffer',
      maxContentLength: 50 * 1024 * 1024,
      maxBodyLength: 50 * 1024 * 1024,
      validateStatus: (s) => s >= 200 && s < 500,
    });
    if (upstream.status >= 400) return res.status(upstream.status).end();
    res.set('Content-Type', upstream.headers['content-type'] || 'application/pdf');
    res.set('Content-Disposition',
      upstream.headers['content-disposition'] || `inline; filename="journey-${req.params.jobId}.pdf"`);
    res.set('Cache-Control', 'private, max-age=300');
    return res.status(200).send(Buffer.from(upstream.data));
  } catch (err) {
    throw mapUpstreamError(err, 'downloadReport');
  }
});


// ── GET /api/person-tracker/stitch/:jobId/map.json ─────────────────
const getMap = asyncHandler(async (req, res) => {
  try {
    const { data } = await ptaxios.get(`/journey/stitch/${req.params.jobId}/map.json`, { headers: opHeaders(req) });
    // The pins are named here for the same reason the stops are: the AI's own
    // `name` for a camera is the monitor id it filed the row under.
    await attachCameraNames(data?.stops, req.user?.id, MAP_NAME_FIELDS);
    res.json(data);
  } catch (err) {
    throw mapUpstreamError(err, 'getMap');
  }
});


// ── GET /api/person-tracker/snapshot?uri=s3://... ──────────────────
// The sighting cards show the real matched-face crop. upstream streams the
// small image bytes (not a presigned redirect, since the browser can't
// resolve the internal `minio` host). We relay the bytes + content-type.
// A missing/expired crop comes back as a 4xx with no body so the SPA can
// fall back to the placeholder tile without surfacing a hard error.
const getSnapshot = asyncHandler(async (req, res) => {
  const { uri } = req.query;
  if (!uri) throw new AppError('snapshot uri required', 400);
  try {
    const upstream = await ptaxios.get('/journey/snapshot', {
      headers: opHeaders(req),
      params: { uri },
      responseType: 'arraybuffer',
      maxContentLength: 15 * 1024 * 1024,
      validateStatus: (s) => s >= 200 && s < 500,
    });
    if (upstream.status >= 400) {
      return res.status(upstream.status).end();
    }
    res.set('Content-Type', upstream.headers['content-type'] || 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=300');
    return res.status(200).send(Buffer.from(upstream.data));
  } catch (err) {
    throw mapUpstreamError(err, 'getSnapshot');
  }
});


function mapUpstreamError(err, where) {
  const status = err.response?.status || 502;
  const detail = err.response?.data?.detail || err.response?.data?.error || err.message;
  logger.warn('person-tracker proxy failed', { where, status, detail });
  return new AppError(`person-tracker ${where} failed: ${detail}`, status >= 400 && status < 600 ? status : 502);
}


module.exports = {
  // Exported for the /api/ai/journey/map proxy, which answers with the same
  // stops and must name them the same way.
  attachCameraNames,
  createQuery,
  search,
  clusterSightings,
  createStitchJob,
  getStitchJobStatus,
  downloadVideo,
  downloadReport,
  getMap,
  getSnapshot,
};
