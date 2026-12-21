/**
 * Vehicles — every plate the gate cameras (ANPR) read today. Search a plate
 * ("find my car", "where is the van that blocked the aisle?") and see its
 * journey through the car park: gate → ramp → level → bay → any ticket →
 * exit, its permit, and what it did on earlier visits.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownToLine, ArrowUpFromLine, CarFront, Flag, MapPin, Search, Share2, ShieldAlert, Ticket,
} from 'lucide-react';
import { Btn } from '../parking-ui';
import { cn } from '@/core/lib/utils';
import { typeOf } from '../parking-data';
import { useParkingStore } from '../useParkingStore';
import { VEHICLES, journeyOf, searchVehicles, vehicleOf } from '../parking-intel';
import { AiChip, Panel, Plate, clockTime, useNow } from '../parking-bits';
import { RouteStrip } from '../parking-art';
import Garage3D from '../Garage3D';
import { Seg } from '../parking-ui';
import { Box, Route as RouteIcon } from 'lucide-react';

const OPEN_ST = ['open', 'acknowledged', 'in_progress'];
/** A stable front-row bay for a plate, so its car sits where the camera sees it. */
const slotFor = (plate) => 10 + ([...plate].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 10);

const FILTERS = [
  { id: 'inside', label: 'Inside now', match: (v) => !v.exitedAt },
  { id: 'left', label: 'Left', match: (v) => !!v.exitedAt },
  { id: 'repeat', label: 'Broke a rule before', match: (v) => v.violations.length > 0 },
  { id: 'all', label: 'All today', match: () => true },
];

const dur = (ms) => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

