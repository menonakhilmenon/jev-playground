// Flow metrics (docs/gen-bench.md "Flow"): how a clip moves through its beat boundaries, measured on the sampled body.
// Node and browser safe (no I/O). Used by scripts/beat-flow-metrics.ts and the --ab-compile --flow report column.
//
// The body is sampled at 60 Hz (sampleClip, every layer) and put through FK; world positions are smoothed with a
// Gaussian of sigma frames (1 for generated clips, 4 for mocap takes: their jitter), then differentiated.
//   body speed     the mean world speed over the 17 joints, smoothed again (sigma 50 ms) for minima and dips
//   boundary       beatTimes(clip)[n].startMs, n >= 1: the moment the transition into beat n starts
//   dip            at a boundary: the lowest body speed within +-150 ms over the lower of the peaks within 600 ms on
//                  either side (0 = a dead stop; real takes sit near 0.36 at their own minima); < 0.15 = a full stop
//   trough         the contiguous time the body speed stays below 0.35 x the clip's p95 speed around the event (ms)
//   minima         prominent minima: the speed falls to <= 50 % of the lower neighbouring peak within +-500 ms; deep:
//                  below 15 % of it (per second of clip)
//   still          the share of frames below 20 % of the clip's p95 body speed
//   acc at keys    the mean body acceleration within +-1 frame of a key over the mean elsewhere (1 = no bunching)
//   acc p99        the clip's 99th percentile body acceleration (m/s^2)
//   PJ / AUJ       FlowMDM-style transition jerk: the peak and the integral (over time) of the body-mean jerk
//                  magnitude within +-300 ms of each boundary (m/s^3 and m/s^2)
//   stop spread    at each boundary, the time between the first and last local speed minimum of the parts that move
//                  (wrists, elbows, head, chest, hips; within +-250 ms; ms)
// Mode 'noidle' samples the same clip with the idle layer off (IdleSpec.strength 0): the action's own continuity,
// without the summed sines that fill a hold frame by frame.
import { beatTimes, sampleClip, sampleKeysRaw } from '../sample.js';
import { fk } from '../skeleton.js';
import { JOINTS, type HumanoidClip, type JointName } from '../types.js';
import type { LaggedClip } from '../sample.js';

export const FLOW_FPS = 60;
const DT = 1 / FLOW_FPS;
const PARTS: JointName[] = ['l_wrist', 'r_wrist', 'l_elbow', 'r_elbow', 'head', 'chest', 'hips'];

export interface BeatFlow {
  durS: number;
  /** per boundary: dip ratio (NaN when the neighbouring peaks are below 0.05 m/s: nothing moves there) */
  dips: number[];
  /** per boundary: trough width (ms; 0 = the boundary is not in a trough) */
  troughs: number[];
  /** per boundary: peak and area of the body-mean jerk within +-300 ms */
  pj: number[];
  auj: number[];
  /** per boundary: the parts' stop spread (ms), where >= 3 parts stop */
  spread: number[];
  minima: number;
  deep: number;
  still: number;
  accNear: number;
  accFar: number;
  accP99: number;
  /** prominent minima's dip ratios */
  minRatios: number[];
}

function gauss(xs: Float64Array | number[], sigma: number): Float64Array {
  const n = xs.length;
  const out = new Float64Array(n);
  if (sigma <= 0) { for (let i = 0; i < n; i++) out[i] = xs[i]; return out; }
  const R = Math.ceil(3 * sigma);
  const w = Array.from({ length: 2 * R + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * sigma * sigma)));
  for (let i = 0; i < n; i++) {
    let a = 0, b = 0;
    for (let k = -R; k <= R; k++) { const j = Math.min(n - 1, Math.max(0, i + k)); a += w[k + R] * xs[j]; b += w[k + R]; }
    out[i] = a / b;
  }
  return out;
}
function deriv(c: Float64Array): Float64Array {
  const n = c.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1); out[i] = b > a ? (c[b] - c[a]) / ((b - a) * DT) : 0; }
  return out;
}
const quant = (xs: ArrayLike<number>, p: number) => {
  const a = Array.from(xs).filter(Number.isFinite).sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.max(0, Math.round(p * (a.length - 1))))] : NaN;
};

