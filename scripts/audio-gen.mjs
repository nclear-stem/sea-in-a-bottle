#!/usr/bin/env node
// scripts/audio-gen.mjs — original procedural soundtrack for "瓶中沧海 · Sea in a Bottle".
// Pure Node.js (no numpy / no network). 48 kHz, 16-bit stereo WAV, loudness-normalized to ~-16 LUFS.
//
// Structure follows the film timeline (scripts/render-video.mjs TIMELINE):
//   0–7s   intro     warm D-major pad swell, sparse original music-box motif, calm surf, distant gulls
//   7–16s  timelapse music-box theme + flowing broken-chord arpeggios over moving harmony, surf swell
//   16–24s night     lower, slower piano + music-box answers, deeper pad, quiet waves, gulls
//   24–36s storm     weather-driven wind / rain / low rumble / thunder claps + dark minor pads, sparse motif
//   36–45s outro     dawn resolution to D major, full theme returns, calm waves, final fade
//
// Usage:
//   node scripts/audio-gen.mjs [--out video/sea-in-a-bottle.wav] [--regen] [--lufs -16]
//                              [--thunder "27.9:0.85,29.6:0.62,31.0:1.0"] [--stems] [--quiet]
// Library:
//   import { ensureSoundtrack, generateSoundtrack, synthesize } from './audio-gen.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TIMELINE, sampleTimeline } from './render-video.mjs';
import { parseArgs, toNum, toBool, ROOT } from './lib-capture.mjs';

export const AUDIO_VERSION = 7;
const SR = 48000;
const TAU = Math.PI * 2;
const FADE_IN = 0.25;
const FADE_OUT_START = 43.4;

// ─────────────────────────────────────────────────────────────────────────────
// Small utilities
// ─────────────────────────────────────────────────────────────────────────────
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const db = (x) => 20 * Math.log10(Math.max(1e-12, x));

