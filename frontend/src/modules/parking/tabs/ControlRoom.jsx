/**
 * Control room — the screen on the control-room wall, read top to bottom:
 *
 *   1. what the AI agent is doing right now (a flow, with live numbers)
 *   2. four headline numbers (how full, what needs a person, how fast, done)
 *   3. the car park as a picture: side view of the levels + the floor plan of
 *      the picked level, with the flagged vehicles marked on it
 *   4. the work: what needs action, the day so far, the agent's log
 */
import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Accessibility, AlertTriangle, ArrowDownLeft, ArrowUpRight, Bell, Bot, Box, Camera, CheckCircle2, ChevronRight, Clock,
  Film, Layers, Map as MapIcon, ScanSearch, ShieldCheck, Ticket, Timer, UserRound, Zap,
} from 'lucide-react';
import { cn } from '@/core/lib/utils';
import {
  EVIDENCE, LEVELS, OPERATORS, PRIORITY_ORDER, SITE, ZONE_RULES, ticketLabel, typeOf,
} from '../parking-data';
import { useParkingStore } from '../useParkingStore';
import { Avatar, Panel, PriorityPill, clockTime, fmtClock, useNow } from '../parking-bits';
import { BuildingStack, CalmArt, DayCurve, FloorPlan, RingGauge } from '../parking-art';
import { buildInsights, forecastLevels, guidanceFor } from '../parking-intel';
import { AiChip, Plate, timeAgo } from '../parking-bits';

const ago = (at, now) => { const s = Math.max(0, Math.round((now - at) / 1000)); return s < 60 ? `${s}s ago` : timeAgo(at, now); };
import { useSearchParams } from 'react-router-dom';
import Garage3D from '../Garage3D';
import LevelInside3D from '../LevelInside3D';
import { Btn, CountUp, LiveDot, Seg } from '../parking-ui';

const OPEN = ['open', 'acknowledged', 'in_progress'];

