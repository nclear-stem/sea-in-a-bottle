// Three-masted voxel square-rigger: striped main sail, full rigging, billowing cloth,
// and four-point wave-sampled buoyancy (heave / pitch / roll) while circling the island.
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { VoxelBatch, makeRng, makeGlowSprite, clamp, lerp, smoothstep, damp } from './voxel.js';
import { waterSurfaceY } from './water.js';

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

// --- ship design constants (local: forward +X, waterline y=0) ---------------
const CELL = 0.052;
const BRACE = 0.56; // yards braced around to show canvas in three-quarter views
const X_FORE = 0.34, X_MAIN = 0.02, X_MIZ = -0.36;
const MASTS = {
  fore: { x: X_FORE, top: 0.755, nestY: 0, radius: 0.026 },
  main: { x: X_MAIN, top: 0.90, nestY: 0.632, radius: 0.029 },
  miz: { x: X_MIZ, top: 0.715, nestY: 0, radius: 0.024 },
};

function beamAt(t) {
  if (t >= 0) return 0.212 * (1 - 0.70 * smoothstep(0.18, 0.96, t));
  return 0.212 * (1 - 0.28 * smoothstep(0.35, 1.0, -t));
}
function deckIdxAt(t) {
  if (t > 0.72) return 2;
  if (t < -0.52) return 3;
  return 1;
}
function keelIdxAt(t) {
  return Math.round(-3 + 2.1 * smoothstep(0.52, 1.0, Math.abs(t)));
}

