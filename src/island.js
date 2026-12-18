// Coral island diorama: voxel island, red-white lighthouse with rotating beams,
// warm-window cottage, palms, dock & dinghy, beach treasure, plus the undersea
// treasure chest, sunken anchor, amphorae and coral garden. No seabed plane.
import * as THREE from 'three';
import { CONFIG, innerRadius } from './config.js';
import { VoxelBatch, makeRng, makeGlowSprite, makeGlowTexture, clamp, lerp, smoothstep } from './voxel.js';
import { waterSurfaceY, waveHeightJS } from './water.js';

const rngGlobal = makeRng(20241218);
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

// ---------------------------------------------------------------------------
// Island heightfield
// ---------------------------------------------------------------------------
const ISLE = { cx: 0.45, cz: 0.0, rx: 0.94, rz: 0.57, cell: 0.06, level0: -0.52, step: 0.06 };

function edgeFactor(x, z) {
  const dx = (x - ISLE.cx) / ISLE.rx, dz = (z - ISLE.cz) / ISLE.rz;
  const d = Math.hypot(dx, dz);
  const ang = Math.atan2(dz, dx);
  return d + 0.075 * Math.sin(ang * 5 + 1.1) + 0.04 * Math.sin(ang * 9 + 0.4) + 0.025 * Math.sin(ang * 13 + 2.0);
}
function rawTop(x, z) {
  const e = edgeFactor(x, z);
  const knoll = 0.21 * Math.exp(-((x - 0.82) ** 2 + (z + 0.10) ** 2) / 0.048);
  const housePad = 0.085 * Math.exp(-((x - 0.10) ** 2 + (z - 0.08) ** 2) / 0.055);
  const palmMound = 0.04 * Math.exp(-((x - 1.02) ** 2 + (z + 0.22) ** 2) / 0.02);
  const base = -0.095;
  const slope = -0.21 * smoothstep(0.72, 1.03, e);
  const bumps = 0.011 * Math.sin(x * 9 + 1.0) * Math.cos(z * 8 + 0.4);
  return base + knoll + housePad * 0.55 + palmMound + slope + bumps;
}

// ---------------------------------------------------------------------------
// Shared path (stone) from dock -> cottage -> lighthouse
// ---------------------------------------------------------------------------
const PATH_SEGS = [
  [0.20, 0.40, 0.16, 0.24],
  [0.16, 0.24, 0.12, 0.20],
  [0.18, 0.20, 0.42, 0.14],
  [0.42, 0.14, 0.64, 0.04],
  [0.64, 0.04, 0.80, -0.04],
];
function distToPath(x, z) {
  let best = 99;
  for (const [ax, az, bx, bz] of PATH_SEGS) {
    const vx = bx - ax, vz = bz - az;
    const t = clamp(((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz), 0, 1);
    best = Math.min(best, Math.hypot(x - (ax + vx * t), z - (az + vz * t)));
  }
  return best;
}

// ---------------------------------------------------------------------------
// Voxel helper transforms
// ---------------------------------------------------------------------------
function addT(batch, ox, oy, oz, yaw, lx, ly, lz, sx, sy, sz, color, glow = 0, rz = 0) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  batch.add(ox + lx * c + lz * s, oy + ly, oz - lx * s + lz * c, sx, sy, sz, color, { glow, ry: yaw, rz });
}

// ---------------------------------------------------------------------------
// Island terrain mesh (voxel columns)
// ---------------------------------------------------------------------------
function buildIslandTerrain(batch) {
  const { cx, cz, rx, rz, cell, level0, step } = ISLE;
  const nx = Math.ceil((rx * 2.6) / cell), nz = Math.ceil((rz * 2.9) / cell);
  const x0 = cx - nx * cell / 2, z0 = cz - nz * cell / 2;
  const top = new Float32Array(nx * nz).fill(-99);
  const rng = makeRng(8811);

  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * cell, z = z0 + (j + 0.5) * cell;
      const e = edgeFactor(x, z);
      if (e > 1.03) continue;
      const rt = rawTop(x, z);
      if (rt < -0.30) continue;
      const k = Math.round((rt - level0) / step);
      top[j * nx + i] = level0 + k * step;
    }
  }

  const sandCols = ['#eed5a3', '#f3dcaf', '#e7ca97', '#f0d8a8', '#e0c28f'];
  const wetCols = ['#cdb086', '#c2a379', '#d4b991'];
  const grassCols = ['#79aa5d', '#8cbd6c', '#6b9d56', '#96c478', '#5f9353'];
  const rockCols = ['#bf8b79', '#cc9a85', '#b27e6e', '#d6a993', '#c28e7b'];
  const stoneCols = ['#d6d6c8', '#c4c7bb', '#e2dfd0', '#b9beb4', '#cfcec0'];
  const uwCols = ['#567b78', '#638983', '#4d716f', '#71968c', '#84a396', '#6c8f90'];

  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const t = top[j * nx + i];
      if (t < -90) continue;
      const x = x0 + (i + 0.5) * cell, z = z0 + (j + 0.5) * cell;
      const e = edgeFactor(x, z);
      let minN = -0.58;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj;
        const nt = (ii >= 0 && ii < nx && jj >= 0 && jj < nz) ? top[jj * nx + ii] : -99;
        minN = Math.min(minN, nt < -90 ? -0.58 : nt);
      }
      const kMax = Math.round((t - level0) / step);
      const kStart = clamp(Math.floor((minN - level0) / step) - 1, 0, kMax);
      const r = rng();
      const onPath = distToPath(x, z) < 0.046 && t > -0.2;
      // choose surface palette
      let surfCol;
      if (t < -0.28) surfCol = pick(rng, uwCols);
      else if (t < -0.16) surfCol = pick(rng, wetCols);
      else if (onPath) surfCol = pick(rng, stoneCols);
      else {
        const knollD = Math.hypot(x - 0.82, z + 0.10);
        const grassPatch = 0.5 + 0.5 * Math.sin(x * 7.2 + 1.4) * Math.cos(z * 9.1 - 0.6) + 0.25 * Math.sin(x * 13 + z * 11);
        if (knollD < 0.27 || t > 0.035) surfCol = pick(rng, rockCols);
        else if (grassPatch > 0.55 && e < 0.76 && z < 0.32) surfCol = pick(rng, grassCols);
        else surfCol = pick(rng, sandCols);
      }
      for (let k = kStart; k <= kMax; k++) {
        const isSurf = k === kMax;
        const y = level0 + (k + 0.5) * step;
        let col, glow = 0;
        if (isSurf) col = surfCol;
        else if (y < -0.28) col = pick(rng, uwCols);
        else if (t > 0.02 && e < 0.9) col = pick(rng, ['#a87a64', '#9c705c', '#b3876e']);
        else col = pick(rng, ['#c9a570', '#b89461', '#d0ad7a']);
        batch.add(x, y, z, cell, cell, cell, col, { glow });
      }
      // little beach decorations on surface
      if (t >= -0.16 && t < 0.02 && r > 0.965) {
        // shells / pebbles / beach grass tufts
        if (r > 0.992) batch.add(x + 0.01, t + 0.022, z - 0.01, 0.028, 0.026, 0.028, pick(rng, ['#ffd9c8', '#f6e6cf', '#e9a39a']));
        else if (r > 0.982) batch.add(x, t + 0.03, z, 0.022, 0.06, 0.022, '#7fa760');
      }
    }
  }
  return { top, nx, nz, x0, z0 };
}

function topYAt(grid, x, z) {
  const i = Math.floor((x - grid.x0) / ISLE.cell);
  const j = Math.floor((z - grid.z0) / ISLE.cell);
  if (i >= 0 && i < grid.nx && j >= 0 && j < grid.nz) {
    const t = grid.top[j * grid.nx + i];
    if (t > -90) return t;
  }
  return rawTop(x, z);
}

