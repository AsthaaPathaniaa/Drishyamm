/**
 * Smart Parking demo store — sample data + a live simulation, front end only.
 *
 * Lives at module level (zustand) so the queue, the agent log and the
 * occupancy keep running while the user moves between tabs. The simulation:
 *
 *   occupancy   every 4 s each level drifts a few bays in or out;
 *   agent       every 45 s (or on "Simulate detection") the agent walks one
 *               scenario through detect → evidence → ticket → assign → notify;
 *   SLA         every 5 s: an open ticket past its SLA escalates to the
 *               supervisor, past twice the SLA to the facility manager.
 *
 * Every operator action (acknowledge, start, resolve, false alarm, reassign,
 * comment, new ticket) changes local state and writes the ticket timeline.
 */
import { create } from 'zustand';
import { toast } from '@/core/store/toastStore';
import {
  LEVELS, OPERATORS, SCENARIOS, finish, fmtDur, operatorOf, seedTickets, ticketLabel, typeOf,
} from './parking-data';
import { VEHICLES } from './parking-intel';

const OPEN = ['open', 'acknowledged', 'in_progress'];
const SUPERVISOR = 'imran';
const MANAGER = 'neha';
const ME = 'Control room';

let timers = [];

/* Live gate feed (ANPR reads at the barriers) — plates from the sample
 * vehicle list, so every row opens a real journey on the Vehicles tab. */
const GATE_NAMES = ['Gate 1 · North', 'Gate 2 · East', 'Gate 3 · Service road'];
function gateRead(seq) {
  const v = VEHICLES[Math.floor(Math.random() * VEHICLES.length)];
  const dir = v.exitedAt ? 'out' : Math.random() < 0.8 ? 'in' : 'out';
  return {
    id: `g${seq}`, at: Date.now(), dir, plate: v.plate, gate: GATE_NAMES[Math.floor(Math.random() * GATE_NAMES.length)],
    level: v.level, kind: v.kind,
    conf: Math.round(930 + Math.random() * 68) / 10, past: v.violations.length,
  };
}

function initialOccupancy() {
  const o = {};
  for (const l of LEVELS) {
    o[l.code] = {
      occ: Math.round(l.carBays * l.base),
      two: Math.round(l.twoWheeler * Math.min(0.95, l.base + 0.05)),
    };
  }
  return o;
}

function log(set, kind, text, extra = {}) {
  set((s) => ({ agentLog: [{ id: `${Date.now()}-${Math.random()}`, at: Date.now(), kind, text, ...extra }, ...s.agentLog].slice(0, 120) }));
}

function openCount(tickets, opId) {
  return tickets.filter((t) => t.assignee === opId && OPEN.includes(t.status)).length;
}

/** Routing: who should get a ticket of this type on this level. */
export function pickAssignee(tickets, onShift, type, level) {
  const on = OPERATORS.filter((o) => onShift[o.id]);
  const covers = (o) => (!o.levels.length || o.levels.includes(level)) && (!o.types.length || o.types.includes(type));
  let pool = [];
  if (type === 'bay_light_fault' || type === 'camera_offline') pool = on.filter((o) => o.role === 'Maintenance');
  else if (type === 'fire_lane') pool = on.filter((o) => o.role === 'Patrol');
  if (!pool.length) pool = on.filter((o) => o.role === 'Operator' && covers(o));
  if (!pool.length) pool = on.filter((o) => o.role === 'Supervisor');
  if (!pool.length) return { op: operatorOf(MANAGER), why: 'nobody on shift, sent to the facility manager' };
  pool.sort((a, b) => openCount(tickets, a.id) - openCount(tickets, b.id));
  const op = pool[0];
  const n = openCount(tickets, op.id);
  const what = op.role === 'Operator' ? `${level} operator` : op.role.toLowerCase();
  return { op, why: `${what}, on shift, ${n} open ticket${n === 1 ? '' : 's'}` };
}

function addEvent(t, action, actor, note) {
  return { ...t, events: [...t.events, { at: Date.now(), action, actor, note }] };
}

