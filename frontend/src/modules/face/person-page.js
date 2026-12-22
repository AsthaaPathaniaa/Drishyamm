/**
 * Paging for Find a person: how many to ask for, and how the answers combine.
 *
 * The page asked for 50 people and stopped there. An account with 120 enrolled
 * saw 50, the counter above the list said 120, and there was nothing to click.
 * Worse than a missing feature: the list and the count disagreed on screen, so
 * the honest reading was "the other 70 are not searchable".
 *
 * Two rules make paging safe here, and both exist because this list REFRESHES
 * ITSELF every five seconds:
 *
 *   1. a refresh re-reads everything already loaded, not just the first page.
 *      Re-reading one page would snap a list somebody had expanded to 150 back
 *      to 50 — under their cursor, five seconds after they expanded it.
 *   2. the combined list is de-duplicated by person id. The pages are read as
 *      separate requests against a list that is changing between them: enrol
 *      somebody whose name sorts early and every later page shifts down by
 *      one, so the same person arrives twice. Two rows with one id is a
 *      duplicate on screen and a duplicate React key.
 *
 * Pure, with no imports, so it runs under `node --test`.
 */

/**
 * People per request. The service caps `limit` at 100; 50 keeps a page small
 * enough that the first screenful arrives quickly, and a refresh of a long
 * list is a handful of small reads rather than one big one.
 */
export const PAGE_SIZE = 50;

/**
 * The requests that re-read `pages` pages — `[{ limit, offset }, …]`.
 *
 * Always at least one: a page showing nothing still has a search to run.
 */
export function pageWindows(pages, pageSize = PAGE_SIZE) {
  const size = Math.max(1, Math.trunc(Number(pageSize) || PAGE_SIZE));
  const count = Math.max(1, Math.trunc(Number(pages) || 1));
  return Array.from({ length: count }, (_, i) => ({ limit: size, offset: i * size }));
}

/** The one request that fetches the page after the `pages` already loaded. */
export function nextWindow(pages, pageSize = PAGE_SIZE) {
  const size = Math.max(1, Math.trunc(Number(pageSize) || PAGE_SIZE));
  const count = Math.max(1, Math.trunc(Number(pages) || 1));
  return { limit: size, offset: count * size };
}

/**
 * Is there anything left to load?
 *
 * `total` is what the service says exists for this search; `loadedCount` is
 * what is on screen. A total it cannot know (missing, not a number) means no
 * button rather than a button that fetches nothing.
 */
export function canLoadMore(total, loadedCount) {
  const all = Number(total);
  const have = Number(loadedCount) || 0;
  if (!Number.isFinite(all)) return false;
  return all > have;
}

/** How many are still to come, for the button's own label. */
export function remaining(total, loadedCount) {
  const all = Number(total);
  const have = Number(loadedCount) || 0;
  if (!Number.isFinite(all)) return 0;
  return Math.max(0, all - have);
}

/**
 * Join lists of people into one, keeping the first of any repeated id and the
 * order they arrived in.
 *
 * Order is kept rather than re-sorted: the service sorts by name and the page
 * shows them in that order, so sorting again here would be a second opinion
 * about an order that is already decided — and a list that re-orders itself
 * under a cursor every five seconds is the jump this whole module avoids.
 */
export function mergePeople(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const person of list || []) {
      if (!person) continue;
      // No id: keep it, but it cannot be de-duplicated. Dropping it would
      // silently lose a row because the service left a field empty.
      const key = person.id == null || person.id === '' ? null : String(person.id);
      if (key !== null) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      out.push(person);
    }
  }
  return out;
}

/**
 * Does `next` describe the same search as `prev`?
 *
 * The page resets to the first page whenever the answer is no, because an
 * offset belongs to the search that produced it: carried across a change of
 * query or role, "offset 100" asks for the hundredth match of a search that
 * may have twelve, and the list comes back empty with no explanation.
 */
export function sameSearch(prev, next) {
  return (prev?.query || '').trim() === (next?.query || '').trim()
    && (prev?.role || '') === (next?.role || '');
}
