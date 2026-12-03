/**
 * After a zone becomes a STRICT LOCKOUT, which of its cameras are still
 * counting people for nobody -- and which of those can be switched off safely.
 *
 * WHY THIS EXISTS AT ALL
 * ----------------------
 * `saveRoom` deliberately does not switch head counting off when a counting
 * area is converted into a lockout. The restraint is right and its reasoning
 * is written where it happens (room-settings.js): counting may be on because
 * of ANOTHER zone on that camera, or because somebody ticked it on the Head
 * Count page, and a save asked to change a zone does not get to decide
 * something it was not asked about.
 *
 * That comment then says "The operator is told instead, and the Head Count
 * page is where they act on it." Nobody was told. The sentence it describes
 * did not exist anywhere in the product, so the camera quietly kept a
 * detector worker and one of the detector's eight stream slots busy producing
 * a number no screen would ever read, and the only way to find out was to go
 * and notice it.
 *
 * This module is that missing sentence, and the decision behind the button
 * beside it.
 *
 * WHY A BUTTON AND NOT JUST A LINK
 * --------------------------------
 * The rule set in commit c6e41d4 is that a fix control lands on something
 * that actually clears the state. Sending an operator to another page to find
 * a camera in a list is advice, not a fix. So the camera that can be switched
 * off is switched off from here -- and the save still does not do it on its
 * own, because the operator pressing the button IS the missing permission.
 *
 * WHY IT IS NOT ALWAYS OFFERED
 * ----------------------------
 * A camera can carry several zones. Switching counting off there would break
 * a counting zone that is still using it, which would be a worse defect than
 * the one this fixes -- a button that silently stops somebody else's working
 * zone. So a camera held by another counting zone is NAMED rather than
 * offered, and the sentence says which zone is holding it.
 *
 * Pure, with no imports beyond two pure modules, so it runs under
 * `node --test`; the component that renders it cannot.
 */

import { zonesOnCamera } from '../zone-model.js';
import { alarmOnlyZone } from './access-data.js';

/**
 * What to say about the cameras of a just-saved zone, or `null` when there is
 * nothing to say -- which is the common case and must stay silent.
 *
 * Returns `{ stoppable, kept }`:
 *
 *   stoppable  cameras still counting that no other counting zone needs, each
 *              with the `cameraId` the off switch is sent to. These get a
 *              button.
 *   kept       cameras still counting that another zone IS using, named with
 *              the zone holding them. These get a sentence and no button,
 *              because the button would break that zone.
 *
 * A camera with no `cameraId` in the registry lands in `kept` with no zone
 * name: it is still worth reporting -- the count is still running -- but
 * there is no id to send an off switch to, so offering one would be a button
 * that cannot work.
 */
export function countingLeftOn({ zone, rooms = {}, camByMonitor = {}, nameOf = (m) => m } = {}) {
  // Only a zone that has stopped counting. A counting zone whose cameras are
  // counting is the system working, and reporting it would be the kind of
  // false warning that teaches an operator to ignore the true ones.
  if (!alarmOnlyZone(zone)) return null;

  const stoppable = [];
  const kept = [];

  for (const monitorId of zone?.cameras || []) {
    const cam = camByMonitor[monitorId];
    // `=== true`, not truthy: a camera the registry has no row for, or one
    // whose headcount block is absent, is not known to be counting and must
    // not be reported as if it were.
    if (cam?.headcount?.enabled !== true) continue;

    const cameraName = nameOf(monitorId);

    // Every OTHER zone on this camera that still counts. The zone just saved
    // is excluded by id -- `rooms` is the post-save set, so it is in there as
    // a lockout and would be filtered out anyway, but matching on the id says
    // so rather than relying on it.
    const holder = zonesOnCamera(rooms, monitorId)
      .find((z) => z.id !== zone.id && !alarmOnlyZone(z));

    if (holder) {
      kept.push({ monitorId, cameraName, zoneName: holder.name || 'another zone' });
    } else if (cam.id) {
      stoppable.push({ monitorId, cameraName, cameraId: cam.id });
    } else {
      kept.push({ monitorId, cameraName, zoneName: null });
    }
  }

  if (!stoppable.length && !kept.length) return null;
  return { stoppable, kept };
}

/**
 * The sentence for one camera nobody needs counting any more.
 *
 * Held here rather than in the component for the reason the access note is:
 * the wording and the rule that produces it drift apart the moment they live
 * in different files.
 */
export const stoppableText = (e) => `${e.cameraName} is still counting people. `
  + 'This zone no longer counts, so nothing reads that number.';

/** The sentence for a camera another zone is still using. */
export const keptText = (e) => (e.zoneName
  ? `${e.cameraName} is still counting for “${e.zoneName}”, so leave it on.`
  : `${e.cameraName} is still counting people. Switch it off on the Head Count page.`);

export default countingLeftOn;