// ---------------------------------------------------------------------------
// Hull + masts + yards (static voxels relative to ship root)
// ---------------------------------------------------------------------------
function buildShipBody() {
  const b = new VoxelBatch();
  const rng = makeRng(77001);
  const copper = ['#7c3828', '#6d2f22', '#8a4130', '#5f2a1f', '#944a35'];
  const walnut = ['#4b3020', '#573822', '#402818', '#5f3e26', '#372214'];
  const deckCols = ['#8e6a44', '#987249', '#84613d', '#9d784e', '#7f5c3a', '#94704a'];
  const gold = ['#c9974a', '#d6a659', '#ba8840'];
  const cream = ['#ead8b0', '#f1e1bd', '#e1cc9f'];

  // ----- hull shell -----
  for (let ix = -13; ix <= 12; ix++) {
    const x = (ix + 0.5) * CELL;
    const t = clamp(x / 0.676, -1, 1);
    const beam = beamAt(t);
    const dIdx = deckIdxAt(t);
    const kIdx = keelIdxAt(t);
    for (let iz = -5; iz <= 4; iz++) {
      const z = (iz + 0.5) * CELL;
      const inBeam = Math.abs(z) <= beam + 0.004;
      if (!inBeam) continue;
      const edgeZ = Math.abs(z) > beam - CELL * 1.05;
      const endCap = ix <= -13 || ix >= 12;
      for (let iy = kIdx; iy <= dIdx; iy++) {
        const side = edgeZ || endCap;
        const bottom = iy === kIdx;
        const deck = iy === dIdx && !side;
        if (!side && !bottom && !deck) continue;
        const y = iy * CELL;
        let col, glow = 0;
        if (deck) {
          col = pick(rng, deckCols);
          // hatch + trim details
          if (Math.abs(x - 0.02) < 0.03 && Math.abs(z) < 0.07) col = '#6b4a2e';
        } else if (iy === dIdx) {
          col = pick(rng, gold); // gunwale / rail cap
        } else if (iy < 0) {
          col = pick(rng, copper);
        } else if (iy === 0) {
          col = pick(rng, cream); // cream waterline band
        } else {
          col = pick(rng, walnut);
          // gunports along the side
          if (side && iy === 1 && (ix === -6 || ix === -2 || ix === 3 || ix === 7) && Math.abs(z) > beam - CELL * 1.2) {
            col = '#201612';
          }
          // glowing cabin windows on the stern castle
          if (side && ix <= -9 && iy >= 2 && ((ix === -10 || ix === -11) && Math.abs(z) > beam - CELL * 1.2)) {
            col = '#ffcf78'; glow = 0.95;
          }
        }
        b.add(x, y, z, CELL, CELL, CELL, col, { glow });
      }
    }
  }
  // keel strip + stem / stern posts
  for (let ix = -13; ix <= 12; ix++) {
    const x = (ix + 0.5) * CELL;
    const t = clamp(x / 0.676, -1, 1);
    const kIdx = keelIdxAt(t);
    b.add(x, kIdx * CELL - CELL * 0.5, 0, CELL, CELL * 0.6, CELL * 1.4, '#3a2517');
  }
  // stern transom panel with three warm windows
  const sx = -0.69;
  b.add(sx, 0.10, 0, 0.03, 0.22, 0.28, '#4b3020');
  b.add(sx - 0.012, 0.20, 0, 0.024, 0.032, 0.30, '#c9974a');
  b.add(sx - 0.012, 0.015, 0, 0.024, 0.034, 0.30, '#c9974a');
  for (const zz of [-0.085, 0, 0.085]) {
    b.add(sx - 0.018, 0.115, zz, 0.02, 0.085, 0.058, '#ffcf78', { glow: 1.0 });
    b.add(sx - 0.03, 0.115, zz, 0.012, 0.095, 0.014, '#3b2a1c');
  }
  // gallery trim + stern lantern post
  b.add(-0.70, 0.235, 0, 0.055, 0.028, 0.24, '#5a3c26');
  b.add(-0.70, 0.30, 0, 0.026, 0.11, 0.026, '#3a2a1e');
  b.add(-0.70, 0.375, 0, 0.078, 0.022, 0.078, '#332a24');
  b.add(-0.70, 0.348, 0, 0.058, 0.062, 0.058, '#ffe19a', { glow: 1.0 });
  b.add(-0.70, 0.31, 0, 0.066, 0.02, 0.066, '#332a24');
  // bow stem + bowsprit
  b.add(0.705, 0.04, 0, 0.05, 0.16, 0.055, '#523522');
  b.add(0.735, 0.14, 0, 0.06, 0.045, 0.05, '#c9974a');
  // figurehead
  b.add(0.77, 0.085, 0, 0.07, 0.055, 0.045, '#e2b04e', { glow: 0.15 });
  b.add(0.815, 0.12, 0, 0.04, 0.04, 0.036, '#d6a244', { glow: 0.15 });
  // bowsprit diagonal
  const bsA = new THREE.Vector3(0.64, 0.125, 0), bsB = new THREE.Vector3(1.03, 0.315, 0);
  for (let s = 0; s <= 8; s++) {
    const p = bsA.clone().lerp(bsB, s / 8);
    const w = 0.038 - s * 0.0022;
    b.add(p.x, p.y, 0, w, w, w, s % 3 === 1 ? '#8b6039' : '#6b4528');
  }
  // bowsprit tip gold cap
  b.add(1.035, 0.32, 0, 0.034, 0.034, 0.034, '#d9a648');
  // anchor hanging at bow
  b.add(0.66, 0.04, 0.225, 0.02, 0.09, 0.02, '#3c3a38');
  b.add(0.66, -0.01, 0.225, 0.055, 0.024, 0.024, '#4a4744');

  // deck fittings: capstan, hatch, skylight, stern rail
  b.add(0.18, 0.115, 0, 0.07, 0.04, 0.07, '#6b4a2e');
  b.add(0.18, 0.14, 0, 0.055, 0.014, 0.055, '#c9974a');
  b.add(-0.14, 0.105, 0, 0.10, 0.03, 0.085, '#7d5736');
  b.add(-0.14, 0.122, 0, 0.082, 0.012, 0.066, '#5c3d26');
  // stern rail posts
  for (const zz of [-0.10, 0.10]) {
    b.add(-0.64, 0.225, zz, 0.02, 0.06, 0.02, '#c9974a');
  }
  b.add(-0.64, 0.255, 0, 0.022, 0.02, 0.23, '#b98a44');
  // ship wheel near stern
  b.add(-0.42, 0.20, 0, 0.016, 0.065, 0.065, '#7b5231');
  b.add(-0.42, 0.20, 0, 0.024, 0.028, 0.028, '#d0a04a');

  // ----- masts -----
  const mastWood = ['#6b4629', '#795130', '#5f3d24', '#856038'];
  for (const key of ['fore', 'main', 'miz']) {
    const m = MASTS[key];
    const baseY = 0.12;
    const steps = Math.ceil((m.top - baseY) / 0.045);
    for (let s = 0; s < steps; s++) {
      const y = baseY + (s + 0.5) * (m.top - baseY) / steps;
      const t = s / steps;
      const w = lerp(0.054, 0.032, t);
      const isBand = s === 2 || s === Math.floor(steps * 0.52) || s === steps - 2;
      b.add(m.x, y, 0, w, (m.top - baseY) / steps * 1.03, w, isBand ? '#3a322c' : pick(rng, mastWood));
    }
    // mast cap
    b.add(m.x, m.top + 0.012, 0, 0.04, 0.03, 0.04, '#d0a04a');
    // crow's nest (platform + railing)
    if (m.nestY) {
      b.add(m.x, m.nestY, 0, 0.12, 0.022, 0.12, '#5a3d26');
      for (const [ox, oz] of [[-0.052, -0.052], [0.052, -0.052], [-0.052, 0.052], [0.052, 0.052]]) {
        b.add(m.x + ox, m.nestY + 0.032, oz, 0.016, 0.05, 0.016, '#c9974a');
      }
    }
  }

  // ----- yards (sail spars) -----
  const sailSpecs = [
    // key, yardY, w, h, cols, rows, palette
    { id: 'foreLow', mast: 'fore', yardY: 0.545, h: 0.255, w: 0.46, cols: 12, rows: 7, kind: 'foreLow' },
    { id: 'foreTop', mast: 'fore', yardY: 0.70, h: 0.145, w: 0.37, cols: 10, rows: 4, kind: 'foreTop' },
    { id: 'mainLow', mast: 'main', yardY: 0.615, h: 0.36, w: 0.62, cols: 16, rows: 9, kind: 'mainLow' },
    { id: 'mainTop', mast: 'main', yardY: 0.855, h: 0.165, w: 0.48, cols: 12, rows: 5, kind: 'mainTop' },
    { id: 'mizLow', mast: 'miz', yardY: 0.50, h: 0.215, w: 0.37, cols: 10, rows: 6, kind: 'mizLow' },
    { id: 'mizTop', mast: 'miz', yardY: 0.66, h: 0.13, w: 0.29, cols: 8, rows: 4, kind: 'mizTop' },
  ];
  const yards = [];
  for (const s of sailSpecs) {
    const m = MASTS[s.mast];
    const half = s.w * 0.5 + 0.055;
    b.add(m.x, s.yardY + 0.018, 0, 0.036, 0.032, half * 2, '#5b3d26', { ry: BRACE });
    for (const sg of [-1, 1]) {
      b.add(m.x + sg * half * Math.sin(BRACE), s.yardY + 0.018, sg * half * Math.cos(BRACE), 0.046, 0.042, 0.036, '#c9974a', { ry: BRACE });
    }
    yards.push({ mast: s.mast, x: m.x, y: s.yardY + 0.018, half, id: s.id });
  }

  return { batch: b, sailSpecs, yards };
}

