/**
 * Smart Parking — the "intelligence" layer of the demo. FRONT END ONLY:
 * everything here is computed in the browser from the sample data and the
 * live simulation, so the meeting can see what the real product will do:
 *
 *   forecastLevels   when each level will be full, from its fill rate
 *   guidanceFor      which levels the entry signs should point to
 *   VEHICLES         sample ANPR history: who came in, where they parked,
 *                    what they did before (repeat offenders)
 *   journeyOf        a vehicle's path: gate → ramp → level → bay → exit
 *   buildInsights    the agent's own observations, each with an action
 *   HEATMAP          violations by level and hour (sample week)
 *   analyseTicket    why the AI flagged a ticket + what to do next
 *   ask              the "Ask Drishyam" copilot: plain question → answer
 */
import { LEVELS, OPERATORS, SITE, operatorOf, ticketLabel, typeOf } from './parking-data';

const MIN = 60_000;
const NOW = Date.now();
const OPEN = ['open', 'acknowledged', 'in_progress'];

/* ─────────────────────────────── forecast ─────────────────────────────── */
// Net cars per minute arriving on each level at this time of day (sample):
// basements fill first, the terrace last.
const INFLOW = { P1: 1.4, P2: 1.2, P4: 1.0, P5: 0.9, P6: 0.8, P7: 0.6, P8: 0.45, P9: 0.35, P10: 0.25 };

export function forecastLevels(occupancy) {
  return LEVELS.map((l) => {
    const occ = occupancy[l.code].occ;
    const free = l.carBays - occ;
    const rate = INFLOW[l.code];
    const mins = free <= 0 ? 0 : Math.round(free / rate);
    return {
      code: l.code, name: l.name, free, occ, carBays: l.carBays,
      pct: Math.round((occ / l.carBays) * 100),
      rate, mins, soon: mins < 45,
    };
  });
}

export function siteFullIn(occupancy) {
  const f = forecastLevels(occupancy);
  const free = f.reduce((s, x) => s + x.free, 0);
  const rate = f.reduce((s, x) => s + x.rate, 0);
  return Math.round(free / rate);
}

