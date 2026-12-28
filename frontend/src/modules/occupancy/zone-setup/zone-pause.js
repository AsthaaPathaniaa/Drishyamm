/**
 * LIVE OR PAUSED -- the one copy of that question, for one restricted zone.
 *
 * A zone could be live or deleted and nothing in between, so operators deleted
 * a zone to stop it alarming and drew it again afterwards: the boundary, the
 * capacity, the allow-list and the schedule all typed a second time, and the
 * breach history of the zone they had just removed no longer attached to
 * anything. The pause already existed on every layer except the screen --
 * `restricted_zones.enabled`, `isArmed()` in zoneArming.js, the engine's early
 * exit and both of its zone queries, and the create/update routes -- so what
 * is added here is the two steps between the menu and the column, not the
 * mechanism.
 *
 * WHY A MODULE OF ITS OWN, for four small functions: three different places
 * ask "is this zone paused", and they have to agree. The rail words the menu
 * item from it, the "By zone" list marks the row from it, and the save path
 * decides from it what to send. The same reasoning is written out beside
 * `alarmsOnEntry` in zone-rows.js -- a rail that answered a question its own
 * way once diagnosed a zone as counting while the save path wrote it as
 * alarming -- and beside camera-name.js, which exists so the name STORED
 * beside a zone and the name SHOWN on it cannot come from two rules.
 *
 * Pure, with no import of its own, so it runs under `node --test` (see
 * zone-pause.test.js). restricted-zones-api.js reaches the network and
 * therefore cannot be tested there; this is the half of it that can.
 *
 * THE DANGEROUS DIRECTION IS ONE WAY ROUND, and it decides every default
 * below. A zone that reads PAUSED while it is really guarding raises an alarm
 * the operator did not expect -- a nuisance. A zone that reads LIVE while it
 * is really paused tells an operator a room is watched when nothing is
 * watching it. So where this module cannot be sure, it says paused.
 */
// The one question in this repo about whether a zone alarms. Imported rather
// than re-compared, so "the pause is a guard control" cannot come to mean one
// thing here and another in the rail -- see pauseApplies below.
import { alarmsOnEntry } from './access-data.js';

/**
 * Does the pause mean anything for this zone at all?
 *
 * IT IS A GUARD CONTROL. `enabled` is the restricted-zone row's flag: the
 * intrusion engine arms a zone on it, zone-guard's camera list filters on it,
 * and the licence counts zones by it. HEAD COUNTING IS NOT ON THAT LIST --
 * counting is configured on the camera (`PUT /ai/cameras/:id/headcount`), and
 * a counting area with this flag off goes on counting exactly as before.
 *
 * So a counting zone is not offered a pause and is never drawn as paused: the
 * switch would save, change nothing an operator can see, and leave the row
 * claiming a state that is not a state. "A toggle that saves and changes
 * nothing is worse than no toggle" is this repo's rule, written down where the
 * camera panel hides its own dead switch (aiCamera.js cameraFeatures).
 *
 * Asked through `alarmsOnEntry` rather than compared here, because that is the
 * one function the save path, the rail and this module all ask whether a zone
 * alarms -- see the note beside it in access-data.js.
 */
export function pauseApplies(room) {
  return alarmsOnEntry(room);
}

/**
 * Is this zone paused? Read from a stored record, never from a server row.
 *
 * `=== false`, so "nobody has told this record" is NOT paused: every zone
 * saved before the flag round-tripped has no such key, and those zones are
 * live -- the column's default is true and the engine has been arming them all
 * along. Marking them paused on screen would be the screen inventing a state
 * the server does not hold.
 */
export function isPaused(room) {
  return room?.enabled === false;
}

/**
 * The pause, as a SAVE sends it -- `{}` when it should say nothing.
 *
 * Two answers, because the server answers it two ways and for the same reason
 * (restrictedZone.controller.js says so at length):
 *
 *   a CREATE states it. The column defaults to true, which agrees with this
 *       -- but `alert_on_entry` has already shown in this table what happens
 *       when a column default and the editor disagree about the same field
 *       (migration 043): one zone created through the API alarmed and the
 *       identical zone drawn in the browser did not, and the list showed the
 *       two as one. A new zone is live because this says so, not because
 *       nobody said anything.
 *
 *   an UPDATE states it only when the record KNOWS. A record cached before
 *       this field round-tripped has no answer, and sending "live" for it
 *       would RESUME a zone somebody paused -- as a side effect of nudging a
 *       boundary from a tab that has not synced. The route patches `enabled`
 *       only when a boolean arrives, so saying nothing is how a pause survives
 *       an edit (pinned in backend/test/restrictedZonePause.test.js).
 *
 * `room.zoneId` is what tells the two apart, and it is the same field putZone
 * uses to choose POST from PUT -- so the shape of the payload cannot disagree
 * with the verb it is sent with.
 */
export function pauseToApi(room) {
  if (room?.zoneId) {
    return typeof room.enabled === 'boolean' ? { enabled: room.enabled } : {};
  }
  return { enabled: !isPaused(room) };
}

/**
 * The pause, as it comes BACK -- `{}` when the answer is not in the response.
 *
 * `Boolean`, so a legacy NULL row reads as PAUSED. That is not a guess: the
 * engine's `isArmed` is `zone.enabled && inside its window` (zoneArming.js), so
 * a NULL row is one that does not guard, and any other reading would put a
 * live-looking row on screen over a zone nothing is watching. `alert_on_entry`
 * was migrated out of exactly this ambiguity; `enabled` still carries it.
 *
 * ABSENT is a different thing from null, and is not answered at all. fromApi
 * returns a PARTIAL room that the caller merges over the local record -- the
 * same reason `maxCapacity` and `cameraName` are conditional there -- and one
 * caller builds a zone out of its own request payload rather than a server row
 * (putZone's fallback, for a response with no `zone` in it). That payload may
 * carry no `enabled` at all, by the rule above, and answering `false` for it
 * would pause a zone on this browser that the server still has live.
 */
export function pauseFromApi(zone) {
  return zone && 'enabled' in zone ? { enabled: Boolean(zone.enabled) } : {};
}

/**
 * The pause as the STORE holds it, for a draft that must not answer for it.
 *
 * THE EDITOR DOES NOT EDIT THE PAUSE. It is toggled from the rail, on a zone
 * that may be the one open in the editor, and the draft was seeded from the
 * store before that happened. So the draft's copy is stale the moment the
 * operator pauses, and a save that sent it would resume the zone they paused
 * thirty seconds ago -- silently, as a side effect of renaming it. The store
 * is written by the pause itself, so the store is what answers.
 *
 * `{}` when the store has no answer either, which hands the question on to
 * `pauseToApi` unchanged rather than inventing one here.
 */
export function storedPause(stored) {
  return typeof stored?.enabled === 'boolean' ? { enabled: stored.enabled } : {};
}
