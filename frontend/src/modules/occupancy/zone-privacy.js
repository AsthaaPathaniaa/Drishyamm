/**
 * "Anonymous counting only" -- the control that now reaches a camera.
 *
 * WHAT WAS WRONG
 * --------------
 * A zone carries a privacy mode: anonymous, identified, or the identified /
 * unidentified split. Three choices an operator makes on a screen headed
 * "Identity & privacy", one of which says in so many words "No face is matched
 * or stored for this room."
 *
 * It was written to this browser's localStorage and NOWHERE ELSE. No request
 * carried it, no service read it, nothing anywhere behaved differently because
 * of it. The two screens that offered it had been wrapped in a "Not enforced"
 * fieldset and disabled, which was honest and useless in equal measure: the
 * promise was still printed on the screen, greyed out, with the room's faces
 * being matched behind it.
 *
 * It could not have been wired before now. Until face recognition was split
 * out from the master AI switch, the only way to stop faces being matched on a
 * camera was to switch the camera's AI off -- which stopped the counting too,
 * so "anonymous counting" was not a state the system could be in. Now that
 * `settings.ai.enabled` means "use this camera for AI" and
 * `settings.ai.faceRecognition` means "match faces", it is.
 *
 * WHAT THIS DECIDES
 * -----------------
 *   anonymous   -> faceRecognition false. People are detected and counted,
 *                  no face is matched against the gallery.
 *   identified  -> faceRecognition true.
 *   ratio       -> faceRecognition true. The split between known and unknown
 *                  faces is a face result with the name taken off it, so it
 *                  needs the same pipeline. It differs from `identified` in
 *                  what is REPORTED, which is not a camera setting.
 *
 * Anything else -- a mode this build does not know, or a zone saved with none
 * at all -- is NO OPINION. It must not be guessed at: a default here would
 * silently start or stop face matching on somebody's camera.
 *
 * STRICTEST WINS
 * --------------
 * One camera can carry several zones, and two of them can disagree. The flag
 * is the CAMERA's, so one answer has to serve both, and it is the anonymous
 * one: a room promised "no face is matched" cannot have that promise kept
 * halfway, whereas a room promised identification gets a weaker reading of a
 * number. Failing toward "no faces matched" is the only direction a privacy
 * control may fail in.
 *
 * A PAUSED zone still has a say, for the same reason. It is a zone that still
 * exists and may be resumed; dropping its vote would quietly turn face
 * matching back on in a room somebody had set to anonymous.
 *
 * ASKED, NOT APPLIED
 * ------------------
 * This module computes what WOULD change and names it. It writes nothing.
 * Starting or stopping face matching on a camera is a privacy decision and a
 * licence decision -- switching it on spends a face-recognition camera licence
 * and can be refused -- and this codebase's standing rule for that class of
 * change is that it is asked for, never reported afterwards
 * (core/services/aiConsent.js, backend aiLifecycle.service.js).
 *
 * The rule bites hardest here. Every zone stored before this change carries a
 * privacy mode it got from a PROFILE DEFAULT -- three of the five profiles
 * seed 'anonymous' -- so the stored value is not, on its own, evidence that
 * anybody chose it. Applying it on the next save, which may have been a save
 * to rename the zone or move a corner, would switch face recognition off on
 * live cameras because of a value nobody read. So the first save that would
 * change a camera asks, by name, in both directions.
 *
 * Pure, with no imports that reach a service, so it runs under `node --test`.
 */
import { zonesOnCamera } from './zone-model.js';
import { aiOn } from '../../core/services/aiConsent.js';
import { andList } from './room-messages.js';
import { alarmsOnEntry } from './zone-setup/access-data.js';

/**
 * The privacy modes this build knows, and the face flag each one means.
 * Keyed by the ids in PRIVACY_MODES (occupancy-data.js). A mode missing from
 * here is "no opinion", never a default -- see the header.
 */
export const FACE_BY_PRIVACY = {
  anonymous: false,
  identified: true,
  ratio: true,
};

