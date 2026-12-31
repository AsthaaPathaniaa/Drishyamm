/**
 * alert-grouping.js — one row per person per visit, as a VIEW.
 *
 * A watchlisted person crossing three cameras in four minutes files three
 * alerts. That is correct: the forwarder's cooldown is per camera, kind and
 * subject for 120 s, and widening it would destroy the Gate → Lobby → Office
 * trail in the record itself. So the list is grouped for reading and the rows
 * underneath are left exactly as they are: nothing here merges, deletes or
 * rewrites a stored event, and filters, the CSV export, the reports and the
 * journey map all still see every individual sighting.
 *
 * Pure (no React, no '@/' imports) so `npm test` can check it.
 *
 * ── What may be grouped, and what may never be ──────────────────────────────
 *
 * ONLY events carrying a person id. For a named person the face match itself
 * is the identity, so calling two sightings the same person is safe. An
 * unknown face has only a per-camera track id, so two unknown sightings on two
 * cameras can NEVER safely be called one person — each stays its own row.
 * Nothing here groups by track id, bounding box or spatial cell across
 * cameras, which are the three tempting ways to get that wrong.
 *
 * ── The one person id that is not a person ──────────────────────────────────
 *
 * `payload.personId` is also used as the alert engine's dedup SUBJECT, and two
 * writers put something else in it. A head-count occupancy breach carries
 * `personId: 'cam:<monitorId>'` with `matchedName` set to "14 people (limit
 * 10)"; a vehicle watchlist match carries `personId: 'plate:<plate>'` with the
 * plate as the name (both in backend/src/routes/internal.routes.js). Grouped
 * on those, every occupancy breach on one camera would collapse into a single
 * "visit" by a person named after the count, and a car would be shown as a
 * person called MH12AB1234. Neither prefix is an identity here, and such rows
 * stay one row each.
 */

/**
 * Dedup subjects that are not people.
 *
 * `cam:<monitorId>` is a head-count occupancy breach (internal.routes.js), and
 * `plate:<plate>` is a vehicle watchlist match. Both are real identities and
 * both are deliberately written into the person field, because the alert
 * engine keys its one-open-row-per-episode fold on it. Neither is a person, so
 * neither may be shown as one: a vehicle grouped here would read as a visit by
 * somebody called MH12AB1234.
 *
 * Grouping vehicles by plate is a reasonable thing to WANT — a plate is a
 * stable identity in a way an unknown face is not — but a vehicle visit needs
 * its own label and its own row, not a person's. Until that exists, a vehicle
 * match is one row per sighting, which is what it was before.
 */
const NOT_A_PERSON = /^(cam|plate):/i;

/** The stored severity column's three values, worst last. */
const SEVERITY_ORDER = ['info', 'warning', 'critical'];
const rank = (sev) => {
  const i = SEVERITY_ORDER.indexOf(String(sev || '').toLowerCase());
  return i < 0 ? 0 : i;
};

/**
 * The identity a row may be grouped under, or null when it may not be.
 *
 * Read from the payload, where the face service's forwarder writes it
 * (`alert_backend_forwarder._build_body`). Rows from the vms_face `/logs`
 * mirror carry no person id at all — that endpoint resolves the id to a name
 * and does not return it — so mirrored face rows are ungroupable today and
 * each stays its own row. That is a gap in the mirror, not a reason to fall
 * back to the name: two people can share a name, and a name is not an id.
 */
export function personIdOf(item) {
  const raw = item?.raw || {};
  const id = raw.payload?.personId ?? raw.personId ?? null;
  if (id === null || id === undefined) return null;
  const s = String(id).trim();
  if (!s || NOT_A_PERSON.test(s)) return null;
  if (s.toLowerCase() === 'unknown') return null;
  return s;
}

const timeOf = (item) => {
  const t = item?.vm?.when instanceof Date ? item.vm.when.getTime() : NaN;
  if (Number.isFinite(t)) return t;
  const fallback = new Date(item?.raw?.ts || item?.raw?.occurred_at || 0).getTime();
  return Number.isFinite(fallback) ? fallback : 0;
};

const cameraOf = (item) => item?.vm?.cameraLabel || item?.raw?.monitorId || 'Unnamed camera';

