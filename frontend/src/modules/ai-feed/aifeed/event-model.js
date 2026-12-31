/**
 * event-model.js — the one vocabulary the unified AI Feed speaks.
 *
 * The backend emits `eventType` slugs from several detectors (face worker,
 * zone guard, occupancy evaluator, stampede, head-count, ANPR…). This file
 * folds every slug into ONE shape the page can group, filter, colour and
 * describe without knowing which detector produced it:
 *
 *   {
 *     id, ts, monitorId,
 *     type,        canonical slug ('zone.intrusion', 'vehicle.lpr', …)
 *     category,    'perimeter' | 'crowd' | 'faces' | 'vehicles' | 'more'
 *     severity,    'high' | 'medium' | 'info'            ← drives colour
 *     tone,        'danger' | 'warning' | 'neutral'   ← derived from severity only
 *     title,       'Restricted Zone Entry'
 *     detail,      'DL-01-MJ-8821' | '14 people detected' | 'Aastha · 94%'
 *     model,       'Restricted Zone Detection'
 *     iconName,    lucide icon NAME (resolved by the component)
 *     bbox,        [x1,y1,x2,y2] on the inference frame, or null
 *     frame,       { w, h } of that frame, when known
 *     snapshot,    { src } | null  — image URL the thumbnail can crop
 *     subject,     person name / plate / count, when there is one
 *     confidence,  0..100 or null
 *     raw,         the backend row, for the drawer's actions
 *   }
 *
 * Colour is SEVERITY, never category, and only two severities carry one: HIGH
 * is red and MEDIUM is amber. Everything informational stays in the neutral
 * greys of the Drishyam palette, with orange reserved for the brand, selection
 * and active controls — so a page full of ordinary detections stays calm.
 */

import { aiService } from '@/core/services/ai';
import { alertWatchName, isWatchlistLevel } from '@/core/services/watch-level';

// ── Categories — the filter tabs ─────────────────────────────────────────────
export const CATEGORIES = [
  { id: 'all',       label: 'All Events' },
  { id: 'perimeter', label: 'Perimeter & Safety' },
  { id: 'crowd',     label: 'Crowd & Count' },
  { id: 'faces',     label: 'Faces' },
  { id: 'vehicles',  label: 'Vehicles' },
];

// The "More AI" dropdown. Each entry is a sub-filter on the `more` category
// (or, for tracking, on the faces category) keyed by the model that produced
// the event.
export const MORE_AI = [
  { id: 'weapon',     label: 'Weapon Detection' },
  { id: 'aggression', label: 'Aggression Detection' },
  { id: 'ppe',        label: 'PPE Detection' },
  { id: 'object',     label: 'Object Left Behind' },
  { id: 'tracking',   label: 'Person Tracking' },
  { id: 'other',      label: 'Other AI Events' },
];

export const SEVERITIES = [
  { id: 'high',   label: 'High',   tone: 'danger'  },
  { id: 'medium', label: 'Medium', tone: 'warning' },
  { id: 'info',   label: 'Info',   tone: 'neutral' },
];

export const SEVERITY_RANK = { high: 3, medium: 2, info: 1 };
export const SEVERITY_TONE = { high: 'danger', medium: 'warning', info: 'neutral' };

// ── Surfaces ── which SCREEN an event belongs on ────────────────────────
// An event is routed by WHO MUST ACT AND HOW FAST, not by how clever the
// detection was. Until this field existed, Alerts, the AI Feed and the Event
// Log each kept their own idea of which rows were relevant, so all three
// showed roughly the same stream and an operator could not say which to open
// first.
//
//   alerts        somebody must act now, and can close it when they have
//   activity      the complete record of what happened; demands nothing
//   productivity  a supervisor's matter at shift review, not a guard's
//   system        what the installation itself did, not what people did
//
// This is the only place the routing is written down. Move a name from one
// surface to another here and it moves on every screen.
export const SURFACES = ['alerts', 'activity', 'productivity', 'system'];

