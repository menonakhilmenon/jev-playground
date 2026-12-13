// Clip sampling: per-joint quaternion slerp with per-key easing, root lerp; kinematic traces via fk.
// Browser-safe.

import { Quaternion } from 'three';
import { JOINTS, type Euler, type HumanoidClip, type JointName, type JointTrace, type LeadPart, type RootTransform } from './types.js';
import { eulerToQuat, fk, groundOffset, quatToEuler } from './skeleton.js';
import { cubicBezier, parseEasing, type EasingFn } from '../engine/easing.js';
import { applyIdle, type IdleSpec } from './idle.js';
import { applyStyleEvents, type StyleSpec } from './personality/events.js';
import { applyLively } from './lively/layer.js';
import type { LivelySpec } from './lively/spec.js';
import { projectFeasible } from './anatomy/feasible.js';
import { applySecondary, secondaryTable } from './secondary/apply.js';
import type { SecondarySpec } from './secondary/params.js';

const NAMED: Record<string, [number, number, number, number] | null> = {
  linear: null,
  ease_in_out: [0.42, 0, 0.58, 1],
  ease_out: [0, 0, 0.58, 1],
  ease_in: [0.42, 0, 1, 1],
};

/** Overshooting cubic-beziers are allowed (y outside [0,1]). */
const BEZIER_ANY = /^cubic-bezier\(\s*([-+\d.e]+)\s*,\s*([-+\d.e]+)\s*,\s*([-+\d.e]+)\s*,\s*([-+\d.e]+)\s*\)$/i;
const cache = new Map<string, EasingFn>();
const LINEAR: EasingFn = (x) => Math.min(1, Math.max(0, x));

export function keyEasing(name: string | undefined): EasingFn {
  const s = (name ?? 'linear').trim().toLowerCase();
  let fn = cache.get(s);
  if (fn) return fn;
  if (s in NAMED) fn = NAMED[s] ? cubicBezier(...NAMED[s]!) : LINEAR;
  else {
    const m = BEZIER_ANY.exec(s);
    if (m) {
      const [x1, y1, x2, y2] = m.slice(1, 5).map(Number);
      fn = [x1, y1, x2, y2].every(Number.isFinite) ? cubicBezier(Math.min(1, Math.max(0, x1)), y1, Math.min(1, Math.max(0, x2)), y2) : LINEAR;
    } else fn = parseEasing(s) ?? LINEAR;
  }
  cache.set(s, fn);
  return fn;
}

export interface ClipSample {
  joints: Record<JointName, Euler>;
  root: RootTransform;
  beatIndex: number;
  /** Liveliness pass: eye direction relative to the head [yaw, pitch] deg (+ = left / down). Absent on other clips. */
  eyes?: [number, number];
}

const qa = new Quaternion();
const qb = new Quaternion();

// ---------- Overlapping action (phase lag) ----------
/**
 * Overlapping action strength: the most distal joint (wrist) trails the movement's driver (hips/root) by this fraction
 * of the clip's typical transition time. 0 disables overlap (sampling is then exactly the plain per-key slerp).
 * The compiler turns it into per-joint delays (`LaggedClip.lagMs`); clips without `lagMs` (mocap, hand-made) are
 * sampled without lag.
 */
export const OVERLAP_LAG = 0.4;
/**
 * Share of OVERLAP_LAG per joint, by distance down the kinematic chain from the driver: hips lead, the spine/chest
 * follow, shoulders -> elbows -> wrists and neck -> head trail. Legs stay locked to the hips (they carry the body and
 * the grounding; foot work is a later step).
 */
export const OVERLAP_CHAIN: Partial<Record<JointName, number>> = {
  spine: 0.1, chest: 0.2, neck: 0.35, head: 0.75,
  l_shoulder: 0.25, l_elbow: 0.6, l_wrist: 1,
  r_shoulder: 0.25, r_elbow: 0.6, r_wrist: 1,
};

/**
 * The chain as a tree with per-edge lag shares (hips -> spine -> chest -> neck -> head; chest -> shoulder -> elbow ->
 * wrist). Path lengths from the hips reproduce OVERLAP_CHAIN exactly; any other driver joint gives the delays of a
 * movement initiated there (the lead part moves first, everything else trails by its distance along the chain).
 */
