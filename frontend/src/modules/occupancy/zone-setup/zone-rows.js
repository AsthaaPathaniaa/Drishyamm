/**
 * The rows "By zone" lists -- every zone that EXISTS, not every zone that is
 * being counted.
 *
 * This list used to be built straight from `regionZones`, the dashboard's
 * cards. That array is live-only ON PURPOSE: buildRegionZones drops a zone
 * whose cameras have no head-count stream, because the site tiles sum `count`
 * and `capacity` across it (buildMacro) and a zone that can never fill would
 * add capacity nothing occupies and drag site utilisation down. Right for the
 * panel it was written for; wrong as an answer to "what zones are there".
 *
 * So a zone drawn, named, saved and armed on a camera nobody is counting --
 * which is exactly what a server room under a lockout looks like -- was
 * missing from "By zone", while "By camera" (reading `saved` through
 * zonesOnCamera) had been showing it all along. One page, two tabs, two
 * answers to whether the zone exists. The zones most likely to go missing
 * were the ones that matter most.
 *
 * The list is built here instead, from three sources merged by id:
 *
 *   saved        every stored zone. The spine of the list.
 *   regionZones  the live count, and the label / capacity / lock of a zone
 *                that has one -- plus the whole-view card buildRegionZones
 *                emits for a camera that is counting with no zone drawn on it
 *                yet. Those are rows in this list too, and always have been.
 *   draft        the zone just created and not yet saved, which no store
 *                knows about.
 *
 * A row with no live card carries `count: null`, never 0. The two are opposite
 * claims -- "nobody is in there" against "nothing is watching" -- and the rail
 * prints the second as "Not counting", the words gates already use
 * (GATE_STATUS_LABEL in occupancy-data.js).
 *
 * buildRegionZones, the Zone headcount panel and every site total are
 * deliberately untouched: that panel is right to count only what counts.
 *
 * Pure, so it runs under `node --test`.
 */
import { PROFILE_BY_ID, withinHours } from '../occupancy-data.js';
import { BROKEN_LABEL } from '../zone-model.js';
import { ACCESS_MODE_BY_ID, alarmsOnEntry } from './access-data.js';
// Live or paused, asked through the module that answers it everywhere else --
// the rail words its menu item from the same function, so the badge on a row
// and the item in that row's menu cannot describe different zones.
import { isPaused, pauseApplies } from './zone-pause.js';
// Relative, not '@/', for the same reason the rest of this file is pure: it
// has to run under `node --test`. zoneDetector has no imports of its own.
import { faceProducing, bodyProducing } from '../../../core/services/zoneDetector.js';
import { aiOn } from '../../../core/services/aiConsent.js';
// The SAME question the panel the fix link opens asks before it shows the
// body-detection switch (aiCamera.js cameraFeatures: `hidden` on the
// zone-body row). Asked here through that function and not re-derived, so the
// rail cannot offer a fix in a panel that offers nothing -- see blockedBy.
import { hasRestrictedZone } from '../../../core/services/aiCamera.js';

