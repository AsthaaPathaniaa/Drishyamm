/**
 * Journey Map — one person's route, as a topological flow.
 *
 * The 2D floor plan this page used to draw is gone. It answered "where on the
 * site" at the cost of everything else: a 400-record journey put 400 pins on
 * one plan, and the two facts an investigator actually reads — the GAPS in
 * coverage and the VIOLATIONS — were invisible under the pile.
 *
 * What replaces it is a chain. Contiguous stops through one zone collapse
 * into a single card, so hundreds of stops become a few dozen; the connector
 * between two cards goes dashed and carries a duration when the feed had a
 * hole; and a policy violation is never swallowed by a cluster at any zoom.
 *
 * Every number on this screen counts one of three things, and each has one
 * word of its own: CAMERA RECORDS (what the service caps), STOPS (what the
 * page lists) and CLIPS (what the player plays). See `journey-model.js`.
 *
 * All the derivation lives in `journey/journey-model.js`, which imports no
 * React and is covered by `npm test`. The Route Flow card is `<RoutePlayer>`:
 * it plays the route back as footage, one clip per stop, and drives the same
 * `t` / `node` URL state the timeline and Route History read.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Camera,
  Clock3,
  CalendarClock,
  Hourglass,
  Download,
  Lock,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  Route,
  Search,
  Share2,
  ShieldCheck,
  UserRound,
} from 'lucide-react';

import { PageIcon } from '@/core/layout/OperationsPage';
import { FAILURE, aiFailure } from '@/core/services/ai-failure';
import { aiService } from '@/core/services/ai';
import { cameraNameFor, playbackHref, resolveCamera } from './camera-ref';
import RoutePlayer from './journey/RoutePlayer';
import TimeScrubber from './journey/TimeScrubber';
import RouteHistoryPanel from './journey/RouteHistoryPanel';
import {
  ORDER, buildNodes, buildTimeAxis, describeTruncation, filterHistory, isTruncated, terminalNodes,
} from './journey/journey-model';
import {
  DEFAULT_WINDOW_HOURS, WINDOW_CHOICES, narrowerWindow, parseWindowHours, windowLabel,
} from './journey/journey-window';
import { EMPTY_JOURNEY, normalizeJourney } from './journey/journey-payload';

// The cap we ask /journey/map for, counted in CAMERA RECORDS — raw detections,
// not the stops this page lists. The service now orders newest-first before
// applying it, so a response that filled the cap is missing the START of the
// window, and "last seen" is true whatever happens. See the banner below.
const EVENT_LIMIT = 400;

const ORDER_KEY = 'journey-history-order';

export default function JourneyMap() {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') || '');
  const [payload, setPayload] = useState(EMPTY_JOURNEY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Which kind of failure, so the chip and the banner do not describe a 403 as
  // an outage. See core/services/ai-failure.js.
  const [errorKind, setErrorKind] = useState('');

  // ── The two pieces of shared state, and only two ────────────────────────
  // `cursorMs` is the single idea of "now" -- the canvas and the history panel
  // each DERIVE their highlight from it. Giving either one its own index is
  // exactly how a synchronised timeline drifts out of sync.
  // `selectedNodeId` is a separate, explicit act: clicking a card is not the
  // same gesture as dragging through time.
  // Both live in the URL so an investigator can send a colleague the moment,
  // not just the person -- the pattern the Occupancy and Vehicle hubs use.
  const cursorParam = params.get('t');
  const cursorMs = cursorParam ? Number(cursorParam) : null;
  const selectedNodeId = params.get('node') || null;

  const [floor, setFloor] = useState('all');
  const [historyFilter, setHistoryFilter] = useState('all');

  // Which way Route History reads. A per-viewer PREFERENCE, so it is remembered
  // in localStorage and deliberately NOT in the URL: `t` and `node` carry what
  // you are looking at, which is what a shared link must reproduce; how you
  // sorted it is yours. Same split as siteStore.js draws.
  const [order, setOrderState] = useState(() => {
    try {
      return localStorage.getItem(ORDER_KEY) === ORDER.OLDEST_FIRST
        ? ORDER.OLDEST_FIRST
        : ORDER.NEWEST_FIRST;
    } catch { return ORDER.NEWEST_FIRST; }
  });
  const setOrder = useCallback((next) => {
    try { localStorage.setItem(ORDER_KEY, next); } catch { /* private mode */ }
    setOrderState(next);
  }, []);

  // Playback lives in the Timeline dock, the video lives in the Route Flow
  // card; the page holds what both need. `step` is what the player reports is
  // on screen -- Route History highlights it, the dock enables prev/next by it.
  const playerRef = useRef(null);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [step, setStep] = useState(null);

  // How far back to look. In the URL beside `t` and `node`, because it
  // changes WHICH journey is on screen: a link to a 24-hour window must open
  // that window, not a week of it with the colleague's stop somewhere inside.
  const windowHours = parseWindowHours(params.get('hours'));

  const personId = params.get('person_id') || '';
  const cameraId = params.get('camera_id') || '';
  const trackId = params.get('track_id') || '';

  // Written with `replace` so scrubbing does not fill the back button with a
  // hundred history entries.
  const patchParams = useCallback((patch) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v == null || v === '') next.delete(k);
        else next.set(k, String(v));
      }
      return next;
    }, { replace: true });
  }, [setParams]);

  const setCursor = useCallback((ms) => patchParams({ t: ms == null ? null : Math.round(ms) }), [patchParams]);
  const setSelected = useCallback((id) => patchParams({ node: id }), [patchParams]);
  // Changing the window changes WHICH journey is on screen, so the cursor and
  // the selected card are cleared with it: a moment from a week ago points at
  // a stop that a 24-hour journey does not contain, and a selection the list
  // cannot show is a dead highlight. The default window stays out of the URL
  // so an ordinary journey link is still the short one.
  const setWindow = useCallback((hours) => patchParams({
    hours: hours === DEFAULT_WINDOW_HOURS ? null : hours,
    t: null,
    node: null,
  }), [patchParams]);

  // The player moves the clock and the selection as footage plays. Only the
  // keys it passes are touched, so a cursor write never clears the node.
  const syncPlayback = useCallback(({ t, node } = {}) => {
    const patch = {};
    if (t !== undefined) patch.t = t == null ? null : Math.round(t);
    if (node !== undefined) patch.node = node;
    patchParams(patch);
  }, [patchParams]);

  // Keyed on the VALUE of `q`, not on `params`: the cursor lives in the URL
  // too, and playback writes it every second -- depending on the whole params
  // object would refetch the journey (and reset the player) on every tick.
  const query = params.get('q') || '';

  useEffect(() => {
    setSearch(query);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    async function loadJourney() {
      setLoading(true);
      setError('');
      setErrorKind('');
      try {
        // Through the backend, which attaches this organisation's AI token.
        // Called straight at smart-cam-ai this request carried no login, so the
        // AI could not scope the route to the organisation asking for it — and
        // in production, where AI_BASE is the relative `/ai`, `new URL` threw
        // before any request left the page.
        const data = await aiService.journeyMap(
          {
            ...(personId ? { person_id: personId } : {}),
            ...(cameraId && trackId ? { camera_id: cameraId, track_id: trackId } : {}),
            ...(!personId && query ? { q: query } : {}),
            since_hours: windowHours,
            limit: EVENT_LIMIT,
          },
          { signal: controller.signal },
        );
        setPayload(normalizeJourney(data));
      } catch (err) {
        const failure = aiFailure(err, 'Journey service is not reachable right now.');
        if (failure.kind === FAILURE.ABORTED) return;
        setError(failure.message);
        setErrorKind(failure.kind);
        // No sample route. A made-up chain of stops on this page is read as
        // real movement by whoever is looking at it.
        setPayload(EMPTY_JOURNEY);
      } finally {
        setLoading(false);
      }
    }
    loadJourney();
    return () => controller.abort();
  }, [personId, cameraId, trackId, query, windowHours]);

  const subject = payload.subject;
  const stops = useMemo(() => payload.stops || [], [payload.stops]);

  // Floors come from the data or not at all. The picker appears only when the
  // feed actually describes more than one level -- inventing "Ground / First /
  // Second" for a single-storey site would be three tabs showing one route.
  const floors = useMemo(
    () => Array.from(new Set(stops.map((stop) => stop.floor || stop.level).filter(Boolean))),
    [stops],
  );

  const visibleStops = useMemo(
    () => (floor === 'all' ? stops : stops.filter((stop) => (stop.floor || stop.level) === floor)),
    [stops, floor],
  );

  // Derived, never stored. Clustering runs on the filtered stops so a floor
  // filter re-clusters rather than punching holes in cards drawn from all of
  // them -- a card that says "12 stops" must contain twelve visible ones.
  const nodes = useMemo(() => buildNodes(visibleStops), [visibleStops]);
  const axis = useMemo(() => buildTimeAxis(nodes), [nodes]);

  // The journey's two ends, resolved BY TIME rather than by array position, so
  // "first seen" is still the earliest stop while the list reads newest-first.
  const { first: firstNode, last: lastNode } = useMemo(() => terminalNodes(nodes), [nodes]);
  const lastEndMs = lastNode ? lastNode.lastSeenMs ?? lastNode.firstSeenMs : null;
  // With no cursor placed the whole journey is in view, so both ends are
  // somewhere to go; otherwise a button is dead once the cursor is already there.
  const canFirst = Boolean(firstNode) && (cursorMs == null || cursorMs > firstNode.firstSeenMs);
  const canLast = Boolean(lastNode) && (cursorMs == null || cursorMs < lastEndMs);

  // A jump writes the cursor and the selection, and nothing else: RoutePlayer
  // already seeks when `cursorMs` changes (locateInPlaylist), and a second
  // imperative path to the same seek is how a player and a timeline drift
  // apart. A filter that would hide the target is cleared first — landing on a
  // row the list is not showing is a dead control.
  const jumpTo = useCallback((node) => {
    if (!node) return;
    if (historyFilter !== 'all' && !filterHistory([node], historyFilter).length) setHistoryFilter('all');
    patchParams({ t: Math.round(node.firstSeenMs), node: node.id });
  }, [historyFilter, patchParams]);

  // The service filled the record cap, so the journey on screen is part of a
  // longer one. Which part is missing follows the service's ordering, so the
  // wording comes from the model rather than being typed here — see
  // describeTruncation(). `narrower` is the control the banner offers: the
  // next shorter window, or nothing at all when there is no shorter one.
  const truncated = isTruncated(payload, EVENT_LIMIT);
  const truncation = describeTruncation(EVENT_LIMIT);
  const narrower = narrowerWindow(windowHours);

  const latestStop = stops[stops.length - 1] || null;
  const hasJourney = stops.length > 0;
  // Both header buttons open the LAST stop's camera, so both read one resolved
  // reference rather than reaching for a key of their own — see
  // `camera-ref.js`. The last stop of a journey can be on a camera that was
  // since deleted, or can carry two disagreeing keys; either way there is no
  // camera this page can name AND open, and the buttons render in their
  // disabled state, which the page already draws and labels.
  const latestRef = resolveCamera(latestStop);
  const liveMonitor = latestRef.monitorId || '';
  const playbackTime = latestStop?.first_seen_at || latestStop?.last_seen_at || '';
  const playbackTo = playbackHref(latestRef, playbackTime);

  // Derived from the same stops the chain renders, so the headline range can
  // never disagree with the first and last card.
  const { firstSeenLabel, lastSeenLabel, totalLabel } = useMemo(() => {
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (!first || !last) {
      return {
        firstSeenLabel: payload.summary?.first_seen_label || '--',
        lastSeenLabel: payload.summary?.last_seen_label || '--',
        totalLabel: payload.summary?.total_duration_label || '0 sec',
      };
    }
    const dwell = stops.reduce((total, stop) => total + Number(stop.duration_sec || 0), 0);
    // Elapsed across the route, not the sum of dwell times -- the two differ by
    // however long the walking took, which the connectors already show.
    const span = diffSeconds(first.first_seen_at, last.last_seen_at || last.first_seen_at);
    return {
      firstSeenLabel: formatTime(first.first_seen_at),
      lastSeenLabel: formatTime(last.last_seen_at || last.first_seen_at),
      totalLabel: durationLabel(Math.max(span, dwell)),
    };
  }, [payload.summary, stops]);

  const submitSearch = (event) => {
    event.preventDefault();
    const next = {};
    if (search.trim()) next.q = search.trim();
    setParams(next);
  };

  return (
    // The page is exactly the viewport under the app's 4rem top bar (a bare
    // h-screen would overflow by that bar and bring back the page scrollbar).
    // Everything inside is a flex column: fixed-height rows take what they
    // need, the workspace takes the rest, and only the history list scrolls.
    <div className="flex h-[calc(var(--app-vh)-4rem)] max-h-[calc(var(--app-vh)-4rem)] flex-col overflow-hidden bg-surface-app dark:bg-[#0d1117]">
      <div className="flex h-full min-h-0 flex-col gap-4 page-inset">
        {/* ── Header: title, search, actions — one row ─────────────────── */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <PageIcon icon={Route} />
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2.5">
                <h1 className="truncate text-xl font-bold leading-tight tracking-tight text-fg">Where they went</h1>
                {(loading || error) && (
                  /* The chip used to read "Sample route" — which was true of
                     what the page then drew, and is the last thing a route
                     should ever be. It now names the failure, and the banner
                     below carries the sentence. */
                  <span
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
                      !error
                        ? 'border-info-line bg-info-soft text-info-ink'
                        : errorKind === FAILURE.ACCESS
                          ? 'border-danger-line bg-danger-soft text-danger-ink'
                          : 'border-warning-line bg-warning-soft text-warning-ink'
                    }`}
                    role={error ? 'alert' : undefined}
                    title={error || 'Loading latest journey data'}
                  >
                    {loading
                      ? <Loader2 className="h-3 w-3 animate-spin" />
                      : errorKind === FAILURE.ACCESS
                        ? <Lock className="h-3 w-3" />
                        : <RefreshCw className="h-3 w-3" />}
                    {loading
                      ? 'Loading'
                      : errorKind === FAILURE.ACCESS ? 'No access' : 'No route loaded'}
                  </span>
                )}
              </div>
              <p className="mt-1 hidden max-w-[68ch] text-small text-fg-muted lg:block">
                Replay where one person went, camera by camera. Stops through one zone collapse
                into a single card; a dashed link means the cameras lost them.
              </p>
            </div>
          </div>

          <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">
            <form className="relative min-w-0 flex-1 sm:max-w-[220px]" onSubmit={submitSearch}>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
              <input
                className="h-9 w-full rounded-lg border border-line bg-surface pl-9 pr-3 text-sm font-medium leading-normal outline-none focus:border-brand-line focus:ring-4 focus:ring-brand-line"
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search person journey"
                value={search}
              />
            </form>
            {/* How far back the journey looks. A real control rather than a
                constant, because it is the only lever that changes how many
                camera records the service has to return — which is what the
                truncation banner below is about. */}
            <label className="relative inline-flex h-9 shrink-0 items-center" title="How far back this journey looks">
              <CalendarClock className="pointer-events-none absolute left-2.5 h-4 w-4 text-fg-subtle" />
              <select
                aria-label="Time window"
                className="h-9 appearance-none rounded-lg border border-line bg-surface pl-8 pr-2.5 text-control font-medium leading-normal text-fg-secondary outline-none transition hover:bg-surface-sunken focus:border-brand-line focus:ring-4 focus:ring-brand-line"
                onChange={(event) => setWindow(Number(event.target.value))}
                value={windowHours}
              >
                {WINDOW_CHOICES.map((choice) => (
                  <option key={choice.hours} value={choice.hours}>{choice.label}</option>
                ))}
              </select>
            </label>
            <button className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-control font-medium leading-normal text-fg-secondary transition hover:bg-surface-sunken sm:px-3" title="Share" type="button">
              <Share2 className="h-4 w-4" />
              <span className="hidden sm:inline">Share</span>
            </button>
            <button className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-control font-medium leading-normal text-fg-secondary transition hover:bg-surface-sunken sm:px-3" title="Export" type="button">
              <Download className="h-4 w-4" />
              <span className="hidden sm:inline">Export</span>
            </button>
            {liveMonitor ? (
              <Link
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-brand px-2.5 text-control font-medium leading-normal text-white shadow-sm transition hover:bg-brand-hover sm:px-3"
                title={`Open ${cameraNameFor(latestRef)} in Live View`}
                to={`/live?monitor=${encodeURIComponent(liveMonitor)}`}
              >
                <Radio className="h-4 w-4" />
                <span className="hidden sm:inline">Live View</span>
              </Link>
            ) : (
              <button className="inline-flex h-9 shrink-0 cursor-not-allowed items-center gap-1.5 rounded-lg bg-brand-line px-2.5 text-control font-medium leading-normal text-white sm:px-3" disabled title="No live camera available" type="button">
                <Radio className="h-4 w-4" />
                <span className="hidden sm:inline">Live View</span>
              </button>
            )}
          </div>
        </header>

        {/* ── Profile bar: who, when, where, and the one action that follows
             from looking at a route — all on one line ──────────────────── */}
        <section className="flex w-full max-w-full shrink-0 flex-row flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-3 shadow-sm">
          <div className="flex min-w-0 items-center gap-2.5">
            <SubjectFace subject={subject} />
            <h2 className="truncate text-sm font-semibold leading-tight text-fg sm:text-base">{subject?.full_name || 'Unknown person'}</h2>
            {/* "No alert" is a finding about a route, so it needs a route to be
                about. With no journey loaded there is nothing to clear anybody
                of, and a green tick on a failed call is the same false
                reassurance the sample route was. */}
            {!hasJourney ? null : payload.summary?.alerts ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-danger-line bg-danger-soft px-2.5 py-0.5 text-xs font-medium leading-normal text-danger-ink">
                <AlertTriangle className="h-3 w-3" />
                Restricted area entry
              </span>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-success-line bg-success-soft px-2.5 py-0.5 text-xs font-medium leading-normal text-success-ink">
                <ShieldCheck className="h-3 w-3" />
                No alert
              </span>
            )}
          </div>

          <div className="flex min-w-0 shrink flex-wrap items-center justify-end gap-2">
            <div className="flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface-muted px-2.5 py-1 text-xs font-medium leading-normal text-fg-secondary">
              <Clock3 className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
              <span className="whitespace-nowrap tabular-nums">{firstSeenLabel} – {lastSeenLabel}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface-muted px-2.5 py-1 text-xs font-medium leading-normal text-fg-secondary">
              <Camera className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
              {/* STOPS — camera visits, after the service merged consecutive
                  records on one camera. The banner below counts the records
                  themselves, which is a bigger number of a different thing;
                  calling both "sightings" is what made the two read as a
                  contradiction. */}
              <span className="whitespace-nowrap">{stops.length} stop{stops.length === 1 ? '' : 's'}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 rounded-md border border-brand-line bg-brand-soft px-2.5 py-1 text-xs font-medium leading-normal text-brand-ink">
              <Hourglass className="h-3.5 w-3.5 shrink-0 text-brand" />
              <span className="whitespace-nowrap tabular-nums">{totalLabel} total</span>
            </div>

            {playbackTo ? (
              <Link
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-control font-medium leading-normal text-fg-secondary transition hover:bg-surface-sunken"
                title={`Open recorded video from ${cameraNameFor(latestRef)} around this time`}
                to={playbackTo}
              >
                <Play className="h-4 w-4" />
                Playback
              </Link>
            ) : (
              <button className="inline-flex h-8 shrink-0 cursor-not-allowed items-center gap-1.5 rounded-lg border border-line bg-surface-sunken px-3 text-control font-medium leading-normal text-fg-subtle" disabled title="No camera to play back" type="button">
                <Play className="h-4 w-4" />
                Playback
              </button>
            )}
          </div>
        </section>

        {/* ── Truncation notice ──────────────────────────────────────────
             The service caps at EVENT_LIMIT CAMERA RECORDS and keeps the
             newest, so a journey that filled the cap starts later than the
             person did. Without this line a partial route reads as a complete
             one. The sentence comes from describeTruncation() so it cannot
             drift from the service's ordering, and the button beside it is
             the only thing that changes the outcome: fewer records in the
             window means a window that fits. */}
        {error ? (
          <div
            className={`flex shrink-0 items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-snug ${
              errorKind === FAILURE.ACCESS
                ? 'border-danger-line bg-danger-soft text-danger-ink'
                : 'border-warning-line bg-warning-soft text-warning-ink'
            }`}
            role="alert"
          >
            {errorKind === FAILURE.ACCESS
              ? <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            <span>
              <strong className="font-semibold">{error}</strong>{' '}
              {errorKind === FAILURE.ACCESS
                ? 'Journey mapping is not switched on for this account, or your session has ended. Ask an administrator to turn it on, or sign in again.'
                : 'No route is shown below — this page will not stand in a sample route for one it could not load.'}
            </span>
          </div>
        ) : null}

        {truncated ? (
          <div
            className="flex shrink-0 flex-wrap items-start gap-2 rounded-lg border border-warning-line bg-warning-soft px-3 py-2 text-xs leading-snug text-warning-ink"
            role="status"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1">
              <strong className="font-semibold">{truncation.headline}</strong>{' '}
              {truncation.detail}{' '}
              {narrower ? truncation.advice : 'This is already the shortest window, so the cap cannot be cleared from this page.'}
            </span>
            {narrower ? (
              <button
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-warning-line bg-surface px-2.5 text-[11px] font-semibold text-warning-ink transition hover:bg-warning-soft"
                onClick={() => setWindow(narrower.hours)}
                type="button"
              >
                <CalendarClock className="h-3.5 w-3.5" />
                Narrow to {narrower.short}
              </button>
            ) : null}
          </div>
        ) : null}

        {/* ── Workspace: the video beside the history ─────────────────────
             A flex row that takes whatever height the fixed rows leave. Both
             columns stretch to it, so their bottom edges line up exactly one
             gap above the Timeline dock. Below lg the two stack and the
             workspace scrolls rather than squeezing either: side by side at
             900px wide, a 384px history column left the video 262px wide. */}
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto lg:flex-row lg:overflow-hidden">
          <main className="flex min-h-[320px] min-w-0 flex-1 flex-col lg:min-h-0">
            {/* Keyed on the route itself, so a new journey or a floor filter
                starts the player clean instead of mid-clip on a stale list. */}
            <RoutePlayer
              cursorMs={cursorMs}
              /* A control that can empty the page has to say so. Narrowed to
                 an hour, a person with nothing in that hour gets a blank
                 route, and "no stops" alone reads as "never seen" rather than
                 "not in the window you just chose". */
              emptyNote={windowHours === DEFAULT_WINDOW_HOURS
                ? null
                : `Nothing was seen in the ${windowLabel(windowHours).replace('Last ', 'last ')}. Widen the window to look further back.`}
              floor={floor}
              floors={floors}
              key={`${floor}:${nodes.length}:${nodes[0]?.id || ''}:${nodes[nodes.length - 1]?.id || ''}`}
              nodes={nodes}
              onFloor={setFloor}
              onPlayingChange={setPlaying}
              onSpeedChange={setSpeed}
              onStep={setStep}
              onSync={syncPlayback}
              playing={playing}
              ref={playerRef}
              selectedNodeId={selectedNodeId}
              speed={speed}
            />
          </main>

          <aside className="flex min-h-[320px] w-full shrink-0 flex-col lg:min-h-0 lg:w-80 xl:w-96">
            <RouteHistoryPanel
              activeNodeId={step?.nodeId ?? null}
              cursorMs={cursorMs}
              filter={historyFilter}
              nodes={nodes}
              onCursor={setCursor}
              onFilter={setHistoryFilter}
              onOrder={setOrder}
              onSelect={setSelected}
              order={order}
              playing={playing && !step?.ended}
              selectedNodeId={selectedNodeId}
            />
          </aside>
        </div>

        {/* ── Timeline dock: full width, one fixed-height row ─────────────── */}
        {hasJourney ? (
          <TimeScrubber
            axis={axis}
            canFirst={canFirst}
            canLast={canLast}
            cursorMs={cursorMs}
            nodes={nodes}
            onCursor={setCursor}
            onFirst={() => jumpTo(firstNode)}
            onLast={() => jumpTo(lastNode)}
            onSelect={setSelected}
            transport={{
              playing,
              speed,
              canPrev: (step?.index ?? 0) > 0,
              canNext: step ? step.index + 1 < step.len : false,
              onPrev: () => playerRef.current?.prev(),
              onNext: () => playerRef.current?.next(),
              onToggle: () => playerRef.current?.togglePlay(),
              onSpeed: setSpeed,
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function diffSeconds(fromIso, toIso) {
  const a = fromIso ? new Date(fromIso).getTime() : NaN;
  const b = toIso ? new Date(toIso).getTime() : NaN;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 1000));
}

function durationLabel(seconds) {
  const s = Math.max(0, Number(seconds || 0));
  if (s < 60) return `${Math.round(s)} sec`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h} hr ${rem} min` : `${h} hr`;
}

function SubjectFace({ subject }) {
  const [failed, setFailed] = useState(false);
  const src = subject?.photo_url || subject?.face_url || '';

  if (!src || failed) {
    return (
      <div
        className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-brand-line bg-brand-soft text-brand"
        title={subject?.full_name || 'Tracked person'}
      >
        {/* The same tile PageIcon draws, so the avatar and the page icon above
            it read as one family instead of two. */}
        <UserRound className="h-5 w-5" strokeWidth={2} />
      </div>
    );
  }
  return (
    <img
      alt={subject?.full_name || 'Tracked person'}
      className="h-10 w-10 shrink-0 rounded-xl object-cover ring-1 ring-line"
      onError={() => setFailed(true)}
      src={src}
    />
  );
}

function formatTime(value) {
  if (!value) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}
