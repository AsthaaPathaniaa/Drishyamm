/**
 * alert-filters.js — which rows each tab on the Alerts page shows.
 *
 * Pure (no React, no '@/' imports) so `npm test` can check it: the tab strip
 * is the page's whole contract with an operator, and "Open" quietly including
 * a closed alert is the kind of fault nobody notices until the list is long
 * enough to stop being read.
 *
 * A row is `{ raw, vm }` — the backend event, and the view model describe()
 * built from it. Two kinds of row share the page and they are not the same
 * thing:
 *
 *   an ALERT    an AI event on the alerts surface. It is a task: it can be
 *               acknowledged, assigned and resolved.
 *   a SYSTEM    a camera or NVR going offline or coming back, from the
 *   row         platform's own store. It is a fact, not a task; it has no
 *               owner and nothing to close, and it keeps its own tab.
 */

/** Three filters about the STATE of a task, and six about its kind. */
export const STATE_FILTERS = ['open', 'mine', 'resolved'];

/**
 * Does this row belong under `filter`?
 *
 * @param {{raw: object, vm: object}} item
 * @param {string} filter  a FILTERS id from Alerts.jsx
 * @param {string|null} me the signed-in user's id, for "Mine"
 */
export function matchesAlertFilter(item, filter, me = null) {
  if (!item) return false;
  const raw = item.raw || {};
  const vm = item.vm || {};
  const system = Boolean(vm.system);

  switch (filter) {
    // Everything not closed out. System rows ride along so that opening the
    // page still shows an offline camera — that is what it showed before this
    // filter existed, and Open is where the page now lands.
    case 'open':
      return system || !raw.resolvedAt;

    // Only alerts can be given to somebody, so a system row is never "mine".
    // A null `me` matches nothing: before the user loads, an unassigned row
    // (assignedTo === null) would otherwise read as assigned to nobody — which
    // is true — and be shown as assigned to ME, which is not.
    case 'mine':
      return !system && Boolean(me) && raw.assignedTo === me;

    case 'resolved':
      return !system && Boolean(raw.resolvedAt);

    // A system row needs review while the thing is still wrong; an alert needs
    // review until somebody has looked at it, and only if it was worth looking
    // at. Unchanged behaviour — it is here so the whole strip reads together.
    case 'needsReview':
      return system
        ? Boolean(vm.problem)
        : !raw.acknowledgedAt && (vm.tone === 'warn' || vm.tone === 'critical');

    case 'system':
      return system;

    case 'recognised':
      return !system && vm.tone === 'good' && !vm.isUnknown;

    case 'unknown':
      return !system && Boolean(vm.isUnknown);

    case 'watchlist':
      return !system && vm.tone === 'critical';

    // 'all', and anything a stale link or an old stored preference names: show
    // the row rather than empty the page silently.
    default:
      return true;
  }
}
