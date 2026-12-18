#!/usr/bin/env node
// scripts/shot.mjs — QA screenshot CLI + capture-channel benchmark for "瓶中沧海 · Sea in a Bottle".
//
// Modes
//   1) Single state:
//      node scripts/shot.mjs --out shots/cap-test.png --w 1600 --h 900 \
//        --camera '{"az":22,"el":20,"dist":13.5}' --tod 0.76 --speed 1 --weather 0 \
//        --steps 1 --dt 0.033 --hud 0 --overlay none
//   2) Film-timeline keyframes (uses scripts/render-video.mjs TIMELINE):
//      node scripts/shot.mjs --timeline                         # default QA times -> shots/cap-tl-*.png
//      node scripts/shot.mjs --timeline --times 4.6,12.2,21.4,30.8 --out-dir shots
//      node scripts/shot.mjs --timeline --start 24 --end 36 --count 6
//      node scripts/shot.mjs --timeline --times 28.4 --exact    # advance sim frame-by-frame to match film
//   3) Batch matrix from JSON file (or inline JSON):
//      node scripts/shot.mjs --matrix shots-states.json --out-dir shots
//      JSON: { "common": {"w":1600,"h":900,"hud":false,"overlay":"none"},
//              "shots": [ {"name":"dusk","camera":{"az":24,"el":16,"dist":13},"tod":0.76},
//                         {"name":"storm","camera":{"az":-10,"el":10,"dist":9.5},"tod":0.95,"weather":1,"steps":60,"overlay":"cinematic"} ] }
//      or a bare array of shot objects. Shot fields: name, camera, tod, speed, weather, steps, dt, hud, overlay, render, ...
//   4) Screenshot channel benchmark:
//      node scripts/shot.mjs --bench --bench-iters 8
//      node scripts/shot.mjs --bench --url /tmp/sea-test/index.html --w 1920 --h 1080
//
// Common options:
//   --url <url|path> | --file <path>   target page (default: project index.html; ?capture=1 added)
//   --query "k=v&k2=v2"                extra query params
//   --w N --h N --dpr N                viewport (single/matrix default 1600x900; timeline/bench default 1920x1080; dpr 1)
//   --camera JSON | --az --el --dist --fov
//   --tod V --speed V --weather V --hud 0|1 --overlay none|cinematic|<json>
//   --steps N --dt S                   default steps=1, dt=1/30 (steps=0 + no render => calls render())
//   --state JSON                       raw state object merged last
//   --out FILE                         single mode output (default shots/cap-shot.png)
//   --out-dir DIR --prefix P           matrix/timeline output dir & filename prefix (default shots/, cap-)
//   --times "t1,t2,..." | --count N    timeline sample times
//   --channel NAME                     cdp-fast | cdp | playwright | cdp-jpeg | playwright-jpeg | canvas-png
//   --timeout MS                       ready timeout (default 120000)
//   --json                             print machine-readable result
//   --quiet
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve, extname } from 'node:path';
import {
  launchCapturePage, applyState, captureFrame, captureToFile, benchmarkCapture, parseArgs,
  toNum, toBool, toJson, normalizeOverlay, ensureDir, clamp, round, ROOT, imageInfo, getState,
} from './lib-capture.mjs';
import { TIMELINE, sampleTimeline, frameStateAt, QA_TIMES } from './render-video.mjs';

function printHelp() {
  const header = readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 40).map((l) => l.replace(/^\/\/ ?/, '')).join('\n');
  console.log(header);
}

function safeName(name) {
  let s = String(name ?? 'shot').trim().replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'shot';
  if (!/\.(png|jpe?g|webp)$/i.test(s)) s += '.png';
  return s;
}

function cameraFromArgs(args, base) {
  const camera = { ...(base || {}) };
  if (args.camera !== undefined) {
    const c = toJson(args.camera, 'camera');
    if (typeof c === 'string') {
      // Allow shorthand "az,el,dist[,fov]"
      const parts = c.split(',').map(Number);
      if (parts.every(Number.isFinite)) { camera.az = parts[0]; camera.el = parts[1]; camera.dist = parts[2]; if (parts[3] !== undefined) camera.fov = parts[3]; }
    } else if (c && typeof c === 'object') Object.assign(camera, c);
  }
  if (args.az !== undefined) camera.az = toNum(args.az);
  if (args.el !== undefined) camera.el = toNum(args.el);
  if (args.dist !== undefined) camera.dist = toNum(args.dist);
  if (args.fov !== undefined) camera.fov = toNum(args.fov);
  return Object.keys(camera).length ? camera : undefined;
}

