/**
 * Ticket queue — every parking ticket today, filterable by status, type,
 * level and person. A row opens the ticket. "New ticket" opens one by hand
 * (customer complaint, light fault seen on patrol…) and routes it the same
 * way the agent's tickets are routed.
 */
import { useMemo, useState } from 'react';
import { Columns3, List, Plus, Search, Ticket, UserRound, X } from 'lucide-react';
import { cn } from '@/core/lib/utils';
import { EVIDENCE, LEVELS, OPERATORS, PRIORITY_ORDER, TICKET_TYPES, operatorOf, ticketLabel, typeOf } from '../parking-data';
import { useParkingStore } from '../useParkingStore';
import { Btn, Seg } from '../parking-ui';
import { Assignee, Avatar, Panel, PriorityPill, SlaCell, StatusPill, clockTime, timeAgo, useNow } from '../parking-bits';

const STATUS_FILTERS = [
  { id: 'active', label: 'Active', match: (t) => ['open', 'acknowledged', 'in_progress'].includes(t.status) },
  { id: 'open', label: 'Not acknowledged', match: (t) => t.status === 'open' },
  { id: 'escalated', label: 'Escalated', match: (t) => t.escalation > 0 && !['resolved', 'false_alarm'].includes(t.status) },
  { id: 'done', label: 'Closed', match: (t) => ['resolved', 'false_alarm'].includes(t.status) },
  { id: 'all', label: 'All', match: () => true },
];

const selectCls = 'h-9 rounded-lg border border-line bg-surface px-2.5 text-small text-fg-secondary outline-none focus:border-brand';

