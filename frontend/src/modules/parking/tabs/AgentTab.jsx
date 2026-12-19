/**
 * AI agent — what the monitoring agent does, step by step, the rules it
 * applies per zone, what it keeps as evidence, and its live log.
 */
import {
  ArrowRight, BellRing, Camera, Film, Route, ScanSearch, ShieldAlert, Ticket, Timer,
} from 'lucide-react';
import { Check, ChevronRight, Smartphone } from 'lucide-react';
import { EVIDENCE, LEVELS, SCENARIOS, SITE, ZONE_RULES, fmtDur, operatorOf, typeOf } from '../parking-data';
import { useParkingStore } from '../useParkingStore';
import { Avatar, Panel, PriorityPill } from '../parking-bits';
import { RingGauge } from '../parking-art';
import { AgentFeed } from './ControlRoom';

const STEPS = [
  { Icon: ScanSearch, title: 'Detect', text: 'Finds every car, two-wheeler, bus and truck in each frame.' },
  { Icon: Route, title: 'Track', text: 'Follows each vehicle, so one car is one subject, not one alert per frame.' },
  { Icon: Timer, title: 'Apply the rule', text: 'Starts the clock when a vehicle stops in a zone and checks it against that zone’s limit.' },
  { Icon: Film, title: 'Capture evidence', text: 'Saves a picture, a 6 s GIF and a clip from 10 s before to 5 s after.' },
  { Icon: Ticket, title: 'Open a ticket', text: 'One ticket per vehicle per zone, with the reason written out.' },
  { Icon: Route, title: 'Assign', text: 'Sends it to the on-shift operator who covers that level and type, with the fewest open tickets.' },
  { Icon: BellRing, title: 'Notify', text: 'App push, email with the picture and GIF, WhatsApp, and a toast in the control room.' },
  { Icon: ShieldAlert, title: 'Escalate', text: 'Not acknowledged within the SLA? It goes to the supervisor, then the facility manager.' },
];

