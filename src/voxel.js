// Voxel batch builder + custom instanced shader materials.
// Every voxel in the bottle is rendered through InstancedMesh batches sharing one material.
import * as THREE from 'three';

export const MAX_VOXEL_LIGHTS = 6;

export function makeRng(seed = 1) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));

// sRGB hex/color -> linear THREE.Color
export function C(hex) {
  return new THREE.Color(hex);
}
// sRGB hex -> linear [r,g,b] floats for shader uniforms (THREE.Color auto-converts to linear)
export function lint(hex) {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

const _dummy = new THREE.Object3D();
const _col = new THREE.Color();

export class VoxelBatch {
  constructor() {
    this.items = [];
  }
  // Full control: center + size + optional euler rotation (radians) + glow
  add(cx, cy, cz, sx, sy, sz, color, opts = {}) {
    this.items.push({
      x: cx, y: cy, z: cz, w: sx, h: sy, d: sz,
      color: color instanceof THREE.Color ? color.clone() : new THREE.Color(color),
      glow: opts.glow || 0,
      rx: opts.rx || 0, ry: opts.ry || 0, rz: opts.rz || 0,
    });
    return this;
  }
  // Min-corner style voxel in a uniform cell grid
  vox(gx, gy, gz, color, cell = 0.05, opts = {}) {
    const jitter = opts.jitter || 0;
    const s = cell * (opts.fill || 1.0);
    const ox = jitter ? (Math.random() - 0.5) * jitter * cell : 0;
    const oy = jitter ? (Math.random() - 0.5) * jitter * cell : 0;
    const oz = jitter ? (Math.random() - 0.5) * jitter * cell : 0;
    this.items.push({
      x: (gx + 0.5) * cell + ox, y: (gy + 0.5) * cell + oy, z: (gz + 0.5) * cell + oz,
      w: s, h: s, d: s,
      color: color instanceof THREE.Color ? color.clone() : new THREE.Color(color),
      glow: opts.glow || 0, rx: 0, ry: 0, rz: 0,
    });
    return this;
  }
  // Axis-aligned box with center + size, in raw local units
  box(cx, cy, cz, sx, sy, sz, color, glow = 0) {
    return this.add(cx, cy, cz, sx, sy, sz, color, { glow });
  }
  get count() { return this.items.length; }
  build(material, name = 'voxels') {
    const n = this.items.length;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mesh = new THREE.InstancedMesh(geo, material, Math.max(1, n));
    const glow = new Float32Array(Math.max(1, n));
    for (let i = 0; i < n; i++) {
      const it = this.items[i];
      _dummy.position.set(it.x, it.y, it.z);
      _dummy.rotation.set(it.rx, it.ry, it.rz);
      _dummy.scale.set(it.w, it.h, it.d);
      _dummy.updateMatrix();
      mesh.setMatrixAt(i, _dummy.matrix);
      _col.copy(it.color);
      mesh.setColorAt(i, _col);
      glow[i] = it.glow;
    }
    if (!mesh.instanceColor) {
      // e.g. an empty batch: keep a valid (white) instanced color attribute so the shader compiles.
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 3).fill(1), 3);
    }
    geo.setAttribute('aGlow', new THREE.InstancedBufferAttribute(glow, 1));
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.count = n;
    mesh.frustumCulled = false;
    mesh.name = name;
    return mesh;
  }
}

export function createSharedUniforms() {
  const zero = new THREE.Color(0, 0, 0);
  return {
    uTime: { value: 0 },
    uKeyDir: { value: new THREE.Vector3(0.35, 0.8, 0.45).normalize() },
    uKeyColor: { value: new THREE.Color(1.0, 0.85, 0.68) },
    uAmbTop: { value: new THREE.Color(0.32, 0.35, 0.48) },
    uAmbBot: { value: new THREE.Color(0.12, 0.1, 0.14) },
    uNightGlow: { value: 0.4 },
    uFlash: { value: 0 },
    uStorm: { value: 0 },
    uLightPos: {
      value: Array.from({ length: MAX_VOXEL_LIGHTS }, () => new THREE.Vector4(0, -99, 0, 1)),
    },
    uLightCol: {
      value: Array.from({ length: MAX_VOXEL_LIGHTS }, () => zero.clone()),
    },
  };
}

