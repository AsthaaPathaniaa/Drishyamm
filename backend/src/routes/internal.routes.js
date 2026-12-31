/**
 * internal.routes.js — service-to-service endpoints.
 *
 * Mounted at /api/internal/* with:
 *   - serviceAuth middleware  (X-Service-Token / Bearer)
 *   - large JSON body limit   (event payloads with bbox arrays + thumbnails)
 *   - NO user rate limiter    (AI workers can burst during incidents)
 */

const { Router } = require('express');
const express    = require('express');
const serviceAuth = require('../middleware/serviceAuth');
const asyncHandler = require('../middleware/asyncHandler');
const logger = require('../config/logger');
const { emit, EVENTS } = require('../events/bus');
// The wire shapes an overlay frame can arrive in, and the one place that
// reads them. This route used to read `f.boxes` alone, which the face service
// stopped sending when compact frames became its default -- see utils/
// overlayFrame.js for what that cost.
const { decodeOverlayFrame } = require('../utils/overlayFrame');
const { AIEvent, Camera } = require('../models');
const { zoneGuardCameras, headcountCameras } = require('../services/aiFeatureCameras.service');
const s3Service = require('../services/s3.service');
const streamingService = require('../services/drishyamStreaming.service');
const alertEngine = require('../services/alertEngine');
const { getClient } = require('../config/redis');
const { createOccupancyTracker } = require('../services/occupancyHysteresis');
const { cameraQuality, isUsable } = require('../services/occupancy/quality');
const config = require('../config/env');
// "Is this plate on the list?", asked once per read -- see the two load-bearing
// rules at the top of that file (one indexed query, and exact matches only).
const vehicleWatchlist = require('../services/vehicleWatchlist.service');
const { plateFromPayload } = require('../utils/plateNormalise');

const router = Router();

// Large JSON limit just for this router (default app uses 10kb).
router.use(express.json({ limit: '2mb' }));

// ── Stampede / crowd-crush alert webhook (BEFORE serviceAuth) ─────────────────
// The stempade detector service POSTs plain JSON `{camera, level, score}` on a
// rising edge into HIGH/CRITICAL. It can't set an X-Service-Token header, so we
// authenticate via a `?token=` shared secret instead. Maps the camera NAME to a
// VMS camera, records a crowd.stampede AIEvent, and fans it out to the operator
// (live toast) + the alert engine (email/push).
router.post('/stampede-alert', asyncHandler(async (req, res) => {
  const secret = (config.serviceToken || '').trim();
  if (secret && req.query.token !== secret) return res.status(401).json({ ok: false, error: 'bad token' });

  const { camera, level, score, time_s: timeS } = req.body || {};
  if (!camera || !level) return res.status(400).json({ ok: false, error: 'camera + level required' });

  const cam = await Camera.findOne({ where: { name: camera }, attributes: ['id', 'userId', 'monitorId', 'name'] });
  if (!cam) { logger.warn('stampede alert: unknown camera', { camera }); return res.json({ ok: true, skipped: 'unknown camera' }); }

  const severity = String(level).toUpperCase() === 'CRITICAL' ? 'critical' : 'warning';
  const row = await AIEvent.create({
    userId: cam.userId, cameraId: cam.id, monitorId: cam.monitorId,
    eventType: 'crowd.stampede', severity, ts: new Date(),
    confidence: Number(score) || null,
    payload: { detector: 'stampede', level: String(level), score: Number(score) || null, time_s: timeS ?? null, camera_name: cam.name },
  });
  const pushed = row.toJSON();
  emit(EVENTS.AI_EVENT_DETECTED, { event: pushed, userId: cam.userId });
  alertEngine.maybeAlert(pushed).catch(() => {});
  logger.warn('STAMPEDE alert', { camera: cam.name, level, severity, score });
  res.json({ ok: true, id: row.id });
}));

// All routes below require the service token.
router.use(serviceAuth);

// ── Health (lets AI worker probe whether the backend is up + token is valid) ──
router.get('/health', (_req, res) => {
  res.json({ ok: true, ts: new Date().toISOString() });
});

