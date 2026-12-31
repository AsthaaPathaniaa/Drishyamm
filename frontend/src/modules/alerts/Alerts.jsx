import { useEffect, useMemo, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bell, CheckCircle2, RefreshCw, Image as ImageIcon, X, ChevronRight,
  AlertTriangle, ShieldAlert, UserX, UserCheck, LogIn, LogOut, WifiOff,
  Activity, Clock, Camera, Search, Eye, PlayCircle, Filter, ArrowDownUp,
  UsersRound, PackageX, GitBranch, Car, CarFront, Wifi, Sparkles, Mail,
  UserPlus, CheckCheck, Inbox, Archive, ChevronDown,
} from 'lucide-react';
import { aiService, describe, eventToneOf } from '@/core/services/ai';
import { systemAlertsService, describeSystem } from '@/core/services/systemAlerts';
import { on as onSocket, connectSocket } from '@/core/services/socket';
import { useGroups } from '@/core/hooks/useQueries';
import EnhanceFaceDialog from '@/core/components/EnhanceFaceDialog';
import {
  OperationsPage, PageHeader, PageContent, PageAction, PageTabs, PageCard,
} from '@/core/layout/OperationsPage';
import { MetricCard, MetricGrid } from '@/core/ui/metric-card';
import { StatusBadge } from '@/core/ui/status-badge';
import AlertRecipients from './AlertRecipients';
import { useAuthStore } from '@/core/store/authStore';
import { makeEntitlement } from '@/core/nav/entitlements';
import { EVENT_TYPES, surfaceOf } from '@/modules/ai-feed/aifeed/event-model';
import { toast } from '@/core/store/toastStore';
import { matchesAlertFilter } from './alert-filters';
import { groupAlerts, groupSummary } from './alert-grouping';

// How long a break makes it a NEW visit rather than the same one. Fifteen
// minutes, decided for chapter 31, and a named parameter rather than a buried
// constant because it is the first thing an operator will want moved once they
// have watched the list for a week.
const VISIT_GAP_SEC = 900;

/** A time as the cards print it, and as the summary line reads it. */
const clock = (d) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });

/** Sightings in a list of groups, which is not the same as rows on screen. */
const sightingsIn = (groups) => groups.reduce((n, g) => n + g.count, 0);

// Map from icon NAME (returned by describe()) to the actual lucide component.
// Done once at module scope so describe() doesn't need to import lucide.
const ICONS = {
  LogIn, LogOut, UserCheck, UserX, ShieldAlert, UsersRound, PackageX, GitBranch,
  Clock, Activity, Car, CarFront, WifiOff, Wifi,
};

// ── Page ─────────────────────────────────────────────────────────────────────

