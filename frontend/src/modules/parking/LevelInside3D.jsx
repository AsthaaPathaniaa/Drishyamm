/**
 * Inside one level, in 3D (three.js): walk the deck the way a driver or a
 * guard would see it.
 *
 *   - the deck matches the 2D floor plan bay for bay: six rows, three aisles,
 *     the same bay codes (P4-C21 …), the same taken / free bays (same
 *     shuffle) and the same flagged vehicles, so both views tell one story;
 *   - concrete deck with painted bays, codes, aisle arrows, EV and accessible
 *     bays; columns with level signs, ceiling, light strips, bay guidance
 *     lights (green = free), ceiling cameras with their view cones, the ramp,
 *     the lifts and the exit sign;
 *   - live: when the store's occupancy moves, cars drive in along the aisle
 *     and reverse into their bay, or pull out and leave; a car cruises the
 *     aisles looking for a space;
 *   - click a car: the camera flies to it and a card shows its plate, bay,
 *     time parked and any open ticket; flagged cars are red with a ticket tag;
 *   - views: overview (cut-away from above), eye level, a drive-through tour,
 *     full screen.
 *
 * Colours come from the console's CSS tokens, re-read when the theme flips.
 * Renders only while on screen, honours prefers-reduced-motion, and calls
 * onFail when WebGL is not available.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  Cctv, Eye, LayoutGrid, Maximize2, Minimize2, Minus, Play, Plus, Route, Share2, Square, Ticket, X,
} from 'lucide-react';
import { cn } from '@/core/lib/utils';
import { LEVELS, ticketLabel, typeOf } from './parking-data';
import { AISLE_TYPES, hash, permutation } from './parking-art';
import { VEHICLES } from './parking-intel';
import { Plate, clockTime } from './parking-bits';
import { css, ease, tokenReader } from './three-kit';

/* ── the deck, in metres ─────────────────────────────────────────────────── */
const BW = 2.5;        // bay width
const BD = 5.0;        // bay depth
const AW = 6.5;        // aisle width
const H = 3.0;         // floor to ceiling
const SERVICE = 13;    // ramp / entry / lifts strip on the left
const END = 6.5;       // end aisle on the right (joins the three aisles)
const MARGIN = 1;
const ROWS = 'ABCDEF';
const PPM = 22;        // floor texture pixels per metre
const CAP = 190;       // car instances (bays + cars stopped in aisles)

const NOW = Date.now();
const MIN = 60_000;
const RTO = ['GJ01', 'GJ01', 'GJ27', 'GJ18', 'GJ05', 'GJ06', 'MH12', 'RJ14'];
const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXZ';
const KINDS = ['Car', 'Car', 'Car', 'SUV', 'SUV', 'Car', 'Van', 'Pickup'];
const COLOURS = ['White', 'Silver', 'Grey', 'White', 'Silver', 'Black', 'White', 'Grey'];
const PERMITS = ['Visitor', 'Visitor', 'Monthly pass', 'Staff', 'Visitor'];
const PAINT = { White: '#eef1f4', Silver: '#c3c9d0', Grey: '#8a929c', Black: '#3b424c', Red: '#737b86', Blue: '#64717f' };
const SHAPE = {
  Car:    { ky: 1,    kc: 1,    kl: 1,    cl: 1 },
  SUV:    { ky: 1.22, kc: 1.14, kl: 1.06, cl: 1.08 },
  Van:    { ky: 1.62, kc: 1.3,  kl: 1.08, cl: 1.55 },
  Pickup: { ky: 1.14, kc: 1.08, kl: 1.12, cl: 0.62 },
};

/** Everything about one level's layout (same maths as the 2D FloorPlan). */
function layoutFor(code) {
  const l = LEVELS.find((x) => x.code === code) || LEVELS[0];
  const perRow = Math.ceil(l.carBays / 6);
  const L = perRow * BW;
  const FW = SERVICE + L + END;
  const FD = 6 * BD + 3 * AW + 2 * MARGIN;
  const FX0 = -FW / 2; const FZ0 = -FD / 2;
  const X0 = FX0 + SERVICE;
  const zS = FZ0 + MARGIN;
  const rowTop = [zS, zS + BD + AW, zS + 2 * BD + AW, zS + 3 * BD + 2 * AW, zS + 4 * BD + 2 * AW, zS + 5 * BD + 3 * AW];
  const front = [1, -1, 1, -1, 1, -1];
  const aisles = [
    { z: zS + BD + AW / 2, dir: 1, name: 'Aisle A' },
    { z: zS + 3 * BD + AW * 1.5, dir: -1, name: 'Aisle B' },
    { z: zS + 5 * BD + AW * 2.5, dir: 1, name: 'Aisle C' },
  ];
  const bays = [];
  for (let r = 0; r < 6; r += 1) {
    for (let c = 0; c < perRow; c += 1) {
      const i = r * perRow + c;
      if (i >= l.carBays) break;
      const aisleZ = front[r] > 0 ? rowTop[r] + BD + AW / 2 : rowTop[r] - AW / 2;
      const ai = aisles.findIndex((a) => Math.abs(a.z - aisleZ) < 0.01);
      bays.push({
        i, r, c, x: X0 + (c + 0.5) * BW, z: rowTop[r] + BD / 2, front: front[r], aisleZ, aisleDir: aisles[ai]?.dir ?? 1,
        code: `${l.code}-${ROWS[r]}${String(c + 1).padStart(2, '0')}`, ev: r === 0 && c < 4, acc: r === 5 && c < 3,
      });
    }
  }
  // cameras: same spots as the 2D plan (5 × 3)
  const planX = (px) => X0 + ((px - 150) / 830) * L;
  const cams = [];
  for (let k = 0; k < 5; k += 1) {
    const x = 150 + 70 + k * 170;
    cams.push(
      { x: planX(x), z: FZ0 + 0.5, aim: 1 },
      { x: planX(x + 85), z: rowTop[2] + BD + 0.3, aim: 1 },
      { x: planX(x), z: rowTop[3] - 0.3, aim: -1 },
    );
  }
  cams.forEach((cm, k) => { cm.name = `${l.code}-C${String(k + 1).padStart(2, '0')}`; });
  return { l, perRow, L, FW, FD, FX0, FZ0, X0, zS, rowTop, front, aisles, bays, cams, planX };
}

/** Same taken bays as the 2D plan. */
const takenSet = (lay, occ) => new Set(permutation(lay.l.carBays, lay.l.carBays * 7 + lay.l.code.length * 13 + lay.l.code.charCodeAt(1)).slice(0, occ));

/** Tickets → a bay (same hash as the 2D plan) or a spot in an aisle. */
function flagsFor(lay, tickets) {
  return tickets.map((t) => {
    const h = hash(t.id);
    if (AISLE_TYPES.has(t.type)) {
      const a = lay.aisles[h % 3];
      return { t, kind: 'aisle', x: lay.planX(150 + 60 + (h % 9) * ((830 - 120) / 8)), z: a.z, dir: a.dir };
    }
    return { t, kind: 'bay', i: h % lay.l.carBays };
  });
}

const PARKED = new Map(VEHICLES.filter((v) => !v.exitedAt).map((v) => [v.bay, v]));

/** Who is in a bay: a known vehicle, the ticket's vehicle, or a stable made-up one. */
function infoFor(bayCode, ticket) {
  const v = PARKED.get(bayCode);
  const h = hash(bayCode);
  if (ticket) {
    const kind = /van/i.test(ticket.vehicle || '') ? 'Van' : /suv/i.test(ticket.vehicle || '') ? 'SUV' : /pickup/i.test(ticket.vehicle || '') ? 'Pickup' : 'Car';
    return { plate: ticket.plate || '—', kind, colour: 'White', title: ticket.vehicle || 'Vehicle', bay: bayCode, since: ticket.createdAt - (ticket.dwellSec || 0) * 1000, permit: 'Visitor', known: false, ticket };
  }
  if (v) return { plate: v.plate, kind: SHAPE[v.kind] ? v.kind : 'Car', colour: v.colour, title: `${v.colour} ${v.kind.toLowerCase()}`, bay: bayCode, since: v.enteredAt, permit: v.permit, known: true, ticket: null };
  const kind = KINDS[hash(`${bayCode}/k`) % KINDS.length];
  const colour = COLOURS[hash(`${bayCode}/c`) % COLOURS.length];
  const plate = `${RTO[h % RTO.length]} ${LETTERS[(h >> 2) % LETTERS.length]}${LETTERS[(h >> 5) % LETTERS.length]} ${String(1000 + ((h * 7) % 8999))}`;
  return { plate, kind, colour, title: `${colour} ${kind.toLowerCase()}`, bay: bayCode, since: NOW - (12 + (h % 330)) * MIN, permit: PERMITS[h % PERMITS.length], known: false, ticket: null };
}

