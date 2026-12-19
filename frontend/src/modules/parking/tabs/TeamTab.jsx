/**
 * Team & rules — who handles tickets (role, levels, types, shift), how a
 * ticket finds its person (routing), what happens when nobody answers
 * (escalation), and the ticket types with their SLA.
 */
import { ArrowDown, BellRing, Bot, Hand, Mail, MessageCircle, MonitorSmartphone, Smartphone, Timer, Wrench } from 'lucide-react';
import { cn } from '@/core/lib/utils';
import { ESCALATION, OPERATORS, ROUTING, TICKET_TYPES } from '../parking-data';
import { useParkingStore } from '../useParkingStore';
import { Assignee, Panel, PriorityPill } from '../parking-bits';
import { Accordion, AccordionItem } from '../parking-ui';

function Fact({ k, v }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10.5px] font-semibold uppercase tracking-wide text-fg-subtle">{k}</dt>
      <dd className="mt-0.5 text-small text-fg-secondary">{v}</dd>
    </div>
  );
}

const OPEN = ['open', 'acknowledged', 'in_progress'];
const ROUTE_OF = {
  fire_lane: 0, no_parking: 1, blocking_aisle: 1, double_parking: 1, overstay: 2, wrong_bay: 2,
  bay_light_fault: 3, camera_offline: 3, customer_help: 4, lost_vehicle: 4,
};
const CHANNEL_ICON = { App: Smartphone, Email: Mail, WhatsApp: MessageCircle };