// ---------------------------------------------------------------------------
// Lighthouse
// ---------------------------------------------------------------------------
function buildLighthouse(batch, cx, baseY, cz) {
  const cell = 0.042;
  const rng = makeRng(3301);
  const reds = ['#c5322e', '#b62b29', '#d13a34', '#bd2f2c'];
  const creams = ['#f3ebdb', '#ece1cc', '#f8f2e6', '#e9ddc7'];
  const bandOf = (l) => (l <= 2 ? 0 : (l <= 4 ? 1 : (l <= 7 ? 0 : 1)));
  // plinth (two stone rings)
  for (let l = -2; l < 0; l++) {
    const y = baseY + (l + 0.5) * cell;
    const rOut = 0.205 + (l + 2) * 0.012;
    for (let ix = -6; ix <= 6; ix++) for (let iz = -6; iz <= 6; iz++) {
      const lx = (ix + 0.5) * cell, lz = (iz + 0.5) * cell;
      const rr = Math.hypot(lx, lz);
      if (rr <= rOut && rr > rOut - cell) {
        batch.add(cx + lx, y, cz + lz, cell, cell, cell, pick(rng, ['#8d7b70', '#7e6d64', '#9c8b7e', '#74655d']));
      }
    }
  }
  // tower (10 levels, bands red/cream/red/cream)
  const levels = 10;
  for (let l = 0; l < levels; l++) {
    const t = l / (levels - 1);
    const rOut = lerp(0.168, 0.103, t);
    const y = baseY + (l + 0.5) * cell;
    const band = bandOf(l);
    for (let ix = -5; ix <= 5; ix++) for (let iz = -5; iz <= 5; iz++) {
      const lx = (ix + 0.5) * cell, lz = (iz + 0.5) * cell;
      const rr = Math.hypot(lx, lz);
      if (rr > rOut || rr <= rOut - cell) continue;
      let col = band === 0 ? pick(rng, reds) : pick(rng, creams);
      let glow = 0;
      // doorway facing +Z / camera
      if (l <= 3 && lz > 0.03 && Math.abs(lx) < 0.052) { col = l === 3 ? '#7a4c2c' : '#4a2c1c'; }
      if (l === 3 && lz > 0.085 && Math.abs(lx) < 0.045) { col = '#ffd98c'; glow = 0.55; }
      // tiny side window on the right
      if ((l === 5 || l === 6) && lx > 0.055 && Math.abs(lz) < 0.03) { col = '#ffd27a'; glow = 0.8; }
      batch.add(cx + lx, y, cz + lz, cell, cell, cell, col, { glow });
    }
  }
  const yTop = baseY + levels * cell;
  // gallery deck
  const gCell = 0.036;
  const gy = yTop + gCell * 0.5;
  for (let ix = -5; ix <= 5; ix++) for (let iz = -5; iz <= 5; iz++) {
    const lx = (ix + 0.5) * gCell, lz = (iz + 0.5) * gCell;
    if (Math.hypot(lx, lz) <= 0.178) {
      batch.add(cx + lx, gy, cz + lz, gCell, gCell, gCell, pick(rng, ['#2f3a4a', '#3a4658', '#283240']));
    }
  }
  // gallery railing posts + top ring segments
  const railY = yTop + gCell;
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2 + 0.12;
    const px = Math.cos(a) * 0.162, pz = Math.sin(a) * 0.162;
    batch.add(cx + px, railY + 0.028, cz + pz, 0.02, 0.056, 0.02, '#2b3442');
    const a2 = a + Math.PI / 10;
    const mx = Math.cos(a2) * 0.162, mz = Math.sin(a2) * 0.162;
    batch.add(cx + mx, railY + 0.053, cz + mz, 0.088, 0.013, 0.014, '#303b4b', { ry: -a2 + Math.PI / 2 });
  }
  // lantern room: glowing panes with dark mullions
  const lCell = 0.03;
  const lBase = railY + 0.012;
  for (let l = 0; l < 3; l++) {
    const y = lBase + (l + 0.5) * 0.034;
    for (let ix = -4; ix <= 4; ix++) for (let iz = -4; iz <= 4; iz++) {
      const lx = (ix + 0.5) * lCell, lz = (iz + 0.5) * lCell;
      const rr = Math.hypot(lx, lz);
      if (rr > 0.096 || rr <= 0.064) continue;
      const ang = Math.atan2(lz, lx);
      const mull = Math.abs(Math.sin(ang * 4 + Math.PI / 8)) < 0.22;
      batch.add(cx + lx, y, cz + lz, lCell, 0.034, lCell, mull ? '#283140' : pick(rng, ['#ffe3a2', '#ffd88a', '#fff0bd']), { glow: mull ? 0 : 1.0 });
    }
  }
  const lTop = lBase + 3 * 0.034;
  // roof: 4 stepped rings + finial
  const rCell = 0.038;
  for (let l = 0; l < 4; l++) {
    const rOut = lerp(0.168, 0.048, l / 3);
    const y = lTop + (l + 0.5) * rCell;
    for (let ix = -6; ix <= 6; ix++) for (let iz = -6; iz <= 6; iz++) {
      const lx = (ix + 0.5) * rCell, lz = (iz + 0.5) * rCell;
      const rr = Math.hypot(lx, lz);
      if (rr > rOut || (l < 3 && rr <= rOut - rCell)) continue;
      batch.add(cx + lx, y, cz + lz, rCell, rCell, rCell, pick(rng, l === 3 ? ['#a52a27', '#b33330'] : ['#bd332f', '#cb3d37', '#aa2c2a']));
    }
  }
  const roofTop = lTop + 4 * rCell;
  batch.add(cx, roofTop + 0.035, cz, 0.034, 0.06, 0.034, '#f0c45c', { glow: 0.7 });
  batch.add(cx, roofTop + 0.085, cz, 0.016, 0.08, 0.016, '#3a3f4c');
  const lanternY = lBase + 1.5 * 0.034;
  return { lantern: new THREE.Vector3(cx, lanternY, cz), topY: roofTop + 0.085 };
}

// ---------------------------------------------------------------------------
// Cottage
// ---------------------------------------------------------------------------
function buildCottage(batch, cx, baseY, cz) {
  const cell = 0.034;
  const W = 10, D = 8, wallH = 6;
  const rng = makeRng(771);
  const xAt = (i) => (i - W / 2) * cell;
  const zAt = (j) => (j - D / 2) * cell;
  const cream = ['#f2e3c8', '#ecdcc0', '#f7ebd4'];
  const timber = ['#5b3a28', '#684430', '#4e3122'];
  // walls (perimeter)
  for (let k = 0; k < wallH; k++) {
    const y = baseY + (k + 0.5) * cell;
    for (let i = 0; i < W; i++) {
      for (let j = 0; j < D; j++) {
        const edge = i === 0 || i === W - 1 || j === 0 || j === D - 1;
        if (!edge) continue;
        // skip interior face cells? perimeter thickness 1 cell is fine
        const lx = xAt(i), lz = zAt(j);
        const front = j === D - 1;
        let col = pick(rng, cream), glow = 0;
        const corner = (i === 0 || i === W - 1) && (j === 0 || j === D - 1);
        if (corner) col = pick(rng, timber);
        if (k === 0) col = pick(rng, ['#74675c', '#84766a', '#665a50']);
        if (k === wallH - 1) col = pick(rng, timber);
        // door (front wall, left-of-centre): i=2,3
        if (front && (i === 2 || i === 3) && k <= 4) {
          col = k === 4 ? '#7a4c2c' : pick(rng, ['#5e3a24', '#6b432a']);
          if (k === 2 && i === 3) { col = '#f2c763'; glow = 0.6; } // knob
        }
        // front window (right side): i=6,7 k=2,3
        if (front && (i === 6 || i === 7) && (k === 2 || k === 3)) {
          col = (i === 6 && k === 2) ? '#ffe6a8' : '#ffd078'; glow = 1.0;
        }
        // side windows (right wall i=W-1, left wall i=0): j=3,4 k=2,3
        if ((i === W - 1 || i === 0) && (j === 3 || j === 4) && (k === 2 || k === 3)) {
          col = '#ffd384'; glow = 0.95;
        }
        // back window
        if (j === 0 && (i === 4 || i === 5) && (k === 2 || k === 3)) { col = '#ffd384'; glow = 0.9; }
        // timber frame accents around windows/door (top beam over openings)
        if (front && (i === 2 || i === 3) && k === 5) col = pick(rng, timber);
        if (front && (i === 5 || i === 8) && (k === 1 || k === 4)) col = pick(rng, timber);
        batch.add(cx + lx, y, cz + lz, cell, cell, cell, col, { glow });
      }
    }
  }
  // gable end triangles + roof
  const wallTop = baseY + wallH * cell;
  for (let k = 0; k < 5; k++) {
    const y = wallTop + (k + 0.5) * cell;
    const zHalf = 0.150 - k * 0.033;
    // gable walls at x ends
    for (const gx of [-W / 2 * cell + cell * 0.5, W / 2 * cell - cell * 0.5]) {
      for (let z = -0.16; z <= 0.16; z += cell) {
        if (Math.abs(z) > zHalf) continue;
        const col = (k === 1 || k === 3) && Math.abs(z) < 0.02 ? pick(rng, timber) : pick(rng, cream);
        batch.add(cx + gx, y, cz + z, cell, cell, cell, col);
      }
    }
    // roof slopes: stepped rows along Z on both sides, running along X
    const zOff = 0.166 - k * 0.036;
    for (const side of [-1, 1]) {
      const zz = side * zOff;
      const sz = 0.085 - k * 0.006;
      for (let x = -0.195; x <= 0.196; x += cell) {
        const tileCols = k === 4 ? ['#8f2f26', '#9c362c'] : (k % 2 === 0 ? ['#bf4b37', '#ca563f', '#b34331', '#d05c44'] : ['#b24332', '#bd4d39', '#a53b2c']);
        batch.add(cx + x, y, cz + zz, cell * 1.03, cell * 0.92, sz, pick(rng, tileCols), { glow: 0 });
      }
    }
  }
  // ridge cap
  const ridgeY = wallTop + 4.6 * cell;
  for (let x = -0.20; x <= 0.201; x += cell) {
    batch.add(cx + x, ridgeY + 0.012, cz, cell * 1.03, cell * 0.7, 0.07, pick(rng, ['#8c2d24', '#993429']));
  }
  // chimney
  const chX = cx + 0.095, chZ = cz - 0.055;
  for (let k = 0; k < 7; k++) {
    const y = wallTop + 0.045 + k * 0.036;
    batch.add(chX, y, chZ, 0.07, 0.036, 0.062, pick(rng, ['#8a7c72', '#7b6e65', '#97897d']));
  }
  const chTop = wallTop + 0.045 + 7 * 0.036;
  batch.add(chX, chTop + 0.012, chZ, 0.088, 0.028, 0.08, '#6c6059');
  batch.add(chX, chTop + 0.04, chZ, 0.05, 0.035, 0.045, '#4a4440');
  // porch step & flower box
  batch.add(cx + xAt(2) + cell * 0.5, baseY + 0.02, cz + zAt(D - 1) + 0.055, 0.112, 0.04, 0.06, '#9a8b7d');
  // flowers under front window
  for (let i = 5; i <= 8; i++) {
    const yy = baseY + 0.045;
    batch.add(cx + xAt(i), yy, cz + zAt(D - 1) + 0.045, 0.038, 0.038, 0.04, i % 2 ? '#b8553c' : '#8d5a3d');
    if (i % 2 === 0) batch.add(cx + xAt(i), yy + 0.03, cz + zAt(D - 1) + 0.046, 0.024, 0.024, 0.024, i === 6 ? '#ffd765' : '#ff8e7e');
  }
  return {
    windowLocal: new THREE.Vector3(cx + xAt(6.5), baseY + 0.12, cz + zAt(D - 1) + 0.06),
    chimneyTop: new THREE.Vector3(chX, chTop + 0.07, chZ),
    center: new THREE.Vector3(cx, baseY, cz),
  };
}

