/**
 * Restricted access — the model, and the detection logic on top of it.
 *
 * Pure functions. The one thing worth reading before the rest: a person is
 * judged by the NAME the recogniser put on their box, matched against the
 * whitelist. There is no directory service behind this app, so "role" is a
 * label an operator attaches to a name here rather than something fetched and
 * verified. That is a real limitation and the UI says so — a whitelist that
 * silently admitted anyone whose role string happened to match would be worse
 * than one that admits the names it was actually given.
 */

// ── Access modes ────────────────────────────────────────────────────────────
export const ACCESS_MODES = [
  {
    id: 'public',
    // NAMED FOR WHAT IT DOES, not for a door policy.
    //
    // "Public / Open" read as a rule about WHO MAY COME IN. What this mode
    // actually decides is the zone's KIND: it switches head counting on for
    // the zone's cameras (room-settings' saveRoom) and it does NOT arm the
    // intrusion engine (`alertOnEntry: false`, read at zoneIntrusion.service).
    //
    // Those are different questions and the label answered the wrong one. An
    // operator who drew a no-entry zone, left this default alone and waited
    // for breaches was reading the label correctly: nothing in "Public /
    // Open" says "this zone will never alarm". It is the DEFAULT mode
    // (defaultAccess below), so that is the quiet path, not the rare one.
    //
    // The id stays `public`: it is an internal key and is never stored -- the
    // mode is recomputed from `alertOnEntry` on the way back in
    // (restricted-zones-api.js fromApi) -- so renaming it would churn a dozen
    // call sites to say the same thing.
    label: 'Counting only — no entry alarm',
    blurb: 'Counts people and alerts when the zone goes over its capacity. Nobody is flagged '
      + 'for being inside, so this raises no entry alert — choose Strict lockout if you need one.',
  },
  {
    id: 'restricted',
    label: 'Restricted / Authorized only',
    blurb: 'Only the roles and people on the whitelist below are permitted. Anyone else raises a breach the moment they are recognised.',
    // NOT OFFERED, for now. The engine excuses a person when the box carrying
    // them has a `name` on the zone's allow-list -- and the detector that gives
    // a zone its coverage of people whose faces are not readable (zone-guard)
    // emits boxes with NO name, ever, by design. So whenever that detector is
    // feeding a camera, an allow-list excuses nobody and authorised staff raise
    // a security breach exactly like an intruder.
    //
    // Disabling it changes NO behaviour: the mode already does not work. It
    // stops the product offering a guarantee it cannot keep, which is the same
    // call taken for the room-behaviour settings that enforce nothing.
    //
    // To re-enable: the overlay channel needs a producer field so the engine can
    // tell a nameless person box from an unrecognised face, and apply an
    // allow-list only to boxes that could carry a name. Chapter 20, change 1.
    unavailable: 'Needs face recognition to identify who may pass, and cannot be '
      + 'enforced on cameras where people are detected without their faces. '
      + 'Use Strict lockout until this is built.',
  },
  {
    id: 'lockout',
    label: 'Strict lockout (max = 0)',
    blurb: 'Nobody is permitted, whitelist included. Any detected presence is an immediate breach — for a room that should be empty.',
  },
];

export const ACCESS_MODE_BY_ID = Object.fromEntries(ACCESS_MODES.map((m) => [m.id, m]));

/**
 * The modes an operator may actually choose.
 *
 * A mode carrying `unavailable` is still in ACCESS_MODES, deliberately: zones
 * already saved in it must keep reading back as themselves rather than silently
 * becoming something else, and the editor shows the reason instead of leaving a
 * gap where a choice used to be.
 */
export const SELECTABLE_ACCESS_MODES = ACCESS_MODES.filter((m) => !m.unavailable);

/** Why this mode cannot be chosen, or null when it can. */
export const accessModeUnavailable = (id) => ACCESS_MODE_BY_ID[id]?.unavailable || null;