/** RBJ biquad with per-block tunable coefficients. */
class Biquad {
  constructor() { this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; this.z1 = 0; this.z2 = 0; }
  _set(b0, b1, b2, a0, a1, a2) { this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0; }
  lowpass(fc, q = 0.7071) {
    const w = TAU * clamp(fc, 10, SR * 0.45) / SR, cs = Math.cos(w), al = Math.sin(w) / (2 * q);
    this._set((1 - cs) / 2, 1 - cs, (1 - cs) / 2, 1 + al, -2 * cs, 1 - al); return this;
  }
  highpass(fc, q = 0.7071) {
    const w = TAU * clamp(fc, 10, SR * 0.45) / SR, cs = Math.cos(w), al = Math.sin(w) / (2 * q);
    this._set((1 + cs) / 2, -(1 + cs), (1 + cs) / 2, 1 + al, -2 * cs, 1 - al); return this;
  }
  bandpass(fc, q = 1.0) {
    const w = TAU * clamp(fc, 10, SR * 0.45) / SR, cs = Math.cos(w), al = Math.sin(w) / (2 * q);
    this._set(al, 0, -al, 1 + al, -2 * cs, 1 - al); return this;
  }
  process(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

function makeBus(N) { return { dryL: new Float32Array(N), dryR: new Float32Array(N) }; }
function panGains(pan) {
  const p = clamp(pan, -1, 1);
  const a = (p + 1) * Math.PI / 4;
  return [Math.cos(a), Math.sin(a)];
}

// ─────────────────────────────────────────────────────────────────────────────
// Instruments
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Warm pad voice: 2 detuned stereo voices x additive partials, slow cosine attack / release.
 * ev: { t0, t1, midi, gain, pan, att, rel, detune, bright }
 */
function addPad(bus, ev, N) {
  const { t0, t1, midi, gain = 0.05, pan = 0, att = 1.4, rel = 2.2, detune = 5.5, bright = 1 } = ev;
  const f = mtof(midi);
  const start = Math.max(0, Math.floor(t0 * SR));
  const len = Math.min(N - start, Math.ceil(((t1 - t0) + rel) * SR));
  if (len <= 16) return;
  const holdS = Math.max(0.02, t1 - t0);
  const attN = Math.max(1, Math.round(Math.min(att, holdS * 0.85) * SR));
  const relN = Math.max(1, Math.round(rel * SR));
  const holdN = Math.max(1, Math.round(holdS * SR));
  const sustain = 0.86;
  // envelope (precomputed per note, shared by both voices)
  const env = new Float32Array(len);
  const tailFade = Math.min(len, Math.round(0.04 * SR));
  for (let i = 0; i < len; i++) {
    let e;
    if (i < attN) e = 0.5 - 0.5 * Math.cos(Math.PI * i / attN);
    else if (i < holdN) e = 1 - (1 - sustain) * ((i - attN) / Math.max(1, holdN - attN));
    else { const r = Math.min(1, (i - holdN) / relN); e = sustain * (0.5 + 0.5 * Math.cos(Math.PI * r)); }
    if (i > len - tailFade) e *= (len - i) / tailFade;
    env[i] = e;
  }
  const parts = midi < 46
    ? [[1, 1.0], [2, 0.20 * bright], [3, 0.06 * bright]]
    : midi < 60
      ? [[1, 1.0], [2, 0.22 * bright], [3, 0.075 * bright], [4, 0.02 * bright]]
      : [[1, 1.0], [2, 0.18 * bright], [3, 0.06 * bright], [4, 0.02 * bright]];
  const L = bus.dryL, R = bus.dryR;
  const lfoRate = TAU * (0.08 + 0.10 * (((midi * 37) % 17) / 17));
  for (let v = 0; v < 2; v++) {
    const fv = f * Math.pow(2, (v === 0 ? -detune : detune) / 1200);
    const [gl, gr] = panGains(pan + (v === 0 ? -0.42 : 0.42));
    const glg = gl * gain, grg = gr * gain;
    const p = parts.length;
    const ph = new Float64Array(p);
    const inc = new Float64Array(p);
    for (let k = 0; k < p; k++) inc[k] = TAU * fv * parts[k][0] / SR;
    const lfoPh = v * 1.9 + midi * 0.37;
    for (let i = 0; i < len; i++) {
      const t = i / SR;
      const lfo = 1 + 0.085 * Math.sin(lfoRate * t + lfoPh);
      let s = 0;
      for (let k = 0; k < p; k++) { s += parts[k][1] * Math.sin(ph[k]); ph[k] += inc[k]; }
      const val = s * env[i] * lfo;
      L[start + i] += val * glg;
      R[start + i] += val * grg;
    }
  }
}

/** Soft mono sub-bass sine. */
function addSub(bus, ev, N) {
  const { t0, t1, midi, gain = 0.05, att = 1.4, rel = 2.0 } = ev;
  const f = mtof(midi);
  const start = Math.max(0, Math.floor(t0 * SR));
  const len = Math.min(N - start, Math.ceil(((t1 - t0) + rel) * SR));
  if (len <= 16) return;
  const holdN = Math.max(1, Math.round((t1 - t0) * SR));
  const attN = Math.max(1, Math.round(Math.min(att, (t1 - t0) * 0.85) * SR));
  const relN = Math.max(1, Math.round(rel * SR));
  const inc = TAU * f / SR, g = gain * 0.7071;
  let ph = 0;
  for (let i = 0; i < len; i++) {
    let e;
    if (i < attN) e = 0.5 - 0.5 * Math.cos(Math.PI * i / attN);
    else if (i < holdN) e = 1;
    else { const r = Math.min(1, (i - holdN) / relN); e = 0.5 + 0.5 * Math.cos(Math.PI * r); }
    const s = Math.sin(ph) * e * g;
    ph += inc;
    bus.dryL[start + i] += s;
    bus.dryR[start + i] += s;
  }
}

// Music-box / piano additive partials: [ratio, amp, decayScale]
const BOX_PARTIALS = [[1, 1.0, 1.0], [2.0, 0.22, 0.5], [3.01, 0.075, 0.28], [4.08, 0.035, 0.17], [5.45, 0.014, 0.1]];
const PIANO_PARTIALS = [[1, 1.0, 1.0], [2.0, 0.27, 0.68], [3.0, 0.095, 0.42], [4.0, 0.038, 0.28], [5.02, 0.014, 0.18]];

/**
 * Music box ('box') or felt piano ('piano') plucked additive tone.
 * ev: { t, midi, gain, pan, kind, dur }
 */
function addKeys(bus, ev, N) {
  const { t, midi, gain = 0.06, pan = 0, kind = 'box' } = ev;
  const isBox = kind === 'box';
  const table = isBox ? BOX_PARTIALS : PIANO_PARTIALS;
  const f = mtof(midi);
  const tauBase = isBox
    ? 0.95 * Math.pow(2, -(midi - 80) / 52)
    : 1.75 * Math.pow(2, -(midi - 60) / 58);
  const maxDur = isBox ? 5.0 : 6.0;
  const start = Math.max(0, Math.floor(t * SR));
  const len = Math.min(N - start, Math.ceil(Math.min(maxDur, tauBase * 5.2) * SR));
  if (len <= 16) return;
  const att = isBox ? 0.004 : 0.012;
  const attN = Math.max(1, Math.round(att * SR));
  const tailFade = Math.min(len, Math.round(0.03 * SR));
  const bright = clamp(0.35 + gain / 0.07, 0.35, 1.25);
  // two slightly detuned voices for shimmer / warmth
  const voices = isBox ? [[0, 1.0], [3.2, 0.42]] : [[0, 1.0], [-2.2, 0.32]];
  const L = bus.dryL, R = bus.dryR;
  const p = table.length;
  for (let v = 0; v < voices.length; v++) {
    const [cents, vAmp] = voices[v];
    const fv = f * Math.pow(2, cents / 1200);
    const [gl, gr] = panGains(pan + (v === 0 ? 0 : (cents > 0 ? 0.18 : -0.18)));
    const glg = gl * gain * vAmp, grg = gr * gain * vAmp;
    const w = [];
    const inc = [];
    for (let k = 0; k < p; k++) {
      const ratio = table[k][0], amp = table[k][1] * (k === 0 ? 1 : bright);
      w.push({ amp, tau: tauBase * table[k][2] });
      inc.push(TAU * fv * ratio / SR);
    }
    const ph = new Float64Array(p);
    for (let i = 0; i < len; i++) {
      const tt = i / SR;
      const a = i < attN ? 0.5 - 0.5 * Math.cos(Math.PI * i / attN) : 1;
      let s = 0;
      for (let k = 0; k < p; k++) {
        s += w[k].amp * Math.exp(-tt / w[k].tau) * Math.sin(ph[k]);
        ph[k] += inc[k];
      }
      let val = s * a;
      if (i > len - tailFade) val *= (len - i) / tailFade;
      L[start + i] += val * glg;
      R[start + i] += val * grg;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Sea, wind, rain, rumble (weather-driven noise)
// ─────────────────────────────────────────────────────────────────────────────
function buildWeatherCurve(duration) {
  const rate = 100;
  const n = Math.ceil(duration * rate) + 3;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = sampleTimeline(Math.min(duration, i / rate)).weather;
  return function weatherAt(t) {
    const x = Math.max(0, Math.min(n - 2, t * rate));
    const i = Math.floor(x), f = x - i;
    return c[i] * (1 - f) + c[i + 1] * f;
  };
}

/** Calm-to-storm sea: low surf wash + foam hiss + storm surge. */
function addSea(bus, N, weatherAt, seed) {
  const BLK = 256;
  const L = bus.dryL, R = bus.dryR;
  const rngL = mulberry32(seed + 1), rngR = mulberry32(seed + 2);
  // Layer 1: surf wash (HP 85 + LP 420), plus a soft LP 1100 texture
  const hpL = new Biquad().highpass(85, 0.7), lpL = new Biquad().lowpass(420, 0.72);
  const hpR = new Biquad().highpass(85, 0.7), lpR = new Biquad().lowpass(420, 0.72);
  const txL = new Biquad().lowpass(1100, 0.6), txR = new Biquad().lowpass(1100, 0.6);
  // Layer 2: foam hiss (BP 2300)
  const foL = new Biquad().bandpass(2300, 0.75), foR = new Biquad().bandpass(2300, 0.75);
  // Layer 3: storm surge (LP 260)
  const sgL = new Biquad().lowpass(260, 0.72), sgR = new Biquad().lowpass(260, 0.72);
  const P1 = 8.6, P2 = 13.7, P3 = 5.15;
  const swell = (t, ph) => {
    const drift = 0.42 * Math.sin(TAU * t / 19.3 + 0.6);
    const s = 0.5 + 0.5 * Math.sin(TAU * t / P1 + ph + drift);
    const s2 = 0.78 + 0.22 * Math.sin(TAU * t / P2 + 1.2 + ph * 0.5);
    return (0.24 + 0.76 * Math.pow(s, 2.0)) * s2;
  };
  const crest = (t, ph) => {
    const drift = 0.42 * Math.sin(TAU * t / 19.3 + 0.6);
    const s = 0.5 + 0.5 * Math.sin(TAU * t / P1 + ph + drift + 0.55);
    return Math.pow(s, 5.0);
  };
  for (let b = 0; b < N; b += BLK) {
    const end = Math.min(N, b + BLK);
    const t = b / SR;
    const w = weatherAt(t);
    // block-start envelopes interpolated linearly inside the block
    const e0 = { swL: swell(t, 0), swR: swell(t, 0.22), crL: crest(t, 0), crR: crest(t, 0.22), sg: Math.pow(w, 1.35) * Math.pow(0.5 + 0.5 * Math.sin(TAU * t / P3 + 1.1), 2.0) };
    const t1 = end / SR;
    const e1 = { swL: swell(t1, 0), swR: swell(t1, 0.22), crL: crest(t1, 0), crR: crest(t1, 0.22), sg: Math.pow(w, 1.35) * Math.pow(0.5 + 0.5 * Math.sin(TAU * t1 / P3 + 1.1), 2.0) };
    const gSurf = 0.62 * (1 + 0.75 * w);
    const gTexture = 0.13 * (1 + 0.9 * w);
    const gFoam = 0.34 * (1 + 0.7 * w);
    const gSurge = 0.72;
    const inv = 1 / (end - b);
    for (let i = b; i < end; i++) {
      const u = (i - b) * inv;
      const nL = rngL() * 2 - 1, nR = rngR() * 2 - 1;
      const swL = e0.swL + (e1.swL - e0.swL) * u;
      const swR = e0.swR + (e1.swR - e0.swR) * u;
      const crL = e0.crL + (e1.crL - e0.crL) * u;
      const crR = e0.crR + (e1.crR - e0.crR) * u;
      const sg = e0.sg + (e1.sg - e0.sg) * u;
      // surf
      let sL = lpL.process(hpL.process(nL));
      let sR = lpR.process(hpR.process(nR));
      sL += 0.32 * txL.process(nL);
      sR += 0.32 * txR.process(nR);
      // foam crests
      const fL = foL.process(nL) * crL;
      const fR = foR.process(nR) * crR;
      // storm surge (a bit of cross-mix so it is wide but not hollow)
      const surgeL = sgL.process(nL * 0.8 + nR * 0.2);
      const surgeR = sgR.process(nR * 0.8 + nL * 0.2);
      L[i] += sL * swL * gSurf + fL * gFoam + surgeL * sg * gSurge * 0.55;
      R[i] += sR * swR * gSurf + fR * gFoam + surgeR * sg * gSurge * 0.55;
    }
  }
}

/** Storm elements: gusting wind, rain hiss, sub rumble. Only active when w > 0. */
function addStormWeather(bus, N, weatherAt, seed) {
  const BLK = 256;
  const L = bus.dryL, R = bus.dryR;
  const rngL = mulberry32(seed + 101), rngR = mulberry32(seed + 102);
  const rngL2 = mulberry32(seed + 201), rngR2 = mulberry32(seed + 202);
  // wind: time-varying bandpass + low roar
  const wbL = new Biquad(), wbR = new Biquad();
  const wlL = new Biquad().lowpass(170, 0.7), wlR = new Biquad().lowpass(170, 0.7);
  // rain: HP 1700 + LP 7000
  const rhL = new Biquad().highpass(1700, 0.7), rlL = new Biquad().lowpass(7000, 0.7);
  const rhR = new Biquad().highpass(1700, 0.7), rlR = new Biquad().lowpass(7000, 0.7);
  // rumble: LP 75 (two-pole) + LP 140
  const ruL = new Biquad().lowpass(85, 0.8), ruR = new Biquad().lowpass(85, 0.8);
  let brownL = 0, brownR = 0;
  const gust = (t, ph) => {
    const m = 0.5 + 0.5 * Math.sin(TAU * t / 6.3 + ph + 0.85 * Math.sin(TAU * t / 11.7 + 0.4));
    return 0.38 + 0.62 * Math.pow(m, 1.5);
  };
  for (let b = 0; b < N; b += BLK) {
    const end = Math.min(N, b + BLK);
    const t = b / SR, t1 = end / SR;
    const w0 = weatherAt(t), w1 = weatherAt(t1);
    const wMid = (w0 + w1) * 0.5;
    if (wMid < 1e-4) {
      // fast-forward filters/noise RNG to keep deterministic state without synthesizing silence
      for (let i = b; i < end; i++) {
        rngL(); rngR(); rngL2(); rngR2();
        wbL.process(0); wbR.process(0); wlL.process(0); wlR.process(0);
        rhL.process(0); rlL.process(0); rhR.process(0); rlR.process(0); ruL.process(0); ruR.process(0);
      }
      continue;
    }
    const fc = 430 + 150 * Math.sin(TAU * t / 7.9) + 85 * Math.sin(TAU * t / 3.7 + 1.1);
    wbL.bandpass(fc, 1.15); wbR.bandpass(fc * 1.06, 1.15);
    const g0 = gust(t, 0), g1 = gust(t1, 0), g0r = gust(t, 0.5), g1r = gust(t1, 0.5);
    const gWind0 = 0.46 * Math.pow(w0, 1.2), gWind1 = 0.46 * Math.pow(w1, 1.2);
    const gLow0 = 0.55 * Math.pow(w0, 1.35), gLow1 = 0.55 * Math.pow(w1, 1.35);
    const gRain0 = 0.15 * Math.pow(w0, 1.55), gRain1 = 0.15 * Math.pow(w1, 1.55);
    const gRum0 = 0.62 * Math.pow(w0, 1.45), gRum1 = 0.62 * Math.pow(w1, 1.45);
    const inv = 1 / (end - b);
    for (let i = b; i < end; i++) {
      const u = (i - b) * inv;
      const w = w0 + (w1 - w0) * u;
      const nL = rngL() * 2 - 1, nR = rngR() * 2 - 1;
      const n2L = rngL2() * 2 - 1, n2R = rngR2() * 2 - 1;
      const gl = g0 + (g1 - g0) * u, gr = g0r + (g1r - g0r) * u;
      const gW = gWind0 + (gWind1 - gWind0) * u;
      const gLo = gLow0 + (gLow1 - gLow0) * u;
      const gRn = gRain0 + (gRain1 - gRain0) * u;
      const gRu = gRum0 + (gRum1 - gRum0) * u;
      // wind: bandpass howl + low roar
      const howlL = wbL.process(nL) * gl;
      const howlR = wbR.process(nR) * gr;
      const roarL = wlL.process(nL * 0.75 + nR * 0.25);
      const roarR = wlR.process(nR * 0.75 + nL * 0.25);
      // rain
      const rainL = rlL.process(rhL.process(n2L));
      const rainR = rlR.process(rhR.process(n2R));
      // rumble: brown noise (leaky integrator) + sub sine
      brownL = brownL * 0.992 + nL * 0.045;
      brownR = brownR * 0.992 + nR * 0.045;
      const rumL = ruL.process(brownL);
      const rumR = ruR.process(brownR);
      const sub = Math.sin(TAU * 41 * (i / SR) + 0.3 * Math.sin(TAU * 0.31 * (i / SR))) * 0.38;
      const rumbleEnv = 0.68 + 0.32 * Math.sin(TAU * (i / SR) / 4.7 + 0.2);
      L[i] += howlL * gW * 1.0 + roarL * gLo * 0.85 + rainL * gRn + (rumL * 1.5 + sub) * gRu * rumbleEnv * 0.34;
      R[i] += howlR * gW * 1.0 + roarR * gLo * 0.85 + rainR * gRn + (rumR * 1.5 + sub) * gRu * rumbleEnv * 0.34;
    }
  }
}

/** Thunder clap: bright crack + rolling body + sub boom, stereo, long tail. */
function addThunder(bus, ev, N) {
  const { t, strength = 0.8, seed = 1 } = ev;
  const rng = mulberry32(seed * 7919 + 13);
  const t0 = Math.max(0, Math.floor((t - 0.02) * SR));
  const total = 6.0;
  const len = Math.min(N - t0, Math.floor(total * SR));
  if (len <= 0) return;
  const L = bus.dryL, R = bus.dryR;
  // crack
  const cHpL = new Biquad().highpass(320, 0.7), cLpL = new Biquad().lowpass(5200, 0.7);
  const cHpR = new Biquad().highpass(320, 0.7), cLpR = new Biquad().lowpass(5200, 0.7);
  // body filters (retuned per 256-sample block)
  const bLpL = new Biquad(), bLpR = new Biquad();
  const bHpL = new Biquad().highpass(38, 0.7), bHpR = new Biquad().highpass(38, 0.7);
  const rollL = new Biquad().lowpass(240, 0.7), rollR = new Biquad().lowpass(240, 0.7);
  // random bump centres for rolling thunder
  const bumps = [
    { t: 0.02 + rng() * 0.05, a: 0.9, rise: 0.04, fall: 0.35 },
    { t: 0.35 + rng() * 0.25, a: 0.72, rise: 0.10, fall: 0.65 },
    { t: 0.95 + rng() * 0.35, a: 0.55, rise: 0.16, fall: 0.95 },
    { t: 1.75 + rng() * 0.45, a: 0.38, rise: 0.25, fall: 1.25 },
    { t: 2.75 + rng() * 0.5, a: 0.22, rise: 0.35, fall: 1.6 },
  ];
  const bumpAt = (x) => {
    let s = 0;
    for (let k = 0; k < bumps.length; k++) {
      const b = bumps[k];
      const d = x - b.t;
      if (d < 0) continue;
      const shape = d < b.rise ? Math.pow(d / b.rise, 2) : Math.exp(-(d - b.rise) / b.fall);
      s += b.a * shape;
    }
    return s;
  };
  const crackDecay = 0.055 + rng() * 0.03;
  let subPh = 0;
  for (let b = 0; b < len; b += 256) {
    const end = Math.min(len, b + 256);
    const tb = b / SR;
    const fc = 90 + 470 * Math.exp(-tb / 0.9);
    bLpL.lowpass(fc, 0.75); bLpR.lowpass(fc * 1.05, 0.75);
    for (let i = b; i < end; i++) {
      const x = i / SR;
      const nL = rng() * 2 - 1, nR = rng() * 2 - 1;
      const nC = (nL + nR) * 0.5;
      const m = bumpAt(x) * Math.exp(-x / 2.2);
      const crackEnv = Math.exp(-x / crackDecay) + 0.45 * (x > 0.055 ? Math.exp(-(x - 0.055) / 0.035) : 0);
      // crack is mostly centered with slight stereo
      const crackL = cLpL.process(cHpL.process(nL * 0.7 + nR * 0.3)) * crackEnv;
      const crackR = cLpR.process(cHpR.process(nR * 0.7 + nL * 0.3)) * crackEnv;
      // low body: wide (independent noise) + shared centre
      const bodyL = bHpL.process(bLpL.process(nL * 0.72 + nC * 0.28));
      const bodyR = bHpR.process(bLpR.process(nR * 0.72 + nC * 0.28));
      const rollLv = rollL.process(nC) * 2.2;
      const rollRv = rollR.process(nC) * 2.2;
      const subFreq = 56 * Math.exp(-x / 2.4) + 31;
      subPh += TAU * subFreq / SR;
      const sub = Math.sin(subPh) * Math.exp(-x / 1.3) * 0.55;
      const gBody = 0.34 * strength, gCrack = 0.17 * strength, gSub = 0.24 * strength;
      L[t0 + i] += crackL * gCrack + bodyL * m * gBody + rollLv * m * gBody * 0.35 + sub * gSub;
      R[t0 + i] += crackR * gCrack + bodyR * m * gBody + rollRv * m * gBody * 0.35 + sub * gSub;
    }
  }
}

/** Distant gull call: 2–4 falling "kee-yow" cries with vibrato, low-passed and soft. */
function addGull(bus, ev, N) {
  const { t, calls = 2, pan = 0.4, gain = 0.02, pitch = 1.0, seed = 1 } = ev;
  const rng = mulberry32(seed * 104729 + 7);
  const [gl, gr] = panGains(pan);
  const L = bus.dryL, R = bus.dryR;
  let cur = t;
  for (let c = 0; c < calls; c++) {
    const dur = 0.30 + rng() * 0.10;
    const f0 = (1750 + rng() * 320) * pitch * (1 - c * 0.03);
    const start = Math.floor(cur * SR);
    const len = Math.min(N - start, Math.floor(dur * SR));
    if (len > 0) {
      const lp1 = new Biquad().lowpass(3400, 0.7), bp = new Biquad().bandpass(2100 * pitch, 1.6);
      let ph = 0;
      for (let i = 0; i < len; i++) {
        const u = i / len;
        const tt = i / SR;
        const arch = Math.sin(Math.PI * Math.min(1, u * 1.08));
        const glide = (1 + 0.09 * Math.sin(Math.PI * Math.min(1, u * 2.0)) - 0.30 * Math.pow(u, 1.25));
        const vib = 1 + 0.013 * Math.sin(TAU * 27 * tt + c);
        const f = f0 * glide * vib;
        ph += TAU * f / SR;
        const env = Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(u, 0.72))), 0.8) * (1 - Math.pow(u, 6));
        const tone = Math.sin(ph) + 0.26 * Math.sin(2 * ph + 0.5) + 0.09 * Math.sin(3 * ph + 0.2);
        const breath = bp.process(rng() * 2 - 1) * 0.22;
        const s = lp1.process(tone * 0.5 + breath) * env;
        L[start + i] += s * gl * gain;
        R[start + i] += s * gr * gain;
      }
    }
    cur += dur + 0.12 + rng() * 0.10;
  }
}

/** Soft whale-breach splash: band-passed noise burst + low water thump. */
function addSplash(bus, ev, N) {
  const { t, strength = 0.6, pan = -0.15, seed = 1 } = ev;
  const start = Math.max(0, Math.floor((t - 0.05) * SR));
  const len = Math.min(N - start, Math.floor(1.7 * SR));
  if (len <= 0) return;
  const rng = mulberry32(seed * 31337 + 5);
  const [gl, gr] = panGains(pan);
  const bpL = new Biquad(), bpR = new Biquad();
  const hpL = new Biquad().highpass(200, 0.7), hpR = new Biquad().highpass(200, 0.7);
  const envAt = (x) => {
    const a = (x < 0.035 ? x / 0.035 : Math.exp(-(x - 0.035) / 0.22) * 0.8);
    const b = x > 0.17 ? Math.exp(-(x - 0.17) / 0.30) * 0.52 * Math.min(1, (x - 0.17) / 0.04) : 0;
    const c = x > 0.44 ? Math.exp(-(x - 0.44) / 0.42) * 0.26 * Math.min(1, (x - 0.44) / 0.09) : 0;
    return a + b + c;
  };
  const L = bus.dryL, R = bus.dryR;
  let subPh = 0, prevE = envAt(0);
  for (let b = 0; b < len; b += 128) {
    const end = Math.min(len, b + 128);
    const tb = b / SR;
    const fc = 560 + 1500 * Math.exp(-tb / 0.22);
    bpL.bandpass(fc, 0.85); bpR.bandpass(fc * 1.07, 0.85);
    for (let i = b; i < end; i++) {
      const x = i / SR;
      const e = envAt(x);
      const nL = rng() * 2 - 1, nR = rng() * 2 - 1;
      const wetL = bpL.process(hpL.process(nL * 0.8 + nR * 0.2)) * e;
      const wetR = bpR.process(hpR.process(nR * 0.8 + nL * 0.2)) * e;
      const subEnv = (x < 0.05 ? x / 0.05 : Math.exp(-(x - 0.05) / 0.16));
      subPh += TAU * (78 - 26 * Math.min(1, x / 0.5)) / SR;
      const thump = Math.sin(subPh) * subEnv;
      const g = strength * 0.15;
      L[start + i] += (wetL * gl + thump * 0.38) * g;
      R[start + i] += (wetR * gr + thump * 0.38) * g;
    }
    prevE = envAt(end / SR);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Freeverb-style stereo reverb (8 combs + 4 allpasses per side)
// ─────────────────────────────────────────────────────────────────────────────
function freeverb(inL, inR, N, opts = {}) {
  const fb = opts.feedback ?? 0.875;
  const damp = opts.damp ?? 0.28;
  const pre = Math.round((opts.predelay ?? 0.022) * SR);
  const scale = SR / 44100;
  const combT = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((x) => Math.round(x * scale));
  const apT = [556, 441, 341, 225].map((x) => Math.round(x * scale));
  const spread = Math.round(23 * scale);
  const mk = (n) => ({ buf: new Float32Array(n), pos: 0, store: 0 });
  const cL = combT.map((n) => mk(n)), cR = combT.map((n) => mk(n + spread));
  const aL = apT.map((n) => mk(n)), aR = apT.map((n) => mk(n + spread));
  const outL = new Float32Array(N), outR = new Float32Array(N);
  const damp1 = damp, damp2 = 1 - damp;
  const norm = 1 / 8;
  for (let i = 0; i < N; i++) {
    const j = i - pre;
    let xl = 0, xr = 0;
    if (j >= 0) { xl = inL[j]; xr = inR[j]; }
    const inl = (xl * 0.78 + xr * 0.22);
    const inr = (xr * 0.78 + xl * 0.22);
    let ol = 0, or = 0;
    for (let k = 0; k < 8; k++) {
      const c = cL[k];
      const y = c.buf[c.pos];
      c.store = y * damp2 + c.store * damp1;
      c.buf[c.pos] = inl + c.store * fb;
      if (++c.pos >= c.buf.length) c.pos = 0;
      ol += y;
      const d = cR[k];
      const y2 = d.buf[d.pos];
      d.store = y2 * damp2 + d.store * damp1;
      d.buf[d.pos] = inr + d.store * fb;
      if (++d.pos >= d.buf.length) d.pos = 0;
      or += y2;
    }
    ol *= norm; or *= norm;
    for (let k = 0; k < 4; k++) {
      const a = aL[k];
      const bo = a.buf[a.pos];
      const y = -ol + bo;
      a.buf[a.pos] = ol + bo * 0.5;
      if (++a.pos >= a.buf.length) a.pos = 0;
      ol = y;
      const b = aR[k];
      const bo2 = b.buf[b.pos];
      const y2 = -or + bo2;
      b.buf[b.pos] = or + bo2 * 0.5;
      if (++b.pos >= b.buf.length) b.pos = 0;
      or = y2;
    }
    outL[i] = ol; outR[i] = or;
  }
  return { L: outL, R: outR };
}

// ─────────────────────────────────────────────────────────────────────────────
// Score (original composition in D major; motif: F#–A–D / C#–B–A / B–D–E–C# / D–A–F#)
// ─────────────────────────────────────────────────────────────────────────────
function buildScore(thunderOverride) {
  const pads = [
    // ── intro: golden hour, warm Dmaj9 -> Gmaj7 ──
    { t0: -0.2, t1: 3.9, notes: [38, 45, 54, 61, 64], gain: 0.050, att: 2.2, rel: 2.6 },
    { t0: 3.7, t1: 7.15, notes: [43, 50, 59, 66], gain: 0.052, att: 1.6, rel: 2.2 },
    // ── timelapse: moving harmony ──
    { t0: 6.9, t1: 8.8, notes: [43, 50, 57, 59, 62], gain: 0.045, att: 0.5, rel: 1.1 },
    { t0: 8.55, t1: 10.5, notes: [47, 54, 57, 62], gain: 0.045, att: 0.5, rel: 1.1 },
    { t0: 10.3, t1: 12.15, notes: [45, 52, 57, 61, 64], gain: 0.047, att: 0.5, rel: 1.1 },
    { t0: 11.95, t1: 13.6, notes: [50, 57, 62, 66, 69], gain: 0.048, att: 0.5, rel: 1.1, bright: 1.15 },
    { t0: 13.4, t1: 14.95, notes: [43, 50, 59, 64], gain: 0.045, att: 0.5, rel: 1.1 },
    { t0: 14.75, t1: 16.25, notes: [45, 52, 57, 62], gain: 0.045, att: 0.5, rel: 1.2 },
    // ── night ──
    { t0: 15.9, t1: 18.55, notes: [35, 42, 47, 54, 57, 62], gain: 0.050, att: 1.8, rel: 2.5 },
    { t0: 18.3, t1: 20.95, notes: [43, 50, 57, 59, 66], gain: 0.050, att: 1.7, rel: 2.5 },
    { t0: 20.7, t1: 22.85, notes: [40, 47, 55, 62, 66], gain: 0.050, att: 1.6, rel: 2.3 },
    { t0: 22.6, t1: 24.6, notes: [33, 40, 45, 50, 52], gain: 0.050, att: 1.4, rel: 2.0 },
    // ── storm: darker minor harmony ──
    { t0: 24.15, t1: 27.25, notes: [35, 42, 47, 50, 60], gain: 0.050, att: 1.5, rel: 2.0, bright: 0.8 },
    { t0: 26.9, t1: 30.75, notes: [31, 38, 43, 46, 50, 54], gain: 0.050, att: 1.6, rel: 2.2, bright: 0.8 },
    { t0: 30.45, t1: 33.55, notes: [40, 47, 50, 55, 58], gain: 0.050, att: 1.4, rel: 2.0, bright: 0.8 },
    { t0: 33.15, t1: 36.55, notes: [33, 40, 45, 52, 62], gain: 0.050, att: 1.6, rel: 2.4 },
    // ── outro: dawn resolution G -> A -> D ──
    { t0: 36.1, t1: 38.55, notes: [43, 50, 57, 59, 66], gain: 0.052, att: 1.4, rel: 2.2 },
    { t0: 38.15, t1: 40.55, notes: [45, 52, 57, 61, 64], gain: 0.054, att: 1.2, rel: 2.0 },
    { t0: 39.95, t1: 44.2, notes: [38, 45, 50, 54, 57, 64], gain: 0.058, att: 1.3, rel: 3.2, bright: 1.05 },
    // airy high shimmer (noon, night, dawn)
    { t0: 11.9, t1: 13.6, notes: [81, 86], gain: 0.020, att: 0.9, rel: 2.0, bright: 0.45, pan: 0.2, detune: 7 },
    { t0: 20.2, t1: 23.0, notes: [78, 83], gain: 0.016, att: 1.6, rel: 2.4, bright: 0.4, pan: -0.2, detune: 7 },
    { t0: 39.9, t1: 43.6, notes: [81, 86], gain: 0.021, att: 1.4, rel: 2.6, bright: 0.45, pan: 0.15, detune: 7 },
  ];

  const subs = [
    { t0: 15.95, t1: 18.5, midi: 35, gain: 0.050, att: 1.4, rel: 1.8 },
    { t0: 18.35, t1: 20.9, midi: 31, gain: 0.045, att: 1.4, rel: 1.8 },
    { t0: 20.75, t1: 22.8, midi: 28, gain: 0.045, att: 1.4, rel: 1.8 },
    { t0: 22.65, t1: 24.5, midi: 33, gain: 0.050, att: 1.2, rel: 1.6 },
    { t0: 24.25, t1: 27.2, midi: 35, gain: 0.062, att: 1.2, rel: 1.8 },
    { t0: 26.95, t1: 30.7, midi: 31, gain: 0.066, att: 1.4, rel: 2.0 },
    { t0: 30.5, t1: 33.5, midi: 28, gain: 0.058, att: 1.2, rel: 1.8 },
    { t0: 33.2, t1: 36.4, midi: 33, gain: 0.062, att: 1.4, rel: 2.0 },
    { t0: 36.15, t1: 38.5, midi: 31, gain: 0.050, att: 1.2, rel: 1.8 },
    { t0: 38.2, t1: 40.5, midi: 33, gain: 0.050, att: 1.2, rel: 1.8 },
    { t0: 40.0, t1: 44.2, midi: 38, gain: 0.056, att: 1.2, rel: 2.8 },
  ];

  // keys: kind 'box' = music box / celesta, 'piano' = soft felt piano
  const keys = [
    // ── intro: sparse motif + soft low piano ──
    { kind: 'piano', t: 1.45, midi: 66, gain: 0.046, pan: -0.18 },
    { kind: 'piano', t: 1.55, midi: 69, gain: 0.042, pan: -0.12 },
    { kind: 'box', t: 2.2, midi: 81, gain: 0.058, pan: 0.14 },
    { kind: 'box', t: 3.0, midi: 78, gain: 0.054, pan: -0.10 },
    { kind: 'box', t: 4.0, midi: 86, gain: 0.062, pan: 0.16 },
    { kind: 'box', t: 4.8, midi: 85, gain: 0.054, pan: -0.06 },
    { kind: 'piano', t: 4.25, midi: 59, gain: 0.044, pan: 0.18 },
    { kind: 'piano', t: 4.33, midi: 62, gain: 0.040, pan: 0.12 },
    { kind: 'box', t: 5.6, midi: 83, gain: 0.056, pan: 0.10 },
    { kind: 'box', t: 6.3, midi: 81, gain: 0.054, pan: -0.12 },
    // ── timelapse: theme melody (box) ──
    { kind: 'box', t: 7.2, midi: 78, gain: 0.060, pan: 0.08 },
    { kind: 'box', t: 8.0, midi: 81, gain: 0.058, pan: -0.06 },
    { kind: 'box', t: 8.8, midi: 86, gain: 0.066, pan: 0.10 },
    { kind: 'box', t: 9.6, midi: 85, gain: 0.058, pan: -0.08 },
    { kind: 'box', t: 10.4, midi: 83, gain: 0.058, pan: 0.06 },
    { kind: 'box', t: 11.2, midi: 81, gain: 0.062, pan: -0.08 },
    { kind: 'box', t: 12.0, midi: 83, gain: 0.060, pan: 0.08 },
    { kind: 'box', t: 12.8, midi: 86, gain: 0.066, pan: -0.06 },
    { kind: 'box', t: 13.6, midi: 88, gain: 0.060, pan: 0.10 },
    { kind: 'box', t: 14.4, midi: 85, gain: 0.058, pan: -0.08 },
    { kind: 'box', t: 15.2, midi: 86, gain: 0.060, pan: 0.06 },
    { kind: 'box', t: 15.85, midi: 81, gain: 0.052, pan: -0.08 },
    // ── night: slower piano + music-box answers ──
    { kind: 'piano', t: 16.25, midi: 47, gain: 0.054, pan: -0.05 },
    { kind: 'piano', t: 17.05, midi: 71, gain: 0.060, pan: -0.12 },
    { kind: 'box', t: 17.95, midi: 78, gain: 0.054, pan: 0.16 },
    { kind: 'piano', t: 18.65, midi: 74, gain: 0.057, pan: 0.08 },
    { kind: 'box', t: 19.5, midi: 83, gain: 0.052, pan: -0.14 },
    { kind: 'piano', t: 20.8, midi: 40, gain: 0.054, pan: 0.05 },
    { kind: 'piano', t: 21.35, midi: 71, gain: 0.055, pan: 0.12 },
    { kind: 'box', t: 22.1, midi: 79, gain: 0.049, pan: -0.16 },
    { kind: 'piano', t: 22.7, midi: 45, gain: 0.051, pan: 0.05 },
    { kind: 'box', t: 23.45, midi: 76, gain: 0.047, pan: 0.14 },
    // ── storm: sparse low piano + distant box fragments ──
    { kind: 'piano', t: 24.65, midi: 47, gain: 0.060, pan: -0.05 },
    { kind: 'piano', t: 24.75, midi: 54, gain: 0.038, pan: 0.1 },
    { kind: 'box', t: 25.9, midi: 83, gain: 0.032, pan: 0.28 },
    { kind: 'piano', t: 27.2, midi: 43, gain: 0.060, pan: 0.05 },
    { kind: 'piano', t: 27.3, midi: 50, gain: 0.038, pan: -0.1 },
    { kind: 'box', t: 28.95, midi: 81, gain: 0.030, pan: -0.28 },
    { kind: 'piano', t: 30.65, midi: 40, gain: 0.058, pan: -0.05 },
    { kind: 'piano', t: 30.75, midi: 47, gain: 0.038, pan: 0.1 },
    { kind: 'box', t: 31.95, midi: 78, gain: 0.030, pan: 0.24 },
    { kind: 'piano', t: 33.45, midi: 45, gain: 0.054, pan: 0.05 },
    { kind: 'box', t: 34.7, midi: 76, gain: 0.032, pan: -0.2 },
    { kind: 'box', t: 35.55, midi: 74, gain: 0.036, pan: 0.14 },
    // ── outro: theme returns (box + piano warmth) ──
    { kind: 'piano', t: 36.4, midi: 43, gain: 0.052, pan: 0.12 },
    { kind: 'piano', t: 36.48, midi: 50, gain: 0.044, pan: 0.16 },
    { kind: 'piano', t: 36.75, midi: 69, gain: 0.046, pan: -0.14 },
    { kind: 'box', t: 36.85, midi: 78, gain: 0.057, pan: 0.10 },
    { kind: 'piano', t: 37.55, midi: 74, gain: 0.044, pan: 0.14 },
    { kind: 'box', t: 37.65, midi: 81, gain: 0.059, pan: -0.08 },
    { kind: 'piano', t: 38.2, midi: 45, gain: 0.050, pan: -0.12 },
    { kind: 'piano', t: 38.28, midi: 52, gain: 0.042, pan: -0.16 },
    { kind: 'piano', t: 38.4, midi: 76, gain: 0.042, pan: -0.10 },
    { kind: 'box', t: 38.45, midi: 86, gain: 0.065, pan: 0.10 },
    { kind: 'piano', t: 39.2, midi: 69, gain: 0.043, pan: 0.14 },
    { kind: 'box', t: 39.25, midi: 85, gain: 0.057, pan: -0.10 },
    { kind: 'piano', t: 40.0, midi: 38, gain: 0.050, pan: 0.06 },
    { kind: 'piano', t: 40.07, midi: 45, gain: 0.046, pan: 0.10 },
    { kind: 'piano', t: 40.14, midi: 50, gain: 0.042, pan: 0.14 },
    { kind: 'piano', t: 39.95, midi: 74, gain: 0.047, pan: -0.12 },
    { kind: 'box', t: 40.05, midi: 83, gain: 0.059, pan: 0.08 },
    { kind: 'piano', t: 40.65, midi: 69, gain: 0.043, pan: 0.12 },
    { kind: 'box', t: 40.75, midi: 81, gain: 0.061, pan: -0.08 },
    { kind: 'piano', t: 41.35, midi: 74, gain: 0.042, pan: -0.12 },
    { kind: 'box', t: 41.45, midi: 83, gain: 0.055, pan: 0.08 },
    { kind: 'piano', t: 42.0, midi: 81, gain: 0.041, pan: 0.12 },
    { kind: 'box', t: 42.1, midi: 86, gain: 0.063, pan: -0.06 },
    { kind: 'box', t: 42.75, midi: 88, gain: 0.050, pan: 0.10 },
    { kind: 'box', t: 43.25, midi: 86, gain: 0.058, pan: 0.0 },
    { kind: 'piano', t: 43.2, midi: 81, gain: 0.045, pan: -0.05 },
    { kind: 'piano', t: 43.35, midi: 74, gain: 0.040, pan: 0.08 },
  ];

  const gulls = [
    { t: 2.7, calls: 2, pan: 0.55, gain: 0.020, pitch: 0.95, seed: 11 },
    { t: 13.1, calls: 2, pan: -0.55, gain: 0.014, pitch: 1.05, seed: 23 },
    { t: 18.2, calls: 2, pan: 0.50, gain: 0.017, pitch: 1.00, seed: 37 },
    { t: 22.3, calls: 3, pan: -0.4, gain: 0.012, pitch: 0.92, seed: 41 },
    { t: 36.9, calls: 3, pan: -0.5, gain: 0.022, pitch: 1.02, seed: 53 },
    { t: 41.8, calls: 2, pan: 0.45, gain: 0.015, pitch: 0.97, seed: 67 },
  ];

  const thunder = (thunderOverride && thunderOverride.length ? thunderOverride : TIMELINE.audio.thunder).filter((x) => x.t < TIMELINE.duration - 0.5);

  // whale-breach splashes aligned with src/life.js breach windows [4.9,7.9]+13k
  // (splash events at +0.0 / +0.48 / +1.38 / +2.79s; peak at +1.5s; whale on bottle's left side)
  const splashes = [
    { t: 4.95, strength: 0.32, pan: -0.20, seed: 2 },
    { t: 6.30, strength: 0.42, pan: -0.16, seed: 3 },
    { t: 7.72, strength: 0.36, pan: -0.12, seed: 4 },
    { t: 17.95, strength: 0.26, pan: -0.18, seed: 5 },
    { t: 19.30, strength: 0.34, pan: -0.14, seed: 6 },
    { t: 20.72, strength: 0.30, pan: -0.10, seed: 7 },
    { t: 30.95, strength: 0.55, pan: -0.14, seed: 8 },
    { t: 32.30, strength: 0.62, pan: -0.10, seed: 9 },
    { t: 33.72, strength: 0.55, pan: -0.08, seed: 10 },
  ];
  return { pads, subs, keys, gulls, thunder, splashes };
}

// ─────────────────────────────────────────────────────────────────────────────
// Reverb send / stem gains (mix balance in one place)
// ─────────────────────────────────────────────────────────────────────────────
const STEM_GAIN = { pad: 0.9, keys: 2.45, bass: 1.5, sea: 1.0, storm: 1.15, thunder: 2.0, gulls: 2.6 };
const STEM_SEND = { pad: 0.55, keys: 0.72, bass: 0.04, sea: 0.12, storm: 0.07, thunder: 0.32, gulls: 1.35 };
const REVERB_MAKEUP = 0.27; // calibrated: send=1 wet ≈ 0.85x input RMS before makeup

// ─────────────────────────────────────────────────────────────────────────────
// Synthesize full mix (pre-normalization float buffers)
// ─────────────────────────────────────────────────────────────────────────────
export function synthesize(opts = {}) {
  const duration = opts.duration ?? TIMELINE.duration;
  const seed = opts.seed ?? 20261218;
  const N = Math.round(duration * SR);
  const weatherAt = buildWeatherCurve(duration);
  const score = buildScore(opts.thunder);

  const buses = {
    pad: makeBus(N), keys: makeBus(N), bass: makeBus(N),
    sea: makeBus(N), storm: makeBus(N), thunder: makeBus(N), gulls: makeBus(N),
  };

  for (const ev of score.pads) for (const midi of ev.notes) addPad(buses.pad, { ...ev, midi }, N);
  for (const ev of score.subs) addSub(buses.bass, ev, N);
  for (const ev of score.keys) addKeys(buses.keys, ev, N);
  addSea(buses.sea, N, weatherAt, seed + 10);
  for (const ev of score.splashes) addSplash(buses.sea, ev, N);
  addStormWeather(buses.storm, N, weatherAt, seed + 20);
  score.thunder.forEach((ev, i) => addThunder(buses.thunder, { t: ev.t, strength: ev.strength ?? 0.8, seed: seed + i * 17 }, N));
  for (const ev of score.gulls) addGull(buses.gulls, ev, N);

  // ── reverb input from sends ──
  const revInL = new Float32Array(N), revInR = new Float32Array(N);
  for (const name of Object.keys(buses)) {
    const s = STEM_SEND[name], g = STEM_GAIN[name];
    const bL = buses[name].dryL, bR = buses[name].dryR;
    const k = s * g;
    for (let i = 0; i < N; i++) { revInL[i] += bL[i] * k; revInR[i] += bR[i] * k; }
  }
  const wet = freeverb(revInL, revInR, N, { feedback: 0.875, damp: 0.28, predelay: 0.022 });

  // ── master mix ──
  const L = new Float32Array(N), R = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let l = wet.L[i] * REVERB_MAKEUP, r = wet.R[i] * REVERB_MAKEUP;
    for (const name of Object.keys(buses)) {
      const g = STEM_GAIN[name];
      l += buses[name].dryL[i] * g;
      r += buses[name].dryR[i] * g;
    }
    L[i] = l; R[i] = r;
  }

  // ── master HP 26Hz (DC / sub-sonic clean-up) ──
  const mhpL = new Biquad().highpass(26, 0.707), mhpR = new Biquad().highpass(26, 0.707);
  for (let i = 0; i < N; i++) { L[i] = mhpL.process(L[i]); R[i] = mhpR.process(R[i]); }

  // ── global fade in / out ──
  const fiN = Math.round(FADE_IN * SR);
  const foStart = Math.round(FADE_OUT_START * SR);
  for (let i = 0; i < fiN && i < N; i++) { const f = 0.5 - 0.5 * Math.cos(Math.PI * i / fiN); L[i] *= f; R[i] *= f; }
  for (let i = foStart; i < N; i++) {
    const f = 0.5 + 0.5 * Math.cos(Math.PI * (i - foStart) / Math.max(1, N - foStart));
    L[i] *= f; R[i] *= f;
  }

  // ── optional stats (per section, per stem) ──
  const stats = { sections: [], stems: null };
  for (const sec of TIMELINE.sections) {
    const i0 = Math.max(0, Math.round(sec.t0 * SR)), i1 = Math.min(N, Math.round(sec.t1 * SR));
    let sum = 0, pk = 0;
    for (let i = i0; i < i1; i++) { sum += L[i] * L[i] + R[i] * R[i]; pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i])); }
    stats.sections.push({ id: sec.id, label: sec.label, t0: sec.t0, t1: sec.t1, rmsDb: db(Math.sqrt(sum / (2 * Math.max(1, i1 - i0)))), peakDb: db(pk) });
  }
  if (opts.stems) {
    stats.stems = {};
    stats.stemsPeak = {};
    for (const name of Object.keys(buses)) {
      const g = STEM_GAIN[name];
      stats.stems[name] = TIMELINE.sections.map((sec) => {
        const i0 = Math.max(0, Math.round(sec.t0 * SR)), i1 = Math.min(N, Math.round(sec.t1 * SR));
        let sum = 0;
        for (let i = i0; i < i1; i++) sum += buses[name].dryL[i] * buses[name].dryL[i] + buses[name].dryR[i] * buses[name].dryR[i];
        return db(Math.sqrt(sum / (2 * Math.max(1, i1 - i0))) * g);
      });
      stats.stemsPeak[name] = TIMELINE.sections.map((sec) => {
        const i0 = Math.max(0, Math.round(sec.t0 * SR)), i1 = Math.min(N, Math.round(sec.t1 * SR));
        let pk = 0;
        for (let i = i0; i < i1; i++) pk = Math.max(pk, Math.abs(buses[name].dryL[i]), Math.abs(buses[name].dryR[i]));
        return db(pk * g);
      });
    }
    // reverb-only contribution
    stats.stemsPeak.reverb = TIMELINE.sections.map((sec) => {
      const i0 = Math.max(0, Math.round(sec.t0 * SR)), i1 = Math.min(N, Math.round(sec.t1 * SR));
      let pk = 0;
      for (let i = i0; i < i1; i++) pk = Math.max(pk, Math.abs(wet.L[i] * REVERB_MAKEUP), Math.abs(wet.R[i] * REVERB_MAKEUP));
      return db(pk);
    });
    stats.stems.reverb = TIMELINE.sections.map((sec) => {
      const i0 = Math.max(0, Math.round(sec.t0 * SR)), i1 = Math.min(N, Math.round(sec.t1 * SR));
      let sum = 0;
      for (let i = i0; i < i1; i++) { const l = wet.L[i] * REVERB_MAKEUP, r = wet.R[i] * REVERB_MAKEUP; sum += l * l + r * r; }
      return db(Math.sqrt(sum / (2 * Math.max(1, i1 - i0))));
    });
  }
  return { L, R, stats, duration, N };
}