// ── Type registry ──────────────────────────────────────────────
// One row per backend slug. `more` is the sub-filter id for the More AI menu.
// Severity here is the DEFAULT; the backend's own `severity: critical` still
// upgrades an event to high (see normalizeEvent).
const T = (category, severity, title, model, iconName, surface, extra = {}) => ({
  category, severity, title, model, iconName, surface, ...extra,
});

export const EVENT_TYPES = {
  // Perimeter & safety
  'zone.intrusion':   T('perimeter', 'high', 'Restricted Zone Entry',    'Restricted Zone Detection', 'ShieldAlert', 'alerts'),
  // A PERMITTED entry, and not the same thing as the breach above. Whether an
  // entry alarms is the zone's own alertOnEntry rule, which this file neither
  // reads nor writes; registering the two names identically — same red title,
  // same high severity — showed a permitted entry to an operator as a
  // restricted-zone breach, contradicting the rule set on the zone.
  'zone.entry':       T('perimeter', 'info', 'Zone Entry',               'Restricted Zone Detection', 'LogIn',       'activity'),
  'perimeter.breach': T('perimeter', 'high', 'Perimeter Intrusion',      'Perimeter Intrusion',       'Fence',       'alerts'),
  'line.cross':       T('perimeter', 'high', 'Perimeter Line Crossing',  'Line Crossing',             'GitBranch',   'alerts'),
  'tripwire.entry':   T('perimeter', 'info', 'Line Crossed · In',        'Line Crossing',             'LogIn',       'activity'),
  'tripwire.exit':    T('perimeter', 'info', 'Line Crossed · Out',       'Line Crossing',             'LogOut',      'activity'),
  'loitering':        T('perimeter', 'medium', 'Loitering',                'Loitering Detection',       'Clock',       'alerts'),
  'weapon.detected':  T('more', 'high', 'Weapon Detected',          'Weapon Detection',          'Crosshair',   'alerts',   { more: 'weapon' }),
  'aggression':       T('more', 'high', 'Aggression Detected',      'Aggression Detection',      'Swords',      'alerts',   { more: 'aggression' }),
  'fire.detected':    T('more', 'high', 'Fire Detected',            'Fire & Smoke Detection',    'Flame',       'alerts',   { more: 'other' }),
  'ppe.violation':    T('more', 'medium', 'PPE Violation',            'PPE Compliance',            'HardHat',     'alerts',   { more: 'ppe' }),
  'object.left':      T('more', 'medium', 'Object Left Behind',       'Abandoned Object',          'PackageSearch', 'alerts', { more: 'object' }),
  'object.removed':   T('more', 'medium', 'Object Removed',           'Object Removal',            'PackageX',    'alerts',   { more: 'object' }),

  // Crowd & count — medium when it is a threshold, info when it is a count
  'crowd.density':       T('crowd', 'medium', 'High Crowd Density',   'Crowd Density',      'UsersRound', 'activity'),
  'crowd.formed':        T('crowd', 'medium', 'Crowd Forming',        'Crowd Density',      'UsersRound', 'alerts'),
  'crowd.stampede':      T('crowd', 'high', 'Crowd Surge',          'Stampede Detection', 'UsersRound', 'alerts'),
  // The third field names the MODEL that raised the event, not the navigation
  // module. So these three keep "Occupancy & Flow" although the sidebar group
  // is now "Footfall & Occupancy": they sit beside "Crowd Density", "Head
  // Count" and "Line Crossing", which are detectors too. Renaming them to
  // match the nav would make this column mean two different things.
  'occupancy.threshold': T('crowd', 'medium', 'Occupancy Exceeded',   'Occupancy & Flow',   'Users', 'alerts'),
  'occupancy.warning':   T('crowd', 'medium', 'Nearing Capacity',     'Occupancy & Flow',   'Users', 'activity'),
  'occupancy.cleared':   T('crowd', 'info', 'Back Under Capacity',  'Occupancy & Flow',   'Users', 'activity'),
  'person.headcount':    T('crowd', 'info', 'Person Headcount',     'Head Count',         'Users', 'activity'),
  'person.detected':     T('crowd', 'info', 'Person Detected',      'Person Detection',   'PersonStanding', 'activity'),

  // Faces — info, except the watchlist hit
  'person.match':    T('faces', 'info', 'Recognized Face',   'Face Recognition', 'UserCheck',   'activity'),
  'match':           T('faces', 'info', 'Recognized Face',   'Face Recognition', 'UserCheck',   'activity'),
  'person.unknown':  T('faces', 'info', 'Face Detected',     'Face Detection',   'ScanFace',    'activity'),
  'unknown':         T('faces', 'info', 'Face Detected',     'Face Detection',   'ScanFace',    'activity'),
  'face.detected':   T('faces', 'info', 'Face Detected',     'Face Detection',   'ScanFace',    'activity'),
  'person.alert':    T('faces', 'high', 'Watchlist Match',   'Face Recognition', 'ShieldAlert', 'alerts'),
  'alert':           T('faces', 'high', 'Watchlist Match',   'Face Recognition', 'ShieldAlert', 'alerts'),
  'person.tracked':  T('faces', 'info', 'Person Tracked',    'Person Tracking',  'Footprints',  'activity', { more: 'tracking' }),

  // Vehicles
  'vehicle.detected': T('vehicles', 'info', 'Vehicle Detected', 'Vehicle Detection', 'Car',      'activity'),
  'vehicle.lpr':      T('vehicles', 'info', 'ANPR Detected',    'ANPR / Licence Plate', 'CarFront', 'activity'),
  'anpr.plate':       T('vehicles', 'info', 'ANPR Detected',    'ANPR / Licence Plate', 'CarFront', 'activity'),
  // A read that matched the vehicle watchlist. A SECOND row beside the read,
  // never a re-grading of it: the read is a fact about a vehicle passing a
  // camera and belongs on the Vehicle pages, the match is a task for whoever
  // is at the gate. High whatever the level, because the four levels say what
  // to DO (hold the barrier for a VIP, do not approach a stolen car) and none
  // of them means "mention it later".
  'vehicle.watchlist': T('vehicles', 'high', 'Vehicle Watchlist Match', 'ANPR / Licence Plate', 'CarFront', 'alerts'),

  // Attendance + policy alerts from the activity-monitor service. That service
  // speaks {kind, type} ("attendance"/"in", "alert"/"after_hours") rather than
  // event slugs; the Event Log page mints these when it folds its timeline in
  // (modules/event-log/eventlog/log-model.js). They live here, not there,
  // because one vocabulary for "what the AI saw" is the whole point of this
  // file — a second registry is how the two pages start disagreeing.
  'attendance.in':        T('faces', 'info',   'Attendance · In',          'Attendance (Line Crossing)', 'LogIn',  'activity'),
  'attendance.out':       T('faces', 'info',   'Attendance · Out',         'Attendance (Line Crossing)', 'LogOut', 'activity'),
  'activity.watchlist':   T('faces', 'high',   'Watchlist Match',          'Activity Monitoring', 'ShieldAlert', 'alerts'),
  'activity.stranger':    T('faces', 'medium', 'Unknown Person Dwelling',  'Activity Monitoring', 'ScanFace',    'alerts'),
  'activity.after_hours': T('more', 'medium',  'After-Hours Presence',     'Activity Monitoring', 'Clock',       'alerts', { more: 'other' }),
  // Store-floor policy alerts (retail / corporate): staffing, coverage, queues.
  // These are a supervisor's business at shift review, so they sit on their
  // own surface rather than sharing a list with a weapon. The two exceptions
  // are below: an unattended counter and an over-long queue both mean a
  // customer is waiting right now, which is somebody acting today.
  'activity.late_arrival':       T('more', 'medium', 'Late Arrival',        'Activity Monitoring', 'Clock',      'productivity', { more: 'other' }),
  'activity.phone_use':          T('more', 'medium', 'Phone Use on Floor',  'Activity Monitoring', 'Smartphone', 'productivity', { more: 'other' }),
  'activity.break_overstay':     T('more', 'medium', 'Break Overstayed',    'Activity Monitoring', 'Coffee',     'productivity', { more: 'other' }),
  'activity.counter_unattended': T('more', 'high',   'Counter Unattended',  'Activity Monitoring', 'MonitorX',   'alerts',       { more: 'other' }),
  'activity.low_activity':       T('more', 'medium', 'Low Staff Activity',  'Activity Monitoring', 'EyeOff',     'productivity', { more: 'other' }),
  'activity.group_gathering':    T('more', 'medium', 'Staff Group Gathering', 'Activity Monitoring', 'UsersRound', 'productivity', { more: 'other' }),
  'activity.loitering':          T('more', 'medium', 'Staff Loitering',     'Activity Monitoring', 'Clock',      'productivity', { more: 'other' }),
  'activity.queue_exceeded':     T('crowd', 'high',  'Queue Limit Exceeded', 'Activity Monitoring', 'UsersRound', 'alerts'),
  // A queue that is merely long is a service measure, not a security one, so
  // it records rather than pages.
  'queue.long':                  T('crowd', 'info',  'Long Queue',          'Queue Monitoring',    'UsersRound', 'activity'),

  // System facts — the installation, not the people walking past it. This is
  // the surface that proves a camera was down at 4 PM, which is the first
  // question asked whenever somebody says the system missed something.
  'camera.offline':   T('more', 'medium', 'Camera Offline',  'Stream Supervisor', 'WifiOff', 'system', { more: 'other' }),
  'camera.online':    T('more', 'info', 'Camera Online',   'Stream Supervisor', 'Wifi',    'system', { more: 'other' }),
  'camera.health':    T('more', 'medium', 'Camera Health Changed', 'Stream Supervisor', 'Activity', 'system', { more: 'other' }),
  'camera.recovered': T('more', 'info', 'Camera Recovered', 'Stream Supervisor', 'Wifi',    'system', { more: 'other' }),
  'camera.added':     T('more', 'info', 'Camera Added',     'Platform',          'Activity', 'system', { more: 'other' }),
  'camera.updated':   T('more', 'info', 'Camera Updated',   'Platform',          'Activity', 'system', { more: 'other' }),
  'camera.removed':   T('more', 'info', 'Camera Removed',   'Platform',          'Activity', 'system', { more: 'other' }),
  // NOT a health fault, and that is the whole point of the row: a frame that
  // went black is somebody interfering with the camera, so it pages an
  // operator instead of filing itself under maintenance.
  'camera.tampered':  T('more', 'high', 'Camera Tampered', 'Stream Supervisor', 'EyeOff',  'alerts', { more: 'other' }),
};

