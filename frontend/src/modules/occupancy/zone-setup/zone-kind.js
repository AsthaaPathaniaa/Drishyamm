/**
 * What is this zone FOR? Asked before it is drawn, never guessed.
 *
 * A zone drawn on this page becomes one of two things, and nothing about the
 * shape says which:
 *
 *   counting   it reports how many people are inside and alerts when that
 *              goes over capacity. It raises NO entry alert
 *              (`alertOnEntry: false`, read at zoneIntrusion.service.js).
 *   guard      nobody is permitted, so any presence is a breach.
 *
 * Before this module the answer came from `defaultAccess()`, which returns
 * `mode: 'public'` -- counting. That default is correct for a counting area
 * and silently wrong for the other kind: an operator who drew a no-entry zone,
 * left the default alone and waited for breaches got none, because the
 * intrusion engine takes its `zone.alertOnEntry === false` early exit. Nothing
 * on the screen said so. A security control that quietly does nothing is worse
 * than one that refuses to save.
 *
 * So the question is asked AT THE DOOR -- the same call taken for which
 * detector watches the camera (zoneDetector.js's `zoneEntry`), and for the
 * same reason: everything between the click and the save is wasted if the
 * answer was wrong, and the save is where it reads as "your work is lost".
 *
 * There are two doors into the editor and this module serves both:
 *
 *   the FEATURE LINK  carries the answer already. "Draw a zone" under
 *                     Restricted zone means guard; "Draw a detection area"
 *                     under Head count means counting. aiCamera.js's
 *                     `featureSetupPath` puts it in the URL as `?for=`, and
 *                     `kindFromParam` reads it back. The click answered, so
 *                     nothing is asked.
 *   the RAIL's        has no answer and cannot infer one. `needsKindChoice`
 *   "+ Add zone"      is true there, and the editor asks.
 *
 * Pure, and its only import is the equally pure access-data.js, so it runs
 * under `node --test`.
 */
import { defaultAccess } from './access-data.js';

/** A zone that counts people. The historical default, and still the default. */
export const COUNTING = 'counting';
/** A zone nobody may enter. */
export const GUARD = 'guard';

/**
 * The two kinds, as the operator is asked about them.
 *
 * NAMED FOR WHAT THEY DO. Not 'public'/'lockout' -- those are the internal
 * access-mode ids (access-data.js), and the words themselves are the defect
 * this module exists to close: "Public / Open" read as a rule about who may
 * come in, and said nothing about whether the zone would ever alarm. An
 * operator choosing here is answering "what do I want this zone to tell me",
 * which is the only question they can answer without reading the engine.
 *
 * The ids are these two words rather than the access ids, so a URL carrying
 * `?for=guard` says what it means to anyone reading it, and so that adding a
 * third kind later is not also a change to the stored access model.
 */
export const KINDS = [
  {
    id: COUNTING,
    label: 'Count people here',
    detail: 'Reports how many people are inside and alerts when the zone goes over its '
      + 'capacity. Nobody is flagged for being inside, so this raises no entry alert.',
  },
  {
    id: GUARD,
    label: 'Alert me if someone enters',
    detail: 'Nobody is permitted, so any person detected inside is a breach, straight '
      + 'away. Choose this for a room that should be empty.',
  },
];

const KIND_BY_ID = Object.fromEntries(KINDS.map((k) => [k.id, k]));

/** The URL parameter the feature links carry. */
export const KIND_PARAM = 'for';

/**
 * The kind the URL states, or null when it states none.
 *
 * Takes the `URLSearchParams` the page already has rather than a string, so
 * there is one reader of the parameter's NAME and the editor never spells it
 * out a second time.
 *
 * An unrecognised value is null, not a guess. A link from an older build, a
 * typo or a hand-edited URL must leave the question open -- answering it from
 * a value nobody recognises is exactly the silent default being removed here.
 */
export function kindFromParam(searchParams) {
  const raw = searchParams?.get?.(KIND_PARAM);
  return KIND_BY_ID[raw] ? raw : null;
}

/**
 * Must the operator be asked, before this zone is created?
 *
 * Both halves are necessary and neither is sufficient:
 *
 *   isNew   an EXISTING zone already has a kind -- it was chosen once, or it
 *           predates the question -- and re-asking would offer to change a
 *           saved zone's meaning as a side effect of opening it. Opening,
 *           listing and editing are not creating.
 *   kind    the feature link already answered, and asking again would make
 *           the operator say the same thing twice.
 *
 * The question hangs off the CREATE action, not off the page. That is the
 * difference between a first step and a toll gate: landing on
 * /occupancy/zone-setup, moving between saved zones, or opening a camera to
 * look at its boundary must all be untouched.
 */
export function needsKindChoice({ isNew, kind } = {}) {
  if (!isNew) return false;
  return !KIND_BY_ID[kind];
}

/**
 * The access record a zone of this kind starts with.
 *
 * `defaultAccess()` is the counting answer and stays the fallback for every
 * caller that has no kind -- an unknown value, or a path that never had one --
 * so this function can never be the thing that turns a counting area into a
 * locked room by accident.
 *
 * Guard is the same record with `mode: 'lockout'`, and ONLY that: lockout is
 * not a second switch beside capacity, it IS a capacity of zero, and the
 * editor already derives that from the mode (ZoneSetup's `lockedOut`). Setting
 * a capacity here as well would be a second opinion to drift from the first.
 */
export function accessForKind(kind) {
  const base = defaultAccess();
  return kind === GUARD ? { ...base, mode: 'lockout' } : base;
}

/**
 * The profile and limits a zone of this kind starts with.
 *
 * `defaultRoom` applied ROOM_PROFILES[0] -- Workplace -- to every zone
 * whatever it was for, so a zone drawn from the Restricted zone link opened
 * carrying a capacity of 60, a minimum staffing of 4 and hours of 09:00-18:00.
 * Four numbers to read past to reach the one that mattered, on a screen the
 * operator had reached by saying what they wanted.
 *
 * The capacity was worse than noise. A lockout's limit is forced to 0 on save
 * (ZoneSetup's `lockedOut ? 0 : draft.maxCapacity`), so the 60 was shown, left
 * editable, and then discarded without a word -- the same defect as a mode the
 * screen promises and the engine ignores, one field along.
 *
 * Returns `{ profile, limits }`: the profile id to seed from, and the fields
 * to clear afterwards. `limits` is empty for a counting zone, so the caller
 * spreads it unconditionally and a counting area is byte-for-byte what it was.
 *
 * WHY THE TWO CLEARED FIELDS. A lockout's capacity is zero by definition, and
 * `minCapacity` raises an alert when a room is UNDER-staffed -- on a room
 * nobody may enter, that is a rule which fires when the zone is working.
 *
 * Here rather than in room-settings.js because that module reaches the AI
 * service and cannot be loaded under `node --test`. The decision is a pure
 * question about a kind, so it lives with the other ones and is tested.
 */
export function roomSeedForKind(kind) {
  return kind === GUARD
    ? { profile: 'restricted', limits: { maxCapacity: 0, minCapacity: 0 } }
    : { profile: null, limits: {} };
}