/**
 * Fold a list of alert rows into groups — one per person per visit.
 *
 * `items` are the page's `{ raw, vm }` rows, in the order the page shows them
 * (newest first, or oldest first when the operator flips the sort). A group
 * takes the position of its first member in that order, so grouping never
 * reshuffles the list.
 *
 * A visit boundary is a gap of more than `gapSec` between consecutive
 * sightings of the SAME person, measured chronologically — so the answer does
 * not change when the page is sorted oldest-first.
 *
 * Every row comes back inside a group, singles as groups of one, so the page
 * renders one shape and the member count always sums to the input length.
 *
 * @param {Array<{raw: object, vm: object}>} items
 * @param {{gapSec?: number}} [options] 15 minutes by default — the visit gap
 *   decided for chapter 31, a parameter rather than a constant on purpose.
 */
export function groupAlerts(items, { gapSec = 900 } = {}) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!list.length) return [];

  const gapMs = Math.max(0, Number(gapSec) || 0) * 1000;

  // Which visit each groupable row belongs to. Worked out per person in
  // chronological order, then applied back to the page's own order.
  const visitOf = new Map();                 // item → `${personId}#${n}`
  const byPerson = new Map();                // personId → items
  for (const item of list) {
    const pid = personIdOf(item);
    if (!pid) continue;
    if (!byPerson.has(pid)) byPerson.set(pid, []);
    byPerson.get(pid).push(item);
  }
  for (const [pid, sightings] of byPerson) {
    const chronological = [...sightings].sort((a, b) => timeOf(a) - timeOf(b));
    let visit = 0;
    let previous = null;
    for (const item of chronological) {
      if (previous !== null && timeOf(item) - previous > gapMs) visit += 1;
      visitOf.set(item, `${pid}#${visit}`);
      previous = timeOf(item);
    }
  }

  const groups = [];
  const byKey = new Map();
  for (const item of list) {
    const key = visitOf.get(item);
    // An ungroupable row gets a group of its own, keyed on nothing, so two
    // unknown sightings can never land in the same bucket.
    if (!key) {
      groups.push(makeGroup(null, [item]));
      continue;
    }
    const existing = byKey.get(key);
    if (existing) { existing.members.push(item); continue; }
    const group = makeGroup(key, [item]);
    byKey.set(key, group);
    groups.push(group);
  }

  return groups.map(finishGroup);
}

function makeGroup(key, members) {
  return { key, members };
}

/** The numbers a grouped row reads from, computed once per group. */
function finishGroup({ key, members }) {
  const times = members.map(timeOf);
  // The row renders from its most severe member, and among equals the newest —
  // the same choice a single row makes today, so a group of one is identical
  // to the row it replaces.
  let lead = members[0];
  for (const m of members) {
    const better = rank(m.raw?.severity) - rank(lead.raw?.severity);
    if (better > 0 || (better === 0 && timeOf(m) > timeOf(lead))) lead = m;
  }

  const cameras = [];
  for (const m of [...members].sort((a, b) => timeOf(a) - timeOf(b))) {
    const name = cameraOf(m);
    if (!cameras.includes(name)) cameras.push(name);
  }

  const personId = key ? key.slice(0, key.lastIndexOf('#')) : null;

  return {
    // Stable across refetches: the lead's own id, so an expanded group stays
    // expanded when polling returns the same rows.
    id: `grp-${lead.raw?.id ?? times[0]}`,
    personId,
    person: personId ? (lead.vm?.subject || lead.raw?.payload?.matchedName || null) : null,
    count: members.length,
    cameras,
    firstTs: new Date(Math.min(...times)),
    lastTs: new Date(Math.max(...times)),
    severity: SEVERITY_ORDER[Math.max(...members.map((m) => rank(m.raw?.severity)))],
    grouped: members.length > 1,
    lead,
    members,
  };
}

/**
 * "Aastha — 3 sightings, Gate + Lobby, 16:10–16:18".
 *
 * Built here rather than in the component so the test can read it: the whole
 * point of the row is that an operator can say it out loud.
 *
 * @param {object} group a group from groupAlerts
 * @param {(d: Date) => string} clock formats a time ("16:10")
 */
export function groupSummary(group, clock) {
  if (!group) return '';
  const when = clock(group.firstTs) === clock(group.lastTs)
    ? clock(group.firstTs)
    : `${clock(group.firstTs)}–${clock(group.lastTs)}`;
  // At most three cameras are named; beyond that the line stops being
  // readable, and the count already says there is more inside.
  const named = group.cameras.slice(0, 3).join(' + ');
  const more = group.cameras.length > 3 ? ` +${group.cameras.length - 3}` : '';
  return `${group.count} sightings, ${named}${more}, ${when}`;
}
