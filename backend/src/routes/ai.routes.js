const { Router }  = require('express');
const authenticate = require('../middleware/authenticate');
const withAccount = require('../middleware/withAccount');
const requireAiCapability = require('../middleware/requireAiCapability');
const personTracker = require('../controllers/personTracker.controller');
const { aiTenantId } = require('../utils/aiTenant');
const requireFeature = require('../middleware/requireFeature');
const requireCapability = require('../middleware/requireCapability');
const { CAPABILITIES } = require('../utils/constants');
const ai          = require('../controllers/ai.controller');
const validate    = require('../middleware/validate');
const aiValidation = require('../validations/ai.validation');

// Per-feature gates (the account's switches in the admin console). Any one key
// is enough. Events, people-count and the camera lists are shared by Alerts,
// the dashboard and Camera Setup, so they stay on the tier gate alone.
const FACE         = requireFeature('face_watchlist', 'face_detection');
const FACE_READ    = requireFeature('face_watchlist', 'face_detection', 'person_search',
  'person_tracker', 'journey_map', 'activity');
const TRACKING     = requireFeature('person_search', 'person_tracker', 'journey_map');
const LIVE_TRACKER = requireFeature('person_tracker');
const ACTIVITY     = requireFeature('activity');
const HEADCOUNT    = requireFeature('headcount');
const ZONES        = requireFeature('restricted_zone');
// Changing who the cameras recognise. The feature gate above says the
// account bought this; this says THIS operator may change it.
const AI_WRITE     = requireCapability(CAPABILITIES.USE_AI);

const router = Router();

router.use(authenticate);          // every AI route is user-scoped
router.use(withAccount);   // org (account owner) for sub-users: the AI tenant is the organisation's
router.use(requireAiCapability);   // ...and gated to AI+VMS plans (Basic VMS → 403)

// Events
router.get   ('/events',                   ai.listEvents);
router.get   ('/events/histogram',         ai.eventHistogram);   // Playback timeline markers
router.get   ('/reports',                  ai.getReport);
router.get   ('/events/:id/snapshot',      ai.getSnapshotUrl);
// Alert / detection images kept by the AI (s3://vms-snapshots/<tenant>/...).
// The Alerts page used to load them through /person-tracker/snapshot, which
// also demands the Personnel Search feature, so accounts without it saw no
// alert images at all. Here only the AI plan (above) is needed — and only
// this organisation's own images are served.
router.get   ('/snapshot', (req, res, next) => {
  const tid = aiTenantId(req.user);
  const uri = String(req.query.uri || '');
  if (!tid || !uri.startsWith(`s3://vms-snapshots/${tid}/`) || uri.includes('..')) {
    return res.status(403).json({ success: false, message: 'Not your image' });
  }
  return next();
}, personTracker.getSnapshot);
router.post  ('/events/:id/ack',           ai.acknowledgeEvent);
// Finishing an alert, and giving it to somebody. Both are NEW routes, so both
// carry a Joi schema; the ack above has callers in the wild and is left alone.
// `assignees` is a static path and must be declared before nothing — there is
// no `/events/:id` GET to shadow it — but it stays beside the two routes it
// serves so the three are read together.
router.get   ('/events/assignees',         ai.listAssignees);
router.post  ('/events/:id/resolve',       validate(aiValidation.resolveEvent), ai.resolveEvent);
router.post  ('/events/:id/assign',        validate(aiValidation.assignEvent),  ai.assignEvent);

// Restricted-zone breaches — the No-entry page's own query. /events caps at
// 200 rows of every type and filters in the browser, so a week of breaches on
// a busy account is unreachable through it; these two answer only
// zone.intrusion, filter and page in SQL, and the export streams the lot.
router.get   ('/zone-breaches',             ZONES, ai.listZoneBreaches);
// Peak hours + most-affected cameras over the same filters, aggregated in SQL
// so the panel describes the whole range and not the page in the browser.
router.get   ('/zone-breaches/trends',      ZONES, ai.zoneBreachTrends);
router.get   ('/zone-breaches/export',      ZONES, ai.exportZoneBreaches);
// Closing a breach out. Shared state, not this browser's: the day shift has
// to see what the night shift dealt with.
router.post  ('/zone-breaches/:id/resolve', ZONES, ai.resolveZoneBreach);