// ---------------------------------------------------------------------------
// Palms
// ---------------------------------------------------------------------------
function buildPalm(seed, height = 0.42, bend = 0.10) {
  const rng = makeRng(seed);
  const b = new VoxelBatch();
  const cell = 0.042;
  const segs = Math.round(height / cell);
  let px = 0, pz = 0;
  const bendDir = rng() * Math.PI * 2;
  const trunkCols = ['#8a6239', '#9b7144', '#7b5631', '#a67b4c', '#6f4d2c'];
  for (let s = 0; s < segs; s++) {
    const t = s / Math.max(1, segs - 1);
    const off = bend * t * t;
    px = Math.cos(bendDir) * off; pz = Math.sin(bendDir) * off;
    const col = s % 2 === 0 ? pick(rng, trunkCols) : '#947046';
    b.add(px, (s + 0.5) * cell, pz, cell * (1.25 - 0.35 * t), cell * 0.96, cell * (1.25 - 0.35 * t), col);
    if (s % 3 === 1) b.add(px, (s + 0.5) * cell, pz, cell * (1.55 - 0.35 * t), cell * 0.5, cell * (1.55 - 0.35 * t), '#6d4a2a');
  }
  const crownY = segs * cell;
  // crown core
  b.add(px, crownY + 0.02, pz, 0.07, 0.065, 0.07, '#7d6b34');
  for (let c = 0; c < 3; c++) {
    const a = rng() * Math.PI * 2;
    b.add(px + Math.cos(a) * 0.045, crownY - 0.045, pz + Math.sin(a) * 0.045, 0.05, 0.05, 0.05, pick(rng, ['#6b4a2a', '#7d5a32']));
  }
  // fronds
  const greens = ['#3f8f4f', '#4fa65a', '#2f7c45', '#62b568', '#3a9555', '#77c170'];
  const nF = 7;
  for (let f = 0; f < nF; f++) {
    const ang = (f / nF) * Math.PI * 2 + rng() * 0.35;
    const len = 5 + Math.floor(rng() * 2);
    const droop = 0.035 + rng() * 0.03;
    let fx = px, fz = pz, fy = crownY + 0.045;
    for (let s = 1; s <= len; s++) {
      fx += Math.cos(ang) * 0.055 * (1 - s * 0.04);
      fz += Math.sin(ang) * 0.055 * (1 - s * 0.04);
      fy += (s <= 2 ? 0.036 : 0.008) - droop * (s - 1) * 0.42;
      const size = 0.066 - s * 0.004;
      b.add(fx, fy, fz, size, 0.024, size, pick(rng, greens), { ry: ang });
      // leaflets
      if (s >= 2) {
        const px2 = Math.cos(ang + 1.57), pz2 = Math.sin(ang + 1.57);
        b.add(fx + px2 * 0.045, fy - 0.018, fz + pz2 * 0.045, 0.05, 0.02, 0.032, pick(rng, greens), { ry: ang + 0.5 });
        b.add(fx - px2 * 0.045, fy - 0.018, fz - pz2 * 0.045, 0.05, 0.02, 0.032, pick(rng, greens), { ry: ang - 0.5 });
      }
    }
  }
  return { batch: b, height: crownY + 0.12 };
}

// ---------------------------------------------------------------------------
// Dock, lantern, dinghy, island chest, crab spot
// ---------------------------------------------------------------------------
function buildDock(batch) {
  const rng = makeRng(5512);
  const dockX = 0.20, plankY = -0.142;
  // stringers
  for (const sx of [-0.105, 0.105]) {
    batch.add(dockX + sx, plankY - 0.028, 0.49, 0.036, 0.036, 0.33, '#5b3b23');
  }
  // planks
  const woodCols = ['#8f5e37', '#9c6a40', '#7c4e2d', '#a37548', '#86562f', '#96643b'];
  for (let z = 0.345; z <= 0.632; z += 0.0478) {
    const dz = z + 0.021;
    const yy = plankY + (rng() - 0.5) * 0.008;
    batch.add(dockX + (rng() - 0.5) * 0.01, yy, dz, 0.258 - rng() * 0.012, 0.026, 0.041, pick(rng, woodCols));
  }
  // posts
  const posts = [[0.088, 0.42], [0.312, 0.42], [0.088, 0.615], [0.312, 0.615]];
  for (const [px, pz] of posts) {
    for (let y = -1.05; y < -0.05; y += 0.08) {
      batch.add(px, y + 0.04, pz, 0.038, 0.08, 0.038, pick(rng, ['#5d3d24', '#6b482b', '#52351f']));
    }
    batch.add(px, -0.115, pz, 0.048, 0.03, 0.048, '#7c5533');
    // rope wrap
    batch.add(px, -0.05, pz, 0.052, 0.026, 0.052, '#c7a877');
  }
  // crate & barrel on dock
  batch.add(0.262, -0.06, 0.405, 0.072, 0.072, 0.072, '#b58a55');
  batch.add(0.262, -0.022, 0.405, 0.078, 0.012, 0.078, '#8f693c');
  batch.add(0.115, -0.07, 0.392, 0.064, 0.088, 0.064, '#7a5230');
  batch.add(0.115, -0.026, 0.392, 0.07, 0.014, 0.07, '#4e3a2a');
  batch.add(0.115, -0.112, 0.392, 0.07, 0.014, 0.07, '#4e3a2a');
  // lantern post at dock end
  const lx = 0.322, lz = 0.625;
  for (let y = -0.14; y < 0.06; y += 0.04) batch.add(lx, y + 0.02, lz, 0.028, 0.04, 0.028, '#5a3b24');
  batch.add(lx - 0.022, 0.075, lz, 0.07, 0.022, 0.022, '#5a3b24');
  const lantX = lx - 0.052, lantY = 0.045;
  batch.add(lantX, lantY + 0.035, lz, 0.046, 0.02, 0.046, '#35302c');
  batch.add(lantX, lantY + 0.012, lz, 0.036, 0.042, 0.036, '#ffe29a', { glow: 1.0 });
  batch.add(lantX, lantY - 0.018, lz, 0.044, 0.018, 0.044, '#35302c');
  batch.add(lantX, lantY - 0.03, lz, 0.02, 0.016, 0.02, '#35302c');
  return { lantern: new THREE.Vector3(lantX, lantY + 0.01, lz) };
}

