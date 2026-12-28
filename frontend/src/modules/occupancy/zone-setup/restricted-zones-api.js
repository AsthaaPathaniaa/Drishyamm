/**
 * The `/restricted-zones` adapter.
 *
 * This is the ONLY file that knows the server's shape. Zone Setup works in the
 * app's own vocabulary everywhere else; the translation — including the
 * coordinate change — happens here and nowhere else, so a second reading of a
 * polygon can never disagree with the first.
 *
 * Two models, one zone:
 *
 *   app                          server
 *   ---                          ------
 *   boundary [[x,y]] 0..1        points [{x,y}] 0..100 + rect
 *   access.mode                  alertOnEntry + allowed[]
 *   access.roles                 allowed[]
 *   access.scheduleMode/Hours    schedule + armWindow
 *   severity critical|warn|info  priority critical|high|medium|low
 *   alertAfterSec                dwellSec
 *   maxCapacity                  maxOccupancy
 *   enabled (live / paused)      enabled
 *
 * What does NOT fit, and is kept on the browser alongside: the individual
 * whitelist and the loitering ceiling. The server model has no field for
 * those, and inventing keys it will drop would be worse than a split an
 * operator can see — the panel says which half is enforced where.
 *
 * THE PRIVACY MODE WAS ON THAT LIST AND IS NOT ANY MORE, and it did not get
 * here by growing a column. It is applied to the CAMERA the zone is drawn on,
 * as `settings.ai.faceRecognition` — see zone-privacy.js. Deliberately not
 * added to this payload: a zone row with its own copy would be a second owner
 * of one setting, and the camera's copy is the one the AI reconcile loop
 * reads. A zone is not where "does this camera match faces" is stored.
 *
 * ONE FIELD TRAVELS THE OTHER WAY. `cameraName` is not a zone's property at
 * all: the server reads it off the camera's own row and sends it down, falling
 * back to the copy stored beside the zone only when that camera has been
 * deleted -- `cameraPresent` says which of the two came back. So this adapter
 * carries it IN and sends it OUT only as a last resort, for a camera the
 * server could not name either (see `toApi` below). Treating it as a zone
 * field is what let the ZONE's name be saved into it.
 *
 * CORRECTION: this header used to list "the capacity numbers" among the fields
 * the server cannot hold. That was wrong. `restricted_zones.maxOccupancy` has
 * always existed and the intrusion engine has always read it; the REST route
 * just never accepted the field. So a zone an operator configured by capacity
 * reached the engine with no limit, and a zone meant to alert only when it is
 * over its cap alarmed on every person instead. The capacity now round-trips.
 */
import api from '@/core/services/api';
// Live or paused, asked through the one module that answers it -- the rail
// words its menu item from the same functions, and a zone that reads live in
// the list while the save path sends "paused" is the drift this prevents.
import { pauseFromApi, pauseToApi } from './zone-pause.js';

// ── Coordinates ─────────────────────────────────────────────────────────────
// The app stores normalised pairs because a zone has to survive the camera
// being re-profiled at a different resolution. The server stores percent
// objects. Neither is wrong; they just have to meet in one place.

const toServerPoints = (boundary = []) =>
  boundary.map(([x, y]) => ({ x: Number((x * 100).toFixed(2)), y: Number((y * 100).toFixed(2)) }));

const toAppBoundary = (points = []) =>
  points
    .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
    .map((p) => [Number((Number(p.x) / 100).toFixed(4)), Number((Number(p.y) / 100).toFixed(4))]);

