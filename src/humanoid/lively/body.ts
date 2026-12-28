// Body weight (docs/gen-bench.md "Weight"): the hips and knees carry the upper body's moves on a standing generic clip.
// Sample time, inside the stance layer (layer.ts applyStance): the legs are solved onto the planted feet as for every
// other stance offset. Browser-safe, deterministic: a pure function of the clip's keys.
//
// The weight metrics (src/humanoid/judge/weight.ts) against the motionlib takes found the hips moving about as much as
// real ones, but not with the action: the hips' speed against the hands' r 0.08 (real 0.39), the vertical 0.07 (real
// 0.25); a trunk bent or an arm reached forward with the hips staying where they were (fore / aft counterbalance r
// -0.14, slope -0.09; real -0.64, -0.41); a trunk twisted over a still pelvis (chest against pelvis p95 per clip, p90
// over clips 41 deg, real 20). Three mechanisms and a free knee, each with its own switch (read when the clip is
// compiled; on unless set to 0, all four 0 is byte-identical to before):
//
//   counter  HUMANOID_COUNTER    the hips go back as the upper body's centre of mass goes forward of them (and
//                                forward as it goes back): BODY.counter of the offset, saturating at BODY.counterMax
//   give     HUMANOID_KNEE_GIVE  the knees give with the effort of a move (the upper body's speed relative to the hips)
//                                and come back up: the pelvis sinks BODY.give per m/s, at most BODY.giveMax
//   turn     HUMANOID_HIP_TURN   the pelvis turns under a twisted trunk (BODY.turn of the keyed spine + chest twist, at
//                                most BODY.turnMax), the spine and chest give it back (the chest keeps its heading)
//   freeKnee HUMANOID_FREE_KNEE  the unloaded knee bends more (BODY.freeKnee per unit of weight) and the pelvis rolls
//                                onto it (BODY.roll)
//
// Each target is read off the keys BODY.leadMs ahead (the body moves first) and played through a damped spring
// (BODY.hz, BODY.zeta: it lags a little, overshoots a little and settles after the move stops). The track is computed
// once per clip at 60 Hz over the key path (cached on the spec) and read with Catmull-Rom interpolation.
import { COM_WEIGHTS } from '../judge/beats.js';
import { fk } from '../skeleton.js';
import { evalGate } from './spec.js';
import { JOINTS, type Euler, type JointName, type RootTransform } from '../types.js';

export const BODY = {
  leadMs: 120,
  hz: 1.8, zeta: 0.55,
  /** counter: hips fore / aft (m) per m of the upper body's centre of mass ahead of the hips (real slope -0.41). */
  counter: 0.6, counterMax: 0.06,
  /** give: pelvis sink (m) per m/s of the upper body's speed relative to the hips, at most giveMax (m). */
  give: 0.15, giveMax: 0.05, giveHz: 2.4, giveZeta: 0.45,
  /** turn: the pelvis's share of the keyed trunk twist (spine + chest yaw), at most turnMax deg. */
  turn: 0.6, turnMax: 28,
  /** turn: the weight goes onto the foot on the turn's side (lateral weight units at turnMax). */
  turnLoad: 0.8,
  /** freeKnee: the unloaded knee's extra bend (deg) per unit of lateral weight (the stance's own is 3). */
  freeKnee: 9,
  /** freeKnee: pelvis roll (deg) at full weight, the free hip dropping onto the bending knee (the stance's own 1.8; real p95 6.3). */
  roll: 4.5,
} as const;

export interface BodySpec { dur: number; counter?: 1; give?: 1; turn?: 1; freeKnee?: 1 }
const envOf = (k: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k];
export const counterOn = (): boolean => envOf('HUMANOID_COUNTER') !== '0';
export const giveOn = (): boolean => envOf('HUMANOID_KNEE_GIVE') !== '0';
export const hipTurnOn = (): boolean => envOf('HUMANOID_HIP_TURN') !== '0';
export const freeKneeOn = (): boolean => envOf('HUMANOID_FREE_KNEE') !== '0';
/** HUMANOID_IDLE_CALM=1: a generic clip's idle weight sway at IDLE_CALM_SHIFT x the idle channel's (lively/spec.ts
 *  LIVELY_IDLE_SHIFT otherwise): the hips' lateral travel over the feet was 15 cm (p95 - p05, real 4.3). */
