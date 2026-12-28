// Action timing metrics (docs/gen-bench.md "Action timing"): the phase structure of a limb's strokes, measured the
// same way on generated clips and on retargeted mocap takes. Node and browser safe.
//
// Frames: 60 Hz, every layer, FK (judge/weight.ts weightFrames); world positions Gaussian-smoothed (sigma frames: 1
// generated, 1.5 mocap). A stroke is a peak of a limb point's world speed (wrist, or ankle for kicks) with its onset and
// end where the speed falls under STROKE_EDGE x the peak or reaches a local minimum under half of it. Per stroke:
//   vPeak     peak speed (m/s); peakMean: peak / mean speed over the stroke
//   dur       onset -> end (ms); accel / decel: onset -> peak, peak -> end (ms); tPk: (peak - onset) / dur
//   prep      the same limb's previous stroke when it ends within PREP_GAP_MS of the onset: its duration (ms), its
//             peak over this one's (prepRatio) and whether it went the other way (a wind-up: cos < -0.2; load = 1);
//             pause: the gap between its end and this onset (ms)
//   past      how far (cm) the point travels on along the stroke's direction after the stroke's end point (the follow-
//             through it brakes into), within 300 ms; back: how far it comes back from that furthest point by then
//   still     after the end, the time (ms, capped at 3 s) until the limb moves again (speed > max(0.3, 0.1 vPeak));
//             rec / recRatio: the next stroke's duration and its peak over this one's
//   lag       time (ms, - = before the limb's peak) of the peaks of the pelvis's and the chest's yaw rate and of the
//             shoulder's and the elbow's speed, within [onset - 300 ms, peak + 50 ms]
//   pelvisYaw / chestYaw / lean: their range (deg) over [onset - 300 ms, end + 100 ms] (lean: the hips -> neck line's
//             forward tilt in the pelvis's heading); drop: how far the hips sink (cm) from before the onset to the
//             lowest point up to 200 ms after the end
//   stanceW / stagger: the ankles' separation across / along the pelvis's heading at the peak (cm)
import { HIPS_HEIGHT } from '../skeleton.js';
import type { HumanoidClip, JointName } from '../types.js';
import { quant, weightFrames, type WeightFrames } from './weight.js';

export const TIMING_FPS = 60;
const DT = 1 / TIMING_FPS;
const MS = 1000 / TIMING_FPS;
export const STROKE_EDGE = 0.15;
const PREP_GAP_MS = 300;

export interface Stroke {
  limb: JointName; on: number; pk: number; end: number;
  vPeak: number; peakMean: number; dur: number; accel: number; decel: number; tPk: number; len: number;
  prep: number; prepRatio: number; load: number; pause: number;
  past: number; back: number; still: number; rec: number; recRatio: number;
  lagPelvis: number; lagChest: number; lagShoulder: number; lagElbow: number;
  pelvisYaw: number; chestYaw: number; lean: number; drop: number; stanceW: number; stagger: number;
}
export const STROKE_KEYS = ['vPeak', 'peakMean', 'dur', 'accel', 'decel', 'tPk', 'len', 'prep', 'prepRatio', 'load', 'pause', 'past', 'back', 'still', 'rec', 'recRatio', 'lagPelvis', 'lagChest', 'lagShoulder', 'lagElbow', 'pelvisYaw', 'chestYaw', 'lean', 'drop', 'stanceW', 'stagger'] as const;
export type StrokeKey = (typeof STROKE_KEYS)[number];

function gauss(xs: ArrayLike<number>, sigma: number): Float64Array {
  const n = xs.length, out = new Float64Array(n);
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
function deriv(c: ArrayLike<number>): Float64Array {
  const n = c.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1); out[i] = b > a ? (c[b] - c[a]) / ((b - a) * DT) : 0; }
  return out;
}
const unwrap = (xs: number[]) => { const u = [...xs]; for (let i = 1; i < u.length; i++) { let d = u[i] - u[i - 1]; while (d > 180) { u[i] -= 360; d -= 360; } while (d < -180) { u[i] += 360; d += 360; } } return u; };