// ---------------------------------------------------------------------------
// Voxel cloth sails (each sail is its own InstancedMesh so it can billow)
// ---------------------------------------------------------------------------
const SAIL_PALETTES = {
  red: ['#c53a2e', '#b83329', '#d24436', '#bd342b'],
  cream: ['#f5ead2', '#eedfc2', '#fbf2df', '#e8d8b8'],
  ivory: ['#f3e6cc', '#ead9ba', '#f8eedb'],
  teal: ['#2f5e6e', '#376b7c', '#274f5e'],
  gold: ['#d9a64d', '#e3b45d', '#c99542'],
};

function makeSailMesh(spec) {
  const rng = makeRng(spec.id.length * 733 + spec.w * 1000 + 7);
  const b = new VoxelBatch();
  const { w, h, cols, rows, kind } = spec;
  const cw = w / cols, ch = h / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = (c + 0.5) / cols, v = (r + 0.5) / rows; // v=0 top, 1 bottom
      // billow: belly forward (+X) at center, edges pinned at yards/clews
      const belly = Math.sin(Math.PI * clamp(u, 0, 1)) * (0.55 + 0.45 * Math.sin(Math.PI * clamp(v, 0, 1)));
      const shade = (c === 0 || c === cols - 1) ? 0.88 : (r === rows - 1 ? 0.9 : 1.0);
      let pal = SAIL_PALETTES.cream;
      let glow = 0;
      if (kind === 'mainLow') {
        pal = r % 2 === 0 ? SAIL_PALETTES.red : SAIL_PALETTES.cream;
        if (r === 0 || r === rows - 1) pal = SAIL_PALETTES.gold;
      } else if (kind === 'mainTop') {
        pal = (r === 2) ? SAIL_PALETTES.red : SAIL_PALETTES.cream;
        if (r === 0) pal = SAIL_PALETTES.gold;
      } else if (kind === 'foreLow') {
        pal = (r === rows - 1 || r === rows - 2) ? SAIL_PALETTES.red : SAIL_PALETTES.cream;
        if (r === 0) pal = SAIL_PALETTES.gold;
      } else if (kind === 'foreTop') {
        pal = r === rows - 1 ? SAIL_PALETTES.teal : SAIL_PALETTES.ivory;
      } else if (kind === 'mizLow') {
        pal = (r === 2) ? SAIL_PALETTES.teal : (r === rows - 1 || r === rows - 2 ? SAIL_PALETTES.red : SAIL_PALETTES.ivory);
        if (r === 0) pal = SAIL_PALETTES.gold;
      } else if (kind === 'mizTop') {
        pal = r === rows - 1 ? SAIL_PALETTES.red : SAIL_PALETTES.ivory;
      }
      const col = new THREE.Color(pick(rng, pal)).multiplyScalar(shade);
      const lx = 0.012 + belly * 0.052 + 0.008 * Math.sin(u * 9 + r); // forward belly
      const ly = h * 0.5 - v * h;
      const lz = (u - 0.5) * w * (1 - 0.06 * (1 - v));
      b.add(lx, ly, lz, 0.03, ch * 0.98, cw * 0.98, col, { glow });
    }
  }
  return { batch: b, spec };
}

