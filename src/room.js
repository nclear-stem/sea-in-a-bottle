// 瓶中沧海 · Sea in a Bottle — dusk study room, round table, bottle stand and tabletop props.
// Public API: export function createRoom(scene, opts = {}) -> { group, update(info), lights, dispose() }
// All geometry and textures are generated procedurally. Nothing is added to `scene` here;
// the caller is expected to do scene.add(room.group).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CONFIG } from './config.js';

// ---------------------------------------------------------------------------
// Constants (world contract, see src/config.js)
// ---------------------------------------------------------------------------
const HALF = 15.5;            // half room size (walls at +-15.5)
const FLOOR = -7.4;           // floor y
const CEIL = 14.0;            // ceiling y
const WAINSCOT_TOP = -1.45;   // chair rail
const BX = CONFIG.bottleWorldX;   // -0.55
const BY = CONFIG.bottleWorldY;   // 2.56
const BR = CONFIG.rOut;           // 1.68
const CRADLE_X = CONFIG.standCradlesWorldX; // [-2.85, 1.05]
const TAU = Math.PI * 2;

const FONT_CN = '"Songti SC","STSong","Noto Serif CJK SC",serif';
const FONT_CN_KAI = '"Kaiti SC","STKaiti","Songti SC",serif';
const FONT_SERIF = 'Baskerville,"Palatino Linotype",Palatino,Georgia,serif';
const FONT_SCRIPT = '"Snell Roundhand","Apple Chancery","Bradley Hand",Baskerville,cursive';
const FONT_SANS = '"Avenir Next","Helvetica Neue",Helvetica,Arial,sans-serif';

const PAL = {
  walnutDk: 0x2a160d, walnut: 0x3c2114, walnutLt: 0x5a341c, mahogany: 0x4b1f15,
  brass: 0xcf9f47, brassDk: 0x8f6728, gold: 0xe0b45c,
  wine: 0x6c1e27, wineDk: 0x3e1016, burgundy: 0x5a1420,
  tealDk: 0x1c3832, navy: 0x1b2c4c, cream: 0xdcc89a, paper: 0xe4d4b0,
  leather: 0x5e3020, leatherDk: 0x3c1d14, forest: 0x1f4034, ochre: 0xa9772e,
  iron: 0x1c1a19, stone: 0x6e5c4b, stoneDk: 0x473a30, candle: 0xead9b4,
};

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function C(hex) { return new THREE.Color(hex); }
function shade(hex, f) { return new THREE.Color(hex).multiplyScalar(f); }
function mixHex(a, b, t) { return new THREE.Color(a).lerp(new THREE.Color(b), t); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }

function hexToRgba(hex, a = 1) {
  const c = new THREE.Color(hex);
  // convert linear back to sRGB bytes for canvas
  const srgb = c.clone().convertLinearToSRGB();
  return `rgba(${Math.round(srgb.r * 255)},${Math.round(srgb.g * 255)},${Math.round(srgb.b * 255)},${a})`;
}
function cssShade(hex, f) {
  const r = clamp(Math.round(((hex >> 16) & 255) * f), 0, 255);
  const g = clamp(Math.round(((hex >> 8) & 255) * f), 0, 255);
  const b = clamp(Math.round((hex & 255) * f), 0, 255);
  return `rgb(${r},${g},${b})`;
}

function makeTex(w, h, draw, { repeat = false, aniso = 8 } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  if (repeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
  t.needsUpdate = true;
  return t;
}

function roundRect(g, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

// Transform helper (Euler order YXZ: yaw, then pitch, then roll)
function makeMat(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
  return m;
}

// ---------------------------------------------------------------------------
// Geometry batching: merged meshes per material to keep draw calls low.
// ---------------------------------------------------------------------------
class Batch {
  constructor() { this.buckets = new Map(); }
  add(mat, geo, color, matrix) {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (matrix) g.applyMatrix4(matrix);
    if (color !== undefined && color !== null) setGeoColor(g, color);
    for (const k of Object.keys(g.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv' && k !== 'color') g.deleteAttribute(k);
    }
    if (!g.attributes.uv) {
      const n = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    }
    let list = this.buckets.get(mat);
    if (!list) { list = []; this.buckets.set(mat, list); }
    list.push(g);
  }
  build(parent, materials, opts = {}) {
    const meshes = [];
    for (const [name, list] of this.buckets) {
      const mat = materials[name];
      if (!mat) { console.warn('[room] missing material for bucket', name); continue; }
      const merged = list.length === 1 ? list[0] : mergeGeometries(list, false);
      if (!merged) { console.warn('[room] merge failed for bucket', name, list.length); continue; }
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, mat);
      mesh.name = (opts.prefix || 'room') + ':' + name;
      mesh.matrixAutoUpdate = false;
      mesh.frustumCulled = false;
      if (opts.renderOrder !== undefined) mesh.renderOrder = opts.renderOrder;
      parent.add(mesh);
      meshes.push(mesh);
    }
    return meshes;
  }
}

function setGeoColor(g, color) {
  const c = color instanceof THREE.Color ? color : new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

// Primitive adders (world coordinates unless a parent matrix is given)
function addBox(B, mat, w, h, d, x, y, z, color, rx = 0, ry = 0, rz = 0, pre = null) {
  const g = new THREE.BoxGeometry(w, h, d);
  const m = makeMat(x, y, z, rx, ry, rz);
  if (pre) m.premultiply(pre);
  B.add(mat, g, color, m);
}
function addCyl(B, mat, rTop, rBot, h, x, y, z, color, rx = 0, ry = 0, rz = 0, seg = 16, open = false, pre = null) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
  const m = makeMat(x, y, z, rx, ry, rz);
  if (pre) m.premultiply(pre);
  B.add(mat, g, color, m);
}
function addSphere(B, mat, r, x, y, z, color, sx = 1, sy = 1, sz = 1, ws = 14, hs = 10, pre = null) {
  const g = new THREE.SphereGeometry(r, ws, hs);
  const m = makeMat(x, y, z, 0, 0, 0, sx, sy, sz);
  if (pre) m.premultiply(pre);
  B.add(mat, g, color, m);
}
function addTorus(B, mat, R, tube, x, y, z, color, rx = 0, ry = 0, rz = 0, arc = TAU, rseg = 10, tseg = 24, pre = null) {
  const g = new THREE.TorusGeometry(R, tube, rseg, tseg, arc);
  const m = makeMat(x, y, z, rx, ry, rz);
  if (pre) m.premultiply(pre);
  B.add(mat, g, color, m);
}
function addLathe(B, mat, points, x, y, z, color, rx = 0, ry = 0, rz = 0, seg = 20, pre = null) {
  const g = new THREE.LatheGeometry(points.map((p) => new THREE.Vector2(p[0], p[1])), seg);
  const m = makeMat(x, y, z, rx, ry, rz);
  if (pre) m.premultiply(pre);
  B.add(mat, g, color, m);
}
function addTube(B, mat, curve, radius, x, y, z, color, seg = 20, rseg = 8, pre = null, closed = false) {
  const g = new THREE.TubeGeometry(curve, seg, radius, rseg, closed);
  const m = makeMat(x, y, z);
  if (pre) m.premultiply(pre);
  B.add(mat, g, color, m);
}

// ---------------------------------------------------------------------------
// Walls: local frame (s = right when facing the wall, y = world y, out = into room)
// ---------------------------------------------------------------------------
const WALL_IDS = ['N', 'S', 'E', 'W'];
function makeWalls() {
  const defs = {
    N: { t: [1, 0, 0], o: [0, 0, -HALF] },
    S: { t: [-1, 0, 0], o: [0, 0, HALF] },
    E: { t: [0, 0, 1], o: [HALF, 0, 0] },
    W: { t: [0, 0, -1], o: [-HALF, 0, 0] },
  };
  const out = {};
  const UP = new THREE.Vector3(0, 1, 0);
  for (const id of WALL_IDS) {
    const d = defs[id];
    const T = new THREE.Vector3(...d.t);
    const N = new THREE.Vector3().crossVectors(T, UP);
    const O = new THREE.Vector3(...d.o);
    const matrix = new THREE.Matrix4().makeBasis(T, UP.clone(), N).setPosition(O);
    out[id] = { id, T, N, O, matrix };
  }
  return out;
}
function wBox(B, mat, wall, s0, s1, y0, y1, o0, o1, color, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(Math.abs(s1 - s0), Math.abs(y1 - y0), Math.abs(o1 - o0));
  const m = makeMat((s0 + s1) / 2, (y0 + y1) / 2, (o0 + o1) / 2, rx, ry, rz);
  m.premultiply(wall.matrix);
  B.add(mat, g, color, m);
}
function wMat(wall, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const m = makeMat(x, y, z, rx, ry, rz, sx, sy, sz);
  m.premultiply(wall.matrix);
  return m;
}
// Convert wall-local (s, y, out) point to world
function wPoint(wall, s, y, out) {
  return new THREE.Vector3(s, y, out).applyMatrix4(wall.matrix);
}

// ===========================================================================
// Canvas texture factories
// ===========================================================================

// --- tabletop: radial walnut marquetry with brass inlay rings ---------------
function texTable() {
  return makeTex(1024, 1024, (g, W, H) => {
    const cx = W / 2, cy = H / 2, R = W / 2, rnd = rng(101);
    g.fillStyle = '#1a0c06'; g.fillRect(0, 0, W, H);
    const wedges = 24;
    for (let i = 0; i < wedges; i++) {
      const a0 = (i / wedges) * TAU - Math.PI / 2, a1 = ((i + 1) / wedges) * TAU - Math.PI / 2;
      g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, a0, a1); g.closePath();
      const grd = g.createRadialGradient(cx, cy, R * 0.04, cx, cy, R);
      const light = i % 2 === 0;
      grd.addColorStop(0, light ? '#74421f' : '#5d331a');
      grd.addColorStop(0.5, light ? '#62381c' : '#4d2a15');
      grd.addColorStop(1, light ? '#3f2211' : '#321a0d');
      g.fillStyle = grd; g.fill();
      g.save(); g.clip();
      for (let k = 0; k < 30; k++) {
        const r0 = R * (0.08 + 0.9 * rnd());
        const span = (a1 - a0) * (0.25 + 0.7 * rnd());
        const sa = a0 + (a1 - a0) * rnd();
        g.beginPath(); g.arc(cx, cy, r0, sa, sa + span);
        g.strokeStyle = rnd() > 0.45 ? `rgba(176,112,62,${0.05 + rnd() * 0.09})` : `rgba(18,8,3,${0.08 + rnd() * 0.12})`;
        g.lineWidth = 0.8 + rnd() * 2.4; g.stroke();
      }
      g.restore();
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R);
      g.strokeStyle = 'rgba(14,6,3,0.45)'; g.lineWidth = 1.6; g.stroke();
    }
    g.save(); g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.clip();
    for (let k = 0; k < 160; k++) {
      const r = R * (0.12 + 0.86 * rnd()); const a = rnd() * TAU; const span = 0.08 + rnd() * 0.5;
      g.beginPath(); g.arc(cx, cy, r, a, a + span);
      g.strokeStyle = rnd() > 0.5 ? 'rgba(200,132,74,0.06)' : 'rgba(12,5,2,0.10)';
      g.lineWidth = 1 + rnd() * 3; g.stroke();
    }
    g.restore();
    const ring = (r, w, style) => { g.beginPath(); g.arc(cx, cy, R * r, 0, TAU); g.strokeStyle = style; g.lineWidth = w; g.stroke(); };
    ring(0.975, 46, '#1c0e08');
    ring(0.948, 5, '#bd944e');
    ring(0.936, 2, 'rgba(232,196,120,0.55)');
    ring(0.90, 14, '#28140b');
    ring(0.885, 3, 'rgba(202,160,90,0.55)');
    ring(0.55, 3, 'rgba(206,166,98,0.28)');
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * TAU;
      const r = R * 0.961;
      g.save(); g.translate(cx + Math.cos(a) * r, cy + Math.sin(a) * r); g.rotate(a + Math.PI / 4);
      g.fillStyle = 'rgba(212,170,92,0.6)'; g.fillRect(-5, -5, 10, 10);
      g.restore();
    }
    // central compass-rose inlay (mostly hidden by the stand, visible in top shots)
    g.save(); g.translate(cx, cy);
    const Rc = R * 0.20;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU; const long = i % 2 === 0; const rr = long ? Rc : Rc * 0.62;
      g.beginPath(); g.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
      g.lineTo(Math.cos(a + 0.14) * Rc * 0.16, Math.sin(a + 0.14) * Rc * 0.16);
      g.lineTo(Math.cos(a - 0.14) * Rc * 0.16, Math.sin(a - 0.14) * Rc * 0.16); g.closePath();
      g.fillStyle = long ? 'rgba(206,164,88,0.78)' : 'rgba(112,80,42,0.85)'; g.fill();
    }
    g.beginPath(); g.arc(0, 0, Rc * 0.86, 0, TAU); g.strokeStyle = 'rgba(206,164,88,0.62)'; g.lineWidth = 4; g.stroke();
    g.beginPath(); g.arc(0, 0, Rc * 0.22, 0, TAU); g.fillStyle = '#d6b067'; g.fill();
    g.restore();
    const vg = g.createRadialGradient(cx, cy, R * 0.45, cx, cy, R);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(0.82, 'rgba(8,4,2,0.22)'); vg.addColorStop(1, 'rgba(4,2,1,0.6)');
    g.fillStyle = vg; g.fillRect(0, 0, W, H);
  });
}

// --- floor planks -----------------------------------------------------------
function texFloor() {
  return makeTex(512, 512, (g, W, H) => {
    const rows = 8, rh = H / rows, rnd = rng(202);
    const pal = ['#3a2316', '#33200f', '#402718', '#2e1b10', '#45301b', '#372014'];
    g.fillStyle = '#150c07'; g.fillRect(0, 0, W, H);
    for (let r = 0; r < rows; r++) {
      const y = r * rh;
      const off = r % 2 === 0 ? 0 : W / 4;
      for (let c = -1; c < 2; c++) {
        const x0 = off + c * (W / 2), x1 = x0 + W / 2;
        if (x1 <= 0 || x0 >= W) continue;
        const baseHex = parseInt(pal[Math.floor(rnd() * pal.length)].slice(1), 16);
        const grd = g.createLinearGradient(0, y, 0, y + rh);
        grd.addColorStop(0, cssShade(baseHex, 0.86)); grd.addColorStop(0.45, cssShade(baseHex, 1.14)); grd.addColorStop(1, cssShade(baseHex, 0.82));
        g.fillStyle = grd;
        for (const dx of [0, -W, W]) g.fillRect(x0 + dx + 1.5, y + 1.5, W / 2 - 3, rh - 3);
        for (let k = 0; k < 16; k++) {
          const gy = y + 4 + rnd() * (rh - 8);
          const gx = x0 + rnd() * (W / 2 - 30);
          const gl = 20 + rnd() * 80;
          g.strokeStyle = rnd() > 0.5 ? 'rgba(190,130,75,0.10)' : 'rgba(10,5,2,0.25)';
          g.lineWidth = 0.8 + rnd() * 1.8;
          for (const dx of [0, -W, W]) {
            g.beginPath(); g.moveTo(gx + dx, gy);
            g.bezierCurveTo(gx + dx + gl * 0.3, gy + (rnd() - 0.5) * 4, gx + dx + gl * 0.7, gy + (rnd() - 0.5) * 4, gx + dx + gl, gy + (rnd() - 0.5) * 3);
            g.stroke();
          }
        }
        g.fillStyle = 'rgba(10,5,3,0.8)';
        for (const dx of [0, -W, W]) g.fillRect(x0 + dx - 1, y, 2.5, rh);
      }
      g.fillStyle = 'rgba(8,4,2,0.85)'; g.fillRect(0, y - 1, W, 2.5);
    }
  }, { repeat: true });
}

// --- damask wallpaper -------------------------------------------------------
function texWallpaper() {
  return makeTex(512, 512, (g, W, H) => {
    g.fillStyle = '#1c3732'; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 16; i++) {
      g.fillStyle = i % 2 ? 'rgba(6,14,13,0.18)' : 'rgba(90,128,112,0.045)';
      g.fillRect(i * 32, 0, 32, H);
    }
    const cell = 128;
    const motif = (x, y, s) => {
      g.save(); g.translate(x, y); g.scale(s, s);
      g.strokeStyle = 'rgba(120,152,132,0.20)'; g.lineWidth = 2.4;
      g.beginPath(); g.moveTo(0, -46); g.bezierCurveTo(26, -28, 26, -4, 0, 10); g.bezierCurveTo(-26, -4, -26, -28, 0, -46); g.stroke();
      g.beginPath(); g.moveTo(0, 46); g.bezierCurveTo(26, 28, 26, 4, 0, -10); g.bezierCurveTo(-26, 4, -26, 28, 0, 46); g.stroke();
      g.fillStyle = 'rgba(72,108,94,0.55)';
      for (let k = 0; k < 5; k++) {
        const a = -Math.PI / 2 + (k - 2) * 0.42;
        g.save(); g.rotate(a + Math.PI / 2); g.beginPath(); g.ellipse(0, -12, 4.2, 12 + (k === 2 ? 6 : 0), 0, 0, TAU); g.fill(); g.restore();
      }
      g.fillStyle = 'rgba(136,158,120,0.34)';
      g.beginPath(); g.ellipse(0, 8, 3.6, 11, 0, 0, TAU); g.fill();
      g.strokeStyle = 'rgba(96,132,114,0.45)'; g.lineWidth = 2.2; g.lineCap = 'round';
      g.beginPath(); g.arc(-12, 22, 6.5, 0.2, Math.PI * 1.4); g.stroke();
      g.save(); g.scale(-1, 1); g.beginPath(); g.arc(-12, 22, 6.5, 0.2, Math.PI * 1.4); g.stroke(); g.restore();
      g.restore();
    };
    for (let row = -1; row < 7; row++) {
      for (let col = -1; col < 6; col++) {
        const x = col * cell + (row % 2 ? cell / 2 : 0);
        const y = row * cell * 0.75 + 40;
        motif(x, y, 0.9);
        g.fillStyle = 'rgba(168,150,94,0.26)';
        g.save(); g.translate(x + cell * 0.25, y + cell * 0.37); g.rotate(Math.PI / 4); g.fillRect(-2.6, -2.6, 5.2, 5.2); g.restore();
      }
    }
    const rnd = rng(303);
    for (let i = 0; i < 2400; i++) { g.fillStyle = rnd() > 0.5 ? 'rgba(0,0,0,0.055)' : 'rgba(180,200,185,0.03)'; g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 2.5, 1 + rnd() * 2.5); }
  }, { repeat: true });
}

// --- ceiling plaster --------------------------------------------------------
function texCeiling() {
  return makeTex(512, 512, (g, W, H) => {
    g.fillStyle = '#4a3627'; g.fillRect(0, 0, W, H);
    const rnd = rng(606);
    for (let i = 0; i < 90; i++) {
      const x = rnd() * W, y = rnd() * H, r = 20 + rnd() * 90;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      const light = rnd() > 0.5;
      gr.addColorStop(0, light ? 'rgba(120,92,66,0.16)' : 'rgba(22,14,9,0.20)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    for (let i = 0; i < 1800; i++) { g.fillStyle = rnd() > 0.5 ? 'rgba(0,0,0,0.06)' : 'rgba(200,170,130,0.04)'; g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 3, 1 + rnd() * 3); }
  }, { repeat: true });
}

// --- oriental rug -----------------------------------------------------------
function texRug() {
  return makeTex(1024, 768, (g, W, H) => {
    const rnd = rng(404);
    const rect = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
    const drawRosette = (x, y, r, petals, c1, c2, c3) => {
      g.save(); g.translate(x, y);
      for (let i = 0; i < petals; i++) {
        g.save(); g.rotate((i / petals) * TAU);
        g.fillStyle = c1; g.beginPath(); g.ellipse(0, -r * 0.62, r * 0.27, r * 0.5, 0, 0, TAU); g.fill();
        g.restore();
      }
      g.fillStyle = c2; g.beginPath(); g.arc(0, 0, r * 0.36, 0, TAU); g.fill();
      g.fillStyle = c3; g.beginPath(); g.arc(0, 0, r * 0.16, 0, TAU); g.fill();
      g.restore();
    };
    rect(0, 0, W, H, '#24100f');
    rect(10, 10, W - 20, H - 20, '#7b5a2b');
    rect(18, 18, W - 36, H - 36, '#16253c');
    rect(30, 30, W - 60, H - 60, '#c39a55');
    rect(36, 36, W - 72, H - 72, '#46141a');
    rect(44, 44, W - 88, H - 88, '#13233a');
    const bc = 82;
    for (let x = 96; x <= W - 96; x += 86) {
      drawRosette(x, bc, 22, 8, '#b98944', '#7a2a22', '#e0c488');
      drawRosette(x, H - bc, 22, 8, '#b98944', '#7a2a22', '#e0c488');
      for (const yy of [bc, H - bc]) {
        g.fillStyle = '#2a5a52';
        g.beginPath(); g.ellipse(x + 43, yy, 17, 7, 0, 0, TAU); g.fill();
        g.fillStyle = '#c39a55';
        g.beginPath(); g.arc(x + 43, yy + 13, 4, 0, TAU); g.fill();
      }
    }
    for (let y = 168; y <= H - 168; y += 86) {
      drawRosette(bc, y, 22, 8, '#b98944', '#7a2a22', '#e0c488');
      drawRosette(W - bc, y, 22, 8, '#b98944', '#7a2a22', '#e0c488');
      for (const xx of [bc, W - bc]) {
        g.fillStyle = '#2a5a52';
        g.beginPath(); g.ellipse(xx, y + 43, 7, 17, 0, 0, TAU); g.fill();
        g.fillStyle = '#c39a55';
        g.beginPath(); g.arc(xx + 13, y + 43, 4, 0, TAU); g.fill();
      }
    }
    for (const [x, y] of [[bc, bc], [W - bc, bc], [bc, H - bc], [W - bc, H - bc]]) drawRosette(x, y, 30, 12, '#c39a55', '#2f5a52', '#e6cc92');
    rect(120, 120, W - 240, 16, '#c39a55');
    rect(136, 136, W - 272, 8, '#2a5a52');
    rect(144, 144, W - 288, 9, '#13233a');
    // field
    rect(153, 153, W - 306, H - 306, '#5a1a1f');
    g.save(); g.beginPath(); g.rect(153, 153, W - 306, H - 306); g.clip();
    g.strokeStyle = 'rgba(28,11,13,0.38)'; g.lineWidth = 2;
    for (let d = -H; d < W + H; d += 64) {
      g.beginPath(); g.moveTo(d, 153); g.lineTo(d + (H - 306), H - 153); g.stroke();
      g.beginPath(); g.moveTo(d, 153); g.lineTo(d - (H - 306), H - 153); g.stroke();
    }
    for (let gy = 0; gy <= 9; gy++) {
      for (let gx = 0; gx <= 13; gx++) {
        const x = 200 + gx * 62 + (gy % 2) * 31, y = 190 + gy * 52;
        drawRosette(x, y, 11, 4, 'rgba(200,160,90,0.62)', 'rgba(42,90,82,0.9)', 'rgba(222,194,134,0.82)');
      }
    }
    // corner spandrels
    const spandrel = (cx, cy, a0, a1) => {
      g.save();
      g.beginPath(); g.ellipse(cx, cy, 250, 185, 0, a0, a1); g.lineTo(cx, cy); g.closePath();
      g.fillStyle = '#152640'; g.fill();
      g.strokeStyle = '#c39a55'; g.lineWidth = 6; g.stroke();
      g.beginPath(); g.ellipse(cx, cy, 165, 122, 0, a0, a1); g.lineTo(cx, cy); g.closePath();
      g.fillStyle = '#22403c'; g.fill();
      g.strokeStyle = 'rgba(195,154,85,0.7)'; g.lineWidth = 3; g.stroke();
      g.restore();
      const dx = Math.cos((a0 + a1) / 2), dy = Math.sin((a0 + a1) / 2);
      drawRosette(cx + dx * 95, cy + dy * 70, 22, 8, '#c39a55', '#7a2a22', '#e0c488');
    };
    spandrel(153, 153, 0, Math.PI / 2);
    spandrel(W - 153, 153, Math.PI / 2, Math.PI);
    spandrel(W - 153, H - 153, Math.PI, Math.PI * 1.5);
    spandrel(153, H - 153, Math.PI * 1.5, TAU);
    // central medallion
    const mx = W / 2, my = H / 2;
    const lozenge = (hw, hh, fill, stroke, lw) => {
      g.beginPath(); g.moveTo(mx, my - hh); g.lineTo(mx + hw, my); g.lineTo(mx, my + hh); g.lineTo(mx - hw, my); g.closePath();
      if (fill) { g.fillStyle = fill; g.fill(); }
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw; g.stroke(); }
    };
    lozenge(330, 250, null, '#c39a55', 10);
    lozenge(305, 226, '#152640', '#c39a55', 6);
    lozenge(250, 180, '#22403c', '#c39a55', 5);
    lozenge(190, 132, '#6b2026', '#c39a55', 4);
    drawRosette(mx, my, 92, 16, '#c39a55', '#2f5a52', '#e6cc92');
    drawRosette(mx, my, 36, 8, '#b98944', '#7a2a22', '#f0d69c');
    for (const [dx, dy] of [[0, -1], [0, 1], [1, 0], [-1, 0]]) {
      drawRosette(mx + dx * 265, my + dy * 190, 24, 8, '#c39a55', '#2f5a52', '#e6cc92');
    }
    // small pendants
    for (const sy of [-1, 1]) lozenge(46, 70, '#152640', '#c39a55', 4);
    g.restore();
    // weave noise & vignette
    for (let i = 0; i < 4200; i++) {
      const x = rnd() * W, y = rnd() * H;
      g.fillStyle = rnd() > 0.5 ? 'rgba(0,0,0,0.06)' : 'rgba(255,230,190,0.035)';
      g.fillRect(x, y, 1 + rnd() * 3, 1);
    }
    const vg = g.createRadialGradient(W / 2, H / 2, H * 0.25, W / 2, H / 2, W * 0.62);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(0.75, 'rgba(10,5,4,0.16)'); vg.addColorStop(1, 'rgba(6,3,2,0.5)');
    g.fillStyle = vg; g.fillRect(0, 0, W, H);
  });
}

// --- dusk sky seen through the tall window ---------------------------------
function texSky() {
  return makeTex(768, 1152, (g, W, H) => {
    const rnd = rng(505);
    const grd = g.createLinearGradient(0, 0, 0, H);
    grd.addColorStop(0.0, '#14122c');
    grd.addColorStop(0.18, '#231c44');
    grd.addColorStop(0.34, '#432b5a');
    grd.addColorStop(0.48, '#783862');
    grd.addColorStop(0.58, '#b5525c');
    grd.addColorStop(0.655, '#de7b52');
    grd.addColorStop(0.70, '#f2a75d');
    grd.addColorStop(0.735, '#f8ca82');
    grd.addColorStop(0.765, '#dc8d58');
    grd.addColorStop(0.82, '#7c4450');
    grd.addColorStop(1.0, '#261c2c');
    g.fillStyle = grd; g.fillRect(0, 0, W, H);

    // stars
    for (let i = 0; i < 170; i++) {
      const x = rnd() * W, y = rnd() * H * 0.40;
      const a = 0.18 + rnd() * 0.62; const r = 0.5 + rnd() * 1.5;
      g.fillStyle = `rgba(255,236,212,${a})`; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    }
    // large warm glow + sun low over the horizon
    const sx = W * 0.60, sy = H * 0.735;
    const glow = g.createRadialGradient(sx, sy, 0, sx, sy, W * 0.66);
    glow.addColorStop(0, 'rgba(255,240,190,0.98)');
    glow.addColorStop(0.07, 'rgba(255,214,136,0.9)');
    glow.addColorStop(0.2, 'rgba(255,164,98,0.52)');
    glow.addColorStop(0.48, 'rgba(232,104,92,0.2)');
    glow.addColorStop(1, 'rgba(120,50,90,0)');
    g.fillStyle = glow; g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(255,246,214,0.98)'; g.beginPath(); g.arc(sx, sy, 32, 0, TAU); g.fill();

    // soft cloud builder: dark violet body with warm lit underside
    const cloud = (cx, cy, cw, ch, dark, lit, n = 26, alpha = 0.8, litAlpha = 0.55) => {
      for (let i = 0; i < n; i++) {
        const x = cx + (rnd() - 0.5) * cw;
        const y = cy + (rnd() - 0.5) * ch * 0.55;
        const rx = cw * (0.10 + rnd() * 0.17), ry = ch * (0.20 + rnd() * 0.26);
        const gr = g.createRadialGradient(x, y, 0, x, y, rx);
        gr.addColorStop(0, hexToRgba(dark, alpha));
        gr.addColorStop(0.55, hexToRgba(dark, alpha * 0.55));
        gr.addColorStop(1, hexToRgba(dark, 0));
        g.save(); g.translate(x, y); g.scale(1, ry / rx); g.translate(-x, -y);
        g.fillStyle = gr; g.beginPath(); g.arc(x, y, rx, 0, TAU); g.fill(); g.restore();
      }
      for (let i = 0; i < n; i++) {
        const x = cx + (rnd() - 0.5) * cw * 0.95;
        const y = cy + ch * 0.17 + (rnd() - 0.5) * ch * 0.3;
        const rx = cw * (0.08 + rnd() * 0.14), ry = ch * (0.10 + rnd() * 0.15);
        const gr = g.createRadialGradient(x, y + ry * 0.25, 0, x, y, rx);
        gr.addColorStop(0, hexToRgba(lit, litAlpha));
        gr.addColorStop(0.6, hexToRgba(lit, litAlpha * 0.45));
        gr.addColorStop(1, hexToRgba(lit, 0));
        g.save(); g.translate(x, y); g.scale(1, ry / rx); g.translate(-x, -y);
        g.fillStyle = gr; g.beginPath(); g.arc(x, y, rx, 0, TAU); g.fill(); g.restore();
      }
    };
    // high wispy clouds
    cloud(W * 0.26, H * 0.20, 330, 54, 0x2f2548, 0xb55d86, 22, 0.6, 0.4);
    cloud(W * 0.72, H * 0.27, 360, 50, 0x33264c, 0xd07086, 22, 0.62, 0.45);
    cloud(W * 0.45, H * 0.37, 420, 64, 0x3a2a52, 0xe68886, 26, 0.7, 0.5);
    cloud(W * 0.12, H * 0.42, 260, 58, 0x38284e, 0xd97580, 18, 0.68, 0.45);
    cloud(W * 0.88, H * 0.45, 280, 60, 0x34264c, 0xe27c7a, 18, 0.68, 0.5);
    // dramatic mid-level banks with fiery undersides
    cloud(W * 0.30, H * 0.53, 430, 78, 0x3d2a4e, 0xf79a76, 30, 0.82, 0.58);
    cloud(W * 0.76, H * 0.545, 400, 82, 0x37274a, 0xffa678, 28, 0.82, 0.62);
    cloud(W * 0.52, H * 0.60, 480, 70, 0x4a2c50, 0xffbf7e, 30, 0.8, 0.62);
    cloud(W * 0.12, H * 0.63, 300, 58, 0x452a4c, 0xffb074, 22, 0.8, 0.6);
    cloud(W * 0.92, H * 0.655, 280, 52, 0x40284a, 0xffb87c, 20, 0.78, 0.6);
    // thin bright horizon streaks
    cloud(W * 0.42, H * 0.69, 520, 34, 0x7a3b4e, 0xffd896, 24, 0.62, 0.62);
    cloud(W * 0.72, H * 0.705, 380, 28, 0x8a4650, 0xffe0a4, 20, 0.55, 0.6);

    // birds
    g.strokeStyle = 'rgba(40,24,50,0.75)'; g.lineWidth = 2.2; g.lineCap = 'round';
    for (const [bx, by, bs] of [[0.22, 0.50, 11], [0.27, 0.535, 9], [0.31, 0.49, 8], [0.70, 0.40, 9], [0.75, 0.425, 7]]) {
      const x = bx * W, y = by * H;
      g.beginPath(); g.moveTo(x - bs, y - bs * 0.35); g.quadraticCurveTo(x - bs * 0.4, y - bs * 0.55, x, y); g.quadraticCurveTo(x + bs * 0.4, y - bs * 0.55, x + bs, y - bs * 0.35); g.stroke();
    }

    // --- distant landscape silhouettes -------------------------------------
    // far hills
    const hill = (yBase, amp, color, seed) => {
      const r2 = rng(seed);
      g.fillStyle = color; g.beginPath(); g.moveTo(0, H);
      g.lineTo(0, yBase);
      let y = yBase;
      for (let x = 0; x <= W; x += 26) { y = yBase + Math.sin(x * 0.011 + seed) * amp * 0.5 + (r2() - 0.5) * amp; g.lineTo(x, y); }
      g.lineTo(W, H); g.closePath(); g.fill();
    };
    hill(H * 0.765, 16, '#4c2f4c', 3);
    hill(H * 0.785, 13, '#37243f', 7);
    // village roofs & trees
    const baseY = H * 0.80;
    const tree = (x, y, s, col) => {
      g.fillStyle = col;
      for (let k = 0; k < 6; k++) { g.beginPath(); g.arc(x + (rnd() - 0.5) * s * 1.5, y - rnd() * s * 1.7, s * (0.45 + rnd() * 0.42), 0, TAU); g.fill(); }
      g.fillRect(x - s * 0.12, y - s * 0.2, s * 0.24, s * 1.0);
    };
    const house = (x, y, w, h, roofH, col, roofCol, lit) => {
      g.fillStyle = col; g.fillRect(x - w / 2, y - h, w, h);
      g.fillStyle = roofCol;
      g.beginPath(); g.moveTo(x - w / 2 - 4, y - h); g.lineTo(x, y - h - roofH); g.lineTo(x + w / 2 + 4, y - h); g.closePath(); g.fill();
      if (rnd() > 0.4) { g.fillStyle = col; g.fillRect(x + w * 0.24, y - h - roofH * 1.05, w * 0.14, roofH * 0.95); }
      if (lit) { g.fillStyle = 'rgba(255,196,110,0.95)'; g.fillRect(x - w * 0.22, y - h * 0.7, w * 0.16, h * 0.2); if (rnd() > 0.5) g.fillRect(x + w * 0.08, y - h * 0.7, w * 0.16, h * 0.2); }
    };
    // row of silhouettes
    for (let i = 0; i < 26; i++) { const x = rnd() * W; tree(x, baseY + 20 + rnd() * 26, 12 + rnd() * 15, i % 3 ? '#251b33' : '#1c1529'); }
    const roofs = [
      [40, 0.86, 48, 34, 25], [120, 0.885, 60, 42, 28], [196, 0.87, 40, 30, 22],
      [330, 0.895, 56, 38, 26], [395, 0.88, 36, 26, 18], [500, 0.875, 62, 44, 30],
      [585, 0.90, 44, 32, 22], [660, 0.88, 54, 36, 26], [730, 0.895, 42, 30, 20],
    ];
    for (const [x, fy, w, h, rh] of roofs) {
      const col = '#1a1428', roof = '#120f1e';
      house(x, H * fy + 46, w, h + 20, rh, col, roof, true);
    }
    // church / clock tower silhouette with spire
    {
      const x = 446, y = H * 0.90 + 44;
      g.fillStyle = '#181327'; g.fillRect(x - 26, y - 150, 52, 180);
      g.fillStyle = '#120f1e'; g.beginPath(); g.moveTo(x - 30, y - 148); g.lineTo(x, y - 245); g.lineTo(x + 30, y - 148); g.closePath(); g.fill();
      g.fillStyle = 'rgba(255,200,120,0.95)'; g.beginPath(); g.arc(x, y - 118, 12, 0, TAU); g.fill();
      g.fillStyle = '#181327'; g.beginPath(); g.arc(x, y - 118, 9, 0, TAU); g.fill();
      g.strokeStyle = '#181327'; g.lineWidth = 3; g.beginPath(); g.moveTo(x, y - 118); g.lineTo(x, y - 125); g.moveTo(x, y - 118); g.lineTo(x + 5, y - 115); g.stroke();
    }
    // windmill silhouette on the right hill
    {
      const x = 628, y = H * 0.865 + 40;
      g.fillStyle = '#1a1428'; g.beginPath(); g.moveTo(x - 18, y); g.lineTo(x - 11, y - 95); g.lineTo(x + 11, y - 95); g.lineTo(x + 18, y); g.closePath(); g.fill();
      g.fillStyle = '#120f1e'; g.beginPath(); g.moveTo(x - 16, y - 95); g.lineTo(x, y - 118); g.lineTo(x + 16, y - 95); g.closePath(); g.fill();
      g.save(); g.translate(x, y - 98); g.rotate(0.5);
      for (let k = 0; k < 4; k++) { g.rotate(Math.PI / 2); g.fillRect(-4, 0, 8, 74); g.fillStyle = '#120f1e'; g.fillRect(-2, 8, 20, 54); }
      g.restore();
    }
    // tiny distant lighthouse on left hill with warm beam
    {
      const x = 86, y = H * 0.80 + 34;
      g.fillStyle = '#1d1730'; g.beginPath(); g.moveTo(x - 7, y); g.lineTo(x - 4, y - 46); g.lineTo(x + 4, y - 46); g.lineTo(x + 7, y); g.closePath(); g.fill();
      g.fillStyle = 'rgba(255,214,140,0.95)'; g.fillRect(x - 4, y - 56, 8, 10);
      const beam = g.createLinearGradient(x, y - 51, x + 120, y - 70);
      beam.addColorStop(0, 'rgba(255,224,160,0.65)'); beam.addColorStop(1, 'rgba(255,224,160,0)');
      g.fillStyle = beam; g.beginPath(); g.moveTo(x + 4, y - 56); g.lineTo(x + 130, y - 82); g.lineTo(x + 130, y - 58); g.lineTo(x + 4, y - 46); g.closePath(); g.fill();
    }
    // near foreground trees / rooftops (darkest)
    for (let i = 0; i < 18; i++) {
      const x = rnd() * W; tree(x, H * 0.945 + rnd() * 30, 20 + rnd() * 22, '#100d1a');
    }
    house(-10, H * 0.975, 150, 110, 46, '#0e0b17', '#0a0812', false);
    house(W + 20, H * 0.985, 170, 120, 50, '#0e0b17', '#0a0812', false);
    // light haze over horizon + subtle grain
    const haze = g.createLinearGradient(0, H * 0.66, 0, H * 0.86);
    haze.addColorStop(0, 'rgba(255,196,130,0.22)'); haze.addColorStop(0.45, 'rgba(255,150,100,0.10)'); haze.addColorStop(1, 'rgba(60,30,50,0)');
    g.fillStyle = haze; g.fillRect(0, H * 0.64, W, H * 0.24);
    for (let i = 0; i < 3500; i++) {
      g.fillStyle = rnd() > 0.5 ? 'rgba(0,0,0,0.045)' : 'rgba(255,230,200,0.03)';
      g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 2, 1 + rnd() * 2);
    }
  });
}

