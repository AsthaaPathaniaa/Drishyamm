/**
 * Head Count — live occupancy wall.
 *
 * It answers exactly two questions, and deliberately not a third:
 *   1. What is EACH camera counting right now, on its own picture -- and for
 *      a camera counting is switched on for but that is NOT being counted,
 *      why not? Both are tiles; see wallRows in counting-status.js.
 *   2. Which cameras should be counted at all, and at what detail?
 *
 * Question 1 is the wall, and the wall IS the page — it starts at the top of
 * the content area and is on screen the moment the page opens. It used to
 * start about 500px down, under six KPI cards, a per-camera occupancy grid, a
 * session sparkline and a diagnostics row. A page whose subject is a live
 * picture cannot open on a summary of the picture.
 *
 * The question it does NOT answer is the site-wide one — how many people are
 * in the building, how many spaces are over their limit. That belongs to
 * Footfall & Occupancy, whose metric tiles are computed from the same
 * readings, and answering it here as well is what made the cards redundant.
 * Shrinking them to header pills would only have made the duplicate smaller,
 * so there is no summary on this page in any form. Per camera is the whole
 * remit.
 *
 * Question 2 is one dialog (CameraPicker), opened from the header. It is
 * configuration — done occasionally, then left alone — so it does not get
 * page real estate.
 *
 * Engine diagnostics (device, uptime, reachable) are present but deliberately
 * quiet — one pill, detail on hover. An operator needs them only when
 * something looks wrong.
 *
 * The frame is the shared one (OperationsPage / PageHeader / PageContent), so
 * the content edge, the title, the action buttons and the viewport height all
 * match every other Operations page. This file used to hand-roll all four,
 * with a `p-5 sm:p-7 max-w-[1500px] mx-auto` wrapper whose centred cap had
 * been deleted from every other page — see the frame file's docblock.
 *
 * Data comes from the head-count service:
 *   GET {HC}/health   → { device, uptime_seconds, streams_online, streams_total }
 *   GET {HC}/streams  → [{ id, name, counts:{heads}, zone_counts, fps, status, … }]
 *   GET {HC}/video/id → MJPEG with detection boxes burned in
 * plus the VMS camera registry (GET /ai/cameras), which is the SECOND source
 * of tiles and not merely their settings: the wall is every stream the
 * detector serves plus every camera the registry says counting is switched on
 * for. Built from the streams alone, the page showed nothing whatever when the
 * detector was unreachable -- the one moment the question matters most.
 *
 * Zones are READ here, never drawn. Zone Setup is the one place a zone's shape
 * and capacity are set; both pages used to write the same camera field, so
 * whichever saved last silently replaced the other's zone. This page keeps only
 * what belongs to the camera itself: whether it counts, and its detail level.
 * On prod nginx proxies /headcount/*; in local dev the service is on :8020.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Users, Cpu, Clock, Video, Settings, Search, AlertTriangle,
  Crop, RefreshCw, Check, X, Download, TriangleAlert, Power,
} from 'lucide-react';
import { aiService } from '@/core/services/ai';
import {
  OperationsPage, PageAction, PageContent, PageHeader,
} from '@/core/layout/OperationsPage';
import { Button } from '@/core/ui/button';
import { CameraEmptyState } from '@/core/components/CameraEmptyState';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/core/ui/tooltip';
import { pointsToSvg } from './zone-geometry';
// What a zone is FOR, as the zone pushed to the camera now carries it. Read
// from the shared constant rather than compared to the string 'guard' here, so
// this page and the editor that wrote the field cannot drift apart on the word.
import { GUARD } from '@/modules/occupancy/zone-setup/zone-kind';
import { ConfirmDialog } from '@/core/ui/confirm-dialog';
import {
  needsAiConsent, isConsentRefusal, errorText,
} from '@/core/services/aiConsent';
import {
  notCounting, notCountingReason, notCountingSummary, fixable, faults, paused,
  zonesPending, ZONE_PENDING_LABEL,
  consentCopy, saveFailureSummary,
  detectorCapacity, atCapacity, capacityCopy, capacityHolders,
  wallRows,
} from './counting-status';

const PAGE_DESCRIPTION =
  'Live people count per camera. Choose which cameras count here; detection areas — the shapes drawn on each camera’s picture — and their capacity are set in Zone Setup. A camera with no detection area counts its whole view. Counts come from the head-count detector; a camera turns amber as it approaches its limit and red once it reaches it.';

/** A `notCountingReason` fragment, as a sentence of its own. */
const reasonLine = (reason) => {
  const line = reason?.line || '';
  return line ? `${line[0].toUpperCase()}${line.slice(1)}` : '';
};

/** Zone Setup, opened on this camera. */
const zoneSetupHref = (monitorId) => `/occupancy/zone-setup?zone=${encodeURIComponent(monitorId)}`;

const HC = import.meta.env.VITE_HEADCOUNT_BASE
  || ((location.hostname === 'localhost' || location.hostname === '127.0.0.1')
      ? 'http://localhost:8020' : '/headcount');