// --- triangular jib sail ----------------------------------------------------
function makeJibMesh() {
  const rng = makeRng(9117);
  const b = new VoxelBatch();
  const A = new THREE.Vector2(0.44, 0.715);  // fore top
  const B = new THREE.Vector2(0.965, 0.365); // bowsprit
  const C = new THREE.Vector2(0.62, 0.215);  // bow deck
  const cols = 9, rows = 8;
  const origin = new THREE.Vector2(0.66, 0.455);
  function inside(px, py) {
    const d1 = (px - B.x) * (A.y - B.y) - (A.x - B.x) * (py - B.y);
    const d2 = (px - C.x) * (B.y - C.y) - (B.x - C.x) * (py - C.y);
    const d3 = (px - A.x) * (C.y - A.y) - (C.x - A.x) * (py - A.y);
    const neg = d1 < 0 || d2 < 0 || d3 < 0, pos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(neg && pos);
  }
  const minX = 0.42, maxX = 0.975, minY = 0.20, maxY = 0.73;
  const cw = (maxX - minX) / cols, ch = (maxY - minY) / rows;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const px = minX + (c + 0.5) * cw, py = minY + (r + 0.5) * ch;
    if (!inside(px, py)) continue;
    // keep a little inset from edges
    const u = (px - minX) / (maxX - minX);
    const belly = Math.sin(Math.PI * clamp(u, 0, 1)) * 0.045;
    const stripe = (r === 4) ? SAIL_PALETTES.red : (r === 7 ? SAIL_PALETTES.teal : SAIL_PALETTES.cream);
    b.add(px - origin.x + belly, py - origin.y, 0.012 + belly * 0.25, cw * 0.96, ch * 0.96, 0.028, pick(rng, stripe), {});
  }
  return { batch: b, origin, id: 'jib' };
}