// Watchlist — individual face (proxy → smart-cam-ai)
router.get   ('/watchlist',                FACE_READ, ai.listWatchlist);
router.post  ('/watchlist',                FACE, ai.uploadFace);
router.delete('/watchlist/:name',          FACE, ai.deleteFace);

// One enrolled person: edit, photo, remove. These sit under /watchlist so they
// share its feature gate -- the pages that call them are the Known People pages.
//
// The edit is the only one with a body, so it is the only one with a schema.
// The schema states the allowed categories and watch levels rather than "a
// string": a category nothing rejects is stored, read back, and shown to a
// guard as though somebody had chosen it.
router.patch ('/watchlist/persons/:personId', FACE, validate(aiValidation.updatePerson), ai.updatePerson);
// Read-gated, not write-gated: a face thumbnail appears anywhere a person is
// listed, including on pages a viewer is allowed to open.
router.get   ('/watchlist/persons/:personId/photo', FACE_READ, ai.getPersonPhoto);
// By id, not by name. Two people can share a name, and /watchlist/:name above
// removes whichever the face service happens to find first.
router.delete('/watchlist/persons/:personId', FACE, ai.deletePersonById);

// The person's photo gallery. More specific paths than the three above, so
// they are registered after them only for readability -- Express matches on
// segment count, and ':personId' never swallows a longer path.
//
// Reading is NOT gated on AI rights, writing is. A viewer who may see the
// people list may see the faces on it, or the list is a wall of initials --
// and three photos of somebody are not more private than one, they are the
// same face. Adding and removing change who the cameras recognise.
//
// requireCapability, not authorize('admin'): it re-reads the user, so a custom
// Role keeps the capabilities it was granted, the legacy 'user' tier behaves as
// an admin without being spelled 'admin', and a token issued before an account
// was deactivated stops working at once instead of at its expiry.
router.get   ('/watchlist/persons/:personId/photos', FACE_READ, ai.listPersonPhotos);
router.post  ('/watchlist/persons/:personId/photos', FACE, AI_WRITE, ai.addPersonPhoto);
router.get   ('/watchlist/persons/:personId/photos/:enrollmentId', FACE_READ, ai.getPersonPhotoById);
router.delete('/watchlist/persons/:personId/photos/:enrollmentId', FACE, AI_WRITE, ai.deletePersonPhoto);

// Watchlist — bulk dataset ZIP upload for model training
router.post  ('/watchlist/dataset',        FACE, ai.handleUploadDataset);
// Chunked variant — for archives larger than the edge's per-request body limit.
router.post  ('/watchlist/dataset/chunk/init',     FACE, ai.initChunkedDataset);
router.post  ('/watchlist/dataset/chunk',          FACE, ai.uploadDatasetChunk);
router.post  ('/watchlist/dataset/chunk/complete', FACE, ai.completeChunkedDataset);
router.get   ('/watchlist/datasets',       FACE, ai.listDatasets);

router.get   ('/face-learning/samples',             FACE, ai.listFaceLearningSamples);
router.get   ('/face-learning/samples/:id/snapshot', FACE, ai.getFaceLearningSnapshot);
router.post  ('/face-learning/samples/:id/approve', FACE, ai.approveFaceLearningSample);
router.post  ('/face-learning/samples/:id/reject',  FACE, ai.rejectFaceLearningSample);

// Live people-count aggregate (building-wide + per-camera). Polled by
// Dashboard tiles and AiFeed header KPIs at ~2s.
router.get   ('/people-count',          ai.peopleCount);