/**
 * WHY a zone is not working, or null when it is -- and whether the operator
 * can do anything about it.
 *
 * THE ORDER IS THE DESIGN. Several of these can be true at once, and only one
 * is worth saying: the first thing that stands in the way. Said in the wrong
 * order, a customer who has not bought restricted zones is told to switch on
 * a camera that would still not alarm, which is a worse answer than silence.
 *
 *   plan     the account does not include this feature. NO FIX LINK -- there
 *            is nothing the operator can switch on, and offering a button
 *            that cannot work is the defect this whole page has been losing.
 *   ai-off   the camera's master AI switch is off. Fixable, and the link goes
 *            to the one panel where it is switched on.
 *   no-eyes  armed, but neither detector is producing boxes on this camera,
 *            so it watches nothing. Fixable in the same panel, which is also
 *            where the detector is chosen.
 *
 * A FIX LINK IS ONLY OFFERED WHERE THE PANEL IT OPENS CAN FIX IT.
 * ---------------------------------------------------------------
 * `no-eyes` is asked only of a camera that CARRIES the armed zone, as the
 * server counts them (`restrictedZones.armed` on the registry row), because
 * the panel the link opens hides the body-detection switch on a camera with no
 * zone of its own -- rightly: a toggle that saves and changes nothing is worse
 * than no toggle.
 *
 * Which bites on a MULTI-CAMERA zone. A zone drawn on three views is ONE row
 * in `/restricted-zones`, stored against `cameras[0]` (room-settings' saveRoom
 * sends `monitorId: saved.cameras[0]`), so the other two cameras report
 * `armed: 0`. This used to fault them anyway, and the Fix link landed on a
 * drawer with no such switch in it -- the operator arrived at a panel with
 * nothing to change and no way to know why.
 *
 * It was also the wrong camera to name. The engine reads zones by monitorId
 * (zoneIntrusion.service.js `zonesFor`), so the zone never evaluates frames
 * from the other two at all: turning a detector on there would not have made
 * this zone fire. The honest answer is to diagnose the camera the zone is
 * actually armed on, and say nothing about the ones it is not -- which is the
 * same rule as `plan`, one step down: no fix is offered where no fix exists.
 *
 * (That a multi-camera restricted zone is armed on only one of its views is a
 * real gap, and a bigger one than a dead link. It is not this function's to
 * close: the rail reports what is in the way, and it must not invent a fix for
 * something no switch on that panel can change.)
 *
 * "Not counting" is deliberately NOT here. It is not a fault and not fixable
 * by a switch -- it means no head-count stream right now -- and the rail
 * already says it in the subtitle.
 *
 * @param cams   the zone's monitorIds
 * @param byMon  monitorId -> `GET /ai/cameras` row
 * @param plan   { headcount, restricted_zone } from the account's features
 * @param needs  what this zone needs to work: 'restricted' or 'counting'
 */
function blockedBy(cams, byMon, plan, needs) {
  if (needs === 'restricted' && plan.restricted_zone === false) {
    return { code: 'plan', label: 'Not in your plan', cameraId: null };
  }
  if (needs === 'counting' && plan.headcount === false) {
    return { code: 'plan', label: 'Not in your plan', cameraId: null };
  }
  // The FIRST camera with the problem, not a tally. A zone spans cameras and
  // the operator fixes them one at a time; a count would say how much is
  // wrong without saying where to start.
  const rows = cams.map((m) => byMon?.[m]).filter(Boolean);
  if (!rows.length) return null;            // nothing known yet; say nothing

  // `aiOn`, not `enabled !== true`: the master switch is enabled AND a mode
  // that is not 'off', which is what the backend means by isAiEnabled. Read
  // the flag alone and a camera parked at mode 'off' reports "nothing is
  // detecting here" -- a true sentence that sends the operator to the wrong
  // switch -- or, on a counting zone, reports nothing at all.
  const off = rows.find((c) => !aiOn(c));
  if (off) return { code: 'ai-off', label: 'AI is off', cameraId: off.id || null };

  if (needs === 'restricted') {
    // Only the cameras this zone is armed on -- the ones whose panel offers the
    // detector switch. See the note above: on the rest, neither the diagnosis
    // nor the fix would be true.
    const blind = rows.filter(hasRestrictedZone)
      .find((c) => !faceProducing(c) && !bodyProducing(c));
    if (blind) {
      return { code: 'no-eyes', label: 'Nothing is detecting here', cameraId: blind.id || null };
    }
  }
  return null;
}