/** The face flag one privacy mode asks for: true, false, or null for no opinion. */
export function faceWantedFor(privacy) {
  const key = String(privacy || '');
  return Object.prototype.hasOwnProperty.call(FACE_BY_PRIVACY, key) ? FACE_BY_PRIVACY[key] : null;
}

/**
 * Is face recognition SET to run on this camera row?
 *
 * `GET /ai/cameras` states the flag explicitly (serializeAiCamera sends
 * `faceRecognition: ai.faceRecognition !== false`), but absent is still read
 * as ON here so a row from an older backend, or one cached across a deploy,
 * is read the way the reconcile loop reads the stored settings. Same rule in
 * one more place, never a looser one.
 */
export const faceSetOn = (row) => row?.ai?.faceRecognition !== false;

/**
 * Does any zone on this camera ALARM on entry? Asked because an armed zone
 * needs something that detects people, and switching face recognition off
 * takes one of the two away.
 */
export function armedOnCamera(zones, monitorId) {
  return zonesOnCamera(zones, monitorId).some(alarmsOnEntry);
}

/**
 * What the zones on one camera together ask of its face flag.
 * null when not one of them states a mode this build knows.
 */
export function faceWantedOnCamera(zones, monitorId) {
  let wanted = null;
  for (const zone of zonesOnCamera(zones, monitorId)) {
    const want = faceWantedFor(zone?.privacy);
    if (want === null) continue;
    // Strictest wins: once any zone on this camera says anonymous, nothing
    // later can argue it back on.
    if (want === false) return false;
    wanted = true;
  }
  return wanted;
}

/**
 * The cameras whose face flag this save would change, or null when there are
 * none to ask about.
 *
 * `draft` is the zone as it is ABOUT to be stored, folded over the saved set,
 * so the mode being chosen right now is the one that counts rather than the
 * one on disk.
 *
 * Three kinds of camera are passed over in silence, each for its own reason:
 *
 *   no registry row   there is no camera id to write to, and the save already
 *                     names an unreachable camera in its own result
 *                     (room-messages' `cameraFailures`). A second sentence
 *                     about the same camera would not add a fact.
 *   master AI off     nothing runs there, so no face is being matched and
 *                     'anonymous' is already true of it. Turning the master ON
 *                     is a separate decision with its own dialog, and this
 *                     control does not get to take it -- the same restraint
 *                     room-settings' `pushCameras` keeps for the same reason.
 *   already so        nothing to ask. This is what makes the question fire
 *                     once: after the first save the flag matches the mode,
 *                     and ordinary saves go straight through.
 *
 * A LIST, not the first one, so a zone spanning four cameras is one decision
 * about four cameras rather than four dialogs -- `countingAiGate` next door
 * takes the same shape for the same reason.
 */
export function privacyFaceGate({ draft, saved = {}, camByMonitor = {} } = {}) {
  if (!draft?.id) return null;
  const zones = { ...saved, [draft.id]: draft };
  const out = [];
  for (const monitorId of draft.cameras || []) {
    const row = camByMonitor[monitorId];
    if (!row?.id) continue;
    if (!aiOn(row)) continue;
    const to = faceWantedOnCamera(zones, monitorId);
    if (to === null || faceSetOn(row) === to) continue;
    // AN ARMED ZONE NEEDS A PRODUCER, and face recognition was one of the two.
    //
    // The backend already holds this invariant from its own side: switching
    // face off on a camera that carries an ARMED zone forces zone body
    // detection on (resolveZoneBodyFlag), and creating an armed zone on a
    // camera with neither producer is refused with a 409
    // (assertZoneHasProducer). Both read zoneProducer.service.js.
    //
    // Neither of those covers THIS save, which does both at once: a zone that
    // is being armed for the first time is not yet a row the backend can
    // count, so the face write sees no armed zone and leaves body detection
    // off -- and the zone create that follows is then refused, after the
    // operator has answered a dialog and drawn the shape.
    //
    // So the question carries body detection with it. Said in the dialog
    // rather than done quietly: it is a second detector and it costs GPU.
    const body = to === false && armedOnCamera(zones, monitorId)
      && row.ai?.zoneBodyDetection !== true;
    out.push({ monitorId, cameraId: row.id, row, to, body });
  }
  return out.length ? out : null;
}

