// Glass bottle shell (custom Fresnel/specular shader), voxel cork, red wax seal,
// neck twine and an aged paper tag reading 瓶中沧海.
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { VoxelBatch, makeRng } from './voxel.js';

// --- outer glass profile ----------------------------------------------------
function makeGlassGeometry() {
  const c = CONFIG;
  const pts = [];
  // rounded base
  const baseN = 16;
  pts.push(new THREE.Vector2(0.001, c.baseX0 - 0.01));
  for (let i = 0; i <= baseN; i++) {
    const t = i / baseN;
    const x = c.baseX0 + (c.bodyX0 - c.baseX0) * t;
    const r = c.rOut * Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
    pts.push(new THREE.Vector2(Math.max(0.015, r), x));
  }
  // straight body (a hair of barrel? kept straight)
  pts.push(new THREE.Vector2(c.rOut, c.bodyX1));
  // shoulder
  const shN = 30;
  for (let i = 1; i <= shN; i++) {
    const t = i / shN;
    const s = 0.5 + 0.5 * Math.cos(Math.PI * t);
    pts.push(new THREE.Vector2(c.neckR + (c.rOut - c.neckR) * s, c.bodyX1 + (c.shoulderX1 - c.bodyX1) * t));
  }
  // neck
  pts.push(new THREE.Vector2(c.neckR, c.lipX0 - 0.06));
  // lip ring: bulge out, flat, rounded outer edge
  pts.push(new THREE.Vector2(c.neckR + 0.04, c.lipX0 - 0.025));
  pts.push(new THREE.Vector2(c.lipR - 0.03, c.lipX0));
  pts.push(new THREE.Vector2(c.lipR, c.lipX0 + 0.035));
  pts.push(new THREE.Vector2(c.lipR, c.lipX1 - 0.045));
  pts.push(new THREE.Vector2(c.lipR - 0.025, c.lipX1 - 0.01));
  pts.push(new THREE.Vector2(c.lipR - 0.075, c.lipX1));
  const geo = new THREE.LatheGeometry(pts, 112);
  geo.rotateZ(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

const GLASS_VERT = /* glsl */`
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec3 vLocal;
  void main() {
    vLocal = position;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const GLASS_FRAG = /* glsl */`
  precision highp float;
  uniform float uTime;
  uniform float uStorm;
  uniform float uNight;
  uniform float uFlash;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec3 vLocal;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    if (dot(N, V) < 0.0) N = -N;
    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float fres = pow(1.0 - ndv, 2.7);
    float fresSoft = pow(1.0 - ndv, 1.45);
    vec3 R = reflect(-V, N);

    // ---- procedural studio/room reflection ----
    float ry = R.y;
    // broad warm room reflection above, dark wood below
    vec3 env = mix(vec3(0.15, 0.09, 0.07), vec3(0.52, 0.36, 0.25), smoothstep(-0.25, 0.65, ry));
    // cool dusk-window tint on the right/back
    env += vec3(0.18, 0.26, 0.42) * smoothstep(0.1, 0.9, R.x) * smoothstep(-0.2, 0.5, ry);
    // broad window strip reflection
    float winBand = smoothstep(0.20, 0.30, ry) * (1.0 - smoothstep(0.42, 0.54, ry));
    winBand *= 0.5 + 0.5 * smoothstep(-0.45, 0.25, R.x);
    env += vec3(1.0, 0.72, 0.46) * winBand * 0.42;

    // directional glints
    vec3 L1 = normalize(vec3(-0.32, 0.84, 0.44));
    vec3 L2 = normalize(vec3(0.66, 0.46, 0.58));
    vec3 L3 = normalize(vec3(-0.62, 0.28, -0.73));
    float s1 = pow(max(dot(R, L1), 0.0), 96.0);
    float s1sharp = pow(max(dot(R, L1), 0.0), 480.0);
    float s2 = pow(max(dot(R, L2), 0.0), 32.0);
    float s3 = pow(max(dot(R, L3), 0.0), 22.0);

    vec3 col = vec3(0.0);
    float alpha = 0.0;

    // faint body tint
    col += mix(vec3(0.42, 0.68, 0.70), vec3(0.95, 0.84, 0.74), smoothstep(-0.2, 0.8, ry)) * (0.055 + 0.11 * fresSoft);
    alpha += 0.045 + 0.10 * fresSoft;

    // Fresnel rim light: cool aqua blending into warm peach at grazing angles
    vec3 rimCol = mix(vec3(0.58, 0.86, 0.92), vec3(1.0, 0.80, 0.60), clamp(0.42 + 0.5 * ry, 0.0, 1.0));
    col += rimCol * fres * 1.05;
    alpha += fres * 0.58;

    // secondary inner rim (glass wall thickness)
    float thick = fres * fres;
    col += vec3(0.82, 0.95, 1.0) * thick * 0.55;

    // environmental highlights
    col += env * (0.24 + 0.40 * fresSoft);
    col += vec3(1.0, 0.88, 0.72) * s1 * 0.52;
    col += vec3(1.0, 0.97, 0.92) * s1sharp * 1.45;
    col += vec3(1.0, 0.78, 0.58) * s2 * 0.34;
    col += vec3(0.62, 0.78, 1.0) * s3 * 0.30;

    // thick glass details: base edge, shoulder ring, lip
    float x = vLocal.x;
    float baseEdge = smoothstep(-3.98, -4.08, x) * (1.0 - smoothstep(-4.14, -4.1, x));
    float lip = smoothstep(4.84, 4.92, x);
    float shoulder = smoothstep(2.72, 3.0, x) * (1.0 - smoothstep(3.65, 3.9, x));
    col += rimCol * baseEdge * 0.30;
    alpha += baseEdge * 0.22;
    col += vec3(0.92, 0.98, 1.0) * lip * (0.28 + 0.45 * fresSoft);
    alpha += lip * 0.20;
    col += vec3(0.75, 0.9, 1.0) * shoulder * 0.10 * fresSoft;

    // subtle life: slowly sliding shimmer on the highlight
    float flick = 0.94 + 0.06 * sin(uTime * 0.7 + x * 1.3);
    col *= flick;

    // storm / flash response
    col += vec3(0.72, 0.82, 1.0) * uFlash * (0.15 + 0.5 * fres);
    col += vec3(0.35, 0.42, 0.6) * uStorm * fresSoft * 0.25;

    // crisp specular glints from scene light: a soft sheen + a slender bright core
    vec3 Lk = normalize(vec3(-0.28, 0.72, 0.63));
    vec3 Hk = normalize(Lk + V);
    float ndh = max(dot(N, Hk), 0.0);
    float gSoft = pow(ndh, 190.0);
    float gMid = pow(ndh, 620.0);
    float gSharp = pow(ndh, 1700.0);
    float glint = gSoft * 0.20 + gMid * 0.55 + gSharp * 0.95;
    col += vec3(1.0, 0.94, 0.84) * glint;
    alpha = clamp(alpha + gSoft * 0.07 + gMid * 0.22 + gSharp * 0.5, 0.0, 0.93);

    col = min(col, vec3(1.55));
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.97));
    #include <colorspace_fragment>
  }
