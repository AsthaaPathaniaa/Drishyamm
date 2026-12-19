/**
 * What "Where they went" holds: the journey service's answer, or nothing.
 *
 * Lifted out of JourneyMap.jsx so the one rule that matters here can be
 * tested: THIS PAGE NEVER INVENTS A ROUTE.
 *
 * It used to. A four-stop sample journey — Main Gate → Reception → Office
 * Floor → Server Room, under a demo name and a demo face, ending on a
 * restricted-area entry — was the page's initial state AND what it fell back
 * to whenever the call failed, with nothing on screen to say so beyond a small
 * chip reading "Sample route". The page exists to establish where one person
 * went; a plausible-looking chain of stops through a building, on a page an
 * investigator reads for exactly that, is the worst thing it can show. The
 * normaliser also spread that sample UNDERNEATH every successful response, so
 * a real answer for a person with no sightings came back wearing the demo
 * subject and the demo summary labels ("10:14 AM – Live now, 15 min") with no
 * error anywhere.
 *
 * Pure, with no imports, so it runs under `node --test`.
 */

/**
 * No journey: a failed call, or a person with no sightings. The page's empty
 * state, and the only thing it falls back to.
 */
export const EMPTY_JOURNEY = Object.freeze({
  subject: null,
  summary: {},
  stops: [],
  timeline: [],
});

/**
 * The service's answer, with the shapes the page indexes into guaranteed and
 * NOTHING filled in from a sample. An absent field stays absent, so the page
 * shows "--" rather than a time that never happened.
 */
export function normalizeJourney(data) {
  return {
    ...data,
    subject: data?.subject || null,
    summary: data?.summary && typeof data.summary === 'object' ? data.summary : {},
    stops: Array.isArray(data?.stops) ? data.stops : [],
    timeline: Array.isArray(data?.timeline) ? data.timeline : [],
  };
}