/**
 * Where "Counting only" sends the operator: this zone, with its access step
 * open.
 *
 * `&rules=access` is what opens the drawer AT the mode selector. Without it
 * the link lands on the zone with the rules drawer SHUT and the access section
 * collapsed inside it -- a link that works, a page that loads, and the one
 * control two clicks away behind furniture. That is the failure c6e41d4 wrote
 * the no-dead-links rule for, and it applies to a link into this page exactly
 * as it does to one into Camera Setup.
 *
 * Built here, beside the diagnosis, for the same reason `aiSetupPath` lives in
 * aiCamera.js: the rail renders the href and a test has to be able to walk it
 * without mounting any JSX.
 */
export function accessStepPath(zoneId) {
  return `/occupancy/zone-setup?zone=${encodeURIComponent(zoneId)}&rules=access`;
}

/** Said on a zone that counts and nothing more. */
export const COUNTING_ONLY_LABEL = 'Counting only — this zone will never raise an entry alert';

/**
 * A zone sitting in counting mode that was probably meant to guard -- or null.
 *
 * NOT A FAULT, and the row marks it as one deliberately (`advisory`): this
 * zone works, the server stored it, and everything it was asked to do it does.
 * The reason it is reported at all is that the thing it does NOT do is
 * invisible: `defaultAccess()` returns `mode: 'public'`, the engine takes its
 * `zone.alertOnEntry === false` early exit, and a rail with nothing to say
 * about any of it stayed silent through three days of an operator waiting for
 * breaches that could not arrive. Silence was the defect.
 *
 * WHICH IS WHY IT IS NARROW. "Counting zone" on its own is not a signal --
 * most zones here are counting areas and are right to be -- so a line on every
 * one of them would be noise that teaches operators to read past this rail,
 * and the next real fault would go unread too. Two signals, both meaning "this
 * zone does nothing at all, or was asked to do something else":
 *
 *   no capacity    a counting zone with no limit alerts on NOTHING: not on
 *                  entry, because it counts, and not on capacity, because
 *                  there is none to exceed. It is a shape that reports a
 *                  number nobody is watching. Every zone drawn through this
 *                  page gets a real limit from its profile (`defaultRoom`
 *                  applies ROOM_PROFILES[0]), so this is not the ordinary
 *                  case -- it is a zone saved under a lockout, whose capacity
 *                  the save forced to 0, now sitting in counting mode.
 *   guard intent   the operator reached this zone through the Restricted zone
 *                  link (`?for=guard`) and it is not a guard zone. That link
 *                  SEEDS a new zone into lockout (zone-kind.js), so the only
 *                  way to arrive here is the case the seeding cannot cover: a
 *                  zone already stored as a counting area, which must keep its
 *                  own mode when opened. The click said one thing and the
 *                  stored zone says another, and this is the one place that
 *                  mismatch can be seen.
 *
 * A zone whose profile and capacity both say "count people here" gets nothing:
 * it is doing what it was built to do.
 *
 * @param room         the stored record, or null/undefined for a live-only row
 * @param guardIntent  the zone id the URL states a guard intent for, if any
 */
export const FACES_ONLY_LABEL = 'Only catches a visible face — someone turned away will not set this off';