/** World joint positions at 60 Hz (every layer; the idle layer off in 'noidle'). */
export function flowPositions(clip: HumanoidClip, mode: 'full' | 'noidle' = 'full'): Record<string, [number, number, number]>[] {
  const lc = clip as LaggedClip;
  const c: HumanoidClip = mode === 'noidle' && lc.idle ? ({ ...lc, idle: { ...lc.idle, strength: 0 } } as LaggedClip) : clip;
  const n = Math.floor((c.durationMs / 1000) * FLOW_FPS) + 1;
  const out: Record<string, [number, number, number]>[] = [];
  for (let i = 0; i < n; i++) {
    const s = sampleClip(c, Math.min(c.durationMs, (i * 1000) / FLOW_FPS));
    out.push(fk(s.joints, s.root) as Record<string, [number, number, number]>);
  }
  return out;
}

/** Prominent minima of s: <= relDepth of the lower neighbouring peak within W frames, that peak >= absMin. */
function minimaOf(s: Float64Array, W = 30, relDepth = 0.5, absMin = 0.05) {
  const res: { i: number; ratio: number }[] = [];
  for (let i = 1; i < s.length - 1; i++) {
    if (!(s[i] <= s[i - 1] && s[i] < s[i + 1])) continue;
    let L = 0, R = 0;
    for (let k = Math.max(0, i - W); k <= i; k++) L = Math.max(L, s[k]);
    for (let k = i; k <= Math.min(s.length - 1, i + W); k++) R = Math.max(R, s[k]);
    const pk = Math.min(L, R);
    if (pk < absMin) continue;
    const ratio = s[i] / pk;
    if (ratio > relDepth) continue;
    const last = res[res.length - 1];
    if (last && i - last.i < 6) { if (s[i] < s[last.i]) res[res.length - 1] = { i, ratio }; continue; }
    res.push({ i, ratio });
  }
  return res;
}

/**
 * Flow metrics of a sampled body. `events` = frame indices of the boundaries (generated clips) or undefined (a mocap
 * take: its prominent minima stand in for the boundaries); `keys` = frame indices of the keys (acc at keys).
 */