// ── AI event ingest ──────────────────────────────────────────────────────────
//
// Body (smart-cam-ai EventDispatcher):
//   {
//     userId, monitorId, cameraId?, eventType, severity, ts,
//     bbox?:[x1,y1,x2,y2], trackId?, confidence?, payload?, snapshot?:base64
//   }
router.post('/ai/events', asyncHandler(async (req, res) => {
  const evt = req.body || {};

  if (!evt.userId || !evt.monitorId || !evt.eventType) {
    return res.status(400).json({ ok: false, error: 'userId, monitorId, eventType required' });
  }

  // Resolve cameraId if the worker didn't supply one (the cameras endpoint
  // does, but defending against drift)
  let cameraId = evt.cameraId || null;
  if (!cameraId) {
    const cam = await Camera.findOne({
      where: { userId: evt.userId, monitorId: evt.monitorId },
      attributes: ['id'],
    });
    cameraId = cam?.id || null;
  }

  // ── Persist-path dedup (framework §8 P0-1) ──────────────────────────────────
  // Fold repeated same-identity events into ONE open ai_events row instead of
  // inserting one per detection, so the Alerts LIST matches the (already-deduped)
  // notifications. Keyed on the identity ladder (personId ?? spatial-cell), never
  // the volatile trackId. Only warning/critical events are folded — info footfall
  // / metric ticks pass straight through so trend counts stay accurate. A new
  // episode (or Redis down) inserts as before.
  const dedupable = evt.severity === 'warning' || evt.severity === 'critical';
  let slot = { create: true, key: null };
  if (dedupable) {
    slot = await alertEngine.claimEventRow({
      userId: evt.userId, monitorId: evt.monitorId, eventType: evt.eventType,
      payload: evt.payload, bbox: evt.bbox,
    });
    if (!slot.create && slot.rowId) {
      try {
        const open = await AIEvent.findByPk(slot.rowId);
        if (open) {
          const payload = { ...(open.payload || {}) };
          payload.count = (Number(payload.count) || 1) + 1;
          payload.lastSeenTs = new Date().toISOString();
          await open.update({ payload, confidence: evt.confidence ?? open.confidence });
          return res.status(202).json({ ok: true, id: open.id, deduped: true });
        }
        // open row vanished (retention purge) → fall through and insert fresh
      } catch (e) {
        logger.warn('ai event dedup-update failed, inserting new row', { error: e.message });
      }
    }
  }

  // Upload snapshot to S3 first (best-effort — never fail ingest if S3 hiccups)
  let snapshotKey = null;
  if (evt.snapshot) {
    try {
      const buf = Buffer.from(evt.snapshot, 'base64');
      const ts  = new Date(evt.ts || Date.now()).toISOString().replace(/[:.]/g, '-');
      snapshotKey = `ai/events/${evt.userId}/${evt.monitorId}/${ts}.jpg`;
      await s3Service.putObject(snapshotKey, buf, 'image/jpeg');
    } catch (err) {
      logger.warn('snapshot upload failed (non-fatal)', { error: err.message });
      snapshotKey = null;
    }
  }

  const row = await AIEvent.create({
    userId:     evt.userId,
    cameraId,
    monitorId:  evt.monitorId,
    eventType:  evt.eventType,
    severity:   evt.severity || 'info',
    ts:         evt.ts ? new Date(evt.ts) : new Date(),
    bbox:       evt.bbox || null,
    trackId:    evt.trackId || null,
    confidence: evt.confidence ?? null,
    payload:    evt.payload || null,
    snapshotKey,
  });

  // Register this row as the open episode so subsequent detections fold into it.
  if (dedupable) await alertEngine.markOpenRow(slot.key, row.id);

  const pushed = row.toJSON();
  // Don't ship the snapshot bytes back — frontend fetches a signed URL on demand
  delete pushed.snapshot;

  // Fanout to in-process subscribers — ws.service forwards to that user's room
  emit(EVENTS.AI_EVENT_DETECTED, { event: pushed, userId: evt.userId });

  // Best-effort mobile push for meaningful events (warning/critical, deduped).
  // Never block or fail ingest on push problems.
  alertEngine.maybeAlert(pushed).catch(() => {});

  // A plate read is also a question: is this vehicle one we were told to watch?
  // Awaited, not fired and forgotten, so the alert is on the Alerts page by the
  // time the AI worker's POST returns -- the operator watching the gate should
  // not see the read appear and the alert arrive a beat later. It can never
  // fail the read: see maybeVehicleWatchlistHit.
  await maybeVehicleWatchlistHit(evt, row);

  res.status(202).json({ ok: true, id: row.id });
}));