export default function ControlRoom({ onVehicle }) {
  const now = useNow(1000);
  const tickets = useParkingStore((s) => s.tickets);
  const occupancy = useParkingStore((s) => s.occupancy);
  const agentLog = useParkingStore((s) => s.agentLog);
  const onShift = useParkingStore((s) => s.onShift);
  const tracked = useParkingStore((s) => s.tracked);
  const detecting = useParkingStore((s) => s.detecting);
  const setOpenId = useParkingStore((s) => s.setOpenId);
  const guidance = useParkingStore((s) => s.guidance);
  const [level, setLevel] = useState('P1');
  const [view, setView] = useState('3d');
  const [noGl, setNoGl] = useState(false);
  const show3d = view === '3d' && !noGl;
  const [inner, setInner] = useState('inside');
  const [noGlInside, setNoGlInside] = useState(false);
  const showInside = inner === 'inside' && !noGlInside;
  const openShare = useParkingStore((s) => s.openShare);

  const totals = useMemo(() => {
    let occ = 0; let two = 0;
    for (const l of LEVELS) { occ += occupancy[l.code].occ; two += occupancy[l.code].two; }
    return { occ, free: SITE.carBays - occ, two };
  }, [occupancy]);

  const open = tickets.filter((t) => OPEN.includes(t.status));
  const waiting = open.filter((t) => t.status === 'open');
  const overdue = waiting.filter((t) => now > t.slaDueAt).length;
  const doneToday = tickets.filter((t) => t.status === 'resolved' || t.status === 'false_alarm');
  const falseAlarms = doneToday.filter((t) => t.status === 'false_alarm').length;
  const acked = tickets.filter((t) => t.ackAt);
  const avgAck = acked.length ? Math.round(acked.reduce((s, t) => s + (t.ackAt - t.createdAt), 0) / acked.length / 60000 * 10) / 10 : 0;
  const slaPct = acked.length ? Math.round((acked.filter((t) => t.ackAt <= t.slaDueAt).length / acked.length) * 100) : 100;
  const pct = Math.round((totals.occ / SITE.carBays) * 100);
  const agentTickets = tickets.filter((t) => t.source === 'AI agent');

  const openByLevel = useMemo(() => {
    const m = {};
    for (const t of tickets) if (OPEN.includes(t.status)) m[t.level] = (m[t.level] || 0) + 1;
    return m;
  }, [tickets]);

  const queue = [...open].sort((a, b) =>
    (PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]) || (a.slaDueAt - b.slaDueAt));

  const fullIn = useMemo(() => Object.fromEntries(forecastLevels(occupancy).map((x) => [x.code, x.mins])), [occupancy]);

  const lv = LEVELS.find((l) => l.code === level);
  const lvOcc = occupancy[level].occ;
  const lvOpen = open.filter((t) => t.level === level);

  return (
    <div className="flex flex-col gap-4">
      <AgentFlow
        detecting={detecting}
        steps={[
          { Icon: Camera, k: 'Cameras watching', v: SITE.cameras.toLocaleString('en-IN') },
          { Icon: ScanSearch, k: 'Vehicles tracked now', v: tracked.toLocaleString('en-IN') },
          { Icon: Timer, k: 'Zones with a rule', v: ZONE_RULES.reduce((s, r) => s + (r.ticket ? r.zones : 0), 0).toLocaleString('en-IN') },
          { Icon: Film, k: 'Evidence files today', v: agentTickets.filter((t) => t.scene).length * 3 },
          { Icon: Ticket, k: 'Tickets opened today', v: tickets.length, hot: true },
          { Icon: Bell, k: 'People notified', v: tickets.length + tickets.filter((t) => t.escalation).length },
        ]}
      />

      <AiSuggests />

      {/* headline numbers */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile>
          <RingGauge pct={pct}>
            <span className="text-[17px] font-extrabold leading-none tabular-nums text-fg"><CountUp value={pct} />%</span>
            <span className="text-[9.5px] font-medium text-fg-subtle">full</span>
          </RingGauge>
          <div className="min-w-0">
            <p className="text-caption font-medium text-fg-muted">Free car bays</p>
            <p className="mt-0.5 text-[28px] font-extrabold leading-none tracking-tight tabular-nums text-fg"><CountUp value={totals.free} /></p>
            <p className="mt-1.5 text-caption text-fg-subtle">of {SITE.carBays.toLocaleString('en-IN')} · {SITE.twoWheelerZones - totals.two} two-wheeler zones free</p>
          </div>
        </Tile>
        <Tile tone={overdue ? 'crit' : null}>
          <IconBadge Icon={AlertTriangle} tone={overdue ? 'crit' : open.length ? 'warn' : 'ok'} />
          <div className="min-w-0">
            <p className="text-caption font-medium text-fg-muted">Needs a person</p>
            <p className={cn('mt-0.5 text-[28px] font-extrabold leading-none tracking-tight tabular-nums', overdue ? 'text-danger-ink' : 'text-fg')}>{open.length}</p>
            <p className={cn('mt-1.5 text-caption', overdue ? 'font-semibold text-danger-ink' : 'text-fg-subtle')}>
              {overdue ? `${overdue} past the deadline, escalated` : `${waiting.length} not yet picked up`}
            </p>
          </div>
        </Tile>
        <Tile>
          <IconBadge Icon={Clock} />
          <div className="min-w-0 flex-1">
            <p className="text-caption font-medium text-fg-muted">Picked up in</p>
            <p className="mt-0.5 text-[28px] font-extrabold leading-none tracking-tight tabular-nums text-fg">{avgAck}<span className="ml-1 text-body font-semibold text-fg-muted">min avg</span></p>
            <div className="mt-2 flex items-center gap-2">
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-muted">
                <span className="block h-full rounded-full bg-fg" style={{ width: `${slaPct}%` }} />
              </span>
              <span className="text-caption tabular-nums text-fg-subtle">{slaPct}% on time</span>
            </div>
          </div>
        </Tile>
        <Tile>
          <IconBadge Icon={CheckCircle2} />
          <div className="min-w-0">
            <p className="text-caption font-medium text-fg-muted">Closed today</p>
            <p className="mt-0.5 text-[28px] font-extrabold leading-none tracking-tight tabular-nums text-fg">{doneToday.length}</p>
            <p className="mt-1.5 text-caption text-fg-subtle">{falseAlarms} false alarm{falseAlarms === 1 ? '' : 's'} · fed back to the AI</p>
          </div>
        </Tile>
      </div>

      {/* the car park as a picture */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)]">
        <Panel
          title="The building, live"
          subtitle={show3d ? 'Cars move as bays fill and empty · drag to turn, click a level to go inside' : 'Each row is a level · click one to see its floor plan'}
          actions={(
            <>
              {guidance ? <span className="hidden items-center gap-1 rounded-full bg-fg px-2 py-0.5 text-[10.5px] font-semibold text-surface 2xl:inline-flex" title="Entry signs, kiosks and the driver app">Signs → {guidance.to.join(', ')}</span> : null}
              <Seg
                label="Building view"
                value={show3d ? '3d' : 'flat'}
                onChange={setView}
                options={[{ id: '3d', label: '3D', Icon: Box, title: 'Live 3D view' }, { id: 'flat', label: 'Diagram', Icon: Layers, title: 'Side-view diagram' }]}
              />
            </>
          )}
        >
          {show3d ? (
            <div className="p-2">
              <Garage3D
                className="h-[26rem] xl:h-[30rem]"
                occupancy={occupancy}
                openByLevel={openByLevel}
                selected={level}
                onSelect={setLevel}
                fullIn={fullIn}
                onFail={() => setNoGl(true)}
              />
            </div>
          ) : (
            <div className="px-3 pb-2 pt-3">
              <BuildingStack occupancy={occupancy} openByLevel={openByLevel} selected={level} onSelect={setLevel} fullIn={fullIn} />
            </div>
          )}
          <Legend className="border-t border-line-subtle px-4 py-2.5" items={[
            ['car', 'Taken'], ['free', 'Free (bay light green)'], ['ticket', 'Flagged / open tickets'],
          ]} />
        </Panel>

        <Panel
          title={`${lv.code} · ${lv.name}${showInside ? ' · inside' : ''}`}
          subtitle={showInside
            ? `${lv.carBays - lvOcc} of ${lv.carBays} bays free · click a car for its plate, bay and tickets`
            : `${lv.carBays - lvOcc} of ${lv.carBays} bays free · ${lv.cameras} cameras · ${lvOpen.length ? `${lvOpen.length} vehicle${lvOpen.length > 1 ? 's' : ''} flagged, click to open` : 'nothing flagged'}`}
          actions={(
            <>
              <div className={cn('pk-scroll hidden max-w-[24rem] gap-1 overflow-x-auto pb-0.5', !showInside && 'lg:flex')}>
                {LEVELS.map((l) => (
                  <button key={l.code} type="button" onClick={() => setLevel(l.code)}
                    className={cn('relative h-7 min-w-[2.4rem] shrink-0 rounded-md px-2 text-caption font-bold transition',
                      level === l.code ? 'bg-fg text-surface shadow-sm' : 'bg-surface-sunken text-fg-muted ring-1 ring-inset ring-line hover:text-fg')}>
                    {l.code}
                    {openByLevel[l.code] ? <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-danger ring-2 ring-surface" /> : null}
                  </button>
                ))}
              </div>
              <Seg
                label="Level view"
                value={showInside ? 'inside' : 'plan'}
                onChange={setInner}
                options={[{ id: 'inside', label: 'Inside 3D', Icon: Box, title: 'Walk the level in 3D' }, { id: 'plan', label: 'Plan', Icon: MapIcon, title: 'Floor plan from above' }]}
              />
            </>
          )}
        >
          {showInside ? (
            <div className="p-2">
              <LevelInside3D
                className="h-[26rem] xl:h-[30rem]"
                level={level}
                occ={lvOcc}
                tickets={lvOpen}
                levelChips
                openByLevel={openByLevel}
                onLevel={setLevel}
                onOpenTicket={setOpenId}
                onVehicle={onVehicle}
                onShare={openShare}
                onFail={() => setNoGlInside(true)}
              />
            </div>
          ) : (
            <>
              <div className="px-3 pt-3">
                <FloorPlan level={level} occ={lvOcc} tickets={lvOpen} onOpen={setOpenId} />
              </div>
              <Legend className="px-4 py-2.5" items={[
                ['topcar', 'Parked car'], ['free', 'Free bay (bay light green)'], ['flag', 'Flagged by the AI'], ['cam', 'Camera'], ['ev', 'EV charging'], ['acc', 'Accessible'],
              ]} />
            </>
          )}
        </Panel>
      </div>

      {/* the work */}
      <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        <Panel
          title="Needs action"
          subtitle="Most urgent first · the bar is time left to pick it up"
          actions={<span className="rounded-full bg-surface-muted px-2 py-0.5 text-caption font-semibold text-fg-muted">{queue.length}</span>}
        >
          <div className="pk-scroll max-h-[26rem] overflow-auto p-2">
            {queue.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
                <CalmArt className="h-20 w-36" />
                <p className="text-small font-semibold text-fg">All clear</p>
                <p className="text-caption text-fg-muted">The agent is watching every camera.</p>
              </div>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {queue.map((t) => <QueueCard key={t.id} t={t} now={now} onOpen={() => setOpenId(t.id)} />)}
              </ul>
            )}
          </div>
          <div className="flex items-center gap-2 border-t border-line-subtle px-4 py-2.5">
            <span className="text-caption font-medium text-fg-muted">On shift</span>
            <div className="flex -space-x-1.5">
              {OPERATORS.filter((o) => onShift[o.id]).map((o) => (
                <span key={o.id} title={`${o.name} · ${o.role} · ${open.filter((t) => t.assignee === o.id).length} open`}>
                  <Avatar id={o.id} size="h-7 w-7 ring-2 ring-surface" />
                </span>
              ))}
            </div>
          </div>
        </Panel>

        <GateFeed onVehicle={onVehicle} inside={totals.occ + totals.two} />

        <AgentFeed log={agentLog} className="lg:col-span-2 2xl:col-span-1" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title="Today so far" subtitle="Solid: how full it has been (sample) · dashed: the AI's forecast to midnight">
          <div className="px-3 pb-2 pt-3">
            <DayCurve nowPct={pct} />
          </div>
        </Panel>
        <Panel title="Tickets by reason" subtitle="Everything the agent and the team opened today">
          <TypeBars tickets={tickets} />
        </Panel>
      </div>
    </div>
  );
}