export const IDLE_CALM_SHIFT = 1;
export const idleCalmOn = (): boolean => envOf('HUMANOID_IDLE_CALM') === '1';
/** The clip's body spec for the switches set, or undefined when none is. */
export function bodySpecOf(durationMs: number): BodySpec | undefined {
  const s: BodySpec = { dur: Math.round(durationMs), ...(counterOn() ? { counter: 1 as const } : {}), ...(giveOn() ? { give: 1 as const } : {}), ...(hipTurnOn() ? { turn: 1 as const } : {}), ...(freeKneeOn() ? { freeKnee: 1 as const } : {}) };
  return s.counter || s.give || s.turn || s.freeKnee ? s : undefined;
}

type Chain = (tMs: number, only?: readonly JointName[]) => Record<JointName, Euler>;
const UPPER: readonly JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const UW = UPPER.reduce((a, j) => a + COM_WEIGHTS[j], 0);
const ZERO: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 };
const FPS = 60, DT = 1 / FPS, PAD = 0.5;

/** The upper body's centre of mass relative to the hips joint (root frame: x left, y up, z forward; m). */
function upperCom(j: Record<JointName, Euler>): [number, number, number] {
  const p = fk(j, ZERO);
  const h = p.hips;
  let x = 0, y = 0, z = 0;
  for (const n of UPPER) { const k = COM_WEIGHTS[n] / UW; x += k * (p[n][0] - h[0]); y += k * (p[n][1] - h[1]); z += k * (p[n][2] - h[2]); }
  return [x, y, z];
}
const REST = (() => { const z = {} as Record<JointName, Euler>; for (const j of JOINTS) z[j] = [0, 0, 0]; return upperCom(z); })();

interface Track { t0: number; fore: Float64Array; dip: Float64Array; yaw: Float64Array }
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Frames either side of the track gate's min filter (it fades out before the stance gate does) and its smoothing sigma. */
const GATE_MIN_FR = 15, GATE_SIGMA_FR = 5;
function gaussA(x: Float64Array, sigma: number): Float64Array {
  const n = x.length, out = new Float64Array(n), R = Math.ceil(3 * sigma);
  const w = Array.from({ length: 2 * R + 1 }, (_, k) => Math.exp(-((k - R) ** 2) / (2 * sigma * sigma)));
  for (let i = 0; i < n; i++) { let a = 0, b = 0; for (let k = -R; k <= R; k++) { const j = Math.min(n - 1, Math.max(0, i + k)); a += w[k + R] * x[j]; b += w[k + R]; } out[i] = a / b; }
  return out;
}
const cache = new WeakMap<object, Track>();

/** Second-order spring through a target series (dt each), from rest at the first target. */
function spring(x: Float64Array, hz: number, zeta: number): Float64Array {
  const w = 2 * Math.PI * hz, out = new Float64Array(x.length);
  let p = x[0], v = 0;
  const sub = 4, h = DT / sub;
  for (let i = 0; i < x.length; i++) {
    for (let s = 0; s < sub; s++) { v += h * (w * w * (x[i] - p) - 2 * zeta * w * v); p += h * v; }
    out[i] = p;
  }
  return out;
}
const sat = (x: number, m: number) => m * Math.tanh(x / m);