/**
 * A zone that ALARMS on a camera that can only see faces.
 *
 * THE SENTENCE WAS RIGHT AND ITS SEVERITY WAS WRONG. It shipped as an
 * ADVISORY -- the row's ordinary icon, grey text, and its green tick left in
 * place -- on the reasoning that the zone works and merely has a blind spot.
 * For a STRICT LOCKOUT that reasoning does not hold. The mode exists to catch
 * the person who is avoiding the camera, and a face-only camera is precisely
 * blind to that person. A zone that cannot do the one thing its mode is for
 * is not a working zone with a limitation.
 *
 * It is also, today, worse than the sentence says. aiFeatureCameras.service.js
 * `zoneGuardCameras()` hands the detector only the cameras carrying
 * `zoneBodyDetection`, which is ABSENT by default -- so a face-only camera is
 * never given to zone-guard at all. Verified on the testing server on
 * 3 December 2026: zone-guard logged "no cameras to analyse" once a minute
 * for days while two correctly armed lockout zones sat there showing green
 * ticks.
 *
 * THE LABEL STILL NAMES THE FACE, NOT THE DETECTOR, and an earlier draft of
 * this change had it the other way round. "The zone detector is not watching
 * this camera" is true now and stops being the useful truth the moment the
 * overlay decoder lands (backend utils/overlayFrame.js): `armedMonitorIds()`
 * selects zones on `enabled` alone with no body filter, so the face service
 * IS already told to post frames for this camera, and once those frames carry
 * boxes the zone starts firing -- for readable faces. The operator's problem
 * then is exactly the sentence below and nothing else. Wording a diagnosis
 * around plumbing that is being repaired in the next commit would have made
 * it wrong on arrival.
 *
 * It is only reachable with face recognition ON. With it off, body detection
 * is MANDATORY rather than optional (zoneBodyRequired / the backend's
 * bodyDetectionRequired) and the zone route refuses to arm without it -- so
 * that combination is already impossible, and saying it here would be a
 * warning about a state the product does not allow.
 *
 * Named on the CAMERA, because the switch is on the camera's own AI panel and
 * `aiSetupPath` opens it with that camera selected. The first such camera, not
 * a tally, for the reason blockedBy gives: a zone spans cameras and they are
 * fixed one at a time.
 */
function facesOnly(room, cams, byMon) {
  if (!room?.id || room.broken) return null;
  // ONLY A LOCKOUT, and this is a correctness guard rather than a narrowing.
  // The fix this points at is zone-body detection, and an allow-list
  // zone is BROKEN by it: the engine excuses a person whose box carries a
  // name on the list, and zone-guard's boxes carry none ever, so authorised
  // staff would raise a breach like an intruder (zoneProducer.service.js).
  // Advising it there would be advice that makes the zone worse. That mode is
  // not selectable today, but it is coming back, and a rule that is only
  // right by accident of what the UI currently offers is a trap for whoever
  // returns it.
  if (room.access?.mode !== 'lockout') return null;
  const rows = (cams || []).map((m) => byMon?.[m]).filter(Boolean);
  if (!rows.length) return null;
  // Only the cameras this zone is actually armed on carry the switch, so only
  // those can be diagnosed -- the same narrowing blockedBy applies to
  // 'no-eyes', and for the same reason.
  const partial = rows.filter(hasRestrictedZone)
    .find((c) => aiOn(c) && faceProducing(c) && !bodyProducing(c));
  if (!partial) return null;
  return {
    code: 'faces-only',
    label: FACES_ONLY_LABEL,
    cameraId: partial.id || null,
    zoneId: null,
    // NO `advisory` FLAG, and that absence is the whole change. The rail
    // reads it to decide between the wrench and the ordinary icon, and
    // between a fix link and a grey line -- so an advisory here left a zone
    // that catches nobody wearing the same green tick as one that works.
    // The link is unchanged: it lands on the camera's AI panel, which holds
    // the switch that clears this (the rule from c6e41d4).
  };
}

export const PAUSED_LABEL = 'Paused \u2014 this zone is not guarding until you resume it';