/**
 * The POSITIVE half of what the mode list is telling the operator.
 *
 * The editor already explains the mode that is MISSING: 'restricted' carries
 * `unavailable` and shows its reason in place of a choice. Nobody was saying
 * the other half -- that of the modes which remain, exactly one of them
 * alarms. So an operator reading the list saw two options, no warning, and
 * nothing to tell them that picking the first means this zone will never
 * raise an entry alert. The explanation for the absent mode was louder than
 * the fact about the present ones.
 *
 * HERE, NOT IN THE COMPONENT, because the sentence is a claim ABOUT this
 * list, and a sentence that lives away from the data it describes is a
 * sentence that gets left behind when the data changes. So it is derived from
 * the list rather than written beside it: re-enable 'restricted' and this
 * stops claiming lockout is the only one, instead of quietly lying about it.
 *
 * NULL rather than a reworded sentence when the premise no longer holds. A
 * generated "X, Y and Z raise an entry alert" would be this function writing
 * product copy from a template -- and the honest answer to "the mode set
 * changed" is that somebody should write the new sentence, which the guard in
 * access-data.test.js says out loud when it happens. Silence beats a lie, and
 * a failing test beats both.
 *
 * `alarmsOnEntry` is the shared question (it is what the save path asks, and
 * what the rail asks), not a second comparison that could answer differently.
 * It is declared below this point, which is fine: this is called when the step
 * renders, never while the module is still loading.
 */
export function entryAlertNote() {
  const arming = SELECTABLE_ACCESS_MODES.filter((m) => alarmsOnEntry({ access: { mode: m.id } }));
  if (arming.length === 1 && arming[0].id === 'lockout') {
    return 'Strict lockout is the only mode that raises an entry alert today.';
  }
  return null;
}

/**
 * Does this zone ONLY alarm, with nothing to count?
 *
 * A strict lockout admits nobody, so there is no occupancy to report and no
 * reason for its cameras to hold a head-count slot. Saving one used to switch
 * head counting ON for every camera it was drawn on, because that rule was
 * written for counting areas -- where a zone with no number is useless -- and
 * carried over to a kind of zone it was never about.
 *
 * Kept here, beside the modes themselves, so the save path and anything else
 * that needs the question ask it the same way.
 */
export const alarmOnlyZone = (zone) => zone?.access?.mode === 'lockout';

/**
 * Does this zone ALARM on entry, or does it only count?
 *
 * The same question the server already asks: restricted-zones-api.js toApi()
 * sends `alertOnEntry: access.mode !== 'public'`. It was also being asked
 * inline in the rail (zone-rows.js), which is how a zone could be diagnosed
 * as a counting area while being saved as one that alarms -- so it lives here
 * instead, next to the modes themselves, and both sides read the one answer.
 *
 * A zone with NO access record is not called alarming. Every zone saved
 * before access modes existed carries nothing here, and `undefined !==
 * 'public'` is true -- so the bare comparison would promise an alarm from
 * every one of them.
 */
export const alarmsOnEntry = (zone) => Boolean(zone?.access?.mode) && zone.access.mode !== 'public';

/** Starting set of roles. Editable per zone — there is no directory to read. */
export const DEFAULT_ROLES = [
  'IT Dept',
  'Facilities Team',
  'Executive Staff',
  'Security Guards',
];

export const SCHEDULE_MODES = [
  { id: 'always', label: '24/7 access', blurb: 'The whitelist applies around the clock.' },
  { id: 'hours',  label: 'Scheduled hours only', blurb: 'Outside these hours even an authorised person is a breach.' },
];

export function defaultAccess() {
  return {
    mode: 'public',
    roles: [],
    people: [],            // [{ id, name }]
    scheduleMode: 'always',
    scheduleHours: ['09:00', '17:00'],
  };
}

// ── Authorisation ───────────────────────────────────────────────────────────

const norm = (s) => String(s || '').trim().toLowerCase();

/** Names the recogniser emits for a face it could not place. */
const UNKNOWN_LABELS = new Set(['unknown', 'unrecognised', 'unrecognized', 'unidentified', '']);

export const isUnknown = (name) => UNKNOWN_LABELS.has(norm(name));

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  return Number.isFinite(h) ? h * 60 + (Number.isFinite(m) ? m : 0) : null;
};

/** Is the access schedule open at `at`? `always` is open by definition. */
export function scheduleOpen(access, at = new Date()) {
  if (!access || access.scheduleMode !== 'hours') return true;
  const start = toMinutes(access.scheduleHours?.[0]);
  const end = toMinutes(access.scheduleHours?.[1]);
  if (start == null || end == null) return true;
  const now = at.getHours() * 60 + at.getMinutes();
  return start <= end ? now >= start && now <= end : now >= start || now <= end;
}