export default function Alerts() {
  const navigate = useNavigate();
  const [events, setEvents]       = useState([]);
  const [sysEvents, setSysEvents] = useState([]);   // camera / NVR status (every plan)
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState(null);
  // Read before the filter state below, because the landing tab depends on it.
  const user = useAuthStore((s) => s.user);
  const me = user?.id || null;
  const ent = makeEntitlement(user);
  // AI tabs and face stats only when the account has AI (VMS-only sees camera / NVR alerts).
  const aiOn = ent.aiOn;
  // Open is the landing view, not "all": an alert list an operator has to
  // scroll is an alert list they stop reading. Everything closed out stays one
  // click away under Resolved rather than on screen for ever.
  //
  // A VMS-only account has no Open tab — it sees camera and NVR rows and
  // nothing else — so it lands on All. Chosen here rather than corrected by an
  // effect afterwards: an effect would render the wrong tab first and then
  // replace it, which on a slow machine is a visible flicker.
  const [filter, setFilter]       = useState(() => (aiOn ? 'open' : 'all'));
  const [search, setSearch]       = useState('');
  const [sortDesc, setSortDesc]   = useState(true);
  const [selected, setSelected]   = useState(null);
  const [liveOk, setLiveOk]       = useState(false);
  const [recipientsOpen, setRecipientsOpen] = useState(false);
  // The colleagues an alert can be handed to. Loaded once: it is a short list
  // and it changes when somebody joins the account, not while a shift runs.
  const [assignees, setAssignees] = useState([]);
  // Email alerts is its own account switch; off = no recipients editor here.
  const emailOn = ent.has('email_alerts');
  const filters = useMemo(() => (aiOn ? FILTERS : FILTERS.filter((f) => !f.ai))
    .map((f) => (FILTER_UNAVAILABLE[f.id] ? { ...f, note: FILTER_UNAVAILABLE[f.id] } : f)), [aiOn]);

  // Map monitorId → { name, groupName } so events show real camera labels
  const { data: groups = [] } = useGroups();
  const cameras = useMemo(() => {
    const out = {};
    for (const g of groups) for (const c of g.cameras || []) {
      out[c.monitorId] = { name: c.name || 'Camera', groupName: g.name || '' };
    }
    return out;
  }, [groups]);

  // ── Data load ──────────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [aiRes, sysRes] = await Promise.allSettled([
        aiOn ? aiService.listEvents({ limit: 200 }) : Promise.resolve([]),
        systemAlertsService.list({ limit: 200 }),
      ]);
      if (aiRes.status === 'rejected' && sysRes.status === 'rejected') throw aiRes.reason;
      setSysEvents(sysRes.status === 'fulfilled' ? sysRes.value : []);
      const res = aiRes.status === 'fulfilled' ? aiRes.value : [];
      const list = Array.isArray(res) ? res
                 : Array.isArray(res?.data)   ? res.data
                 : Array.isArray(res?.events) ? res.events
                 : Array.isArray(res?.items)  ? res.items : [];
      setEvents(list);
    } catch (err) {
      setError(err?.response?.status === 401 ? 'Session expired — log in again.'
             : err?.message || 'Could not reach the server.');
    } finally { setLoading(false); }
  }, [aiOn]);
  useEffect(() => { load(); }, [load]);

  // A failure here is not worth a toast: the page still works, Assign simply
  // has nobody to offer, and it says so on the control itself.
  useEffect(() => {
    if (!aiOn) return undefined;
    let cancel = false;
    aiService.listAssignees()
      .then((list) => { if (!cancel) setAssignees(Array.isArray(list) ? list : []); })
      .catch(() => { if (!cancel) setAssignees([]); });
    return () => { cancel = true; };
  }, [aiOn]);

  // Fold updated rows back into state. Takes a LIST because a grouped row acts
  // on every sighting in the visit at once, and one setState for the lot keeps
  // the list from re-rendering once per member.
  const applyUpdates = useCallback((rows) => {
    const byId = new Map((rows || []).filter(Boolean).map((r) => [r.id, r]));
    if (!byId.size) return;
    setEvents((prev) => prev.map((e) => (byId.has(e.id) ? { ...e, ...byId.get(e.id) } : e)));
  }, []);

  // ── Live socket ────────────────────────────────────────────────────────────
  useEffect(() => {
    const s = connectSocket(); if (!s) return;
    const onOk = () => setLiveOk(true); const onOff = () => setLiveOk(false);
    s.on('connect', onOk); s.on('disconnect', onOff); setLiveOk(s.connected);
    return () => { s.off('connect', onOk); s.off('disconnect', onOff); };
  }, []);
  useEffect(() => {
    return onSocket('ai.event', (evt) => {
      setEvents((prev) => [evt, ...prev].slice(0, 300));
    });
  }, []);
  useEffect(() => {
    return onSocket('system.alert', (evt) => {
      setSysEvents((prev) => [evt, ...prev.filter((e) => e.id !== evt.id)].slice(0, 300));
    });
  }, []);

  // ── Derived: per-event view-models, filters, grouping ─────────────────────
  // This page is the ALERTS surface: a row here means somebody must act now
  // and can close it when they have. Which event names those are is decided in
  // one place — surfaceOf() in ai-feed/aifeed/event-model.js — and not by a
  // type list or a tone test kept on this page, so moving a name between
  // surfaces moves it here and on the AI Feed together. A name nobody
  // registered reads as activity, so a new detector cannot start paging people
  // on the day it ships.
  //
  // Camera and NVR rows come from a different store (systemAlertsService) and
  // are not AI events at all, so the surface rule does not apply to them: they
  // are the "Cameras & NVRs" tab and stay exactly as they were.
  const enriched = useMemo(
    () => [
      ...events
        .filter((e) => surfaceOf(e.eventType || e.kind || e.action) === 'alerts')
        .map((e) => ({ raw: e, vm: describe(e, cameras) })),
      ...sysEvents.map((e) => ({ raw: { ...e, id: `sys-${e.id}` }, vm: describeSystem(e) })),
    ],
    [events, sysEvents, cameras],
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = enriched;
    // One predicate for the whole tab strip, in alert-filters.js, because the
    // strip is the page's contract with an operator and `npm test` cannot
    // reach a .jsx file. "Open" quietly keeping a closed alert is exactly the
    // fault nobody notices until the list is too long to read.
    if (filter !== 'all') list = list.filter((it) => matchesAlertFilter(it, filter, me));
    if (q) list = list.filter((it) =>
      (it.vm.subject || '').toLowerCase().includes(q) ||
      (it.vm.cameraLabel || '').toLowerCase().includes(q) ||
      (it.vm.title || '').toLowerCase().includes(q));
    list = [...list].sort((a, b) => sortDesc
      ? b.vm.when.getTime() - a.vm.when.getTime()
      : a.vm.when.getTime() - b.vm.when.getTime());
    return list;
  }, [enriched, filter, search, sortDesc, me]);

  // One row per person per visit. A VIEW over `visible`, not a change to it:
  // the sightings underneath are untouched, so the filters above, the search,
  // the stat cards, the CSV export, the reports and the journey map all still
  // see every individual row. Singles come back as groups of one, so the list
  // renders one shape.
  const grouped = useMemo(() => groupAlerts(visible, { gapSec: VISIT_GAP_SEC }), [visible]);

  // Grouping by date (Today / Yesterday / Earlier · <date>). A group is dated
  // by the row it renders from, so it sits where that sighting sat.
  const groupedSections = useMemo(() => {
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    const startOfYesterday = new Date(startOfDay); startOfYesterday.setDate(startOfYesterday.getDate() - 1);
    const buckets = new Map();
    for (const g of grouped) {
      const t = g.lead.vm.when;
      let key;
      if (t >= startOfDay)            key = 'Today';
      else if (t >= startOfYesterday) key = 'Yesterday';
      else                             key = t.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' });
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(g);
    }
    return Array.from(buckets.entries());
  }, [grouped]);

  // ── Stat cards (real counts) ──────────────────────────────────────────────
  const stats = useMemo(() => {
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    // `unknown` counts alerts carrying NO NAMED PERSON. That is not the same
    // as "a stranger was seen": a weapon detection and a zone intrusion carry
    // no name either, and both land here. The label says so.
    //
    // There is no `recognised` count any more. It asked for a `good` tone,
    // which only a recognised face produces, and recognised faces are on the
    // AI Feed now -- so the card read 0 every day and was taken as fact.
    let today = 0, watchlist = 0, unknown = 0, open = 0, sysProblems = 0, sysRecovered = 0, nvrDown = 0;
    for (const it of enriched) {
      if (it.vm.when >= startOfDay) today++;
      if (it.vm.system) {
        if (it.raw.type === 'nvr.down') nvrDown++;
        if (it.vm.problem) sysProblems++; else sysRecovered++;
        continue;
      }
      if (it.vm.tone === 'critical')  watchlist++;
      if (it.vm.isUnknown)             unknown++;
      if (!it.raw.resolvedAt)          open++;
    }
    return { today, watchlist, unknown, open, sysProblems, sysRecovered, nvrDown, total: enriched.length };
  }, [enriched]);

  return (
    <OperationsPage>
      <PageHeader
        icon={Bell}
        title="Alerts"
        description={aiOn
          ? 'Everything that needs a look: watchlist hits, intrusions, and cameras going offline. Recognised faces are on the AI Feed.'
          : 'Cameras and NVRs that went offline or came back online.'}
        actions={
          <>
            {liveOk ? <StatusBadge status="live" pulse /> : <StatusBadge status="offline" />}
            {emailOn ? (
              <PageAction onClick={() => setRecipientsOpen(true)} type="button" title="Get alerts by email">
                <Mail className="h-3.5 w-3.5" strokeWidth={2} />
                Email alerts
              </PageAction>
            ) : null}
            <PageAction onClick={load} type="button">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={2} />
              Refresh
            </PageAction>
          </>
        }
      />

      {emailOn ? <AlertRecipients open={recipientsOpen} onClose={() => setRecipientsOpen(false)} /> : null}

      <PageContent scroll className="gap-5">
      {/* Stat cards — operator-thinking labels, not technical fields */}
      {aiOn ? (
      <MetricGrid cols={4}>
        <MetricCard label="Watchlist alerts" value={stats.watchlist.toLocaleString()} icon={ShieldAlert} tone="danger"
                    alert={stats.watchlist > 0}
                    sub={stats.watchlist ? 'requires attention' : 'all clear'}
                    onClick={() => setFilter('watchlist')} active={filter === 'watchlist'} />
        {/* "Strangers today / unrecognised faces" was wrong twice over: these
            are not all faces, and not all strangers. It is every alert with
            nobody named on it -- which includes a weapon on an empty loading
            bay. Calling that a stranger sends somebody looking for a person
            who was never detected. */}
        <MetricCard label="Unidentified"     value={stats.unknown.toLocaleString()}   icon={UserX}       tone="warning"
                    sub="no person named"
                    onClick={() => setFilter('unknown')} active={filter === 'unknown'} />
        {/* Replaces a "Recognised" card that counted recognised faces, which
            no longer appear on this page: it showed 0 every day and was read
            as "nobody was recognised" rather than "this is the wrong screen".
            Still open is the number this page is actually for. */}
        <MetricCard label="Still open"       value={stats.open.toLocaleString()}      icon={Inbox}       tone="warning"
                    alert={stats.open > 0}
                    sub={stats.open ? 'not resolved yet' : 'all resolved'}
                    onClick={() => setFilter('open')} active={filter === 'open'} />
        <MetricCard label="Today"            value={stats.today.toLocaleString()}     icon={Clock}       tone="neutral"
                    sub={`${stats.total} total in window`}
                    onClick={() => setFilter('all')} active={filter === 'all'} />
      </MetricGrid>
      ) : (
      <MetricGrid cols={4}>
        <MetricCard label="Went offline" value={stats.sysProblems.toLocaleString()} icon={WifiOff} tone="warning"
                    alert={stats.sysProblems > 0} sub="camera / NVR outages"
                    onClick={() => setFilter('needsReview')} active={filter === 'needsReview'} />
        <MetricCard label="NVR down" value={stats.nvrDown.toLocaleString()} icon={AlertTriangle} tone="danger"
                    alert={stats.nvrDown > 0} sub={stats.nvrDown ? 'whole recorder offline' : 'all clear'}
                    onClick={() => setFilter('system')} active={filter === 'system'} />
        <MetricCard label="Back online" value={stats.sysRecovered.toLocaleString()} icon={Wifi} tone="success"
                    sub="recoveries" onClick={() => setFilter('system')} />
        <MetricCard label="Today" value={stats.today.toLocaleString()} icon={Clock} tone="neutral"
                    sub={`${stats.total} in the last 7 days`}
                    onClick={() => setFilter('all')} active={filter === 'all'} />
      </MetricGrid>
      )}

      {/* Filter + search bar */}
      <PageCard className="flex shrink-0 flex-wrap items-center gap-3 p-3">
        <div className="flex items-center gap-2 px-1 text-caption font-bold uppercase tracking-wider text-fg-muted">
          <Filter className="h-3.5 w-3.5" strokeWidth={2} /> Show
        </div>
        <PageTabs tabs={filters} active={filter} onChange={setFilter} />

        <div className="ml-auto flex items-center gap-2 min-w-[220px] w-full md:w-[300px]">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" strokeWidth={2} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={aiOn ? 'Find a name or camera…' : 'Find a camera or NVR…'}
              className="h-9 w-full rounded-lg border border-line bg-surface pl-9 pr-3 text-small focus:border-brand/50 focus:outline-none focus:ring-2 focus:ring-brand/15"
            />
          </div>
          <PageAction onClick={() => setSortDesc((s) => !s)} type="button" title="Toggle sort direction">
            <ArrowDownUp className="h-3.5 w-3.5" strokeWidth={2} />
            {sortDesc ? 'Newest' : 'Oldest'}
          </PageAction>
        </div>
      </PageCard>

      {/* Body */}
      {error ? (
        <ErrorState message={error} onRetry={load} />
      ) : loading && enriched.length === 0 ? (
        <SkeletonGrid />
      ) : visible.length === 0 ? (
        <EmptyState filter={filter} aiOn={aiOn} />
      ) : (
        <div className="space-y-6">
          {groupedSections.map(([heading, groups]) => (
            <section key={heading}>
              <div className="flex items-baseline justify-between mb-3">
                <h2 className="text-body font-bold text-fg-secondary uppercase tracking-wider">{heading}</h2>
                {/* The count is SIGHTINGS, not rows: a day that groups six
                    alerts into two visits still happened six times, and an
                    operator comparing it with the Event Log must see the same
                    number there. */}
                <span className="text-small text-fg-subtle font-mono tabular-nums">
                  {sightingsIn(groups)}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
                {groups.map((g) => (g.grouped ? (
                  <VisitCard
                    key={g.id}
                    group={g}
                    assignees={assignees}
                    onOpen={(item) => setSelected(item)}
                    onUpdated={applyUpdates}
                  />
                ) : g.lead.vm.system ? (
                  <SystemAlertCard key={g.lead.raw.id} vm={g.lead.vm} onClick={() => navigate('/health')} />
                ) : (
                  <EventCard key={g.lead.raw.id} event={g.lead.raw} vm={g.lead.vm} onClick={() => setSelected(g.lead)} />
                )))}
              </div>
            </section>
          ))}
        </div>
      )}
      </PageContent>

      {selected && (
        <EventDetailModal
          event={selected.raw}
          vm={selected.vm}
          onClose={() => setSelected(null)}
          onAcknowledged={(updated) => {
            setEvents((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
            setSelected({ raw: updated, vm: describe(updated, cameras) });
          }}
          assignees={assignees}
          onViewLive={(monitorId) => navigate(`/live?monitor=${encodeURIComponent(monitorId)}`)}
          onOpenRecording={(monitorId) => navigate(`/playback?camera=${monitorId}`)}
        />
      )}
    </OperationsPage>
  );
}

// ── Atoms ────────────────────────────────────────────────────────────────────

// The filter row uses the shared segmented control, so its icons and selected
// state match the tab bars on Playback, Occupancy and Event Log.
// Open / Mine / Resolved come first because they are the question an operator
// actually arrives with: what is still mine to do. They are marked `ai` so a
// VMS-only account, which sees camera and NVR rows and nothing else, is not
// offered three filters that can only narrow one list to itself.
/**
 * Which filters can ever match a row ON THIS PAGE, derived from the event
 * vocabulary rather than asserted here.
 *
 * "Recognised" asks for a `good` tone, which only a recognised face or an
 * all-clear produces -- and since every name now declares its screen, none of
 * those sits on Alerts any more. The filter was therefore guaranteed to return
 * nothing: an operator clicking it saw an empty list and reasonably concluded
 * nobody had been recognised all day, when in fact every recognition was on
 * the AI Feed. It is disabled and says so, rather than removed, because the
 * day a recognition becomes alert-worthy this turns itself back on.
 */
const RECOGNISED_ON_ALERTS = Object.keys(EVENT_TYPES)
  .some((k) => surfaceOf(k) === 'alerts' && eventToneOf(k) === 'good');

const FILTER_UNAVAILABLE = {
  recognised: RECOGNISED_ON_ALERTS ? null : 'On the AI Feed',
};

const FILTERS = [
  { id: 'open',        label: 'Open',             Icon: Inbox,       ai: true },
  { id: 'mine',        label: 'Mine',             Icon: UserPlus,    ai: true },
  { id: 'resolved',    label: 'Resolved',         Icon: Archive,     ai: true },
  { id: 'all',         label: 'All',              Icon: Activity },
  { id: 'needsReview', label: 'Needs review',     Icon: AlertTriangle },
  { id: 'system',      label: 'Cameras & NVRs',   Icon: WifiOff },
  { id: 'watchlist',   label: 'Watchlist alerts', Icon: ShieldAlert, ai: true },
  // Not "Strangers": the test is "no person is named on this alert", which a
  // weapon or a zone intrusion also satisfies.
  { id: 'unknown',     label: 'Unidentified',     Icon: UserX,       ai: true },
  { id: 'recognised',  label: 'Recognised',       Icon: UserCheck,   ai: true },
];

const TONE_BG = {
  good:     'bg-success-soft',
  warn:     'bg-warning-soft',
  critical: 'bg-danger-soft',
  neutral:  'bg-surface-sunken',
};
const TONE_TEXT = {
  good:     'text-success-ink',
  warn:     'text-warning-ink',
  critical: 'text-danger-ink',
  neutral:  'text-fg-secondary',
};
const TONE_BORDER = {
  good:     'border-success-line',
  warn:     'border-warning-line',
  critical: 'border-danger-line',
  neutral:  'border-line',
};

// ── System alert card (camera / NVR status, no snapshot) ─────────────────────

function SystemAlertCard({ vm, onClick }) {
  const Icon = ICONS[vm.iconName] || Activity;
  return (
    <button
      onClick={onClick}
      title="Open Camera Status"
      className="relative text-left bg-surface border border-line rounded-xl overflow-hidden hover:border-brand/40 hover:shadow-md transition-all group flex items-start gap-3 p-3 pl-4"
    >
      <div className="absolute top-0 left-0 bottom-0 w-1" style={{ backgroundColor: vm.theme.hex }} />
      <div className={`shrink-0 w-9 h-9 rounded-lg flex items-center justify-center ${TONE_BG[vm.tone]} ${TONE_TEXT[vm.tone]}`}>
        <Icon size={16} />
      </div>
      <div className="min-w-0 flex-1">
        <span className={`text-micro uppercase tracking-wider font-bold px-2 py-0.5 rounded-md border ${TONE_BG[vm.tone]} ${TONE_BORDER[vm.tone]} ${TONE_TEXT[vm.tone]}`}>
          {vm.nounWhen}
        </span>
        <p className={`mt-1.5 text-body font-bold line-clamp-2 ${vm.tone === 'critical' ? 'text-danger-ink' : 'text-fg'}`}>
          {vm.title}
        </p>
        <p className="text-caption font-medium text-fg-muted mt-0.5">
          {vm.when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true })} · {fmtRel(vm.when)}
        </p>
      </div>
      <ChevronRight size={14} className="text-fg-disabled group-hover:text-brand transition mt-1" />
    </button>
  );
}