/**
 * A zone the operator switched off -- or null.
 *
 * THE DEFECT CHAPTER 23 DOCUMENTED WAS A ZONE THAT IS SILENTLY OFF, and a
 * pause is a new way to reach that state. So the state gets a label, in the
 * same place every other "this zone is not doing what you think" line goes.
 * Without it, pausing would have been a feature whose cost is the exact
 * failure this rail was built to end: a row that looks armed over a room
 * nothing is watching.
 *
 * NOT A FAULT, and `advisory` is how the rail is told so: nothing is broken,
 * nobody needs to fix a camera, and a wrench here would send an operator
 * hunting for a break they made on purpose. What it is, is the REASON THE ZONE
 * IS QUIET -- which is why it outranks the camera faults below it rather than
 * sitting with the advisories.
 *
 * ONLY A ZONE THAT ALARMS, and this is the same rule `facesOnly` applies one
 * function down. `enabled` is the restricted-zone row's flag: it decides
 * whether the intrusion engine arms this zone, and it has nothing to do with
 * head counting, which is configured on the camera. So a counting area with
 * the flag off goes on counting exactly as before -- "Paused" over it would
 * name a state that changes nothing, and the rail would be offering a Resume
 * that resumes nothing. That zone has its own line already ("Counting only"),
 * and it is the true one.
 *
 * A BROKEN zone is not called paused either. A zone with no camera left has a
 * worse thing to say, and it says it in the subtitle.
 *
 * The link this carries is the odd one out in this file, deliberately: no
 * camera and no page. Nothing in Camera Setup resumes a zone, and neither
 * does the zone editor -- the switch is the Resume item on this very row, so
 * the rail renders the control itself rather than a link to somewhere it
 * lives. That is the strongest form of the rule from c6e41d4: the fix is not
 * a link to a control, it IS the control. `zoneId` names what gets changed,
 * as `counting-only` does, so nothing has to infer it from the row.
 */
function pausedReason(room) {
  if (!room?.id || room.broken) return null;
  if (!isPaused(room) || !pauseApplies(room)) return null;
  return {
    code: 'paused',
    label: PAUSED_LABEL,
    cameraId: null,
    zoneId: room.id,
    advisory: true,
  };
}

function countingOnly(room, guardIntent) {
  // No stored record at all. This is the whole-view card buildRegionZones
  // emits for a camera that is counting with nothing drawn on it -- not a
  // zone, so not a zone with the wrong mode. The row already says "Not
  // configured".
  if (!room?.id) return null;
  // Already saying something worse, and something actionable.
  if (room.broken) return null;
  const meantToGuard = guardIntent && guardIntent === room.id;
  const noLimit = !(Number(room.maxCapacity) > 0);
  if (!meantToGuard && !noLimit) return null;
  return {
    code: 'counting-only',
    label: COUNTING_ONLY_LABEL,
    // No camera. Nothing on any camera's panel changes what a zone ALARMS on
    // -- that is this zone's own access mode -- and offering the AI Detection
    // link here would be the dead link c6e41d4 removed, rebuilt for a new
    // reason. The zone is what gets fixed, so the zone is what is named.
    cameraId: null,
    zoneId: room.id,
    // The row keeps its ordinary icon and its grey line: a wrench here would
    // tell an operator their working zone is broken.
    advisory: true,
  };
}