const FALLBACK_TYPE = T('more', 'info', 'AI Event', 'AI Detection', 'Activity', 'activity', { more: 'other' });

/**
 * Names this installation can display but NOTHING currently produces.
 *
 * Every one of these is registered on purpose: the title, the severity and the
 * surface are the decision about where it goes the day a detector starts
 * sending it, and deleting the entry would silently re-route it to Activity.
 * But a filter built only out of these names can never match a row, and a
 * filter that is always empty reads as a broken page, or worse as a quiet
 * "nothing happened" about something nobody is actually watching.
 *
 * Verified by searching backend/src and ai/ for each name, December 2026.
 * When a detector starts emitting one, delete the line -- its tab turns itself
 * back on, because every screen asks this set rather than keeping its own.
 */
export const NOT_EMITTED = new Set([
  // No staff-productivity detector exists. The whole Staff Violations
  // vocabulary in the Event Log is built on these six.
  'activity.late_arrival',
  'activity.phone_use',
  'activity.break_overstay',
  'activity.low_activity',
  'activity.group_gathering',
  'activity.loitering',
  // Registered as HIGH on Alerts, which is the right home for them, but no
  // service sends them. Until one does, these are three alerts that cannot
  // fire -- the most expensive kind of gap, because the screen implies cover.
  'activity.counter_unattended',
  'activity.queue_exceeded',
  'camera.tampered',
  // Fixture-only today: it appears in demo data and in no detector.
  'queue.long',
]);

