/**
 * AI Smart Parking — SAMPLE DATA for the demo page.
 *
 * Front end only: nothing here comes from the backend yet. The site figures
 * come from the client's Bill of Quantities (P1, P2, P4–P10, 1,504 car bays,
 * 70 two-wheeler zones, 725 cameras installed); the per-level split, people,
 * cameras and tickets are made up for the demo.
 *
 * The evidence media are REAL: YOLOv8n vehicle detections + tracking on real
 * CCTV footage, with the zone and the dwell timer drawn on — see assets/.
 */
import noParkingJpg from './assets/no_parking.jpg';
import noParkingGif from './assets/no_parking.gif';
import noParkingMp4 from './assets/no_parking.mp4';
import aisleJpg from './assets/blocking_aisle.jpg';
import aisleGif from './assets/blocking_aisle.gif';
import aisleMp4 from './assets/blocking_aisle.mp4';
import overstayJpg from './assets/overstay.jpg';
import overstayGif from './assets/overstay.gif';
import overstayMp4 from './assets/overstay.mp4';

export const SITE = {
  name: 'Multi-level car park',
  levels: 'P1, P2, P4–P10',
  carBays: 1504,
  twoWheelerZones: 70,
  cameras: 725,
  anprCameras: 47,
  bayLights: 1658,
  kiosks: 15,
};

// BOQ totals, demo per-level split (replace with the site layout's numbers).
export const LEVELS = [
  { code: 'P1',  name: 'Basement 1', carBays: 168, twoWheeler: 20, cameras: 84, base: 0.88 },
  { code: 'P2',  name: 'Basement 2', carBays: 168, twoWheeler: 20, cameras: 84, base: 0.82 },
  { code: 'P4',  name: 'Level 4',    carBays: 166, twoWheeler: 10, cameras: 76, base: 0.79 },
  { code: 'P5',  name: 'Level 5',    carBays: 166, twoWheeler: 0,  cameras: 72, base: 0.74 },
  { code: 'P6',  name: 'Level 6',    carBays: 166, twoWheeler: 0,  cameras: 72, base: 0.69 },
  { code: 'P7',  name: 'Level 7',    carBays: 166, twoWheeler: 0,  cameras: 72, base: 0.61 },
  { code: 'P8',  name: 'Level 8',    carBays: 166, twoWheeler: 0,  cameras: 72, base: 0.52 },
  { code: 'P9',  name: 'Level 9',    carBays: 166, twoWheeler: 0,  cameras: 72, base: 0.41 },
  { code: 'P10', name: 'Terrace',    carBays: 172, twoWheeler: 20, cameras: 121, base: 0.28 },
];

/** The three evidence sets (real detections on real footage). */
export const EVIDENCE = {
  no_parking:     { image: noParkingJpg, gif: noParkingGif, clip: noParkingMp4, clipSec: 16 },
  blocking_aisle: { image: aisleJpg,     gif: aisleGif,     clip: aisleMp4,     clipSec: 14 },
  overstay:       { image: overstayJpg,  gif: overstayGif,  clip: overstayMp4,  clipSec: 14 },
};

export const PRIORITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

