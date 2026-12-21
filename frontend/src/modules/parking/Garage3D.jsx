/**
 * Live 3D car park (three.js) — an isometric cut-away of every level.
 *
 *   - each level shows 20 representative bays; the share that is taken
 *     follows the live occupancy, so cars slide into / out of bays as the
 *     store's simulation moves (every 4 s);
 *   - open tickets on a level paint that many parked cars red and float a
 *     pin over them;
 *   - the picked level gets a brand outline and the levels above it lift
 *     apart so you can see in;
 *   - traffic passes on the street, one car turns in at the ANPR gate and
 *     the barrier lifts for it;
 *   - drag to turn the building, the +/− buttons zoom, hover a level for its
 *     numbers, click to pick it.
 *
 * Colours come from the console's CSS tokens (read once, and again when the
 * theme flips), so the scene matches light and dark mode. Renders only while
 * on screen; honours prefers-reduced-motion; falls back (onFail) when WebGL
 * is not available.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import { cn } from '@/core/lib/utils';
import { LEVELS } from './parking-data';

const SLOTS = 20;           // representative bays per level (2 rows × 10)
const PER_ROW = 10;
const BW = 1.1;             // bay width
const BD = 2.2;             // bay depth
const AW = 2.2;             // aisle width
const H = 1.7;              // level height (tall enough to see into)
const W = PER_ROW * BW + 1.8;
const D = BD * 2 + AW + 0.5;
const X0 = -W / 2 + 1.2;    // first bay's left edge (ramp margin on the left)
const ROW_Z = [-(AW / 2 + BD / 2), AW / 2 + BD / 2];
const GROUND_LEVELS = 2;    // P1, P2 are basements
const Y_GROUND = GROUND_LEVELS * H;
const ROAD_Z = D / 2 + 4.6;
const GATE_X = W / 2 + 1.4;
const THETA0 = 0.62;
const PHI = 0.4;
const LIFT = 0.9;
const LABEL_PX = 150;       // room on the left for the level labels

function rng(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}
function perm(n, seed) {
  const r = rng(seed); const a = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i -= 1) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const PERMS = LEVELS.map((_, i) => perm(SLOTS, 97 + i * 31));
const ease = (k) => 1 - (1 - k) ** 3;

/** Read a CSS colour token as a THREE.Color (handles oklch etc. by painting a pixel). */
function tokenReader() {
  const cv = document.createElement('canvas'); cv.width = 1; cv.height = 1;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const cs = getComputedStyle(document.documentElement);
  return (name, fallback) => {
    const v = cs.getPropertyValue(name).trim() || fallback;
    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = fallback; ctx.fillStyle = v; ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
  };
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
    slab: dark ? sunken.clone().lerp(ink, 0.08) : surface.clone().lerp(sunken, 0.6),
    slabSide: dark ? sunken.clone().lerp(ink, 0.03) : sunken.clone().lerp(line, 0.35),
    column: dark ? sunken.clone().lerp(ink, 0.18) : surface.clone().lerp(line, 0.25),
    edge: line,
    marking: muted,
    ground: dark ? sunken.clone().lerp(ink, 0.04) : sunken.clone().lerp(line, 0.18),
    earth: dark ? sunken.clone().lerp(ink, 0.12) : sunken.clone().lerp(muted, 0.22),
    road: dark ? sunken.clone().lerp(ink, 0.2) : sunken.clone().lerp(muted, 0.55),
    cars: dark
      ? [0.55, 0.62, 0.7, 0.48].map((k) => sunken.clone().lerp(ink, k))
      : [0.04, 0.14, 0.24, 0.34].map((k) => surface.clone().lerp(muted, k)),
    glass: dark ? sunken.clone().lerp(ink, 0.12) : muted.clone().lerp(surface, 0.15),
    danger: t('--danger', '#dc2626'),
    success: t('--success', '#16a34a'),
    warning: t('--warning', '#d97706'),
    brand: t('--brand', '#f97316'),
    off: dark ? sunken.clone().lerp(ink, 0.3) : surface.clone().lerp(muted, 0.35),
    tree: t('--success', '#16a34a').lerp(dark ? sunken : surface, dark ? 0.55 : 0.62).lerp(muted, 0.2),
    trunk: muted.clone().lerp(ink, 0.2),
    ink,
  };
}

function slotPos(s) {
  const row = s < PER_ROW ? 0 : 1;
  const i = s % PER_ROW;
  return { x: X0 + (i + 0.5) * BW, z: ROW_Z[row], row };
}

/** Which slots are taken / flagged on each level, from the live numbers. */
function targetsFor(occupancy, openByLevel) {
  return LEVELS.map((l, li) => {
    const pct = (occupancy[l.code]?.occ ?? 0) / l.carBays;
    const n = Math.max(0, Math.min(SLOTS, Math.round(pct * SLOTS)));
    const taken = new Set(PERMS[li].slice(0, n));
    const k = Math.min(3, openByLevel[l.code] || 0, n);
    const front = [...taken].sort((a, b) => (slotPos(b).row - slotPos(a).row) || (PERMS[li].indexOf(a) - PERMS[li].indexOf(b)));
    return { taken, flagged: new Set(front.slice(0, k)) };
  });
}