/**
 * What the dialog asks, in the operator's words.
 *
 * Both directions in ONE question, because one save can do both -- a zone
 * moved onto a second camera, or two zones on one camera resolved by the rule
 * above -- and two dialogs for one Save press is two chances to answer half of
 * it. The sentence names what starts and what stops, because those are
 * different consequences: stopping is a loss of recognition, starting spends a
 * licence and begins matching people against the gallery.
 */
export function privacyConsentCopy(changes = [], nameOf = (m) => m) {
  const list = (changes || []).filter(Boolean);
  const off = list.filter((c) => c.to === false).map((c) => nameOf(c.monitorId));
  const on = list.filter((c) => c.to === true).map((c) => nameOf(c.monitorId));
  const many = list.length > 1;
  const parts = [];
  if (off.length) {
    parts.push(`Face recognition will be switched OFF on ${andList(off)}. People are still `
      + 'detected and counted there; no face is matched against your enrolled people, and no '
      + 'face is stored. Any alert that names a person stops firing from '
      + `${off.length === 1 ? 'that camera' : 'those cameras'}.`);
  }
  const body = list.filter((c) => c.body).map((c) => nameOf(c.monitorId));
  if (body.length) {
    parts.push(`"Catch people with no visible face" will be switched on for ${andList(body)} `
      + 'at the same time. A zone that alarms on entry needs something that detects people, '
      + 'and with faces off that is the only thing left — without it the zone would be armed '
      + 'and watching nothing.');
  }
  if (on.length) {
    parts.push(`Face recognition will be switched ON on ${andList(on)}. Faces seen there are `
      + 'matched against your enrolled people, and each of those cameras takes one '
      + 'face-recognition licence — if none is free, the change is refused and nothing is saved.');
  }
  parts.push('You can change this per camera in Camera Setup → AI Detection at any time.');
  return {
    changes: list,
    title: many
      ? `Apply this privacy mode to ${list.length} cameras?`
      : 'Apply this privacy mode to the camera?',
    body: parts.join(' '),
    confirmLabel: off.length && !on.length
      ? 'Stop matching faces'
      : (on.length && !off.length ? 'Start matching faces' : 'Apply to both'),
  };
}

/**
 * What the control says about itself, under the picker.
 *
 * It names the CAMERAS, not the mode, because the mode is already on screen
 * and what an operator cannot see is which views it is about to change. A
 * zone with no camera, or one whose cameras already match, says what is true
 * now rather than nothing -- a control that goes quiet reads as a control that
 * does nothing, which is what this one used to be.
 */
export function privacyEffectNote({ draft, saved = {}, camByMonitor = {}, nameOf = (m) => m } = {}) {
  const want = faceWantedFor(draft?.privacy);
  if (want === null) return 'This zone has no privacy mode set, so no camera is changed.';
  const cams = (draft?.cameras || []).map((m) => camByMonitor[m]).filter((r) => r?.id);
  if (!cams.length) return 'Applied to this zone\'s cameras when it is saved.';
  const offMaster = cams.filter((r) => !aiOn(r)).map((r) => nameOf(r.monitorId));
  const gate = privacyFaceGate({ draft, saved, camByMonitor }) || [];
  const verb = want ? 'match faces on' : 'stop matching faces on';
  const lines = [];
  if (gate.length) lines.push(`Saving will ${verb} ${andList(gate.map((c) => nameOf(c.monitorId)))} — it asks first.`);
  else lines.push(want
    ? 'This zone\'s cameras already match faces, so saving changes nothing.'
    : 'This zone\'s cameras already count without matching faces, so saving changes nothing.');
  if (offMaster.length) {
    lines.push(`${andList(offMaster)} ${offMaster.length === 1 ? 'has' : 'have'} AI switched off `
      + `and ${offMaster.length === 1 ? 'is' : 'are'} not changed by this.`);
  }
  return lines.join(' ');
}
