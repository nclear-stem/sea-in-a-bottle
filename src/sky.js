// Inside-the-bottle sky lining, day/night palette, sun & moon, voxel cumulus clouds.
import * as THREE from 'three';
import { CONFIG, innerRadius } from './config.js';
import {
  VoxelBatch, createCloudMaterial, makeGlowSprite, clamp, lerp, smoothstep,
} from './voxel.js';

const D2R = Math.PI / 180;
const TWO_PI = Math.PI * 2;

// ---------------------------------------------------------------------------
// Day / night palette keyframes (sRGB hex -> linear THREE.Color)
// ---------------------------------------------------------------------------
const RAW_KEYS = [
  {
    t: 0.00, name: 'midnight',
    skyTop: '#050a20', skyMid: '#0b1838', skyBot: '#16294f', horizon: '#263f6c', sunGlow: '#1d3158',
    ambTop: '#3d4c82', ambBot: '#0b1022', keyColor: '#a9beff', keyI: 0.62,
    stars: 1.0, night: 1.0,
    cloudTop: '#253152', cloudBottom: '#0a1226',
    waterDeep: '#052a52', waterMid: '#0d5a7e', waterShallow: '#2a98ad', foam: '#cfe8f8',
    cloudRate: 1.0,
  },
  {
    t: 0.20, name: 'predawn',
    skyTop: '#0e1946', skyMid: '#3a2c66', skyBot: '#82486c', horizon: '#bc5d6a', sunGlow: '#b65a66',
    ambTop: '#484e84', ambBot: '#1b1732', keyColor: '#ff9d86', keyI: 0.40,
    stars: 0.62, night: 0.80,
    cloudTop: '#67568a', cloudBottom: '#262448',
    waterDeep: '#08294c', waterMid: '#0f4c6c', waterShallow: '#338b98', foam: '#ecd7e0',
    cloudRate: 1.2,
  },
  {
    t: 0.27, name: 'dawn',
    skyTop: '#315eae', skyMid: '#cc7c94', skyBot: '#ffc48a', horizon: '#ffd79e', sunGlow: '#ffb070',
    ambTop: '#a29bc8', ambBot: '#4c364c', keyColor: '#ffb07a', keyI: 0.98,
    stars: 0.10, night: 0.24,
    cloudTop: '#fff0e2', cloudBottom: '#d58b92',
    waterDeep: '#0d3e64', waterMid: '#1d7591', waterShallow: '#63bdb8', foam: '#fff0e0',
    cloudRate: 1.5,
  },
  {
    t: 0.36, name: 'morning',
    skyTop: '#3f8ee0', skyMid: '#88c5f0', skyBot: '#ffd9ad', horizon: '#ffe6c0', sunGlow: '#ffe0ac',
    ambTop: '#b9d4f2', ambBot: '#65718d', keyColor: '#fff0d2', keyI: 1.12,
    stars: 0.0, night: 0.04,
    cloudTop: '#ffffff', cloudBottom: '#cdd9ed',
    waterDeep: '#0a4670', waterMid: '#1886a6', waterShallow: '#5cd2cb', foam: '#f8fdff',
    cloudRate: 2.0,
  },
  {
    t: 0.50, name: 'noon',
    skyTop: '#2a84e6', skyMid: '#5cb6f4', skyBot: '#a5e1f5', horizon: '#d4f0f8', sunGlow: '#fff3d6',
    ambTop: '#cfe2ff', ambBot: '#6286a8', keyColor: '#fff7e6', keyI: 1.22,
    stars: 0.0, night: 0.0,
    cloudTop: '#ffffff', cloudBottom: '#d2e3f6',
    waterDeep: '#064a78', waterMid: '#1390b4', waterShallow: '#66e2d8', foam: '#ffffff',
    cloudRate: 2.0,
  },
  {
    t: 0.63, name: 'golden',
    skyTop: '#3f86d8', skyMid: '#94c4ee', skyBot: '#ffdca6', horizon: '#ffe8bd', sunGlow: '#ffd28a',
    ambTop: '#d8d6e2', ambBot: '#7e6a78', keyColor: '#ffe0b0', keyI: 1.10,
    stars: 0.0, night: 0.05,
    cloudTop: '#fffaf0', cloudBottom: '#e9c2b3',
    waterDeep: '#093f69', waterMid: '#187e9b', waterShallow: '#5cc6c3', foam: '#fff7ea',
    cloudRate: 1.4,
  },
  {
    t: 0.735, name: 'sunset',
    skyTop: '#2c448f', skyMid: '#b56586', skyBot: '#ffa568', horizon: '#ffc584', sunGlow: '#ff9655',
    ambTop: '#8d76a2', ambBot: '#472f4a', keyColor: '#ff9c60', keyI: 0.95,
    stars: 0.16, night: 0.36,
    cloudTop: '#ffd4b2', cloudBottom: '#8d5a86',
    waterDeep: '#0b345e', waterMid: '#1a688a', waterShallow: '#54b0b4', foam: '#fff0dc',
    cloudRate: 1.2,
  },
  {
    t: 0.785, name: 'twilight',
    skyTop: '#1b2d75', skyMid: '#7e4c82', skyBot: '#e27868', horizon: '#f59a72', sunGlow: '#e57c62',
    ambTop: '#665b8c', ambBot: '#2f2342', keyColor: '#ffa276', keyI: 0.58,
    stars: 0.48, night: 0.64,
    cloudTop: '#c18d9f', cloudBottom: '#4f3b68',
    waterDeep: '#09294e', waterMid: '#125273', waterShallow: '#3f8a9c', foam: '#f8e2d8',
    cloudRate: 1.0,
  },
  {
    t: 0.845, name: 'bluehour',
    skyTop: '#0b1640', skyMid: '#2a2862', skyBot: '#573f70', horizon: '#82577a', sunGlow: '#7c4b72',
    ambTop: '#484b82', ambBot: '#1b1934', keyColor: '#b2b8ff', keyI: 0.58,
    stars: 0.86, night: 0.86,
    cloudTop: '#4e5885', cloudBottom: '#1d2345',
    waterDeep: '#062a4e', waterMid: '#0d4e70', waterShallow: '#2f8399', foam: '#d4def0',
    cloudRate: 1.0,
  },
  {
    t: 0.92, name: 'night',
    skyTop: '#060c26', skyMid: '#0e1c40', skyBot: '#1b2f5a', horizon: '#314a79', sunGlow: '#1d3158',
    ambTop: '#3f4e86', ambBot: '#0b1022', keyColor: '#a9beff', keyI: 0.64,
    stars: 0.98, night: 1.0,
    cloudTop: '#2a3658', cloudBottom: '#0c142a',
    waterDeep: '#052950', waterMid: '#0e587b', waterShallow: '#2a96ae', foam: '#cfe8f8',
    cloudRate: 1.0,
  },
  {
    t: 1.00, name: 'midnight',
    skyTop: '#050a20', skyMid: '#0b1838', skyBot: '#16294f', horizon: '#263f6c', sunGlow: '#1d3158',
    ambTop: '#3d4c82', ambBot: '#0b1022', keyColor: '#a9beff', keyI: 0.62,
    stars: 1.0, night: 1.0,
    cloudTop: '#253152', cloudBottom: '#0a1226',
    waterDeep: '#052a52', waterMid: '#0d5a7e', waterShallow: '#2a98ad', foam: '#cfe8f8',
    cloudRate: 1.0,
  },
];