const nfmt = (n) => new Intl.NumberFormat().format(Math.round(Number(n) || 0));
const fmtUptime = (s) => {
  if (s == null) return '—';
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec}s`;
  return `${sec}s`;
};

const FILTERS = [
  { id: 'all',      label: 'All' },
  { id: 'people',   label: 'With people' },
  { id: 'over',     label: 'Over limit' },
  { id: 'area',     label: 'Detection area set' },
  { id: 'problem',  label: 'Needs attention' },
];

export default function HeadCount() {
  const [health, setHealth] = useState(null);
  const [streams, setStreams] = useState([]);
  const [err, setErr] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [camList, setCamList] = useState([]);
  const [savingId, setSavingId] = useState(null);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [fixingAi, setFixingAi] = useState(false);
  // What a save did beyond what was asked. Cleared by the next save, and by
  // the operator, so it never becomes furniture.
  const [notices, setNotices] = useState([]);
  // The cameras waiting on an answer to "switch AI on?" — a LIST, because
  // "Turn all on" can need consent for several and a queue of identical
  // dialogs is not a question, it is an obstacle. null = nothing asked.
  const [askingAi, setAskingAi] = useState(null);
  // Saves that did not land, as [{cam, message}]. A tick that springs back
  // with no message is the fault this whole page exists to fix, so a refusal
  // the operator can act on -- an exhausted licence, a deleted camera -- is
  // never swallowed. Cleared by the next save.
  const [failures, setFailures] = useState([]);
  // The camera waiting on an answer to "the detector is full, tick it anyway?".
  const [askingFull, setAskingFull] = useState(null);

  const poll = useCallback(async () => {
    try {
      const [h, s] = await Promise.all([
        fetch(`${HC}/health`).then((r) => r.json()),
        fetch(`${HC}/streams`).then((r) => r.json()),
      ]);
      setHealth(h);
      setStreams(Array.isArray(s?.streams) ? s.streams : []);
      setErr(false);
    } catch { setErr(true); } finally { setLoaded(true); }
  }, []);

  const loadCams = useCallback(async () => {
    try {
      const r = await aiService.listCameraAiSettings();
      setCamList(Array.isArray(r?.data) ? r.data : []);
    } catch { /* keep last known */ }
  }, []);

  useEffect(() => {
    poll(); loadCams();
    const a = setInterval(poll, 1500);
    const b = setInterval(loadCams, 10000);
    return () => { clearInterval(a); clearInterval(b); };
  }, [poll, loadCams]);

  // Which cameras the detector is actually serving. Declared here, above
  // `detector` and the wall, because both read it: it is the difference
  // between "switched on" and "being counted", which is the whole distinction
  // this page had been unable to draw.
  const runningIds = useMemo(() => new Set(streams.map((x) => x.id)), [streams]);

  // How many cameras this detector will open, how many it has open, and
  // whether it is answering at all. `!err` is the third argument: with the
  // service down, every ticked camera would otherwise be told "the detector
  // has not started it yet" -- which reads as "wait a moment" about a service
  // that is not coming back without someone restarting it.
  const detector = useMemo(
    () => detectorCapacity(health, runningIds.size, !err), [health, runningIds, err],
  );

  // Built from the detector AND the registry -- see wallRows. A camera the
  // operator switched counting on for gets a tile whether or not the detector
  // is serving it: "which cameras is this on for?" is the question the page is
  // opened to answer, and dropping them was how it came to answer nothing at
  // all when the detector was down.
  const enriched = useMemo(
    () => wallRows({ streams, camList, detector }),
    [streams, camList, detector],
  );

  // Kept for the "Over limit" filter chip, which is a way to narrow the wall
  // rather than a site-wide readout.
  const overCount = enriched.filter((s) => s.over).length;

  const exportCsv = useCallback(() => {
    const head = ['camera', 'monitor_id', 'people', 'limit', 'utilization_pct', 'status'];
    const rows = enriched.map((s) => [
      JSON.stringify(s.name || s.id), s.id,
      // Blank, not 0: a camera nothing is counting has no number, and a 0
      // would be read as "nobody was there" by every spreadsheet that opens
      // this file.
      s.counting ? s.heads : '', s.limit || '',
      s.counting && s.limit > 0 ? Math.round((s.heads / s.limit) * 100) : '',
      !s.counting ? JSON.stringify(`not counting: ${s.reason?.line || 'reason not known'}`)
        : s.over ? 'over limit' : s.unhappy ? 'needs attention' : 'normal',
    ].join(','));
    const blob = new Blob([[head.join(','), ...rows].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `headcount-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, [enriched]);

  const visible = useMemo(() => enriched.filter((s) => {
    if (filter === 'people' && s.heads <= 0) return false;
    if (filter === 'over' && !s.over) return false;
    if (filter === 'area' && !s.zones.length) return false;
    if (filter === 'problem' && !s.unhappy) return false;
    return true;
  }), [enriched, filter]);

  /**
   * Tick or untick one camera.
   *
   * `consented` is an answer to the dialog, and is only ever true on the path
   * that comes back from it. Ticking a camera whose AI is off opens the dialog
   * instead of saving: counting cannot start without the master switch, and
   * switching that on is a privacy and a cost decision that belongs to the
   * operator, not to this handler. The backend refuses too (409
   * AI_CONSENT_REQUIRED), so the question cannot be skipped by any caller --
   * the check here just means the operator is asked BEFORE a failed save
   * rather than after one.
   */
  const toggleHeadcount = useCallback(async (cam, next, consented = false, roomChecked = false) => {
    if (next && !consented && needsAiConsent(cam)) { setAskingAi([cam]); return null; }
    // Asked AFTER consent, and only once: AI being off stops the camera
    // counting at all, while the detector being full only delays it. Two
    // dialogs back to back would be a worse answer than either alone, so this
    // one is skipped for a camera that has just come through the AI question
    // -- `consented` means the operator has already said yes to this camera.
    if (next && !roomChecked && !consented && atCapacity(detector)) {
      setAskingFull(cam);
      return null;
    }
    setSavingId(cam.id);
    setFailures([]);
    setCamList((list) => list.map((c) => (c.id === cam.id
      ? { ...c, headcount: { ...(c.headcount || {}), enabled: next } } : c)));
    try {
      const res = await aiService.setHeadcount(cam.id, {
        enabled: next,
        threshold: cam.headcount?.threshold || 0,
        ...(consented ? { enableAi: true } : {}),
      });
      // The tick can do more than it says: on a camera whose AI was off, the
      // backend switches the master on so counting can actually start (see
      // aiLifecycle.service countingOnlyAi). It did it, so it says it -- here,
      // where the tick was, and only on the save that changed it.
      setNotices(Array.isArray(res?.notices) ? res.notices : []);
      // The master switch just changed, so re-read the registry rather than
      // waiting up to 10s for the poll: the "not counting" note and this
      // camera's own card are both derived from it.
      if (res?.notices?.length) loadCams();
      return null;
    } catch (err) {
      setCamList((list) => list.map((c) => (c.id === cam.id
        ? { ...c, headcount: { ...(c.headcount || {}), enabled: !next } } : c)));
      // The server asking rather than failing: anything that reached a save
      // without asking (a stale registry row, another tab, a future caller)
      // still ends up at the same question instead of a silent no-op.
      if (isConsentRefusal(err)) { setAskingAi([cam]); return null; }
      // Anything else is a refusal the operator has to be TOLD about -- an
      // exhausted licence is the common one, and it is not guessable from a
      // tick that springs back. Returned as well as shown, so a bulk caller
      // can collect every failure instead of each one overwriting the last.
      const failure = { cam, message: errorText(err) };
      setFailures([failure]);
      return failure;
    } finally { setSavingId(null); }
  }, [loadCams, detector]);

  // Detail level = how much of the picture the detector examines. Measured on
  // identical footage: 640 -> 1280 found 71% more people, all of them distant.
  // It costs roughly 2x the processing per frame, so it is a per-camera choice —
  // spend it on the rooms that are actually deep.
  const saveDetail = useCallback(async (cam, imgsz) => {
    setCamList((list) => list.map((c) => (c.id === cam.id
      ? { ...c, headcount: { ...(c.headcount || {}), imgsz } } : c)));
    setFailures([]);
    try {
      await aiService.setHeadcount(cam.id, {
        enabled: cam.headcount?.enabled === true,
        threshold: cam.headcount?.threshold || 0,
        imgsz,
      });
    } catch (err) {
      // `/* next poll corrects */` is what this used to be, and it is the same
      // silence as a tick springing back: the new level shows, the save is
      // refused, and ten seconds later the registry poll quietly puts the old
      // one back. An operator sees their choice undo itself for no reason.
      // Correct it now rather than waiting for the poll, and say why.
      setCamList((list) => list.map((c) => (c.id === cam.id
        ? { ...c, headcount: { ...(c.headcount || {}), imgsz: cam.headcount?.imgsz || 640 } } : c)));
      setFailures([{ cam, message: errorText(err) }]);
    }
  }, []);

  /**
   * The camera's counting hours — the one per-camera control that SAVES money
   * rather than spending it.
   *
   * A door nobody walks through between 22:00 and 07:00 was holding a decode
   * and a YOLO worker open all night, and one of the detector's eight stream
   * slots with it. The hours are applied in the backend's camera selector, so
   * a camera outside them drops out of the registry list the detector polls and
   * its worker is stopped within about 15 seconds.
   *
   * `null` CLEARS the hours (count around the clock); a window sets them.
   *
   * `countingNow` IS NOT GUESSED HERE, and that is deliberate. It is the
   * server's answer -- it needs the midnight-wrap maths and the deployment's
   * timezone -- and a page that worked it out for itself would be a second
   * reading of the same schedule, free to disagree with the selector about
   * whether this camera is on duty. So:
   *
   *   clearing  sets it true, which needs no maths at all: a camera with no
   *             window counts always, and leaving the old `false` behind would
   *             leave the paused strip claiming hours that no longer exist.
   *   setting   DELETES it, because absent means "unknown" to
   *             notCountingReason and an unknown is simply not reported. The
   *             pause appears when the next poll brings the real answer, which
   *             is a few seconds of saying nothing rather than a few seconds of
   *             possibly saying something false.
   */
  const saveHours = useCallback(async (cam, countWindow) => {
    const before = cam.headcount?.countWindow || null;
    const patch = (c, w, nowKnown) => {
      const hc = { ...(c.headcount || {}), countWindow: w };
      if (nowKnown === undefined) delete hc.countingNow;
      else hc.countingNow = nowKnown;
      return { ...c, headcount: hc };
    };
    setCamList((list) => list.map((c) => (c.id === cam.id
      ? patch(c, countWindow, countWindow ? undefined : true) : c)));
    setFailures([]);
    try {
      await aiService.setHeadcount(cam.id, {
        enabled: cam.headcount?.enabled === true,
        threshold: cam.headcount?.threshold || 0,
        countWindow,
        // Storing a window and then ignoring it is the odd case and has to be
        // asked for, so a window that has just been set is a window to obey.
        schedule: countWindow ? 'window' : undefined,
      });
    } catch (err) {
      // Put the old hours back AND SAY SO, rather than letting the registry
      // poll silently undo the operator's choice ten seconds later -- the same
      // defect the detail picker had, and the reason this page exists.
      setCamList((list) => list.map((c) => (c.id === cam.id
        ? patch(c, before, undefined) : c)));
      setFailures([{ cam, message: errorText(err) }]);
    }
  }, []);

  const enabledCount = camList.filter((c) => c.headcount?.enabled === true).length;

  // Every camera the operator ticked that the detector is NOT serving.
  //
  // These cameras now have TILES of their own, each carrying its own reason
  // (wallRows), which is what this list used to exist to compensate for: the
  // wall was the detector's streams alone, so a ticked camera the detector
  // was not counting appeared nowhere and the header read "6/20" over four
  // tiles. The strips below are kept for the two things a tile cannot do --
  // group one sentence over several cameras, and carry the bulk "Turn AI on"
  // that fixes all of them at once.
  const stranded = useMemo(
    () => notCounting(camList, runningIds, detector), [camList, runningIds, detector],
  );
  // TWO STRIPS, because two different things are being said. A camera that is
  // broken asks the operator for something; a camera that is off duty by its
  // own schedule is confirming that it obeyed them. An amber warning that
  // appears every night at ten o'clock is how an operator learns to stop
  // reading amber warnings -- the same split the tiles make, where a
  // `normal` reason gets the quiet grey pill instead of the amber one.
  const strandedNote = useMemo(
    () => notCountingSummary(faults(stranded), (c) => c?.name || c?.monitorId),
    [stranded],
  );
  const pausedNote = useMemo(
    () => notCountingSummary(paused(stranded), (c) => c?.name || c?.monitorId),
    [stranded],
  );
  const canFix = useMemo(() => fixable(stranded), [stranded]);
  const failureNote = useMemo(() => saveFailureSummary(failures), [failures]);

  /**
   * Turn the camera's master AI switch on, for the cameras whose only problem
   * is that it is off.
   *
   * Goes through the SAME per-camera lifecycle route the AI Detection tab
   * uses, with every setting the camera already has carried over, so a camera
   * switched on from here is indistinguishable from one switched on there --
   * in particular it does not quietly turn face recognition on or off.
   *
   * Never throws: a failure changes what the next poll says, not what the
   * operator has set. The note is re-derived from the registry, so it corrects
   * itself either way.
   */
  const turnAiOn = useCallback(async (cams) => {
    setFixingAi(true);
    setFailures([]);
    const failed = [];
    // Through the HEAD-COUNT endpoint with consent, not the lifecycle route.
    //
    // These cameras are already ticked for counting; what they are missing is
    // the master switch, and this is the one rule that turns it on for
    // counting only. The lifecycle route was wrong here: buildEnablePayload
    // carries `faceRecognition: ai.faceRecognition !== false`, which is TRUE
    // for a camera that has never been configured -- so this button started
    // face recognition and spent a face licence, while the dialog two inches
    // away promised "faces are not matched". One rule, one promise.
    for (const c of cams || []) {
      try {
        await aiService.setHeadcount(c.id, {
          enabled: true,
          threshold: c.headcount?.threshold || 0,
          enableAi: true,
        });
      } catch (err) {
        failed.push({ cam: c, message: errorText(err) });
      }
    }
    setFailures(failed);
    await loadCams();
    setFixingAi(false);
  }, [loadCams]);

  return (
    <>
      <OperationsPage>
        <PageHeader
          actions={
            <>
              {/* No site-wide totals here, in any form. "People now" and
                  "cameras over limit" are answered on Footfall & Occupancy --
                  the metric tiles above its Head Count & Flow tab are computed
                  from the same readings -- so a second copy on this page was
                  the redundancy the cards were removed for, and shrinking them
                  to pills would only have made the duplicate smaller. This
                  page answers a narrower question: what is EACH camera
                  counting, right now, on its own picture. */}

              {/* Engine diagnostics. They used to sit between the cards and the
                  wall as their own row; they are quieter as one pill whose
                  detail is a hover away, and the page keeps the height. */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-small font-semibold ${
                      err ? 'border-danger-line bg-danger-soft text-danger-ink' : 'border-line bg-surface text-fg-muted'
                    }`}
                    role="status"
                    tabIndex={0}
                  >
                    <span className={`h-2 w-2 shrink-0 rounded-full ${err ? 'bg-danger' : 'animate-pulse bg-success'}`} />
                    <span className="hidden sm:inline">{err ? 'Detector unreachable' : 'Detector'}</span>
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-[18rem] text-caption leading-relaxed" side="bottom" variant="card">
                  {err
                    ? 'The head-count service is not responding. Counts shown are the last good reading; polling retries automatically.'
                    : 'The head-count detector is responding.'}
                  <span className="mt-1 flex items-center gap-3 text-fg-muted">
                    <span className="inline-flex items-center gap-1"><Cpu size={11} /> {health?.device || '—'}</span>
                    <span className="inline-flex items-center gap-1"><Clock size={11} /> up {fmtUptime(health?.uptime_seconds)}</span>
                  </span>
                </TooltipContent>
              </Tooltip>

              <PageAction onClick={() => setPickerOpen(true)} title="Choose which cameras count" type="button">
                <Settings className="h-3.5 w-3.5 text-brand" strokeWidth={2} />
                <span className="hidden sm:inline">Cameras</span>
                <span className="tabular-nums text-fg-muted">{enabledCount}/{camList.length}</span>
              </PageAction>
              <PageAction
                className="disabled:opacity-40"
                disabled={!enriched.length}
                onClick={exportCsv}
                title="Export CSV"
                type="button"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={2} />
                <span className="hidden sm:inline">Export CSV</span>
              </PageAction>
              <PageAction onClick={() => { poll(); loadCams(); }} title="Refresh" type="button">
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
                <span className="hidden sm:inline">Refresh</span>
              </PageAction>
            </>
          }
          description={PAGE_DESCRIPTION}
          descriptionAs="tooltip"
          icon={Users}
          tagline="Live people count per camera. Detection areas and capacity come from Zone Setup."
          title="Head Count"
        />

        {/* From xl up the page fits the viewport: the filter chips keep their
            height and the wall scrolls inside itself, so the first row of
            tiles is on screen the moment the page opens. Smaller screens
            scroll as a whole. */}
        <PageContent className="gap-2 xl:overflow-hidden" scroll>
          {/* Above the wall and outside the empty-state branch, because the
              commonest version of this problem is EVERY selected camera
              stranded -- and that renders as "No cameras are being counted
              yet", which is true and tells the operator nothing. */}
          {failureNote && (
            <FailureNote note={failureNote} onDismiss={() => setFailures([])} />
          )}
          {notices.map((n) => (
            <DidMoreNote key={n} note={n} onDismiss={() => setNotices([])} />
          ))}
          {loaded && strandedNote && (
            <StrandedNote
              note={strandedNote}
              fixable={canFix}
              busy={fixingAi}
              onFix={() => turnAiOn(canFix)}
            />
          )}
          {loaded && pausedNote && <PausedNote note={pausedNote} />}
          {!loaded ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="aspect-video animate-pulse rounded-xl border border-line bg-surface-muted/40" />
              ))}
            </div>
          ) : enriched.length === 0 ? (
            <EmptyState err={err} hasCameras={camList.length > 0} onChoose={() => setPickerOpen(true)} />
          ) : (
            <>
              {enriched.length > 3 && (
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {FILTERS.map((f) => {
                    const n = f.id === 'all' ? enriched.length
                      : f.id === 'people' ? enriched.filter((s) => s.heads > 0).length
                      : f.id === 'over' ? overCount
                      : f.id === 'area' ? enriched.filter((s) => s.zones.length).length
                      : enriched.filter((s) => s.unhappy).length;
                    const active = filter === f.id;
                    if (n === 0 && f.id !== 'all') return null;
                    return (
                      <button
                        aria-pressed={active}
                        className={`cursor-pointer rounded-full px-3 py-1 text-small font-medium transition duration-200 ${
                          active ? 'bg-foreground text-background' : 'bg-surface-muted text-fg-muted hover:text-fg'
                        }`}
                        key={f.id}
                        onClick={() => setFilter(f.id)}
                        type="button"
                      >
                        {f.label} <span className="tabular-nums opacity-70">{n}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {visible.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-line bg-surface/50 py-12 text-center">
                  <p className="text-body font-medium text-fg">
                    Nothing matches &ldquo;{FILTERS.find((f) => f.id === filter)?.label}&rdquo;
                  </p>
                  <button
                    className="mt-2 cursor-pointer text-small font-semibold text-brand hover:underline"
                    onClick={() => setFilter('all')}
                    type="button"
                  >
                    Show all cameras
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:min-h-0 xl:flex-1 xl:grid-cols-3 xl:overflow-y-auto">
                  {visible.map((s) => (
                    <Tile key={s.id} s={s} />
                  ))}
                </div>
              )}
            </>
          )}
        </PageContent>
      </OperationsPage>

      {/* The detector has no room for another camera. A WARNING, not a
          refusal: the tick is a standing instruction and the camera starts the
          moment another is switched off, so refusing it would only make the
          operator remember to come back.

          It also OFFERS something, which it did not before. The cap is not the
          operator's to raise -- the per-recorder half of it is protective, and
          a UI that offered to raise it would be offering to break the site --
          but WHICH cameras hold the slots is entirely theirs, and this page
          already knows. So the dialog lists the holders with an Untick beside
          each, names the hours as the second way out, and leaves "ask whoever
          runs this deployment" as a footnote rather than the only sentence
          with anything to do in it. */}
      <ConfirmDialog
        cancelLabel="Cancel"
        confirmLabel={askingFull ? capacityCopy(askingFull, detector).confirmLabel : 'Tick it anyway'}
        description={askingFull ? capacityCopy(askingFull, detector).body : null}
        onConfirm={async () => {
          const cam = askingFull;
          setAskingFull(null);
          if (cam) await toggleHeadcount(cam, true, false, true);
        }}
        onOpenChange={(open) => { if (!open) setAskingFull(null); }}
        open={Boolean(askingFull)}
        title={askingFull ? capacityCopy(askingFull, detector).title : ''}
        tone="warning"
      >
        {askingFull ? (
          <CapacityChoices
            busy={Boolean(savingId)}
            cam={askingFull}
            copy={capacityCopy(askingFull, detector)}
            holders={capacityHolders(camList, runningIds, askingFull)}
            onUntick={async (holderId) => {
              const holder = camList.find((c) => c.id === holderId);
              const wanted_ = askingFull;
              if (!holder || !wanted_) return;
              setAskingFull(null);
              // Free the slot, then do what was asked. `roomChecked` is true
              // on the second call because the room was just made -- asking
              // again would be asking about a limit the operator has already
              // dealt with.
              await toggleHeadcount(holder, false);
              await toggleHeadcount(wanted_, true, false, true);
            }}
          />
        ) : null}
      </ConfirmDialog>

      {/* Asked before anything is sent, and again if a save is ever refused
          for want of an answer. One question, one place. */}
      <ConfirmDialog
        cancelLabel="Leave AI off"
        confirmLabel={askingAi ? consentCopy(askingAi).confirmLabel : 'Switch AI on'}
        description={askingAi ? consentCopy(askingAi).body : null}
        onConfirm={async () => {
          const cams = askingAi || [];
          setAskingAi(null);
          // Sequential, not Promise.all: each one is a camera licence check
          // and a settings write, and a burst of twenty is how a batch
          // half-lands. The dialog stays busy until they are all done.
          //
          // Every failure is collected, because the licence runs out PART WAY
          // through: two cameras start, ten are refused, and reporting only
          // the last one would leave ten ticks springing back unexplained.
          const failed = [];
          for (const cam of cams) {
            const f = await toggleHeadcount(cam, true, true);
            if (f) failed.push(f);
          }
          setFailures(failed);
        }}
        onOpenChange={(open) => { if (!open) setAskingAi(null); }}
        open={Boolean(askingAi?.length)}
        title={askingAi ? consentCopy(askingAi).title : ''}
        tone="warning"
      />

      {pickerOpen && (
        <CameraPicker
          camList={camList} query={query} setQuery={setQuery}
          savingId={savingId} onToggle={toggleHeadcount}
          onAskAi={setAskingAi}
          onDetail={saveDetail}
          onHours={saveHours}
          runningIds={runningIds} enabledCount={enabledCount}
          detector={detector}
          onClose={() => setPickerOpen(false)}
        />
      )}

    </>
  );
}

/* ── pieces ────────────────────────────────────────────────── */

/**
 * What a save did beyond what was asked.
 *
 * Ticking a camera for counting also switches its AI on when it was off,
 * because counting is gated on that switch and the tick is the only one an
 * operator is given (backend aiLifecycle.service countingOnlyAi). Doing it
 * silently would be the same class of fault as not doing it at all: a setting
 * changed that nobody was told about. Informational, not a warning — it is the
 * save working.
 *
 * Dismissible, and replaced by the next save, so it cannot become furniture.
 */
function DidMoreNote({ note, onDismiss }) {
  return (
    <div className="flex shrink-0 items-start gap-2.5 rounded-xl border border-brand/35 bg-brand-soft px-3 py-2">
      <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-ink" strokeWidth={2.5} />
      <p className="min-w-0 flex-1 text-caption leading-relaxed text-brand-ink">{note}</p>
      <button
        aria-label="Dismiss"
        className="shrink-0 cursor-pointer rounded p-0.5 text-brand-ink/70 transition hover:text-brand-ink"
        onClick={onDismiss}
        type="button"
      >
        <X size={14} strokeWidth={2.5} />
      </button>
    </div>
  );
}

/**
 * A save that did not land, and why.
 *
 * Danger, not warning: something the operator asked for did not happen. An
 * exhausted licence is the common case and the only way they can find out --
 * the tick springs back on its own and a bouncing tick explains nothing.
 */
function FailureNote({ note, onDismiss }) {
  return (
    <div className="flex shrink-0 items-start gap-2.5 rounded-xl border border-danger-line
                    bg-danger-soft px-3 py-2">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger-ink" strokeWidth={2.25} />
      <p className="min-w-0 flex-1 text-caption leading-relaxed text-danger-ink">{note}</p>
      <button
        aria-label="Dismiss"
        className="shrink-0 cursor-pointer rounded p-0.5 text-danger-ink/70 transition hover:text-danger-ink"
        onClick={onDismiss}
        type="button"
      >
        <X size={14} strokeWidth={2.5} />
      </button>
    </div>
  );
}

/**
 * One line accounting for every camera the operator selected that the detector
 * is not counting — and, when the reason is the camera's own AI switch, the
 * switch.
 *
 * A strip rather than a per-camera tile on purpose. The wall's subject is the
 * live picture, and a grid of grey placeholders explaining themselves would
 * push the real tiles down to make room for cameras showing nothing. One
 * sentence costs a row and names them all.
 *
 * Amber, not red: a camera deliberately taken out of AI is a legitimate state,
 * and the operator may simply have forgotten this page also depends on it.
 */
/**
 * The two decisions an operator has when the detector is full.
 *
 * Neither is "raise the cap": that is a server setting, and its per-recorder
 * half exists to stop an NVR being asked for more concurrent streams than it
 * can serve, which takes every camera on it offline. Both of these are safe.
 */
function CapacityChoices({ cam, copy, holders, onUntick, busy }) {
  if (!holders.length) return null;
  return (
    <div className="rounded-xl border border-line bg-surface-sunken p-3">
      <p className="mb-2 text-small font-semibold text-fg">{copy.choices.untick}</p>
      <ul className="mb-3 flex flex-col gap-1">
        {holders.map((h) => (
          <li className="flex items-center justify-between gap-3" key={h.id || h.monitorId}>
            <span className="min-w-0 truncate text-small text-fg-secondary">{h.name}</span>
            <button
              className="shrink-0 rounded-lg border border-line px-2 py-1 text-small font-medium text-fg hover:border-brand hover:text-brand disabled:opacity-60"
              disabled={busy}
              onClick={() => onUntick(h.id)}
              type="button"
            >
              Untick
            </button>
          </li>
        ))}
      </ul>
      <p className="text-small text-fg-muted">{copy.choices.hours}</p>
      <p className="mt-1 text-small text-fg-muted">
        Set them on {cam?.name || 'the camera'}&#x27;s own card, behind the clock.
      </p>
      <p className="mt-2 text-[11px] leading-relaxed text-fg-subtle">{copy.footnote}</p>
    </div>
  );
}

/**
 * The cameras that are off duty by their own counting hours.
 *
 * Deliberately NOT amber and deliberately button-less. This strip exists for
 * one reason only: the wall is built from the detector's streams, so a paused
 * camera has no tile, and "8 cameras selected" over six tiles is the gap this
 * page was written to close. It closes it by confirming the camera is
 * behaving, which is the opposite of a warning.
 *
 * No control, because the fix for "it is doing what you told it" is to change
 * the hours, and those live on the camera's own card beside the number they
 * govern. One button here would have to choose whose schedule to open.
 */
function PausedNote({ note }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line
                    bg-surface-muted/50 px-3 py-2">
      <Clock className="h-4 w-4 shrink-0 text-ink-subtle" strokeWidth={2.25} />
      <p className="min-w-0 flex-1 text-caption leading-relaxed text-ink-subtle">
        {note}
      </p>
    </div>
  );
}

function StrandedNote({ note, fixable: fixableCams = [], busy, onFix }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-warning-line
                    bg-warning-soft px-3 py-2">
      <TriangleAlert className="h-4 w-4 shrink-0 text-warning-ink" strokeWidth={2.25} />
      <p className="min-w-0 flex-1 text-caption leading-relaxed text-warning-ink">
        {note}
      </p>
      {fixableCams.length > 0 && (
        <Button
          disabled={busy}
          onClick={onFix}
          size="xs"
          type="button"
          variant="outline"
        >
          <Power strokeWidth={2.25} />
          {busy
            ? 'Turning on…'
            : fixableCams.length === 1 ? 'Turn AI on' : `Turn AI on for ${fixableCams.length}`}
        </Button>
      )}
    </div>
  );
}

// Four summary components used to live here -- Metric (already dead: zero call
// sites), Kpi (the six-card strip), OccupancyTile (a per-camera count + bar)
// and Sparkline (the session trend). They were removed rather than restyled.
//
// Between them they stacked roughly 500px above the first camera tile, which
// put the wall -- the reason anyone opens this page -- below the fold on a
// 1080p screen. Nothing they showed was unique to them: the per-camera count,
// limit, percentage and zone chips are all on the tile itself, and the two
// facts that were NOT per-camera (people now, cameras over limit) moved into
// the header as pills, where they cost no height.
//
// What genuinely went: the session occupancy trend. It was sampled in-page at
// 3s intervals and lived only as long as the tab was open -- a shape, not
// history. Real history needs a backend rollup, and the Occupancy page's Usage
// Trends tab is where it belongs.

/**
 * Nothing on the wall.
 *
 * THREE different facts behind one blank page, so three states — each naming
 * its own cause and offering only the step that fixes it:
 *
 *   detector unreachable  a FAULT. Nothing to configure, and offering Camera
 *                         Setup would send them to re-add cameras they have.
 *   no cameras at all     the account is empty. Camera Setup is the only move;
 *                         "choose which cameras count" would open an empty
 *                         picker.
 *   none counting yet     a step not taken. The nearer step (choose cameras)
 *                         leads, with Camera Setup behind it.
 *
 * `hasCameras` is read from `camList` (every camera's AI settings), which the
 * page already polls — so the distinction costs no extra request.
 */
function EmptyState({ onChoose, err, hasCameras }) {
  if (err) {
    return (
      <CameraEmptyState
        description="The head-count service is not responding. Counting resumes automatically once it is back."
        showSetup={false}
        title="Cannot reach the detector"
      />
    );
  }
  // No camera on the account at all. This used to fall through to "choose
  // which cameras count", whose button opens an empty picker and whose
  // sentence ended "...if there is nothing to pick from, the account has no
  // cameras yet" — leaving the viewer to diagnose their own blank page. Say
  // the cause, and offer the only step that fixes it.
  if (!hasCameras) {
    return (
      <CameraEmptyState
        description="Head count works per camera, so there is nothing to count yet. Add a camera or recorder first — then you can pick which of them count here."
        title="No cameras have been added"
      />
    );
  }
  return (
    <CameraEmptyState
      action={(
        <Button onClick={onChoose} type="button">
          <Video strokeWidth={2} />
          Choose cameras
        </Button>
      )}
      description="Pick the cameras you want counted — each one appears here within about 15 seconds. Detection areas are optional: a camera with no detection area drawn on its picture counts its whole view."
      title="No cameras are being counted yet"
    />
  );
}

/**
 * Choosing cameras is configuration, not monitoring — it is done occasionally
 * and then left alone. Inline it added roughly a screen and a half of scroll
 * beneath the wall, pushing the live tiles (the reason for the page) out of
 * view. It lives in a dialog instead, with its own scroll area, so the page
 * itself stays one screen.
 */
/**
 * Detail is the one per-camera setting with a real cost, so each level says
 * what it buys and what it costs — on hover, over the level itself, rather
 * than as a `title` on an `<option>` (browsers show those unreliably, and a
 * native menu cannot put a sentence beside a choice at all).
 */
const DETAIL_LEVELS = [
  { v: 640,  short: 'Standard', label: 'Standard detail', reach: 'to 9 m',
    hint: 'Counts people up to roughly 9 m away on a standard lens. Lightest on the detector — the right choice for offices, shops and small rooms.' },
  { v: 960,  short: 'High',     label: 'High detail',     reach: 'to 13 m',
    hint: 'Reaches roughly 13 m, for about 1.5x the processing. Use it when people at the back of a deep room are being missed.' },
  { v: 1280, short: 'Max',      label: 'Maximum detail',  reach: 'to 18 m',
    hint: 'Reaches roughly 18 m, for about 2x the processing — the most one camera can cost. For halls, atriums and long corridors.' },
];

/**
 * The camera's counting hours.
 *
 * THE ONLY CONTROL ON THIS PAGE THAT MAKES A CAMERA CHEAPER. Detail spends
 * more per frame; zones narrow what a number means; this one stops the model
 * outright for the hours nobody is there. An entrance counted 09:00-18:00
 * instead of around the clock costs roughly a third of the GPU and gives its
 * stream slot back to a camera that needs it -- the detector opens eight.
 *
 * OFF BY DEFAULT, AND SILENT WHEN OFF. Every camera that exists today counts
 * around the clock, and that must keep being what "no hours" means: a default
 * window would stop counting on somebody's night shift the day this shipped.
 *
 * `<input type="time">` rather than a dropdown of hours: it emits exactly the
 * zero-padded HH:MM the backend stores and the browser renders it in the
 * operator's own locale, so a 12-hour-clock user types 10:00 PM and the server
 * still receives "22:00".
 *
 * A window whose end is before its start WRAPS, and the hint says so, because
 * 22:00-07:00 is the commonest reason anybody opens this control and reading it
 * as an empty set would be the obvious wrong guess.
 */
function HoursPicker({ value, onChange }) {
  const on = !!(value?.from && value?.to);
  // Seeded with a night-shift pause rather than 00:00-00:00: the operator is
  // here to stop counting at night, and a zero-length window is both the
  // likeliest typo and a shape the backend refuses.
  const [draft, setDraft] = useState({
    from: value?.from || '09:00', to: value?.to || '18:00',
  });

  const set = (part) => {
    const next = { ...draft, ...part };
    setDraft(next);
    // Saved only once both ends are real times. A half-typed window would be
    // rejected as "no window" by the backend and would read on the way back as
    // the operator's hours having been thrown away.
    if (next.from && next.to && next.from !== next.to) onChange(next);
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex items-center gap-1 text-micro font-semibold uppercase tracking-wide text-fg-muted">
              <Clock size={10} /> Hours
            </span>
          </TooltipTrigger>
          <TooltipContent className="max-w-[260px]">
            When this camera is counted. Outside these hours the detector stops its
            model for this camera — no GPU spent, and its stream slot goes to another
            camera. An end before the start crosses midnight (22:00-07:00 is a night).
          </TooltipContent>
        </Tooltip>
        <button
          type="button"
          onClick={() => (on ? onChange(null) : onChange(draft))}
          className={`cursor-pointer rounded border px-1.5 py-0.5 text-micro font-semibold transition duration-200
            ${on
            ? 'border-brand/40 bg-brand-soft text-brand-ink'
            : 'border-line text-fg-muted hover:border-brand/40'}`}
        >
          {on ? 'Set hours' : 'All day'}
        </button>
      </div>
      {on && (
        <div className="flex items-center gap-1">
          <input
            aria-label="Start counting at"
            className="min-w-0 flex-1 rounded border border-line bg-surface px-1 py-0.5 text-micro text-fg"
            onChange={(e) => set({ from: e.target.value })}
            type="time"
            value={draft.from}
          />
          <span className="text-micro text-fg-muted">to</span>
          <input
            aria-label="Stop counting at"
            className="min-w-0 flex-1 rounded border border-line bg-surface px-1 py-0.5 text-micro text-fg"
            onChange={(e) => set({ to: e.target.value })}
            type="time"
            value={draft.to}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The three detail levels as a segmented control rather than a dropdown: all
 * three are visible at once, each is its own hover target, and hovering (or
 * focusing) one says in a sentence what it reaches and what it costs. The row
 * is full width, so it never competes with Set up counting areas for horizontal space.
 */
function DetailPicker({ value, onChange }) {
  const current = DETAIL_LEVELS.find((d) => d.v === value) || DETAIL_LEVELS[0];
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} className="cursor-help text-micro font-medium uppercase tracking-wide text-fg-muted">
              Detail
            </span>
          </TooltipTrigger>
          <TooltipContent className="max-w-[18rem] text-caption leading-relaxed" side="top" variant="card">
            How much of the picture the detector examines. Higher detail finds people further
            away and costs more processing on this camera — hover a level for its range.
          </TooltipContent>
        </Tooltip>
        <span className="shrink-0 text-micro font-medium text-fg-muted">{current.reach}</span>
      </div>

      <div role="group" aria-label="Detection detail"
           className="flex w-full flex-wrap gap-0.5 rounded-lg bg-surface-muted p-0.5">
        {DETAIL_LEVELS.map((d) => {
          const active = d.v === current.v;
          return (
            <Tooltip key={d.v}>
              <TooltipTrigger asChild>
                <button
                  type="button" onClick={() => onChange(d.v)} aria-pressed={active}
                  className={`min-w-fit flex-1 cursor-pointer whitespace-nowrap rounded-md px-1.5 py-1 text-micro font-semibold
                              transition duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50
                    ${active
                      ? 'bg-background text-fg ring-1 ring-line'
                      : 'text-fg-muted hover:text-fg'}`}>
                  {d.short}
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-[17rem] text-caption leading-relaxed" side="top" variant="card">
                <span className="font-semibold">{d.label}</span>
                <span className="mt-0.5 block">{d.hint}</span>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
}

function CameraPicker({ camList, query, setQuery, savingId, onToggle, onAskAi,
                        onDetail, onHours, runningIds, enabledCount, detector, onClose }) {
  const [group, setGroup] = useState('all');

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const groups = useMemo(() => {
    const set = new Set(camList.map((c) => c.groupName || 'Ungrouped'));
    return ['all', ...[...set].sort()];
  }, [camList]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return camList.filter((c) => {
      if (group !== 'all' && (c.groupName || 'Ungrouped') !== group) return false;
      if (!q) return true;
      return `${c.name} ${c.groupName || ''}`.toLowerCase().includes(q);
    });
  }, [camList, query, group]);

  const allOn = filtered.length > 0 && filtered.every((c) => c.headcount?.enabled === true);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4"
         onClick={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="flex max-h-[calc(var(--app-vh)*0.88)] w-full max-w-5xl flex-col overflow-hidden rounded-xl
                      border border-line bg-surface shadow-2xl">

        <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            <h3 className="text-sm font-semibold text-fg sm:text-base">Choose cameras</h3>
            <p className="mt-0.5 text-body text-fg-muted">
              Click a camera to start or stop counting it · {enabledCount} of {camList.length} counting
            </p>
          </div>
          <button onClick={onClose} aria-label="Close"
                  className="cursor-pointer rounded p-1.5 text-fg-muted transition hover:bg-surface-muted hover:text-fg">
            <X size={18} />
          </button>
        </header>

      {/* Search, group filter, bulk switch — one line, so the grid fills the dialog. */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
        <div className="relative min-w-[200px] flex-1">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
          <input
            value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Search cameras..." aria-label="Search cameras"
            className="w-full rounded-lg border border-line bg-background py-2 pl-9 pr-3 text-body text-fg
                       outline-none transition focus:ring-2 focus:ring-brand/50"
          />
        </div>
        {groups.length > 2 && (
          <div className="flex flex-wrap gap-1">
            {groups.map((g) => (
              <button key={g} onClick={() => setGroup(g)} aria-pressed={group === g}
                className={`cursor-pointer rounded-full px-3 py-1.5 text-small font-medium transition duration-200
                  ${group === g ? 'bg-foreground text-background' : 'bg-surface-muted text-fg-muted hover:text-fg'}`}>
                {g === 'all' ? 'All groups' : g}
              </button>
            ))}
          </div>
        )}
        <button
          onClick={() => {
            const changing = filtered.filter((c) => (c.headcount?.enabled === true) !== !allOn);
            if (!allOn) {
              // Turning on: the cameras whose AI is already on just start. The
              // rest are ONE question rather than a dialog each -- see
              // consentCopy. Asked here rather than inside the per-camera
              // handler, which would otherwise ask about the last one only.
              const ready = changing.filter((c) => !needsAiConsent(c));
              const ask = changing.filter((c) => needsAiConsent(c));
              ready.forEach((c) => onToggle(c, true));
              if (ask.length) onAskAi(ask);
              return;
            }
            changing.forEach((c) => onToggle(c, false));
          }}
          className="cursor-pointer rounded-lg border border-line px-3 py-1.5 text-small font-semibold text-fg-muted
                     transition duration-200 hover:bg-surface-muted hover:text-fg">
          {allOn ? 'Turn all off' : 'Turn all on'}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      {filtered.length === 0 ? (
        <p className="py-8 text-center text-body text-fg-muted">
          No camera matches that search. Try part of the name, or pick a different group.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {filtered.map((cam) => {
            const on = cam.headcount?.enabled === true;
            const counting = runningIds.has(cam.monitorId);
            // Ticked here and not counted there. The tick used to be the whole
            // story, so this card showed a grey rectangle and a confident
            // check mark for a camera that would never produce a number.
            // `detector` is passed, and the wall's own call has always passed
            // it. This one did not, so the two halves of the same page gave
            // different answers about the same camera: the wall named the cap
            // holding it back and this card, behind a button on that wall,
            // said "the detector has not started it yet" about the same
            // camera at the same moment. Both read the same function; only
            // the argument differed.
            const stuck = notCountingReason(cam, counting, detector);
            const hasZone = (cam.headcount?.zones || []).length > 0;
            const limit = cam.headcount?.threshold || 0;
            return (
              <div key={cam.id}
                className={`overflow-hidden rounded-xl border bg-background transition duration-200
                  ${on ? 'border-brand ring-1 ring-brand/30' : 'border-line hover:border-muted-foreground/40'}`}>

                {/* The card face IS the on/off control. Picking cameras is a
                    visual task, so the picture is the target — not a switch at
                    the end of a dense row. */}
                <button
                  onClick={() => onToggle(cam, !on)} disabled={savingId === cam.id}
                  aria-pressed={on}
                  title={on ? 'Counting - click to stop' : 'Not counting - click to start'}
                  className="relative block w-full cursor-pointer text-left focus-visible:outline-none
                             focus-visible:ring-2 focus-visible:ring-brand">
                  <div className="relative aspect-video bg-black">
                    {counting ? (
                      <img src={`${HC}/video/${encodeURIComponent(cam.monitorId)}`} alt=""
                           className="h-full w-full object-cover" />
                    ) : (
                      <div className="grid h-full w-full place-items-center gap-1 bg-surface-muted/30 px-2 text-center">
                        {stuck ? (
                          <>
                            <TriangleAlert className="h-4 w-4 text-warning-ink" strokeWidth={2.25} />
                            {/* The reason reads as a clause after the camera's
                                name, which is directly beneath it. */}
                            <span className="text-micro font-medium leading-tight text-warning-ink">
                              Not counting: {stuck.line}
                            </span>
                          </>
                        ) : (
                          <Video size={20} className="text-fg-muted/40" />
                        )}
                      </div>
                    )}

                    <span className={`absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full text-white transition duration-200
                      ${on ? 'bg-brand' : 'bg-black/50 ring-1 ring-white/25'}`}>
                      {on ? <Check size={13} strokeWidth={3} /> : null}
                    </span>

                    {hasZone && (
                      <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded bg-[#0A4994]/85 px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide text-white">
                        <Crop size={9} /> Detection area
                      </span>
                    )}
                  </div>

                  <div className="px-2.5 py-2">
                    <div className="truncate text-body font-semibold text-fg" title={cam.name}>{cam.name}</div>
                    <div className="truncate text-caption text-fg-muted">
                      {cam.groupName || 'Ungrouped'}{limit > 0 ? ` - limit ${limit}` : ''}
                      {cam.headcount?.imgsz > 640 ? ' - long range' : ''}
                    </div>
                  </div>
                </button>

                {/* Per-camera settings appear only once it is actually being
                    counted, so an unselected grid stays clean. */}
                {/* Detail and Set up counting areas shared one row, and in a card
                    this narrow the select pushed that link against the card edge
                    — the one control an operator opens this dialog to press.
                    They are stacked now: detail spans the row, the link has
                    a full row of its own and can never be squeezed out of it. */}
                {on && (
                  <div className="space-y-1.5 border-t border-line px-2.5 py-2">
                    <DetailPicker
                      value={cam.headcount?.imgsz || 640}
                      onChange={(v) => onDetail(cam, v)}
                    />
                    {/* Under detail on purpose: they are the two halves of what
                        this camera costs -- how hard the model looks, and for
                        how many hours a day it looks at all. */}
                    <HoursPicker
                      onChange={(w) => onHours(cam, w)}
                      value={cam.headcount?.countWindow || null}
                    />
                    <Link to={zoneSetupHref(cam.monitorId)}
                      title="Draw the detection area on this camera’s picture and set its capacity"
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-line px-2 py-1.5
                                 text-micro font-semibold text-brand-ink transition duration-200
                                 hover:border-brand/40 hover:bg-brand-soft">
                      <Crop size={11} /> Set up detection areas
                    </Link>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      </div>

        <footer className="flex items-center justify-between gap-3 border-t border-line px-5 py-3">
          <p className="text-caption text-fg-muted">
            A camera with no detection area counts everyone it can see; detection areas — the shapes drawn on
            each camera’s picture — and their limits are set in Zone Setup.
            Raise <strong>detail</strong> for deep rooms — hover a level to see how far it reaches and what it costs.
            Changes apply within about 15 seconds.
          </p>
          <button onClick={onClose}
            className="cursor-pointer rounded-lg bg-brand px-4 py-2 text-body font-semibold text-white
                       transition duration-200 hover:brightness-95">
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}

function Tile({ s }) {
  const { heads, limit, over, zones = [] } = s;
  const status = s?.status || 'starting';
  const live = status === 'online';
  const reliable = s?.count_reliable !== false;
  const zoneCounts = Object.entries(s?.zone_counts || {});
  const scoped = zones.length > 0;
  // IS THE DETECTOR SERVING THIS CAMERA? Everything below that reads the
  // picture, the number or the shapes is a claim about a stream, and this row
  // may be a camera the operator has only switched counting ON for -- see
  // wallRows. `!== false` so a live stream row, which carries no such flag of
  // its own in some older shapes, keeps behaving exactly as it did.
  const counting = s?.counting !== false;
  // A shape the registry has and the detector does not. The detector seeds
  // every area it holds at 0, so an empty breakdown under a drawn outline
  // means the shape has not reached it -- and the big number is therefore the
  // WHOLE VIEW, which is the one thing the outline says it is not. See
  // counting-status.js.
  const pending = counting && zonesPending(s);

  // Label each shape at its highest corner, so an operator can tell which
  // outline is which zone. With one zone the camera's limit IS that zone's
  // capacity (Zone Setup pushes it there), so it rides on the label.
  const labelAt = (z) => (z.points || []).reduce(
    (a, p) => (p[1] < a[1] ? p : a), (z.points || [[0.5, 0.5]])[0]);

  return (
    <div className={`group relative overflow-hidden rounded-xl border bg-black aspect-video transition duration-200
                     ${over ? 'border-danger ring-1 ring-danger/40' : 'border-line'}`}>
      {counting ? (
        <img src={`${HC}/video/${encodeURIComponent(s.id)}`} alt={`${s.name} live view`}
             className="h-full w-full object-contain" />
      ) : (
        <div aria-hidden="true" className="flex h-full w-full items-center justify-center bg-slate-950">
          <Video className="h-10 w-10 text-white/15" strokeWidth={1.5} />
        </div>
      )}

      {/* The detection area, drawn over the picture. Without it an operator
          cannot tell WHY someone plainly in shot isn't in the count. */}
      {/* Two layers. Polygon `points` take user units, not percentages -- a
          "40%,30%" list is invalid and draws nothing -- so the shapes live in a
          0..100 viewBox stretched to the tile. Text would stretch with it, so
          the labels sit in a second, unscaled layer where x/y may be percent. */}
      {scoped && counting && (
        <>
          <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true"
               preserveAspectRatio="none" viewBox="0 0 100 100">
            {zones.map((z, i) => (
              <polygon key={z.id || i} points={pointsToSvg(z.points || [])}
                       fill="rgba(76,201,240,0.12)" stroke="#4CC9F0" strokeWidth="2"
                       strokeDasharray="7 5" vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
          <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
            {zones.map((z, i) => {
              const [lx, ly] = labelAt(z);
              // A zone that ALARMS on entry, said beside its name -- the same
              // words the zone rail uses for the same fact.
              //
              // This page listed strict lockouts beside counting areas with
              // nothing to tell them apart, correctly, given what it was
              // handed: the pushed zone said where it was and never what it
              // was for. It now carries `kind`, so the marker is read off the
              // zone rather than looked up by id from another source.
              //
              // A LABEL, AND ONLY A LABEL. `kind` is a display copy of the
              // server's `alertOnEntry` and may be stale after a half-landed
              // save, so it may mislabel this row and may never decide
              // anything -- no count, no limit, no alert hangs off it here.
              const guard = z.kind === GUARD;
              return (
                <text key={z.id || i} x={`${lx * 100}%`} y={`${ly * 100}%`} dy="-6"
                      className={`text-micro font-semibold ${guard ? 'fill-[#FF9B9B]' : 'fill-[#7FD8F0]'}`}
                      style={{ paintOrder: 'stroke', stroke: 'rgba(0,0,0,.85)', strokeWidth: 3 }}>
                  {z.name || 'Zone'}{zones.length === 1 && limit > 0 ? ` · capacity ${limit}` : ''}
                  {/* A literal hue, like the outlines themselves: this sits
                      over video, where a theme token has no say over what it
                      lands on. */}
                  {guard ? <tspan className="font-bold"> · No entry</tspan> : null}
                </text>
              );
            })}
          </svg>
        </>
      )}

      {/* TOP — identity, liveness, and the primary number. One scrim, so text
          never sits on raw video where contrast is unpredictable. */}
      <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-2
                      bg-gradient-to-b from-black/80 to-transparent px-3 pb-6 pt-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${live ? 'bg-success motion-safe:animate-pulse' : 'bg-warning'}`} />
          <span className="truncate text-body font-semibold text-white" title={s.name}>{s.name}</span>
          {!live && (
            <span className="shrink-0 rounded bg-warning/90 px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide text-slate-900">
              {status}
            </span>
          )}
        </div>

        {/* A count we cannot currently verify shows as "—" rather than a
            confident number that happens to be stale. */}
        <div className={`shrink-0 rounded-lg px-2.5 py-1 text-right ring-1
                         ${over ? 'bg-danger/85 ring-danger-line/40' : 'bg-black/70 ring-white/15'}`}>
          <div className={`text-2xl font-bold leading-none tabular-nums
                           ${!reliable ? 'text-white/40' : over ? 'text-white' : 'text-success'}`}>
            {reliable ? heads : '—'}
          </div>
          <div className="text-micro font-semibold uppercase tracking-wider text-white/60">
            {limit > 0 ? `of ${limit}` : scoped ? 'in the area drawn' : 'people'}
          </div>
        </div>
      </div>

      {/* BOTTOM — what is being counted, and the throughput behind it. */}
      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2
                      bg-gradient-to-t from-black/85 via-black/45 to-transparent px-3 pb-2.5 pt-8">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {over && (
            <span className="inline-flex items-center gap-1 rounded bg-danger px-1.5 py-0.5 text-micro font-bold text-white">
              <AlertTriangle size={10} /> Over limit
            </span>
          )}
          {/* NOT COUNTING: the reason, in place of everything that describes a
              stream. What this camera would count, how many areas it holds and
              how fast frames are arriving are all answers about a detector
              that is not running it -- the operator's question is the shorter
              one, "why is this camera not counting?", and the reason is the
              only thing on the tile that answers it.

              `normal` is the schedule case, which is the camera obeying an
              instruction rather than failing: it gets the quiet grey treatment
              the whole-view pill uses, not the amber one, for the same reason
              the paused strip is kept out of the warning strip. */}
          {!counting ? (
            <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-micro font-medium ring-1
                              ${s.reason?.normal
                                ? 'bg-white/10 text-white/60 ring-white/15'
                                : 'bg-[#F59E0B]/20 text-[#FCD34D] ring-[#F59E0B]/45'}`}>
              {s.reason?.normal ? null : <AlertTriangle size={10} />}
              {reasonLine(s.reason) || 'No reason recorded for this camera'}
            </span>
          ) : zoneCounts.length > 0 ? (
            zoneCounts.map(([name, n]) => (
              <span key={name}
                    className="rounded bg-[#4CC9F0]/18 px-1.5 py-0.5 text-micro font-semibold text-[#7FD8F0] ring-1 ring-[#4CC9F0]/40">
                {name} <span className="tabular-nums">{n}</span>
              </span>
            ))
          ) : (
            <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-micro font-medium ring-1
                              ${pending ? 'bg-[#F59E0B]/20 text-[#FCD34D] ring-[#F59E0B]/45'
                                : scoped ? 'bg-[#4CC9F0]/15 text-[#7FD8F0] ring-[#4CC9F0]/35'
                                         : 'bg-white/10 text-white/60 ring-white/15'}`}>
              {/* A limit with no shape is a zone that covers the whole view
                  (saved in Zone Setup without drawing), not "no zone". */}
              {pending && <AlertTriangle size={10} />}
              {pending ? ZONE_PENDING_LABEL
                : scoped ? 'Detection area'
                  : limit > 0 ? `Whole camera view · limit ${limit}` : 'Whole camera view · no detection area drawn'}
            </span>
          )}
          {counting && (
            <span className="text-micro tabular-nums text-white/45">
              {Math.round(s?.fps || 0)} fps · {nfmt(s?.frames_processed)} frames
            </span>
          )}
        </div>

        {/* Revealed on hover, but always reachable by keyboard so it is not a
            mouse-only control. */}
        <Link to={zoneSetupHref(s.id)}
          title="Detection areas and their capacity are set in Zone Setup"
          className="shrink-0 rounded-md bg-white/12 px-2.5 py-1.5 text-caption font-semibold text-white
                     opacity-0 ring-1 ring-white/20 transition duration-200 hover:bg-white/22
                     focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2
                     focus-visible:ring-[#4CC9F0] group-hover:opacity-100">
          Set up detection areas
        </Link>
      </div>
    </div>
  );
}