// ── Event card ───────────────────────────────────────────────────────────────

function EventCard({ event, vm, onClick }) {
  const Icon = ICONS[vm.iconName] || Activity;
  return (
    <button
      onClick={onClick}
      className="text-left bg-surface border border-line rounded-xl overflow-hidden hover:border-brand/40 hover:shadow-md transition-all group flex flex-col"
    >
      <div className="relative">
        {/* Tone strip on the left */}
        <div className="absolute top-0 left-0 bottom-0 w-1" style={{ backgroundColor: vm.theme.hex }} />
        <ThumbnailLoader event={event} />

        {/* Top-left tone chip */}
        <div className="absolute top-2 left-3 flex items-center gap-1">
          <span className={`text-micro uppercase tracking-wider font-bold px-2 py-0.5 rounded-md border ${TONE_BG[vm.tone]} ${TONE_BORDER[vm.tone]} ${TONE_TEXT[vm.tone]}`}>
            {vm.nounWhen}
          </span>
        </div>

        {/* Top-right state. Resolved outranks reviewed: closing a thing out
            implies having seen it, and showing both would read as two
            different people having done two different things. */}
        {(event.resolvedAt || event.acknowledgedAt) && (
          <div className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-success-soft border border-success-line px-1.5 py-0.5">
            {event.resolvedAt ? <CheckCheck size={11} className="text-success-ink" /> : <CheckCircle2 size={11} className="text-success-ink" />}
            <span className="text-micro font-bold text-success-ink">{event.resolvedAt ? 'Resolved' : 'Reviewed'}</span>
          </div>
        )}

        {/* Bottom-left timestamp + camera */}
        <div className="absolute bottom-2 left-3 right-2 flex items-end justify-between gap-2 pointer-events-none">
          <span className="text-micro font-mono font-bold text-white px-2 py-0.5 rounded-md bg-black/65 backdrop-blur-sm truncate max-w-[60%]">
            <Camera size={10} className="inline -mt-0.5 mr-1" />
            {vm.cameraLabel}
          </span>
          <span className="text-micro font-mono font-bold text-white px-2 py-0.5 rounded-md bg-black/65 backdrop-blur-sm">
            {vm.when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true })}
          </span>
        </div>
      </div>

      <div className="p-3 flex items-start gap-3">
        <div className={`shrink-0 w-9 h-9 rounded-lg flex items-center justify-center ${TONE_BG[vm.tone]} ${TONE_TEXT[vm.tone]}`}>
          <Icon size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <p className={`text-body font-bold truncate ${vm.tone === 'critical' ? 'text-danger-ink' : 'text-fg'}`}>
            {vm.title}
          </p>
          <p className="text-caption font-medium text-fg-muted mt-0.5">
            {vm.confidencePct != null ? `${vm.confidencePct}% match · ` : ''}
            {fmtRel(vm.when)}
          </p>
          {/* Who closed it, or whose job it is. Named, because "resolved" with
              nobody's name beside it is what made the old list unusable as a
              handover: the day shift could not tell what the night shift had
              actually dealt with. */}
          {event.resolvedAt ? (
            <p className="text-caption font-semibold text-success-ink mt-1 truncate">
              Resolved by {event.resolvedByName || 'a colleague'} · {fmtRel(new Date(event.resolvedAt))}
            </p>
          ) : event.assignedTo ? (
            <p className="text-caption font-semibold text-fg-secondary mt-1 truncate">
              <UserPlus size={11} className="inline -mt-0.5 mr-1" />
              {event.assignedToName || 'Assigned'}
            </p>
          ) : null}
        </div>
        <ChevronRight size={14} className="text-fg-disabled group-hover:text-brand transition mt-1" />
      </div>
    </button>
  );
}