const COLOR_FIELDS = ['skyTop', 'skyMid', 'skyBot', 'horizon', 'sunGlow', 'ambTop', 'ambBot', 'keyColor',
  'cloudTop', 'cloudBottom', 'waterDeep', 'waterMid', 'waterShallow', 'foam'];
const NUM_FIELDS = ['keyI', 'stars', 'night', 'cloudRate'];

const KEYS = RAW_KEYS.map((k) => {
  const o = { t: k.t, name: k.name };
  for (const f of COLOR_FIELDS) o[f] = new THREE.Color(k[f]);
  for (const f of NUM_FIELDS) o[f] = k[f];
  return o;
});

// Storm target palette
const STORM = {
  skyTop: new THREE.Color('#0a101d'), skyMid: new THREE.Color('#171f30'), skyBot: new THREE.Color('#29303f'),
  horizon: new THREE.Color('#3b3a42'), sunGlow: new THREE.Color('#34333d'),
  ambTop: new THREE.Color('#59698a'), ambBot: new THREE.Color('#111622'),
  keyColor: new THREE.Color('#c2cde6'),
  cloudTop: new THREE.Color('#4d586d'), cloudBottom: new THREE.Color('#111725'),
  waterDeep: new THREE.Color('#082533'), waterMid: new THREE.Color('#154d63'), waterShallow: new THREE.Color('#4d8d99'),
  foam: new THREE.Color('#f2f7fb'),
};
const STORM_AMB_TOP = [0.42, 0.48, 0.62], STORM_AMB_BOT = [0.09, 0.105, 0.13];

