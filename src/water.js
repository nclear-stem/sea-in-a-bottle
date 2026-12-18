// Inside-the-bottle ocean: GPU-displaced voxel wave columns, smooth displaced surface,
// and a semi-transparent gradient water volume filling the lower cavity (no seabed).
import * as THREE from 'three';
import { CONFIG, innerRadius } from './config.js';

const WATER_Y = CONFIG.waterY;

// --- JS mirror of the GLSL wave field (used for buoyancy, buoys, dinghy, wake) ---
export function waveHeightJS(x, z, t, storm = 0) {
  let h = 0.050 * Math.sin(2.3 * x + 1.2 * z + 1.85 * t)
        + 0.038 * Math.sin(1.7 * x - 2.4 * z + 1.45 * t + 1.2)
        + 0.026 * Math.sin(-3.0 * x + 2.8 * z + 2.25 * t + 0.6)
        + 0.016 * Math.sin(4.8 * x + 3.7 * z - 3.1 * t + 2.1)
        + 0.012 * Math.sin(6.2 * x - 5.4 * z + 4.2 * t + 0.3);
  const base = h * (1 + 0.55 * storm);
  const extra = 0.095 * Math.sin(1.55 * x - 0.8 * z + 2.05 * t + 0.4)
              + 0.055 * Math.sin(2.6 * x + 1.3 * z - 2.6 * t + 1.7)
              + 0.032 * Math.sin(4.2 * x - 2.1 * z + 3.6 * t + 0.9);
  return base + storm * extra;
}
export function waterSurfaceY(x, z, t, storm = 0) {
  return WATER_Y + waveHeightJS(x, z, t, storm);
}

const COMMON = /* glsl */`
  const float WATER_Y = ${WATER_Y.toFixed(4)};
  uniform float uWaveTime;
  uniform float uTime;
  uniform float uStorm;
  uniform float uNight;
  uniform vec3 uDeep;
  uniform vec3 uMid;
  uniform vec3 uShallow;
  uniform vec3 uFoam;
  uniform vec3 uKeyDir;
  uniform vec3 uKeyColor;
  uniform vec3 uAmbTop;
  uniform vec3 uSkyRefl;
  uniform vec2 uWhalePos;
  uniform float uWhaleFoam;
  uniform float uWhaleRing;
  uniform float uFlash;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float innerRad(float x) {
    if (x < -4.13) return 0.0;
    if (x < -3.78) {
      float t = (x + 4.13) / 0.35;
      return 1.50 * sqrt(max(0.0, 1.0 - (1.0 - t) * (1.0 - t)));
    }
    if (x <= 2.72) return 1.50;
    if (x < 3.88) {
      float t = (x - 2.72) / 1.16;
      float s = 0.5 + 0.5 * cos(3.14159265 * t);
      return 0.33 + (1.50 - 0.33) * s;
    }
    return 0.33;
  }
  float waveHeight(vec2 p, float t, float storm) {
    float h = 0.050 * sin(2.3 * p.x + 1.2 * p.y + 1.85 * t)
            + 0.038 * sin(1.7 * p.x - 2.4 * p.y + 1.45 * t + 1.2)
            + 0.026 * sin(-3.0 * p.x + 2.8 * p.y + 2.25 * t + 0.6)
            + 0.016 * sin(4.8 * p.x + 3.7 * p.y - 3.1 * t + 2.1)
            + 0.012 * sin(6.2 * p.x - 5.4 * p.y + 4.2 * t + 0.3);
    float base = h * (1.0 + 0.55 * storm);
    float extra = 0.095 * sin(1.55 * p.x - 0.8 * p.y + 2.05 * t + 0.4)
                + 0.055 * sin(2.6 * p.x + 1.3 * p.y - 2.6 * t + 1.7)
                + 0.032 * sin(4.2 * p.x - 2.1 * p.y + 3.6 * t + 0.9);
    return base + storm * extra;
  }
  float waveNorm(float storm) { return 0.125 + 0.255 * storm; }
  float islandEdge(vec2 p) {
    vec2 q = vec2((p.x - 0.45) / 0.94, (p.y - 0.0) / 0.57);
    float d = length(q);
    float ang = atan(q.y, q.x);
    return d + 0.075 * sin(ang * 5.0 + 1.1) + 0.04 * sin(ang * 9.0 + 0.4) + 0.025 * sin(ang * 13.0 + 2.0);
  }
  float foamAt(vec2 p, float h, float seed) {
    float cf = h / waveNorm(uStorm);
    float thr = mix(0.48, 0.16, uStorm);
    float pch = hash12(floor(p / 0.105) + 3.7);
    float f = smoothstep(thr, thr + 0.30, cf + (pch - 0.5) * 0.30 + seed * 0.10 + uStorm * 0.10);
    // shoreline foam ring hugging the irregular coral island coast
    vec2 q = vec2((p.x - 0.45) / 0.94, (p.y - 0.0) / 0.57);
    float ang = atan(q.y, q.x);
    float qe = islandEdge(p);
    float wob = 0.035 * sin(ang * 11.0 + uWaveTime * 1.35) + 0.025 * sin(ang * 19.0 - uWaveTime * 1.8);
    float shore = smoothstep(1.16 + wob, 1.03, qe) * smoothstep(0.98, 1.02, qe);
    f = max(f, shore * (0.64 + 0.36 * pch));
    // whale breach ring
    float wd = length(p - uWhalePos);
    float ring = smoothstep(0.19, 0.0, abs(wd - uWhaleRing)) * uWhaleFoam;
    ring += smoothstep(0.36, 0.0, wd) * uWhaleFoam * (1.0 - smoothstep(0.25, 0.75, uWhaleRing)) * 0.9;
    f = max(f, ring);
    return clamp(f, 0.0, 1.0);
  }
  vec3 waterColor(float h) {
    float g = clamp(h / waveNorm(uStorm) * 0.5 + 0.5, 0.0, 1.0);
    vec3 col = mix(uDeep, uMid, smoothstep(0.08, 0.58, g));
    col = mix(col, uShallow, smoothstep(0.52, 0.97, g));
    return col;
  }
`;

