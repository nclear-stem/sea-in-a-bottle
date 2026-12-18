// scripts/lib-capture.mjs
// Shared capture helpers for "瓶中沧海 · Sea in a Bottle".
// - launches headless Chrome with Metal WebGL2 (same flags as scripts/test-webgl.mjs)
// - waits for window.__SEA__ readiness (event + readyPromise + polling)
// - applies deterministic capture states and grabs frames over several channels
// - offers a tiny CLI parser and overlay normalizer shared by shot.mjs / render-video.mjs
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const CHROME_ARGS = [
  '--use-angle=metal',
  '--enable-gpu',
  '--ignore-gpu-blocklist',
  '--enable-webgl',
  '--disable-gpu-sandbox',
  '--hide-scrollbars',
  '--mute-audio',
  '--force-color-profile=srgb',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-features=CalculateNativeWinOcclusion',
  '--allow-file-access-from-files',
];

/** Locate a Chromium/Chrome executable (env CHROME_PATH overrides). */
export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ].filter(Boolean);
  for (const p of candidates) {
    try { if (existsSync(p)) return p; } catch { /* ignore */ }
  }
  // Fall back to whatever playwright-core can resolve (may throw a useful error).
  return undefined;
}

/** Small CLI parser: --key value, --key=value, --flag (boolean true). */
export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') continue;
    if (!a.startsWith('-')) { (out._ ??= []).push(a); continue; }
    let key, val;
    const eq = a.indexOf('=');
    if (eq >= 0) { key = a.slice(0, eq).replace(/^--?/, ''); val = a.slice(eq + 1); }
    else {
      key = a.replace(/^--?/, '');
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { val = next; i++; }
      else val = true;
    }
    // --no-foo => foo=false, unless caller expects literal "no-foo"
    if (key.startsWith('no-') && val === true) { out[key.slice(3)] = false; out[key] = true; }
    else out[key] = val;
  }
  return out;
}

export function toNum(v, dflt) {
  if (v === undefined || v === null || v === '') return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}
export function toBool(v, dflt = false) {
  if (v === undefined || v === null) return dflt;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on', 'y'].includes(s)) return true;
  if (['0', 'false', 'no', 'off', 'n', 'none'].includes(s)) return false;
  return dflt;
}
export function toJson(v, name = 'value') {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); }
  catch (e) { throw new Error(`Invalid JSON for --${name}: ${v} (${e.message})`); }
}
export function ensureDir(dir) { mkdirSync(dir, { recursive: true }); return dir; }
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const round = (v, d = 3) => { const k = 10 ** d; return Math.round(v * k) / k; };