export const OVERLAP_EDGES: Partial<Record<JointName, [JointName, number]>> = {
  spine: ['hips', 0.1], chest: ['spine', 0.1], neck: ['chest', 0.15], head: ['neck', 0.4],
  l_shoulder: ['chest', 0.05], l_elbow: ['l_shoulder', 0.35], l_wrist: ['l_elbow', 0.4],
  r_shoulder: ['chest', 0.05], r_elbow: ['r_shoulder', 0.35], r_wrist: ['r_elbow', 0.4],
};
/** Joint where each lead part's movement starts (BeatDecision.lead / CompileOptions.overlapDriver). */
export const LEAD_DRIVER_JOINT: Record<LeadPart, JointName> = { hips: 'hips', chest: 'chest', head: 'neck', right_arm: 'r_shoulder', left_arm: 'l_shoulder' };

function chainToRoot(j: JointName): [JointName, number][] {
  const out: [JointName, number][] = [[j, 0]];
  let cur = j, d = 0;
  for (let e = OVERLAP_EDGES[cur]; e; e = OVERLAP_EDGES[cur]) {
    d += e[1];
    cur = e[0];
    out.push([cur, d]);
  }
  return out;
}

/** Lag share per joint (0..1) for a movement led by `driver`: distance along the chain, capped at 1. Legs/hips stay 0. */
export function overlapChain(driver: LeadPart = 'hips'): Partial<Record<JointName, number>> {
  if (driver === 'hips') return { ...OVERLAP_CHAIN };
  const from = chainToRoot(LEAD_DRIVER_JOINT[driver]);
  const out: Partial<Record<JointName, number>> = {};
  for (const j of JOINTS) {
    if (!(j in OVERLAP_CHAIN)) continue; // hips and legs stay locked
    const to = chainToRoot(j);
    // distance = d(driver -> lowest common ancestor) + d(j -> lca)
    let best = Infinity;
    for (const [a, da] of from) {
      const hit = to.find(([b]) => b === a);
      if (hit) { best = da + hit[1]; break; }
    }
    const share = Math.min(1, Math.round(best * 1000) / 1000);
    if (share > 0) out[j] = share;
  }
  return out;
}

/**
 * A clip whose joints are sampled on per-joint delayed timelines (ms behind the root), optionally with the idle layer
 * (see idle.ts) added on top.
 */
export interface LaggedClip extends HumanoidClip { lagMs?: Partial<Record<JointName, number>>; idle?: IdleSpec; style?: StyleSpec; lively?: LivelySpec; real?: RealWindow[]; secondary?: SecondarySpec }

/**
 * Real-motion window (docs/motionlib.md): from t0 to t1 the listed joints ('all' = every joint and the root) play the
 * keys raw (no overlap lag, idle, style or liveliness layer on them), crossfaded in and out over `fade` ms. Clips
 * without windows sample exactly as before.
 */
export interface RealWindow { t0: number; t1: number; fade: number; joints: JointName[] | 'all' }

/** Weight (0..1) of a real-motion window at t: smoothstep ramps over `fade` at both ends. */
export function realGate(w: RealWindow, t: number): number {
  const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  if (t <= w.t0 - w.fade || t >= w.t1 + w.fade) return 0;
  const f = Math.max(1, w.fade);
  return Math.min(ss((t - w.t0 + f) / f), ss((w.t1 + f - t) / f));
}

/**
 * Per-joint delays (ms) for a clip whose typical transition takes refMs; empty when strength is 0. `driver` is the
 * part that initiates the movement (default hips = the original chain).
 */
export function overlapDelays(refMs: number, strength = OVERLAP_LAG, driver: LeadPart = 'hips'): Partial<Record<JointName, number>> {
  const out: Partial<Record<JointName, number>> = {};
  if (!(strength > 0) || !(refMs > 0)) return out;
  const chain = overlapChain(driver);
  for (const j of JOINTS) {
    const c = chain[j] ?? 0;
    if (c > 0) out[j] = Math.round(strength * c * refMs);
  }
  return out;
}

