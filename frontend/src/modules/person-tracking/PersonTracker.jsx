// Person Tracker — upload a face photo, find every camera + time it
// appeared, render a stitched MP4 + PDF report + map of the path.
//
// Multi-step flow (state machine):
//   idle      → operator hasn't uploaded anything yet
//   searching → POST /search in flight
//   reviewed  → candidates + sightings shown; operator picks "Generate"
//   stitching → job created, polling status
//   ready     → video + report + map URLs available
//
// All API access goes through @/core/services/personTracker; no axios here.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CalendarRange,
  Camera as CameraIcon,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  Download,
  Eye,
  EyeOff,
  FileText,
  Filter,
  Loader2,
  MapPin,
  PlayCircle,
  Radio,
  RotateCcw,
  ScanFace,
  ScanSearch,
  Search as SearchIcon,
  Sparkles,
  Upload,
  Video as VideoIcon,
} from 'lucide-react';
import { MapContainer, Marker, Polyline, Popup, TileLayer } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';

import personTrackerService from '@/core/services/personTracker';
import { PageIcon } from '@/core/layout/OperationsPage';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { DEMO_FACE, DEMO_SUBJECT_FULL_NAME } from '@/core/demo/demoIdentity';
import { aiService } from '@/core/services/ai';
import { siteService } from '@/core/services/site';
import { useGroups } from '@/core/hooks/useQueries';
import {
  accumulate, createStore, formatAgo, queryCachingUnavailable, staleAgeSec,
} from './live-session';
import { PRESENCE_GAP_SEC, buildPresence, dayKey, placeLabel, windowEdge } from './presence/presence-model';
import {
  CLEARED_RESULT,
  LIVE_WAITING,
  needsDiscardConfirm,
  resultView,
  showsCircles,
  showsDayView,
} from './view-mode';
import { isSearchLanding } from './search-landing';
// Aliased: this file already has RESULTS_PAGE, a route, and an unsuffixed
// RESULT beside it reads as the same thing. These four are steps on a rail.
import {
  CURRENT, DONE,
  RENDER as RENDER_STEP, RESULT as RESULT_STEP, REVIEW as REVIEW_STEP, UPLOAD as UPLOAD_STEP,
  connectorFilled, stepStates,
} from './step-state';
import {
  LIVE_WINDOW_OPTIONS,
  LOOK_BACK_OPTIONS,
  MIN_SIMILARITY,
  buildKeptSearch,
  fileFromPhoto,
  keptSearchNotice,
  photoFromFile,
  readKeptSearch,
  writeKeptSearch,
} from './kept-search';
import {
  PERSON_TRACKER_PATH,
  RESULTS_PAGE,
  RESULTS_PATH,
  dayPath,
  dayRouteNotice,
  firstDayKey,
  pageForRoute,
  parseDayRoute,
  resolveDayRoute,
} from './day-route';
import { ConfirmDialog } from '@/core/ui/confirm-dialog';
import PresenceSummary, { AppearanceNote, FIGURES_ID, PresenceLine } from './presence/PresenceSummary';
import { cameraCoverage, coverageNotice } from './camera-coverage.js';
import CoverageNotice from './presence/CoverageNotice';
import DayTimeline from './presence/DayTimeline';
import DayPanel from './presence/DayPanel';
import StopPhoto from './presence/StopPhoto';
import RawRecords from './presence/RawRecords';
import { formatTime, secondsToHuman, shortTime } from './time-format';

// Drisyam brand orange used as primary accent across the app.
const ORANGE = '#F7983A';

const POLL_INTERVAL_MS = 2500;

// Reviewing a live session searches a little before its first stop, so the
// opening stay is not flush against the window edge — where it reads as having
// been clipped by the search rather than being where the person arrived.
const SESSION_REVIEW_PAD_SEC = 120;

// Default search window — matches SEARCH_DEFAULT_WINDOW=7d on the service.
// Must stay one of LOOK_BACK_OPTIONS: the "Look back" select is built from
// that list, and a value no option carries renders the control blank.
const DEFAULT_WINDOW_DAYS = 7;

// The service's own result cap (journey.py, _DEFAULT_TOP_K). At this many
// records the window was cut, best matches first, and the list has holes the
// operator cannot see — so the page has to say so rather than imply the day is
// complete.
const SEARCH_RESULT_CAP = 5000;

// How many stays a search found, whichever shape it answered in. A grouped
// response counts its blocks; a flat one has only raw records, where one stay
// can account for hundreds. Used to decide "nothing found, widen the window",
// so counting records there would be wrong only in the direction of not
// widening — and a flat response is the fallback path anyway.
const hitCount = (result) => (
  Array.isArray(result?.blocks) ? result.blocks.length : (result?.candidates?.length ?? 0)
);

// The service groups at most this many stays per response (its own ceiling is
// 1000). A day with more than this is a page, not the day — said out loud
// rather than shown as if it were complete.
const BLOCK_PAGE_SIZE = 1000;

// ── Demo data ──────────────────────────────────────────────────────────
// Lets the page tell the full Person-Tracker story (search → sightings →
// stitched video → map + report) on a machine with no live cameras or
// recordings. Everything below is synthetic and clearly labelled "Demo".
// `loadDemo()` jumps the state machine to the "reviewed" step; the presenter
// then clicks "Generate stitched video" to show a simulated render → result.
// Kept prefixed with "Demo subject" on this page: the tracker shows match
// scores and stitched footage, and a presenter must never be able to pass
// synthetic sightings off as a real hit.
const DEMO_SUBJECT_NAME = `Demo subject — ${DEMO_SUBJECT_FULL_NAME}`;

// Advertised on the dropzone, so it has to be enforced there too.
const MAX_UPLOAD_MB = 10;
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

// A campus walk — six cameras over ~30 minutes, tight lat/lng cluster so the
// path reads as a single site. Times are built relative to "now" at click time.
const DEMO_STOPS = [
  { code: 'CAM-01', name: 'Main Gate',        lat: 12.97161, lng: 77.59456, offsetMin: 32, dur: 41,  sim: 0.94 },
  { code: 'CAM-07', name: 'Parking Lot',      lat: 12.97189, lng: 77.59512, offsetMin: 28, dur: 26,  sim: 0.86 },
  { code: 'CAM-03', name: 'Library Entrance', lat: 12.97224, lng: 77.59498, offsetMin: 24, dur: 68,  sim: 0.91 },
  { code: 'CAM-12', name: 'Cafeteria',        lat: 12.97241, lng: 77.59437, offsetMin: 18, dur: 112, sim: 0.79 },
  { code: 'CAM-09', name: 'Block A Corridor', lat: 12.97205, lng: 77.59401, offsetMin: 12, dur: 33,  sim: 0.83 },
  { code: 'CAM-05', name: 'Admin Block',      lat: 12.97168, lng: 77.59428, offsetMin: 6,  dur: 54,  sim: 0.72 },
];

// Reuse the people-detection demo clip as the "stitched investigation" video.
const DEMO_VIDEO_URL = '/demos/human-detection.mp4';
const DEMO_SEARCH_RESULT = { query_face_quality: 0.93, total_matched: 42 };

function buildDemoSightings(now) {
  return DEMO_STOPS.map((s, i) => {
    const start = new Date(now - s.offsetMin * 60_000);
    const end = new Date(start.getTime() + s.dur * 1000);
    return {
      sighting_id: `demo-${i}`,
      camera_id: `demo-cam-${s.code}`,
      camera_code: s.name,
      // The demo's own name for the camera, in the field every real row is
      // named in. Without it the demo would read "Unnamed camera" on stage:
      // nothing else prints `camera_code` any more, because on a real row it
      // is a monitor id.
      camera_name: s.name,
      // Demo stops carry their own site: their codes are display names, not
      // monitor IDs, so the camera-group lookup can never resolve them and the
      // presence view would head every demo stop "Site not set" in front of
      // an audience.
      site: 'Demo campus',
      started_at: start.toISOString(),
      ended_at: end.toISOString(),
      best_similarity: s.sim,
      cover: DEMO_FACE,   // synthetic crop so demo cards render an image
    };
  });
}

function buildDemoMap(now) {
  const stops = DEMO_STOPS.map((s, i) => ({
    sighting_id: `demo-${i}`,
    name: s.name,
    camera_code: s.code,
    // The field the gateway fills on a real stop. The demo's codes are
    // display names, so the camera lookup can never place them -- without
    // this the journey would head every demo stop "No site set" while the
    // presence view beside it said "Demo campus", in front of an audience.
    camera_place: 'Demo campus',
    time: new Date(now - s.offsetMin * 60_000).toISOString(),
    lat: s.lat,
    lng: s.lng,
    cover: DEMO_FACE,
  }));
  return { stops, path: stops.map((s) => [s.lat, s.lng]) };
}

// Camera and site names are operator-entered, and this report is written into
// a new window with document.write — so anything from the database is escaped
// on the way in rather than trusted to be tag-free.
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