/** Resolve a user target (URL / absolute path / path relative to project root) and force ?capture=1. */
export function resolveTargetUrl({ url, file, query, capture = true } = {}) {
  let raw = url || file || join(ROOT, 'index.html');
  let u;
  if (/^[a-z][a-z0-9+.-]*:/i.test(String(raw))) {
    u = new URL(String(raw));
  } else {
    const p = isAbsolute(String(raw)) ? String(raw) : resolve(ROOT, String(raw));
    u = new URL(pathToFileURL(p).href);
  }
  if (capture) u.searchParams.set('capture', '1');
  if (query) {
    if (typeof query === 'string') {
      for (const [k, v] of new URLSearchParams(query)) u.searchParams.set(k, v);
    } else if (typeof query === 'object') {
      for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
  }
  return u.href;
}

/**
 * Normalize overlay shorthand for CLI/API use.
 *  'none' | null | false            -> { mode: 'none' }
 *  'cinematic' | true               -> full cinematic preset (title + phase + letterbox)
 *  JSON string / object             -> passed through
 */
export function normalizeOverlay(v) {
  if (v === undefined) return undefined;
  if (v === null || v === false || v === 'none') return { mode: 'none' };
  if (v === true || v === 'cinematic') {
    return {
      mode: 'cinematic', title: true, titleAlpha: 1, caption: null, captionAlpha: 0,
      phase: true, speed: null, storm: false, letterbox: true,
    };
  }
  if (typeof v === 'string') {
    const s = v.trim();
    if (s.startsWith('{') || s.startsWith('[')) {
      try { return JSON.parse(s); } catch (e) { throw new Error(`Invalid overlay JSON: ${e.message}`); }
    }
    // Shorthand "title,phase,speed=×12,storm,letterbox"
    const o = { mode: 'cinematic', title: false, caption: null, phase: false, speed: null, storm: false, letterbox: false };
    for (const part of s.split(',').map((x) => x.trim()).filter(Boolean)) {
      const [k, val] = part.split('=');
      if (k === 'speed') o.speed = val ?? null;
      else if (k === 'caption') o.caption = val ?? null;
      else if (k === 'titleAlpha' || k === 'captionAlpha') o[k] = Number(val);
      else if (k in o) o[k] = val === undefined ? true : toBool(val, true);
    }
    return o;
  }
  return v;
}

/**
 * Launch headless Chrome at an exact viewport/DSR and wait until the page's capture API is ready.
 * @returns {Promise<{browser, context, page, cdp, url, width, height, dpr, chromePath, consoleErrors, pageErrors, warnings, close}>}
 */
export async function launchCapturePage(opts = {}) {
  const width = Math.round(opts.width ?? 1920);
  const height = Math.round(opts.height ?? 1080);
  const dpr = opts.dpr ?? 1;
  const readyTimeout = opts.readyTimeoutMs ?? 120000;
  const quiet = !!opts.quiet;
  const log = opts.log || ((...a) => { if (!quiet) console.error(...a); });
  const url = opts.url && /^[a-z][a-z0-9+.-]*:/i.test(opts.url) && opts.noCaptureParam
    ? opts.url
    : resolveTargetUrl({ url: opts.url, file: opts.file, query: opts.query, capture: opts.capture !== false });

  const chromePath = opts.executablePath || findChrome();
  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: opts.headless !== false,
    args: [...CHROME_ARGS, ...(opts.args || [])],
  });
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: dpr,
    locale: 'zh-CN',
    colorScheme: 'dark',
    hasTouch: false,
    isMobile: false,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  // Convenience handle so captureState(page, state) works without threading `cdp` manually.
  try { page.__seaCdp = cdp; } catch { /* ignore */ }

  const consoleErrors = [];
  const consoleWarnings = [];
  const pageErrors = [];
  page.on('pageerror', (err) => { pageErrors.push(String(err && err.stack || err)); });
  page.on('console', (msg) => {
    const t = msg.type();
    if (t === 'error') consoleErrors.push(msg.text());
    else if (t === 'warning') consoleWarnings.push(msg.text());
  });
  page.on('crash', () => pageErrors.push('PAGE CRASHED'));

  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'load', timeout: opts.gotoTimeoutMs ?? 90000 });

  // Deterministic capture: kill CSS transitions/animations (wall-clock driven) unless disabled.
  if (opts.disableCssMotion !== false) {
    await page.addStyleTag({
      content: '*,*::before,*::after{transition:none!important;animation:none!important;scroll-behavior:auto!important}',
    }).catch(() => {});
  }

  let readyMs = 0;
  if (opts.waitReady !== false) {
    const tReady = Date.now();
    await waitForSeaReady(page, readyTimeout);
    readyMs = Date.now() - tReady;
  }
  // Let fonts settle so overlay text is never captured with a fallback face.
  await page.evaluate(async () => {
    try {
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 2500))]);
      }
    } catch { /* ignore */ }
  }).catch(() => {});

  const warnings = [];
  const warnOnce = (msg) => { if (!warnings.includes(msg)) { warnings.push(msg); log(`[capture] warning: ${msg}`); } };

  const handle = {
    browser, context, page, cdp, url, width, height, dpr,
    chromePath, consoleErrors, consoleWarnings, pageErrors, warnings, warnOnce,
    readyMs, launchMs: Date.now() - t0,
    async close() {
      try { await cdp.detach(); } catch { /* ignore */ }
      try { await context.close(); } catch { /* ignore */ }
      try { await browser.close(); } catch { /* ignore */ }
    },
  };
  if (opts.logTiming) log(`[capture] ready in ${handle.launchMs} ms (ready wait ${readyMs} ms) ${width}x${height}@${dpr} ${url}`);
  return handle;
}

