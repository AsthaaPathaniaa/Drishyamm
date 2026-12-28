/**
 * Why a camera this page says is ON is not being counted — and why a zone
 * drawn on it has no number.
 *
 * Both questions have the same shape, and the page could answer neither.
 *
 * THE WALL IS BUILT FROM THE DETECTOR, NOT FROM THE REGISTRY. A tile exists
 * for every stream `GET /streams` returns. So a camera the operator ticked in
 * the picker, that the detector is NOT counting, has no tile at all: the
 * header says "6/20 cameras", six cameras are selected, and four tiles are on
 * screen. Nothing on the page accounts for the other two, and the picker shows
 * them ticked with a grey rectangle where the picture should be.
 *
 * That gap became reachable the day the camera's own AI switch started
 * governing every feature rather than only face recognition (backend
 * aiFeatureCameras.service.js, `eligible`). Head count used to be
 * `settings.headcount.enabled` ALONE, read inside the detector; it now also
 * requires the camera's master AI switch, which is the right rule -- one
 * switch an operator is shown should govern the services it appears to govern
 * -- but this page's own tick only ever wrote `settings.headcount.enabled`.
 * So the page can put a camera in a state it then cannot explain: ticked
 * here, excluded there, silent in both places.
 *
 * ZONES ARE THE SAME DROP, ONE LEVEL DOWN. The detector seeds `zone_counts`
 * with every configured area at 0 (head-count stream_worker.py), precisely so
 * "nobody is in the room" can be told apart from "the room is not counted".
 * So a counted camera that reports NO areas, while the registry says a zone is
 * drawn on it, is telling us the shape has not reached it: the registry write
 * landed and the detector's 15-second poll has not caught up, or never will.
 * The tile used to render that as "Detection area" over the whole-view number,
 * which is the one reading it is not.
 *
 * THE DETECTOR'S CAPS ARE THE THIRD DROP, and the only one this file cannot
 * work out for itself. The service refuses to open more than `max_streams`
 * cameras at all, and more than `max_streams_per_host` on any one recorder --
 * both deliberate, the second because entry NVRs stop answering past a
 * handful of concurrent sessions and take every camera on them offline. A
 * camera either cap holds back is ENABLED AND NOT RUNNING: a third state, not
 * on and not off, that the page had no vocabulary for. It could half-guess
 * the first cap by comparing counts, and could not see the second at all --
 * a camera whose recorder is full while the detector has slots to spare is
 * arithmetically indistinguishable from one that started a second ago.
 *
 * So the service now names them: GET /health carries `deferred`, one entry per
 * held-back camera with the cap that stopped it (head-count source.py
 * `select_streams`). Where it has spoken this file repeats it; where it has
 * not -- an older detector -- it falls back to the old guess. See
 * `reportsDeferred`, which is what tells those two apart.
 *
 * Its one import is the AI-consent rule in core/services/aiConsent.js, which
 * is pure too, so this still runs under `node --test` -- the JSX around it
 * cannot be loaded there. It decides nothing: `eligible` on the server is the
 * authority, and this is what the operator is TOLD.
 */

import { aiOn, errorText } from '../../core/services/aiConsent.js';

/** The camera's master AI switch is off. Fixable from this page. */
export const AI_OFF = 'ai-off';
/** The VMS cannot reach the camera. Not a head-count problem. */
export const OFFLINE = 'offline';
/** Nothing is visibly wrong; the detector has not started it yet. */
export const WAITING = 'waiting';
/**
 * The detector is already counting as many cameras as it will open.
 *
 * Reported by the service when it can be (`deferred` in GET /health names the
 * camera and the cap), and only INFERRED -- from `counting >= max` -- when
 * talking to an older detector that does not send it.
 */
