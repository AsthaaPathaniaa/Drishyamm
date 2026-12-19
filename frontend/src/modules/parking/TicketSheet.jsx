/**
 * Ticket detail — slides in from the right over any tab. Evidence first
 * (picture / GIF / clip, all from the agent), then the reason and the facts,
 * who has it and how long they have, the actions, and the timeline.
 */
import { useState } from 'react';
import {
  ArrowRightLeft, BellRing, Bot, Camera, Car, Hash, ScanSearch, Timer, Check, CheckCircle2, CircleDot, Clock, Download,
  Film, Image as ImageIcon, MessageSquare, PlayCircle, RotateCcw, Route, Share2, ShieldAlert, Ticket, XCircle,
} from 'lucide-react';
import { Btn as KitBtn } from './parking-ui';
import { cn } from '@/core/lib/utils';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/core/ui/sheet';
import { EVIDENCE, OPERATORS, fmtDur, operatorOf, ticketLabel, typeOf } from './parking-data';
import { useParkingStore } from './useParkingStore';
import {
  Assignee, PriorityPill, SlaCell, StatusPill, clockTime, timeAgo, useNow,
} from './parking-bits';
import { RingGauge, TicketStepper } from './parking-art';
import { analyseTicket } from './parking-intel';
import { AiChip, Plate } from './parking-bits';

const OUTCOMES = ['Vehicle moved by driver', 'Driver warned', 'Fine / challan issued', 'Vehicle towed', 'Fixed on site', 'Customer helped'];

const EVENT_ICON = {
  detected: Bot, evidence: Film, created: Ticket, assigned: Route, notified: BellRing, reminder: Clock,
  acknowledged: Check, in_progress: PlayCircle, resolved: CheckCircle2, false_alarm: XCircle,
  escalated: ShieldAlert, comment: MessageSquare, reopened: RotateCcw,
};