// ─────────────────────────────────────────────────────────────────────────────
// WAV writing & loudness normalization
// ─────────────────────────────────────────────────────────────────────────────
/** Write 16-bit stereo WAV applying `gain`, soft-knee limiter and optional TPDF dither. */
function writeWav16(path, L, R, opts = {}) {
  const gain = opts.gain ?? 1;
  const knee = opts.knee ?? 0.66;
  const ceil = opts.ceil ?? 0.86;
  const dither = opts.dither !== false;
  const N = L.length;
  const out = Buffer.allocUnsafe(44 + N * 4);
  out.write('RIFF', 0); out.writeUInt32LE(36 + N * 4, 4); out.write('WAVE', 8);
  out.write('fmt ', 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(2, 22);
  out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 4, 28); out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(N * 4, 40);
  const rng = mulberry32(0xC0FFEE);
  const span = ceil - knee;
  const lim = (x) => {
    const a = Math.abs(x);
    if (a <= knee) return x;
    const y = knee + span * Math.tanh((a - knee) / span);
    return x < 0 ? -y : y;
  };
  let off = 44;
  let clipCount = 0;
  for (let i = 0; i < N; i++) {
    let l = lim(L[i] * gain), r = lim(R[i] * gain);
    if (dither) { l += (rng() - rng()) / 32768; r += (rng() - rng()) / 32768; }
    let li = Math.round(l * 32767), ri = Math.round(r * 32767);
    if (li > 32767) { li = 32767; clipCount++; } else if (li < -32768) { li = -32768; clipCount++; }
    if (ri > 32767) { ri = 32767; clipCount++; } else if (ri < -32768) { ri = -32768; clipCount++; }
    out.writeInt16LE(li, off); out.writeInt16LE(ri, off + 2); off += 4;
  }
  writeFileSync(path, out);
  return clipCount;
}