export const AT_CAPACITY = 'at-capacity';
/**
 * The camera's RECORDER is already sending as many streams as it will answer.
 *
 * This one can only ever be reported, never inferred, and that is why the
 * service had to start saying it. The per-recorder cap is not about our
 * capacity: entry NVRs stop answering past a handful of concurrent RTSP
 * sessions and take EVERY camera on them offline. So a camera can be held
 * back while the detector has slots to spare -- `counting >= max` is false,
 * the page's own arithmetic says nothing is full, and the camera still never
 * starts. It used to be told "the detector has not started it yet", for ever.
 *
 * Not fixable from this page, and deliberately not offered as one: the fix is
 * to count fewer cameras on that recorder, or to put it behind the relay.
 * Raising the cap is the one action that can take the recorder down.
 */
export const RECORDER_FULL = 'recorder-full';
/**
 * The camera is outside its own counting hours. The ONLY reason in this file
 * that is not a fault: the operator asked for this, and it is the system
 * obeying them. Carries `normal: true`, which keeps it out of the amber strip
 * -- a warning that appears every night at ten o'clock teaches an operator to
 * stop reading warnings.
 */
export const OUTSIDE_HOURS = 'outside-hours';
/**
 * The head-count service itself is not answering, so NOTHING is being counted.
 *
 * Without this the page told every ticked camera the same lie. With the
 * detector unreachable there are no streams at all, so each camera fell
 * through to WAITING -- "the detector has not started it yet" -- which reads
 * as a camera that is seconds early and sends an operator to wait for
 * something that is never coming. The cause is one service, not twenty
 * cameras, and it is the one fact worth printing on each of them.
 *
 * Not fixable from this page, and deliberately not offered as one: the
 * service is started on the server, not from a browser.
 */
export const DETECTOR_DOWN = 'detector-down';

/** Does the operator want this camera counted? */
export const wanted = (cam) => cam?.headcount?.enabled === true;

/**
 * Does this detector report its deferred set at all?
 *
 * The difference between an EMPTY list and a MISSING field, and the page acts
 * on it: an empty list is the service saying "nothing is held back", which
 * rules capacity out; a missing field is a service too old to have an
 * opinion, and only then does the page fall back to guessing from the counts.
 * Collapsing the two would make a healthy new detector look like an old one.
 */
export function reportsDeferred(detector) {
  return Array.isArray(detector?.deferred);
}

/**
 * The reason the SERVICE gave for holding this camera back, or null.
 *
 * Matched on monitorId, which is what the detector keys a stream by and what
 * the registry row carries -- the same join the wall already makes.
 */
export function deferredFor(detector, cam) {
  if (!reportsDeferred(detector)) return null;
  const id = cam?.monitorId;
  if (!id) return null;
  const hit = detector.deferred.find((d) => d && String(d.monitorId) === String(id));
  if (!hit) return null;

  const n = Number(hit.capValue) || 0;
  if (hit.reason === 'recorder-cap') {
    // The recorder is NAMED when the service names it. A deployment has
    // several, and "a recorder is full" sends an operator to check them all.
    const which = hit.host ? `its recorder (${hit.host})` : 'its recorder';
    return {
      code: RECORDER_FULL,
      line: `${which} is already sending ${n} cameras, which is all it will answer`,
      fix: '',
      fixable: false,
    };
  }
  // `service-cap`, and anything a later service adds: the detector held it
  // back for capacity and we know no more than that. An unknown reason code
  // must still produce a sentence -- falling through to "not started yet"
  // for a camera the service has explicitly deferred is the exact defect
  // this function exists to remove.
  return {
    code: AT_CAPACITY,
    line: n > 0
      ? `the detector is already counting ${n} cameras, which is all it will open`
      : 'the detector is already counting as many cameras as it will open',
    fix: '',
    fixable: false,
  };
}

/**
 * Why `cam` is not being counted, or null when there is nothing to say.
 *
 * Null for a camera nobody asked to count, and null for one that IS counting:
 * this is the gap between the two, and only the gap.
 *
 * @param cam      a `GET /ai/cameras` row
 * @param running  is the detector serving a stream for it right now?
 * @param detector `detectorCapacity(...)` from GET /health -- how many cameras
 *                 the service will open, how many it has open, whether it is
 *                 answering, and `deferred`: the cameras it says a cap is
 *                 holding back. Optional: with none of it the capacity cases
 *                 simply are not reported, which is what happens while
 *                 /health is still loading or when an older detector sends
 *                 neither the caps nor the deferred set.
 *
 *                 PASS IT. Every caller should: omitting it is why the camera
 *                 picker told a deferred camera "the detector has not started
 *                 it yet" while the wall, three feet away, named the cap.
 * @returns {{ code, line, fix, fixable }|null}
 */