function buildDinghy() {
  const b = new VoxelBatch();
  const rng = makeRng(6631);
  // boat oriented along Z (bow at +Z), origin at waterline
  const cell = 0.036;
  for (let z = -0.16; z <= 0.16; z += cell) {
    const t = z / 0.185;
    const halfW = 0.072 * Math.sqrt(Math.max(0.08, 1 - t * t)) + 0.018;
    const bowLift = Math.max(0, t) * 0.022;
    const n = Math.max(1, Math.round(halfW / cell));
    for (let ix = -n; ix <= n; ix++) {
      const x = ix * cell;
      const edge = Math.abs(ix) === n;
      // bottom plank
      b.add(x, 0.0 + bowLift, z, cell * 1.02, cell * 0.85, cell * 1.02, pick(rng, ['#7b5231', '#89603a', '#6c482b']));
      if (edge) {
        // sides with stripes
        b.add(x, 0.034 + bowLift, z, cell, cell, cell, pick(rng, ['#f0e2c8', '#eadbc0']));
        b.add(x, 0.068 + bowLift, z, cell * 1.06, cell * 0.8, cell, Math.abs(z) < 0.03 ? '#c84437' : '#8d5c35');
      }
    }
  }
  // benches
  b.add(0, 0.062, -0.045, 0.13, 0.022, 0.045, '#a97b4c');
  b.add(0, 0.062, 0.055, 0.12, 0.022, 0.04, '#9f7245');
  // oars
  b.add(0.085, 0.088, -0.005, 0.022, 0.016, 0.30, '#b88a55', { rz: 0.08 });
  b.add(0.097, 0.09, 0.14, 0.05, 0.012, 0.075, '#c99a63', { rz: 0.08 });
  b.add(-0.075, 0.088, 0.02, 0.022, 0.016, 0.28, '#b88a55');
  const mat = null;
  return b;
}

// ---------------------------------------------------------------------------
// Undersea objects
// ---------------------------------------------------------------------------
function addTreasureChest(batch, cx, cy, cz, yaw, scale = 1.0, small = false) {
  const rng = makeRng(small ? 884 : 991);
  const T = (lx, ly, lz, sx, sy, sz, color, glow = 0, rz = 0) =>
    addT(batch, cx, cy, cz, yaw, lx * scale, ly * scale, lz * scale, sx * scale, sy * scale, sz * scale, color, glow, rz);
  const wood = ['#5d3822', '#6d4329', '#4e2d1a', '#7a4c2f'];
  const brass = ['#d9a441', '#e8b854', '#c49032'];
  if (small) {
    // tiny beach chest
    T(0, 0.055, 0, 0.15, 0.11, 0.105, '#6d4329');
    T(-0.055, 0.055, 0, 0.035, 0.115, 0.112, '#e2b04e', 0.45);
    T(0.055, 0.055, 0, 0.035, 0.115, 0.112, '#e2b04e', 0.45);
    T(-0.058, 0.058, 0.056, 0.03, 0.03, 0.014, '#f6d06a', 0.5);
    // lid tilted open
    T(0, 0.145, -0.072, 0.155, 0.032, 0.09, '#7a4c2f', 0, 0.9);
    T(-0.055, 0.145, -0.072, 0.035, 0.038, 0.094, '#e2b04e', 0.4, 0.9);
    T(0.055, 0.145, -0.072, 0.035, 0.038, 0.094, '#e2b04e', 0.4, 0.9);
    // gold mound
    for (let i = 0; i < 7; i++) {
      T((rng() - 0.5) * 0.1, 0.12 + rng() * 0.035, (rng() - 0.5) * 0.055 + 0.01, 0.034, 0.03, 0.034, pick(rng, ['#ffd45c', '#ffe17a', '#f4bd45']), 0.9);
    }
    T(0.085, 0.02, 0.08, 0.034, 0.022, 0.034, '#ffd45c', 0.8);
    T(-0.09, 0.02, 0.1, 0.03, 0.02, 0.03, '#ffdf70', 0.8);
    return;
  }
  // big chest body
  for (let ix = -2; ix <= 2; ix++) for (let iz = 0; iz < 3; iz++) {
    const col = wood[(ix + iz + 8) % wood.length];
    T(ix * 0.07, 0.05, -0.075 + iz * 0.072, 0.072, 0.10, 0.074, col);
  }
  // curved lid (open, leaning back) — hinged along back top edge (z=-0.12, y=0.10)
  const lidAng = -1.05;
  for (let r = 0; r < 3; r++) {
    const a = 0.35 + r * 0.42;
    const ly = Math.cos(a) * 0.11, lz = -Math.sin(a) * 0.11;
    for (let ix = -2; ix <= 2; ix++) {
      T(ix * 0.07, 0.10 + ly, -0.095 + lz - 0.015, 0.072, 0.062, 0.085, r === 2 ? '#7c4e30' : '#603a23', 0, 0.25);
    }
  }
  // brass bands & lock
  for (const bx of [-0.115, 0.115]) {
    for (let iz = 0; iz < 3; iz++) T(bx, 0.05, -0.075 + iz * 0.072, 0.028, 0.104, 0.076, pick(rng, brass), 0.35);
    T(bx, 0.17, -0.13, 0.028, 0.036, 0.088, pick(rng, brass), 0.35, 0.7);
  }
  T(0, 0.062, 0.047, 0.06, 0.07, 0.03, '#e9bb55', 0.6);
  T(0, 0.074, 0.06, 0.022, 0.03, 0.018, '#4a3320');
  // golden hoard inside + spilling over front
  for (let i = 0; i < 26; i++) {
    const lx = (rng() - 0.5) * 0.30, lz = (rng() - 0.5) * 0.15;
    T(lx, 0.115 + rng() * 0.085, lz, 0.034 + rng() * 0.012, 0.032 + rng() * 0.012, 0.034, pick(rng, ['#ffd45c', '#ffe17a', '#f4bd45', '#ffcf4e', '#fff0a0']), 0.9 + rng() * 0.25, rng() * 0.8);
  }
  // goblet
  T(-0.09, 0.175, 0.02, 0.04, 0.05, 0.04, '#ffe07a', 1.0);
  T(-0.09, 0.135, 0.02, 0.018, 0.045, 0.018, '#f3c14b', 0.8);
  T(-0.09, 0.11, 0.02, 0.05, 0.016, 0.05, '#f3c14b', 0.8);
  // gems
  T(0.075, 0.185, 0.035, 0.044, 0.044, 0.044, '#7fe8ff', 1.0, 0.5);
  T(-0.025, 0.205, -0.01, 0.036, 0.036, 0.036, '#ff86ae', 0.9, 0.6);
  // spilled coins in front
  for (let i = 0; i < 14; i++) {
    const lx = (rng() - 0.5) * 0.42, lz = 0.075 + rng() * 0.12;
    T(lx, 0.018 + rng() * 0.02, lz, 0.032, 0.022, 0.032, pick(rng, ['#ffd45c', '#ffe17a', '#f2bc44']), 0.75, rng() * 0.7);
  }
  // tiny pearls
  T(0.14, 0.03, 0.15, 0.03, 0.03, 0.03, '#ffd9d2', 0.7);
  T(-0.16, 0.03, 0.11, 0.026, 0.026, 0.026, '#e8f4ff', 0.6);
}

function addAnchor(batch, bx, by, bz) {
  const rng = makeRng(1818);
  const iron = ['#3d4d55', '#4a5d66', '#33434b', '#566a72', '#2e3b42'];
  const rust = ['#7c563c', '#8d6547'];
  const algae = ['#3f7f66', '#4f9275'];
  const cell = 0.036;
  const tilt = 0.16;
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const add = (lx, ly, sx, sy, sz, color, glow = 0) => {
    // rotate local (lx,ly) around Z by tilt, base at (bx,by,bz)
    batch.add(bx + lx * ct - ly * st, by + lx * st + ly * ct, bz, sx, sy, sz, color, { glow, rz: tilt, ry: 0.2 });
  };
  // shank
  for (let y = 0.02; y < 0.355; y += cell) {
    add(0, y, cell, cell, cell, rng() < 0.16 ? pick(rng, rust) : pick(rng, iron));
  }
  // ring at top (voxel octagon)
  const ringR = 0.062, ringY = 0.40;
  for (let a = 0; a < 12; a++) {
    const ang = (a / 12) * Math.PI * 2;
    add(Math.cos(ang) * ringR, ringY + Math.sin(ang) * ringR, 0.032, 0.034, 0.034, 0.036, pick(rng, iron));
  }
  // stock (wooden crossbar with iron bands)
  for (let x = -0.135; x <= 0.135; x += cell) {
    const isBand = Math.abs(Math.abs(x) - 0.095) < 0.02;
    add(x, 0.305, 0.046, cell, 0.04, 0.042, isBand ? pick(rng, iron) : pick(rng, ['#7b5634', '#8a623c', '#6d4b2d']));
  }
  // crown & arms (curved flukes)
  add(0, 0.03, 0.058, 0.07, 0.05, 0.058, pick(rng, iron));
  const armPts = [
    [0.05, 0.022], [0.095, 0.03], [0.14, 0.055], [0.175, 0.09], [0.195, 0.13],
    [0.205, 0.17], [0.21, 0.20],
  ];
  for (const sgn of [-1, 1]) {
    for (let i = 0; i < armPts.length; i++) {
      const [ax, ay] = armPts[i];
      const col = i >= armPts.length - 2 ? pick(rng, ['#4a5d66', '#566a72']) : (rng() < 0.22 ? pick(rng, rust) : (rng() < 0.12 ? pick(rng, algae) : pick(rng, iron)));
      add(sgn * ax, ay, 0.052, 0.042, 0.042, 0.042, col);
      if (i === armPts.length - 1) {
        // fluke tip
        add(sgn * (ax + 0.032), ay + 0.032, 0.048, 0.055, 0.042, 0.04, pick(rng, ['#566a72', '#627881']));
        add(sgn * (ax - 0.028), ay + 0.02, 0.048, 0.042, 0.036, 0.036, pick(rng, ['#4a5d66', '#3d4d55']));
      }
    }
  }
  // algae / barnacle patches
  add(0.06, 0.17, 0.06, 0.03, 0.03, 0.03, pick(rng, algae));
  add(-0.11, 0.26, 0.06, 0.026, 0.026, 0.026, '#8ea398');
  add(0.02, 0.1, 0.058, 0.028, 0.028, 0.028, pick(rng, rust));
}