export function flowOfPositions(pos: Record<string, [number, number, number]>[], sigma: number, events?: number[], keys?: number[]): BeatFlow {
  const n = pos.length;
  const sp: Record<string, Float64Array> = {};
  const body = new Float64Array(n), acc = new Float64Array(n), jerk = new Float64Array(n);
  for (const j of JOINTS) {
    const ch = [0, 1, 2].map((a) => gauss(pos.map((p) => p[j][a]), sigma));
    const v = ch.map(deriv), a = v.map(deriv), jk = a.map(deriv);
    const s = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      s[i] = Math.hypot(v[0][i], v[1][i], v[2][i]);
      body[i] += s[i] / JOINTS.length;
      acc[i] += Math.hypot(a[0][i], a[1][i], a[2][i]) / JOINTS.length;
      jerk[i] += Math.hypot(jk[0][i], jk[1][i], jk[2][i]) / JOINTS.length;
    }
    sp[j] = s;
  }
  const sm = gauss(body, 3);
  const durS = (n - 1) / FLOW_FPS;
  const p95 = quant(sm, 0.95);
  const mins = minimaOf(sm);
  const ev = events ?? mins.map((m) => m.i);
  const trough = (i: number) => {
    const thr = 0.35 * p95;
    if (!(sm[i] < thr)) return 0;
    let a = i, b = i;
    while (a > 0 && sm[a - 1] < thr) a--;
    while (b < n - 1 && sm[b + 1] < thr) b++;
    return ((b - a + 1) * 1000) / FLOW_FPS;
  };
  const dips: number[] = [], troughs: number[] = [], pj: number[] = [], auj: number[] = [], spread: number[] = [];
  const ps: Record<string, Float64Array> = {};
  for (const j of PARTS) ps[j] = gauss(sp[j], 3);
  for (const b of ev) {
    if (b < 0 || b >= n) continue;
    let mn = Infinity, L = 0, R = 0;
    for (let x = Math.max(0, b - 9); x <= Math.min(n - 1, b + 9); x++) mn = Math.min(mn, sm[x]);
    for (let x = Math.max(0, b - 36); x <= b; x++) L = Math.max(L, sm[x]);
    for (let x = b; x <= Math.min(n - 1, b + 36); x++) R = Math.max(R, sm[x]);
    dips.push(Math.min(L, R) > 0.05 ? mn / Math.min(L, R) : NaN);
    troughs.push(trough(b));
    let pk = 0, ar = 0;
    for (let x = Math.max(0, b - 18); x <= Math.min(n - 1, b + 18); x++) { pk = Math.max(pk, jerk[x]); ar += jerk[x] * DT; }
    pj.push(pk); auj.push(ar);
    const ts: number[] = [];
    for (const j of PARTS) {
      const s = ps[j];
      let top = 0;
      for (let x = Math.max(0, b - 30); x <= Math.min(n - 1, b + 30); x++) top = Math.max(top, s[x]);
      if (top < 0.15) continue;
      let best = -1, bd = Infinity;
      for (let x = Math.max(1, b - 15); x <= Math.min(n - 2, b + 15); x++) if (s[x] <= s[x - 1] && s[x] < s[x + 1] && s[x] < 0.6 * top && Math.abs(x - b) < bd) { bd = Math.abs(x - b); best = x; }
      if (best >= 0) ts.push(best);
    }
    if (ts.length >= 3) spread.push(((Math.max(...ts) - Math.min(...ts)) * 1000) / FLOW_FPS);
  }
  let aN = 0, nN = 0, aF = 0, nF = 0;
  if (keys?.length) {
    const near = new Uint8Array(n);
    for (const i of keys) for (let x = i - 1; x <= i + 1; x++) if (x >= 0 && x < n) near[x] = 1;
    for (let i = 0; i < n; i++) { if (near[i]) { aN += acc[i]; nN++; } else { aF += acc[i]; nF++; } }
  }
  let still = 0;
  for (let i = 0; i < n; i++) if (sm[i] < 0.2 * p95) still++;
  return {
    durS, dips, troughs, pj, auj, spread,
    minima: mins.length, deep: mins.filter((m) => m.ratio < 0.15).length, still: still / n,
    accNear: nN ? aN / nN : NaN, accFar: nF ? aF / nF : NaN, accP99: quant(acc, 0.99),
    minRatios: mins.map((m) => m.ratio),
  };
}

/** Flow metrics of a generated clip at its beat boundaries. */
export function clipFlow(clip: HumanoidClip, mode: 'full' | 'noidle' = 'full'): BeatFlow {
  const pos = flowPositions(clip, mode);
  const toF = (t: number) => Math.round((t / 1000) * FLOW_FPS);
  const boundaries = beatTimes(clip).slice(1).map((s) => toF(s.startMs));
  return flowOfPositions(pos, 1, boundaries, clip.keys.map((k) => toF(k.tMs)));
}

export interface FlowSummary {
  clips: number;
  boundaries: number;
  dipP50: number;
  /** share of boundaries that are a full stop (dip < 0.15) */
  stopShare: number;
  troughP50: number;
  troughP75: number;
  minimaPerS: number;
  deepPerS: number;
  still: number;
  accKeyRatio: number;
  accP99: number;
  pjP50: number;
  aujP50: number;
  spreadP50: number;
  minDipP50: number;
}

