/**
 * AI insights — what the agent has worked out on its own, not just what it
 * detected: when each level will be full (and where to send drivers), the
 * spots and hours that keep producing violations, the vehicles that keep
 * breaking rules, and observations about staff and devices. Every insight
 * carries the action it suggests, one click away.
 */
import { useMemo } from 'react';
import {
  ArrowRight, BrainCircuit, CameraOff, Check, Clock, Flag, MapPin, Signpost, TrendingUp, UsersRound,
} from 'lucide-react';
import { cn } from '@/core/lib/utils';
import { typeOf } from '../parking-data';
import { useParkingStore } from '../useParkingStore';
import {
  HEATMAP, HOURS, VEHICLES, buildInsights, fmtMins, forecastLevels, guidanceFor, siteFullIn,
} from '../parking-intel';
import { AiChip, Panel, Plate, useNow } from '../parking-bits';
import { Heatmap } from '../parking-art';

const KIND = {
  predict: { Icon: TrendingUp, label: 'Forecast' },
  hotspot: { Icon: MapPin, label: 'Hotspot' },
  offender: { Icon: Flag, label: 'Repeat offender' },
  staff: { Icon: UsersRound, label: 'Staffing' },
  learn: { Icon: BrainCircuit, label: 'Learning' },
  device: { Icon: CameraOff, label: 'Devices' },
};