export const TICKET_TYPES = [
  { key: 'fire_lane',       label: 'Fire lane blocked',      source: 'AI agent', priority: 'critical', slaMin: 5,
    reason: 'A vehicle is standing in a fire lane / emergency route.', rule: 'Vehicle stationary in a fire-lane zone for 10 s' },
  { key: 'no_parking',      label: 'No-parking violation',   source: 'AI agent', priority: 'high',     slaMin: 10,
    reason: 'A vehicle has been standing in a no-parking area.', rule: 'Vehicle stationary in a no-parking zone for 20 s' },
  { key: 'blocking_aisle',  label: 'Aisle blocked',          source: 'AI agent', priority: 'high',     slaMin: 10,
    reason: 'A vehicle has stopped in the driving aisle and is blocking traffic.', rule: 'Vehicle stationary in a driving aisle for 45 s' },
  { key: 'wrong_bay',       label: 'Wrong bay',              source: 'AI agent', priority: 'medium',   slaMin: 20,
    reason: 'A vehicle is in a bay reserved for another vehicle type.', rule: 'Car in an EV, accessible or two-wheeler bay for 30 s' },
  { key: 'overstay',        label: 'Overstay',               source: 'AI agent', priority: 'medium',   slaMin: 30,
    reason: 'A vehicle has stayed longer than the allowed time.', rule: 'Vehicle in a timed bay or drop-off lane past its limit' },
  { key: 'double_parking',  label: 'Double parking',         source: 'AI agent', priority: 'high',     slaMin: 10,
    reason: 'A vehicle is parked across two bays or behind a parked vehicle.', rule: 'Vehicle overlapping two bays for 60 s' },
  { key: 'bay_light_fault', label: 'Bay light fault',        source: 'Bay-light controller', priority: 'medium', slaMin: 60,
    reason: 'A bay light shows a colour that does not match the camera.', rule: 'Light says free while the camera sees a car (or the reverse) for 2 min' },
  { key: 'camera_offline',  label: 'Camera offline',         source: 'Camera health', priority: 'medium', slaMin: 30,
    reason: 'A parking camera stopped sending video.', rule: 'No video from a camera for 2 min' },
  { key: 'customer_help',   label: 'Customer help request',  source: 'Kiosk / help point', priority: 'medium', slaMin: 15,
    reason: 'A customer asked for help at a kiosk.', rule: 'Help button pressed on a kiosk' },
  { key: 'other',           label: 'Other',                  source: 'Operator', priority: 'low', slaMin: 60,
    reason: 'Opened by an operator.', rule: 'Opened by hand' },
];
export const typeOf = (key) => TICKET_TYPES.find((t) => t.key === key) || TICKET_TYPES[TICKET_TYPES.length - 1];

export const ZONE_RULES = [
  { kind: 'Fire lane',         dwell: '10 s',   ticket: 'fire_lane',      zones: 18 },
  { kind: 'No-parking area',   dwell: '20 s',   ticket: 'no_parking',     zones: 64 },
  { kind: 'Driving aisle',     dwell: '45 s',   ticket: 'blocking_aisle', zones: 112 },
  { kind: 'EV / accessible bay', dwell: '30 s', ticket: 'wrong_bay',      zones: 46 },
  { kind: 'Two-wheeler zone',  dwell: '30 s',   ticket: 'wrong_bay',      zones: 70 },
  { kind: 'Drop-off lane',     dwell: '5 min',  ticket: 'overstay',       zones: 9 },
  { kind: 'Car bay',           dwell: 'occupancy only', ticket: null,     zones: 1504 },
];

export const OPERATORS = [
  { id: 'ravi',   name: 'Ravi Kumar',     role: 'Operator',         levels: ['P1', 'P2'],        types: [],  shift: '06:00–14:00', onShift: true,  channels: ['App', 'Email', 'WhatsApp'], phone: '+91 98•• ••• 214' },
  { id: 'priya',  name: 'Priya Sharma',   role: 'Operator',         levels: ['P4', 'P5', 'P6'],  types: [],  shift: '06:00–14:00', onShift: true,  channels: ['App', 'Email'],             phone: '+91 97•• ••• 538' },
  { id: 'arjun',  name: 'Arjun Mehta',    role: 'Operator',         levels: ['P7', 'P8', 'P9', 'P10'], types: [], shift: '06:00–14:00', onShift: true, channels: ['App', 'WhatsApp'],     phone: '+91 99•• ••• 067' },
  { id: 'sunita', name: 'Sunita Rao',     role: 'Patrol',           levels: [],                  types: ['fire_lane', 'blocking_aisle', 'double_parking'], shift: '06:00–14:00', onShift: true, channels: ['App', 'WhatsApp'], phone: '+91 90•• ••• 412' },
  { id: 'kiran',  name: 'Kiran Das',      role: 'Maintenance',      levels: [],                  types: ['bay_light_fault', 'camera_offline'], shift: '08:00–17:00', onShift: true, channels: ['App', 'Email'], phone: '+91 96•• ••• 880' },
  { id: 'imran',  name: 'Imran Shaikh',   role: 'Supervisor',       levels: [],                  types: [],  shift: '06:00–14:00', onShift: true,  channels: ['App', 'Email', 'WhatsApp'], phone: '+91 98•• ••• 731' },
  { id: 'neha',   name: 'Neha Verma',     role: 'Facility manager', levels: [],                  types: [],  shift: 'On call',     onShift: true,  channels: ['Email', 'WhatsApp'],        phone: '+91 99•• ••• 305' },
  { id: 'vikas',  name: 'Vikas Patel',    role: 'Operator',         levels: ['P1', 'P2'],        types: [],  shift: '14:00–22:00', onShift: false, channels: ['App', 'Email'],             phone: '+91 95•• ••• 642' },
];
export const operatorOf = (id) => OPERATORS.find((o) => o.id === id) || null;