export default function VehiclesTab({ plate, onPlate }) {
  const now = useNow(30000);
  const tickets = useParkingStore((s) => s.tickets);
  const flagged = useParkingStore((s) => s.flaggedPlates);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('inside');

  const list = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter);
    return searchVehicles(q).filter(q ? () => true : f.match);
  }, [q, filter]);

  const selected = (plate && vehicleOf(plate)) || list[0] || VEHICLES[0];
  useEffect(() => { if (!plate && selected) onPlate(selected.plate, true); }, [plate, selected, onPlate]);

  const inside = VEHICLES.filter((v) => !v.exitedAt).length;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Stat Icon={ArrowDownToLine} k="Entries today" v="2,184" sub="47 ANPR cameras at 3 gates" />
        <Stat Icon={ArrowUpFromLine} k="Exits today" v="1,641" sub="Average stay 2 h 18 min" />
        <Stat Icon={CarFront} k="Plates on site now" v={`${inside} shown of 543`} sub="Sample of the vehicles inside" />
        <Stat Icon={Flag} k="Flagged at exit" v={Object.keys(flagged).length} sub="Security alerted when they leave" tone={Object.keys(flagged).length ? 'crit' : null} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(20rem,0.85fr)_minmax(0,2fr)]">
        <Panel title="Plates read today" subtitle="Click one to see its journey">
          <div className="flex flex-col gap-2 border-b border-line-subtle p-3">
            <label className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a plate, e.g. GJ01 AV 3320"
                className="h-9 w-full rounded-lg border border-line bg-surface pl-8 pr-3 font-mono text-small uppercase outline-none placeholder:font-sans placeholder:normal-case focus:border-brand" />
            </label>
            {!q ? (
              <div className="flex flex-wrap gap-1">
                {FILTERS.map((f) => (
                  <button key={f.id} type="button" onClick={() => setFilter(f.id)}
                    className={cn('h-7 rounded-full border px-2.5 text-caption font-medium transition',
                      filter === f.id ? 'border-brand/50 bg-brand-soft text-brand-ink' : 'border-line text-fg-muted hover:text-fg')}>
                    {f.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <ul className="pk-scroll max-h-[36rem] divide-y divide-line-subtle overflow-auto">
            {list.length === 0 ? <li className="px-4 py-8 text-center text-small text-fg-muted">No plate like that was read today.</li> : list.map((v) => (
              <li key={v.plate}>
                <button type="button" onClick={() => onPlate(v.plate)}
                  className={cn('flex w-full items-center gap-3 px-3 py-2.5 text-left transition',
                    selected?.plate === v.plate ? 'bg-brand-soft/60' : 'hover:bg-surface-sunken')}>
                  <Plate plate={v.plate} flagged={!!flagged[v.plate]} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-small font-medium text-fg">{v.exitedAt ? 'Left' : v.bay}</span>
                    <span className="block truncate text-caption text-fg-subtle">{v.colour} {v.kind.toLowerCase()} · {v.permit}</span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5">
                    <span className="text-caption tabular-nums text-fg-muted">{dur((v.exitedAt || now) - v.enteredAt)}</span>
                    {v.violations.length ? <span className="rounded-full bg-danger-soft px-1.5 text-[10px] font-bold text-danger-ink">{v.violations.length}× before</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>

        {selected ? <Journey v={selected} tickets={tickets} now={now} /> : null}
      </div>
    </div>
  );
}

function Stat({ Icon, k, v, sub, tone }) {
  return (
    <div className={cn('flex items-center gap-3 rounded-xl border bg-surface p-4 shadow-sm', tone === 'crit' ? 'border-danger-line' : 'border-line')}>
      <span className={cn('flex h-10 w-10 items-center justify-center rounded-full', tone === 'crit' ? 'bg-danger-soft text-danger-ink' : 'bg-surface-muted text-fg-secondary')}><Icon className="h-5 w-5" /></span>
      <div className="min-w-0">
        <p className="text-caption text-fg-muted">{k}</p>
        <p className="text-[20px] font-extrabold leading-tight tabular-nums text-fg">{v}</p>
        <p className="truncate text-[10.5px] text-fg-subtle">{sub}</p>
      </div>
    </div>
  );
}

function Journey({ v, tickets, now }) {
  const flagged = useParkingStore((s) => s.flaggedPlates);
  const flagPlate = useParkingStore((s) => s.flagPlate);
  const openShare = useParkingStore((s) => s.openShare);
  const setOpenId = useParkingStore((s) => s.setOpenId);
  const steps = journeyOf(v, tickets);
  const occupancy = useParkingStore((s) => s.occupancy);
  const [mode, setMode] = useState('3d');
  const openByLevel = useMemo(() => {
    const m = {};
    for (const t of tickets) if (OPEN_ST.includes(t.status)) m[t.level] = (m[t.level] || 0) + 1;
    return m;
  }, [tickets]);
  const focus = useMemo(() => ({ level: v.level, slot: slotFor(v.plate) }), [v.level, v.plate]);
  const own = tickets.filter((t) => t.plate && t.plate.replace(/\s/g, '') === v.plate.replace(/\s/g, ''));
  const notBay = v.bay.includes('·') && !v.bay.includes('2W');
  const risk = Math.min(99, v.violations.length * 28 + (notBay ? 30 : 0) + (v.permit === 'Visitor' ? 8 : 0));

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section className="rounded-xl border border-line bg-surface p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-4">
          <Plate plate={v.plate} size="lg" flagged={!!flagged[v.plate]} />
          <div className="min-w-0 flex-1">
            <p className="text-title font-bold text-fg">{v.colour} {v.kind.toLowerCase()}</p>
            <p className="text-small text-fg-muted">{v.permit} · {v.visits} visit{v.visits > 1 ? 's' : ''} in 30 days · in at {clockTime(v.enteredAt)} by {v.gate}</p>
          </div>
          <div className="flex items-center gap-2">
            <Btn Icon={Share2} onClick={() => openShare('vehicle', v.plate)}>Share</Btn>
            {!v.exitedAt ? (
              <Btn variant={flagged[v.plate] ? 'ghost' : 'primary'} Icon={Flag} disabled={!!flagged[v.plate]} onClick={() => flagPlate(v.plate)}>
                {flagged[v.plate] ? 'Flagged at exit' : 'Flag at exit'}
              </Btn>
            ) : null}
          </div>
        </div>

        <div className="mt-4 grid gap-2 sm:grid-cols-3">
          <Fact Icon={MapPin} k={v.exitedAt ? 'Left at' : 'Where it is now'} v={v.exitedAt ? clockTime(v.exitedAt) : v.bay} bad={!v.exitedAt && notBay} />
          <Fact Icon={CarFront} k="Time on site" v={dur((v.exitedAt || now) - v.enteredAt)} />
          <Fact Icon={ShieldAlert} k={<span className="inline-flex items-center gap-1.5">Rule-break risk <AiChip>AI</AiChip></span>} v={`${risk}%`} bar={risk / 100} bad={risk >= 60} />
        </div>
      </section>

      <Panel
        title="Journey through the car park"
        subtitle={mode === '3d' ? `Street → gate → ramp → ${v.level} · the orange line is this vehicle's route` : 'Stitched from the gate, ramp and level cameras that saw this plate'}
        actions={(
          <Seg label="Journey view" value={mode} onChange={setMode}
            options={[{ id: '3d', label: '3D route', Icon: Box }, { id: 'strip', label: 'Timeline', Icon: RouteIcon }]} />
        )}
      >
        {mode === '3d' ? (
          <div className="p-2">
            <Garage3D
              className="h-[24rem]"
              occupancy={occupancy}
              openByLevel={openByLevel}
              selected={v.level}
              onSelect={() => {}}
              focus={focus}
              onFail={() => setMode('strip')}
            />
          </div>
        ) : (
          <div className="px-4 pt-3">
            <RouteStrip steps={steps} onTicket={setOpenId} />
          </div>
        )}
        <ol className="grid gap-px bg-line-subtle sm:grid-cols-2 xl:grid-cols-3">
          {steps.map((s, i) => (
            <li key={i} className="bg-surface px-4 py-3">
              {s.ticketId ? (
                <button type="button" onClick={() => setOpenId(s.ticketId)} className="text-left">
                  <p className="text-[10.5px] font-semibold tabular-nums text-danger-ink">{clockTime(s.at)} · step {i + 1}</p>
                  <p className="text-small font-semibold text-danger-ink underline-offset-2 hover:underline">{s.label}</p>
                  <p className="text-caption text-fg-muted">{s.detail}</p>
                </button>
              ) : (
                <>
                  <p className="text-[10.5px] font-semibold tabular-nums text-fg-subtle">{clockTime(s.at)} · step {i + 1}</p>
                  <p className="text-small font-semibold text-fg">{s.label}</p>
                  <p className="text-caption text-fg-muted">{s.detail}</p>
                </>
              )}
            </li>
          ))}
        </ol>
      </Panel>

      <Panel title="Earlier visits" subtitle="Violations by this plate in the last 30 days">
        {v.violations.length === 0 && own.length === 0 ? (
          <p className="px-4 py-5 text-small text-fg-muted">A clean record: no tickets on any visit.</p>
        ) : (
          <ul className="divide-y divide-line-subtle">
            {own.map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => setOpenId(t.id)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-sunken">
                  <Ticket className="h-4 w-4 text-danger-ink" />
                  <span className="flex-1 text-small font-medium text-fg">{typeOf(t.type).label} · {t.level} · {t.zone}</span>
                  <span className="text-caption text-fg-muted">Today</span>
                </button>
              </li>
            ))}
            {[...v.violations].sort((a, b) => b.at - a.at).map((x, i) => (
              <li key={i} className="flex items-center gap-3 px-4 py-2.5">
                <Ticket className="h-4 w-4 text-fg-subtle" />
                <span className="flex-1 text-small text-fg-secondary">{typeOf(x.type).label} · {x.level}</span>
                <span className="text-caption tabular-nums text-fg-muted">{new Date(x.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function Fact({ Icon, k, v, bar, bad }) {
  return (
    <div className="flex min-w-0 gap-2.5 rounded-lg border border-line-subtle bg-surface-sunken p-2.5">
      <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-md ring-1', bad ? 'bg-danger-soft text-danger-ink ring-danger-line' : 'bg-surface text-fg-secondary ring-line')}>
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[10.5px] font-medium uppercase tracking-wide text-fg-subtle">{k}</p>
        <p className={cn('truncate text-small font-bold', bad ? 'text-danger-ink' : 'text-fg')}>{v}</p>
        {bar != null ? <span className="mt-1 block h-1 overflow-hidden rounded-full bg-surface-muted"><span className={cn('block h-full rounded-full', bad ? 'bg-danger' : 'bg-fg-muted')} style={{ width: `${bar * 100}%` }} /></span> : null}
      </div>
    </div>
  );
}