function readPalette() {
  const t = tokenReader();
  const dark = document.documentElement.classList.contains('dark');
  const surface = t('--surface', '#ffffff');
  const sunken = t('--surface-sunken', '#f4f6f8');
  const line = t('--line-strong', '#cbd2da');
  const ink = t('--text-primary', '#0f172a');
  const muted = t('--text-muted', '#64748b');
  return {
    dark,
    bg: dark ? sunken.clone() : sunken.clone().lerp(surface, 0.3),
    floor: dark ? sunken.clone().lerp(ink, 0.07) : surface.clone().lerp(line, 0.42),
    aisle: dark ? sunken.clone().lerp(ink, 0.04) : surface.clone().lerp(line, 0.58),
    paint: dark ? sunken.clone().lerp(ink, 0.42) : surface.clone(),
    paintSoft: dark ? sunken.clone().lerp(ink, 0.25) : surface.clone().lerp(line, 0.15),
    text: dark ? sunken.clone().lerp(ink, 0.5) : muted.clone().lerp(line, 0.25),
    concrete: dark ? sunken.clone().lerp(ink, 0.14) : surface.clone().lerp(line, 0.3),
    wall: dark ? sunken.clone().lerp(ink, 0.1) : surface.clone().lerp(line, 0.22),
    ceiling: dark ? sunken.clone().lerp(ink, 0.05) : surface.clone().lerp(line, 0.2),
    ink, muted, surface,
    danger: t('--danger', '#dc2626'),
    success: t('--success', '#16a34a'),
    brand: t('--brand', '#f97316'),
    off: dark ? sunken.clone().lerp(ink, 0.25) : surface.clone().lerp(muted, 0.3),
  };
}