// ---------------------------------------------------------------------------
// Ropes: merged thin cylinders
// ---------------------------------------------------------------------------
function makeRopeGeometry(segments) {
  const pos = [];
  const idx = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), dir = new THREE.Vector3();
  const u = new THREE.Vector3(), v = new THREE.Vector3(), tmp = new THREE.Vector3();
  const SEG = 5;
  const addRod = (p0x, p0y, p0z, p1x, p1y, p1z, r) => {
    a.set(p0x, p0y, p0z); b.set(p1x, p1y, p1z);
    dir.subVectors(b, a).normalize();
    tmp.set(0, 1, 0);
    if (Math.abs(dir.y) > 0.92) tmp.set(1, 0, 0);
    u.crossVectors(dir, tmp).normalize();
    v.crossVectors(dir, u).normalize();
    const base = pos.length / 3;
    for (let ring = 0; ring < 2; ring++) {
      const p = ring === 0 ? a : b;
      for (let k = 0; k < SEG; k++) {
        const ang = (k / SEG) * Math.PI * 2;
        const ca = Math.cos(ang) * r, sa = Math.sin(ang) * r;
        pos.push(p.x + u.x * ca + v.x * sa, p.y + u.y * ca + v.y * sa, p.z + u.z * ca + v.z * sa);
      }
    }
    for (let k = 0; k < SEG; k++) {
      const k2 = (k + 1) % SEG;
      const a0 = base + k, a1 = base + k2, b0 = base + SEG + k, b1 = base + SEG + k2;
      idx.push(a0, b0, a1, a1, b0, b1);
    }
  };
  for (const s of segments) addRod(s[0], s[1], s[2], s[3], s[4], s[5], s[6]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function buildRigging() {
  const s = [];
  const add = (a, b, r = 0.0055) => s.push([...a, ...b, r]);
  const fore = MASTS.fore, main = MASTS.main, miz = MASTS.miz;
  const bowTip = [1.03, 0.32, 0];
  // stays
  add(bowTip, [fore.x, fore.top - 0.03, 0], 0.007);
  add([fore.x, fore.top - 0.02, 0], [main.x, main.top - 0.02, 0], 0.007);
  add([main.x, main.top - 0.03, 0], [miz.x, miz.top - 0.02, 0], 0.0065);
  add([miz.x, miz.top - 0.02, 0], [-0.70, 0.36, 0], 0.006);
  add([fore.x, 0.54, 0], [0.78, 0.22, 0], 0.005);
  // shrouds + ratlines per mast
  const shroudDefs = [
    { m: fore, topY: 0.69, baseX: 0.34, baseY: 0.125, baseZ: 0.19 },
    { m: main, topY: 0.83, baseX: 0.02, baseY: 0.085, baseZ: 0.205 },
    { m: miz, topY: 0.67, baseX: -0.36, baseY: 0.155, baseZ: 0.165 },
  ];
  for (const d of shroudDefs) {
    for (const sgn of [-1, 1]) {
      const lines = [];
      for (const off of [-0.055, 0, 0.055]) {
        const A = [d.m.x, d.topY, sgn * 0.03];
        const B = [d.baseX + off, d.baseY, sgn * d.baseZ];
        add(A, B, 0.0045);
        lines.push([A, B]);
      }
      // ratlines (horizontal rungs)
      const rungs = 4;
      for (let k = 1; k <= rungs; k++) {
        const f = 0.16 + (k / (rungs + 1)) * 0.62;
        const L = lines[0], R = lines[2];
        const p0 = [L[0][0] + (L[1][0] - L[0][0]) * f, L[0][1] + (L[1][1] - L[0][1]) * f, L[0][2] + (L[1][2] - L[0][2]) * f];
        const p1 = [R[0][0] + (R[1][0] - R[0][0]) * f, R[0][1] + (R[1][1] - R[0][1]) * f, R[0][2] + (R[1][2] - R[0][2]) * f];
        add(p0, p1, 0.0032);
      }
    }
  }
  // backstays
  add([main.x, main.top - 0.05, 0], [-0.6, 0.18, 0.16], 0.0045);
  add([main.x, main.top - 0.05, 0], [-0.6, 0.18, -0.16], 0.0045);
  add([fore.x, fore.top - 0.06, 0], [0.1, 0.12, 0.2], 0.0042);
  add([fore.x, fore.top - 0.06, 0], [0.1, 0.12, -0.2], 0.0042);
  // yard braces & lifts
  add([main.x, 0.63, 0.36], [miz.x, 0.48, 0.0], 0.0042);
  add([main.x, 0.63, -0.36], [miz.x, 0.48, 0.0], 0.0042);
  add([fore.x, 0.56, 0.29], [main.x, 0.5, 0.0], 0.004);
  add([fore.x, 0.56, -0.29], [main.x, 0.5, 0.0], 0.004);
  add([miz.x, 0.52, 0.25], [-0.64, 0.2, 0.12], 0.004);
  add([miz.x, 0.52, -0.25], [-0.64, 0.2, -0.12], 0.004);
  // lifts from yard tips up toward mast tops
  add([main.x, 0.63, 0.34], [main.x, main.top - 0.05, 0], 0.0038);
  add([main.x, 0.63, -0.34], [main.x, main.top - 0.05, 0], 0.0038);
  add([fore.x, 0.56, 0.28], [fore.x, fore.top - 0.04, 0], 0.0036);
  add([fore.x, 0.56, -0.28], [fore.x, fore.top - 0.04, 0], 0.0036);
  // jib sheets
  add([0.72, 0.52, 0.02], [0.2, 0.13, 0.19], 0.0038);
  add([0.72, 0.52, -0.02], [0.2, 0.13, -0.19], 0.0038);
  return makeRopeGeometry(s);
}

// ---------------------------------------------------------------------------
// createShip
// ---------------------------------------------------------------------------
export function createShip(interiorRoot, voxelMat, opts = {}) {
  const root = new THREE.Group();
  root.name = 'ship';
  root.rotation.order = 'YXZ';
  root.scale.setScalar(0.93);
  interiorRoot.add(root);

  const { batch: bodyBatch, sailSpecs, yards } = buildShipBody();
  const bodyMesh = bodyBatch.build(voxelMat, 'ship-hull');
  root.add(bodyMesh);

  // sails
  const sails = [];
  const sailRoot = new THREE.Group();
  sailRoot.name = 'sails';
  root.add(sailRoot);
  for (const spec of sailSpecs) {
    const m = MASTS[spec.mast];
    const { batch, spec: sp } = makeSailMesh(spec);
    const mesh = batch.build(voxelMat, 'sail-' + spec.id);
    mesh.position.set(m.x + 0.01, spec.yardY - spec.h * 0.5 + 0.012, 0);
    mesh.rotation.y = BRACE;
    sailRoot.add(mesh);
    sails.push({ mesh, phase: rngPhase(spec.id), baseX: mesh.position.x, kind: spec.kind, amp: 1.0, baseYaw: BRACE });
  }
  // jib
  {
    const { batch, origin } = makeJibMesh();
    const mesh = batch.build(voxelMat, 'sail-jib');
    mesh.position.set(origin.x, origin.y, 0);
    sailRoot.add(mesh);
    sails.push({ mesh, phase: 2.7, baseX: mesh.position.x, kind: 'jib', amp: 0.8, baseYaw: 0.0 });
  }

  // rigging
  const ropeMat = new THREE.MeshBasicMaterial({ color: 0xc9b086, toneMapped: false });
  const ropeMesh = new THREE.Mesh(buildRigging(), ropeMat);
  ropeMesh.name = 'rigging';
  ropeMesh.frustumCulled = false;
  root.add(ropeMesh);

  // flags (cloth pennants at mast tops) — built as small separate meshes
  const flagGroups = [];
  function makeFlag(mat, colorA, colorB, len = 0.17) {
    const b = new VoxelBatch();
    const cells = 6;
    for (let i = 0; i < cells; i++) {
      const x = -i * 0.028;
      const col = i % 2 === 0 ? colorA : colorB;
      b.add(x, Math.sin(i * 0.9) * 0.012, 0, 0.03, 0.058 - i * 0.006, 0.02, col, {});
    }
    const mesh = b.build(voxelMat, 'flag');
    return mesh;
  }
  {
    const f1 = makeFlag(voxelMat, '#cf3f32', '#f2e4c8');
    f1.position.set(MASTS.main.x, MASTS.main.top + 0.075, 0);
    root.add(f1);
    flagGroups.push({ mesh: f1, phase: 0.4, baseY: f1.position.y });
    const f2 = makeFlag(voxelMat, '#2f6778', '#f2e4c8');
    f2.position.set(MASTS.fore.x, MASTS.fore.top + 0.065, 0);
    root.add(f2);
    flagGroups.push({ mesh: f2, phase: 1.9, baseY: f2.position.y });
  }

  // warm glow sprites: stern lantern + cabin lights
  const sternLanternSprite = makeGlowSprite(0xffc060, 0.5, 0.55, 860);
  sternLanternSprite.position.set(-0.715, 0.35, 0);
  root.add(sternLanternSprite);
  const cabinGlowSprite = makeGlowSprite(0xffb458, 0.42, 0.32, 859);
  cabinGlowSprite.position.set(-0.66, 0.16, 0);
  root.add(cabinGlowSprite);

  // --- buoyancy simulation state ---
  const orbit = { cx: CONFIG.islandC[0], cz: CONFIG.islandC[1], rx: CONFIG.orbitRx, rz: CONFIG.orbitRz, period: CONFIG.orbitPeriod, theta0: Math.PI / 2 + 0.56 };
  const sim = {
    theta: orbit.theta0, targetYaw: 0, yaw: 0, roll: 0, pitch: 0, heave: 0,
    x: 0, z: 0, speed: 0, vx: 0, vz: 0, prevX: 0, prevZ: 0,
    bowLocal: new THREE.Vector3(), sternLocal: new THREE.Vector3(),
    lanternLocal: new THREE.Vector3(), initialized: false,
  };
  const _v = new THREE.Vector3();

  function update({ time, dt, waveTime, storm, night = 0.4 }) {
    const omega = Math.PI * 2 / orbit.period;
    const theta = orbit.theta0 - omega * time;
    sim.theta = theta;
    const x = orbit.cx + orbit.rx * Math.cos(theta);
    const z = orbit.cz + orbit.rz * Math.sin(theta);
    // velocity (dx/dt, dz/dt) with theta decreasing
    const vx = orbit.rx * Math.sin(theta) * omega;
    const vz = -orbit.rz * Math.cos(theta) * omega;
    const speed = Math.hypot(vx, vz);
    const targetYaw = Math.atan2(-vz, vx); // forward=(cos yaw, -sin yaw)
    // unwrap yaw for smooth damping
    if (!sim.initialized) { sim.yaw = targetYaw; sim.x = x; sim.z = z; sim.prevX = x; sim.prevZ = z; }
    let dy = targetYaw - sim.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    sim.yaw += dy * (dt > 0 ? (1 - Math.exp(-6 * dt)) : 0);
    const yaw = sim.yaw;

    // four-point wave sampling (bow, stern, port(+Z local), starboard(-Z local))
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const toWorld = (lx, lz) => [x + lx * cy + lz * sy, z - lx * sy + lz * cy];
    const [bx, bz] = toWorld(0.52, 0);
    const [sx, sz] = toWorld(-0.52, 0);
    const [px, pz] = toWorld(0, 0.19);
    const [qx, qz] = toWorld(0, -0.19);
    const hBow = waterSurfaceY(bx, bz, waveTime, storm);
    const hStern = waterSurfaceY(sx, sz, waveTime, storm);
    const hPort = waterSurfaceY(px, pz, waveTime, storm);
    const hStar = waterSurfaceY(qx, qz, waveTime, storm);
    const hMid = waterSurfaceY(x, z, waveTime, storm);
    const avg = (hBow + hStern + hPort + hStar + hMid * 2) / 6;
    // pitch: bow up positive rotation.z; roll: +Z side up -> negative rotation.x
    // Clamped so stormy masts & canvas always stay inside the glass (even at the front arc).
    const pitchT = clamp(Math.atan2(hBow - hStern, 1.04) * 0.95, -0.24, 0.24);
    const rollT = clamp(-Math.atan2(hPort - hStar, 0.38) * 0.82 + 0.035 + storm * 0.022 * Math.sin(time * 2.7), -0.115, 0.115);
    const heaveT = Math.min(avg + 0.012, 0.018);

    if (dt > 0) {
      sim.pitch = damp(sim.pitch, pitchT, 5.0, dt);
      sim.roll = damp(sim.roll, rollT, 4.2, dt);
      sim.heave = Math.min(damp(sim.heave, heaveT, 6.0, dt), 0.018);
    } else {
      sim.pitch = pitchT; sim.roll = rollT; sim.heave = heaveT;
    }
    // gentle bow lift & constant list
    sim.pitch += Math.sin(time * 1.1 + 0.5) * 0.006;

    root.position.set(x, sim.heave, z);
    root.rotation.set(sim.roll, yaw, sim.pitch);
    sim.x = x; sim.z = z; sim.vx = vx; sim.vz = vz; sim.speed = speed;

    // telemetry in interior-local coordinates
    sim.bowLocal.set(bx, sim.heave + 0.03, bz);
    sim.sternLocal.set(sx, sim.heave, sz);
    root.updateMatrixWorld(true);
    _v.set(-0.70, 0.35, 0).applyMatrix4(root.matrixWorld);
    sim.lanternLocal.copy(_v);

    // sails breathe & billow
    for (const s of sails) {
      const wave = Math.sin(time * 2.05 + s.phase);
      const wave2 = Math.sin(time * 3.3 + s.phase * 1.7);
      const amp = (0.14 + storm * 0.34) * s.amp;
      s.mesh.scale.x = 1 + amp * (0.65 * wave + 0.35 * wave2);
      s.mesh.rotation.y = (s.baseYaw || 0) + 0.035 * Math.sin(time * 1.4 + s.phase) + storm * 0.03 * Math.sin(time * 4.1 + s.phase);
      s.mesh.rotation.z = 0.018 * Math.sin(time * 1.9 + s.phase * 0.6 + 1.0) + storm * 0.02 * Math.sin(time * 3.7);
    }
    // flags flutter
    for (const f of flagGroups) {
      f.mesh.rotation.y = Math.sin(time * 3.2 + f.phase) * (0.22 + storm * 0.32) - 0.1;
      f.mesh.rotation.z = 0.08 + Math.sin(time * 4.4 + f.phase) * (0.12 + storm * 0.22);
      f.mesh.position.y = f.baseY + Math.sin(time * 2.2 + f.phase) * 0.008;
    }
    // lantern & cabin glow
    sternLanternSprite.material.opacity = 0.34 + 0.06 * Math.sin(time * 7.3) + 0.24 * night;
    cabinGlowSprite.material.opacity = 0.22 + 0.24 * night;
    sternLanternSprite.scale.setScalar(0.42 + night * 0.16);
    sim.initialized = true;
  }

  update({ time: 0, dt: 0, waveTime: 0, storm: 0 });

  return {
    root, bodyMesh, ropeMesh, sails, sim, orbit, MASTS,
    update,
    get position() { return { x: sim.x, y: sim.heave, z: sim.z }; },
    get telemetry() { return sim; },
    lightLocal: sim.lanternLocal,
    boatLen: 1.36,
  };
}

function rngPhase(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 997;
  return (h / 997) * Math.PI * 2;
}