/** Wait for window.__SEA__ readiness: immediate check, event, readyPromise, and 50ms polling. */
export async function waitForSeaReady(page, timeoutMs = 120000) {
  await page.evaluate((timeout) => new Promise((resolve, reject) => {
    const isReady = () => !!(window.__SEA__ && window.__SEA__.ready === true);
    if (isReady()) return resolve(true);
    let settled = false;
    let poll = null;
    const timers = [];
    const done = (via) => {
      if (settled) return;
      if (!isReady()) return;
      settled = true;
      if (poll) clearInterval(poll);
      for (const t of timers) clearTimeout(t);
      window.__SEA_READY_VIA__ = via;
      resolve(true);
    };
    poll = setInterval(() => done('poll'), 50);
    window.addEventListener('__SEA_READY__', () => {
      done('event');
      const p = setInterval(() => done('event-poll'), 20);
      timers.push(setTimeout(() => clearInterval(p), 2500));
    }, { once: true });
    const attachPromise = () => {
      const pr = window.__SEA__ && window.__SEA__.readyPromise;
      if (pr && typeof pr.then === 'function') {
        pr.then(() => {
          done('readyPromise');
          const p = setInterval(() => done('readyPromise-poll'), 20);
          timers.push(setTimeout(() => clearInterval(p), 2500));
        }).catch(() => {});
        return true;
      }
      return false;
    };
    if (!attachPromise()) {
      // __SEA__ may be defined slightly later; retry a few times.
      let tries = 0;
      const t = setInterval(() => {
        tries++;
        if (attachPromise() || tries > 200) clearInterval(t);
      }, 25);
      timers.push(setTimeout(() => clearInterval(t), 6000));
    }
    timers.push(setTimeout(() => {
      clearInterval(poll);
      if (settled) return;
      if (isReady()) return done('timeout-ready');
      reject(new Error(`Timed out after ${timeout} ms waiting for window.__SEA__.ready`));
    }, timeout));
  }), timeoutMs);
}

/** Read getState() from the page (returns null when not implemented). */
export async function getState(page) {
  return page.evaluate(() => (window.__SEA__ && typeof window.__SEA__.getState === 'function' ? window.__SEA__.getState() : null));
}

/**
 * Apply a capture state in one round-trip.
 * State fields: hud, overlay, camera, weather, speed, tod, steps, dt, render, postTod.
 * Missing optional API methods are tolerated (and reported in `missing`).
 */
export async function applyState(target, state = {}) {
  const page = target.page || target;
  const missing = await page.evaluate((s) => {
    const api = window.__SEA__;
    if (!api) throw new Error('window.__SEA__ is not defined');
    const missing = [];
    const has = (name) => typeof api[name] === 'function';
    const call = (name, ...args) => { if (has(name)) { api[name](...args); return true; } if (!missing.includes(name)) missing.push(name); return false; };
    if (s.hud !== undefined) call('setHud', !!s.hud);
    if (s.overlay !== undefined) call('setOverlay', s.overlay);
    if (s.camera) call('setCamera', s.camera);
    if (s.weather !== undefined) call('setWeather', Number(s.weather));
    if (s.speed !== undefined) call('setSpeed', Number(s.speed));
    if (s.tod !== undefined) call('setTimeOfDay', Number(s.tod));
    const steps = Math.max(0, Math.floor(s.steps ?? 0));
    const dt = s.dt ?? (1 / 30);
    if (steps > 0) {
      if (has('step')) { for (let i = 0; i < steps; i++) api.step(dt); }
      else if (!missing.includes('step')) missing.push('step');
    }
    if (s.render && has('render')) api.render();
    else if (s.render === true && !missing.includes('render')) missing.push('render');
    if (s.postTod !== undefined) call('setTimeOfDay', Number(s.postTod));
    return missing;
  }, state);
  if (missing.length) {
    const key = missing.join(',');
    target.warnOnce?.(`page API lacks: ${key} (state fields skipped)`);
  }
  return missing;
}

export const CAPTURE_CHANNELS = [
  'cdp', 'cdp-fast', 'playwright', 'cdp-jpeg', 'playwright-jpeg', 'canvas-png',
];