const PTS: JointName[] = ['hips', 'neck', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist', 'l_ankle', 'r_ankle'];

export interface TimingTrack {
  n: number;
  P: Record<string, Float64Array[]>;
  speed: Record<string, Float64Array>;
  yawP: Float64Array; yawC: Float64Array; ratePelvis: Float64Array; rateChest: Float64Array;
}

export function timingTrack(fr: WeightFrames, sigma: number): TimingTrack {
  const n = fr.pos.length;
  const P: Record<string, Float64Array[]> = {};
  for (const j of PTS) P[j] = [0, 1, 2].map((a) => gauss(fr.pos.map((p) => p[j][a]), sigma));
  const speed: Record<string, Float64Array> = {};
  for (const j of PTS) { const v = P[j].map(deriv); speed[j] = Float64Array.from({ length: n }, (_, i) => Math.hypot(v[0][i], v[1][i], v[2][i])); }
  const yawP = gauss(unwrap(fr.yaw.map((y) => y.hips)), sigma), yawC = gauss(unwrap(fr.yaw.map((y) => y.chest)), sigma);
  const abs = (a: Float64Array) => a.map(Math.abs);
  return { n, P, speed, yawP, yawC, ratePelvis: abs(deriv(yawP)), rateChest: abs(deriv(yawC)) };
}

export function clipTimingTrack(clip: HumanoidClip, sigma: number): TimingTrack {
  return timingTrack(weightFrames(clip), sigma);
}

/** Strokes of one limb point: speed peaks >= minPeak, each the largest in its own window. */
export function strokesOf(T: TimingTrack, limb: JointName, minPeak = 0.3): { on: number; pk: number; end: number }[] {
  const v = T.speed[limb], n = T.n;
  const out: { on: number; pk: number; end: number }[] = [];
  for (let i = 1; i < n - 1; i++) {
    if (!(v[i] >= v[i - 1] && v[i] > v[i + 1] && v[i] >= minPeak)) continue;
    const vp = v[i];
    let on = i; while (on > 0 && v[on - 1] < v[on] + 1e-9 && v[on] > STROKE_EDGE * vp) on--;
    // through a shoulder of the curve: keep walking back while the speed falls and is not yet a minimum under half
    while (on > 0 && v[on] > STROKE_EDGE * vp && !(v[on - 1] >= v[on] && v[on] < 0.5 * vp)) on--;
    let end = i; while (end < n - 1 && v[end] > STROKE_EDGE * vp && !(v[end + 1] >= v[end] && v[end] < 0.5 * vp)) end++;
    let big = true;
    for (let k = on; k <= end; k++) if (v[k] > vp || (v[k] === vp && k < i)) { big = false; break; }
    if (big) out.push({ on, pk: i, end });
  }
  return out;
}

const SIDE_OF = (limb: JointName) => (limb.startsWith('l_') ? 'l' : 'r');

/** The metrics of one stroke (index k of strokesOf(T, limb)). */
export function strokeMetrics(T: TimingTrack, limb: JointName, all: { on: number; pk: number; end: number }[], k: number): Stroke {
  const { on, pk, end } = all[k];
  const v = T.speed[limb], P = T.P[limb], n = T.n;
  const at = (i: number) => [P[0][i], P[1][i], P[2][i]];
  const sub = (a: number[], b: number[]) => a.map((x, i) => x - b[i]);
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a: number[]) => Math.hypot(a[0], a[1], a[2]);
  const disp = sub(at(end), at(on)); const len = norm(disp);
  const dir = len > 1e-6 ? disp.map((x) => x / len) : [0, 0, 0];
  const vPeak = v[pk];
  let s = 0; for (let i = on; i <= end; i++) s += v[i];
  const peakMean = vPeak / (s / (end - on + 1));
  const dur = (end - on) * MS;
  // preparation: the previous stroke if it ends close to the onset
  const prev = k > 0 && all[k - 1].end >= on - PREP_GAP_MS / MS ? all[k - 1] : undefined;
  let prep = 0, prepRatio = NaN, load = 0, pause = NaN;
  if (prev) {
    const pd = sub(at(prev.end), at(prev.on)); const pl = norm(pd);
    prep = (prev.end - prev.on) * MS; prepRatio = v[prev.pk] / vPeak; pause = Math.max(0, on - prev.end) * MS;
    load = pl > 1e-6 && dot(pd, dir) / pl < -0.2 ? 1 : 0;
  }
  // follow-through past the end point along the stroke direction, within 300 ms
  const w1 = Math.min(n - 1, end + Math.round(0.3 * TIMING_FPS));
  const proj = (i: number) => dot(sub(at(i), at(on)), dir);
  let ext = proj(end), extI = end; for (let i = end; i <= w1; i++) if (proj(i) > ext) { ext = proj(i); extI = i; }
  const past = 100 * (ext - proj(end));
  let back = 0; for (let i = extI; i <= w1; i++) back = Math.max(back, 100 * (ext - proj(i)));
  // stillness after, recovery
  const thr = Math.max(0.3, 0.1 * vPeak);
  let j = end; while (j < n - 1 && v[j] <= thr) j++;
  const still = Math.min(3000, (j - end) * MS);
  const next = all[k + 1] && all[k + 1].on - end < 2 * TIMING_FPS ? all[k + 1] : undefined;
  const rec = next ? (next.end - next.on) * MS : NaN, recRatio = next ? v[next.pk] / vPeak : NaN;
  // kinetic chain
  const a0 = Math.max(0, on - Math.round(0.3 * TIMING_FPS)), a1 = Math.min(n - 1, pk + 3);
  const argmax = (a: Float64Array) => { let b = a0; for (let i = a0; i <= a1; i++) if (a[i] > a[b]) b = i; return (b - pk) * MS; };
  const sd = SIDE_OF(limb);
  const arm = limb.endsWith('wrist');
  const lagPelvis = argmax(T.ratePelvis), lagChest = argmax(T.rateChest);
  const lagShoulder = arm ? argmax(T.speed[`${sd}_shoulder`]) : NaN, lagElbow = arm ? argmax(T.speed[`${sd}_elbow`]) : NaN;
  const r0 = a0, r1 = Math.min(n - 1, end + 6);
  const range = (a: ArrayLike<number>, i0: number, i1: number) => { let lo = Infinity, hi = -Infinity; for (let i = i0; i <= i1; i++) { lo = Math.min(lo, a[i]); hi = Math.max(hi, a[i]); } return hi - lo; };
  const pelvisYaw = range(T.yawP, r0, r1), chestYaw = range(T.yawC, r0, r1);
  const leanS = Float64Array.from({ length: r1 - r0 + 1 }, (_, q) => {
    const i = r0 + q, y = (T.yawP[i] * Math.PI) / 180;
    const dx = T.P.neck[0][i] - T.P.hips[0][i], dy = T.P.neck[1][i] - T.P.hips[1][i], dz = T.P.neck[2][i] - T.P.hips[2][i];
    return (Math.atan2(dx * Math.sin(y) + dz * Math.cos(y), dy) * 180) / Math.PI;
  });
  const lean = range(leanS, 0, leanS.length - 1);
  let hi = -Infinity; for (let i = a0; i <= on; i++) hi = Math.max(hi, T.P.hips[1][i]);
  let lo = Infinity; for (let i = on; i <= Math.min(n - 1, end + 12); i++) lo = Math.min(lo, T.P.hips[1][i]);
  const drop = 100 * (hi - lo);
  const y = (T.yawP[pk] * Math.PI) / 180;
  const ax = T.P.l_ankle[0][pk] - T.P.r_ankle[0][pk], az = T.P.l_ankle[2][pk] - T.P.r_ankle[2][pk];
  const stanceW = 100 * Math.abs(ax * Math.cos(y) - az * Math.sin(y)), stagger = 100 * Math.abs(ax * Math.sin(y) + az * Math.cos(y));
  return {
    limb, on: on * MS, pk: pk * MS, end: end * MS, vPeak, peakMean, dur, accel: (pk - on) * MS, decel: (end - pk) * MS, tPk: (pk - on) / Math.max(1, end - on), len,
    prep, prepRatio, load, pause, past, back, still, rec, recRatio, lagPelvis, lagChest, lagShoulder, lagElbow, pelvisYaw, chestYaw, lean, drop, stanceW, stagger,
  };
}

/** A clip's standing hips height test for a stroke (strikes from a crouch or the floor are left out). */
export function standingAt(T: TimingTrack, i: number): boolean { return T.P.hips[1][Math.min(T.n - 1, Math.max(0, i))] > 0.75 * HIPS_HEIGHT; }

export interface StrokeSummary { n: number; p50: Record<StrokeKey, number>; p25: Record<StrokeKey, number>; p75: Record<StrokeKey, number> }
export function summarizeStrokes(ss: Stroke[]): StrokeSummary {
  const pick = (q: number) => Object.fromEntries(STROKE_KEYS.map((k) => [k, quant(ss.map((s) => s[k]), q)])) as Record<StrokeKey, number>;
  return { n: ss.length, p50: pick(0.5), p25: pick(0.25), p75: pick(0.75) };
}