export function measureLoudness(wavPath) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', wavPath, '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], { encoding: 'utf8' });
  const s = r.stderr || '';
  const summaryIdx = s.lastIndexOf('Summary:');
  const tail = summaryIdx >= 0 ? s.slice(summaryIdx) : s;
  const grab = (re) => { const m = tail.match(re); return m ? Number(m[1]) : null; };
  return {
    lufs: grab(/I:\s+(-?[\d.]+)\s+LUFS/),
    lra: grab(/LRA:\s+(-?[\d.]+)\s+LU/),
    truePeakDb: grab(/Peak:\s+(-?[\d.]+)\s+dBFS/),
  };
}

/**
 * Generate the soundtrack WAV: synthesize -> normalize to target LUFS / true peak -> write final 16-bit WAV.
 */
export async function generateSoundtrack(opts = {}) {
  const log = opts.log || ((...a) => console.error(...a));
  const quiet = !!opts.quiet;
  const out = resolve(opts.out || join(ROOT, 'video/sea-in-a-bottle.wav'));
  mkdirSync(dirname(out), { recursive: true });
  const targetLufs = opts.targetLufs ?? TIMELINE.audio.lufs ?? -16;
  const truePeak = opts.truePeak ?? TIMELINE.audio.truePeak ?? -1.2;
  const t0 = Date.now();
  const { L, R, stats, duration } = synthesize({ duration: opts.duration ?? TIMELINE.duration, thunder: opts.thunder, seed: opts.seed, stems: !!opts.stems });
  const synthMs = Date.now() - t0;

  // raw peak
  let rawPeak = 0;
  for (let i = 0; i < L.length; i++) { const a = Math.max(Math.abs(L[i]), Math.abs(R[i])); if (a > rawPeak) rawPeak = a; }

  // soft-knee limiter settings: sample ceiling slightly below true-peak target for intersample headroom
  const ceil = Math.pow(10, (truePeak - 0.6) / 20);
  const knee = ceil * 0.78;
  const tmp = out + '.norm.tmp.wav';
  let gain = Math.pow(10, (-20 - db(rawPeak)) / 20) * 2.2; // reasonable first guess (~ -16..-20 range)
  if (!Number.isFinite(gain) || gain <= 0) gain = 1;
  let m = null;
  let clip = 0;
  for (let iter = 0; iter < 6; iter++) {
    clip = writeWav16(tmp, L, R, { gain, knee, ceil, dither: true });
    m = measureLoudness(tmp);
    const delta = targetLufs - (m.lufs ?? targetLufs);
    if (!quiet) log(`[audio] normalize iter ${iter + 1}: gain ${db(gain).toFixed(2)} dB -> ${m.lufs?.toFixed(2)} LUFS, TP ${m.truePeakDb?.toFixed(2)} dBFS, LRA ${m.lra?.toFixed(1)} LU, clips ${clip}`);
    const tpOk = m.truePeakDb === null || m.truePeakDb <= truePeak + 0.15;
    if (Math.abs(delta) <= 0.12 && tpOk) break;
    if (Math.abs(delta) <= 0.12 && !tpOk) gain *= Math.pow(10, (truePeak - 0.15 - m.truePeakDb) / 20);
    else gain *= Math.pow(10, delta / 20);
  }
  // final write + verify
  writeWav16(tmp, L, R, { gain, knee, ceil, dither: true });
  const fin = measureLoudness(tmp);
  renameSync(tmp, out);
  const info = {
    out, duration: L.length / SR, sampleRate: SR, channels: 2, bits: 16,
    lufs: fin.lufs, lra: fin.lra, truePeakDb: fin.truePeakDb,
    gainDb: Math.round(db(gain) * 100) / 100, rawPeakDb: Math.round(db(rawPeak) * 100) / 100,
    synthMs, totalMs: Date.now() - t0, stats,
  };
  return info;
}