export const useParkingStore = create((set, get) => ({
  tickets: seedTickets(),
  nextNumber: 1037,
  occupancy: initialOccupancy(),
  agentLog: [],
  onShift: Object.fromEntries(OPERATORS.map((o) => [o.id, o.onShift])),
  scenarioIdx: 0,
  openId: null,
  detecting: false,
  started: false,
  tracked: 3842,
  gateFeed: Array.from({ length: 8 }, (_, i) => ({ ...gateRead(-i - 1), at: Date.now() - (i + 1) * 9000 })),
  gateSeq: 0,
  entriesToday: 2184,
  exitsToday: 1906,
  framesToday: 18_406_220,

  setOpenId: (id) => set({ openId: id }),

  start: () => {
    if (get().started) return;
    set({ started: true });
    log(set, 'info', `Agent online: watching ${725} cameras on 9 levels, 323 rule zones armed.`);
    timers.push(setInterval(() => get().tickOccupancy(), 4000));
    timers.push(setInterval(() => get().checkSla(), 5000));
    timers.push(setInterval(() => {
      const s = get();
      const tracked = Math.max(3000, s.tracked + Math.round((Math.random() - 0.5) * 60));
      set({ tracked, framesToday: s.framesToday + 725 * 6 * 6 });
      if (Math.random() < 0.55) {
        const l = LEVELS[Math.floor(Math.random() * LEVELS.length)];
        const msgs = [
          `${l.code}: ${Math.round(l.cameras * 0.98)} of ${l.cameras} cameras analysed in the last 6 s, ${Math.round(400 + Math.random() * 120)} vehicles tracked.`,
          `${l.code}: vehicle stopped in a rule zone, watching (${Math.round(3 + Math.random() * 8)} s so far, below the limit).`,
          `${l.code}: bay occupancy updated, ${get().occupancy[l.code].occ} of ${l.carBays} taken; bay lights in step.`,
          `${l.code}: vehicle left the rule zone before the limit, no ticket.`,
        ];
        log(set, 'info', msgs[Math.floor(Math.random() * msgs.length)]);
      }
    }, 6000));
    const gateTick = () => {
      const s = get();
      const r = gateRead(s.gateSeq + 1);
      set({
        gateSeq: s.gateSeq + 1,
        gateFeed: [r, ...s.gateFeed].slice(0, 40),
        entriesToday: s.entriesToday + (r.dir === 'in' ? 1 : 0),
        exitsToday: s.exitsToday + (r.dir === 'out' ? 1 : 0),
      });
      if (r.past && r.dir === 'in') log(set, 'warn', `${r.gate}: ${r.plate} entered — ${r.past} earlier violation${r.past > 1 ? 's' : ''}, watching it.`);
      timers.push(setTimeout(gateTick, 1800 + Math.random() * 2600));
    };
    timers.push(setTimeout(gateTick, 1200));
    timers.push(setTimeout(() => get().simulateDetection(), 15000));
    timers.push(setInterval(() => get().simulateDetection(), 45000));
  },

  stop: () => {
    timers.forEach((t) => { clearInterval(t); clearTimeout(t); });
    timers = [];
    set({ started: false });
  },

  tickOccupancy: () => set((s) => {
    const o = { ...s.occupancy };
    for (const l of LEVELS) {
      const cur = o[l.code];
      const target = l.carBays * l.base;
      const drift = Math.round((Math.random() - 0.5) * 5 + (target - cur.occ) * 0.08);
      const two = l.twoWheeler ? Math.min(l.twoWheeler, Math.max(0, cur.two + Math.round((Math.random() - 0.5) * 2))) : 0;
      o[l.code] = { occ: Math.min(l.carBays, Math.max(0, cur.occ + drift)), two };
    }
    return { occupancy: o };
  }),

  simulateDetection: () => {
    const s = get();
    if (s.detecting) return;
    const sc = SCENARIOS[s.scenarioIdx % SCENARIOS.length];
    set({ detecting: true, scenarioIdx: s.scenarioIdx + 1 });
    const ty = typeOf(sc.type);
    log(set, 'detect', `${sc.camera}: ${sc.vehicle} (conf ${sc.conf.toFixed(2)}) stationary ${fmtDur(sc.dwellSec)} in ${sc.zone}, limit ${fmtDur(sc.limitSec)}. Rule broken.`, { level: sc.level });
    setTimeout(() => {
      log(set, 'evidence', `Evidence captured from ${sc.camera}: picture, 6 s GIF, ${sc.scene === 'no_parking' ? 16 : 14} s clip (10 s before + after).`);
    }, 1400);
    setTimeout(() => {
      const st = get();
      const number = st.nextNumber;
      const { op, why } = pickAssignee(st.tickets, st.onShift, sc.type, sc.level);
      const now = Date.now();
      const t = finish({
        number, type: sc.type, priority: ty.priority, status: 'open', level: sc.level,
        camera: sc.camera, zone: sc.zone, scene: sc.scene, vehicle: sc.vehicle, conf: sc.conf,
        dwellSec: sc.dwellSec, limitSec: sc.limitSec, plate: sc.plate, entered: sc.entered,
        createdAt: now, slaMin: ty.slaMin, assignee: op.id, source: 'AI agent', fresh: true,
        events: [
          { at: now - 2200, action: 'detected', actor: 'AI agent', note: `${sc.vehicle} stationary ${fmtDur(sc.dwellSec)} in ${sc.zone} (limit ${fmtDur(sc.limitSec)}).` },
          { at: now - 800, action: 'evidence', actor: 'AI agent', note: 'Picture, 6 s GIF and video clip saved.' },
          { at: now, action: 'created', actor: 'AI agent', note: 'Ticket opened.' },
          { at: now, action: 'assigned', actor: 'Routing', note: `Assigned to ${op.name}: ${why}.` },
          { at: now, action: 'notified', actor: 'Routing', note: `${op.name} notified by ${op.channels.join(', ').replace(/, ([^,]*)$/, ' and $1')}.` },
        ],
      });
      set({ tickets: [t, ...st.tickets], nextNumber: number + 1, detecting: false });
      log(set, 'ticket', `${ticketLabel(number)} opened: ${ty.label} on ${sc.level}. Assigned to ${op.name} (${why}).`, { ticketId: t.id });
      log(set, 'notify', `Sent to ${op.name}: ${op.channels.join(' · ')}. Acknowledge within ${ty.slaMin} min.`, { ticketId: t.id });
      const fn = ty.priority === 'critical' || ty.priority === 'high' ? toast.warn : toast.info;
      fn(`${ticketLabel(number)} · ${ty.label}`, `${sc.level} · ${sc.zone}. Assigned to ${op.name}.`);
      setTimeout(() => set((x) => ({ tickets: x.tickets.map((k) => (k.id === t.id ? { ...k, fresh: false } : k)) })), 6000);
    }, 2600);
  },

  checkSla: () => {
    const now = Date.now();
    const s = get();
    let changed = false;
    const tickets = s.tickets.map((t) => {
      if (t.status !== 'open') return t;
      if (t.escalation === 0 && now > t.slaDueAt) {
        changed = true;
        const from = operatorOf(t.assignee);
        const sup = operatorOf(SUPERVISOR);
        let x = addEvent(t, 'escalated', 'Routing',
          `Not acknowledged within ${t.slaMin} min. Escalated from ${from?.name || 'unassigned'} to ${sup.name} (supervisor).`);
        x = { ...x, escalation: 1, assignee: SUPERVISOR, priority: t.priority === 'medium' ? 'high' : t.priority === 'low' ? 'medium' : t.priority };
        log(set, 'warn', `${ticketLabel(t.number)} escalated to ${sup.name}: not acknowledged within ${t.slaMin} min.`, { ticketId: t.id });
        toast.warn(`${ticketLabel(t.number)} escalated`, `Not acknowledged in ${t.slaMin} min. Now with ${sup.name}.`);
        return x;
      }
      if (t.escalation === 1 && now > t.createdAt + 2 * t.slaMin * 60_000) {
        changed = true;
        const mgr = operatorOf(MANAGER);
        log(set, 'warn', `${ticketLabel(t.number)} escalated to ${mgr.name} (level 2).`, { ticketId: t.id });
        return { ...addEvent(t, 'escalated', 'Routing', `Still open after twice the SLA. ${mgr.name} (facility manager) notified.`), escalation: 2 };
      }
      return t;
    });
    if (changed) set({ tickets });
  },

  update: (id, fn) => set((s) => ({ tickets: s.tickets.map((t) => (t.id === id ? fn(t) : t)) })),

  acknowledge: (id) => {
    get().update(id, (t) => ({ ...addEvent(t, 'acknowledged', operatorOf(t.assignee)?.name || ME, 'Acknowledged.'), status: 'acknowledged', ackAt: Date.now() }));
    const t = get().tickets.find((x) => x.id === id);
    toast.success(`${ticketLabel(t.number)} acknowledged`, `${operatorOf(t.assignee)?.name || ME} has it.`);
  },
  startWork: (id) => get().update(id, (t) => ({
    ...addEvent(t, 'in_progress', operatorOf(t.assignee)?.name || ME, 'On the way.'),
    status: 'in_progress', ackAt: t.ackAt || Date.now(),
  })),
  resolve: (id, outcome, note) => {
    const text = [outcome, note].filter(Boolean).join(': ');
    get().update(id, (t) => ({
      ...addEvent(t, 'resolved', operatorOf(t.assignee)?.name || ME, text || 'Resolved.'),
      status: 'resolved', resolvedAt: Date.now(), ackAt: t.ackAt || Date.now(), resolution: text,
    }));
    const t = get().tickets.find((x) => x.id === id);
    toast.success(`${ticketLabel(t.number)} resolved`, text || 'Closed.');
  },
  falseAlarm: (id, note) => {
    get().update(id, (t) => ({
      ...addEvent(t, 'false_alarm', ME, note || 'Marked as a false alarm.'),
      status: 'false_alarm', resolvedAt: Date.now(), resolution: note || 'False alarm.',
    }));
    const t = get().tickets.find((x) => x.id === id);
    toast.info(`${ticketLabel(t.number)} marked false alarm`, 'Kept for model feedback; no further alerts.');
  },
  reassign: (id, opId) => {
    const op = operatorOf(opId);
    get().update(id, (t) => ({
      ...addEvent(addEvent(t, 'assigned', ME, `Reassigned to ${op.name}.`), 'notified', 'Routing', `${op.name} notified by ${op.channels.join(', ')}.`),
      assignee: opId,
    }));
    toast.success('Reassigned', `${op.name} has been notified.`);
  },
  comment: (id, note) => get().update(id, (t) => addEvent(t, 'comment', ME, note)),
  reopen: (id) => get().update(id, (t) => ({ ...addEvent(t, 'reopened', ME, 'Reopened.'), status: 'open', resolvedAt: null, resolution: null })),

  createManual: ({ type, level, location, note }) => {
    const s = get();
    const ty = typeOf(type);
    const { op, why } = pickAssignee(s.tickets, s.onShift, type, level);
    const now = Date.now();
    const t = finish({
      number: s.nextNumber, type, priority: ty.priority, status: 'open', level,
      camera: location || `${level} · reported by control room`, zone: location || level, scene: null, vehicle: null,
      createdAt: now, slaMin: ty.slaMin, assignee: op.id, source: ME, reasonExtra: note || ty.reason, fresh: true,
      events: [
        { at: now, action: 'created', actor: ME, note: note || 'Opened by hand.' },
        { at: now, action: 'assigned', actor: 'Routing', note: `Assigned to ${op.name}: ${why}.` },
        { at: now, action: 'notified', actor: 'Routing', note: `${op.name} notified by ${op.channels.join(', ')}.` },
      ],
    });
    set({ tickets: [t, ...s.tickets], nextNumber: s.nextNumber + 1 });
    toast.success(`${ticketLabel(t.number)} opened`, `Assigned to ${op.name}.`);
    return t.id;
  },

  setOnShift: (id, on) => set((s) => ({ onShift: { ...s.onShift, [id]: on } })),

  /* ── AI actions (demo) ── */
  guidance: null,          // { to: ['P8','P9','P10'], at }
  flaggedPlates: {},       // plate -> at
  copilotOpen: false,
  chat: [],                // [{ role: 'user'|'ai', text, cards, at }]
  setCopilotOpen: (copilotOpen) => set({ copilotOpen }),

  /* Share / send to client (demo — nothing leaves the browser except the PDF
   * the user prints and a link copied to the clipboard). */
  share: null,                 // { kind: 'report'|'ticket'|'vehicle', id }
  sent: [],                    // history of shares this session
  openShare: (kind, id = null) => set({ share: { kind, id } }),
  closeShare: () => set({ share: null }),
  recordShare: (rec) => {
    const entry = { id: `s${Date.now()}`, at: Date.now(), ...rec };
    set((s) => ({ sent: [entry, ...s.sent].slice(0, 30) }));
    log(set, 'ok', `Shared ${rec.what} with ${rec.to} by ${rec.channel}${rec.expires ? ` · link expires ${rec.expires}` : ''}.`);
    return entry;
  },
  pushChat: (m) => set((s) => ({ chat: [...s.chat, { at: Date.now(), ...m }].slice(-40) })),
  clearChat: () => set({ chat: [] }),

  applyGuidance: (to) => {
    set({ guidance: { to, at: Date.now() } });
    log(set, 'ok', `Entry signs and kiosks updated: new arrivals sent to ${to.join(', ')}.`);
    toast.success('Entry signs updated', `New arrivals are directed to ${to.join(', ')}.`);
  },
  flagPlate: (plate) => {
    set((s) => ({ flaggedPlates: { ...s.flaggedPlates, [plate]: Date.now() } }));
    log(set, 'ok', `${plate} flagged at all exit barriers: security will be alerted when it leaves.`);
    toast.success(`${plate} flagged`, 'Security is alerted when it reaches an exit barrier.');
  },
  aiAction: (id, kind) => {
    const t = get().tickets.find((x) => x.id === id);
    if (!t) return;
    if (kind === 'flag') { get().flagPlate(t.plate); get().update(id, (x) => addEvent(x, 'comment', 'AI agent', `${t.plate} flagged at the exit barriers.`)); return; }
    const note = kind === 'fee' ? `Overstay fee added to ${t.plate}; charged at exit.` : kind === 'pa' ? `"No parking" announcement played on ${t.level} speakers.` : 'Suggested action applied.';
    get().update(id, (x) => addEvent(x, 'comment', 'AI agent', note));
    log(set, 'ok', `${ticketLabel(t.number)}: ${note}`, { ticketId: id });
    toast.success(ticketLabel(t.number), note);
  },
  note: (title, detail) => { log(set, 'ok', `${title}: ${detail}`); toast.success(title, detail); },
}));