/** Build a page state from CLI flags (used for single mode & bench). */
function stateFromArgs(args) {
  const s = {};
  if (args.hud !== undefined) s.hud = toBool(args.hud, false);
  if (args.overlay !== undefined) s.overlay = normalizeOverlay(args.overlay);
  const camera = cameraFromArgs(args);
  if (camera) s.camera = camera;
  if (args.tod !== undefined) s.tod = toNum(args.tod);
  if (args.speed !== undefined) s.speed = toNum(args.speed);
  if (args.weather !== undefined) s.weather = toNum(args.weather);
  if (args.steps !== undefined) s.steps = Math.max(0, Math.round(toNum(args.steps, 1)));
  if (args.dt !== undefined) s.dt = toNum(args.dt, 1 / 30);
  if (args.render !== undefined) s.render = toBool(args.render, false);
  const raw = toJson(args.state, 'state');
  if (raw && typeof raw === 'object') Object.assign(s, raw);
  if (s.steps === undefined) s.steps = args.render !== undefined ? 0 : 1;
  if (s.steps > 0 && s.dt === undefined) s.dt = 1 / 30;
  if (s.steps === 0 && s.render === undefined) s.render = true;
  return s;
}

/** Normalize a matrix shot entry (handles overlay shorthand, scalar-only entries). */
function normalizeShot(raw, defaults, common) {
  const shot = { ...raw };
  const name = shot.name || shot.id || 'shot';
  delete shot.name; delete shot.id;
  const merged = { ...defaults, ...common, ...shot };
  if (merged.overlay !== undefined) merged.overlay = normalizeOverlay(merged.overlay);
  if (merged.camera && typeof merged.camera === 'string') {
    const parts = merged.camera.split(',').map(Number);
    if (parts.every(Number.isFinite)) merged.camera = { az: parts[0], el: parts[1], dist: parts[2], ...(parts[3] !== undefined ? { fov: parts[3] } : {}) };
  }
  if (merged.steps === undefined) merged.steps = 1;
  if (merged.steps > 0 && merged.dt === undefined) merged.dt = 1 / 30;
  if (merged.steps === 0 && merged.render === undefined) merged.render = true;
  return { name, state: merged };
}

async function runSingle(args, cap, opts) {
  const state = stateFromArgs(args);
  const out = resolve(args.out || join(ROOT, 'shots/cap-shot.png'));
  ensureDir(dirname(out));
  const t0 = performance.now();
  const missing = await applyState(cap, state);
  const buf = await captureFrame(cap, { channel: opts.channel, quality: opts.quality });
  writeFileSync(out, buf);
  const ms = performance.now() - t0;
  const info = imageInfo(buf);
  if (!args.quiet) {
    console.log(`[shot] ${out}  ${info.format} ${info.width || '?'}x${info.height || '?'} ${(buf.length / 1024).toFixed(0)}KB  ${ms.toFixed(0)}ms`);
    if (cap.warnings.length) console.log(`[shot] warnings: ${cap.warnings.join('; ')}`);
  }
  return { out, ms: round(ms, 1), ...info, state, missing, warnings: cap.warnings };
}

async function runMatrix(args, cap, opts) {
  const src = args.matrix;
  if (!src || src === true) throw new Error('--matrix needs a JSON file path or inline JSON');
  let spec;
  const looksJson = String(src).trim().startsWith('{') || String(src).trim().startsWith('[');
  if (looksJson) spec = JSON.parse(src);
  else {
    const p = resolve(ROOT, String(src));
    if (!existsSync(p)) throw new Error(`matrix file not found: ${p}`);
    spec = JSON.parse(readFileSync(p, 'utf8'));
  }
  const common = { ...(spec.common || {}) };
  for (const k of ['w', 'width', 'h', 'height', 'dpr']) delete common[k];
  const shots = Array.isArray(spec) ? spec : (spec.shots || []);
  if (!shots.length) throw new Error('matrix contains no shots');
  const defaults = { hud: false, overlay: { mode: 'none' }, steps: 1, dt: 1 / 30 };
  const outDir = resolve(args['out-dir'] || join(ROOT, 'shots'));
  const prefix = args.prefix !== undefined ? String(args.prefix) : 'cap-';
  ensureDir(outDir);
  const results = [];
  for (let i = 0; i < shots.length; i++) {
    const { name, state } = normalizeShot(shots[i], defaults, common);
    const fname = `${prefix}${safeName(name || `shot-${String(i + 1).padStart(2, '0')}`)}`;
    const out = join(outDir, fname);
    const t0 = performance.now();
    const missing = await applyState(cap, state);
    const buf = await captureFrame(cap, { channel: opts.channel, quality: opts.quality });
    writeFileSync(out, buf);
    const ms = performance.now() - t0;
    const info = imageInfo(buf);
    results.push({ out, ms: round(ms, 1), ...info, missing });
    if (!args.quiet) console.log(`[shot] (${i + 1}/${shots.length}) ${name}: ${out}  ${info.width || '?'}x${info.height || '?'}  ${(buf.length / 1024).toFixed(0)}KB  ${ms.toFixed(0)}ms`);
  }
  return results;
}