// ── Vehicle watchlist: a read that matches a plate somebody put on the list ───
//
// Which event types MAY carry a plate. The two the Vehicle pages already read
// (frontend modules/vehicle/vehicle-data.js READ_TYPES) plus `anpr.plate`,
// which the report vocabulary already names (services/reportPdf/vocabulary.js)
// and which some producers emit instead of `vehicle.lpr`.
//
// `vehicle.detected` is in the set although most of those events have no OCR at
// all: the check costs nothing when the payload has no plate (plateFromPayload
// returns null and this returns immediately), and leaving it out would mean a
// producer that puts the plate on a detection event is never checked.
//
// A type missing from this set is a camera whose reads are recorded and never
// compared with the watchlist -- the quiet way this feature stops working, with
// no error anywhere. Anything added to READ_TYPES there belongs here too.
const PLATE_EVENT_TYPES = new Set(['vehicle.lpr', 'anpr.plate', 'vehicle.detected']);

/**
 * Raise a `vehicle.watchlist` alert when a stored read matches the list.
 *
 * ORDER MATTERS. The read is already in the database by the time this runs, and
 * that is deliberate: requirement five of this feature is that the read is
 * recorded AS USUAL whatever the watchlist says. A near miss, a plate nobody
 * listed, a watchlist lookup that throws -- all of them leave the plate read
 * intact on the Vehicle pages. Losing an alert is bad; losing the evidence that
 * the vehicle was ever there is worse, and it is the evidence that gets asked
 * for in a review.
 *
 * The hit is a SECOND row, not a re-grading of the first. The read happened and
 * is a fact about a vehicle passing a camera; the hit is a task for somebody,
 * and the two belong on different screens (the AI Feed and Alerts respectively
 * -- see the surface registry in frontend event-model.js). Promoting the read's
 * own severity would have moved the plate read itself off the Vehicle pages'
 * info stream and onto the alert list, so every ordinary read of a watched
 * vehicle would vanish from the record it belongs in.
 *
 * @param {object} evt  the ingest body, for userId / monitorId / ts
 * @param {object} row  the AIEvent row the read was stored as
 */
