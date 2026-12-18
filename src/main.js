// 瓶中沧海 · Sea in a Bottle — orchestrator
// Single-file Three.js voxel diorama: glass bottle, GPU ocean, coral island, three-masted
// ship with buoyancy, living sky (day/night), storm, gulls, whale, fish & treasure.
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { createSharedUniforms, createVoxelMaterial, clamp, damp, lerp, smoothstep } from './voxel.js';
import { createSky, computeSkyLook, phaseInfo, createLook } from './sky.js';
import { createWater } from './water.js';
import { createBottleShell } from './bottle.js';
import { createIsland } from './island.js';
import { createShip } from './ship.js';
import { createLife } from './life.js';
import { createRoom } from './room.js';

const params = new URLSearchParams(location.search);
const CAPTURE = params.has('capture');
const rootEl = document.documentElement;
if (CAPTURE) rootEl.classList.add('capture');

// ---------------------------------------------------------------------------
// Renderer / camera
// ---------------------------------------------------------------------------
const canvas = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: CAPTURE });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
let pixelRatio = CAPTURE ? 1 : Math.min(window.devicePixelRatio || 1, 2);
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight, false);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0807);
const camera = new THREE.PerspectiveCamera(33.5, window.innerWidth / window.innerHeight, 0.1, 140);
camera.layers.enableAll?.();

const HOME = { az: 23, el: 18, dist: 13.0, fov: 33.5, target: new THREE.Vector3(0, 2.72, 0) };
const cam = { az: HOME.az, el: HOME.el, dist: HOME.dist, fov: HOME.fov, target: HOME.target.clone() };
const goal = { az: HOME.az, el: HOME.el, dist: HOME.dist, fov: HOME.fov };
const EL_MIN = 6.5, EL_MAX = 64, DIST_MIN = 7.2, DIST_MAX = 17.8;

function applyCamera() {
  const az = cam.az * Math.PI / 180, el = cam.el * Math.PI / 180;
  const ce = Math.cos(el);
  camera.position.set(
    cam.target.x + Math.sin(az) * ce * cam.dist,
    cam.target.y + Math.sin(el) * cam.dist,
    cam.target.z + Math.cos(az) * ce * cam.dist,
  );
  camera.lookAt(cam.target);
  if (Math.abs(camera.fov - cam.fov) > 1e-4) { camera.fov = cam.fov; camera.updateProjectionMatrix(); }
}

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------
let roomRef = null;
try {
  roomRef = createRoom(scene, { renderer, capture: CAPTURE });
  if (roomRef?.group) scene.add(roomRef.group);
} catch (e) {
  console.warn('[room] unavailable:', e);
}

const interiorRoot = new THREE.Group();
interiorRoot.name = 'interior';
interiorRoot.position.set(CONFIG.bottleWorldX, CONFIG.bottleWorldY, 0);
scene.add(interiorRoot);

const shared = createSharedUniforms();
const voxelMat = createVoxelMaterial(shared);
const sky = createSky(interiorRoot, { tod: 0.735 });
const water = createWater(interiorRoot);
const bottle = createBottleShell(voxelMat);
scene.add(bottle.group);
const island = createIsland(interiorRoot, voxelMat);
const ship = createShip(interiorRoot, voxelMat);
const life = createLife(interiorRoot, voxelMat, island, ship);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  simTime: 0,
  waveTime: 0,
  tod: 0.735,
  speed: 4,
  weather: 0,
  storm: 0,
  stormHeld: false,
  flash: 0,
  lightningCooldown: 1.6,
  strikeTime: -10,
  strikeSeed: 1,
  strikeCount: 0,
  dayLen: 240, // seconds per full day at ×1
  stormCharge: 0,
};
const look = createLook();