async function runTimeline(args, cap, opts) {
  let times = [];
  if (args.times !== undefined && args.times !== true) {
    times = String(args.times).split(',').map((x) => Number(x.trim())).filter(Number.isFinite);
  } else if (args.count !== undefined) {
    const n = Math.max(1, Math.round(toNum(args.count, 8)));
    const a = clamp(toNum(args.start, 0), 0, TIMELINE.duration);
    const b = clamp(toNum(args.end, TIMELINE.duration), 0, TIMELINE.duration);
    for (let i = 0; i < n; i++) times.push(a + (b - a) * (n === 1 ? 0.5 : i / (n - 1)));
  } else {
    times = [...QA_TIMES];
    if (args.start !== undefined || args.end !== undefined) {
      const a = toNum(args.start, 0), b = toNum(args.end, TIMELINE.duration);
      times = times.filter((t) => t >= a && t <= b);
    }
  }
  times = times.map((t) => clamp(t, 0, TIMELINE.duration)).sort((a, b) => a - b);
  const fps = Math.round(toNum(args.fps, TIMELINE.fps));
  const dt = toNum(args.dt, 1 / fps);
  const outDir = resolve(args['out-dir'] || join(ROOT, 'shots'));
  const prefix = args.prefix !== undefined ? String(args.prefix) : 'cap-tl-';
  ensureDir(outDir);
  const exact = toBool(args.exact, false);
  const results = [];
  let simFrame = 0;
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const frameIndex = Math.round(t * fps);
    const t0 = performance.now();
    const sample = sampleTimeline(t);
    let state;
    if (exact) {
      // Advance the simulation frame-by-frame to match the film's sim time at t.
      while (simFrame < frameIndex) {
        const ts = simFrame / fps;
        const s = sampleTimeline(ts);
        await applyState(cap, { hud: false, overlay: { mode: 'none' }, camera: s.camera, weather: s.weather, speed: 0, tod: s.tod, steps: 1, dt });
        simFrame++;
      }
      state = frameStateAt(t, dt, sample);
      const missing = await applyState(cap, state);
      const buf = await captureFrame(cap, { channel: opts.channel, quality: opts.quality });
      results.push(await saveTimelineShot(outDir, prefix, i, t, buf, missing, performance.now() - t0, args, sample));
      simFrame++;
    } else {
      state = frameStateAt(t, dt, sample);
      if (args.steps !== undefined) state.steps = Math.max(1, Math.round(toNum(args.steps, 1)));
      const missing = await applyState(cap, state);
      const buf = await captureFrame(cap, { channel: opts.channel, quality: opts.quality });
      results.push(await saveTimelineShot(outDir, prefix, i, t, buf, missing, performance.now() - t0, args, sample));
    }
  }
  return results;
}

async function saveTimelineShot(outDir, prefix, i, t, buf, missing, ms, args, sample) {
  const stamp = t.toFixed(1).replace('.', 'p') + 's';
  const out = join(outDir, `${prefix}${String(i + 1).padStart(2, '0')}-${stamp}.png`);
  writeFileSync(out, buf);
  const info = imageInfo(buf);
  if (!args.quiet) {
    console.log(`[shot] t=${t.toFixed(2)}s ${out}  ${info.width || '?'}x${info.height || '?'}  ${(buf.length / 1024).toFixed(0)}KB  ${ms.toFixed(0)}ms  az=${sample.camera.az} el=${sample.camera.el} dist=${sample.camera.dist} tod=${sample.tod} w=${sample.weather} ov=${JSON.stringify(sample.overlay)}`);
  }
  return { out, t, ms: round(ms, 1), ...info, missing, sample };
}