/** Index of the last key with tMs <= t (t already clamped to the key range). */
function keyIndex(keys: HumanoidClip['keys'], t: number): number {
  let i = 0;
  let lo = 0, hi = keys.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].tMs <= t) { i = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return i;
}

/** One joint's rotation at time t (clamped), slerped between its bracketing keys with the key's easing. */
function jointAt(keys: HumanoidClip['keys'], j: JointName, tMs: number): Euler {
  const t = Math.max(0, Math.min(tMs, keys[keys.length - 1].tMs));
  const i = keyIndex(keys, t);
  const a = keys[i];
  const b = keys[Math.min(i + 1, keys.length - 1)];
  if (a === b || b.tMs <= a.tMs) return [...a.joints[j]] as Euler;
  const e = keyEasing(a.easing)((t - a.tMs) / (b.tMs - a.tMs));
  eulerToQuat(a.joints[j], qa);
  eulerToQuat(b.joints[j], qb);
  return withArc(quatToEuler(slerpUnclamped(qa, qb, e)), a.arc?.[j], e);
}

/** Personality arc: the segment's offset scaled by sin(pi * eased progress), 0 at both keys. */
function withArc(v: Euler, arc: Euler | undefined, e: number): Euler {
  if (!arc) return v;
  const k = Math.sin(Math.PI * Math.min(1, Math.max(0, e)));
  return [v[0] + arc[0] * k, v[1] + arc[1] * k, v[2] + arc[2] * k];
}

/** The clip's per-joint delays, or undefined when it has none (> 0). */
function activeLag(clip: HumanoidClip): Partial<Record<JointName, number>> | undefined {
  const lag = (clip as LaggedClip).lagMs;
  if (!lag) return undefined;
  for (const j of JOINTS) if ((lag[j] ?? 0) > 0) return lag;
  return undefined;
}

/**
 * Pose at time tMs (clamped to [0, durationMs]): key interpolation (+ overlap lag), plus the idle layer if the clip has
 * one, projected into the anatomically feasible set (docs/anatomy.md; `anatomy: false` = the raw layered sample, which
 * Tier 1's anatomically_impossible check inspects).
 */
export function sampleClip(clip: HumanoidClip, tMs: number, opts?: { anatomy?: boolean }): ClipSample {
  let s = sampleLayered(clip, tMs);
  // secondary motion (docs/secondary.md): pre-simulated per clip, applied before the anatomy projection
  if ((clip as LaggedClip).secondary && !clip.recorded) s = withSecondary(clip as LaggedClip, s, tMs);
  return opts?.anatomy === false || clip.recorded ? s : feasibleSample(s);
}

function withSecondary(clip: LaggedClip, s: ClipSample, tMs: number): ClipSample {
  const tab = secondaryTable(clip, (tt) => sampleLayered(clip, tt));
  if (!tab) return s;
  const t = Math.max(0, Math.min(tMs, clip.keys[clip.keys.length - 1].tMs));
  const r = applySecondary(tab, s.joints, s.root, t);
  return { ...s, joints: r.joints, root: r.root };
}

/** The sample with its joints projected into the feasible set; the feet re-grounded when the legs changed. */
function feasibleSample(s: ClipSample): ClipSample {
  const j = projectFeasible(s.joints);
  if (j === s.joints) return s;
  const legs = (['hips', 'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'] as const).some((n) => j[n] !== s.joints[n]);
  const root = legs ? { ...s.root, y: groundOffset(j, ZERO_ROOT) + (s.root.y - groundOffset(s.joints, ZERO_ROOT)) } : s.root;
  return { ...s, joints: j, root };
}