function stormRand(seed) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function updateFrame(dt) {
  state.simTime += dt;
  state.waveTime += dt * (1 + state.storm * 0.25);
  if (!CAPTURE) {
    state.tod = (state.tod + dt * state.speed / state.dayLen) % 1;
    state.storm = damp(state.storm, state.stormHeld ? 1 : 0, state.stormHeld ? 5.0 : 2.0, dt);
  }
  // deterministic lightning scheduler (matches capture timeline / audio cues)
  if (state.storm > 0.32) {
    state.lightningCooldown -= dt;
    if (state.lightningCooldown <= 0) {
      state.strikeTime = state.simTime;
      state.strikeCount++;
      state.lightningCooldown = 1.15 + 1.55 * stormRand(state.strikeCount * 7.31 + 1.3);
    }
  }
  const age = state.simTime - state.strikeTime;
  state.flash = (state.storm > 0.25 && age >= 0 && age < 0.55)
    ? clamp((Math.exp(-age * 13) * 0.95 + 0.75 * Math.exp(-Math.pow((age - 0.13) / 0.04, 2)) + 0.5 * Math.exp(-Math.pow((age - 0.27) / 0.06, 2))) * state.storm, 0, 1.3)
    : 0;

  // interactive camera (smooth + idle auto-orbit + inertia)
  if (!CAPTURE) updateInteractiveCamera(dt);

  sky.update({ time: state.simTime, tod: state.tod, storm: state.storm, flash: state.flash, dt });
  const light = sky.light, lk = sky.look;

  shared.uTime.value = state.simTime;
  shared.uKeyDir.value.copy(light.keyDir);
  shared.uKeyColor.value.copy(light.keyColor);
  shared.uAmbTop.value.copy(light.ambTop);
  shared.uAmbBot.value.copy(light.ambBot);
  shared.uNightGlow.value = 0.12 + lk.night * 1.15 + state.storm * 0.28;
  shared.uFlash.value = state.flash;
  shared.uStorm.value = state.storm;

  ship.update({ time: state.simTime, dt, waveTime: state.waveTime, storm: state.storm, night: lk.night });
  life.update({
    time: state.simTime, dt, waveTime: state.waveTime, storm: state.storm, night: lk.night,
    flash: state.flash, simTime: state.simTime, strikeTime: state.strikeTime, strikeSeed: state.strikeCount,
  });
  water.update({
    time: state.simTime, waveTime: state.waveTime, storm: state.storm, look: lk, light, flash: state.flash, night: lk.night,
    whale: life.whale,
  });
  island.update({ time: state.simTime, waveTime: state.waveTime, storm: state.storm, night: lk.night, flash: state.flash, look: lk });

  // point lights for the voxel shader (world space, 6 slots)
  const nightW = clamp(lk.night * 1.1, 0, 1);
  for (let i = 0; i < 5; i++) {
    let src = island.lightSources[i];
    if (i === 3) src = { local: ship.lightLocal, color: new THREE.Color('#ffbf68'), day: 0.5, night: 1.45, radius: 1.5, kind: 'shiplight' };
    if (!src) continue;
    let power = lerp(src.day, src.night, nightW);
    if (src.kind === 'treasure') power *= 0.9 + 0.12 * Math.sin(state.simTime * 2.1);
    if (src.kind === 'lighthouse' || src.kind === 'window' || src.kind === 'dock' || src.kind === 'shiplight') power *= 0.95 + 0.05 * Math.sin(state.simTime * 9.0 + i);
    if (src.kind === 'shiplight') power *= 1.2;
    shared.uLightPos.value[i].set(src.local.x + interiorRoot.position.x, src.local.y + interiorRoot.position.y, src.local.z + interiorRoot.position.z, 2.6 / src.radius);
    shared.uLightCol.value[i].copy(src.color).multiplyScalar(power * 1.15);
  }
  for (let i = 5; i < 6; i++) { shared.uLightCol.value[i].setRGB(0, 0, 0); shared.uLightPos.value[i].set(0, -99, 0, 1); }

  // glass bottle shell sways on its cradle while the interior water stays world-horizontal
  const sway = state.storm * (Math.sin(state.simTime * 3.1) * 0.085 + Math.sin(state.simTime * 5.7 + 1.0) * 0.025);
  bottle.group.rotation.x = sway;
  bottle.group.rotation.z = state.storm * 0.008 * Math.sin(state.simTime * 2.3 + 0.6);
  bottle.update({ time: state.simTime, storm: state.storm, night: lk.night, flash: state.flash });

  if (roomRef?.update) roomRef.update({ dt, time: state.simTime, storm: state.storm, flash: state.flash, tod: state.tod });
  applyCamera();
}