/** The painted deck: bays, codes, aisles, arrows, ramp, lifts, level code. */
function paintFloor(lay, pal) {
  const cv = document.createElement('canvas');
  cv.width = Math.round(lay.FW * PPM); cv.height = Math.round(lay.FD * PPM);
  const g = cv.getContext('2d');
  const X = (x) => (x - lay.FX0) * PPM; const Z = (z) => (z - lay.FZ0) * PPM;
  g.fillStyle = css(pal.floor); g.fillRect(0, 0, cv.width, cv.height);
  // concrete speckle
  let s = 17;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  g.globalAlpha = pal.dark ? 0.06 : 0.05;
  for (let k = 0; k < 9000; k += 1) { g.fillStyle = r() > 0.5 ? '#000' : '#fff'; g.fillRect(r() * cv.width, r() * cv.height, 1 + r() * 2, 1 + r() * 2); }
  g.globalAlpha = 1;
  // aisles (+ the end aisle and the service strip read as driving surface)
  g.fillStyle = css(pal.aisle);
  for (const a of lay.aisles) g.fillRect(X(lay.X0 - SERVICE), Z(a.z - AW / 2), (lay.FW) * PPM, AW * PPM);
  g.fillRect(X(lay.X0 + lay.L), Z(lay.FZ0), END * PPM, lay.FD * PPM);
  g.fillRect(X(lay.FX0 + 7.2), Z(lay.FZ0), 4.6 * PPM, lay.FD * PPM);
  // aisle centre dashes + arrows
  g.strokeStyle = css(pal.paintSoft); g.lineWidth = 0.14 * PPM; g.setLineDash([1.6 * PPM, 1.4 * PPM]);
  for (const a of lay.aisles) { g.beginPath(); g.moveTo(X(lay.FX0 + 7.2), Z(a.z)); g.lineTo(X(lay.X0 + lay.L + END / 2), Z(a.z)); g.stroke(); }
  g.setLineDash([]);
  g.fillStyle = css(pal.paint);
  const arrow = (x, z, dx, dz) => {
    g.save(); g.translate(X(x), Z(z)); g.rotate(Math.atan2(dz, dx));
    g.beginPath(); g.moveTo(1.3 * PPM, 0); g.lineTo(0, -0.75 * PPM); g.lineTo(0, -0.28 * PPM); g.lineTo(-1.3 * PPM, -0.28 * PPM);
    g.lineTo(-1.3 * PPM, 0.28 * PPM); g.lineTo(0, 0.28 * PPM); g.lineTo(0, 0.75 * PPM); g.closePath(); g.fill(); g.restore();
  };
  for (const a of lay.aisles) for (const f of [0.15, 0.4, 0.65, 0.9]) arrow(lay.X0 + lay.L * f, a.z + 1.6 * a.dir * 0, a.dir, 0);
  arrow(lay.X0 + lay.L + END / 2, (lay.aisles[0].z + lay.aisles[1].z) / 2, 0, 1);
  arrow(lay.FX0 + 9.5, (lay.aisles[1].z + lay.aisles[2].z) / 2, 0, 1);
  // bays
  g.strokeStyle = css(pal.paint); g.lineWidth = 0.12 * PPM;
  g.font = `600 ${0.62 * PPM}px Inter, system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const b of lay.bays) {
    const x0 = X(b.x - BW / 2); const z0 = Z(b.z - BD / 2);
    if (b.ev || b.acc) { g.fillStyle = css(pal.paintSoft); g.globalAlpha = 0.55; g.fillRect(x0, z0, BW * PPM, BD * PPM); g.globalAlpha = 1; }
    g.beginPath(); g.moveTo(x0, z0); g.lineTo(x0, z0 + BD * PPM); g.moveTo(x0 + BW * PPM, z0); g.lineTo(x0 + BW * PPM, z0 + BD * PPM); g.stroke();
    // back line (away from the aisle)
    const zb = b.front > 0 ? z0 : z0 + BD * PPM;
    g.beginPath(); g.moveTo(x0, zb); g.lineTo(x0 + BW * PPM, zb); g.stroke();
    // code at the aisle end
    g.fillStyle = css(pal.text);
    g.fillText(b.code.split('-')[1], X(b.x), Z(b.z + b.front * (BD / 2 - 0.55)));
    if (b.ev) { g.fillStyle = css(pal.text); g.font = `700 ${1.2 * PPM}px Inter, system-ui, sans-serif`; g.fillText('⚡', X(b.x), Z(b.z)); g.font = `600 ${0.62 * PPM}px Inter, system-ui, sans-serif`; }
    if (b.acc) { g.fillStyle = css(pal.text); g.font = `700 ${1.3 * PPM}px Inter, system-ui, sans-serif`; g.fillText('♿', X(b.x), Z(b.z)); g.font = `600 ${0.62 * PPM}px Inter, system-ui, sans-serif`; }
  }
  // service strip: ramp hatching, lift lobby, in/out, level code
  g.save();
  g.beginPath(); g.rect(X(lay.FX0 + 1.2), Z(lay.FZ0 + 1), 5.4 * PPM, (lay.aisles[0].z + 2 - lay.FZ0) * PPM); g.clip();
  g.strokeStyle = css(pal.paintSoft); g.lineWidth = 0.18 * PPM;
  for (let k = -40; k < 60; k += 1) { g.beginPath(); g.moveTo(X(lay.FX0) + k * 0.9 * PPM, Z(lay.FZ0)); g.lineTo(X(lay.FX0) + k * 0.9 * PPM + 20 * PPM, Z(lay.FZ0) + 20 * PPM); g.stroke(); }
  g.restore();
  g.fillStyle = css(pal.ink); g.globalAlpha = pal.dark ? 0.22 : 0.85;
  g.fillRect(X(lay.FX0 + 1.2), Z(lay.aisles[2].z - 2.4), 5.4 * PPM, 6 * PPM);
  g.globalAlpha = 1;
  g.fillStyle = css(pal.paint); g.font = `800 ${1.3 * PPM}px Inter, system-ui, sans-serif`;
  g.fillText('DOWN', X(lay.FX0 + 3.9), Z(lay.aisles[2].z + 0.6));
  g.fillStyle = css(pal.text); g.globalAlpha = 0.5; g.font = `900 ${7 * PPM}px Inter, system-ui, sans-serif`;
  g.fillText(lay.l.code, X(lay.X0 + lay.L * 0.5), Z(lay.aisles[1].z + 0.2));
  g.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  return tex;
}

/** A sign face: dark panel, white text (level signs, exit, lifts). */
function signTexture(lines, bg, fg = '#ffffff', w = 256, h = 160) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  g.fillStyle = bg; g.beginPath(); g.roundRect(4, 4, w - 8, h - 8, 18); g.fill();
  g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
  lines.forEach(([txt, size, weight], k) => { g.font = `${weight || 800} ${size}px Inter, system-ui, sans-serif`; g.fillText(txt, w / 2, h / 2 + (k - (lines.length - 1) / 2) * size * 1.05); });
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export default function LevelInside3D({
  level, occ, tickets, onLevel, onOpenTicket, onVehicle, onShare, className, onFail, levelChips = false, openByLevel = {},
}) {
  const wrapRef = useRef(null);
  const hostRef = useRef(null);
  const tagRefs = useRef({});
  const api = useRef(null);
  const [ready, setReady] = useState(false);
  const [sel, setSel] = useState(null);         // info of the picked car
  const [hover, setHover] = useState(null);     // { x, y, plate }
  const [mode, setMode] = useState('overview'); // overview | eye | tour | car
  const [cams, setCams] = useState(false);
  const [full, setFull] = useState(false);
  const [hint, setHint] = useState(true);

  const lay = useMemo(() => layoutFor(level), [level]);
  const flags = useMemo(() => flagsFor(lay, tickets), [lay, tickets]);
  const data = useRef({});
  data.current = { level, occ, flags, cams, onSel: setSel, onHover: setHover, onMode: setMode, onHint: setHint };

  // a new level: forget the picked car
  const [seenLevel, setSeenLevel] = useState(level);
  if (seenLevel !== level) { setSeenLevel(level); setSel(null); setMode('overview'); }

  useEffect(() => {
    const wrap = wrapRef.current; const host = hostRef.current;
    if (!wrap || !host) return undefined;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch {
      onFail?.();
      return undefined;
    }
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    host.appendChild(renderer.domElement);

    let pal = readPalette();
    const scene = new THREE.Scene();
    scene.background = pal.bg.clone();
    scene.fog = new THREE.Fog(pal.bg.clone(), 70, 170);
    const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 400);
    const controls = new OrbitControls(cam, renderer.domElement);
    controls.enableDamping = true; controls.dampingFactor = 0.08;
    controls.maxPolarAngle = 1.48; controls.minDistance = 2; controls.maxDistance = 120;
    controls.screenSpacePanning = false; controls.zoomToCursor = true;

    const hemi = new THREE.HemisphereLight(0xffffff, 0x9aa3ad, pal.dark ? 1.5 : 1.7);
    const key = new THREE.DirectionalLight(0xffffff, pal.dark ? 1.0 : 1.25);
    key.position.set(-30, 60, 40);
    const fill = new THREE.DirectionalLight(0xffffff, 0.35);
    fill.position.set(40, 20, -30);
    scene.add(hemi, key, fill);

    // shared (kept across levels)
    const keep = { geos: [], mats: [], texs: [] };
    const kgeo = (g) => { keep.geos.push(g); return g; };
    const kmat = (m) => { keep.mats.push(m); return m; };

    // ── cars (instanced), built in body-local space: nose at +z
    const bodyGeo = kgeo(new RoundedBoxGeometry(1.8, 0.6, 4.4, 4, 0.2));
    const cabGeo = kgeo(new RoundedBoxGeometry(1.6, 0.52, 2.3, 4, 0.2));
    const roofGeo = kgeo(new RoundedBoxGeometry(1.5, 0.1, 1.9, 3, 0.05));
    const wheelOne = new THREE.CylinderGeometry(0.33, 0.33, 0.24, 18); wheelOne.rotateZ(Math.PI / 2);
    const wheelGeo = kgeo(mergeGeometries([[-0.84, 1.38], [0.84, 1.38], [-0.84, -1.38], [0.84, -1.38]].map(([x, z]) => wheelOne.clone().translate(x, 0.33, z))));
    wheelOne.dispose();
    const lampOne = new THREE.BoxGeometry(0.42, 0.12, 0.06);
    const headGeo = kgeo(mergeGeometries([-0.56, 0.56].map((x) => lampOne.clone().translate(x, 0.08, 2.2))));
    const tailGeo = kgeo(mergeGeometries([-0.6, 0.6].map((x) => lampOne.clone().translate(x, 0.1, -2.2))));
    lampOne.dispose();
    const shadowGeo = kgeo(new THREE.PlaneGeometry(2.5, 5.0)); shadowGeo.rotateX(-Math.PI / 2);
    const shadowTex = (() => {
      const cv = document.createElement('canvas'); cv.width = 64; cv.height = 128;
      const g = cv.getContext('2d');
      const gr = g.createRadialGradient(32, 64, 6, 32, 64, 62);
      gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 64, 128);
      const t = new THREE.CanvasTexture(cv); keep.texs.push(t); return t;
    })();
    const bodyMat = kmat(new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.35 }));
    const cabMat = kmat(new THREE.MeshStandardMaterial({ color: 0x33404d, roughness: 0.1, metalness: 0.55 }));
    const roofMat = kmat(new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.35 }));
    const wheelMat = kmat(new THREE.MeshStandardMaterial({ color: 0x16191d, roughness: 0.8 }));
    const headMat = kmat(new THREE.MeshBasicMaterial({ color: 0xfff6e0 }));
    const tailMat = kmat(new THREE.MeshBasicMaterial({ color: pal.danger.clone().lerp(new THREE.Color(0x000000), 0.15) }));
    const shadowMat = kmat(new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: shadowTex, transparent: true, opacity: pal.dark ? 0.5 : 0.32, depthWrite: false }));
    const mk = (g, m) => { const im = new THREE.InstancedMesh(g, m, CAP); im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.count = 0; im.frustumCulled = false; scene.add(im); return im; };
    const bodies = mk(bodyGeo, bodyMat);
    const cabs = mk(cabGeo, cabMat);
    const roofs = mk(roofGeo, roofMat);
    const wheels = mk(wheelGeo, wheelMat);
    const heads = mk(headGeo, headMat);
    const tails = mk(tailGeo, tailMat);
    const shadows = mk(shadowGeo, shadowMat);
    shadows.renderOrder = -1;
    bodies.setColorAt(0, new THREE.Color()); // allocate instanceColor
    roofs.setColorAt(0, new THREE.Color());

    // picked / hovered outline (a slightly larger back-face shell)
    const shellMat = kmat(new THREE.MeshBasicMaterial({ color: pal.brand, side: THREE.BackSide }));
    const shell = new THREE.Mesh(bodyGeo, shellMat); shell.visible = false; scene.add(shell);
    const hoverMat = kmat(new THREE.MeshBasicMaterial({ color: pal.brand, side: THREE.BackSide, transparent: true, opacity: 0.45 }));
    const hoverShell = new THREE.Mesh(bodyGeo, hoverMat); hoverShell.visible = false; scene.add(hoverShell);
    const beaconMat = kmat(new THREE.MeshBasicMaterial({ color: pal.brand, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }));
    const beacon = new THREE.Mesh(kgeo(new THREE.CylinderGeometry(1.7, 1.7, 0.05, 40)), beaconMat); beacon.visible = false; scene.add(beacon);
    const ringMat = kmat(new THREE.MeshBasicMaterial({ color: pal.danger, transparent: true, opacity: 0.4, depthWrite: false }));
    const ringGeo = kgeo(new THREE.RingGeometry(2.2, 2.6, 48)); ringGeo.rotateX(-Math.PI / 2);
    const rings = new THREE.InstancedMesh(ringGeo, ringMat, 8); rings.count = 0; rings.frustumCulled = false; scene.add(rings);

    // the car cruising the aisles (looking for a space)
    const cruiser = new THREE.Group();
    const cruiserBody = new THREE.Mesh(bodyGeo, kmat(new THREE.MeshStandardMaterial({ color: PAINT.Silver, roughness: 0.32, metalness: 0.35 })));
    const cruiserCab = new THREE.Mesh(cabGeo, cabMat);
    const cruiserWheels = new THREE.Mesh(wheelGeo, wheelMat);
    const cruiserRoof = new THREE.Mesh(roofGeo, cruiserBody.material);
    cruiserRoof.position.set(0, 0.55 + 0.3 + 0.23 + 0.29, -0.25);
    const cruiserHead = new THREE.Mesh(headGeo, headMat);
    const cruiserTail = new THREE.Mesh(tailGeo, tailMat);
    const cruiserShadow = new THREE.Mesh(shadowGeo, shadowMat);
    cruiserBody.position.y = 0.55; cruiserHead.position.y = 0.55; cruiserTail.position.y = 0.55;
    cruiserCab.position.set(0, 0.55 + 0.3 + 0.23, -0.25);
    cruiserShadow.position.y = 0.02;
    const beamMat = kmat(new THREE.MeshBasicMaterial({ color: 0xfff3d6, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide }));
    const beamGeo = kgeo(new THREE.ConeGeometry(1.6, 7, 24, 1, true)); beamGeo.rotateX(-Math.PI / 2); beamGeo.translate(0, 0, 5.7);
    const beam = new THREE.Mesh(beamGeo, beamMat); beam.position.y = 0.6;
    cruiser.add(cruiserShadow, cruiserBody, cruiserCab, cruiserRoof, cruiserWheels, cruiserHead, cruiserTail, beam);
    cruiser.visible = false;
    scene.add(cruiser);

    // ── per-level scene (rebuilt on level change / theme flip)
    let lv = null;          // { group, geos, mats, texs, lay, slots, camCones, path, pathLen }
    let builtKey = '';
    let lastOcc = -1;
    let lastFlagKey = '';

    const disposeLevel = () => {
      if (!lv) return;
      scene.remove(lv.group);
      lv.geos.forEach((g) => g.dispose()); lv.mats.forEach((m) => m.dispose()); lv.texs.forEach((t) => t.dispose());
      lv = null;
    };

    const buildLevel = (code) => {
      disposeLevel();
      const L = layoutFor(code);
      const geos = []; const mats = []; const texs = [];
      const geo = (g) => { geos.push(g); return g; };
      const mat = (o) => { const m = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0, ...o }); mats.push(m); return m; };
      const group = new THREE.Group();
      scene.background.copy(pal.bg); scene.fog.color.copy(pal.bg);

      // deck
      const floorTex = paintFloor(L, pal); texs.push(floorTex);
      const sideM = mat({ color: pal.concrete });
      const topM = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.95 }); mats.push(topM);
      const deck = new THREE.Mesh(geo(new THREE.BoxGeometry(L.FW, 0.4, L.FD)), [sideM, sideM, topM, sideM, sideM, sideM]);
      deck.position.y = -0.2;
      group.add(deck);

      // walls: full height at the back and the left, a parapet at the front and the right (cut-away)
      const wallM = mat({ color: pal.wall });
      const wall = (w, h, d, x, y, z) => { const m = new THREE.Mesh(geo(new THREE.BoxGeometry(w, h, d)), wallM); m.position.set(x, y, z); group.add(m); return m; };
      wall(L.FW, H, 0.3, 0, H / 2, L.FZ0 - 0.15);
      wall(0.3, H, L.FD, L.FX0 - 0.15, H / 2, 0);
      wall(L.FW, 0.9, 0.22, 0, 0.45, L.FZ0 + L.FD + 0.11);
      wall(0.22, 0.9, L.FD, L.FX0 + L.FW + 0.11, 0.45, 0);

      // columns (every 3 bays, on the row lines) + level signs on the spine columns
      const colM = mat({ color: pal.concrete, roughness: 0.85 });
      const colSpots = [];
      const lines = [L.rowTop[0], L.rowTop[1] + BD, L.rowTop[3] + BD, L.rowTop[5] + BD];
      for (let c = 0; c <= L.perRow; c += 3) for (const z of lines) colSpots.push([L.X0 + c * BW, z]);
      for (const z of lines) colSpots.push([L.FX0 + 7, z]);
      const colGeo = geo(new THREE.BoxGeometry(0.6, H, 0.6));
      const columns = new THREE.InstancedMesh(colGeo, colM, colSpots.length);
      const m4 = new THREE.Matrix4();
      colSpots.forEach(([x, z], k) => { m4.makeTranslation(x, H / 2, z); columns.setMatrixAt(k, m4); });
      group.add(columns);
      // yellow-free safety band at the column foot: a darker skirt
      const skirtM = mat({ color: pal.ink.clone().lerp(pal.concrete, 0.55) });
      const skirts = new THREE.InstancedMesh(geo(new THREE.BoxGeometry(0.64, 0.5, 0.64)), skirtM, colSpots.length);
      colSpots.forEach(([x, z], k) => { m4.makeTranslation(x, 0.25, z); skirts.setMatrixAt(k, m4); });
      group.add(skirts);
      const signTex = signTexture([[L.l.code, 92], [L.l.name.toUpperCase(), 26, 700]], css(pal.ink)); texs.push(signTex);
      const signM = new THREE.MeshBasicMaterial({ map: signTex, transparent: true }); mats.push(signM);
      const signGeo = geo(new THREE.PlaneGeometry(0.9, 0.56));
      for (let c = 3; c < L.perRow; c += 6) {
        for (const z of [lines[1], lines[2]]) {
          for (const side of [1, -1]) {
            const p = new THREE.Mesh(signGeo, signM);
            p.position.set(L.X0 + c * BW, 1.9, z + side * 0.305);
            if (side < 0) p.rotation.y = Math.PI;
            group.add(p);
          }
        }
      }

      // ceiling (faces down only: from above it is invisible, a cut-away)
      const ceil = new THREE.Group();
      const ceilM = new THREE.MeshStandardMaterial({ color: pal.ceiling, emissive: pal.ceiling, emissiveIntensity: pal.dark ? 0.15 : 0.45, roughness: 1, side: THREE.FrontSide }); mats.push(ceilM);
      const ceilPlane = new THREE.Mesh(geo(new THREE.PlaneGeometry(L.FW, L.FD)), ceilM);
      ceilPlane.rotation.x = Math.PI / 2; ceilPlane.position.y = H;
      ceil.add(ceilPlane);
      const beamM = mat({ color: pal.concrete });
      for (let c = 0; c <= L.perRow; c += 3) {
        const b = new THREE.Mesh(geo(new THREE.BoxGeometry(0.5, 0.45, L.FD)), beamM);
        b.position.set(L.X0 + c * BW, H - 0.225, 0);
        ceil.add(b);
      }
      // light strips over the aisles
      const stripM = new THREE.MeshBasicMaterial({ color: 0xffffff }); mats.push(stripM);
      const stripGeo = geo(new THREE.BoxGeometry(1.3, 0.06, 0.16));
      const stripSpots = [];
      for (const a of L.aisles) for (let x = L.FX0 + 8; x < L.X0 + L.L + END - 1; x += 3.2) stripSpots.push([x, a.z]);
      const strips = new THREE.InstancedMesh(stripGeo, stripM, stripSpots.length);
      stripSpots.forEach(([x, z], k) => { m4.makeTranslation(x, H - 0.05, z); strips.setMatrixAt(k, m4); });
      ceil.add(strips);
      // exit + ramp signs hanging over the aisles
      const exitTex = signTexture([['EXIT →', 64]], css(pal.success)); texs.push(exitTex);
      const upTex = signTexture([[`↑ RAMP`, 54], ['UP · DOWN', 26, 700]], css(pal.ink)); texs.push(upTex);
      const hang = (tex, x, z, ry = 0) => {
        const m = new THREE.MeshBasicMaterial({ map: tex, transparent: true }); mats.push(m);
        const g2 = geo(new THREE.PlaneGeometry(1.8, 1.1));
        for (const flip of [0, Math.PI]) {
          const p = new THREE.Mesh(g2, m);
          p.position.set(x, H - 0.75, z); p.rotation.y = ry + flip; ceil.add(p);
        }
      };
      hang(exitTex, L.X0 + L.L - 3, L.aisles[2].z, -Math.PI / 2);
      hang(upTex, L.FX0 + 12, L.aisles[0].z, Math.PI / 2);
      group.add(ceil);

      // bay guidance lights (one per bay, over its aisle end)
      const bayLightGeo = geo(new THREE.SphereGeometry(0.13, 12, 8));
      const bayLightM = new THREE.MeshBasicMaterial(); mats.push(bayLightM);
      const bayLights = new THREE.InstancedMesh(bayLightGeo, bayLightM, L.bays.length);
      L.bays.forEach((b, k) => { m4.makeTranslation(b.x, H - 0.4, b.z + b.front * (BD / 2 - 0.2)); bayLights.setMatrixAt(k, m4); bayLights.setColorAt(k, pal.success); });
      group.add(bayLights);

      // ramp up (service strip, towards the back) + lifts
      const rampM = mat({ color: pal.concrete });
      const run = L.aisles[0].z + 1.5 - (L.FZ0 + 1);
      const ramp = new THREE.Mesh(geo(new THREE.BoxGeometry(5.2, 0.3, Math.hypot(run, H))), rampM);
      ramp.position.set(L.FX0 + 3.9, H / 2 - 0.1, L.FZ0 + 1 + run / 2);
      ramp.rotation.x = Math.atan2(H, run);
      group.add(ramp);
      const kerb = new THREE.Mesh(geo(new THREE.BoxGeometry(0.25, 0.9, run)), wallM);
      kerb.position.set(L.FX0 + 6.6, 0.45, L.FZ0 + 1 + run / 2);
      group.add(kerb);
      const liftM = mat({ color: pal.wall.clone().lerp(pal.ink, 0.06) });
      const lifts = new THREE.Mesh(geo(new THREE.BoxGeometry(5, H, 4.2)), liftM);
      lifts.position.set(L.FX0 + 3.6, H / 2, L.aisles[1].z);
      group.add(lifts);
      const doorM = mat({ color: pal.muted.clone().lerp(pal.surface, 0.35), metalness: 0.6, roughness: 0.3 });
      for (const dz of [-1, 1]) {
        const d = new THREE.Mesh(geo(new THREE.BoxGeometry(0.06, 2.2, 1.3)), doorM);
        d.position.set(L.FX0 + 6.13, 1.1, L.aisles[1].z + dz * 1.0);
        group.add(d);
      }
      const liftTex = signTexture([['LIFTS', 60], ['stairs · help point', 24, 600]], css(pal.ink)); texs.push(liftTex);
      const liftSignM = new THREE.MeshBasicMaterial({ map: liftTex, transparent: true }); mats.push(liftSignM);
      const liftSign = new THREE.Mesh(geo(new THREE.PlaneGeometry(1.8, 1.1)), liftSignM);
      liftSign.position.set(L.FX0 + 6.14, 2.55, L.aisles[1].z); liftSign.rotation.y = Math.PI / 2;
      group.add(liftSign);

      // ceiling cameras + view cones
      const camBodyM = mat({ color: pal.surface, roughness: 0.4 });
      const camGeo = geo(new THREE.BoxGeometry(0.24, 0.2, 0.46));
      const coneGeo = geo(new THREE.ConeGeometry(4.2, 9, 32, 1, true));
      coneGeo.translate(0, -4.5, 0); coneGeo.rotateX(-Math.PI / 2 + 0.62);
      const camCones = [];
      for (const cm of L.cams) {
        const b = new THREE.Mesh(camGeo, camBodyM);
        b.position.set(cm.x, H - 0.32, cm.z);
        if (cm.aim < 0) b.rotation.y = Math.PI;
        b.rotation.x = 0.35 * cm.aim * 0;
        group.add(b);
        const coneM = new THREE.MeshBasicMaterial({ color: pal.brand, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide }); mats.push(coneM);
        const cone = new THREE.Mesh(coneGeo, coneM);
        cone.position.copy(b.position);
        cone.rotation.y = cm.aim > 0 ? Math.PI : 0;
        cone.visible = false;
        group.add(cone);
        camCones.push({ cone, cm });
      }

      scene.add(group);

      // the cruiser's route: in from the ramp, along A, down the end aisle,
      // back along B, down the strip, along C and out (down ramp at the end)
      const [A, B, C] = L.aisles;
      const xL = L.FX0 + 9.5; const xR = L.X0 + L.L + END / 2;
      const pathPts = [
        [L.FX0 + 4, L.FZ0 + 3], [L.FX0 + 4.5, A.z - 1], [xL, A.z + 1.2], [xR - 3, A.z + 1.2], [xR, A.z + 4],
        [xR, B.z - 3], [xR - 3, B.z - 1.2], [xL + 3, B.z - 1.2], [xL, B.z + 2], [xL, C.z - 3], [xL + 3, C.z + 1.2],
        [xR - 2, C.z + 1.2], [xR + 1, C.z + 1.2],
      ].map(([x, z]) => new THREE.Vector3(x, 0, z));
      const path = new THREE.CatmullRomCurve3(pathPts, false, 'centripetal');

      lv = { group, geos, mats, texs, lay: L, bayLights, camCones, path, pathLen: path.getLength(), slots: [] };
      lastOcc = -1; lastFlagKey = '';
      builtKey = `${code}|${pal.dark}`;
    };

    // slots: one per bay (+ aisle cars); t = 0 empty … 1 parked
    const syncSlots = (occNow, flagsNow, instant) => {
      const L = lv.lay;
      const taken = takenSet(L, occNow);
      const flagBay = new Map(flagsNow.filter((f) => f.kind === 'bay').map((f) => [f.i, f.t]));
      const prev = lv.slots;
      const slots = L.bays.map((b, k) => {
        const ticket = flagBay.get(b.i) || null;
        const want = taken.has(b.i) || !!ticket ? 1 : 0;
        const old = prev[k];
        const info = old && old.info.ticket === ticket && old.want === want ? old.info : infoFor(b.code, ticket);
        return {
          kind: 'bay', b, want, info, t: instant || !old ? want : old.t, flagged: !!ticket,
          x: b.x, z: b.z, yaw: b.front > 0 ? 0 : Math.PI,
        };
      });
      flagsNow.filter((f) => f.kind === 'aisle').forEach((f) => {
        slots.push({
          kind: 'aisle', want: 1, t: 1, flagged: true, x: f.x, z: f.z + 1.2 * f.dir, yaw: f.dir > 0 ? Math.PI / 2 : -Math.PI / 2,
          info: { ...infoFor(`${L.l.code}-aisle-${f.t.id}`, f.t), bay: `${L.l.code} · ${L.aisles.find((a) => Math.abs(a.z - f.z) < 0.01)?.name || 'Aisle'}` },
        });
      });
      lv.slots = slots;
    };

    // ── camera views
    let fly = null;          // { p0, t0, p1, t1, start, dur }
    let tour = null;         // { start }
    let picked = -1;
    const size = { w: 1, h: 1 };
    const flyTo = (pos, target, dur = 1.1) => {
      tour = null;
      if (reduce) { cam.position.copy(pos); controls.target.copy(target); controls.update(); return; }
      fly = { p0: cam.position.clone(), t0: controls.target.clone(), p1: pos.clone(), t1: target.clone(), start: performance.now(), dur: dur * 1000 };
    };
    const overviewPose = () => {
      const L = lv.lay;
      const dir = new THREE.Vector3(0.18, 0.66, 0.73).normalize();
      const fitW = (L.FW * 0.47) / (Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * Math.max(0.6, cam.aspect));
      const fitD = (L.FD * 0.6) / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
      const d = Math.max(fitW, fitD);
      const target = new THREE.Vector3(0, 0, 3);
      return { pos: target.clone().addScaledVector(dir, d), target };
    };
    const eyePose = () => {
      const L = lv.lay; const A = L.aisles[0];
      return { pos: new THREE.Vector3(L.FX0 + 9, 1.7, A.z + 0.8), target: new THREE.Vector3(L.FX0 + 22, 1.3, A.z + 0.4) };
    };
    const carPose = (s) => {
      const tgt = new THREE.Vector3(s.x, 0.8, s.z);
      let out; let side;
      if (s.kind === 'bay') { out = new THREE.Vector3(0, 0, s.b.front); side = new THREE.Vector3(1, 0, 0); }
      else { out = new THREE.Vector3(0, 0, 1); side = new THREE.Vector3(Math.sin(s.yaw), 0, 0); }
      const pos = tgt.clone().addScaledVector(out, BD / 2 + 5.5).addScaledVector(side, 3.2);
      pos.y = 2.6;
      return { pos, target: tgt };
    };

    // ── pointer: hover / click a car (a click is a press without a drag)
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const pickAt = (e) => {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, cam);
      const h = ray.intersectObjects([bodies, cabs, roofs], false)[0];
      const idx = h ? h.instanceId : -1;
      const s = idx >= 0 ? lv?.slots[idx] : null;
      return { idx: s && s.t > 0.9 ? idx : -1, x: e.clientX - r.left, y: e.clientY - r.top };
    };
    let down = null;
    let hovered = -1;
    const onDown = (e) => { down = { x: e.clientX, y: e.clientY }; };
    const onMove = (e) => {
      if (down) return;
      const p = pickAt(e);
      if (p.idx !== hovered) {
        hovered = p.idx;
        renderer.domElement.style.cursor = p.idx >= 0 ? 'pointer' : 'grab';
      }
      data.current.onHover(p.idx >= 0 ? { x: p.x, y: p.y, plate: lv.slots[p.idx].info.plate, flagged: lv.slots[p.idx].flagged } : null);
    };
    const onUp = (e) => {
      const d = down; down = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
      const p = pickAt(e);
      if (p.idx >= 0) selectSlot(p.idx);
    };
    const onLeave = () => { hovered = -1; data.current.onHover(null); };
    const selectSlot = (idx) => {
      picked = idx;
      const s = lv.slots[idx];
      // nearest camera that looks towards the car
      let best = null; let bd = Infinity;
      for (const c of lv.camCones) {
        const dz = (s.z - c.cm.z) * c.cm.aim;
        const dist = Math.hypot(s.x - c.cm.x, s.z - c.cm.z);
        if (dz > -1 && dist < bd) { bd = dist; best = c; }
      }
      lv.camCones.forEach((c) => { c.cone.material.opacity = c === best ? 0.2 : 0.07; c.cone.material.color.copy(c === best ? pal.brand : pal.brand); });
      lv.seenBy = best;
      const { pos, target } = carPose(s);
      flyTo(pos, target);
      data.current.onSel({ ...s.info, camera: best?.cm.name || null, flagged: s.flagged });
      data.current.onMode('car');
      data.current.onHint(false);
    };
    const el = renderer.domElement;
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointerleave', onLeave);
    el.style.cursor = 'grab';
    const onStart = () => { fly = null; hovered = -1; data.current.onHover(null); if (tour) { tour = null; data.current.onMode('overview'); } data.current.onHint(false); };
    controls.addEventListener('start', onStart);

    const resize = () => {
      const r = wrap.getBoundingClientRect();
      size.w = Math.max(1, r.width); size.h = Math.max(1, r.height);
      renderer.setSize(size.w, size.h, false);
      el.style.width = '100%'; el.style.height = '100%';
      cam.aspect = size.w / size.h; cam.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();

    const mo = new MutationObserver(() => {
      pal = readPalette();
      shellMat.color.copy(pal.brand); hoverMat.color.copy(pal.brand); beaconMat.color.copy(pal.brand); ringMat.color.copy(pal.danger);
      shadowMat.opacity = pal.dark ? 0.5 : 0.32;
      builtKey = '';
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    // ── frame loop
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion(); const q2 = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const v3 = new THREE.Vector3(); const sc = new THREE.Vector3(); const off = new THREE.Vector3();
    const col = new THREE.Color();
    const proj = new THREE.Vector3();
    const paints = Object.fromEntries(Object.entries(PAINT).map(([k, v]) => [k, new THREE.Color(v)]));
    let last = performance.now();
    const clock0 = last;
    let visible = true;
    let firstPose = true;

    const placeCar = (k, s, x, z, yaw, scale) => {
      const shp = SHAPE[s.info.kind] || SHAPE.Car;
      q.setFromAxisAngle(up, yaw);
      sc.set(scale, scale * shp.ky, scale * shp.kl);
      v3.set(x, 0.25 + 0.3 * shp.ky * scale, z);
      m4.compose(v3, q, sc);
      bodies.setMatrixAt(k, m4); heads.setMatrixAt(k, m4); tails.setMatrixAt(k, m4);
      off.set(0, 0.3 * shp.ky + 0.26 * shp.kc - 0.04, -0.25 * shp.kl - (shp.cl < 1 ? 0.7 : 0)).multiplyScalar(scale).applyQuaternion(q);
      sc.set(scale, scale * shp.kc, scale * shp.cl);
      const cabPos = v3.clone().add(off);
      m4.compose(cabPos, q, sc);
      cabs.setMatrixAt(k, m4);
      cabPos.y += 0.26 * shp.kc * scale + 0.03 * scale;
      m4.compose(cabPos, q, sc);
      roofs.setMatrixAt(k, m4);
      sc.set(scale, scale, scale * shp.kl);
      v3.set(x, 0, z);
      m4.compose(v3, q, sc);
      wheels.setMatrixAt(k, m4);
      v3.y = 0.02; sc.set(scale, 1, scale * shp.kl);
      m4.compose(v3, q, sc);
      shadows.setMatrixAt(k, m4);
      return shp;
    };

    const frame = () => {
      const now = performance.now();
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const time = (now - clock0) / 1000;
      const D = data.current;

      if (!lv || builtKey !== `${D.level}|${pal.dark}`) {
        const sameLevel = lv && lv.lay.l.code === D.level;
        buildLevel(D.level);
        syncSlots(D.occ, D.flags, true);
        lastOcc = D.occ; lastFlagKey = D.flags.map((f) => f.t.id).join();
        if (!sameLevel) {
          picked = -1;
          const { pos, target } = overviewPose();
          if (firstPose || reduce) { cam.position.copy(pos); controls.target.copy(target); controls.update(); firstPose = false; } else flyTo(pos, target, 0.9);
        }
      }
      const fk = D.flags.map((f) => f.t.id).join();
      if (D.occ !== lastOcc || fk !== lastFlagKey) { syncSlots(D.occ, D.flags, reduce); lastOcc = D.occ; lastFlagKey = fk; }

      // camera
      if (fly) {
        const k = Math.min(1, (now - fly.start) / fly.dur);
        const e = ease(k);
        cam.position.lerpVectors(fly.p0, fly.p1, e);
        controls.target.lerpVectors(fly.t0, fly.t1, e);
        if (k >= 1) fly = null;
      }
      if (tour) {
        const u = Math.min(0.995, ((now - tour.start) / 1000) * 5.2 / lv.pathLen);
        const p = lv.path.getPointAt(Math.max(0, u - 0.035));
        const a = lv.path.getPointAt(Math.min(1, u + 0.03));
        cam.position.set(p.x, 1.55, p.z);
        controls.target.set(a.x, 1.25, a.z);
        if (u >= 0.995) { tour = null; data.current.onMode('overview'); const o = overviewPose(); flyTo(o.pos, o.target, 1.2); }
      }
      // keep the target on the deck
      const L = lv.lay;
      controls.target.x = THREE.MathUtils.clamp(controls.target.x, L.FX0, L.FX0 + L.FW);
      controls.target.z = THREE.MathUtils.clamp(controls.target.z, L.FZ0, L.FZ0 + L.FD);
      controls.target.y = THREE.MathUtils.clamp(controls.target.y, 0, H);
      controls.enabled = !fly && !tour;
      if ((fly || tour) && hovered >= 0) { hovered = -1; D.onHover(null); }
      controls.update();
      if (cam.position.y < 0.6) cam.position.y = 0.6;
      lv.group.children.forEach((c) => { if (c.isGroup) c.visible = cam.position.y < H + 0.2; }); // the ceiling
      lv.camCones.forEach((c) => { c.cone.visible = D.cams || (picked >= 0 && lv.seenBy === c); });

      // cars: drive in along the aisle and reverse into the bay (or the opposite)
      const slots = lv.slots;
      let n = 0; let ringN = 0;
      for (let k = 0; k < slots.length && n < CAP; k += 1) {
        const s = slots[k];
        if (reduce) s.t = s.want;
        else if (s.t !== s.want) s.t += Math.sign(s.want - s.t) * Math.min(Math.abs(s.want - s.t), dt * 0.32);
        let x = s.x; let z = s.z; let yaw = s.yaw; let scale = 1;
        if (s.kind === 'bay' && s.t < 1) {
          const b = s.b;
          const passX = b.x + b.aisleDir * 3.2;
          const laneZ = b.aisleZ + (b.front > 0 ? -1.2 : 1.2) * 0;
          const driveYaw = b.aisleDir > 0 ? Math.PI / 2 : -Math.PI / 2;
          if (s.t <= 0) scale = 0;
          if (s.t < 0.55) {
            const u = ease(s.t / 0.55);
            x = passX - b.aisleDir * 16 * (1 - u); z = laneZ; yaw = driveYaw;
            scale = Math.min(1, s.t / 0.06);
          } else {
            const u = ease((s.t - 0.55) / 0.45);
            x = passX + (b.x - passX) * u; z = laneZ + (b.z - laneZ) * u;
            q.setFromAxisAngle(up, driveYaw); q2.setFromAxisAngle(up, s.yaw); q.slerp(q2, u);
            yaw = 2 * Math.atan2(q.y, q.w);
          }
        }
        if (scale <= 0.001) { if (s.kind === 'bay') lv.bayLights.setColorAt(k, pal.success); continue; }
        placeCar(n, s, x, z, yaw, scale);
        const paint = s.flagged ? pal.danger : paints[s.info.colour] || paints.Silver;
        bodies.setColorAt(n, col.copy(paint));
        roofs.setColorAt(n, col);
        s.n = n;
        if (s.kind === 'bay') lv.bayLights.setColorAt(k, s.flagged ? pal.danger : s.t > 0.98 ? pal.off : pal.success);
        if (s.flagged && s.t > 0.98 && ringN < 8) {
          const pulse = reduce ? 1 : 0.85 + ((time * 0.7 + k * 0.17) % 1) * 0.6;
          m4.compose(v3.set(x, 0.03, z), q.identity(), sc.set(pulse, 1, pulse));
          rings.setMatrixAt(ringN, m4); ringN += 1;
        }
        n += 1;
      }
      for (const im of [bodies, cabs, roofs, wheels, heads, tails, shadows]) { im.count = n; im.instanceMatrix.needsUpdate = true; }
      if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
      if (roofs.instanceColor) roofs.instanceColor.needsUpdate = true;
      if (lv.bayLights.instanceColor) lv.bayLights.instanceColor.needsUpdate = true;
      rings.count = ringN; rings.instanceMatrix.needsUpdate = true;
      ringMat.opacity = reduce ? 0.4 : 0.22 + 0.25 * (0.5 + 0.5 * Math.sin(time * 4));

      // outlines (instance index ≠ slot index: map through s.n)
      const showShell = (mesh, idx, grow) => {
        const s = idx >= 0 ? slots[idx] : null;
        if (!s || s.t < 0.9 || s.n == null) { mesh.visible = false; return; }
        bodies.getMatrixAt(s.n, m4); m4.decompose(v3, q, sc);
        sc.multiplyScalar(grow);
        mesh.position.copy(v3); mesh.quaternion.copy(q); mesh.scale.copy(sc);
        mesh.visible = true;
      };
      showShell(shell, picked, 1.07);
      showShell(hoverShell, hovered !== picked ? hovered : -1, 1.05);
      if (picked >= 0 && slots[picked]) {
        beacon.visible = true;
        beacon.position.set(slots[picked].x, 0.04, slots[picked].z);
        beacon.scale.setScalar(reduce ? 1 : 1 + 0.12 * Math.sin(time * 3));
      } else beacon.visible = false;

      // the cruiser
      if (!reduce && !tour) {
        const cyc = ((time * 5.2) / lv.pathLen) % 1.25;
        if (cyc < 1) {
          const p = lv.path.getPointAt(cyc); const tg = lv.path.getTangentAt(cyc);
          cruiser.position.set(p.x, 0, p.z);
          cruiser.rotation.y = Math.atan2(tg.x, tg.z);
          cruiser.scale.setScalar(cyc < 0.02 ? cyc / 0.02 : cyc > 0.98 ? (1 - cyc) / 0.02 : 1);
          cruiser.visible = true;
        } else cruiser.visible = false;
      } else cruiser.visible = false;

      // ticket tags follow their car
      for (const s of slots) {
        if (!s.flagged) continue;
        const tag = tagRefs.current[s.info.ticket?.id];
        if (!tag) continue;
        proj.set(s.x, 2.6, s.z).project(cam);
        const on = proj.z < 1 && Math.abs(proj.x) < 1.1 && Math.abs(proj.y) < 1.1 && s.t > 0.95;
        tag.style.opacity = on ? '1' : '0';
        tag.style.transform = `translate(${(proj.x * 0.5 + 0.5) * size.w}px, ${(-proj.y * 0.5 + 0.5) * size.h}px) translate(-50%, -100%)`;
      }

      renderer.render(scene, cam);
    };

    const io = new IntersectionObserver(([en]) => {
      visible = en.isIntersecting;
      renderer.setAnimationLoop(visible && !document.hidden ? frame : null);
    });
    io.observe(wrap);
    const onVis = () => renderer.setAnimationLoop(visible && !document.hidden ? frame : null);
    document.addEventListener('visibilitychange', onVis);
    renderer.setAnimationLoop(frame);
    setReady(true);

    api.current = {
      overview: () => { picked = -1; lv?.camCones.forEach((c) => { c.cone.material.opacity = 0.07; }); const o = overviewPose(); flyTo(o.pos, o.target); },
      eye: () => { picked = -1; const o = eyePose(); flyTo(o.pos, o.target); },
      tour: () => { picked = -1; fly = null; tour = { start: performance.now() }; },
      stop: () => { tour = null; const o = overviewPose(); flyTo(o.pos, o.target); },
      unpick: () => { picked = -1; lv?.camCones.forEach((c) => { c.cone.material.opacity = 0.07; }); },
      zoom: (f) => { v3.subVectors(cam.position, controls.target).multiplyScalar(f); const d = v3.length(); if (d > 2 && d < 120) cam.position.copy(controls.target).add(v3); },
    };

    return () => {
      renderer.setAnimationLoop(null);
      io.disconnect(); ro.disconnect(); mo.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointerleave', onLeave);
      controls.removeEventListener('start', onStart);
      controls.dispose();
      disposeLevel();
      [bodies, cabs, roofs, wheels, heads, tails, shadows, rings].forEach((im) => im.dispose());
      keep.geos.forEach((g) => g.dispose()); keep.mats.forEach((m) => m.dispose()); keep.texs.forEach((t) => t.dispose());
      renderer.dispose();
      renderer.forceContextLoss?.();
      el.remove();
      api.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Esc drops the picked car (the browser's own Esc leaves full screen)
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && sel) { setSel(null); api.current?.unpick(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel]);
  // full screen = the browser's Fullscreen API on this element, so the
  // canvas is never remounted and no parent can trap it
  useEffect(() => {
    const onFs = () => setFull(!!wrapRef.current && document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else wrapRef.current?.requestFullscreen?.().catch(() => {});
  };

  const l = lay.l;
  const free = l.carBays - occ;
  const go = (m) => {
    setHint(false); setHover(null);
    if (m === 'overview') { setSel(null); api.current?.overview(); }
    if (m === 'eye') { setSel(null); api.current?.eye(); }
    if (m === 'tour') { setSel(null); api.current?.tour(); }
    setMode(m);
  };
  const tool = (on) => cn('inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-semibold transition',
    on ? 'bg-fg text-surface shadow-sm' : 'text-fg-muted hover:bg-surface-sunken hover:text-fg');

  return (
    <div
      ref={wrapRef}
      className={cn('relative isolate overflow-hidden select-none bg-surface-sunken', full ? 'h-full w-full' : 'rounded-lg', className)}
    >
      <div ref={hostRef} className="absolute inset-0" />

      {/* ticket tags over flagged cars */}
      <div className="pointer-events-none absolute inset-0">
        {flags.map((f) => (
          <button
            key={f.t.id}
            type="button"
            ref={(n) => { tagRefs.current[f.t.id] = n; }}
            onClick={() => onOpenTicket?.(f.t.id)}
            className="pointer-events-auto absolute left-0 top-0 inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-danger px-2 py-1 text-[10.5px] font-bold text-white opacity-0 shadow-md transition-opacity hover:brightness-110"
            title="Open the ticket"
          >
            <Ticket className="h-3 w-3" strokeWidth={2.4} />
            {ticketLabel(f.t.number)} · {typeOf(f.t.type).label}
          </button>
        ))}
      </div>

      {/* where you are */}
      <div className="pointer-events-none absolute left-2.5 top-2.5 flex flex-col items-start gap-1.5">
        <div className="pointer-events-auto flex items-center gap-2 rounded-lg border border-line bg-surface/90 px-2.5 py-1.5 shadow-sm backdrop-blur">
          <span className="rounded-md bg-fg px-1.5 py-0.5 text-[11px] font-bold text-surface">{l.code}</span>
          <span className="text-[11.5px] font-semibold text-fg">{l.name}</span>
          <span className="text-[11px] tabular-nums text-fg-muted">{free} free · {occ} parked</span>
          {flags.length ? <span className="rounded-full bg-danger px-1.5 text-[10px] font-bold text-white">{flags.length} flagged</span> : null}
        </div>
        {levelChips ? (
          <div className="pointer-events-auto flex flex-wrap gap-1 rounded-lg border border-line bg-surface/90 p-1 shadow-sm backdrop-blur">
            {LEVELS.map((x) => (
              <button key={x.code} type="button" onClick={() => onLevel?.(x.code)}
                className={cn('relative h-7 min-w-[2.3rem] rounded-md px-1.5 text-[11px] font-bold transition',
                  x.code === level ? 'bg-fg text-surface' : 'text-fg-muted hover:bg-surface-sunken hover:text-fg')}>
                {x.code}
                {openByLevel[x.code] ? <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-danger ring-2 ring-surface" /> : null}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* views */}
      <div className="absolute right-2.5 top-2.5 flex items-center gap-0.5 rounded-lg border border-line bg-surface/90 p-0.5 shadow-sm backdrop-blur">
        <button type="button" className={tool(mode === 'overview')} onClick={() => go('overview')} title="See the whole level from above"><LayoutGrid className="h-3.5 w-3.5" />Overview</button>
        <button type="button" className={tool(mode === 'eye')} onClick={() => go('eye')} title="Stand in the aisle"><Eye className="h-3.5 w-3.5" />Eye level</button>
        {mode === 'tour'
          ? <button type="button" className={tool(true)} onClick={() => { api.current?.stop(); setMode('overview'); }} title="Stop the drive-through"><Square className="h-3.5 w-3.5" />Stop</button>
          : <button type="button" className={tool(false)} onClick={() => go('tour')} title="Drive through every aisle"><Play className="h-3.5 w-3.5" />Drive through</button>}
        <span className="mx-0.5 h-5 w-px bg-line" />
        <button type="button" className={tool(cams)} onClick={() => setCams((v) => !v)} title="Show what each camera covers" aria-pressed={cams}><Cctv className="h-3.5 w-3.5" /><span className="hidden 2xl:inline">Cameras</span></button>
        <button type="button" className={tool(false)} onClick={toggleFull} title={full ? 'Exit full screen (Esc)' : 'Full screen'} aria-label={full ? 'Exit full screen' : 'Full screen'}>
          {full ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* hover */}
      {hover && !sel ? (
        <div className="pointer-events-none absolute z-10" style={{ left: hover.x + 14, top: hover.y - 34 }}>
          <Plate plate={hover.plate} flagged={hover.flagged} />
        </div>
      ) : null}

      {/* the picked car */}
      <AnimatePresence>
        {sel ? (
          <motion.div
            key={sel.bay + sel.plate}
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.2 }}
            className="absolute bottom-2.5 left-2.5 z-20 w-[19rem] max-w-[calc(100%-1.25rem)] rounded-xl border border-line bg-surface/95 p-3 shadow-xl backdrop-blur"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <Plate plate={sel.plate} size="lg" flagged={sel.flagged} />
                <p className="mt-1.5 truncate text-[12.5px] font-semibold text-fg first-letter:uppercase">{sel.title}</p>
              </div>
              <button type="button" onClick={() => { setSel(null); api.current?.unpick(); go('overview'); }} aria-label="Close"
                className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-sunken hover:text-fg"><X className="h-4 w-4" /></button>
            </div>
            <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11.5px]">
              <dt className="text-fg-muted">Where</dt><dd className="text-right font-semibold text-fg">{sel.bay}</dd>
              <dt className="text-fg-muted">Parked since</dt><dd className="text-right font-semibold tabular-nums text-fg">{clockTime(sel.since)}</dd>
              <dt className="text-fg-muted">Permit</dt><dd className="text-right font-semibold text-fg">{sel.permit}</dd>
              <dt className="text-fg-muted">Seen by</dt><dd className="text-right font-semibold text-fg">{sel.camera || '—'}</dd>
            </dl>
            {sel.ticket ? (
              <div className="mt-2.5 rounded-lg bg-danger-soft px-2.5 py-2 text-[11.5px]">
                <p className="font-bold text-danger-ink">{ticketLabel(sel.ticket.number)} · {typeOf(sel.ticket.type).label}</p>
                <p className="mt-0.5 text-fg-muted">{sel.ticket.reason || typeOf(sel.ticket.type).reason}</p>
              </div>
            ) : (
              <p className="mt-2.5 rounded-lg bg-surface-sunken px-2.5 py-1.5 text-[11.5px] text-fg-muted">Parked in its bay · no rule broken</p>
            )}
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {sel.ticket ? (
                <button type="button" onClick={() => onOpenTicket?.(sel.ticket.id)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-fg px-2.5 text-[11.5px] font-semibold text-surface hover:opacity-90"><Ticket className="h-3.5 w-3.5" />Open ticket</button>
              ) : null}
              {sel.known ? (
                <button type="button" onClick={() => onVehicle?.(sel.plate)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[11.5px] font-semibold text-fg hover:bg-surface-sunken"><Route className="h-3.5 w-3.5" />Journey</button>
              ) : null}
              {sel.ticket || sel.known ? (
                <button type="button" onClick={() => onShare?.(sel.ticket ? 'ticket' : 'vehicle', sel.ticket ? sel.ticket.id : sel.plate)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[11.5px] font-semibold text-fg hover:bg-surface-sunken"><Share2 className="h-3.5 w-3.5" />Send</button>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* zoom */}
      <div className="absolute bottom-2.5 right-2.5 flex flex-col overflow-hidden rounded-lg border border-line bg-surface/90 shadow-sm backdrop-blur">
        {[[Plus, 'Zoom in', 0.8], [Minus, 'Zoom out', 1.25]].map(([Ic, t, f]) => (
          <button key={t} type="button" title={t} aria-label={t} onClick={() => api.current?.zoom(f)}
            className="grid h-7 w-7 place-items-center border-b border-line-subtle text-fg-muted transition last:border-b-0 hover:bg-surface-sunken hover:text-fg">
            <Ic className="h-3.5 w-3.5" strokeWidth={2.2} />
          </button>
        ))}
      </div>

      {hint && ready ? (
        <p className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-fg/80 px-3 py-1 text-[11px] font-medium text-surface">
          Drag to turn · scroll to zoom · click a car
        </p>
      ) : null}
    </div>
  );
}