// --- rectangular cream fringe/edge for the rug, beam gradients, glows ------
function texGlow() {
  return makeTex(128, 128, (g, W, H) => {
    const gr = g.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.18, 'rgba(255,236,200,0.85)');
    gr.addColorStop(0.45, 'rgba(255,190,120,0.32)');
    gr.addColorStop(0.75, 'rgba(255,150,80,0.08)');
    gr.addColorStop(1, 'rgba(255,140,70,0)');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
  });
}
function texMote() {
  return makeTex(64, 64, (g, W, H) => {
    const gr = g.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W / 2);
    gr.addColorStop(0, 'rgba(255,240,214,1)');
    gr.addColorStop(0.35, 'rgba(255,218,160,0.6)');
    gr.addColorStop(1, 'rgba(255,200,130,0)');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
  });
}
function texShadow() {
  return makeTex(128, 128, (g, W, H) => {
    const gr = g.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W / 2);
    gr.addColorStop(0, 'rgba(0,0,0,0.85)');
    gr.addColorStop(0.45, 'rgba(0,0,0,0.5)');
    gr.addColorStop(0.78, 'rgba(0,0,0,0.14)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
  });
}
function texSheer() {
  return makeTex(128, 256, (g, W, H) => {
    g.clearRect(0, 0, W, H);
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, 'rgba(255,226,190,0.72)');
    gr.addColorStop(0.55, 'rgba(255,214,170,0.5)');
    gr.addColorStop(1, 'rgba(255,200,150,0.28)');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    // vertical pleats
    for (let x = 0; x < W; x++) {
      const a = 0.22 + 0.3 * Math.pow(Math.abs(Math.sin(x / W * Math.PI * 7)), 1.4);
      g.fillStyle = `rgba(60,30,20,${a * 0.55})`;
      if (Math.sin(x / W * Math.PI * 14 + 0.6) < -0.2) g.fillRect(x, 0, 1, H);
      g.fillStyle = `rgba(255,244,220,${0.10 + a * 0.16})`;
      if (Math.sin(x / W * Math.PI * 14) > 0.55) g.fillRect(x, 0, 1, H);
    }
    // soften edges
    const side = g.createLinearGradient(0, 0, W, 0);
    side.addColorStop(0, 'rgba(0,0,0,0)'); side.addColorStop(0.08, 'rgba(0,0,0,1)'); side.addColorStop(0.92, 'rgba(0,0,0,1)'); side.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalCompositeOperation = 'destination-in';
    g.fillStyle = side; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'source-over';
  });
}
function texBeam() {
  return makeTex(256, 128, (g, W, H) => {
    g.clearRect(0, 0, W, H);
    const img = g.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const u = x / (W - 1), v = y / (H - 1);
        // fades toward the far end (u -> 1), soft top/bottom edges, brighter near window end
        const edge = Math.pow(Math.sin(Math.PI * v), 1.6);
        const along = Math.pow(1 - u, 1.25) * (0.3 + 0.7 * Math.pow(u + 0.15, 0.35));
        const a = clamp(edge * along, 0, 1);
        const i = (y * W + x) * 4;
        img.data[i] = 255; img.data[i + 1] = 208; img.data[i + 2] = 150; img.data[i + 3] = Math.round(a * 255);
      }
    }
    g.putImageData(img, 0, 0);
  }, { aniso: 4 });
}

// --- shelf book spine atlas: 4x4 cells (16 designs) -------------------------
// Each 256px cell: [4..180] = decorated spine face, [198..247] = plain leather for other faces.
function texSpineAtlas() {
  const designs = [
    { base: '#7a1f26', bands: [30, 78, 178, 226], style: 0, label: 'TIDES' },
    { base: '#1f4034', bands: [34, 86, 170, 222], style: 1, label: 'MARE' },
    { base: '#1b2c4c', bands: [28, 74, 182, 228], style: 2, label: 'STARS' },
    { base: '#1d4650', bands: [36, 90, 166, 220], style: 3, label: null },
    { base: '#a9772e', bands: [32, 84, 172, 224], style: 1, label: 'ATLAS' },
    { base: '#8a6238', bands: [30, 76, 180, 226], style: 0, label: null },
    { base: '#3e2618', bands: [34, 88, 168, 222], style: 2, label: 'VOL. II' },
    { base: '#47233e', bands: [30, 80, 176, 226], style: 3, label: null },
    { base: '#38414f', bands: [32, 86, 170, 224], style: 0, label: 'ASTRUM' },
    { base: '#4d1616', bands: [30, 78, 178, 226], style: 1, label: '航海' },
    { base: '#4b4a22', bands: [34, 88, 168, 222], style: 2, label: 'OCEAN' },
    { base: '#cbb58a', bands: [32, 84, 172, 224], style: 3, label: null, vellum: true },
    { base: '#1d1a18', bands: [30, 78, 178, 226], style: 1, label: 'TIDES' },
    { base: '#8c4526', bands: [34, 86, 170, 222], style: 0, label: null },
    { base: '#3f5a6e', bands: [30, 80, 176, 224], style: 2, label: 'LUNAR' },
    { base: '#5a1420', bands: [32, 84, 172, 224], style: 3, label: '瓶中' },
  ];
  return makeTex(1024, 1024, (g, W, H) => {
    const rnd = rng(808);
    const CS = 256;
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const d = designs[row * 4 + col];
        const x0 = col * CS, y0 = row * CS;
        const hex = parseInt(d.base.slice(1), 16);
        const gold = d.vellum ? '#4a3524' : (d.style % 2 ? '#e6c06c' : '#d6ab58');
        // plain leather base for the whole cell
        const lg = g.createLinearGradient(x0, y0, x0, y0 + CS);
        lg.addColorStop(0, cssShade(hex, 0.8)); lg.addColorStop(0.5, d.base); lg.addColorStop(1, cssShade(hex, 0.68));
        g.fillStyle = lg; g.fillRect(x0, y0, CS, CS);
        // spine region with rounded shading
        const sx0 = x0 + 6, sx1 = x0 + 178, sy0 = y0 + 4, sy1 = y0 + CS - 4;
        g.save(); g.beginPath(); g.rect(sx0, sy0, sx1 - sx0, sy1 - sy0); g.clip();
        const sg = g.createLinearGradient(sx0, 0, sx1, 0);
        sg.addColorStop(0, cssShade(hex, 0.62)); sg.addColorStop(0.16, cssShade(hex, 1.08));
        sg.addColorStop(0.5, d.base); sg.addColorStop(0.84, cssShade(hex, 0.84)); sg.addColorStop(1, cssShade(hex, 0.58));
        g.fillStyle = sg; g.fillRect(x0, y0, CS, CS);
        // raised bands
        for (const by of d.bands) {
          const yy = y0 + by;
          g.fillStyle = 'rgba(0,0,0,0.42)'; g.fillRect(sx0, yy - 7, sx1 - sx0, 13);
          g.fillStyle = cssShade(hex, 0.55); g.fillRect(sx0, yy - 5, sx1 - sx0, 10);
          g.fillStyle = 'rgba(255,235,200,0.12)'; g.fillRect(sx0, yy - 5, sx1 - sx0, 2);
          g.fillStyle = gold; g.fillRect(sx0, yy - 8, sx1 - sx0, 2.4); g.fillRect(sx0, yy + 6, sx1 - sx0, 2.4);
        }
        // central compartment
        const c1a = d.bands[1] + 16, c1b = d.bands[2] - 16, cyMid = y0 + (c1a + c1b) / 2;
        const cxMid = (sx0 + sx1) / 2;
        if (d.label) {
          const lab = d.vellum ? '#4a3524' : (d.style === 1 ? '#2a1a12' : d.style === 2 ? '#e8d6ac' : '#1d2a24');
          const lw = 118, lh = Math.min(c1b - c1a - 16, 88);
          g.fillStyle = 'rgba(0,0,0,0.45)'; roundRect(g, cxMid - lw / 2 + 2, cyMid - lh / 2 + 2, lw, lh, 4); g.fill();
          g.fillStyle = lab; roundRect(g, cxMid - lw / 2, cyMid - lh / 2, lw, lh, 4); g.fill();
          g.strokeStyle = d.vellum ? '#7a5a3a' : gold; g.lineWidth = 2.5; roundRect(g, cxMid - lw / 2 + 4, cyMid - lh / 2 + 4, lw - 8, lh - 8, 3); g.stroke();
          g.save(); g.translate(cxMid, cyMid); g.rotate(-Math.PI / 2);
          const isCN = /[\u4e00-\u9fff]/.test(d.label);
          if (isCN) { g.font = `bold 34px ${FONT_CN}`; }
          else { g.font = `bold ${d.label.length > 6 ? 22 : 27}px ${FONT_SERIF}`; }
          if ('letterSpacing' in g) g.letterSpacing = isCN ? '6px' : '2px';
          g.textAlign = 'center'; g.textBaseline = 'middle';
          const tcol = (d.vellum || d.style === 2) ? '#2a1a12' : gold;
          g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillText(d.label, 1.2, 1.2);
          g.fillStyle = tcol; g.fillText(d.label, 0, 0);
          g.restore();
        } else {
          g.strokeStyle = gold; g.lineWidth = 2.4;
          g.beginPath(); g.moveTo(cxMid, cyMid - 26); g.lineTo(cxMid + 30, cyMid); g.lineTo(cxMid, cyMid + 26); g.lineTo(cxMid - 30, cyMid); g.closePath(); g.stroke();
          g.fillStyle = gold; g.beginPath(); g.arc(cxMid, cyMid, 7, 0, TAU); g.fill();
          for (const dx of [-48, 48]) { g.beginPath(); g.arc(cxMid + dx, cyMid, 3.4, 0, TAU); g.fill(); }
          g.strokeStyle = 'rgba(0,0,0,0.4)'; g.lineWidth = 3; g.beginPath(); g.moveTo(cxMid - 46, cyMid + 34); g.lineTo(cxMid + 46, cyMid + 34); g.stroke();
          g.strokeStyle = gold; g.lineWidth = 2; g.beginPath(); g.moveTo(cxMid - 40, cyMid - 34); g.lineTo(cxMid + 40, cyMid - 34); g.stroke();
        }
        for (const yy of [y0 + (d.bands[0] + d.bands[1]) / 2 + 2, y0 + (d.bands[2] + d.bands[3]) / 2 - 2]) {
          g.fillStyle = gold; g.beginPath(); g.arc(cxMid, yy, 4.2, 0, TAU); g.fill();
          for (const dx of [-22, 22]) { g.beginPath(); g.arc(cxMid + dx, yy, 2.4, 0, TAU); g.fill(); }
        }
        g.fillStyle = gold; g.fillRect(sx0, y0 + 12, sx1 - sx0, 2); g.fillRect(sx0, y0 + CS - 14, sx1 - sx0, 2);
        for (let k = 0; k < 26; k++) {
          g.fillStyle = rnd() > 0.5 ? 'rgba(255,230,190,0.07)' : 'rgba(0,0,0,0.10)';
          g.fillRect(sx0 + rnd() * 150, sy0 + rnd() * 240, 2 + rnd() * 22, 1 + rnd() * 3);
        }
        g.restore();
        g.fillStyle = 'rgba(255,235,200,0.06)'; g.fillRect(x0 + 206, y0, 10, CS);
      }
    }
  });
}

// --- hero book atlas: 3 spines + 2 covers (textured faces of the table books)
const HERO_BOOK_RECTS = {
  spineA: [0, 0, 640, 112],       // 航海志 (brown)
  spineB: [0, 118, 640, 230],     // Tides & Stars (navy)
  spineC: [0, 236, 640, 348],     // 瓶中沧海 (green)
  coverB: [0, 366, 500, 746],     // Tides & Stars
  coverC: [512, 366, 1012, 746],  // 瓶中沧海
};
function cssBrighten(c, f) {
  const h = parseInt(c.slice(1), 16);
  return cssShade(h, f);
}
function texHeroBooks() {
  return makeTex(1024, 1024, (g, W, H) => {
    const rnd = rng(909);
    g.fillStyle = '#1c120c'; g.fillRect(0, 0, W, H);
    const leatherBg = (x, y, w, h, hex, dark = 0.62, light = 1.1) => {
      const gr = g.createLinearGradient(x, y, x, y + h);
      gr.addColorStop(0, cssShade(hex, dark)); gr.addColorStop(0.42, cssShade(hex, light)); gr.addColorStop(0.8, cssShade(hex, 0.94)); gr.addColorStop(1, cssShade(hex, dark));
      g.fillStyle = gr; g.fillRect(x, y, w, h);
      for (let i = 0; i < 900; i++) {
        g.fillStyle = rnd() > 0.5 ? 'rgba(255,235,205,0.035)' : 'rgba(0,0,0,0.07)';
        g.fillRect(x + rnd() * w, y + rnd() * h, 1 + rnd() * 4, 1 + rnd() * 2);
      }
    };
    const emboss = (text, x, y, font, color, spacing = '2px', align = 'center') => {
      g.save(); g.font = font; g.textAlign = align; g.textBaseline = 'middle';
      if ('letterSpacing' in g) g.letterSpacing = spacing;
      g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillText(text, x + 1.6, y + 1.8);
      g.fillStyle = color; g.fillText(text, x, y);
      g.restore();
    };
    const star5 = (x, y, r, col) => {
      g.save(); g.translate(x, y); g.beginPath();
      for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5; const rr = i % 2 ? r * 0.42 : r; g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); }
      g.closePath(); g.fillStyle = col; g.fill(); g.restore();
    };

    // ---- spines (640 x 112 each) ----
    const spine = (x0, y0, w, h, hex, title, sub, family, tint) => {
      leatherBg(x0, y0, w, h, hex);
      for (const bx of [x0 + 30, x0 + w - 42]) {
        g.fillStyle = 'rgba(0,0,0,0.4)'; g.fillRect(bx, y0, 12, h);
        g.fillStyle = cssShade(hex, 0.55); g.fillRect(bx + 2, y0, 8, h);
        g.fillStyle = tint; g.fillRect(bx - 4, y0 + 6, 2.6, h - 12); g.fillRect(bx + 14, y0 + 6, 2.6, h - 12);
      }
      g.strokeStyle = tint; g.lineWidth = 2; g.strokeRect(x0 + 52, y0 + 9, w - 104, h - 18);
      g.strokeStyle = 'rgba(0,0,0,0.4)'; g.lineWidth = 1; g.strokeRect(x0 + 56, y0 + 13, w - 112, h - 26);
      emboss(title, x0 + w / 2, y0 + h * 0.43, family, tint, '5px');
      emboss(sub, x0 + w / 2, y0 + h * 0.74, `italic 600 19px ${FONT_SERIF}`, cssBrighten(tint, 0.86), '3px');
      g.fillStyle = tint;
      for (const dx of [72, w - 72]) { g.beginPath(); g.arc(x0 + dx, y0 + h / 2, 4, 0, TAU); g.fill(); }
    };
    spine(0, 0, 640, 112, 0x5a2b1c, '航 海 志', 'CAPTAIN\'S JOURNAL · VOL. I', `bold 44px ${FONT_CN}`, '#e2bb68');
    spine(0, 118, 640, 112, 0x1b2c4c, 'TIDES & STARS', 'A Voyage in Glass', `600 40px ${FONT_SERIF}`, '#e6c574');
    spine(0, 236, 640, 112, 0x1f4034, '瓶 中 沧 海', 'SEA IN A BOTTLE', `bold 44px ${FONT_CN}`, '#e6c574');

    // ---- cover: Tides & Stars (500 x 380) ----
    {
      const x0 = 0, y0 = 366, w = 500, h = 380;
      leatherBg(x0, y0, w, h, 0x1b2c4c, 0.55, 1.05);
      g.strokeStyle = '#e2bb68'; g.lineWidth = 4; g.strokeRect(x0 + 18, y0 + 18, w - 36, h - 36);
      g.lineWidth = 1.6; g.strokeRect(x0 + 28, y0 + 28, w - 56, h - 56);
      for (const [cx, cy] of [[x0 + 28, y0 + 28], [x0 + w - 28, y0 + 28], [x0 + 28, y0 + h - 28], [x0 + w - 28, y0 + h - 28]]) {
        g.fillStyle = '#e2bb68'; g.beginPath(); g.arc(cx, cy, 5, 0, TAU); g.fill();
        g.strokeStyle = '#e2bb68'; g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, 12, 0, TAU); g.stroke();
      }
      emboss('TIDES & STARS', x0 + w / 2, y0 + 76, `600 42px ${FONT_SERIF}`, '#e9c97a', '4px');
      emboss('A VOYAGE IN GLASS', x0 + w / 2, y0 + 112, `500 16px ${FONT_SANS}`, '#d3b36d', '5px');
      g.strokeStyle = 'rgba(233,201,122,0.65)'; g.lineWidth = 1.6;
      const pts = [[150, 190], [205, 160], [262, 205], [322, 165], [365, 215], [300, 255], [222, 248], [170, 270]];
      g.beginPath(); pts.forEach(([px, py], i) => i ? g.lineTo(px, py) : g.moveTo(px, py)); g.stroke();
      for (const [px, py] of pts) star5(px, py, 9, '#f0d38e');
      g.save(); g.fillStyle = '#f0d38e'; g.beginPath(); g.arc(388, 128, 26, 0, TAU); g.fill();
      g.fillStyle = '#22355a'; g.beginPath(); g.arc(398, 120, 23, 0, TAU); g.fill(); g.restore();
      g.strokeStyle = '#cfa95e'; g.lineWidth = 3;
      for (let row = 0; row < 3; row++) {
        g.beginPath();
        for (let x = x0 + 52; x <= x0 + w - 52; x += 6) {
          const y = y0 + 292 + row * 18 + Math.sin(x * 0.055 + row * 1.3) * 7;
          x === x0 + 52 ? g.moveTo(x, y) : g.lineTo(x, y);
        }
        g.stroke();
      }
      emboss('MCMXXVI', x0 + w / 2, y0 + h - 58, `500 15px ${FONT_SERIF}`, '#c9a95f', '5px');
    }
    // ---- cover: 瓶中沧海 (500 x 380) ----
    {
      const x0 = 512, y0 = 366, w = 500, h = 380;
      leatherBg(x0, y0, w, h, 0x1f4034, 0.52, 1.05);
      g.strokeStyle = '#e2bb68'; g.lineWidth = 4; g.strokeRect(x0 + 18, y0 + 18, w - 36, h - 36);
      g.lineWidth = 1.6; g.strokeRect(x0 + 28, y0 + 28, w - 56, h - 56);
      emboss('瓶 中 沧 海', x0 + w / 2, y0 + 82, `bold 50px ${FONT_CN}`, '#efcd80', '6px');
      emboss('SEA IN A BOTTLE', x0 + w / 2, y0 + 124, `500 17px ${FONT_SERIF}`, '#d3b36d', '6px');
      g.save(); g.translate(x0 + w / 2, y0 + 232);
      g.strokeStyle = '#efcd80'; g.lineWidth = 3.2; g.lineJoin = 'round'; g.lineCap = 'round';
      g.beginPath();
      g.moveTo(-142, -36); g.lineTo(-142, 36); g.quadraticCurveTo(-142, 62, -114, 62);
      g.lineTo(80, 62); g.quadraticCurveTo(118, 62, 126, 30); g.quadraticCurveTo(130, 16, 152, 12);
      g.lineTo(152, -26); g.quadraticCurveTo(130, -28, 124, -30); g.quadraticCurveTo(118, -62, 80, -62);
      g.lineTo(-114, -62); g.quadraticCurveTo(-142, -62, -142, -36); g.closePath(); g.stroke();
      g.fillStyle = '#efcd80'; roundRect(g, 152, -22, 24, 34, 4); g.fill();
      g.beginPath(); g.moveTo(-38, 34); g.quadraticCurveTo(6, -10, 48, 34); g.closePath(); g.fill();
      g.fillRect(6, -44, 12, 62);
      g.fillStyle = '#1f4034'; g.fillRect(3, -34, 18, 7); g.fillRect(4, -12, 16, 7);
      g.strokeStyle = '#efcd80'; g.lineWidth = 2.6;
      for (let k = 0; k < 2; k++) {
        g.beginPath();
        for (let x = -122; x <= 96; x += 5) { const y = 40 + k * 12 + Math.sin(x * 0.11 + k) * 5; x === -122 ? g.moveTo(x, y) : g.lineTo(x, y); }
        g.stroke();
      }
      g.fillStyle = '#efcd80'; g.beginPath(); g.moveTo(-86, 38); g.lineTo(-42, 38); g.lineTo(-50, 48); g.lineTo(-80, 48); g.closePath(); g.fill();
      g.fillRect(-65, 14, 2.4, 24); g.beginPath(); g.moveTo(-62, 16); g.lineTo(-44, 32); g.lineTo(-62, 34); g.closePath(); g.fill();
      for (const [sx, sy, sr] of [[-80, -84, 7], [-20, -98, 5], [48, -88, 6], [100, -84, 4.5], [-128, -80, 4]]) star5(sx, sy, sr, '#efcd80');
      g.restore();
      emboss('灯塔 · 潮汐 · 远航', x0 + w / 2, y0 + h - 48, `500 17px ${FONT_CN}`, '#cdb06a', '5px');
    }
  });
}