export function notCountingReason(cam, running = false, detector = {}) {
  if (!wanted(cam)) return null;
  if (running) return null;

  if (!aiOn(cam)) {
    return {
      code: AI_OFF,
      // Named as the switch the operator actually saw, not as the field.
      line: 'its AI is switched off, so no service reads it',
      fix: 'Turn AI on',
      fixable: true,
    };
  }

  // SECOND, because it is CERTAIN and the three below it are not. A camera
  // outside its hours has been dropped from the registry list on purpose, so
  // "the VMS cannot reach it", "the detector is full" and "not started yet"
  // are all true-but-irrelevant things to say about it -- and the first of
  // them would send an operator to check a camera that is working perfectly.
  //
  // It ranks BELOW the AI switch, which outranks everything: AI off means this
  // camera will not count when its window opens either, so that is the bigger
  // fact and the only one with an action attached.
  //
  // `=== false` STRICTLY. `countingNow` is computed by the server
  // (aiFeatureCameras.withinCountWindow, reported on the camera row), and a
  // row that does not carry it at all -- an older backend, a cached response --
  // means UNKNOWN, not paused. Reading absent as paused would explain away a
  // genuinely broken camera as a schedule nobody set.
  if (cam?.headcount?.countingNow === false) {
    const w = cam.headcount.countWindow || {};
    const hours = w.from && w.to;
    return {
      code: OUTSIDE_HOURS,
      line: hours
        ? `it counts only between ${w.from} and ${w.to}, and it is outside those hours`
        : 'it is outside its counting hours',
      // Nothing to offer. The fix for "it is doing what you told it" is to
      // change the hours, which lives on the camera's own card next to the
      // number it governs -- not on a page-wide strip, where one button would
      // have to pick which camera's schedule to edit.
      fix: '',
      fixable: false,
      normal: true,
      // When it comes back. Outside a window, the next opening is always its
      // start -- true for 09:00-17:00 at midnight and for 22:00-06:00 at noon.
      resumesAt: hours ? w.from : null,
    };
  }

  if (String(cam?.status || '').toLowerCase() === 'offline') {
    return {
      code: OFFLINE,
      line: 'the VMS cannot reach the camera',
      fix: '',
      fixable: false,
    };
  }

  // ABOVE BOTH CAPACITY ANSWERS, and this is load-bearing now. The page keeps
  // the LAST good /health when a poll fails, so with the service down
  // `deferred` is still populated -- with a list describing a service that is
  // no longer running. Asked first, it would tell an operator their recorder
  // was full when the truth is that nothing is counting anything. The cap is
  // not why this camera is idle once the detector has stopped answering.
  //
  // Still below OFFLINE and the AI switch: a camera with a problem of its own
  // keeps reporting that problem, so a dead service cannot mask a camera the
  // VMS has also lost, or one whose AI a human switched off.
  if (detector?.reachable === false) {
    return {
      code: DETECTOR_DOWN,
      line: 'the head-count service is not responding, so nothing is being counted',
      fix: '',
      fixable: false,
    };
  }

  // WHAT THE SERVICE ITSELF SAID, before anything this page works out on its
  // own. The detector names the cameras a cap held back and which cap did it
  // (source.py `select_streams` → /health `deferred`), so where it has spoken
  // there is nothing to infer.
  const held = deferredFor(detector, cam);
  if (held) return held;

  // The detector is full, WORKED OUT rather than told. Only reached against a
  // service too old to send `deferred` -- a newer one would have answered
  // above, and `reports` below is what tells the two apart.
  //
  // It used to be the only answer available, and it is a guess: it says the
  // service is full, not that THIS camera is one of the ones it dropped. The
  // per-recorder cap it cannot see at all. Kept so an older detector keeps
  // the answer it already gave, rather than falling back to "not started yet"
  // the day this shipped.
  if (!reportsDeferred(detector) && atCapacity(detector)) {
    return {
      code: AT_CAPACITY,
      line: `the detector is already counting ${detector.max} cameras, which is all it will open`,
      fix: '',
      fixable: false,
    };
  }

  return {
    code: WAITING,
    // Still deliberately not an error: the detector polls the registry every
    // ~15s, so a camera ticked seconds ago is simply early.
    line: 'the detector has not started it yet',
    fix: '',
    fixable: false,
  };
}