async function maybeVehicleWatchlistHit(evt, row) {
  try {
    if (!PLATE_EVENT_TYPES.has(String(evt.eventType || '').toLowerCase())) return;
    const plate = plateFromPayload(evt.payload);
    if (!plate) return;   // a vehicle detected without OCR -- nothing to match

    // THE one query per read. Exact match only: a plate one character away from
    // a watchlisted one is a different vehicle until a person says otherwise.
    const hit = await vehicleWatchlist.matchPlate({ userId: evt.userId, plate });
    if (!hit) return;

    const payload = {
      plate,
      watchLevel: hit.watchLevel,
      // WHY this vehicle is watched, carried so the operator reading the alert
      // knows what they are walking into. The owner note is NOT carried: it is
      // free text about a named keeper, and an alert is read by whoever is
      // standing at the gate.
      reason: hit.reason,
      watchlistId: hit.id,
      // The read this came from, so the alert can be opened against the picture
      // and the Vehicle pages' record of the same moment.
      readEventId: row.id,
      readEventType: row.eventType,
      // The dedup subject (alertEngine persistSubjectFor reads personId): one
      // open row per VEHICLE.
      personId: `plate:${plate}`,
      matchedName: plate,
    };

    // ONE ALERT PER VEHICLE PER EPISODE, not one per read.
    //
    // This is the same fold the main ingest path above applies to warning and
    // critical events, and this hook needs it more than anything else does: a
    // car waiting at a barrier produces a plate read roughly every second, and
    // every one of those reads matches. Without the claim below, two minutes at
    // a gate is a hundred and twenty identical alerts, the operator stops
    // reading the list, and the next real one is missed. With it, the episode is
    // one row whose `count` climbs while the car is still there.
    //
    // Keyed on the PLATE and not the trackId, because the tracker loses and
    // re-acquires a stationary vehicle and each re-acquisition is a new track
    // id -- which would restart the alert it was meant to fold.
    const slot = await alertEngine.claimEventRow({
      userId: evt.userId, monitorId: evt.monitorId, eventType: 'vehicle.watchlist',
      payload, bbox: evt.bbox,
    });
    if (!slot.create && slot.rowId) {
      const open = await AIEvent.findByPk(slot.rowId);
      if (open) {
        const merged = { ...(open.payload || {}) };
        merged.count = (Number(merged.count) || 1) + 1;
        merged.lastSeenTs = new Date().toISOString();
        // The newest read, so opening the alert lands on the latest picture of
        // the vehicle rather than the one from when it arrived.
        merged.readEventId = row.id;
        await open.update({ payload: merged });
        return;
      }
      // open row vanished (retention purge) -> fall through and insert fresh
    }

    const alertRow = await AIEvent.create({
      userId: evt.userId,
      cameraId: row.cameraId,
      monitorId: evt.monitorId,
      eventType: 'vehicle.watchlist',
      // critical, which the browser reads as severity `high`. Not a copy of the
      // read's own severity (`info`): the read is routine, being told to watch
      // this vehicle is not.
      severity: 'critical',
      ts: row.ts,
      bbox: evt.bbox || null,
      trackId: evt.trackId || null,
      confidence: evt.confidence ?? null,
      payload,
      // The read's own picture. Pointing at the same S3 key rather than
      // re-uploading the bytes: it is the same frame, and a second copy would
      // double the storage for every hit and could be deleted out from under
      // this row by the read's own retention sweep.
      snapshotKey: row.snapshotKey,
    });

    // Register this row as the open episode so the next read of the same plate
    // folds into it instead of raising a second alert.
    await alertEngine.markOpenRow(slot.key, alertRow.id);

    const pushedAlert = alertRow.toJSON();
    delete pushedAlert.snapshot;
    emit(EVENTS.AI_EVENT_DETECTED, { event: pushedAlert, userId: evt.userId });
    alertEngine.maybeAlert(pushedAlert).catch(() => {});
    logger.warn('VEHICLE WATCHLIST hit', {
      plate, watchLevel: hit.watchLevel, monitorId: evt.monitorId, eventId: alertRow.id,
    });
  } catch (err) {
    // Never fails the read. Logged at warn because "no vehicle alerts" and "no
    // vehicles on the list" look identical from the outside, so the only way
    // anybody finds a broken watchlist is a line somebody can grep for.
    logger.warn('vehicle watchlist hit failed (non-fatal) -- plate read kept', {
      error: err.message, monitorId: evt.monitorId,
    });
  }
}

// ── AI occupancy ingest (head-count service) ──────────────────────────────────
//
// The head-count service POSTs live per-camera head counts here. We (a) keep a
// short-lived Redis gauge the headcount page reads, and (b) raise a debounced
// occupancy-threshold alert when a camera goes over capacity (framework §6 row g
// / P0-3: K-of-N confirm + N/(N−margin) deadband — no flapping at the threshold).
const OCC_GAUGE_TTL_SEC   = parseInt(process.env.OCCUPANCY_GAUGE_TTL_SEC || '30', 10);
const OCC_ALERT_THRESHOLD = parseInt(process.env.OCCUPANCY_ALERT_THRESHOLD || '0', 10); // 0 = off (global default)
const occupancyTracker = createOccupancyTracker({
  confirmPolls: parseInt(process.env.OCCUPANCY_CONFIRM_POLLS || '3', 10),
  clearMargin:  parseInt(process.env.OCCUPANCY_CLEAR_MARGIN || '5', 10),
});