export default function TicketsTab() {
  const now = useNow(1000);
  const tickets = useParkingStore((s) => s.tickets);
  const setOpenId = useParkingStore((s) => s.setOpenId);
  const [status, setStatus] = useState('active');
  const [type, setType] = useState('all');
  const [level, setLevel] = useState('all');
  const [who, setWho] = useState('all');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState('board');

  const counts = useMemo(() => Object.fromEntries(STATUS_FILTERS.map((f) => [f.id, tickets.filter(f.match).length])), [tickets]);

  const rows = useMemo(() => {
    const f = STATUS_FILTERS.find((x) => x.id === status);
    const needle = q.trim().toLowerCase();
    return tickets
      .filter(view === 'board' ? () => true : f.match)
      .filter((t) => type === 'all' || t.type === type)
      .filter((t) => level === 'all' || t.level === level)
      .filter((t) => who === 'all' || t.assignee === who)
      .filter((t) => !needle || [ticketLabel(t.number), t.zone, t.camera, t.vehicle, t.plate, typeOf(t.type).label]
        .filter(Boolean).some((v) => String(v).toLowerCase().includes(needle)))
      .sort((a, b) => {
        const ao = ['resolved', 'false_alarm'].includes(a.status) ? 1 : 0;
        const bo = ['resolved', 'false_alarm'].includes(b.status) ? 1 : 0;
        return ao - bo || PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || b.createdAt - a.createdAt;
      });
  }, [tickets, status, type, level, who, q, view]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {view === 'list' ? <div className="flex flex-wrap gap-1 rounded-lg border border-line bg-surface-sunken p-1">
          {STATUS_FILTERS.map((f) => (
            <button key={f.id} type="button" onClick={() => setStatus(f.id)}
              className={cn('inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-small transition',
                status === f.id ? 'border-brand/50 bg-brand-soft font-semibold text-brand-ink' : 'border-transparent text-fg-muted hover:text-fg')}>
              {f.label}
              <span className="rounded-full bg-surface px-1.5 text-caption font-semibold tabular-nums text-fg-muted">{counts[f.id]}</span>
            </button>
          ))}
        </div> : null}
        <label className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ticket, plate, zone…"
            className="h-9 w-52 rounded-lg border border-line bg-surface pl-8 pr-3 text-small outline-none focus:border-brand" />
        </label>
        <select className={selectCls} value={type} onChange={(e) => setType(e.target.value)}>
          <option value="all">All types</option>
          {TICKET_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select>
        <select className={selectCls} value={level} onChange={(e) => setLevel(e.target.value)}>
          <option value="all">All levels</option>
          {LEVELS.map((l) => <option key={l.code} value={l.code}>{l.code} · {l.name}</option>)}
        </select>
        <select className={selectCls} value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="all">Everyone</option>
          {OPERATORS.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <div className="ml-auto flex items-center gap-2">
          <Seg
            size="md"
            label="View"
            value={view}
            onChange={setView}
            options={[{ id: 'board', label: 'Board', Icon: Columns3 }, { id: 'list', label: 'List', Icon: List }]}
          />
          <Btn variant="primary" Icon={Plus} onClick={() => setCreating(true)}>New ticket</Btn>
        </div>
      </div>

      {creating ? <NewTicket onClose={() => setCreating(false)} /> : null}

      {view === 'board' ? <Board rows={rows} now={now} onOpen={setOpenId} /> : (
      <Panel bodyClassName="overflow-x-auto">
        <table className="w-full min-w-[60rem] text-left">
          <thead className="border-b border-line bg-surface-sunken text-caption font-semibold uppercase tracking-wide text-fg-subtle">
            <tr>
              <th className="px-4 py-2.5">Ticket</th>
              <th className="px-3 py-2.5">Where</th>
              <th className="px-3 py-2.5">Evidence</th>
              <th className="px-3 py-2.5">Assigned to</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">SLA</th>
              <th className="px-4 py-2.5 text-right">Opened</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {rows.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-small text-fg-muted">
                <Ticket className="mx-auto mb-2 h-5 w-5 text-fg-subtle" />No tickets match these filters.
              </td></tr>
            ) : rows.map((t) => {
              const ev = t.scene ? EVIDENCE[t.scene] : null;
              return (
                <tr key={t.id} onClick={() => setOpenId(t.id)}
                  className={cn('cursor-pointer transition hover:bg-surface-sunken', t.fresh && 'bg-danger-soft/50 shadow-[inset_3px_0_0_var(--danger)]')}>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="text-caption font-semibold text-fg-muted tabular-nums">{ticketLabel(t.number)}</span>
                      <PriorityPill priority={t.priority} />
                    </div>
                    <p className="mt-0.5 text-small font-semibold text-fg">{typeOf(t.type).label}</p>
                    <p className="text-caption text-fg-subtle">{t.source}</p>
                  </td>
                  <td className="px-3 py-2.5">
                    <p className="text-small font-medium text-fg">{t.level} · {t.zone}</p>
                    <p className="text-caption text-fg-subtle">{t.camera}</p>
                  </td>
                  <td className="px-3 py-2.5">
                    {ev ? <img src={ev.image} alt="" className="h-10 w-16 rounded object-cover ring-1 ring-line" /> : <span className="text-caption text-fg-subtle">—</span>}
                  </td>
                  <td className="px-3 py-2.5"><Assignee id={t.assignee} /></td>
                  <td className="px-3 py-2.5">
                    <StatusPill status={t.status} />
                    {t.escalation ? <p className="text-[10.5px] font-semibold uppercase text-danger-ink">Escalated</p> : null}
                  </td>
                  <td className="px-3 py-2.5"><SlaCell t={t} now={now} /></td>
                  <td className="px-4 py-2.5 text-right text-small text-fg-muted tabular-nums">{clockTime(t.createdAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>
      )}
    </div>
  );
}

const COLUMNS = [
  { id: 'open', title: 'New', hint: 'Waiting for someone to pick it up', match: (t) => t.status === 'open' },
  { id: 'ack', title: 'Picked up', hint: 'Acknowledged, not on site yet', match: (t) => t.status === 'acknowledged' },
  { id: 'way', title: 'On the way', hint: 'Someone is going to the spot', match: (t) => t.status === 'in_progress' },
  { id: 'done', title: 'Closed', hint: 'Resolved or false alarm', match: (t) => t.status === 'resolved' || t.status === 'false_alarm' || t.status === 'closed' },
];

function Board({ rows, now, onOpen }) {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {COLUMNS.map((c) => {
        const items = rows.filter(c.match);
        const late = c.id === 'open' && items.some((t) => now > t.slaDueAt);
        return (
          <section key={c.id} className="flex min-w-0 flex-col rounded-xl border border-line bg-surface-sunken">
            <header className="flex items-center justify-between gap-2 px-3 py-2.5">
              <div className="min-w-0">
                <h3 className="flex items-center gap-2 text-small font-bold text-fg">
                  <span className={cn('h-2 w-2 rounded-full', c.id === 'open' ? (late ? 'bg-danger' : 'bg-warning') : c.id === 'done' ? 'bg-success' : 'bg-fg-muted')} />
                  {c.title}
                  <span className="rounded-full bg-surface px-1.5 text-caption font-semibold tabular-nums text-fg-muted ring-1 ring-line">{items.length}</span>
                </h3>
                <p className="truncate text-[10.5px] text-fg-subtle">{c.hint}</p>
              </div>
            </header>
            <ul className="pk-scroll flex max-h-[44rem] flex-col gap-2 overflow-auto px-2 pb-2">
              {items.length === 0 ? (
                <li className="rounded-lg border border-dashed border-line-strong px-3 py-6 text-center text-caption text-fg-subtle">Nothing here</li>
              ) : items.map((t) => <BoardCard key={t.id} t={t} now={now} onOpen={() => onOpen(t.id)} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function BoardCard({ t, now, onOpen }) {
  const ev = t.scene ? EVIDENCE[t.scene] : null;
  const done = ['resolved', 'false_alarm', 'closed'].includes(t.status);
  return (
    <li>
      <button type="button" onClick={onOpen}
        className={cn('flex w-full flex-col overflow-hidden rounded-lg border bg-surface text-left shadow-sm transition hover:border-line-strong hover:shadow',
          t.fresh ? 'border-danger-line' : 'border-line', done && 'opacity-80')}>
        {ev && !done ? (
          <span className="relative block aspect-[16/7] bg-black">
            <img src={ev.image} alt="" className="h-full w-full object-cover" />
            <span className="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white">{t.camera.split(' · ')[0]}</span>
          </span>
        ) : null}
        <span className="flex flex-col gap-1 p-2.5">
          <span className="flex items-center justify-between gap-2">
            <span className="text-[10.5px] font-semibold tabular-nums text-fg-subtle">{ticketLabel(t.number)}</span>
            <PriorityPill priority={t.priority} />
          </span>
          <span className="text-small font-bold leading-tight text-fg">{typeOf(t.type).label}</span>
          <span className="truncate text-caption text-fg-muted">{t.level} · {t.zone}</span>
          <span className="mt-1 flex items-center justify-between gap-2 border-t border-line-subtle pt-2">
            <span className="flex min-w-0 items-center gap-1.5">
              {t.assignee ? <Avatar id={t.assignee} size="h-5 w-5" /> : <UserRound className="h-4 w-4 text-fg-subtle" />}
              <span className="truncate text-caption text-fg-secondary">{operatorOf(t.assignee)?.name.split(' ')[0] || 'Unassigned'}</span>
            </span>
            {done ? <span className="text-caption text-fg-subtle">{timeAgo(t.resolvedAt || t.createdAt, now)}</span> : <SlaCell t={t} now={now} />}
          </span>
          {t.escalation && !done ? <span className="text-[10px] font-semibold uppercase tracking-wide text-danger-ink">Escalated · level {t.escalation}</span> : null}
        </span>
      </button>
    </li>
  );
}

function NewTicket({ onClose }) {
  const createManual = useParkingStore((s) => s.createManual);
  const setOpenId = useParkingStore((s) => s.setOpenId);
  const [type, setType] = useState('customer_help');
  const [level, setLevel] = useState('P1');
  const [location, setLocation] = useState('');
  const [note, setNote] = useState('');
  return (
    <Panel title="New ticket" subtitle="Routed to the right person the same way as the agent's tickets"
      actions={<button type="button" onClick={onClose} className="rounded-md p-1 text-fg-muted hover:bg-surface-sunken"><X className="h-4 w-4" /></button>}>
      <div className="grid gap-3 p-4 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-caption font-medium text-fg-muted">Type
          <select className={selectCls} value={type} onChange={(e) => setType(e.target.value)}>
            {TICKET_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-caption font-medium text-fg-muted">Level
          <select className={selectCls} value={level} onChange={(e) => setLevel(e.target.value)}>
            {LEVELS.map((l) => <option key={l.code} value={l.code}>{l.code} · {l.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-caption font-medium text-fg-muted">Where exactly
          <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. Bay 4C-12, Kiosk K-03"
            className="h-9 rounded-lg border border-line bg-surface px-3 text-small text-fg outline-none focus:border-brand" />
        </label>
        <label className="flex flex-col gap-1 text-caption font-medium text-fg-muted sm:col-span-3">What happened
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder={typeOf(type).reason}
            className="resize-none rounded-lg border border-line bg-surface px-3 py-2 text-small text-fg outline-none focus:border-brand" />
        </label>
        <div className="flex justify-end gap-2 sm:col-span-3">
          <button type="button" onClick={onClose} className="h-9 rounded-lg border border-line px-3 text-small font-semibold text-fg-secondary hover:bg-surface-sunken">Cancel</button>
          <button type="button"
            onClick={() => { const id = createManual({ type, level, location: location.trim() ? `${level} · ${location.trim()}` : '', note: note.trim() }); onClose(); setOpenId(id); }}
            className="h-9 rounded-lg pk-sheen bg-fg px-3 text-small font-semibold text-surface shadow-sm hover:bg-fg/90 active:scale-[0.98]">Open ticket</button>
        </div>
      </div>
    </Panel>
  );
}