/** Aggregate over clips (dips, troughs, jerk: over all boundaries; rates: over the total time; still, acc: clip means / median). */
export function summarizeFlow(rows: BeatFlow[]): FlowSummary {
  const all = (f: (r: BeatFlow) => number[]) => rows.flatMap(f);
  const dips = all((r) => r.dips).filter(Number.isFinite);
  const tot = rows.reduce((a, r) => a + r.durS, 0) || 1;
  const mean = (xs: number[]) => { const v = xs.filter(Number.isFinite); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
  return {
    clips: rows.length,
    boundaries: dips.length,
    dipP50: quant(dips, 0.5),
    stopShare: dips.length ? dips.filter((d) => d < 0.15).length / dips.length : NaN,
    troughP50: quant(all((r) => r.troughs), 0.5),
    troughP75: quant(all((r) => r.troughs), 0.75),
    minimaPerS: rows.reduce((a, r) => a + r.minima, 0) / tot,
    deepPerS: rows.reduce((a, r) => a + r.deep, 0) / tot,
    still: mean(rows.map((r) => r.still)),
    accKeyRatio: mean(rows.map((r) => r.accNear)) / mean(rows.map((r) => r.accFar)),
    accP99: quant(rows.map((r) => r.accP99), 0.5),
    pjP50: quant(all((r) => r.pj), 0.5),
    aujP50: quant(all((r) => r.auj), 0.5),
    spreadP50: quant(all((r) => r.spread), 0.5),
    minDipP50: quant(all((r) => r.minRatios), 0.5),
  };
}

/**
 * Stops at the craft keys: per anticipation / overshoot / plain pose key between two moves (not inside dense gait,
 * cycle, dance, real or blend chains), the key interpolation's body speed at the key over the lower of the two
 * neighbouring segments' peaks (< 0.1 = the whole body stops on the key). Keys only (no lag, no layers).
 */
export function keyStops(clip: HumanoidClip): { kind: string; ratio: number }[] {
  const K = clip.keys, n = K.length;
  if (n < 3) return [];
  const dur = K[n - 1].tMs;
  const tg = (clip as LaggedClip).tangents;
  const at = (t: number) => { const s = sampleKeysRaw(K, Math.max(0, Math.min(dur, t)), tg); return fk(s.joints, s.root); };
  const vAt = (t: number) => { const a = at(t - 4), b = at(t + 4); return JOINTS.reduce((s, j) => s + Math.hypot(b[j][0] - a[j][0], b[j][1] - a[j][1], b[j][2] - a[j][2]), 0) / JOINTS.length / 0.008; };
  const segPeak = (i: number) => { let m = 0; for (let u = 0.1; u < 0.95; u += 0.2) m = Math.max(m, vAt(K[i].tMs + u * (K[i + 1].tMs - K[i].tMs))); return m; };
  const dense = (x: number) => (K[x].easing ?? 'linear') === 'linear' && K[x + 1].tMs - K[x].tMs <= 130;
  const out: { kind: string; ratio: number }[] = [];
  const DENSE_ROLES = new Set(['gait', 'cycle', 'dance', 'real', 'blend', 'air']);
  for (let i = 1; i < n - 1; i++) {
    const k = K[i] as HumanoidClip['keys'][number] & { role?: string };
    if (k.kind !== 'anticipation' && k.kind !== 'overshoot' && k.kind !== 'pose') continue;
    if (dense(i - 1) || dense(i) || (k.role && DENSE_ROLES.has(k.role))) continue;
    if (K[i + 1].tMs - k.tMs < 20 || k.tMs - K[i - 1].tMs < 20) continue;
    const pk = Math.min(segPeak(i - 1), segPeak(i));
    if (pk < 0.05) continue;
    out.push({ kind: k.kind, ratio: vAt(k.tMs) / pk });
  }
  return out;
}

/**
 * Real-take reference (aggregates only): the 174 retargeted motionlib takes (CMU, Bandai Namco; docs/motionlib.md)
 * through the same measurement at sigma 4 frames (mocap jitter removed), their prominent minima standing in for the
 * boundaries. Computed by `scripts/beat-flow-metrics.ts --real`.
 */
export const REAL_FLOW: Partial<FlowSummary> = {
  clips: 174, boundaries: 402, dipP50: 0.345, stopShare: 0.072, troughP50: 333, troughP75: 667, minimaPerS: 0.32, deepPerS: 0.016,
  still: 0.221, accP99: 4.18, pjP50: 26.8, aujP50: 8.9, spreadP50: 117,
};
