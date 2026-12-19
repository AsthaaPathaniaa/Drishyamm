/* eslint-disable react-refresh/only-export-components -- small shared helpers next to their components */
/**
 * Small shared pieces for the Smart Parking pages. Colour follows the
 * console's restrained rule: red = critical/high, amber = medium, grey =
 * everything informational; brand orange only for "selected".
 */
import { useEffect, useState } from 'react';
import { cn } from '@/core/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/core/ui/tooltip';
import { operatorOf } from './parking-data';

export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function Panel({ title, subtitle, actions, children, className, bodyClassName }) {
  return (
    <section className={cn('flex min-w-0 flex-col rounded-xl border border-line bg-surface shadow-sm', className)}>
      {title ? (
        <header className="flex items-center justify-between gap-3 border-b border-line-subtle px-4 py-3">
          <div className="min-w-0">
            <h2 className="truncate text-heading font-semibold text-fg">{title}</h2>
            {subtitle ? <p className="truncate text-caption text-fg-muted">{subtitle}</p> : null}
          </div>
          {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      <div className={cn('min-h-0 flex-1', bodyClassName)}>{children}</div>
    </section>
  );
}

export function Kpi({ Icon, label, value, sub, tone = 'ok', tip }) {
  const ink = tone === 'crit' ? 'text-danger-ink' : tone === 'warn' ? 'text-warning-ink' : 'text-fg';
  const badge = tone === 'crit' ? 'bg-danger-soft text-danger-ink'
    : tone === 'warn' ? 'bg-warning-soft text-warning-ink'
      : 'bg-brand-soft text-brand';
  const card = (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-sm">
      <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${badge}`}>
        <Icon className="h-4 w-4" strokeWidth={2} />
      </span>
      <p className="mt-3 truncate text-[11.5px] font-medium text-fg-muted">{label}</p>
      <p className={`mt-1 truncate text-[20px] font-extrabold leading-none tracking-tight tabular-nums ${ink}`}>{value}</p>
      {sub ? <p className="mt-1.5 truncate text-[10.5px] text-fg-subtle">{sub}</p> : null}
    </div>
  );
  if (!tip) return card;
  return (
    <Tooltip>
      <TooltipTrigger asChild><div>{card}</div></TooltipTrigger>
      <TooltipContent className="max-w-[20rem] text-[10.5px] leading-relaxed" side="top" variant="card">{tip}</TooltipContent>
    </Tooltip>
  );
}

const PRIORITY = {
  critical: 'bg-danger text-white',
  high: 'bg-danger-soft text-danger-ink border border-danger-line',
  medium: 'bg-warning-soft text-warning-ink border border-warning-line',
  low: 'bg-surface-muted text-fg-muted border border-line',
};
export function PriorityPill({ priority }) {
  return (
    <span className={cn('inline-flex h-5 items-center rounded-full px-2 text-[10.5px] font-semibold uppercase tracking-wide', PRIORITY[priority] || PRIORITY.low)}>
      {priority}
    </span>
  );
}

export const STATUS_LABEL = {
  open: 'Open', acknowledged: 'Acknowledged', in_progress: 'In progress',
  resolved: 'Resolved', false_alarm: 'False alarm', closed: 'Closed',
};
const STATUS_DOT = {
  open: 'bg-danger', acknowledged: 'bg-warning', in_progress: 'bg-warning',
  resolved: 'bg-success', false_alarm: 'bg-fg-subtle', closed: 'bg-fg-subtle',
};
export function StatusPill({ status }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-small font-medium text-fg-secondary">
      <span className={cn('h-2 w-2 rounded-full', STATUS_DOT[status] || 'bg-fg-subtle')} />
      {STATUS_LABEL[status] || status}
    </span>
  );
}

/** Time left to acknowledge (open), or how it went (done). */
export function SlaCell({ t, now }) {
  if (t.status === 'resolved' || t.status === 'false_alarm' || t.status === 'closed') {
    const took = t.resolvedAt && t.createdAt ? Math.round((t.resolvedAt - t.createdAt) / 60000) : null;
    return <span className="text-small text-fg-muted tabular-nums">{took != null ? `Closed in ${took} min` : 'Closed'}</span>;
  }
  if (t.status !== 'open') {
    const ack = t.ackAt ? Math.max(0, Math.round((t.ackAt - t.createdAt) / 60000)) : null;
    return <span className="text-small text-fg-muted tabular-nums">{ack != null ? `Acked in ${ack} min` : 'Acknowledged'}</span>;
  }
  const left = Math.round((t.slaDueAt - now) / 1000);
  if (left <= 0) {
    return <span className="text-small font-semibold text-danger-ink tabular-nums">Overdue {fmtClock(-left)}</span>;
  }
  const warn = left < t.slaMin * 30;
  return (
    <span className={cn('text-small font-semibold tabular-nums', warn ? 'text-warning-ink' : 'text-fg-secondary')}>
      {fmtClock(left)} left
    </span>
  );
}

export function fmtClock(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function timeAgo(at, now = Date.now()) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min ago`;
}

export function clockTime(at) {
  return new Date(at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function Avatar({ id, name, size = 'h-7 w-7' }) {
  const n = name || operatorOf(id)?.name || '?';
  const initials = n.split(' ').map((p) => p[0]).slice(0, 2).join('');
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center rounded-full bg-surface-muted text-[10.5px] font-bold text-fg-secondary ring-1 ring-line', size)}>
      {initials}
    </span>
  );
}

export function Assignee({ id }) {
  const op = operatorOf(id);
  if (!op) return <span className="text-small text-fg-subtle">Unassigned</span>;
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <Avatar id={id} />
      <span className="min-w-0">
        <span className="block truncate text-small font-medium text-fg">{op.name}</span>
        <span className="block truncate text-caption text-fg-subtle">{op.role}</span>
      </span>
    </span>
  );
}

/** Indian number plate, drawn: white plate, black rim, blue IND strip. */
export function Plate({ plate, size = 'md', flagged }) {
  const big = size === 'lg';
  return (
    <span className={cn('inline-flex shrink-0 items-stretch overflow-hidden rounded-[4px] border-[1.5px] border-fg bg-white font-mono font-bold uppercase leading-none tracking-wider text-[#0F172A]',
      big ? 'text-[18px]' : 'text-[11.5px]', flagged && 'ring-2 ring-danger ring-offset-1')}>
      <span className={cn('flex flex-col items-center justify-center bg-[#1E40AF] font-sans font-bold text-white', big ? 'px-1.5 text-[8px]' : 'px-1 text-[6px]')}>IND</span>
      <span className={big ? 'px-2.5 py-1.5' : 'px-1.5 py-[3px]'}>{plate}</span>
    </span>
  );
}

/** Small "AI" chip used wherever a figure is the agent's own conclusion. */
export function AiChip({ children = 'AI', className }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full bg-fg px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-surface', className)}>
      <svg viewBox="0 0 16 16" className="h-2.5 w-2.5" fill="currentColor"><path d="M8 0l1.8 5.2L15 7l-5.2 1.8L8 14l-1.8-5.2L1 7l5.2-1.8z" /></svg>
      {children}
    </span>
  );
}