export default function AgentTab() {
  const log = useParkingStore((s) => s.agentLog);
  const framesToday = useParkingStore((s) => s.framesToday);
  const tracked = useParkingStore((s) => s.tracked);
  const tickets = useParkingStore((s) => s.tickets);
  const agentTickets = tickets.filter((t) => t.source === 'AI agent');
  const falseAlarms = agentTickets.filter((t) => t.status === 'false_alarm').length;

  return (
    <div className="flex flex-col gap-4">
      <DetectionStory />

      <Panel title="How the agent works" subtitle="Every camera, every frame. A ticket only when a rule is really broken.">
        <ol className="grid gap-px overflow-hidden bg-line-subtle sm:grid-cols-2 xl:grid-cols-4">
          {STEPS.map((s, i) => (
            <li key={s.title} className="relative flex gap-3 bg-surface px-4 py-3.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
                <s.Icon className="h-4 w-4" strokeWidth={2} />
              </span>
              <div className="min-w-0">
                <p className="text-small font-semibold text-fg"><span className="text-fg-subtle tabular-nums">{i + 1}.</span> {s.title}</p>
                <p className="mt-0.5 text-caption leading-relaxed text-fg-muted">{s.text}</p>
              </div>
              {i % 4 !== 3 ? <ArrowRight className="absolute -right-2 top-1/2 z-10 hidden h-4 w-4 -translate-y-1/2 rounded-full bg-surface text-fg-subtle xl:block" /> : null}
            </li>
          ))}
        </ol>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Panel title="Rules by zone" subtitle="Drawn once per camera; the agent applies them on every frame">
            <table className="w-full text-left">
              <thead className="border-b border-line bg-surface-sunken text-caption font-semibold uppercase tracking-wide text-fg-subtle">
                <tr><th className="px-4 py-2">Zone</th><th className="px-3 py-2">Ticket after</th><th className="px-3 py-2">Opens</th><th className="px-3 py-2">Priority</th><th className="px-4 py-2 text-right">Zones</th></tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {ZONE_RULES.map((r) => {
                  const ty = r.ticket ? typeOf(r.ticket) : null;
                  return (
                    <tr key={r.kind}>
                      <td className="px-4 py-2.5 text-small font-medium text-fg">{r.kind}</td>
                      <td className="px-3 py-2.5 text-small text-fg-secondary">{r.ticket ? `${r.dwell} stationary` : '—'}</td>
                      <td className="px-3 py-2.5 text-small text-fg-secondary">{ty ? ty.label : 'Bay lights + signs only'}</td>
                      <td className="px-3 py-2.5">{ty ? <PriorityPill priority={ty.priority} /> : <span className="text-caption text-fg-subtle">—</span>}</td>
                      <td className="px-4 py-2.5 text-right text-small tabular-nums text-fg-muted">{r.zones.toLocaleString('en-IN')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Panel>

          <Panel title="Evidence kept with each ticket">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 p-4 text-small sm:grid-cols-4">
              <Stat k="Picture" v="Full frame, vehicle boxed" />
              <Stat k="GIF" v="6 s, sent in the email" />
              <Stat k="Video clip" v="10 s before + 5 s after" />
              <Stat k="Kept for" v="90 days (configurable)" />
            </dl>
          </Panel>

          <Panel title="Cameras watched" subtitle={`${SITE.cameras} cameras · ${SITE.anprCameras} ANPR at entries and exits`}>
            <div className="grid grid-cols-3 gap-px bg-line-subtle sm:grid-cols-5 xl:grid-cols-9">
              {LEVELS.map((l) => (
                <div key={l.code} className="bg-surface px-3 py-2.5">
                  <p className="text-small font-bold text-fg">{l.code}</p>
                  <p className="flex items-center gap-1 text-caption text-fg-muted"><Camera className="h-3 w-3" />{l.cameras}</p>
                  <p className="text-caption font-semibold text-success-ink">{l.code === 'P9' ? `${l.cameras - 1} online` : 'All online'}</p>
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="Today">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 p-4 text-small sm:grid-cols-4">
              <Stat k="Frames analysed" v={framesToday.toLocaleString('en-IN')} />
              <Stat k="Vehicles tracked now" v={tracked.toLocaleString('en-IN')} />
              <Stat k="Tickets opened by the agent" v={agentTickets.length} />
              <Stat k="Marked false alarm" v={`${falseAlarms} (fed back to the model)`} />
            </dl>
          </Panel>
        </div>

        <AgentFeed log={log} max={40} title="Agent log" className="xl:max-h-[52rem]" />
      </div>
    </div>
  );
}

function Stat({ k, v }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-fg-subtle">{k}</dt>
      <dd className="mt-0.5 font-semibold text-fg tabular-nums">{v}</dd>
    </div>
  );
}

/** One real detection, told left to right: saw → timed → ticket → phone. */
function Step({ n, title, children, sub }) {
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-line bg-surface p-3 shadow-sm">
      <p className="flex items-center gap-2 text-small font-bold text-fg">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-fg text-[10.5px] font-bold text-surface">{n}</span>{title}
      </p>
      <div className="mt-2.5 flex flex-1 items-center justify-center">{children}</div>
      <p className="mt-2.5 text-caption leading-relaxed text-fg-muted">{sub}</p>
    </div>
  );
}

function Arrow() {
  return (
    <div className="hidden items-center justify-center xl:flex">
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-surface ring-1 ring-line"><ChevronRight className="h-4 w-4 text-fg-muted" /></span>
    </div>
  );
}

function DetectionStory() {
  const sc = SCENARIOS[0];
  const ev = EVIDENCE[sc.scene];
  const ty = typeOf(sc.type);
  const op = operatorOf('ravi');
  return (
    <Panel title="One detection, start to finish" subtitle="A real detection on real CCTV footage, the way the agent handles every one">
      <div className="grid gap-3 p-4 xl:grid-cols-[minmax(0,1.5fr)_2rem_minmax(0,1fr)_2rem_minmax(0,1.1fr)_2rem_minmax(0,1fr)]">
        <Step n={1} title="The camera sees it" sub={`${sc.camera}. The AI boxes the ${sc.vehicle.toLowerCase()} and follows it frame to frame.`}>
          <img src={ev.gif} alt="Detection on the camera" className="aspect-video w-full rounded-lg object-cover ring-1 ring-line" />
        </Step>
        <Arrow />
        <Step n={2} title="The rule clock runs out" sub={`${sc.zone}: a vehicle may stand here ${fmtDur(sc.limitSec)}. This one stayed ${fmtDur(sc.dwellSec)}.`}>
          <RingGauge pct={100} size={118} stroke={12}>
            <span className="text-[24px] font-extrabold leading-none tabular-nums text-danger-ink">{sc.dwellSec}s</span>
            <span className="mt-0.5 text-[10.5px] text-fg-subtle">limit {sc.limitSec}s</span>
          </RingGauge>
        </Step>
        <Arrow />
        <Step n={3} title="A ticket opens itself" sub="With the reason, the picture, a GIF and a 16 s clip. Routed to the operator of that level.">
          <div className="w-full rounded-lg border border-line bg-surface-sunken p-3">
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-semibold text-fg-subtle tabular-nums">PK-01036</span>
              <PriorityPill priority={ty.priority} />
            </div>
            <p className="mt-1 text-small font-bold text-fg">{ty.label}</p>
            <p className="text-caption text-fg-muted">{sc.level} · {sc.zone}</p>
            <div className="mt-2 flex gap-1">
              {['Picture', 'GIF', 'Clip'].map((x) => <span key={x} className="rounded bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-fg-secondary ring-1 ring-line">{x}</span>)}
            </div>
            <div className="mt-2 flex items-center gap-1.5 border-t border-line-subtle pt-2">
              <Avatar id="ravi" size="h-5 w-5" /><span className="text-caption text-fg-secondary">{op.name}</span>
            </div>
          </div>
        </Step>
        <Arrow />
        <Step n={4} title="The operator's phone rings" sub="App push, WhatsApp and email. No answer in 10 min, it goes to the supervisor.">
          <div className="relative w-[9.5rem] rounded-[1.4rem] border-[5px] border-fg bg-surface-sunken px-2 pb-3 pt-5 shadow-md">
            <span className="absolute left-1/2 top-1.5 h-1.5 w-10 -translate-x-1/2 rounded-full bg-fg" />
            <div className="rounded-lg bg-surface p-2 shadow-sm ring-1 ring-line">
              <p className="flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wide text-fg-subtle"><Smartphone className="h-2.5 w-2.5" />Drishyam · now</p>
              <p className="mt-0.5 text-[11px] font-bold leading-tight text-fg">{ty.label} · {sc.level}</p>
              <img src={ev.image} alt="" className="mt-1 aspect-video w-full rounded object-cover" />
              <span className="mt-1.5 flex items-center justify-center gap-1 rounded bg-brand py-1 text-[10px] font-bold text-white"><Check className="h-3 w-3" />Acknowledge</span>
            </div>
          </div>
        </Step>
      </div>
    </Panel>
  );
}