export function fmtMins(m) {
  if (m <= 0) return 'now';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60 ? `${m % 60} min` : ''}`.trim();
}

/** Point new arrivals at the three levels with the most room. */
export function guidanceFor(occupancy) {
  const f = forecastLevels(occupancy);
  const avoid = f.filter((x) => x.soon).map((x) => x.code);
  const to = [...f].sort((a, b) => b.free - a.free).slice(0, 3).map((x) => x.code);
  return { avoid, to };
}

/* ─────────────────────────────── vehicles ─────────────────────────────── */
const DAY = 24 * 60 * MIN;
const KINDS = ['Car', 'Car', 'Car', 'SUV', 'SUV', 'Van', 'Pickup', 'Two-wheeler'];
const COLOURS = ['White', 'Silver', 'Grey', 'Black', 'Red', 'Blue'];
const GATES = ['Gate 1 · North', 'Gate 2 · East', 'Gate 3 · Service road'];
const PERMITS = ['Visitor', 'Visitor', 'Visitor', 'Monthly pass', 'Monthly pass', 'Staff', 'Delivery permit'];
const RTO = ['GJ01', 'GJ01', 'GJ27', 'GJ18', 'GJ05', 'GJ06', 'MH12', 'RJ14'];

function rng(seed) {
  let s = seed;
  return () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
}

function makeVehicles() {
  const r = rng(42);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const letters = 'ABCDEFGHJKLMNPRSTUVWXZ';
  const out = [];
  // Plates the tickets already mention, with their story.
  const known = [
    { plate: 'GJ01 AV 3320', kind: 'Pickup', colour: 'White', level: 'P1', bay: 'P1 · Kerb (not a bay)', permit: 'Visitor', enteredMin: 4 * 60 + 18, gate: GATES[0],
      past: [{ daysAgo: 6, type: 'no_parking', level: 'P1' }, { daysAgo: 17, type: 'no_parking', level: 'P2' }], visits: 11 },
    { plate: 'GJ27 DM 4401', kind: 'SUV', colour: 'White', level: 'P4', bay: 'P4-C21', permit: 'Monthly pass', enteredMin: 4 * 60, gate: GATES[1], past: [], visits: 22 },
    { plate: 'GJ01 RT 2208', kind: 'Car', colour: 'White', level: 'P2', bay: 'P2 · Drop-off', permit: 'Visitor', enteredMin: 4 * 60 + 39, gate: GATES[0],
      past: [{ daysAgo: 2, type: 'overstay', level: 'P2' }, { daysAgo: 9, type: 'overstay', level: 'P2' }], visits: 7 },
    { plate: 'GJ01 CX 4471', kind: 'Pickup', colour: 'White', level: 'P1', bay: 'P1 · Kerb (not a bay)', permit: 'Delivery permit', enteredMin: 3 * 60 + 50, gate: GATES[2], past: [], visits: 31 },
    { plate: 'GJ27 DM 1190', kind: 'SUV', colour: 'White', level: 'P4', bay: 'P4 · Aisle B', permit: 'Visitor', enteredMin: 3 * 60 + 31, gate: GATES[1],
      past: [{ daysAgo: 12, type: 'blocking_aisle', level: 'P5' }], visits: 4 },
    { plate: 'GJ01 RT 8812', kind: 'Car', colour: 'White', level: 'P2', bay: 'P2 · Drop-off', permit: 'Visitor', enteredMin: 4 * 60 + 5, gate: GATES[0], past: [], visits: 2 },
    { plate: 'GJ18 BB 0623', kind: 'Van', colour: 'White', level: 'P2', bay: 'P2 · Lift lobby', permit: 'Delivery permit', enteredMin: 3 * 60 + 16, gate: GATES[2], past: [], visits: 19 },
    { plate: 'GJ05 KL 7735', kind: 'SUV', colour: 'White', level: 'P7', bay: 'P7 · Fire lane', permit: 'Visitor', enteredMin: 2 * 60 + 58, gate: GATES[0],
      past: [{ daysAgo: 1, type: 'fire_lane', level: 'P7' }, { daysAgo: 4, type: 'no_parking', level: 'P1' }, { daysAgo: 20, type: 'wrong_bay', level: 'P5' }], visits: 9 },
  ];
  for (const k of known) {
    out.push({
      ...k, enteredAt: NOW - k.enteredMin * MIN, exitedAt: null,
      violations: k.past.map((p) => ({ at: NOW - p.daysAgo * DAY, type: p.type, level: p.level })),
    });
  }
  for (let i = 0; i < 46; i += 1) {
    const kind = pick(KINDS);
    const level = kind === 'Two-wheeler' ? pick(['P1', 'P2', 'P4', 'P10']) : pick(LEVELS).code;
    const row = 'ABCDEF'[Math.floor(r() * 6)];
    const enteredMin = Math.round(10 + r() * 380);
    const exited = r() < 0.3;
    const plate = `${pick(RTO)} ${letters[Math.floor(r() * letters.length)]}${letters[Math.floor(r() * letters.length)]} ${String(Math.floor(1000 + r() * 8999))}`;
    const past = r() < 0.12 ? [{ at: NOW - Math.round(2 + r() * 25) * DAY, type: pick(['no_parking', 'overstay', 'wrong_bay']), level: pick(LEVELS).code }] : [];
    out.push({
      plate, kind, colour: pick(COLOURS), level,
      bay: kind === 'Two-wheeler' ? `${level} · 2W zone ${1 + Math.floor(r() * 8)}` : `${level}-${row}${String(1 + Math.floor(r() * 28)).padStart(2, '0')}`,
      permit: pick(PERMITS), gate: pick(GATES), enteredAt: NOW - enteredMin * MIN,
      exitedAt: exited ? NOW - Math.round(r() * Math.min(enteredMin - 5, 60)) * MIN : null,
      visits: 1 + Math.floor(r() * 25), violations: past,
    });
  }
  return out.sort((a, b) => b.enteredAt - a.enteredAt);
}

export const VEHICLES = makeVehicles();
const norm = (p) => String(p || '').replace(/\s+/g, '').toUpperCase();
export const vehicleOf = (plate) => VEHICLES.find((v) => norm(v.plate) === norm(plate)) || null;
export const searchVehicles = (q) => {
  const n = norm(q);
  return n ? VEHICLES.filter((v) => norm(v.plate).includes(n)) : VEHICLES;
};

/** Gate → ramp → level → bay (→ ticket) → exit, with times. */
export function journeyOf(v, tickets = []) {
  const t0 = v.enteredAt;
  const steps = [
    { kind: 'gate', label: `Entered at ${v.gate}`, detail: 'Plate read by the entry ANPR camera', at: t0 },
    { kind: 'ramp', label: `Up the ramp to ${v.level}`, detail: `Followed across ${v.level === 'P1' || v.level === 'P2' ? 3 : 4 + LEVELS.findIndex((l) => l.code === v.level)} cameras`, at: t0 + 1.5 * MIN },
    { kind: 'park', label: `Parked · ${v.bay}`, detail: v.bay.includes('·') && !v.bay.includes('2W') ? 'Not a parking bay' : 'Bay light turned red', at: t0 + 3.5 * MIN },
  ];
  const own = tickets.filter((t) => norm(t.plate) === norm(v.plate));
  for (const t of own) {
    steps.push({ kind: 'ticket', label: `${ticketLabel(t.number)} · ${typeOf(t.type).label}`, detail: t.zone, at: t.createdAt, ticketId: t.id });
  }
  if (v.exitedAt) steps.push({ kind: 'exit', label: 'Left the car park', detail: `${v.gate.split(' · ')[0]} exit ANPR`, at: v.exitedAt });
  return steps.sort((a, b) => a.at - b.at);
}

/* ─────────────────────────────── heatmap ──────────────────────────────── */
export const HOURS = Array.from({ length: 17 }, (_, i) => i + 6); // 06..22
export const HEATMAP = (() => {
  const r = rng(7);
  const hot = { P1: [8, 9, 17, 18], P2: [9, 10, 13, 18], P4: [9, 18], P7: [12], P5: [18] };
  return LEVELS.map((l) => ({
    code: l.code,
    cells: HOURS.map((h) => {
      let v = Math.floor(r() * 2.2);
      if ((hot[l.code] || []).includes(h)) v += 3 + Math.floor(r() * 4);
      if (h >= 17 && h <= 19) v += 1;
      return v;
    }),
  }));
})();

/* ─────────────────────────────── insights ─────────────────────────────── */
export function buildInsights({ tickets, occupancy, onShift }) {
  const out = [];
  const f = forecastLevels(occupancy);
  const soon = f.filter((x) => x.soon).sort((a, b) => a.mins - b.mins);
  const g = guidanceFor(occupancy);
  if (soon.length) {
    out.push({
      id: 'forecast', kind: 'predict', tone: 'warn', confidence: 0.86,
      title: `${soon.map((x) => x.code).join(', ')} will be full in about ${fmtMins(soon[0].mins)}`,
      detail: `At the current arrival rate (${soon[0].rate} cars a minute on ${soon[0].code}). ${g.to.join(', ')} have the most room.`,
      action: { kind: 'guidance', label: `Point entry signs to ${g.to.join(', ')}` },
    });
  }
  const byZone = new Map();
  for (const t of tickets) if (t.scene) byZone.set(`${t.level} · ${t.zone}`, (byZone.get(`${t.level} · ${t.zone}`) || 0) + 1);
  const top = [...byZone.entries()].sort((a, b) => b[1] - a[1])[0];
  if (top) {
    out.push({
      id: 'hotspot', kind: 'hotspot', tone: 'info', confidence: 0.92,
      title: `Hotspot: ${top[0]}`,
      detail: `${top[1]} tickets today and 11 this week, mostly 08:00–10:00 and 17:00–19:00. A bollard or a "No stopping" sign at this kerb would stop most of them.`,
      action: { kind: 'note', label: 'Send to facility manager' },
    });
  }
  const offenders = VEHICLES.filter((v) => v.violations.length >= 2 && !v.exitedAt);
  if (offenders.length) {
    const v = offenders.sort((a, b) => b.violations.length - a.violations.length)[0];
    out.push({
      id: 'offender', kind: 'offender', tone: 'crit', confidence: 0.97,
      title: `Repeat offender inside now: ${v.plate}`,
      detail: `${v.violations.length + 1} violations in 30 days (${[...new Set(v.violations.map((x) => typeOf(x.type).label.toLowerCase()))].join(', ')}). Parked on ${v.level} since ${new Date(v.enteredAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}.`,
      action: { kind: 'flag', label: 'Flag at the exit barrier', plate: v.plate },
    });
  }
  const load = OPERATORS.filter((o) => onShift[o.id] && o.role === 'Operator')
    .map((o) => ({ o, n: tickets.filter((t) => t.assignee === o.id && OPEN.includes(t.status)).length }))
    .sort((a, b) => b.n - a.n);
  if (load.length > 1 && load[0].n >= 2) {
    out.push({
      id: 'staff', kind: 'staff', tone: 'info', confidence: 0.8,
      title: `${load[0].o.name} has ${load[0].n} open tickets`,
      detail: `${load[0].o.levels.join(', ')} get the most violations at the evening peak. Moving Sunita (patrol, 0 open) to ${load[0].o.levels[0]} from 17:00 would cut the wait by about 4 minutes.`,
      action: { kind: 'note', label: 'Suggest to supervisor' },
    });
  }
  const fa = tickets.filter((t) => t.status === 'false_alarm').length;
  out.push({
    id: 'learn', kind: 'learn', tone: 'ok', confidence: 0.9,
    title: 'The agent learned from false alarms',
    detail: `${fa} false alarm today (delivery vehicle with a permit). Vehicles with a delivery permit now get 10 min in drop-off and kerb zones. False alarms on that rule are down 38% this week.`,
  });
  out.push({
    id: 'device', kind: 'device', tone: 'info', confidence: 0.74,
    title: 'Camera P9-C40 dropped twice this week',
    detail: 'Both times on section switch S-27, port 14. Likely a failing PoE port. Replacing it before the weekend avoids a blind spot on row 9K.',
    action: { kind: 'ticket', label: 'Open a maintenance ticket' },
  });
  return out;
}

/* ─────────────────────────────── ticket analysis ──────────────────────── */
export function analyseTicket(t, tickets) {
  const v = t.plate ? vehicleOf(t.plate) : null;
  const history = v ? v.violations : [];
  const sameZone = tickets.filter((x) => x.id !== t.id && x.zone === t.zone && x.level === t.level).length;
  const signals = [];
  if (t.conf) signals.push({ label: 'Vehicle detected', value: `${Math.round(t.conf * 100)}%`, pct: t.conf });
  if (t.dwellSec != null) signals.push({ label: 'Stopped longer than allowed', value: `${Math.round(t.dwellSec / t.limitSec * 10) / 10}× the limit`, pct: Math.min(1, t.dwellSec / (t.limitSec * 2)) });
  if (t.scene) signals.push({ label: 'Inside the zone', value: '94% of the vehicle', pct: 0.94 });
  if (v) signals.push({ label: 'Permit on file', value: v.permit, pct: v.permit === 'Delivery permit' ? 0.3 : 0.05, neutral: true });
  let score = signals.length ? Math.round((signals.filter((s) => !s.neutral).reduce((s, x) => s + x.pct, 0) / Math.max(1, signals.filter((s) => !s.neutral).length)) * 100) : null;
  if (v?.permit === 'Delivery permit') score = Math.max(40, score - 25);

  let suggestion = null;
  const patrol = operatorOf('sunita');
  if (['fire_lane', 'blocking_aisle', 'double_parking'].includes(t.type)) {
    suggestion = { text: `Send ${patrol.name} (patrol). She is 2 min away, last seen on ${t.level === 'P5' ? 'P6' : 'P5'}.`, action: { kind: 'reassign', to: 'sunita', label: `Send ${patrol.name.split(' ')[0]}` } };
  } else if (t.type === 'overstay') {
    suggestion = { text: 'The plate is linked to this visit. Add the overstay fee at the exit instead of sending someone.', action: { kind: 'fee', label: 'Add fee at exit' } };
  } else if (t.type === 'no_parking') {
    suggestion = history.length
      ? { text: `Repeat offender. Flag ${t.plate} at the exit barrier so security can talk to the driver.`, action: { kind: 'flag', label: 'Flag at exit' } }
      : { text: `Play the "No parking" announcement on ${t.level} first. Drivers move in under 2 min in 7 of 10 cases.`, action: { kind: 'pa', label: `Announce on ${t.level}` } };
  } else if (t.type === 'bay_light_fault') {
    suggestion = { text: 'Same controller (row 6F) had a fault 9 days ago. Check the light and the controller together.', action: null };
  }
  if (v?.permit === 'Delivery permit' && suggestion) {
    suggestion = { ...suggestion, text: `This vehicle has a delivery permit, so it may be allowed here. ${suggestion.text}` };
  }
  return { v, history, sameZone, signals, score, suggestion };
}

/* ─────────────────────────────── copilot ──────────────────────────────── */
export const SUGGESTED = [
  'What needs attention right now?',
  'Where is there space to park?',
  'When will the car park be full?',
  'Find GJ01 AV 3320',
  'Any repeat offenders inside?',
  'Who is busiest on shift?',
  'Summarise today',
];

const PLATE_RE = /\b([a-z]{2})\s?(\d{1,2})\s?([a-z]{1,3})\s?(\d{3,4})\b/i;

/** Plain question → { text, cards[] }. Cards are rendered by the copilot UI. */
export function ask(q, { tickets, occupancy, onShift }) {
  const s = q.toLowerCase();
  const open = tickets.filter((t) => OPEN.includes(t.status));
  const f = forecastLevels(occupancy);
  const plate = q.match(PLATE_RE);

  if (plate) {
    const v = vehicleOf(`${plate[1]}${plate[2]}${plate[3]}${plate[4]}`);
    if (!v) return { text: `I have no ANPR read for ${q.match(PLATE_RE)[0].toUpperCase()} today. It has not entered through any gate since 06:00.`, cards: [] };
    const own = tickets.filter((t) => norm(t.plate) === norm(v.plate));
    return {
      text: `${v.plate} is a ${v.colour.toLowerCase()} ${v.kind.toLowerCase()} (${v.permit.toLowerCase()}). It came in at ${v.gate} at ${new Date(v.enteredAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} and ${v.exitedAt ? 'has left' : `is parked at ${v.bay}`}.${own.length ? ` It has ${own.length} ticket${own.length > 1 ? 's' : ''} today.` : ''}${v.violations.length ? ` It had ${v.violations.length} earlier violation${v.violations.length > 1 ? 's' : ''} in the last 30 days.` : ''}`,
      cards: [{ type: 'vehicle', plate: v.plate }],
    };
  }
  if (/(hotspot|most violation|worst|problem area|where.*violation)/.test(s)) {
    const ins = buildInsights({ tickets, occupancy, onShift }).find((x) => x.kind === 'hotspot');
    return { text: ins ? `${ins.title.replace('Hotspot: ', 'The worst spot is ')}. ${ins.detail}` : 'No hotspot stands out today.', cards: [{ type: 'heat' }] };
  }
  if (/(repeat|offender|again|habitual)/.test(s)) {
    const vs = VEHICLES.filter((v) => v.violations.length >= 1 && !v.exitedAt).sort((a, b) => b.violations.length - a.violations.length).slice(0, 4);
    return { text: `${vs.length} vehicles inside right now have broken a rule before. ${vs[0].plate} is the one to watch: ${vs[0].violations.length} violations in 30 days.`, cards: vs.map((v) => ({ type: 'vehicle', plate: v.plate })) };
  }
  if (/(when|forecast|predict|peak|fill up|be full|run out)/.test(s)) {
    const soon = [...f].sort((a, b) => a.mins - b.mins);
    const g = guidanceFor(occupancy);
    return {
      text: `At the current arrival rate the whole car park is full in about ${fmtMins(siteFullIn(occupancy))}. ${soon[0].code} goes first (about ${fmtMins(soon[0].mins)}), then ${soon[1].code} (${fmtMins(soon[1].mins)}). The evening peak is around 18:00. I suggest pointing the entry signs to ${g.to.join(', ')}.`,
      cards: [{ type: 'forecast' }, { type: 'guidance' }],
    };
  }
  if (/(where|space|free|empty|available|room|park my|vacant)/.test(s)) {
    const best = [...f].sort((a, b) => b.free - a.free);
    const full = [...f].sort((a, b) => b.pct - a.pct)[0];
    return {
      text: `Most room is on ${best[0].code} (${best[0].free} free), ${best[1].code} (${best[1].free}) and ${best[2].code} (${best[2].free}). ${full.code} is the fullest at ${full.pct}%. ${SITE.carBays - f.reduce((x, y) => x + y.occ, 0)} car bays are free in all.`,
      cards: [{ type: 'levels' }],
    };
  }
  if (/(overdue|late|escalat|missed|breach)/.test(s)) {
    const late = open.filter((t) => t.escalation || (t.status === 'open' && Date.now() > t.slaDueAt));
    return {
      text: late.length ? `${late.length} ticket${late.length > 1 ? 's are' : ' is'} past the deadline and escalated to the supervisor.` : 'Nothing is overdue. Every open ticket has been picked up or is still inside its time.',
      cards: late.length ? [{ type: 'tickets', ids: late.map((t) => t.id) }] : [],
    };
  }
  if (/(attention|open|pending|urgent|need|ticket|issue|alert|happening)/.test(s)) {
    const sorted = [...open].sort((a, b) => ({ critical: 0, high: 1, medium: 2, low: 3 }[a.priority] - { critical: 0, high: 1, medium: 2, low: 3 }[b.priority]) || a.slaDueAt - b.slaDueAt);
    const first = sorted[0];
    return {
      text: sorted.length
        ? `${sorted.length} open ticket${sorted.length > 1 ? 's' : ''}. Most urgent: ${typeOf(first.type).label.toLowerCase()} on ${first.level} (${first.zone}), with ${operatorOf(first.assignee)?.name || 'nobody'}${first.status === 'open' ? ', not picked up yet' : ''}.`
        : 'Nothing is open. The agent is watching every camera.',
      cards: sorted.length ? [{ type: 'tickets', ids: sorted.slice(0, 5).map((t) => t.id) }] : [],
    };
  }
  if (/(who|busy|busiest|staff|operator|team|workload|on shift)/.test(s)) {
    const rows = OPERATORS.filter((o) => onShift[o.id]).map((o) => ({ o, n: open.filter((t) => t.assignee === o.id).length })).sort((a, b) => b.n - a.n);
    return {
      text: `${rows.length} people on shift. ${rows[0].o.name} is busiest with ${rows[0].n} open. ${rows.filter((r) => r.n === 0).map((r) => r.o.name.split(' ')[0]).slice(0, 3).join(', ')} have nothing open.`,
      cards: [{ type: 'people' }],
    };
  }
  if (/(camera|offline|health|device|light)/.test(s)) {
    return { text: `${SITE.cameras - 1} of ${SITE.cameras} cameras are online. P9-C40 (row 9K) dropped twice this week on switch S-27. There is 1 open bay-light fault on P6.`, cards: [] };
  }
  if (/(summar|report|today|brief|how.*going|overview|status)/.test(s)) {
    const done = tickets.filter((t) => ['resolved', 'false_alarm'].includes(t.status));
    const occ = f.reduce((x, y) => x + y.occ, 0);
    return {
      text: `So far today: ${tickets.length} tickets, ${done.length} closed, ${open.length} open, ${tickets.filter((t) => t.status === 'false_alarm').length} false alarm. The car park is ${Math.round(occ / SITE.carBays * 100)}% full (${SITE.carBays - occ} bays free). Most tickets are no-parking at the P1 ramp kerb. Everything was picked up inside its time except what is escalated now.`,
      cards: [{ type: 'levels' }, { type: 'tickets', ids: open.map((t) => t.id).slice(0, 3) }],
    };
  }
  return {
    text: 'I can answer questions about this car park from the live cameras and tickets. Try one of these:',
    cards: [{ type: 'suggest' }],
  };
}