// --- open ship's logbook spread (1024 x 640) --------------------------------
function texLogbook() {
  return makeTex(1024, 640, (g, W, H) => {
    const rnd = rng(1010);
    const bg = g.createLinearGradient(0, 0, W, 0);
    bg.addColorStop(0, '#d9c69c'); bg.addColorStop(0.07, '#ead9b4'); bg.addColorStop(0.47, '#f0e0bc');
    bg.addColorStop(0.5, '#b99e72'); bg.addColorStop(0.53, '#efdfba'); bg.addColorStop(0.93, '#e8d6b0'); bg.addColorStop(1, '#d3be92');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 60; i++) {
      const x = rnd() * W, y = rnd() * H, r = 8 + rnd() * 46;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, rnd() > 0.35 ? 'rgba(150,112,62,0.10)' : 'rgba(255,246,220,0.16)');
      gr.addColorStop(1, 'rgba(150,112,62,0)');
      g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    const vg = g.createLinearGradient(0, 0, 0, H);
    vg.addColorStop(0, 'rgba(92,62,28,0.35)'); vg.addColorStop(0.08, 'rgba(92,62,28,0.05)'); vg.addColorStop(0.92, 'rgba(92,62,28,0.05)'); vg.addColorStop(1, 'rgba(92,62,28,0.4)');
    g.fillStyle = vg; g.fillRect(0, 0, W, H);
    const gut = g.createLinearGradient(W / 2 - 70, 0, W / 2 + 70, 0);
    gut.addColorStop(0, 'rgba(60,38,18,0)'); gut.addColorStop(0.5, 'rgba(52,32,14,0.55)'); gut.addColorStop(1, 'rgba(60,38,18,0)');
    g.fillStyle = gut; g.fillRect(W / 2 - 70, 0, 140, H);
    g.strokeStyle = 'rgba(110,80,44,0.16)'; g.lineWidth = 1.2;
    for (let y = 132; y < 570; y += 38) { g.beginPath(); g.moveTo(62, y); g.lineTo(480, y); g.stroke(); }
    const ink = '#3b2a1c', sepia = 'rgba(78,52,28,0.92)';

    // ---- LEFT PAGE: journal entries ----
    g.save();
    g.fillStyle = ink; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.font = `bold 30px ${FONT_CN}`; g.fillText('航 海 日 志', 66, 68);
    g.font = `italic 22px ${FONT_SERIF}`; g.fillStyle = 'rgba(74,50,28,0.9)'; g.fillText('— Ship\'s Log —', 262, 71);
    g.strokeStyle = sepia; g.lineWidth = 2.2; g.beginPath(); g.moveTo(64, 94); g.lineTo(482, 94); g.stroke();
    g.lineWidth = 0.9; g.beginPath(); g.moveTo(64, 100); g.lineTo(482, 100); g.stroke();
    g.fillStyle = 'rgba(74,50,28,0.85)'; g.font = `italic 20px ${FONT_SERIF}`;
    g.fillText('Dusk, the 17th of the waning moon', 68, 122);
    g.fillStyle = ink;
    const lines = [
      '黄昏，海面如镜。瓶中潮汐初起，',
      '远岛灯塔已明。风自西南来，',
      '云似火烧，金红满天。',
      '',
      '三桅船绕岛缓行，鲸浮于水，',
      '海鸥掠浪而过。舱中灯暖，',
      '玻璃瓶内，自有星辰与沧海。',
      '',
      '记此奇景，愿潮汐不息。',
    ];
    let ly = 160;
    for (const ln of lines) {
      if (ln) { g.font = `27px ${FONT_CN_KAI}`; g.fillStyle = ink; g.fillText(ln, 74 + (rnd() - 0.5) * 4, ly + (rnd() - 0.5) * 3); }
      ly += 38;
    }
    g.font = `italic 30px ${FONT_SCRIPT}`; g.fillStyle = sepia; g.fillText('A. Meridian', 300, 548);
    g.strokeStyle = sepia; g.lineWidth = 1.6; g.beginPath(); g.moveTo(298, 566); g.bezierCurveTo(340, 558, 390, 574, 452, 560); g.stroke();
    // little compass rose bottom-left
    g.save(); g.translate(112, 532);
    g.strokeStyle = sepia; g.lineWidth = 2; g.beginPath(); g.arc(0, 0, 36, 0, TAU); g.stroke();
    g.beginPath(); g.arc(0, 0, 27, 0, TAU); g.lineWidth = 1; g.stroke();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU; const r = i % 2 ? 18 : 34;
      g.beginPath(); g.moveTo(Math.cos(a) * r, Math.sin(a) * r); g.lineTo(Math.cos(a + 0.35) * 7, Math.sin(a + 0.35) * 7); g.lineTo(Math.cos(a - 0.35) * 7, Math.sin(a - 0.35) * 7); g.closePath();
      g.fillStyle = i === 0 ? '#7a2a22' : sepia; g.fill();
    }
    g.fillStyle = sepia; g.font = `bold 14px ${FONT_SERIF}`; g.textAlign = 'center'; g.fillText('N', 0, -46);
    g.restore();
    g.restore();
    g.fillStyle = 'rgba(46,32,20,0.55)'; g.beginPath(); g.arc(52, 300, 4, 0, TAU); g.fill();
    g.beginPath(); g.arc(60, 312, 1.8, 0, TAU); g.fill(); g.beginPath(); g.arc(46, 318, 1.4, 0, TAU); g.fill();

    // ---- RIGHT PAGE: ink sketch of the bottle scene ----
    g.save();
    g.strokeStyle = sepia; g.fillStyle = sepia; g.lineCap = 'round'; g.lineJoin = 'round';
    g.fillStyle = 'rgba(120,96,58,0.10)'; g.fillRect(556, 56, 412, 480);
    g.strokeStyle = 'rgba(80,54,28,0.5)'; g.lineWidth = 1.6; g.strokeRect(556, 56, 412, 480);
    g.fillStyle = sepia; g.font = `italic 26px ${FONT_SERIF}`; g.textAlign = 'left'; g.fillText('Fig. 1 — The Bottle at Dusk', 578, 88);
    g.save(); g.translate(770, 300); g.rotate(-0.035);
    g.strokeStyle = sepia; g.lineWidth = 3.4;
    g.beginPath();
    g.moveTo(-166, -50); g.lineTo(-166, 44); g.quadraticCurveTo(-166, 76, -132, 76);
    g.lineTo(78, 76); g.quadraticCurveTo(120, 76, 128, 40); g.quadraticCurveTo(132, 22, 156, 18);
    g.lineTo(156, -34); g.quadraticCurveTo(132, -36, 126, -40); g.quadraticCurveTo(120, -76, 78, -76);
    g.lineTo(-132, -76); g.quadraticCurveTo(-166, -76, -166, -50); g.closePath(); g.stroke();
    g.lineWidth = 3; g.beginPath(); g.moveTo(156, -30); g.lineTo(184, -28); g.lineTo(186, 14); g.lineTo(158, 16); g.stroke();
    g.lineWidth = 1.2; for (let i = 0; i < 4; i++) { g.beginPath(); g.moveTo(164 + i * 5, -26); g.lineTo(168 + i * 5, 12); g.stroke(); }
    g.save(); g.beginPath(); g.rect(-166, -76, 322, 152); g.clip();
    g.strokeStyle = 'rgba(78,52,28,0.8)'; g.lineWidth = 2.6;
    for (let k = 0; k < 3; k++) {
      g.beginPath();
      for (let x = -150; x <= 120; x += 5) { const y = 30 + k * 13 + Math.sin(x * 0.085 + k * 1.2) * 6; x === -150 ? g.moveTo(x, y) : g.lineTo(x, y); }
      g.stroke();
    }
    g.fillStyle = 'rgba(78,52,28,0.82)'; g.beginPath(); g.moveTo(-70, 34); g.quadraticCurveTo(-20, -26, 38, 34); g.closePath(); g.fill();
    g.fillStyle = '#efe0bc'; g.fillRect(-6, -82, 15, 100); g.strokeStyle = sepia; g.lineWidth = 2.6; g.strokeRect(-6, -82, 15, 100);
    g.fillStyle = sepia; g.fillRect(-7, -66, 17, 7); g.fillRect(-7, -34, 17, 7);
    g.beginPath(); g.moveTo(-12, -82); g.lineTo(1.5, -100); g.lineTo(15, -82); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(78,52,28,0.75)'; g.lineWidth = 2;
    for (const a of [-0.3, 0.05, 0.4]) { g.beginPath(); g.moveTo(1 + Math.sin(a) * 16, -90); g.lineTo(1 + Math.sin(a) * 70, -90 - Math.cos(a) * 44); g.stroke(); }
    g.fillStyle = sepia; g.beginPath(); g.moveTo(56, 34); g.lineTo(106, 34); g.lineTo(96, 46); g.lineTo(64, 46); g.closePath(); g.fill();
    g.fillRect(78, -8, 2.8, 42); g.fillRect(60, 8, 2.2, 26); g.fillRect(96, 12, 2.2, 22);
    g.beginPath(); g.moveTo(81, -6); g.lineTo(102, 16); g.lineTo(81, 24); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(76, 12); g.lineTo(60, 26); g.lineTo(76, 28); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(-128, 26); g.quadraticCurveTo(-142, 2, -160, -6); g.quadraticCurveTo(-148, 10, -152, 26); g.closePath(); g.fill();
    g.strokeStyle = sepia; g.lineWidth = 2;
    for (const [bx, by] of [[-92, -48], [-118, -34], [-60, -58]]) { g.beginPath(); g.moveTo(bx - 8, by - 2); g.quadraticCurveTo(bx - 3, by - 6, bx, by); g.quadraticCurveTo(bx + 3, by - 6, bx + 8, by - 2); g.stroke(); }
    g.restore();
    g.restore();
    g.strokeStyle = 'rgba(240,224,188,0.85)'; g.lineWidth = 4; g.beginPath(); g.moveTo(640, 244); g.lineTo(690, 238); g.stroke();
    g.restore();
    // annotations with arrows
    g.save(); g.strokeStyle = sepia; g.fillStyle = sepia; g.lineWidth = 1.8;
    g.save(); g.translate(575, 176); g.font = `italic 24px ${FONT_SCRIPT}`; g.fillStyle = sepia; g.textAlign = 'left';
    g.fillText('lighthouse', 0, 0);
    g.beginPath(); g.moveTo(104, 8); g.lineTo(150, 62); g.stroke(); g.restore();
    g.beginPath(); g.arc(725, 238, 3, 0, TAU); g.fill();
    g.save(); g.translate(902, 466); g.font = `italic 24px ${FONT_SCRIPT}`; g.fillStyle = sepia; g.textAlign = 'right';
    g.fillText('the tide', 40, 0);
    g.beginPath(); g.moveTo(40, -10); g.lineTo(-14, -46); g.stroke(); g.restore();
    g.beginPath(); g.arc(888, 420, 3, 0, TAU); g.fill();
    g.restore();
    // red seal stamp bottom-right
    g.save(); g.translate(922, 562); g.rotate(0.12);
    g.strokeStyle = 'rgba(150,40,32,0.78)'; g.lineWidth = 3.4; g.strokeRect(-36, -36, 72, 72);
    g.fillStyle = 'rgba(150,40,32,0.82)'; g.font = `bold 25px ${FONT_CN}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('沧', 0, -17); g.fillText('海', 0, 16);
    g.restore();
    g.fillStyle = 'rgba(70,48,26,0.8)'; g.font = `italic 19px ${FONT_SERIF}`; g.textAlign = 'center';
    g.fillText('— 17 —', W * 0.25, 606); g.fillText('— 18 —', W * 0.75, 606);
    for (let i = 0; i < 40; i++) { g.fillStyle = 'rgba(120,80,40,0.12)'; g.beginPath(); g.arc(rnd() * W, rnd() * H, 1 + rnd() * 3, 0, TAU); g.fill(); }
  });
}

// --- brass nameplate: 瓶中沧海 / SEA IN A BOTTLE (640 x 160) ----------------
function texNameplate() {
  return makeTex(640, 160, (g, W, H) => {
    const rnd = rng(1111);
    const bg = g.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#8f6a2c'); bg.addColorStop(0.22, '#c79a49'); bg.addColorStop(0.5, '#e0b968'); bg.addColorStop(0.78, '#b98a3e'); bg.addColorStop(1, '#7c5a25');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 160; i++) { g.fillStyle = rnd() > 0.5 ? 'rgba(255,235,180,0.06)' : 'rgba(60,35,10,0.08)'; g.fillRect(0, rnd() * H, W, 1); }
    for (let i = 0; i < 26; i++) {
      const x = rnd() * W, y = rnd() * H, r = 6 + rnd() * 22;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(66,44,16,0.16)'); gr.addColorStop(1, 'rgba(66,44,16,0)');
      g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    g.strokeStyle = 'rgba(52,32,10,0.85)'; g.lineWidth = 4; g.strokeRect(9, 9, W - 18, H - 18);
    g.strokeStyle = 'rgba(255,232,170,0.5)'; g.lineWidth = 1.5; g.strokeRect(14, 14, W - 28, H - 28);
    g.strokeStyle = 'rgba(52,32,10,0.6)'; g.lineWidth = 1.6; g.strokeRect(20, 20, W - 40, H - 40);
    for (const [x, y] of [[36, 36], [W - 36, 36], [36, H - 36], [W - 36, H - 36]]) {
      g.save(); g.translate(x, y); g.rotate(Math.PI / 4); g.fillStyle = 'rgba(52,32,10,0.8)'; g.fillRect(-5, -5, 10, 10); g.restore();
    }
    const engrave = (text, x, y, font, spacing) => {
      g.save(); g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle'; if ('letterSpacing' in g) g.letterSpacing = spacing;
      g.fillStyle = 'rgba(255,236,180,0.55)'; g.fillText(text, x + 1.2, y + 1.6);
      g.fillStyle = 'rgba(40,24,8,0.95)'; g.fillText(text, x, y);
      g.restore();
    };
    engrave('瓶 中 沧 海', W / 2, 62, `bold 56px ${FONT_CN}`, '8px');
    g.strokeStyle = 'rgba(46,28,9,0.85)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(150, 96); g.lineTo(268, 96); g.moveTo(372, 96); g.lineTo(490, 96); g.stroke();
    g.save(); g.translate(W / 2, 96); g.rotate(Math.PI / 4); g.fillStyle = 'rgba(46,28,9,0.9)'; g.fillRect(-5, -5, 10, 10); g.restore();
    engrave('SEA IN A BOTTLE', W / 2, 124, `600 25px ${FONT_SERIF}`, '7px');
    for (const x of [26, W - 26]) {
      const y = H / 2;
      const rg = g.createRadialGradient(x - 2, y - 2, 1, x, y, 8);
      rg.addColorStop(0, '#f3d896'); rg.addColorStop(0.6, '#a67c35'); rg.addColorStop(1, '#5e4318');
      g.fillStyle = rg; g.beginPath(); g.arc(x, y, 7, 0, TAU); g.fill();
      g.strokeStyle = 'rgba(40,24,8,0.7)'; g.lineWidth = 1.4; g.stroke();
    }
  });
}

// --- table runner: wine velvet with gold embroidery (512 x 256) ------------
function texRunner() {
  return makeTex(512, 256, (g, W, H) => {
    const rnd = rng(1212);
    const bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#3e1118'); bg.addColorStop(0.12, '#5c1a22'); bg.addColorStop(0.5, '#661f27'); bg.addColorStop(0.88, '#5c1a22'); bg.addColorStop(1, '#3a1016');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 1400; i++) { g.fillStyle = rnd() > 0.5 ? 'rgba(255,170,150,0.04)' : 'rgba(0,0,0,0.08)'; g.fillRect(rnd() * W, rnd() * H, 20 + rnd() * 60, 1); }
    const gold = '#d9b25c';
    g.fillStyle = 'rgba(20,6,8,0.55)'; g.fillRect(0, 14, W, 3); g.fillRect(0, H - 17, W, 3);
    g.fillStyle = gold; g.fillRect(0, 22, W, 3); g.fillRect(0, H - 25, W, 3);
    g.fillStyle = 'rgba(230,196,118,0.8)'; g.fillRect(0, 34, W, 1.6); g.fillRect(0, H - 36, W, 1.6);
    g.strokeStyle = 'rgba(226,190,110,0.85)'; g.lineWidth = 2.4;
    for (const yy of [46, H - 46]) {
      g.beginPath();
      for (let x = 0; x <= W; x += 6) { const y = yy + Math.sin(x * 0.11) * 6; x === 0 ? g.moveTo(x, y) : g.lineTo(x, y); }
      g.stroke();
    }
    for (const ex of [0, W]) {
      const bx = ex === 0 ? 0 : W - 46;
      g.fillStyle = 'rgba(30,8,10,0.45)'; g.fillRect(bx, 0, 46, H);
      g.fillStyle = gold; g.fillRect(ex === 0 ? 44 : W - 50, 0, 4, H);
      for (let k = 0; k < 5; k++) {
        const cx = ex === 0 ? 22 : W - 22, cy = 34 + k * 46;
        g.save(); g.translate(cx, cy); g.rotate(Math.PI / 4); g.strokeStyle = 'rgba(217,178,92,0.75)'; g.lineWidth = 2; g.strokeRect(-8, -8, 16, 16); g.fillStyle = 'rgba(226,190,110,0.45)'; g.fillRect(-3, -3, 6, 6); g.restore();
      }
    }
    for (let x = 90; x < W - 70; x += 74) {
      for (const yy of [92, 164]) {
        g.save(); g.translate(x, yy); g.rotate(Math.PI / 4); g.strokeStyle = 'rgba(217,178,92,0.2)'; g.lineWidth = 1.6; g.strokeRect(-8, -8, 16, 16); g.restore();
        g.fillStyle = 'rgba(217,178,92,0.24)'; g.beginPath(); g.arc(x, yy, 2.6, 0, TAU); g.fill();
      }
    }
    const vg = g.createLinearGradient(0, 0, 0, H);
    vg.addColorStop(0, 'rgba(0,0,0,0.25)'); vg.addColorStop(0.1, 'rgba(0,0,0,0)'); vg.addColorStop(0.9, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.28)');
    g.fillStyle = vg; g.fillRect(0, 0, W, H);
  });
}

// --- page-edge stripes for book page blocks (64 x 256) ----------------------
function texPages() {
  return makeTex(64, 256, (g, W, H) => {
    g.fillStyle = '#e5d5b0'; g.fillRect(0, 0, W, H);
    const rnd = rng(1313);
    for (let y = 0; y < H; y += 2) {
      g.fillStyle = rnd() > 0.4 ? `rgba(120,88,48,${0.12 + rnd() * 0.2})` : `rgba(255,244,214,${0.12 + rnd() * 0.14})`;
      g.fillRect(0, y, W, 1 + rnd());
    }
    const gr = g.createLinearGradient(0, 0, W, 0);
    gr.addColorStop(0, 'rgba(70,46,20,0.45)'); gr.addColorStop(0.12, 'rgba(70,46,20,0.1)'); gr.addColorStop(0.5, 'rgba(255,240,205,0.08)'); gr.addColorStop(0.88, 'rgba(70,46,20,0.1)'); gr.addColorStop(1, 'rgba(50,32,14,0.5)');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
  });
}

// --- compass dial (256) ------------------------------------------------------
function texCompass() {
  return makeTex(256, 256, (g, W, H) => {
    const cx = 128, cy = 128;
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#ead9b2'; g.beginPath(); g.arc(cx, cy, 124, 0, TAU); g.fill();
    const gr = g.createRadialGradient(cx, cy, 20, cx, cy, 124);
    gr.addColorStop(0, 'rgba(255,248,226,0.5)'); gr.addColorStop(0.75, 'rgba(180,146,94,0.18)'); gr.addColorStop(1, 'rgba(80,52,24,0.55)');
    g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, 124, 0, TAU); g.fill();
    g.strokeStyle = '#3a2a1c';
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * TAU; const long = i % 9 === 0;
      g.lineWidth = long ? 3 : (i % 3 === 0 ? 1.8 : 1);
      g.beginPath(); g.moveTo(cx + Math.cos(a) * (long ? 98 : 106), cy + Math.sin(a) * (long ? 98 : 106)); g.lineTo(cx + Math.cos(a) * 118, cy + Math.sin(a) * 118); g.stroke();
    }
    g.lineWidth = 3; g.beginPath(); g.arc(cx, cy, 118, 0, TAU); g.stroke();
    g.lineWidth = 1.4; g.beginPath(); g.arc(cx, cy, 98, 0, TAU); g.stroke();
    g.beginPath(); g.arc(cx, cy, 90, 0, TAU); g.stroke();
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU - Math.PI / 2;
      const r = i % 4 === 0 ? 92 : (i % 2 === 0 ? 62 : 46);
      const w = i % 4 === 0 ? 0.2 : 0.24;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      g.lineTo(cx + Math.cos(a + w) * 14, cy + Math.sin(a + w) * 14);
      g.lineTo(cx, cy); g.closePath();
      g.fillStyle = i % 8 === 0 ? '#8c2a22' : (i % 2 === 0 ? '#1b2c4c' : '#b08a48'); g.fill();
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      g.lineTo(cx + Math.cos(a - w) * 14, cy + Math.sin(a - w) * 14);
      g.lineTo(cx, cy); g.closePath();
      g.fillStyle = i % 8 === 0 ? '#5c1814' : (i % 2 === 0 ? '#101d36' : '#7c5c2a'); g.fill();
    }
    g.strokeStyle = 'rgba(58,42,28,0.7)'; g.lineWidth = 1.2;
    g.beginPath(); g.arc(cx, cy, 30, 0, TAU); g.stroke();
    g.fillStyle = '#2c1e12'; g.font = `bold 24px ${FONT_SERIF}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('N', cx, 22); g.fillText('S', cx, 236); g.fillText('E', 236, cy + 1); g.fillText('W', 20, cy + 1);
    const pg = g.createRadialGradient(cx - 3, cy - 3, 1, cx, cy, 12);
    pg.addColorStop(0, '#f5dc9a'); pg.addColorStop(0.6, '#b98a3c'); pg.addColorStop(1, '#5a3e18');
    g.fillStyle = pg; g.beginPath(); g.arc(cx, cy, 11, 0, TAU); g.fill();
  });
}

// --- flame sprite (128) for hearth / candles ---------------------------------
function texFlame() {
  return makeTex(128, 128, (g, W, H) => {
    g.clearRect(0, 0, W, H);
    g.save(); g.translate(W / 2, H * 0.66); g.scale(0.62, 1.25);
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, 56);
    gr.addColorStop(0, 'rgba(255,248,214,1)'); gr.addColorStop(0.25, 'rgba(255,206,110,0.95)');
    gr.addColorStop(0.55, 'rgba(255,140,52,0.65)'); gr.addColorStop(0.82, 'rgba(210,70,20,0.22)'); gr.addColorStop(1, 'rgba(120,30,10,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(0, 0, 56, 0, TAU); g.fill(); g.restore();
  });
}

// --- soft vertical gradient for the chandelier light cone (16 x 128) ---------
function texCone() {
  return makeTex(16, 128, (g, W, H) => {
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, 'rgba(255,196,120,0.42)'); gr.addColorStop(0.35, 'rgba(255,178,100,0.2)'); gr.addColorStop(0.75, 'rgba(255,160,90,0.06)'); gr.addColorStop(1, 'rgba(255,150,80,0)');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
  });
}

// --- antique globe map (512 x 256) -------------------------------------------
function texGlobe() {
  return makeTex(512, 256, (g, W, H) => {
    const rnd = rng(1414);
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, '#9d8a62'); gr.addColorStop(0.5, '#cbb88a'); gr.addColorStop(1, '#8e7a56');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(62,104,104,0.52)'; g.fillRect(0, 0, W, H);
    g.strokeStyle = 'rgba(56,40,24,0.32)'; g.lineWidth = 1;
    for (let i = 1; i < 8; i++) { g.beginPath(); g.moveTo(0, (i / 8) * H); g.lineTo(W, (i / 8) * H); g.stroke(); }
    for (let i = 0; i < 12; i++) { g.beginPath(); g.moveTo((i / 12) * W, 0); g.quadraticCurveTo((i / 12) * W + 20, H / 2, (i / 12) * W, H); g.stroke(); }
    const land = (pts, color = '#74603a') => {
      g.beginPath();
      pts.forEach(([x, y], i) => {
        const px = x * W, py = y * H;
        if (i === 0) g.moveTo(px, py);
        else { const [qx, qy] = pts[i - 1]; g.quadraticCurveTo(((qx + x) / 2) * W + (rnd() - 0.5) * 14, ((qy + y) / 2) * H + (rnd() - 0.5) * 10, px, py); }
      });
      g.closePath(); g.fillStyle = color; g.fill();
      g.strokeStyle = 'rgba(46,32,18,0.75)'; g.lineWidth = 2; g.stroke();
    };
    land([[0.10, 0.24], [0.20, 0.14], [0.29, 0.22], [0.27, 0.36], [0.22, 0.44], [0.24, 0.52], [0.19, 0.62], [0.16, 0.72], [0.12, 0.68], [0.11, 0.52], [0.07, 0.42]]);
    land([[0.40, 0.22], [0.47, 0.16], [0.53, 0.20], [0.55, 0.30], [0.51, 0.44], [0.53, 0.58], [0.48, 0.72], [0.43, 0.66], [0.42, 0.5], [0.38, 0.38]]);
    land([[0.56, 0.18], [0.68, 0.12], [0.82, 0.18], [0.90, 0.30], [0.84, 0.42], [0.74, 0.44], [0.68, 0.52], [0.60, 0.46], [0.56, 0.34]], '#806a40');
    land([[0.80, 0.62], [0.88, 0.58], [0.94, 0.66], [0.90, 0.76], [0.82, 0.74]]);
    g.strokeStyle = 'rgba(64,44,24,0.7)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, H * 0.5); g.lineTo(W, H * 0.5); g.stroke();
    g.save(); g.translate(W * 0.60, H * 0.5); g.rotate(-0.5);
    g.beginPath(); g.ellipse(0, 0, 92, 19, 0, 0, TAU); g.stroke(); g.restore();
    g.fillStyle = 'rgba(46,30,16,0.85)'; g.font = `italic 600 22px ${FONT_SERIF}`; g.textAlign = 'center';
    g.fillText('ORBIS TERRARUM', W * 0.5, H * 0.09);
    g.font = `italic 16px ${FONT_SERIF}`; g.fillText('MARE INCOGNITUM', W * 0.34, H * 0.86);
    g.fillStyle = 'rgba(130,40,32,0.85)'; g.beginPath(); g.arc(W * 0.6, H * 0.42, 5, 0, TAU); g.fill();
    for (let i = 0; i < 260; i++) { g.fillStyle = rnd() > 0.5 ? 'rgba(60,40,20,0.07)' : 'rgba(255,240,200,0.06)'; g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 4, 1 + rnd() * 3); }
  });
}

// --- fanlight transom above the south door (512 square, upper half disc) -----
function texFanlight() {
  return makeTex(512, 512, (g, W, H) => {
    g.clearRect(0, 0, W, H);
    const cx = 256, cy = 512, R = 244;
    g.save();
    g.beginPath(); g.arc(cx, cy, R, Math.PI, TAU); g.closePath(); g.clip();
    const gr = g.createRadialGradient(cx, 430, 10, cx, 430, R);
    gr.addColorStop(0, '#ffe6b0'); gr.addColorStop(0.35, '#f6c070'); gr.addColorStop(0.75, '#d98844'); gr.addColorStop(1, '#9a4f28');
    g.fillStyle = gr; g.fillRect(0, 0, 512, 512);
    g.strokeStyle = '#2c1a10'; g.lineCap = 'round';
    g.lineWidth = 10;
    for (let i = 0; i <= 8; i++) {
      const a = Math.PI + (i / 8) * Math.PI;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * 60, cy + Math.sin(a) * 60); g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); g.stroke();
    }
    g.lineWidth = 9;
    for (const rr of [104, 172, 240]) { g.beginPath(); g.arc(cx, cy, rr, Math.PI, TAU); g.stroke(); }
    const hg = g.createRadialGradient(cx, 400, 0, cx, 400, 150);
    hg.addColorStop(0, 'rgba(255,246,214,0.65)'); hg.addColorStop(1, 'rgba(255,246,214,0)');
    g.fillStyle = hg; g.fillRect(0, 0, 512, 512);
    g.restore();
    g.strokeStyle = '#24140c'; g.lineWidth = 16; g.beginPath(); g.arc(cx, cy, R, Math.PI, TAU); g.stroke();
  });
}

// --- oil painting: moonlit brig at sea (768 x 576) ---------------------------
function texPaintingBrig() {
  return makeTex(768, 576, (g, W, H) => {
    const rnd = rng(1515);
    // sky
    const sky = g.createLinearGradient(0, 0, 0, H * 0.62);
    sky.addColorStop(0, '#121a28'); sky.addColorStop(0.4, '#233247'); sky.addColorStop(0.72, '#4b5560'); sky.addColorStop(1, '#9b8668');
    g.fillStyle = sky; g.fillRect(0, 0, W, H * 0.64);
    // moon glow
    const mx = 255, my = 152;
    const halo = g.createRadialGradient(mx, my, 10, mx, my, 260);
    halo.addColorStop(0, 'rgba(255,240,205,0.85)'); halo.addColorStop(0.16, 'rgba(240,224,186,0.42)');
    halo.addColorStop(0.45, 'rgba(190,190,180,0.16)'); halo.addColorStop(1, 'rgba(120,140,160,0)');
    g.fillStyle = halo; g.fillRect(mx - 260, my - 260, 520, 520);
    g.fillStyle = '#f4e9ca'; g.beginPath(); g.arc(mx, my, 42, 0, TAU); g.fill();
    g.fillStyle = 'rgba(190,178,150,0.4)'; g.beginPath(); g.arc(mx - 10, my - 6, 9, 0, TAU); g.fill();
    g.beginPath(); g.arc(mx + 14, my + 12, 6, 0, TAU); g.fill();
    g.beginPath(); g.arc(mx + 4, my - 18, 4.5, 0, TAU); g.fill();
    // clouds
    const cloud = (cx, cy, cw, ch, n, dark, lit, a = 0.8) => {
      for (let i = 0; i < n; i++) {
        const x = cx + (rnd() - 0.5) * cw, y = cy + (rnd() - 0.5) * ch, r = cw * (0.1 + rnd() * 0.18);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, hexToRgba(dark, a)); gr.addColorStop(1, hexToRgba(dark, 0));
        g.save(); g.translate(x, y); g.scale(1, 0.42); g.translate(-x, -y); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.restore();
      }
      for (let i = 0; i < n; i++) {
        const x = cx + (rnd() - 0.5) * cw, y = cy + ch * 0.12 + (rnd() - 0.5) * ch * 0.3, r = cw * (0.07 + rnd() * 0.12);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, hexToRgba(lit, 0.5)); gr.addColorStop(1, hexToRgba(lit, 0));
        g.save(); g.translate(x, y); g.scale(1, 0.36); g.translate(-x, -y); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.restore();
      }
    };
    cloud(150, 110, 330, 100, 26, 0x1a2434, 0x9aa4a8, 0.85);
    cloud(560, 120, 380, 110, 28, 0x16202e, 0xcfc3a2, 0.85);
    cloud(420, 230, 440, 90, 26, 0x232d3c, 0xe8d2a4, 0.8);
    cloud(660, 260, 300, 70, 18, 0x2a3140, 0xf0c890, 0.75);
    cloud(130, 270, 280, 70, 16, 0x2c3544, 0xd8c49c, 0.7);
    // sea
    const sea = g.createLinearGradient(0, H * 0.61, 0, H);
    sea.addColorStop(0, '#8d7b63'); sea.addColorStop(0.08, '#566772'); sea.addColorStop(0.35, '#2c4654'); sea.addColorStop(1, '#0e1c26');
    g.fillStyle = sea; g.fillRect(0, H * 0.61, W, H * 0.39);
    // moon reflection
    for (let i = 0; i < 46; i++) {
      const y = H * 0.63 + i * 5.2 + rnd() * 3;
      const spread = 24 + i * 2.6;
      const w = 14 + rnd() * spread * 0.9;
      const x = mx + (rnd() - 0.5) * spread * 1.6;
      g.fillStyle = `rgba(244,232,200,${0.5 - i * 0.008 + rnd() * 0.12})`;
      g.beginPath(); g.ellipse(x, y, w * 0.5, 1.6 + rnd() * 1.6, 0, 0, TAU); g.fill();
    }
    // waves
    for (let i = 0; i < 120; i++) {
      const y = H * 0.64 + rnd() * H * 0.35, x = rnd() * W, w = 30 + rnd() * 120;
      g.strokeStyle = rnd() > 0.5 ? `rgba(16,30,40,${0.35 + rnd() * 0.3})` : `rgba(140,170,180,${0.12 + rnd() * 0.15})`;
      g.lineWidth = 1.4 + rnd() * 2.6;
      g.beginPath(); g.moveTo(x, y); g.bezierCurveTo(x + w * 0.3, y - 3 - rnd() * 4, x + w * 0.7, y + 3 + rnd() * 3, x + w, y - rnd() * 3); g.stroke();
    }
    // ---- ship (brig) ----
    g.save(); g.translate(465, 236); g.rotate(0.04);
    g.fillStyle = '#120f0d';
    g.beginPath(); g.moveTo(-18, 124); g.quadraticCurveTo(8, 146, 78, 148); g.quadraticCurveTo(140, 146, 186, 118);
    g.lineTo(166, 152); g.quadraticCurveTo(110, 172, 46, 168); g.quadraticCurveTo(4, 162, -18, 124); g.closePath(); g.fill();
    g.fillStyle = '#5d3a22'; g.beginPath(); g.moveTo(-8, 132); g.lineTo(170, 124); g.lineTo(162, 140); g.lineTo(0, 146); g.closePath(); g.fill();
    g.strokeStyle = '#120f0d'; g.lineWidth = 5; g.beginPath(); g.moveTo(176, 124); g.lineTo(246, 92); g.stroke();
    const masts = [[36, 30, 150], [96, -2, 162], [150, 36, 146]];
    for (const [x, top, bot] of masts) {
      g.strokeStyle = '#15110e'; g.lineWidth = 5.5; g.beginPath(); g.moveTo(x, bot); g.lineTo(x, top); g.stroke();
    }
    const sail = (x, y, w, h, bulge, col, shadeCol) => {
      g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + bulge, y + h * 0.45, x, y + h);
      g.lineTo(x + w, y + h); g.quadraticCurveTo(x + w + bulge * 0.45, y + h * 0.5, x + w, y); g.closePath();
      g.fillStyle = col; g.fill();
      g.beginPath(); g.moveTo(x + w * 0.62, y); g.quadraticCurveTo(x + w + bulge * 0.45, y + h * 0.5, x + w, y + h);
      g.lineTo(x + w * 0.86, y + h); g.quadraticCurveTo(x + w * 0.9, y + h * 0.5, x + w * 0.62, y); g.closePath();
      g.fillStyle = shadeCol; g.fill();
    };
    for (const [x, top] of masts) {
      for (let k = 0; k < 3; k++) {
        const y = top + 26 + k * 40, w = 58 - k * 7, h = 30;
        sail(x - w - 4, y, w, h, -15, k === 0 ? '#c9c2ab' : '#d9d0b8', k === 0 ? '#8e8b80' : '#a29e8f');
      }
    }
    g.fillStyle = '#cfc7b0'; g.beginPath(); g.moveTo(232, 100); g.lineTo(182, 60); g.quadraticCurveTo(160, 100, 150, 132); g.closePath(); g.fill();
    g.fillStyle = '#b3ad9a'; g.beginPath(); g.moveTo(206, 84); g.lineTo(176, 70); g.quadraticCurveTo(166, 96, 162, 118); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(18,15,13,0.75)'; g.lineWidth = 1.3;
    g.beginPath(); g.moveTo(246, 92); g.lineTo(36, 30); g.moveTo(36, 30); g.lineTo(96, -2); g.moveTo(96, -2); g.lineTo(150, 36); g.moveTo(150, 36); g.lineTo(186, 120);
    g.moveTo(36, 30); g.lineTo(-4, 128); g.moveTo(96, -2); g.lineTo(30, 140); g.moveTo(96, -2); g.lineTo(160, 130);
    g.stroke();
    g.fillStyle = '#8c2a22'; g.beginPath(); g.moveTo(150, 36); g.lineTo(176, 42); g.lineTo(150, 50); g.closePath(); g.fill();
    g.fillStyle = 'rgba(255,196,110,0.9)'; for (let i = 0; i < 3; i++) g.fillRect(84 + i * 17, 138, 7, 6);
    g.restore();
    // foreground dark wave crest
    g.fillStyle = 'rgba(10,18,24,0.85)';
    g.beginPath(); g.moveTo(0, H); g.lineTo(0, H * 0.86); g.bezierCurveTo(W * 0.22, H * 0.8, W * 0.3, H * 0.92, W * 0.5, H * 0.88);
    g.bezierCurveTo(W * 0.7, H * 0.84, W * 0.86, H * 0.9, W, H * 0.84); g.lineTo(W, H); g.closePath(); g.fill();
    for (let i = 0; i < 26; i++) { g.fillStyle = `rgba(210,205,180,${0.3 + rnd() * 0.4})`; g.beginPath(); g.ellipse(rnd() * W, H * (0.86 + rnd() * 0.12), 12 + rnd() * 30, 1.5 + rnd() * 2, 0, 0, TAU); g.fill(); }
    for (let i = 0; i < 900; i++) { g.fillStyle = rnd() > 0.5 ? 'rgba(255,240,210,0.025)' : 'rgba(10,8,6,0.05)'; g.fillRect(rnd() * W, rnd() * H, 8 + rnd() * 26, 1 + rnd() * 3); }
    const vg = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, W * 0.68);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(8,6,4,0.55)'); g.fillStyle = vg; g.fillRect(0, 0, W, H);
  });
}