// Client-side printable report for the demo — opens a styled window the
// presenter can "Save as PDF". Keeps the demo self-contained (no backend).
// `locationOf` names the place a sighting happened; the sighting itself only
// carries a camera code, which is a monitor ID and means nothing to a reader.
function openDemoReport(sightings, searchResult, locationOf = () => '') {
  const cams = new Set(sightings.map((s) => s.camera_id)).size;
  const rows = sightings
    .map(
      (s) => `<tr>
        <td>${escHtml(locationOf(s) || s.camera_name || 'Unnamed camera')}</td>
        <td>${new Date(s.started_at).toLocaleString()}</td>
        <td>${Math.max(1, Math.round((new Date(s.ended_at) - new Date(s.started_at)) / 1000))}s</td>
        <td style="text-align:right">${Math.round(s.best_similarity * 100)}%</td>
      </tr>`,
    )
    .join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"/>
    <title>Person Tracker — Demo Report</title>
    <style>
      *{box-sizing:border-box} body{font-family:Inter,system-ui,Arial,sans-serif;color:#0f172a;margin:0;padding:40px;}
      .tag{display:inline-block;background:#FFF1E2;color:#9a4a00;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;padding:4px 10px;border-radius:999px}
      h1{font-size:24px;margin:14px 0 2px} .sub{color:#64748b;font-size:13px;margin:0 0 22px}
      .cards{display:flex;gap:12px;margin-bottom:22px}
      .card{flex:1;border:1px solid #e5e7eb;border-radius:12px;padding:14px}
      .card .n{font-size:22px;font-weight:800;color:#F7983A} .card .l{font-size:12px;color:#64748b}
      table{width:100%;border-collapse:collapse;font-size:13px} th{text-align:left;color:#64748b;font-weight:600;border-bottom:2px solid #e5e7eb;padding:8px 10px}
      td{padding:9px 10px;border-bottom:1px solid #f1f5f9} tr:last-child td{border-bottom:none}
      .ft{margin-top:24px;color:#94a3b8;font-size:11px;border-top:1px solid #e5e7eb;padding-top:12px}
    </style></head><body>
    <span class="tag">Demo report · sample data</span>
    <h1>Person Tracker — investigation summary</h1>
    <p class="sub">${escHtml(DEMO_SUBJECT_NAME)} · generated for presentation</p>
    <div class="cards">
      <div class="card"><div class="n">${sightings.length}</div><div class="l">sightings</div></div>
      <div class="card"><div class="n">${cams}</div><div class="l">cameras</div></div>
      <div class="card"><div class="n">${searchResult.total_matched}</div><div class="l">raw matches</div></div>
      <div class="card"><div class="n">${Math.round(searchResult.query_face_quality * 100)}%</div><div class="l">face quality</div></div>
    </div>
    <table><thead><tr><th>Location</th><th>First seen</th><th>Duration</th><th style="text-align:right">Match</th></tr></thead>
    <tbody>${rows}</tbody></table>
    <p class="ft">Drishyam VMS · Person Tracker · This is synthetic demo data and does not represent a real person or event.</p>
    </body></html>`;
  const w = window.open('', '_blank');
  if (!w) return;
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => {
    try { w.print(); } catch { /* user can print manually */ }
  }, 350);
}

// ── Step indicator ─────────────────────────────────────────────────────
// Shows the operator where they are in the upload → review → render → result
// flow. What each step is doing lives in step-state.js, under `node --test`:
// it used to be four `if`s in here returning an index, and two of its answers
// were wrong in the same direction — the rail ticked a stage off while the
// work was still running. See that file's header for both.
const STEP_ICON = {
  [UPLOAD_STEP]: Upload,
  [REVIEW_STEP]: ScanFace,
  [RENDER_STEP]: Sparkles,
  [RESULT_STEP]: VideoIcon,
};

/**
 * The mark inside the circle.
 *
 * A spinner wins over the step's own icon whenever the machine is working, so
 * "something is happening" is readable from the rail alone. A step that is
 * current but NOT busy keeps its icon: it is waiting for the operator, and a
 * spinner there would tell them to wait for something waiting for them.
 */
function StepMark({ state, size = 16 }) {
  if (state.status === DONE) return <Check size={size} />;
  if (state.busy) return <Loader2 size={size} className="animate-spin" />;
  const Icon = STEP_ICON[state.key];
  return <Icon size={size} />;
}

/**
 * The rail.
 *
 * ── Why there is a compact variant ──────────────────────────────────────
 *
 * The full rail is the form page's. The results page gets the compact one, and
 * it has to be compact for the reason the rail was taken off that page in the
 * first place (see the note above the form's header): what pushed the sightings
 * below the fold was the form's furniture — a title, the demo and clear
 * controls, and a rail with four labels under it. The objection was to the
 * height, not to the rail, so the fix is to cost almost none: smaller circles,
 * one label instead of four, and no notes.
 *
 * Without it, Render and Result could never go from grey to lit. Stitching and
 * the finished video both happen on the results page, so a rail that is only
 * ever on the form page shows two steps that advance and two that are painted
 * on — and an operator who waits through a render watching a grey "Render"
 * step learns that the rail does not mean anything.
 *
 * ── Why the compact one drops the notes ─────────────────────────────────
 *
 * Everything they would say is already on the results page, next to the thing
 * it is about: "Rendering video" against the render panel's own bar, message
 * and percentage, and the live status against the LIVE banner. Repeating
 * either a few pixels away is the same fact twice on one screen, which is how
 * the heading above it came to be two headings.
 */
function Stepper({ states, compact = false }) {
  const dot = compact ? 'h-7 w-7' : 'h-9 w-9';
  return (
    <ol className={`flex items-center ${compact ? '' : 'mb-6'}`}>
      {states.map((s, i) => {
        const current = s.status === CURRENT;
        // Compact shows the name of the step the operator is on and no other.
        // Four labels is the width the compact rail exists to not spend, and
        // the three it drops are the ones they are not waiting on.
        const showsLabel = !compact || current;
        return (
          <Fragment key={s.key}>
            {/* aria-current is the only thing that tells a screen reader which
                step is the operator's; the old rail carried status in colour
                and nothing else, so the whole indicator was invisible without
                sight. The label is hidden from sight in compact mode but never
                from the accessibility tree — sr-only, not removed, or the rail
                would announce four unnamed steps. */}
            <li className="flex items-center gap-2.5" aria-current={current ? 'step' : undefined}>
              <span
                className={`flex ${dot} flex-none items-center justify-center rounded-full text-small font-bold ring-1 transition ${
                  current
                    ? 'bg-linear-to-br from-brand to-brand-active text-white shadow-md shadow-brand/20 ring-transparent'
                    : s.status === DONE
                    ? 'bg-linear-to-br from-brand to-brand-active text-white ring-transparent'
                    : 'bg-surface text-fg-subtle ring-line'
                }`}
              >
                <StepMark state={s} size={compact ? 14 : 16} />
              </span>
              <span className={showsLabel ? 'hidden sm:block' : 'sr-only'}>
                <span className={`block font-medium ${compact ? 'text-small' : 'text-body'} ${
                  current ? 'text-fg' : s.status === DONE ? 'text-fg-secondary' : 'text-fg-subtle'
                }`}
                >
                  {s.label}
                </span>
                {/* The note is drawn only where it is true, which is the
                    current step. On every other step it would be a caption
                    that never changes, and four of those is a second rail.
                    No pulsing dot beside it even when `continuous`: the Live
                    tracking toggle on this same page already pulses, and one
                    fact drawn twice on one screen reads as two. The words
                    carry it instead. */}
                {!compact && s.note && (
                  <span className="block text-micro text-fg-muted">{s.note}</span>
                )}
              </span>
            </li>
            {i < states.length - 1 && (
              <span
                className={`h-0.5 flex-1 rounded-full transition ${
                  compact ? 'mx-1.5 sm:mx-2' : 'mx-2 sm:mx-3'
                } ${connectorFilled(states, i) ? 'bg-brand-line' : 'bg-line'}`}
                // Decoration: the <li> beside it already says the same thing.
                aria-hidden
              />
            )}
          </Fragment>
        );
      })}
    </ol>
  );
}

export default function PersonTracker() {
  // ── what was left here last time ───────────────────────────────────
  // Read once, before any state exists, because nearly every piece of state
  // below starts from it. A restore has to be the INITIAL value and never an
  // effect that sets state afterwards: an effect paints the empty dropzone
  // first, and an operator who watches their subject appear a moment later
  // has already read the page as having lost it. See kept-search.js for what
  // is kept, what is deliberately not, and why.
  const routeTail = useParams()['*'];
  const [restored] = useState(() => {
    const r = readKeptSearch();
    if (!r) return null;
    const f = fileFromPhoto(r.photo);
    // Stored bytes that will not decode are storage we cannot trust the rest
    // of, and the File is what every control on this page posts. Rather than
    // restore results whose Search, Live tracking and Review as a day are all
    // dead, the page opens exactly as it did before any of this existed.
    if (r.photo && !f) return null;
    return { ...r, file: f };
  });

  // ── the view, as an address ────────────────────────────────────────
  // Which day is open, and which stay inside it, live in the URL rather than
  // in state — see day-route.js for the split between this and the kept
  // session, and for what a link can and cannot carry.
  const navigate = useNavigate();
  const asked = useMemo(() => parseDayRoute(routeTail), [routeTail]);
  // `asked` as work that outlives a render sees it. A search is a network
  // round trip and the callback that applies its result was built in an
  // earlier render, so reading the URL out of that closure would decide which
  // day to open from the address as it stood before the search began.
  const askedRef = useRef(asked);
  useEffect(() => { askedRef.current = asked; }, [asked]);

  // ── upload state ───────────────────────────────────────────────────
  const [file, setFile] = useState(() => restored?.file ?? null);
  // The uploaded photo in the form it is kept in. Held beside the File rather
  // than read from it when the page is leaving, because reading a Blob is
  // asynchronous and by then there is no render left to wait for it.
  const [photo, setPhoto] = useState(() => restored?.photo ?? null);
  // Which read is the current one. Two photos picked in quick succession
  // finish reading in whatever order the browser likes, and the first one
  // landing last would keep the subject the operator had already replaced.
  const photoRead = useRef(0);
  // Whether a file is currently hovering the dropzone. The zone had no such
  // state, so dragging a photo over it gave no feedback at all.
  const [dragging, setDragging] = useState(false);
  const [previewUrl, setPreviewUrl] = useState(null);
  const fileInputRef = useRef(null);

  // Whether the four figures above the days are on screen. They are the first
  // thing read and then the thing in the way: an operator who has taken the
  // times in wants the days, and on a laptop the strip is the last block of
  // height between the heading and the first day. Open by default, because the
  // figures are the answer to "was this the right person at all"; the control
  // that closes them lives in the heading row, which does not move when they
  // go, so what was hidden can always be asked back.
  //
  // Not persisted. A search is a fresh question, and a page that opened with
  // its numbers already hidden would read as a result that has none.
  const [figuresOpen, setFiguresOpen] = useState(true);

  // ── search filters ─────────────────────────────────────────────────
  const [windowDays, setWindowDays] = useState(restored?.filters?.windowDays ?? DEFAULT_WINDOW_DAYS);
  // CCTV matches land ~0.4–0.5; 0.5 was rejecting real hits
  const [minSimilarity, setMinSimilarity] = useState(restored?.filters?.minSimilarity ?? 0.4);
  // Where the filled half of the strictness track ends, as a percentage of the
  // input's own range — read from the same constant the input is built from,
  // so moving the ends of the slider cannot leave the fill ending somewhere
  // the thumb never reaches.
  const strictnessPct = Math.round(
    ((minSimilarity - MIN_SIMILARITY.min) / (MIN_SIMILARITY.max - MIN_SIMILARITY.min)) * 100,
  );
  // Cameras the operator has turned ON for person tracking. Checkbox = ON.
  const [cameras, setCameras] = useState([]);                 // { id, name, code, enabled }
  const [camMenuOpen, setCamMenuOpen] = useState(false);
  const [savingCamId, setSavingCamId] = useState('');

  // ── flow state ─────────────────────────────────────────────────────
  const [phase, setPhase] = useState(restored?.result?.phase ?? 'idle');  // idle|searching|reviewed|stitching|ready
  // The phase as of the last commit. A search landing is a transition, not a
  // value — 'reviewed' on its own is also where the live toggle and the demo
  // put the page, and neither of those is an answer the operator is waiting
  // on. See search-landing.js.
  const prevPhaseRef = useRef(phase);
  const [error, setError] = useState(null);
  const [searchResult, setSearchResult] = useState(restored?.result?.searchResult ?? null);
  const [sightings, setSightings] = useState(restored?.result?.sightings ?? []);
  const [job, setJob] = useState(restored?.result?.job ?? null);
  const [mapData, setMapData] = useState(restored?.result?.mapData ?? null);
  const [demoMode, setDemoMode] = useState(false);   // presentation mode w/ synthetic data
  // Info banner (e.g. auto-widened window). Opens saying what came back and
  // what did not, so a search restored without its results — or a watch that
  // was never going to be restored — is never left looking whole.
  const [notice, setNotice] = useState(() => keptSearchNotice(restored));
  // When the result on screen was found. Restored with the result it belongs
  // to, so a search kept overnight can say its own age instead of reading as
  // though it had just run.
  const [resultAt, setResultAt] = useState(restored?.result?.at ?? null);
  // ── live tracking ──────────────────────────────────────────────────
  const [liveMode, setLiveMode] = useState(false);   // poll for new sightings as they happen
  const [liveLastUpdate, setLiveLastUpdate] = useState(null);
  const [liveWindowMin, setLiveWindowMin] = useState(restored?.filters?.liveWindowMin ?? 15);  // rolling real-time window (minutes)
  // Every candidate seen this live session, keyed by appearance_id. Polls only
  // add to it, so a stop stays on screen after it ages out of the window.
  // `gen` bumps on reset so a poll already in flight can't refill a fresh store.
  const liveStoreRef = useRef({ gen: 0, store: createStore() });
  const resetLiveStore = useCallback(() => {
    liveStoreRef.current = { gen: liveStoreRef.current.gen + 1, store: createStore() };
  }, []);
  // Demo live-replay: reveal the demo journey stop-by-stop in real time.
  const [replayState, setReplayState] = useState(null);  // null | { all: [...], step: n }

  // Camera groups carry the camera's name and its group; sites turn a group's
  // siteId into a name. Both are read-only lists open to every signed-in role,
  // and a failure only costs the location label, so neither blocks a search.
  const { data: groups = [] } = useGroups();
  const [sites, setSites] = useState([]);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await siteService.list();
        const list = Array.isArray(res) ? res : (res?.data ?? []);
        if (alive) setSites(Array.isArray(list) ? list : []);
      } catch { /* non-fatal: the group name stands in for the site */ }
    })();
    return () => { alive = false; };
  }, []);

  // ── load cameras for the scope dropdown (non-fatal if it fails) ────
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const payload = await aiService.listCameraAiSettings();
        const raw = Array.isArray(payload) ? payload : (payload?.data ?? payload?.cameras ?? []);
        const list = (Array.isArray(raw) ? raw : [])
          .map((c) => ({
            id: c.id,
            name: c.name || c.code || c.monitorId || c.id,
            code: c.monitorId || c.code || '',
            // ON for person tracking unless journeyMapping is explicitly false.
            enabled: (c.ai?.journeyMapping ?? c.journeyMapping) !== false,
            // Carried for the coverage line, which has to say WHY a camera
            // could not have answered, not just that it could not. Each is
            // left undefined when the payload did not send it: an unknown
            // switch must never be reported as an off one.
            faceOn: c.ai?.faceRecognition,
            // Needed to link a named camera to its own switches: /ai-feed is
            // keyed by monitorId, not by the camera's database id.
            monitorId: c.monitorId || c.code || null,
            aiOn: c.ai?.enabled,
            // Whether the pipeline is up RIGHT NOW. Reported as such and never
            // concluded from -- see camera-coverage.js on certain vs current.
            running: c.runtime?.running,
          }))
          .filter((c) => c.id);
        if (alive) setCameras(list);
      } catch { /* non-fatal: dropdown just stays empty */ }
    })();
    return () => { alive = false; };
  }, []);

  // ── preview URL management (revoke blobs to avoid leaks) ───────────
  // A new photo is a new subject: the live session store starts over too.
  useEffect(() => {
    resetLiveStore();
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file, resetLiveStore]);

  // ── keep this search for the browser session ───────────────────────
  //
  // Written whenever the kept part of the page changes, not on the way out.
  // React's unmount cleanup runs when the operator navigates inside the app
  // but not when they reload the tab or follow a link out of it, and those
  // lose the search just as completely; an effect that fires on the change
  // itself covers all three.
  //
  // Cheap during a live watch even though the poll replaces `sightings` every
  // three seconds: a watch is not kept (see kept-search.js), so what this
  // writes then is a few dozen bytes of photo-and-filters, identical each
  // time. The heavy write only happens when a search actually lands.
  //
  // One writer, so the screen and the stored copy cannot drift: Clear, the
  // demo, the live toggle and a new upload all change state and let this
  // follow, rather than each reaching into storage with its own idea of what
  // the page now holds.
  useEffect(() => {
    writeKeptSearch(buildKeptSearch({
      demoMode, liveMode, photo, windowDays, minSimilarity, liveWindowMin,
      phase, sightings, searchResult, job, mapData, resultAt,
    }));
  }, [
    demoMode, liveMode, photo, windowDays, minSimilarity, liveWindowMin,
    phase, sightings, searchResult, job, mapData, resultAt,
  ]);

  // ── polling effect while a stitch job is in flight ─────────────────
  useEffect(() => {
    if (phase !== 'stitching' || !job?.job_id || demoMode) return;   // demo has its own renderer
    let cancelled = false;
    const tick = async () => {
      try {
        const status = await personTrackerService.getJobStatus(job.job_id);
        if (cancelled) return;
        setJob(status);
        if (status.status === 'done') {
          setPhase('ready');
          // Lazy-fetch the map data once the job is done. Failure here
          // is non-fatal — the video + PDF still work without coords.
          try {
            const m = await personTrackerService.getMap(job.job_id);
            if (!cancelled) setMapData(m);
          } catch (e) {
            console.warn('map data load failed', e);
          }
        } else if (status.status === 'failed') {
          setError(status.failed_reason || 'stitch job failed');
          setPhase('reviewed');
        }
      } catch (e) {
        console.warn('job poll failed', e);
      }
    };
    const id = setInterval(tick, POLL_INTERVAL_MS);
    tick();
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [phase, job?.job_id, demoMode]);

  // ── simulated render for demo mode ─────────────────────────────────
  // Drives a believable progress bar, then reveals the canned video + map.
  useEffect(() => {
    if (!(demoMode && phase === 'stitching')) return;
    let cancelled = false;
    const steps = [
      { p: 0.15, m: 'Locating clips across 6 cameras…' },
      { p: 0.4,  m: 'Extracting matched segments…' },
      { p: 0.68, m: 'Stitching timeline + overlays…' },
      { p: 0.9,  m: 'Rendering MP4 and report…' },
      { p: 1,    m: 'Done' },
    ];
    let i = 0;
    const id = setInterval(() => {
      if (cancelled) return;
      const step = steps[i++];
      setJob((j) => ({
        ...(j || {}),
        job_id: 'demo',
        status: step.p >= 1 ? 'done' : 'running',
        progress: step.p,
        message: step.m,
      }));
      if (step.p >= 1) {
        clearInterval(id);
        setMapData(buildDemoMap(Date.now()));
        setPhase('ready');
      }
    }, 550);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [demoMode, phase]);

  // ── live tracking: re-search a recent window on an interval, merge the hits
  // into the session store and re-cluster the whole store, so new stops appear
  // as the person is detected and earlier stops stay once they leave the window.
  useEffect(() => {
    if (!liveMode || !file || demoMode) return;
    let cancelled = false;
    let inFlight = false;                 // overlap guard: never stack searches
    const LIVE_POLL_MS = 3000;           // refresh cadence (rolling window below)
    // One query per session, not one per poll: the service detects, embeds and
    // body-analyses the photo once and every poll quotes the id. The id expires
    // (30 min) and a watch can outlast that, so a 410 means make a new one —
    // which is a step in the loop, not an error for the operator.
    let queryId = null;
    // A service without /journey/query answers 404, and one whose Redis is
    // down answers 503. Either way the session uploads the photo per poll, as
    // it always did — slower, but live tracking keeps working instead of going
    // dark over an optimisation. Search never needed Redis before this cache
    // existed and must not start needing it now.
    let caching = true;
    const ensureQuery = async () => {
      if (!queryId) {
        try {
          queryId = (await personTrackerService.createQuery(file)).query_id;
        } catch (e) {
          // A 4xx other than 404 is about this photo — 422 means no face in
          // it — and must reach the handler below, which stops the session
          // and says so rather than silently polling a bad photo forever.
          if (!queryCachingUnavailable(e?.response?.status)) throw e;
          caching = false;
          return null;
        }
      }
      return queryId;
    };
    const poll = async (window) => {
      if (!caching) return personTrackerService.search(file, window);
      const id = await ensureQuery();
      if (!id) return personTrackerService.search(file, window);
      try {
        return await personTrackerService.search(null, { ...window, queryId: id });
      } catch (e) {
        if (e?.response?.status !== 410) throw e;
        queryId = null;                   // expired mid-session: re-upload once
        const fresh = await ensureQuery();
        return fresh
          ? personTrackerService.search(null, { ...window, queryId: fresh })
          : personTrackerService.search(file, window);
      }
    };
    const tick = async () => {
      if (inFlight) return;               // previous poll still running — skip this tick
      inFlight = true;
      try {
        const { gen } = liveStoreRef.current;
        const end = new Date();
        const start = new Date(end.getTime() - liveWindowMin * 60 * 1000);
        const res = await poll({
          windowStart: start.toISOString(),
          windowEnd: end.toISOString(),
          minSimilarity,
        });
        if (cancelled || liveStoreRef.current.gen !== gen) return;
        // Same window the clustering uses, or thinning could drop a record
        // that was holding a 300-second stop together.
        const store = accumulate(liveStoreRef.current.store, res.candidates, undefined, PRESENCE_GAP_SEC);
        liveStoreRef.current = { gen, store };
        // Records kept from earlier polls were matched at whatever strictness
        // was set then; show only those that pass the current one.
        const session = [...store.values()].filter((c) => (c.similarity ?? 0) >= minSimilarity);
        const clustered = await personTrackerService.clusterSightings(session, PRESENCE_GAP_SEC);
        if (cancelled || liveStoreRef.current.gen !== gen) return;
        setSearchResult({ ...res, total_matched: session.length });
        setSightings(clustered);          // the whole session, not just the current window
        setLiveLastUpdate(new Date());
        // Functional update so `phase` need not be an effect dependency (which
        // was tearing down + rebuilding the poll loop on every phase change).
        setPhase((p) => (p === 'idle' || p === 'searching' ? 'reviewed' : p));
      } catch (e) {
        // A 422 = no face in the uploaded photo. Re-polling the SAME photo will
        // never succeed, so stop live mode and surface it once instead of
        // flooding a failed request every 3s.
        if (e?.response?.status === 422 && !cancelled) {
          setError('No face detected in the photo. Upload a clear, front-facing close-up of the face — not a full-body or scene shot.');
          setLiveMode(false);
          return;
        }
        /* other errors transient — keep the last good frame, try again next tick */
      } finally {
        inFlight = false;
      }
    };
    tick();
    const id = setInterval(tick, LIVE_POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [liveMode, file, demoMode, minSimilarity, liveWindowMin]);

  // ── demo live-replay: reveal one more demo stop every couple seconds so the
  // journey "builds" in real time, mimicking watching someone walk the route ──
  useEffect(() => {
    if (!replayState || replayState.step >= replayState.all.length) return;
    const id = setTimeout(() => {
      const step = replayState.step + 1;
      setSightings(replayState.all.slice(0, step));
      setReplayState((r) => (r ? { ...r, step } : r));
    }, 2500);
    return () => clearTimeout(id);
  }, [replayState]);

  // ── handlers ───────────────────────────────────────────────────────
  const acceptFile = (f) => {
    if (!f) return;
    if (f.size > MAX_UPLOAD_BYTES) {
      const mb = Math.round(f.size / (1024 * 1024));
      setError(`That photo is ${mb} MB. Maximum ${MAX_UPLOAD_MB} MB — try a smaller or resized image.`);
      return;
    }
    setDemoMode(false);
    setReplayState(null);
    setFile(f);
    // Read the bytes now, while there is time, so leaving the page keeps THIS
    // photo — see kept-search.js. Sequenced against later picks, and cleared
    // first, so the gap before the read lands is a page with no kept photo
    // rather than one still holding the previous subject.
    setPhoto(null);
    const read = (photoRead.current += 1);
    photoFromFile(f)
      .then((p) => { if (photoRead.current === read) setPhoto(p); })
      .catch(() => { /* unreadable: the search still runs, it just is not kept */ });
    setSearchResult(null);
    setSightings([]);
    setJob(null);
    setMapData(null);
    setError(null);
    // Whatever the line said — a widened window, a session restored from the
    // last visit — it was about the photo being replaced.
    setNotice(null);
    setPhase('idle');
  };

  const onPickFile = (e) => acceptFile(e.target.files?.[0] ?? null);

  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f && f.type.startsWith('image/')) {
      acceptFile(f);
    }
  };

  // ── demo mode ──────────────────────────────────────────────────────
  const loadDemo = useCallback(() => {
    const now = Date.now();
    const all = buildDemoSightings(now);
    setLiveMode(false);
    setDemoMode(true);
    setFile(null);              // the blob-preview effect clears previewUrl
    setPhoto(null);
    setError(null);
    setNotice(null);
    setSearchResult(DEMO_SEARCH_RESULT);
    setJob(null);
    setMapData(null);
    // Reveal stop-by-stop in real time (live replay) instead of all at once.
    setSightings(all.slice(0, 1));
    setReplayState({ all, step: 1 });
    setPhase('reviewed');       // jump straight to the sightings step
    // The demo never goes through applyResult, so it opens its own first day —
    // and, like a real search, it opens the answer's page. Without this the
    // replay would finish into a stack with every day shut, on the form, which
    // is not what the page looks like after a search. A push, so the back
    // arrow leaves a demo exactly as it leaves an answer.
    navigate(dayPath(firstDayKey(all)));
  }, [navigate]);

  // ── putting the page down on purpose ───────────────────────────────
  //
  // The demo had this, because synthetic data obviously has to be dismissible.
  // A real search now needs it for a stronger reason: the search outlives the
  // page. Before, walking away was how an operator finished with a subject;
  // now the photo and the stays are still there when they come back, and on a
  // shared control-room machine they are there for whoever sits down next. So
  // there has to be a way to end it that is not "sign out" and not "hope the
  // tab closes".
  //
  // It clears the screen and lets the save effect above clear the stored copy,
  // rather than removing the key here as well — two writers would eventually
  // disagree about what the page holds.
  //
  // The open stay drawer is not closed here: it is derived from the presence
  // model, which is derived from the sightings this empties, so it closes on
  // its own. Setting it would be stating a consequence twice.
  const clearSearch = useCallback(() => {
    setDemoMode(false);
    setReplayState(null);
    setLiveMode(false);
    resetLiveStore();
    setFile(null);              // the blob-preview effect clears previewUrl
    setPhoto(null);
    setSearchResult(null);
    setSightings([]);
    setResultAt(null);
    setJob(null);
    setMapData(null);
    setError(null);
    setNotice(null);
    setPhase('idle');
    // `replace`, so no history entry is left pointing at a day of a search
    // that no longer exists — a back button that lands on "this link opens a
    // day we no longer have" is worse than one that leaves the page.
    navigate(PERSON_TRACKER_PATH, { replace: true });
  }, [resetLiveStore, navigate]);

  // A grouped response already holds the stays. Fall back to the round trip
  // through /sightings/cluster whenever the service answered flat: an older
  // smart-cam-ai that does not know `group`, or a current one with
  // JOURNEY_SERVER_GROUPING_ENABLED turned off during an incident. Both shapes
  // have to keep working, because that switch is only safe to throw if throwing
  // it needs no browser deploy.
  const applyResult = useCallback(async (result) => {
    const stays = Array.isArray(result.blocks)
      ? result.blocks
      : await personTrackerService.clusterSightings(result.candidates, PRESENCE_GAP_SEC);
    setSearchResult(result);
    setSightings(stays);
    setResultAt(Date.now());
    setPhase('reviewed');
    // The answer has its own page, so a search that lands NAVIGATES to it.
    // That push is the entry the back arrow spends to return to the form, and
    // it is what makes Search feel like pressing a button that does something
    // rather than one that changes a part of the page nobody can see.
    //
    // Which day opens is part of the same address: the first one, unless the
    // URL is already asking for a day — which is how a link to a day gets
    // honoured by the search that the person who followed it then runs.
    //
    // Already on the answer's address (a link, or a second search run from
    // there)? Then correct it in place. Pushing would stack an entry per
    // result on one page the operator never left.
    const asking = askedRef.current;
    if (!asking.day) {
      navigate(dayPath(firstDayKey(stays)), { replace: Boolean(asking.onResults) });
    }
  }, [navigate]);

  // The AI returns 422 when it cannot find a face in the uploaded photo — by far
  // the most common failure. Turn the raw error into guidance rather than
  // surfacing a bare AxiosError.
  const searchFailed = useCallback((e) => {
    console.error(e);
    const raw = e.response?.data?.detail || e.response?.data?.error || e.message || '';
    const noFace = e.response?.status === 422 || /no face/i.test(raw);
    setError(
      noFace
        ? 'No face detected in the photo. Upload a clear, front-facing close-up of the face — not a full-body or scene shot.'
        : (raw || 'search failed'),
    );
    setPhase('idle');
  }, []);

  const runSearch = useCallback(async () => {
    if (!file) return;
    // A search that replaces a result leaves the day behind: the operator was
    // reading the 12th of an answer that is about to be thrown away, and the
    // new one may not contain it. A search run with nothing on screen is the
    // other case — someone who followed a link to a day and is now supplying
    // the photo it needs — and there the ask is kept, so their day opens when
    // the answer lands.
    if (sightings.length) navigate(PERSON_TRACKER_PATH, { replace: true });
    resetLiveStore();
    setError(null);
    setNotice(null);
    setPhase('searching');
    try {
      // No per-search camera list: the search automatically uses the cameras
      // turned ON for person tracking (managed via the Cameras dropdown).
      // group: the service walks the whole window and returns the stays, so a
      // busy day is grouped from every match rather than from the best 5,000
      // that fit in one response — and says so with `capped` when even that was
      // cut short. Same gap the browser used, so the stays do not change shape.
      const searchWindow = async (days) => {
        const end = new Date();
        const start = new Date(end.getTime() - days * 24 * 3600 * 1000);
        return personTrackerService.search(file, {
          windowStart: start.toISOString(),
          windowEnd: end.toISOString(),
          minSimilarity,
          group: true,
          gapSec: PRESENCE_GAP_SEC,
          pageSize: BLOCK_PAGE_SIZE,
        });
      };

      let result = await searchWindow(windowDays);
      // Auto-widen: the gallery spans weeks, but a person last seen >Nd ago
      // returns nothing for a narrow window. Rather than show a misleading
      // "no matches", retry once at 30 days so a real subject isn't missed.
      if (hitCount(result) === 0 && windowDays < 30) {
        const wider = await searchWindow(30);
        if (hitCount(wider) > 0) {
          result = wider;
          const stays = hitCount(wider);
          setNotice(
            `No matches in the last ${windowDays} day${windowDays === 1 ? '' : 's'} — ` +
            `automatically widened to 30 days and found ${stays} sighting${stays === 1 ? '' : 's'}.`,
          );
          setWindowDays(30);
        }
      }

      await applyResult(result);
    } catch (e) {
      searchFailed(e);
    }
  }, [file, windowDays, minSimilarity, sightings.length, navigate, resetLiveStore, applyResult, searchFailed]);

  // Turn a camera ON/OFF for person tracking (persists; checkbox = ON).
  const toggleCameraTracking = useCallback(async (cam) => {
    const next = !cam.enabled;
    setSavingCamId(cam.id);
    setCameras((prev) => prev.map((c) => (c.id === cam.id ? { ...c, enabled: next } : c)));  // optimistic
    try {
      await aiService.setPersonTrackerCameras([cam.id], next);
    } catch {
      setCameras((prev) => prev.map((c) => (c.id === cam.id ? { ...c, enabled: cam.enabled } : c)));  // revert
    } finally {
      setSavingCamId('');
    }
  }, []);

  // `subset` renders one stay's clip from the block drawer; with no argument
  // it renders the whole journey, which is what the Generate button does.
  const runStitch = useCallback(async (subset) => {
    const chosen = subset?.length ? subset : sightings;
    if (!chosen.length) return;
    setError(null);
    setMapData(null);
    setJob(null);
    setPhase('stitching');
    if (demoMode) {
      // Seed an initial job so the progress card shows immediately; the
      // demo render effect takes it from here to 'ready'.
      setJob({ job_id: 'demo', progress: 0.05, message: 'queued…' });
      return;
    }
    try {
      const created = await personTrackerService.createStitchJob(chosen);
      setJob({ ...created, progress: 0, message: 'queued…' });
    } catch (e) {
      const msg = e.response?.data?.detail || e.message;
      setError(msg || 'failed to enqueue stitch job');
      setPhase('reviewed');
    }
  }, [sightings, demoMode]);

  // ── derived UI bits ────────────────────────────────────────────────
  const cameraCount = useMemo(() => {
    const set = new Set(sightings.map((s) => s.camera_id));
    return set.size;
  }, [sightings]);

  // camera code (= monitorId) → where that camera is. A sighting arrives from
  // the AI service, which stores neither a camera name nor a site, so the page
  // maps the code back through the groups payload the Alerts page reads. A
  // group may sit under a site; a tenant that never created one keeps the
  // group name, which is what they call that place anyway.
  const placeByCode = useMemo(() => {
    const siteName = new Map(sites.map((x) => [String(x.id), x.name]).filter(([, n]) => n));
    const m = new Map();
    for (const g of groups) {
      for (const c of g.cameras || []) {
        if (!c.monitorId) continue;
        m.set(String(c.monitorId), {
          site: siteName.get(String(g.siteId)) || g.name || null,
          camera: c.name || null,
        });
      }
    }
    return m;
  }, [groups, sites]);

  // Where one sighting happened, for the printable report's location column.
  // Works off the raw sighting rather than a presence block, because the report
  // is built straight from the search result.
  const locationLabel = useCallback((s) => {
    const place = placeByCode.get(String(s.camera_code));
    return placeLabel(
      s.site || place?.site || null,
      place?.camera || s.camera_name || 'Unnamed camera',
    );
  }, [placeByCode]);

  // site > camera > day > stay. Built from the clusters the service returned
  // and the raw records they were clustered from, so a stay can show its own
  // frames without another request.
  const presence = useMemo(
    () => buildPresence(sightings, searchResult?.candidates ?? [], {
      siteOf: (s) => s.site || placeByCode.get(String(s.camera_code))?.site || null,
      cameraNameOf: (s) => placeByCode.get(String(s.camera_code))?.camera || null,
      // Count breaks by the rule the SERVICE used, when it tells us. Without
      // this the page keeps its own copy of a service setting, and retuning
      // the service makes the same stay report two different break counts.
      // Live mode sends nothing, so the model falls back to its constant.
      breakGapSec: searchResult?.break_gap_sec,
    }),
    [sightings, searchResult, placeByCode],
  );

  // Whether the day on screen is the whole day. A grouped search is told so by
  // the service: `capped` when a hard limit stopped the walk, and a page short
  // of total_blocks when the day held more stays than one response carries. A
  // flat search has to infer it from the old top-k ceiling, which is why the
  // grouped path is worth having.
  const searchCapped = searchResult?.capped != null
    ? Boolean(searchResult.capped)
    : (searchResult?.total_matched ?? 0) >= SEARCH_RESULT_CAP;
  const blocksTruncated = Array.isArray(searchResult?.blocks)
    && (searchResult.total_blocks ?? 0) > searchResult.blocks.length;

  // Whether this window ends close enough to now that the index may still be
  // writing its last stretch. Measured from the result's own save times, so it
  // costs no extra request. Computed from the result rather than from a clock
  // tick: the notice describes the window, and a result sitting open on screen
  // must not start claiming a staler edge the longer it is left there.
  const windowEdgeNotice = useMemo(
    () => (presence?.summary
      ? windowEdge(presence.summary, {
        windowEndMs: searchResult?.window_end ? Date.parse(searchResult.window_end) : null,
      })
      : null),
    [presence, searchResult],
  );

  // What of the address this result can actually honour. A day or a stay the
  // search does not contain opens nothing rather than the nearest thing —
  // see resolveDayRoute.
  const shown = useMemo(
    () => resolveDayRoute(asked, {
      days: presence?.days.map((d) => d.day) ?? [],
      stays: presence?.blocks.map((b) => b.id) ?? [],
    }),
    [asked, presence],
  );
  const openBlock = useMemo(
    () => presence?.blocks.find((b) => b.id === shown.stay) ?? null,
    [presence, shown.stay],
  );
  // The day the panel is showing. Found by key rather than held in state: the
  // address is the one answer to "which day is open", and a filtered-away or
  // mistyped day resolves to null here instead of to a panel with nothing in
  // it.
  const openDayData = useMemo(
    () => presence?.days.find((d) => d.day === shown.day) ?? null,
    [presence, shown.day],
  );
  // How much of the estate the result is out of. Not shown in demo mode: the
  // demo's stops are fixtures and the camera list is this operator's real
  // one, so comparing them would report a coverage gap that does not exist.
  const coverage = useMemo(() => {
    if (demoMode || !presence) return null;
    const seen = new Set(presence.days.flatMap((d) => d.cameras.map((c) => c.cameraKey)));
    return coverageNotice(cameraCoverage(cameras, seen));
  }, [demoMode, presence, cameras]);
  // One line about a link that could not be fully honoured, derived rather
  // than stored: it has to disappear the moment the ask becomes answerable —
  // the search lands, or the operator opens a day themselves — and a piece of
  // state would have to be remembered to be cleared at each of those.
  const linkNotice = dayRouteNotice({
    asked,
    missing: shown.missing,
    hasResult: !!presence,
    searching: phase === 'searching',
  });

  // Opening or collapsing a day is a navigation: that is what gives the back
  // button something to do and what makes the row's state something an
  // operator can send to a colleague. A push, not a replace — stepping back
  // through the days that were looked at is the whole point.
  const showDay = useCallback((day) => { navigate(dayPath(day)); }, [navigate]);

  // Whether this page pushed the open stay, which decides how closing it
  // moves.
  //
  // A drawer opened here sits one entry above its day, so closing it is going
  // back — and going back is what an operator presses anyway, so the two
  // gestures must not leave different histories. Replacing instead would put
  // the day on the stack twice and make the next Back look broken.
  //
  // Arriving straight on a stay's URL — a bookmark, a pasted link — has no
  // entry behind it to go back to, so there the day replaces it.
  const openedStayHere = useRef(false);
  const openStay = useCallback((block) => {
    openedStayHere.current = true;
    navigate(dayPath(dayKey(block.startMs), block.id));
  }, [navigate]);
  const closeStay = useCallback(() => {
    // Nothing open, nothing to close. "Play this day" closes the drawer on its
    // way to the renderer and is reached from the day header, where there
    // need never have been one — and without this guard a stay opened and
    // then dismissed with the browser's own Back button would leave the flag
    // set, so that click would step back a second time and leave the day.
    if (!askedRef.current.stay) return;
    if (openedStayHere.current) {
      openedStayHere.current = false;
      navigate(-1);
      return;
    }
    navigate(dayPath(askedRef.current.day), { replace: true });
  }, [navigate]);

  // Closing the panel leaves the day entirely, from either level. The X and
  // Escape mean "I am done with this day"; the back arrow is the one gesture
  // that means "up a level", and it is a separate control for exactly that
  // reason. So closing from a stay drops the stay AND the day in one
  // navigation, rather than making the operator dismiss the same panel twice.
  const closePanel = useCallback(() => { navigate(dayPath(null)); }, [navigate]);

  // Demo crops are inline data URIs; real ones resolve through the backend's
  // snapshot proxy.
  const resolveCover = useCallback(
    (block) => block.cover || personTrackerService.snapshotUrl(block.snapshotUri),
    [],
  );
  const resolveFrame = useCallback(
    (record) => personTrackerService.snapshotUrl(record.snapshot_uri),
    [],
  );

  const playBlockClip = useCallback(
    (block) => {
      closeStay();                 // close the drawer so the render progress is visible
      // Every camera that saw this visit, not just the one on the cover.
      runStitch(block.sightings ?? [block.sighting]);
    },
    [closeStay, runStitch],
  );

  // One day's stays, in the order they happened — the journey for that day
  // rather than the whole search, which is what the top-level Play does.
  const playDayClip = useCallback(
    (day) => {
      closeStay();
      runStitch(day.blocks.flatMap((b) => b.sightings ?? [b.sighting]));
    },
    [closeStay, runStitch],
  );

  const videoUrl  = demoMode
    ? DEMO_VIDEO_URL
    : (job?.job_id ? personTrackerService.videoUrl(job.job_id) : null);
  // In demo mode the PDF is generated client-side via openDemoReport(), so
  // there's no backend URL to point the link at.
  const reportUrl = demoMode
    ? null
    : (job?.job_id ? personTrackerService.reportUrl(job.job_id) : null);

  // Live treatment is on for real live polling OR while the demo journey is
  // still revealing stop-by-stop.
  const replaying = !!(replayState && replayState.step < replayState.all.length);
  const liveActive = liveMode || replaying;

  // Exactly one result view per mode — see view-mode.js for why the two
  // timelines cannot both be on screen.
  const view = resultView({
    liveActive,
    sightingCount: sightings.length,
    hasPresence: !!presence,
  });

  // Whether there is an answer to put on the answer's page — the same
  // condition that renders it, named so pageForRoute() can ask it too.
  const resultsOnScreen = liveActive || phase === 'reviewed' || phase === 'stitching' || phase === 'ready';

  // ── which of the two pages ─────────────────────────────────────────
  //
  // The form and the answer used to be one scroll, and that was the defect:
  // Step 1 is tall — upload, look-back, strictness, live toggle, camera picker
  // and Search — so on a laptop the results started below the fold. Pressing
  // Search spun the button, finished, and changed nothing the operator could
  // see. The page had answered and was read as a dead button.
  //
  // So the answer has its own address and Search is a navigation (day-route.js
  // builds it). The rule lives there, pure, and this is the only place that
  // reads it: `form` renders Step 1 alone, `results` renders Steps 2 to 4
  // alone, and the browser's own back arrow is the way between them.
  const onResultsPage = pageForRoute(asked, { hasAnswer: resultsOnScreen }) === RESULTS_PAGE;
  // What a screen reader gets instead of the scroll. Written only on a
  // landing, for the same reason the scroll is: announcing every live poll
  // would talk over the operator exactly as re-scrolling would.
  //
  // `seq` is carried because two searches can land on the same sentence —
  // the same photo at a different strictness finding the same four stays —
  // and a live region whose text does not change is a live region that says
  // nothing. The sentence is rendered in a child keyed on `seq`, so each
  // landing inserts a new node into the region rather than rewriting one.
  // (Blanking the text first and setting it again does not work: both calls
  // land in one commit, so the DOM only ever sees the final string.)
  const [landingSaid, setLandingSaid] = useState({ seq: 0, text: '' });

  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = phase;
    if (!isSearchLanding(prev, phase)) return;

    // Said rather than read off the panel: the counts are chips, and a chip
    // row is not a sentence. A route change is silent to a screen reader, so
    // this is the only thing that tells someone not watching the screen that
    // the search is over and what came back.
    const n = sightings.length;
    setLandingSaid((said) => ({
      seq: said.seq + 1,
      text: n === 0
        ? `Search finished. No matches above ${Math.round(minSimilarity * 100)} percent.`
        : `Search finished. ${n} appearance${n === 1 ? '' : 's'} on ${cameraCount} camera${cameraCount === 1 ? '' : 's'}.`,
    }));
  }, [phase, sightings.length, cameraCount, minSimilarity]);

  // The way back to the form, for the control in the header. The browser's own
  // back arrow is the other way, and the one most operators will use; this
  // exists because a page reached by a link, a reload or a restored session
  // may have nothing behind it to go back TO, and a dead arrow is worse than
  // no arrow. `replace` is wrong here for the same reason — it would eat the
  // entry the back arrow is meant to spend.
  const backToSearch = useCallback(() => {
    navigate(PERSON_TRACKER_PATH);
  }, [navigate]);

  // ── the Live toggle ────────────────────────────────────────────────
  // Switching modes replaces the whole result, so the state goes with it: the
  // toggle used to only flip the flag, leaving a finished search under a LIVE
  // header until the first poll answered, and a finished session's stops in
  // the next search's results.
  const applyLiveMode = useCallback((next) => {
    resetLiveStore();
    setSightings(CLEARED_RESULT.sightings);
    setSearchResult(CLEARED_RESULT.searchResult);
    setJob(CLEARED_RESULT.job);
    setMapData(CLEARED_RESULT.mapData);
    setNotice(CLEARED_RESULT.notice);
    setError(null);
    setReplayState(null);
    setLiveMode(next);
    // The open day and stay go with the result they belonged to. They are an
    // address, so this is a navigation and not part of CLEARED_RESULT.
    //
    // A live watch is an answer like any other, so it belongs on the answer's
    // page: turning live ON is a push, the one entry the back arrow spends.
    // Turning it OFF replaces instead — the result behind the address the
    // operator is standing on has just gone, and leaving an entry pointing at
    // it would make back mean "return to a watch that stopped".
    if (next) navigate(RESULTS_PATH);
    else navigate(PERSON_TRACKER_PATH, { replace: true });
    // Live has to own the results panel straight away, or there is nowhere for
    // the waiting state to appear until the first poll lands.
    setPhase(next ? 'reviewed' : 'idle');
  }, [resetLiveStore, navigate]);

  // Leaving live without losing the watch.
  //
  // Live shows the circles and the day view shows the stays, and the two cannot
  // be on screen together — their two durations answer different questions and
  // read as the page contradicting itself. That fix took the day view off live,
  // and with it the stay rows, the drawer, the breaks and the raw records: to
  // get any of them back an operator had to turn live off, lose the session,
  // and run a fresh search by hand for a window they had just finished
  // watching. The page already knows that window, so it should do it.
  //
  // This is a real search over the watched span rather than a re-render of the
  // stops already on screen. The live store accumulates stops across polls
  // while searchResult holds only the latest poll, so re-rendering would pair
  // the session's stays with one poll's records — a day view whose stays and
  // raw records describe different windows. One search gets both from the same
  // answer, and gets server-side grouping besides.
  const reviewSessionAsDay = useCallback(async () => {
    if (!file || !sightings.length) return;
    const firstMs = Math.min(...sightings.map((s) => Date.parse(s.started_at)));
    // A stop sitting exactly on the window edge reads as clipped, and the
    // watch began before its first match landed.
    const start = new Date(firstMs - SESSION_REVIEW_PAD_SEC * 1000);
    const end = new Date();

    setLiveMode(false);
    resetLiveStore();
    setNotice(null);
    setError(null);
    setPhase('searching');
    try {
      const result = await personTrackerService.search(file, {
        windowStart: start.toISOString(),
        windowEnd: end.toISOString(),
        minSimilarity,
        group: true,
        gapSec: PRESENCE_GAP_SEC,
        pageSize: BLOCK_PAGE_SIZE,
      });
      await applyResult(result);
    } catch (e) {
      searchFailed(e);
    }
  }, [file, sightings, minSimilarity, resetLiveStore, applyResult, searchFailed]);

  const [confirmLiveSwitch, setConfirmLiveSwitch] = useState(null);  // null | boolean (the next mode)
  const requestLiveMode = useCallback(() => {
    const next = !liveMode;
    if (needsDiscardConfirm({ sightingCount: sightings.length })) setConfirmLiveSwitch(next);
    else applyLiveMode(next);
  }, [liveMode, sightings.length, applyLiveMode]);

  // Real-time status: is the person on a camera right now, or how long ago?
  let liveStatus = null;
  if (liveMode && sightings.length) {
    const newest = sightings.reduce(
      (a, b) => (new Date(b.ended_at || b.started_at) > new Date(a.ended_at || a.started_at) ? b : a),
      sightings[0],
    );
    const agoSec = Math.max(0, Math.round((Date.now() - new Date(newest.ended_at || newest.started_at).getTime()) / 1000));
    liveStatus = {
      onNow: agoSec <= 15,
      label: agoSec <= 15 ? 'on camera now' : `last seen ${secondsToHuman(agoSec)} ago`,
      cam: newest.camera_name || 'a camera',
    };
  }

  // ───────────────────────────────────────────────────────────────────
  return (
    <div className="page-inset">
      {/* The form's own furniture: the title, the demo and clear controls, and
          the four-step rail. All of it describes getting a search started, so
          none of it belongs over the answer — on the results page it pushed the
          sightings below the fold to repeat what the user had just done. The
          render progress is not lost with the rail: the render panel carries
          its own bar, message and percentage. */}
      {!onResultsPage && (
      <>
      <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3.5">
          <PageIcon icon={ScanSearch} />
          <div>
            <h1 className="text-xl font-bold leading-tight tracking-tight text-fg">Track a person</h1>
            <p className="mt-0.5 text-small text-fg-muted">
              Upload a face, trace them across every camera — video, report &amp; map.
            </p>
            {/* One sidebar row covers both pages ("Track a person"), so each
                links to the other. */}
            <Link to="/live-tracker" className="mt-1 inline-flex items-center gap-1 text-small font-semibold text-brand hover:text-brand-hover">
              See who is where right now →
            </Link>
          </div>
        </div>

        {/* Demo control — populate the whole flow with synthetic data so the
            page can be presented without live cameras or recordings. */}
        {demoMode ? (
          <div className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-brand-line bg-brand-soft px-3 py-2">
            <span className="inline-flex items-center gap-1.5 text-small font-semibold text-brand-ink">
              <Sparkles size={14} /> Showing demo data
            </span>
            <button
              type="button"
              onClick={clearSearch}
              className="inline-flex items-center gap-1 rounded-lg border border-brand-line bg-surface px-2.5 py-1 text-small font-medium text-brand-ink hover:bg-brand-soft"
            >
              <RotateCcw size={12} /> Clear
            </button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-2">
            {/* Only with something to clear — an empty page offering to empty
                itself is a control that does nothing, and it would sit beside
                the demo button on every first visit. */}
            {(file || sightings.length > 0 || searchResult) && (
              <button
                type="button"
                onClick={clearSearch}
                title="Remove this photo and its results from this browser"
                className="inline-flex items-center gap-2 rounded-xl border border-line-strong bg-surface px-3.5 py-2 text-body font-medium text-fg-secondary shadow-sm transition hover:border-danger-line hover:bg-danger-soft hover:text-danger-ink"
              >
                <RotateCcw size={16} />
                Clear search
              </button>
            )}
            <button
              type="button"
              onClick={loadDemo}
              className="inline-flex items-center gap-2 rounded-xl border border-line-strong bg-surface px-3.5 py-2 text-body font-medium text-fg-secondary shadow-sm transition hover:border-brand-line hover:bg-brand-soft hover:text-brand-ink"
            >
              <PlayCircle size={16} style={{ color: ORANGE }} />
              Load demo investigation
            </button>
          </div>
        )}
      </header>

      <Stepper states={stepStates({ phase, liveMode })} />
      </>
      )}

      {/* Above the split, because both halves of it have something to say and
          neither owns the whole of it.
          The link notice: "upload the photo and search" belongs with the form,
          but "that day is not in this search" and "stays are grouped afresh"
          both name the day rows, which are on the other page. Kept inside the
          form card, two of its three sentences would appear only where the
          thing they are about is not.
          The error: a search fails on the form, and a clip fails to render two
          pages later (stitch enqueue, and the job poll). An error drawn in the
          form card would be invisible for exactly the slow operation most
          likely to fail. */}
      {linkNotice && (
        <div className="mb-6 flex items-start gap-2 rounded-lg border border-info-line bg-info-soft px-3 py-2 text-body text-info-ink">
          <CalendarRange size={16} className="mt-0.5 flex-none" />
          <span>{linkNotice}</span>
        </div>
      )}

      {error && (
        <div className="mb-6 flex items-center gap-2 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-body text-danger-ink">
          <AlertTriangle size={16} />
          {error}
        </div>
      )}

      {/* Step 1 — upload + filters ----------------------------------- */}
      {/* The form page. Rendered INSTEAD of the answer, never above it: the two
          together were the defect — a tall card with the answer somewhere
          below it. */}
      {!onResultsPage && (
      <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          {/* upload card */}
          <div
            className={`group relative flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-8 text-center transition-all md:col-span-2 ${
              dragging
                ? 'border-brand bg-brand-soft'
                : demoMode || previewUrl
                ? 'border-brand-line bg-brand-soft/30'
                : 'border-brand-line bg-surface-sunken/50 hover:border-brand hover:bg-brand-soft/30'
            }`}
            onDragEnter={(e) => { e.preventDefault(); setDragging(true); }}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
            onDrop={onDrop}
            onClick={() => fileInputRef.current?.click()}
          >
            <input ref={fileInputRef} type="file" accept="image/*,.heic,.heif" className="hidden" onChange={onPickFile} />

            {demoMode ? (
              <img src={DEMO_FACE} alt="demo subject" className="mb-4 h-24 w-24 rounded-2xl bg-brand-soft object-cover ring-1 ring-brand-line" />
            ) : previewUrl ? (
              <img src={previewUrl} alt="query face" className="mb-4 h-24 w-24 rounded-2xl bg-surface-muted object-cover shadow-sm ring-1 ring-line" />
            ) : (
              <div
                className={`mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-linear-to-br from-brand to-brand-active text-white shadow-lg shadow-brand/25 transition-transform ${
                  dragging ? 'scale-105' : 'group-hover:scale-105'
                }`}
              >
                {/* Lucide strokes with currentColor — `text-white` on the
                    container is what makes the arrow read against the fill. */}
                <Upload size={26} strokeWidth={2.25} />
              </div>
            )}

            <div className="mb-1 text-base font-semibold text-fg">
              {demoMode ? DEMO_SUBJECT_NAME : file ? file.name : 'Drag & drop a face photo here'}
            </div>
            <div className="mb-4 text-sm text-fg-muted">
              {demoMode
                ? 'Synthetic data for presentation'
                : file
                ? `${(file.size / 1024).toFixed(0)} KB · ready to search`
                : 'or click to browse from your device'}
            </div>

            {!file && !demoMode && (
              <>
                <div className="inline-flex items-center gap-1.5 rounded-full bg-surface-muted px-3 py-1.5 text-small font-medium text-fg-secondary">
                  <Upload size={12} /> Choose photo
                </div>
                <p className="mt-3 text-caption text-fg-subtle">
                  JPEG, PNG or WEBP (Max {MAX_UPLOAD_MB}MB)
                </p>
              </>
            )}
          </div>

          {/* filters card */}
          <div className="rounded-xl border border-line bg-surface-sunken/60 p-4">
            {liveMode ? (
              <>
                <label className="mb-1.5 flex items-center justify-between text-caption font-semibold uppercase tracking-wide text-fg-subtle">
                  Live window
                  <span className="inline-flex items-center gap-1 normal-case text-danger">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-danger" /> rolling
                  </span>
                </label>
                <select
                  value={liveWindowMin}
                  onChange={(e) => setLiveWindowMin(Number(e.target.value))}
                  className="w-full rounded-lg border border-danger-line bg-surface px-3 py-2 text-body font-medium text-fg-secondary shadow-sm outline-none focus:border-danger focus:ring-2 focus:ring-danger-line"
                >
                  {/* Built from the list the restore rule checks against, so
                      a window length can never be offered here and then
                      dropped on the way back — which would reopen the page on
                      a window the operator did not choose. */}
                  {LIVE_WINDOW_OPTIONS.map((o) => (
                    <option key={o.minutes} value={o.minutes}>{o.label}</option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <label className="mb-1.5 block text-caption font-semibold uppercase tracking-wide text-fg-subtle">Look back</label>
                <select
                  value={windowDays}
                  onChange={(e) => setWindowDays(Number(e.target.value))}
                  className="w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-body font-medium text-fg-secondary shadow-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand-line"
                >
                  {/* Same list the restore rule validates against — see
                      LIVE_WINDOW_OPTIONS above. */}
                  {LOOK_BACK_OPTIONS.map((o) => (
                    <option key={o.days} value={o.days}>{o.label}</option>
                  ))}
                </select>
              </>
            )}

            <div className="mt-3 mb-1.5 flex items-center justify-between">
              <label className="text-caption font-semibold uppercase tracking-wide text-fg-subtle">Match strictness</label>
              <span className="rounded-md bg-brand-soft px-1.5 py-0.5 text-small font-bold text-brand-ink tabular-nums">
                {Math.round(minSimilarity * 100)}%
              </span>
            </div>
            {/* `accentColor` alone only tints the FILLED half; Chrome draws the
                rest of the track in its own near-black, which is the hard edge
                that showed after the thumb. With `appearance-none` the browser
                draws neither, so the fill is painted here as a gradient stop at
                the current value and the thumb is styled explicitly. */}
            <input
              type="range"
              min={MIN_SIMILARITY.min} max={MIN_SIMILARITY.max} step={MIN_SIMILARITY.step}
              value={minSimilarity}
              onChange={(e) => setMinSimilarity(Number(e.target.value))}
              className="h-2 w-full cursor-pointer appearance-none rounded-full
                         [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-brand [&::-webkit-slider-thumb]:bg-surface [&::-webkit-slider-thumb]:shadow-md [&::-webkit-slider-thumb]:transition-transform hover:[&::-webkit-slider-thumb]:scale-110
                         [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-brand [&::-moz-range-thumb]:bg-surface [&::-moz-range-thumb]:shadow-md
                         focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand/25"
              style={{
                background: `linear-gradient(to right, var(--brand) 0%, var(--brand-hover) ${strictnessPct}%, var(--surface-muted) ${strictnessPct}%, var(--surface-muted) 100%)`,
              }}
            />

            {/* Live tracking — when on, the page re-checks every few seconds so
                new stops appear on the timeline as the person is detected live. */}
            <button
              type="button"
              onClick={requestLiveMode}
              disabled={!file}
              title={file ? 'Continuously track this face in real time' : 'Upload a face first'}
              className={`mt-3 flex w-full items-center justify-between rounded-lg border px-3 py-2 text-body transition disabled:cursor-not-allowed disabled:opacity-50 ${
                liveMode ? 'border-danger-line bg-danger-soft' : 'border-line-strong bg-surface hover:border-fg-subtle'
              }`}
            >
              <span className="flex items-center gap-2 font-medium text-fg-secondary">
                {liveMode && (
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-75" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-danger" />
                  </span>
                )}
                <Radio size={14} className={liveMode ? 'text-danger' : 'text-fg-subtle'} />
                Live tracking
              </span>
              <span className={`flex h-5 w-9 items-center rounded-full px-0.5 transition ${liveMode ? 'bg-danger' : 'bg-line-strong'}`}>
                <span className={`h-4 w-4 rounded-full bg-surface shadow transition ${liveMode ? 'translate-x-4' : ''}`} />
              </span>
            </button>

            {/* Cameras turned ON for person tracking. Tick a camera to enable it
                (it starts producing appearances + is included in journey search). */}
            <label className="mb-1.5 mt-3 block text-caption font-semibold uppercase tracking-wide text-fg-subtle">
              Cameras for tracking
            </label>
            <div className="relative">
              <button
                type="button"
                onClick={() => setCamMenuOpen((o) => !o)}
                className="flex w-full items-center justify-between rounded-lg border border-line-strong bg-surface px-3 py-2 text-body text-fg-secondary shadow-sm transition hover:border-fg-subtle"
              >
                <span className="flex items-center gap-1.5">
                  <CameraIcon size={14} className="text-fg-subtle" />
                  <span className="font-medium">{cameras.filter((c) => c.enabled).length}</span>
                  <span className="text-fg-subtle">of {cameras.length} ON</span>
                </span>
                <ChevronDown size={15} className={`text-fg-subtle transition ${camMenuOpen ? 'rotate-180' : ''}`} />
              </button>
              {camMenuOpen && (
                <div className="absolute z-20 mt-1.5 max-h-56 w-full overflow-auto rounded-xl border border-line bg-surface py-1 shadow-lg ring-1 ring-black/5">
                  {cameras.length === 0 && (
                    <div className="px-3 py-1.5 text-small text-fg-subtle">No cameras found</div>
                  )}
                  {cameras.map((c) => (
                    <label
                      key={c.id}
                      className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-body hover:bg-brand-soft/60"
                    >
                      <input
                        type="checkbox"
                        checked={c.enabled}
                        disabled={savingCamId === c.id}
                        onChange={() => toggleCameraTracking(c)}
                        className="h-4 w-4 rounded border-line-strong"
                        style={{ accentColor: ORANGE }}
                      />
                      <span className="flex-1 truncate text-fg-secondary">{c.name}</span>
                      {savingCamId === c.id
                        ? <Loader2 size={12} className="animate-spin text-fg-subtle" />
                        : c.enabled && <span className="rounded bg-brand-soft px-1.5 py-0.5 text-micro font-bold text-brand-ink">ON</span>}
                    </label>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={!file || phase === 'searching'}
              onClick={runSearch}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-body font-semibold text-white shadow-sm transition hover:brightness-95 disabled:cursor-not-allowed disabled:bg-line-strong disabled:shadow-none"
              style={{ background: file && phase !== 'searching' ? ORANGE : undefined }}
            >
              {phase === 'searching' ? <Loader2 size={16} className="animate-spin" /> : <SearchIcon size={16} />}
              {phase === 'searching' ? 'Searching…' : 'Search cameras'}
            </button>
          </div>
        </div>

        {/* The info line lives here, with Step 1, rather than above the
            results it used to sit in. Both things it says are about THIS
            card: an auto-widened search has moved the Look back select the
            operator is looking at, and a restored session is explaining what
            came back and which control finishes the job. The second one has
            no results panel to appear in at all — a kept photo with no stays
            is exactly the case where Step 2 is not on screen — so left where
            it was it would have been written, stored and never shown. */}
        {notice && (
          <div className="mt-4 flex items-center gap-2 rounded-lg border border-info-line bg-info-soft px-3 py-2 text-body text-info-ink">
            <Filter size={16} className="flex-none" /> {notice}
          </div>
        )}

      </section>
      )}

      {/* An answer left behind the form, and the way back to it.
          Two ways to be here: the operator pressed back to change a setting,
          or they opened /person-tracker fresh in a tab that still holds a
          search. Either way the answer exists and nothing else on this page
          says so — and a live watch that is still polling with no sign of it
          on screen is the worse half of that. */}
      {!onResultsPage && resultsOnScreen && (
        <button
          type="button"
          onClick={() => navigate(RESULTS_PATH)}
          className={`mb-6 flex w-full items-center gap-2 rounded-xl border px-3.5 py-2.5 text-body font-semibold transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-4 ${
            liveActive
              ? 'border-danger-line bg-danger-soft text-danger-ink focus-visible:ring-danger/25'
              : 'border-brand-line bg-brand-soft text-brand-ink focus-visible:ring-brand/25'
          }`}
        >
          {liveActive
            ? <span className="h-2 w-2 flex-none animate-pulse rounded-full bg-danger" />
            : <ScanFace size={16} className="flex-none" />}
          {liveActive
            ? 'Live tracking is running — open the watch →'
            : 'Your search is still open — see the results →'}
        </button>
      )}

      {/* What the page says to everyone not watching it. The region stays
          mounted outside the panel below — a live region created at the same
          moment as its content is one assistive technology may never read —
          and each landing adds a freshly keyed child to it. */}
      <p role="status" aria-live="polite" className="sr-only">
        <span key={landingSaid.seq}>{landingSaid.text}</span>
      </p>

      {/* The way off the answer's page, for anyone who does not reach for the
          browser's back arrow — and for a page opened directly, where there is
          no entry behind it to go back to. It keeps the photo and the filters:
          the next search is usually the same face at a different strictness,
          and a control that cleared the form would make them upload again. */}
      {onResultsPage && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-5 gap-y-2">
            <button
              type="button"
              onClick={backToSearch}
              className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3.5 py-2 text-body font-semibold text-fg-secondary transition hover:border-brand-line hover:bg-brand-soft hover:text-brand-ink focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand/25"
            >
              <ArrowLeft size={14} /> Back to search
            </button>
            {/* The rail, on the page where the last two steps actually happen.
                It rides in this row rather than getting one of its own, so it
                costs no height: the row is already here for Back to search and
                was going to be drawn whatever this did. That matters because
                height is the whole reason the full rail is not on this page —
                see the note above the form's header. Bounded width, or the
                connectors' flex-1 would stretch it across the screen and make
                a thin progress rail the widest thing on the results page. */}
            <div className="min-w-[11rem] max-w-[20rem] flex-1">
              <Stepper states={stepStates({ phase, liveMode })} compact />
            </div>
          </div>
          {/* The Live toggle lives on the form, so without this a watch could
              only be stopped by leaving the page it is shown on. */}
          {liveActive && !demoMode && (
            <button
              type="button"
              onClick={requestLiveMode}
              className="inline-flex items-center gap-1.5 rounded-full border border-danger-line bg-danger-soft px-3.5 py-2 text-body font-semibold text-danger-ink transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-danger/25"
            >
              <span className="h-2 w-2 animate-pulse rounded-full bg-danger" /> Stop live tracking
            </button>
          )}
        </div>
      )}

      {/* Step 2 — sightings ------------------------------------------ */}
      {/* No card around this. Every panel inside it already draws its own, so
          the outer border only added a box around a box around a box: four
          nested frames of the same colour by the time a stay row was reached.
          The page itself is the frame now. */}
      {onResultsPage && (
        <section className="mb-6">
          {/* The ONE heading for the result. There used to be a second one —
              PresenceSummary's "Where this person was", a few pixels below
              this — and two titles for one thing read as two sections, with
              the operator looking for the boundary between them. That panel's
              header is the card that went; see the note at the top of
              PresenceSummary.jsx for why this h1 is the survivor and where the
              counts it carried went. */}
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              {/* h1, not h2: Step 2 renders only on the results page, so this
                  is that page's title now that the form's header is gone. */}
              <h1 className="flex items-center gap-2 text-section font-semibold tracking-tight text-fg">
                <ScanFace size={18} style={{ color: ORANGE }} /> Sightings
              </h1>
              {/* The counts and the face quality on one line, because each is
                  one short fact and a line each is a line of height for
                  nothing. Raw matches are deliberately not here: the records
                  button below carries that number, and the same figure twice
                  within one screen reads as two figures that happen to agree.
                  Face quality is a property of the photo that was uploaded,
                  not of the result, so nothing else on the page carries it —
                  which is why it survived that cut. */}
              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                {showsDayView(view) && (
                  <PresenceLine summary={presence.summary} demoMode={demoMode} />
                )}
                {searchResult?.query_face_quality != null && (
                  <Chip>face quality {(searchResult.query_face_quality * 100).toFixed(0)}%</Chip>
                )}
              </div>
              {showsDayView(view) && <AppearanceNote />}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {/* The way the figures go, and the only way they come back. It
                  sits in this row rather than on the strip it hides, so it
                  does not leave with it: a control inside a collapsed block
                  either vanishes with the block or leaves an empty frame
                  behind to hold it. The arrow points the way the strip will
                  move — right and out on the way down, back to the left to
                  fetch it — and the eye says which state the figures are in
                  without the operator having to look at them to find out. */}
              {showsDayView(view) && (
                <button
                  type="button"
                  onClick={() => setFiguresOpen((on) => !on)}
                  aria-expanded={figuresOpen}
                  aria-controls={FIGURES_ID}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-2 text-small font-semibold text-fg-muted transition hover:border-brand-line hover:bg-brand-soft hover:text-brand-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                >
                  {figuresOpen ? <EyeOff size={14} /> : <Eye size={14} />}
                  {figuresOpen ? 'Hide figures' : 'Show figures'}
                  <ChevronRight
                    size={14}
                    aria-hidden
                    className={`transition-transform duration-200 ${figuresOpen ? '' : 'rotate-180'}`}
                  />
                </button>
              )}
              <button
                type="button"
                disabled={!sightings.length || phase === 'stitching'}
                onClick={runStitch}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-body font-semibold text-white shadow-sm transition hover:brightness-95 disabled:cursor-not-allowed disabled:bg-line-strong disabled:shadow-none"
                style={{ background: sightings.length && phase !== 'stitching' ? ORANGE : undefined }}
              >
                {phase === 'stitching' ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                {phase === 'stitching' ? 'Rendering…' : 'Generate stitched video'}
              </button>
            </div>
          </div>

          {liveActive && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-body text-danger-ink">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-danger" />
              </span>
              <span className="font-semibold">LIVE</span>
              {liveStatus ? (
                <span>
                  — <span className={`font-semibold ${liveStatus.onNow ? 'text-danger-ink' : ''}`}>{liveStatus.label}</span>
                  {' '}at <span className="font-semibold">{liveStatus.cam}</span>
                </span>
              ) : (
                <span className="text-danger-ink/80">
                  {replaying ? 'Replaying a journey — new stops appear as the person moves.' : 'Watching for this person across your cameras…'}
                </span>
              )}
              {liveMode && liveLastUpdate && (
                <span className="ml-auto text-small tabular-nums text-danger">refreshed {liveLastUpdate.toLocaleTimeString()}</span>
              )}
              {/* The way back to the day view. Only with stops to review and a
                  photo to search with: a demo replay has neither, and an empty
                  watch has nothing to show. Not offered as "stop tracking",
                  because stopping is what the operator wants least — they want
                  what they just watched, laid out. */}
              {liveMode && !demoMode && file && sightings.length > 0 && (
                <button
                  type="button"
                  onClick={reviewSessionAsDay}
                  disabled={phase === 'searching'}
                  className={`${liveLastUpdate ? '' : 'ml-auto'} inline-flex items-center gap-1.5 rounded-lg border border-danger-line bg-surface px-2.5 py-1 text-small font-semibold text-danger-ink hover:bg-danger-soft disabled:opacity-60`}
                >
                  <CalendarRange size={14} />
                  {phase === 'searching' ? 'Laying out the day…' : 'Review as a day'}
                </button>
              )}
            </div>
          )}

          {/* Live only. The circles show a route filling in as stops arrive,
              which is all a rolling window can usefully say — and they are not
              shown beside the day view, whose "Total time seen" (the
              appearances added up) answers a different question from the circles' recap
              ("N across the journey", first stop to last) and so reads as a
              contradiction next to it. */}
          {showsCircles(view) && (
            <JourneySummary
              sightings={sightings}
              demoMode={demoMode}
              live={liveActive}
              liveWindowMs={liveMode ? liveWindowMin * 60 * 1000 : null}
              liveNowMs={liveMode ? liveLastUpdate?.getTime() ?? null : null}
            />
          )}

          {/* A search can be cut short two ways: a hard limit stopped it, or the
              day held more stays than one response carries. Either way the
              stays below are part of the window, not all of it. Said here,
              beside them, rather than only inside the raw-records panel: an
              operator who never opens that panel would read a part of the day
              as all of it. */}
          {(searchCapped || blocksTruncated) && (
            <div className="mb-3 flex items-start gap-2 rounded-lg border border-warning-line bg-warning-soft px-3 py-2 text-body text-warning-ink">
              <AlertTriangle size={16} className="mt-0.5 flex-none" />
              <span>
                {/* "of N appearances" would be the wrong unit now. total_blocks counts
                    what the SERVICE returned, one per camera, and the rows
                    below are merged — a visit two cameras saw is two there and
                    one here. Counting them in camera sightings is a thing the
                    service and the page still agree about. */}
                {blocksTruncated
                  ? `Showing the first ${searchResult.blocks.length.toLocaleString()} of ` +
                    `${searchResult.total_blocks.toLocaleString()} camera sightings.`
                  : `Showing the ${SEARCH_RESULT_CAP.toLocaleString()} best matches.`}
                {' '}Narrow the time window or cameras for a complete day.
              </span>
            </div>
          )}

          {/* Live, nothing seen yet. A live session legitimately has no stops
              for a while — the person is simply not in front of a camera — so
              this says what is happening instead of leaving a blank panel that
              reads as a broken page. */}
          {view === LIVE_WAITING && (
            <div className="flex items-center gap-3 rounded-lg border border-line bg-surface-sunken px-3 py-4 text-body text-fg-secondary">
              <Loader2 size={18} className="animate-spin text-brand" />
              <span>
                <span className="font-medium text-fg">Watching for this person.</span>{' '}
                {replaying
                  ? 'Replaying a journey — stops appear as the person moves.'
                  : `Nothing in the last ${liveWindowMin} minute${liveWindowMin === 1 ? '' : 's'}. `
                    + 'Stops appear here as soon as a camera sees them.'}
              </span>
            </div>
          )}

          {view === 'no-matches' && (
            <div className="rounded-lg border border-warning-line bg-warning-soft text-warning-ink px-3 py-3 text-body">
              <div className="flex items-center gap-2">
                <Filter size={16} />
                No matches above {Math.round(minSimilarity * 100)}% even in the last 30 days.
                Try lowering the strictness, or this person may not have been recorded.
              </div>
              <button
                type="button"
                onClick={loadDemo}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-warning-line bg-surface px-3 py-1.5 text-small font-medium text-warning-ink hover:bg-warning-soft"
              >
                <PlayCircle size={14} /> Or load a demo investigation instead
              </button>
            </div>
          )}

          {/* Finished searches only — never beside the circles above. */}
          {showsDayView(view) && (
            <>
              {/* 1 — the whole search in four numbers, under the one heading
                  above and hidden by the control beside it */}
              <PresenceSummary
                summary={presence.summary}
                edge={windowEdgeNotice}
                open={figuresOpen}
              />
              {/* 1b — and how much of the estate those numbers are out of.
                  Under the figures because it qualifies them, not beside the
                  days, which it is not about. */}
              <CoverageNotice notice={coverage} />
              {/* 2 and 3 — a day at a time: one bar carrying every camera, then
                  the stays in the order they happened */}
              <DayTimeline
                days={presence.days}
                // One scale for every collapsed day, so a short day looks
                // short instead of filling its row like the longest one.
                resultAxis={presence.resultAxis}
                openDay={shown.day}
                onToggleDay={showDay}
                onPlayDay={playDayClip}
                stitching={phase === 'stitching'}
              />
              {/* the raw matches, closed by default and paged */}
              <RawRecords
                records={presence.records}
                capped={searchCapped}
                trimmed={Boolean(searchResult?.candidates_trimmed)}
                totalMatched={searchResult?.total_matched ?? 0}
              />
            </>
          )}
        </section>
      )}

      {/* Switching modes replaces the result, so say so before it goes. Only
          raised when there is something to lose — see needsDiscardConfirm. */}
      <ConfirmDialog
        open={confirmLiveSwitch !== null}
        onOpenChange={(open) => { if (!open) setConfirmLiveSwitch(null); }}
        title={confirmLiveSwitch ? 'Start live tracking?' : 'Stop live tracking?'}
        description={
          confirmLiveSwitch
            ? <>Live tracking starts a fresh watch, so these {sightings.length} appearance{sightings.length === 1 ? '' : 's'} will be cleared from the screen. The recordings they came from are not affected.</>
            : <>These {sightings.length} appearance{sightings.length === 1 ? '' : 's'} were found by the live session and will be cleared. To keep them, cancel and use <b>Review as a day</b> instead — it lays out the same watch as appearances, with the breaks and the frames behind each one.</>
        }
        confirmLabel={confirmLiveSwitch ? 'Start live tracking' : 'Stop live tracking'}
        tone="danger"
        onConfirm={() => {
          const next = confirmLiveSwitch;
          setConfirmLiveSwitch(null);
          applyLiveMode(next);
        }}
      />

      {/* 3 and 4 — one day, and one stay inside it, in one panel */}
      <DayPanel
        day={openDayData}
        block={openBlock}
        onClose={closePanel}
        onBackToDay={closeStay}
        onOpenStay={openStay}
        resolveCover={resolveCover}
        resolveFrame={resolveFrame}
        onPlayDay={playDayClip}
        onPlayClip={playBlockClip}
        stitching={phase === 'stitching'}
      />

      {/* Step 3 — render progress ----------------------------------- */}
      {onResultsPage && phase === 'stitching' && job && (
        <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
          <div className="flex items-center gap-3">
            <Loader2 size={20} className="animate-spin" style={{ color: ORANGE }} />
            <div className="flex-1">
              <div className="text-body font-medium">{job.message || 'Working…'}</div>
              <div className="mt-1 h-2 rounded-full bg-surface-muted overflow-hidden">
                <div
                  className="h-full transition-all"
                  style={{
                    width: `${Math.round((job.progress || 0) * 100)}%`,
                    background: ORANGE,
                  }}
                />
              </div>
            </div>
            <span className="text-body tabular-nums">
              {Math.round((job.progress || 0) * 100)}%
            </span>
          </div>
        </section>
      )}

      {/* Step 4 — final outputs ------------------------------------- */}
      {onResultsPage && phase === 'ready' && job && (
        <>
          <section className="mb-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="flex items-center gap-2 text-section font-semibold tracking-tight text-fg">
                <VideoIcon size={18} style={{ color: ORANGE }} />
                Stitched investigation video
              </h2>
              <div className="flex items-center gap-2">
                <a
                  href={videoUrl}
                  download={`person-tracker-${job.job_id}.mp4`}
                  className="inline-flex items-center gap-2 rounded-lg border border-line-strong px-3 py-1.5 text-body hover:bg-surface-sunken"
                >
                  <Download size={14} /> MP4
                </a>
                {demoMode ? (
                  <button
                    type="button"
                    onClick={() => openDemoReport(sightings, searchResult || DEMO_SEARCH_RESULT, locationLabel)}
                    className="inline-flex items-center gap-2 rounded-lg border border-line-strong px-3 py-1.5 text-body hover:bg-surface-sunken"
                  >
                    <FileText size={14} /> PDF report
                  </button>
                ) : (
                  <a
                    href={reportUrl}
                    target="_blank" rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg border border-line-strong px-3 py-1.5 text-body hover:bg-surface-sunken"
                  >
                    <FileText size={14} /> PDF report
                  </a>
                )}
              </div>
            </div>
            <video
              src={videoUrl}
              controls
              playsInline
              className="w-full rounded-xl bg-black"
            />
          </section>

          {mapData && (mapData.path?.length > 0 || mapData.stops?.length > 0) && (
            <section className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
              <h2 className="mb-3 flex items-center gap-2 text-section font-semibold tracking-tight text-fg">
                <MapPin size={18} style={{ color: ORANGE }} />
                Path across cameras
              </h2>
              <PathMap data={mapData} />
              {/* Cameras without configured coordinates show up here */}
              <UncoordinatedList stops={mapData.stops || []} />
            </section>
          )}
        </>
      )}

    </div>
  );
}

// ── helpers ──────────────────────────────────────────────────────────

// ── Movement summary ───────────────────────────────────────────────────
// A plain-language recap of the person's path: who, first/last sighting,
// how many cameras, total elapsed time, and the route as arrowed chips.
// Renders for both real searches and the loaded demo (synthetic) data.
// `liveWindowMs` / `liveNowMs` are set during live tracking: a stop whose
// newest record is older than the window (as of the last poll) is labelled
// "last seen X ago" instead of looking live.
function JourneySummary({ sightings, demoMode, live = false, liveWindowMs = null, liveNowMs = null }) {
  const [lightbox, setLightbox] = useState(null); // full-size snapshot viewer
  const summary = useMemo(() => {
    if (!sightings?.length) return null;
    const ordered = [...sightings].sort(
      (a, b) => new Date(a.started_at) - new Date(b.started_at),
    );
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    const cams = new Set(ordered.map((s) => s.camera_id)).size;
    const spanSec = Math.max(
      0,
      (new Date(last.ended_at || last.started_at) - new Date(first.started_at)) / 1000,
    );
    // Journey stops = consecutive same-camera sightings merged into one visit,
    // each with its time span, sighting count and best match. This is the clean
    // chronological "where they went" sequence the timeline renders.
    const stops = [];
    for (const s of ordered) {
      // The name the gateway resolved, or the admission that there is none.
      // NOT the camera code and NOT a slice of the uuid: both are database
      // keys, and this label is read out in the recap below and printed in the
      // report, where a key answers nothing and cannot be looked up.
      const label = s.camera_name || 'an unnamed camera';
      const sim = s.best_similarity || 0;
      // Several crops, best first, not one. If the best one will not load the
      // next-best frame of the same visit is still a photograph of the person,
      // and the operator is here to recognise them.
      const snaps = [s.cover, s.best_snapshot_uri, s.first_snapshot_uri, s.last_snapshot_uri]
        .filter(Boolean);
      const prev = stops[stops.length - 1];
      if (prev && prev.label === label) {
        prev.end = s.ended_at || s.started_at;
        prev.count += 1;
        if (sim > prev.bestSim) { prev.bestSim = sim; prev.snapshots = [...snaps, ...prev.snapshots]; }
        else prev.snapshots = [...prev.snapshots, ...snaps];
      } else {
        stops.push({
          // The stay's own id, which the service derives from the stay's
          // opening record and so repeats on every poll. The fallback is for a
          // stay that reached us without one; it is built from the two facts
          // that do not change while the stay grows, never from the index,
          // which shifts the moment an earlier stay arrives.
          id: s.sighting_id || `${label}@${s.started_at}`,
          label,
          start: s.started_at,
          end: s.ended_at || s.started_at,
          count: 1,
          bestSim: sim,
          snapshots: snaps,
        });
      }
    }
    // Capped: every URL past the first is a request that only happens if the
    // one before it failed, and four is already more attempts than a working
    // camera needs.
    for (const stop of stops) stop.snapshots = [...new Set(stop.snapshots)].slice(0, 4);
    return { first, last, cams, spanSec, stops };
  }, [sightings]);

  if (!summary) return null;
  const { first, last, cams, spanSec, stops } = summary;
  const subject = demoMode ? DEMO_SUBJECT_NAME : 'This person';
  const firstCam = first.camera_name || 'an unnamed camera';
  const single = sightings.length === 1;

  // Plain-language "what happened" recap — explains the route in words, capped
  // so a long back-and-forth journey doesn't turn into a wall of text.
  const story = [];
  if (stops.length > 1) {
    const f = stops[0];
    const l = stops[stops.length - 1];
    story.push(`${subject} was first seen at ${f.label} at ${shortTime(f.start)}.`);
    if (stops.length <= 6) {
      for (let i = 1; i < stops.length - 1; i += 1) {
        const c = stops[i];
        const dur = Math.max(0, (new Date(c.end) - new Date(c.start)) / 1000);
        story.push(`Then ${c.label} at ${shortTime(c.start)}${dur > 5 ? `, stayed ${secondsToHuman(dur)}` : ''}.`);
      }
    } else {
      story.push(`Then moved through ${stops.length - 2} more camera stops.`);
    }
    story.push(`Last seen at ${l.label} at ${shortTime(l.start)} — ${secondsToHuman(spanSec)} across the journey.`);
  }

  return (
    <div className="mb-5 overflow-hidden rounded-xl border border-line bg-surface">
      {/* header — one-line plain-language recap */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-surface-sunken/70 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-soft text-brand-ink">
            <MapPin size={16} />
          </span>
          <div>
            <h3 className="text-body font-semibold tracking-tight text-fg">Movement timeline</h3>
            <p className="text-small text-fg-muted">
              {single
                ? `${subject} was seen once at ${firstCam}.`
                : `${subject} moved across ${cams} camera${cams === 1 ? '' : 's'} — ${shortTime(first.started_at)} → ${shortTime(last.started_at)} · ${secondsToHuman(spanSec)}`}
            </p>
          </div>
        </div>
        {demoMode && (
          <span className="rounded-full bg-brand-soft px-2 py-0.5 text-micro font-bold uppercase tracking-wide text-brand-ink">
            Demo
          </span>
        )}
      </div>

      {/* horizontal chronological timeline — scrolls when the route is long */}
      <div className="overflow-x-auto px-4 py-5">
        <ol className="flex min-w-max items-start">
          {stops.map((v, i) => {
            const visitSec = Math.max(0, (new Date(v.end) - new Date(v.start)) / 1000);
            const isFirst = i === 0;
            const isLast = i === stops.length - 1;
            const staleSec = liveWindowMs && liveNowMs ? staleAgeSec(v.end, liveNowMs, liveWindowMs) : null;
            // Demo crops are inline data URIs; real ones go through the
            // backend's snapshot proxy.
            const covers = demoMode
              ? v.snapshots
              : v.snapshots.map((u) => personTrackerService.snapshotUrl(u)).filter(Boolean);
            return (
              // Keyed by the stay, not by its position. On a positional key a
              // stay arriving mid-list shifts every key after it, so React
              // reuses each circle for the NEXT stop's data: the photo, the
              // zoom and the ping all move one place down the timeline.
              <Fragment key={v.id}>
                <li className="flex w-32 shrink-0 flex-col items-center text-center">
                  <span className="text-caption font-medium tabular-nums text-fg-subtle">{shortTime(v.start)}</span>
                  {/* matched face photo for this stop (number as a badge) */}
                  <div className="relative my-1.5">
                    <StopPhoto
                      sources={covers}
                      alt={v.label}
                      onZoom={setLightbox}
                      className="h-12 w-12 cursor-zoom-in rounded-full object-cover shadow-sm ring-2 ring-brand-line hover:ring-brand"
                      fallbackClassName={`flex h-12 w-12 items-center justify-center rounded-full text-white shadow-sm ring-2 ${
                        isLast && live ? 'ring-danger' : 'ring-brand-line'
                      }`}
                      fallbackStyle={{ background: ORANGE }}
                    />
                    {isLast && live && (
                      <span className="absolute inset-0 animate-ping rounded-full ring-2 ring-danger" />
                    )}
                    <span className="absolute -left-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-fg text-micro font-bold text-fg-inverse ring-2 ring-surface">
                      {i + 1}
                    </span>
                  </div>
                  <span className="text-body font-semibold leading-tight text-fg">{v.label}</span>
                  <span className="mt-0.5 text-caption text-fg-muted">
                    {v.count > 1 ? `${v.count} hits · ` : ''}{secondsToHuman(visitSec)}
                  </span>
                  <span className="mt-1 inline-flex items-center rounded-full bg-surface-muted px-1.5 py-0.5 text-micro font-bold text-fg-secondary tabular-nums">
                    {Math.round(v.bestSim * 100)}% match
                  </span>
                  {(isFirst || isLast) && (
                    <span className={`mt-1 inline-flex items-center gap-1 text-micro font-semibold uppercase tracking-wide ${
                      isLast && live ? 'text-danger' : 'text-brand'
                    }`}>
                      {isLast && live && <span className="h-1.5 w-1.5 rounded-full bg-danger" />}
                      {isFirst ? 'Start' : isLast && live ? (staleSec != null ? 'Latest' : 'Live') : 'Last seen'}
                    </span>
                  )}
                  {staleSec != null && (
                    <span className="mt-0.5 text-caption text-fg-muted">last seen {formatAgo(staleSec)} ago</span>
                  )}
                </li>
                {!isLast && (
                  <li className="flex shrink-0 items-center pt-[42px] text-fg-disabled" aria-hidden>
                    <span className="h-0.5 w-6 rounded-full bg-line sm:w-10" />
                    <ChevronRight size={16} className="-ml-1" />
                  </li>
                )}
              </Fragment>
            );
          })}
        </ol>
      </div>

      {/* plain-language "what happened" recap */}
      {story.length > 0 && (
        <div className="border-t border-line-subtle px-4 py-3">
          <p className="mb-2 flex items-center gap-1.5 text-caption font-semibold uppercase tracking-wide text-fg-subtle">
            <BookOpen size={12} style={{ color: ORANGE }} /> What happened
          </p>
          <ol className="space-y-1.5 text-small leading-relaxed text-fg-secondary">
            {story.map((line, i) => (
              <li key={i} className="flex gap-2">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-brand" />
                <span>{line}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {lightbox && <SnapshotLightbox src={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}

function Chip({ children }) {
  return (
    <span className="inline-flex items-center rounded-full border border-line bg-surface-sunken px-2.5 py-0.5 text-small font-medium text-fg-secondary">
      {children}
    </span>
  );
}

// Full-screen snapshot viewer: click any sighting/stop photo to open the
// COMPLETE image (object-contain, not the cropped tile), click the image to
// toggle 2× zoom, click backdrop / press Esc to close.
function SnapshotLightbox({ src, onClose }) {
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  if (!src) return null;
  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/90 p-4"
      onClick={onClose}
      role="dialog"
      aria-label="Snapshot viewer"
    >
      <div className={`${zoom ? 'overflow-auto' : ''} max-h-[calc(var(--app-vh)*0.94)] max-w-[calc(var(--app-vw)*0.96)]`} onClick={(e) => e.stopPropagation()}>
        <img
          src={src}
          alt="Snapshot full view"
          onClick={() => setZoom((z) => !z)}
          className={
            zoom
              ? 'cursor-zoom-out scale-[1.75] origin-top-left transition-transform'
              : 'cursor-zoom-in max-h-[calc(var(--app-vh)*0.92)] max-w-[calc(var(--app-vw)*0.94)] object-contain rounded-lg shadow-2xl transition-transform'
          }
        />
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-xl font-bold text-white hover:bg-white/30"
      >
        ×
      </button>
      <span className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-white/10 px-3 py-1 text-caption text-white/80">
        click image to zoom · Esc to close
      </span>
    </div>
  );
}

function PathMap({ data }) {
  const pinned = (data.stops || []).filter((s) => s.lat != null && s.lng != null);
  if (!pinned.length) {
    return (
      <div className="rounded-lg border border-warning-line bg-warning-soft text-warning-ink px-3 py-2 text-body">
        Cameras don't have coordinates configured. Add lat/lng under <code>/camera-setup</code> → Mapping to see the path on a map.
      </div>
    );
  }
  const center = [pinned[0].lat, pinned[0].lng];
  return (
    <div className="h-[420px] rounded-xl overflow-hidden border border-line">
      <MapContainer center={center} zoom={17} scrollWheelZoom className="h-full">
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {data.path?.length > 1 && (
          <Polyline positions={data.path} pathOptions={{ color: ORANGE, weight: 4, opacity: 0.85 }} />
        )}
        {pinned.map((s, i) => {
          const thumbs = [s.cover, personTrackerService.snapshotUrl(s.snapshot_uri)].filter(Boolean);
          return (
            <Marker key={s.sighting_id || i} position={[s.lat, s.lng]}>
              <Popup>
                <div className="text-small">
                  <StopPhoto
                    sources={thumbs}
                    alt=""
                    className="mb-1.5 h-16 w-24 rounded object-cover"
                    fallbackClassName="mb-1.5 flex h-16 w-24 items-center justify-center rounded bg-surface-sunken text-fg-muted"
                    iconSize={16}
                  />
                  <div className="font-medium">{s.name || s.camera_name || 'Unnamed camera'}</div>
                  <div className="text-fg-muted">{formatTime(s.time)}</div>
                </div>
              </Popup>
            </Marker>
          );
        })}
      </MapContainer>
    </div>
  );
}

function UncoordinatedList({ stops }) {
  const missing = stops.filter((s) => s.lat == null || s.lng == null);
  if (!missing.length) return null;
  return (
    <div className="mt-3 text-small text-fg-muted">
      <span className="font-medium text-fg-secondary">No map pin for:</span>{' '}
      {missing.map((s) => s.name || s.camera_name || 'Unnamed camera').join(', ')}
    </div>
  );
}