export function createLook() {
  const look = { t: 0, name: 'sunset', keyI: 1, stars: 0, night: 0.4, cloudRate: 1, storm: 0, lightning: 0 };
  for (const f of COLOR_FIELDS) look[f] = new THREE.Color();
  return look;
}

export function computeSkyLook(tod, storm, look) {
  t = ((tod % 1) + 1) % 1;
  let i = 0;
  for (let k = 0; k < KEYS.length - 1; k++) {
    if (t >= KEYS[k].t && t <= KEYS[k + 1].t) { i = k; break; }
  }
  const a = KEYS[i], b = KEYS[i + 1];
  const f = smoothstep(0, 1, (t - a.t) / Math.max(1e-6, b.t - a.t));
  for (const field of COLOR_FIELDS) look[field].copy(a[field]).lerp(b[field], f);
  for (const field of NUM_FIELDS) look[field] = lerp(a[field], b[field], f);
  look.name = t < 0.5 + 0.13 && t > 0.38 ? 'noon' : (t >= 0.62 && t < 0.82 ? 'dusk' : (t >= 0.20 && t < 0.40 ? 'dawn' : (t >= 0.82 || t < 0.20 ? 'night' : 'day')));
  look.storm = storm;

  if (storm > 0.001) {
    const s = storm;
    for (const field of COLOR_FIELDS) {
      if (STORM[field]) look[field].lerp(STORM[field], s * (field === 'cloudTop' || field === 'cloudBottom' ? 0.92 : 0.80));
    }
    // Keep water foam bright, dim sky glow.
    look.sunGlow.lerp(STORM.sunGlow, s * 0.9);
    look.keyColor.lerp(STORM.keyColor, s * 0.85);
    look.keyI = lerp(look.keyI, 0.52, s * 0.9);
    look.stars *= 1 - s * 0.82;
    look.night = Math.max(look.night, s * 0.86);
    look.cloudRate = lerp(look.cloudRate, 1.0, 0.5) + s * 3.2;
  }
  look.t = t;
  return look;
}

export function phaseInfo(tod) {
  const t = ((tod % 1) + 1) % 1;
  let label = '子夜', en = 'MIDNIGHT';
  if (t >= 0.20 && t < 0.40) { label = '黎明'; en = 'DAWN'; }
  else if (t >= 0.40 && t < 0.63) { label = '正午'; en = 'NOON'; }
  else if (t >= 0.63 && t < 0.84) { label = '黄昏'; en = 'DUSK'; }
  const totalMin = t * 24 * 60;
  const hh = Math.floor(totalMin / 60) % 24;
  const mm = Math.floor(totalMin % 60);
  const clock = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  return { label, en, clock };
}

// Sun / moon arc (local interior coords). Every point stays inside the glass cavity.
const SUN_ARC = { cx: -0.30, cy: -0.16, rx: 1.78, ry: 1.49, z: -0.12 };
const MOON_ARC = { cx: -0.30, cy: -0.16, rx: 1.62, ry: 1.42, z: 0.08 };

export function celestialPositions(tod) {
  const phiS = (tod - 0.25) * TWO_PI;
  const phiM = phiS + Math.PI;
  const sun = {
    x: SUN_ARC.cx - SUN_ARC.rx * Math.cos(phiS),
    y: SUN_ARC.cy + SUN_ARC.ry * Math.sin(phiS),
    z: SUN_ARC.z,
    elev: Math.sin(phiS),
    vis: smoothstep(-0.10, 0.08, Math.sin(phiS)),
  };
  const moon = {
    x: MOON_ARC.cx - MOON_ARC.rx * Math.cos(phiM),
    y: MOON_ARC.cy + MOON_ARC.ry * Math.sin(phiM),
    z: MOON_ARC.z,
    elev: Math.sin(phiM),
    vis: smoothstep(-0.10, 0.08, Math.sin(phiM)),
  };
  return { sun, moon };
}