/** Config fingerprint for audio cache reuse. */
function audioConfigKey({ targetLufs, truePeak, thunder, duration }) {
  return JSON.stringify({ v: AUDIO_VERSION, duration, targetLufs, truePeak, thunder: thunder ?? TIMELINE.audio.thunder, seed: 20261218 });
}

/**
 * Reuse existing <out> if it matches the config fingerprint; otherwise generate it.
 * Returns info { out, duration, lufs, truePeakDb, reused, ... }.
 */
export async function ensureSoundtrack(opts = {}) {
  const out = resolve(opts.out || join(ROOT, 'video/sea-in-a-bottle.wav'));
  const targetLufs = opts.targetLufs ?? TIMELINE.audio.lufs ?? -16;
  const truePeak = opts.truePeak ?? TIMELINE.audio.truePeak ?? -1.2;
  const duration = opts.duration ?? TIMELINE.duration;
  const key = audioConfigKey({ targetLufs, truePeak, thunder: opts.thunder, duration });
  const sidecar = out + '.json';
  if (!opts.force && existsSync(out) && existsSync(sidecar)) {
    try {
      const meta = JSON.parse(readFileSync(sidecar, 'utf8'));
      if (meta.key === key && statSync(out).size > 100000) {
        opts.log?.(`[audio] reusing ${out} (${meta.lufs?.toFixed?.(1)} LUFS, key match); pass --regen-audio to rebuild`);
        return { out, duration: meta.duration, lufs: meta.lufs, lra: meta.lra, truePeakDb: meta.truePeakDb, reused: true };
      }
    } catch { /* regenerate */ }
  }
  const info = await generateSoundtrack({ ...opts, out, targetLufs, truePeak, duration });
  try { writeFileSync(sidecar, JSON.stringify({ key, ...info, stats: undefined }, null, 2)); } catch { /* ignore */ }
  return { ...info, reused: false };
}