/* ───────────────────────────── pieces ───────────────────────────── */

/** Live ANPR reads at the barriers — a new row every few seconds. */
function GateFeed({ onVehicle, inside }) {
  const feed = useParkingStore((s) => s.gateFeed);
  const ins = useParkingStore((s) => s.entriesToday);
  const outs = useParkingStore((s) => s.exitsToday);
  const now = useNow(1000);
  const [dir, setDir] = useState('all');
  const rows = feed.filter((r) => dir === 'all' || r.dir === dir).slice(0, 14);
  return (
    <Panel
      title="Live at the gates"
      subtitle="Number-plate cameras on every barrier · click a plate for its journey"
      actions={(
        <Seg
          label="Direction"
          value={dir}
          onChange={setDir}
          options={[{ id: 'all', label: 'All' }, { id: 'in', label: 'In' }, { id: 'out', label: 'Out' }]}
        />
      )}
    >
      <div className="grid grid-cols-3 divide-x divide-line-subtle border-b border-line-subtle text-center">
        {[
          ['In today', ins, ArrowDownLeft],
          ['Out today', outs, ArrowUpRight],
          ['Parked now', inside, Layers],
        ].map(([k, v, Ic]) => (
          <div key={k} className="px-2 py-2.5">
            <p className="flex items-center justify-center gap-1 text-[10.5px] font-medium text-fg-muted"><Ic className="h-3 w-3" strokeWidth={2.4} />{k}</p>
            <p className="mt-0.5 text-[18px] font-extrabold leading-none tabular-nums text-fg"><CountUp value={v} /></p>
          </div>
        ))}
      </div>
      <ul className="pk-scroll max-h-[22.5rem] overflow-auto px-2 py-2">
        <AnimatePresence initial={false}>
          {rows.map((r) => (
            <motion.li
              key={r.id}
              layout
              initial={{ opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
            >
              <button
                type="button"
                onClick={() => onVehicle?.(r.plate)}
                className={cn('flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-surface-sunken', now - r.at < 2500 && 'pk-arrive')}
              >
                <span className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-full', r.dir === 'in' ? 'bg-surface-muted text-fg-secondary' : 'bg-surface-sunken text-fg-subtle ring-1 ring-inset ring-line')} title={r.dir === 'in' ? 'Entered' : 'Left'}>
                  {r.dir === 'in' ? <ArrowDownLeft className="h-3.5 w-3.5" strokeWidth={2.4} /> : <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={2.4} />}
                </span>
                <Plate plate={r.plate} flagged={r.past > 0} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[11.5px] font-medium text-fg-secondary">{r.kind} · {r.gate}</span>
                  <span className="block truncate text-[10.5px] tabular-nums text-fg-subtle">
                    {r.dir === 'in' ? `→ ${r.level}` : 'exit'} · read {r.conf}%
                  </span>
                </span>
                {r.past ? (
                  <span className="shrink-0 rounded-full bg-warning-soft px-1.5 py-0.5 text-[10px] font-semibold text-warning-ink" title="Earlier violations in the last 30 days">{r.past} before</span>
                ) : null}
                <span className="w-14 shrink-0 text-right text-[10.5px] tabular-nums text-fg-subtle">{ago(r.at, now)}</span>
              </button>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </Panel>
  );
}

/** The agent's top suggestions, each one click from done. */
function AiSuggests() {
  const tickets = useParkingStore((s) => s.tickets);
  const occupancy = useParkingStore((s) => s.occupancy);
  const onShift = useParkingStore((s) => s.onShift);
  const guidance = useParkingStore((s) => s.guidance);
  const flagged = useParkingStore((s) => s.flaggedPlates);
  const applyGuidance = useParkingStore((s) => s.applyGuidance);
  const flagPlate = useParkingStore((s) => s.flagPlate);
  const [, setParams] = useSearchParams();
  const ins = useMemo(() => buildInsights({ tickets, occupancy, onShift }), [tickets, occupancy, onShift])
    .filter((x) => x.action && ['guidance', 'flag'].includes(x.action.kind)).slice(0, 2);
  const g = guidanceFor(occupancy);
  const goInsights = () => setParams((p) => { const n = new URLSearchParams(p); n.set('tab', 'insights'); return n; }, { replace: true });
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-2 shadow-sm lg:flex-row lg:items-stretch">
      <div className="flex items-center gap-2 px-2 lg:w-40 lg:shrink-0">
        <AiChip>AI suggests</AiChip>
      </div>
      {ins.map((x) => {
        const done = (x.action.kind === 'guidance' && guidance && guidance.to.join() === g.to.join()) || (x.action.kind === 'flag' && flagged[x.action.plate]);
        return (
          <div key={x.id} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg bg-surface-sunken px-3 py-2">
            <span className={cn('h-2 w-2 shrink-0 rounded-full', x.tone === 'crit' ? 'bg-danger' : 'bg-warning')} />
            <p className="min-w-0 flex-1 truncate text-small font-medium text-fg" title={`${x.title}. ${x.detail}`}>{x.title}</p>
            <Btn size="sm" variant={done ? 'ghost' : 'primary'} disabled={!!done} Icon={done ? CheckCircle2 : undefined}
              onClick={() => (x.action.kind === 'guidance' ? applyGuidance(g.to) : flagPlate(x.action.plate))}>
              {done ? 'Done' : x.action.label}
            </Btn>
          </div>
        );
      })}
      <Btn variant="ghost" size="sm" className="self-center" onClick={goInsights} iconRight={<ChevronRight className="h-3.5 w-3.5" />}>
        All insights
      </Btn>
    </section>
  );
}

function Tile({ children, tone }) {
  return (
    <div className={cn('flex items-center gap-4 rounded-xl border bg-surface p-4 shadow-sm',
      tone === 'crit' ? 'border-danger-line' : 'border-line')}>
      {children}
    </div>
  );
}

function IconBadge({ Icon, tone }) {
  const cls = tone === 'crit' ? 'bg-danger-soft text-danger-ink'
    : tone === 'warn' ? 'bg-warning-soft text-warning-ink'
      : 'bg-surface-muted text-fg-secondary';
  return (
    <span className={cn('flex h-[76px] w-[76px] shrink-0 items-center justify-center rounded-full', cls)}>
      <Icon className="h-7 w-7" strokeWidth={1.75} />
    </span>
  );
}

function AgentFlow({ steps, detecting }) {
  return (
    <section className="overflow-hidden rounded-xl border border-line bg-surface shadow-sm">
      <div className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center">
        <div className="flex shrink-0 items-center gap-3 lg:w-56">
          <span className="relative flex h-11 w-11 items-center justify-center rounded-xl bg-fg text-surface">
            <Bot className="h-5 w-5" strokeWidth={2} />
            <span className="absolute -right-0.5 -top-0.5 flex h-3 w-3">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-60" />
              <span className="relative inline-flex h-3 w-3 rounded-full bg-success ring-2 ring-surface" />
            </span>
          </span>
          <div className="min-w-0">
            <p className="text-small font-bold text-fg">AI agent is watching</p>
            <p className="text-caption text-fg-muted">{detecting ? 'Checking a possible violation…' : 'Every camera, every second'}</p>
          </div>
        </div>
        <ol className="flex flex-1 flex-wrap items-stretch gap-y-2">
          {steps.map((s, i) => (
            <li key={s.k} className="flex min-w-[9.5rem] flex-1 items-center">
              <div className={cn('flex flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 transition',
                s.hot && detecting ? 'bg-brand-soft' : '')}>
                <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
                  s.hot && detecting ? 'bg-brand text-white' : 'bg-surface-muted text-fg-secondary')}>
                  <s.Icon className="h-4 w-4" strokeWidth={2} />
                </span>
                <span className="min-w-0">
                  <span className="block text-[17px] font-extrabold leading-none tabular-nums text-fg">{s.v}</span>
                  <span className="mt-0.5 block truncate text-[10.5px] text-fg-muted">{s.k}</span>
                </span>
              </div>
              {i < steps.length - 1 ? <ChevronRight className="mx-0.5 hidden h-4 w-4 shrink-0 text-fg-subtle sm:block" /> : null}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function QueueCard({ t, now, onOpen }) {
  const ev = t.scene ? EVIDENCE[t.scene] : null;
  const total = t.slaMin * 60;
  const left = Math.round((t.slaDueAt - now) / 1000);
  const picked = t.status !== 'open';
  const late = !picked && left <= 0;
  const frac = picked ? 1 : Math.max(0, Math.min(1, left / total));
  const edge = t.priority === 'critical' || t.priority === 'high' ? 'before:bg-danger' : t.priority === 'medium' ? 'before:bg-warning' : 'before:bg-line-strong';
  return (
    <li>
      <button type="button" onClick={onOpen}
        className={cn('relative flex w-full gap-3 overflow-hidden rounded-lg border border-line bg-surface p-2 pl-3 text-left transition hover:border-line-strong hover:shadow-sm',
          'before:absolute before:inset-y-0 before:left-0 before:w-1', edge, t.fresh && 'bg-danger-soft/40')}>
        {ev ? (
          <img src={ev.image} alt="" className="h-14 w-20 shrink-0 rounded-md object-cover ring-1 ring-line" />
        ) : (
          <span className="flex h-14 w-20 shrink-0 items-center justify-center rounded-md bg-surface-muted ring-1 ring-line">
            <UserRound className="h-5 w-5 text-fg-subtle" />
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-small font-bold text-fg">{typeOf(t.type).label}</span>
            <PriorityPill priority={t.priority} />
          </span>
          <span className="truncate text-caption text-fg-muted">{t.level} · {t.zone}</span>
          <span className="mt-auto flex items-center gap-2 pt-1">
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-muted">
              <span className={cn('block h-full rounded-full transition-all duration-1000',
                picked ? 'bg-fg-subtle' : late ? 'bg-danger' : frac < 0.5 ? 'bg-warning' : 'bg-fg')}
              style={{ width: `${late ? 100 : frac * 100}%` }} />
            </span>
            <span className={cn('shrink-0 text-[10.5px] font-semibold tabular-nums',
              late ? 'text-danger-ink' : picked ? 'text-fg-muted' : frac < 0.5 ? 'text-warning-ink' : 'text-fg-secondary')}>
              {picked ? (t.status === 'in_progress' ? 'On the way' : 'Picked up') : late ? `Late ${fmtClock(-left)}` : `${fmtClock(left)} left`}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end justify-between">
          <span className="text-[10.5px] font-semibold tabular-nums text-fg-subtle">{ticketLabel(t.number)}</span>
          <Avatar id={t.assignee} size="h-6 w-6" />
        </span>
      </button>
    </li>
  );
}

function TypeBars({ tickets }) {
  const rows = useMemo(() => {
    const m = new Map();
    for (const t of tickets) m.set(t.type, (m.get(t.type) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [tickets]);
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return (
    <div className="px-4 py-4">
      <ul className="flex flex-col gap-2.5">
        {rows.map(([type, n]) => (
          <li key={type} className="grid grid-cols-[8.5rem_minmax(0,1fr)_1.5rem] items-center gap-2" title={`${typeOf(type).label}: ${n} today`}>
            <span className="truncate text-caption text-fg-secondary">{typeOf(type).label}</span>
            <span className="h-2.5 overflow-hidden rounded-r-[4px] bg-surface-muted">
              <span className="block h-full rounded-r-[4px] bg-fg-muted" style={{ width: `${(n / max) * 100}%` }} />
            </span>
            <span className="text-right text-caption font-semibold tabular-nums text-fg">{n}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Legend({ items, className }) {
  const swatch = {
    car: <svg viewBox="0 0 24 12" className="h-3 w-6"><path d="M1 9 V6.2 Q1.4 4.8 4.4 4.3 L7.6 1.4 Q8.6 .6 10.2 .6 H14.6 Q16.2 .6 17.4 1.8 L19.6 4.2 Q22 4.7 22.4 6.4 V9 Z" fill="#94A3B8" /><circle cx="6" cy="9.3" r="2" fill="var(--text-primary)" /><circle cx="17.4" cy="9.3" r="2" fill="var(--text-primary)" /></svg>,
    topcar: <span className="h-4 w-2.5 rounded-[3px] bg-[#94A3B8]" />,
    free: <span className="relative h-3.5 w-3.5 rounded-sm border border-success bg-success-soft"><span className="absolute left-1/2 top-0.5 h-1 w-1 -translate-x-1/2 rounded-full bg-success" /></span>,
    ticket: <span className="h-3.5 w-3.5 rounded-full bg-danger" />,
    flag: <span className="h-3.5 w-3.5 rounded-sm border-2 border-danger bg-danger-soft" />,
    cam: <span className="h-3 w-3 rounded-full border-[1.6px] border-fg-secondary bg-surface" />,
    ev: <Zap className="h-3.5 w-3.5 text-fg-muted" fill="currentColor" />,
    acc: <Accessibility className="h-3.5 w-3.5 text-fg-muted" />,
  };
  return (
    <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-1.5', className)}>
      {items.map(([k, label]) => (
        <span key={k} className="inline-flex items-center gap-1.5 text-caption text-fg-muted">{swatch[k]}{label}</span>
      ))}
    </div>
  );
}

const KIND = {
  info: { Icon: Camera, cls: 'bg-surface-muted text-fg-subtle' },
  detect: { Icon: Zap, cls: 'bg-warning-soft text-warning-ink' },
  evidence: { Icon: Film, cls: 'bg-surface-muted text-fg-secondary' },
  ticket: { Icon: Ticket, cls: 'bg-danger-soft text-danger-ink' },
  notify: { Icon: Bell, cls: 'bg-surface-muted text-fg-secondary' },
  warn: { Icon: AlertTriangle, cls: 'bg-danger-soft text-danger-ink' },
  ok: { Icon: ShieldCheck, cls: 'bg-success-soft text-success-ink' },
};

export function AgentFeed({ log, max = 12, title = 'What the agent just did', className }) {
  const setOpenId = useParkingStore((s) => s.setOpenId);
  const items = log.slice(0, max);
  return (
    <Panel
      className={className}
      title={title}
      subtitle="Spotted → evidence → ticket → person notified"
      actions={(
        <span className="inline-flex items-center gap-1.5 text-caption font-semibold text-success-ink">
          <LiveDot />
          Live
        </span>
      )}
    >
      <ol className="pk-scroll max-h-[30rem] overflow-auto px-4 py-3">
        {items.length === 0 ? (
          <li className="flex items-center gap-2 py-4 text-small text-fg-muted"><Bot className="h-4 w-4" />Starting the agent…</li>
        ) : items.map((e, i) => {
          const k = KIND[e.kind] || KIND.info;
          const Row = e.ticketId ? 'button' : 'div';
          return (
            <li key={e.id} className="relative flex gap-3 pb-3 last:pb-0">
              {i < items.length - 1 ? <span className="absolute left-[13px] top-7 h-[calc(100%-1.5rem)] w-px bg-line" /> : null}
              <span className={cn('relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full', k.cls)}>
                <k.Icon className="h-3.5 w-3.5" strokeWidth={2.25} />
              </span>
              <Row type={e.ticketId ? 'button' : undefined} onClick={e.ticketId ? () => setOpenId(e.ticketId) : undefined}
                className={cn('min-w-0 flex-1 text-left', e.ticketId && 'rounded-md hover:bg-surface-sunken')}>
                <span className="block text-small leading-snug text-fg-secondary">{e.text}</span>
                <span className="block text-[10.5px] tabular-nums text-fg-subtle">{clockTime(e.at)}{e.ticketId ? ' · open ticket →' : ''}</span>
              </Row>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}