/** Axis-aligned bounds, which the server stores beside the polygon. */
function boundsOf(points) {
  if (!points.length) return { x: 0, y: 0, w: 0, h: 0 };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

// ── Severity ────────────────────────────────────────────────────────────────
// The app has one severity vocabulary — critical / warn / info — used by the
// congestion banner, the breach log and the status chips. The server has a
// four-level priority. Writing is exact; reading folds `high` up and `low`
// down, which is lossy only for zones authored in the editor this replaces.
const SEVERITY_TO_PRIORITY = { critical: 'critical', warn: 'medium', info: 'low' };
const PRIORITY_TO_SEVERITY = { critical: 'critical', high: 'critical', medium: 'warn', low: 'info' };

// ── Schedule ────────────────────────────────────────────────────────────────
// The server's named windows are presets over the same start/end pair the app
// edits, so they read back as explicit hours rather than as a fourth mode the
// UI would have to grow a control for.
const NAMED_WINDOWS = {
  after_hours: ['21:00', '06:00'],
  work_hours: ['09:00', '18:00'],
};

/**
 * One zone, app shape -> server payload.
 *
 * `allowed[]` carries the authorised ROLES. That is the field the backend
 * already filters intrusions on, so reusing it is the difference between a
 * whitelist that is enforced and one that is decoration. The individual
 * whitelist has no counterpart and stays local — see the file header.
 */
export function toApi(room, { cameraName } = {}) {
  const points = toServerPoints(room.boundary);
  const access = room.access || {};
  const scheduled = access.scheduleMode === 'hours';

  return {
    monitorId: room.monitorId,
    // The CAMERA's name, or nothing.
    //
    // It used to fall back to `room.name` -- the ZONE's name -- and the one
    // caller passed `{ cameraName: saved.name }`, which is the zone's name
    // again. So `restricted_zones.cameraName`, the column kept as the name to
    // fall back on when a camera is deleted, was being filled with "Server
    // room" (a zone) rather than "Dock cam 2" (a camera): a fallback that,
    // the day it was finally needed, would have named the wrong thing.
    //
    // The server prefers the camera's own row anyway and only reads this when
    // it has no camera to ask, so sending nothing is strictly better than
    // sending a guess. `undefined` is dropped by JSON; a null here would ask
    // the server to store "no name".
    ...(cameraName ? { cameraName } : null),
    name: room.name || 'Zone',
    shape: 'polygon',
    points,
    rect: boundsOf(points),
    priority: SEVERITY_TO_PRIORITY[room.severity] || 'critical',
    // A public zone is one that does not alarm on entry. A lockout is a
    // restricted zone whose allow-list is empty — which is exactly what the
    // server already means by "nobody is authorised", so the three app modes
    // round-trip through two server fields without a mode column.
    alertOnEntry: access.mode !== 'public',
    allowed: access.mode === 'lockout' ? [] : (access.roles || []),
    schedule: scheduled ? 'custom' : 'always',
    window: scheduled
      ? { from: access.scheduleHours?.[0] || '09:00', to: access.scheduleHours?.[1] || '17:00' }
      : null,
    dwellSec: Number(room.alertAfterSec) || 0,
    // The capacity rule the engine enforces. Sent even when it is 0 or absent,
    // so clearing a limit clears it on the server too rather than leaving the
    // last one armed. The engine treats 0/null as "no capacity rule" and falls
    // back to entry alerts, which is what an operator who removed the limit
    // asked for.
    maxOccupancy: Number(room.maxCapacity) > 0 ? Math.round(Number(room.maxCapacity)) : null,
    // LIVE OR PAUSED. Stated on a create, and on an update only when this
    // record knows the answer -- zone-pause.js holds the whole of that rule
    // and the reason it is not one rule. Spread last because it is the one
    // field here that may contribute no key at all.
    ...pauseToApi(room),
  };
}

/**
 * One zone, server payload -> the fields the app owns.
 *
 * Returns a PARTIAL room: only what the server actually stores. The caller
 * merges it over the local record, so the fields the server has no room for
 * are preserved rather than blanked on every sync.
 */
export function fromApi(zone) {
  if (!zone?.monitorId) return null;

  // The column is `armWindow` ("window" is reserved in the DB), and the route
  // returns the row as it is stored. This used to read `zone.window` — the name
  // the WRITE side uses, which the controller maps on the way in — so a custom
  // schedule was saved correctly and then always read back as undefined, and
  // the zone reverted to "always" on the next sync.
  const win = zone.armWindow || zone.window || null;
  const named = NAMED_WINDOWS[zone.schedule];
  const hours = named || (win ? [win.from, win.to] : null);

  const allowed = Array.isArray(zone.allowed) ? zone.allowed : [];
  const mode = zone.alertOnEntry === false ? 'public' : (allowed.length ? 'restricted' : 'lockout');

  return {
    zoneId: zone.id,
    monitorId: zone.monitorId,
    name: zone.name || '',
    // What the camera the zone is drawn on is called, and whether the account
    // still has that camera. The server resolves the first from the camera's
    // own row and only falls back to the copy stored beside the zone; the flag
    // says which of the two came back, so a screen can name a camera that has
    // been deleted without implying it is still there.
    //
    // The key is OMITTED rather than set to null when the server sends no
    // name: this is a partial room merged over the local record, so a null
    // would blank a name already cached here -- the same reason maxCapacity
    // below is conditional.
    ...(zone.cameraName ? { cameraName: String(zone.cameraName) } : null),
    // Absent means "not told", which has to read as PRESENT: the optimistic
    // record putZone builds from its own payload carries no such field, and a
    // default of false there would mark every freshly saved zone as belonging
    // to a deleted camera.
    cameraPresent: zone.cameraPresent !== false,
    boundary: toAppBoundary(zone.points),
    severity: PRIORITY_TO_SEVERITY[zone.priority] || 'critical',
    alertAfterSec: Number(zone.dwellSec) || 0,
    // Only when the server holds one. A partial room is merged over the local
    // record, so returning `undefined` here would blank a capacity the operator
    // set before this field round-tripped; omitting the key preserves it.
    ...(Number(zone.maxOccupancy) > 0 ? { maxCapacity: Number(zone.maxOccupancy) } : null),
    // Whether the zone is guarding at all. Read back for the same reason the
    // capacity is: without it a zone paused on one screen came back live on
    // the next sync, and the pause looked like a control that did nothing.
    // A row that says nothing is left unanswered -- see zone-pause.js.
    ...pauseFromApi(zone),
    access: {
      mode,
      roles: allowed,
      scheduleMode: zone.schedule === 'always' || !hours ? 'always' : 'hours',
      scheduleHours: hours || ['09:00', '17:00'],
    },
  };
}

// ── Transport ───────────────────────────────────────────────────────────────

/**
 * Every armed zone, as a list. Throws — the caller decides.
 *
 * A list rather than a map keyed by monitorId: one camera can carry several
 * zones, and a map keyed by camera kept only the last of them.
 */
export async function listZones() {
  const { data } = await api.get('/restricted-zones');
  const list = Array.isArray(data?.zones) ? data.zones : Array.isArray(data) ? data : [];
  return list.map(fromApi).filter(Boolean);
}

/**
 * Create or update. `zoneId` decides which, so a zone that already exists on
 * the server is never duplicated by a second save.
 */
export async function putZone(room, opts) {
  const payload = toApi(room, opts);
  const { data } = room.zoneId
    ? await api.put(`/restricted-zones/${room.zoneId}`, payload)
    : await api.post('/restricted-zones', payload);
  // `notices` is carried through rather than dropped. The server says here
  // when a zone is stored but not yet guarding -- its armed-zone list cannot
  // refresh -- and that is the one fact about this save the operator cannot
  // see anywhere else. Same name and shape as every other write's notices.
  // Attached to the returned zone so saveRoom needs no second shape threaded
  // through it.
  const notices = Array.isArray(data?.notices) ? data.notices.filter(Boolean) : [];
  const back = data?.zone
    ? fromApi(data.zone)
    : { ...fromApi({ ...payload, id: room.zoneId }), zoneId: room.zoneId };
  return notices.length ? { ...back, notices } : back;
}

/**
 * Pause or resume one stored zone, and change nothing else about it.
 *
 * `{ enabled }` ALONE. The route patches only the keys it is sent
 * (restrictedZone.controller.js update), so a body carrying the whole zone
 * would make a pause into a full save -- rewriting the boundary, the
 * allow-list and the schedule from whatever this browser happens to hold,
 * which on a stale tab is how an operator "pauses" a zone and silently
 * restores last week's shape. The same restraint, for the same reason, as
 * `{ enabled: false }` on the head-count route in ZoneSetup's stopCounting.
 *
 * `notices` is carried through exactly as `putZone` carries it: the server
 * says here when a zone is stored but not yet guarding, and a zone being
 * RESUMED needs that sentence as much as a new one does -- it is the only
 * place the operator can learn that the thing they just switched back on is
 * not watching yet.
 *
 * It does NOT catch. Pausing a zone that is still armed, or resuming one that
 * is not, are the two states this control exists to make visible, so a failure
 * belongs to the caller that can tell the operator about it (room-settings'
 * `pauseRoom`), not to a `return` that reports success it did not have.
 */
export async function setZonePaused(zoneId, paused) {
  const { data } = await api.put(`/restricted-zones/${zoneId}`, { enabled: !paused });
  const notices = Array.isArray(data?.notices) ? data.notices.filter(Boolean) : [];
  // The server's own row when it sent one, so the record is refreshed by the
  // same reader every other write uses. With no row to read, the one fact
  // this call establishes is the flag it just set.
  const back = data?.zone ? fromApi(data.zone) : { zoneId, enabled: !paused };
  return notices.length ? { ...back, notices } : back;
}

export async function deleteZone(zoneId) {
  if (!zoneId) return;
  await api.delete(`/restricted-zones/${zoneId}`);
}