/** Is the detector already serving every stream it will open? */
export function atCapacity({ max = 0, counting = 0 } = {}) {
  return Number(max) > 0 && Number(counting) >= Number(max);
}

/**
 * The cap, read from GET /health.
 *
 * Absent means unknown, not unlimited: an older detector sends no caps, and
 * reporting "no limit" for one would be a worse answer than reporting none.
 */
export function detectorCapacity(health, countingNow = 0, reachable = true) {
  return {
    max: Number(health?.max_streams) || 0,
    perHost: Number(health?.max_streams_per_host) || 0,
    counting: Number(countingNow) || 0,
    // Only `false` means unreachable. A caller that does not pass it (and
    // every existing one) gets `true`, so an older call site cannot silently
    // start reporting a dead detector on a healthy one.
    reachable: reachable !== false,
    // The cameras the service says a cap is holding back, UNTOUCHED: an array
    // when it reported one (empty included), and NO KEY AT ALL when it did
    // not. Two deliberate choices:
    //
    //   Not normalised to []. That would tell the page "nothing is held back"
    //   on behalf of a service that never said so -- see reportsDeferred,
    //   which is the only reader of that distinction.
    //
    //   Absent rather than `undefined`, so the object an older detector
    //   produces is byte-for-byte the one it produced before this field
    //   existed. A key holding `undefined` is a key, and it would have
    //   changed the shape for every deployment that gains nothing from it.
    ...(Array.isArray(health?.deferred) ? { deferred: health.deferred } : {}),
  };
}

/**
 * The cameras holding the detector's slots right now, as the dialog lists them.
 *
 * This is the whole point of the change this function belongs to. The cap is
 * not the operator's to raise -- the per-recorder half of it is PROTECTIVE,
 * because entry NVRs stop answering past a few concurrent RTSP sessions and
 * take every camera on them offline -- but WHICH cameras hold the slots is
 * entirely theirs, and the page already knows. Offering the allocation instead
 * of the cap gives them a real decision and never offers the dangerous one.
 *
 * Ordered as the registry gave them, so the list reads the same way twice.
 *
 * @param camList    `GET /ai/cameras` rows
 * @param runningIds Set of monitorIds the detector is serving
 * @param exclude    the camera being ticked, which is not a holder
 */
export function capacityHolders(camList = [], runningIds = new Set(), exclude = null) {
  const skip = exclude?.monitorId || null;
  return (Array.isArray(camList) ? camList : [])
    .filter((c) => c?.monitorId && c.monitorId !== skip && runningIds.has(c.monitorId))
    .map((c) => ({ id: c.id, monitorId: c.monitorId, name: c.name || c.monitorId }));
}

/**
 * What to say before ticking a camera the detector has no room for.
 *
 * WARNS, it does not block. The tick is still meaningful: it is a standing
 * instruction, and the camera starts the moment another is turned off. Refusing
 * it would make the operator remember to come back.
 *
 * THE PER-HOST CAP IS DELIBERATELY NOT MENTIONED. It used to be, in every
 * instance of this dialog. But this dialog is raised from exactly one
 * condition -- `atCapacity(detector)`, which is `counting >= max` -- so the
 * TOTAL cap is always the one that stopped this camera, and the per-recorder
 * cap never is. A true sentence about the limit that is not binding makes the
 * limit that IS binding harder to read, and on a deployment using relay URLs
 * the per-host cap does not apply at all.
 *
 * The "ask whoever runs this deployment" line is kept but demoted to a
 * footnote, for the case where they genuinely need more capacity. It is a
 * footnote and not an action because raising the cap can take an NVR down, and
 * a dialog should only ever offer the safe decision.
 */