/** Does anything in this installation actually produce this name? */
export function isEmitted(type) {
  return !NOT_EMITTED.has(String(type || '').toLowerCase());
}

/**
 * Can a filter over these names ever match a row? Used to DISABLE a tab
 * rather than hide it: hiding it loses the fact that the capability is
 * planned, and leaving it live invites somebody to demo an empty screen as
 * though it were a quiet day.
 */
export function anyEmitted(types) {
  return (types || []).some(isEmitted);
}

/**
 * Whether the "More AI" sub-filter `id` can ever hold a row on `surface`, and
 * if not, why -- in the words the operator needs.
 *
 * Two different gaps wear the same empty table and must not be confused:
 *
 *  - "Shown on Alerts" -- the detector IS running and its events ARE arriving.
 *    They simply live on another screen now that each name declares its
 *    surface. Telling the operator where to look is the whole answer; calling
 *    this "not set up" would be a lie about a feature they are paying for.
 *  - "Not set up" -- nothing produces these events at all.
 *
 * Asked of the registry, so a name moving surface or a detector going live
 * fixes the tab with no edit on the page.
 */
export function moreAvailability(id, surface) {
  const entries = Object.entries(EVENT_TYPES).filter(([, v]) => v.more === id);
  if (!entries.length) return { available: true, reason: null, where: null };
  if (entries.some(([k, v]) => v.surface === surface && isEmitted(k))) {
    return { available: true, reason: null, where: null };
  }
  const live = entries.filter(([k]) => isEmitted(k));
  if (!live.length) {
    return { available: false, reason: 'Not set up', where: 'No detector sends these events yet.' };
  }
  const where = live[0][1].surface === 'alerts' ? 'Alerts'
    : live[0][1].surface === 'system' ? 'the Event Log'
    : live[0][1].surface === 'productivity' ? 'Productivity' : 'another screen';
  return { available: false, reason: `On ${where}`, where: `These events are shown on ${where}, not here.` };
}