// ─────────────────────────────────────────────────────────────────────────────
// CLI
// ─────────────────────────────────────────────────────────────────────────────
function parseThunderArg(v) {
  return String(v).split(',').map((part) => {
    const [t, s] = part.split(':').map(Number);
    return { t, strength: Number.isFinite(s) ? s : 0.8 };
  }).filter((x) => Number.isFinite(x.t));
}

async function main() {
  const args = parseArgs();
  if (args.help) {
    console.log(`audio-gen.mjs — original procedural soundtrack (Node only, 48kHz stereo WAV, ~-16 LUFS)
Usage: node scripts/audio-gen.mjs [--out video/sea-in-a-bottle.wav] [--regen] [--lufs -16]
                                  [--thunder "27.9:0.85,29.6:0.62,31.0:1.0"] [--stems] [--quiet] [--json]`);
    return;
  }
  const quiet = toBool(args.quiet, false);
  const out = resolve(typeof args.out === 'string' ? args.out : join(ROOT, 'video/sea-in-a-bottle.wav'));
  const opts = {
    out, force: toBool(args.regen, false),
    targetLufs: toNum(args.lufs, TIMELINE.audio.lufs),
    truePeak: toNum(args['true-peak'], TIMELINE.audio.truePeak),
    thunder: args.thunder !== undefined ? parseThunderArg(args.thunder) : undefined,
    stems: toBool(args.stems, false),
    quiet,
  };
  const info = await ensureSoundtrack(opts);
  if (!quiet) {
    console.log(`[audio] ${info.out}`);
    console.log(`[audio] ${info.duration.toFixed(2)}s 48kHz stereo 16-bit  |  ${info.lufs?.toFixed(2)} LUFS, LRA ${info.lra?.toFixed(1)} LU, true peak ${info.truePeakDb?.toFixed(2)} dBFS  |  gain ${info.gainDb ?? '?'} dB  |  synth ${info.synthMs ?? '?'}ms  |  ${info.reused ? 'reused' : 'generated'}`);
    if (info.stats?.sections) {
      console.log('[audio] section levels (final mix, pre-normalization reference):');
      for (const s of info.stats.sections) console.log(`  ${s.id.padEnd(10)} ${s.t0.toFixed(1).padStart(5)}-${s.t1.toFixed(1).padStart(5)}s  RMS ${s.rmsDb.toFixed(1)} dB  peak ${s.peakDb.toFixed(1)} dB`);
    }
    if (info.stats?.stems) {
      console.log('[audio] stem RMS (dB, raw pre-gain) per section:');
      const ids = TIMELINE.sections.map((s) => s.id.padEnd(9)).join(' ');
      console.log(`  ${''.padEnd(9)} ${ids}`);
      for (const [name, vals] of Object.entries(info.stats.stems)) {
        console.log(`  ${name.padEnd(9)} ${vals.map((v) => v.toFixed(1).padStart(9)).join(' ')}   peaks ${(info.stats.stemsPeak[name] || []).map((v) => v.toFixed(1).padStart(6)).join(' ')}`);
      }
    }
  }
  if (args.json) console.log(JSON.stringify(info, null, 2));
}

const isMain = (() => {
  try { return !!process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href; }
  catch { return false; }
})();
if (isMain) {
  main().catch((err) => { console.error('[audio-gen] FAILED:', err && err.stack || err); process.exitCode = 1; });
}