function build(spec: BodySpec, chain: Chain, gate: [number, number][]): Track {
  const t0 = -PAD * 1000, n = Math.ceil((spec.dur / 1000 + 2 * PAD) * FPS) + 1;
  const lead = BODY.leadMs;
  const tAt = (i: number) => Math.max(0, Math.min(spec.dur, t0 + (i * 1000) / FPS + lead));
  // the track's own gate, from the keys: the stance's gate keys, flat feet, straight knees, no side bend (the stance
  // layer's gate, read off the sampled pose, can open in two frames, a bounce's knees straightening, and the offsets
  // the springs had built up jumped in with it); min-filtered so it closes before the stance's does, then smoothed
  const gk = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = Math.max(0, Math.min(spec.dur, t0 + (i * 1000) / FPS));
    const j = chain(t);
    const p = fk(j, ZERO);
    const flat = 1 - ss((Math.abs(p.l_ankle[1] - p.r_ankle[1]) - 0.01) / 0.02);
    const knees = 1 - ss((Math.max(j.l_knee[0], j.r_knee[0]) - 14) / 10);
    const bend = 1 - ss((Math.abs(j.spine[2] + j.chest[2] + j.hips[2]) - 8) / 10);
    gk[i] = evalGate(gate, t) * flat * knees * bend;
  }
  const gm = new Float64Array(n);
  for (let i = 0; i < n; i++) { let m = 1; for (let k = Math.max(0, i - GATE_MIN_FR); k <= Math.min(n - 1, i + GATE_MIN_FR); k++) m = Math.min(m, gk[k]); gm[i] = m; }
  const G = gaussA(gm, GATE_SIGMA_FR);
  const U = Array.from({ length: n }, (_, i) => upperCom(chain(tAt(i), UPPER.concat(['hips']))));
  const fore = new Float64Array(n), effort = new Float64Array(n), yaw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    fore[i] = spec.counter ? -sat(BODY.counter * (U[i][2] - REST[2]), BODY.counterMax) : 0;
    if (spec.give) {
      const a = U[Math.max(0, i - 1)], b = U[Math.min(n - 1, i + 1)], dt = (Math.min(n - 1, i + 1) - Math.max(0, i - 1)) * DT;
      effort[i] = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / dt;
    }
    if (spec.turn) { const j = chain(tAt(i), ['spine', 'chest']); yaw[i] = sat(BODY.turn * (j.spine[1] + j.chest[1]), BODY.turnMax); }
  }
  // the effort smoothed over ~100 ms before it drives the sink (a single fast frame is not a load)
  const sm = new Float64Array(n);
  const R = 6, wts = Array.from({ length: 2 * R + 1 }, (_, k) => Math.exp(-((k - R) ** 2) / (2 * 3 * 3)));
  for (let i = 0; i < n; i++) { let a = 0, b = 0; for (let k = -R; k <= R; k++) { const j = Math.min(n - 1, Math.max(0, i + k)); a += wts[k + R] * effort[j]; b += wts[k + R]; } sm[i] = -sat(BODY.give * (a / b), BODY.giveMax); }
  const gated = (x: Float64Array) => x.map((v, i) => v * G[i]);
  return { t0, fore: gated(spec.counter ? spring(fore, BODY.hz, BODY.zeta) : fore), dip: gated(spec.give ? spring(sm, BODY.giveHz, BODY.giveZeta) : sm), yaw: gated(spec.turn ? spring(yaw, BODY.hz, BODY.zeta) : yaw) };
}

function cr(a: Float64Array, t: number, t0: number): number {
  const u = ((t - t0) / 1000) * FPS, n = a.length;
  const i = Math.max(0, Math.min(n - 2, Math.floor(u))), f = Math.max(0, Math.min(1, u - i));
  const p0 = a[Math.max(0, i - 1)], p1 = a[i], p2 = a[i + 1], p3 = a[Math.min(n - 1, i + 2)];
  return 0.5 * (2 * p1 + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (-p0 + 3 * p1 - 3 * p2 + p3) * f * f * f);
}

/** The body's offsets at t: hips fore / aft (m, + forward), pelvis sink (m, <= 0 down), pelvis turn (deg, + left),
 *  lateral weight (w units, + left) and the free knee's bend per unit weight (deg). */
export function bodyAt(spec: BodySpec, chain: Chain, t: number, gate: [number, number][]): { fore: number; dip: number; yaw: number; load: number; freeKnee: number; roll?: number } {
  if (!spec.counter && !spec.give && !spec.turn) return { fore: 0, dip: 0, yaw: 0, load: 0, freeKnee: BODY.freeKnee, roll: BODY.roll };
  let tr = cache.get(spec);
  if (!tr) { tr = build(spec, chain, gate); cache.set(spec, tr); }
  const yaw = spec.turn ? cr(tr.yaw, t, tr.t0) : 0;
  return { fore: spec.counter ? cr(tr.fore, t, tr.t0) : 0, dip: spec.give ? Math.min(0, cr(tr.dip, t, tr.t0)) : 0, yaw, load: (BODY.turnLoad * yaw) / BODY.turnMax, freeKnee: spec.freeKnee ? BODY.freeKnee : 3, ...(spec.freeKnee ? { roll: BODY.roll } : {}) };
}