/**
 * The screen a type belongs on.
 *
 * An unregistered name falls back to ACTIVITY and never to alerts. A detector
 * shipped with a name nobody put in this file would otherwise start paging
 * people the moment it was deployed — the one failure that destroys trust in
 * the alert list — whereas landing in the evidence record costs nothing and is
 * where an unexplained row is noticed and routed properly.
 */
export function surfaceOf(type) {
  return EVENT_TYPES[String(type || '').toLowerCase()]?.surface || 'activity';
}

const BACKEND_SEVERITY = { critical: 'high', warning: 'medium', info: 'info' };

function pct(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n <= 1 ? Math.round(n * 100) : Math.round(n);
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function readBbox(evt) {
  const b = evt.bbox || evt.payload?.bbox || null;
  if (Array.isArray(b) && b.length >= 4) return b.slice(0, 4).map(Number);
  if (b && typeof b === 'object') {
    const arr = [b.x1 ?? b.left, b.y1 ?? b.top, b.x2 ?? b.right, b.y2 ?? b.bottom].map(Number);
    if (arr.every(Number.isFinite)) return arr;
  }
  return null;
}

function readFrame(evt) {
  const p = evt.payload || {};
  const w = num(p.frame_w ?? p.frameW ?? evt.frame_w);
  const h = num(p.frame_h ?? p.frameH ?? evt.frame_h);
  return w && h ? { w, h } : null;
}

function readSnapshot(evt) {
  // vms_face mirrors ship an s3:// crop (already the face); backend rows have
  // an S3 key that needs a signed URL, resolved lazily by the thumbnail.
  const uri = evt.snapshot_uri || evt.payload?.snapshotUri || null;
  if (uri) {
    const src = aiService.snapshotSrc(uri);
    if (src) return { src, cropped: true };
  }
  if (evt.snapshotUrl) return { src: evt.snapshotUrl, cropped: false };
  if (evt.snapshotKey && evt.id) return { src: null, eventId: evt.id, cropped: false };
  return null;
}

/**
 * Fold one backend row into the unified shape. `cameras` is a monitorId →
 * { name, location, siteId } index used for labels.
 */
export function normalizeEvent(evt, cameras = {}) {
  if (!evt) return null;
  const rawType = String(evt.eventType || evt.kind || evt.action || '').toLowerCase();
  const meta = EVENT_TYPES[rawType] || FALLBACK_TYPE;
  const monitorId = evt.monitorId || evt.camera_code || evt.cameraCode || evt.camera_id || '';
  const cam = cameras[monitorId] || null;
  const p = evt.payload || {};

  // Which list the recognised person is on. Three spellings are read because
  // the row reaches this page by three routes (the live socket, the stored
  // event, and the activity-monitor fold-in) and only one of them nests it
  // under `payload`.
  //
  // A MISSING level reads as Blacklist. Every face alert raised before watch
  // levels existed was a critical one, so defaulting the other way would
  // retroactively relabel thousands of rows as the gentler kind.
  const watchLevel = String(p.watchLevel ?? evt.watchLevel ?? evt.watch_level ?? '').toLowerCase();
  const isFaceAlert = rawType === 'alert' || rawType === 'person.alert' || rawType === 'activity.watchlist';
  const watchName = alertWatchName(watchLevel);

  // The backend's own grading wins upward only — a detector may escalate a
  // default-info event, never demote a high one.
  const backendSeverity = BACKEND_SEVERITY[String(evt.severity || '').toLowerCase()] || null;
  // The one exception, and the reason the level exists: a WATCHLIST hit is
  // graded by the service as a warning, and the escalate-only rule above would
  // pull it straight back up to the registry's `high`. So a watchlist hit —
  // and only a watchlist hit — is allowed to come in below its registry
  // default. Anything with no level, or on the blacklist, keeps the old
  // behaviour and stays red.
  const severity = isFaceAlert && isWatchlistLevel(watchLevel)
    ? (backendSeverity || 'medium')
    : (backendSeverity && SEVERITY_RANK[backendSeverity] > SEVERITY_RANK[meta.severity]
      ? backendSeverity
      : meta.severity);
  const tone = SEVERITY_TONE[severity];

  const matched = p.matchedName ?? evt.person_name ?? evt.name ?? evt.full_name ?? null;
  const isUnknown = !matched || /^unknown$/i.test(String(matched));
  const plate = p.plate ?? p.licensePlate ?? p.license_plate ?? evt.plate ?? null;
  const count = num(p.count ?? p.people ?? p.persons ?? p.total ?? evt.count);
  const confidence = pct(evt.confidence ?? evt.similarity ?? p.confidence);

  let subject = null;
  let detail = '';
  if (meta.category === 'faces') {
    subject = isUnknown ? 'Unknown person' : String(matched);
    detail = confidence != null ? `${subject} · ${confidence}%` : subject;
  } else if (meta.category === 'vehicles') {
    subject = plate ? String(plate).toUpperCase() : (p.vehicleType || 'Vehicle');
    detail = plate ? String(plate).toUpperCase() : (p.vehicleType ? `${p.vehicleType} detected` : 'Vehicle detected');
  } else if (meta.category === 'crowd') {
    subject = count != null ? `${count} people` : null;
    detail = count != null
      ? `${count} people${p.capacity ? ` · capacity ${p.capacity}` : ''}`
      : (p.zoneName || p.spaceName || '');
  } else {
    subject = p.zoneName || p.zone_name || p.label || null;
    detail = p.zoneName || p.zone_name
      ? `Zone · ${p.zoneName || p.zone_name}`
      : (p.description || p.className || p.label || '');
  }

  const ts = new Date(evt.ts || evt.occurred_at || evt.timestamp || evt.createdAt || Date.now());

  return {
    id: String(evt.id || `${monitorId}-${ts.getTime()}-${rawType}`),
    ts,
    monitorId,
    cameraName: cam?.name || evt.camera_name || p.camera_name || 'Unnamed camera',
    location: cam?.location || evt.groupName || '',
    siteId: cam?.siteId || null,
    type: rawType || 'ai.event',
    category: meta.category,
    more: meta.more || null,
    severity,
    tone,
    // "Watchlist Match" for everyone was the defect: the registry title cannot
    // know which list this person is on, only the event can.
    title: isFaceAlert ? `${watchName} Match` : meta.title,
    detail,
    model: meta.model,
    iconName: meta.iconName,
    bbox: readBbox(evt),
    frame: readFrame(evt),
    snapshot: readSnapshot(evt),
    subject,
    isUnknown,
    plate: plate ? String(plate).toUpperCase() : null,
    count,
    confidence,
    zoneName: p.zoneName || p.zone_name || null,
    // Null for everything that is not an identity alert, so a card can badge
    // the level without having to re-derive "is this a face alert?".
    watchLevel: isFaceAlert ? (watchLevel === 'watchlist' ? 'watchlist' : 'blacklist') : null,
    trackId: evt.trackId || evt.track_id || null,
    acknowledged: Boolean(evt.acknowledgedAt),
    raw: evt,
  };
}

/** Does the event fall inside the category tab / More AI sub-filter? */
export function matchesFilter(evt, filter) {
  if (!filter || filter === 'all') return true;
  if (CATEGORIES.some((c) => c.id === filter)) return evt.category === filter;
  // More AI sub-filters
  if (filter === 'tracking') return evt.more === 'tracking';
  if (filter === 'other') return evt.category === 'more' && (!evt.more || evt.more === 'other');
  return evt.more === filter;
}

/** Counts for every filter tab and menu entry, from one pass. */
export function countByFilter(events) {
  const counts = { all: events.length };
  for (const c of CATEGORIES) if (c.id !== 'all') counts[c.id] = 0;
  for (const m of MORE_AI) counts[m.id] = 0;
  for (const e of events) {
    if (counts[e.category] != null) counts[e.category] += 1;
    if (e.more && counts[e.more] != null) counts[e.more] += 1;
    else if (e.category === 'more') counts.other += 1;
  }
  return counts;
}

export function countBySeverity(events) {
  const out = { high: 0, medium: 0, info: 0 };
  for (const e of events) out[e.severity] = (out[e.severity] || 0) + 1;
  return out;
}

/**
 * Per-camera roll-up for the grid: the latest event, the distinct AI types
 * seen, the highest severity and the count inside the window. The card shows
 * ONE headline chip and "N AI events" instead of one chip per detection.
 */
export function summarizeCamera(events) {
  if (!events.length) return null;
  const latest = events[0];
  let top = latest;
  const types = new Map();
  for (const e of events) {
    if (SEVERITY_RANK[e.severity] > SEVERITY_RANK[top.severity]) top = e;
    if (!types.has(e.title)) types.set(e.title, e);
  }
  return {
    latest,
    headline: SEVERITY_RANK[top.severity] > SEVERITY_RANK[latest.severity] ? top : latest,
    severity: top.severity,
    types: Array.from(types.values()),
    count: events.length,
    lastTs: latest.ts,
  };
}

/** Time-range options for the header. `ms` is the lookback window. */
export const TIME_RANGES = [
  { id: '15m', label: 'Last 15 min', ms: 15 * 60_000 },
  { id: '1h',  label: 'Last hour',   ms: 60 * 60_000 },
  { id: '4h',  label: 'Last 4 hours', ms: 4 * 60 * 60_000 },
  { id: '24h', label: 'Last 24 hours', ms: 24 * 60 * 60_000 },
];

export const GROUP_MODES = [
  { id: 'recent',   label: 'Recent Activity' },
  { id: 'location', label: 'Location' },
  { id: 'threat',   label: 'Threat Level' },
  { id: 'aitype',   label: 'AI Type' },
];

/**
 * The location line under a camera name — unless the name already says it
 * ("Main Gate - Entrance" under "Main Gate" reads twice), in which case
 * nothing, so the row stays one line shorter.
 */
export function locationLabel(name, location) {
  if (!location) return '';
  const n = String(name || '').toLowerCase();
  const l = String(location).toLowerCase();
  return n.includes(l) ? '' : location;
}

export function fmtClock(date) {
  try {
    return new Date(date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }).toUpperCase();
  } catch {
    return '—';
  }
}

export function fmtRelative(date, now = Date.now()) {
  const d = (now - new Date(date).getTime()) / 1000;
  if (d < 5) return 'just now';
  if (d < 60) return `${Math.floor(d)}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}
