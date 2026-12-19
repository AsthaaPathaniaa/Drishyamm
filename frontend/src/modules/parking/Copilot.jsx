/**
 * "Ask Drishyam" — the parking copilot. A plain-language question about the
 * car park is answered from the live demo state (tickets, occupancy, ANPR
 * reads) by parking-intel.ask(); the answer streams in and carries cards the
 * operator can act on (open a ticket, apply sign guidance, look at a plate).
 *
 * FRONT END ONLY: the answers are computed rules over the sample data, so it
 * works offline in the meeting. The real build swaps ask() for an LLM call
 * with the same tools (tickets, occupancy, ANPR, routing).
 */
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Bot, Clock, RotateCcw, Sparkles } from 'lucide-react';
import { cn } from '@/core/lib/utils';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/core/ui/sheet';
import { OPERATORS, ticketLabel, typeOf } from './parking-data';
import { useParkingStore } from './useParkingStore';
import { HEATMAP, HOURS, SUGGESTED, ask, fmtMins, forecastLevels, guidanceFor, vehicleOf } from './parking-intel';
import { AiChip, Avatar, Plate, PriorityPill } from './parking-bits';
import { Heatmap } from './parking-art';

export default function Copilot({ onVehicle }) {
  const open = useParkingStore((s) => s.copilotOpen);
  const setOpen = useParkingStore((s) => s.setCopilotOpen);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="right" className="flex w-[min(30rem,100vw)] max-w-[100vw] flex-col gap-0 bg-surface-app p-0 sm:max-w-[30rem]">
        <Chat onVehicle={onVehicle} />
      </SheetContent>
    </Sheet>
  );
}

function Chat({ onVehicle }) {
  const chat = useParkingStore((s) => s.chat);
  const push = useParkingStore((s) => s.pushChat);
  const clear = useParkingStore((s) => s.clearChat);
  const [q, setQ] = useState('');
  const [thinking, setThinking] = useState(false);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [chat, thinking]);

  const send = (text) => {
    const t = (text ?? q).trim();
    if (!t || thinking) return;
    setQ('');
    push({ role: 'user', text: t });
    setThinking(true);
    setTimeout(() => {
      const s = useParkingStore.getState();
      const a = ask(t, { tickets: s.tickets, occupancy: s.occupancy, onShift: s.onShift });
      push({ role: 'ai', text: a.text, cards: a.cards, stream: true });
      setThinking(false);
    }, 650 + Math.random() * 500);
  };

  return (
    <>
      <header className="flex items-center gap-3 border-b border-line bg-surface px-4 py-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-fg text-surface"><Sparkles className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <SheetTitle className="text-body font-bold text-fg">Ask Drishyam</SheetTitle>
          <SheetDescription className="text-caption text-fg-muted">Answers from the live cameras, tickets and plate reads</SheetDescription>
        </div>
        {chat.length ? (
          <button type="button" onClick={clear} title="New conversation" className="mr-8 rounded-md p-1.5 text-fg-muted hover:bg-surface-sunken hover:text-fg">
            <RotateCcw className="h-4 w-4" />
          </button>
        ) : null}
      </header>

      <div className="pk-scroll flex-1 overflow-y-auto px-4 py-4">
        {chat.length === 0 ? <Welcome onPick={send} /> : (
          <ol className="flex flex-col gap-4">
            {chat.map((m, i) => (
              <li key={`${m.at}-${i}`}>
                {m.role === 'user' ? (
                  <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-fg px-3.5 py-2 text-small text-surface">{m.text}</div>
                ) : (
                  <Answer m={m} onPick={send} onVehicle={onVehicle} />
                )}
              </li>
            ))}
            {thinking ? (
              <li className="flex items-center gap-2 text-caption text-fg-muted">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-surface ring-1 ring-line"><Bot className="h-3.5 w-3.5" /></span>
                <span className="flex gap-1">
                  {[0, 1, 2].map((k) => <span key={k} className="h-1.5 w-1.5 animate-bounce rounded-full bg-fg-subtle" style={{ animationDelay: `${k * 120}ms` }} />)}
                </span>
                Looking at the cameras and tickets…
              </li>
            ) : null}
            <li ref={end} />
          </ol>
        )}
      </div>

      <form onSubmit={(e) => { e.preventDefault(); send(); }} className="border-t border-line bg-surface p-3">
        <div className="flex items-end gap-2 rounded-xl border border-line bg-surface-sunken p-1.5 focus-within:border-brand">
          <textarea
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
            rows={1}
            placeholder="Ask about levels, tickets, a plate, the team…"
            className="max-h-28 min-h-[2.25rem] flex-1 resize-none bg-transparent px-2 py-2 text-small text-fg outline-none placeholder:text-fg-subtle"
          />
          <button type="submit" disabled={!q.trim() || thinking}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-fg text-surface transition hover:bg-fg/90 disabled:opacity-40">
            <ArrowUp className="h-4 w-4" strokeWidth={2.5} />
          </button>
        </div>
        <p className="mt-1.5 px-1 text-[10px] text-fg-subtle">Demo: answers are worked out from the sample data on this page.</p>
      </form>
    </>
  );
}