/**
 * Why one detected person is, or is not, allowed to be here.
 *
 * Returns `{ authorized, reason }`. The reason is the sentence shown on the
 * breach row, so it is written for a guard rather than for a log: it says what
 * to do about the person, not which predicate failed.
 */
export function judge(name, access, at = new Date()) {
  const mode = access?.mode || 'public';

  if (mode === 'lockout') {
    return { authorized: false, reason: 'This zone is under strict lockout — nobody is permitted inside' };
  }
  if (mode === 'public') {
    return { authorized: true, reason: 'Open zone' };
  }

  // Restricted from here down.
  if (isUnknown(name)) {
    return { authorized: false, reason: 'Face not recognised — no identity to check against the whitelist' };
  }
  if (!scheduleOpen(access, at)) {
    return {
      authorized: false,
      reason: `Outside the ${access.scheduleHours?.[0]}–${access.scheduleHours?.[1]} access window`,
    };
  }

  const onList = (access.people || []).some((p) => norm(p.name) === norm(name) || norm(p.id) === norm(name));
  if (onList) return { authorized: true, reason: 'On the individual whitelist' };

  // A role grants access when the operator has tagged this person with it.
  const role = (access.people || []).find((p) => norm(p.name) === norm(name))?.role;
  if (role && (access.roles || []).includes(role)) {
    return { authorized: true, reason: `Authorised as ${role}` };
  }

  return { authorized: false, reason: 'Recognised, but not on this zone\'s whitelist' };
}

// ── Geometry ────────────────────────────────────────────────────────────────

/**
 * Is a point inside the polygon? Ray casting, on normalised coordinates.
 *
 * A boundary with fewer than three corners is not a boundary, and the honest
 * reading of "no boundary drawn" is "the whole frame is the zone" — the same
 * default the counting area uses.
 */
export function pointInPolygon([x, y], polygon) {
  if (!polygon || polygon.length < 3) return true;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const straddles = (yi > y) !== (yj > y);
    if (straddles && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * A detection box's anchor point.
 *
 * The FEET, not the centre: a person standing at the edge of a zone has their
 * head outside it and their feet inside, and it is where they are standing that
 * decides whether they are in the room. Centre-point tests make tall people
 * leave zones they are still in.
 */
export function anchorOf(box, frameW, frameH) {
  const w = frameW || 1920;
  const h = frameH || 1080;
  return [((box.x1 + box.x2) / 2) / w, box.y2 / h];
}

// ── Live detections -> the zone's view of who is inside ─────────────────────

/**
 * Classify every detection in a frame against one zone.
 *
 * Returns the boxes with `{ authorized, reason, inside }` attached and, where
 * a breach exists, the shape the breach log and the overlay both read from.
 */
export function classifyFrame({ detections, polygon, access, at = new Date() }) {
  const frameW = detections?.frame_w || 1920;
  const frameH = detections?.frame_h || 1080;

  const boxes = (detections?.boxes || []).map((b) => {
    const inside = pointInPolygon(anchorOf(b, frameW, frameH), polygon);
    const verdict = inside ? judge(b.name, access, at) : { authorized: true, reason: 'Outside the zone' };
    return {
      ...b,
      inside,
      unknown: isUnknown(b.name),
      authorized: verdict.authorized,
      reason: verdict.reason,
      // Normalised, so the overlay can place it without knowing the frame size.
      rect: {
        x: b.x1 / frameW, y: b.y1 / frameH,
        w: (b.x2 - b.x1) / frameW, h: (b.y2 - b.y1) / frameH,
      },
    };
  });

  const insideBoxes = boxes.filter((b) => b.inside);
  const intruders = insideBoxes.filter((b) => !b.authorized);
  const authorised = insideBoxes.filter((b) => b.authorized);

  /**
   * Tailgating: an unidentified person inside the zone at the same moment as an
   * authorised one.
   *
   * This is a DERIVED signal, not an event the platform emits — but it is
   * exactly the shape tailgating has in this data, and it is the one failure a
   * whitelist cannot catch on its own: the door opened legitimately, and
   * somebody who was never checked walked through behind it.
   */
  const tailgating = authorised.length > 0 && intruders.some((b) => b.unknown);

  return { boxes, frameW, frameH, insideBoxes, intruders, authorised, tailgating };
}