// Activity / productivity (per-person phone-usage + time-in-state) — proxied
// to the activity-monitor service.
router.get   ('/activity/people',            ACTIVITY, ai.activityPeople);
router.get   ('/activity/sessions',          ACTIVITY, ai.activitySessions);
router.get   ('/activity/history',           ACTIVITY, ai.activityHistory);
router.get   ('/activity/attendance',        ACTIVITY, ai.activityAttendance);
router.get   ('/activity/crossings',         ACTIVITY, ai.activityCrossings);
router.get   ('/activity/alerts',            ACTIVITY, ai.activityAlerts);
router.post  ('/activity/alerts/:id/ack',    ACTIVITY, ai.activityAckAlert);
router.get   ('/activity/metrics',           ACTIVITY, ai.activityMetrics);
router.get   ('/activity/events',            ACTIVITY, ai.activityEvents);
// Real-time person tracker (LiveTracker in activity-monitor)
router.get   ('/track/live',                 LIVE_TRACKER, ai.trackLive);
router.get   ('/track/live/:name',           LIVE_TRACKER, ai.trackLive);
router.get   ('/track/graph',                LIVE_TRACKER, ai.trackGraph);
router.post  ('/track/reset',                LIVE_TRACKER, ai.trackReset);
// Which cameras run phone-usage / activity monitoring (per-camera, like person-tracking).
router.get   ('/activity-cameras',           ACTIVITY, ai.getActivityCameras);
router.post  ('/activity-cameras',           ACTIVITY, ai.setActivityCameras);
router.post  ('/notify/test-camera-offline', ai.notifyTestCameraOffline);
router.get   ('/activity/line',              ACTIVITY, ai.activityGetLine);
router.put   ('/activity/line',              ACTIVITY, ai.activitySetLine);
router.get   ('/activity/streams',           ACTIVITY, ai.activityStreams);
router.get   ('/activity/snapshot/:streamId', ACTIVITY, ai.activitySnapshot);

// Customer-footfall counter. The AI service owns the state; these are
// thin authenticated proxies so the frontend doesn't have to talk to a
// second origin. The `:id` path param is the AI service's camera UUID
// (from /footfall/cameras response), NOT smart-cam-backend's monitor_id.
router.get   ('/footfall/cameras',                HEADCOUNT, ai.footfallCameras);
router.get   ('/footfall/timeseries',             HEADCOUNT, ai.footfallTimeseries);
router.get   ('/footfall/cameras/:id/config',     HEADCOUNT, ai.footfallGetConfig);
router.put   ('/footfall/cameras/:id/config',     HEADCOUNT, ai.footfallPutConfig);
router.get   ('/footfall/export.csv',             HEADCOUNT, ai.footfallExportCsv);

// Face reconstruction (CodeFormer + Real-ESRGAN). Multipart upload of
// the face crop; upstream returns base64 before/after + a triage report.
// See controller for body shape.
router.post  ('/enhance',                FACE, ai.enhanceFace);

// Per-camera AI settings
router.get   ('/camera-mapping',        ai.listCameraMapping);
router.patch ('/cameras/:id/mapping',   ai.updateCameraMapping);
router.get   ('/cameras',               ai.listCameraAiSettings);
router.patch ('/cameras/:id/lifecycle', ai.updateCameraAiLifecycle);
router.put   ('/cameras/:id/settings',     ai.updateCameraSettings);
// Per-camera head-count toggle (user chooses which cameras get head counting).
router.put   ('/cameras/:id/headcount',    HEADCOUNT, ai.setCameraHeadcount);
// Turn cameras on/off for person tracking (checked in the Person Tracker dropdown).
router.post  ('/person-tracker-cameras',   TRACKING, ai.setPersonTrackerCameras);

// Find a person, and where they went. Both pages called smart-cam-ai straight
// from the browser with no login on the request, so the AI could not tell which
// organisation was asking — see the controller for the whole story. They come
// through here now, so they are authenticated, gated, and scoped to the
// caller's tenant by the org JWT like every other AI read.
router.get   ('/personnel/search',         TRACKING, ai.searchPersonnel);
router.get   ('/journey/map',              TRACKING, ai.journeyMap);

module.exports = router;