router.post('/ai/occupancy', asyncHandler(async (req, res) => {
  const streams = Array.isArray(req.body?.streams) ? req.body.streams : [];
  const redis = getClient();
  let stored = 0;

  for (const s of streams) {
    const monitorId = String(s.monitorId || s.monitor_id || '').trim();
    if (!monitorId) continue;
    const heads = Math.max(0, Math.round(Number(s.heads) || 0));
    const connected = s.connected !== false;

    const cam = await Camera.findOne({
      where: { monitorId }, attributes: ['id', 'userId', 'name', 'settings'],
    });
    if (!cam) continue;
    stored += 1;

    // Is this number trustworthy? A dead/stale camera must NOT be recorded as
    // an empty room — see services/occupancy/quality.js.
    const quality = cameraQuality({
      heads, connected, reliable: s.reliable, ageSec: s.ageSec,
    });
    const usable = isUsable(quality);

    // (a) live gauge for the headcount page — short TTL so it auto-clears when
    //     the head-count service stops forwarding. Carries `quality` so the UI
    //     can show "unknown" instead of a confident 0.
    if (redis) {
      try {
        await redis.set(`occupancy:live:${monitorId}`,
          JSON.stringify({
            heads: usable ? heads : null, quality, connected,
            degraded: s.degraded === true, ts: Date.now(),
          }), 'EX', OCC_GAUGE_TTL_SEC);
      } catch { /* best-effort */ }
    }

    // (a2) minute accumulator — the raw material for occupancy_camera_minute.
    // A Redis hash per (camera, minute); the aggregator flushes it to MySQL.
    // Only MEASURED samples contribute to the count fields, so a blind minute
    // lands as quality='unknown' with NULL counts rather than a fake zero.
    if (redis) {
      try {
        const minute = Math.floor(Date.now() / 60000) * 60000;
        const key = `occ:acc:${cam.id}:${minute}`;
        const p = redis.pipeline ? redis.pipeline() : null;
        const bump = (f, v) => (p ? p.hincrby(key, f, v) : redis.hincrby(key, f, v));
        bump('samples', 1);
        // ALWAYS stamp the tenant — a minute where the camera was blind the whole
        // time must still be written (as quality='unknown'), not dropped.
        if (p) p.hset(key, 'user_id', cam.userId, 'monitor_id', monitorId);
        else await redis.hset(key, 'user_id', cam.userId, 'monitor_id', monitorId);
        if (usable) {
          bump('samples_measured', 1);
          bump('sum', heads);
          // peak/min need compare-and-set; done after the pipeline resolves.
        }
        if (s.degraded === true) bump('degraded', 1);
        if (p) {
          p.expire(key, 240);   // survive the 60s flush + retries, then vanish
          await p.exec();
        } else {
          await redis.expire(key, 240);
        }
        if (usable) {
          const [pk, mn] = await Promise.all([
            redis.hget(key, 'peak'), redis.hget(key, 'min'),
          ]);
          if (pk === null || heads > Number(pk)) await redis.hset(key, 'peak', heads);
          if (mn === null || heads < Number(mn)) await redis.hset(key, 'min', heads);
        }
      } catch { /* accumulation is best-effort; never break ingest */ }
    }

    // (b) camera-level occupancy-threshold alert. Threshold is per-camera
    //     (settings.headcount.threshold) or the global default; 0 disables it.
    //     Only a trustworthy count may move the alert state machine — a stale
    //     or offline camera must neither raise nor clear a breach.
    const threshold = Number(cam.settings?.headcount?.threshold) || OCC_ALERT_THRESHOLD;
    if (threshold > 0 && usable) {
      if (occupancyTracker.update(monitorId, heads, threshold) === 'breach') {
        try {
          const row = await AIEvent.create({
            userId: cam.userId, cameraId: cam.id, monitorId,
            eventType: 'occupancy.threshold', severity: 'warning', ts: new Date(),
            confidence: null,
            payload: {
              count: heads, capacity: threshold, source: 'head-count',
              personId: `cam:${monitorId}`,             // dedup subject = the camera
              matchedName: `${heads} people (limit ${threshold})`,
              cameraName: cam.name,
            },
          });
          const pushed = row.toJSON();
          emit(EVENTS.AI_EVENT_DETECTED, { event: pushed, userId: cam.userId });
          alertEngine.maybeAlert(pushed).catch(() => {});
          logger.warn('OCCUPANCY over threshold', { monitorId, heads, cap: threshold });
        } catch (e) {
          logger.warn('occupancy alert failed (non-fatal)', { error: e.message });
        }
      }
    } else if (threshold <= 0) {
      occupancyTracker.reset(monitorId);
    }
  }

  res.json({ ok: true, stored });
}));

