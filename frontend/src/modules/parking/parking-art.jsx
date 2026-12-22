/* eslint-disable react-refresh/only-export-components -- shared helpers live beside the drawings */
/**
 * Smart Parking — the pictures. Hand-built SVG so the page explains itself:
 *
 *   BuildingStack  side view of the car park, one slab per level, cars drawn
 *                  in proportion to how full the level is (click = pick level)
 *   FloorPlan      top-down plan of one level: every bay, the cars in them,
 *                  the bay lights of the free ones, aisles, ramp, lifts,
 *                  cameras, and the vehicles the agent has flagged
 *   RingGauge      "% full" ring for the headline tile
 *   DayCurve       occupancy through the day (single series, hover readout)
 *   TicketStepper  Detected → Assigned → Acknowledged → On the way → Resolved
 *   CalmArt        the "nothing to do" illustration
 *
 * Colours come from the console tokens only (restrained rule): grey for the
 * ordinary, green for free bays, red only for what needs a person.
 */
import { useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/core/lib/utils';
import { LEVELS, ticketLabel, typeOf } from './parking-data';
import { useNow } from './parking-bits';

const V = {
  ink: 'var(--text-primary)',
  ink2: 'var(--text-secondary)',
  muted: 'var(--text-muted)',
  subtle: 'var(--text-subtle)',
  line: 'var(--line)',
  lineStrong: 'var(--line-strong)',
  surface: 'var(--surface)',
  sunken: 'var(--surface-sunken)',
  mutedBg: 'var(--surface-muted)',
  ok: 'var(--success)',
  okSoft: 'var(--success-soft)',
  okInk: 'var(--success-ink)',
  bad: 'var(--danger)',
  badSoft: 'var(--danger-soft)',
  badInk: 'var(--danger-ink)',
  warnInk: 'var(--warning-ink)',
  brand: 'var(--brand)',
  brandSoft: 'var(--brand-soft)',
};

const CAR_GREYS = ['#94A3B8', '#64748B', '#A8B4C4', '#475569', '#7C8BA0'];

// Deterministic shuffle so a level's occupied bays do not jump around.
export function permutation(n, seed) {
  const a = Array.from({ length: n }, (_, i) => i);
  let s = seed;
  for (let i = n - 1; i > 0; i -= 1) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const pctTone = (p) => (p >= 90 ? V.badInk : p >= 75 ? V.warnInk : V.ink2);

/* ───────────────────────── side-view car (building) ───────────────────── */
function SideCar({ x, y, fill }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path d="M1 9 V6.2 Q1.4 4.8 4.4 4.3 L7.6 1.4 Q8.6 .6 10.2 .6 H14.6 Q16.2 .6 17.4 1.8 L19.6 4.2 Q22 4.7 22.4 6.4 V9 Z" fill={fill} />
      <path d="M8.4 4.1 L10.4 2 H13.4 V4.1 Z M14.4 4.1 V2 H16.4 L18.2 4.1 Z" fill="var(--surface)" opacity=".7" />
      <circle cx="6" cy="9.3" r="2" fill={V.ink} />
      <circle cx="17.4" cy="9.3" r="2" fill={V.ink} />
    </g>
  );
}

/* ───────────────────────────── BuildingStack ──────────────────────────── */
export function BuildingStack({ occupancy, openByLevel, selected, onSelect, fullIn = {} }) {
  // top → bottom: P10 … P4, ground (entry), P2, P1
  const order = [...LEVELS].filter((l) => !['P1', 'P2'].includes(l.code)).reverse();
  const rows = [...order.map((l) => ({ l })), { ground: true }, { l: LEVELS[1] }, { l: LEVELS[0] }];
  const W = 430; const x0 = 62; const x1 = 330; const RH = 34; const top = 26;
  const H = top + rows.length * RH + 16;
  const slots = 10;
  const groundY = top + (order.length + 1) * RH;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label="Side view of the car park, one row per level">
      <defs>
        <pattern id="pk-earth" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="8" stroke={V.lineStrong} strokeWidth="1" opacity=".55" />
        </pattern>
      </defs>
      {/* earth around the basements */}
      <rect x="0" y={groundY} width={W} height={H - groundY} fill="url(#pk-earth)" />
      <line x1="0" y1={groundY} x2={W} y2={groundY} stroke={V.ink2} strokeWidth="1.5" />
      <text x={W - 4} y={groundY - 4} textAnchor="end" fontSize="8.5" fill={V.subtle}>street level</text>
      {/* roof parapet */}
      <rect x={x0 - 4} y={top - 6} width={x1 - x0 + 8} height="4" rx="1" fill={V.lineStrong} />
      <text x={(x0 + x1) / 2} y={top - 11} textAnchor="middle" fontSize="8.5" fill={V.subtle}>open terrace</text>

      {rows.map((r, i) => {
        const y = top + i * RH;
        if (r.ground) {
          return (
            <g key="g">
              <rect x={x0} y={y + 2} width={x1 - x0} height={RH - 6} rx="5" fill={V.mutedBg} stroke={V.line} />
              <text x={x0 - 8} y={y + 20} textAnchor="end" fontSize="12" fontWeight="700" fill={V.muted}>G</text>
              <path d={`M${x0 + 14} ${y + 16} h22 m-6 -5 l6 5 l-6 5`} fill="none" stroke={V.ink2} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              <text x={x0 + 44} y={y + 19.5} fontSize="9.5" fontWeight="600" fill={V.ink2}>Entry · exit · ANPR cameras · kiosks</text>
            </g>
          );
        }
        const { l } = r;
        const o = occupancy[l.code];
        const p = Math.round((o.occ / l.carBays) * 100);
        const taken = Math.round((p / 100) * slots);
        const isSel = selected === l.code;
        const open = openByLevel[l.code] || 0;
        const below = ['P1', 'P2'].includes(l.code);
        return (
          <g key={l.code} onClick={() => onSelect(l.code)} className="cursor-pointer" role="button" aria-label={`${l.code}, ${p}% full, ${l.carBays - o.occ} free`}>
            <title>{`${l.code} · ${l.name}: ${o.occ} of ${l.carBays} taken, ${l.carBays - o.occ} free${open ? `, ${open} open ticket${open > 1 ? 's' : ''}` : ''}`}</title>
            <rect x="0" y={y} width={W} height={RH} fill="transparent" />
            <rect x={x0} y={y + 2} width={x1 - x0} height={RH - 6} rx="5"
              fill={isSel ? V.brandSoft : below ? V.sunken : V.surface}
              stroke={isSel ? V.brand : V.lineStrong} strokeWidth={isSel ? 2 : 1} />
            {/* floor slab */}
            <rect x={x0} y={y + RH - 5} width={x1 - x0} height="2.5" fill={V.lineStrong} />
            {Array.from({ length: slots }, (_, k) => {
              const cx = x0 + 10 + k * 25.6;
              return k < taken
                ? <SideCar key={k} x={cx} y={y + 13} fill={CAR_GREYS[(k + i) % CAR_GREYS.length]} />
                : <rect key={k} x={cx + 1} y={y + 13.5} width="21" height="10" rx="2.5" fill={V.okSoft} stroke={V.ok} strokeWidth=".9" strokeDasharray="2.5 2" />;
            })}
            <text x={x0 - 8} y={y + 15} textAnchor="end" fontSize="12" fontWeight="800" fill={isSel ? V.brand : V.ink}>{l.code}</text>
            <text x={x0 - 8} y={y + 26} textAnchor="end" fontSize="9" fontWeight="600" fill={pctTone(p)}>{p}%</text>
            <text x={x1 + 8} y={y + 15} fontSize="11" fontWeight="700" fill={V.ink}>{l.carBays - o.occ}</text>
            {fullIn[l.code] != null && fullIn[l.code] < 45
              ? <text x={x1 + 8} y={y + 25.5} fontSize="8.5" fontWeight="700" fill={V.warnInk}>{`full ~${fullIn[l.code]}m`}</text>
              : <text x={x1 + 8} y={y + 25.5} fontSize="8.5" fill={V.subtle}>free</text>}
            {open ? (
              <g transform={`translate(${x1 + 82} ${y + 15})`}>
                <circle r="9" fill={V.bad} />
                <text y="3.6" textAnchor="middle" fontSize="10" fontWeight="800" fill="#fff">{open}</text>
              </g>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

/* ─────────────────────────── top-down car (plan) ──────────────────────── */
function TopCar({ cx, cy, w, h, fill, front = 'down', horizontal = false }) {
  // Drawn vertical (length along y); rotated for cars driving in an aisle.
  const rot = horizontal ? (front === 'right' ? -90 : 90) : (front === 'up' ? 180 : 0);
  const L = horizontal ? w : h; const Wd = horizontal ? h : w;
  return (
    <g transform={`translate(${cx} ${cy}) rotate(${rot})`}>
      <rect x={-Wd / 2} y={-L / 2} width={Wd} height={L} rx={Wd * 0.32} fill={fill} />
      {/* windscreen at the front (+y), rear window at the back */}
      <rect x={-Wd / 2 + Wd * 0.14} y={L / 2 - L * 0.36} width={Wd * 0.72} height={L * 0.17} rx="2" fill="#fff" opacity=".6" />
      <rect x={-Wd / 2 + Wd * 0.18} y={-L / 2 + L * 0.12} width={Wd * 0.64} height={L * 0.11} rx="2" fill="#fff" opacity=".45" />
    </g>
  );
}

function Wheelchair({ x, y }) {
  return (
    <g transform={`translate(${x - 7} ${y - 8})`} fill="none" stroke={V.muted} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="7" cy="2" r="1.6" fill={V.muted} stroke="none" />
      <path d="M7 5 v5 h4 l2 4" />
      <path d="M5.2 8 a4.2 4.2 0 1 0 5.6 5.4" />
    </g>
  );
}

export const AISLE_TYPES = new Set(['blocking_aisle', 'fire_lane', 'no_parking']);
export const hash = (s) => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 100003; return h; };

/* ─────────────────────────────── FloorPlan ────────────────────────────── */
export function FloorPlan({ level, occ, tickets, onOpen }) {
  const l = LEVELS.find((x) => x.code === level);
  const perRow = Math.ceil(l.carBays / 6);
  const BX = 150; const BW = 830 / perRow; const BH = 54; const AISLE = 62;
  // row y (top edge) and the side the car's nose points to (toward its aisle)
  const ROWS = [
    { y: 20, front: 'down' },
    { y: 20 + BH + AISLE, front: 'up' },
    { y: 20 + 2 * BH + AISLE, front: 'down' },
    { y: 20 + 3 * BH + 2 * AISLE, front: 'up' },
    { y: 20 + 4 * BH + 2 * AISLE, front: 'down' },
    { y: 20 + 5 * BH + 3 * AISLE, front: 'up' },
  ];
  const AISLES = [20 + BH, 20 + 3 * BH + AISLE, 20 + 5 * BH + 2 * AISLE].map((y, i) => ({ y, dir: i % 2 ? 'left' : 'right', name: `Aisle ${'ABC'[i]}` }));
  const H = ROWS[5].y + BH + 20;

  const perm = permutation(l.carBays, l.carBays * 7 + level.length * 13 + l.code.charCodeAt(1));
  const taken = new Set(perm.slice(0, occ));

  const flagged = tickets.map((t) => {
    const h = hash(t.id);
    if (AISLE_TYPES.has(t.type)) {
      const a = AISLES[h % 3];
      return { t, kind: 'aisle', x: BX + 60 + (h % 9) * ((830 - 120) / 8), y: a.y + AISLE / 2, dir: a.dir };
    }
    const i = h % l.carBays;
    const r = Math.floor(i / perRow); const c = i % perRow;
    return { t, kind: 'bay', i, x: BX + c * BW + BW / 2, y: ROWS[r].y + BH / 2, front: ROWS[r].front };
  });
  const flaggedBays = new Set(flagged.filter((f) => f.kind === 'bay').map((f) => f.i));

  const cams = [];
  for (let k = 0; k < 5; k += 1) {
    const x = BX + 70 + k * 170;
    cams.push({ x, y: 14, down: true }, { x: x + 85, y: ROWS[2].y + BH + 4, down: true }, { x, y: ROWS[3].y - 4, down: false });
  }

  return (
    <svg viewBox={`0 0 1000 ${H}`} className="h-auto w-full select-none" role="img" aria-label={`Floor plan of ${l.code}`}>
      <defs>
        <pattern id="pk-ramp" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="10" stroke={V.lineStrong} strokeWidth="3" />
        </pattern>
      </defs>
      {/* slab */}
      <rect x="6" y="6" width="988" height={H - 12} rx="14" fill={V.sunken} stroke={V.lineStrong} strokeWidth="2" />

      {/* service strip: ramp, entry, lifts */}
      <g>
        <rect x="20" y="20" width="112" height="150" rx="8" fill="url(#pk-ramp)" stroke={V.lineStrong} />
        <rect x="34" y="62" width="84" height="44" rx="6" fill={V.surface} stroke={V.line} />
        <text x="76" y="80" textAnchor="middle" fontSize="11" fontWeight="700" fill={V.ink2}>Ramp</text>
        <text x="76" y="95" textAnchor="middle" fontSize="9" fill={V.muted}>up · down</text>
        <path d={`M76 128 v28 m-6 -22 l6 -6 l6 6`} fill="none" stroke={V.ink2} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="20" y={H / 2 - 40} width="112" height="80" rx="8" fill={V.surface} stroke={V.line} />
        <path d={`M38 ${H / 2 - 8} h40 m-7 -6 l7 6 l-7 6`} fill="none" stroke={V.ink2} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <path d={`M114 ${H / 2 + 14} h-40 m7 -6 l-7 6 l7 6`} fill="none" stroke={V.muted} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <text x="76" y={H / 2 + 34} textAnchor="middle" fontSize="9" fill={V.muted}>in · out</text>
        <rect x="20" y={H - 170} width="112" height="150" rx="8" fill={V.mutedBg} stroke={V.lineStrong} />
        {[0, 1].map((k) => <rect key={k} x={36 + k * 44} y={H - 146} width="36" height="40" rx="4" fill={V.surface} stroke={V.lineStrong} />)}
        <text x="76" y={H - 84} textAnchor="middle" fontSize="11" fontWeight="700" fill={V.ink2}>Lifts</text>
        <text x="76" y={H - 68} textAnchor="middle" fontSize="9" fill={V.muted}>stairs · help point</text>
      </g>

      {/* aisles */}
      {AISLES.map((a) => (
        <g key={a.name}>
          <line x1={BX} y1={a.y + AISLE / 2} x2={BX + 830} y2={a.y + AISLE / 2} stroke={V.lineStrong} strokeWidth="2" strokeDasharray="14 12" />
          {[0.18, 0.5, 0.82].map((f) => {
            const x = BX + 830 * f; const yy = a.y + AISLE / 2;
            return <path key={f} d={a.dir === 'right' ? `M${x - 5} ${yy - 8} l9 8 l-9 8` : `M${x + 5} ${yy - 8} l-9 8 l9 8`} fill="none" stroke={V.subtle} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />;
          })}
          <text x={BX + 6} y={a.y + 14} fontSize="9.5" fontWeight="600" fill={V.subtle}>{a.name}</text>
        </g>
      ))}

      {/* bays */}
      {ROWS.map((row, r) => (
        <g key={r}>
          <line x1={BX} x2={BX + perRow * BW} y1={row.front === 'down' ? row.y : row.y + BH} y2={row.front === 'down' ? row.y : row.y + BH} stroke={V.lineStrong} strokeWidth="1.5" />
          {Array.from({ length: perRow }, (_, c) => {
            const i = r * perRow + c;
            if (i >= l.carBays) return null;
            const x = BX + c * BW;
            const isTaken = taken.has(i);
            const ev = r === 0 && c < 4;
            const acc = r === 5 && c < 3;
            const lightY = row.front === 'down' ? row.y + 5 : row.y + BH - 5;
            return (
              <g key={c}>
                <title>{`${l.code}-${'ABCDEF'[r]}${String(c + 1).padStart(2, '0')} · ${isTaken ? 'taken' : 'free'}${ev ? ' · EV charging' : acc ? ' · accessible' : ''}`}</title>
                {!isTaken && !flaggedBays.has(i) ? <rect x={x + 1.5} y={row.y + 1.5} width={BW - 3} height={BH - 3} rx="2" fill={V.okSoft} /> : null}
                <line x1={x} x2={x} y1={row.y} y2={row.y + BH} stroke={V.lineStrong} strokeWidth="1.2" />
                {isTaken && !flaggedBays.has(i)
                  ? <TopCar cx={x + BW / 2} cy={row.y + BH / 2} w={BW * 0.66} h={BH * 0.76} fill={CAR_GREYS[(i * 7) % CAR_GREYS.length]} front={row.front} />
                  : null}
                {!isTaken && !flaggedBays.has(i) ? <circle cx={x + BW / 2} cy={lightY} r="2.6" fill={V.ok} /> : null}
                {ev && !isTaken ? <path d={`M${x + BW / 2 + 1.5} ${row.y + 20} l-5 9 h4 l-1.5 8 l5.5 -10 h-4 z`} fill={V.muted} /> : null}
                {acc && !isTaken ? <Wheelchair x={x + BW / 2} y={row.y + BH / 2} /> : null}
              </g>
            );
          })}
          <line x1={BX + perRow * BW} x2={BX + perRow * BW} y1={row.y} y2={row.y + BH} stroke={V.lineStrong} strokeWidth="1.2" />
        </g>
      ))}

      {/* cameras: a dot and a faint view cone */}
      {cams.map((c, k) => (
        <g key={k}>
          <title>{`Camera ${l.code}-C${String(k + 1).padStart(2, '0')}`}</title>
          <circle cx={c.x} cy={c.y} r="4" fill={V.surface} stroke={V.ink2} strokeWidth="1.6" />
          <circle cx={c.x} cy={c.y} r="1.4" fill={V.ink2} />
        </g>
      ))}

      {/* flagged vehicles */}
      {flagged.map((f) => {
        const label = `${ticketLabel(f.t.number)} · ${typeOf(f.t.type).label}`;
        const tagW = Math.max(120, label.length * 5.6 + 18);
        const tx = Math.min(Math.max(f.x - tagW / 2, BX), 990 - tagW);
        const ty = f.y - 52;
        return (
          <g key={f.t.id} onClick={() => onOpen(f.t.id)} className="cursor-pointer">
            <title>{`${label} — open the ticket`}</title>
            <circle cx={f.x} cy={f.y} r="16" fill={V.bad} opacity=".25">
              <animate attributeName="r" values="14;30;14" dur="1.8s" repeatCount="indefinite" />
              <animate attributeName="opacity" values=".35;0;.35" dur="1.8s" repeatCount="indefinite" />
            </circle>
            {f.kind === 'aisle'
              ? <TopCar cx={f.x} cy={f.y} w={48} h={24} fill={V.bad} horizontal front={f.dir} />
              : (
                <>
                  <rect x={f.x - BW / 2 + 1} y={f.y - BH / 2 + 1} width={BW - 2} height={BH - 2} rx="3" fill={V.badSoft} stroke={V.bad} strokeWidth="2" />
                  <TopCar cx={f.x + 3} cy={f.y} w={BW * 0.66} h={BH * 0.76} fill={V.bad} front={f.front} />
                </>
              )}
            <line x1={f.x} y1={f.y - 14} x2={f.x} y2={ty + 20} stroke={V.bad} strokeWidth="1.5" />
            <rect x={tx} y={ty} width={tagW} height="20" rx="10" fill={V.bad} />
            <text x={tx + tagW / 2} y={ty + 13.5} textAnchor="middle" fontSize="10" fontWeight="700" fill="#fff">{label}</text>
          </g>
        );
      })}
    </svg>
  );
}

/* ─────────────────────────────── RingGauge ────────────────────────────── */
export function RingGauge({ pct, size = 76, stroke = 9, children }) {
  const r = (size - stroke) / 2; const c = 2 * Math.PI * r;
  const tone = pct >= 90 ? V.bad : pct >= 75 ? 'var(--warning)' : V.ink;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} className="h-full w-full -rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={V.mutedBg} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={tone} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={`${(c * pct) / 100} ${c}`} style={{ transition: 'stroke-dasharray .7s ease' }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}

/* ─────────────────────────────── DayCurve ─────────────────────────────── */
// Sample shape of a weekday: empty at night, fills 08–11, holds, eases after 18.
const PROFILE = [6, 5, 4, 4, 4, 6, 12, 26, 48, 66, 76, 80, 81, 79, 80, 82, 81, 77, 70, 58, 44, 30, 18, 10];

export function DayCurve({ nowPct }) {
  const [hover, setHover] = useState(null);
  const hourNow = new Date().getHours() + new Date().getMinutes() / 60;
  const pts = useMemo(() => {
    const h0 = Math.floor(hourNow);
    const out = [];
    // scale the sample shape so it arrives at the live value now
    const k = nowPct / Math.max(1, PROFILE[h0]);
    for (let h = 0; h <= h0; h += 1) out.push({ h, v: Math.min(100, Math.round(PROFILE[h] * k)) });
    out.push({ h: hourNow, v: nowPct });
    return out;
  }, [hourNow, nowPct]);
  const W = 560; const H = 170; const L = 30; const R = 10; const T = 12; const B = 22;
  const x = (h) => L + (h / 24) * (W - L - R);
  const y = (v) => T + (1 - v / 100) * (H - T - B);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.h).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  // forecast: the same day shape, scaled to where we are now, to midnight
  const fpts = useMemo(() => {
    const h0 = Math.floor(hourNow);
    const k = nowPct / Math.max(1, PROFILE[h0]);
    const out = [{ h: hourNow, v: nowPct }];
    for (let h = h0 + 1; h <= 24; h += 1) out.push({ h, v: Math.min(100, Math.round(PROFILE[h % 24] * k)) });
    return out;
  }, [hourNow, nowPct]);
  const fline = fpts.map((p, i) => `${i ? 'L' : 'M'}${x(p.h).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  const peak = fpts.reduce((a, p) => (p.v > a.v ? p : a), fpts[0]);
  const area = `${line} L${x(pts[pts.length - 1].h)} ${y(0)} L${x(0)} ${y(0)} Z`;
  const last = pts[pts.length - 1];
  const onMove = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const h = ((e.clientX - box.left) / box.width * W - L) / (W - L - R) * 24;
    const near = pts.reduce((a, p) => (Math.abs(p.h - h) < Math.abs(a.h - h) ? p : a), pts[0]);
    setHover(near);
  };
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label={`Site occupancy through the day, now ${nowPct}%`}>
      <defs>
        <linearGradient id="pk-area" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--text-primary)" stopOpacity=".16" />
          <stop offset="1" stopColor="var(--text-primary)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0, 50, 100].map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={V.line} strokeDasharray={v ? '3 4' : undefined} />
          <text x={L - 6} y={y(v) + 3} textAnchor="end" fontSize="9" fill={V.subtle}>{v}%</text>
        </g>
      ))}
      {[0, 6, 12, 18, 24].map((h) => (
        <text key={h} x={x(h)} y={H - 6} textAnchor="middle" fontSize="9" fill={V.subtle}>{String(h % 24).padStart(2, '0')}:00</text>
      ))}
      <path d={area} fill="url(#pk-area)" />
      <path d={line} fill="none" stroke={V.ink} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <path d={fline} fill="none" stroke={V.muted} strokeWidth="2" strokeDasharray="4 4" strokeLinejoin="round" strokeLinecap="round" />
      {peak.h > hourNow + 1.5 ? (
        <g>
          <circle cx={x(peak.h)} cy={y(peak.v)} r="3.5" fill={V.surface} stroke={V.muted} strokeWidth="2" />
          <text x={x(peak.h)} y={y(peak.v) + 16} textAnchor="middle" fontSize="9" fontWeight="600" fill={V.muted}>{`peak ~${String(Math.floor(peak.h)).padStart(2, '0')}:00 · ${peak.v}%`}</text>
        </g>
      ) : null}
      <line x1={x(last.h)} x2={x(last.h)} y1={T} y2={y(0)} stroke={V.brand} strokeDasharray="3 3" />
      <circle cx={x(last.h)} cy={y(last.v)} r="4.5" fill={V.brand} stroke={V.surface} strokeWidth="2" />
      <text x={x(last.h) - 6} y={T + 8} textAnchor="end" fontSize="9.5" fontWeight="700" fill={V.ink2}>now {last.v}%</text>
      {hover ? (
        <g pointerEvents="none">
          <line x1={x(hover.h)} x2={x(hover.h)} y1={T} y2={y(0)} stroke={V.muted} />
          <circle cx={x(hover.h)} cy={y(hover.v)} r="4" fill={V.surface} stroke={V.ink} strokeWidth="2" />
          <g transform={`translate(${Math.min(x(hover.h) + 8, W - 92)} ${Math.max(y(hover.v) - 30, 2)})`}>
            <rect width="84" height="24" rx="5" fill={V.ink} />
            <text x="8" y="16" fontSize="10.5" fontWeight="600" fill="var(--surface)">
              {`${String(Math.floor(hover.h)).padStart(2, '0')}:${String(Math.round((hover.h % 1) * 60)).padStart(2, '0')} · ${hover.v}% full`}
            </text>
          </g>
        </g>
      ) : null}
    </svg>
  );
}

/* ───────────────────────────── TicketStepper ──────────────────────────── */
export function TicketStepper({ t }) {
  const now = useNow(1000);
  const has = (a) => t.events.find((e) => e.action === a);
  const done = t.status === 'resolved' || t.status === 'false_alarm';
  const steps = [
    { label: 'Detected', at: t.createdAt },
    { label: 'Assigned', at: (has('assigned') || has('created'))?.at ?? t.createdAt },
    { label: 'Acknowledged', at: t.ackAt },
    { label: 'On the way', at: has('in_progress')?.at || (done ? t.resolvedAt : null) },
    { label: t.status === 'false_alarm' ? 'False alarm' : 'Resolved', at: done ? t.resolvedAt : null },
  ];
  const current = steps.findIndex((s) => !s.at);
  const late = t.status === 'open' && now > t.slaDueAt;
  return (
    <ol className="flex items-start">
      {steps.map((s, i) => {
        const reached = !!s.at;
        const isNext = i === current;
        return (
          <li key={s.label} className="relative flex flex-1 flex-col items-center text-center">
            {i > 0 ? (
              <span className={cn('absolute right-1/2 top-[13px] h-0.5 w-full', reached ? 'bg-fg' : 'bg-line')} />
            ) : null}
            <span className={cn('relative z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 text-[11px] font-bold',
              reached ? 'border-fg bg-fg text-surface'
                : isNext ? (late ? 'border-danger bg-danger-soft text-danger-ink' : 'border-brand bg-brand-soft text-brand-ink')
                  : 'border-line bg-surface text-fg-subtle')}>
              {reached ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : i + 1}
            </span>
            <span className={cn('mt-1.5 text-caption font-semibold', reached ? 'text-fg' : isNext ? (late ? 'text-danger-ink' : 'text-brand-ink') : 'text-fg-subtle')}>{s.label}</span>
            <span className="text-[10.5px] tabular-nums text-fg-subtle">
              {s.at ? new Date(s.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : isNext ? (late ? 'overdue' : 'waiting') : '—'}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/* ─────────────────────────────── CalmArt ──────────────────────────────── */
export function CalmArt({ className }) {
  return (
    <svg viewBox="0 0 160 90" className={className} aria-hidden>
      <rect x="10" y="62" width="140" height="6" rx="3" fill={V.mutedBg} />
      {[30, 62, 94, 126].map((x) => <line key={x} x1={x} x2={x} y1="30" y2="62" stroke={V.lineStrong} strokeWidth="2" />)}
      <g transform="translate(36 38) scale(1.15)"><SideCar x={0} y={0} fill="#94A3B8" /></g>
      <g transform="translate(100 38) scale(1.15)"><SideCar x={0} y={0} fill="#64748B" /></g>
      <rect x="67" y="40" width="22" height="12" rx="3" fill={V.okSoft} stroke={V.ok} strokeDasharray="3 2" />
      <circle cx="80" cy="18" r="11" fill={V.okSoft} stroke={V.ok} strokeWidth="1.5" />
      <path d="M75 18 l3.5 3.5 l6.5 -7" fill="none" stroke={V.okInk} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ─────────────────────────────── Heatmap ──────────────────────────────── */
// Sequential, one hue (slate), light → dark = few → many violations.
const HEAT = ['var(--surface-muted)', '#CBD5E1', '#94A3B8', '#64748B', '#334155'];
const heatStep = (v) => (v <= 0 ? 0 : v <= 2 ? 1 : v <= 4 ? 2 : v <= 6 ? 3 : 4);

export function Heatmap({ rows, hours, compact = false }) {
  const [hover, setHover] = useState(null);
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <table className="border-separate" style={{ borderSpacing: compact ? 2 : 3 }}>
          <tbody>
            {rows.map((r) => (
              <tr key={r.code}>
                <th className={cn('pr-2 text-right font-bold text-fg-secondary', compact ? 'text-[10px]' : 'text-caption')}>{r.code}</th>
                {r.cells.map((v, i) => (
                  <td key={i}
                    onMouseEnter={() => setHover({ code: r.code, h: hours[i], v })} onMouseLeave={() => setHover(null)}
                    title={`${r.code} · ${String(hours[i]).padStart(2, '0')}:00 · ${v} violation${v === 1 ? '' : 's'} this week`}
                    className={cn('rounded-[3px]', compact ? 'h-3.5 w-3.5' : 'h-6 w-7')}
                    style={{ background: HEAT[heatStep(v)] }} />
                ))}
              </tr>
            ))}
            <tr>
              <th />
              {hours.map((h, i) => (
                <td key={h} className={cn('text-center text-fg-subtle', compact ? 'text-[8px]' : 'text-[10px]')}>{i % (compact ? 4 : 2) === 0 ? String(h).padStart(2, '0') : ''}</td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-fg-muted">
        <span>Fewer</span>
        {HEAT.map((c, i) => <span key={i} className="h-2.5 w-4 rounded-[2px]" style={{ background: c }} />)}
        <span>More violations</span>
        {hover ? <span className="ml-auto font-semibold text-fg-secondary">{hover.code} · {String(hover.h).padStart(2, '0')}:00 · {hover.v} this week</span> : null}
      </div>
    </div>
  );
}

/* ─────────────────────────────── RouteStrip ───────────────────────────── */
// A vehicle's path drawn as a road with pins: gate → ramp → park → … → exit.
export function RouteStrip({ steps, onTicket }) {
  const W = 640; const H = 120; const pad = 40;
  const n = steps.length;
  const xs = steps.map((_, i) => (n === 1 ? W / 2 : pad + (i * (W - 2 * pad)) / (n - 1)));
  const ys = steps.map((_, i) => (i % 2 ? 44 : 70));
  const d = xs.map((x, i) => {
    if (!i) return `M${x} ${ys[i]}`;
    const cx = (xs[i - 1] + x) / 2;
    return `C${cx} ${ys[i - 1]} ${cx} ${ys[i]} ${x} ${ys[i]}`;
  }).join(' ');
  const glyph = { gate: 'G', ramp: '↑', park: 'P', ticket: '!', exit: '→' };
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-36 w-full" role="img" aria-label="Route through the car park">
      <path d={d} fill="none" stroke={V.mutedBg} strokeWidth="14" strokeLinecap="round" />
      <path d={d} fill="none" stroke={V.lineStrong} strokeWidth="1.5" strokeDasharray="6 6" />
      {steps.map((s, i) => {
        const bad = s.kind === 'ticket';
        const on = s.ticketId && onTicket;
        return (
          <g key={i} transform={`translate(${xs[i]} ${ys[i]})`} onClick={on ? () => onTicket(s.ticketId) : undefined} className={on ? 'cursor-pointer' : undefined}>
            <path d="M0 -6 C-9 -6 -14 -14 -14 -21 A14 14 0 1 1 14 -21 C14 -14 9 -6 0 -6 Z" transform="translate(0 6)" fill={bad ? V.bad : s.kind === 'park' ? V.brand : V.ink} />
            <text y="-12" textAnchor="middle" fontSize="12" fontWeight="800" fill="#fff">{glyph[s.kind] || '•'}</text>
            <text y={i % 2 ? -34 : 26} textAnchor="middle" fontSize="10" fontWeight="700" fill={bad ? V.badInk : V.ink}>
              {new Date(s.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