function Welcome({ onPick }) {
  return (
    <div className="flex flex-col items-center gap-4 pt-4 text-center">
      <svg viewBox="0 0 120 90" className="h-24 w-32" aria-hidden>
        <rect x="14" y="22" width="92" height="56" rx="10" fill="var(--surface)" stroke="var(--line-strong)" />
        <rect x="24" y="34" width="44" height="7" rx="3.5" fill="var(--surface-muted)" />
        <rect x="24" y="47" width="64" height="7" rx="3.5" fill="var(--surface-muted)" />
        <rect x="24" y="60" width="32" height="7" rx="3.5" fill="var(--surface-muted)" />
        <circle cx="94" cy="22" r="15" fill="var(--text-primary)" />
        <path d="M94 12 l2.6 7.4 7.4 2.6 -7.4 2.6 -2.6 7.4 -2.6 -7.4 -7.4 -2.6 7.4 -2.6z" fill="var(--brand)" />
      </svg>
      <div>
        <p className="text-body font-bold text-fg">What do you want to know?</p>
        <p className="mt-1 text-small text-fg-muted">Ask in plain words. I read the same cameras, tickets and plate reads as the agent.</p>
      </div>
      <div className="flex flex-wrap justify-center gap-1.5">
        {SUGGESTED.map((s) => (
          <button key={s} type="button" onClick={() => onPick(s)}
            className="rounded-full border border-line bg-surface px-3 py-1.5 text-caption font-medium text-fg-secondary transition hover:border-brand/50 hover:bg-brand-soft hover:text-brand-ink">
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}

function useStream(text, on) {
  const [n, setN] = useState(on ? 0 : text.length);
  useEffect(() => {
    if (!on) return undefined;
    const id = setInterval(() => setN((x) => {
      if (x >= text.length) { clearInterval(id); return x; }
      return x + 3;
    }), 16);
    return () => clearInterval(id);
  }, [text, on]);
  return { shown: text.slice(0, n), done: n >= text.length };
}

function Answer({ m, onPick, onVehicle }) {
  const { shown, done } = useStream(m.text, m.stream);
  return (
    <div className="flex gap-2.5">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-fg text-surface"><Sparkles className="h-3.5 w-3.5" /></span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="text-small leading-relaxed text-fg">{shown}{done ? null : <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-fg-subtle align-middle" />}</p>
        {done ? (m.cards || []).map((c, i) => <Card key={i} c={c} onPick={onPick} onVehicle={onVehicle} />) : null}
      </div>
    </div>
  );
}

function Card({ c, onPick, onVehicle }) {
  const tickets = useParkingStore((s) => s.tickets);
  const occupancy = useParkingStore((s) => s.occupancy);
  const onShift = useParkingStore((s) => s.onShift);
  const guidance = useParkingStore((s) => s.guidance);
  const applyGuidance = useParkingStore((s) => s.applyGuidance);
  const setOpenId = useParkingStore((s) => s.setOpenId);
  const setCopilotOpen = useParkingStore((s) => s.setCopilotOpen);
  const flagged = useParkingStore((s) => s.flaggedPlates);
  const box = 'rounded-xl border border-line bg-surface p-3 shadow-sm';

  if (c.type === 'suggest') {
    return (
      <div className="flex flex-wrap gap-1.5">
        {SUGGESTED.map((s) => <button key={s} type="button" onClick={() => onPick(s)} className="rounded-full border border-line bg-surface px-2.5 py-1 text-caption text-fg-secondary hover:bg-surface-sunken">{s}</button>)}
      </div>
    );
  }
  if (c.type === 'tickets') {
    const list = c.ids.map((id) => tickets.find((t) => t.id === id)).filter(Boolean);
    return (
      <ul className={cn(box, 'flex flex-col divide-y divide-line-subtle p-0')}>
        {list.map((t) => (
          <li key={t.id}>
            <button type="button" onClick={() => { setOpenId(t.id); setCopilotOpen(false); }} className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-surface-sunken">
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5"><span className="truncate text-small font-semibold text-fg">{typeOf(t.type).label}</span><PriorityPill priority={t.priority} /></span>
                <span className="block truncate text-caption text-fg-muted">{ticketLabel(t.number)} · {t.level} · {t.zone}</span>
              </span>
              <Avatar id={t.assignee} size="h-6 w-6" />
            </button>
          </li>
        ))}
      </ul>
    );
  }
  if (c.type === 'levels' || c.type === 'forecast') {
    const f = forecastLevels(occupancy);
    const rows = c.type === 'levels' ? [...f].sort((a, b) => b.free - a.free) : [...f].sort((a, b) => a.mins - b.mins);
    return (
      <div className={box}>
        <p className="mb-2 flex items-center gap-1.5 text-caption font-semibold text-fg-muted">
          {c.type === 'forecast' ? <><Clock className="h-3.5 w-3.5" />Full in, at the current arrival rate <AiChip>Forecast</AiChip></> : 'Free bays by level'}
        </p>
        <ul className="flex flex-col gap-1">
          {rows.map((x) => (
            <li key={x.code} className="grid grid-cols-[2.2rem_minmax(0,1fr)_4.5rem] items-center gap-2">
              <span className="text-caption font-bold text-fg">{x.code}</span>
              <span className="h-2 overflow-hidden rounded-full bg-surface-muted">
                <span className={cn('block h-full rounded-full', x.pct >= 90 ? 'bg-danger' : x.pct >= 75 ? 'bg-warning' : 'bg-fg-muted')} style={{ width: `${x.pct}%` }} />
              </span>
              <span className={cn('text-right text-caption font-semibold tabular-nums', c.type === 'forecast' && x.soon ? 'text-warning-ink' : 'text-fg-secondary')}>
                {c.type === 'levels' ? `${x.free} free` : fmtMins(x.mins)}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (c.type === 'guidance') {
    const g = guidanceFor(occupancy);
    const applied = guidance && guidance.to.join() === g.to.join();
    return (
      <div className={cn(box, 'flex items-center gap-3')}>
        <div className="min-w-0 flex-1">
          <p className="text-small font-semibold text-fg">Send new arrivals to {g.to.join(', ')}</p>
          <p className="text-caption text-fg-muted">Updates the entry signs, the kiosks and the driver app.</p>
        </div>
        <button type="button" disabled={applied} onClick={() => applyGuidance(g.to)}
          className="h-8 shrink-0 rounded-lg pk-sheen bg-fg px-3 text-caption font-bold text-surface shadow-sm hover:bg-fg/90 active:scale-[0.98] disabled:bg-surface-muted disabled:text-fg-muted">
          {applied ? 'Applied' : 'Apply'}
        </button>
      </div>
    );
  }
  if (c.type === 'people') {
    const rows = OPERATORS.filter((o) => onShift[o.id]).map((o) => ({ o, n: tickets.filter((t) => t.assignee === o.id && ['open', 'acknowledged', 'in_progress'].includes(t.status)).length })).sort((a, b) => b.n - a.n);
    const max = Math.max(1, ...rows.map((r) => r.n));
    return (
      <ul className={cn(box, 'flex flex-col gap-1.5')}>
        {rows.map(({ o, n }) => (
          <li key={o.id} className="grid grid-cols-[1.5rem_7rem_minmax(0,1fr)_1.5rem] items-center gap-2">
            <Avatar id={o.id} size="h-6 w-6" />
            <span className="truncate text-caption text-fg-secondary">{o.name}</span>
            <span className="h-2 overflow-hidden rounded-full bg-surface-muted"><span className="block h-full rounded-full bg-fg-muted" style={{ width: `${(n / max) * 100}%` }} /></span>
            <span className="text-right text-caption font-semibold tabular-nums text-fg">{n}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (c.type === 'vehicle') {
    const v = vehicleOf(c.plate);
    if (!v) return null;
    return (
      <div className={cn(box, 'flex items-center gap-3')}>
        <Plate plate={v.plate} flagged={!!flagged[v.plate]} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-small font-semibold text-fg">{v.colour} {v.kind.toLowerCase()} · {v.exitedAt ? 'left' : v.bay}</p>
          <p className="truncate text-caption text-fg-muted">{v.permit}{v.violations.length ? ` · ${v.violations.length} past violation${v.violations.length > 1 ? 's' : ''}` : ''}</p>
        </div>
        <button type="button" onClick={() => { onVehicle(v.plate); setCopilotOpen(false); }} className="h-8 shrink-0 rounded-lg border border-line px-2.5 text-caption font-semibold text-fg-secondary hover:bg-surface-sunken">Journey</button>
      </div>
    );
  }
  if (c.type === 'heat') {
    return <div className={box}><Heatmap rows={HEATMAP} hours={HOURS} compact /></div>;
  }
  return null;
}

export function AskButton() {
  const setOpen = useParkingStore((s) => s.setCopilotOpen);
  return (
    <button type="button" onClick={() => setOpen(true)}
      className="pk-sheen group inline-flex h-9 items-center gap-2 rounded-lg bg-fg pl-2.5 pr-2 text-small font-semibold text-surface shadow-[0_1px_0_rgb(255_255_255/0.12)_inset,0_1px_2px_rgb(0_0_0/0.2)] outline-none transition hover:bg-fg/90 focus-visible:ring-2 focus-visible:ring-brand/40 active:scale-[0.98]">
      <Sparkles className="h-4 w-4 text-brand transition-transform group-hover:rotate-12" strokeWidth={2.25} />
      Ask AI
      <kbd className="hidden rounded border border-white/20 bg-white/10 px-1 font-mono text-[10px] font-medium text-surface/80 sm:inline">/</kbd>
    </button>
  );
}