// ── AI live overlay (ephemeral — bounding boxes only) ─────────────────────────
//
// High-frequency frames that drive the on-video AIOverlay. Unlike /ai/events
// these are never PERSISTED — they're fanned out to the viewing user's socket
// and dropped. This is what stops the "continuous alerts" flood: routine face
// boxes ride this channel, not ai_events.
//
// This comment used to say they "NEVER become alerts". That stopped being true
// when zoneIntrusion.service.js subscribed to AI_LIVE_OVERLAY: a box inside a
// restricted zone becomes a zone.intrusion event. The channel is still
// ephemeral in the sense that matters here (nothing is written for its own
// sake), but it is no longer display-only, and anything that decides to stop
// sending on it is deciding to stop a security control. See /ai/viewers below.
//
// Body (smart-cam-ai backend_forwarder, one message per camera frame):
//   { userId, monitorId, ts?, frameW, frameH,
//     boxes: [ { bbox:[x1,y1,x2,y2], trackId?, name?, gender?, age?, conf? } ] }
// ── Which cameras' overlay boxes somebody needs ──────────────────────────────
//
// NOT just "who has a browser open". The AI's forwarder polls this every couple
// of seconds and drops the overlay POST entirely for any camera missing from
// the answer, so a camera left out of this list stops producing boxes — and a
// restricted zone on that camera stops firing, because AI_LIVE_OVERLAY is the
// zone engine's only input.
//
// Two reasons a camera belongs here:
//   1. a browser is drawing its overlay           (ws.service)
//   2. it carries an armed restricted zone        (zoneIntrusion.service)
//
// The second was missing. The saving the gating buys is real and was measured
// — about 1.2 cores on the AI primary at 37 cameras, all of it for pictures
// nobody was looking at — but it was reasoned about when a browser was the only
// consumer, and the comment that justified it ("the POST would be thrown away
// by the browser side") has not been true since the zone engine subscribed.
// Whatever is added here next: dropping a camera from this list is not a
// display optimisation, it is a decision to stop watching that camera.
router.get('/ai/viewers', asyncHandler(async (_req, res) => {
  const { getWatchedMonitors } = require('../services/ws.service');
  const { overlayNeededMonitorIds } = require('../services/zoneIntrusion.service');
  res.json({ ok: true, monitorIds: await overlayNeededMonitorIds(getWatchedMonitors()) });
}));

router.post('/ai/overlay', (req, res) => {
  const f = req.body || {};
  if (!f.userId || !f.monitorId) {
    return res.status(400).json({ ok: false, error: 'userId, monitorId required' });
  }
  const frame = decodeOverlayFrame(f);
  noteOverlayShape(f.monitorId, frame.shape);
  emit(EVENTS.AI_LIVE_OVERLAY, { userId: f.userId, frame });
  res.status(202).json({ ok: true });
});