export default function TicketSheet({ onVehicle }) {
  const openId = useParkingStore((s) => s.openId);
  const setOpenId = useParkingStore((s) => s.setOpenId);
  const t = useParkingStore((s) => s.tickets.find((x) => x.id === s.openId));
  return (
    <Sheet open={!!openId && !!t} onOpenChange={(o) => { if (!o) setOpenId(null); }}>
      <SheetContent side="right" className="pk-scroll w-[min(46rem,100vw)] max-w-[100vw] gap-0 overflow-y-auto bg-surface-app p-0 sm:max-w-[46rem]">
        {t ? <Body t={t} onVehicle={(p) => { setOpenId(null); onVehicle?.(p); }} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function Body({ t, onVehicle }) {
  const now = useNow(1000);
  const ty = typeOf(t.type);
  const ev = t.scene ? EVIDENCE[t.scene] : null;
  const done = t.status === 'resolved' || t.status === 'false_alarm';
  return (
    <div className="flex flex-col">
      <header className="border-b border-line bg-surface px-5 pb-4 pt-5">
        <div className="flex flex-wrap items-center gap-2 pr-8">
          <span className="text-small font-semibold text-fg-muted tabular-nums">{ticketLabel(t.number)}</span>
          <PriorityPill priority={t.priority} />
          <StatusPill status={t.status} />
          {t.escalation ? (
            <span className="rounded-full bg-danger-soft px-2 py-0.5 text-[10.5px] font-semibold uppercase text-danger-ink">
              Escalated · level {t.escalation}
            </span>
          ) : null}
        </div>
        <div className="mt-2 flex items-start justify-between gap-3">
          <SheetTitle className="text-title font-bold text-fg">{ty.label}</SheetTitle>
          <KitBtn size="sm" variant="secondary" Icon={Share2} onClick={() => { const id = t.id; useParkingStore.getState().setOpenId(null); setTimeout(() => useParkingStore.getState().openShare('ticket', id), 180); }}>
            Send to client
          </KitBtn>
        </div>
        <SheetDescription className="mt-1 text-small text-fg-muted">
          {t.level} · {t.zone} · {t.camera} · opened {timeAgo(t.createdAt, now)} by {t.source}
        </SheetDescription>
        <div className="mt-4 rounded-xl border border-line-subtle bg-surface-sunken px-2 py-3">
          <TicketStepper t={t} />
        </div>
      </header>

      <div className="flex flex-col gap-4 p-5">
        {ev ? <Evidence ev={ev} label={ticketLabel(t.number)} /> : (
          <div className="flex items-center gap-3 rounded-xl border border-dashed border-line-strong bg-surface px-4 py-5 text-small text-fg-muted">
            <Camera className="h-5 w-5 text-fg-subtle" />
            No video evidence: this ticket came from the {t.source.toLowerCase()}, not from a camera rule.
          </div>
        )}

        <section className="rounded-xl border border-line bg-surface p-4 shadow-sm">
          <h3 className="text-caption font-semibold uppercase tracking-wide text-fg-subtle">Reason</h3>
          <p className="mt-1.5 text-body leading-relaxed text-fg">{t.reason}</p>
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-surface-sunken px-2 py-1 text-caption text-fg-muted">
            <ShieldAlert className="h-3.5 w-3.5" />Rule: {ty.rule}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {t.vehicle ? <Fact Icon={Car} k="Vehicle" v={t.vehicle} /> : null}
            {t.plate ? <Fact Icon={Hash} k="Number plate" v={t.plate} sub={`Read by entry ANPR at ${t.entered}`} /> : null}
            {t.dwellSec != null ? <Fact Icon={Timer} k="Time in zone" v={fmtDur(t.dwellSec)} sub={`Limit ${fmtDur(t.limitSec)} · ${fmtDur(Math.max(0, t.dwellSec - t.limitSec))} over`} /> : null}
            {t.conf ? <Fact Icon={ScanSearch} k="AI confidence" v={`${Math.round(t.conf * 100)}%`} bar={t.conf} /> : null}
            <Fact Icon={Camera} k="Camera" v={t.camera} />
            <Fact Icon={Clock} k="Detected" v={clockTime(t.createdAt)} sub={timeAgo(t.createdAt, now)} />
          </dl>
        </section>

        <Analysis key={`a-${t.id}`} t={t} done={done} onVehicle={onVehicle} />

        <Assignment key={`s-${t.id}`} t={t} now={now} done={done} />

        <Timeline t={t} now={now} />
      </div>
    </div>
  );
}

function Analysis({ t, done, onVehicle }) {
  const tickets = useParkingStore((s) => s.tickets);
  const reassign = useParkingStore((s) => s.reassign);
  const aiAction = useParkingStore((s) => s.aiAction);
  const flagged = useParkingStore((s) => s.flaggedPlates);
  const [applied, setApplied] = useState(false);
  const a = analyseTicket(t, tickets);
  if (!a.signals.length && !a.suggestion) return null;
  const act = () => {
    const x = a.suggestion.action;
    if (x.kind === 'reassign') reassign(t.id, x.to);
    else aiAction(t.id, x.kind);
    setApplied(true);
  };
  return (
    <section className="rounded-xl border border-line bg-surface p-4 shadow-sm">
      <div className="flex items-center gap-2">
        <h3 className="text-caption font-semibold uppercase tracking-wide text-fg-subtle">Why the AI flagged this</h3>
        <AiChip />
      </div>
      <div className="mt-3 flex gap-4">
        {a.score != null ? (
          <div className="flex shrink-0 flex-col items-center gap-1">
            <RingGauge pct={a.score} size={84} stroke={8}>
              <span className="text-[18px] font-extrabold leading-none tabular-nums text-fg">{a.score}%</span>
            </RingGauge>
            <span className="text-[10.5px] font-medium text-fg-muted">sure it is a violation</span>
          </div>
        ) : null}
        <ul className="flex min-w-0 flex-1 flex-col gap-2">
          {a.signals.map((sg) => (
            <li key={sg.label}>
              <div className="flex items-baseline justify-between gap-2 text-caption">
                <span className="text-fg-secondary">{sg.label}</span>
                <span className="font-semibold tabular-nums text-fg">{sg.value}</span>
              </div>
              {!sg.neutral ? (
                <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-surface-muted">
                  <span className="block h-full rounded-full bg-fg-muted" style={{ width: `${sg.pct * 100}%` }} />
                </span>
              ) : null}
            </li>
          ))}
          {a.v ? (
            <li className="flex flex-wrap items-center gap-2 pt-1">
              <button type="button" onClick={() => onVehicle(a.v.plate)} title="See this plate's journey"><Plate plate={a.v.plate} flagged={!!flagged[a.v.plate]} /></button>
              {a.history.length ? (
                <span className="rounded-full bg-danger-soft px-2 py-0.5 text-[10.5px] font-semibold text-danger-ink">{a.history.length} earlier violation{a.history.length > 1 ? 's' : ''} in 30 days</span>
              ) : <span className="text-caption text-fg-muted">No earlier violations</span>}
              {a.sameZone ? <span className="text-caption text-fg-muted">· {a.sameZone} other ticket{a.sameZone > 1 ? 's' : ''} at this spot today</span> : null}
            </li>
          ) : null}
        </ul>
      </div>
      {a.suggestion && !done ? (
        <div className="mt-4 flex items-center gap-3 rounded-lg border border-brand-line bg-brand-soft/60 p-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-fg text-surface"><Bot className="h-4 w-4" /></span>
          <p className="min-w-0 flex-1 text-small text-fg"><span className="font-semibold">Suggested next step:</span> {a.suggestion.text}</p>
          {a.suggestion.action ? (
            <button type="button" disabled={applied} onClick={act}
              className="h-8 shrink-0 rounded-lg pk-sheen bg-fg px-3 text-caption font-bold text-surface shadow-sm hover:bg-fg/90 active:scale-[0.98] disabled:bg-surface-muted disabled:text-fg-muted">
              {applied ? 'Done' : a.suggestion.action.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function Fact({ Icon, k, v, sub, bar }) {
  return (
    <div className="flex min-w-0 gap-2.5 rounded-lg border border-line-subtle bg-surface-sunken p-2.5">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface text-fg-secondary ring-1 ring-line">
        <Icon className="h-3.5 w-3.5" strokeWidth={2} />
      </span>
      <div className="min-w-0 flex-1">
        <dt className="text-[10.5px] font-medium uppercase tracking-wide text-fg-subtle">{k}</dt>
        <dd className="truncate text-small font-semibold text-fg" title={String(v)}>{v}</dd>
        {bar != null ? (
          <span className="mt-1 block h-1 overflow-hidden rounded-full bg-surface-muted">
            <span className="block h-full rounded-full bg-fg-muted" style={{ width: `${bar * 100}%` }} />
          </span>
        ) : null}
        {sub ? <p className="mt-0.5 truncate text-[10.5px] text-fg-subtle">{sub}</p> : null}
      </div>
    </div>
  );
}

function Evidence({ ev, label }) {
  const [mode, setMode] = useState('image');
  const modes = [
    { id: 'image', label: 'Picture', Icon: ImageIcon },
    { id: 'gif', label: 'GIF', Icon: Film },
    { id: 'clip', label: `Clip · ${ev.clipSec} s`, Icon: PlayCircle },
  ];
  const src = mode === 'image' ? ev.image : mode === 'gif' ? ev.gif : ev.clip;
  return (
    <section className="overflow-hidden rounded-xl border border-line bg-surface shadow-sm">
      <div className="relative aspect-video bg-black">
        {mode === 'clip' ? (
          <video key={ev.clip} src={ev.clip} className="h-full w-full object-contain" autoPlay muted loop playsInline controls />
        ) : (
          <img key={src} src={src} alt="Evidence" className="h-full w-full object-contain" />
        )}
        <span className="absolute left-2 top-2 rounded bg-black/60 px-2 py-0.5 text-[10.5px] font-semibold text-white">
          Captured by the AI agent
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <div className="flex gap-1">
          {modes.map((m) => (
            <button key={m.id} type="button" onClick={() => setMode(m.id)}
              className={cn('inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-small transition',
                mode === m.id ? 'border-brand/50 bg-brand-soft font-semibold text-brand-ink' : 'border-transparent text-fg-muted hover:bg-surface-sunken hover:text-fg')}>
              <m.Icon className="h-3.5 w-3.5" strokeWidth={2} />{m.label}
            </button>
          ))}
        </div>
        <a href={src} download={`${label}-${mode}.${mode === 'image' ? 'jpg' : mode === 'gif' ? 'gif' : 'mp4'}`}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line px-2.5 text-small font-medium text-fg-secondary hover:bg-surface-sunken">
          <Download className="h-3.5 w-3.5" />Download
        </a>
      </div>
    </section>
  );
}

function Assignment({ t, now, done }) {
  const s = useParkingStore();
  const [mode, setMode] = useState(null); // 'resolve' | 'false' | 'comment' | 'reassign'
  const [outcome, setOutcome] = useState(OUTCOMES[0]);
  const [note, setNote] = useState('');
  const op = operatorOf(t.assignee);
  const submit = () => {
    if (mode === 'resolve') s.resolve(t.id, outcome, note.trim());
    if (mode === 'false') s.falseAlarm(t.id, note.trim() || 'Not a violation.');
    if (mode === 'comment' && note.trim()) s.comment(t.id, note.trim());
    setMode(null); setNote('');
  };
  return (
    <section className="rounded-xl border border-line bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4">
          <Assignee id={t.assignee} />
          {op ? <span className="hidden text-caption text-fg-subtle sm:inline">Notified by {op.channels.join(' · ')}</span> : null}
        </div>
        <div className="text-right">
          <p className="text-caption text-fg-subtle">{t.status === 'open' ? `Acknowledge within ${t.slaMin} min` : 'SLA'}</p>
          <SlaCell t={t} now={now} />
        </div>
      </div>

      {done ? (
        <div className="mt-4 flex items-center justify-between gap-3 rounded-lg bg-surface-sunken px-3 py-2.5">
          <p className="text-small text-fg-secondary"><span className="font-semibold text-fg">Outcome:</span> {t.resolution}</p>
          <button type="button" onClick={() => s.reopen(t.id)} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-line px-2.5 text-small font-medium text-fg-secondary hover:bg-surface">
            <RotateCcw className="h-3.5 w-3.5" />Reopen
          </button>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {t.status === 'open' ? (
            <Btn primary Icon={Check} onClick={() => s.acknowledge(t.id)}>Acknowledge</Btn>
          ) : null}
          {t.status !== 'in_progress' ? (
            <Btn Icon={PlayCircle} onClick={() => s.startWork(t.id)}>On the way</Btn>
          ) : null}
          <Btn primary={t.status !== 'open'} Icon={CheckCircle2} onClick={() => setMode('resolve')}>Resolve</Btn>
          <Btn Icon={ArrowRightLeft} onClick={() => setMode('reassign')}>Reassign</Btn>
          <Btn Icon={XCircle} onClick={() => setMode('false')}>False alarm</Btn>
          <Btn Icon={MessageSquare} onClick={() => setMode('comment')}>Comment</Btn>
        </div>
      )}

      {mode === 'reassign' ? (
        <div className="mt-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {OPERATORS.filter((o) => o.id !== t.assignee).map((o) => (
            <button key={o.id} type="button" disabled={!s.onShift[o.id]}
              onClick={() => { s.reassign(t.id, o.id); setMode(null); }}
              className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-left hover:bg-surface-sunken disabled:opacity-40">
              <Assignee id={o.id} />
              <span className="text-caption text-fg-subtle">{s.onShift[o.id] ? (o.levels.join(', ') || 'All levels') : 'Off shift'}</span>
            </button>
          ))}
        </div>
      ) : null}

      {mode === 'resolve' || mode === 'false' || mode === 'comment' ? (
        <div className="mt-3 flex flex-col gap-2 rounded-lg bg-surface-sunken p-3">
          {mode === 'resolve' ? (
            <div className="flex flex-wrap gap-1.5">
              {OUTCOMES.map((o) => (
                <button key={o} type="button" onClick={() => setOutcome(o)}
                  className={cn('rounded-full border px-2.5 py-1 text-caption font-medium transition',
                    outcome === o ? 'border-brand/50 bg-brand-soft text-brand-ink' : 'border-line bg-surface text-fg-muted hover:text-fg')}>
                  {o}
                </button>
              ))}
            </div>
          ) : null}
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder={mode === 'resolve' ? 'Note (optional): what was done' : mode === 'false' ? 'Why is this not a violation? (helps the model learn)' : 'Add a comment for the team'}
            className="w-full resize-none rounded-md border border-line bg-surface px-3 py-2 text-small text-fg outline-none focus:border-brand"
          />
          <div className="flex justify-end gap-2">
            <Btn onClick={() => { setMode(null); setNote(''); }}>Cancel</Btn>
            <Btn primary Icon={Check} onClick={submit}>
              {mode === 'resolve' ? 'Resolve ticket' : mode === 'false' ? 'Mark false alarm' : 'Add comment'}
            </Btn>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function Btn({ children, Icon, primary, onClick }) {
  return (
    <button type="button" onClick={onClick}
      className={cn('inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-small font-semibold transition',
        primary ? 'pk-sheen bg-fg text-surface shadow-sm hover:bg-fg/90' : 'border border-line bg-surface text-fg-secondary hover:bg-surface-sunken')}>
      {Icon ? <Icon className="h-3.5 w-3.5" strokeWidth={2.25} /> : null}
      {children}
    </button>
  );
}

function Timeline({ t, now }) {
  const events = [...t.events].sort((a, b) => b.at - a.at);
  return (
    <section className="rounded-xl border border-line bg-surface p-4 shadow-sm">
      <h3 className="text-caption font-semibold uppercase tracking-wide text-fg-subtle">Timeline</h3>
      <ol className="mt-3 flex flex-col">
        {events.map((e, i) => {
          const Icon = EVENT_ICON[e.action] || CircleDot;
          const bad = e.action === 'escalated';
          return (
            <li key={`${e.at}-${i}`} className="relative flex gap-3 pb-4 last:pb-0">
              {i < events.length - 1 ? <span className="absolute left-[13px] top-7 h-[calc(100%-1.25rem)] w-px bg-line" /> : null}
              <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full ring-1',
                bad ? 'bg-danger-soft text-danger-ink ring-danger-line' : 'bg-surface-sunken text-fg-secondary ring-line')}>
                <Icon className="h-3.5 w-3.5" strokeWidth={2.25} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-small text-fg"><span className="font-semibold">{e.actor}</span> · {e.note}</p>
                <p className="text-caption text-fg-subtle">{clockTime(e.at)} · {timeAgo(e.at, now)}</p>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