// --- antique sea chart (1024 x 720) -----------------------------------------
function texChart() {
  return makeTex(1024, 720, (g, W, H) => {
    const rnd = rng(1616);
    const bg = g.createRadialGradient(W / 2, H / 2, 60, W / 2, H / 2, W * 0.68);
    bg.addColorStop(0, '#e2cc9e'); bg.addColorStop(0.55, '#d2b886'); bg.addColorStop(1, '#ad8e5e');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 46; i++) {
      const x = rnd() * W, y = rnd() * H, r = 20 + rnd() * 90;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, rnd() > 0.45 ? 'rgba(120,86,44,0.14)' : 'rgba(255,244,214,0.14)');
      gr.addColorStop(1, 'rgba(120,86,44,0)');
      g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    const ink = 'rgba(72,48,24,0.9)', soft = 'rgba(92,64,34,0.45)';
    g.strokeStyle = 'rgba(74,50,26,0.85)'; g.lineWidth = 4; g.strokeRect(26, 26, W - 52, H - 52);
    g.lineWidth = 1.5; g.strokeRect(38, 38, W - 76, H - 76);
    g.lineWidth = 1;
    for (let i = 0; i <= 24; i++) { const x = 38 + (i / 24) * (W - 76); g.beginPath(); g.moveTo(x, 26); g.lineTo(x, 38); g.moveTo(x, H - 38); g.lineTo(x, H - 26); g.stroke(); }
    for (let i = 0; i <= 16; i++) { const y = 38 + (i / 16) * (H - 76); g.beginPath(); g.moveTo(26, y); g.lineTo(38, y); g.moveTo(W - 38, y); g.lineTo(W - 26, y); g.stroke(); }
    // rhumb lines & roses
    const rose = (cx, cy, R) => {
      g.save(); g.translate(cx, cy);
      g.strokeStyle = soft; g.lineWidth = 1.2;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU;
        g.beginPath(); g.moveTo(0, 0); g.lineTo(Math.cos(a) * R * 22, Math.sin(a) * R * 22); g.stroke();
      }
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU; const r = i % 4 === 0 ? R : (i % 2 === 0 ? R * 0.7 : R * 0.45);
        g.beginPath(); g.moveTo(Math.cos(a) * r, Math.sin(a) * r); g.lineTo(Math.cos(a + 0.22) * R * 0.14, Math.sin(a + 0.22) * R * 0.14); g.lineTo(0, 0); g.closePath();
        g.fillStyle = i % 8 === 0 ? 'rgba(132,44,34,0.85)' : 'rgba(66,46,26,0.82)'; g.fill();
      }
      g.strokeStyle = ink; g.lineWidth = 2.5; g.beginPath(); g.arc(0, 0, R * 0.82, 0, TAU); g.stroke();
      g.lineWidth = 1.2; g.beginPath(); g.arc(0, 0, R * 0.92, 0, TAU); g.stroke();
      g.fillStyle = ink; g.font = `bold 22px ${FONT_SERIF}`; g.textAlign = 'center'; g.fillText('N', 0, -R - 10);
      g.restore();
    };
    g.save(); g.globalAlpha = 0.5; rose(330, 400, 86); g.restore();
    rose(760, 250, 56);
    // landmasses
    const land = (pts, label, lx, ly, rot = 0) => {
      g.beginPath();
      pts.forEach(([x, y], i) => {
        const px = x * W, py = y * H;
        if (i === 0) g.moveTo(px, py);
        else { const [qx, qy] = pts[i - 1]; g.quadraticCurveTo(((qx + x) / 2) * W + (rnd() - 0.5) * 26, ((qy + y) / 2) * H + (rnd() - 0.5) * 22, px, py); }
      });
      g.closePath();
      g.fillStyle = 'rgba(176,146,92,0.62)'; g.fill();
      g.strokeStyle = ink; g.lineWidth = 3; g.stroke();
      g.save(); g.clip();
      g.strokeStyle = 'rgba(74,50,26,0.3)'; g.lineWidth = 1.4;
      for (let i = 0; i < 70; i++) {
        const x = rnd() * W, y = rnd() * H;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + 12, y + 9); g.stroke();
      }
      g.restore();
      if (label) {
        g.save(); g.translate(lx * W, ly * H); g.rotate(rot);
        g.fillStyle = 'rgba(58,38,18,0.92)'; g.font = `italic 600 26px ${FONT_SERIF}`; g.textAlign = 'center';
        g.fillText(label, 0, 0); g.restore();
      }
    };
    land([[0.06, 0.3], [0.14, 0.2], [0.22, 0.24], [0.26, 0.36], [0.22, 0.48], [0.25, 0.6], [0.2, 0.74], [0.15, 0.85], [0.1, 0.74], [0.12, 0.58], [0.06, 0.44]], null);
    land([[0.42, 0.28], [0.5, 0.2], [0.56, 0.26], [0.58, 0.38], [0.55, 0.52], [0.57, 0.68], [0.52, 0.8], [0.47, 0.7], [0.46, 0.52], [0.42, 0.4]], 'AFRICA', 0.51, 0.55, -0.2);
    land([[0.6, 0.2], [0.72, 0.16], [0.86, 0.22], [0.92, 0.34], [0.86, 0.46], [0.76, 0.48], [0.7, 0.56], [0.62, 0.48], [0.58, 0.34]], 'ASIA', 0.77, 0.33, 0.1);
    land([[0.78, 0.66], [0.86, 0.62], [0.94, 0.7], [0.9, 0.82], [0.8, 0.8]], 'TERRA AUSTRALIS', 0.86, 0.93, 0.0);
    // sea labels
    g.fillStyle = 'rgba(70,46,22,0.78)'; g.textAlign = 'center';
    g.font = `italic 600 34px ${FONT_SERIF}`; g.fillText('MARE  INCOGNITUM', W * 0.35, H * 0.86);
    g.font = `italic 600 30px ${FONT_SERIF}`; g.fillText('OCEANUS  ORIENTALIS', W * 0.76, H * 0.6);
    g.font = `italic 24px ${FONT_SERIF}`; g.fillText('Sinus  Lunae', W * 0.36, H * 0.56);
    // sea serpent
    g.strokeStyle = ink; g.lineWidth = 5; g.lineCap = 'round';
    g.beginPath();
    for (let x = W * 0.3; x <= W * 0.46; x += 6) { const y = H * 0.72 + Math.sin(x * 0.09) * 16; x === W * 0.3 ? g.moveTo(x, y) : g.lineTo(x, y); }
    g.stroke();
    g.beginPath(); g.arc(W * 0.3, H * 0.72 - 16, 4, 0, TAU); g.fillStyle = ink; g.fill();
    g.lineWidth = 3; g.beginPath(); g.moveTo(W * 0.465, H * 0.71); g.lineTo(W * 0.485, H * 0.68); g.moveTo(W * 0.465, H * 0.73); g.lineTo(W * 0.49, H * 0.75); g.stroke();
    // little ship drawing
    g.save(); g.translate(W * 0.63, H * 0.66); g.rotate(-0.1); g.strokeStyle = ink; g.fillStyle = ink; g.lineWidth = 3;
    g.beginPath(); g.moveTo(-36, 10); g.quadraticCurveTo(0, 28, 40, 6); g.lineTo(30, 22); g.quadraticCurveTo(0, 32, -28, 22); g.closePath(); g.fill();
    g.fillRect(-2, -34, 3, 46); g.fillRect(-22, -14, 2.5, 26); g.fillRect(18, -10, 2.5, 22);
    g.beginPath(); g.moveTo(1, -32); g.quadraticCurveTo(24, -18, 1, -2); g.closePath(); g.fill();
    g.restore();
    // title cartouche
    const cx0 = W * 0.64, cy0 = 86, cw = 300, ch = 98;
    g.fillStyle = 'rgba(232,212,164,0.9)'; roundRect(g, cx0, cy0, cw, ch, 10); g.fill();
    g.strokeStyle = ink; g.lineWidth = 3; roundRect(g, cx0, cy0, cw, ch, 10); g.stroke();
    g.lineWidth = 1.3; roundRect(g, cx0 + 6, cy0 + 6, cw - 12, ch - 12, 7); g.stroke();
    g.fillStyle = 'rgba(52,34,16,0.94)'; g.textAlign = 'center';
    g.font = `600 30px ${FONT_SERIF}`; g.fillText('TABULA  MARIS', cx0 + cw / 2, cy0 + 42);
    g.font = `bold 26px ${FONT_CN}`; g.fillText('瓶 中 沧 海 海 图', cx0 + cw / 2, cy0 + 76);
    // north arrow top-left
    g.save(); g.translate(96, 104); g.fillStyle = 'rgba(60,40,20,0.9)';
    g.beginPath(); g.moveTo(0, -38); g.lineTo(13, 16); g.lineTo(0, 6); g.lineTo(-13, 16); g.closePath(); g.fill();
    g.font = `600 24px ${FONT_SERIF}`; g.textAlign = 'center'; g.fillText('N', 0, 42); g.restore();
    // aging & vignette
    for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(90,60,30,${0.05 + rnd() * 0.08})`; g.beginPath(); g.arc(rnd() * W, rnd() * H, 1 + rnd() * 3.5, 0, TAU); g.fill(); }
    const vg = g.createRadialGradient(W / 2, H / 2, H * 0.32, W / 2, H / 2, W * 0.66);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(0.8, 'rgba(60,38,16,0.16)'); vg.addColorStop(1, 'rgba(42,26,10,0.5)');
    g.fillStyle = vg; g.fillRect(0, 0, W, H);
  });
}

// --- oil painting: harbor at dusk (640 x 480) --------------------------------
function texPaintingHarbor() {
  return makeTex(640, 480, (g, W, H) => {
    const rnd = rng(1717);
    const sky = g.createLinearGradient(0, 0, 0, H * 0.66);
    sky.addColorStop(0, '#2a2a54'); sky.addColorStop(0.32, '#5f3a66'); sky.addColorStop(0.6, '#b8545c'); sky.addColorStop(0.82, '#ed8c52'); sky.addColorStop(1, '#f8c277');
    g.fillStyle = sky; g.fillRect(0, 0, W, H * 0.68);
    const sx = W * 0.4, sy = H * 0.65;
    const glow = g.createRadialGradient(sx, sy, 0, sx, sy, 230);
    glow.addColorStop(0, 'rgba(255,240,190,0.95)'); glow.addColorStop(0.2, 'rgba(255,196,116,0.6)'); glow.addColorStop(0.6, 'rgba(240,120,90,0.2)'); glow.addColorStop(1, 'rgba(180,80,100,0)');
    g.fillStyle = glow; g.fillRect(0, 0, W, H * 0.72);
    g.fillStyle = '#fff0c4'; g.beginPath(); g.arc(sx, sy, 30, 0, TAU); g.fill();
    const cloud = (cx, cy, cw, ch, dark, lit, n) => {
      for (let i = 0; i < n; i++) {
        const x = cx + (rnd() - 0.5) * cw, y = cy + (rnd() - 0.5) * ch, r = cw * (0.12 + rnd() * 0.18);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, hexToRgba(dark, 0.7)); gr.addColorStop(1, hexToRgba(dark, 0));
        g.save(); g.translate(x, y); g.scale(1, 0.4); g.translate(-x, -y); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.restore();
      }
      for (let i = 0; i < n; i++) {
        const x = cx + (rnd() - 0.5) * cw, y = cy + ch * 0.16 + (rnd() - 0.5) * ch * 0.3, r = cw * (0.08 + rnd() * 0.13);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, hexToRgba(lit, 0.55)); gr.addColorStop(1, hexToRgba(lit, 0));
        g.save(); g.translate(x, y); g.scale(1, 0.36); g.translate(-x, -y); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.restore();
      }
    };
    cloud(150, 120, 300, 70, 0x3a2b52, 0xf19a7c, 20);
    cloud(470, 150, 300, 74, 0x3c2d54, 0xffb47e, 20);
    cloud(300, 235, 360, 56, 0x5a3158, 0xffcf8a, 20);
    const sea = g.createLinearGradient(0, H * 0.66, 0, H);
    sea.addColorStop(0, '#f0a45e'); sea.addColorStop(0.12, '#c7684e'); sea.addColorStop(0.4, '#5d3d5c'); sea.addColorStop(1, '#1c2038');
    g.fillStyle = sea; g.fillRect(0, H * 0.66, W, H * 0.34);
    for (let i = 0; i < 34; i++) {
      const y = H * 0.675 + i * 4.4 + rnd() * 2;
      const sp = 16 + i * 2.4;
      g.fillStyle = `rgba(255,226,164,${0.5 - i * 0.011 + rnd() * 0.12})`;
      g.beginPath(); g.ellipse(sx + (rnd() - 0.5) * sp * 1.4, y, 10 + rnd() * sp * 0.7, 1.5 + rnd() * 1.6, 0, 0, TAU); g.fill();
    }
    for (let i = 0; i < 70; i++) {
      const y = H * 0.68 + rnd() * H * 0.3, x = rnd() * W, w = 20 + rnd() * 90;
      g.strokeStyle = rnd() > 0.5 ? 'rgba(26,24,44,0.4)' : 'rgba(255,180,120,0.2)'; g.lineWidth = 1 + rnd() * 2.4;
      g.beginPath(); g.moveTo(x, y); g.bezierCurveTo(x + w * 0.3, y - 3, x + w * 0.7, y + 3, x + w, y); g.stroke();
    }
    // right cliff + lighthouse
    g.fillStyle = '#1c1830';
    g.beginPath(); g.moveTo(W, H * 0.3); g.lineTo(W * 0.86, H * 0.42); g.quadraticCurveTo(W * 0.8, H * 0.52, W * 0.8, H * 0.72); g.lineTo(W, H * 0.76); g.closePath(); g.fill();
    g.fillStyle = '#151224'; g.beginPath(); g.moveTo(W, H * 0.62); g.quadraticCurveTo(W * 0.9, H * 0.68, W * 0.88, H * 0.8); g.lineTo(W, H * 0.84); g.closePath(); g.fill();
    g.save(); g.translate(W * 0.915, H * 0.3);
    g.fillStyle = '#e9dcc2'; g.beginPath(); g.moveTo(-15, 68); g.lineTo(-9, -28); g.lineTo(9, -28); g.lineTo(15, 68); g.closePath(); g.fill();
    g.fillStyle = '#8c2a26'; g.fillRect(-14, 10, 28, 16); g.fillRect(-11, -20, 22, 12);
    g.fillStyle = '#1b1830'; g.beginPath(); g.moveTo(-13, -28); g.lineTo(0, -48); g.lineTo(13, -28); g.closePath(); g.fill();
    g.fillStyle = '#ffd98c'; g.fillRect(-8, -38, 16, 10);
    g.restore();
    const beam = g.createLinearGradient(W * 0.915, H * 0.24, W * 0.35, H * 0.19);
    beam.addColorStop(0, 'rgba(255,224,150,0.65)'); beam.addColorStop(1, 'rgba(255,224,150,0)');
    g.fillStyle = beam; g.beginPath(); g.moveTo(W * 0.91, H * 0.235); g.lineTo(W * 0.3, H * 0.15); g.lineTo(W * 0.3, H * 0.25); g.lineTo(W * 0.905, H * 0.255); g.closePath(); g.fill();
    // town silhouette along horizon left
    for (let i = 0; i < 16; i++) {
      const x = 10 + i * 21 + rnd() * 6, h = 16 + rnd() * 26, w = 18 + rnd() * 14;
      g.fillStyle = '#231d36';
      g.fillRect(x, H * 0.67 - h, w, h + 4);
      g.beginPath(); g.moveTo(x - 3, H * 0.67 - h); g.lineTo(x + w / 2, H * 0.67 - h - 12 - rnd() * 8); g.lineTo(x + w + 3, H * 0.67 - h); g.closePath(); g.fill();
      if (rnd() > 0.35) { g.fillStyle = 'rgba(255,196,110,0.9)'; g.fillRect(x + w * 0.3, H * 0.67 - h * 0.6, 4, 5); }
    }
    // sailboats silhouettes
    const boat = (x, y, s, col) => {
      g.fillStyle = col;
      g.beginPath(); g.moveTo(x - 30 * s, y); g.quadraticCurveTo(x, y + 12 * s, x + 32 * s, y - 2 * s); g.lineTo(x + 24 * s, y + 10 * s); g.quadraticCurveTo(x, y + 14 * s, x - 24 * s, y + 8 * s); g.closePath(); g.fill();
      g.fillRect(x - 1.5 * s, y - 48 * s, 3 * s, 48 * s);
      g.beginPath(); g.moveTo(x + 2 * s, y - 46 * s); g.quadraticCurveTo(x + 26 * s, y - 22 * s, x + 2 * s, y - 4 * s); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(x - 3 * s, y - 34 * s); g.quadraticCurveTo(x - 20 * s, y - 16 * s, x - 3 * s, y - 6 * s); g.closePath(); g.fill();
    };
    boat(180, H * 0.78, 1.0, '#1d1933');
    boat(432, H * 0.74, 0.7, '#241d38');
    boat(330, H * 0.84, 0.55, '#18152c');
    // foreground quay & lantern
    g.fillStyle = '#121022';
    g.beginPath(); g.moveTo(0, H); g.lineTo(0, H * 0.86); g.quadraticCurveTo(W * 0.25, H * 0.82, W * 0.48, H * 0.9); g.lineTo(W * 0.6, H); g.closePath(); g.fill();
    g.save(); g.translate(82, H * 0.86);
    g.fillStyle = '#1c1830'; g.fillRect(-5, -112, 10, 114); g.fillRect(-26, -108, 52, 6);
    g.fillStyle = '#ffcf7c'; roundRect(g, -13, -104, 26, 34, 5); g.fill();
    const lg = g.createRadialGradient(0, -86, 2, 0, -86, 76); lg.addColorStop(0, 'rgba(255,210,130,0.75)'); lg.addColorStop(1, 'rgba(255,180,100,0)');
    g.fillStyle = lg; g.beginPath(); g.arc(0, -86, 76, 0, TAU); g.fill();
    g.restore();
    for (let i = 0; i < 700; i++) { g.fillStyle = rnd() > 0.5 ? 'rgba(255,240,210,0.025)' : 'rgba(10,8,10,0.05)'; g.fillRect(rnd() * W, rnd() * H, 8 + rnd() * 24, 1 + rnd() * 3); }
    const vg = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, W * 0.66);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(10,6,8,0.5)'); g.fillStyle = vg; g.fillRect(0, 0, W, H);
  });
}

// --- portrait painting: the lighthouse at dusk (512 x 640) -------------------
function texPaintingKeeper() {
  return makeTex(512, 640, (g, W, H) => {
    const rnd = rng(1818);
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#14172f'); sky.addColorStop(0.35, '#332a54'); sky.addColorStop(0.62, '#7a3d5a'); sky.addColorStop(0.8, '#c96a52'); sky.addColorStop(0.9, '#e9a05e'); sky.addColorStop(1, '#2a2438');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 70; i++) { g.fillStyle = `rgba(255,236,214,${0.25 + rnd() * 0.5})`; g.beginPath(); g.arc(rnd() * W, rnd() * H * 0.42, 0.8 + rnd() * 1.5, 0, TAU); g.fill(); }
    const cloud = (cx, cy, cw, ch, dark, lit, n) => {
      for (let i = 0; i < n; i++) { const x = cx + (rnd() - 0.5) * cw, y = cy + (rnd() - 0.5) * ch, r = cw * (0.12 + rnd() * 0.18); const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, hexToRgba(dark, 0.75)); gr.addColorStop(1, hexToRgba(dark, 0)); g.save(); g.translate(x, y); g.scale(1, 0.42); g.translate(-x, -y); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.restore(); }
      for (let i = 0; i < n; i++) { const x = cx + (rnd() - 0.5) * cw, y = cy + ch * 0.16 + (rnd() - 0.5) * ch * 0.3, r = cw * (0.08 + rnd() * 0.12); const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, hexToRgba(lit, 0.55)); gr.addColorStop(1, hexToRgba(lit, 0)); g.save(); g.translate(x, y); g.scale(1, 0.38); g.translate(-x, -y); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.restore(); }
    };
    cloud(140, 130, 280, 76, 0x2a2546, 0xc45f7c, 20);
    cloud(380, 210, 260, 70, 0x352b50, 0xf29a76, 20);
    cloud(220, 300, 300, 60, 0x4a2f50, 0xffb87e, 18);
    const sea = g.createLinearGradient(0, H * 0.78, 0, H);
    sea.addColorStop(0, '#d98a5e'); sea.addColorStop(0.25, '#6a4460'); sea.addColorStop(1, '#161b32');
    g.fillStyle = sea; g.fillRect(0, H * 0.79, W, H * 0.21);
    g.fillStyle = '#19162b';
    g.beginPath(); g.moveTo(0, H); g.lineTo(0, H * 0.74); g.quadraticCurveTo(W * 0.22, H * 0.68, W * 0.38, H * 0.73); g.quadraticCurveTo(W * 0.58, H * 0.78, W * 0.66, H * 0.9); g.lineTo(W * 0.74, H); g.closePath(); g.fill();
    g.fillStyle = '#221c36';
    g.beginPath(); g.moveTo(0, H); g.lineTo(0, H * 0.84); g.quadraticCurveTo(W * 0.3, H * 0.8, W * 0.52, H * 0.9); g.lineTo(W * 0.6, H); g.closePath(); g.fill();
    g.save(); g.translate(210, 252);
    const lh = g.createLinearGradient(-50, 0, 50, 0);
    lh.addColorStop(0, '#f0e2c4'); lh.addColorStop(0.55, '#d9c8a8'); lh.addColorStop(1, '#7c6c60');
    g.fillStyle = lh; g.beginPath(); g.moveTo(-50, 260); g.lineTo(-28, 0); g.lineTo(28, 0); g.lineTo(50, 260); g.closePath(); g.fill();
    g.fillStyle = '#8e2f2a'; g.beginPath(); g.moveTo(-42, 150); g.lineTo(-37, 96); g.lineTo(37, 96); g.lineTo(42, 150); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(-34, 40); g.lineTo(-30, 0); g.lineTo(30, 0); g.lineTo(34, 40); g.closePath(); g.fill();
    g.fillStyle = '#241c30'; g.fillRect(-42, -16, 84, 16);
    g.fillStyle = '#2c2238'; g.fillRect(-36, -24, 6, 10); g.fillRect(30, -24, 6, 10); g.fillRect(-2, -24, 4, 10);
    g.fillStyle = 'rgba(255,214,130,0.95)'; roundRect(g, -24, -58, 48, 36, 4); g.fill();
    g.fillStyle = 'rgba(255,244,206,0.95)'; roundRect(g, -12, -50, 24, 22, 3); g.fill();
    g.fillStyle = '#200f14'; g.fillRect(-26, -60, 52, 5);
    g.beginPath(); g.moveTo(-32, -60); g.quadraticCurveTo(0, -96, 32, -60); g.closePath(); g.fill();
    g.fillRect(-2, -102, 4, 14);
    const gg = g.createRadialGradient(0, -40, 2, 0, -40, 150);
    gg.addColorStop(0, 'rgba(255,232,170,0.85)'); gg.addColorStop(0.3, 'rgba(255,196,120,0.35)'); gg.addColorStop(1, 'rgba(255,180,100,0)');
    g.fillStyle = gg; g.beginPath(); g.arc(0, -40, 150, 0, TAU); g.fill();
    g.fillStyle = 'rgba(255,226,160,0.42)';
    g.beginPath(); g.moveTo(-24, -52); g.lineTo(-160, -92); g.lineTo(-160, -56); g.lineTo(-24, -30); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(24, -52); g.lineTo(180, -96); g.lineTo(180, -62); g.lineTo(24, -30); g.closePath(); g.fill();
    g.fillStyle = '#2a1d2c'; g.beginPath(); g.moveTo(-13, 260); g.lineTo(-13, 206); g.quadraticCurveTo(0, 194, 13, 206); g.lineTo(13, 260); g.closePath(); g.fill();
    g.fillStyle = 'rgba(255,210,130,0.9)'; roundRect(g, -8, 120, 16, 24, 6); g.fill();
    g.restore();
    for (let i = 0; i < 28; i++) {
      const x = W * (0.6 + rnd() * 0.4), y = H * (0.86 + rnd() * 0.12);
      g.strokeStyle = `rgba(240,224,204,${0.16 + rnd() * 0.3})`; g.lineWidth = 1.4 + rnd() * 2.4;
      g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + 12, y - 6 - rnd() * 5, x + 28 + rnd() * 16, y); g.stroke();
    }
    g.fillStyle = '#0d0c18'; g.beginPath(); g.moveTo(0, H); g.lineTo(0, H * 0.9); g.quadraticCurveTo(50, H * 0.86, 90, H * 0.95); g.lineTo(110, H); g.closePath(); g.fill();
    for (let i = 0; i < 600; i++) { g.fillStyle = rnd() > 0.5 ? 'rgba(255,240,210,0.025)' : 'rgba(8,6,12,0.05)'; g.fillRect(rnd() * W, rnd() * H, 8 + rnd() * 22, 1 + rnd() * 3); }
    const vg = g.createRadialGradient(W / 2, H / 2, H * 0.28, W / 2, H / 2, W * 0.72);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(8,6,12,0.55)'); g.fillStyle = vg; g.fillRect(0, 0, W, H);
  });
}

// --- oil painting: the leviathan at dusk (768 x 512) ------------------------
function texPaintingWhale() {
  return makeTex(768, 512, (g, W, H) => {
    const rnd = rng(1919);
    // sky
    const sky = g.createLinearGradient(0, 0, 0, H * 0.62);
    sky.addColorStop(0, '#10162e'); sky.addColorStop(0.35, '#26264e'); sky.addColorStop(0.65, '#5b3a66'); sky.addColorStop(0.86, '#bd5f66'); sky.addColorStop(1, '#f0a068');
    g.fillStyle = sky; g.fillRect(0, 0, W, H * 0.64);
    for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(255,238,214,${0.2 + rnd() * 0.55})`; g.beginPath(); g.arc(rnd() * W, rnd() * H * 0.4, 0.7 + rnd() * 1.5, 0, TAU); g.fill(); }
    const mx = 560, my = 128;
    const halo = g.createRadialGradient(mx, my, 8, mx, my, 190);
    halo.addColorStop(0, 'rgba(255,242,208,0.8)'); halo.addColorStop(0.2, 'rgba(240,220,190,0.35)'); halo.addColorStop(1, 'rgba(160,150,190,0)');
    g.fillStyle = halo; g.fillRect(mx - 190, my - 190, 380, 380);
    g.fillStyle = '#f5ebcc'; g.beginPath(); g.arc(mx, my, 36, 0, TAU); g.fill();
    g.fillStyle = 'rgba(196,184,156,0.4)'; g.beginPath(); g.arc(mx - 9, my - 5, 8, 0, TAU); g.fill(); g.beginPath(); g.arc(mx + 12, my + 10, 5, 0, TAU); g.fill();
    const cloud = (cx, cy, cw, ch, dark, lit, n) => {
      for (let i = 0; i < n; i++) { const x = cx + (rnd() - 0.5) * cw, y = cy + (rnd() - 0.5) * ch, r = cw * (0.1 + rnd() * 0.18); const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, hexToRgba(dark, 0.72)); gr.addColorStop(1, hexToRgba(dark, 0)); g.save(); g.translate(x, y); g.scale(1, 0.4); g.translate(-x, -y); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.restore(); }
      for (let i = 0; i < n; i++) { const x = cx + (rnd() - 0.5) * cw, y = cy + ch * 0.15 + (rnd() - 0.5) * ch * 0.3, r = cw * (0.07 + rnd() * 0.12); const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, hexToRgba(lit, 0.5)); gr.addColorStop(1, hexToRgba(lit, 0)); g.save(); g.translate(x, y); g.scale(1, 0.36); g.translate(-x, -y); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.restore(); }
    };
    cloud(170, 150, 330, 86, 0x1c2440, 0xa06a8c, 22);
    cloud(450, 230, 380, 80, 0x2a2b50, 0xf0907c, 24);
    cloud(660, 280, 260, 64, 0x332c52, 0xffb47e, 18);
    cloud(260, 300, 320, 56, 0x3b2f54, 0xf8b888, 18);
    // sea
    const sea = g.createLinearGradient(0, H * 0.6, 0, H);
    sea.addColorStop(0, '#d08862'); sea.addColorStop(0.08, '#5c5368'); sea.addColorStop(0.32, '#1f3d4c'); sea.addColorStop(1, '#0a1a24');
    g.fillStyle = sea; g.fillRect(0, H * 0.6, W, H * 0.4);
    // moon path on water
    for (let i = 0; i < 34; i++) {
      const y = H * 0.62 + i * 4.6 + rnd() * 2; const sp = 14 + i * 2.6;
      g.fillStyle = `rgba(244,236,210,${0.42 - i * 0.009 + rnd() * 0.12})`;
      g.beginPath(); g.ellipse(mx + (rnd() - 0.5) * sp * 1.8 - 40, y, 9 + rnd() * sp * 0.7, 1.4 + rnd() * 1.6, 0, 0, TAU); g.fill();
    }
    for (let i = 0; i < 90; i++) {
      const y = H * 0.63 + rnd() * H * 0.34, x = rnd() * W, w = 26 + rnd() * 100;
      g.strokeStyle = rnd() > 0.5 ? 'rgba(8,20,30,0.45)' : 'rgba(130,165,170,0.16)'; g.lineWidth = 1.2 + rnd() * 2.4;
      g.beginPath(); g.moveTo(x, y); g.bezierCurveTo(x + w * 0.3, y - 3 - rnd() * 4, x + w * 0.7, y + 3, x + w, y - rnd() * 3); g.stroke();
    }
    // ---- breaching whale ----
    g.save();
    // back / head emerging (big arc)
    const bodyG = g.createLinearGradient(0, 250, 0, 430);
    bodyG.addColorStop(0, '#34405e'); bodyG.addColorStop(0.5, '#212b45'); bodyG.addColorStop(1, '#131b2e');
    g.fillStyle = bodyG;
    g.beginPath();
    g.moveTo(52, 405); g.bezierCurveTo(95, 330, 190, 288, 300, 300);
    g.bezierCurveTo(390, 310, 450, 356, 468, 412);
    g.bezierCurveTo(400, 432, 330, 448, 240, 450); g.bezierCurveTo(160, 450, 100, 432, 52, 405); g.closePath(); g.fill();
    // pale belly pleats
    g.strokeStyle = 'rgba(150,170,190,0.32)'; g.lineWidth = 2.2;
    for (let k = 0; k < 6; k++) { g.beginPath(); g.moveTo(84 + k * 8, 398 + k * 2); g.bezierCurveTo(170, 366 + k * 7, 300, 382 + k * 8, 448, 408 + k * 2); g.stroke(); }
    // mouth line & eye
    g.strokeStyle = '#0c1220'; g.lineWidth = 4; g.beginPath(); g.moveTo(56, 404); g.bezierCurveTo(110, 396, 170, 392, 232, 404); g.stroke();
    g.fillStyle = '#e8e2cc'; g.beginPath(); g.ellipse(168, 356, 8, 7, 0.2, 0, TAU); g.fill();
    g.fillStyle = '#0c1220'; g.beginPath(); g.arc(170, 356, 4, 0, TAU); g.fill();
    // dorsal fin
    g.fillStyle = '#1b243b'; g.beginPath(); g.moveTo(430, 350); g.quadraticCurveTo(470, 322, 494, 356); g.quadraticCurveTo(470, 358, 458, 380); g.closePath(); g.fill();
    // tail fluke rising at right
    g.fillStyle = '#1a2338';
    g.beginPath(); g.moveTo(640, 470); g.bezierCurveTo(628, 400, 632, 330, 652, 276);
    g.bezierCurveTo(668, 292, 692, 316, 720, 322); g.bezierCurveTo(704, 340, 678, 356, 668, 384);
    g.bezierCurveTo(692, 370, 720, 356, 746, 360); g.bezierCurveTo(730, 398, 700, 436, 676, 476); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(170,190,210,0.25)'; g.lineWidth = 3; g.beginPath(); g.moveTo(650, 372); g.bezierCurveTo(652, 330, 656, 300, 660, 286); g.stroke();
    // splash / foam ring at the waterline
    const foam = g.createRadialGradient(250, 428, 10, 250, 428, 250);
    foam.addColorStop(0, 'rgba(224,236,232,0.55)'); foam.addColorStop(0.55, 'rgba(170,204,206,0.22)'); foam.addColorStop(1, 'rgba(120,170,180,0)');
    g.fillStyle = foam; g.beginPath(); g.ellipse(240, 430, 250, 42, 0, 0, TAU); g.fill();
    for (let i = 0; i < 60; i++) {
      const x = 40 + rnd() * 480, y = 404 + rnd() * 62;
      g.fillStyle = `rgba(236,244,238,${0.25 + rnd() * 0.5})`; g.beginPath(); g.arc(x, y, 1 + rnd() * 3.5, 0, TAU); g.fill();
    }
    // distant ship silhouette on horizon
    g.fillStyle = '#131c30'; g.beginPath(); g.moveTo(74, 318); g.lineTo(118, 318); g.lineTo(110, 326); g.lineTo(82, 326); g.closePath(); g.fill();
    g.fillRect(94, 290, 2.2, 28); g.beginPath(); g.moveTo(97, 292); g.lineTo(112, 308); g.lineTo(97, 310); g.closePath(); g.fill();
    g.restore();
    // gulls
    g.strokeStyle = 'rgba(18,22,38,0.8)'; g.lineWidth = 2.2; g.lineCap = 'round';
    for (const [bx, by, bs] of [[300, 180, 10], [340, 200, 8], [262, 210, 7], [610, 210, 8]]) { g.beginPath(); g.moveTo(bx - bs, by - bs * 0.3); g.quadraticCurveTo(bx - bs * 0.4, by - bs * 0.6, bx, by); g.quadraticCurveTo(bx + bs * 0.4, by - bs * 0.6, bx + bs, by - bs * 0.3); g.stroke(); }
    for (let i = 0; i < 800; i++) { g.fillStyle = rnd() > 0.5 ? 'rgba(255,240,210,0.025)' : 'rgba(8,8,14,0.05)'; g.fillRect(rnd() * W, rnd() * H, 8 + rnd() * 24, 1 + rnd() * 3); }
    const vg = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, W * 0.68);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(8,6,10,0.52)'); g.fillStyle = vg; g.fillRect(0, 0, W, H);
  });
}

// --- equirectangular reflection environment (for brass / glassy materials) --
function makeEnvTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0, '#2c211c'); grd.addColorStop(0.40, '#6b4630'); grd.addColorStop(0.54, '#a06a3e');
  grd.addColorStop(0.66, '#3a261c'); grd.addColorStop(1, '#160f0c');
  g.fillStyle = grd; g.fillRect(0, 0, 512, 256);
  const blob = (x, y, r, col) => {
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, col); rg.addColorStop(0.5, col.replace(/[\d.]+\)$/, '0.4)')); rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg; g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  blob(110, 104, 78, 'rgba(255,218,155,0.95)');
  blob(360, 108, 92, 'rgba(255,172,102,0.85)');
  blob(250, 86, 58, 'rgba(255,238,205,0.85)');
  blob(470, 116, 66, 'rgba(255,138,98,0.8)');
  blob(26, 122, 66, 'rgba(255,164,98,0.75)');
  // cool dusk window reflection strip
  const wg = g.createLinearGradient(0, 62, 0, 150);
  wg.addColorStop(0, 'rgba(124,112,196,0.8)'); wg.addColorStop(0.55, 'rgba(238,136,124,0.85)'); wg.addColorStop(1, 'rgba(255,196,130,0.85)');
  g.fillStyle = wg; g.fillRect(332, 66, 58, 78);
  const t = new THREE.CanvasTexture(c);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