export const ROUTING = [
  { when: 'Fire lane blocked · any level',            to: 'Nearest patrol + level operator', escalate: 'Supervisor after 5 min' },
  { when: 'No-parking, aisle, double parking',        to: 'Operator of that level',          escalate: 'Supervisor after SLA' },
  { when: 'Overstay, wrong bay',                      to: 'Operator of that level',          escalate: 'Supervisor after SLA' },
  { when: 'Bay light fault, camera offline',          to: 'Maintenance on shift',            escalate: 'Facility manager after 1 h' },
  { when: 'Customer help request',                    to: 'Operator of that level',          escalate: 'Supervisor after 15 min' },
  { when: 'Nobody on shift for the level',            to: 'Supervisor',                      escalate: 'Facility manager' },
];

export const ESCALATION = [
  { step: 'Assigned',   who: 'Operator who covers the level and type, fewest open tickets', when: 'At once' },
  { step: 'Reminder',   who: 'Same operator, again by app and WhatsApp',                    when: 'Half the SLA gone' },
  { step: 'Level 1',    who: 'Supervisor on shift',                                         when: 'SLA passed, not acknowledged' },
  { step: 'Level 2',    who: 'Facility manager',                                            when: 'Twice the SLA, still open' },
];

/**
 * What the agent "detects" during the demo, in turn. `scene` picks the real
 * evidence set; the rest describes where the camera is on this site.
 */
export const SCENARIOS = [
  { type: 'no_parking', scene: 'no_parking', level: 'P1', camera: 'P1-C14 · Entry ramp kerb', zone: 'Kerb no-parking strip',
    vehicle: 'White pickup (goods carrier)', conf: 0.82, dwellSec: 33, limitSec: 20, plate: 'GJ01 CX 4471', entered: '09:12' },
  { type: 'blocking_aisle', scene: 'blocking_aisle', level: 'P4', camera: 'P4-C22 · Aisle B north', zone: 'Driving aisle B',
    vehicle: 'White SUV', conf: 0.84, dwellSec: 57, limitSec: 45, plate: 'GJ27 DM 1190', entered: '09:31' },
  { type: 'overstay', scene: 'overstay', level: 'P2', camera: 'P2-C03 · Drop-off lane', zone: 'Drop-off bay (5 min)',
    vehicle: 'White sedan', conf: 0.73, dwellSec: 328, limitSec: 300, plate: 'GJ01 RT 8812', entered: '08:57' },
  { type: 'no_parking', scene: 'no_parking', level: 'P2', camera: 'P2-C17 · Lift lobby kerb', zone: 'Lift lobby no-parking',
    vehicle: 'White van', conf: 0.79, dwellSec: 41, limitSec: 20, plate: 'GJ18 BB 0623', entered: '09:44' },
  { type: 'fire_lane', scene: 'blocking_aisle', level: 'P7', camera: 'P7-C09 · Fire lane east', zone: 'Fire lane east',
    vehicle: 'White SUV', conf: 0.81, dwellSec: 14, limitSec: 10, plate: 'GJ05 KL 7735', entered: '10:02' },
];

const NOW = Date.now();
const MIN = 60_000;

function ev(at, action, actor, note) {
  return { at, action, actor, note };
}

