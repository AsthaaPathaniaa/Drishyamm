/**
 * Everything standing between a zone and being saved.
 *
 * Lifted out of ZoneSetup's `save()` for one reason: the question "does this
 * zone need a detector at all?" was being answered for every zone, and the
 * answer was wrong for most of them. It is the kind of mistake a unit test
 * catches in a line and a React component hides forever -- `save()` is in a
 * .jsx and the runner here is `node --test "src/**\/*.test.js"`, so nothing
 * could reach it.
 *
 * Two kinds of problem, and the difference is the whole point of this file:
 *
 *   zoneProblems          names and boundaries. Asked of EVERY zone -- a
 *                         nameless zone, or two zones claiming one view, is a
 *                         silently wrong count whatever the zone is for.
 *   zoneDetectorProblem   is there a producer that could raise a breach?
 *                         Asked ONLY of a zone that alarms on entry.
 *
 * Pure, so it runs under `node --test`. Every import below has none of its own.
 */
import { zoneProblems } from '../zone-model.js';
import { zoneDetectorProblem } from '../../../core/services/zoneDetector.js';
import { aiOn } from '../../../core/services/aiConsent.js';
import { alarmsOnEntry } from './access-data.js';

/**
 * The problem list the editor shows instead of saving, empty when it can save.
 *
 * @param draft        the zone being saved
 * @param saved        every stored zone, for the name / shared-camera checks
 * @param nameOf       monitorId -> camera name, for sentences an operator reads
 * @param camByMonitor monitorId -> `GET /ai/cameras` row
 */
export function zoneSaveProblems({ draft, saved = {}, nameOf = (m) => m, camByMonitor = {} } = {}) {
  const problems = zoneProblems(draft, saved, nameOf);

  // ONLY for a zone that alarms. The check asks whether a producer exists that
  // could raise a breach -- face recognition, or zone body detection -- and
  // that is a real condition for a restricted zone or a lockout: the backend
  // refuses one with a 409, and an operator should not have to send a save to
  // find out.
  //
  // It is not a condition for HEAD COUNTING, which is what most zones are. The
  // head-count detector carries its own person model and counts from its own
  // stream; it needs neither of those flags. contracts/headcount-camera-row.json
  // pins the canonical counting camera and it has `faceRecognition: false` and
  // `zoneBodyDetection: false` with two zones enabled on it -- so the shape the
  // contract blesses is the shape this check was blocking. An operator drawing
  // an ordinary counting zone was told to switch on "Catch people with no
  // visible face", which spends a detector slot to fix nothing, or to give up.
  //
  // Checked per view, because a zone can span cameras and only one of them may
  // be anonymous.
  if (alarmsOnEntry(draft)) {
    for (const m of draft?.cameras || []) {
      const problem = zoneDetectorProblem(camByMonitor[m], nameOf(m));
      if (problem) problems.push(problem);
    }
  }

  return problems;
}

/* ── the master switch, for a zone that only counts ─────────────────────────
 *
 * A counting zone needs no face and no body detection -- that is the point of
 * the branch above. It still needs the camera's MASTER AI switch, and that is
 * not the same condition.
 *
 * The backend is the authority and it is unambiguous: headcountCameras() in
 * aiFeatureCameras.service.js selects through `eligible()`, which filters on
 * `isAiEnabled(c)`. A camera with AI off is not in the list the head-count
 * detector reconciles against, so the zone is stored, the tick is green, and
 * nothing ever counts. Silently.
 *
 * Before the detector check became conditional, this case was caught by
 * accident: `zoneEntry` filters on `!hasProducer`, and an AI-off camera has no
 * producer, so it was swept up by a dialog about choosing a DETECTOR. Right
 * outcome, wrong question -- and now that armed zones are the only ones asked
 * that question, the accident is gone and a counting zone would sail through.
 *
 * So it is asked on purpose, with head count's own words (`consentCopy`),
 * which is the question an operator can actually answer: AI is off, counting
 * needs it on, and faces are NOT matched.
 */

/**
 * The cameras whose master AI switch must come on before this zone can count,
 * or null when there are none to ask about.
 *
 * A LIST, not the first one: `consentCopy` takes several and asks once, and a
 * zone spanning four cameras with three switched off is one decision about
 * three cameras rather than three dialogs.
 *
 * Only asked of a zone that does NOT alarm. An armed zone goes to the detector
 * question instead, which carries the master switch with whichever detector is
 * chosen -- asking both would be two dialogs for one answer.
 */
export function countingAiGate(draft, camByMonitor = {}) {
  if (alarmsOnEntry(draft)) return null;
  const off = (draft?.cameras || [])
    .map((m) => camByMonitor[m])
    .filter(Boolean)
    .filter((row) => !aiOn(row));
  return off.length ? off : null;
}

/**
 * The AI overrides that switch a camera on FOR COUNTING AND NOTHING ELSE.
 *
 * This is contracts/headcount-camera-row.json `countingOnlyPromise.ai`, and
 * the contract explains at length why it is written down rather than retyped
 * at each call site: the worst defect in this feature was the consent dialog
 * promising "faces are not matched" while a button beside it went through a
 * route that started face recognition and spent a licence.
 *
 * `faceRecognition: false` is stated, never omitted. buildEnablePayload throws
 * on an absent value for exactly this reason -- absent used to mean ON.
 *
 * Nothing else appears here ON PURPOSE. Passed through buildEnablePayload
 * these two keys land on top of the camera's CURRENT settings, so every stored
 * choice survives and no second detector starts: `zoneBodyDetection` stays at
 * `ai.zoneBodyDetection === true` (false for the camera being asked about) and
 * `activityMonitoring` is not in the payload at all. That is the same shape the
 * backend's own masterOnForFeature produces -- `{ ...prev, enabled: true,
 * faceRecognition: false }` -- which is what keeps the two ends honest.
 */
export const COUNTING_ONLY_AI = { enabled: true, faceRecognition: false };