export default function TeamTab() {
  const onShift = useParkingStore((s) => s.onShift);
  const setOnShift = useParkingStore((s) => s.setOnShift);
  const tickets = useParkingStore((s) => s.tickets);
  const typeLabel = (k) => TICKET_TYPES.find((t) => t.key === k)?.label || k;

  return (
    <div className="flex flex-col gap-4">
      <Panel title="Operators" subtitle="Switch someone off shift and new tickets route around them" bodyClassName="overflow-x-auto">
        <table className="w-full min-w-[56rem] text-left">
          <thead className="border-b border-line bg-surface-sunken text-caption font-semibold uppercase tracking-wide text-fg-subtle">
            <tr>
              <th className="px-4 py-2">Person</th><th className="px-3 py-2">Levels</th><th className="px-3 py-2">Ticket types</th>
              <th className="px-3 py-2">Shift</th><th className="px-3 py-2">Notified by</th><th className="px-3 py-2 text-right">Open</th><th className="px-4 py-2 text-right">On shift</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {OPERATORS.map((o) => {
              const n = tickets.filter((t) => t.assignee === o.id && OPEN.includes(t.status)).length;
              const on = onShift[o.id];
              return (
                <tr key={o.id} className={cn(!on && 'opacity-60')}>
                  <td className="px-4 py-2.5"><Assignee id={o.id} /></td>
                  <td className="px-3 py-2.5 text-small text-fg-secondary">{o.levels.length ? o.levels.join(', ') : 'All levels'}</td>
                  <td className="px-3 py-2.5 text-small text-fg-secondary">{o.types.length ? o.types.map(typeLabel).join(', ') : 'All types'}</td>
                  <td className="px-3 py-2.5 text-small tabular-nums text-fg-secondary">{o.shift}</td>
                  <td className="px-3 py-2.5">
                    <span className="flex gap-1.5">
                      {o.channels.map((c) => {
                        const I = CHANNEL_ICON[c] || BellRing;
                        return <span key={c} title={c} className="inline-flex items-center gap-1 rounded-md bg-surface-muted px-1.5 py-0.5 text-caption text-fg-muted"><I className="h-3 w-3" />{c}</span>;
                      })}
                    </span>
                  </td>
                  <td className={cn('px-3 py-2.5 text-right text-small font-semibold tabular-nums', n ? 'text-warning-ink' : 'text-fg-subtle')}>{n}</td>
                  <td className="px-4 py-2.5 text-right">
                    <button type="button" role="switch" aria-checked={on} onClick={() => setOnShift(o.id, !on)}
                      className={cn('relative inline-flex h-5 w-9 items-center rounded-full transition', on ? 'bg-brand' : 'bg-line-strong')}>
                      <span className={cn('inline-block h-4 w-4 rounded-full bg-white shadow transition', on ? 'translate-x-4' : 'translate-x-0.5')} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Routing" subtitle="How a ticket finds its person">
          <ul className="divide-y divide-line-subtle">
            {ROUTING.map((r) => (
              <li key={r.when} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-4 px-4 py-2.5">
                <span className="text-small font-medium text-fg">{r.when}</span>
                <span className="text-small text-fg-secondary">{r.to}<span className="block text-caption text-fg-subtle">{r.escalate}</span></span>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title="Escalation" subtitle="When nobody acknowledges in time">
          <ol className="flex flex-col gap-1 p-4">
            {ESCALATION.map((e, i) => (
              <li key={e.step}>
                <div className="flex items-start gap-3 rounded-lg border border-line px-3 py-2.5">
                  <span className={cn('mt-0.5 inline-flex h-6 shrink-0 items-center rounded-full px-2 text-[10.5px] font-bold uppercase',
                    i >= 2 ? 'bg-danger-soft text-danger-ink' : 'bg-surface-muted text-fg-muted')}>{e.step}</span>
                  <div className="min-w-0">
                    <p className="text-small font-medium text-fg">{e.who}</p>
                    <p className="text-caption text-fg-subtle">{e.when}</p>
                  </div>
                </div>
                {i < ESCALATION.length - 1 ? <ArrowDown className="mx-auto my-0.5 h-3.5 w-3.5 text-fg-subtle" /> : null}
              </li>
            ))}
          </ol>
        </Panel>
      </div>

      <section className="flex flex-col gap-2">
        <div className="flex items-end justify-between gap-3 px-1">
          <div>
            <h2 className="text-heading font-semibold text-fg">Ticket types & SLA</h2>
            <p className="text-caption text-fg-muted">Open one to see the rule, what the ticket says and who gets it. SLA = minutes to acknowledge before it escalates.</p>
          </div>
          <span className="hidden shrink-0 text-caption text-fg-subtle sm:block">{TICKET_TYPES.length} types</span>
        </div>
        <Accordion>
          {TICKET_TYPES.map((t, i) => {
            const today = tickets.filter((x) => x.type === t.key);
            const openN = today.filter((x) => OPEN.includes(x.status)).length;
            const route = ROUTING[ROUTE_OF[t.key] ?? -1];
            return (
              <AccordionItem
                key={t.key}
                defaultOpen={i === 0}
                Icon={t.source === 'AI agent' ? Bot : t.source.includes('Kiosk') || t.source.includes('help') ? Hand : Wrench}
                title={t.label}
                sub={t.rule}
                count={today.length || null}
                right={(
                  <span className="flex items-center gap-2">
                    <PriorityPill priority={t.priority} />
                    <span className="inline-flex h-6 items-center gap-1 rounded-md bg-surface-sunken px-2 text-[11px] font-semibold tabular-nums text-fg-secondary ring-1 ring-inset ring-line"><Timer className="h-3 w-3" />{t.slaMin} min</span>
                  </span>
                )}
              >
                <dl className="grid gap-3 rounded-lg bg-surface-sunken/70 p-3 sm:grid-cols-2 xl:grid-cols-4">
                  <Fact k="Raised by" v={t.source} />
                  <Fact k="Rule that triggers it" v={t.rule} />
                  <Fact k="Reason written on the ticket" v={t.reason} />
                  <Fact k="Today" v={`${today.length} ticket${today.length === 1 ? '' : 's'}, ${openN} still open`} />
                  <Fact k="Goes to" v={route ? route.to : 'The operator on shift for that level'} />
                  <Fact k="If nobody answers" v={route?.escalate || `Supervisor after ${t.slaMin} min, manager after ${t.slaMin * 2} min`} />
                  <Fact k="Evidence" v={t.source === 'AI agent' ? 'Picture, 4 s GIF and 20 s clip' : 'Photo from the person who raised it'} />
                  <Fact k="Priority" v={<PriorityPill priority={t.priority} />} />
                </dl>
              </AccordionItem>
            );
          })}
        </Accordion>
      </section>

      <Panel title="Notification channels">
        <div className="grid gap-px bg-line-subtle sm:grid-cols-2 xl:grid-cols-4">
          {[
            { I: MonitorSmartphone, k: 'Control room', v: 'Toast + ticket queue, live' },
            { I: Smartphone, k: 'Drishyam app', v: 'Push with picture; acknowledge from the phone' },
            { I: Mail, k: 'Email', v: 'Picture inline, GIF attached, link to the ticket' },
            { I: MessageCircle, k: 'WhatsApp / SMS', v: 'Short message with the ticket link' },
          ].map(({ I, k, v }) => (
            <div key={k} className="flex gap-3 bg-surface px-4 py-3">
              <I className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
              <div><p className="text-small font-semibold text-fg">{k}</p><p className="text-caption text-fg-muted">{v}</p></div>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}
