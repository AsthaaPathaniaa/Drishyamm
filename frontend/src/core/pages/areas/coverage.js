/**
 * What an area's camera membership says about how its numbers are counted.
 *
 * The defect behind this file: `space_cameras.overlap_group` has existed since
 * migration 031, the fusion maths honours it (services/occupancy/fuse.js takes
 * the MAX within a group and SUMS across groups), and no screen has ever set
 * it. So it is NULL everywhere, NULL means "its own group", and a hall watched
 * by two cameras reading 12 and 14 is reported as 26 people. Capacity alerts
 * read that number, so a room set to hold 30 warns at 15.
 *
 * ── NULL cannot mean two things ─────────────────────────────────────────
 *
 * The moment an operator can answer the question, there are three states and
 * the column only has two values:
 *
 *   nobody has looked at this area yet          → may be double-counting
 *   looked, and these two cameras do overlap    → count them once
 *   looked, and nothing here overlaps           → adding up is CORRECT
 *
 * The first and the third produce identical arithmetic and must not look
 * identical on screen: one is a question outstanding, the other is an answer.
 * Reporting "may be double-counting" on an area somebody has already checked
 * is how a warning gets ignored everywhere else too.
 *
 * So: NULL means not reviewed. Any string means reviewed. Cameras sharing a
 * string overlap each other; a camera holding a string of its own was looked at
 * and stands alone. fuse.js already treats a unique string exactly as it treats
 * NULL — its own group, summed — so this records the answer without changing
 * one number anywhere, and without a migration.
 *
 * ── What is deliberately not inferred ───────────────────────────────────
 *
 * Nothing here guesses overlap from camera names, from their group, or from
 * two cameras reporting similar counts. SpaceCamera's own rule is that overlap
 * is "never inferred; always declared by the operator, because getting it wrong
 * silently doubles every number in the report" — and the failure is asymmetric:
 * a wrong "they overlap" HIDES people, a wrong "they don't" only counts some
 * twice. Only one of those can empty a room on paper that is full in fact.
 *
 * Pure, no React: `node --test` covers it.
 */

/**
 * Marks a camera that was reviewed and overlaps nothing.
 *
 * A prefix rather than a bare id so a reader of the database can tell a
 * considered answer from a group someone named, and so two solo cameras can
 * never collide into one group by accident.
 */
export const SOLO_PREFIX = 'solo:';

/** The group key for a camera that was reviewed and stands on its own. */
export const soloKey = (cameraId) => `${SOLO_PREFIX}${String(cameraId).slice(0, 26)}`;

/** Whether a stored group key is one of those, rather than a shared area. */
export const isSolo = (key) => String(key || '').startsWith(SOLO_PREFIX);

/**
 * The four states an area can be in, as the tab prints them.
 *
 * NOT_NEEDED is separate from NO_OVERLAP on purpose: one camera cannot
 * double-count anything, so there is no question to answer and the screen must
 * not ask for one. An area of one camera that reads "no overlap — reviewed"
 * invites the operator to review the other forty the same way.
 */
export const COUNTING = {
  NOT_NEEDED: 'not-needed',
  NOT_REVIEWED: 'not-reviewed',
  COUNTED_ONCE: 'counted-once',
  NO_OVERLAP: 'no-overlap',
};

const keyOf = (m) => {
  const raw = m?.overlapGroup;
  return raw == null || raw === '' ? null : String(raw);
};

/**
 * One area's membership, read as groups and a counting state.
 *
 * `members` are SpaceCamera rows. Disabled members are left out of every
 * answer, because fuse.js leaves them out of the count: an area whose only
 * overlapping pair is switched off is not counting them once, it is not
 * counting them at all, and the tab would otherwise claim a fix that is not
 * in force.
 */
export function areaCoverage(members) {
  const active = (members || []).filter((m) => m && m.enabled !== false);

  // Order follows the member list, which the editor sends in the order the
  // operator sees. Sorting by size would reshuffle the groups whenever a
  // camera moved, so the same area would read differently on two visits.
  const groups = [];
  const byKey = new Map();
  for (const m of active) {
    const key = keyOf(m);
    // An unreviewed camera is its own row, never pooled with other unreviewed
    // ones: they are not known to overlap, they are simply unanswered, and
    // showing them as a group would be the page inventing the answer.
    if (key == null) {
      groups.push({ key: null, reviewed: false, cameraIds: [String(m.cameraId)] });
      continue;
    }
    if (!byKey.has(key)) {
      const group = { key, reviewed: true, cameraIds: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    byKey.get(key).cameraIds.push(String(m.cameraId));
  }

  for (const g of groups) g.overlapping = g.cameraIds.length > 1;

  const reviewed = active.length > 0 && active.every((m) => keyOf(m) != null);
  let state = COUNTING.NOT_REVIEWED;
  if (active.length <= 1) state = COUNTING.NOT_NEEDED;
  else if (!reviewed) state = COUNTING.NOT_REVIEWED;
  else state = groups.some((g) => g.overlapping) ? COUNTING.COUNTED_ONCE : COUNTING.NO_OVERLAP;

  return { cameraCount: active.length, reviewed, groups, state };
}

/** Areas with a real question outstanding — the ones the banner counts. */
export const needsReview = (spaces) => (spaces || [])
  .filter((s) => areaCoverage(s?.members).state === COUNTING.NOT_REVIEWED);

/**
 * The editor's draft as the membership payload `PUT /spaces/:id` expects.
 *
 * `draft` maps a camera id to the group it was put in: a shared key for
 * cameras that overlap, null for one still unanswered. Saving turns every
 * answered-and-alone camera into its own solo key, which is what separates
 * "reviewed" from "untouched" in the stored row.
 *
 * `weight` is carried through rather than defaulted: it is the partial-coverage
 * correction (a camera seeing ~60% of a room → 1.6) and this editor does not
 * ask about it, so writing 1.0 would quietly undo whatever an installer set
 * through the API. Dropping a field the UI does not show is how a save screen
 * erases the settings it never displayed.
 */
export function membershipPayload(draft, members = []) {
  const weightOf = new Map(
    (members || []).map((m) => [String(m.cameraId), m.weight]),
  );
  return Object.entries(draft || {}).map(([cameraId, key]) => {
    const entry = { cameraId };
    entry.overlapGroup = key == null || key === '' ? soloKey(cameraId) : String(key);
    const w = weightOf.get(String(cameraId));
    if (w != null) entry.weight = w;
    return entry;
  });
}