const VOXEL_VERT = /* glsl */`
  attribute float aGlow;
  varying vec3 vColor;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vUv;
  varying float vGlow;
  varying float vViewDist;

  void main() {
    vColor = instanceColor;
    vGlow = aGlow;
    vUv = uv;
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vec3 imN = mat3(instanceMatrix) * normal;
    vWorldNormal = normalize(mat3(modelMatrix) * imN);
    vec4 mv = viewMatrix * wp;
    vViewDist = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const VOXEL_FRAG = /* glsl */`
  precision highp float;
  uniform vec3 uKeyDir;
  uniform vec3 uKeyColor;
  uniform vec3 uAmbTop;
  uniform vec3 uAmbBot;
  uniform vec4 uLightPos[${MAX_VOXEL_LIGHTS}];
  uniform vec3 uLightCol[${MAX_VOXEL_LIGHTS}];
  uniform float uNightGlow;
  uniform float uFlash;
  uniform float uStorm;
  uniform float uTime;
  varying vec3 vColor;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vUv;
  varying float vGlow;
  varying float vViewDist;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 base = vColor;
    // Subtle voxel bevel: darken near the borders of each face, brighten the crown.
    vec2 e = min(vUv, 1.0 - vUv);
    float edge = smoothstep(0.0, 0.075, min(e.x, e.y));
    float bevel = mix(0.70, 1.0, edge);

    float hemi = N.y * 0.5 + 0.5;
    vec3 amb = mix(uAmbBot, uAmbTop, hemi);
    float ndl = max(dot(N, uKeyDir), 0.0);
    float wrap = clamp(dot(N, uKeyDir) * 0.5 + 0.5, 0.0, 1.0);
    vec3 lit = base * (amb * 0.92 + uKeyColor * (ndl * 0.82 + wrap * wrap * 0.10));

    for (int i = 0; i < ${MAX_VOXEL_LIGHTS}; i++) {
      vec3 toL = uLightPos[i].xyz - vWorldPos;
      float d2 = dot(toL, toL);
      float att = 1.0 / (1.0 + uLightPos[i].w * d2);
      float nl = max(dot(N, normalize(toL)), 0.0);
      lit += base * uLightCol[i] * (nl * 0.85 + 0.15) * att;
    }

    lit *= bevel;

    // Emissive voxels (windows, lanterns, gold, runes): stronger at night/storm.
    float g = vGlow * (0.42 + uNightGlow * 1.15);
    lit += base * g * 1.9 + vec3(1.0, 0.72, 0.36) * g * 0.22;

    // Lightning flash washes everything in cold light.
    lit += (base * 0.85 + vec3(0.045, 0.055, 0.085)) * vec3(0.74, 0.84, 1.0) * uFlash * (0.35 + 0.45 * max(N.y, 0.0));

    // Distance haze inside the bottle keeps the far end soft.
    float haze = smoothstep(8.0, 16.0, vViewDist) * 0.14;
    lit = mix(lit, mix(uAmbTop, vec3(0.10, 0.14, 0.22), 0.5), haze);

    gl_FragColor = vec4(lit, 1.0);
    #include <colorspace_fragment>
  }
`;

export function createVoxelMaterial(shared) {
  return new THREE.ShaderMaterial({
    uniforms: shared,
    vertexShader: VOXEL_VERT,
    fragmentShader: VOXEL_FRAG,
  });
}

// Clouds: same geometry pipeline, softer / self-lit shading + storm darkening.
const CLOUD_VERT = /* glsl */`
  attribute float aGlow;
  varying vec3 vColor;
  varying vec3 vWorldNormal;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vColor = instanceColor;
    vUv = uv;
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * (mat3(instanceMatrix) * normal));
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const CLOUD_FRAG = /* glsl */`
  precision highp float;
  uniform vec3 uCloudTop;
  uniform vec3 uCloudBottom;
  uniform vec3 uCloudFlash;
  uniform float uFlash;
  uniform float uStorm;
  uniform float uNightGlow;
  uniform vec3 uKeyDir;
  varying vec3 vColor;
  varying vec3 vWorldNormal;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vec3 N = normalize(vWorldNormal);
    vec2 e = min(vUv, 1.0 - vUv);
    float edge = smoothstep(0.0, 0.10, min(e.x, e.y));
    float bevel = mix(0.80, 1.0, edge);
    float up = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    float ndl = max(dot(N, uKeyDir), 0.0);
    vec3 lit = vColor * mix(uCloudBottom, uCloudTop, smoothstep(0.15, 0.95, up + ndl * 0.25));
    lit *= bevel;
    // warm rim on sun-facing sides
    lit += vColor * vec3(1.0, 0.66, 0.36) * ndl * 0.10;
    // lightning glow inside clouds
    lit += vec3(0.72, 0.82, 1.0) * uCloudFlash * (0.45 + 0.6 * uFlash);
    gl_FragColor = vec4(lit, 1.0);
    #include <colorspace_fragment>
  }
`;
export function createCloudMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uCloudTop: { value: new THREE.Color(1, 1, 1) },
      uCloudBottom: { value: new THREE.Color(0.6, 0.65, 0.8) },
      uCloudFlash: { value: new THREE.Color(0, 0, 0) },
      uFlash: { value: 0 },
      uStorm: { value: 0 },
      uNightGlow: { value: 0 },
      uKeyDir: { value: new THREE.Vector3(0.3, 0.8, 0.4).normalize() },
    },
    vertexShader: CLOUD_VERT,
    fragmentShader: CLOUD_FRAG,
  });
}

// --- Small helpers ---------------------------------------------------------
export function makeGlowTexture(size = 128, stops) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const s = stops || [
    [0, 'rgba(255,255,255,1)'],
    [0.18, 'rgba(255,255,255,0.85)'],
    [0.45, 'rgba(255,255,255,0.28)'],
    [1, 'rgba(255,255,255,0)'],
  ];
  for (const [p, col] of s) grad.addColorStop(p, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Soft additive glow sprite (shared texture created lazily).
let _glowTex = null;
export function getGlowTexture() {
  if (!_glowTex) _glowTex = makeGlowTexture(128);
  return _glowTex;
}
export function makeGlowSprite(color = 0xffc27a, scale = 1.0, opacity = 0.7, order = 900) {
  const mat = new THREE.SpriteMaterial({
    map: getGlowTexture(),
    color: new THREE.Color(color),
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });
  const s = new THREE.Sprite(mat);
  s.scale.setScalar(scale);
  s.renderOrder = order;
  s.userData.baseOpacity = opacity;
  return s;
}