/** One row, from whichever of the two sources know this id. */
function row(id, live, room, at, byMon, plan, guardIntent) {
  // A zone synced from the server carries no profile -- that field has no
  // column there -- so the subtitle degrades to the next most useful fact
  // rather than printing "Not configured" beside a green tick.
  const profile = PROFILE_BY_ID[room?.profile];
  const mode = ACCESS_MODE_BY_ID[room?.access?.mode];
  // A stored record normalizeZone could not make work -- today, one with no
  // camera left on it. It is listed so it can be seen and deleted, and it
  // says what is wrong instead of a profile that no longer means anything.
  const broken = room?.broken || null;
  // A zone that ALARMS on entry, rather than one that merely counts.
  //
  // Asked through the shared helper, not inline: the save path asks the same
  // question (toApi's `alertOnEntry`), and a rail that answered it its own
  // way could diagnose a zone as a counting area while saving it as one that
  // alarms -- the exact mismatch this rail exists to make visible. The
  // subtitle below shows the mode and does NOT re-derive this question for
  // itself, for the same reason.
  const restricted = alarmsOnEntry(room);
  const cameras = live?.cameraIds || room?.cameras || [];
  // THE ORDER IS THE DESIGN, and the pause moved into the middle of it.
  //
  //   plan     still first. An account that does not include restricted
  //            zones cannot arm one, so the licence check refuses the resume
  //            -- and a Resume offered there is the dead control this page
  //            keeps taking out. Nothing to switch on, nothing offered.
  //   paused   then the pause, ABOVE the camera faults. It is the reason the
  //            zone is quiet right now; a camera's missing detector is the
  //            reason it would be quiet if it were running. Saying the second
  //            while the first is true sends an operator to fix a camera for
  //            a zone that would still not guard when they came back.
  //   faults   then the camera, then the advisory that fits the mode.
  //
  // THE TRADE: a zone that is paused AND on a blind camera says only that it
  // is paused, and the resume is then refused -- with that camera's own
  // sentence, which is the same words this row would have shown. So the fact
  // is deferred, not lost.
  const camera = blockedBy(cameras, byMon, plan, restricted ? 'restricted' : 'counting');
  const reason = (camera?.code === 'plan' && camera)
    || pausedReason(room)
    || camera
    || (restricted ? facesOnly(room, cameras, byMon) : countingOnly(room, guardIntent));
  return {
    id,
    label: live?.label || room?.name || 'Unnamed zone',
    restricted,
    // SWITCHED OFF BY THE OPERATOR. Read from `reason` rather than from the
    // record, so the flag that paints the row and the line that explains it
    // are the same answer: a zone this file will not call paused (a counting
    // area, where the flag changes nothing, or a broken one, which has worse
    // to say) must not wear the badge either.
    paused: reason?.code === 'paused',
    // THE ORDER IS THE DESIGN, one level up from blockedBy's own ordering.
    // A real fault always wins: `countingOnly` is advice about a zone that
    // WORKS, and a zone whose camera has AI off has a worse problem than the
    // kind of alert it would raise if it ran. `||` is the ranking, so a
    // reason added to blockedBy later cannot be pushed under this one by
    // accident.
    //
    // It sits outside blockedBy on purpose: that function diagnoses CAMERAS
    // and says nothing without a registry to read ("silence, not accusation"),
    // while this is a question about the zone's own stored record and is
    // answerable before any camera list has loaded.
    // A real fault always wins, then the advisory that fits the MODE: a
    // counting zone is told it will never alarm, an alarming one is told what
    // its detector cannot see. Neither question applies to the other mode, so
    // they share the slot rather than competing for it.
    blocked: reason,
    // Monitor ids, as the rail's row click, camera count and delete payload
    // all expect. (`live.cameras` is camera NAMES -- not this.)
    cameras,
    // null, not 0: see the note at the top of this file.
    count: live ? live.count : null,
    // The stored limit wins over the live card's, as it always has here:
    // effectiveCapacity reports 0 for a zone inside its off-hours lock, and
    // this rail is where the limit is edited, so it has to show the number
    // being edited rather than the one in force at this minute.
    capacity: Number(room?.maxCapacity) || live?.capacity || 0,
    // Derived for a zone with no live card, rather than left undefined: a
    // lockout over a whole uncounted view is the case this list was losing,
    // and dropping its lock would be losing it a second way. Same expression
    // regionZone uses.
    locked: live ? live.locked : Boolean(room?.offHoursLock) && !withinHours(room, at),
    broken,
    // A broken zone is stored but not working, so it does NOT take the green
    // tick -- and it lands where the sort already puts anything unconfigured,
    // at the top, which is where something needing attention belongs.
    configured: Boolean(room) && !broken,
    // THE ACCESS MODE FIRST, the profile behind it.
    //
    // The order was the other way round, and the profile always won: every
    // zone this page creates gets one, because `defaultRoom()` applies
    // ROOM_PROFILES[0] to all of them. So the mode -- computed on the line
    // above, and the only field that says whether the zone ALARMS -- never
    // reached the screen, and the rail printed "Workplace" over a room nobody
    // may enter. An operator reading their zone list could not tell a
    // counting area from a no-entry zone, which is the one distinction this
    // list has to carry.
    //
    // The profile is kept as the fallback rather than dropped: it is the only
    // thing a zone with no access record has to say for itself (every zone
    // saved before access modes existed), and it was the subtitle those rows
    // already showed.
    //
    // A zone synced from the server has NEITHER -- no profile column there,
    // and no access record until it is edited here -- so it degrades to
    // "Configured" rather than printing "Not configured" beside a green tick.
    // PAUSED COMES FIRST, ahead of the mode and the profile. What a zone is
    // for matters less than whether it is doing it: "Strict lockout" on a row
    // that is switched off is a true sentence that reads as a working zone,
    // which is the whole of the defect chapter 23 wrote down.
    subtitle: broken
      ? (BROKEN_LABEL[broken] || 'Needs attention')
      : [
        reason?.code === 'paused' ? 'Paused' : null,
        mode?.label || profile?.label || (room ? 'Configured' : 'Not configured'),
      ].filter(Boolean).join(' \u00b7 '),
  };
}

