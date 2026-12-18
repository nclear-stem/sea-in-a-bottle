// Living details & weather effects inside the bottle:
// 6 circling gulls, breaching whale, fish schools, bobbing buoys, crabs, GPU bubbles,
// ship wake & bow spray, storm bursts, rain, lightning bolts and night fireflies.
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { VoxelBatch, makeRng, makeGlowSprite, getGlowTexture, clamp, lerp, smoothstep, damp } from './voxel.js';
import { waterSurfaceY, waveHeightJS } from './water.js';

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
const rand = makeRng(0xB0771E);
const rr = (a, b) => a + (b - a) * rand();

// dynamic colored instanced mesh helper (uses the shared voxel shader)
function makeDynMesh(count, mat, glow = 0.05) {
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const glowArr = new Float32Array(count).fill(glow);
  geo.setAttribute('aGlow', new THREE.InstancedBufferAttribute(glowArr, 1));
  const col = new THREE.Color(1, 1, 1);
  for (let i = 0; i < count; i++) mesh.setColorAt(i, col);
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  return mesh;
}

// ===========================================================================
// GULLS
// ===========================================================================
function createGulls(interiorRoot, voxelMat) {
  const PATHS = [
    { cx: 0.30, cz: 0.00, rx: 1.34, rz: 0.62, y: 0.42, dir: 1, speed: 0.56, base: 0.0 },
    { cx: 0.20, cz: 0.05, rx: 1.70, rz: 0.76, y: 0.60, dir: -1, speed: 0.42, base: 1.7 },
    { cx: 0.50, cz: -0.05, rx: 1.06, rz: 0.48, y: 0.34, dir: 1, speed: 0.72, base: 3.1 },
    { cx: 0.45, cz: 0.00, rx: 1.86, rz: 0.82, y: 0.74, dir: 1, speed: 0.35, base: 4.4 },
    { cx: 0.25, cz: 0.00, rx: 1.52, rz: 0.68, y: 0.50, dir: -1, speed: 0.50, base: 2.4 },
    { cx: 0.55, cz: 0.05, rx: 1.18, rz: 0.54, y: 0.66, dir: -1, speed: 0.62, base: 5.3 },
  ];
  // 11 parts per gull: body, upper body, head, beak, eyeL/R, tail, wingL inner/outer, wingR inner/outer
  const PARTS = 11;
  const mesh = makeDynMesh(PATHS.length * PARTS, voxelMat, 0.06);
  mesh.name = 'gulls';
  interiorRoot.add(mesh);

  const WHITE = '#f4f1e8', GREY = '#d5dce2', SLATE = '#4b5868', BEAK = '#ffb347', EYE = '#23262b', WARM = '#efe6d4';
  const gullDefs = [];
  for (let g = 0; g < PATHS.length; g++) {
    const root = new THREE.Object3D();
    root.rotation.order = 'YXZ';
    const leaves = [];
    const addLeaf = (parent, color, px, py, pz, sx, sy, sz, rx = 0, ry = 0, rz = 0) => {
      const o = new THREE.Object3D();
      o.position.set(px, py, pz);
      o.rotation.set(rx, ry, rz);
      o.scale.set(sx, sy, sz);
      parent.add(o);
      leaves.push({ obj: o, color });
      return o;
    };
    // body
    addLeaf(root, WARM, 0, 0, 0, 0.155, 0.055, 0.068);
    addLeaf(root, WHITE, 0.03, 0.02, 0, 0.09, 0.045, 0.062);
    // head + beak + eyes
    addLeaf(root, WHITE, 0.095, 0.022, 0, 0.058, 0.052, 0.052);
    addLeaf(root, BEAK, 0.138, 0.014, 0, 0.05, 0.02, 0.026);
    addLeaf(root, EYE, 0.112, 0.034, 0.028, 0.014, 0.014, 0.012);
    addLeaf(root, EYE, 0.112, 0.034, -0.028, 0.014, 0.014, 0.012);
    // tail
    addLeaf(root, GREY, -0.105, 0.006, 0, 0.08, 0.018, 0.06);
    // wings
    const wingL = new THREE.Object3D(); wingL.position.set(0.005, 0.018, 0.028); root.add(wingL);
    const wl1 = addLeaf(wingL, GREY, 0, 0, 0.058, 0.115, 0.02, 0.11);
    const outerL = new THREE.Object3D(); outerL.position.set(0, 0, 0.11); wingL.add(outerL);
    const wl2 = addLeaf(outerL, SLATE, -0.012, 0, 0.055, 0.085, 0.016, 0.115);
    const wingR = new THREE.Object3D(); wingR.position.set(0.005, 0.018, -0.028); root.add(wingR);
    const wr1 = addLeaf(wingR, GREY, 0, 0, -0.058, 0.115, 0.02, 0.11);
    const outerR = new THREE.Object3D(); outerR.position.set(0, 0, -0.11); wingR.add(outerR);
    const wr2 = addLeaf(outerR, SLATE, -0.012, 0, -0.055, 0.085, 0.016, 0.115);
    // assign colors to instances
    leaves.forEach((lf, li) => {
      mesh.setColorAt(g * PARTS + li, new THREE.Color(lf.color));
      mesh.setMatrixAt(g * PARTS + li, new THREE.Matrix4());
    });
    gullDefs.push({ path: PATHS[g], root, leaves, wingL, outerL, wingR, outerR, flapSpeed: 7.4 + g * 0.55, size: 0.92 + (g % 3) * 0.07, yaw: 0, first: true });
  }
  mesh.instanceColor.needsUpdate = true;

  const _q = new THREE.Quaternion();
  function update({ time, storm }) {
    for (let g = 0; g < gullDefs.length; g++) {
      const gd = gullDefs[g], p = gd.path;
      const spd = p.speed * (1 + storm * 0.45);
      const a = p.base + p.dir * spd * time;
      let x = p.cx + p.rx * Math.cos(a);
      let z = p.cz + p.rz * Math.sin(a);
      let y = p.y + 0.045 * Math.sin(a * 2 + p.base) + 0.02 * Math.sin(time * 0.9 + p.base * 2) + storm * 0.045;
      // keep inside glass
      const rad = Math.hypot(y, z);
      if (rad > 1.3) y *= 1.3 / rad;
      // tangent
      const vx = -p.rx * Math.sin(a) * p.dir * spd;
      const vz = p.rz * Math.cos(a) * p.dir * spd;
      const targetYaw = Math.atan2(-vz, vx);
      if (gd.first) { gd.yaw = targetYaw; gd.first = false; }
      let dy = targetYaw - gd.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      gd.yaw += dy * 0.2;
      const root = gd.root;
      root.position.set(x, y, z);
      root.rotation.set(-0.26 * p.dir + 0.05 * Math.sin(time * 1.7 + g), gd.yaw, 0.04 * Math.sin(time * 1.1 + g));
      root.scale.setScalar(gd.size);
      const flap = Math.sin(time * gd.flapSpeed + g * 1.3) * (0.62 - storm * 0.22) + 0.08;
      gd.wingL.rotation.x = flap + 0.06;
      gd.wingR.rotation.x = -flap - 0.06;
      gd.outerL.rotation.x = flap * 0.45 - 0.08;
      gd.outerR.rotation.x = -flap * 0.45 + 0.08;
      root.updateMatrixWorld(true);
      for (let li = 0; li < gd.leaves.length; li++) {
        mesh.setMatrixAt(g * PARTS + li, gd.leaves[li].obj.matrixWorld);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  return { mesh, update };
}

// ===========================================================================
// WHALE
// ===========================================================================
const WHALE_CYCLE = 13.0;
const WHALE_B0 = 4.9, WHALE_B1 = 7.9;

function createWhale(interiorRoot, voxelMat) {
  const batch = new VoxelBatch();
  const dark = ['#30517c', '#3d67a0', '#2a476f', '#4676b2', '#355a8a'];
  const belly = ['#f0ead8', '#dfe3e2', '#f7f1e0', '#d3dadd'];
  const rings = [
    [-0.46, 0.038, 0.045], [-0.39, 0.058, 0.062], [-0.32, 0.080, 0.080], [-0.25, 0.102, 0.098],
    [-0.18, 0.122, 0.112], [-0.11, 0.138, 0.124], [-0.04, 0.148, 0.132], [0.03, 0.153, 0.137],
    [0.10, 0.150, 0.140], [0.17, 0.144, 0.140], [0.24, 0.134, 0.135], [0.31, 0.120, 0.124],
    [0.38, 0.102, 0.108], [0.44, 0.082, 0.086], [0.49, 0.058, 0.060],
  ];
  const rng = makeRng(9917);
  rings.forEach(([x, w, h], ri) => {
    const yN = Math.max(1, Math.ceil(h / 0.061)), zN = Math.max(1, Math.ceil(w / 0.061));
    for (let iy = -yN; iy <= yN; iy++) {
      for (let iz = -zN; iz <= zN; iz++) {
        const y = iy * 0.06, z = iz * 0.06;
        const d = (z / (w + 0.015)) ** 2 + (y / (h + 0.012)) ** 2;
        if (d > 1.02) continue;
        const top = y > 0.02;
        let col = top ? pick(rng, dark) : pick(rng, belly);
        if (y <= 0.02 && y > -0.04) col = iy % 2 === 0 ? '#c9c9c2' : '#dad7ca';
        const glow = top ? 0.02 : 0.07;
        batch.add(x, y, z, 0.064, 0.06, 0.064, col, { glow });
      }
    }
  });
  // eyes
  for (const sg of [-1, 1]) {
    batch.add(0.37, 0.012, sg * 0.105, 0.034, 0.034, 0.026, '#eef2f4');
    batch.add(0.385, 0.012, sg * 0.12, 0.022, 0.022, 0.018, '#151a20');
    // mouth line
    batch.add(0.44, -0.035, sg * 0.065, 0.10, 0.018, 0.03, '#223448');
  }
  // dorsal fin
  batch.add(-0.17, 0.145, 0, 0.11, 0.075, 0.04, '#2d4969');
  batch.add(-0.205, 0.185, 0, 0.055, 0.045, 0.032, '#3a5c82');
  // flukes (tail)
  batch.add(-0.52, 0.02, 0, 0.10, 0.05, 0.075, '#2c4767');
  for (const sg of [-1, 1]) {
    batch.add(-0.56, 0.022, sg * 0.125, 0.16, 0.042, 0.19, '#31527a', { ry: sg * 0.36 });
    batch.add(-0.63, 0.03, sg * 0.225, 0.085, 0.036, 0.075, '#3a5c82', { ry: sg * 0.5 });
  }
  // pectoral fins (long humpback flippers with pale undersides)
  for (const sg of [-1, 1]) {
    batch.add(0.13, -0.095, sg * 0.185, 0.25, 0.045, 0.105, '#d6d6ce', { ry: sg * -0.22, rz: 0.18, glow: 0.05 });
    batch.add(0.04, -0.10, sg * 0.265, 0.17, 0.038, 0.085, '#c6cbd0', { ry: sg * -0.3, rz: 0.15 });
    batch.add(0.135, -0.075, sg * 0.185, 0.22, 0.032, 0.108, '#2f4d70', { ry: sg * -0.22, rz: 0.18 });
  }
  // barnacle / belly groove accents
  for (let i = 0; i < 6; i++) {
    batch.add(0.28 - i * 0.075, -0.075, (i % 2 ? 1 : -1) * 0.115, 0.03, 0.028, 0.03, '#9bb1c4', { glow: 0.12 });
  }
  const mesh = batch.build(voxelMat, 'whale');
  const root = new THREE.Group();
  root.name = 'whale';
  root.rotation.order = 'YXZ';
  root.scale.setScalar(1.04);
  root.add(mesh);
  interiorRoot.add(root);

  const sim = {
    x: -2.55, y: -1.05, z: 0.1, yaw: 0, pitch: 0, inBreach: false, bt: 0, prevBt: 0, wasBreach: false,
    foam: 0, ring: 0.3, ringX: -2.55, ringZ: 0.13,
  };
  let dripAcc = 0;
  function update({ time, dt, onSplash, onDrip }) {
    const T = WHALE_CYCLE, B0 = WHALE_B0, B1 = WHALE_B1, B = B1 - B0;
    const wt = ((time % T) + T) % T;
    let x, y, z, pitch = 0, targetYaw = 0, inBreach = false, bt = 0;
    if (wt >= B0 && wt < B1) {
      inBreach = true;
      bt = (wt - B0) / B;
      const s = smoothstep(0, 1, bt);
      // breach positions matching swim endpoints
      x = lerp(-2.974, -2.134, s);
      z = 0.126 + 0.055 * Math.sin(Math.PI * bt);
      y = Math.max(-0.86, -1.05 + 1.62 * Math.sin(Math.PI * bt));
      pitch = 0.88 * Math.cos(Math.PI * bt);
      targetYaw = 0.08;
    } else {
      const v = wt >= B1 ? (wt - B1) / (T - B) : (wt + (T - B1)) / (T - B);
      const th = 0.33 + (2.85 - 0.33) * v;
      x = -2.55 + 0.44 * Math.cos(th);
      z = 0.06 + 0.20 * Math.sin(th);
      y = -1.05 + 0.16 * Math.sin(Math.PI * v);
      const dth = 2.85 - 0.33;
      const dx = -0.44 * Math.sin(th) * dth, dz = 0.20 * Math.cos(th) * dth;
      targetYaw = Math.atan2(-dz, dx);
      pitch = 0.10 * Math.cos(Math.PI * v);
    }
    // smooth yaw
    let dy = targetYaw - sim.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const smooth = dt > 0 ? 1 - Math.exp(-(inBreach ? 4.2 : 3.0) * dt) : 1;
    sim.yaw += dy * smooth;
    sim.pitch += (pitch - sim.pitch) * (dt > 0 ? 1 - Math.exp(-8 * dt) : 1);
    sim.x = x; sim.y = y; sim.z = z; sim.inBreach = inBreach; sim.bt = bt;
    root.position.set(x, y, z);
    root.rotation.set(0.05 * Math.sin(time * 0.9), sim.yaw, sim.pitch);

    // splash events
    if (inBreach) {
      if (!sim.wasBreach) {
        onSplash(x, z, 22, 1.0, 0.8);
      }
      if (sim.prevBt < 0.16 && bt >= 0.16) onSplash(x - 0.05, z, 10, 0.6, 0.22);
      if (sim.prevBt < 0.46 && bt >= 0.46) {
        onSplash(x, z, 14, 0.7, 0.3);
      }
      if (sim.prevBt < 0.93 && bt >= 0.93) {
        onSplash(x, z, 26, 1.15, 1.0);
      }
      sim.prevBt = bt;
      if (onDrip && dt > 0) {
        dripAcc += dt * (16 + 18 * Math.sin(Math.PI * clamp(bt, 0, 1)));
        while (dripAcc >= 1) {
          dripAcc -= 1;
          const rr1 = rand() - 0.5, rr2 = rand() - 0.5;
          onDrip(x + rr1 * 0.55, Math.max(-0.25, y - 0.08 + rr2 * 0.12), z + (rand() - 0.5) * 0.3);
        }
      }
    } else {
      sim.prevBt = 0;
      dripAcc = 0;
    }
    sim.wasBreach = inBreach;

    // foam ring telemetry
    if (inBreach) {
      const env = smoothstep(0.0, 0.10, bt) * (1 - smoothstep(0.84, 1.0, bt));
      sim.foam = clamp(env, 0, 1);
      sim.ring = 0.18 + 0.95 * bt;
      sim.ringX = -2.554; sim.ringZ = 0.126;
    } else {
      sim.foam = Math.max(0, sim.foam - (dt > 0 ? dt * 0.9 : 1));
      sim.ring = 0.2 + sim.ring * 0;
    }
  }
  return { root, mesh, sim, update };
}

// ===========================================================================
// FISH SCHOOLS
// ===========================================================================
function createFish(interiorRoot, voxelMat) {
  const SCHOOLS = [
    { cx: -2.15, cz: 0.32, rx: 0.62, rz: 0.22, y: -0.82, dir: 1, speed: 0.95, n: 8, cols: ['#ff9a4a', '#ffd089', '#ff7c3a', '#ffb85c'] },
    { cx: 1.46, cz: 0.36, rx: 0.55, rz: 0.24, y: -0.72, dir: -1, speed: 0.82, n: 8, cols: ['#bfe0f5', '#8ec7ef', '#e8f6ff', '#9bd4f2'] },
    { cx: 0.55, cz: 0.02, rx: 0.86, rz: 0.46, y: -0.80, dir: 1, speed: 0.64, n: 8, cols: ['#ffd166', '#ffb347', '#ff8f6b', '#ffe08a'] },
  ];
  const fish = [];
  for (let si = 0; si < SCHOOLS.length; si++) {
    const s = SCHOOLS[si];
    for (let k = 0; k < s.n; k++) {
      const r = makeRng(5000 + si * 100 + k * 7);
      fish.push({
        school: s, k,
        phaseOff: (k / s.n) * Math.PI * 2 + r() * 0.6,
        radOff: 0.75 + r() * 0.45,
        yOff: (r() - 0.5) * 0.16,
        scale: 0.78 + r() * 0.45,
        wag: 0.7 + r() * 0.5,
        colBody: s.cols[Math.floor(r() * s.cols.length)],
        colTail: s.cols[Math.floor(r() * s.cols.length)],
      });
    }
  }
  const PARTS = 3;
  const mesh = makeDynMesh(fish.length * PARTS, voxelMat, 0.04);
  mesh.name = 'fish';
  interiorRoot.add(mesh);
  const cObj = new THREE.Color();
  fish.forEach((f, i) => {
    cObj.set(f.colBody); mesh.setColorAt(i * PARTS, cObj);
    cObj.set(f.colTail).multiplyScalar(0.85); mesh.setColorAt(i * PARTS + 1, cObj);
    cObj.set(f.colBody).multiplyScalar(1.12); mesh.setColorAt(i * PARTS + 2, cObj);
  });
  mesh.instanceColor.needsUpdate = true;

  const _rootM = new THREE.Matrix4(), _locM = new THREE.Matrix4(), _out = new THREE.Matrix4();
  const _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _e = new THREE.Euler(), _off = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);
  function update({ time, storm }) {
    for (let i = 0; i < fish.length; i++) {
      const f = fish[i], s = f.school;
      const a = f.phaseOff + s.dir * s.speed * (1 + storm * 0.25) * time;
      const c = Math.cos(a), sn = Math.sin(a);
      const x = s.cx + s.rx * f.radOff * c + 0.05 * Math.sin(time * 1.7 + i);
      const z = s.cz + s.rz * f.radOff * sn + 0.04 * Math.cos(time * 1.3 + i * 1.7);
      const y = clamp(s.y + f.yOff + 0.035 * Math.sin(time * 1.2 + i * 0.9), -1.15, -0.48);
      const vx = -s.rx * sn * s.dir * s.speed;
      const vz = s.rz * c * s.dir * s.speed;
      const yaw = Math.atan2(-vz, vx);
      const sc = f.scale;
      const bodyL = 0.075 * sc, bodyH = 0.042 * sc, bodyW = 0.028 * sc;
      // root matrix
      _q.setFromEuler(new THREE.Euler(0, yaw, 0.08 * Math.sin(time * 2 + i)));
      _p.set(x, y, z); _s.set(1, 1, 1);
      _rootM.compose(_p, _q, _s);
      // body
      _locM.makeScale(bodyL, bodyH, bodyW);
      _out.multiplyMatrices(_rootM, _locM);
      mesh.setMatrixAt(i * PARTS, _out);
      // tail (wags)
      const wag = Math.sin(time * 9.5 * (0.8 + f.wag * 0.4) + i * 1.3) * 0.55;
      _off.set(-bodyL * 0.55, 0, 0);
      _locM.compose(_off, _q.setFromEuler(new THREE.Euler(0, wag, 0)), _s.set(bodyL * 0.42, bodyH * 0.9, bodyW * 0.35));
      _out.multiplyMatrices(_rootM, _locM);
      mesh.setMatrixAt(i * PARTS + 1, _out);
      // dorsal fin
      _off.set(bodyL * 0.05, bodyH * 0.56, 0);
      _locM.compose(_off, _q.identity(), _s.set(bodyL * 0.32, bodyH * 0.55, bodyW * 0.35));
      _out.multiplyMatrices(_rootM, _locM);
      mesh.setMatrixAt(i * PARTS + 2, _out);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  return { mesh, update };
}

// ===========================================================================
// BUOYS
// ===========================================================================
function createBuoys(interiorRoot, voxelMat) {
  const defs = [
    { x: -1.88, z: 0.56, c1: '#d94834', c2: '#f4ead6', glow: '#ffc46a', type: 0 },
    { x: 2.12, z: 0.78, c1: '#f0b83e', c2: '#2f3a45', glow: '#ffe08a', type: 1 },
    { x: -1.94, z: -0.44, c1: '#2f8f8a', c2: '#f1e7d2', glow: '#9ff0e0', type: 2 },
  ];
  const group = new THREE.Group();
  group.name = 'buoys';
  interiorRoot.add(group);
  const buoys = [];
  for (const d of defs) {
    const b = new VoxelBatch();
    // float ring (octagon-ish) at waterline
    b.add(0, -0.015, 0, 0.14, 0.035, 0.14, '#2d343a');
    b.add(0, 0.015, 0, 0.115, 0.03, 0.115, d.c2);
    // shaft with bands
    for (let k = 0; k < 5; k++) {
      b.add(0, 0.045 + k * 0.04, 0, 0.058 - k * 0.004, 0.04, 0.058 - k * 0.004, k % 2 === 0 ? d.c1 : d.c2);
    }
    if (d.type === 0) {
      // bell buoy: A-frame + small bell
      b.add(-0.035, 0.255, 0, 0.022, 0.1, 0.022, '#2d343a');
      b.add(0.035, 0.255, 0, 0.022, 0.1, 0.022, '#2d343a');
      b.add(0, 0.295, 0, 0.09, 0.022, 0.022, '#2d343a');
      b.add(0, 0.27, 0, 0.042, 0.045, 0.042, '#e3b04a');
    } else if (d.type === 1) {
      // light buoy: lantern top
      b.add(0, 0.255, 0, 0.07, 0.035, 0.07, '#2f3a45');
      b.add(0, 0.288, 0, 0.052, 0.05, 0.052, d.glow, { glow: 1.0 });
      b.add(0, 0.325, 0, 0.072, 0.024, 0.072, '#2f3a45');
      b.add(0, 0.35, 0, 0.018, 0.04, 0.018, '#2f3a45');
    } else {
      // spar buoy: striped pole + tiny flag
      b.add(0, 0.27, 0, 0.035, 0.14, 0.035, d.c1);
      b.add(0.03, 0.31, 0.0, 0.05, 0.035, 0.018, '#f2e6c8');
      b.add(0, 0.35, 0, 0.045, 0.04, 0.045, '#e3b04a', { glow: 0.45 });
    }
    const mesh = b.build(voxelMat, 'buoy');
    const g = new THREE.Group();
    g.add(mesh);
    const sprite = makeGlowSprite(d.glow, 0.38, 0.42, 865);
    sprite.position.set(0, d.type === 1 ? 0.29 : 0.3, 0);
    g.add(sprite);
    group.add(g);
    buoys.push({ ...d, group: g, sprite, phase: Math.random() * 0 + d.type * 1.7 });
  }
  function update({ time, waveTime, storm, night }) {
    for (const b of buoys) {
      const h = waterSurfaceY(b.x, b.z, waveTime, storm);
      const hx = waterSurfaceY(b.x + 0.08, b.z, waveTime, storm) - waterSurfaceY(b.x - 0.08, b.z, waveTime, storm);
      const hz = waterSurfaceY(b.x, b.z + 0.08, waveTime, storm) - waterSurfaceY(b.x, b.z - 0.08, waveTime, storm);
      b.group.position.set(b.x + Math.sin(time * 0.7 + b.phase) * 0.012, h + 0.015, b.z + Math.cos(time * 0.6 + b.phase) * 0.01);
      b.group.rotation.set(-Math.atan2(hz, 0.16) * 0.7 + 0.04 * Math.sin(time * 1.3 + b.phase), time * 0.35 + b.phase, Math.atan2(hx, 0.16) * 0.7 + 0.05 * Math.sin(time * 1.1 + b.phase));
      const blink = b.type === 1 ? (0.55 + 0.45 * Math.pow(Math.max(0, Math.sin(time * 2.0 + 0.6)), 6)) : (b.type === 0 ? (0.7 + 0.3 * Math.sin(time * 4.2)) : 1.0);
      b.sprite.material.opacity = (0.2 + night * 0.55) * blink;
      b.sprite.scale.setScalar(0.32 + night * 0.14);
    }
  }
  return { group, update, buoys };
}

// ===========================================================================
// CRABS
// ===========================================================================
function createCrabs(interiorRoot, voxelMat, island) {
  // part indices per crab
  const crabDefs = [];
  const root = new THREE.Object3D();
  // We'll construct 2 template hierarchies, 13 leaves each
  function buildCrabTemplate() {
    const r = new THREE.Object3D();
    const leaves = [];
    const add = (parent, color, px, py, pz, sx, sy, sz) => {
      const o = new THREE.Object3D();
      o.position.set(px, py, pz); o.scale.set(sx, sy, sz); parent.add(o);
      leaves.push({ obj: o, color });
    };
    // body (face +Z), claws forward +X? side-walkers: face +Z, claws at ±X front
    add(r, '#d94b37', 0, 0.045, 0, 0.085, 0.05, 0.062);
    add(r, '#e86a50', 0, 0.072, 0.008, 0.06, 0.022, 0.046);
    // eye stalks
    for (const sg of [-1, 1]) {
      add(r, '#c53c2c', sg * 0.026, 0.084, 0.02, 0.014, 0.042, 0.014);
      add(r, '#1e2228', sg * 0.026, 0.11, 0.024, 0.022, 0.022, 0.022);
    }
    // claws on pivots
    const pivots = [];
    for (const sg of [-1, 1]) {
      const pv = new THREE.Object3D(); pv.position.set(sg * 0.045, 0.05, 0.03); r.add(pv);
      add(pv, '#e2593f', sg * 0.03, 0.01, 0.02, 0.06, 0.032, 0.034);
      add(pv, '#f08163', sg * 0.075, 0.025, 0.035, 0.048, 0.04, 0.044);
      add(pv, '#d44a34', sg * 0.085, 0.052, 0.055, 0.026, 0.03, 0.026);
      pivots.push(pv);
    }
    // legs
    for (const sg of [-1, 1]) {
      for (let l = 0; l < 3; l++) {
        add(r, '#b63a2b', sg * (0.058 + l * 0.004), 0.026, -0.018 + l * 0.03, 0.055, 0.022, 0.018);
      }
    }
    return { root: r, leaves, pivots };
  }
  const templateCount = 2;
  const perCrab = 1 + 1 + 4 + 2 * 1 + 6; // = 15? compute from template below
  const t0 = buildCrabTemplate();
  const PARTS = t0.leaves.length;
  const mesh = makeDynMesh(templateCount * PARTS, voxelMat, 0.04);
  mesh.name = 'crabs';
  interiorRoot.add(mesh);
  const templates = [];
  for (let c = 0; c < templateCount; c++) {
    const tpl = c === 0 ? t0 : buildCrabTemplate();
    tpl.leaves.forEach((lf, li) => {
      const col = new THREE.Color(lf.color);
      if (c === 1) col.offsetHSL(0.02, -0.05, 0.04);
      mesh.setColorAt(c * PARTS + li, col);
      mesh.setMatrixAt(c * PARTS + li, new THREE.Matrix4());
    });
    templates.push(tpl);
  }
  mesh.instanceColor.needsUpdate = true;

  function update({ time }) {
    for (let c = 0; c < 2; c++) {
      const tpl = templates[c];
      const r = tpl.root;
      if (c === 0) {
        // beach crab near cottage/front sand
        const x = 0.74 + 0.115 * Math.sin(time * 0.33 + 0.4);
        const z = 0.225 + 0.05 * Math.cos(time * 0.66 + 0.4);
        const ground = island.topYAt(x, z);
        r.position.set(x, ground + 0.002, z);
        r.rotation.set(0, -0.15 + 0.2 * Math.sin(time * 0.33 + 0.4), 0);
      } else {
        // dock crab patrolling the planks
        const x = 0.178 + 0.02 * Math.sin(time * 0.4);
        const z = 0.49 + 0.075 * Math.sin(time * 0.34 + 1.1);
        r.position.set(x, -0.128 + 0.002, z);
        r.rotation.set(0, Math.PI / 2 + 0.15 * Math.sin(time * 0.8), 0);
      }
      const clawWave = Math.sin(time * 2.6 + c * 1.7);
      tpl.pivots[0].rotation.set(0.25 * clawWave, 0.25 + 0.25 * clawWave, 0.1 * clawWave);
      tpl.pivots[1].rotation.set(-0.25 * clawWave, -0.25 - 0.25 * clawWave, -0.1 * clawWave);
      r.scale.setScalar(c === 0 ? 1.28 : 1.02);
      r.updateMatrixWorld(true);
      for (let li = 0; li < PARTS; li++) {
        mesh.setMatrixAt(c * PARTS + li, tpl.leaves[li].obj.matrixWorld);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  return { mesh, update };
}

// ===========================================================================
// BUBBLES (GPU)
// ===========================================================================
function createBubbles(interiorRoot) {
  const N = 110;
  const rng = makeRng(31337);
  const origins = [];
  const addOrigin = (x, y, z, n, sMin, sMax) => {
    for (let i = 0; i < n; i++) origins.push([x + (rng() - 0.5) * 0.16, y + rng() * 0.05, z + (rng() - 0.5) * 0.12, sMin + rng() * (sMax - sMin)]);
  };
  addOrigin(-2.00, -1.06, 0.44, 20, 0.02, 0.045);   // treasure chest
  addOrigin(-2.80, -1.00, 0.48, 12, 0.018, 0.036);  // coral left
  addOrigin(-1.25, -0.98, 0.53, 10, 0.016, 0.032);  // coral 2
  addOrigin(1.70, -1.08, 0.44, 12, 0.018, 0.034);   // anchor
  addOrigin(2.12, -1.04, 0.54, 12, 0.018, 0.036);   // amphorae
  addOrigin(-1.5, -1.02, 0.60, 10, 0.016, 0.032);   // kelp
  addOrigin(-2.55, -1.22, 0.12, 22, 0.02, 0.042);   // whale zone
  addOrigin(1.30, -0.98, 0.56, 8, 0.018, 0.034);    // right coral
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const aOrigin = new Float32Array(N * 3), aSeed = new Float32Array(N), aScale = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const o = origins[i % origins.length];
    aOrigin[i * 3] = o[0]; aOrigin[i * 3 + 1] = o[1]; aOrigin[i * 3 + 2] = o[2];
    aSeed[i] = rng();
    aScale[i] = o[3];
  }
  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 3));
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 1));
  geo.setAttribute('aScale', new THREE.InstancedBufferAttribute(aScale, 1));
  const uniforms = { uTime: { value: 0 }, uStorm: { value: 0 }, uGlow: { value: 0.6 } };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute vec3 aOrigin;
      attribute float aSeed;
      attribute float aScale;
      uniform float uTime;
      uniform float uStorm;
      varying float vFade;
      varying float vRow;
      void main() {
        float speed = 0.11 + aSeed * 0.10;
        float h = fract(aSeed * 7.31 + uTime * speed * (1.0 + uStorm * 0.5));
        float y = mix(aOrigin.y, -0.35, h);
        vec3 p = vec3(
          aOrigin.x + sin(uTime * 2.1 + aSeed * 31.0 + h * 7.0) * 0.028 * (0.3 + h),
          y,
          aOrigin.z + cos(uTime * 1.7 + aSeed * 23.0 + h * 6.0) * 0.024 * (0.3 + h)
        );
        float s = aScale * (0.55 + 0.9 * h) * smoothstep(0.0, 0.06, h) * smoothstep(0.0, 0.14, 1.0 - h);
        vec3 local = p + position * s;
        vec4 wp = modelMatrix * vec4(local, 1.0);
        vFade = smoothstep(0.0, 0.08, h) * smoothstep(0.0, 0.18, 1.0 - h);
        vRow = 1.0 - clamp(abs(normal.y), 0.0, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */`
      precision highp float;
      uniform float uGlow;
      varying float vFade;
      varying float vRow;
      void main() {
        vec3 col = mix(vec3(0.62, 0.86, 0.95), vec3(0.95, 0.99, 1.0), vRow);
        float a = vFade * (0.36 + 0.34 * vRow) * uGlow;
        gl_FragColor = vec4(col * (0.7 + uGlow * 0.6), a);
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, N);
  const ident = new THREE.Matrix4();
  for (let i = 0; i < N; i++) mesh.setMatrixAt(i, ident);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 26;
  mesh.name = 'bubbles';
  interiorRoot.add(mesh);
  function update({ time, storm, night }) {
    uniforms.uTime.value = time;
    uniforms.uStorm.value = storm;
    uniforms.uGlow.value = 0.75 + night * 0.45 + storm * 0.15;
  }
  return { mesh, update };
}

// ===========================================================================
// RAIN (GPU streaks) + LIGHTNING BOLTS
// ===========================================================================
function createRain(interiorRoot) {
  const N = 80;
  const rng = makeRng(707);
  const geo = new THREE.BoxGeometry(0.007, 0.15, 0.007);
  const seeds = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    seeds[i * 3] = rng(); seeds[i * 3 + 1] = rng(); seeds[i * 3 + 2] = rng();
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 3));
  const uniforms = { uTime: { value: 0 }, uStorm: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute vec3 aSeed;
      uniform float uTime;
      uniform float uStorm;
      varying float vA;
      void main() {
        float fall = fract(aSeed.x * 5.3 + uTime * (0.95 + aSeed.y * 0.6));
        float y = mix(1.24, -0.26, fall);
        float x = mix(-2.45, 1.75, aSeed.y) - fall * 0.35 + sin(aSeed.z * 30.0) * 0.05;
        float z = mix(-0.42, 0.42, aSeed.z);
        vec3 p = vec3(x, y, z) + position;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vA = smoothstep(0.0, 0.08, fall) * smoothstep(0.0, 0.12, 1.0 - fall) * uStorm;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */`
      precision highp float;
      varying float vA;
      void main() {
        gl_FragColor = vec4(vec3(0.62, 0.74, 0.95) * vA * 0.85, vA * 0.55);
      }
    `,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, N);
  const ident = new THREE.Matrix4();
  for (let i = 0; i < N; i++) mesh.setMatrixAt(i, ident);
  mesh.frustumCulled = false;
  mesh.renderOrder = 45;
  mesh.name = 'rain';
  interiorRoot.add(mesh);
  return { mesh, update({ time, storm }) { uniforms.uTime.value = time; uniforms.uStorm.value = storm; mesh.visible = storm > 0.02; mesh.count = Math.floor(N * clamp(storm * 1.2, 0, 1)); } };
}

function createLightning(interiorRoot) {
  const group = new THREE.Group();
  group.name = 'lightning';
  interiorRoot.add(group);
  const rng = makeRng(0x11A7);
  const mat = new THREE.MeshBasicMaterial({ color: 0xe9f0ff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const variants = [];
  for (let v = 0; v < 5; v++) {
    const b = new VoxelBatch();
    const x0 = (rng() - 0.5) * 0.5;
    const z0 = -0.28 + rng() * 0.25;
    let x = x0, z = z0, y = 0.98;
    const pts = [[x, y, z]];
    const steps = 11;
    for (let s = 1; s <= steps; s++) {
      x += (rng() - 0.5) * 0.26 + 0.02;
      z += (rng() - 0.5) * 0.10;
      y = 0.98 - (s / steps) * 1.15 - (rng() - 0.5) * 0.05;
      x = clamp(x, -0.62, 0.62);
      pts.push([x, y, z]);
    }
    // main channel
    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s], c = pts[s + 1];
      const mx = (a[0] + c[0]) / 2, my = (a[1] + c[1]) / 2, mz = (a[2] + c[2]) / 2;
      const w = 0.048 + rng() * 0.034;
      b.add(mx, my, mz, w, 0.078, w, '#f2f6ff', { glow: 1.0 });
      b.add(mx + 0.012, my, mz + 0.01, w * 0.55, 0.11, w * 0.55, '#dfe9ff', { glow: 1.0 });
    }
    // branches
    for (let k = 0; k < 2; k++) {
      const si = 2 + Math.floor(rng() * 4);
      let bx = pts[si][0], by = pts[si][1], bz = pts[si][2];
      const dir = k === 0 ? 1 : -1;
      for (let j = 0; j < 4; j++) {
        bx += dir * (0.07 + rng() * 0.06); by -= 0.06 + rng() * 0.03; bz += (rng() - 0.5) * 0.04;
        b.add(bx, by, bz, 0.036, 0.062, 0.036, '#e7eeff', { glow: 1.0 });
      }
    }
    const mesh = b.build(mat, 'bolt');
    group.add(mesh);
    variants.push(mesh);
  }
  const glow = makeGlowSprite(0xdbe6ff, 1.4, 0.0, 47);
  glow.material.depthTest = false;
  group.add(glow);
  let vis = -1;
  function update({ simTime, flash, storm, strikeTime, strikeSeed }) {
    const age = simTime - strikeTime;
    const active = storm > 0.2 && age >= 0 && age < 0.46 && flash > 0.015;
    if (active) {
      const vi = ((strikeSeed % variants.length) + variants.length) % variants.length;
      if (vis !== vi) {
        variants.forEach((m, i) => { m.visible = i === vi; });
        vis = vi;
        const offs = [-1.75, -1.05, -0.35, 0.65, 1.25];
        group.position.x = offs[vi];
      }
      mat.opacity = clamp(flash * 1.25, 0, 1);
      glow.position.set(0.02, 0.45, -0.1);
      glow.material.opacity = clamp(flash * 0.62, 0, 0.8);
      glow.scale.setScalar(0.85 + flash * 0.75);
      group.visible = true;
    } else {
      group.visible = false;
      vis = -1;
    }
  }
  return { group, update };
}

// ===========================================================================
// FIREFLIES
// ===========================================================================
function createFireflies(interiorRoot) {
  const N = 26;
  const rng = makeRng(4242);
  const base = [];
  for (let i = 0; i < N; i++) base.push([rng() * 1.7 - 0.35, 0.08 + rng() * 0.55, rng() * 0.82 - 0.32, rng() * 6.28, 0.4 + rng() * 0.5]);
  const pos = new Float32Array(N * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    map: getGlowTexture(), color: 0xffd27a, size: 0.085, sizeAttenuation: true, transparent: true,
    opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = 75;
  interiorRoot.add(pts);
  function update({ time, night, storm }) {
    for (let i = 0; i < N; i++) {
      const b = base[i];
      pos[i * 3] = b[0] + 0.12 * Math.sin(time * 0.5 * b[4] + b[3]);
      pos[i * 3 + 1] = b[1] + 0.08 * Math.sin(time * 0.7 * b[4] + b[3] * 1.7);
      pos[i * 3 + 2] = b[2] + 0.10 * Math.cos(time * 0.45 * b[4] + b[3] * 0.8);
    }
    geo.attributes.position.needsUpdate = true;
    mat.opacity = clamp(night * 1.25 - 0.25, 0, 0.95) * (1 - storm * 0.7);
    pts.visible = mat.opacity > 0.02;
  }
  return { pts, update };
}

// ===========================================================================
// PARTICLES: wake, bow spray, storm crest spray, whale splash
// ===========================================================================
function createSpray(interiorRoot, voxelMat) {
  const MAXP = 360;
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mesh = new THREE.InstancedMesh(geo, voxelMat, MAXP);
  const glowArr = new Float32Array(MAXP).fill(0.14);
  geo.setAttribute('aGlow', new THREE.InstancedBufferAttribute(glowArr, 1));
  const cols = ['#f6fcff', '#e2f3fa', '#ffffff', '#cfe9f2', '#eaf7fb'];
  const c = new THREE.Color();
  for (let i = 0; i < MAXP; i++) { c.set(cols[i % cols.length]); mesh.setColorAt(i, c); }
  mesh.instanceColor.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.renderOrder = 16;
  mesh.count = 0;
  mesh.name = 'spray';
  interiorRoot.add(mesh);

  const particles = [];
  const dummy = new THREE.Object3D();
  let wakeAcc = 0, sprayAcc = 0, crestAcc = 0;

  function emit(x, y, z, vx, vy, vz, life, size, kind, gravity = 0, drag = 0, lift = 0) {
    if (particles.length >= MAXP) {
      // overwrite the oldest particle
      particles.shift();
    }
    particles.push({ x, y, z, vx, vy, vz, life, maxLife: life, size, kind, gravity, drag, lift });
  }

  function spawnSplash(x, z, count, power = 1, radius = 0.2) {
    for (let i = 0; i < count; i++) {
      const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * radius;
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      const sp = (0.35 + rand() * 0.85) * power;
      emit(px, CONFIG.waterY + 0.05 + rand() * 0.12, pz,
        Math.cos(a) * sp * 0.65 + (rand() - 0.5) * 0.1,
        (0.55 + rand() * 0.9) * power,
        Math.sin(a) * sp * 0.55 + (rand() - 0.5) * 0.1,
        0.55 + rand() * 0.65, 0.032 + rand() * 0.045, 0, 1.75, 0.15, 0);
    }
    // foam crown
    for (let i = 0; i < Math.ceil(count * 0.45); i++) {
      const a = (i / Math.ceil(count * 0.45)) * Math.PI * 2 + rand();
      const r = radius * (0.8 + rand() * 0.5);
      emit(x + Math.cos(a) * r, CONFIG.waterY + 0.02, z + Math.sin(a) * r,
        Math.cos(a) * 0.16, 0, Math.sin(a) * 0.16, 0.9 + rand() * 0.8, 0.036 + rand() * 0.03, 1, 0, 0.8, 0.035);
    }
  }

  function emitDrip(x, y, z) {
    emit(x, Math.max(y, CONFIG.waterY + 0.02), z,
      (rand() - 0.5) * 0.18, -0.15 - rand() * 0.25, (rand() - 0.5) * 0.16,
      0.45 + rand() * 0.45, 0.02 + rand() * 0.022, 0, 1.9, 0.1, 0);
  }

  function update({ time, dt, waveTime, storm, ship }) {
    const t = ship.telemetry;
    const yaw = t.yaw, cy = Math.cos(yaw), sy = Math.sin(yaw);
    const rot = (lx, lz) => [lx * cy + lz * sy, -lx * sy + lz * cy];
    // --- wake emission ---
    if (dt > 0) {
      const wakeRate = 15 + storm * 12;
      wakeAcc += dt * wakeRate;
      while (wakeAcc >= 1) {
        wakeAcc -= 1;
        const side = rand() < 0.5 ? -1 : 1;
        const [ox, oz] = rot(-0.55 + rand() * 0.28, side * (0.09 + rand() * 0.08));
        const wx = t.x + ox, wz = t.z + oz;
        emit(wx, waterSurfaceY(wx, wz, waveTime, storm) + 0.012, wz,
          -t.vx * 0.10 + side * sy * 0.035 + (rand() - 0.5) * 0.03,
          0, -t.vz * 0.10 - side * cy * 0.035 + (rand() - 0.5) * 0.03,
          1.9 + rand() * 1.5, 0.038 + rand() * 0.036, 1, 0, 0.75, 0.03);
      }
      // bow spray (ballistic) — modest in calm, explosive in storm
      const rate = 9 + storm * 34;
      sprayAcc += dt * rate;
      while (sprayAcc >= 1) {
        sprayAcc -= 1;
        const side = rand() < 0.5 ? -1 : 1;
        const [ox, oz] = rot(0.58 + rand() * 0.08, side * (0.05 + rand() * 0.08));
        const px = t.x + ox, pz = t.z + oz;
        const outward = 0.14 + rand() * 0.24 + storm * 0.35;
        emit(px, Math.max(t.heave, CONFIG.waterY) + 0.06 + rand() * 0.04, pz,
          t.vx * 0.65 + sy * side * outward + (rand() - 0.5) * 0.08,
          0.28 + rand() * 0.36 + storm * (0.35 + rand() * 0.4),
          t.vz * 0.65 - cy * side * outward + (rand() - 0.5) * 0.08,
          0.5 + rand() * 0.5, 0.028 + rand() * 0.032, 0, 1.65, 0.1, 0);
      }
      // bow foam pile (surface)
      if (rand() < dt * (8 + storm * 14)) {
        const [ox, oz] = rot(0.62, (rand() - 0.5) * 0.22);
        const px = t.x + ox, pz = t.z + oz;
        emit(px, waterSurfaceY(px, pz, waveTime, storm) + 0.012, pz,
          t.vx * 0.25 + (rand() - 0.5) * 0.06, 0, t.vz * 0.25 + (rand() - 0.5) * 0.06,
          0.8 + rand() * 0.5, 0.03 + rand() * 0.025, 1, 0, 1.2, 0.025);
      }
      // storm crest spray torn off big waves across the sea
      if (storm > 0.2) {
        crestAcc += dt * (12 + storm * 26);
        while (crestAcc >= 1) {
          crestAcc -= 1;
          const x = rr(-3.25, 2.3), z = rr(-1.05, 1.05);
          if (Math.hypot(x - 0.45, z) < 1.15) continue; // keep off the island
          const h = waveHeightJS(x, z, waveTime, storm);
          if (h < 0.04 + storm * 0.08) continue;
          const side = rand() < 0.5 ? -1 : 1;
          emit(x, CONFIG.waterY + h + 0.02, z,
            (rand() - 0.5) * 0.25 - 0.12, 0.35 + rand() * 0.65 * storm, (rand() - 0.5) * 0.3,
            0.45 + rand() * 0.55, 0.026 + rand() * 0.032, 0, 1.7, 0.12, 0);
        }
      }
    }

    // --- simulate ---
    let w = 0;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) continue;
      if (p.kind === 1) {
        // surface foam rides the waves
        p.x += p.vx * dt; p.z += p.vz * dt;
        const dampF = Math.exp(-p.drag * dt);
        p.vx *= dampF; p.vz *= dampF;
        p.x = clamp(p.x, -3.62, 2.56);
        p.z = clamp(p.z, -1.29, 1.29);
        p.y = waterSurfaceY(p.x, p.z, waveTime, storm) + 0.014 + p.lift;
      } else {
        p.vy -= p.gravity * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        const dampF = Math.exp(-p.drag * dt);
        p.vx *= dampF; p.vz *= dampF;
        // stay strictly inside the glass cavity and above the water once fallen
        if (p.y < CONFIG.waterY - 0.02) continue;
        if (p.x < -3.68 || p.x > 2.58) continue;
        if (p.y * p.y + p.z * p.z > 1.36 * 1.36) continue;
      }
      const lf = p.life / p.maxLife;
      const grow = p.kind === 1 ? (0.55 + 0.65 * Math.sqrt(1 - lf)) : 1.0;
      const shrink = p.kind === 1 ? smoothstep(0, 0.28, lf) : smoothstep(0, 0.35, lf);
      const sc = p.size * grow * shrink;
      if (sc < 0.004) continue;
      dummy.position.set(p.x, p.y - sc * 0.5, p.z);
      const spin = p.kind === 1 ? 0.15 : (p.life * 4 + p.x * 3);
      dummy.rotation.set(p.kind === 1 ? 0 : spin * 0.5, spin, p.kind === 1 ? (p.x + p.z) * 2 : spin * 0.4);
      dummy.scale.set(sc * (p.kind === 1 ? 1.45 : 1.0), sc * (p.kind === 1 ? 0.42 : 1.0), sc * (p.kind === 1 ? 1.45 : 1.0));
      dummy.updateMatrix();
      mesh.setMatrixAt(w, dummy.matrix);
      // compact in place (keep object reference)
      particles[w] = p;
      w++;
    }
    particles.length = w;
    mesh.count = w;
    mesh.instanceMatrix.needsUpdate = true;
  }

  return { mesh, update, spawnSplash, emitDrip, particles };
}

// ===========================================================================
// createLife
// ===========================================================================
export function createLife(interiorRoot, voxelMat, island, ship) {
  const gulls = createGulls(interiorRoot, voxelMat);
  const spray = createSpray(interiorRoot, voxelMat);
  const whale = createWhale(interiorRoot, voxelMat);
  const fish = createFish(interiorRoot, voxelMat);
  const buoys = createBuoys(interiorRoot, voxelMat);
  const crabs = createCrabs(interiorRoot, voxelMat, island);
  const bubbles = createBubbles(interiorRoot);
  const rain = createRain(interiorRoot);
  const lightning = createLightning(interiorRoot);
  const fireflies = createFireflies(interiorRoot);

  const whaleInfo = { x: -2.554, z: 0.126, foam: 0, ring: 0.3 };

  function update({ time, dt, waveTime, storm, night, flash, simTime, strikeTime, strikeSeed }) {
    gulls.update({ time, storm });
    whale.update({ time, dt, onSplash: (x, z, count, power, radius) => spray.spawnSplash(x, z, count, power, radius), onDrip: (x, y, z) => spray.emitDrip(x, y, z) });
    fish.update({ time, storm });
    buoys.update({ time, waveTime, storm, night });
    crabs.update({ time });
    bubbles.update({ time, storm, night });
    rain.update({ time, storm });
    lightning.update({ simTime, flash, storm, strikeTime, strikeSeed });
    fireflies.update({ time, night, storm });
    spray.update({ time, dt, waveTime, storm, ship });

    const ws = whale.sim;
    if (ws.inBreach) {
      whaleInfo.x = ws.ringX; whaleInfo.z = ws.ringZ; whaleInfo.foam = ws.foam; whaleInfo.ring = ws.ring;
    } else {
      whaleInfo.foam = Math.max(0, whaleInfo.foam - (dt > 0 ? dt * 1.2 : 1));
      whaleInfo.ring = 0.2 + (1 - whaleInfo.foam) * 0.8;
      whaleInfo.x = ws.ringX; whaleInfo.z = ws.ringZ;
    }
  }

  return { update, whale: whaleInfo, whaleSim: whale.sim, spray, gulls, fish, buoys, crabs, bubbles, rain, lightning, fireflies };
}