function sampleLayered(clip: HumanoidClip, tMs: number): ClipSample {
  let s = sampleKeys(clip, tMs);
  const idle = (clip as LaggedClip).idle;
  const style = (clip as LaggedClip).style;
  const t = Math.max(0, Math.min(tMs, clip.keys[clip.keys.length - 1].tMs));
  if (style?.events?.length) {
    const r = applyStyleEvents(s.joints, s.root, style, t);
    s = { joints: r.joints, root: r.root, beatIndex: s.beatIndex };
  }
  const lively = (clip as LaggedClip).lively;
  if (lively) {
    const r = applyLively(s.joints, s.root, lively, t, (tt) => jointsAtTime(clip, tt));
    s = { joints: r.joints, root: r.root, beatIndex: s.beatIndex, eyes: r.eyes };
  }
  if (idle && idle.strength > 0) {
    const lift = s.root.y - groundOffset(s.joints, ZERO_ROOT);
    const r = applyIdle(s.joints, s.root, lift, idle, t);
    s = { joints: r.joints, root: r.root, beatIndex: s.beatIndex, ...(s.eyes ? { eyes: s.eyes } : {}) };
  }
  const real = (clip as LaggedClip).real;
  return real?.length ? withReal(clip, s, real, t) : s;
}

/** Inside real-motion windows the owned joints (and, for 'all', the root) take the raw key interpolation. */
function withReal(clip: HumanoidClip, s: ClipSample, windows: RealWindow[], t: number): ClipSample {
  let raw: ClipSample | undefined;
  let joints = s.joints, root = s.root;
  for (const w of windows) {
    const g = realGate(w, t);
    if (g <= 0) continue;
    raw ??= sampleKeys({ id: clip.id, prompt: clip.prompt, durationMs: clip.durationMs, keys: clip.keys }, t);
    if (joints === s.joints) joints = { ...s.joints };
    const list = w.joints === 'all' ? JOINTS : w.joints;
    for (const j of list) {
      if (g >= 1) { joints[j] = [...raw.joints[j]] as Euler; continue; }
      eulerToQuat(joints[j], qa);
      eulerToQuat(raw.joints[j], qb);
      joints[j] = quatToEuler(slerpUnclamped(qa, qb, g));
    }
    if (w.joints === 'all') {
      const L = (a: number, b: number) => a + (b - a) * g;
      root = { x: L(root.x, raw.root.x), y: L(root.y, raw.root.y), z: L(root.z, raw.root.z), yaw: L(root.yaw, raw.root.yaw) };
    }
  }
  if (!raw) return s;
  if (root === s.root) {
    // re-ground: the owned joints changed, keep the layered sample's lift above the floor
    const lift = s.root.y - groundOffset(s.joints, ZERO_ROOT);
    root = { ...s.root, y: groundOffset(joints, ZERO_ROOT) + lift };
  }
  return { ...s, joints, root };
}

/** Key-interpolated joints (overlap lag included, no layers) at tMs, clamped to the clip. */
function jointsAtTime(clip: HumanoidClip, tMs: number): Record<JointName, Euler> {
  const keys = clip.keys;
  const t = Math.max(0, Math.min(tMs, keys[keys.length - 1].tMs));
  const lag = activeLag(clip);
  const out = {} as Record<JointName, Euler>;
  for (const j of JOINTS) out[j] = jointAt(keys, j, t - (lag?.[j] ?? 0));
  return out;
}

function sampleKeys(clip: HumanoidClip, tMs: number): ClipSample {
  const keys = clip.keys;
  if (!keys.length) throw new Error('clip has no keys');
  const t = Math.max(0, Math.min(tMs, keys[keys.length - 1].tMs));
  const i = keyIndex(keys, t);
  const a = keys[i];
  const b = keys[Math.min(i + 1, keys.length - 1)];
  const lag = activeLag(clip);
  // Overlapping action: each lagged joint follows the same key path on its own timeline, delayed by lagMs[j], so
  // distal joints start later (drag) and keep moving after the driver has landed (follow-through).
  const lagged = (joints: Record<JointName, Euler>) => {
    if (lag) for (const j of JOINTS) if (lag[j]! > 0) joints[j] = jointAt(keys, j, t - lag[j]!);
    return joints;
  };
  if (a === b || b.tMs <= a.tMs) {
    const joints = lagged(copyJoints(a.joints));
    const root = lag ? { ...a.root, y: groundOffset(joints, ZERO_ROOT) + keyLifts(keys)[i] } : { ...a.root };
    return { joints, root, beatIndex: a.beatIndex };
  }
  const u = (t - a.tMs) / (b.tMs - a.tMs);
  const e = keyEasing(a.easing)(u);
  const joints = {} as Record<JointName, Euler>;
  for (const j of JOINTS) {
    if (lag && lag[j]! > 0) continue;
    eulerToQuat(a.joints[j], qa);
    eulerToQuat(b.joints[j], qb);
    joints[j] = withArc(quatToEuler(slerpUnclamped(qa, qb, e)), a.arc?.[j], e);
  }
  lagged(joints);
  const L = (x: number, y: number) => x + (y - x) * e;
  // Re-ground every sample: interpolate each key's height *above its grounded height* (its lift: 0 on the floor,
  // > 0 airborne) and add the grounded height of the blended pose. Lerping root.y directly lets contacts sink
  // through the floor between keys whose lowest contact differs (stand -> squat -> sit).
  const lifts = keyLifts(keys);
  const y = groundOffset(joints, ZERO_ROOT) + L(lifts[i], lifts[Math.min(i + 1, keys.length - 1)]);
  const root: RootTransform = { x: L(a.root.x, b.root.x), y, z: L(a.root.z, b.root.z), yaw: L(a.root.yaw, b.root.yaw) };
  return { joints, root, beatIndex: b.beatIndex };
}