/**
 * The "By zone" list, searched and ordered exactly as it was before: anything
 * unconfigured first (Number(false) sorts ahead of Number(true)), then by
 * name.
 *
 * A zone sorts by what it IS, never by a count -- so a zone nothing is
 * counting cannot fall in among the empty ones.
 */
export function zoneRows({
  saved = {}, regionZones = [], draft = null, query = '', at = new Date(),
  // monitorId -> `GET /ai/cameras` row, and the account's features. Both
  // OPTIONAL and both default to "do not claim anything": with no registry
  // there is nothing to diagnose, and an absent plan flag means unknown
  // rather than missing, so a page that has not loaded them yet says nothing
  // instead of telling every customer they have not bought the feature.
  camByMonitor = null, plan = {},
  // The zone id the URL states a guard intent for (`?for=guard`), or null.
  //
  // READ LIVE, never stored. The intent is what one click meant, so it is
  // true while the operator is standing on that link and false afterwards --
  // which is exactly the life it should have. Persisting it onto the zone
  // would turn a question asked once into a line the operator cannot clear
  // except by making it true, and a zone that deliberately counts would carry
  // "you meant this to guard" for ever. The durable half of this signal is
  // the capacity one, which reads the stored record.
  guardIntent = null,
} = {}) {
  const live = new Map((regionZones || []).map((z) => [z.id, z]));
  const rows = [];
  const seen = new Set();
  const add = (r) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    rows.push(r);
  };

  // Live cards first, in the order the dashboard sorted them, so nothing that
  // was already listed moves relative to a row with the same name.
  for (const z of regionZones || []) add(row(z.id, z, saved?.[z.id], at, camByMonitor, plan, guardIntent));
  // Then every stored zone none of those covered: the rows this list lost.
  for (const [id, room] of Object.entries(saved || {})) {
    add(row(id, live.get(id), room, at, camByMonitor, plan, guardIntent));
  }
  // And the zone being drafted, if no store has it yet -- a zone that vanished
  // from the rail the moment it was created would read as a failed click. Once
  // saved it is already above, under its stored name, so this cannot double it.
  if (draft?.id && !saved?.[draft.id]) {
    add({
      id: draft.id,
      label: draft.name || 'New zone',
      // A draft has no stored access mode yet, so it is not called restricted
      // and carries no diagnosis: nothing is wrong with a zone still being
      // drawn, and saying so would be the page complaining about itself.
      restricted: false,
      blocked: null,
      // A zone still being drawn has never been armed, so it cannot be
      // paused: there is no row on the server to switch off. The rail offers
      // no pause on it either, for the same reason it offers no delete.
      paused: false,
      cameras: draft.cameras || [],
      count: null,
      capacity: Number(draft.maxCapacity) || 0,
      locked: false,
      broken: null,
      configured: false,
      subtitle: 'Not configured',
    });
  }

  const q = String(query || '').trim().toLowerCase();
  return rows
    .filter((z) => !q || z.label.toLowerCase().includes(q))
    .sort((a, b) => Number(a.configured) - Number(b.configured) || a.label.localeCompare(b.label));
}