async function runBench(args, cap, opts) {
  const iters = Math.max(2, Math.round(toNum(args['bench-iters'], 8)));
  const channels = args.channels ? String(args.channels).split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  const state = stateFromArgs(args);
  if (!args.quiet) console.log(`[bench] ${cap.width}x${cap.height}@${cap.dpr}  iters=${iters}  state=${JSON.stringify(state)}`);
  const res = await benchmarkCapture(cap, { iters, channels, state, quality: opts.quality });
  if (!args.quiet) {
    console.log('channel            step(ms)  capture(ms)  total(ms)   size(KB)   est.fps');
    for (const r of res) {
      if (r.error) { console.log(`${r.channel.padEnd(18)} ERROR: ${r.error}`); continue; }
      console.log(`${r.channel.padEnd(18)} ${r.stepMean.toFixed(1).padStart(8)} ${r.median.toFixed(1).padStart(11)} ${r.totalMedian.toFixed(1).padStart(10)} ${String(r.kib).padStart(10)} ${(1000 / r.totalMedian).toFixed(2).padStart(9)}`);
    }
    console.log('\n[bench] medians: capture time only + median step time = total median; est.fps = 1000/total.');
  }
  return res;
}

async function main() {
  const args = parseArgs();
  if (args.help || args.h === true) { printHelp(); return; }
  const quiet = toBool(args.quiet, false);
  const mode = args.bench ? 'bench' : args.timeline ? 'timeline' : args.matrix !== undefined ? 'matrix' : 'single';
  const channel = String(args.channel || 'cdp-fast');
  const opts = { channel, quality: Math.round(toNum(args['jpeg-quality'] ?? args.quality, 95)) };

  // Resolution defaults differ per mode: film timeline & bench at 1920x1080, QA stills at 1600x900.
  const defW = mode === 'single' || mode === 'matrix' ? 1600 : 1920;
  const defH = mode === 'single' || mode === 'matrix' ? 900 : 1080;
  let width = Math.round(toNum(args.w ?? args.width, defW));
  let height = Math.round(toNum(args.h ?? args.height, defH));
  let dpr = toNum(args.dpr, 1);

  // Matrix/timeline may carry their own w/h/dpr in `common`.
  if (mode === 'matrix') {
    try {
      const src = args.matrix;
      const spec = String(src).trim().startsWith('{') || String(src).trim().startsWith('[')
        ? JSON.parse(src)
        : JSON.parse(readFileSync(resolve(ROOT, String(src)), 'utf8'));
      const c = (!Array.isArray(spec) && spec.common) || {};
      if (args.w === undefined && args.width === undefined && (c.w ?? c.width) !== undefined) width = Math.round(toNum(c.w ?? c.width, width));
      if (args.h === undefined && args.height === undefined && (c.h ?? c.height) !== undefined) height = Math.round(toNum(c.h ?? c.height, height));
      if (args.dpr === undefined && c.dpr !== undefined) dpr = toNum(c.dpr, dpr);
    } catch { /* runMatrix reports the parse error */ }
  }

  const t0 = performance.now();
  const cap = await launchCapturePage({
    url: args.url, file: args.file, query: args.query,
    width, height, dpr,
    readyTimeoutMs: toNum(args.timeout, 120000),
    quiet: true,
  });
  const launchMs = performance.now() - t0;
  if (!quiet) console.log(`[shot] page ready in ${launchMs.toFixed(0)}ms  ${cap.width}x${cap.height}@${cap.dpr}  ${cap.url}`);
  if (cap.pageErrors.length) console.error(`[shot] page errors: ${cap.pageErrors.slice(0, 5).join('\n')}`);

  let result;
  try {
    if (mode === 'bench') result = await runBench(args, cap, opts);
    else if (mode === 'timeline') result = await runTimeline(args, cap, opts);
    else if (mode === 'matrix') result = await runMatrix(args, cap, opts);
    else result = await runSingle(args, cap, opts);
  } finally {
    await cap.close();
  }
  if (args.json) console.log(JSON.stringify(result, null, 2));
  if (cap.pageErrors.length && !args.json) process.exitCode = 2;
}

main().catch((err) => {
  console.error('[shot] FAILED:', err && err.stack || err);
  process.exitCode = 1;
});
