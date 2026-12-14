/**
 * no-entry.js — what the Event Log does differently as the No-entry page.
 *
 * There used to be two tables. Zone Breaches (/occupancy/breaches) read the
 * same `GET /ai/events` feed as this log, mixed unrecognised faces and
 * loitering in with real zone intrusions, and stopped at the route's 200-row
 * ceiling — so "who got into a restricted area this week" was a question it
 * could not answer, while the Event Log next door already had the filters, the
 * evidence panel, acknowledge, bulk acknowledge and the exports.
 *
 * So there is one table now, in two modes. This file is the whole of the
 * difference that is worth testing: the locked event type, the translation
 * from this page's filter vocabulary into the server's, and the paging
 * arithmetic the exports depend on.
 *
 * Pure (no React, no '@/' imports) so `npm test` can check it — the shift
 * windows come from breach-model by relative path, because they are the ones
 * the old page used and the server now applies.
 */

import { SHIFTS } from '../../occupancy/breaches/breach-model.js';

export const NO_ENTRY_MODE = 'no-entry';

/**
 * The event type this mode OPENS on. A restricted-zone entry is a person
 * somewhere they are not allowed to be; an unrecognised face at reception is
 * not, and belongs on Activity history with everything else.
 */
export const NO_ENTRY_TYPE = 'zone.intrusion';

/**
 * TWO ROWS, ONE PAGE -- and never one list.
 *
 * A zone reports two things, and until now the page showed one of them. The
 * other, `occupancy.threshold`, is written by zoneIntrusion.service.js for
 * every zone that goes over its limit; it was stored, alerted on, counted in
 * the PDF reports, and displayed nowhere. The limit that raises it is set in
 * the zone rail, which prints it beside the zone's name as `cap N` -- so the
 * number an operator typed had no page to answer for it.
 *
 * They stay SEPARATE, as a switch between two lists rather than one list of
 * both, because they are different questions that take different actions:
 *
 *   Entry breaches  somebody is in there who should not be. Send somebody,
 *                   look at who it was, resolve it.
 *   Over capacity   too many people are in there. Hold the queue, open a
 *                   second counter -- nobody has done anything wrong.
 *
 * Merged, every row would have to be re-sorted by eye before any of it could
 * be acted on, and the count in the header would answer neither question. So
 * the kind is a PLACE, like the quick views on Activity history: it survives
 * Clear filters, and it is the one thing on this page that is not a filter.
 *
 * `kind` and not the event type is what travels to the server: a closed
 * vocabulary of two, so nothing a caller passes can widen these endpoints to
 * an arbitrary row of `ai_events` (they carry resolve and an uncapped CSV).
 */
export const BREACH_KINDS = [
  {
    id: 'entry',
    type: NO_ENTRY_TYPE,
    label: 'Entry breaches',
    noun: 'breach',
    nouns: 'breaches',
    tagline: 'Restricted-zone entries, newest first',
    // The export's own words. A saved file has to say which of the two it is.
    file: 'zone-breaches',
    reportTitle: 'Restricted-zone breach report',
    reportSubtitle: 'Every restricted-zone entry matching the filters below, newest first.',
    emptyTitle: 'No breaches recorded in this range',
    emptyBody: 'Nobody entered a restricted zone',
    emptyWhy: 'A breach appears here when someone a zone does not permit is detected inside its boundary.',
  },
  {
    id: 'capacity',
    type: 'occupancy.threshold',
    label: 'Over capacity',
    noun: 'event',
    nouns: 'events',
    tagline: 'Zones over their limit, newest first',
    file: 'zone-over-capacity',
    reportTitle: 'Zone over-capacity report',
    reportSubtitle: 'Every time a zone went over its limit, matching the filters below, newest first.',
    emptyTitle: 'No zone went over its limit in this range',
    emptyBody: 'No zone held more people than its limit',
    emptyWhy: 'An event appears here when a zone with a capacity set holds more people than that '
      + 'limit. Set a limit on a zone in Zone setup to have it watched.',
  },
];

export const DEFAULT_BREACH_KIND = BREACH_KINDS[0].id;

/** The kind's own copy, falling back to entry breaches for anything unknown. */
export const breachKind = (id) => BREACH_KINDS.find((k) => k.id === id) || BREACH_KINDS[0];

/** The event type a kind shows -- what the table's locked type filter is set to. */
export const breachTypeOf = (id) => breachKind(id).type;

/**
 * The kind a deep link asks for, by event type.
 *
 * `?eventType=occupancy.threshold` on this page opens the over-capacity rows
 * rather than being ignored, so the dashboard and a report can link to the
 * half they are talking about. Any other type falls back to entry breaches:
 * the page is not a general event log, and a link naming a type it does not
 * show must still open on something.
 */
export const breachKindForType = (type) => (BREACH_KINDS.find((k) => k.type === type) || BREACH_KINDS[0]).id;

/** `GET /ai/zone-breaches` refuses a larger page than this. */
export const SERVER_PAGE_MAX = 100;

/**
 * Rows a PDF export will load. A PDF is a fixed-length document somebody
 * reads or files; past about a thousand rows it is neither, and the CSV —
 * which the server streams uncapped — is the honest answer. The file says so
 * when it is cut (see `pdfOverflowNote`).
 */
export const PDF_ROW_LIMIT = 1000;

export const isNoEntry = (mode) => mode === NO_ENTRY_MODE;

/** The shift choices, including "All shifts". Hours are IST. */
export const SHIFT_OPTIONS = SHIFTS.map((s) => ({ id: s.id, label: s.label }));

// This page grades events high / medium / info (the AI vocabulary in
// event-model.js); the `ai_events` column is an enum of info / warning /
// critical. Same three levels, two spellings, mapped in one place.
const SEVERITY_OUT = { high: 'critical', medium: 'warning', info: 'info' };