/** Grab one frame as an encoded Buffer through the selected channel. */
export async function captureFrame(target, opts = {}) {
  const page = target.page || target;
  const cdp = opts.cdp || target.cdp || page.__seaCdp;
  const channel = opts.channel || opts.defaultChannel || 'cdp-fast';
  const quality = opts.quality ?? 95;

  if (channel === 'playwright' || channel === 'playwright-png') {
    return page.screenshot({ type: 'png', animations: 'disabled' });
  }
  if (channel === 'playwright-jpeg' || channel === 'playwright-jpg') {
    return page.screenshot({ type: 'jpeg', quality, animations: 'disabled' });
  }
  if (channel === 'cdp' || channel === 'cdp-png') {
    if (!cdp) throw new Error('CDP session unavailable');
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
    return Buffer.from(data, 'base64');
  }
  if (channel === 'cdp-fast' || channel === 'cdp-fast-png') {
    if (!cdp) throw new Error('CDP session unavailable');
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: false, optimizeForSpeed: true,
    });
    return Buffer.from(data, 'base64');
  }
  if (channel === 'cdp-jpeg' || channel === 'cdp-jpg') {
    if (!cdp) throw new Error('CDP session unavailable');
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'jpeg', quality, fromSurface: true, captureBeyondViewport: false, optimizeForSpeed: true,
    });
    return Buffer.from(data, 'base64');
  }
  if (channel === 'canvas-png' || channel === 'canvas-webp' || channel === 'canvas-jpeg') {
    // NOTE: canvas readback does NOT include DOM overlay / letterbox.
    const mime = channel === 'canvas-png' ? 'image/png' : channel === 'canvas-jpeg' ? 'image/jpeg' : 'image/webp';
    const dataUrl = await page.evaluate(({ mime, quality }) => {
      const c = document.getElementById('stage') || document.querySelector('canvas');
      if (!c) throw new Error('no canvas found');
      return c.toDataURL(mime, quality);
    }, { mime, quality: quality / 100 });
    return Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  }
  throw new Error(`Unknown capture channel: ${channel}`);
}

/** Apply state then grab a frame. Returns { buffer, missing }. */
export async function captureState(target, state = {}, opts = {}) {
  const page = target.page || target;
  const missing = await applyState(target, state);
  const buffer = await captureFrame(target, { cdp: opts.cdp || target.cdp || page.__seaCdp, ...opts });
  return { buffer, missing };
}

/** Apply state, grab a frame, and write it to disk. Returns { path, bytes, missing }. */
export async function captureToFile(target, state, outPath, opts = {}) {
  ensureDir(dirname(resolve(outPath)));
  const { buffer, missing } = await captureState(target, state, opts);
  writeFileSync(outPath, buffer);
  return { path: outPath, bytes: buffer.length, missing };
}

/**
 * Benchmark screenshot channels on a live capture page.
 * Measures applyState(step) and capture separately for each channel.
 */
export async function benchmarkCapture(target, opts = {}) {
  const page = target.page || target;
  const iters = Math.max(2, Math.round(opts.iters ?? 8));
  const warmup = Math.max(1, Math.round(opts.warmup ?? 2));
  const channels = (opts.channels && opts.channels.length ? opts.channels : CAPTURE_CHANNELS);
  const state = opts.state || { hud: false, overlay: { mode: 'none' }, steps: 1, dt: 1 / 30 };
  const dt = state.dt ?? 1 / 30;
  const results = [];
  for (const channel of channels) {
    try {
      for (let i = 0; i < warmup; i++) {
        await applyState(target, { ...state, steps: state.steps ?? 1, dt });
        await captureFrame(target, { ...opts, channel });
      }
      const captureTimes = [];
      const stepTimes = [];
      let bytes = 0;
      const tAll0 = performance.now();
      for (let i = 0; i < iters; i++) {
        const s0 = performance.now();
        await applyState(target, { ...state, steps: state.steps ?? 1, dt });
        const s1 = performance.now();
        const buf = await captureFrame(target, { ...opts, channel });
        const s2 = performance.now();
        stepTimes.push(s1 - s0);
        captureTimes.push(s2 - s1);
        bytes = buf.length;
      }
      const total = performance.now() - tAll0;
      const st = summarize(captureTimes);
      const tt = summarize(stepTimes);
      results.push({
        channel, iters, bytes, mean: st.mean, median: st.median, min: st.min, p90: st.p90,
        stepMean: tt.mean, totalMean: (total / iters), totalMedian: st.median + tt.median,
        kib: Math.round(bytes / 1024),
      });
    } catch (e) {
      results.push({ channel, error: String(e && e.message || e) });
    }
  }
  return results;
}

export function summarize(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
  return { n: s.length, mean: sum / s.length, median: q(0.5), min: s[0], max: s[s.length - 1], p90: q(0.9) };
}

/** Inspect image bytes magic and dimensions (PNG/JPEG) without extra deps. */
export function imageInfo(buf) {
  if (!buf || buf.length < 16) return { ok: false };
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { format: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    // scan JPEG SOF markers
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { format: 'jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), bytes: buf.length };
      }
      const len = buf.readUInt16BE(i + 2);
      i += 2 + len;
    }
    return { format: 'jpeg', bytes: buf.length };
  }
  return { format: 'unknown', bytes: buf.length };
}