export function capacityCopy(cam, detector = {}) {
  const { max, counting } = detectorCapacity(
    { max_streams: detector.max, max_streams_per_host: detector.perHost },
    detector.counting,
  );
  const name = cam?.name || cam?.monitorId || 'This camera';
  return {
    title: 'The detector is already full',
    body: `It counts up to ${max} cameras at once and is counting ${counting}. `
      + `${name} will be saved as "should be counted", but nothing will count it `
      + 'until a slot frees up.',
    /** The two things the operator can actually do, in the order to try them. */
    choices: {
      untick: 'Turn one of these off to make room:',
      hours: `Or give ${name} different counting hours from one of them, so the two `
        + 'share a slot. Sixteen cameras fit eight slots if they do not all want '
        + 'the same hours.',
    },
    footnote: 'Raising the limit itself is a server setting — ask whoever runs this '
      + 'deployment.',
    confirmLabel: 'Tick it anyway',
  };
}

/**
 * Every camera the operator turned on that the detector is not counting, each
 * with its reason. Ordered as the registry gave them, so the list reads the
 * same way twice.
 *
 * @param camList    `GET /ai/cameras` rows
 * @param runningIds Set of monitorIds the detector is serving
 */
export function notCounting(camList = [], runningIds = new Set(), detector = {}) {
  const out = [];
  for (const cam of camList || []) {
    const reason = notCountingReason(
      cam, runningIds.has?.(cam?.monitorId) === true, detector,
    );
    if (reason) out.push({ cam, reason });
  }
  return out;
}