// ── Visit card — one person, one visit, N sightings ──────────────────────
//
// Only ever rendered for a group of more than one. A single sighting keeps the
// EventCard it has always had, so nothing about the common row changed.
//
// The three actions apply to EVERY sighting in the visit, because that is what
// the operator means: they dealt with the person, not with one camera's view
// of them. There is no bulk endpoint, so it is one request per sighting fired
// together; a partial failure says so rather than reporting success.

function VisitCard({ group, assignees = [], onOpen, onUpdated }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [assignTo, setAssignTo] = useState('');
  const { lead } = group;
  const vm = lead.vm;
  const Icon = ICONS[vm.iconName] || Activity;

  // Step 6 of the surface rule: only an alert is a task. Read off the event
  // vocabulary and not off this page, so a name moved between surfaces takes
  // its buttons with it.
  const canFinish = surfaceOf(lead.raw?.eventType || lead.raw?.kind || lead.raw?.action) === 'alerts';
  const unresolved = group.members.filter((m) => !m.raw.resolvedAt);
  const unacked = group.members.filter((m) => !m.raw.acknowledgedAt);

  /**
   * Run one write across every sighting that still needs it.
   * @param {string} what      the button that was pressed, for the spinner
   * @param {Array}  targets   the sightings to write to
   * @param {Function} write   id -> Promise of the updated row (or nothing)
   * @param {Function} done    (okCount) -> toast
   */
  const runAll = async (what, targets, write, done) => {
    if (busy || !targets.length) return;
    setBusy(what);
    try {
      const results = await Promise.allSettled(targets.map((m) => write(m.raw.id)));
      const rows = results.filter((r) => r.status === 'fulfilled' && r.value).map((r) => r.value);
      const failed = results.filter((r) => r.status === 'rejected');
      onUpdated?.(rows);
      if (failed.length) {
        // Honest about the split: saying "done" when three of five saved is
        // how a visit ends up half-closed with nobody aware of it.
        toast.error(
          `${targets.length - failed.length} of ${targets.length} sightings saved`,
          failed[0].reason?.response?.data?.message || failed[0].reason?.message,
        );
      } else {
        done(targets.length);
      }
    } finally { setBusy(''); }
  };

  const handleAck = () => runAll('ack', unacked,
    (id) => aiService.acknowledge(id).then(() => ({ id, acknowledgedAt: new Date().toISOString() })),
    (n) => toast.success('Visit reviewed', `${n} sighting${n === 1 ? '' : 's'} marked as reviewed`));

  const handleResolve = () => runAll('resolve', unresolved,
    (id) => aiService.resolveEvent(id, ''),
    (n) => toast.success('Visit resolved', `${n} sighting${n === 1 ? '' : 's'} closed out`));

  const handleAssign = () => {
    if (!assignTo) return;
    const name = assignees.find((a) => a.id === assignTo)?.name;
    return runAll('assign', group.members,
      (id) => aiService.assignEvent(id, assignTo),
      () => toast.success('Visit assigned', name ? `Given to ${name}` : undefined));
  };

  const allResolved = unresolved.length === 0;

  return (
    <div className={`flex flex-col overflow-hidden rounded-xl border bg-surface ${allResolved ? 'border-success-line' : 'border-line'}`}>
      {/* Headline — the sentence an operator reads out */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="group flex items-start gap-3 p-3 text-left transition hover:bg-surface-sunken"
      >
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${TONE_BG[vm.tone]} ${TONE_TEXT[vm.tone]}`}>
          <Icon size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className={`truncate text-body font-bold ${vm.tone === 'critical' ? 'text-danger-ink' : 'text-fg'}`}>
              {group.person || vm.subject}
            </p>
            <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-micro font-bold uppercase tracking-wider ${TONE_BG[vm.tone]} ${TONE_BORDER[vm.tone]} ${TONE_TEXT[vm.tone]}`}>
              {group.count} sightings
            </span>
          </div>
          <p className="mt-0.5 truncate text-caption font-medium text-fg-muted">
            {groupSummary(group, clock)}
          </p>
          {allResolved ? (
            <p className="mt-1 truncate text-caption font-semibold text-success-ink">
              <CheckCheck size={11} className="-mt-0.5 mr-1 inline" />
              Resolved
            </p>
          ) : null}
        </div>
        <ChevronDown
          size={14}
          className={`mt-1 shrink-0 text-fg-disabled transition group-hover:text-brand ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {/* The sightings themselves — one click in, never merged away */}
      {open ? (
        <div className="border-t border-line">
          <ul className="divide-y divide-line">
            {group.members.map((m) => (
              <li key={m.raw.id}>
                <button
                  type="button"
                  onClick={() => onOpen?.(m)}
                  className="flex w-full items-center gap-3 px-3 py-2 text-left transition hover:bg-surface-sunken"
                >
                  <div className="w-20 shrink-0 overflow-hidden rounded-md border border-line">
                    <ThumbnailLoader event={m.raw} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-small font-semibold text-fg">
                      <Camera size={11} className="-mt-0.5 mr-1 inline text-fg-muted" />
                      {m.vm.cameraLabel}
                    </p>
                    <p className="text-caption font-medium text-fg-muted">
                      {clock(m.vm.when)} · {fmtRel(m.vm.when)}
                      {m.raw.resolvedAt ? ` · resolved` : m.raw.acknowledgedAt ? ` · reviewed` : ''}
                    </p>
                  </div>
                  <ChevronRight size={13} className="shrink-0 text-fg-disabled" />
                </button>
              </li>
            ))}
          </ul>

          {/* One action, every sighting in the visit */}
          <div className="grid grid-cols-2 gap-2 border-t border-line p-3">
            <button
              type="button"
              onClick={handleAck}
              disabled={!unacked.length || !!busy}
              className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-surface text-small font-bold text-fg-secondary transition hover:bg-surface-sunken disabled:opacity-40"
            >
              <CheckCircle2 size={14} />
              {busy === 'ack' ? 'Saving…' : unacked.length ? `Review all ${unacked.length}` : 'All reviewed'}
            </button>
            {canFinish ? (
              <button
                type="button"
                onClick={handleResolve}
                disabled={!unresolved.length || !!busy}
                className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-success-line bg-success-soft text-small font-bold text-success-ink transition hover:bg-success-soft/70 disabled:opacity-40"
              >
                <CheckCheck size={14} />
                {busy === 'resolve' ? 'Saving…' : unresolved.length ? `Resolve all ${unresolved.length}` : 'All resolved'}
              </button>
            ) : <span />}
            {canFinish ? (
              <div className="col-span-2 flex items-center gap-2">
                <select
                  value={assignTo}
                  onChange={(e) => setAssignTo(e.target.value)}
                  disabled={!assignees.length || !!busy}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-small font-semibold text-fg-secondary focus:border-brand/50 focus:outline-none focus:ring-2 focus:ring-brand/15 disabled:opacity-40"
                >
                  <option value="">{assignees.length ? 'Assign the visit to…' : 'Nobody to assign to'}</option>
                  {assignees.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                <button
                  type="button"
                  onClick={handleAssign}
                  disabled={!assignTo || !!busy}
                  className="flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-small font-bold text-fg-secondary transition hover:bg-surface-sunken disabled:opacity-40"
                >
                  <UserPlus size={14} />
                  {busy === 'assign' ? 'Saving…' : 'Assign'}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ThumbnailLoader({ event }) {
  // vms_face detections carry the crop as an s3:// uri → stream it straight from
  // MinIO through the byte-relay (synchronous, no fetch). Only fall back to the
  // presigned /events/:id/snapshot path for local ai_events that have no uri.
  const directSrc = aiService.snapshotSrc(event?.snapshot_uri || event?.snapshotUri);
  const [url, setUrl] = useState(directSrc || undefined);
  const [errored, setErr] = useState(false);
  useEffect(() => {
    if (directSrc) { setErr(false); setUrl(directSrc); return; }
    let cancel = false;
    setUrl(undefined);
    aiService.getSnapshotUrl(event.id)
      .then(({ url: u }) => { if (!cancel) setUrl(u || null); })
      .catch(() => { if (!cancel) setErr(true); });
    return () => { cancel = true; };
  }, [event?.id, directSrc]);
  if (errored || url === null) {
    return (
      <div className="aspect-video bg-slate-900 flex items-center justify-center">
        <ImageIcon size={28} className="text-white/25" />
      </div>
    );
  }
  if (url === undefined) return <div className="aspect-video bg-line animate-pulse" />;
  return (
    <div className="aspect-video bg-black overflow-hidden">
      <img src={url} alt="" className="w-full h-full object-cover" loading="lazy" onError={() => setErr(true)} />
    </div>
  );
}

// ── Modal ────────────────────────────────────────────────────────────────────

function EventDetailModal({ event, vm, onClose, onAcknowledged, onViewLive, onOpenRecording, assignees = [] }) {
  const [snapUrl, setSnap] = useState(() => aiService.snapshotSrc(event?.snapshot_uri || event?.snapshotUri));
  const [acking, setAcking] = useState(false);
  const [busy, setBusy] = useState('');          // 'resolve' | 'assign' | ''
  const [note, setNote] = useState('');
  const [assignTo, setAssignTo] = useState('');

  // Resolve and Assign are for a TASK, and only the alert surface carries
  // tasks. An activity row is a record of something that happened: there is
  // nothing to close and nobody to give it to. Read off the event vocabulary
  // rather than off this page, so a name moved between surfaces takes its
  // buttons with it. A camera or NVR row is not an AI event at all.
  const canFinish = !vm.system
    && surfaceOf(event?.eventType || event?.kind || event?.action) === 'alerts';
  useEffect(() => {
    const direct = aiService.snapshotSrc(event?.snapshot_uri || event?.snapshotUri);
    if (direct) { setSnap(direct); return; }
    aiService.getSnapshotUrl(event.id).then(({ url }) => setSnap(url)).catch(() => {});
  }, [event.id]);

  const handleAck = async () => {
    if (event.acknowledgedAt) return;
    setAcking(true);
    try {
      await aiService.acknowledge(event.id);
      onAcknowledged?.({ ...event, acknowledgedAt: new Date().toISOString() });
    } finally { setAcking(false); }
  };

  const handleResolve = async () => {
    if (busy) return;
    setBusy('resolve');
    try {
      // The server answers with the resolution that STANDS, so a second
      // operator closing the same alert sees the first person's name and not
      // their own. Taking the row it returns is what makes that visible.
      const row = await aiService.resolveEvent(event.id, note.trim());
      onAcknowledged?.({ ...event, ...row });
      toast.success('Alert resolved', row.resolvedByName ? `Closed by ${row.resolvedByName}` : undefined);
    } catch (err) {
      toast.error('Could not resolve the alert', err?.response?.data?.message || err?.message);
    } finally { setBusy(''); }
  };

  const handleAssign = async () => {
    if (busy || !assignTo) return;
    setBusy('assign');
    try {
      const row = await aiService.assignEvent(event.id, assignTo);
      onAcknowledged?.({ ...event, ...row });
      toast.success('Alert assigned', row.assignedToName ? `Given to ${row.assignedToName}` : undefined);
    } catch (err) {
      // 422 is the account check: a real person, but not one of ours.
      toast.error('Could not assign the alert', err?.response?.data?.message || err?.message);
    } finally { setBusy(''); }
  };

  const Icon = ICONS[vm.iconName] || Activity;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-surface border border-line rounded-2xl shadow-2xl max-w-5xl w-full overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
        {/* Header — strong tone strip + clear title */}
        <div className={`flex items-center justify-between px-5 py-3.5 border-b border-line ${TONE_BG[vm.tone]}`}>
          <div className="flex items-center gap-3 min-w-0">
            <div className={`shrink-0 w-10 h-10 rounded-lg flex items-center justify-center bg-surface ${TONE_TEXT[vm.tone]} shadow-sm`}>
              <Icon size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-heading font-bold text-fg truncate">{vm.title}</h3>
              <p className="text-small text-fg-secondary mt-0.5">{vm.nounWhen} · {vm.when.toLocaleString()}</p>
            </div>
          </div>
          <button onClick={onClose} className="shrink-0 p-1.5 rounded-md hover:bg-surface/60 text-fg-secondary">
            <X size={18} />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-[2fr_1fr]">
          {/* Snapshot + Enhance button overlay. The Enhance affordance
              sits directly on the image (bottom-right corner) so the
              operator's eye finds it the moment they look at a blurry
              face. Only renders when there's actually a snapshot to
              enhance — no point showing "Enhance this" over a "No
              snapshot" placeholder. */}
          <div className="bg-black flex items-center justify-center min-h-[300px] relative">
            {snapUrl ? (
              <>
                <img src={snapUrl} alt="" className="w-full max-h-[calc(var(--app-vh)*0.6)] object-contain" />
                <div className="absolute bottom-3 right-3">
                  <EnhanceFaceDialog imageUrl={snapUrl}>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-brand hover:bg-brand-hover px-3 py-2 text-small font-bold text-white shadow-lg"
                      title="Clean up this face with CodeFormer + Real-ESRGAN"
                    >
                      <Sparkles size={13} />
                      Enhance face
                    </button>
                  </EnhanceFaceDialog>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center gap-2 text-fg-disabled">
                <ImageIcon size={36} className="text-white/30" />
                <span className="text-small">No snapshot</span>
              </div>
            )}
          </div>

          {/* Side panel */}
          <div className="p-5 space-y-3 border-t md:border-t-0 md:border-l border-line">
            <Detail icon={UserCheck} label="Person"     value={vm.subject} />
            <Detail icon={Camera}    label="Camera"     value={vm.cameraLabel} />
            <Detail icon={Clock}     label="When"       value={vm.when.toLocaleString()} />
            {vm.confidencePct != null && (
              <Detail icon={Activity} label="Confidence" value={`${vm.confidencePct}%`} />
            )}
            {event.bbox && (
              <Detail icon={Activity} label="Bounding box" value={event.bbox.map((v) => Math.round(v)).join(', ')} mono />
            )}
            {event.acknowledgedAt && (
              <div className="flex items-center gap-2 text-small text-success-ink bg-success-soft px-3 py-2 rounded-lg border border-success-line">
                <CheckCircle2 size={14} />
                Reviewed at {new Date(event.acknowledgedAt).toLocaleString()}
                {event.acknowledgedByName ? ` by ${event.acknowledgedByName}` : ''}
              </div>
            )}
            {event.resolvedAt && (
              <div className="flex flex-col gap-1 text-small text-success-ink bg-success-soft px-3 py-2 rounded-lg border border-success-line">
                <span className="flex items-center gap-2 font-bold">
                  <CheckCheck size={14} />
                  Resolved by {event.resolvedByName || 'a colleague'}
                </span>
                <span>{new Date(event.resolvedAt).toLocaleString()}</span>
                {event.payload?.resolutionNote ? (
                  <span className="text-fg-secondary">“{event.payload.resolutionNote}”</span>
                ) : null}
              </div>
            )}
            {!event.resolvedAt && event.assignedTo && (
              <div className="flex items-center gap-2 text-small text-fg-secondary bg-surface-sunken px-3 py-2 rounded-lg border border-line">
                <UserPlus size={14} />
                Assigned to {event.assignedToName || 'a colleague'}
                {event.assignedAt ? ` · ${new Date(event.assignedAt).toLocaleString()}` : ''}
              </div>
            )}

            <div className="pt-3 border-t border-line grid grid-cols-2 gap-2">
              <button
                onClick={() => onViewLive?.(event.monitorId)}
                disabled={!event.monitorId}
                className="flex items-center justify-center gap-1.5 h-9 rounded-lg bg-surface border border-line hover:bg-surface-sunken text-small font-bold text-fg-secondary disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Eye size={14} /> View Live
              </button>
              <button
                onClick={() => onOpenRecording?.(event.monitorId)}
                disabled={!event.monitorId}
                className="flex items-center justify-center gap-1.5 h-9 rounded-lg bg-surface border border-line hover:bg-surface-sunken text-small font-bold text-fg-secondary disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <PlayCircle size={14} /> Open Clip
              </button>
              <button
                onClick={handleAck}
                disabled={!!event.acknowledgedAt || acking}
                className="col-span-2 flex items-center justify-center gap-1.5 h-9 rounded-lg bg-brand hover:bg-brand-hover text-white text-small font-bold disabled:bg-line disabled:text-fg-muted"
              >
                <CheckCircle2 size={14} />
                {event.acknowledgedAt ? 'Already reviewed' : acking ? 'Saving…' : 'Mark as reviewed'}
              </button>

              {/* Taking the alert, and finishing it. Only on the alert
                  surface — an activity row has nothing to close. */}
              {canFinish ? (
                <>
                  <div className="col-span-2 flex items-center gap-2">
                    <select
                      value={assignTo}
                      onChange={(e) => setAssignTo(e.target.value)}
                      disabled={!assignees.length || !!busy}
                      className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-small font-semibold text-fg-secondary focus:border-brand/50 focus:outline-none focus:ring-2 focus:ring-brand/15 disabled:opacity-40"
                    >
                      <option value="">
                        {assignees.length ? 'Assign to…' : 'Nobody to assign to'}
                      </option>
                      {assignees.map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                    </select>
                    <button
                      onClick={handleAssign}
                      disabled={!assignTo || !!busy}
                      className="flex shrink-0 items-center justify-center gap-1.5 h-9 rounded-lg bg-surface border border-line hover:bg-surface-sunken px-3 text-small font-bold text-fg-secondary disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <UserPlus size={14} />
                      {busy === 'assign' ? 'Saving…' : 'Assign'}
                    </button>
                  </div>

                  {!event.resolvedAt ? (
                    <>
                      <textarea
                        value={note}
                        onChange={(e) => setNote(e.target.value.slice(0, 500))}
                        rows={2}
                        placeholder="What was done? (optional)"
                        className="col-span-2 rounded-lg border border-line bg-surface px-3 py-2 text-small text-fg placeholder:text-fg-subtle focus:border-brand/50 focus:outline-none focus:ring-2 focus:ring-brand/15"
                      />
                      {/* The ceiling is the API's, stated here so the operator
                          finds it before the request does. */}
                      <p className="col-span-2 -mt-1 text-right text-micro font-medium text-fg-subtle">
                        {note.length}/500
                      </p>
                      <button
                        onClick={handleResolve}
                        disabled={!!busy}
                        className="col-span-2 flex items-center justify-center gap-1.5 h-9 rounded-lg bg-success-soft border border-success-line hover:bg-success-soft/70 text-success-ink text-small font-bold disabled:opacity-40"
                      >
                        <CheckCheck size={14} />
                        {busy === 'resolve' ? 'Saving…' : 'Resolve'}
                      </button>
                    </>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Detail({ icon: Icon, label, value, mono }) {
  return (
    <div className="flex items-start gap-2.5">
      <div className="shrink-0 w-7 h-7 rounded-md bg-surface-muted flex items-center justify-center text-fg-muted mt-0.5">
        <Icon size={13} />
      </div>
      <div className="min-w-0">
        <p className="text-micro font-bold uppercase tracking-wider text-fg-muted">{label}</p>
        <p className={`text-body font-semibold text-fg truncate ${mono ? 'font-mono' : ''}`}>{value}</p>
      </div>
    </div>
  );
}

// ── States ──────────────────────────────────────────────────────────────────

function ErrorState({ message, onRetry }) {
  return (
    <div className="bg-surface rounded-xl border border-danger-line p-8 text-center">
      <div className="w-12 h-12 mx-auto rounded-full bg-danger-soft flex items-center justify-center text-danger-ink mb-3">
        <AlertTriangle size={20} />
      </div>
      <p className="text-body font-bold text-fg">Couldn't load activity</p>
      <p className="text-small text-fg-muted mt-1">{message}</p>
      <button onClick={onRetry} className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand px-4 text-small font-bold text-white">
        <RefreshCw size={13} /> Try again
      </button>
    </div>
  );
}

function EmptyState({ filter, aiOn }) {
  const msg = filter === 'open'       ? 'Nothing open. Every alert has been closed out.'
            : filter === 'mine'       ? 'Nothing is assigned to you.'
            : filter === 'resolved'   ? 'Nothing has been closed out yet.'
            : filter === 'system'     ? 'No camera or NVR outages. All clear.'
            : filter === 'watchlist'  ? 'No watchlist alerts. All clear.'
            : filter === 'unknown'    ? 'No strangers detected.'
            : filter === 'recognised' ? 'Nobody from the gallery seen yet.'
            : filter === 'needsReview'? 'Nothing needs your attention right now.'
            : aiOn ? 'No activity in the visible window.' : 'No camera or NVR outages in the last 7 days.';
  return (
    <div className="bg-surface rounded-xl border border-line p-12 text-center">
      <div className="w-14 h-14 mx-auto rounded-full bg-success-soft flex items-center justify-center text-success-ink mb-3">
        <CheckCircle2 size={24} />
      </div>
      <p className="text-heading font-bold text-fg">{msg}</p>
      <p className="text-body text-fg-muted mt-1">{aiOn
        ? 'Alerts appear here automatically as cameras go offline or the AI sees activity.'
        : 'Alerts appear here automatically when a camera or NVR goes offline.'}</p>
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="bg-surface border border-line rounded-xl overflow-hidden animate-pulse">
          <div className="aspect-video bg-line" />
          <div className="p-3 flex gap-3">
            <div className="w-9 h-9 rounded-lg bg-line" />
            <div className="flex-1 space-y-2">
              <div className="h-3 bg-line rounded w-3/4" />
              <div className="h-2.5 bg-line rounded w-1/2" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function fmtRel(d) {
  const sec = (Date.now() - d.getTime()) / 1000;
  if (sec < 60)    return 'just now';
  if (sec < 3600)  return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}