function addAmphora(batch, x, baseY, z, scale = 1.0, lean = 0, yaw = 0, broken = false) {
  const rng = makeRng(Math.floor(x * 1000 + z * 733 + 17));
  const terracotta = ['#b85f3a', '#c97145', '#a95332', '#cf7b4f', '#9d4a2d'];
  const dark = '#7d3b26';
  const cell = 0.03;
  const H = (broken ? 0.14 : 0.26) * scale;
  const profile = (t) => {
    if (t < 0.08) return 0.035;
    if (t < 0.28) return 0.035 + (t - 0.08) * 0.32;
    if (t < 0.55) return 0.098;
    if (t < 0.72) return 0.098 - (t - 0.55) * 0.36;
    if (t < 0.86) return 0.036;
    if (t < 0.93) return 0.036 + (t - 0.86) * 0.34;
    return 0.06;
  };
  const cl = Math.cos(lean), sl = Math.sin(lean);
  const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
  const add = (lx, ly, lz, sx, sy, sz, color, glow = 0) => {
    // lean around Z then yaw around Y
    const x1 = lx * cl - ly * sl, y1 = lx * sl + ly * cl;
    const x2 = x1 * cyaw + lz * syaw, z2 = -x1 * syaw + lz * cyaw;
    batch.add(x + x2, baseY + y1, z + z2, sx, sy, sz, color, { glow, ry: yaw, rz: lean });
  };
  const levels = Math.ceil(H / cell);
  for (let k = 0; k < levels; k++) {
    const t = (k + 0.5) / levels;
    const r = profile(t) * scale;
    const y = (k + 0.5) * cell;
    const n = Math.ceil(r / cell);
    for (let ix = -n; ix <= n; ix++) for (let iz = -n; iz <= n; iz++) {
      const lx = (ix + 0.5) * cell, lz = (iz + 0.5) * cell;
      const rr = Math.hypot(lx, lz);
      if (rr > r || rr <= r - cell * 1.15) continue;
      let col = pick(rng, terracotta);
      if (t > 0.38 && t < 0.46) col = dark;
      if (t < 0.08 && rng() < 0.3) col = '#8a8f84';
      if (broken && k === levels - 1 && rng() < 0.4) continue;
      add(lx, y, lz, cell, cell, cell, col);
    }
  }
  // handles (two arcs from shoulder to neck)
  if (!broken) {
    for (const sgn of [-1, 1]) {
      const pts = [[0.075, 0.155], [0.105, 0.17], [0.115, 0.195], [0.10, 0.215], [0.07, 0.225]];
      for (const [hx, hy] of pts) {
        add(sgn * hx * scale, hy * scale * (H / (0.26 * scale)) * 0.92, 0, cell * 1.1, cell * 1.1, cell * 1.3, pick(rng, terracotta));
      }
    }
    // rim & mouth
    add(0, H + 0.006, 0, 0.09 * scale, 0.016, 0.09 * scale, dark);
  } else {
    // jagged shards on top
    for (let i = 0; i < 6; i++) {
      const a = rng() * Math.PI * 2, rr = 0.04 * scale;
      add(Math.cos(a) * rr, H + 0.015, Math.sin(a) * rr, cell, cell * 1.4, cell, pick(rng, terracotta));
    }
  }
}

// --- coral garden builders --------------------------------------------------
function addBranchCoral(batch, bx, by, bz, colors, height, seed) {
  const rng = makeRng(seed);
  const cell = 0.044;
  const grow = (x, y, z, dx, dz, steps, size, depth) => {
    let cx = x, cy = y, cz = z;
    let dirX = dx, dirZ = dz;
    for (let s = 0; s < steps; s++) {
      const col = s >= steps - 1 ? colors[Math.min(colors.length - 1, 1)] : pick(rng, colors);
      batch.add(cx, cy, cz, size, size, size, col, { ry: rng() * 0.6 });
      dirX += (rng() - 0.5) * 0.35;
      dirZ += (rng() - 0.5) * 0.35;
      const len = Math.hypot(dirX, dirZ) || 1;
      dirX /= len; dirZ /= len;
      cx += dirX * cell * 0.82; cz += dirZ * cell * 0.82;
      cy += cell * (0.88 + rng() * 0.12);
      if (depth < 2 && s >= 1 && s < steps - 1 && rng() < 0.62) {
        const a = (rng() - 0.5) * 2.2;
        const ndx = dirX * Math.cos(a) - dirZ * Math.sin(a);
        const ndz = dirX * Math.sin(a) + dirZ * Math.cos(a);
        grow(cx, cy, cz, ndx, ndz, Math.max(2, steps - s - 1), size * 0.92, depth + 1);
      }
    }
  };
  // main trunk
  grow(bx, by + 0.02, bz, (rng() - 0.5) * 0.3, (rng() - 0.5) * 0.3, Math.round(height / (cell * 0.85)), 0.052, 0);
  // extra stems from base
  for (let i = 0; i < 3; i++) {
    const a = rng() * Math.PI * 2;
    grow(bx + Math.cos(a) * 0.02, by + 0.02, bz + Math.sin(a) * 0.02, Math.cos(a), Math.sin(a), Math.max(3, Math.round(height * (0.45 + rng() * 0.3) / (cell * 0.85))), 0.046, 1);
  }
  // knobbly base
  batch.add(bx, by + 0.03, bz, 0.1, 0.065, 0.1, colors[colors.length - 1]);
}

function addFanCoral(batch, bx, by, bz, colorA, colorB, size, yaw, seed) {
  const rng = makeRng(seed);
  const cell = 0.034;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const add = (lx, ly, lz, sx, sy, sz, color, glow = 0) => {
    batch.add(bx + lx * c + lz * s, by + ly, bz - lx * s + lz * c, sx, sy, sz, color, { glow, ry: yaw });
  };
  // stem
  for (let y = 0.01; y < 0.10; y += 0.036) add(0, y, 0, 0.04, 0.038, 0.036, colorB);
  // fan lattice in local XY plane
  const rows = Math.ceil(size / cell);
  for (let iy = 0; iy <= rows; iy++) {
    const ly = 0.09 + iy * cell;
    const halfW = (0.04 + 0.24 * Math.sin(Math.min(1, iy / rows) * Math.PI * 0.62)) * size / 0.30;
    for (let lx = -halfW; lx <= halfW; lx += cell) {
      const rr = Math.hypot(lx / (halfW + 0.001), (iy - rows * 0.35) / (rows * 0.9 + 0.001));
      // lattice: branch-like gaps
      const branch = Math.abs(Math.sin(lx * 34 + iy * 0.6)) > 0.42 || rng() < 0.18;
      const rim = halfW - Math.abs(lx) < cell * 1.2 || iy === rows;
      if (!branch && !rim) continue;
      if (Math.hypot(lx, ly - 0.09) < 0.05) continue;
      const col = rng() < 0.35 ? colorA : colorB;
      add(lx, ly, 0, cell, cell, 0.03, col, 0.06);
    }
  }
}