/**
 * Say ONCE, per camera, which wire shape its producer is speaking.
 *
 * The defect this guards against was not that the frames were wrong. It was
 * that a frame carrying no boxes is indistinguishable in the log from one
 * carrying ten, so months of empty frames read as a healthy stream and the
 * only symptom was a zone that never fired. A line per frame would be a line
 * nobody reads; a line per CHANGE is the one somebody greps for.
 *
 * `empty` is warned about rather than logged, because for this endpoint it is
 * never normal: a producer posting a frame with no boxes in any shape it
 * knows about is either sending a dialect nothing here reads, or sending
 * nothing at all. Both are worth a sentence.
 */
const _overlayShapeSeen = new Map();
function noteOverlayShape(monitorId, shape) {
  if (_overlayShapeSeen.get(monitorId) === shape) return;
  _overlayShapeSeen.set(monitorId, shape);
  if (shape === 'empty') {
    logger.warn('ai/overlay: frames carry no boxes in any shape this backend reads '
      + '-- a restricted zone on this camera cannot fire', { monitorId });
  } else {
    logger.info('ai/overlay: producer shape', { monitorId, shape });
  }
}

// ── Camera registry (read-only for the AI worker) ────────────────────────────
// Returns the list of cameras + their RTSP egress URLs in Stream Service so the
// worker knows what to subscribe to.
router.get('/cameras', asyncHandler(async (_req, res) => {
  const cameras = await Camera.findAll({
    attributes: ['id', 'userId', 'monitorId', 'name', 'path', 'status', 'settings'],
  });

  const data = cameras.map((c) => ({
    id:        c.id,
    userId:    c.userId,
    monitorId: c.monitorId,
    name:      c.name,
    status:    c.status,
    settings:  c.settings,
    rtsp:      streamingService.getRtspEgressUrl(c.monitorId, false),
    rtspSub:   streamingService.deriveSubPath(c.path)
                 ? streamingService.getRtspEgressUrl(c.monitorId, true)
                 : null,
  }));

  res.json({ ok: true, cameras: data });
}));

// ── Zone-guard's camera list (read-only for the zone-guard service) ──────────
// zone-guard produces the PERSON boxes the restricted-zone engine needs, and it
// used to choose its cameras from ZONE_SIM_MONITORS -- an environment variable,
// read once at import. Set to `all` it opened every camera in the deployment on
// the MAIN stream and held each session permanently, whether or not the camera
// had a zone drawn on it, whether or not the operator had switched that
// camera's AI off, and whether or not the owner's plan included AI.
//
// This endpoint answers the question the service actually has, so the product
// decides and the service obeys. A camera qualifies when ALL THREE hold:
//
//   1. its own AI switch is on          -- isAiEnabled, the SAME function the
//                                         face-AI reconcile loop uses, so the
//                                         two can never disagree;
//   2. it has a reason to be watched    -- at least one enabled restricted zone;
//   3. the owner's plan includes AI     -- getAiEntitledUserIds().
//
// Condition 1 is the point: a camera whose AI a human switched off must not be
// watched by anything downstream. The rule itself lives in
// services/aiFeatureCameras.service.js so it can be tested on its own -- one
// place that answers "which cameras may this feature watch?" for zone-guard,
// head count and activity alike, rather than a selector per service.
router.get('/zone-guard/cameras', asyncHandler(async (_req, res) => {
  res.json({ ok: true, cameras: await zoneGuardCameras() });
}));

// ── Head count's camera list (read-only for the head-count service) ─────────
// Same story, same rule. The service used to poll /cameras above and filter on
// settings.headcount.enabled alone, so a camera whose AI an operator had
// switched off kept counting, and a lapsed plan kept counting for ever (the
// licence is only checked on the off→on edge, when the feature is switched on).
//
// Rows come back in the shape the service already reads, so its own decisions
// stay its own: it still drops cameras the VMS reports offline, and it still
// applies its stream caps. Eligibility is ours; capacity is theirs.
router.get('/headcount/cameras', asyncHandler(async (_req, res) => {
  res.json({ ok: true, cameras: await headcountCameras() });
}));

module.exports = router;