// ---------------------------------------------------------------------------
// Interactive camera & input
// ---------------------------------------------------------------------------
let idleTime = 99;
let autoBlend = 1;
let spinAz = 0, spinEl = 0;
let lastInteraction = 0;
const pointers = new Map();
let pinchDist = 0;
let dragging = false;
let lastX = 0, lastY = 0, lastMoveT = 0;

function markInteract() {
  idleTime = 0;
  autoBlend = 0;
  lastInteraction = performance.now();
}
function updateInteractiveCamera(dt) {
  idleTime += dt;
  if (!dragging) {
    // inertia
    goal.az += spinAz * dt;
    goal.el = clamp(goal.el + spinEl * dt, EL_MIN, EL_MAX);
    spinAz *= Math.exp(-4.2 * dt);
    spinEl *= Math.exp(-4.8 * dt);
    // idle auto orbit resumes gently
    if (idleTime > 2.8) {
      autoBlend = damp(autoBlend, 1, 1.4, dt);
      goal.az += 1.55 * autoBlend * dt;
    }
  }
  goal.el = clamp(goal.el, EL_MIN, EL_MAX);
  goal.dist = clamp(goal.dist, DIST_MIN, DIST_MAX);
  const k = 1 - Math.exp(-10 * dt);
  cam.az = damp(cam.az, goal.az, 10, dt);
  cam.el = damp(cam.el, goal.el, 10, dt);
  cam.dist = damp(cam.dist, goal.dist, 8, dt);
  cam.fov = HOME.fov;
  cam.target.copy(HOME.target);
}

function onPointerDown(e) {
  if (CAPTURE) return;
  if (e.target !== canvas) return;
  canvas.setPointerCapture?.(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  markInteract();
  if (pointers.size === 1) {
    dragging = true;
    lastX = e.clientX; lastY = e.clientY; lastMoveT = performance.now();
    spinAz = 0; spinEl = 0;
    canvas.classList.add('dragging');
  } else if (pointers.size === 2) {
    dragging = false;
    spinAz = spinEl = 0;
    const pts = [...pointers.values()];
    pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }
}
function onPointerMove(e) {
  if (CAPTURE) return;
  if (!pointers.has(e.pointerId)) return;
  const prev = pointers.get(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  markInteract();
  if (pointers.size === 1 && dragging) {
    const now = performance.now();
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    const dtm = Math.max(0.008, (now - lastMoveT) / 1000);
    goal.az -= dx * 0.19;
    goal.el = clamp(goal.el + dy * 0.15, EL_MIN, EL_MAX);
    spinAz = clamp(-(dx * 0.19) / dtm, -78, 78);
    spinEl = clamp((dy * 0.15) / dtm, -48, 48);
    lastX = e.clientX; lastY = e.clientY; lastMoveT = now;
  } else if (pointers.size === 2) {
    const pts = [...pointers.values()];
    const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (pinchDist > 0 && d > 0) {
      goal.dist = clamp(goal.dist * (pinchDist / d), DIST_MIN, DIST_MAX);
    }
    pinchDist = d;
  }
}
function onPointerUp(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (pointers.size === 0) {
    dragging = false;
    canvas.classList.remove('dragging');
    // stale spin dies if held still before release
    if (performance.now() - lastMoveT > 90) { spinAz = 0; spinEl = 0; }
    markInteract();
  } else if (pointers.size === 1) {
    const p = [...pointers.values()][0];
    dragging = true; lastX = p.x; lastY = p.y; lastMoveT = performance.now();
    spinAz = spinEl = 0;
  }
}
function onWheel(e) {
  if (CAPTURE) return;
  e.preventDefault();
  markInteract();
  let d = e.deltaY;
  if (e.deltaMode === 1) d *= 18; else if (e.deltaMode === 2) d *= 240;
  goal.dist = clamp(goal.dist * Math.exp(d * 0.00105), DIST_MIN, DIST_MAX);
}
function resetView() {
  if (CAPTURE) return;
  goal.az = HOME.az; goal.el = HOME.el; goal.dist = HOME.dist;
  spinAz = spinEl = 0;
  idleTime = 0; autoBlend = 0;
}
canvas.addEventListener('pointerdown', onPointerDown);
canvas.addEventListener('pointermove', onPointerMove);
canvas.addEventListener('pointerup', onPointerUp);
canvas.addEventListener('pointercancel', onPointerUp);
canvas.addEventListener('wheel', onWheel, { passive: false });
canvas.addEventListener('dblclick', resetView);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// keyboard: hold Space = storm; 1/2/3/4 = ×1/×4/×12/pause; H = toggle HUD; R = reset view
let stormBtnHeld = false;
window.addEventListener('keydown', (e) => {
  if (CAPTURE) return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (!state.stormHeld) { state.stormHeld = true; stormBtn.classList.add('pressed'); }
  } else if (e.key === '1') setSpeed(1);
  else if (e.key === '2') setSpeed(4);
  else if (e.key === '3') setSpeed(12);
  else if (e.key === '4') setSpeed(0);
  else if (e.key === 'h' || e.key === 'H') { toggleHud(); }
  else if (e.key === 'r' || e.key === 'R') resetView();
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space' && !CAPTURE) {
    state.stormHeld = false;
    if (!stormBtnHeld) stormBtn.classList.remove('pressed');
  }
});
window.addEventListener('blur', () => {
  state.stormHeld = false; stormBtnHeld = false; stormBtn?.classList.remove('pressed');
  pointers.clear(); dragging = false; canvas.classList.remove('dragging');
});