export default function Garage3D({ occupancy, openByLevel, selected, onSelect, fullIn = {}, className, onFail, focus = null }) {
  const wrapRef = useRef(null);
  const hostRef = useRef(null);
  const labelRefs = useRef({});
  const api = useRef(null);
  const [hover, setHover] = useState(null);      // { code, x, y }
  const [ready, setReady] = useState(false);

  const targets = useMemo(() => targetsFor(occupancy, openByLevel), [occupancy, openByLevel]);
  const data = useRef({ targets, selected, onSelect, focus });
  data.current = { targets, selected: focus ? focus.level : selected, onSelect, focus };

  useEffect(() => {
    const wrap = wrapRef.current;
    const host = hostRef.current;
    if (!wrap || !host) return undefined;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch {
      onFail?.();
      return undefined;
    }
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const cam = new THREE.OrthographicCamera(-10, 10, 10, -10, -200, 400);
    const pal = readPalette();

    // ── lights
    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a94a3, pal.dark ? 1.6 : 1.9);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, pal.dark ? 1.4 : 1.8);
    sun.position.set(-9, 26, 14);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20, near: 1, far: 80 });
    sun.shadow.bias = -0.0006;
    sun.shadow.radius = 4;
    scene.add(sun);

    const mats = [];
    const geos = [];
    const mat = (o) => { const m = new THREE.MeshStandardMaterial({ roughness: 0.88, metalness: 0, ...o }); mats.push(m); return m; };
    const geo = (g) => { geos.push(g); return g; };

    const slabMat = mat({ color: pal.slab });
    const sideMat = mat({ color: pal.slabSide });
    const colMat = mat({ color: pal.column });
    const groundMat = mat({ color: pal.ground, transparent: true, opacity: 0.5, depthWrite: false });
    const earthMat = mat({ color: pal.earth });
    const roadMat = mat({ color: pal.road, roughness: 0.95 });
    const edgeMat = new THREE.LineBasicMaterial({ color: pal.edge, transparent: true, opacity: 0.9 }); mats.push(edgeMat);
    const selMat = new THREE.LineBasicMaterial({ color: pal.brand }); mats.push(selMat);
    const markMat = new THREE.LineBasicMaterial({ color: pal.marking, transparent: true, opacity: 0.35 }); mats.push(markMat);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false }); mats.push(hitMat);

    // ── ground (glass-like, so the basements stay visible) + earth cut
    const gw = W + 22; const gd = D + 16;
    const ground = new THREE.Mesh(geo(new THREE.BoxGeometry(gw, 0.12, gd)), groundMat);
    ground.position.set(0, Y_GROUND - 0.06, 4);
    ground.receiveShadow = true;
    scene.add(ground);
    const earthBack = new THREE.Mesh(geo(new THREE.BoxGeometry(W + 0.8, Y_GROUND + 0.35, 0.35)), earthMat);
    earthBack.position.set(0, (Y_GROUND - 0.35) / 2, -D / 2 - 0.2);
    earthBack.receiveShadow = true;
    scene.add(earthBack);
    const earthLeft = new THREE.Mesh(geo(new THREE.BoxGeometry(0.35, Y_GROUND + 0.35, D + 0.75)), earthMat);
    earthLeft.position.set(-W / 2 - 0.2, (Y_GROUND - 0.35) / 2, 0);
    scene.add(earthLeft);

    const road = new THREE.Mesh(geo(new THREE.BoxGeometry(gw, 0.04, 2.6)), roadMat);
    road.position.set(0, Y_GROUND + 0.02, ROAD_Z);
    road.receiveShadow = true;
    scene.add(road);
    const drive = new THREE.Mesh(geo(new THREE.BoxGeometry(1.6, 0.04, ROAD_Z - D / 2)), roadMat);
    drive.position.set(GATE_X, Y_GROUND + 0.02, D / 2 + (ROAD_Z - D / 2) / 2);
    drive.receiveShadow = true;
    scene.add(drive);
    // lane dashes
    {
      const pts = [];
      for (let x = -gw / 2 + 1; x < gw / 2; x += 1.4) pts.push(x, Y_GROUND + 0.05, ROAD_Z, x + 0.7, Y_GROUND + 0.05, ROAD_Z);
      const g = geo(new THREE.BufferGeometry()); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const dashMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 }); mats.push(dashMat);
      scene.add(new THREE.LineSegments(g, dashMat));
    }

    // ── gate: post, barrier arm, ANPR camera with a blinking light
    const gate = new THREE.Group();
    gate.position.set(GATE_X + 1.05, Y_GROUND, D / 2 + 2.2);
    const post = new THREE.Mesh(geo(new THREE.BoxGeometry(0.22, 0.7, 0.22)), colMat);
    post.position.y = 0.35; post.castShadow = true; gate.add(post);
    const armPivot = new THREE.Group(); armPivot.position.set(0, 0.62, 0); gate.add(armPivot);
    const armMat = mat({ color: pal.brand, roughness: 0.6 });
    const arm = new THREE.Mesh(geo(new THREE.BoxGeometry(1.8, 0.07, 0.07)), armMat);
    arm.position.x = -0.9; arm.castShadow = true; armPivot.add(arm);
    const pole = new THREE.Mesh(geo(new THREE.BoxGeometry(0.08, 1.6, 0.08)), colMat);
    pole.position.set(0.45, 0.8, 0.2); gate.add(pole);
    const anpr = new THREE.Mesh(geo(new THREE.BoxGeometry(0.34, 0.16, 0.2)), mat({ color: pal.glass }));
    anpr.position.set(0.3, 1.6, 0.2); gate.add(anpr);
    const blinkMat = new THREE.MeshBasicMaterial({ color: pal.danger }); mats.push(blinkMat);
    const blink = new THREE.Mesh(geo(new THREE.SphereGeometry(0.05, 10, 8)), blinkMat);
    blink.position.set(0.12, 1.62, 0.31); gate.add(blink);
    scene.add(gate);

    // camera heads + their translucent view cones (shown on the picked level)
    const texs = [];
    const camBodyGeo = geo(new THREE.BoxGeometry(0.22, 0.14, 0.3));
    const camMat = mat({ color: pal.glass, roughness: 0.4 });
    const coneGeo = geo(new THREE.ConeGeometry(1.5, 3.4, 28, 1, true));
    coneGeo.translate(0, -1.7, 0);
    coneGeo.rotateX(-Math.PI / 2 + 0.55);
    const coneMat = new THREE.MeshBasicMaterial({ color: pal.brand, transparent: true, opacity: 0.09, depthWrite: false, side: THREE.DoubleSide }); mats.push(coneMat);

    // trees around the plot (low-poly)
    {
      const spots = [];
      for (let x = -W / 2 - 3.5; x <= W / 2 + 3.5; x += 2.4) spots.push([x, -D / 2 - 2.6]);
      for (let z = -D / 2 - 0.4; z <= D / 2 + 2; z += 2.4) spots.push([-W / 2 - 3.2, z]);
      for (let x = -W / 2 - 6; x <= W / 2 + 6; x += 3.1) spots.push([x, ROAD_Z + 2.4]);
      const crowns = new THREE.InstancedMesh(geo(new THREE.IcosahedronGeometry(0.62, 0)), mat({ color: pal.tree, flatShading: true }), spots.length);
      const trunks = new THREE.InstancedMesh(geo(new THREE.CylinderGeometry(0.07, 0.09, 0.6, 6)), mat({ color: pal.trunk }), spots.length);
      const tr = rng(11);
      const m = new THREE.Matrix4();
      spots.forEach(([x, z], i) => {
        const k = 0.75 + tr() * 0.5;
        m.makeScale(k, k * 1.25, k).setPosition(x + (tr() - 0.5) * 0.6, Y_GROUND + 0.9 * k, z + (tr() - 0.5) * 0.4);
        crowns.setMatrixAt(i, m);
        m.makeScale(1, 1, 1).setPosition(x, Y_GROUND + 0.3, z);
        trunks.setMatrixAt(i, m);
      });
      crowns.castShadow = true; trunks.castShadow = true;
      scene.add(crowns, trunks);
    }

    // ── levels
    const levels = LEVELS.map((l, li) => {
      const g = new THREE.Group();
      const baseY = li * H;
      g.position.y = baseY;
      const slab = new THREE.Mesh(geo(new THREE.BoxGeometry(W, 0.14, D)), [sideMat, sideMat, slabMat, sideMat, sideMat, sideMat]);
      slab.position.y = 0.07; slab.receiveShadow = true; slab.castShadow = true;
      g.add(slab);
      const edges = new THREE.LineSegments(geo(new THREE.EdgesGeometry(slab.geometry)), edgeMat);
      edges.position.copy(slab.position);
      g.add(edges);
      // columns
      for (const cx of [-W / 2 + 0.16, -W / 6, W / 6, W / 2 - 0.16]) {
        for (const cz of [-D / 2 + 0.16, D / 2 - 0.16]) {
          const c = new THREE.Mesh(geo(new THREE.BoxGeometry(0.16, H - 0.14, 0.16)), colMat);
          c.position.set(cx, 0.14 + (H - 0.14) / 2, cz); c.castShadow = true;
          g.add(c);
        }
      }
      // parapet on the back edge
      const par = new THREE.Mesh(geo(new THREE.BoxGeometry(W, 0.32, 0.08)), sideMat);
      par.position.set(0, 0.3, -D / 2 + 0.04); par.castShadow = true;
      g.add(par);
      // bay markings
      const pts = [];
      const y = 0.145;
      for (let row = 0; row < 2; row += 1) {
        const z0 = ROW_Z[row] - BD / 2 + 0.08; const z1 = ROW_Z[row] + BD / 2 - 0.08;
        for (let i = 0; i <= PER_ROW; i += 1) { const x = X0 + i * BW; pts.push(x, y, z0, x, y, z1); }
      }
      // aisle arrows (chevrons)
      for (let i = 1; i < PER_ROW; i += 3) {
        const x = X0 + i * BW;
        pts.push(x, y, -0.18, x + 0.35, y, 0, x + 0.35, y, 0, x, y, 0.18);
      }
      const mg = geo(new THREE.BufferGeometry()); mg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      g.add(new THREE.LineSegments(mg, markMat));
      // ramp up to the next level (left margin), painted level code, cameras
      if (li < LEVELS.length - 1) {
        const run = D - 1.6;
        const len = Math.hypot(run, H);
        const ramp = new THREE.Mesh(geo(new THREE.BoxGeometry(0.95, 0.07, len)), sideMat);
        ramp.position.set(-W / 2 + 0.62, 0.14 + H / 2, 0);
        ramp.rotation.x = Math.atan2(H, run) * (li % 2 ? 1 : -1);
        ramp.castShadow = true; ramp.receiveShadow = true;
        g.add(ramp);
      }
      {
        const cv = document.createElement('canvas'); cv.width = 256; cv.height = 128;
        const cx2 = cv.getContext('2d');
        cx2.fillStyle = `#${pal.marking.getHexString(THREE.SRGBColorSpace)}`;
        cx2.globalAlpha = 0.55;
        cx2.font = 'bold 96px Inter, system-ui, sans-serif'; cx2.textAlign = 'center'; cx2.textBaseline = 'middle';
        cx2.fillText(l.code, 128, 68);
        const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
        texs.push(tex);
        const tm = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }); mats.push(tm);
        const code = new THREE.Mesh(geo(new THREE.PlaneGeometry(1.7, 0.85)), tm);
        code.rotation.x = -Math.PI / 2;
        code.position.set(X0 + 9.35 * BW, 0.15, 0);
        g.add(code);
      }
      const camGroup = new THREE.Group();
      for (const cxp of [X0 + 2 * BW, X0 + 5 * BW, X0 + 8 * BW]) {
        const body = new THREE.Mesh(camBodyGeo, camMat);
        body.position.set(cxp, H - 0.22, -D / 2 + 0.3);
        g.add(body);
        const pivot = new THREE.Group();
        pivot.position.copy(body.position);
        const cone = new THREE.Mesh(coneGeo, coneMat);
        pivot.add(cone);
        pivot.userData.phase = cxp;
        camGroup.add(pivot);
      }
      camGroup.visible = false;
      g.add(camGroup);
      // selection outline (hidden unless picked)
      const selBox = geo(new THREE.EdgesGeometry(new THREE.BoxGeometry(W + 0.12, H - 0.02, D + 0.12)));
      const sel = new THREE.LineSegments(selBox, selMat);
      sel.position.y = H / 2; sel.visible = false;
      g.add(sel);
      // hit box for hover / click
      const hit = new THREE.Mesh(geo(new THREE.BoxGeometry(W, H, D)), hitMat);
      hit.position.y = H / 2; hit.userData.code = l.code;
      g.add(hit);
      scene.add(g);
      return { code: l.code, g, baseY, lift: 0, sel, hit, camGroup };
    });

    // ── cars (instanced): body + glass cabin; bay lights; pins + rings
    const N = LEVELS.length * SLOTS;
    const bodyGeo = geo(new RoundedBoxGeometry(0.8, 0.34, 1.72, 3, 0.12));
    const cabGeo = geo(new RoundedBoxGeometry(0.68, 0.26, 0.92, 3, 0.1));
    const bodyMat = mat({ roughness: 0.55 });
    const cabMat = mat({ color: pal.glass, roughness: 0.3, metalness: 0.1 });
    const bodies = new THREE.InstancedMesh(bodyGeo, bodyMat, N);
    const cabs = new THREE.InstancedMesh(cabGeo, cabMat, N);
    bodies.castShadow = true; cabs.castShadow = true; bodies.receiveShadow = true;
    bodies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    cabs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(bodies, cabs);

    const lightGeo = geo(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 12));
    const lightMat = new THREE.MeshBasicMaterial(); mats.push(lightMat);
    const bayLights = new THREE.InstancedMesh(lightGeo, lightMat, N);
    bayLights.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(bayLights);

    const PINS = LEVELS.length * 3;
    const pinGeo = geo(new THREE.ConeGeometry(0.2, 0.42, 16)); pinGeo.rotateX(Math.PI);
    const pinMat = new THREE.MeshStandardMaterial({ color: pal.danger, roughness: 0.4, emissive: pal.danger, emissiveIntensity: 0.25 }); mats.push(pinMat);
    const pins = new THREE.InstancedMesh(pinGeo, pinMat, PINS);
    const ringGeo = geo(new THREE.RingGeometry(0.62, 0.78, 40)); ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: pal.danger, transparent: true, opacity: 0.5, depthWrite: false }); mats.push(ringMat);
    const rings = new THREE.InstancedMesh(ringGeo, ringMat, PINS);
    pins.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(pins, rings);

    // ── focus mode: one vehicle's route from the street to its bay
    const routeMat = new THREE.MeshBasicMaterial({ color: pal.brand, transparent: true, opacity: 0.85 }); mats.push(routeMat);
    let routeMesh = null;
    let routeCurve = null;
    let routeKey = '';
    const runner = new THREE.Mesh(geo(new THREE.SphereGeometry(0.17, 16, 12)), new THREE.MeshBasicMaterial({ color: pal.brand }));
    mats.push(runner.material);
    const halo = new THREE.Mesh(geo(new THREE.SphereGeometry(0.34, 16, 12)), new THREE.MeshBasicMaterial({ color: pal.brand, transparent: true, opacity: 0.25, depthWrite: false }));
    mats.push(halo.material);
    const beacon = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.42, 0.42, 3.4, 24, 1, true)), new THREE.MeshBasicMaterial({ color: pal.brand, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }));
    mats.push(beacon.material);
    runner.visible = false; halo.visible = false; beacon.visible = false;
    scene.add(runner, halo, beacon);
    const buildRoute = (fl, lifts) => {
      if (routeMesh) { scene.remove(routeMesh); routeMesh.geometry.dispose(); routeMesh = null; }
      routeCurve = null;
      const ti = LEVELS.findIndex((l) => l.code === fl.level);
      if (ti < 0) return;
      const yl = (i) => i * H + lifts[i] + 0.36;
      const entry = GROUND_LEVELS;
      const { x: sx, z: sz } = slotPos(fl.slot ?? 0);
      const pts = [
        new THREE.Vector3(-(W + 22) / 2 + 3, Y_GROUND + 0.3, ROAD_Z - 0.65),
        new THREE.Vector3(GATE_X - 2.2, Y_GROUND + 0.3, ROAD_Z - 0.65),
        new THREE.Vector3(GATE_X, Y_GROUND + 0.3, ROAD_Z - 1.8),
        new THREE.Vector3(GATE_X, yl(entry), D / 2 + 0.4),
        new THREE.Vector3(W / 2 - 1, yl(entry), 0.1),
        new THREE.Vector3(-W / 2 + 1.4, yl(entry), 0),
      ];
      const step = ti >= entry ? 1 : -1;
      for (let k = entry + step; step > 0 ? k <= ti : k >= ti; k += step) {
        pts.push(new THREE.Vector3(-W / 2 + 0.62, (yl(k) + yl(k - step)) / 2, (k % 2 ? 1 : -1) * 1.4));
        pts.push(new THREE.Vector3(-W / 2 + 1.1, yl(k), 0));
      }
      pts.push(new THREE.Vector3(sx, yl(ti), 0.05));
      pts.push(new THREE.Vector3(sx, yl(ti), sz * 0.75));
      routeCurve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.15);
      routeMesh = new THREE.Mesh(new THREE.TubeGeometry(routeCurve, 260, 0.075, 8, false), routeMat);
      scene.add(routeMesh);
      beacon.position.set(sx, yl(ti) + 1.6, sz);
    };

    const state = Array.from({ length: N }, (_, i) => {
      const li = Math.floor(i / SLOTS); const s = i % SLOTS;
      const on = data.current.targets[li].taken.has(s);
      return { li, s, t: on ? 1 : 0, color: Math.floor(rng(i * 7 + 3)() * pal.cars.length) };
    });

    // ── street traffic: two passing cars + one that turns in at the gate
    const traffic = [0, 1, 2].map((k) => {
      const b = new THREE.Mesh(bodyGeo, mat({ color: pal.cars[(k + 1) % pal.cars.length], roughness: 0.55 }));
      const c = new THREE.Mesh(cabGeo, cabMat);
      c.position.set(0, 0.27, -0.12);
      const g = new THREE.Group(); g.add(b, c);
      b.castShadow = true; c.castShadow = true;
      g.visible = !reduce;
      scene.add(g);
      return { g, k };
    });

    // ── camera / view
    const view = { theta: THETA0, zoom: 1, targetTheta: THETA0, lastInput: 0 };
    const center = new THREE.Vector3(0.6, (LEVELS.length * H) / 2 - 0.6, 1.4);
    let size = { w: 1, h: 1 };
    // Fit: project the building's box into view space and size the frustum
    // so it fills the panel, leaving room on the left for the labels.
    const topY = LEVELS.length * H + LIFT;
    const corners = [];
    for (const x of [-W / 2 - 0.4, GATE_X + 1.4]) for (const y of [0, topY]) for (const z of [-D / 2 - 0.4, D / 2 + 2.6]) corners.push(new THREE.Vector3(x, y, z));
    const tmp = new THREE.Vector3();
    const placeCamera = () => {
      const r = 60;
      cam.position.set(
        center.x + r * Math.cos(PHI) * Math.sin(view.theta),
        center.y + r * Math.sin(PHI),
        center.z + r * Math.cos(PHI) * Math.cos(view.theta),
      );
      cam.lookAt(center);
      cam.updateMatrixWorld();
      let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
      for (const c of corners) {
        tmp.copy(c).applyMatrix4(cam.matrixWorldInverse);
        x0 = Math.min(x0, tmp.x); x1 = Math.max(x1, tmp.x); y0 = Math.min(y0, tmp.y); y1 = Math.max(y1, tmp.y);
      }
      const padL = LABEL_PX; const pad = 18;
      const s = Math.max((x1 - x0) / Math.max(40, size.w - padL - pad), (y1 - y0) / Math.max(40, size.h - pad * 2)) / view.zoom;
      const cx = (x0 + x1) / 2 - ((padL - pad) / 2) * s;
      const cy = (y0 + y1) / 2;
      cam.left = cx - (size.w * s) / 2; cam.right = cx + (size.w * s) / 2;
      cam.top = cy + (size.h * s) / 2; cam.bottom = cy - (size.h * s) / 2;
      cam.updateProjectionMatrix();
    };
    const resize = () => {
      const r = wrap.getBoundingClientRect();
      size = { w: Math.max(1, r.width), h: Math.max(1, r.height) };
      renderer.setSize(size.w, size.h, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      placeCamera();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();

    // ── pointer: drag to turn, hover / click a level
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const hits = levels.map((l) => l.hit);
    let drag = null;
    let hovered = null;
    const pick = (e) => {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, cam);
      const h = ray.intersectObjects(hits, false)[0];
      return { code: h?.object.userData.code ?? null, x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const onDown = (e) => { drag = { x: e.clientX, theta: view.targetTheta, moved: false }; renderer.domElement.setPointerCapture(e.pointerId); };
    const onMove = (e) => {
      if (drag) {
        const dx = e.clientX - drag.x;
        if (Math.abs(dx) > 3) drag.moved = true;
        view.targetTheta = Math.max(-0.5, Math.min(1.55, drag.theta - dx * 0.008));
        view.lastInput = performance.now();
      }
      const p = pick(e);
      if (p.code !== hovered) { hovered = p.code; renderer.domElement.style.cursor = p.code ? 'pointer' : 'grab'; }
      setHover(p.code ? p : null);
    };
    const onUp = (e) => {
      if (drag && !drag.moved) {
        const p = pick(e);
        if (p.code) data.current.onSelect?.(p.code);
      }
      drag = null;
    };
    const onLeave = () => { hovered = null; setHover(null); };
    const el = renderer.domElement;
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointerleave', onLeave);
    el.style.cursor = 'grab';

    // ── theme flips
    const mo = new MutationObserver(() => {
      const p = readPalette();
      slabMat.color.copy(p.slab); sideMat.color.copy(p.slabSide); colMat.color.copy(p.column);
      groundMat.color.copy(p.ground); earthMat.color.copy(p.earth); roadMat.color.copy(p.road);
      edgeMat.color.copy(p.edge); markMat.color.copy(p.marking); cabMat.color.copy(p.glass);
      Object.assign(pal, p);
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    // ── frame loop
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const v3 = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const col = new THREE.Color();
    const proj = new THREE.Vector3();
    let last = performance.now();
    let visible = true;
    const clock0 = performance.now();

    const frame = () => {
      const now = performance.now();
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const time = (now - clock0) / 1000;
      const { targets: tg, selected: selCode, focus: fl } = data.current;

      // idle sway
      if (!reduce && !drag && now - view.lastInput > 4000) view.targetTheta = THETA0 + Math.sin(time * 0.12) * 0.14;
      view.theta += (view.targetTheta - view.theta) * Math.min(1, dt * 5);
      placeCamera();

      // level lifts: everything above the picked level opens up
      const selIdx = LEVELS.findIndex((l) => l.code === selCode);
      levels.forEach((lv, i) => {
        const want = selIdx >= 0 && i > selIdx ? LIFT : 0;
        lv.lift += (want - lv.lift) * Math.min(1, dt * (reduce ? 60 : 6));
        lv.g.position.y = lv.baseY + lv.lift;
        lv.sel.visible = i === selIdx;
        lv.camGroup.visible = i === selIdx && !fl;
        if (lv.camGroup.visible) lv.camGroup.children.forEach((pv) => { pv.rotation.y = reduce ? 0 : Math.sin(time * 0.6 + pv.userData.phase) * 0.55; });
      });
      // route for the focused vehicle (rebuilt when it or the lifts change)
      if (fl) {
        const key = `${fl.level}-${fl.slot}-${selIdx}`;
        if (key !== routeKey) {
          routeKey = key;
          buildRoute(fl, levels.map((_, i) => (selIdx >= 0 && i > selIdx ? LIFT : 0)));
        }
        if (routeCurve) {
          const u = reduce ? 1 : (time * 0.09) % 1;
          routeCurve.getPointAt(u, runner.position);
          halo.position.copy(runner.position);
          halo.scale.setScalar(1 + 0.25 * Math.sin(time * 6));
          runner.visible = true; halo.visible = true; beacon.visible = true;
          beacon.material.opacity = 0.1 + 0.08 * (0.5 + 0.5 * Math.sin(time * 2.4));
        }
      } else if (routeKey) {
        routeKey = '';
        if (routeMesh) { scene.remove(routeMesh); routeMesh.geometry.dispose(); routeMesh = null; }
        routeCurve = null; runner.visible = false; halo.visible = false; beacon.visible = false;
      }
      const focusIdx = fl ? LEVELS.findIndex((l) => l.code === fl.level) : -1;

      // cars
      let pinN = 0;
      for (let i = 0; i < N; i += 1) {
        const st = state[i];
        const isFocus = focusIdx === st.li && fl && st.s === (fl.slot ?? 0);
        const target = isFocus || tg[st.li].taken.has(st.s) ? 1 : 0;
        if (reduce) st.t = target;
        else st.t += Math.sign(target - st.t) * Math.min(Math.abs(target - st.t), dt * 0.9);
        const { x, z, row } = slotPos(st.s);
        const lvY = levels[st.li].g.position.y;
        const k = ease(st.t);
        const dir = row === 0 ? -1 : 1;
        const s = st.t <= 0.001 ? 0 : Math.min(1, st.t / 0.18);
        const cz = z * k;                                     // slides in from the aisle (z = 0)
        const yaw = (1 - k) * 0.9 * dir;
        q.setFromAxisAngle(up, yaw);
        sc.set(s, s, s);
        v3.set(x, lvY + 0.14 + 0.19, cz);
        m4.compose(v3, q, sc);
        bodies.setMatrixAt(i, m4);
        v3.set(x + Math.sin(yaw) * -0.12 * dir, lvY + 0.14 + 0.19 + 0.27, cz - Math.cos(yaw) * 0.12 * dir);
        m4.compose(v3, q, sc);
        cabs.setMatrixAt(i, m4);
        const flagged = target === 1 && tg[st.li].flagged.has(st.s);
        const ghost = fl && st.li !== focusIdx;
        bodies.setColorAt(i, isFocus ? pal.brand : flagged ? pal.danger : ghost ? col.copy(pal.cars[st.color]).lerp(pal.slab, 0.55) : pal.cars[st.color]);
        // bay light: green when free, dim when taken
        v3.set(x, lvY + H - 0.08, z + dir * (BD / 2 - 0.3));
        q.identity(); sc.set(1, 1, 1);
        m4.compose(v3, q, sc);
        bayLights.setMatrixAt(i, m4);
        if (ghost) { m4.makeScale(0, 0, 0); bayLights.setMatrixAt(i, m4); }
        bayLights.setColorAt(i, target ? pal.off : pal.success);
        if (flagged && pinN < PINS && st.t > 0.95) {
          const bob = reduce ? 0 : Math.sin(time * 3 + i) * 0.08;
          v3.set(x, lvY + 1.02 + bob, z);
          m4.compose(v3, q.identity(), sc.set(1, 1, 1));
          pins.setMatrixAt(pinN, m4);
          const pulse = reduce ? 1 : 0.8 + ((time * 0.8 + i * 0.13) % 1) * 0.9;
          v3.set(x, lvY + 0.16, z);
          m4.compose(v3, q.identity(), sc.set(pulse, 1, pulse));
          rings.setMatrixAt(pinN, m4);
          pinN += 1;
        }
      }
      pins.count = pinN; rings.count = pinN;
      ringMat.opacity = reduce ? 0.45 : 0.25 + 0.3 * (0.5 + 0.5 * Math.sin(time * 4));
      bodies.instanceMatrix.needsUpdate = true; cabs.instanceMatrix.needsUpdate = true;
      bayLights.instanceMatrix.needsUpdate = true; pins.instanceMatrix.needsUpdate = true; rings.instanceMatrix.needsUpdate = true;
      if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
      if (bayLights.instanceColor) bayLights.instanceColor.needsUpdate = true;

      // traffic
      let armUp = 0;
      if (!reduce) {
        const span = W + 22;
        traffic.forEach(({ g, k }) => {
          if (k < 2) {
            const sp = k === 0 ? 3.2 : 2.6;
            const lane = k === 0 ? ROAD_Z + 0.65 : ROAD_Z - 0.65;
            const p = ((time * sp + k * 13) % span) - span / 2;
            g.position.set(k === 0 ? -p : p, Y_GROUND + 0.23, lane);
            g.rotation.y = k === 0 ? -Math.PI / 2 : Math.PI / 2;
            g.scale.setScalar(1);
          } else {
            // turns in: along the road to the gate, then towards the building
            const cyc = (time % 9) / 9;
            const lane = ROAD_Z - 0.65;
            const startX = -span / 2 + 4;
            let px; let pz; let ry; let s = 1;
            if (cyc < 0.6) { const u = cyc / 0.6; px = startX + (GATE_X - startX) * ease(Math.min(1, u * 1.05)); pz = lane; ry = Math.PI / 2; }
            else if (cyc < 0.68) { const u = (cyc - 0.6) / 0.08; px = GATE_X; pz = lane; ry = Math.PI / 2 + u * (Math.PI / 2); }
            else { const u = (cyc - 0.68) / 0.32; px = GATE_X; pz = lane - (lane - D / 2 + 0.4) * u; ry = Math.PI; s = u > 0.85 ? Math.max(0, 1 - (u - 0.85) / 0.15) : 1; }
            g.position.set(px, Y_GROUND + 0.23, pz);
            g.rotation.y = ry;
            g.scale.setScalar(s);
            const dist = Math.hypot(px - GATE_X, pz - (D / 2 + 2.2));
            armUp = Math.max(0, Math.min(1, (3.2 - dist) / 1.4));
          }
        });
      }
      armPivot.rotation.z += ((-armUp * 1.35) - armPivot.rotation.z) * Math.min(1, dt * 8);
      blinkMat.color.copy(Math.floor(time * 2) % 2 && !reduce ? pal.off : pal.danger);

      // labels follow their level
      const r = size;
      levels.forEach((lv) => {
        const elL = labelRefs.current[lv.code];
        if (!elL) return;
        proj.set(-W / 2 - 0.2, lv.g.position.y + H * 0.42, D / 2).project(cam);
        // never let a label slide off the left edge (zoomed in / turned)
        const lx = Math.max(elL.offsetWidth + 6, (proj.x * 0.5 + 0.5) * r.w); const ly = (-proj.y * 0.5 + 0.5) * r.h;
        elL.style.transform = `translate(${lx}px, ${ly}px) translate(-100%, -50%)`;
      });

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
      zoom: (f) => { view.zoom = Math.max(0.75, Math.min(2.2, view.zoom * f)); view.lastInput = performance.now(); },
      reset: () => { view.zoom = 1; view.targetTheta = THETA0; view.lastInput = 0; },
    };

    return () => {
      renderer.setAnimationLoop(null);
      io.disconnect(); ro.disconnect(); mo.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointerleave', onLeave);
      bodies.dispose(); cabs.dispose(); bayLights.dispose(); pins.dispose(); rings.dispose();
      geos.forEach((g) => g.dispose());
      texs.forEach((t) => t.dispose());
      if (routeMesh) routeMesh.geometry.dispose();
      mats.forEach((m) => m.dispose());
      renderer.dispose();
      renderer.forceContextLoss?.();
      el.remove();
      api.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hv = hover ? LEVELS.find((l) => l.code === hover.code) : null;
  const hvOcc = hv ? occupancy[hv.code]?.occ ?? 0 : 0;

  return (
    <div
      ref={wrapRef}
      className={cn(
        'relative isolate overflow-hidden rounded-lg select-none',
        'bg-[radial-gradient(120%_90%_at_60%_20%,var(--surface)_0%,var(--surface-sunken)_70%)]',
        className,
      )}
    >
      <div ref={hostRef} className="absolute inset-0" />
      {/* level labels, positioned every frame */}
      <div className="pointer-events-none absolute inset-0">
        {LEVELS.map((l) => {
          const free = l.carBays - (occupancy[l.code]?.occ ?? 0);
          const soon = fullIn[l.code] != null && fullIn[l.code] < 45;
          const on = l.code === selected;
          return (
            <div
              key={l.code}
              ref={(n) => { labelRefs.current[l.code] = n; }}
              className={cn('absolute left-0 top-0 flex items-center gap-1.5 whitespace-nowrap transition-opacity', ready ? 'opacity-100' : 'opacity-0')}
            >
              {soon ? <span className="rounded bg-warning-soft px-1 text-[9.5px] font-semibold text-warning-ink">full ~{Math.round(fullIn[l.code])}m</span> : null}
              <span className="text-[10.5px] tabular-nums text-fg-muted">{free} free</span>
              <span className={cn('rounded-md px-1.5 py-0.5 text-[10.5px] font-bold shadow-sm ring-1',
                on ? 'bg-brand text-white ring-brand' : 'bg-surface text-fg ring-line')}
              >
                {l.code}
              </span>
              {openByLevel[l.code] ? <span className="grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-[9.5px] font-bold text-white">{openByLevel[l.code]}</span> : null}
            </div>
          );
        })}
      </div>

      {/* hover card */}
      {hv ? (
        <div
          className="pointer-events-none absolute z-10 w-44 rounded-lg border border-line bg-surface/95 p-2.5 text-[11px] shadow-lg backdrop-blur"
          style={{ left: Math.min(hover.x + 14, (wrapRef.current?.clientWidth ?? 400) - 190), top: Math.max(8, hover.y - 70) }}
        >
          <p className="font-semibold text-fg">{hv.code} · {hv.name}</p>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-muted">
            <span className="block h-full rounded-full bg-fg" style={{ width: `${Math.round((hvOcc / hv.carBays) * 100)}%` }} />
          </div>
          <p className="mt-1.5 flex justify-between text-fg-muted"><span>Free</span><span className="font-semibold tabular-nums text-fg">{hv.carBays - hvOcc} / {hv.carBays}</span></p>
          <p className="flex justify-between text-fg-muted"><span>Open tickets</span><span className={cn('font-semibold tabular-nums', openByLevel[hv.code] ? 'text-danger-ink' : 'text-fg')}>{openByLevel[hv.code] || 0}</span></p>
          <p className="flex justify-between text-fg-muted"><span>Cameras</span><span className="font-semibold tabular-nums text-fg">{hv.cameras}</span></p>
          <p className="mt-1 text-[10px] text-fg-subtle">Click to go inside this level</p>
        </div>
      ) : null}

      {/* view controls */}
      <div className="absolute bottom-2.5 right-2.5 flex flex-col overflow-hidden rounded-lg border border-line bg-surface/90 shadow-sm backdrop-blur">
        {[
          [Plus, 'Zoom in', () => api.current?.zoom(1.15)],
          [Minus, 'Zoom out', () => api.current?.zoom(1 / 1.15)],
          [RotateCcw, 'Reset view', () => api.current?.reset()],
        ].map(([Ic, t, fn]) => (
          <button key={t} type="button" title={t} aria-label={t} onClick={fn}
            className="grid h-7 w-7 place-items-center border-b border-line-subtle text-fg-muted transition last:border-b-0 hover:bg-surface-sunken hover:text-fg">
            <Ic className="h-3.5 w-3.5" strokeWidth={2.2} />
          </button>
        ))}
      </div>
    </div>
  );
}