// ---------------------------------------------------------------------------
// Sky lining shader (inner cavity wall painted as living sky + deep sea)
// ---------------------------------------------------------------------------
const SKY_VERT = /* glsl */`
  varying vec3 vLocal;
  void main() {
    vLocal = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const SKY_FRAG = /* glsl */`
  precision highp float;
  uniform vec3 uSkyTop, uSkyMid, uSkyBot, uHorizon, uSunGlow;
  uniform vec3 uSunLocal;
  uniform vec3 uUnderTop, uUnderBot;
  uniform float uStars, uTime, uFlash, uStorm, uNight, uWaterY, uSkyTopY;
  uniform float uStarAlpha;
  varying vec3 vLocal;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float hash11(float p) {
    p = fract(p * 0.1031);
    p *= p + 33.33;
    p *= p + p;
    return fract(p);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i), b = hash21(i + vec2(1, 0)), c = hash21(i + vec2(0, 1)), d = hash21(i + vec2(1, 1));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec3 p = vLocal;
    float h = clamp((p.y - uWaterY) / (uSkyTopY - uWaterY), 0.0, 1.0);
    float theta = atan(p.z, p.y);

    if (p.y < uWaterY) {
      // Deep-side inner wall: dark teal gradient with soft light shafts.
      float d = clamp((uWaterY - p.y) / (uWaterY + 1.46), 0.0, 1.0);
      vec3 col = mix(uUnderTop, uUnderBot, smoothstep(0.0, 1.0, d));
      float shaft = pow(max(0.0, sin(p.x * 2.2 + theta * 1.5 + 0.6)), 6.0);
      shaft *= (1.0 - d) * 0.35;
      col += uUnderTop * shaft * vec3(0.55, 0.9, 1.0);
      col *= mix(0.42, 1.0, 1.0 - uNight * 0.65);
      col += vec3(0.55, 0.68, 0.95) * uFlash * 0.18;
      gl_FragColor = vec4(col, 1.0);
      #include <colorspace_fragment>
      return;
    }

    // Base gradient: horizon -> mid -> zenith
    vec3 col = mix(uSkyBot, uSkyMid, smoothstep(0.0, 0.52, h));
    col = mix(col, uSkyTop, smoothstep(0.38, 1.0, h));

    // Broad horizon afterglow
    float band = exp(-h * 5.2);
    col += uHorizon * band * 0.42;

    // Sun / afterglow directional bloom inside the sky cylinder
    vec3 sunDirL = normalize(uSunLocal - vec3(0.2, 0.3, 0.0));
    vec3 pDir = normalize(vec3((p.x - 0.2) * 0.62, p.y - 0.28, p.z));
    float sd = max(dot(pDir, sunDirL), 0.0);
    float halo = pow(sd, 5.0) * 0.65 + pow(sd, 22.0) * 0.55;
    col += uSunGlow * halo * (1.0 - uStorm * 0.85) * (0.30 + 0.70 * exp(-h * 2.2));

    // Stylised voxel sky clouds painted far on the dome? (subtle noise bands for depth)
    float wisp = vnoise(vec2(p.x * 1.5 + uTime * 0.012, theta * 2.0 + 4.0));
    col += vec3(wisp * 0.035) * (0.4 + h);

    // Stars: crisp square "voxel pixels" across the vault, twinkling.
    if (uStars > 0.002) {
      float xMask = smoothstep(-3.12, -2.66, p.x) * (1.0 - smoothstep(2.28, 2.66, p.x));
      float sfade = smoothstep(0.07, 0.34, h) * uStars * (1.0 - uStorm * 0.88) * (1.0 - uFlash * 0.25) * xMask;
      for (int layer = 0; layer < 2; layer++) {
        float sx = layer == 0 ? 11.5 : 16.5;
        float st = layer == 0 ? 8.4 : 11.8;
        vec2 sp = vec2(p.x * sx + float(layer) * 3.1, theta * st + float(layer) * 7.7);
        vec2 cell = floor(sp);
        vec2 f = fract(sp) - 0.5;
        float rnd = hash21(cell + float(layer) * 13.0);
        float thr = layer == 0 ? 0.978 : 0.966;
        float on = step(thr, rnd);
        float tw = 0.6 + 0.4 * sin(uTime * (1.4 + rnd * 3.2) + rnd * 40.0);
        float sz = mix(0.085, 0.175, hash21(cell + 5.0)) * (layer == 0 ? 1.0 : 0.86);
        float box = step(abs(f.x), sz) * step(abs(f.y), sz * (0.7 + 0.5 * hash21(cell + 3.0)));
        vec3 starCol = mix(vec3(0.72, 0.83, 1.0), vec3(1.0, 0.86, 0.64), step(0.74, hash21(cell + 9.0)));
        float mag = layer == 0 ? 1.05 : 0.58;
        col += starCol * on * box * tw * mag * sfade;
      }
    }
    // Faint milky way ribbon for the deeper night hours
    float mw = vnoise(vec2(p.x * 1.9 + 3.0, theta * 1.5 + 1.0));
    mw = smoothstep(0.45, 0.85, mw) * smoothstep(0.2, 0.6, h) * uStars * (1.0 - uStorm * 0.9);
    col += vec3(0.12, 0.16, 0.3) * mw * 0.35;

    // Flash washes the sky
    col += vec3(0.52, 0.62, 0.86) * uFlash * (0.12 + 0.30 * (1.0 - h));

    // Subtle filmic dithering to avoid banding
    float dither = (hash21(gl_FragCoord.xy) - 0.5) / 255.0 * 1.5;
    gl_FragColor = vec4(max(col + dither, 0.0), 1.0);
    #include <colorspace_fragment>
  }