// ---------------------------------------------------------------------------
// HUD DOM
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const ui = {
  hud: $('hud'), chrono: document.querySelector('.chrono'), phaseCn: $('phaseCn'), phaseEn: $('phaseEn'), clock: $('clock'),
  chronoFill: $('chronoFill'), chronoDot: $('chronoDot'), iconSun: $('iconSun'), iconMoon: $('iconMoon'),
  stormBadge: $('stormBadge'), stormBadgeFill: $('stormBadgeFill'), stormBtn: $('stormBtn'), stormCharge: $('stormCharge'),
  flashTint: $('flashTint'), stormTint: $('stormTint'), fps: $('fps'), metaVox: $('metaVox'),
  speedBtns: [...document.querySelectorAll('#speedSeg button')],
  cine: $('cine'), cineInfo: $('cineInfo'), cinePhaseCn: $('cinePhaseCn'), cinePhaseEn: $('cinePhaseEn'), cineClock: $('cineClock'),
  cinePhaseDot: $('cinePhaseDot'), cineSpeed: $('cineSpeed'), cineStorm: $('cineStorm'), cineCaptionText: $('cineCaptionText'),
  loader: $('loader'),
};
const stormBtn = ui.stormBtn;
let hudVisible = !CAPTURE;
let lastHudSig = '';
let lastCineTod = -999;

// count instanced voxels for the corner meta
let totalVoxels = 0;
interiorRoot.updateMatrixWorld(true);
scene.traverse((o) => {
  if (o.isInstancedMesh && (o.name.startsWith('island') || o.name === 'cork' || o.name === 'wax-seal' || o.name.includes('ship') || o.name.startsWith('sail') || o.name === 'dinghy' || o.name.includes('flag') || o.name === 'whale' || o.name === 'fish' || o.name === 'gulls' || o.name === 'buoys' || o.name === 'crab' || o.name === 'voxel-wave-columns')) {
    if (o.name !== 'voxel-wave-columns') totalVoxels += o.count;
  }
});
if (ui.metaVox) ui.metaVox.textContent = `${totalVoxels.toLocaleString('en-US')} VOXELS · INSTANCED`;

function setSpeed(x) {
  state.speed = +x || 0;
  if (ui.speedBtns) ui.speedBtns.forEach((b) => b.classList.toggle('active', +b.dataset.speed === state.speed));
  if (!CAPTURE) markInteract();
}
if (ui.speedBtns) {
  ui.speedBtns.forEach((b) => b.addEventListener('click', () => { setSpeed(+b.dataset.speed); b.blur(); }));
}
if (stormBtn) {
  stormBtn.addEventListener('pointerdown', (e) => {
    if (CAPTURE) return;
    e.preventDefault();
    stormBtn.setPointerCapture?.(e.pointerId);
    stormBtnHeld = true;
    state.stormHeld = true;
    stormBtn.classList.add('pressed');
    markInteract();
  });
  const endHold = () => {
    if (!stormBtnHeld) return;
    stormBtnHeld = false;
    state.stormHeld = false;
    stormBtn.classList.remove('pressed');
  };
  stormBtn.addEventListener('pointerup', endHold);
  stormBtn.addEventListener('pointercancel', endHold);
  stormBtn.addEventListener('lostpointercapture', endHold);
  stormBtn.addEventListener('contextmenu', (e) => e.preventDefault());
  stormBtn.addEventListener('keydown', (e) => { if (e.code === 'Space' || e.code === 'Enter') e.preventDefault(); });
}