/** "Camera 3 and Camera 7" — the Oxford-less join the save messages use. */
export function andList(items = []) {
  const list = items.filter(Boolean).map(String);
  if (!list.length) return '';
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/**
 * One sentence naming the cameras that are not counting and why, or null when
 * every selected camera is counted.
 *
 * Cameras are NAMED rather than tallied while there are few enough to read: a
 * count tells an operator that something is wrong without telling them where,
 * which is the complaint this whole file exists to answer. Past four it
 * becomes a tally, because a sentence listing nine cameras is not read.
 *
 * Grouped by reason, because the reasons take different actions.
 */
export function notCountingSummary(items = [], nameOf = (c) => c?.name || c?.monitorId) {
  if (!items.length) return null;

  const byCode = new Map();
  for (const { cam, reason } of items) {
    if (!byCode.has(reason.code)) byCode.set(reason.code, { reason, names: [] });
    byCode.get(reason.code).names.push(nameOf(cam));
  }

  const parts = [];
  for (const { reason, names } of byCode.values()) {
    const who = names.length > 4
      ? `${names.length} cameras`
      : andList(names);
    const verb = names.length === 1 ? 'is' : 'are';
    parts.push(`${who} ${verb} not counting because ${reason.line}`);
  }
  return `${parts.join('; and ')}.`;
}

/**
 * Split the not-counting cameras into the ones that are WRONG and the ones
 * that are merely OFF DUTY.
 *
 * Both still have to be accounted for -- the wall is built from the detector's
 * streams, so either kind has no tile at all, and a camera with no tile and no
 * sentence is the original defect this file was written to remove. What differs
 * is the REGISTER they are said in: a fault is amber and asks for something, a
 * scheduled pause is a quiet line that confirms the camera is behaving.
 *
 * Kept as two functions over one flag read at the call site so that adding a
 * second non-fault reason later cannot leave one strip behind.
 */
export function faults(items = []) {
  return items.filter(({ reason }) => reason && !reason.normal);
}

/** The cameras that are off duty by their own schedule, and nothing else. */
export function paused(items = []) {
  return items.filter(({ reason }) => reason?.normal === true);
}

/**
 * The cameras whose only problem is the AI switch — the one reason an operator
 * can act on without leaving this page.
 */
export function fixable(items = []) {
  return items.filter(({ reason }) => reason?.fixable).map(({ cam }) => cam);
}

/**
 * Is a zone drawn on this camera that the detector is not applying?
 *
 * The detector seeds `zone_counts` at 0 for every area it has, so an empty
 * breakdown on a camera the registry says is scoped means the shape has not
 * reached it. Until it does, the headline number is the WHOLE VIEW -- which is
 * the opposite of what an outline drawn over the picture claims.
 *
 * @param stream the enriched stream row: `zones` from the registry,
 *               `zone_counts` from the detector.
 */
export function zonesPending(stream) {
  const drawn = (stream?.zones || []).filter((z) => z && z.enabled !== false);
  if (!drawn.length) return false;
  return Object.keys(stream?.zone_counts || {}).length === 0;
}

/** What the tile should say it is counting. */
export const ZONE_PENDING_LABEL = 'Detection area drawn, not yet applied · counting the whole view';

/* ── consent to switch the camera's AI on ───────────────────────────────────
 *
 * Counting cannot start while the camera's master AI switch is off, and the
 * switch an operator is given here only asks for counting -- so something has
 * to turn the master on, and that something must ASK, not decide.
 *
 * That rule is not head count's to state: it governs every feature behind the
 * master switch, and it lives in core/services/aiConsent.js with its
 * reasoning. What belongs here is the WORDING of the question, which is
 * head-count copy and nobody else's -- see `consentCopy` below.
 */

/* ── when a save does not land ──────────────────────────────────────────────
 *
 * A tick that springs back with no message is this whole file's complaint,
 * committed by the page that was written to fix it. Every save here can be
 * refused for reasons the operator can act on and cannot guess:
 *
 *   the account's head-count licence is used up
 *   the camera was deleted in another tab
 *   the backend is unreachable
 *
 * None of those is a consent question, so none of them opened the dialog, and
 * the catch simply put the tick back. Silent.
 */

/**
 * One line for the saves that did not land, or null when none failed.
 *
 * Grouped by REASON rather than listed per camera: twenty cameras refused for
 * one exhausted licence is one fact, and twenty copies of it is noise that
 * hides the second reason underneath.
 *
 * @param failures `[{ cam, message }]`
 */
export function saveFailureSummary(failures = []) {
  const real = (failures || []).filter(Boolean);
  if (!real.length) return null;

  const byReason = new Map();
  for (const { cam, message } of real) {
    const key = String(message || errorText());
    if (!byReason.has(key)) byReason.set(key, []);
    byReason.get(key).push(cam?.name || cam?.monitorId || 'a camera');
  }

  const parts = [];
  for (const [message, names] of byReason.entries()) {
    const who = names.length > 4 ? `${names.length} cameras` : andList(names);
    // The server's sentence is already a sentence, so it is not re-punctuated
    // into the middle of this one.
    parts.push(`${who}: ${message.replace(/\.$/, '')}`);
  }
  return `Not saved — ${parts.join('; ')}.`;
}

/**
 * What the dialog says, as `{ title, body, confirmLabel, cameras }`.
 *
 * The body names all three things an operator needs to decide: what is off,
 * what will be switched on, and what will NOT be — because the obvious worry
 * about "turn AI on" is face recognition, and the answer is no.
 *
 * Takes one camera or a LIST, because "Turn all on" in the picker can need
 * consent for several at once and asking once per camera would be a queue of
 * identical dialogs. Few enough to read are NAMED; past four it is a count,
 * the same rule the not-counting sentence uses.
 */
export function consentCopy(input) {
  const cameras = (Array.isArray(input) ? input : [input]).filter(Boolean);
  const names = cameras.map((c) => c?.name || c?.monitorId).filter(Boolean);
  const many = cameras.length > 1;
  const who = !cameras.length ? 'this camera'
    : names.length > 4 ? `${cameras.length} cameras`
      : andList(names);
  return {
    cameras,
    title: many
      ? `Switch AI on for ${cameras.length} cameras?`
      : 'Switch AI on for this camera?',
    body: `${who} ${many ? 'have' : 'has'} AI switched off, so ${many ? 'they cannot' : 'it cannot'} `
      + `count people yet. Switching AI on lets the detector count them. ${many ? 'They count' : 'It counts'} `
      + 'only — faces are not matched, and no other AI feature is started. You can switch '
      + 'it off again in Camera Setup.',
    confirmLabel: many ? `Switch AI on for ${cameras.length} and count` : 'Switch AI on and count',
  };
}

/* ── the wall itself ─────────────────────────────────────────────────────── */

/**
 * One row per camera the wall should show.
 *
 * THE WALL USED TO BE `streams.map(...)` AND NOTHING ELSE, which is the fault
 * this function exists to fix. A tile existed for every stream the detector
 * served, so a camera the operator had switched counting ON for, that the
 * detector was not counting, had no tile: the header read "6/20 cameras", six
 * were ticked, and four tiles were on screen. The page's own answer to "which
 * cameras is head count on for?" silently left some of them out.
 *
 * The worst version is a detector that is down. Then there are no streams at
 * all, every ticked camera drops out, and the page is EMPTY -- so the one
 * question it exists to answer went unanswered precisely when something was
 * wrong. That is what an operator reported it as: "it doesn't open anything".
 *
 * So the registry is the second source, not a decoration on the first:
 *
 *   streams   the cameras being counted right now, with their live numbers.
 *             Unchanged, and still first, so the wall keeps the order it had.
 *   camList   every camera `wanted` says counting is switched on for. Those
 *             the detector is not serving are appended, each carrying the
 *             REASON from notCountingReason rather than a blank tile.
 *
 * A row with no stream carries `heads: null` and `count_reliable: false`,
 * never 0. "Nobody is in the room" and "nothing is counting this room" are
 * opposite claims, and the tile prints the second as "—" (the rule the live
 * tiles already follow for a count they cannot verify).
 *
 * `counting` is what the tile branches on. It is NOT derived from the reason:
 * a camera outside its counting hours has a reason and is not counting, and a
 * camera serving a stream has no reason at all -- so asking "is the detector
 * serving this?" directly is the only reading that stays true for both.
 *
 * `unhappy` (the "Needs attention" filter) follows the two-strip rule the
 * notes already use: a camera off duty by its own schedule is the system
 * obeying the operator, so it is not flagged as a problem.
 *
 * Pure, so the merge is testable without the page.
 *
 * @param streams  GET {HC}/streams
 * @param camList  GET /ai/cameras
 * @param detector detectorCapacity(...) -- carries the caps and reachability
 */
export function wallRows({ streams = [], camList = [], detector = {} } = {}) {
  const byMonitor = Object.fromEntries(
    (camList || []).filter((c) => c?.monitorId).map((c) => [c.monitorId, c]),
  );
  const running = new Set((streams || []).map((s) => s?.id));

  const live = (streams || []).map((s) => {
    const cam = byMonitor[s.id];
    const limit = Number(cam?.headcount?.threshold) || 0;
    const heads = Number(s?.counts?.heads) || 0;
    return {
      ...s,
      cam,
      limit,
      heads,
      zones: cam?.headcount?.zones || [],
      over: limit > 0 && heads >= limit,
      unhappy: s.status !== 'online' || s.count_reliable === false,
      counting: true,
      reason: null,
    };
  });

  const idle = (camList || [])
    .filter((cam) => wanted(cam) && !running.has(cam?.monitorId))
    .map((cam) => {
      const reason = notCountingReason(cam, false, detector);
      return {
        id: cam.monitorId,
        name: cam.name || cam.monitorId,
        // Read by the tile's own badge. Not the camera's VMS status: what this
        // row is about is the counting, and OFFLINE is already one of the
        // reasons below when that is the cause.
        status: 'not counting',
        cam,
        limit: Number(cam?.headcount?.threshold) || 0,
        heads: null,
        count_reliable: false,
        zone_counts: {},
        zones: cam?.headcount?.zones || [],
        over: false,
        unhappy: reason ? reason.normal !== true : true,
        counting: false,
        reason,
      };
    });

  return [...live, ...idle];
}