// The log says a row is "new" until a human has seen it; the server says the
// breach is "open" until it is acknowledged. Same three states, two
// spellings. `resolved` is a real server state now (resolved_at on the
// event), so filtering by it returns the same rows for every operator.
const STATUS_OUT = { new: 'open', acknowledged: 'acknowledged', resolved: 'resolved' };

/** The status choices the No-entry page offers, in the order they happen. */
export const STATUS_OPTIONS = [
  { id: 'all', label: 'All Statuses' },
  { id: 'new', label: 'Open' },
  { id: 'acknowledged', label: 'Acknowledged' },
  { id: 'resolved', label: 'Resolved' },
];

/**
 * The cameras a request should be limited to, or `null` for no limit.
 *
 * The server has one camera filter (`monitorIds`), and this page has two
 * controls that narrow by camera: Site and Camera. A chosen camera is the
 * narrower of the two, so it wins outright; otherwise the site contributes
 * every camera in it.
 *
 * An EMPTY array is meaningful and is not the same as `null`: it says a site
 * was chosen that contains no cameras, so nothing can match. See
 * `scopeIsEmpty` — sending no filter there would show the whole estate.
 *
 * @param {{ camera?: string, siteCodes?: Set<string>|string[]|null }} o
 * @returns {string[]|null}
 */
export function monitorIdsFor({ camera, siteCodes } = {}) {
  if (camera && camera !== 'all') return [camera];
  if (siteCodes) return [...siteCodes].filter(Boolean);
  return null;
}

/** True when the scope can match nothing at all, so no request is worth making. */
export const scopeIsEmpty = (monitorIds) => Array.isArray(monitorIds) && monitorIds.length === 0;

/**
 * This page's filter state as the query `GET /ai/zone-breaches` expects.
 *
 * Everything the operator can narrow by goes to the server, because the server
 * is what pages: a filter applied in the browser would narrow the page on
 * screen and leave the count, the page numbers and the exports describing a
 * different set of rows.
 *
 * `since`/`until` are ISO strings — the caller owns the local-day arithmetic
 * (log-model's startOfDay / endOfDay), so this stays free of '@/' imports.
 *
 * @param {object} o
 * @param {string} [o.since]        ISO 8601
 * @param {string} [o.until]        ISO 8601
 * @param {string[]|null} [o.monitorIds]
 * @param {string} [o.zoneId]       a RestrictedZone id, or 'all'
 * @param {string} [o.severity]     high | medium | info | all
 * @param {string} [o.status]       new | acknowledged | all
 * @param {string} [o.shift]        morning | evening | night | all
 * @param {string} [o.query]        free text
 * @param {string} [o.kind]         entry | capacity -- which of the two lists
 */
export function zoneBreachParams({
  since, until, monitorIds, zoneId, severity, status, shift, query, kind,
  page = 1, pageSize = 25,
} = {}) {
  const out = {
    page: Math.max(1, Number(page) || 1),
    pageSize: Math.min(SERVER_PAGE_MAX, Math.max(1, Number(pageSize) || 25)),
  };
  // Always sent, never omitted as a default would be: it decides WHICH rows
  // come back, so a request that leaves it out is a request whose answer
  // depends on a default two codebases have to agree about.
  out.kind = breachKind(kind).id;
  if (since) out.since = since;
  if (until) out.until = until;
  if (Array.isArray(monitorIds) && monitorIds.length) out.monitorIds = monitorIds.join(',');
  if (zoneId && zoneId !== 'all') out.zoneId = zoneId;
  if (SEVERITY_OUT[severity]) out.severity = SEVERITY_OUT[severity];
  if (STATUS_OUT[status]) out.status = STATUS_OUT[status];
  if (shift && shift !== 'all' && shift !== undefined) out.shift = shift;
  const q = String(query || '').trim();
  if (q) out.q = q;
  return out;
}

/**
 * The same filters without the page, for an export.
 *
 * An export covers the whole filtered range, so carrying the page the
 * operator happens to be on is at best noise and at worst a future server
 * that honours it and returns 25 rows of a 500-row month.
 */
export function exportParams(params = {}) {
  const rest = { ...params };
  delete rest.page;
  delete rest.pageSize;
  return rest;
}

/**
 * The pages a PDF export has to fetch, in order.
 *
 * The server caps a page at 100 rows, so a thousand-row report is ten
 * requests. An empty range is no requests at all.
 */
export function pdfPagePlan(total, limit = PDF_ROW_LIMIT, size = SERVER_PAGE_MAX) {
  const want = Math.max(0, Math.min(Number(total) || 0, limit));
  return Array.from({ length: Math.ceil(want / size) }, (_, i) => i + 1);
}

/**
 * The line a cut-short PDF carries, or null when it holds the whole range.
 * It names both numbers and points at the export that has no ceiling.
 */
export function pdfOverflowNote(total, shown, kind) {
  const all = Number(total) || 0;
  const got = Number(shown) || 0;
  if (all <= got) return null;
  return `Showing the newest ${got.toLocaleString()} of ${all.toLocaleString()} `
    + `${breachKind(kind).nouns} matching these filters. Export as CSV for the complete range.`;
}

/**
 * `zone-breaches-2026-11-10` / `…_to_2026-11-17` — the saved file's name.
 *
 * The kind is in the name because it cannot be read off the rows: the two
 * exports have the same columns, and a file in somebody's downloads folder
 * that does not say which it is can be acted on as the other one.
 */
export function exportName(from, to, kind) {
  return `${breachKind(kind).file}-${from}${to && to !== from ? `_to_${to}` : ''}`;
}