function updateHudDom() {
  const p = phaseInfo(state.tod);
  const storm = state.storm;
  // colour-grade flashes (both HUD & cinematic)
  ui.flashTint.style.opacity = String(clamp(state.flash * 0.95, 0, 1));
  document.body.classList.toggle('stormy', storm > 0.05);
  if (CAPTURE && overlayState.mode !== 'cinematic') {
    // capture with HUD visible: don't light up DOM overlays unless HUD shown
  }
  // --- cinematic overlay dynamic bits ---
  if (CAPTURE && overlayState.mode === 'cinematic') {
    if (Math.abs(state.tod - lastCineTod) > 0.0004 || ui.cinePhaseCn.textContent !== p.label) {
      lastCineTod = state.tod;
      ui.cinePhaseCn.textContent = p.label;
      ui.cinePhaseEn.textContent = p.en;
      ui.cineClock.textContent = p.clock;
      ui.cinePhaseDot.classList.toggle('moon', state.storm > 0.55 ? true : (p.label === '子夜' || p.label === '黎明') && p.label !== '黄昏' ? true : p.label === '子夜');
    }
  }
  // --- interactive HUD ---
  const sig = `${p.label}|${p.clock}|${state.speed}|${storm > 0.05 ? 1 : 0}|${Math.round(state.tod * 400)}|${Math.round(storm * 40)}`;
  if (!CAPTURE || hudVisible) {
    if (sig !== lastHudSig) {
      lastHudSig = sig;
      ui.phaseCn.textContent = p.label;
      ui.phaseEn.textContent = p.en;
      ui.clock.textContent = p.clock;
      const nightMode = (p.label === '子夜') || (state.tod > 0.84) || (state.tod < 0.19);
      ui.chrono.classList.toggle('night', nightMode);
      const pct = clamp(state.tod, 0, 1) * 100;
      ui.chronoFill.style.width = `${pct}%`;
      ui.chronoDot.style.left = `${pct}%`;
      ui.stormBadgeFill.style.width = `${clamp(storm * 100, 0, 100)}%`;
      ui.stormCharge.style.width = `${clamp(storm * 100, 0, 100)}%`;
      ui.cineCaptionText.textContent = overlayState.caption || '';
    }
  }
}

// ---------------------------------------------------------------------------
// Cinematic overlay (offline capture)
// ---------------------------------------------------------------------------
const overlayState = { mode: 'none', title: false, titleAlpha: 0, caption: null, captionAlpha: 0, phase: false, speed: null, storm: false, letterbox: false };
function applyOverlay(obj) {
  if (obj) Object.assign(overlayState, obj);
  const o = overlayState;
  const on = CAPTURE && o.mode === 'cinematic';
  ui.cine.classList.toggle('show', on);
  if (!on) return;
  ui.cine.classList.toggle('show-letterbox', !!o.letterbox);
  const ta = o.title ? clamp(o.titleAlpha === undefined ? 1 : +o.titleAlpha, 0, 1) : 0;
  const ca = o.caption ? clamp(o.captionAlpha === undefined ? 1 : +o.captionAlpha, 0, 1) : 0;
  ui.cine.style.setProperty('--ta', ta.toFixed(3));
  ui.cine.style.setProperty('--ca', ca.toFixed(3));
  ui.cineCaptionText.textContent = o.caption || '';
  const hasSpeed = o.speed !== null && o.speed !== undefined && o.speed !== '';
  const showInfo = !!(o.phase || hasSpeed || o.storm);
  ui.cineInfo.classList.toggle('on', showInfo);
  for (const el of [ui.cinePhaseDot, ui.cinePhaseCn, ui.cinePhaseEn, ui.cineClock]) el.style.display = o.phase ? '' : 'none';
  ui.cineSpeed.classList.toggle('on', hasSpeed);
  ui.cineSpeed.textContent = hasSpeed ? String(o.speed) : '';
  ui.cineStorm.classList.toggle('on', !!o.storm);
  lastCineTod = -999;
  updateHudDom();
}