// ---------------------------------------------------------------------------
// Smooth under-surface (GPU vertex displacement, clips to cavity, translucent)
// ---------------------------------------------------------------------------
const SURF_VERT = /* glsl */`
  ${COMMON}
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying float vH;
  void main() {
    vec2 p = position.xz;
    float h = waveHeight(p, uWaveTime, uStorm);
    float e = 0.04;
    float hx = waveHeight(p + vec2(e, 0.0), uWaveTime, uStorm) - waveHeight(p - vec2(e, 0.0), uWaveTime, uStorm);
    float hz = waveHeight(p + vec2(0.0, e), uWaveTime, uStorm) - waveHeight(p - vec2(0.0, e), uWaveTime, uStorm);
    vec3 local = vec3(p.x, WATER_Y + h - 0.016, p.y);
    vLocal = local;
    vH = h;
    vec3 n = normalize(vec3(-hx / (2.0 * e), 1.0, -hz / (2.0 * e)));
    mat3 nm = mat3(modelMatrix);
    vNormalW = normalize(nm * n);
    vec4 wp = modelMatrix * vec4(local, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const SURF_FRAG = /* glsl */`
  precision highp float;
  ${COMMON}
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying float vH;
  void main() {
    float r = innerRad(vLocal.x) - 0.012;
    if (r < 0.06 || vLocal.x > 3.66 || (vLocal.y * vLocal.y + vLocal.z * vLocal.z) > r * r) discard;
    if (islandEdge(vLocal.xz) < 1.0) discard;
    float foam = foamAt(vLocal.xz, vH, 0.0);
    vec3 N = normalize(vNormalW);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uKeyDir);
    float diff = max(dot(N, L), 0.0);
    vec3 base = waterColor(vH);
    vec3 lit = uAmbTop * 0.80 + uKeyColor * (0.36 + 0.64 * diff);
    vec3 col = base * (0.86 + 0.40 * lit);
    vec3 H = normalize(L + V);
    float nh = max(dot(N, H), 0.0);
    float spec = pow(nh, 110.0) * 1.5 + pow(nh, 16.0) * 0.16;
    col += uKeyColor * spec * (1.0 - foam * 0.45);
    float fres = pow(1.0 - max(dot(N, V), 0.0), 2.8);
    col = mix(col, uSkyRefl * (0.82 + 0.24 * diff), 0.012 + fres * 0.085);
    // foam sits on top of lighting so crests stay bright cream even at dusk
    col = mix(col, uFoam * (0.88 + 0.16 * uNight), foam);
    col += uFoam * foam * (0.10 + 0.12 * uNight);
    col += vec3(0.55, 0.68, 0.95) * uFlash * 0.25;
    float alpha = clamp(0.84 + foam * 0.14 + fres * 0.08, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// GPU-displaced voxel wave columns (InstancedMesh)
// ---------------------------------------------------------------------------
const CELL = 0.095;
const COL_X0 = -3.71;
const COL_Z0 = -1.33;
const COL_NX = 67;
const COL_NZ = 28;
const COL_DEPTH = 0.085;

const COL_VERT = /* glsl */`
  ${COMMON}
  attribute vec3 aCell;
  attribute float aSeed;
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying float vH;
  varying float vSeed;
  varying float vTop;
  varying vec2 vUvC;
  varying float vEdge;
  void main() {
    vec2 p = aCell.xz;
    float h = waveHeight(p, uWaveTime, uStorm);
    // Quantise the column height into crisp terraced voxel levels.
    float stepH = 0.042;
    float qh = floor(h / stepH + 0.5) * stepH + 0.014;
    float top = step(0.5, position.y);
    vec3 local = vec3(p.x + position.x, WATER_Y + (top > 0.5 ? qh : qh - ${COL_DEPTH.toFixed(2)}), p.y + position.z);
    vTop = top;
    vLocal = local;
    vH = h;
    vSeed = aSeed;
    vUvC = uv;
    vEdge = islandEdge(p);
    vec3 n = normal;
    if (top > 0.5) {
      float e = 0.05;
      float hx = waveHeight(p + vec2(e, 0.0), uWaveTime, uStorm) - waveHeight(p - vec2(e, 0.0), uWaveTime, uStorm);
      float hz = waveHeight(p + vec2(0.0, e), uWaveTime, uStorm) - waveHeight(p - vec2(0.0, e), uWaveTime, uStorm);
      n = normalize(vec3(-hx / (2.0 * e), 1.0, -hz / (2.0 * e)));
    }
    vNormalW = normalize(mat3(modelMatrix) * n);
    vec4 wp = modelMatrix * vec4(local, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const COL_FRAG = /* glsl */`
  precision highp float;
  ${COMMON}
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying float vH;
  varying float vSeed;
  varying float vTop;
  varying vec2 vUvC;
  varying float vEdge;
  void main() {
    if (vEdge < 1.005) discard;
    float foam = foamAt(vLocal.xz, vH, vSeed);
    vec3 N = normalize(vNormalW);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uKeyDir);
    float diff = max(dot(N, L), 0.0);
    vec3 col;
    if (vTop > 0.5) {
      vec3 base = waterColor(vH);
      // voxel edge bevel
      vec2 e = min(vUvC, 1.0 - vUvC);
      float edge = smoothstep(0.0, 0.11, min(e.x, e.y));
      float bevel = mix(0.80, 1.0, edge);
      vec3 lit = uAmbTop * 0.82 + uKeyColor * (0.38 + 0.62 * diff);
      col = base * (0.84 + 0.42 * lit) * bevel;
      vec3 H = normalize(L + V);
      float nh = max(dot(N, H), 0.0);
      float glint = step(0.86, hash12(floor(vLocal.xz / 0.095) + floor(uWaveTime * 2.4) * 0.37 + 11.0));
      float spec = pow(nh, 64.0) * 0.85 + pow(nh, 10.0) * 0.10 + glint * pow(nh, 8.0) * 0.55;
      col += uKeyColor * spec * (1.0 - foam * 0.35);
      float fres = pow(1.0 - max(dot(N, V), 0.0), 2.2);
      col = mix(col, uSkyRefl * (0.82 + 0.24 * diff), 0.010 + fres * 0.075);
      col = mix(col, uFoam * (0.88 + 0.16 * uNight), foam);
      col += uFoam * foam * (0.07 + 0.10 * uNight);
    } else {
      // thin tile sides: saturated teal edge to outline each stepped wave voxel
      vec3 base = mix(uDeep, uMid, 0.72);
      float sideLight = 0.74 + 0.22 * max(dot(N, L), 0.0);
      col = base * (uAmbTop * 0.78 + uKeyColor * 0.58) * sideLight;
      col = mix(col, uFoam, foam * 0.18);
      vec2 e = min(vUvC, 1.0 - vUvC);
      col *= mix(0.74, 1.0, smoothstep(0.0, 0.12, min(e.x, e.y)));
    }
    col += vec3(0.55, 0.68, 0.95) * uFlash * 0.25;
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// Gradient water body geometry (fills the lower cavity; no seabed)
// ---------------------------------------------------------------------------
function makeVolumeGeometry() {
  const xs = [];
  const xStart = -4.125, xEnd = 3.665;
  const NX = 150;
  for (let i = 0; i <= NX; i++) {
    const x = xStart + (xEnd - xStart) * (i / NX);
    const r = innerRadius(x) - 0.020;
    if (r > Math.abs(WATER_Y) + 0.012) xs.push({ x, r });
  }
  const M = 26;
  const pos = [];
  const idx = [];
  for (let i = 0; i < xs.length; i++) {
    const { x, r } = xs[i];
    const phi0 = Math.acos(WATER_Y / r);
    for (let j = 0; j <= M; j++) {
      const phi = phi0 + (Math.PI * 2 - 2 * phi0) * (j / M);
      pos.push(x, r * Math.cos(phi), r * Math.sin(phi));
    }
  }
  const row = M + 1;
  for (let i = 0; i < xs.length - 1; i++) {
    for (let j = 0; j < M; j++) {
      const a = i * row + j;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

const VOL_VERT = /* glsl */`
  varying vec3 vLocal;
  varying vec3 vWorldPos;
  void main() {
    vLocal = position;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const VOL_FRAG = /* glsl */`
  precision highp float;
  uniform float uTime;
  uniform float uWaveTime;
  uniform float uStorm;
  uniform float uNight;
  uniform float uFlash;
  uniform vec3 uDeep;
  uniform vec3 uMid;
  uniform vec3 uShallow;
  uniform vec3 uFoam;
  uniform vec3 uVolShallow;
  uniform vec3 uVolMid;
  uniform vec3 uVolDeep;
  uniform vec3 uKeyColor;
  uniform vec3 uGlowPos;
  uniform vec3 uGlowColor;
  uniform float uGlowAmt;
  varying vec3 vLocal;
  varying vec3 vWorldPos;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash12(i), b = hash12(i + vec2(1, 0)), c = hash12(i + vec2(0, 1)), d = hash12(i + vec2(1, 1));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec3 p = vLocal;
    float d = clamp(((${WATER_Y.toFixed(3)}) - p.y) / 1.55, 0.0, 1.0);
    vec3 col = mix(uVolShallow, uVolMid, smoothstep(0.0, 0.55, d));
    col = mix(col, uVolDeep, smoothstep(0.45, 1.0, d));

    // Soft god-rays and surface caustic shimmer.
    float ray = pow(max(0.0, sin(p.x * 2.7 + p.z * 2.1 + uWaveTime * 0.35 + 1.1)), 5.0);
    ray *= (1.0 - d * 0.75);
    col += uVolShallow * ray * 0.44;
    float ray2 = pow(max(0.0, sin(p.x * 4.3 - p.z * 3.1 - uWaveTime * 0.28 + 2.2)), 8.0);
    col += uVolShallow * ray2 * (1.0 - d * 0.85) * 0.30;
    float caust = vnoise(vec2(p.x * 5.5 + uWaveTime * 0.5, p.z * 5.5 - uWaveTime * 0.35));
    caust = smoothstep(0.52, 0.9, caust) * (1.0 - d);
    col += uVolShallow * caust * 0.32;

    // Golden light spilling from the sunken treasure chest.
    vec3 gd = p - uGlowPos;
    float g = exp(-dot(gd, gd) * 1.45) * uGlowAmt;
    col += uGlowColor * g * 0.62;

    // Depth-based alpha: clear near the surface, deeper ink toward the bottom.
    float alpha = mix(0.10, 0.46, smoothstep(0.02, 0.95, d));
    // Front-facing rim is slightly more opaque (lens-like glassy fluid edge).
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 N = normalize(vec3(0.0, p.y, p.z));
    float ndv = abs(dot(N, V));
    alpha += (1.0 - ndv) * 0.10;
    alpha -= g * 0.24;
    alpha = clamp(alpha, 0.05, 0.72);

    col *= mix(0.80, 1.0, 1.0 - uNight * 0.5);
    col += vec3(0.45, 0.6, 0.9) * uFlash * 0.12;
    gl_FragColor = vec4(col, alpha);
    #include <colorspace_fragment>
  }
`;

/* ========================================================================== */
const VOL_TINT_A = new THREE.Color('#27a5b6');
const VOL_TINT_B = new THREE.Color('#146b8a');

export function createWater(interiorRoot) {
  const group = new THREE.Group();
  group.name = 'ocean';
  interiorRoot.add(group);

  const sharedColors = () => ({
    uDeep: { value: new THREE.Color('#0a284d') },
    uMid: { value: new THREE.Color('#134f6c') },
    uShallow: { value: new THREE.Color('#3f9299') },
    uFoam: { value: new THREE.Color('#ffe4cb') },
  });

  const commonUniforms = {
    ...sharedColors(),
    uWaveTime: { value: 0 },
    uTime: { value: 0 },
    uStorm: { value: 0 },
    uNight: { value: 0.36 },
    uFlash: { value: 0 },
    uKeyDir: { value: new THREE.Vector3(0.3, 0.7, 0.6).normalize() },
    uKeyColor: { value: new THREE.Color(1, 0.8, 0.6) },
    uAmbTop: { value: new THREE.Color(0.4, 0.35, 0.45) },
    uSkyRefl: { value: new THREE.Color(0.8, 0.5, 0.45) },
    uWhalePos: { value: new THREE.Vector2(-2.5, 0.0) },
    uWhaleFoam: { value: 0 },
    uWhaleRing: { value: 0.3 },
  };

  // --- volume ---
  const volUniforms = {
    uTime: commonUniforms.uTime, uWaveTime: commonUniforms.uWaveTime, uStorm: commonUniforms.uStorm,
    uNight: commonUniforms.uNight, uFlash: commonUniforms.uFlash,
    uDeep: commonUniforms.uDeep, uMid: commonUniforms.uMid, uShallow: commonUniforms.uShallow, uFoam: commonUniforms.uFoam,
    uKeyColor: commonUniforms.uKeyColor,
    uVolShallow: { value: new THREE.Color('#1f8fa6') },
    uVolMid: { value: new THREE.Color('#0d5574') },
    uVolDeep: { value: new THREE.Color('#031c3a') },
    uGlowPos: { value: new THREE.Vector3(-2.05, -1.22, 0.42) },
    uGlowColor: { value: new THREE.Color('#ffc24a') },
    uGlowAmt: { value: 0.5 },
  };
  const volMat = new THREE.ShaderMaterial({
    uniforms: volUniforms,
    vertexShader: VOL_VERT,
    fragmentShader: VOL_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.FrontSide,
  });
  const volMesh = new THREE.Mesh(makeVolumeGeometry(), volMat);
  volMesh.name = 'water-volume';
  volMesh.renderOrder = 10;
  volMesh.frustumCulled = false;
  group.add(volMesh);

  // --- smooth surface ---
  const surfGeo = new THREE.PlaneGeometry(7.9, 3.16, 150, 62);
  surfGeo.rotateX(-Math.PI / 2);
  surfGeo.translate(-0.18, 0, 0);
  // PlaneGeometry(width, height) after rotation spans x:[-4.13, 3.77], z:[-1.58, 1.58]
  const surfMat = new THREE.ShaderMaterial({
    uniforms: commonUniforms,
    vertexShader: SURF_VERT,
    fragmentShader: SURF_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.FrontSide,
  });
  const surfMesh = new THREE.Mesh(surfGeo, surfMat);
  surfMesh.name = 'water-surface';
  surfMesh.renderOrder = 12;
  surfMesh.frustumCulled = false;
  group.add(surfMesh);

  // --- voxel wave columns (GPU displaced instanced mesh) ---
  const cells = new Float32Array(COL_NX * COL_NZ * 3);
  const seeds = new Float32Array(COL_NX * COL_NZ);
  let k = 0;
  for (let i = 0; i < COL_NX; i++) {
    for (let j = 0; j < COL_NZ; j++) {
      const x = COL_X0 + (i + 0.5) * CELL;
      const z = COL_Z0 + (j + 0.5) * CELL;
      cells[k * 3] = x; cells[k * 3 + 1] = 0; cells[k * 3 + 2] = z;
      // deterministic per-cell seed
      const h = Math.sin((i * 127.1 + j * 311.7) * 12.9898) * 43758.5453;
      seeds[k] = h - Math.floor(h);
      k++;
    }
  }
  const colGeo = new THREE.BoxGeometry(CELL, 1, CELL, 1, 2, 1);
  colGeo.translate(0, 0.5, 0);
  colGeo.setAttribute('aCell', new THREE.InstancedBufferAttribute(cells, 3));
  colGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
  const colMat = new THREE.ShaderMaterial({
    uniforms: commonUniforms,
    vertexShader: COL_VERT,
    fragmentShader: COL_FRAG,
  });
  const colMesh = new THREE.InstancedMesh(colGeo, colMat, COL_NX * COL_NZ);
  colMesh.name = 'voxel-wave-columns';
  colMesh.frustumCulled = false;
  colMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  // identity matrices; real placement happens in the vertex shader from aCell
  const ident = new THREE.Matrix4();
  for (let i = 0; i < colMesh.count; i++) colMesh.setMatrixAt(i, ident);
  colMesh.instanceMatrix.needsUpdate = true;
  group.add(colMesh);

  const whale = { x: -2.5, z: 0.0, foam: 0, ring: 0.3 };

  function update({ time, waveTime, storm, look, light, flash, night, whale: w }) {
    if (w) { whale.x = w.x; whale.z = w.z; whale.foam = w.foam; whale.ring = w.ring; }
    const u = commonUniforms;
    u.uWaveTime.value = waveTime;
    u.uTime.value = time;
    u.uStorm.value = storm;
    u.uNight.value = night ?? look.night;
    u.uFlash.value = flash;
    u.uDeep.value.copy(look.waterDeep);
    u.uMid.value.copy(look.waterMid);
    u.uShallow.value.copy(look.waterShallow);
    u.uFoam.value.copy(look.foam);
    u.uSkyRefl.value.copy(look.skyBot).lerp(look.skyMid, 0.22).multiplyScalar(0.95);
    if (light) {
      u.uKeyDir.value.copy(light.keyDir);
      u.uKeyColor.value.copy(light.keyColor);
      u.uAmbTop.value.copy(light.ambTop);
    }
    u.uWhalePos.value.set(whale.x, whale.z);
    u.uWhaleFoam.value = whale.foam;
    u.uWhaleRing.value = whale.ring;

    volUniforms.uVolShallow.value.copy(look.waterShallow).lerp(VOL_TINT_A, 0.35).multiplyScalar(1.08);
    volUniforms.uVolMid.value.copy(look.waterMid).lerp(VOL_TINT_B, 0.25).multiplyScalar(1.05);
    volUniforms.uVolDeep.value.copy(look.waterDeep).multiplyScalar(0.86);
    volUniforms.uGlowAmt.value = 0.85 + 0.35 * (1 - (night ?? 0));
  }

  return { group, volMesh, surfMesh, colMesh, uniforms: commonUniforms, volUniforms, update };
}