// ===========================================================================
// MAIN
// ===========================================================================
export function createRoom(scene, opts = {}) {
  const __t0 = (typeof performance !== 'undefined' ? performance.now() : 0);
  const root = new THREE.Group();
  root.name = 'room-root';
  const walls = makeWalls();
  const B = new Batch();          // static merged world geometry
  const animated = {};            // handles for update()
  const glowGroup = new THREE.Group();
  glowGroup.name = 'room-glows';
  root.add(glowGroup);

  // ---- shared textures & materials ---------------------------------------
  const envTex = makeEnvTexture();
  const T = {
    table: texTable(),
    floor: texFloor(),
    wall: texWallpaper(),
    ceiling: texCeiling(),
    rug: texRug(),
    sky: texSky(),
    glow: texGlow(),
    mote: texMote(),
    shadow: texShadow(),
    sheer: texSheer(),
    beam: texBeam(),
    spine: texSpineAtlas(),
    hero: texHeroBooks(),
    log: texLogbook(),
    nameplate: texNameplate(),
    runner: texRunner(),
    pages: texPages(),
    compass: texCompass(),
    flame: texFlame(),
    globe: texGlobe(),
    fanlight: texFanlight(),
    brig: texPaintingBrig(),
    chart: texChart(),
    harbor: texPaintingHarbor(),
    keeper: texPaintingKeeper(),
    whale: texPaintingWhale(),
  };

  const M = {};
  const std = (o) => new THREE.MeshStandardMaterial(o);
  M.wood = std({ vertexColors: true, roughness: 0.6, metalness: 0.03, envMap: envTex, envMapIntensity: 0.22 });
  M.stone = std({ vertexColors: true, roughness: 0.92, metalness: 0.0, envMap: envTex, envMapIntensity: 0.1 });
  M.brass = std({ vertexColors: true, roughness: 0.3, metalness: 0.86, envMap: envTex, envMapIntensity: 1.0 });
  M.leather = std({ vertexColors: true, roughness: 0.56, metalness: 0.02, envMap: envTex, envMapIntensity: 0.3 });
  M.fabric = std({ vertexColors: true, roughness: 0.93, metalness: 0.0, side: THREE.DoubleSide });
  M.paper = std({ vertexColors: true, roughness: 0.86, metalness: 0.0 });
  M.matte = std({ vertexColors: true, roughness: 0.78, metalness: 0.02, envMap: envTex, envMapIntensity: 0.2 });
  M.emissive = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  M.floor = std({ map: T.floor, roughness: 0.72, metalness: 0.0, envMap: envTex, envMapIntensity: 0.18 });
  M.rug = std({ map: T.rug, roughness: 0.96, metalness: 0.0 });
  M.tableTop = std({ map: T.table, roughness: 0.46, metalness: 0.0, envMap: envTex, envMapIntensity: 0.32 });
  M.wall = std({ map: T.wall, vertexColors: true, roughness: 0.9, metalness: 0.0 });
  M.ceiling = std({ map: T.ceiling, vertexColors: true, roughness: 0.92, metalness: 0.0 });
  M.sky = new THREE.MeshBasicMaterial({ map: T.sky, toneMapped: false });
  M.pages = std({ map: T.pages, roughness: 0.9, metalness: 0.0 });
  M.runner = std({ map: T.runner, roughness: 0.92, metalness: 0.0 });
  M.nameplate = std({ map: T.nameplate, roughness: 0.36, metalness: 0.62, envMap: envTex, envMapIntensity: 0.9 });
  M.hero = std({ map: T.hero, roughness: 0.5, metalness: 0.08, envMap: envTex, envMapIntensity: 0.35 });
  M.logbook = std({ map: T.log, roughness: 0.88, metalness: 0.0 });
  M.compass = std({ map: T.compass, roughness: 0.5, metalness: 0.1 });
  M.globe = std({ map: T.globe, roughness: 0.55, metalness: 0.05, envMap: envTex, envMapIntensity: 0.3 });
  M.brig = std({ map: T.brig, roughness: 0.6, metalness: 0.0, envMap: envTex, envMapIntensity: 0.15 });
  M.chart = std({ map: T.chart, roughness: 0.85, metalness: 0.0 });
  M.harbor = std({ map: T.harbor, roughness: 0.6, metalness: 0.0 });
  M.keeper = std({ map: T.keeper, roughness: 0.6, metalness: 0.0 });
  M.whale = std({ map: T.whale, roughness: 0.6, metalness: 0.0, envMap: envTex, envMapIntensity: 0.12 });
  M.fanlight = new THREE.MeshBasicMaterial({ map: T.fanlight, transparent: true, toneMapped: false, depthWrite: false });
  M.flame = new THREE.MeshBasicMaterial({ map: T.flame, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, color: 0xffd9a0 });
  M.shadow = new THREE.MeshBasicMaterial({ map: T.shadow, transparent: true, depthWrite: false, toneMapped: false });
  M.instBooks = std({ map: T.spine, roughness: 0.72, metalness: 0.04, envMap: envTex, envMapIntensity: 0.22 });
  M.instBooks.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aCell;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_MAP\n  vMapUv = (vMapUv + aCell) * 0.25;\n#endif');
  };
  M.instBooks.customProgramCacheKey = () => 'room-instanced-books-v1';
  const glowMat = (color, opacity) => new THREE.SpriteMaterial({
    map: T.glow, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const addGlow = (x, y, z, sx, sy, color = 0xffb060, opacity = 0.8) => {
    const s = new THREE.Sprite(glowMat(color, opacity));
    s.position.set(x, y, z);
    s.scale.set(sx, sy, 1);
    s.renderOrder = 6;
    glowGroup.add(s);
    return s;
  };
  animated.addGlow = addGlow;

  // ---- lights (owned by the room module; do not rely on main for these) --
  const lights = {};
  lights.hemi = new THREE.HemisphereLight(0xc9c6ea, 0x3a241c, 0.66);
  lights.ambient = new THREE.AmbientLight(0xffcfa8, 0.10);
  lights.chandelier = new THREE.PointLight(0xffc489, 540, 44, 2);
  lights.chandelier.position.set(-3.2, 9.55, -2.4);
  lights.fire = new THREE.PointLight(0xff8a3c, 78, 30, 2);
  lights.fire.position.set(-13.2, -3.2, -1.6);
  lights.fill = new THREE.PointLight(0xffe2cc, 76, 28, 2);
  lights.fill.position.set(2.6, 5.4, 5.6);
  lights.dir = new THREE.DirectionalLight(0xffcfc0, 0.42);
  lights.dir.position.set(-6, 10, -12);
  lights.flash = new THREE.PointLight(0xcfe0ff, 0, 52, 2);
  lights.flash.position.set(-5.8, 6.0, -10.5);
  for (const k of Object.keys(lights)) root.add(lights[k]);

  // =========================================================================
  // 1. Room shell: floor, rug, wallpaper, wainscot, ceiling, beams, cornice
  // =========================================================================
  {
    // floor
    const fg = new THREE.PlaneGeometry(HALF * 2, HALF * 2);
    fg.rotateX(-Math.PI / 2);
    const uv = fg.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 5, uv.getY(i) * 5);
    const floorMesh = new THREE.Mesh(fg, M.floor);
    floorMesh.position.y = FLOOR;
    floorMesh.name = 'room-floor';
    root.add(floorMesh);

    // rug
    const rugG = new THREE.PlaneGeometry(23, 16.6);
    rugG.rotateX(-Math.PI / 2);
    const rugMesh = new THREE.Mesh(rugG, M.rug);
    rugMesh.position.y = FLOOR + 0.035;
    rugMesh.name = 'room-rug';
    root.add(rugMesh);
    // rug fringe (two short ends)
    addBox(B, 'paper', 0.26, 0.035, 16.5, -11.62, FLOOR + 0.05, 0, shade(PAL.cream, 0.7));
    addBox(B, 'paper', 0.26, 0.035, 16.5, 11.62, FLOOR + 0.05, 0, shade(PAL.cream, 0.7));

    // wallpaper planes with baked vertical gradient (vertex colors)
    for (const id of WALL_IDS) {
      const wall = walls[id];
      const h = CEIL - WAINSCOT_TOP;
      const g = new THREE.PlaneGeometry(HALF * 2, h, 2, 8);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (HALF * 2 / 3.3), uv.getY(i) * (h / 3.3));
      const pos = g.attributes.position;
      const cols = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const t = (pos.getY(i) + h / 2) / h; // 0 bottom, 1 top
        const c = new THREE.Color(1.0, 0.92, 0.82).lerp(new THREE.Color(0.42, 0.42, 0.56), Math.pow(t, 0.85));
        cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      g.translate(0, WAINSCOT_TOP + h / 2, 0.002);
      g.applyMatrix4(wall.matrix);
      B.add('wall', g, null, null);
    }

    // wainscot on all four walls
    for (const id of WALL_IDS) {
      const wall = walls[id];
      const S0 = -HALF, S1 = HALF;
      // backing board
      wBox(B, 'wood', wall, S0, S1, FLOOR, WAINSCOT_TOP + 0.06, 0.006, 0.075, shade(PAL.walnutDk, 0.9));
      // baseboard
      wBox(B, 'wood', wall, S0, S1, FLOOR, FLOOR + 0.62, 0.075, 0.21, shade(PAL.walnut, 0.95));
      wBox(B, 'wood', wall, S0, S1, FLOOR + 0.56, FLOOR + 0.66, 0.21, 0.26, PAL.walnutLt);
      // chair rail
      wBox(B, 'wood', wall, S0, S1, -1.66, -1.42, 0.075, 0.23, PAL.walnut);
      wBox(B, 'wood', wall, S0, S1, -1.56, -1.44, 0.23, 0.30, PAL.walnutLt);
      wBox(B, 'wood', wall, S0, S1, -1.42, -1.30, 0.075, 0.19, shade(PAL.walnutLt, 0.85));
      // stiles + panels
      const bays = 12;
      const bayW = (S1 - S0) / bays;
      const yPanel0 = FLOOR + 0.66, yPanel1 = -1.66;
      for (let i = 0; i <= bays; i++) {
        const s = S0 + i * bayW;
        wBox(B, 'wood', wall, s - 0.16, s + 0.16, yPanel0, yPanel1, 0.06, 0.17, PAL.walnut);
        wBox(B, 'wood', wall, s - 0.05, s + 0.05, yPanel0, yPanel1, 0.17, 0.19, shade(PAL.walnutLt, 0.9));
        if (i < bays) {
          const a = s + 0.16, b = s + bayW - 0.16;
          // recessed panel + raised field
          wBox(B, 'wood', wall, a, b, yPanel0, yPanel1, 0.06, 0.10, shade(PAL.walnutDk, 0.82));
          wBox(B, 'wood', wall, a + 0.2, b - 0.2, yPanel0 + 0.2, yPanel1 - 0.2, 0.10, 0.13, shade(PAL.walnut, 0.92));
          wBox(B, 'wood', wall, a + 0.3, b - 0.3, yPanel0 + 0.3, yPanel1 - 0.3, 0.13, 0.145, shade(PAL.walnut, 1.06));
        }
      }
      // corner pilasters up to the crown
      for (const s of [S0 + 0.3, S1 - 0.3]) {
        wBox(B, 'wood', wall, s - 0.26, s + 0.26, WAINSCOT_TOP, CEIL - 0.55, 0.006, 0.16, PAL.walnut);
        wBox(B, 'wood', wall, s - 0.33, s + 0.33, WAINSCOT_TOP, WAINSCOT_TOP + 0.22, 0.006, 0.22, PAL.walnutLt);
        wBox(B, 'wood', wall, s - 0.33, s + 0.33, CEIL - 0.85, CEIL - 0.6, 0.006, 0.24, PAL.walnutLt);
      }
      // crown molding at ceiling + picture rail
      wBox(B, 'wood', wall, S0, S1, CEIL - 0.28, CEIL, 0.006, 0.24, PAL.walnutDk);
      wBox(B, 'wood', wall, S0, S1, CEIL - 0.56, CEIL - 0.28, 0.006, 0.36, PAL.walnut);
      wBox(B, 'wood', wall, S0, S1, CEIL - 0.82, CEIL - 0.56, 0.006, 0.46, shade(PAL.walnut, 0.85));
      wBox(B, 'wood', wall, S0, S1, 10.72, 10.82, 0.006, 0.10, PAL.walnutLt);
    }

    // ceiling plane with baked radial falloff
    const cg = new THREE.PlaneGeometry(HALF * 2, HALF * 2, 8, 8);
    cg.rotateX(Math.PI / 2);
    const cuv = cg.attributes.uv;
    for (let i = 0; i < cuv.count; i++) cuv.setXY(i, cuv.getX(i) * 4, cuv.getY(i) * 4);
    const cp = cg.attributes.position;
    const ccol = new Float32Array(cp.count * 3);
    for (let i = 0; i < cp.count; i++) {
      const d = Math.hypot(cp.getX(i) - (-3), cp.getZ(i) - (-2)) / 22;
      const f = clamp(1.05 - d * 0.55, 0.42, 1.05);
      ccol[i * 3] = f; ccol[i * 3 + 1] = f * 0.94; ccol[i * 3 + 2] = f * 0.9;
    }
    cg.setAttribute('color', new THREE.BufferAttribute(ccol, 3));
    const ceilMesh = new THREE.Mesh(cg, M.ceiling);
    ceilMesh.position.y = CEIL - 0.02;
    ceilMesh.name = 'room-ceiling';
    root.add(ceilMesh);

    // ceiling beams (coffered grid)
    const beams = 6;
    for (let i = 0; i <= beams; i++) {
      const p = -HALF + (i / beams) * HALF * 2;
      addBox(B, 'wood', HALF * 2, 0.42, 0.5, 0, CEIL - 0.2, p, shade(PAL.walnutDk, 1.05));
      addBox(B, 'wood', HALF * 2, 0.1, 0.62, 0, CEIL - 0.45, p, shade(PAL.walnut, 0.9));
      addBox(B, 'wood', 0.5, 0.42, HALF * 2, p, CEIL - 0.22, 0, shade(PAL.walnutDk, 1.05));
      addBox(B, 'wood', 0.62, 0.1, HALF * 2, p, CEIL - 0.45, 0, shade(PAL.walnut, 0.9));
    }
  }

  // =========================================================================
  // 2. North wall: tall multi-pane window, dusk sky, curtains, sill lantern
  // =========================================================================
  {
    const WN = walls.N;
    const WX0 = -9.9, WX1 = -1.7, WY0 = -1.25, WY1 = 9.6;
    const CW = WX1 - WX0, CH = WY1 - WY0, CX = (WX0 + WX1) / 2, CY = (WY0 + WY1) / 2;
    // sky plane (just in front of the wallpaper plane)
    const skyG = new THREE.PlaneGeometry(CW, CH);
    skyG.translate(CX, CY, 0.06);
    skyG.applyMatrix4(WN.matrix);
    const skyMesh = new THREE.Mesh(skyG, M.sky);
    skyMesh.name = 'window-sky';
    skyMesh.renderOrder = 1;
    root.add(skyMesh);
    animated.skyMat = M.sky;

    // glass sheen (very subtle)
    // architrave casing
    wBox(B, 'wood', WN, WX0 - 0.42, WX0, WY0 - 0.1, WY1 + 0.42, 0.04, 0.5, PAL.walnut);
    wBox(B, 'wood', WN, WX0 - 0.16, WX0, WY0 - 0.1, WY1 + 0.42, 0.5, 0.56, PAL.walnutLt);
    wBox(B, 'wood', WN, WX1, WX1 + 0.42, WY0 - 0.1, WY1 + 0.42, 0.04, 0.5, PAL.walnut);
    wBox(B, 'wood', WN, WX1, WX1 + 0.16, WY0 - 0.1, WY1 + 0.42, 0.5, 0.56, PAL.walnutLt);
    wBox(B, 'wood', WN, WX0 - 0.56, WX1 + 0.56, WY1, WY1 + 0.44, 0.04, 0.58, PAL.walnut);
    wBox(B, 'wood', WN, WX0 - 0.74, WX1 + 0.74, WY1 + 0.32, WY1 + 0.54, 0.04, 0.74, PAL.walnutLt);
    wBox(B, 'wood', WN, WX0 - 0.54, WX1 + 0.54, WY1 + 0.54, WY1 + 0.78, 0.04, 0.52, PAL.walnut);
    wBox(B, 'wood', WN, WX0 - 0.9, WX1 + 0.9, WY1 + 0.72, WY1 + 0.9, 0.04, 0.86, shade(PAL.walnutLt, 1.05));
    // pediment blocks
    wBox(B, 'wood', WN, WX0 - 0.78, WX0 - 0.22, WY1 + 0.94, WY1 + 1.36, 0.04, 0.62, PAL.walnut);
    wBox(B, 'wood', WN, WX1 + 0.22, WX1 + 0.78, WY1 + 0.94, WY1 + 1.36, 0.04, 0.62, PAL.walnut);
    wBox(B, 'wood', WN, WX0 - 0.16, WX1 + 0.16, WY1 + 1.02, WY1 + 1.28, 0.04, 0.48, PAL.walnutLt);
    // side pilasters beside window
    for (const s of [WX0 - 0.66, WX1 + 0.66]) {
      wBox(B, 'wood', WN, s - 0.22, s + 0.22, -1.3, WY1 + 0.3, 0.04, 0.36, PAL.walnut);
      wBox(B, 'wood', WN, s - 0.28, s + 0.28, WY1 - 0.1, WY1 + 0.3, 0.04, 0.44, PAL.walnutLt);
      wBox(B, 'wood', WN, s - 0.28, s + 0.28, -1.3, -0.98, 0.04, 0.44, PAL.walnutLt);
    }
    // sill
    wBox(B, 'wood', WN, WX0 - 0.66, WX1 + 0.66, WY0 - 0.2, WY0, 0.04, 0.82, PAL.walnutLt);
    wBox(B, 'wood', WN, WX0 - 0.56, WX1 + 0.56, WY0 - 0.44, WY0 - 0.2, 0.04, 0.6, PAL.walnut);
    // inside sash frame
    wBox(B, 'wood', WN, WX0, WX0 + 0.14, WY0, WY1, 0.05, 0.3, PAL.walnutDk);
    wBox(B, 'wood', WN, WX1 - 0.14, WX1, WY0, WY1, 0.05, 0.3, PAL.walnutDk);
    wBox(B, 'wood', WN, WX0, WX1, WY0, WY0 + 0.14, 0.05, 0.3, PAL.walnutDk);
    wBox(B, 'wood', WN, WX0, WX1, WY1 - 0.14, WY1, 0.05, 0.3, PAL.walnutDk);
    // mullions: 5 columns x 6 rows
    const cols = 5, rows = 6;
    const colW = CW / cols, rowH = CH / rows;
    for (let i = 1; i < cols; i++) {
      const s = WX0 + i * colW;
      const thick = i === 2 ? 0.19 : 0.11;
      wBox(B, 'wood', WN, s - thick, s + thick, WY0, WY1, 0.06, 0.21, i === 2 ? PAL.walnut : PAL.walnutLt);
      wBox(B, 'wood', WN, s - thick * 0.4, s + thick * 0.4, WY0, WY1, 0.21, 0.25, shade(PAL.walnutLt, 1.12));
    }
    for (let j = 1; j < rows; j++) {
      const y = WY0 + j * rowH;
      const thick = j === 3 ? 0.2 : 0.1;
      wBox(B, 'wood', WN, WX0, WX1, y - thick, y + thick, 0.06, 0.21, j === 3 ? PAL.walnut : PAL.walnutLt);
      wBox(B, 'wood', WN, WX0, WX1, y - thick * 0.4, y + thick * 0.4, 0.21, 0.25, shade(PAL.walnutLt, 1.12));
    }
    // brass sash latches on the central mullion
    for (const y of [2.37, 4.18]) {
      wBox(B, 'brass', WN, CX - 0.07, CX + 0.07, y - 0.13, y + 0.13, 0.25, 0.32, PAL.brass);
      wBox(B, 'brass', WN, CX - 0.2, CX - 0.05, y - 0.04, y + 0.04, 0.3, 0.36, PAL.brassDk);
      wBox(B, 'brass', WN, CX + 0.05, CX + 0.2, y - 0.04, y + 0.04, 0.3, 0.36, PAL.brassDk);
    }

    // curtains: rod + rings + heavy wine velvet panels + sheers + tiebacks
    const rodY = 10.55, rodOut = 0.9;
    const makeCurtainGeo = (w, h, { folds = 5, amp = 0.22, tieY = -8.95, color = PAL.wine } = {}) => {
      const nx = 48, ny = 16;
      const pos = [], col = [], uv = [], idx = [];
      const c = new THREE.Color(color);
      for (let j = 0; j <= ny; j++) {
        const v = j / ny; const y = -v * h;
        let f;
        if (y > tieY) { const t = clamp((y - tieY) / (-tieY), 0, 1); f = 0.6 + 0.4 * Math.pow(t, 0.85); }
        else { const t = clamp((tieY - y) / (h + tieY), 0, 1); f = 0.6 + 0.52 * Math.pow(t, 0.8); }
        for (let i = 0; i <= nx; i++) {
          const u = i / nx;
          const phase = u * TAU * folds;
          const wave = Math.sin(phase + 0.35 * Math.sin(phase * 0.5));
          const pinch = 1 - 0.5 * Math.exp(-Math.pow((y - tieY) / 1.5, 2));
          const z = amp * wave * pinch * (0.65 + 0.35 * v);
          const x = (u - 0.5) * w * f + 0.04 * Math.sin(phase * 0.5 + 1.0) * f;
          pos.push(x, y, z);
          uv.push(u, 1 - v);
          const lightF = 0.58 + 0.42 * (0.5 + 0.5 * wave);
          const cc = c.clone().multiplyScalar(lightF * (0.88 + 0.12 * (1 - v)));
          col.push(cc.r, cc.g, cc.b);
        }
      }
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const a = j * (nx + 1) + i, b = a + 1, d = a + nx + 1, e = d + 1;
          idx.push(a, d, b, b, d, e);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      return geo;
    };
    const curtainDefs = [
      { cx: -10.62, w: 2.55, h: 15.3, folds: 5, tie: 10.55 - 1.55 },
      { cx: -0.98, w: 2.55, h: 15.3, folds: 5, tie: 10.55 - 1.55 },
    ];
    for (const cd of curtainDefs) {
      const g = makeCurtainGeo(cd.w, cd.h, { folds: cd.folds, amp: 0.24, tieY: -cd.tie, color: PAL.wine });
      const m = makeMat(cd.cx, rodY, rodOut);
      m.premultiply(WN.matrix);
      B.add('fabric', g, null, m);
      // gold tieback + tassel
      const tieYw = rodY - cd.tie;
      const tieMat = wMat(WN, cd.cx, tieYw, rodOut + 0.02, 0, 0, 0);
      const bandG = new THREE.TorusGeometry(0.32, 0.05, 8, 22);
      const bm = makeMat(0, 0, 0, Math.PI / 2, 0, 0, 2.42, 1.0, 0.72);
      bm.premultiply(tieMat);
      B.add('fabric', bandG, PAL.gold, bm);
      const tas = new THREE.CylinderGeometry(0.045, 0.09, 0.5, 8);
      const tm = makeMat(0.7, -0.35, 0.06, 0, 0, -0.12);
      tm.premultiply(tieMat);
      B.add('fabric', tas, shade(PAL.gold, 0.9), tm);
      const knot = new THREE.SphereGeometry(0.075, 8, 6);
      const km = makeMat(0.7, -0.08, 0.06);
      km.premultiply(tieMat);
      B.add('fabric', knot, PAL.gold, km);
    }
    // brass curtain rod (wall-local)
    const rodG1 = new THREE.CylinderGeometry(0.055, 0.055, 12.5, 12);
    const rodM = makeMat(-5.8, rodY, rodOut, 0, 0, Math.PI / 2);
    rodM.premultiply(WN.matrix);
    B.add('brass', rodG1, PAL.brass, rodM);
    for (const s of [-12.1, 0.5]) {
      const fin = new THREE.SphereGeometry(0.12, 10, 8);
      const fm = makeMat(s, rodY, rodOut);
      fm.premultiply(WN.matrix);
      B.add('brass', fin, PAL.brass, fm);
    }
    for (const s of [-11.5, -8.2, -3.4, -0.1]) {
      const brk = new THREE.BoxGeometry(0.09, 0.1, rodOut + 0.05);
      const bm2 = makeMat(s, rodY + 0.04, rodOut / 2 - 0.02);
      bm2.premultiply(WN.matrix);
      B.add('brass', brk, PAL.brassDk, bm2);
    }
    // curtain rings
    for (const s of [-11.75, -11.4, -11.05, -10.7, -10.35, -10.0, -9.65, -9.3, -2.25, -1.9, -1.55, -1.2, -0.85, -0.5, -0.15, 0.2]) {
      const ring = new THREE.TorusGeometry(0.085, 0.022, 6, 14);
      const rm = makeMat(s, rodY - 0.02, rodOut);
      rm.premultiply(WN.matrix);
      B.add('brass', ring, PAL.brass, rm);
    }
    // sheer curtains (transparent planes in front of window edges)
    const sheerG = [];
    for (const [s0, s1] of [[-9.95, -7.95], [-3.65, -1.65]]) {
      const g = new THREE.PlaneGeometry(s1 - s0, 11.6, 1, 1);
      g.translate((s0 + s1) / 2, 4.35, 0.52);
      g.applyMatrix4(WN.matrix);
      sheerG.push(g);
    }
    const sheerMerged = mergeGeometries(sheerG, false);
    const sheerMesh = new THREE.Mesh(sheerMerged, new THREE.MeshBasicMaterial({
      map: T.sheer, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, color: 0xffe2c2,
    }));
    sheerMesh.name = 'window-sheers';
    sheerMesh.renderOrder = 2;
    root.add(sheerMesh);
    animated.sheerMat = sheerMesh.material;

    // soft warm halo around the window (atmosphere / bloom feel)
    {
      const hp = wPoint(WN, -5.8, 4.3, 0.7);
      addGlow(hp.x, hp.y, hp.z, 14.0, 13.5, 0xffa967, 0.24);
    }

    // sill props: small brass oil lantern + a couple of books
    const wp = (s, y, o, rx = 0, ry = 0, rz = 0) => {
      const m = makeMat(s, y, o, rx, ry, rz);
      m.premultiply(WN.matrix);
      return m;
    };
    {
      const lx = -8.7, ly = WY0, lz = 0.44;
      // base dish
      const base = new THREE.LatheGeometry(
        [[0.0, 0], [0.16, 0], [0.185, 0.025], [0.15, 0.07], [0.115, 0.085], [0.0, 0.085]].map((p) => new THREE.Vector2(p[0], p[1])), 16);
      B.add('brass', base, PAL.brassDk, wp(lx, ly, lz));
      // glowing glass body
      const glass = new THREE.SphereGeometry(0.115, 14, 10);
      B.add('emissive', glass, 0xffc271, makeMat(lx, ly + 0.215, lz, 0, 0, 0, 1, 1.3, 1).premultiply(WN.matrix));
      // cage bars
      for (let i = 0; i < 4; i++) {
        const a = Math.PI / 4 + (i * Math.PI) / 2;
        const bar = new THREE.BoxGeometry(0.018, 0.3, 0.018);
        B.add('brass', bar, PAL.brassDk, wp(lx + Math.cos(a) * 0.135, ly + 0.22, lz + Math.sin(a) * 0.135));
      }
      // top cap + ring handle
      const cap = new THREE.LatheGeometry(
        [[0.0, 0], [0.15, 0], [0.15, 0.025], [0.08, 0.07], [0.04, 0.1], [0.0, 0.1]].map((p) => new THREE.Vector2(p[0], p[1])), 16);
      B.add('brass', cap, PAL.brass, wp(lx, ly + 0.38, lz));
      const handle = new THREE.TorusGeometry(0.1, 0.018, 6, 16);
      B.add('brass', handle, PAL.brass, wp(lx, ly + 0.55, lz, 0, 0.5, 0));
      // glow
      const gp = wPoint(WN, lx, ly + 0.22, lz + 0.16);
      addGlow(gp.x, gp.y, gp.z, 1.8, 1.8, 0xffb05c, 0.8);
      animated.lanternGlow = true;
      // small stack of books on the sill, right side
      const bxx = -3.3, bzz = 0.38;
      addBox(B, 'leather', 1.15, 0.16, 0.82, bxx, ly + 0.08, bzz, 0x5a2b1c, 0, 0.14, 0, WN.matrix);
      addBox(B, 'paper', 1.05, 0.11, 0.72, bxx + 0.005, ly + 0.08, bzz + 0.01, PAL.paper, 0, 0.14, 0, WN.matrix);
      addBox(B, 'leather', 0.98, 0.15, 0.72, bxx + 0.03, ly + 0.235, bzz, 0x1f4034, 0, -0.1, 0, WN.matrix);
      addBox(B, 'paper', 0.88, 0.1, 0.62, bxx + 0.035, ly + 0.235, bzz + 0.01, PAL.paper, 0, -0.1, 0, WN.matrix);
    }
  }

  // =========================================================================
  // 3. Round table + pedestal + runner
  // =========================================================================
  {
    const R = 7.5;
    // top surface
    const topG = new THREE.CircleGeometry(R, 96);
    topG.rotateX(-Math.PI / 2);
    const topMesh = new THREE.Mesh(topG, M.tableTop);
    topMesh.name = 'table-top';
    root.add(topMesh);
    // rim / edge / apron / pedestal
    addCyl(B, 'wood', R + 0.08, R + 0.04, 0.34, 0, -0.17, 0, PAL.walnut, 0, 0, 0, 96, true);
    addTorus(B, 'wood', R - 0.02, 0.075, 0, -0.02, 0, PAL.walnutLt, Math.PI / 2, 0, 0, TAU, 8, 96);
    addTorus(B, 'wood', R - 0.05, 0.09, 0, -0.36, 0, shade(PAL.walnutDk, 1.05), Math.PI / 2, 0, 0, TAU, 8, 96);
    addCyl(B, 'wood', R - 0.2, R - 0.35, 0.12, 0, -0.4, 0, shade(PAL.walnutDk, 0.9), 0, 0, 0, 72, false);
    // apron ring
    addCyl(B, 'wood', 5.9, 5.9, 0.42, 0, -0.64, 0, shade(PAL.walnutDk, 1.05), 0, 0, 0, 64, true);
    addTorus(B, 'wood', 5.9, 0.07, 0, -0.86, 0, PAL.walnut, Math.PI / 2, 0, 0, TAU, 6, 72);
    // pedestal column
    const ped = [[0.55, -0.8], [1.2, -0.95], [1.3, -1.25], [1.02, -1.7], [0.72, -2.3], [0.78, -2.7], [1.35, -3.15], [1.52, -3.8], [1.42, -4.4], [1.05, -5.0], [0.74, -5.65], [0.95, -6.4], [1.65, -6.9], [2.1, -7.25], [2.15, -7.4]];
    addLathe(B, 'wood', ped, 0, 0, 0, PAL.walnut, 0, 0, 0, 24);
    for (const [yy, rr, tt] of [[-1.25, 1.32, 0.07], [-3.8, 1.55, 0.08], [-4.95, 1.1, 0.07], [-6.85, 1.78, 0.09]]) {
      addTorus(B, 'wood', rr, tt, 0, yy, 0, PAL.walnutLt, Math.PI / 2, 0, 0, TAU, 8, 28);
    }
    // four sweeping legs
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + (i * Math.PI) / 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(ca * 0.8, -3.1, sa * 0.8),
        new THREE.Vector3(ca * 1.7, -4.0, sa * 1.7),
        new THREE.Vector3(ca * 2.9, -5.25, sa * 2.9),
        new THREE.Vector3(ca * 4.1, -6.55, sa * 4.1),
        new THREE.Vector3(ca * 4.85, -7.08, sa * 4.85),
        new THREE.Vector3(ca * 5.25, -7.22, sa * 5.25),
      ]);
      addTube(B, 'wood', curve, 0.24, 0, 0, 0, PAL.walnut, 24, 10);
      addSphere(B, 'wood', 0.36, ca * 1.7, -4.0, sa * 1.7, PAL.walnutLt, 1, 0.8, 1);
      addSphere(B, 'wood', 0.34, ca * 5.25, -7.2, sa * 5.25, PAL.walnutDk, 1.15, 0.55, 1.15);
      addSphere(B, 'brass', 0.18, ca * 5.48, -7.12, sa * 5.48, PAL.brass, 1.2, 0.45, 1.2);
    }
    // table runner (wine velvet with gold border) -- texture created below
  }

  // =========================================================================
  // 4. Bottle stand: carved plinth + two cradles + brass details (HERO)
  // =========================================================================
  {
    const X0 = -4.95, X1 = 2.65;            // plinth span
    const CX = (X0 + X1) / 2;               // -1.15
    const deckY = 0.78;                     // plinth top
    // feet
    for (const fx of [-4.5, -3.05, -1.15, 0.75, 2.2]) {
      for (const fz of [-1.38, 1.38]) {
        addLathe(B, 'wood', [[0, 0], [0.25, 0], [0.3, 0.03], [0.29, 0.08], [0.22, 0.1], [0.22, 0.12]], fx, 0, fz, PAL.walnutDk, 0, 0, 0, 14);
      }
    }
    // lower slab (y 0.10..0.28), with dentil blocks
    addBox(B, 'wood', X1 - X0, 0.18, 3.68, CX, 0.19, 0, shade(PAL.walnut, 0.92));
    addBox(B, 'wood', X1 - X0 - 0.12, 0.075, 3.56, CX, 0.315, 0, PAL.walnutLt);
    // main body (y 0.35..0.72)
    addBox(B, 'wood', X1 - X0 - 0.34, 0.37, 3.3, CX, 0.535, 0, PAL.walnut);
    // raised panel moulding on front & back of main body
    for (const s of [-1, 1]) {
      addBox(B, 'wood', 6.9, 0.045, 0.05, CX, 0.70, s * 1.655, PAL.walnutLt);
      addBox(B, 'wood', 6.9, 0.045, 0.05, CX, 0.37, s * 1.655, PAL.walnutLt);
      // carved wave-crest frieze along the main body (regular repeating crests)
      for (let i = 0; i < 15; i++) {
        const bx = CX + (i - 7) * 0.44 + 0.12;
        if (Math.abs(bx - CX) < 1.05) continue; // leave room for the nameplate in the centre
        const wave = new THREE.TorusGeometry(0.085, 0.02, 5, 12, Math.PI);
        const mw = makeMat(bx, 0.512, s * 1.663, 0, 0, 0);
        B.add('wood', wave, shade(PAL.walnutLt, 0.95), mw);
        const dot = new THREE.SphereGeometry(0.026, 6, 5);
        const md = makeMat(bx, 0.565, s * 1.665);
        B.add('wood', dot, shade(PAL.walnutLt, 1.05), md);
      }
      // dentils on lower slab
      for (let i = 0; i < 27; i++) {
        addBox(B, 'wood', 0.15, 0.085, 0.06, X0 + 0.3 + i * 0.27, 0.255, s * 1.84, PAL.walnutLt);
      }
    }
    // deck lip (y 0.72..0.78)
    addBox(B, 'wood', X1 - X0 - 0.1, 0.065, 3.5, CX, deckY - 0.032, 0, PAL.walnutLt);
    addBox(B, 'wood', X1 - X0 - 0.42, 0.03, 3.36, CX, deckY + 0.012, 0, shade(PAL.mahogany, 0.82));
    // brass inlay strips on deck edges
    addBox(B, 'brass', X1 - X0 - 0.6, 0.016, 0.035, CX, deckY + 0.03, 1.62, PAL.brass);
    addBox(B, 'brass', X1 - X0 - 0.6, 0.016, 0.035, CX, deckY + 0.03, -1.62, PAL.brass);
    addBox(B, 'brass', 0.035, 0.016, 3.2, X0 + 0.36, deckY + 0.03, 0, PAL.brass);
    addBox(B, 'brass', 0.035, 0.016, 3.2, X1 - 0.36, deckY + 0.03, 0, PAL.brass);
    // brass corner brackets (4 corners) with rivets
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const cx0 = sx < 0 ? X0 : X1, cz0 = sz * 1.84;
        // front/back plate
        addBox(B, 'brass', 0.55, 0.2, 0.035, cx0 - sx * 0.275, 0.19, cz0 + sz * 0.012, PAL.brassDk);
        // side plate
        addBox(B, 'brass', 0.035, 0.2, 0.5, cx0 + sx * 0.012, 0.19, cz0 - sz * 0.25, PAL.brassDk);
        addSphere(B, 'brass', 0.03, cx0 - sx * 0.42, 0.19, cz0 + sz * 0.035, PAL.brass, 1, 1, 0.5);
        addSphere(B, 'brass', 0.03, cx0 - sx * 0.14, 0.19, cz0 + sz * 0.035, PAL.brass, 1, 1, 0.5);
        addSphere(B, 'brass', 0.03, cx0 + sx * 0.035, 0.19, cz0 - sz * 0.38, PAL.brass, 0.5, 1, 1);
        addSphere(B, 'brass', 0.03, cx0 + sx * 0.035, 0.19, cz0 - sz * 0.12, PAL.brass, 0.5, 1, 1);
      }
    }

    // brass nameplates on the front (+Z) and back (-Z) faces of the plinth
    {
      const pw = 1.82, ph = 0.455, py = 0.535, pz = 1.664;
      for (const side of [1, -1]) {
        const pg = new THREE.PlaneGeometry(pw, ph);
        if (side < 0) pg.rotateY(Math.PI);
        pg.translate(CX, py, side * (pz + 0.006));
        const pm = new THREE.Mesh(pg, M.nameplate);
        pm.name = 'room-nameplate' + (side < 0 ? '-back' : '');
        root.add(pm);
        // slim brass frame around the plate
        for (const [w, h, dz, dy] of [[pw + 0.1, 0.045, 0, ph / 2 + 0.03], [pw + 0.1, 0.045, 0, -ph / 2 - 0.03], [0.045, ph + 0.1, -pw / 2 - 0.03, 0], [0.045, ph + 0.1, pw / 2 + 0.03, 0]]) {
          addBox(B, 'brass', w, h, 0.028, CX + dz, py + dy, side * (pz + 0.012), PAL.brassDk);
        }
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
          addSphere(B, 'brass', 0.032, CX + sx * (pw / 2 + 0.035), py + sy * (ph / 2 + 0.032), side * (pz + 0.03), PAL.brass, 1, 1, 0.6);
        }
      }
    }

    // ---- cradles -----------------------------------------------------------
    const R_IN = 1.725;       // wood arc radius; bevel (0.022) brings effective inner radius to ~1.703
    const bevel = 0.022;
    const cradleW = 0.6;
    const hornPts = [ // right side from inner arc end (theta=66deg) up & around the horn, then down outside
      [1.66, 1.96], [1.69, 2.10], [1.76, 2.23], [1.86, 2.29], [1.93, 2.2], [1.91, 2.04], [1.85, 1.82],
      [1.83, 1.5], [1.79, 1.2], [1.72, 0.95], [1.63, 0.78],
    ];
    const profile = [];
    profile.push([0, 0.78]);
    const aEnd = (66 * Math.PI) / 180;
    const arcN = 18;
    for (let i = 1; i <= arcN; i++) {
      const a = (i / arcN) * aEnd;
      profile.push([R_IN * Math.sin(a), BY - R_IN * Math.cos(a)]);
    }
    for (const [z, y] of hornPts) profile.push([z, y]);
    // mirror left side back down to the bottom center
    for (let i = hornPts.length - 1; i >= 0; i--) profile.push([-hornPts[i][0], hornPts[i][1]]);
    for (let i = arcN; i >= 0; i--) {
      const a = (i / arcN) * aEnd;
      profile.push([-R_IN * Math.sin(a), BY - R_IN * Math.cos(a)]);
    }
    // shape in (x = -z, y) so rotateY(PI/2) maps shape-x to world -z -> use x = z and rotateY(-PI/2)?  Verified below.
    const shape = new THREE.Shape();
    // We want local (x, y, zextrude) -> world (x = zextrude, y = y, z = x). rotateY(PI/2) gives (x'=z, z'=-x), so shape x = -zProfile.
    profile.forEach(([z, y], i) => { if (i === 0) shape.moveTo(-z, y); else shape.lineTo(-z, y); });
    shape.closePath();
    for (const cx of CRADLE_X) {
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: cradleW, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, steps: 1, curveSegments: 4,
      });
      geo.rotateY(Math.PI / 2); // local x-> world z = -(-z) = z, local z -> world x
      geo.translate(cx - cradleW / 2, 0, 0);
      B.add('wood', geo, PAL.mahogany, null);
      // lighter carved rim following the outer profile (thin extruded highlight strip)
      const rimShape = new THREE.Shape();
      // a slender decorative outline strip along the horn outer edge (just inside the outer silhouette)
      const rimPts = [[1.79, 1.95], [1.855, 2.13], [1.845, 1.9], [1.8, 1.62], [1.765, 1.34], [1.71, 1.06], [1.67, 0.9]];
      const rimPtsL = rimPts.map(([z, y]) => [z - 0.075, y]);
      // skip complex rim shape; instead add brass rosettes + carved studs on the outer faces
      // brass rosettes on both outer faces of each cradle
      for (const sx of [-1, 1]) {
        for (const [zz, yy, rr] of [[1.76, 1.42, 0.13], [0, 0.93, 0.0]]) {
          if (rr <= 0) continue;
          const rg = new THREE.CylinderGeometry(rr, rr * 1.12, 0.035, 18);
          const rm = makeMat(cx + sx * (cradleW / 2 + bevel + 0.012), yy, sx * zz, 0, 0, Math.PI / 2);
          B.add('brass', rg, PAL.brass, rm);
          const rg2 = new THREE.CylinderGeometry(rr * 0.5, rr * 0.55, 0.05, 14);
          const rm2 = makeMat(cx + sx * (cradleW / 2 + bevel + 0.018), yy, sx * zz, 0, 0, Math.PI / 2);
          B.add('brass', rg2, PAL.brassDk, rm2);
          const rg3 = new THREE.SphereGeometry(rr * 0.24, 10, 8);
          const rm3 = makeMat(cx + sx * (cradleW / 2 + bevel + 0.04), yy, sx * zz);
          B.add('brass', rg3, PAL.brass, rm3);
        }
      }
      // small carved scroll volutes on the outer faces near the base ends
      for (const sz of [-1, 1]) {
        const vg = new THREE.TorusGeometry(0.11, 0.035, 6, 16, Math.PI * 1.5);
        const vm = makeMat(cx + cradleW / 2 + bevel + 0.012, 1.02, sz * 1.66, 0, sz > 0 ? 0 : Math.PI, 0.5 * sz);
        B.add('wood', vg, PAL.walnutLt, vm);
        const vm2 = makeMat(cx - cradleW / 2 - bevel - 0.012, 1.02, sz * 1.66, 0, sz > 0 ? Math.PI : 0, -0.5 * sz);
        B.add('wood', vg, PAL.walnutLt, vm2);
      }
      // velvet lining pad (inner radius 1.688 .. 1.706, partial arc +-58 deg)
      const aPad = (58 * Math.PI) / 180, padN = 16, rIn = 1.688, rOut = 1.706, hw = 0.23;
      const pp = [], pc = [], pidx = [];
      const vcol = new THREE.Color(0x5c1b24);
      for (let i = 0; i <= padN; i++) {
        const a = -aPad + (i / padN) * aPad * 2;
        const sn = Math.sin(a), cs = Math.cos(a);
        const yin = BY - rIn * cs, zin = rIn * sn;
        const yout = BY - rOut * cs, zout = rOut * sn;
        // 4 vertices around cross-section: inner-left, inner-right, outer-right, outer-left (x offsets)
        pp.push(cx - hw, yin, zin, cx + hw, yin, zin, cx + hw, yout, zout, cx - hw, yout, zout);
        for (let k = 0; k < 4; k++) pc.push(vcol.r, vcol.g, vcol.b);
      }
      for (let i = 0; i < padN; i++) {
        const a0 = i * 4, b0 = (i + 1) * 4;
        // inner face (facing the bottle) & side rims
        pidx.push(a0, b0, a0 + 1, a0 + 1, b0, b0 + 1);
        pidx.push(a0 + 1, b0 + 1, a0 + 2, a0 + 2, b0 + 1, b0 + 2);
        pidx.push(a0 + 3, b0 + 3, a0, a0, b0 + 3, b0);
      }
      const padG = new THREE.BufferGeometry();
      padG.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3));
      padG.setAttribute('color', new THREE.Float32BufferAttribute(pc, 3));
      padG.setIndex(pidx);
      padG.computeVertexNormals();
      B.add('fabric', padG, null, null);
    }
    animated.standX = CRADLE_X;
  }

  // =========================================================================
  // 5. Wall bookcases + instanced books + rolling ladder + wall sconces
  // =========================================================================
  {
    const bookInstances = [];
    const rnd = rng(2024);
    const mkBookGeo = () => {
      const g = new THREE.BoxGeometry(1, 1, 1);
      const uv = g.attributes.uv;
      // BoxGeometry face order: +x(0-3), -x(4-7), +y(8-11), -y(12-15), +z(16-19), -z(20-23)
      for (let i = 0; i < uv.count; i++) {
        let u = uv.getX(i), v = uv.getY(i);
        if (i >= 16 && i < 20) { u = 0.015 + u * 0.685; v = 0.02 + v * 0.96; }
        else { u = 0.775 + u * 0.19; v = 0.03 + v * 0.94; }
        uv.setXY(i, u, v);
      }
      return g;
    };
    const addBook = (wall, s, yBase, out, thick, len, d, { cell = null, tint = 1, lean = 0, yaw = 0, flat = false } = {}) => {
      let m;
      if (flat) m = makeMat(s, yBase + thick / 2, out + d / 2, 0, yaw, Math.PI / 2, thick, len, d);
      else m = makeMat(s, yBase + len / 2, out + d / 2, 0, yaw, lean, thick, len, d);
      m.premultiply(wall.matrix);
      bookInstances.push({ m, cell: cell ?? Math.floor(rnd() * 16), tint });
    };
    const fillBay = (wall, s0, s1, yBase, outBase, { maxH = 1.24, depth = 0.6 } = {}) => {
      let s = s0 + 0.05 + rnd() * 0.05;
      while (s < s1 - 0.14) {
        if (rnd() < 0.075) { s += 0.12 + rnd() * 0.26; continue; }
        if (rnd() < 0.095 && (s1 - s) > 0.95) {
          const n = 2 + Math.floor(rnd() * 2);
          const len = 0.82 + rnd() * 0.16;
          const d = depth * (0.84 + rnd() * 0.12);
          let yy = yBase;
          for (let k = 0; k < n; k++) {
            const th = 0.11 + rnd() * 0.07;
            addBook(wall, s + len / 2, yy, outBase, th, len, d, { flat: true, yaw: (rnd() - 0.5) * 0.1, tint: 0.86 + rnd() * 0.24 });
            yy += th;
          }
          const topTh = 0.09 + rnd() * 0.04;
          addBook(wall, s + len * 0.45, yy, outBase, topTh, len * 0.8, depth * 0.8, { flat: true, yaw: 0.12 * (rnd() - 0.5) + 0.1, tint: 1 });
          s += len + 0.1;
          continue;
        }
        const th = 0.105 + rnd() * 0.15;
        if (s + th > s1 - 0.04) break;
        const h = Math.min(maxH, 0.8 + rnd() * 0.42);
        const d = depth * (0.78 + rnd() * 0.22);
        addBook(wall, s + th / 2, yBase, outBase + (rnd() - 0.5) * 0.05, th, h, d, {
          cell: Math.floor(rnd() * 16), tint: 0.84 + rnd() * 0.26, yaw: (rnd() - 0.5) * 0.03,
        });
        s += th + 0.008 + rnd() * 0.012;
      }
    };
    const buildCase = ({ wallId, s0, s1, yTop, bays, out0 = 0.06, out1 = 0.86, spacing = 1.42 }) => {
      const wall = walls[wallId];
      const w = s1 - s0;
      const baseCabTop = FLOOR + 1.72;
      // back panel
      wBox(B, 'wood', wall, s0 + 0.04, s1 - 0.04, FLOOR, yTop, out0, out0 + 0.05, shade(PAL.walnutDk, 0.62));
      // plinth / base cabinet
      wBox(B, 'wood', wall, s0, s1, FLOOR, FLOOR + 0.26, out0, out1 - 0.02, PAL.walnutDk);
      wBox(B, 'wood', wall, s0, s1, FLOOR + 0.26, baseCabTop - 0.1, out0, out1 - 0.14, shade(PAL.walnut, 0.9));
      wBox(B, 'wood', wall, s0 - 0.03, s1 + 0.03, baseCabTop - 0.1, baseCabTop + 0.02, out0, out1 + 0.02, PAL.walnutLt);
      wBox(B, 'wood', wall, s0 + 0.02, s1 - 0.02, baseCabTop - 0.18, baseCabTop - 0.1, out0, out1 - 0.04, shade(PAL.walnutLt, 0.88));
      // cabinet doors with raised panels + brass knobs
      const doorW = (w - 0.3) / bays;
      for (let b = 0; b < bays; b++) {
        const d0 = s0 + 0.15 + b * doorW + 0.06, d1 = s0 + 0.15 + (b + 1) * doorW - 0.06;
        const dy0 = FLOOR + 0.44, dy1 = baseCabTop - 0.28;
        wBox(B, 'wood', wall, d0, d1, dy0, dy1, out1 - 0.14, out1 - 0.07, shade(PAL.walnut, 0.84));
        wBox(B, 'wood', wall, d0 + 0.15, d1 - 0.15, dy0 + 0.15, dy1 - 0.15, out1 - 0.07, out1 - 0.03, PAL.walnut);
        wBox(B, 'wood', wall, d0 + 0.27, d1 - 0.27, dy0 + 0.29, dy1 - 0.29, out1 - 0.03, out1, shade(PAL.walnut, 1.08));
        const kx = b === 0 ? d1 - 0.15 : d0 + 0.15;
        const km = makeMat(kx, (dy0 + dy1) / 2, out1 + 0.035);
        km.premultiply(wall.matrix);
        B.add('brass', new THREE.SphereGeometry(0.062, 10, 8), PAL.brass, km);
      }
      // sides + stiles
      wBox(B, 'wood', wall, s0, s0 + 0.2, FLOOR, yTop, out0, out1, PAL.walnut);
      wBox(B, 'wood', wall, s1 - 0.2, s1, FLOOR, yTop, out0, out1, PAL.walnut);
      wBox(B, 'wood', wall, s0, s0 + 0.12, baseCabTop, yTop, out1 - 0.02, out1 + 0.035, shade(PAL.walnutLt, 0.9));
      wBox(B, 'wood', wall, s1 - 0.12, s1, baseCabTop, yTop, out1 - 0.02, out1 + 0.035, shade(PAL.walnutLt, 0.9));
      for (let b = 1; b < bays; b++) {
        const s = s0 + (b * w) / bays;
        wBox(B, 'wood', wall, s - 0.085, s + 0.085, baseCabTop, yTop, out0 + 0.05, out1, PAL.walnut);
      }
      // cornice
      wBox(B, 'wood', wall, s0 - 0.06, s1 + 0.06, yTop, yTop + 0.16, out0, out1 + 0.08, PAL.walnut);
      wBox(B, 'wood', wall, s0 - 0.12, s1 + 0.12, yTop + 0.16, yTop + 0.3, out0, out1 + 0.18, PAL.walnutLt);
      wBox(B, 'wood', wall, s0 - 0.2, s1 + 0.2, yTop + 0.3, yTop + 0.44, out0, out1 + 0.3, PAL.walnut);
      wBox(B, 'wood', wall, s0 - 0.04, s1 + 0.04, yTop + 0.44, yTop + 0.52, out0, out1 + 0.1, shade(PAL.walnutLt, 1.05));
      // shelves
      const nShelves = Math.max(2, Math.floor((yTop - baseCabTop - 0.2) / spacing));
      const step = (yTop - baseCabTop - 0.2) / nShelves;
      for (let k = 0; k <= nShelves; k++) {
        const sy = baseCabTop + 0.1 + k * step;
        wBox(B, 'wood', wall, s0 + 0.18, s1 - 0.18, sy - 0.045, sy + 0.045, out0 + 0.05, out1 - 0.04, PAL.walnutLt);
        wBox(B, 'wood', wall, s0 + 0.18, s1 - 0.18, sy - 0.045, sy + 0.012, out1 - 0.04, out1 - 0.005, shade(PAL.walnutLt, 1.14));
      }
      // fill cubbies with books
      const bayW = w / bays;
      for (let b = 0; b < bays; b++) {
        const inner0 = s0 + 0.2 + b * bayW + (b === 0 ? 0 : 0.085);
        const inner1 = s0 + (b + 1) * bayW - (b === bays - 1 ? 0.2 : 0.085);
        for (let k = 1; k <= nShelves; k++) {
          const shelfTopY = baseCabTop + 0.145 + (k - 1) * step;
          const cubbyH = step - 0.09;
          const maxH = Math.min(1.28, cubbyH - 0.12);
          const outBase = out0 + 0.13;
          if (rnd() < 0.14) {
            const frac = 0.42 + rnd() * 0.28;
            if (rnd() < 0.5) fillBay(wall, inner0, inner0 + (inner1 - inner0) * frac, shelfTopY, outBase, { maxH, depth: 0.58 });
            else fillBay(wall, inner1 - (inner1 - inner0) * frac, inner1, shelfTopY, outBase, { maxH, depth: 0.58 });
          } else {
            fillBay(wall, inner0, inner1, shelfTopY, outBase, { maxH, depth: 0.58 });
          }
        }
      }
      return { wall, nShelves, step };
    };

    buildCase({ wallId: 'N', s0: -15.0, s1: -10.55, yTop: 8.8, bays: 2 });
    buildCase({ wallId: 'N', s0: -1.15, s1: 6.35, yTop: 9.2, bays: 2 });
    buildCase({ wallId: 'W', s0: 5.35, s1: 15.0, yTop: 9.8, bays: 2 });
    buildCase({ wallId: 'W', s0: -8.65, s1: -2.25, yTop: 8.9, bays: 2 });
    buildCase({ wallId: 'E', s0: -10.6, s1: 4.4, yTop: 10.3, bays: 3, spacing: 1.45 });
    buildCase({ wallId: 'S', s0: 4.2, s1: 14.95, yTop: 9.4, bays: 2 });
    buildCase({ wallId: 'S', s0: -11.4, s1: -4.85, yTop: 9.4, bays: 2 });

    // build the single instanced mesh for all shelf books
    const bookGeo = mkBookGeo();
    const inst = new THREE.InstancedMesh(bookGeo, M.instBooks, bookInstances.length);
    const cellAttr = new Float32Array(bookInstances.length * 2);
    const col = new THREE.Color();
    bookInstances.forEach((b, i) => {
      inst.setMatrixAt(i, b.m);
      cellAttr[i * 2] = (b.cell % 4) * 0.25;
      cellAttr[i * 2 + 1] = (3 - Math.floor(b.cell / 4)) * 0.25;
      col.setScalar(b.tint);
      inst.setColorAt(i, col);
    });
    bookGeo.setAttribute('aCell', new THREE.InstancedBufferAttribute(cellAttr, 2));
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.frustumCulled = false;
    inst.name = 'room-shelf-books';
    root.add(inst);
    animated.bookCount = bookInstances.length;

    // ---- rolling ladder on the east wall ----
    {
      const wall = walls.E;
      // brass rail across the bookcase front
      wBox(B, 'brass', wall, -10.4, 4.2, 9.18, 9.26, 0.96, 1.02, PAL.brass);
      for (let s = -10.3; s <= 4.2; s += 2.4) wBox(B, 'brass', wall, s - 0.035, s + 0.035, 9.18, 9.26, 0.9, 0.98, PAL.brassDk);
      const cx = -2.6, cy = FLOOR + 4.5, co = 1.12, tilt = -0.062;
      for (const ds of [-0.42, 0.42]) {
        wBox(B, 'wood', wall, cx + ds - 0.055, cx + ds + 0.055, cy - 4.55, cy + 4.55, co - 0.045, co + 0.045, PAL.walnutLt, tilt, 0, 0);
      }
      for (let k = 0; k < 12; k++) {
        const dy = -4.1 + k * 0.72;
        const yy = cy + dy * Math.cos(tilt), oo = co + dy * Math.sin(tilt);
        wBox(B, 'wood', wall, cx - 0.43, cx + 0.43, yy - 0.04, yy + 0.04, oo - 0.042, oo + 0.042, PAL.walnut, tilt, 0, 0);
      }
      // brass wheels + top hooks
      for (const ds of [-0.42, 0.42]) {
        const oo = co + (-4.55) * Math.sin(tilt), yy = cy + (-4.55) * Math.cos(tilt);
        const wm = makeMat(cx + ds, yy + 0.1, oo, 0, 0, Math.PI / 2);
        wm.premultiply(wall.matrix);
        B.add('brass', new THREE.CylinderGeometry(0.14, 0.14, 0.06, 16), PAL.brassDk, wm);
        const hm = makeMat(cx + ds, cy + 4.52 * Math.cos(tilt) + 0.05, co + 4.52 * Math.sin(tilt), 0, 0, 0);
        hm.premultiply(wall.matrix);
        B.add('brass', new THREE.TorusGeometry(0.1, 0.03, 6, 14, Math.PI * 1.3), PAL.brass, hm);
      }
    }

    // ---- brass wall sconces (glow sprites parented to the room root) ----
    const addSconce = (wallId, s, y, outWall = 0.06) => {
      const wall = walls[wallId];
      const wp = (ds, dy, doo, rx = 0, ry = 0, rz = 0) => {
        const m = makeMat(s + ds, y + dy, outWall + doo, rx, ry, rz);
        m.premultiply(wall.matrix);
        return m;
      };
      // backplate with rosette
      B.add('brass', new THREE.BoxGeometry(0.28, 0.62, 0.045), PAL.brassDk, wp(0, 0, 0.03));
      B.add('brass', new THREE.CylinderGeometry(0.13, 0.13, 0.05, 14), PAL.brass, wp(0, 0.18, 0.07, Math.PI / 2, 0, 0));
      B.add('brass', new THREE.CylinderGeometry(0.055, 0.055, 0.07, 12), PAL.brass, wp(0, 0.18, 0.1, Math.PI / 2, 0, 0));
      // curved arm
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(s, y - 0.16, outWall + 0.07),
        new THREE.Vector3(s, y - 0.4, outWall + 0.32),
        new THREE.Vector3(s, y - 0.02, outWall + 0.46));
      const armG = new THREE.TubeGeometry(curve, 12, 0.03, 8, false);
      const am = wall.matrix.clone();
      B.add('brass', armG, PAL.brass, am);
      // cup, candle, glowing tulip shade
      B.add('brass', new THREE.CylinderGeometry(0.15, 0.075, 0.075, 14), PAL.brass, wp(0, 0.03, 0.46));
      B.add('paper', new THREE.CylinderGeometry(0.05, 0.055, 0.2, 10), PAL.candle, wp(0, 0.16, 0.46));
      const shade = [[0.07, 0], [0.13, 0.035], [0.165, 0.14], [0.15, 0.25], [0.11, 0.33], [0.095, 0.38]].map((p) => new THREE.Vector2(p[0], p[1]));
      B.add('emissive', new THREE.LatheGeometry(shade, 14), 0xffc47c, wp(0, 0.15, 0.46));
      B.add('brass', new THREE.TorusGeometry(0.1, 0.022, 6, 14), PAL.brass, wp(0, 0.53, 0.46, Math.PI / 2, 0, 0));
      const gp = wPoint(wall, s, y + 0.33, outWall + 0.48);
      addGlow(gp.x, gp.y, gp.z, 2.3, 2.3, 0xffa858, 0.48);
    };
    addSconce('N', 7.3, 2.9);
    addSconce('N', 13.95, 2.9);
    addSconce('E', 6.15, 3.2);
    addSconce('E', 13.65, 3.2);
    addSconce('S', -4.45, 2.6);
    addSconce('S', 2.45, 2.6);
  }

  // =========================================================================
  // 6. Paintings, fireplace (west wall) and paneled south door + fanlight
  // =========================================================================
  const addPainting = (wallId, s, y, w, h, mat, { frame = 0.24, out = 0.12, name = 'painting' } = {}) => {
    const wall = walls[wallId];
    const o0 = 0.045, o1 = out + 0.04;
    // main frame bars
    wBox(B, 'wood', wall, s - w / 2 - frame, s - w / 2, y - h / 2 - frame, y + h / 2 + frame, o0, o1, PAL.walnutDk);
    wBox(B, 'wood', wall, s + w / 2, s + w / 2 + frame, y - h / 2 - frame, y + h / 2 + frame, o0, o1, PAL.walnutDk);
    wBox(B, 'wood', wall, s - w / 2 - frame, s + w / 2 + frame, y + h / 2, y + h / 2 + frame, o0, o1, PAL.walnutDk);
    wBox(B, 'wood', wall, s - w / 2 - frame, s + w / 2 + frame, y - h / 2 - frame, y - h / 2, o0, o1, PAL.walnutDk);
    // outer raised bevel
    const li = 0.075, lo = out + 0.1;
    wBox(B, 'wood', wall, s - w / 2 - frame, s - w / 2 - frame + li, y - h / 2 - frame, y + h / 2 + frame, o1 - 0.02, lo, PAL.walnutLt);
    wBox(B, 'wood', wall, s + w / 2 + frame - li, s + w / 2 + frame, y - h / 2 - frame, y + h / 2 + frame, o1 - 0.02, lo, PAL.walnutLt);
    wBox(B, 'wood', wall, s - w / 2 - frame, s + w / 2 + frame, y + h / 2 + frame - li, y + h / 2 + frame, o1 - 0.02, lo, PAL.walnutLt);
    wBox(B, 'wood', wall, s - w / 2 - frame, s + w / 2 + frame, y - h / 2 - frame, y - h / 2 - frame + li, o1 - 0.02, lo, PAL.walnutLt);
    // inner gold fillet
    const go = out + 0.085;
    wBox(B, 'brass', wall, s - w / 2 - 0.09, s - w / 2 + 0.01, y - h / 2 - 0.09, y + h / 2 + 0.09, o0, go, PAL.gold);
    wBox(B, 'brass', wall, s + w / 2 - 0.01, s + w / 2 + 0.09, y - h / 2 - 0.09, y + h / 2 + 0.09, o0, go, PAL.gold);
    wBox(B, 'brass', wall, s - w / 2 - 0.09, s + w / 2 + 0.09, y + h / 2 - 0.01, y + h / 2 + 0.09, o0, go, PAL.gold);
    wBox(B, 'brass', wall, s - w / 2 - 0.09, s + w / 2 + 0.09, y - h / 2 - 0.09, y - h / 2 + 0.01, o0, go, PAL.gold);
    // corner blocks
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const cs = s + sx * (w / 2 + frame * 0.52), cy = y + sy * (h / 2 + frame * 0.52);
        wBox(B, 'wood', wall, cs - 0.12, cs + 0.12, cy - 0.12, cy + 0.12, o1 - 0.01, out + 0.13, PAL.walnutLt);
        wBox(B, 'brass', wall, cs - 0.055, cs + 0.055, cy - 0.055, cy + 0.055, out + 0.125, out + 0.15, PAL.gold);
      }
    }
    const pg = new THREE.PlaneGeometry(w, h);
    pg.translate(s, y, out + 0.055);
    pg.applyMatrix4(wall.matrix);
    const mesh = new THREE.Mesh(pg, mat);
    mesh.name = 'room-' + name;
    root.add(mesh);
    return mesh;
  };

  // ---- framed paintings / chart ------------------------------------------
  addPainting('W', 1.6, 3.75, 4.2, 3.15, M.brig, { frame: 0.3, out: 0.14, name: 'painting-brig' });
  addPainting('N', 10.6, 2.9, 4.6, 3.2, M.chart, { frame: 0.26, out: 0.12, name: 'chart' });
  addPainting('W', -11.85, 3.7, 3.0, 2.25, M.harbor, { frame: 0.24, out: 0.12, name: 'painting-harbor' });
  addPainting('S', -13.15, 2.7, 2.25, 2.85, M.keeper, { frame: 0.24, out: 0.12, name: 'painting-keeper' });
  addPainting('E', 9.9, 3.0, 4.5, 3.1, M.whale, { frame: 0.28, out: 0.13, name: 'painting-whale' });

  // ---- fireplace on the west wall (local s = 1.6, i.e. world z = -1.6) ----
  {
    const Ww = walls.W;
    const FSC = 1.6;
    const wp = (s, y, out, rx = 0, ry = 0, rz = 0) => {
      const m = makeMat(s, y, out, rx, ry, rz);
      m.premultiply(Ww.matrix);
      return m;
    };
    // hearth slab
    wBox(B, 'stone', Ww, FSC - 3.2, FSC + 3.2, FLOOR, FLOOR + 0.16, 0.04, 1.55, 0x3d332b);
    wBox(B, 'stone', Ww, FSC - 2.9, FSC + 2.9, FLOOR + 0.16, FLOOR + 0.22, 0.3, 1.35, 0x57493c);
    // firebox interior (dark)
    wBox(B, 'emissive', Ww, FSC - 1.62, FSC + 1.62, FLOOR + 0.2, -0.95, 0.04, 0.2, 0x140b07);
    wBox(B, 'emissive', Ww, FSC - 1.78, FSC - 1.62, FLOOR + 0.2, -0.9, 0.1, 0.9, 0x100906);
    wBox(B, 'emissive', Ww, FSC + 1.62, FSC + 1.78, FLOOR + 0.2, -0.9, 0.1, 0.9, 0x100906);
    wBox(B, 'emissive', Ww, FSC - 1.78, FSC + 1.78, -1.08, -0.92, 0.08, 0.92, 0x100906);
    // stone jambs (ashlar blocks)
    const stoneCols = [0x6b5a4a, 0x584a3d, 0x7a6855, 0x62523f, 0x705f4c];
    const rndF = rng(3131);
    for (const side of [-1, 1]) {
      const s0 = side < 0 ? FSC - 2.72 : FSC + 1.6, s1 = side < 0 ? FSC - 1.6 : FSC + 2.72;
      let y = FLOOR + 0.2;
      const ys = [1.15, 1.0, 1.2, 1.05, 1.1, 0.85];
      for (let k = 0; k < ys.length; k++) {
        const y1 = Math.min(-0.42, y + ys[k] * (7.4 / 6.4));
        const col = shade(stoneCols[Math.floor(rndF() * stoneCols.length)], 0.92 + rndF() * 0.18);
        const oo = 0.94 + rndF() * 0.08;
        wBox(B, 'stone', Ww, s0 - (k % 2 ? 0.02 : 0), s1 + (k % 2 ? 0 : 0.02), y, y1, 0.04, oo, col);
        // bevelled face highlight
        wBox(B, 'stone', Ww, s0 + 0.08, s1 - 0.08, y + 0.07, y1 - 0.07, oo, oo + 0.035, shade(col, 1.1));
        y = y1;
        if (y >= -0.42) break;
      }
    }
    // lintel + keystone
    wBox(B, 'stone', Ww, FSC - 2.78, FSC + 2.78, -1.12, -0.42, 0.04, 1.0, 0x5f5042);
    wBox(B, 'stone', Ww, FSC - 2.7, FSC + 2.7, -1.02, -0.52, 1.0, 1.04, 0x6d5c4a);
    wBox(B, 'stone', Ww, FSC - 0.36, FSC + 0.36, -1.2, -0.36, 0.04, 1.09, 0x7b6955);
    wBox(B, 'stone', Ww, FSC - 0.28, FSC + 0.28, -1.12, -0.44, 1.09, 1.13, 0x8a7761);
    // carved wood mantel
    wBox(B, 'wood', Ww, FSC - 3.0, FSC + 3.0, -0.42, -0.16, 0.04, 1.04, PAL.walnut);
    wBox(B, 'wood', Ww, FSC - 3.14, FSC + 3.14, -0.16, 0.04, 0.04, 1.22, PAL.walnutLt);
    wBox(B, 'wood', Ww, FSC - 3.06, FSC + 3.06, 0.04, 0.12, 0.04, 1.1, PAL.walnut);
    // dentil blocks under mantel
    for (let i = 0; i < 25; i++) wBox(B, 'wood', Ww, FSC - 2.85 + i * 0.237, FSC - 2.73 + i * 0.237, -0.36, -0.24, 1.0, 1.06, PAL.walnutLt);
    // corbels
    for (const ds of [-2.55, 2.55]) {
      wBox(B, 'wood', Ww, FSC + ds - 0.16, FSC + ds + 0.16, -0.7, -0.16, 0.04, 0.96, PAL.walnut);
      wBox(B, 'wood', Ww, FSC + ds - 0.22, FSC + ds + 0.22, -0.62, -0.2, 0.8, 1.1, PAL.walnutLt);
    }
    // overmantel paneling between mantel and painting
    wBox(B, 'wood', Ww, FSC - 2.55, FSC + 2.55, 0.12, 2.12, 0.04, 0.13, PAL.walnutDk);
    wBox(B, 'wood', Ww, FSC - 2.38, FSC + 2.38, 0.28, 1.96, 0.13, 0.175, PAL.walnut);
    wBox(B, 'wood', Ww, FSC - 2.2, FSC + 2.2, 0.44, 1.8, 0.175, 0.195, shade(PAL.walnut, 1.07));
    wBox(B, 'wood', Ww, FSC - 2.62, FSC + 2.62, 2.0, 2.14, 0.04, 0.22, PAL.walnutLt);
    // ---- logs, embers, flames ----
    for (const [ds, yy, oo, len, r] of [[-0.35, FLOOR + 0.47, 0.62, 2.1, 0.16], [0.38, FLOOR + 0.5, 0.58, 2.0, 0.15], [0.05, FLOOR + 0.76, 0.66, 1.7, 0.13], [-0.6, FLOOR + 0.68, 0.8, 1.1, 0.11]]) {
      const m = wp(FSC + ds, yy, oo, 0, rndF() * 0.12, Math.PI / 2);
      B.add('wood', new THREE.CylinderGeometry(r, r * 0.92, len, 10), 0x24160e, m);
      const m2 = wp(FSC + ds + len / 2 * 0.98, yy, oo, 0, 0, Math.PI / 2);
      B.add('wood', new THREE.CylinderGeometry(r * 0.8, r * 0.8, 0.03, 10), 0x4a2f1c, m2);
    }
    // embers & glowing coals
    for (let i = 0; i < 22; i++) {
      const ds = (rndF() - 0.5) * 2.0, oo = 0.34 + rndF() * 0.55, yy = FLOOR + 0.3 + rndF() * 0.22;
      const col = [0xff7a1e, 0xffa53a, 0xff5a14, 0xffcc66][Math.floor(rndF() * 4)];
      const m = wp(FSC + ds, yy, oo, rndF() * 3, rndF() * 3, 0, 1.2 + rndF(), 0.55, 1.2 + rndF());
      B.add('emissive', new THREE.SphereGeometry(0.09, 8, 6), col, m);
    }
    // flame tongues (emissive teardrops)
    for (const [ds, oo, hh, rr, col] of [[-0.38, 0.62, 0.8, 0.2, 0xff5e14], [0.3, 0.64, 0.7, 0.18, 0xff6e1a], [0.0, 0.6, 0.98, 0.24, 0xff8226], [-0.08, 0.58, 0.52, 0.13, 0xffab3e], [0.6, 0.56, 0.52, 0.13, 0xff5e14]]) {
      const m = wp(FSC + ds, FLOOR + 0.62 + hh * 0.42, oo, 0, 0, 0, 1, 1.6, 1);
      B.add('emissive', new THREE.ConeGeometry(rr, hh, 8, 1, true), col, m);
    }
    // andirons
    for (const ds of [-1.12, 1.12]) {
      B.add('brass', new THREE.CylinderGeometry(0.035, 0.05, 0.95, 8), PAL.brassDk, wp(FSC + ds, FLOOR + 0.62, 0.9));
      B.add('brass', new THREE.SphereGeometry(0.085, 10, 8), PAL.brass, wp(FSC + ds, FLOOR + 1.14, 0.9));
      B.add('brass', new THREE.BoxGeometry(0.06, 0.06, 0.72), PAL.brassDk, wp(FSC + ds, FLOOR + 0.3, 0.68));
    }
    // animated flame planes (crossed) + fireside glow sprites
    const flameGeo = new THREE.PlaneGeometry(1.75, 2.05);
    const fm1 = new THREE.Mesh(flameGeo, M.flame);
    fm1.position.copy(wPoint(Ww, FSC, FLOOR + 1.42, 0.66));
    fm1.rotation.y = Math.PI / 2; // face into room (+X)
    fm1.renderOrder = 4;
    root.add(fm1);
    const fm2 = new THREE.Mesh(flameGeo, M.flame);
    fm2.position.copy(wPoint(Ww, FSC, FLOOR + 1.42, 0.62));
    fm2.rotation.y = Math.PI / 2 + Math.PI / 2;
    fm2.renderOrder = 4;
    root.add(fm2);
    const fm3 = new THREE.Mesh(flameGeo, M.flame);
    fm3.position.copy(wPoint(Ww, FSC, FLOOR + 1.36, 0.72));
    fm3.rotation.y = Math.PI / 2 + Math.PI / 4;
    fm3.renderOrder = 4;
    root.add(fm3);
    animated.flames = [fm1, fm2, fm3];
    const gp1 = wPoint(Ww, FSC, FLOOR + 1.5, 1.0);
    addGlow(gp1.x, gp1.y, gp1.z, 5.2, 4.2, 0xff8636, 0.4);
    const gp2 = wPoint(Ww, FSC, FLOOR + 1.05, 0.8);
    addGlow(gp2.x, gp2.y, gp2.z, 2.1, 1.8, 0xffa050, 0.48);
    lights.fire.position.copy(wPoint(Ww, FSC, FLOOR + 2.5, 3.1));

    // ---- mantel props: clock, candlesticks, vases ----
    const topY = 0.12;
    // clock
    {
      const cs = FSC, co = 0.52;
      wBox(B, 'wood', Ww, cs - 0.4, cs + 0.4, topY, topY + 0.1, co - 0.2, co + 0.2, PAL.walnutDk);
      wBox(B, 'wood', Ww, cs - 0.32, cs + 0.32, topY + 0.1, topY + 0.86, co - 0.16, co + 0.14, PAL.walnut);
      const arch = makeMat(cs, topY + 0.86, co, 0, 0, Math.PI / 2); // cylinder along s
      arch.premultiply(Ww.matrix);
      B.add('wood', new THREE.CylinderGeometry(0.32, 0.32, 0.3, 18, 1, false, 0, Math.PI), PAL.walnut, makeMat(cs, topY + 0.86, co - 0.01, Math.PI / 2, 0, Math.PI / 2).premultiply(Ww.matrix));
      B.add('wood', new THREE.BoxGeometry(0.76, 0.09, 0.44), PAL.walnutLt, wp(cs, topY + 1.22, co));
      B.add('brass', new THREE.SphereGeometry(0.08, 10, 8), PAL.brass, wp(cs, topY + 1.33, co));
      // dial
      B.add('brass', new THREE.CylinderGeometry(0.27, 0.27, 0.04, 24), PAL.brassDk, wp(cs, topY + 0.52, co + 0.15, Math.PI / 2, 0, 0));
      B.add('paper', new THREE.CylinderGeometry(0.225, 0.225, 0.045, 24), 0xe9dab6, wp(cs, topY + 0.52, co + 0.165, Math.PI / 2, 0, 0));
      // hands
      B.add('matte', new THREE.BoxGeometry(0.035, 0.17, 0.02), 0x221812, wp(cs + 0.04, topY + 0.58, co + 0.2, 0, 0, -0.7));
      B.add('matte', new THREE.BoxGeometry(0.03, 0.12, 0.02), 0x221812, wp(cs - 0.05, topY + 0.52, co + 0.2, 0, 0, 1.15));
      B.add('brass', new THREE.SphereGeometry(0.025, 8, 6), PAL.brass, wp(cs, topY + 0.52, co + 0.205));
      // little tick marks
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        B.add('matte', new THREE.BoxGeometry(0.018, 0.045, 0.012), 0x2a1c12, wp(cs + Math.sin(a) * 0.17, topY + 0.52 + Math.cos(a) * 0.17, co + 0.195, 0, 0, -a));
      }
    }
    // candlesticks
    for (const ds of [-2.35, 2.35]) {
      const cs = FSC + ds, co = 0.55, base = topY;
      const prof = [[0.0, 0], [0.19, 0], [0.2, 0.04], [0.12, 0.08], [0.055, 0.14], [0.045, 0.3], [0.085, 0.37], [0.13, 0.41], [0.11, 0.45], [0.05, 0.47], [0.0, 0.47]];
      B.add('brass', new THREE.LatheGeometry(prof.map((p) => new THREE.Vector2(p[0], p[1])), 16), PAL.brass, wp(cs, base, co));
      B.add('paper', new THREE.CylinderGeometry(0.052, 0.06, 0.46, 12), PAL.candle, wp(cs, base + 0.67, co));
      B.add('emissive', new THREE.SphereGeometry(0.055, 8, 8), 0xffd27a, wp(cs, base + 0.97, co, 0, 0, 0, 1, 1.9, 1));
      const gp = wPoint(Ww, cs, base + 0.99, co + 0.08);
      addGlow(gp.x, gp.y, gp.z, 1.15, 1.25, 0xffb65c, 0.65);
    }
    // ceramic vases
    for (const [ds, col, sc] of [[-1.25, 0x2e5f66, 1.0], [1.3, 0xc9b083, 0.85]]) {
      const prof = [[0.0, 0], [0.14 * sc, 0], [0.19 * sc, 0.14 * sc], [0.22 * sc, 0.34 * sc], [0.16 * sc, 0.56 * sc], [0.09 * sc, 0.66 * sc], [0.11 * sc, 0.74 * sc], [0.1 * sc, 0.78 * sc]];
      B.add('matte', new THREE.LatheGeometry(prof.map((p) => new THREE.Vector2(p[0], p[1])), 16), col, wp(FSC + ds, topY, 0.62));
    }
  }

  // ---- south wall: double door, fanlight, frame (local s = -x, door s=-1) --
  {
    const Sw = walls.S;
    const DS = -1.0;
    // door leaves
    for (const side of [-1, 1]) {
      const s0 = side < 0 ? DS - 2.05 : DS + 0.02, s1 = side < 0 ? DS - 0.02 : DS + 2.05;
      const y0 = FLOOR + 0.02, y1 = 0.5;
      wBox(B, 'wood', Sw, s0, s1, y0, y1, 0.1, 0.26, shade(PAL.mahogany, 0.85));
      // 3 raised panels per leaf
      const rows = [[y0 + 0.5, y0 + 2.35], [y0 + 2.65, y0 + 4.35], [y0 + 4.65, y1 - 0.35]];
      for (const [pa, pb] of rows) {
        const a = s0 + 0.22, b = s1 - 0.22;
        wBox(B, 'wood', Sw, a, b, pa, pb, 0.26, 0.3, shade(PAL.walnutDk, 0.9));
        wBox(B, 'wood', Sw, a + 0.11, b - 0.11, pa + 0.11, pb - 0.11, 0.3, 0.33, shade(PAL.mahogany, 0.98));
        wBox(B, 'wood', Sw, a + 0.2, b - 0.2, pa + 0.2, pb - 0.2, 0.33, 0.35, shade(PAL.mahogany, 1.12));
      }
      // brass kick plate
      wBox(B, 'brass', Sw, s0 + 0.12, s1 - 0.12, y0 + 0.08, y0 + 0.42, 0.26, 0.275, PAL.brassDk);
      // hinges
      const hs = side < 0 ? s0 : s1;
      for (const hy of [y0 + 1.0, y0 + 3.6, y0 + 6.2]) wBox(B, 'brass', Sw, hs - 0.08, hs + 0.08, hy - 0.18, hy + 0.18, 0.24, 0.3, PAL.brass);
      // handles (levers near the centre gap)
      const hx = side < 0 ? s1 - 0.2 : s0 + 0.2, hy = y0 + 3.45;
      wBox(B, 'brass', Sw, hx - 0.09, hx + 0.09, hy - 0.28, hy + 0.28, 0.26, 0.3, PAL.brassDk);
      wBox(B, 'brass', Sw, hx - 0.05, hx + 0.05, hy - 0.04, hy + 0.04, 0.3, 0.38, PAL.brass);
      wBox(B, 'brass', Sw, side < 0 ? hx - 0.06 : hx - 0.36, side < 0 ? hx + 0.36 : hx + 0.06, hy - 0.045, hy + 0.045, 0.34, 0.4, PAL.brass);
    }
    // transom bar
    wBox(B, 'wood', Sw, DS - 2.3, DS + 2.3, 0.44, 0.62, 0.06, 0.42, PAL.walnut);
    // pilasters
    for (const s of [DS - 2.42, DS + 2.42]) {
      wBox(B, 'wood', Sw, s - 0.24, s + 0.24, FLOOR, 0.62, 0.04, 0.42, PAL.walnut);
      for (let k = 0; k < 3; k++) wBox(B, 'wood', Sw, s - 0.15 + k * 0.1, s - 0.09 + k * 0.1, FLOOR + 0.7, 0.5, 0.42, 0.45, shade(PAL.walnutDk, 0.9));
      wBox(B, 'wood', Sw, s - 0.3, s + 0.3, FLOOR, FLOOR + 0.42, 0.04, 0.48, PAL.walnutLt);
      wBox(B, 'wood', Sw, s - 0.3, s + 0.3, 0.36, 0.62, 0.04, 0.48, PAL.walnutLt);
    }
    // fanlight plane + arch frame
    const fanG = new THREE.PlaneGeometry(4.2, 4.2);
    fanG.translate(DS, 0.56 + 2.1, 0.12);
    fanG.applyMatrix4(Sw.matrix);
    const fanMesh = new THREE.Mesh(fanG, M.fanlight);
    fanMesh.name = 'room-fanlight';
    fanMesh.renderOrder = 2;
    root.add(fanMesh);
    const archM = makeMat(DS, 0.58, 0.36, 0, 0, 0);
    archM.premultiply(Sw.matrix);
    B.add('wood', new THREE.TorusGeometry(2.26, 0.15, 8, 36, Math.PI), PAL.walnut, archM);
    const archM2 = makeMat(DS, 0.58, 0.4, 0, 0, 0);
    archM2.premultiply(Sw.matrix);
    B.add('wood', new THREE.TorusGeometry(2.34, 0.08, 6, 36, Math.PI), PAL.walnutLt, archM2);
    // keystone & upper cornice
    wBox(B, 'wood', Sw, DS - 0.26, DS + 0.26, 2.7, 3.34, 0.04, 0.5, PAL.walnutLt);
    wBox(B, 'brass', Sw, DS - 0.1, DS + 0.1, 2.86, 3.18, 0.5, 0.54, PAL.gold);
    wBox(B, 'wood', Sw, DS - 3.0, DS + 3.0, 3.34, 3.6, 0.04, 0.56, PAL.walnut);
    wBox(B, 'wood', Sw, DS - 3.14, DS + 3.14, 3.6, 3.82, 0.04, 0.7, PAL.walnutLt);
    wBox(B, 'wood', Sw, DS - 2.6, DS + 2.6, 3.82, 4.0, 0.04, 0.5, PAL.walnut);
  }

  // =========================================================================
  // 7. Chandelier (own pivot group so it can sway), sideboard + ship model,
  //    armchair, floor globe, southeast standing lantern
  // =========================================================================
  {
    // ---- chandelier ----
    const pivot = new THREE.Group();
    pivot.name = 'room-chandelier';
    pivot.position.set(-3.4, CEIL, -2.7);
    root.add(pivot);
    const CB = new Batch();
    // ceiling rose + chain
    CB.add('brass', new THREE.LatheGeometry([[0.0, 0], [0.42, 0], [0.46, -0.06], [0.34, -0.18], [0.12, -0.24], [0.0, -0.24]].map((p) => new THREE.Vector2(p[0], p[1])), 20), PAL.brassDk, null);
    CB.add('brass', new THREE.CylinderGeometry(0.022, 0.022, 2.55, 8), PAL.brassDk, makeMat(0, -1.45, 0));
    for (let i = 0; i < 12; i++) {
      const link = new THREE.TorusGeometry(0.1, 0.027, 6, 14);
      const m = makeMat(0, -0.42 - i * 0.19, 0, 0, i % 2 ? Math.PI / 2 : 0, 0);
      CB.add('brass', link, i % 2 ? PAL.brass : PAL.brassDk, m);
    }
    // turned centre stem (urn) in dark walnut + brass collars
    const stem = [[0.0, -2.62], [0.1, -2.64], [0.28, -2.74], [0.3, -2.86], [0.17, -3.0], [0.13, -3.16], [0.24, -3.3], [0.38, -3.46], [0.3, -3.62], [0.16, -3.72], [0.2, -3.86], [0.1, -3.98], [0.0, -4.0]];
    CB.add('wood', new THREE.LatheGeometry(stem.map((p) => new THREE.Vector2(p[0], p[1])), 20), PAL.mahogany, null);
    for (const yy of [-2.72, -2.96, -3.46, -3.78]) CB.add('brass', new THREE.TorusGeometry(0.21, 0.035, 6, 20), PAL.brass, makeMat(0, yy, 0, Math.PI / 2, 0, 0));
    CB.add('brass', new THREE.SphereGeometry(0.17, 14, 10), PAL.brass, makeMat(0, -4.14, 0));
    CB.add('wood', new THREE.SphereGeometry(0.11, 12, 8), PAL.walnutDk, makeMat(0, -4.42, 0, 0, 0, 0, 1, 1.5, 1));
    CB.add('brass', new THREE.SphereGeometry(0.055, 10, 8), PAL.brass, makeMat(0, -4.64, 0));
    // 8 arms with bobeches, candles and flames
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU + Math.PI / 8;
      const ca = Math.cos(a), sa = Math.sin(a);
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(ca * 0.2, -3.42, sa * 0.2),
        new THREE.Vector3(ca * 0.95, -3.95, sa * 0.95),
        new THREE.Vector3(ca * 1.6, -3.2, sa * 1.6));
      CB.add('brass', new THREE.TubeGeometry(curve, 14, 0.038, 7, false), PAL.brass, null);
      // scroll curl under arm
      const curl = new THREE.TorusGeometry(0.16, 0.03, 6, 14, Math.PI * 1.4);
      CB.add('brass', curl, PAL.brassDk, makeMat(ca * 1.05, -3.62, sa * 1.05, 0, -a, 0.6));
      // bobeche dish
      const dish = [[0.0, 0], [0.17, 0], [0.2, 0.035], [0.09, 0.08], [0.05, 0.09], [0.0, 0.09]].map((p) => new THREE.Vector2(p[0], p[1]));
      CB.add('brass', new THREE.LatheGeometry(dish, 14), PAL.brass, makeMat(ca * 1.6, -3.24, sa * 1.6));
      // candle
      CB.add('paper', new THREE.CylinderGeometry(0.055, 0.062, 0.36, 10), PAL.candle, makeMat(ca * 1.6, -3.0, sa * 1.6));
      // flame bulb (emissive)
      CB.add('emissive', new THREE.SphereGeometry(0.075, 10, 8), 0xffd58a, makeMat(ca * 1.6, -2.74, sa * 1.6, 0, 0, 0, 1, 1.7, 1));
      // crystal drop
      CB.add('emissive', new THREE.OctahedronGeometry(0.055), 0xffe2ae, makeMat(ca * 1.78, -3.42, sa * 1.78, 0, a, 0, 0.8, 1.5, 0.8));
      // small glow at each candle
      const sp = new THREE.Sprite(glowMat(0xffb45e, 0.62));
      sp.position.set(ca * 1.6, -2.72, sa * 1.6);
      sp.scale.set(1.25, 1.25, 1);
      pivot.add(sp);
    }
    // inner ring of small drops
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU;
      CB.add('emissive', new THREE.OctahedronGeometry(0.045), 0xffe2ae, makeMat(Math.cos(a) * 0.62, -3.82, Math.sin(a) * 0.62, 0, a, 0, 0.8, 1.4, 0.8));
    }
    CB.build(pivot, M, { prefix: 'chandelier' });
    // main warm halo
    const halo = new THREE.Sprite(glowMat(0xffb060, 0.42));
    halo.position.set(0, -3.15, 0);
    halo.scale.set(8.2, 8.2, 1);
    halo.renderOrder = 6;
    pivot.add(halo);
    const halo2 = new THREE.Sprite(glowMat(0xffd090, 0.5));
    halo2.position.set(0, -3.2, 0);
    halo2.scale.set(3.0, 3.0, 1);
    halo2.renderOrder = 6;
    pivot.add(halo2);
    animated.chandelier = pivot;
    animated.chandelierHalo = halo;
    lights.chandelier.position.set(-3.4, CEIL - 3.95, -2.7);

    // ---- east wall sideboard + tall ship model ----
    const Ew = walls.E;
    {
      const s0 = 6.85, s1 = 12.95, topY = -2.42, out0 = 0.06, out1 = 1.12;
      wBox(B, 'wood', Ew, s0, s1, FLOOR, FLOOR + 0.42, out0, out1 - 0.2, PAL.walnutDk);
      wBox(B, 'wood', Ew, s0 + 0.06, s1 - 0.06, FLOOR + 0.42, topY - 0.16, out0, out1 - 0.08, PAL.walnut);
      wBox(B, 'wood', Ew, s0 - 0.06, s1 + 0.06, topY - 0.18, topY, out0, out1 + 0.08, PAL.walnutLt);
      wBox(B, 'wood', Ew, s0 - 0.1, s1 + 0.1, topY, topY + 0.06, out0, out1 + 0.12, shade(PAL.walnutLt, 1.08));
      // doors
      const nd = 4, dw = (s1 - s0 - 0.3) / nd;
      for (let i = 0; i < nd; i++) {
        const d0 = s0 + 0.15 + i * dw + 0.07, d1 = s0 + 0.15 + (i + 1) * dw - 0.07;
        const y0 = FLOOR + 0.6, y1 = topY - 0.32;
        wBox(B, 'wood', Ew, d0, d1, y0, y1, out1 - 0.14, out1 - 0.08, shade(PAL.walnut, 0.84));
        wBox(B, 'wood', Ew, d0 + 0.17, d1 - 0.17, y0 + 0.17, y1 - 0.17, out1 - 0.08, out1 - 0.04, PAL.walnut);
        wBox(B, 'wood', Ew, d0 + 0.3, d1 - 0.3, y0 + 0.32, y1 - 0.32, out1 - 0.04, out1 - 0.01, shade(PAL.walnut, 1.08));
        const kx = i % 2 === 0 ? d1 - 0.17 : d0 + 0.17;
        const km = makeMat(kx, (y0 + y1) / 2, out1 + 0.02);
        km.premultiply(Ew.matrix);
        B.add('brass', new THREE.SphereGeometry(0.065, 10, 8), PAL.brass, km);
      }
      // block front / bun feet
      for (const fs of [s0 + 0.5, s1 - 0.5]) {
        for (const fo of [0.35, out1 - 0.3]) {
          const fm = makeMat(fs, FLOOR + 0.18, fo, 0, 0, Math.PI / 2);
          fm.premultiply(Ew.matrix);
          B.add('wood', new THREE.SphereGeometry(0.26, 12, 10), PAL.walnutDk, fm);
        }
      }

      // ---- ship model on the sideboard ----
      const sw = (ds, y, oo, rx = 0, ry = 0, rz = 0) => {
        const m = makeMat(9.9 + ds, y, oo, rx, ry, rz);
        m.premultiply(Ew.matrix);
        return m;
      };
      const baseY = topY + 0.06;
      // display cradle
      wBox(B, 'wood', Ew, 9.9 - 1.95, 9.9 + 1.95, baseY, baseY + 0.12, 0.34, 1.02, PAL.walnutDk);
      wBox(B, 'wood', Ew, 9.9 - 1.85, 9.9 + 1.85, baseY + 0.12, baseY + 0.18, 0.38, 0.98, PAL.walnutLt);
      // display pedestals
      for (const ds of [-0.85, 0.85]) {
        B.add('brass', new THREE.CylinderGeometry(0.045, 0.065, 0.18, 8), PAL.brassDk, sw(ds, baseY + 0.27, 0.68));
        B.add('brass', new THREE.SphereGeometry(0.075, 10, 8), PAL.brass, sw(ds, baseY + 0.35, 0.68));
      }
      // ---- tall ship model (carved hull, braced cream sails facing the room) ----
      const deckY = baseY + 0.98;
      const SC = 9.9, SO = 0.7;
      const swm = (ds, y, oo, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
        const m = makeMat(SC + ds, y, oo, rx, ry, rz, sx, sy, sz);
        m.premultiply(Ew.matrix);
        return m;
      };
      {
        // rounded hull (lower half ellipsoid) + copper waterline + bulwark + deck
        const hullG = new THREE.SphereGeometry(1, 28, 14, 0, TAU, Math.PI / 2, Math.PI / 2);
        hullG.scale(1.62, 0.78, 0.56);
        B.add('wood', hullG, 0x3d2214, swm(0, deckY, SO));
        const wg = new THREE.CylinderGeometry(1.005, 0.86, 0.14, 28, 1, true);
        wg.scale(1.62, 1, 0.56);
        B.add('wood', wg, 0x8a5228, swm(0, deckY - 0.24, SO));
        wBox(B, 'wood', Ew, SC - 1.46, SC + 1.38, deckY - 0.04, deckY + 0.16, SO - 0.5, SO + 0.5, 0x4b2a18);
        wBox(B, 'wood', Ew, SC - 1.32, SC + 1.28, deckY + 0.12, deckY + 0.17, SO - 0.43, SO + 0.43, 0xb58f5c);
        // stern castle with two tiny lit cabin windows
        wBox(B, 'wood', Ew, SC - 1.62, SC - 1.02, deckY + 0.14, deckY + 0.62, SO - 0.42, SO + 0.42, 0x3a2014);
        wBox(B, 'wood', Ew, SC - 1.68, SC - 1.0, deckY + 0.62, deckY + 0.7, SO - 0.46, SO + 0.46, 0x5a341e);
        for (const ds of [-1.3, -1.08]) wBox(B, 'emissive', Ew, SC + ds - 0.075, SC + ds + 0.075, deckY + 0.34, deckY + 0.48, SO + 0.42, SO + 0.435, 0xffc271);
        // bowsprit + jib boom
        B.add('wood', new THREE.CylinderGeometry(0.035, 0.06, 1.45, 7), 0x34200f, swm(1.98, deckY + 0.66, SO, 0, 0, -1.02));
        B.add('brass', new THREE.SphereGeometry(0.05, 8, 6), PAL.brass, swm(2.52, deckY + 1.0, SO));
        wBox(B, 'wood', Ew, SC - 1.8, SC - 1.64, deckY - 0.55, deckY + 0.02, SO - 0.04, SO + 0.04, 0x2e1a10);
      }
      const makeSailGeo = (W, H, billow) => {
        const nx = 6, ny = 4;
        const pos = [], col = [], uv = [], idx = [];
        for (let j = 0; j <= ny; j++) {
          const v = j / ny;
          for (let i = 0; i <= nx; i++) {
            const u = i / nx;
            pos.push((u - 0.5) * W, -v * H, billow * Math.sin(Math.PI * u) * Math.sin(Math.PI * (0.12 + 0.76 * v)));
            uv.push(u, 1 - v);
            const sF = 0.62 + 0.38 * Math.sin(Math.PI * u) * (0.55 + 0.45 * v);
            col.push(0.79 * sF, 0.68 * sF, 0.46 * sF);
          }
        }
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
          const a = j * (nx + 1) + i, b = a + 1, d = a + nx + 1, e = d + 1;
          idx.push(a, d, b, b, d, e);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        g.setIndex(idx); g.computeVertexNormals();
        return g;
      };
      const brace = 0.3;
      const masts = [
        { ds: 0.82, h: 2.3, name: 'fore' },
        { ds: 0.02, h: 2.75, name: 'main' },
        { ds: -0.82, h: 2.0, name: 'mizzen' },
      ];
      for (const m of masts) {
        const mBase = deckY + 0.15;
        B.add('wood', new THREE.CylinderGeometry(0.032, 0.06, m.h, 8), 0x2c1a0e, swm(m.ds, mBase + m.h / 2, SO));
        B.add('brass', new THREE.SphereGeometry(0.052, 8, 6), PAL.brass, swm(m.ds, mBase + m.h + 0.03, SO));
        const specs = m.name === 'main'
          ? [[0.3, 0.72, 0.3, 0.1], [0.82, 1.0, 0.42, 0.15], [1.42, 1.34, 0.56, 0.19]]
          : (m.name === 'fore'
            ? [[0.3, 0.78, 0.32, 0.11], [0.84, 1.08, 0.44, 0.16], [1.46, 1.36, 0.56, 0.19]]
            : [[0.28, 0.6, 0.28, 0.1], [0.74, 0.9, 0.4, 0.14], [1.3, 1.1, 0.5, 0.17]]);
        for (const [dyTop, W, H, bul] of specs) {
          const yTop = mBase + m.h - dyTop;
          const sm = makeMat(SC + m.ds, yTop, SO + 0.02, 0, brace, 0);
          sm.premultiply(Ew.matrix);
          B.add('fabric', makeSailGeo(W, H, bul), null, sm);
          const yg = new THREE.CylinderGeometry(0.022, 0.022, W * 1.08, 6);
          yg.rotateZ(Math.PI / 2);
          const ym = makeMat(SC + m.ds, yTop + 0.02, SO + 0.02, 0, brace, 0);
          ym.premultiply(Ew.matrix);
          B.add('wood', yg, 0x2c1a0e, ym);
        }
        // pennant
        const py = mBase + m.h;
        const pm = makeMat(SC + m.ds, py, SO, 0, 0.5, 0.12);
        pm.premultiply(Ew.matrix);
        const pg = new THREE.BufferGeometry();
        pg.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, -0.42, 0.06, 0, 0, -0.18, 0], 3));
        pg.setAttribute('color', new THREE.Float32BufferAttribute([0.55, 0.08, 0.06, 0.55, 0.08, 0.06, 0.55, 0.08, 0.06], 3));
        pg.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 0, 0], 2));
        pg.computeVertexNormals();
        B.add('fabric', pg, null, pm);
        // shrouds
        for (const sgn of [-1, 1]) {
          const a = new THREE.Vector3(SC + m.ds, py - 0.12, SO), b = new THREE.Vector3(SC + m.ds - 0.3 * sgn, deckY + 0.2, SO + 0.4 * sgn);
          const len = a.distanceTo(b); const mid = a.clone().add(b).multiplyScalar(0.5);
          const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
          const mm = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)); mm.premultiply(Ew.matrix);
          B.add('matte', new THREE.CylinderGeometry(0.011, 0.011, len, 5), 0x1c1512, mm);
        }
      }
      // stays
      {
        const lines = [
          [SC + 0.82, deckY + 2.42, SO, SC + 2.62, deckY + 1.0, SO],
          [SC + 0.02, deckY + 2.85, SO, SC + 0.82, deckY + 2.3, SO],
          [SC - 0.82, deckY + 2.12, SO, SC + 0.02, deckY + 2.75, SO],
        ];
        for (const p of lines) {
          const a = new THREE.Vector3(p[0], p[1], p[2]), b = new THREE.Vector3(p[3], p[4], p[5]);
          const len = a.distanceTo(b); const mid = a.clone().add(b).multiplyScalar(0.5);
          const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
          const mm = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)); mm.premultiply(Ew.matrix);
          B.add('matte', new THREE.CylinderGeometry(0.011, 0.011, len, 5), 0x1c1512, mm);
        }
      }
      // jib sails toward the bowsprit (wall-local coordinates, gently billowed)
      {
        const jibGeo = (a, b, c, mid) => {
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.Float32BufferAttribute([
            a[0], a[1], a[2], mid[0], mid[1], mid[2], c[0], c[1], c[2],
            a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2],
            mid[0], mid[1], mid[2], b[0], b[1], b[2], c[0], c[1], c[2],
          ], 3));
          const cc = [0.68, 0.58, 0.39];
          g.setAttribute('color', new THREE.Float32BufferAttribute([...cc, ...cc, ...cc, ...cc, ...cc, ...cc, ...cc, ...cc, ...cc], 3));
          g.setAttribute('uv', new THREE.Float32BufferAttribute([0.5, 1, 0.5, 0.5, 0, 0, 0.5, 1, 0, 0, 1, 0, 0.5, 0.5, 1, 0, 0, 0], 2));
          g.computeVertexNormals();
          return g;
        };
        const j1 = jibGeo([SC + 0.86, deckY + 2.36, SO + 0.06], [SC + 2.42, deckY + 1.02, SO + 0.06], [SC + 1.18, deckY + 1.02, SO + 0.2], [SC + 1.5, deckY + 1.46, SO + 0.32]);
        B.add('fabric', j1, null, Ew.matrix);
        const j2 = jibGeo([SC + 1.95, deckY + 1.32, SO + 0.06], [SC + 2.48, deckY + 1.02, SO + 0.06], [SC + 1.72, deckY + 0.48, SO + 0.16], [SC + 2.05, deckY + 0.92, SO + 0.26]);
        B.add('fabric', j2, null, Ew.matrix);
      }

    }

    // ---- armchair in the NE corner + candle side table (world coords) ----
    {
      const chairPos = new THREE.Vector3(11.1, FLOOR, -12.0);
      const yaw = Math.atan2(-chairPos.x, -chairPos.z);
      const AM = makeMat(chairPos.x, chairPos.y, chairPos.z, 0, yaw, 0);
      const cp = (mat, geo, color, lx, ly, lz, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
        const m = makeMat(lx, ly, lz, rx, ry, rz, sx, sy, sz);
        m.premultiply(AM);
        B.add(mat, geo, color, m);
      };
      const leatherA = 0x5a2a20, leatherB = 0x6d3426, leatherC = 0x47201a;
      // legs
      for (const lx of [-1.35, 1.35]) for (const lz of [-1.1, 1.15]) {
        cp('wood', new THREE.CylinderGeometry(0.16, 0.1, 0.42, 10), PAL.walnutDk, lx, 0.21, lz);
        cp('wood', new THREE.SphereGeometry(0.18, 10, 8), PAL.walnut, lx, 0.08, lz, 0, 0, 0, 1, 0.8, 1);
      }
      // seat base + cushion
      cp('leather', new THREE.BoxGeometry(3.05, 0.72, 2.7), leatherA, 0, 1.2, 0);
      cp('leather', new THREE.BoxGeometry(2.35, 0.42, 2.25), leatherB, 0, 1.72, 0.18, 0, 0, 0);
      cp('leather', new THREE.BoxGeometry(2.3, 0.16, 2.2), 0x7a3c2c, 0, 1.96, 0.18);
      // backrest: dark frame + padded inner panel + rolled top
      cp('leather', new THREE.BoxGeometry(2.66, 3.15, 0.5), leatherC, 0, 3.28, -1.16, -0.14, 0, 0);
      cp('leather', new THREE.BoxGeometry(2.14, 2.35, 0.2), 0x5b2a20, 0, 3.28, -0.88, -0.14, 0, 0);
      cp('leather', new THREE.CylinderGeometry(0.29, 0.29, 2.74, 16), leatherA, 0, 4.9, -1.36, 0, 0, Math.PI / 2);
      // diamond tufting buttons on the padded panel
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
        const bx = -0.78 + c * 0.52 + (r % 2) * 0.26, by = 2.42 + r * 0.54;
        cp('leather', new THREE.SphereGeometry(0.06, 8, 6), leatherC, bx, by, -0.79 - (by - 3.28) * 0.141, 0, 0, 0, 1, 1, 0.6);
      }
      // rolled arms with brass nail-head trim
      for (const ax of [-1.52, 1.52]) {
        cp('leather', new THREE.BoxGeometry(0.5, 1.55, 2.65), leatherA, ax, 2.22, 0.05);
        cp('leather', new THREE.CylinderGeometry(0.3, 0.3, 2.7, 16), leatherB, ax, 3.0, 0.05, Math.PI / 2, 0, 0);
        cp('leather', new THREE.SphereGeometry(0.3, 14, 10), leatherB, ax, 3.0, 1.36, 0, 0, 0, 1, 1, 0.7);
        for (let k = 0; k < 8; k++) cp('brass', new THREE.SphereGeometry(0.035, 6, 5), PAL.brass, ax + (ax < 0 ? -0.26 : 0.26), 1.62, -1.02 + k * 0.3);
      }
      // angled wings framing the backrest
      for (const sgn of [-1, 1]) {
        cp('leather', new THREE.BoxGeometry(0.26, 2.1, 1.15), leatherA, sgn * 1.36, 3.78, -0.56, -0.1, sgn * 0.5, 0);
        cp('leather', new THREE.CylinderGeometry(0.14, 0.14, 1.12, 10), leatherB, sgn * 1.17, 4.85, -0.3, Math.PI / 2 - 0.1, sgn * 0.5, 0);
      }
      // throw pillow (ochre with green inset)
      cp('fabric', new THREE.BoxGeometry(1.15, 0.95, 0.32), 0xa9772e, 0.42, 2.56, -0.52, -0.3, 0.1, 0.1);
      cp('fabric', new THREE.BoxGeometry(0.8, 0.8, 0.1), 0x1f4034, 0.42, 2.56, -0.33, -0.3, 0.1, 0.1);
      // small round side table with a lit candle beside the chair
      const stx = 12.55, stz = -9.75;
      addLathe(B, 'wood', [[0.0, 0], [0.62, 0], [0.66, 0.08], [0.4, 0.2], [0.14, 0.36], [0.1, 1.2], [0.16, 1.75], [0.14, 2.0], [0.5, 2.12], [0.9, 2.2], [0.94, 2.28], [0.0, 2.28]], stx, FLOOR, stz, PAL.walnut, 0, 0, 0, 20);
      addTorus(B, 'brass', 0.92, 0.045, stx, FLOOR + 2.24, stz, PAL.brass, Math.PI / 2, 0, 0, TAU, 6, 24);
      addCyl(B, 'brass', 0.2, 0.24, 0.06, stx, FLOOR + 2.31, stz, PAL.brassDk, 0, 0, 0, 14);
      addCyl(B, 'paper', 0.06, 0.07, 0.4, stx, FLOOR + 2.54, stz, PAL.candle, 0, 0, 0, 10);
      addSphere(B, 'emissive', 0.06, stx, FLOOR + 2.82, stz, 0xffd27a, 1, 1.9, 1);
      addGlow(stx, FLOOR + 2.84, stz, 1.7, 1.8, 0xffb65c, 0.62);
      // small book on the side table
      addBox(B, 'leather', 0.62, 0.12, 0.46, stx - 0.42, FLOOR + 2.34, stz + 0.34, 0x6a1e26, 0, 0.5, 0);
      addBox(B, 'pages', 0.56, 0.08, 0.4, stx - 0.42, FLOOR + 2.34, stz + 0.34, null, 0, 0.5, 0);
    }

    // ---- floor globe near the west wall (s = -12.4, out = 1.7) ----
    {
      const Ww = walls.W;
      const gs = -12.4, go = 1.75;
      const gBase = wPoint(Ww, gs, FLOOR, go);
      // stand: bun feet + turned pedestal + brass meridian
      const loc = (ds, y, oo, rx = 0, ry = 0, rz = 0) => {
        const m = makeMat(gs + ds, y, go + oo, rx, ry, rz);
        m.premultiply(Ww.matrix);
        return m;
      };
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU + Math.PI / 4;
        B.add('wood', new THREE.SphereGeometry(0.26, 12, 8), PAL.walnutDk, loc(Math.cos(a) * 0.68, FLOOR + 0.2, Math.sin(a) * 0.68, 0, 0, 0, 1, 0.9, 1));
      }
      const ped = [[0.0, 0], [1.05, 0], [1.1, 0.14], [0.8, 0.42], [0.42, 0.8], [0.26, 1.5], [0.42, 2.1], [0.36, 2.55], [0.22, 2.9], [0.0, 2.9]];
      B.add('wood', new THREE.LatheGeometry(ped.map((p) => new THREE.Vector2(p[0], p[1])), 22), PAL.walnut, loc(0, FLOOR, 0));
      for (const [yy, rr] of [[0.2, 0.68], [1.62, 0.3], [2.86, 0.5]]) B.add('brass', new THREE.TorusGeometry(rr, 0.05, 6, 22), PAL.brass, loc(0, FLOOR + yy, 0, Math.PI / 2, 0, 0));
      // globe centre local y
      const cy = FLOOR + 4.32, R = 1.3;
      // meridian ring (tilted), brass
      B.add('brass', new THREE.TorusGeometry(R + 0.1, 0.055, 8, 40), PAL.brass, loc(0, cy, 0, 0, 0, 0.41));
      // axis rod
      B.add('brass', new THREE.CylinderGeometry(0.035, 0.035, 2 * R + 0.42, 8), PAL.brassDk, loc(0, cy, 0, 0, 0, 0.41));
      // horizon ring
      B.add('brass', new THREE.TorusGeometry(R + 0.16, 0.055, 8, 44), PAL.brassDk, loc(0, FLOOR + 2.96, 0, Math.PI / 2, 0, 0));
      // globe sphere (unique textured mesh, placed in world)
      const globeMesh = new THREE.Mesh(new THREE.SphereGeometry(R, 40, 28), M.globe);
      const gp = wPoint(Ww, gs, cy, go);
      globeMesh.position.copy(gp);
      globeMesh.rotation.set(0, 0.6, 0.41);
      globeMesh.name = 'room-globe';
      root.add(globeMesh);
      // soft contact shadow on floor
    }

    // ---- standing floor lantern in the SE corner ----
    {
      const lx = 13.0, lz = 12.8;
      addLathe(B, 'wood', [[0, 0], [0.62, 0], [0.66, 0.1], [0.4, 0.26], [0.16, 0.4], [0.1, 1.2], [0.14, 1.5], [0.08, 1.62], [0.08, 4.3], [0.16, 4.42], [0.12, 4.5], [0, 4.5]], lx, FLOOR, lz, PAL.walnut, 0, 0, 0, 16);
      // brass ferrules on the post
      for (const yy of [1.5, 2.6, 3.7]) addTorus(B, 'brass', 0.115, 0.035, lx, FLOOR + yy, lz, PAL.brass, Math.PI / 2, 0, 0, TAU, 6, 16);
      // lantern body
      const ly = FLOOR + 4.5;
      addCyl(B, 'brass', 0.3, 0.24, 0.12, lx, ly + 0.06, lz, PAL.brassDk, 0, 0, 0, 12);
      addLathe(B, 'wood', [[0.0, 0], [0.34, 0], [0.38, 0.08], [0.2, 0.3], [0.05, 0.42], [0, 0.42]], lx, ly + 0.84, lz, PAL.walnutDk, 0, 0, 0, 12);
      addSphere(B, 'brass', 0.08, lx, ly + 1.36, lz, PAL.brass);
      addTorus(B, 'brass', 0.14, 0.025, lx, ly + 1.52, lz, PAL.brass, 0, 0.4, 0);
      // glowing glass panes (hexagonal: 6 thin emissive boxes around)
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU;
        addBox(B, 'emissive', 0.26, 0.62, 0.025, lx + Math.cos(a) * 0.24, ly + 0.48, lz + Math.sin(a) * 0.24, 0xffc478, 0, -a + Math.PI / 2, 0);
        addBox(B, 'brass', 0.035, 0.7, 0.035, lx + Math.cos(a + Math.PI / 6) * 0.28, ly + 0.48, lz + Math.sin(a + Math.PI / 6) * 0.28, PAL.brassDk);
      }
      addGlow(lx, ly + 0.5, lz, 3.2, 3.2, 0xffa858, 0.55);
    }
  }

  // =========================================================================
  // 8. Tabletop hero props: runner, book stack, open logbook, inkwell + quill,
  //    compass, brass telescope on wooden saddle stand, back-of-table props
  // =========================================================================
  {
    M.lens = std({ color: 0x4a7f96, roughness: 0.08, metalness: 0.55, envMap: envTex, envMapIntensity: 1.5 });
    M.beam = new THREE.MeshBasicMaterial({
      map: T.beam, transparent: true, opacity: 0.26, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, color: 0xffc890,
    });
    const SB = new Batch(); // contact shadows (merged planes, one draw call)

    // ---- table runner ------------------------------------------------------
    {
      const rg = new THREE.PlaneGeometry(10.0, 4.7);
      rg.rotateX(-Math.PI / 2);
      const runner = new THREE.Mesh(rg, M.runner);
      runner.position.set(-1.3, 0.014, 0);
      runner.name = 'table-runner';
      root.add(runner);
      // short gold fringe at the two ends
      addBox(B, 'paper', 0.16, 0.018, 4.44, -6.38, 0.02, 0, shade(PAL.gold, 0.62));
      addBox(B, 'paper', 0.16, 0.018, 4.44, 3.78, 0.02, 0, shade(PAL.gold, 0.62));
    }

    const addContactShadow = (x, y, z, sx, sz, ry = 0) => {
      const g = new THREE.PlaneGeometry(1, 1);
      g.rotateX(-Math.PI / 2);
      const m = makeMat(x, y, z, 0, ry, 0, sx, 1, sz);
      SB.add('shadow', g, null, m);
    };

    // ---- rotated UV plane helper for the hero-book atlas -------------------
    const planeRectUV = (w, h, [x0, y0, x1, y1]) => {
      const g = new THREE.PlaneGeometry(w, h);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) {
        const u = x0 / 1024 + uv.getX(i) * (x1 - x0) / 1024;
        const v = (1 - y1 / 1024) + uv.getY(i) * (y1 - y0) / 1024;
        uv.setXY(i, u, v);
      }
      return g;
    };

    // ---- hero book stack (own group so it can tremble during storms) ------
    const bookGroup = new THREE.Group();
    bookGroup.name = 'hero-books';
    bookGroup.position.set(-5.55, 0.022, 2.35);
    root.add(bookGroup);
    {
      const BB = new Batch();
      const addHeroBook = (x, y, z, yaw, W, H, T, colHex, spineRect, coverRect, opts = {}) => {
        const bm = makeMat(x, y, z, 0, yaw, 0);
        const add = (mat, geo, color, lx = 0, ly = 0, lz = 0, rx = 0, ry = 0, rz = 0) => {
          const m = makeMat(lx, ly, lz, rx, ry, rz);
          m.premultiply(bm);
          BB.add(mat, geo, color, m);
        };
        // boards (top & bottom)
        add('leather', new THREE.BoxGeometry(W, 0.05, H), colHex, 0, T / 2 - 0.025, 0);
        add('leather', new THREE.BoxGeometry(W, 0.05, H), colHex, 0, -T / 2 + 0.025, 0);
        // spine backing + rounded joints
        add('leather', new THREE.BoxGeometry(0.09, T - 0.01, H), shade(colHex, 0.8), -W / 2 - 0.01, 0, 0);
        for (const sy of [-1, 1]) add('leather', new THREE.CylinderGeometry(0.05, 0.05, H, 8), shade(colHex, 0.92), -W / 2 + 0.055, sy * (T / 2 - 0.045), 0, Math.PI / 2, 0, 0);
        // page block
        add('pages', new THREE.BoxGeometry(W - 0.12, T - 0.085, H - 0.12), null, 0.025, 0, 0);
        // textured spine face at -X
        const sw = H - 0.1, sh = T - 0.045;
        const sp = planeRectUV(sw, sh, spineRect);
        add('hero', sp, null, -W / 2 - 0.062, 0, 0, 0, -Math.PI / 2, 0);
        // textured cover face on top (optional)
        if (coverRect) {
          const cp = planeRectUV(W - 0.11, H - 0.11, coverRect);
          add('hero', cp, null, 0.015, T / 2 + 0.004, 0, -Math.PI / 2, 0, 0);
        }
        // brass corner protectors on the top board
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
          add('brass', new THREE.BoxGeometry(0.1, 0.055, 0.1), PAL.gold, sx * (W / 2 - 0.06), T / 2 - 0.02, sz * (H / 2 - 0.06));
        }
        // ribbon bookmark spilling out at the front (+Z)
        if (opts.ribbon) {
          add('fabric', new THREE.BoxGeometry(0.085, 0.012, 0.62), 0x8c2a30, 0.12, 0.012, H / 2 + 0.22, 0, 0.06, 0);
          add('fabric', new THREE.BoxGeometry(0.085, 0.013, 0.12), PAL.gold, 0.12 + 0.03, 0.013, H / 2 + 0.54, 0, 0.06, 0);
        }
      };
      // bottom: big brown folio "航海志" (spine toward the viewer)
      addHeroBook(0.0, 0.16, 0.0, 2.02, 1.9, 1.42, 0.32, 0x5a2b1c, HERO_BOOK_RECTS.spineA, null);
      // middle: green "瓶中沧海"
      addHeroBook(0.04, 0.45, -0.03, 1.72, 1.76, 1.3, 0.26, 0x1f4034, HERO_BOOK_RECTS.spineC, null);
      // top: navy "Tides & Stars" (cover upright to the camera)
      addHeroBook(-0.09, 0.7, 0.03, 0.3, 1.62, 1.22, 0.24, 0x1b2c4c, HERO_BOOK_RECTS.spineB, HERO_BOOK_RECTS.coverB, { ribbon: true });
      BB.build(bookGroup, M, { prefix: 'hero-books' });
      addContactShadow(-5.55, 0.026, 2.38, 3.7, 3.0, 0.3);
    }
    animated.bookGroup = bookGroup;
    animated.bookBase = bookGroup.position.clone();

    // ---- open ship's logbook -------------------------------------------------
    {
      const logGroup = new THREE.Group();
      logGroup.name = 'open-logbook';
      logGroup.position.set(-3.17, 0.024, 2.87);
      logGroup.rotation.y = 0.22;
      root.add(logGroup);
      const LB = new Batch();
      // leather cover boards under the pages
      addBox(LB, 'leather', 2.3, 0.07, 1.42, 0, 0.035, 0, 0x4a2318);
      addBox(LB, 'leather', 2.22, 0.035, 1.36, 0, 0.075, 0, shade(0x4a2318, 1.18));
      // page block edges
      addBox(LB, 'pages', 2.18, 0.075, 1.3, 0, 0.115, 0, null);
      LB.build(logGroup, M, { prefix: 'logbook' });
      // curved open spread
      const spreadG = new THREE.PlaneGeometry(2.14, 1.27, 20, 2);
      spreadG.rotateX(-Math.PI / 2);
      const sp = spreadG.attributes.position;
      for (let i = 0; i < sp.count; i++) {
        const lx = sp.getX(i);
        const arch = 0.05 * Math.pow(Math.max(0, Math.cos((lx / 1.07) * Math.PI / 2)), 0.6);
        sp.setY(i, 0.045 + arch);
      }
      spreadG.computeVertexNormals();
      const spread = new THREE.Mesh(spreadG, M.logbook);
      spread.position.y = 0.125;
      spread.name = 'logbook-spread';
      logGroup.add(spread);
      // ribbon bookmark hanging out of the pages
      const rb = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.012, 0.55), new THREE.MeshStandardMaterial({ color: 0x8c2a30, roughness: 0.85 }));
      rb.position.set(0.12, 0.17, 0.86);
      rb.rotation.x = 0.12;
      logGroup.add(rb);
      animated.logGroup = logGroup;
      animated.logBase = logGroup.position.clone();
      addContactShadow(-3.17, 0.024, 2.87, 3.05, 1.95, 0.22);
    }

    // ---- inkwell + quill (left of the logbook) ------------------------------
    {
      const ix = -4.75, iz = 3.5, iy = 0.024;
      // dark glass ink bottle
      addLathe(B, 'matte', [[0, 0], [0.16, 0], [0.18, 0.04], [0.17, 0.16], [0.11, 0.24], [0.095, 0.3], [0.11, 0.33]], ix, iy, iz, 0x162029, 0, 0, 0, 16);
      addTorus(B, 'brass', 0.105, 0.028, ix, iy + 0.33, iz, PAL.brass, Math.PI / 2, 0, 0, TAU, 6, 16);
      // cork stopper lying beside
      addCyl(B, 'wood', 0.055, 0.065, 0.14, ix + 0.27, iy + 0.065, iz - 0.12, 0x9a6b3c, Math.PI / 2, 0.5, 0);
      // quill: curved shaft from the inkwell arcing up and toward the logbook
      const shaft = new THREE.CatmullRomCurve3([
        new THREE.Vector3(ix, iy + 0.26, iz),
        new THREE.Vector3(ix + 0.18, iy + 0.72, iz - 0.05),
        new THREE.Vector3(ix + 0.55, iy + 1.2, iz - 0.16),
        new THREE.Vector3(ix + 0.98, iy + 1.5, iz - 0.28),
      ]);
      addTube(B, 'paper', shaft, 0.016, 0, 0, 0, 0xe4d5b2, 20, 6);
      // feather vane: leaf-shaped planes along the upper shaft
      const vaneShape = new THREE.Shape();
      vaneShape.moveTo(0, 0);
      vaneShape.bezierCurveTo(0.12, 0.1, 0.18, 0.42, 0.06, 0.78);
      vaneShape.bezierCurveTo(0.03, 0.88, 0.01, 0.92, 0, 0.94);
      vaneShape.bezierCurveTo(-0.02, 0.9, -0.05, 0.84, -0.09, 0.72);
      vaneShape.bezierCurveTo(-0.17, 0.42, -0.12, 0.1, 0, 0);
      const vaneG = new THREE.ShapeGeometry(vaneShape, 10);
      // split vane look: two overlapping leaves, one slightly lighter
      const vaneMat = 'fabric';
      for (const [off, rot, sc, col] of [[0, 0, 1.0, 0xe9dfc8], [0.02, 0.14, 0.88, 0xcfc3a6]]) {
        const g = vaneG.clone();
        g.scale(1.0, 0.95, 1);
        g.rotateZ(0);
        const m = makeMat(ix + 0.52 + off, iy + 1.14 + off * 0.3, iz - 0.16, -0.5 + rot, -0.62, -0.62, sc, sc, sc);
        B.add(vaneMat, g, col, m);
      }
      // small ink drop / pen rest: brass tray
      addCyl(B, 'brass', 0.2, 0.23, 0.035, ix - 0.02, iy + 0.018, iz, PAL.brassDk, 0, 0, 0, 18);
      addContactShadow(ix, 0.026, iz, 0.9, 0.9);
    }

    // ---- brass compass (near the books, right-front of the stack) ----------
    {
      const cx = -1.25, cy = 0.024, cz = 2.72;
      const cg = new THREE.Group();
      cg.name = 'brass-compass';
      cg.position.set(cx, cy, cz);
      cg.rotation.y = 3.6;
      root.add(cg);
      const CBk = new Batch();
      // case (lathe) + rim + loop
      CBk.add('brass', new THREE.LatheGeometry([[0, 0], [0.34, 0], [0.36, 0.03], [0.35, 0.09], [0.31, 0.105], [0.285, 0.1]].map((p) => new THREE.Vector2(p[0], p[1])), 28), PAL.brass, null);
      CBk.add('brass', new THREE.TorusGeometry(0.305, 0.028, 8, 30), PAL.brassDk, makeMat(0, 0.105, 0, Math.PI / 2, 0, 0));
      CBk.add('brass', new THREE.TorusGeometry(0.09, 0.025, 6, 14), PAL.brass, makeMat(0.4, 0.06, 0, Math.PI / 2, 0, Math.PI / 2));
      // open hinged lid standing up behind the dial
      CBk.add('brass', new THREE.CylinderGeometry(0.345, 0.345, 0.04, 28), PAL.brass, makeMat(-0.47, 0.45, 0, 0, 0, 1.92));
      CBk.add('brass', new THREE.TorusGeometry(0.315, 0.022, 6, 28), PAL.brassDk, makeMat(-0.47, 0.45, 0.012, 0, 0, 1.92));
      CBk.add('brass', new THREE.CylinderGeometry(0.29, 0.29, 0.02, 24), 0x8a6526, makeMat(-0.47, 0.45, -0.012, 0, 0, 1.92));
      CBk.build(cg, M, { prefix: 'compass' });
      // dial
      const dial = new THREE.Mesh(new THREE.CircleGeometry(0.295, 32), M.compass);
      dial.rotation.x = -Math.PI / 2;
      dial.position.y = 0.106;
      cg.add(dial);
      // small glass dome (subtle highlight)
      const glass = new THREE.Mesh(new THREE.SphereGeometry(0.29, 20, 10, 0, TAU, 0, Math.PI / 2), new THREE.MeshPhysicalMaterial({ color: 0xd8ecec, transparent: true, opacity: 0.16, roughness: 0.03, clearcoat: 1, depthWrite: false }));
      glass.scale.y = 0.35;
      glass.position.y = 0.108;
      cg.add(glass);
      addContactShadow(cx, 0.026, cz, 1.15, 1.15, 0.5);
    }

    // ---- brass telescope on carved saddle stand -----------------------------
    {
      const axA = new THREE.Vector3(4.0, 0.64, 1.9);
      const axB = new THREE.Vector3(6.02, 1.04, 1.3);
      const axX = axB.clone().sub(axA).normalize();
      const L = axB.distanceTo(axA);
      const axY = new THREE.Vector3(0, 1, 0).sub(axX.clone().multiplyScalar(axX.y)).normalize();
      const axZ = new THREE.Vector3().crossVectors(axX, axY).normalize();
      const TM = new THREE.Matrix4().makeBasis(axX, axY, axZ).setPosition(axA);
      const scopeGroup = new THREE.Group();
      scopeGroup.name = 'brass-telescope';
      root.add(scopeGroup);
      const TB = new Batch();
      const tadd = (mat, geo, color, lx, ly = 0, lz = 0, rx = 0, ry = 0, rz = 0) => {
        const m = makeMat(lx, ly, lz, rx, ry, rz);
        m.premultiply(TM);
        TB.add(mat, geo, color, m);
      };
      const alongX = (geo) => { geo.rotateZ(-Math.PI / 2); return geo; }; // cylinder axis Y -> X
      // sunshade + objective
      tadd('brass', alongX(new THREE.CylinderGeometry(0.305, 0.295, 0.24, 28, 1, false)), PAL.brass, 0.02);
      tadd('brass', new THREE.TorusGeometry(0.3, 0.028, 8, 28), PAL.brassDk, -0.1, 0, 0, 0, Math.PI / 2, 0);
      tadd('brass', new THREE.TorusGeometry(0.31, 0.022, 8, 28), PAL.brassDk, 0.12, 0, 0, 0, Math.PI / 2, 0);
      // convex objective lens (flattened sphere bulging out toward -X)
      const lensGeo = new THREE.SphereGeometry(0.252, 24, 14);
      lensGeo.scale(0.34, 1, 1);
      tadd('lens', lensGeo, 0x4a7f96, -0.07, 0, 0, 0, 0, 0);
      // main barrel
      tadd('brass', alongX(new THREE.CylinderGeometry(0.25, 0.262, 0.9, 28, 1, false)), PAL.brass, 0.6);
      tadd('brass', new THREE.TorusGeometry(0.257, 0.02, 8, 28), PAL.brassDk, 0.2, 0, 0, 0, Math.PI / 2, 0);
      tadd('brass', new THREE.TorusGeometry(0.255, 0.022, 8, 28), PAL.brass, 1.04, 0, 0, 0, Math.PI / 2, 0);
      // leather grip on main barrel
      tadd('leather', alongX(new THREE.CylinderGeometry(0.266, 0.266, 0.3, 28, 1, true)), 0x4b2819, 0.62);
      tadd('brass', new THREE.TorusGeometry(0.268, 0.016, 6, 28), PAL.brassDk, 0.47, 0, 0, 0, Math.PI / 2, 0);
      tadd('brass', new THREE.TorusGeometry(0.268, 0.016, 6, 28), PAL.brassDk, 0.77, 0, 0, 0, Math.PI / 2, 0);
      // draw tube 2
      tadd('brass', alongX(new THREE.CylinderGeometry(0.19, 0.2, 0.62, 24, 1, false)), 0xb98a3c, 1.34);
      tadd('brass', new THREE.TorusGeometry(0.205, 0.022, 8, 24), PAL.brassDk, 1.06, 0, 0, 0, Math.PI / 2, 0);
      tadd('brass', new THREE.TorusGeometry(0.196, 0.02, 8, 24), PAL.brassDk, 1.63, 0, 0, 0, Math.PI / 2, 0);
      // draw tube 3 (with brass rings + leather wrap)
      tadd('brass', alongX(new THREE.CylinderGeometry(0.148, 0.158, 0.5, 22, 1, false)), PAL.brass, 1.86);
      tadd('leather', alongX(new THREE.CylinderGeometry(0.164, 0.164, 0.26, 22, 1, true)), 0x3f2216, 1.9);
      tadd('brass', new THREE.TorusGeometry(0.162, 0.016, 6, 22), PAL.brassDk, 1.77, 0, 0, 0, Math.PI / 2, 0);
      tadd('brass', new THREE.TorusGeometry(0.152, 0.016, 6, 22), PAL.brassDk, 2.03, 0, 0, 0, Math.PI / 2, 0);
      // eyepiece cup
      tadd('matte', alongX(new THREE.CylinderGeometry(0.175, 0.14, 0.18, 20, 1, false)), 0x231a14, 2.19);
      tadd('brass', new THREE.TorusGeometry(0.172, 0.022, 8, 22), PAL.brass, 2.27, 0, 0, 0, Math.PI / 2, 0);
      tadd('lens', alongX(new THREE.CylinderGeometry(0.13, 0.13, 0.03, 20)), 0x3a6a80, 2.285);
      // finder scope on top
      tadd('brass', alongX(new THREE.CylinderGeometry(0.055, 0.062, 0.62, 14, 1, false)), PAL.brass, 0.66, 0.4, 0);
      tadd('brass', alongX(new THREE.CylinderGeometry(0.074, 0.074, 0.1, 14)), PAL.brassDk, 0.36, 0.4, 0);
      tadd('matte', alongX(new THREE.CylinderGeometry(0.05, 0.04, 0.08, 12)), 0x241a14, 0.99, 0.4, 0);
      for (const bx of [0.46, 0.86]) tadd('brass', new THREE.BoxGeometry(0.06, 0.12, 0.09), PAL.brassDk, bx, 0.315, 0);
      // focus knob
      tadd('brass', new THREE.CylinderGeometry(0.07, 0.07, 0.07, 14), PAL.brassDk, 2.02, -0.05, 0.18, Math.PI / 2, 0, 0);
      tadd('brass', new THREE.CylinderGeometry(0.03, 0.03, 0.12, 10), PAL.brass, 2.02, -0.05, 0.13, Math.PI / 2, 0, 0);
      // objective cap ring detail (inner dark rim)
      tadd('matte', new THREE.TorusGeometry(0.262, 0.02, 6, 28), 0x1c1410, -0.085, 0, 0, 0, Math.PI / 2, 0);
      TB.build(scopeGroup, M, { prefix: 'telescope' });
      // fix non-uniform lens bulge: (handled by scaling the lens geometry separately is skipped; sphere r .255 reads fine)
      animated.scopeGroup = scopeGroup;
      animated.scopeBase = scopeGroup.position.clone();

      // ---- wooden saddle stand on the tabletop (static, world coords) ----
      const rAt = (t) => {
        if (t < 0.14) return 0.305;
        if (t < 1.04) return 0.262;
        if (t < 1.64) return 0.2;
        if (t < 2.1) return 0.16;
        return 0.175;
      };
      const plankYaw = Math.atan2(-axX.z, axX.x); // local X -> horizontal axis dir
      // base plank + lower step
      addBox(B, 'wood', 1.72, 0.035, 0.7, 5.0, 0.02, 1.6, shade(PAL.walnutDk, 0.9), 0, plankYaw, 0);
      addBox(B, 'wood', 1.62, 0.1, 0.6, 5.0, 0.085, 1.6, PAL.walnut, 0, plankYaw, 0);
      addBox(B, 'brass', 1.5, 0.012, 0.035, 5.0, 0.138, 1.6, PAL.brass, 0, plankYaw, 0);
      // shift brass inlay strips to the plank edges
      const baseY = 0.135;
      for (const [t, halfW, hornUp] of [[0.58, 0.42, 0.14], [1.55, 0.4, 0.12]]) {
        const cx = axA.x + axX.x * t, cy = axA.y + axX.y * t, cz = axA.z + axX.z * t;
        // NOTE: cross-section centre: barrel axis passes through (cx, cy, cz) at this x.
        const rc = rAt(t) + 0.018;
        const prof = [];
        prof.push([0, baseY]);
        prof.push([halfW, baseY]);
        prof.push([halfW + 0.015, baseY + 0.1]);
        prof.push([halfW - 0.005, cy - 0.02]);
        prof.push([halfW - 0.13, cy + hornUp]);
        prof.push([rc * 0.93 + 0.075, cy - rc * 0.33 + 0.06]);
        const aEnd = (68 * Math.PI) / 180;
        for (let i = 10; i >= 0; i--) {
          const a = (i / 10) * aEnd;
          prof.push([rc * Math.sin(a), cy - rc * Math.cos(a)]);
        }
        const pLen = prof.length;
        for (let i = 0; i < pLen; i++) prof.push([-prof[i][0], prof[i][1]]);
        const shape = new THREE.Shape();
        prof.forEach(([z, y], i) => { if (i === 0) shape.moveTo(-z, y); else shape.lineTo(-z, y); });
        shape.closePath();
        const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.32, bevelEnabled: true, bevelThickness: 0.022, bevelSize: 0.018, bevelSegments: 2, steps: 1, curveSegments: 4 });
        geo.rotateY(Math.PI / 2);
        geo.translate(cx - 0.16, 0, cz);
        B.add('wood', geo, PAL.mahogany, null);
        // brass roundels on the outer faces
        for (const sz of [-1, 1]) {
          const rm = makeMat(cx, cy - 0.22, cz + sz * (halfW + 0.02), Math.PI / 2, 0, 0);
          B.add('brass', new THREE.CylinderGeometry(0.085, 0.095, 0.03, 16), PAL.brass, rm);
          B.add('brass', new THREE.SphereGeometry(0.035, 10, 8), PAL.brassDk, makeMat(cx, cy - 0.22, cz + sz * (halfW + 0.045)));
        }
      }
      addContactShadow(5.0, 0.027, 1.6, 2.7, 1.7, plankYaw);
    }

    // ---- back-of-table props (seen when orbiting behind) --------------------
    {
      // rolled nautical charts + two stacked books
      const rolls = [[-5.35, 0.15, -2.55, 2.1, 0.14, 0.55, 0.04], [-5.05, 0.14, -2.78, 1.85, 0.12, 0.5, 0.08], [-5.5, 0.36, -2.68, 1.95, 0.115, 0.58, 0.02]];
      for (const [x, y, z, len, r, yaw, tilt] of rolls) {
        addCyl(B, 'paper', r, r, len, x, y, z, 0xe0cda4, Math.PI / 2, yaw, tilt, 18);
        addCyl(B, 'paper', r * 0.7, r * 0.7, 0.02, x, y, z, 0x8f744a, Math.PI / 2, yaw, tilt, 12);
        addTorus(B, 'fabric', r + 0.018, 0.025, x, y, z, 0x7a2a2a, 0, yaw, Math.PI / 2 + tilt, TAU, 6, 18);
      }
      // stacked books (simple blocks)
      const bx = 4.85, bz = -2.65;
      addBox(B, 'leather', 1.7, 0.26, 1.22, bx, 0.13, bz, 0x4d1616, 0, 0.25, 0);
      addBox(B, 'pages', 1.56, 0.18, 1.1, bx, 0.135, bz, null, 0, 0.25, 0);
      addBox(B, 'leather', 1.48, 0.2, 1.06, bx - 0.04, 0.37, bz + 0.05, 0x2e3f5a, 0, 0.05, 0);
      addBox(B, 'pages', 1.34, 0.14, 0.94, bx - 0.04, 0.375, bz + 0.05, null, 0, 0.05, 0);
      // brass hand bell
      addLathe(B, 'brass', [[0, 0], [0.24, 0], [0.25, 0.03], [0.16, 0.1], [0.13, 0.28], [0.1, 0.36], [0.03, 0.4], [0, 0.4]], 4.3, 0.02, -2.0, PAL.brass, 0, 0, 0, 18);
      addSphere(B, 'brass', 0.06, 4.3, 0.46, -2.0, PAL.brassDk);
      // magnifying glass
      addTorus(B, 'brass', 0.2, 0.032, 5.6, 0.04, -1.72, PAL.brass, Math.PI / 2, 0, 0, TAU, 8, 24);
      addCyl(B, 'wood', 0.05, 0.06, 0.55, 5.93, 0.055, -1.85, PAL.walnut, 0, 0, Math.PI / 2);
      addContactShadow(-5.3, 0.03, -2.65, 2.6, 1.7, 0.2);
      addContactShadow(4.9, 0.03, -2.5, 2.8, 2.0, 0.1);
    }

    // ---- contact shadows: stand, table pedestal & floor furniture -----------
    addContactShadow(-1.15, 0.03, 0.05, 10.6, 4.8, 0);
    addContactShadow(0, FLOOR + 0.052, 0, 21, 21, 0);              // table & warm occlusion on the rug
    addContactShadow(11.4, FLOOR + 0.06, -11.9, 6.4, 5.8, 0);      // armchair
    addContactShadow(12.55, FLOOR + 0.06, -9.75, 2.6, 2.6, 0);     // side table
    addContactShadow(-13.8, FLOOR + 0.06, 12.4, 5.0, 5.0, 0);      // globe
    addContactShadow(14.1, FLOOR + 0.06, 9.9, 3.2, 8.0, 0);        // east sideboard
    addContactShadow(-14.4, FLOOR + 0.06, -1.6, 4.8, 7.6, 0);      // fireplace hearth
    addContactShadow(13.0, FLOOR + 0.06, 12.8, 2.6, 2.6, 0);       // floor lantern
    SB.build(root, { shadow: M.shadow }, { prefix: 'room-shadows', renderOrder: 1 });
  }

  // =========================================================================
  // 9. Atmosphere: dust motes in the window light + soft light shafts
  // =========================================================================
  {
    // ---- dust motes ----
    const N = 230;
    const rndM = rng(4242);
    const base = new Float32Array(N * 3);
    const phases = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      if (i < N * 0.55) {
        base[i * 3] = -10.5 + rndM() * 9.0;
        base[i * 3 + 1] = 0.4 + rndM() * 8.8;
        base[i * 3 + 2] = -14.5 + rndM() * 10.5;
      } else {
        base[i * 3] = -6.5 + rndM() * 12.0;
        base[i * 3 + 1] = 0.5 + rndM() * 5.5;
        base[i * 3 + 2] = -4.0 + rndM() * 9.5;
      }
      phases[i * 3] = rndM() * TAU; phases[i * 3 + 1] = rndM() * TAU; phases[i * 3 + 2] = rndM() * TAU;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(base.slice(), 3));
    const dustMat = new THREE.PointsMaterial({
      map: T.mote, size: 0.11, sizeAttenuation: true, transparent: true, opacity: 0.5, depthWrite: false,
      blending: THREE.AdditiveBlending, color: 0xffd9a8, toneMapped: false,
    });
    const dust = new THREE.Points(dustGeo, dustMat);
    dust.name = 'room-dust-motes';
    dust.frustumCulled = false;
    root.add(dust);
    animated.dust = dust;
    animated.dustBase = base;
    animated.dustPhases = phases;

    // ---- window light shafts (merged additive quads) ----
    const makeBeamGeo = (p0, p1, p2, p3) => {
      // p0,p1 = near-window edge (top, bottom); p2,p3 = far end edge (top, bottom)
      const g = new THREE.BufferGeometry();
      const pos = new Float32Array([
        p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2],
      ]);
      // two triangles: near-top, far-top, near-bottom / near-bottom, far-top, far-bottom
      const idx = [0, 2, 1, 1, 2, 3];
      const uv = new Float32Array([0, 1, 0, 0, 1, 1, 1, 0]);
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    };
    const beams = [
      makeBeamGeo([-8.7, 8.4, -15.3], [-8.7, 5.7, -15.3], [-1.2, 5.4, -3.0], [-2.4, 1.5, -3.0]),
      makeBeamGeo([-6.6, 8.9, -15.3], [-6.6, 5.9, -15.3], [0.7, 5.8, -2.0], [-0.5, 1.9, -2.0]),
      makeBeamGeo([-4.4, 8.3, -15.3], [-4.4, 5.2, -15.3], [2.7, 5.2, -3.4], [1.5, 1.5, -3.4]),
    ];
    const beamMerged = mergeGeometries(beams.map((g) => { g.deleteAttribute('normal'); return g; }), false);
    const beamMesh = new THREE.Mesh(beamMerged, M.beam);
    beamMesh.name = 'room-light-shafts';
    beamMesh.renderOrder = 3;
    beamMesh.frustumCulled = false;
    root.add(beamMesh);
    animated.beamMat = M.beam;
  }

  // ---- finish static batch ------------------------------------------------
  B.build(root, M, { prefix: 'room' });

  // =========================================================================
  // update() and return
  // =========================================================================
  let elapsed = 0;
  let flashS = 0;
  let stormS = 0;
  const update = (info = {}) => {
    const dt = clamp(info.dt ?? 0.016, 0, 0.1);
    elapsed += dt;
    const t = elapsed;
    const storm = clamp(info.storm ?? 0, 0, 1);
    const flash = clamp(info.flash ?? 0, 0, 1);
    stormS += (storm - stormS) * Math.min(1, dt * 3);
    flashS += (flash - flashS) * Math.min(1, dt * (flash > flashS ? 26 : 9));
    // --- lightning lifts the whole room briefly ---
    lights.flash.intensity = flashS * 900;
    lights.hemi.intensity = 0.66 + flashS * 1.0;
    lights.ambient.intensity = 0.10 + flashS * 0.45;
    if (animated.skyMat) animated.skyMat.color.setScalar(1 + flashS * 1.2);
    if (animated.sheerMat) animated.sheerMat.opacity = 0.55 + flashS * 0.24;
    if (animated.beamMat) animated.beamMat.opacity = 0.26 + flashS * 0.25;

    // --- firelight flicker ---
    const flick = 0.88 + 0.09 * Math.sin(t * 9.1) + 0.07 * Math.sin(t * 17.3 + 1.2) + 0.05 * Math.sin(t * 5.3 + 0.5);
    lights.fire.intensity = 78 * flick;
    if (animated.flames) {
      animated.flames.forEach((fm, i) => {
        const s = 1 + 0.07 * Math.sin(t * (11 + i * 2.3) + i * 1.7);
        fm.scale.set(0.95 + 0.05 * Math.sin(t * 7 + i), s, 1);
        fm.rotation.z = 0.04 * Math.sin(t * 6.3 + i * 2.0);
      });
    }

    // --- chandelier gentle sway + halo breathing ---
    if (animated.chandelier) {
      const piv = animated.chandelier;
      piv.rotation.z = Math.sin(t * 0.62) * 0.012 + stormS * Math.sin(t * 2.4) * 0.006;
      piv.rotation.x = Math.cos(t * 0.48) * 0.009 + stormS * Math.cos(t * 2.0) * 0.005;
      if (animated.chandelierHalo) animated.chandelierHalo.scale.setScalar(8.2 + Math.sin(t * 3.1) * 0.12 + stormS * 0.12 * Math.sin(t * 19));
      lights.chandelier.intensity = 540 * (0.97 + 0.03 * Math.sin(t * 2.2) + stormS * 0.035 * Math.sin(t * 23));
    }

    // --- storm: books, logbook and telescope tremble subtly ---
    if (animated.bookGroup) {
      const b = animated.bookBase;
      animated.bookGroup.position.set(
        b.x + stormS * 0.006 * Math.sin(t * 43.0),
        b.y + stormS * 0.003 * Math.abs(Math.sin(t * 31.0)),
        b.z + stormS * 0.005 * Math.sin(t * 37.0 + 1.1));
    }
    if (animated.logGroup) {
      const b = animated.logBase;
      animated.logGroup.position.set(b.x + stormS * 0.004 * Math.sin(t * 39.0 + 0.7), b.y, b.z + stormS * 0.004 * Math.cos(t * 33.0));
    }
    if (animated.scopeGroup) {
      const b = animated.scopeBase;
      animated.scopeGroup.position.set(b.x + stormS * 0.004 * Math.sin(t * 35.0), b.y + stormS * 0.002 * Math.sin(t * 41.0), b.z + stormS * 0.004 * Math.cos(t * 29.0));
    }

    // --- dust motes drift ---
    if (animated.dust) {
      const pos = animated.dust.geometry.attributes.position;
      const base = animated.dustBase, ph = animated.dustPhases;
      for (let i = 0; i < pos.count; i++) {
        const sp = 0.55 + (i % 7) * 0.06;
        pos.setXYZ(i,
          base[i * 3] + Math.sin(t * 0.17 * sp + ph[i * 3]) * 0.32,
          base[i * 3 + 1] + Math.sin(t * 0.13 * sp + ph[i * 3 + 1]) * 0.35 + Math.sin(t * 0.031 + i) * 0.18,
          base[i * 3 + 2] + Math.cos(t * 0.15 * sp + ph[i * 3 + 2]) * 0.28);
      }
      pos.needsUpdate = true;
      animated.dust.material.opacity = 0.46 + 0.06 * Math.sin(t * 0.4) + flashS * 0.2;
    }
  };

  if (typeof window !== 'undefined' && typeof performance !== 'undefined') window.__ROOM_INIT_MS__ = performance.now() - __t0;
  return {
    group: root,
    update,
    lights,
    dispose() {
      root.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) { if (m.map && Object.values(T).includes(m.map)) continue; m.dispose(); }
        }
      });
    },
  };
}