function toggleHud() {
  if (CAPTURE) return;
  hudVisible = !hudVisible;
  rootEl.classList.toggle('hud-hidden', !hudVisible);
}

// ---------------------------------------------------------------------------
// Public API (interactive + deterministic offline capture)
// ---------------------------------------------------------------------------
const SEA = {
  ready: false,
  version: 1,
  readyPromise: null,
  setHud(v) {
    hudVisible = !!v;
    rootEl.classList.toggle('show-hud', hudVisible);
  },
  setOverlay(obj) { applyOverlay(obj || {}); },
  setCamera(c) {
    if (!c) return;
    if (c.az !== undefined) { cam.az = +c.az; goal.az = +c.az; }
    if (c.el !== undefined) { cam.el = +c.el; goal.el = +c.el; }
    if (c.dist !== undefined) { cam.dist = +c.dist; goal.dist = +c.dist; }
    if (c.fov !== undefined) { cam.fov = +c.fov; }
    if (c.target) cam.target.set(+c.target[0], +c.target[1], +c.target[2]);
    applyCamera();
  },
  setTimeOfDay(v) { state.tod = ((+v % 1) + 1) % 1; },
  setSpeed(x) { setSpeed(x); },
  setWeather(w) {
    state.weather = clamp(+w, 0, 1);
    if (CAPTURE) state.storm = state.weather;
  },
  step(dt) {
    updateFrame(Math.max(0, +dt || 0));
    updateHudDom();
    renderer.render(scene, camera);
  },
  render() {
    updateHudDom();
    renderer.render(scene, camera);
  },
  getState() {
    const p = phaseInfo(state.tod);
    return {
      time: state.simTime, tod: state.tod, clock: p.clock, phase: p.label, phaseEn: p.en,
      speed: state.speed, weather: state.weather, storm: state.storm, flash: state.flash,
      camera: { az: cam.az, el: cam.el, dist: cam.dist, fov: cam.fov, target: cam.target.toArray() },
      whale: { inBreach: life.whaleSim.inBreach, bt: +life.whaleSim.bt.toFixed(3), foam: +life.whale.foam.toFixed(3) },
      lightning: { strikeCount: state.strikeCount, flash: state.flash },
    };
  },
};
window.__SEA__ = SEA;

// debug hook (QA / inspection; harmless in production)
SEA._debug = { scene, sky, water, bottle, island, ship, life, room: roomRef, renderer, camera, shared, state, cam, goal, updateFrame };
SEA._debug.sceneRefs = { scene, camera, renderer };

// ---------------------------------------------------------------------------
// Resize & boot
// ---------------------------------------------------------------------------
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

updateFrame(0);
updateHudDom();
renderer.render(scene, camera);
document.body.classList.add('ready');
SEA.ready = true;
SEA.readyPromise = Promise.resolve(SEA);
window.dispatchEvent(new CustomEvent('__SEA_READY__', { detail: SEA }));

if (!CAPTURE) {
  let last = performance.now();
  let fpsSmooth = 60, fpsCheckT = 0, frames = 0, dprReduced = 0;
  function loop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    updateFrame(dt);
    updateHudDom();
    renderer.render(scene, camera);
    // live FPS + adaptive resolution if needed
    frames++;
    fpsSmooth = fpsSmooth * 0.94 + (1 / dt) * 0.06;
    fpsCheckT += dt;
    if (fpsCheckT > 1.2) {
      fpsCheckT = 0;
      if (ui.fps) ui.fps.textContent = String(Math.round(clamp(fpsSmooth, 1, 144)));
      if (fpsSmooth < 46 && dprReduced < 2 && pixelRatio > 1.01) {
        pixelRatio = Math.max(1, pixelRatio - 0.35);
        dprReduced++;
        resize();
      }
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}
