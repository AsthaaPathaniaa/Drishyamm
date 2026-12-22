/**
 * Who the zone whitelist can offer, and where each name came from.
 *
 * Two sources, both real:
 *
 *   "seen now"   somebody the cameras have recognised in the frame on screen
 *                right now. The strongest suggestion there is — they are in
 *                this view, which is the view the zone is being drawn on.
 *   "enrolled"   somebody enrolled in the organisation's watchlist, read from
 *                the server (GET /api/ai/watchlist).
 *
 * The enrolled half used to come out of `localStorage['ai-watchlist-roster']`,
 * which the Known people page writes as it uploads. That made the suggestion
 * list a record of WHAT THIS BROWSER HAD DONE rather than of who is enrolled:
 * a bulk ZIP upload of two hundred faces wrote nothing to it, a colleague's
 * enrolments were invisible, and the same operator on a second machine — or
 * after clearing site data — saw an empty list and had to type names from
 * memory. A name typed from memory with one letter wrong is a person who is
 * not on the whitelist and does not know it.
 *
 * Pure, with no imports, so it runs under `node --test`.
 */

export const SOURCE = {
  SEEN: 'seen now',
  ENROLLED: 'enrolled',
};

/** Trimmed display name, or '' for anything that is not a usable name. */
function cleanName(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Suggestions for the whitelist search, newest evidence first.
 *
 * @param boxes  this frame's detections, as DetectionOverlay reads them:
 *               `{ name, unknown }`. An unknown box has no identity to offer.
 * @param faces  the watchlist, as GET /api/ai/watchlist returns it:
 *               `{ person_id, name, role, images }`.
 *
 * A person enrolled WITHOUT a photo (images: 0) is not offered. The record
 * exists but no camera can ever match it, so whitelisting them would read as
 * access granted while the detector goes on treating them as a stranger.
 *
 * On a name in both lists, "seen now" wins: it is the more useful thing to
 * tell the operator, and the two entries are the same person either way.
 *
 * `id` stays '' on every suggestion and the enrolled person's ROLE is not
 * carried, because both would travel into the saved whitelist entry, which
 * StepAccess builds as `{ id, name, role }`:
 *
 *   - `id` is rendered to the operator as "ID <value>". A watchlist person_id
 *     is a UUID, so that line would show an internal identifier in a panel
 *     written for a guard — and it would be saved into the zone besides.
 *   - the AI's role is 'staff' / 'student' / 'visitor'. A zone's roles are
 *     'IT Dept', 'Facilities Team' and whatever the operator typed. Dropping
 *     one into the other puts a value in the role picker that is not among its
 *     options, and `judge()` grants by role only when the zone lists it — so
 *     it would look like a role was set and grant nothing.
 *
 * `personId` is carried separately, for de-duplication alone. Nothing that is
 * saved changes shape.
 */
export function suggestPeople({ boxes = [], faces = [] } = {}) {
  const out = new Map();

  for (const box of boxes || []) {
    const name = cleanName(box?.name);
    if (!name || box?.unknown) continue;
    const key = name.toLowerCase();
    if (!out.has(key)) out.set(key, { name, id: '', source: SOURCE.SEEN, personId: '' });
  }

  for (const face of faces || []) {
    const name = cleanName(face?.name);
    if (!name || Number(face?.images || 0) < 1) continue;
    const key = name.toLowerCase();
    const personId = face?.person_id ? String(face.person_id) : '';
    const already = out.get(key);
    if (already) {
      // Keep "seen now", but remember which enrolled record it is, so the two
      // never render as two rows for one person.
      if (!already.personId) already.personId = personId;
      continue;
    }
    out.set(key, { name, id: '', source: SOURCE.ENROLLED, personId });
  }

  return [...out.values()];
}

/**
 * What to say when the enrolled list could not be read.
 *
 * It is a NOTE, not an error: the page still works, the whitelist still saves,
 * and whoever the cameras can see right now is still offered. What the
 * operator must not do is conclude from a short list that somebody is not
 * enrolled — so the note says which half is missing and that typing a name
 * still works.
 */
export function enrolledNote(failure) {
  if (!failure) return '';
  if (failure === 'access') {
    return 'Enrolled people could not be listed — this account does not have the face watchlist. Names recognised on camera are still offered, and you can type any name.';
  }
  return 'Enrolled people could not be loaded just now. Names recognised on camera are still offered, and you can type any name.';
}