`;

function makeSkyGeometry() {
  // Closed lathe following the inner glass cavity (slightly inset).
  const pts = [];
  const x0 = CONFIG.baseX0 + 0.04;
  const x1 = CONFIG.neckX1 - 0.22;
  pts.push(new THREE.Vector2(0.001, x0 - 0.02));
  const N = 110;
  for (let i = 0; i <= N; i++) {
    const x = lerp(x0, x1, i / N);
    const r = Math.max(0.012, innerRadius(x) - 0.035);
    pts.push(new THREE.Vector2(r, x));
  }
  pts.push(new THREE.Vector2(0.001, x1 + 0.02));
  const geo = new THREE.LatheGeometry(pts, 72);
  geo.rotateZ(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Voxel sun / moon
// ---------------------------------------------------------------------------
function makeSphereVoxBatch(core, body, edge, crater) {
  const b = new VoxelBatch();
  const s = 0.078;
  const cells = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
    const corners = Math.abs(x) + Math.abs(y) + Math.abs(z);
    if (corners === 3) continue; // carve corners => rounded voxel sphere
    cells.push([x, y, z, corners]);
  }
  for (const [x, y, z, c] of cells) {
    let col = body;
    if (c === 0) col = core;
    if (c === 2) col = edge;
    // A few darker craters on the moon's front face
    if (crater && ((x === 0 && y === 0 && z === 1) || (x === 1 && y === 1 && z === 0) || (x === -1 && y === -1 && z === 0))) col = crater;
    b.add(x * s, y * s, z * s, s, s, s, col);
  }
  return b;
}

// ---------------------------------------------------------------------------
// Voxel clouds
// ---------------------------------------------------------------------------
function makeClouds() {
  const clouds = [];
  const defs = [
    { x: -2.50, y: 1.05, z: -0.24, w: 0.98, h: 0.86, sp: 0.050, kind: 0, seed: 11 },
    { x: -1.28, y: 1.12, z: 0.09, w: 0.82, h: 0.72, sp: 0.038, kind: 0, seed: 23 },
    { x: -0.02, y: 1.03, z: -0.30, w: 0.92, h: 0.82, sp: 0.044, kind: 0, seed: 37 },
    { x: 1.10, y: 1.13, z: 0.11, w: 0.78, h: 0.70, sp: 0.036, kind: 0, seed: 41 },
    { x: 2.02, y: 1.05, z: -0.12, w: 0.74, h: 0.68, sp: 0.048, kind: 0, seed: 53 },
    // storm-only dark banks (wider, rolling over the sky)
    { x: -1.95, y: 1.07, z: -0.10, w: 1.42, h: 0.84, sp: 0.055, kind: 1, seed: 101 },
    { x: -0.20, y: 1.08, z: 0.02, w: 1.32, h: 0.82, sp: 0.046, kind: 1, seed: 113 },
    { x: 1.30, y: 1.07, z: -0.10, w: 1.24, h: 0.82, sp: 0.050, kind: 1, seed: 127 },
  ];
  defs.forEach((d, ci) => {
    const r = (() => { let s = d.seed * 9301 + 49297; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
    const rnd = (a, b) => a + (b - a) * r();
    const items = [];
    const push = (ux, uy, uz, uw, uh, ud, tone) => {
      items.push({ x: ux * d.w, y: uy * d.h, z: uz * d.w, w: uw * d.w, h: uh * d.h, d: ud * d.w, tone });
    };
    // flat cumulus base: 4-5 rounded puffs with smaller shoulders
    push(-0.39, 0.015, 0.00, 0.23, 0.20, 0.44, 0.80);
    push(-0.13, -0.005, 0.025, 0.31, 0.25, 0.54, 0.85);
    push(0.14, 0.004, 0.02, 0.30, 0.25, 0.52, 0.86);
    push(0.39, 0.02, -0.01, 0.23, 0.19, 0.43, 0.82);
    // middle billows
    push(-0.25, 0.145, -0.03, 0.27, 0.26, 0.44, 0.93);
    push(rnd(-0.04, 0.04), 0.165, 0.02, 0.31, 0.29, 0.46, 1.0);
    push(0.23, 0.13, -0.02, 0.25, 0.24, 0.40, 0.92);
    // crown puffs
    push(rnd(-0.10, -0.01), 0.275, 0.01, 0.23, 0.23, 0.36, 1.0);
    push(rnd(0.07, 0.15), 0.255, -0.02, 0.20, 0.21, 0.33, 0.96);
    // small accent wisps
    if (r() > 0.35) push(-0.47, 0.075, 0.03, 0.16, 0.15, 0.32, 0.88);
    if (r() > 0.35) push(0.45, 0.08, -0.03, 0.15, 0.14, 0.30, 0.86);
    clouds.push({ ...d, items, ci, phase: r() * 6.28, yb: (r() - 0.5) * 0.022 });
  });
  return { clouds, NORMAL: 5, STORM: 3 };
}

// ---------------------------------------------------------------------------
// createSky
// ---------------------------------------------------------------------------
export function createSky(interiorRoot, opts = {}) {
  const group = new THREE.Group();
  group.name = 'sky';
  interiorRoot.add(group);

  // --- sky lining ---
  const underTop = new THREE.Color('#1b7f95'), underBot = new THREE.Color('#031424');
  const skyUniforms = {
    uSkyTop: { value: new THREE.Color('#2c448f') },
    uSkyMid: { value: new THREE.Color('#b56586') },
    uSkyBot: { value: new THREE.Color('#ffa568') },
    uHorizon: { value: new THREE.Color('#ffc584') },
    uSunGlow: { value: new THREE.Color('#ff9655') },
    uSunLocal: { value: new THREE.Vector3(1.5, 0, -0.38) },
    uUnderTop: { value: underTop },
    uUnderBot: { value: underBot },
    uStars: { value: 0.2 },
    uStarAlpha: { value: 0.2 },
    uTime: { value: 0 },
    uFlash: { value: 0 },
    uStorm: { value: 0 },
    uNight: { value: 0.4 },
    uWaterY: { value: CONFIG.waterY },
    uSkyTopY: { value: CONFIG.skyTopY },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: true,
    depthTest: true,
  });
  const skyMesh = new THREE.Mesh(makeSkyGeometry(), skyMat);
  skyMesh.name = 'sky-lining';
  skyMesh.renderOrder = 0;
  skyMesh.frustumCulled = false;
  group.add(skyMesh);

  // --- sun ---
  const sunMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  const sunBatch = makeSphereVoxBatch('#fff7d6', '#ffe08a', '#ffb45a');
  const sunMesh = sunBatch.build(sunMat, 'sun');
  const sunPivot = new THREE.Group();
  sunMesh.scale.setScalar(1.12);
  sunPivot.add(sunMesh);
  const sunHalo = makeGlowSprite(0xffb45c, 1.0, 0.45, 880);
  sunHalo.material.depthTest = false;
  sunPivot.add(sunHalo);
  group.add(sunPivot);

  // --- moon ---
  const moonMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  const moonBatch = makeSphereVoxBatch('#eaf2ff', '#cbd9f6', '#9db2e0', '#8ea3d2');
  const moonMesh = moonBatch.build(moonMat, 'moon');
  const moonPivot = new THREE.Group();
  moonMesh.scale.setScalar(0.86);
  moonPivot.add(moonMesh);
  const moonHalo = makeGlowSprite(0xa9c4ff, 0.7, 0.30, 880);
  moonHalo.material.depthTest = true;
  moonPivot.add(moonHalo);
  group.add(moonPivot);

  // --- clouds ---
  const cloudMat = createCloudMaterial();
  const { clouds, NORMAL, STORM } = makeClouds();
  const normalInstanceCount = clouds.filter((c) => c.kind === 0).reduce((n, c) => n + c.items.length, 0);
  const cloudGroup = new THREE.Group();
  cloudGroup.name = 'clouds';
  group.add(cloudGroup);

  // Flatten instances into one instanced mesh
  const flat = [];
  for (const c of clouds) {
    c.baseIndex = flat.length;
    const color = new THREE.Color();
    for (const it of c.items) {
      flat.push({ cloud: c, it });
    }
  }
  const cloudGeo = new THREE.BoxGeometry(1, 1, 1);
  const cloudMesh = new THREE.InstancedMesh(cloudGeo, cloudMat, flat.length);
  cloudMesh.frustumCulled = false;
  cloudMesh.renderOrder = 1;
  const glowAttr = new Float32Array(flat.length);
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  // instance colors: normal cloud puffs warm-white, storm banks smoke-grey
  cloudMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(flat.length * 3), 3);
  flat.forEach((f, i) => {
    const it = f.it;
    if (f.cloud.kind === 0) col.setRGB(0.96 + 0.06 * it.tone, 0.96 + 0.06 * it.tone, 0.98 + 0.02 * it.tone);
    else col.setRGB(0.62 * (0.85 + it.tone * 0.15), 0.66 * (0.85 + it.tone * 0.15), 0.76 * (0.85 + it.tone * 0.15));
    // convert from sRGB-ish authored values to linear
    col.convertSRGBToLinear();
    cloudMesh.instanceColor.setXYZ(i, col.r, col.g, col.b);
    dummy.position.set(f.cloud.x, f.cloud.y, f.cloud.z);
    dummy.scale.set(it.w, it.h, it.d);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    cloudMesh.setMatrixAt(i, dummy.matrix);
  });
  cloudGeo.setAttribute('aGlow', new THREE.InstancedBufferAttribute(glowAttr, 1));
  cloudMesh.instanceColor.needsUpdate = true;
  cloudMesh.instanceMatrix.needsUpdate = true;
  cloudGroup.add(cloudMesh);

  const look = createLook();
  const light = {
    keyDir: new THREE.Vector3(0.35, 0.8, 0.45),
    keyColor: new THREE.Color(1, 0.9, 0.8),
    ambTop: new THREE.Color(0.3, 0.3, 0.4),
    ambBot: new THREE.Color(0.1, 0.1, 0.15),
    night: 0.4, stars: 0.2, flash: 0, cloudRate: 1,
    sunPos: new THREE.Vector3(), moonPos: new THREE.Vector3(),
    sunVis: 0, moonVis: 0, sunX: 0, moonX: 0,
  };
  const tmpV = new THREE.Vector3();
  const skyLook = createLook();
  let lastTod = -1, lastStorm = -1;

  function update({ time, tod, storm, flash, dt }) {
    computeSkyLook(tod, storm, look);
    const t = ((tod % 1) + 1) % 1;
    const cel = celestialPositions(tod);
    // ---- lighting ----
    // Active celestial body x-position
    const sunUp = cel.sun.vis;
    const moonUp = cel.moon.vis;
    const sunMix = sunUp * (1 - 0.6 * moonUp);
    const moonMix = moonUp;
    const wSum = Math.max(1e-3, sunMix + moonMix * (1 - 0.6 * sunUp));
    const cxBody = (cel.sun.x * sunMix + cel.moon.x * moonMix * 0.35) / (sunMix + moonMix * 0.35 + 1e-4);
    const xLight = clamp((cxBody - 0.45) / 1.5, -1, 1);
    tmpV.set(xLight * 0.75, 0.62, 0.62).normalize();
    light.keyDir.copy(tmpV);
    light.keyColor.copy(look.keyColor).multiplyScalar(look.keyI * 1.55);
    light.ambTop.copy(look.ambTop).multiplyScalar(1.75);
    light.ambBot.copy(look.ambBot).multiplyScalar(1.75);
    light.night = look.night;
    light.stars = look.stars;
    light.flash = flash;
    light.cloudRate = look.cloudRate;
    light.sunPos.set(cel.sun.x, cel.sun.y, cel.sun.z);
    light.moonPos.set(cel.moon.x, cel.moon.y, cel.moon.z);
    light.sunVis = cel.sun.vis * (1 - storm * 0.75);
    light.moonVis = cel.moon.vis * (1 - storm * 0.55);
    light.sunX = cel.sun.x; light.moonX = cel.moon.x;
    light.look = look;

    // ---- sky lining uniforms ----
    const su = skyUniforms;
    su.uSkyTop.value.copy(look.skyTop);
    su.uSkyMid.value.copy(look.skyMid);
    su.uSkyBot.value.copy(look.skyBot);
    su.uHorizon.value.copy(look.horizon);
    su.uSunGlow.value.copy(look.sunGlow);
    su.uTime.value = time;
    su.uFlash.value = flash;
    su.uStorm.value = storm;
    su.uNight.value = look.night;
    su.uStars.value = look.stars * (1 - storm * 0.85);
    su.uStarAlpha.value = look.stars * (1 - storm * 0.85);
    if (cel.sun.vis > 0.02) su.uSunLocal.value.set(cel.sun.x, cel.sun.y, cel.sun.z);
    else su.uSunLocal.value.set(cel.moon.x, cel.moon.y, cel.moon.z);
    // underwater lining colors follow surface palette a bit
    underTop.copy(look.waterShallow).multiplyScalar(0.62);
    underBot.copy(look.waterDeep).multiplyScalar(0.42);

    // ---- sun / moon ----
    sunPivot.position.set(cel.sun.x, cel.sun.y, cel.sun.z);
    sunPivot.rotation.set(time * 0.12, time * 0.2, 0.0);
    sunPivot.visible = cel.sun.vis > 0.015 && storm < 0.80;
    sunMesh.scale.setScalar(1.12 * smoothstep(0.0, 0.35, cel.sun.vis));
    const sunHaloStrength = cel.sun.vis * (1 - storm * 0.88) * (0.55 + (1 - look.night) * 0.2);
    sunHalo.material.opacity = 0.42 * sunHaloStrength;
    sunHalo.scale.setScalar(0.86 + 0.18 * look.night);
    sunMesh.material.color.setRGB(1, 1, 1);

    moonPivot.position.set(cel.moon.x, cel.moon.y, cel.moon.z);
    moonPivot.rotation.set(-0.12 + Math.sin(time * 0.1) * 0.05, time * 0.14, 0.0);
    moonPivot.visible = cel.moon.vis > 0.015 && storm < 0.72;
    moonMesh.scale.setScalar(1.0 * smoothstep(0.0, 0.35, cel.moon.vis));
    moonHalo.material.opacity = 0.34 * cel.moon.vis * (1 - storm * 0.6) * (0.55 + look.night * 0.45);
    moonHalo.scale.setScalar(0.68 + 0.16 * look.night);

    // ---- clouds ----
    cloudMat.uniforms.uCloudTop.value.copy(look.cloudTop).multiplyScalar(1.05);
    cloudMat.uniforms.uCloudBottom.value.copy(look.cloudBottom).multiplyScalar(1.0);
    cloudMat.uniforms.uFlash.value = flash;
    cloudMat.uniforms.uCloudFlash.value.setRGB(0.012 + 0.40 * flash, 0.015 + 0.48 * flash, 0.024 + 0.64 * flash);
    cloudMat.uniforms.uStorm.value = storm;
    cloudMat.uniforms.uNightGlow.value = look.night;
    cloudMat.uniforms.uKeyDir.value.copy(light.keyDir);

    // drift clouds (deterministic function of time)
    const wrapMin = -2.74, wrapMax = 2.14, span = wrapMax - wrapMin;
    let idx = 0;
    for (const c of clouds) {
      const isStorm = c.kind === 1;
      const speed = c.sp * (1 + storm * 2.4);
      const halfW = c.w * 0.55;
      const lo = -3.62 + halfW, hi = 2.64 - halfW;
      let x = wrapMin + mod(c.x - wrapMin + time * speed + 4.3, span);
      x = clamp(x, lo, hi);
      const bob = Math.sin(time * 0.35 + c.phase) * 0.018 + c.yb;
      const zw = Math.sin(time * 0.22 + c.phase * 1.7) * 0.028;
      const scale = isStorm ? Math.max(0.03, smoothstep(0.22, 0.95, storm)) : 1.0;
      const y = clamp(c.y + bob - storm * 0.015 - (isStorm ? 0.035 : 0.0), 0.97, 1.14);
      const z = clamp(c.z + zw, -0.40, 0.26);
      c._x = x; c._y = y; c._z = z; c._scale = scale;
      for (const it of c.items) {
        dummy.position.set(x + it.x * scale, y + it.y * scale, z + it.z * (0.86 + 0.14 * scale));
        dummy.scale.set(it.w * scale, it.h * scale, it.d * (0.55 + 0.45 * scale));
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        cloudMesh.setMatrixAt(idx, dummy.matrix);
        idx++;
      }
    }
    cloudMesh.instanceMatrix.needsUpdate = true;
    cloudMesh.count = storm > 0.03 ? flat.length : normalInstanceCount;
    lastTod = t; lastStorm = storm;
  }

  // initial
  update({ time: 0, tod: opts.tod ?? 0.735, storm: 0, flash: 0, dt: 0 });

  return {
    group, skyMesh, cloudMesh, cloudMat, skyUniforms, look, light, update,
    sunPivot, moonPivot, cloudGroup,
  };
}

function mod(a, n) { return ((a % n) + n) % n; }