`;

// --- rope material (simple shaded unlit) ------------------------------------
const ROPE_VERT = /* glsl */`
  varying vec3 vNormalW;
  varying vec3 vPos;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vPos = wp.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const ROPE_FRAG = /* glsl */`
  precision highp float;
  uniform float uNight;
  varying vec3 vNormalW;
  varying vec3 vPos;
  varying vec2 vUv;
  void main() {
    vec3 N = normalize(vNormalW);
    vec3 L = normalize(vec3(-0.35, 0.8, 0.5));
    float d = max(dot(N, L), 0.0);
    float stripes = 0.78 + 0.22 * sin(vUv.x * 70.0 + vUv.y * 26.0);
    vec3 base = vec3(0.50, 0.32, 0.16);
    vec3 col = base * (0.50 + 0.75 * d) * stripes;
    col += vec3(1.0, 0.62, 0.3) * pow(d, 6.0) * 0.25 * (0.6 + uNight * 0.4);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

// --- tag texture ------------------------------------------------------------
function makeTagTexture() {
  const W = 640, H = 860;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');

  // Shape: tag with clipped upper corners and a hole at the top.
  const path = new Path2D();
  const cut = 74, r = 20;
  const L = 18, R = W - 18, T = 18, B = H - 18;
  path.moveTo(L + cut, T);
  path.lineTo(R - cut, T);
  path.lineTo(R, T + cut);
  path.lineTo(R, B - r);
  path.quadraticCurveTo(R, B, R - r, B);
  path.lineTo(L + r, B);
  path.quadraticCurveTo(L, B, L, B - r);
  path.lineTo(L, T + cut);
  path.closePath();

  // paper base
  g.save();
  g.clip(path);
  const grad = g.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#f0e2c4');
  grad.addColorStop(0.45, '#e5d1a9');
  grad.addColorStop(1, '#cbae7c');
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);

  // paper fibres / mottling
  const rng = makeRng(7719);
  for (let i = 0; i < 4200; i++) {
    const x = rng() * W, y = rng() * H;
    const a = 0.03 + rng() * 0.06;
    g.fillStyle = rng() > 0.5 ? `rgba(90,60,25,${a})` : `rgba(255,248,225,${a})`;
    const s = 1 + rng() * 5;
    g.fillRect(x, y, s, s * (0.4 + rng()));
  }
  // darker aged edges
  const vg = g.createRadialGradient(W / 2, H * 0.46, W * 0.25, W / 2, H * 0.5, W * 0.9);
  vg.addColorStop(0, 'rgba(80,45,15,0)');
  vg.addColorStop(0.72, 'rgba(86,50,18,0.10)');
  vg.addColorStop(1, 'rgba(60,32,10,0.46)');
  g.fillStyle = vg;
  g.fillRect(0, 0, W, H);
  // tea stain ring
  g.strokeStyle = 'rgba(120,78,34,0.16)';
  g.lineWidth = 10;
  g.beginPath(); g.arc(W * 0.78, H * 0.7, 88, 0.2, 2.4); g.stroke();

  // borders
  g.strokeStyle = 'rgba(92,56,24,0.75)';
  g.lineWidth = 4;
  g.strokeRect(48, 48, W - 96, H - 96);
  g.strokeStyle = 'rgba(92,56,24,0.45)';
  g.lineWidth = 1.6;
  g.strokeRect(60, 60, W - 120, H - 120);
  // corner ornaments
  g.strokeStyle = 'rgba(110,66,28,0.8)';
  g.lineWidth = 3;
  for (const [cx, cy, sx, sy] of [[60, 60, 1, 1], [W - 60, 60, -1, 1], [60, H - 60, 1, -1], [W - 60, H - 60, -1, -1]]) {
    g.beginPath();
    g.moveTo(cx + 34 * sx, cy); g.lineTo(cx + 12 * sx, cy); g.quadraticCurveTo(cx, cy, cx, cy + 12 * sy); g.lineTo(cx, cy + 34 * sy);
    g.stroke();
  }

  // hole reinforcement
  g.fillStyle = '#3a2715';
  g.beginPath(); g.arc(W / 2, 100, 22, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#a98343'; g.lineWidth = 8;
  g.beginPath(); g.arc(W / 2, 100, 30, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = 'rgba(60,38,15,0.55)'; g.lineWidth = 2;
  g.beginPath(); g.arc(W / 2, 100, 36, 0, Math.PI * 2); g.stroke();

  // small top ornament
  g.fillStyle = 'rgba(92,56,24,0.85)';
  g.font = '600 22px "Avenir Next","PingFang SC",sans-serif';
  g.textAlign = 'center';
  g.fillText('· 壹號典藏 ·', W / 2, 176);
  g.fillStyle = 'rgba(92,56,24,0.55)';
  g.font = '500 15px Georgia,serif';
  g.fillText('CURIOSITY No. 01', W / 2, 202);
  // divider
  g.strokeStyle = 'rgba(92,56,24,0.55)'; g.lineWidth = 1.6;
  g.beginPath(); g.moveTo(150, 222); g.lineTo(W - 150, 222); g.stroke();
  g.fillStyle = 'rgba(92,56,24,0.7)';
  g.beginPath(); g.arc(W / 2, 222, 4, 0, Math.PI * 2); g.fill();

  // vertical title 瓶中沧海
  g.fillStyle = '#3b2413';
  g.font = '700 147px "Songti SC","STSong","Noto Serif CJK SC","Source Han Serif SC","SimSun",serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.shadowColor = 'rgba(70,40,15,0.25)';
  g.shadowBlur = 2; g.shadowOffsetY = 2;
  const chars = ['瓶', '中', '沧', '海'];
  chars.forEach((ch, i) => {
    g.fillText(ch, W / 2 - 6, 305 + i * 124);
  });
  g.shadowColor = 'transparent';

  // red seal stamp at lower-left of title column
  g.save();
  g.translate(140, 628);
  g.rotate(-0.045);
  g.fillStyle = 'rgba(166,36,36,0.88)';
  g.fillRect(-42, -42, 84, 84);
  g.strokeStyle = 'rgba(166,36,36,0.88)'; g.lineWidth = 4;
  g.strokeRect(-48, -48, 96, 96);
  g.fillStyle = '#f1dfbe';
  g.font = '700 30px "Songti SC","STSong","Noto Serif CJK SC",serif';
  g.fillText('滄', 0, -16);
  g.fillText('海', 0, 18);
  g.restore();

  // little line-art ship and waves
  g.save();
  g.translate(W / 2 + 130, 760);
  g.strokeStyle = 'rgba(76,45,20,0.8)'; g.fillStyle = 'rgba(76,45,20,0.78)';
  g.lineWidth = 3;
  // hull
  g.beginPath(); g.moveTo(-50, 4); g.lineTo(50, 4); g.lineTo(36, 20); g.lineTo(-36, 20); g.closePath(); g.fill();
  // masts + sails
  g.beginPath(); g.moveTo(-18, 4); g.lineTo(-18, -40); g.moveTo(2, 4); g.lineTo(2, -54); g.moveTo(22, 4); g.lineTo(22, -34); g.stroke();
  g.beginPath(); g.moveTo(-34, -32); g.lineTo(-18, -38); g.lineTo(-2, -32); g.lineTo(-2, -14); g.lineTo(-18, -10); g.lineTo(-34, -14); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(-14, -46); g.lineTo(2, -54); g.lineTo(20, -46); g.lineTo(20, -24); g.lineTo(2, -20); g.lineTo(-14, -24); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(8, -28); g.lineTo(22, -34); g.lineTo(36, -28); g.lineTo(36, -10); g.lineTo(22, -6); g.lineTo(8, -10); g.closePath(); g.fill();
  // waves
  g.lineWidth = 2.6;
  for (let row = 0; row < 2; row++) {
    g.beginPath();
    for (let x = -58; x <= 58; x += 2) {
      const y = 32 + row * 11 + Math.sin((x + row * 9) * 0.16) * 4;
      if (x === -58) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
  }
  g.restore();

  // caption lines
  g.fillStyle = 'rgba(70,42,18,0.86)';
  g.font = 'italic 500 23px Georgia,"Times New Roman",serif';
  g.textAlign = 'center';
  g.fillText('Sea in a Bottle', W / 2 + 54, 642);
  g.font = 'italic 400 17px Georgia,serif';
  g.fillStyle = 'rgba(70,42,18,0.62)';
  g.fillText('a small ocean, forever at dusk', W / 2 + 54, 672);

  // bottom small text
  g.fillStyle = 'rgba(84,52,24,0.62)';
  g.font = '500 16px "Avenir Next","PingFang SC",sans-serif';
  g.fillText('横卧玻璃瓶 · 体素微缩景 · 手工封缄', W / 2, H - 82);
  g.restore();

  // outer cut edge shade
  g.strokeStyle = 'rgba(76,48,22,0.55)';
  g.lineWidth = 3;
  g.stroke(path);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// --- cork & wax voxels ------------------------------------------------------
function addCork(batch) {
  const rng = makeRng(9123);
  const cell = 0.068;
  const cols = ['#b98a55', '#a97a47', '#c79a66', '#93663a', '#d1a672', '#8c5f35'];
  // inside neck portion (hidden mostly) then visible cork body
  const sections = [
    { x0: 4.84, x1: 5.20, r: 0.305 },
    { x0: 5.20, x1: 5.66, r: 0.345 },
    { x0: 5.66, x1: 5.76, r: 0.385 },
  ];
  for (const s of sections) {
    for (let x = s.x0; x < s.x1; x += cell) {
      for (let y = -0.46; y <= 0.46; y += cell) {
        for (let z = -0.46; z <= 0.46; z += cell) {
          const rr = Math.hypot(y, z);
          if (rr > s.r - cell * 0.35 || rr < s.r - cell * 1.5) continue;
          const col = cols[Math.floor(rng() * cols.length)];
          const wob = (rng() - 0.5) * 0.012;
          batch.add(x + cell * 0.5, y + cell * 0.5 + wob * 0.2, z + cell * 0.5 + wob * 0.2,
            cell * 0.98, cell * 0.98, cell * 0.98, col);
        }
      }
    }
  }
  // end cap
  for (let y = -0.36; y <= 0.36; y += cell) {
    for (let z = -0.36; z <= 0.36; z += cell) {
      if (Math.hypot(y + cell * 0.5, z + cell * 0.5) > 0.375) continue;
      const col = cols[Math.floor(rng() * cols.length)];
      batch.add(5.76 + cell * 0.35, y + cell * 0.5, z + cell * 0.5, cell * 1.25, cell, cell, col);
    }
  }
}

function addWax(batch) {
  const rng = makeRng(4471);
  const cell = 0.062;
  const cols = ['#a81b28', '#b5222f', '#931623', '#c22a35', '#86121e', '#b01f2b'];
  const pick = () => cols[Math.floor(rng() * cols.length)];
  // collar hugging the lip: irregular front edge
  for (let x = 4.80; x <= 5.28; x += cell) {
    for (let y = -0.70; y <= 0.70; y += cell) {
      for (let z = -0.70; z <= 0.70; z += cell) {
        const yc = y + cell * 0.5, zc = z + cell * 0.5;
        const rr = Math.hypot(yc, zc);
        const ang = Math.atan2(zc, yc);
        const lipZone = x > 4.86 && x < 5.22;
        const outer = lipZone ? 0.615 + 0.045 * Math.sin(ang * 5 + 0.7) + 0.025 * Math.sin(ang * 11 - 1.1) : 0.515 + 0.04 * Math.sin(ang * 4 + 0.4);
        const inner = lipZone ? 0.50 : 0.40;
        // ragged drips toward the shoulder (negative x)
        const drip = 0.10 + 0.08 * Math.max(0, Math.sin(ang * 3 + 0.5)) + 0.05 * Math.sin(ang * 7 + 2.0);
        const xmin = 4.80 - drip * (0.4 + 0.6 * Math.max(0, Math.cos(ang)));
        if (x < xmin) continue;
        if (rr > outer || rr < inner) continue;
        // occasional nibble on the collar for organic edge
        if (x < 4.88 && rng() < 0.22) continue;
        batch.add(x + cell * 0.25, yc, zc, cell * 0.99, cell * 0.99, cell * 0.99, pick(), { glow: 0.05 });
      }
    }
  }
  // wax cap dolloped over the cork end
  for (let x = 5.24; x <= 5.42; x += cell) {
    for (let y = -0.44; y <= 0.44; y += cell) {
      for (let z = -0.44; z <= 0.44; z += cell) {
        const yc = y + cell * 0.5, zc = z + cell * 0.5;
        const rr = Math.hypot(yc, zc);
        const ang = Math.atan2(zc, yc);
        const lim = 0.40 - (x - 5.24) * 1.15 + 0.045 * Math.sin(ang * 6 + 0.8);
        if (rr > lim || rr < 0.03) continue;
        batch.add(x + cell * 0.25, yc, zc, cell * 0.99, cell * 0.99, cell * 0.99, pick(), { glow: 0.05 });
      }
    }
  }
  // thick drips hanging off lip (front/bottom visible)
  const drips = [
    { ang: 1.15, len: 0.34, w: 0.12 },
    { ang: 0.55, len: 0.22, w: 0.09 },
    { ang: 1.75, len: 0.26, w: 0.10 },
    { ang: -2.75, len: 0.20, w: 0.09 },
  ];
  for (const dp of drips) {
    const R = 0.595;
    const cx = Math.sin(dp.ang) * R, cy = Math.cos(dp.ang) * R;
    const tx = Math.sin(dp.ang), ty = Math.cos(dp.ang);
    for (let l = 0; l < dp.len; l += cell * 0.8) {
      const rr = dp.w * 0.5 * (1 - 0.55 * (l / dp.len));
      const n = Math.ceil(rr / cell);
      for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) {
        const oa = a * cell * 0.78, ob = b * cell * 0.78;
        if (Math.hypot(oa, ob) > rr) continue;
        // flow toward -X and slightly inward
        batch.add(4.86 - l + ob * 0.25, cy + tx * oa + ty * 0.02, cx + ty * oa - tx * 0.02,
          cell * 0.95, cell * 0.95, cell * 0.95, pick(), { glow: 0.06 });
      }
    }
  }
}

// --- create bottle shell ----------------------------------------------------
export function createBottleShell(voxelMat) {
  const group = new THREE.Group();
  group.name = 'bottle-shell';
  group.position.set(CONFIG.bottleWorldX, CONFIG.bottleWorldY, 0);

  // glass
  const glassUniforms = {
    uTime: { value: 0 },
    uStorm: { value: 0 },
    uNight: { value: 0.36 },
    uFlash: { value: 0 },
  };
  const glassMat = new THREE.ShaderMaterial({
    uniforms: glassUniforms,
    vertexShader: GLASS_VERT,
    fragmentShader: GLASS_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
  });
  const glass = new THREE.Mesh(makeGlassGeometry(), glassMat);
  glass.name = 'glass-shell';
  glass.renderOrder = 1000;
  glass.frustumCulled = false;
  group.add(glass);

  // cork + wax voxel batches
  const cb = new VoxelBatch();
  addCork(cb);
  const corkMesh = cb.build(voxelMat, 'cork');
  group.add(corkMesh);
  const wb = new VoxelBatch();
  addWax(wb);
  const waxMesh = wb.build(voxelMat, 'wax-seal');
  group.add(waxMesh);

  // twine around neck + strands to tag
  const ropeUniforms = { uNight: { value: 0.36 } };
  const ropeMat = new THREE.ShaderMaterial({
    uniforms: ropeUniforms, vertexShader: ROPE_VERT, fragmentShader: ROPE_FRAG,
  });
  const ringGeo = new THREE.TorusGeometry(CONFIG.neckR + 0.028, 0.022, 7, 44);
  ringGeo.rotateY(Math.PI / 2);
  for (const [x, tilt] of [[4.34, 0.0], [4.39, 0.05], [4.44, -0.03]]) {
    const ring = new THREE.Mesh(ringGeo, ropeMat);
    ring.position.set(x, 0.0, 0.0);
    ring.rotation.x = tilt;
    group.add(ring);
  }
  // knot at front of neck
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), ropeMat);
  knot.position.set(4.39, -0.10, 0.48);
  group.add(knot);

  // tag group (hanging outside in front of neck)
  const tagGroup = new THREE.Group();
  tagGroup.position.set(4.25, -1.02, 0.62);
  tagGroup.rotation.set(-0.18, 0.28, 0.03);
  const tagTex = makeTagTexture();
  const tagMat = new THREE.MeshBasicMaterial({
    map: tagTex, transparent: true, alphaTest: 0.08, side: THREE.DoubleSide, toneMapped: false,
  });
  const tagMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.60, 0.806), tagMat);
  tagMesh.renderOrder = 5;
  tagGroup.add(tagMesh);
  // back side slightly darker card
  group.add(tagGroup);

  // twine strands from neck knot to tag hole (local top of tag)
  const holePos = new THREE.Vector3(0, 0.31, 0.002).applyEuler(tagGroup.rotation).add(tagGroup.position);
  const strandCurves = [];
  for (const [dz, off] of [[0.0, -0.028], [0.0, 0.028]]) {
    const p0 = new THREE.Vector3(4.39 + off, -0.10, 0.485 + dz);
    const p2 = holePos.clone().add(new THREE.Vector3(off * 0.6, 0.0, 0.012));
    const p1 = p0.clone().lerp(p2, 0.5).add(new THREE.Vector3(0.0, -0.10, 0.06));
    const curve = new THREE.CatmullRomCurve3([p0, p1, p2]);
    strandCurves.push(curve);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 14, 0.014, 6, false), ropeMat);
    group.add(tube);
  }
  // tiny knot at the tag hole
  const holeKnot = new THREE.Mesh(new THREE.SphereGeometry(0.026, 8, 6), ropeMat);
  holeKnot.position.copy(holePos);
  group.add(holeKnot);

  // subtle glass ring highlight sprite near top highlight? handled in shader.

  function update({ time, storm, night, flash }) {
    glassUniforms.uTime.value = time;
    glassUniforms.uStorm.value = storm;
    glassUniforms.uNight.value = night;
    glassUniforms.uFlash.value = flash;
    ropeUniforms.uNight.value = night;
    // tag sways gently with wind (storm) — local small rotation
    const sway = Math.sin(time * 1.3) * 0.045 + Math.sin(time * 2.1 + 1.0) * 0.025;
    const stormSway = storm * (Math.sin(time * 3.4) * 0.16 + Math.sin(time * 5.1 + 0.7) * 0.08);
    tagGroup.rotation.z = 0.03 + sway * 0.7 + stormSway;
    tagGroup.rotation.y = 0.28 + Math.sin(time * 0.8) * 0.035 + storm * Math.sin(time * 2.7) * 0.10;
  }

  return { group, glass, corkMesh, waxMesh, tagGroup, glassUniforms, update };
}