const ZERO_ROOT: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 };
const liftCache = new WeakMap<object, number[]>();

/** Per key: root.y minus the grounded height of its pose (0 = lowest contact on the floor, > 0 airborne). Cached per keys array. */
export function keyLifts(keys: HumanoidClip['keys']): number[] {
  let l = liftCache.get(keys);
  if (!l) {
    l = keys.map((k) => k.root.y - groundOffset(k.joints, ZERO_ROOT));
    liftCache.set(keys, l);
  }
  return l;
}

function slerpUnclamped(a: Quaternion, b: Quaternion, t: number): Quaternion {
  let bx = b.x, by = b.y, bz = b.z, bw = b.w;
  let cos = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let wa: number, wb: number;
  if (cos > 0.9995) { wa = 1 - t; wb = t; }
  else {
    const th = Math.acos(Math.min(1, cos));
    const s = Math.sin(th);
    wa = Math.sin((1 - t) * th) / s;
    wb = Math.sin(t * th) / s;
  }
  return new Quaternion(a.x * wa + bx * wb, a.y * wa + by * wb, a.z * wa + bz * wb, a.w * wa + bw * wb).normalize();
}

function copyJoints(j: Record<JointName, Euler>): Record<JointName, Euler> {
  const out = {} as Record<JointName, Euler>;
  for (const n of JOINTS) out[n] = [...j[n]] as Euler;
  return out;
}

/** n evenly spaced sample times from 0 to durationMs inclusive. */
export function sampleTimes(clip: HumanoidClip, n = 24): number[] {
  if (n <= 1) return [0];
  return Array.from({ length: n }, (_, i) => Math.round((clip.durationMs * i) / (n - 1)));
}

/** World joint positions at n evenly spaced times. */
export function sampleTrace(clip: HumanoidClip, n = 24): JointTrace {
  return {
    clipId: clip.id,
    samples: sampleTimes(clip, n).map((t) => {
      const s = sampleClip(clip, t);
      return { t, world: fk(s.joints, s.root), root: s.root };
    }),
  };
}

export interface BeatSpan { beatIndex: number; startMs: number; endMs: number }

/** Per beat: startMs = when the transition into the beat begins, endMs = its last key (end of hold). */
export function beatTimes(clip: HumanoidClip): BeatSpan[] {
  const spans: BeatSpan[] = [];
  const keys = clip.keys;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k.beatIndex < 0) continue;
    const last = spans[spans.length - 1];
    if (last && last.beatIndex === k.beatIndex) last.endMs = k.tMs;
    else spans.push({ beatIndex: k.beatIndex, startMs: i > 0 ? keys[i - 1].tMs : 0, endMs: k.tMs });
  }
  return spans;
}

/** Beat index active at tMs (-1 before the first beat starts moving). */
export function beatAt(clip: HumanoidClip, tMs: number): number {
  let idx = -1;
  for (const s of beatTimes(clip)) if (tMs >= s.startMs) idx = s.beatIndex;
  return idx;
}