export default function InsightsTab({ onVehicle }) {
  const now = useNow(60_000);
  const tickets = useParkingStore((s) => s.tickets);
  const occupancy = useParkingStore((s) => s.occupancy);
  const onShift = useParkingStore((s) => s.onShift);
  const guidance = useParkingStore((s) => s.guidance);
  const flagged = useParkingStore((s) => s.flaggedPlates);
  const applyGuidance = useParkingStore((s) => s.applyGuidance);
  const flagPlate = useParkingStore((s) => s.flagPlate);
  const note = useParkingStore((s) => s.note);
  const createManual = useParkingStore((s) => s.createManual);
  const setOpenId = useParkingStore((s) => s.setOpenId);

  const insights = useMemo(() => buildInsights({ tickets, occupancy, onShift }), [tickets, occupancy, onShift]);
  const f = forecastLevels(occupancy);
  const g = guidanceFor(occupancy);
  const applied = guidance && guidance.to.join() === g.to.join();
  const offenders = VEHICLES.filter((v) => v.violations.length).sort((a, b) => b.violations.length - a.violations.length).slice(0, 8);

  const run = (ins) => {
    const a = ins.action;
    if (!a) return;
    if (a.kind === 'guidance') applyGuidance(g.to);
    else if (a.kind === 'flag') flagPlate(a.plate);
    else if (a.kind === 'ticket') { const id = createManual({ type: 'camera_offline', level: 'P9', location: 'P9-C40 · Row 9K (switch S-27 port 14)', note: 'Opened from an AI insight: camera dropped twice this week on the same PoE port.' }); setOpenId(id); }
    else note(a.label, ins.title);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {insights.map((ins) => {
          const k = KIND[ins.kind];
          const done = (ins.action?.kind === 'guidance' && applied) || (ins.action?.kind === 'flag' && flagged[ins.action.plate]);
          return (
            <article key={ins.id} className={cn('flex flex-col rounded-xl border bg-surface p-4 shadow-sm',
              ins.tone === 'crit' ? 'border-danger-line' : ins.tone === 'warn' ? 'border-warning-line' : 'border-line')}>
              <div className="flex items-center gap-2">
                <span className={cn('flex h-9 w-9 items-center justify-center rounded-lg',
                  ins.tone === 'crit' ? 'bg-danger-soft text-danger-ink' : ins.tone === 'warn' ? 'bg-warning-soft text-warning-ink' : ins.tone === 'ok' ? 'bg-success-soft text-success-ink' : 'bg-surface-muted text-fg-secondary')}>
                  <k.Icon className="h-[18px] w-[18px]" strokeWidth={2} />
                </span>
                <span className="text-caption font-semibold uppercase tracking-wide text-fg-subtle">{k.label}</span>
                <span className="ml-auto inline-flex items-center gap-1.5" title="How sure the agent is">
                  <span className="h-1.5 w-12 overflow-hidden rounded-full bg-surface-muted"><span className="block h-full rounded-full bg-fg-muted" style={{ width: `${ins.confidence * 100}%` }} /></span>
                  <span className="text-[10.5px] font-semibold tabular-nums text-fg-muted">{Math.round(ins.confidence * 100)}%</span>
                </span>
              </div>
              <h3 className="mt-3 text-body font-bold leading-snug text-fg">{ins.title}</h3>
              <p className="mt-1 flex-1 text-small leading-relaxed text-fg-muted">{ins.detail}</p>
              {ins.action ? (
                <button type="button" disabled={!!done} onClick={() => run(ins)}
                  className={cn('mt-3 inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-small font-semibold transition',
                    done ? 'bg-surface-muted text-fg-muted' : ins.tone === 'crit' || ins.tone === 'warn' ? 'pk-sheen bg-fg text-surface shadow-sm hover:bg-fg/90' : 'border border-line text-fg-secondary hover:bg-surface-sunken')}>
                  {done ? <><Check className="h-3.5 w-3.5" />Done</> : <>{ins.action.label}<ArrowRight className="h-3.5 w-3.5" /></>}
                </button>
              ) : null}
            </article>
          );
        })}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <Panel
          title="When will it be full?"
          subtitle={`Whole car park in about ${fmtMins(siteFullIn(occupancy))} at the current arrival rate`}
          actions={<AiChip>Forecast</AiChip>}
        >
          <ul className="flex flex-col gap-2 px-4 py-3">
            {[...f].sort((a, b) => a.mins - b.mins).map((x) => (
              <li key={x.code} className="grid grid-cols-[2.6rem_minmax(0,1fr)_8rem] items-center gap-3">
                <span className="text-small font-bold text-fg">{x.code}</span>
                <span className="relative h-3 overflow-hidden rounded-full bg-surface-muted">
                  <span className={cn('absolute inset-y-0 left-0 rounded-full', x.pct >= 90 ? 'bg-danger' : x.pct >= 75 ? 'bg-warning' : 'bg-fg-muted')} style={{ width: `${x.pct}%` }} />
                  <span className="absolute inset-y-0 rounded-r-full bg-[repeating-linear-gradient(135deg,var(--line-strong)_0_3px,transparent_3px_6px)]" style={{ left: `${x.pct}%`, width: `${Math.min(100 - x.pct, (x.rate * 30 / x.carBays) * 100)}%` }} title="Expected in the next 30 min" />
                </span>
                <span className={cn('flex items-center justify-end gap-1 text-caption font-semibold tabular-nums', x.soon ? 'text-warning-ink' : 'text-fg-secondary')}>
                  <Clock className="h-3 w-3 shrink-0" /><span className="whitespace-nowrap">{x.mins > 240 ? 'not today' : `full in ${fmtMins(x.mins)}`}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="px-4 text-[10.5px] text-fg-subtle">Solid: taken now. Hatched: expected in the next 30 min.</p>
          <div className="m-4 flex items-center gap-3 rounded-xl border border-line bg-surface-sunken p-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-fg text-surface"><Signpost className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-small font-semibold text-fg">{applied ? `Signs point to ${guidance.to.join(', ')}` : `Send new arrivals to ${g.to.join(', ')}`}</p>
              <p className="text-caption text-fg-muted">{applied ? `Since ${new Date(guidance.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} · entry signs, kiosks and the driver app` : `${g.avoid.length ? `${g.avoid.join(', ')} fill up soon. ` : ''}Updates the entry signs, kiosks and the driver app.`}</p>
            </div>
            <button type="button" disabled={applied} onClick={() => applyGuidance(g.to)}
              className="h-9 shrink-0 rounded-lg pk-sheen bg-fg px-3 text-small font-semibold text-surface shadow-sm hover:bg-fg/90 active:scale-[0.98] disabled:bg-surface-muted disabled:text-fg-muted">
              {applied ? 'Applied' : 'Apply'}
            </button>
          </div>
        </Panel>

        <Panel title="When and where violations happen" subtitle="Each square is one level in one hour, this week (sample)" actions={<AiChip>Pattern</AiChip>}>
          <div className="px-4 py-3">
            <Heatmap rows={HEATMAP} hours={HOURS} />
          </div>
          <p className="border-t border-line-subtle px-4 py-2.5 text-caption text-fg-muted">
            <span className="font-semibold text-fg">Reading it:</span> P1 and P2 at the morning and evening rush are the problem. That is when a patrol near the ramps pays off most.
          </p>
        </Panel>
      </div>

      <Panel title="Vehicles that keep breaking rules" subtitle="From the plate reads at the gates, last 30 days" bodyClassName="overflow-x-auto">
        <table className="w-full min-w-[44rem] text-left">
          <thead className="border-b border-line bg-surface-sunken text-caption font-semibold uppercase tracking-wide text-fg-subtle">
            <tr><th className="px-4 py-2">Plate</th><th className="px-3 py-2">Vehicle</th><th className="px-3 py-2">Violations</th><th className="px-3 py-2">Last</th><th className="px-3 py-2">Now</th><th className="px-4 py-2 text-right" /></tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {offenders.map((v) => {
              const last = [...v.violations].sort((a, b) => b.at - a.at)[0];
              return (
                <tr key={v.plate} className="cursor-pointer hover:bg-surface-sunken" onClick={() => onVehicle(v.plate)}>
                  <td className="px-4 py-2.5"><Plate plate={v.plate} flagged={!!flagged[v.plate]} /></td>
                  <td className="px-3 py-2.5 text-small text-fg-secondary">{v.colour} {v.kind.toLowerCase()} · {v.permit}</td>
                  <td className="px-3 py-2.5">
                    <span className="flex items-center gap-1">
                      {v.violations.map((_, i) => <span key={i} className="h-2.5 w-2.5 rounded-full bg-danger" />)}
                      <span className="ml-1 text-small font-semibold tabular-nums text-fg">{v.violations.length}</span>
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-small text-fg-secondary">{typeOf(last.type).label} · {last.level} · {Math.round((now - last.at) / 86_400_000)} d ago</td>
                  <td className="px-3 py-2.5 text-small">{v.exitedAt ? <span className="text-fg-subtle">Left</span> : <span className="font-semibold text-fg">Inside · {v.level}</span>}</td>
                  <td className="px-4 py-2.5 text-right">
                    {!v.exitedAt ? (
                      <button type="button" disabled={!!flagged[v.plate]} onClick={(e) => { e.stopPropagation(); flagPlate(v.plate); }}
                        className="h-8 rounded-lg border border-line px-2.5 text-caption font-semibold text-fg-secondary hover:bg-surface disabled:text-fg-subtle">
                        {flagged[v.plate] ? 'Flagged' : 'Flag at exit'}
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}