/** Today's earlier tickets, so the queue is not empty when the page opens. */
export function seedTickets() {
  const t = [];
  const push = (x) => t.push(x);
  // Open, close to its SLA — escalates a minute or two into the demo.
  push({
    number: 1036, type: 'no_parking', priority: 'high', status: 'open', level: 'P1',
    camera: 'P1-C14 · Entry ramp kerb', zone: 'Kerb no-parking strip', scene: 'no_parking',
    vehicle: 'White pickup (goods carrier)', conf: 0.82, dwellSec: 47, limitSec: 20, plate: 'GJ01 AV 3320', entered: '09:02',
    createdAt: NOW - 8.8 * MIN, slaMin: 10, assignee: 'ravi', source: 'AI agent',
    events: [
      ev(NOW - 8.8 * MIN, 'detected', 'AI agent', 'White pickup stationary 47 s in Kerb no-parking strip (limit 20 s).'),
      ev(NOW - 8.8 * MIN, 'evidence', 'AI agent', 'Picture, 6 s GIF and 16 s clip saved.'),
      ev(NOW - 8.8 * MIN, 'created', 'AI agent', 'Ticket opened.'),
      ev(NOW - 8.8 * MIN, 'assigned', 'Routing', 'Assigned to Ravi Kumar: P1 operator, on shift, 1 open ticket.'),
      ev(NOW - 8.8 * MIN, 'notified', 'Routing', 'Ravi Kumar notified by app, email and WhatsApp.'),
      ev(NOW - 3.8 * MIN, 'reminder', 'Routing', 'Half the SLA gone, reminder sent to Ravi Kumar.'),
    ],
  });
  push({
    number: 1035, type: 'blocking_aisle', priority: 'high', status: 'in_progress', level: 'P4',
    camera: 'P4-C22 · Aisle B north', zone: 'Driving aisle B', scene: 'blocking_aisle',
    vehicle: 'White SUV', conf: 0.84, dwellSec: 61, limitSec: 45, plate: 'GJ27 DM 4401', entered: '09:20',
    createdAt: NOW - 14 * MIN, slaMin: 10, assignee: 'priya', ackAt: NOW - 11 * MIN, source: 'AI agent',
    events: [
      ev(NOW - 14 * MIN, 'detected', 'AI agent', 'White SUV stationary 61 s in Driving aisle B (limit 45 s).'),
      ev(NOW - 14 * MIN, 'created', 'AI agent', 'Ticket opened with picture, GIF and clip.'),
      ev(NOW - 14 * MIN, 'assigned', 'Routing', 'Assigned to Priya Sharma: P4 operator, on shift.'),
      ev(NOW - 11 * MIN, 'acknowledged', 'Priya Sharma', 'Acknowledged in the app.'),
      ev(NOW - 9 * MIN, 'in_progress', 'Priya Sharma', 'On the way to Aisle B.'),
    ],
  });
  push({
    number: 1034, type: 'overstay', priority: 'medium', status: 'acknowledged', level: 'P2',
    camera: 'P2-C03 · Drop-off lane', zone: 'Drop-off bay (5 min)', scene: 'overstay',
    vehicle: 'White sedan', conf: 0.73, dwellSec: 412, limitSec: 300, plate: 'GJ01 RT 2208', entered: '08:41',
    createdAt: NOW - 22 * MIN, slaMin: 30, assignee: 'ravi', ackAt: NOW - 18 * MIN, source: 'AI agent',
    events: [
      ev(NOW - 22 * MIN, 'detected', 'AI agent', 'White sedan in Drop-off bay for 6 min 52 s (limit 5 min).'),
      ev(NOW - 22 * MIN, 'created', 'AI agent', 'Ticket opened with picture, GIF and clip.'),
      ev(NOW - 22 * MIN, 'assigned', 'Routing', 'Assigned to Ravi Kumar: P2 operator, on shift.'),
      ev(NOW - 18 * MIN, 'acknowledged', 'Ravi Kumar', 'Acknowledged in the app.'),
    ],
  });
  push({
    number: 1033, type: 'bay_light_fault', priority: 'medium', status: 'open', level: 'P6',
    camera: 'P6-C31 · Row 6F', zone: 'Bay 6F-14', scene: null,
    vehicle: null, createdAt: NOW - 26 * MIN, slaMin: 60, assignee: 'kiran', source: 'Bay-light controller',
    reasonExtra: 'Bay 6F-14 light shows GREEN (free) but the camera has seen a car there for 26 min.',
    events: [
      ev(NOW - 26 * MIN, 'created', 'Bay-light controller', 'Light read-back does not match camera occupancy for 2 min.'),
      ev(NOW - 26 * MIN, 'assigned', 'Routing', 'Assigned to Kiran Das: maintenance, on shift.'),
    ],
  });
  push({
    number: 1032, type: 'customer_help', priority: 'medium', status: 'resolved', level: 'P10',
    camera: 'Kiosk K-12 · Terrace lift', zone: 'Kiosk K-12', scene: null, vehicle: null,
    createdAt: NOW - 41 * MIN, slaMin: 15, assignee: 'arjun', ackAt: NOW - 39 * MIN, resolvedAt: NOW - 30 * MIN,
    source: 'Kiosk / help point', resolution: 'Customer could not find the car; guided to P10 row C using the plate search.',
    reasonExtra: 'Help button pressed on kiosk K-12: “Cannot find my car”.',
    events: [
      ev(NOW - 41 * MIN, 'created', 'Kiosk K-12', 'Help button pressed.'),
      ev(NOW - 41 * MIN, 'assigned', 'Routing', 'Assigned to Arjun Mehta: P10 operator.'),
      ev(NOW - 39 * MIN, 'acknowledged', 'Arjun Mehta', 'Acknowledged.'),
      ev(NOW - 30 * MIN, 'resolved', 'Arjun Mehta', 'Customer could not find the car; guided to P10 row C using the plate search.'),
    ],
  });
  const done = [
    [1031, 'no_parking', 'P2', 'P2-C17 · Lift lobby kerb', 'Lift lobby no-parking', 'no_parking', 'ravi', 58, 'Vehicle moved by the driver.'],
    [1030, 'fire_lane', 'P5', 'P5-C08 · Fire lane west', 'Fire lane west', 'blocking_aisle', 'sunita', 74, 'Driver located through the plate; vehicle moved in 4 min.'],
    [1029, 'overstay', 'P2', 'P2-C03 · Drop-off lane', 'Drop-off bay (5 min)', 'overstay', 'vikas', 96, 'Overstay fee added at exit (plate linked).'],
    [1028, 'blocking_aisle', 'P8', 'P8-C12 · Ramp up 8→9', 'Ramp 8→9', 'blocking_aisle', 'arjun', 121, 'Breakdown; tow called, cleared.'],
    [1027, 'no_parking', 'P1', 'P1-C14 · Entry ramp kerb', 'Kerb no-parking strip', 'no_parking', 'ravi', 143, null],
    [1026, 'camera_offline', 'P9', 'P9-C40 · Row 9K', 'Row 9K', null, 'kiran', 188, 'PoE port reset on section switch S-27.'],
  ];
  for (const [number, type, level, camera, zone, scene, who, ago, note] of done) {
    const created = NOW - ago * MIN;
    const ty = typeOf(type);
    const falseAlarm = note === null;
    push({
      number, type, priority: ty.priority, status: falseAlarm ? 'false_alarm' : 'resolved', level, camera, zone, scene,
      vehicle: scene ? (scene === 'overstay' ? 'White sedan' : scene === 'no_parking' ? 'White van' : 'White SUV') : null,
      conf: scene ? 0.78 : null, dwellSec: scene ? 40 : null, limitSec: scene ? 20 : null,
      createdAt: created, slaMin: ty.slaMin, assignee: who, ackAt: created + 2 * MIN, resolvedAt: created + 11 * MIN,
      source: ty.source, resolution: falseAlarm ? 'False alarm: delivery vehicle with a permit.' : note,
      events: [
        ev(created, 'created', ty.source, 'Ticket opened.'),
        ev(created, 'assigned', 'Routing', `Assigned to ${operatorOf(who)?.name}.`),
        ev(created + 2 * MIN, 'acknowledged', operatorOf(who)?.name, 'Acknowledged.'),
        ev(created + 11 * MIN, falseAlarm ? 'false_alarm' : 'resolved', operatorOf(who)?.name,
          falseAlarm ? 'False alarm: delivery vehicle with a permit.' : note),
      ],
    });
  }
  return t.map(finish);
}

/** Fill derived fields: id, title, reason, SLA due. */
export function finish(x) {
  const ty = typeOf(x.type);
  const reason = x.reasonExtra
    || (x.vehicle
      ? `${x.vehicle} ${x.type === 'overstay' ? 'stayed' : 'standing'} ${fmtDur(x.dwellSec)} in ${x.zone} (limit ${fmtDur(x.limitSec)}). ${ty.reason}`
      : ty.reason);
  return {
    ...x,
    id: `t${x.number}`,
    title: ty.label,
    reason,
    slaDueAt: x.createdAt + x.slaMin * MIN,
    escalation: x.escalation || 0,
  };
}

export function fmtDur(sec) {
  if (sec == null) return '—';
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
}

export const ticketLabel = (n) => `PK-${String(n).padStart(5, '0')}`;