function addTubeCoral(batch, bx, by, bz, colors, seed, count = 6, maxH = 0.2) {
  const rng = makeRng(seed);
  for (let i = 0; i < count; i++) {
    const a = rng() * Math.PI * 2, rad = rng() * 0.085;
    const tx = bx + Math.cos(a) * rad, tz = bz + Math.sin(a) * rad;
    const h = maxH * (0.45 + rng() * 0.55);
    const cell = 0.034;
    for (let y = 0; y < h; y += cell) {
      const t = y / h;
      const col = t > 0.82 ? '#ffe08a' : pick(rng, colors);
      const w = 0.04 + t * 0.012;
      batch.add(tx + Math.sin(y * 18 + i) * 0.008, by + y + cell * 0.5, tz + Math.cos(y * 15 + i) * 0.006, w, cell * 1.02, w, col, { glow: t > 0.82 ? 0.5 : 0.08 });
    }
    batch.add(tx, by + h + 0.01, tz, 0.032, 0.03, 0.032, '#fff1b0', { glow: 0.8 });
  }
}

function addKelp(batch, bx, by, bz, seed, height = 0.5) {
  const rng = makeRng(seed);
  const cols = ['#2c8a6e', '#3aa07d', '#24775f', '#4ab68d', '#2f9478'];
  for (let stalk = 0; stalk < 3; stalk++) {
    const ox = (rng() - 0.5) * 0.10, oz = (rng() - 0.5) * 0.08;
    const h = height * (0.65 + rng() * 0.4);
    const phase = rng() * 6;
    for (let y = 0.02; y < h; y += 0.05) {
      const t = y / h;
      const sx = Math.sin(y * 11 + phase) * 0.05 * t + (rng() - 0.5) * 0.015;
      const sz = Math.cos(y * 8 + phase * 1.3) * 0.035 * t;
      batch.add(bx + ox + sx, by + y, bz + oz + sz, 0.05 - t * 0.018, 0.054, 0.032, pick(rng, cols));
      if (rng() < 0.55) batch.add(bx + ox + sx + 0.035 * (rng() < 0.5 ? 1 : -1), by + y + 0.01, bz + oz + sz, 0.045, 0.03, 0.026, pick(rng, cols));
    }
  }
}

function addBrainCoral(batch, bx, by, bz, radius = 0.10, seed = 1) {
  const rng = makeRng(seed);
  const cell = 0.036;
  const n = Math.ceil(radius / cell);
  for (let ix = -n; ix <= n; ix++) for (let iy = 0; iy <= n; iy++) for (let iz = -n; iz <= n; iz++) {
    const x = (ix + 0.5) * cell, y = (iy + 0.5) * cell, z = (iz + 0.5) * cell;
    const d = Math.sqrt(x * x + y * y * 1.5 + z * z);
    if (d > radius || d < radius - cell * 1.25) continue;
    const ridge = Math.sin(x * 55 + Math.sin(z * 40) * 1.5) * 0.5 + 0.5;
    const col = ridge > 0.55 ? '#d9cc58' : (ridge > 0.3 ? '#a9b84b' : '#8aa044');
    batch.add(bx + x, by + y, bz + z, cell, cell, cell, rng() < 0.2 ? '#e6d96d' : col, { glow: 0.03 });
  }
}

function addStarfish(batch, x, y, z, size = 0.08, color = '#ff7f50', yaw = 0) {
  const b = new VoxelBatch();
  const s = size;
  const cells = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [-1, -1], [-1, 1], [1, -1]];
  // simple 5-arm star via polar mapping
  const arms = 5;
  for (let k = 0; k < arms; k++) {
    const a = (k / arms) * Math.PI * 2 + 0.3;
    for (let r = 0; r < 3; r++) {
      const rr = r * s * 0.38;
      const px = Math.cos(a) * rr, pz = Math.sin(a) * rr;
      batch.add(x + px, y + 0.012, z + pz, 0.032, 0.026, 0.032, r === 2 ? '#ffd0a0' : color, { ry: yaw });
    }
  }
  batch.add(x, y + 0.016, z, 0.048, 0.03, 0.048, color, { ry: yaw });
}

// ---------------------------------------------------------------------------
// createIsland
// ---------------------------------------------------------------------------
export function createIsland(interiorRoot, voxelMat, opts = {}) {
  const group = new THREE.Group();
  group.name = 'island';
  interiorRoot.add(group);

  const sb = new VoxelBatch();
  const grid = buildIslandTerrain(sb);

  // --- lighthouse ---
  const lhX = 0.82, lhZ = -0.10;
  const lhBaseY = topYAt(grid, lhX, lhZ);
  const lh = buildLighthouse(sb, lhX, lhBaseY, lhZ);

  // --- cottage ---
  const coX = 0.09, coZ = 0.08;
  const coBaseY = topYAt(grid, coX, coZ);
  const cottage = buildCottage(sb, coX, coBaseY, coZ);

  // --- lighthouse & cottage lights/sprites in group ---
  const lanternSprite = makeGlowSprite(0xffc46a, 0.75, 0.55, 850);
  lanternSprite.position.copy(lh.lantern);
  group.add(lanternSprite);
  const lanternCore = makeGlowSprite(0xfff1c8, 0.32, 0.8, 851);
  lanternCore.position.copy(lh.lantern);
  group.add(lanternCore);

  // rotating beams
  const beamGroup = new THREE.Group();
  beamGroup.position.copy(lh.lantern);
  group.add(beamGroup);
  const beamUniforms = {
    uColor: { value: new THREE.Color('#ffd892') },
    uIntensity: { value: 0.6 },
    uTime: { value: 0 },
  };
  const beamMat = new THREE.ShaderMaterial({
    uniforms: beamUniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      varying float vAlong;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      void main() {
        vAlong = clamp(position.x / 0.82, 0.0, 1.0);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */`
      precision highp float;
      uniform vec3 uColor;
      uniform float uIntensity;
      uniform float uTime;
      varying float vAlong;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      void main() {
        vec3 N = normalize(vNormalW);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndv = abs(dot(N, V));
        float edge = smoothstep(0.0, 0.62, ndv);
        float fade = pow(1.0 - vAlong, 1.55) * smoothstep(0.0, 0.06, vAlong);
        float dust = 0.82 + 0.18 * sin(vAlong * 22.0 - uTime * 1.6);
        float a = fade * edge * dust * uIntensity;
        gl_FragColor = vec4(uColor * a, a);
        #include <colorspace_fragment>
      }
    `,
  });
  // cone geometry with apex at origin, extending along +X
  function makeBeamGeo(radius, length, segs = 22) {
    const g = new THREE.ConeGeometry(radius, length, segs, 6, true);
    g.translate(0, -length / 2, 0); // apex at origin? ConeGeometry apex at +h/2, base at -h/2 -> after translate apex at 0, base at -h
    g.rotateZ(Math.PI / 2); // +? apex at origin, base at +X? check: original base at y=-h; rotateZ(pi/2): (x,y)->(-y,x) -> base y=-h maps x=+h
    return g;
  }
  const beamGeo = makeBeamGeo(0.175, 0.82, 22);
  // ConeGeometry after translate(0,-h/2): apex +h/2-h/2=0, base -h/2-h/2=-h. rotateZ(+90deg): base (y=-h) -> x=+h. Good.
  const beamA = new THREE.Mesh(beamGeo, beamMat);
  const beamB = new THREE.Mesh(beamGeo, beamMat);
  beamB.rotation.y = Math.PI;
  beamA.renderOrder = 40; beamB.renderOrder = 40;
  beamA.frustumCulled = false; beamB.frustumCulled = false;
  beamGroup.add(beamA, beamB);
  // wider soft halo cone
  const softMat = beamMat.clone();
  softMat.uniforms = { uColor: { value: new THREE.Color('#ffcf86') }, uIntensity: { value: 0.22 }, uTime: { value: 0 } };
  const softA = new THREE.Mesh(makeBeamGeo(0.31, 0.70, 18), softMat);
  const softB = new THREE.Mesh(makeBeamGeo(0.31, 0.70, 18), softMat);
  softB.rotation.y = Math.PI;
  softA.renderOrder = 39; softB.renderOrder = 39;
  softA.frustumCulled = false; softB.frustumCulled = false;
  beamGroup.add(softA, softB);

  // cottage window glow
  const windowGlow = makeGlowSprite(0xffb35c, 0.55, 0.42, 845);
  windowGlow.position.copy(cottage.windowLocal);
  windowGlow.position.z += 0.06;
  group.add(windowGlow);
  const chimneySmoke = [];
  for (let i = 0; i < 4; i++) {
    const sm = makeGlowSprite(0xffe7cf, 0.22 + i * 0.06, 0.10, 846);
    sm.material.blending = THREE.NormalBlending;
    sm.position.copy(cottage.chimneyTop);
    group.add(sm);
    chimneySmoke.push(sm);
  }

  // --- palms (built separately so they can sway) ---
  const palmDefs = [
    { x: -0.02, z: -0.27, seed: 401, h: 0.44, bend: 0.13 },
    { x: 1.04, z: -0.23, seed: 402, h: 0.38, bend: 0.10 },
    { x: 0.90, z: 0.27, seed: 403, h: 0.27, bend: 0.07 },
  ];
  const palms = [];
  for (const pd of palmDefs) {
    const baseY = topYAt(grid, pd.x, pd.z) - 0.01;
    const pb = buildPalm(pd.seed, pd.h, pd.bend);
    const mesh = pb.batch.build(voxelMat, 'palm');
    mesh.position.set(pd.x, baseY, pd.z);
    group.add(mesh);
    palms.push({ mesh, phase: pd.seed * 0.37, amp: 0.035 + (pd.h > 0.35 ? 0.015 : 0) });
  }

  // --- dock ---
  const dock = buildDock(sb);
  const dockGlow = makeGlowSprite(0xffbe6a, 0.55, 0.5, 848);
  dockGlow.position.copy(dock.lantern);
  group.add(dockGlow);

  // --- beach treasure + starfish & shells ---
  const beachChestX = 0.43, beachChestZ = 0.315;
  addTreasureChest(sb, beachChestX, topYAt(grid, beachChestX, beachChestZ), beachChestZ, 0.45, 1.0, true);
  const beachGlow = makeGlowSprite(0xffd27a, 0.26, 0.45, 847);
  beachGlow.position.set(beachChestX, topYAt(grid, beachChestX, beachChestZ) + 0.13, beachChestZ + 0.02);
  group.add(beachGlow);
  addStarfish(sb, 0.66, topYAt(grid, 0.66, 0.36) + 0.005, 0.36, 0.075, '#ff8a5c', 0.4);
  addStarfish(sb, 0.02, topYAt(grid, 0.02, 0.36) + 0.005, 0.36, 0.06, '#ff9d6e', 1.2);

  // shore rocks
  const rockRng = makeRng(9090);
  const shoreRocks = [[-0.28, 0.36], [1.26, 0.28], [0.72, -0.42], [-0.12, -0.44], [1.22, -0.08], [0.30, 0.50]];
  for (const [rx, rz] of shoreRocks) {
    const ry = Math.max(-0.34, topYAt(grid, rx, rz));
    for (let i = 0; i < 5; i++) {
      const ox = (rockRng() - 0.5) * 0.11, oz = (rockRng() - 0.5) * 0.10;
      const s = 0.05 + rockRng() * 0.045;
      sb.add(rx + ox, ry + s * 0.35, rz + oz, s, s * 0.8, s * 0.9, pick(rockRng, ['#9d9388', '#afa498', '#857c72', '#b7aa9a']), { ry: rockRng() * 1.5 });
    }
  }

  // -------------------------------------------------------------------------
  // Undersea world (resting on coral-rock outcrops above the lower glass curve; no seabed)
  // -------------------------------------------------------------------------
  const bottomAt = (z) => -Math.sqrt(Math.max(0.02, 1.5 * 1.5 - z * z)) + 0.015;
  const procRng = makeRng(6120);
  const plinthCols = ['#3b5a61', '#466970', '#50747a', '#345158', '#5b7d7f', '#6b8a84'];
  const coralBits = ['#c77c8a', '#d9938a', '#9b86c8', '#7fb0a4'];
  // small stepped rock outcrop lifting a sunken prop above the glass bottom
  // Keep every rock voxel strictly inside the curved glass cavity.
  function rockFits(cx, cy, cz, half) {
    const xa = cx - half, xb = cx + half;
    const lim = Math.min(innerRadius(xa), innerRadius(xb)) - 0.062;
    const rr = Math.hypot(Math.abs(cy) + half * 0.74, Math.abs(cz) + half * 0.74);
    return rr <= lim;
  }
  function addPlinth(px, pz, topY, rad = 0.11, tall = 1.0) {
    const gy = Math.max(bottomAt(pz) - 0.01, -1.46);
    const cell = 0.062;
    for (let y = gy; y < topY - 0.005; y += cell * 0.86) {
      const t = clamp((y - gy) / Math.max(0.02, topY - gy), 0, 1);
      const r = rad * (0.72 + 0.42 * t) * tall;
      for (let dx = -r; dx <= r; dx += cell) {
        for (let dz = -r; dz <= r; dz += cell) {
          const ox = dx + (procRng() - 0.5) * 0.02, oz = dz + (procRng() - 0.5) * 0.02;
          if (Math.hypot(ox, oz) > r) continue;
          if (procRng() < 0.10) continue;
          if (!rockFits(px + ox, y, pz + oz, cell * 0.5)) continue;
          const col = procRng() < 0.14 ? pick(procRng, coralBits) : pick(procRng, plinthCols);
          sb.add(px + ox, y, pz + oz, cell, cell, cell, col, { glow: 0.02 });
        }
      }
    }
    // flat top rock cap
    for (let dx = -rad * 0.8; dx <= rad * 0.8; dx += 0.075) {
      for (let dz = -rad * 0.8; dz <= rad * 0.8; dz += 0.075) {
        if (Math.hypot(dx, dz) > rad * 0.8) continue;
        if (!rockFits(px + dx, topY - 0.018, pz + dz, 0.037)) continue;
        sb.add(px + dx, topY - 0.018, pz + dz, 0.074, 0.045, 0.074, pick(procRng, plinthCols));
      }
    }
  }

  // sunken treasure chest on a glowing outcrop
  const chest = { x: -2.08, z: 0.34 };
  const chestBaseY = bottomAt(chest.z) + 0.17;
  addPlinth(chest.x + 0.02, chest.z, chestBaseY + 0.005, 0.17, 1.05);
  addTreasureChest(sb, chest.x, chestBaseY, chest.z, 0.34, 1.0, false);
  const chestGlowPos = new THREE.Vector3(chest.x + 0.04, chestBaseY + 0.20, chest.z + 0.10);
  const treasureGlow = makeGlowSprite(0xffbd48, 0.78, 0.66, 840);
  treasureGlow.position.copy(chestGlowPos);
  group.add(treasureGlow);
  const treasureSpark = makeGlowSprite(0xfff0b8, 0.32, 0.72, 841);
  treasureSpark.position.copy(chestGlowPos).add(new THREE.Vector3(0.02, 0.04, 0.04));
  group.add(treasureSpark);

  // anchor
  const anc = { x: 1.66, z: 0.39 };
  const ancBaseY = bottomAt(anc.z) + 0.16;
  addPlinth(anc.x, anc.z, ancBaseY + 0.005, 0.16, 1.0);
  addAnchor(sb, anc.x, ancBaseY, anc.z);
  // amphorae cluster
  const amph1 = { x: 2.06, z: 0.51, lift: 0.17 };
  addPlinth(amph1.x, amph1.z, bottomAt(amph1.z) + amph1.lift + 0.005, 0.14, 1.0);
  addAmphora(sb, amph1.x, bottomAt(amph1.z) + amph1.lift, amph1.z, 1.0, 0.04, 0.3, false);
  const amph2 = { x: 2.30, z: 0.30, lift: 0.20 };
  addPlinth(amph2.x, amph2.z, bottomAt(amph2.z) + amph2.lift - 0.03, 0.13, 1.0);
  addAmphora(sb, amph2.x, bottomAt(amph2.z) + amph2.lift, amph2.z, 0.92, 1.22, 0.8, false);
  const amph3 = { x: 1.90, z: 0.63, lift: 0.12 };
  addPlinth(amph3.x, amph3.z, bottomAt(amph3.z) + amph3.lift + 0.005, 0.10, 0.9);
  addAmphora(sb, amph3.x, bottomAt(amph3.z) + amph3.lift, amph3.z, 0.8, -0.12, 2.1, true);
  const amph4 = { x: -2.86, z: 0.20, lift: 0.14 };
  addPlinth(amph4.x, amph4.z, bottomAt(amph4.z) + amph4.lift + 0.005, 0.12, 1.0);
  addAmphora(sb, amph4.x, bottomAt(amph4.z) + amph4.lift, amph4.z, 0.85, 1.05, -0.5, false);

  // coral garden (lifted on small rock bases)
  const lift = (z, extra = 0.08) => bottomAt(z) + extra;
  const liftAt = (x, y, z, rad, extra = 0.07) => { addPlinth(x, z, lift(z, extra) + 0.004, rad, 0.95); return lift(z, extra); };
  {
    let bx, bz, by;
    bx = -2.95; bz = 0.42; by = liftAt(bx, 0, bz, 0.14, 0.12);
    addBranchCoral(sb, bx, by, bz, ['#ff6f8f', '#ff94ad', '#ffb0c2', '#e64f7a'], 0.42, 501);
    bx = -1.22; bz = 0.50; by = liftAt(bx, 0, bz, 0.10, 0.10);
    addBranchCoral(sb, bx, by, bz, ['#ff8a5c', '#ffae7a', '#ffd0a0', '#e5664a'], 0.30, 502);
    bx = 0.15; bz = -0.42; by = liftAt(bx, 0, bz, 0.11, 0.08);
    addBranchCoral(sb, bx, by, bz, ['#9a7fe6', '#b79df2', '#8065d4'], 0.32, 503);
    bx = 1.16; bz = -0.40; by = liftAt(bx, 0, bz, 0.10, 0.08);
    addBranchCoral(sb, bx, by, bz, ['#ff8f6a', '#ffb590', '#e66e52'], 0.28, 504);
    bx = -2.40; bz = 0.59; by = lift(bz, 0.10);
    addFanCoral(sb, bx, by, bz, '#9b6be0', '#c19bf5', 0.34, 0.28, 511);
    bx = 0.30; bz = 0.53; by = liftAt(bx, 0, bz, 0.08, 0.07);
    addFanCoral(sb, bx, by, bz, '#e85b86', '#ff9ab5', 0.26, 0.18, 512);
    bx = 1.36; bz = -0.18; by = lift(bz, 0.08);
    addFanCoral(sb, bx, by, bz, '#6e8fe8', '#9fb9ff', 0.26, 0.8, 513);
    bx = 1.30; bz = 0.58; by = lift(bz, 0.09);
    addPlinth(bx, bz, by + 0.004, 0.10, 0.9);
    addTubeCoral(sb, bx, by, bz, ['#ff9d3c', '#ffb455', '#f08a2e'], 521, 7, 0.22);
    bx = -2.74; bz = 0.58; by = lift(bz, 0.12);
    addPlinth(bx, bz, by + 0.004, 0.09, 0.9);
    addTubeCoral(sb, bx, by, bz, ['#ff8a54', '#ffab6a', '#e9773c'], 522, 5, 0.17);
    bx = 0.55; bz = -0.52; by = lift(bz, 0.08);
    addPlinth(bx, bz, by + 0.004, 0.10, 0.9);
    addTubeCoral(sb, bx, by, bz, ['#5ad0c2', '#7de0d0', '#40b8aa'], 523, 6, 0.2);
    bx = -1.52; bz = 0.60; by = liftAt(bx, 0, bz, 0.09, 0.08);
    addKelp(sb, bx, by, bz, 531, 0.44);
    bx = 1.02; bz = -0.52; by = liftAt(bx, 0, bz, 0.09, 0.08);
    addKelp(sb, bx, by, bz, 532, 0.42);
    bx = -0.60; bz = -0.54; by = liftAt(bx, 0, bz, 0.08, 0.08);
    addKelp(sb, bx, by, bz, 533, 0.36);
    bx = 2.22; bz = 0.60; by = liftAt(bx, 0, bz, 0.09, 0.07);
    addBrainCoral(sb, bx, by, bz, 0.105, 541);
    bx = -1.98; bz = -0.44; by = lift(bz, 0.08);
    addPlinth(bx, bz, by + 0.004, 0.10, 0.9);
    addBrainCoral(sb, bx, by, bz, 0.09, 542);
    addStarfish(sb, -1.76, bottomAt(0.56) + 0.045, 0.57, 0.085, '#ff8a5c', 0.6);
    addStarfish(sb, 1.80, bottomAt(0.56) + 0.045, 0.57, 0.07, '#ffb46a', 1.1);
  }

  // build static instanced mesh
  const staticMesh = sb.build(voxelMat, 'island-static');
  group.add(staticMesh);

  // --- dinghy (animated) ---
  const dinghyBatch = buildDinghy();
  const dinghyMesh = dinghyBatch.build(voxelMat, 'dinghy');
  const dinghy = new THREE.Group();
  dinghy.name = 'dinghy';
  dinghy.position.set(-0.02, CONFIG.waterY + 0.015, 0.47);
  dinghy.rotation.y = 0.06;
  dinghy.add(dinghyMesh);
  group.add(dinghy);
  const dinghyPos = { x: -0.02, z: 0.47 };

  // --- light sources (local interior coordinates) ---
  const lightSources = [
    { local: lh.lantern.clone(), color: new THREE.Color('#ffc56e'), day: 0.75, night: 1.75, radius: 1.15, kind: 'lighthouse' },
    { local: new THREE.Vector3(cottage.windowLocal.x, cottage.windowLocal.y, cottage.windowLocal.z + 0.05), color: new THREE.Color('#ffb45c'), day: 0.55, night: 1.35, radius: 1.4, kind: 'window' },
    { local: chestGlowPos.clone(), color: new THREE.Color('#ffbe4a'), day: 1.15, night: 1.65, radius: 1.15, kind: 'treasure' },
    { local: dock.lantern.clone(), color: new THREE.Color('#ffb35e'), day: 0.35, night: 1.15, radius: 1.6, kind: 'dock' },
    { local: new THREE.Vector3(beachChestX, topYAt(grid, beachChestX, beachChestZ) + 0.16, beachChestZ), color: new THREE.Color('#ffd27a'), day: 0.25, night: 0.7, radius: 2.0, kind: 'beach' },
  ];

  // --- per-frame update ---
  const smokeBase = cottage.chimneyTop;
  let smokeT = 0;
  function update({ time, waveTime, storm, night, flash, look, dinghyExtra }) {
    // lighthouse beam
    beamGroup.rotation.y = time * 0.82 + 0.4;
    const beamInt = 0.22 + night * 1.35 + storm * 0.25;
    beamUniforms.uIntensity.value = beamInt;
    beamUniforms.uTime.value = time;
    softMat.uniforms.uIntensity.value = beamInt * 0.34;
    softMat.uniforms.uTime.value = time;
    lanternSprite.material.opacity = 0.32 + night * 0.46;
    lanternCore.material.opacity = 0.5 + night * 0.35;
    const ls = 0.62 + night * 0.35;
    lanternSprite.scale.setScalar(ls);
    windowGlow.material.opacity = 0.28 + night * 0.5;
    windowGlow.scale.setScalar(0.46 + night * 0.22);
    dockGlow.material.opacity = 0.28 + night * 0.5;
    treasureGlow.material.opacity = 0.45 + night * 0.28 + 0.08 * Math.sin(time * 2.1);
    treasureGlow.scale.setScalar(0.62 + 0.1 * Math.sin(time * 1.3) + night * 0.08);
    treasureSpark.material.opacity = 0.45 + 0.25 * Math.sin(time * 3.1 + 1.0) + night * 0.2;
    beachGlow.material.opacity = 0.28 + night * 0.4;

    // palms sway
    for (const p of palms) {
      p.mesh.rotation.z = Math.sin(time * 1.15 + p.phase) * p.amp + storm * Math.sin(time * 3.3 + p.phase * 2) * 0.06;
      p.mesh.rotation.x = Math.sin(time * 0.9 + p.phase * 1.7) * p.amp * 0.7 + storm * 0.035 * Math.sin(time * 2.9 + p.phase);
    }
    // chimney smoke puffs
    for (let i = 0; i < chimneySmoke.length; i++) {
      const s = chimneySmoke[i];
      const phase = ((time * 0.26 + i * 0.25) % 1);
      const drift = (1 - night) * 0.25;
      s.position.set(
        smokeBase.x + drift * phase + Math.sin(phase * 7 + i) * 0.035,
        smokeBase.y + phase * 0.34,
        smokeBase.z + Math.cos(phase * 6 + i) * 0.03,
      );
      s.material.opacity = Math.sin(phase * Math.PI) * (0.12 + storm * 0.08);
      s.scale.setScalar(0.16 + phase * 0.26);
    }

    // dinghy bobbing
    if (dinghy) {
      const wx = dinghyPos.x, wz = dinghyPos.z;
      const h0 = waterSurfaceY(wx, wz, waveTime, storm);
      const hf = waterSurfaceY(wx, wz + 0.12, waveTime, storm);
      const hb = waterSurfaceY(wx, wz - 0.12, waveTime, storm);
      const hl = waterSurfaceY(wx - 0.08, wz, waveTime, storm);
      const hr = waterSurfaceY(wx + 0.08, wz, waveTime, storm);
      dinghy.position.y = (h0 + hf + hb) / 3 + 0.012;
      dinghy.rotation.x = Math.atan2(hf - hb, 0.24) * 0.85 + 0.02;
      dinghy.rotation.z = -Math.atan2(hr - hl, 0.16) * 0.85;
      dinghy.rotation.y = 0.06 + Math.sin(time * 0.6) * 0.035;
    }
  }

  return {
    group, staticMesh, palms, dinghy, beamGroup, beamUniforms, lh, cottage, chestGlowPos, chest, dock, topYAt: (x, z) => topYAt(grid, x, z),
    lightSources, chimneyTop: cottage.chimneyTop, update, rockRng,
  };
}
