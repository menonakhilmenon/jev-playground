// Clip sampling: per-joint quaternion slerp with per-key easing, root lerp; kinematic traces via fk.
// Browser-safe.

import { Quaternion } from 'three';
import { JOINTS, type Euler, type HumanoidClip, type JointName, type JointTrace, type LeadPart, type RootTransform } from './types.js';
import { eulerToQuat, fk, groundOffset, quatToEuler } from './skeleton.js';
import { cubicBezier, parseEasing, type EasingFn } from '../engine/easing.js';
import { applyIdle, armDepth, idleGatesOf, type IdleGates, type IdleSpec } from './idle.js';
import { applyStyleEvents, type StyleSpec } from './personality/events.js';
import { applyLively } from './lively/layer.js';
import { bobAt, evalGate, type LivelySpec } from './lively/spec.js';
import { projectFeasible } from './anatomy/feasible.js';
import { applySecondary, secondaryTable } from './secondary/apply.js';
import type { SecondarySpec } from './secondary/params.js';
import { applyCoupling, couplingTable, type CouplingSpec } from './coupling/layer.js';
import { applyFaceWindows, type FaceWindow } from './face-reach.js';
import { applyHandLookGaze, type ClipGaze } from './handlook.js';
import { applyFootLock, planFootLock, type FootLockPlan, type FootLockSpec } from './footlock.js';
import { applyHandPath, planHandPath, type HandPathPlan, type HandPathSpec } from './hand-path.js';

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
  /** Shoulder elevation [left, right] in meters (a shrug; skeleton.ts shoulderOffset). Absent = 0. Render-only. */
  shoulders?: [number, number];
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
export interface LaggedClip extends HumanoidClip { /** 'plateau': beat keys C1 (PLATEAU) */ tangents?: 'plateau'; lagMs?: Partial<Record<JointName, number>>; idle?: IdleSpec; style?: StyleSpec; lively?: LivelySpec; real?: RealWindow[]; secondary?: SecondarySpec; coupling?: CouplingSpec; face?: FaceWindow[]; footlock?: FootLockSpec; /** hand paths (hand-path.ts): the arms' strokes replanned in hand space */ handPath?: HandPathSpec }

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

/** Key interpolation mode: false = per-key slerp (recorded clips), true = + dense C1 chains, 'plateau' = + beat keys C1 (PLATEAU). */
type Smooth = boolean | 'plateau';
/** One joint's rotation at time t (clamped), slerped between its bracketing keys with the key's easing. */
function jointAt(keys: HumanoidClip['keys'], j: JointName, tMs: number, smooth: Smooth = false): Euler {
  const t = Math.max(0, Math.min(tMs, keys[keys.length - 1].tMs));
  const i = keyIndex(keys, t);
  const a = keys[i];
  const b = keys[Math.min(i + 1, keys.length - 1)];
  if (a === b || b.tMs <= a.tMs) return [...a.joints[j]] as Euler;
  const u = (t - a.tMs) / (b.tMs - a.tMs);
  if (smooth && smoothSeg(keys, i)) return withArc(quatToEuler(hermiteJoint(keys, i, j, u, smooth === 'plateau')), a.arc?.[j], u);
  if (smooth === 'plateau' && PLATEAU_JOINT.has(j) && plateauSeg(keys, i)) { const e = stopEase(a.easing, u); return withArc(quatToEuler(plateauJoint(keys, i, j, u, e)), a.arc?.[j], e); }
  const e = keyEasing(a.easing)(u);
  eulerToQuat(a.joints[j], qa);
  eulerToQuat(b.joints[j], qb);
  return withArc(quatToEuler(slerpUnclamped(qa, qb, e)), a.arc?.[j], e);
}

// ---------- dense key chains: C1 interpolation (docs/jitter.md) ----------
/**
 * Runs of linear keys closer than this (dance grid 1/12 count, gait, cycles, real-motion segments, the timeline's
 * 30 fps blend) are samples of a continuous curve. Slerping them piecewise makes the velocity a staircase that steps
 * at every key (a visible shake at 60 fps); they are interpolated with a monotone cubic Hermite instead (C1, no
 * overshoot: a hit still stops dead on its key). `SAMPLING.denseC1 = false` (HUMANOID_DENSE_C1=0) restores the slerp.
 */
export const DENSE_KEY_MS = 130;
export const SAMPLING = { denseC1: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_DENSE_C1 !== '0' };

/** Segment i -> i+1 is part of a dense linear chain. */
function denseSeg(keys: HumanoidClip['keys'], i: number): boolean {
  if (!SAMPLING.denseC1 || i < 0 || i + 1 >= keys.length) return false;
  const a = keys[i];
  return (a.easing ?? 'linear') === 'linear' && keys[i + 1].tMs - a.tMs <= DENSE_KEY_MS && keys[i + 1].tMs > a.tMs;
}

/**
 * Segment i -> i+1 is interpolated C1 (Hermite): a dense chain, or a segment that ends or starts at a clearance via key
 * (compile.ts clearArmPaths). A via key is a waypoint the arm passes through, not a stop: slerping into and out of it
 * with ease_in / ease_out gave every joint the same time profile and changed the shoulder's speed by ~2000 deg/s in one
 * frame on a jump's arm swing; through the Hermite each joint keeps its own speed across the key.
 */
function smoothSeg(keys: HumanoidClip['keys'], i: number): boolean {
  if (denseSeg(keys, i)) return true;
  if (!SAMPLING.denseC1 || i < 0 || i + 1 >= keys.length || keys[i + 1].tMs <= keys[i].tMs) return false;
  return (keys[i] as { role?: string }).role === 'clear' || (keys[i + 1] as { role?: string }).role === 'clear';
}

/**
 * Tangent at the middle of two secants d0 (length h0) and d1 (h1). Same sign: the Fritsch-Carlson monotone tangent
 * (no overshoot, so a hit decelerating into a hold stops dead on its key). A hold on either side: 0. Opposite signs (a
 * sampled curve turning, e.g. one quaternion component of a lasso loop): the plain weighted average; zeroing it there
 * (strict monotone) dipped the speed every time a component peaked, 4 times per loop.
 */
function monoTangent(d0: number, h0: number, d1: number, h1: number): number {
  const m = (h1 * d0 + h0 * d1) / (h0 + h1);
  if (d0 * d1 < 0) return m;
  if (d0 === 0 || d1 === 0) return 0;
  const lim = 3 * Math.min(Math.abs(d0), Math.abs(d1));
  return Math.abs(m) > lim ? Math.sign(m) * lim : m;
}

/** Slope of a key easing at its start (end = false) or end (end = true), in units of the segment's secant. */
const slopeCache = new Map<string, [number, number]>();
function easingSlope(name: string | undefined, end: boolean): number {
  const k = name ?? 'linear';
  let v = slopeCache.get(k);
  if (!v) {
    const f = keyEasing(k), e = 1e-4;
    v = [f(e) / e, (1 - f(1 - e)) / e];
    slopeCache.set(k, v);
  }
  return end ? v[1] : v[0];
}

/**
 * Scalar cubic Hermite on segment i at u, values from `val(k)`. The tangent at an end comes from the neighbouring
 * segment: a monotone blend of the two secants when it is dense too, else that segment's own speed where it meets
 * this one (its easing's slope there x its secant), so a dense chain also joins a hold, an eased move or a long linear
 * segment without a velocity step (a walk used to start at full stride speed). Capped at 3x this segment's secant.
 */
function hermite(keys: HumanoidClip['keys'], i: number, u: number, val: (k: number) => number, pl = false): number {
  const ta = keys[i].tMs, tb = keys[i + 1].tMs, h = tb - ta;
  const pa = val(i), pb = val(i + 1);
  const d = (pb - pa) / h;
  const cap = (m: number) => Math.max(-3 * Math.abs(d), Math.min(3 * Math.abs(d), m));
  // (PLATEAU: where this chain meets a beat-key segment, the tangent both share)
  const ma = pl && plateauSeg(keys, i - 1) ? plateauTangent(keys, i, val) : smoothSeg(keys, i - 1)
    ? monoTangent((pa - val(i - 1)) / (ta - keys[i - 1].tMs), ta - keys[i - 1].tMs, d, h)
    : i > 0 && ta > keys[i - 1].tMs ? cap((easingSlope(keys[i - 1].easing, true) * (pa - val(i - 1))) / (ta - keys[i - 1].tMs)) : d;
  const mb = pl && plateauSeg(keys, i + 1) ? plateauTangent(keys, i + 1, val) : smoothSeg(keys, i + 1)
    ? monoTangent(d, h, (val(i + 2) - pb) / (keys[i + 2].tMs - tb), keys[i + 2].tMs - tb)
    : i + 2 < keys.length && keys[i + 2].tMs > tb ? cap((easingSlope(keys[i + 1].easing, false) * (val(i + 2) - pb)) / (keys[i + 2].tMs - tb)) : 0;
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * pa + (u3 - 2 * u2 + u) * h * ma + (-2 * u3 + 3 * u2) * pb + (u3 - u2) * h * mb;
}

const quatCache = new WeakMap<object, Float64Array>();
/** Per key and joint: the key's rotation as a quaternion, sign-aligned with the previous key's (cached per keys array). */
function keyQuats(keys: HumanoidClip['keys']): Float64Array {
  let a = quatCache.get(keys);
  if (a) return a;
  a = new Float64Array(keys.length * JOINTS.length * 4);
  const q = new Quaternion();
  for (let k = 0; k < keys.length; k++) {
    for (let j = 0; j < JOINTS.length; j++) {
      eulerToQuat(keys[k].joints[JOINTS[j]], q);
      const o = (k * JOINTS.length + j) * 4;
      if (k > 0) {
        const p = o - JOINTS.length * 4;
        if (a[p] * q.x + a[p + 1] * q.y + a[p + 2] * q.z + a[p + 3] * q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      }
      a[o] = q.x; a[o + 1] = q.y; a[o + 2] = q.z; a[o + 3] = q.w;
    }
  }
  quatCache.set(keys, a);
  return a;
}
const JOINT_INDEX = Object.fromEntries(JOINTS.map((j, i) => [j, i])) as Record<JointName, number>;
const _hq = new Quaternion();
/** Joint rotation on a dense segment: Hermite on the (hemisphere-aligned) quaternion components, renormalised. */
function hermiteJoint(keys: HumanoidClip['keys'], i: number, j: JointName, u: number, pl = false): Quaternion {
  const a = keyQuats(keys), J = JOINTS.length, ji = JOINT_INDEX[j];
  const c = (comp: number) => hermite(keys, i, u, (k) => a[(k * J + ji) * 4 + comp], pl);
  return _hq.set(c(0), c(1), c(2), c(3)).normalize();
}

// ---------- beat keys C1 (PLATEAU, docs/gen-bench.md "Flow") ----------
/**
 * Plateau tangents on a generic clip's beat-level keys (LaggedClip.tangents = 'plateau'): a key the motion goes on
 * through (an anticipation, an overshoot, a pose with no hold, the next move's start) gets a Catmull-Rom tangent per
 * quaternion component, limited Fritsch-Carlson (3x the smaller secant); a component that holds or reverses there (its
 * secants are 0 or change sign) gets 0, so only the axes that reverse stop. A segment whose two ends are flat on every
 * component (a stroke that really stops) plays minimum jerk (10u^3 - 15u^4 + 6u^5) where it was eased in and out,
 * its own easing otherwise (an accent's ease-out). Segments: neither dense nor via (smoothSeg), not airborne, not a
 * gait / cycle / dance / real / apex / land step, with an eased (non-linear) start key.
 */
const PLATEAU_ROLES = new Set(['', 'settle', 'return', 'blend', 'recover']);
/** The joints plateau tangents carry: the trunk above the pelvis, the head and the arms. */
const PLATEAU_JOINT = new Set<JointName>(['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist']);
function plateauSeg(keys: HumanoidClip['keys'], i: number): boolean {
  if (i < 0 || i + 1 >= keys.length) return false;
  const a = keys[i] as HumanoidClip['keys'][number] & { role?: string; lift?: number }, b = keys[i + 1] as typeof a;
  if (b.tMs <= a.tMs || (a.easing ?? 'linear') === 'linear' || denseSeg(keys, i)) return false;
  if (!PLATEAU_ROLES.has(a.role ?? '') || !PLATEAU_ROLES.has(b.role ?? '') || (a.lift ?? 0) > 0 || (b.lift ?? 0) > 0) return false;
  return a.role !== 'clear' && b.role !== 'clear';
}
/** The plateau tangent at key k of the values val (0 at the clip's ends, at a hold or a reversal of this component). */
function plateauTangent(keys: HumanoidClip['keys'], k: number, val: (k: number) => number): number {
  if (k <= 0 || k >= keys.length - 1) return 0;
  const h0 = keys[k].tMs - keys[k - 1].tMs, h1 = keys[k + 1].tMs - keys[k].tMs;
  if (h0 <= 0 || h1 <= 0) return 0;
  // (a neighbour that plays its own easing (a long linear segment, a jump's arc) ends at rest)
  if (!(plateauSeg(keys, k - 1) || smoothSeg(keys, k - 1)) || !(plateauSeg(keys, k) || smoothSeg(keys, k))) return 0;
  const d0 = (val(k) - val(k - 1)) / h0, d1 = (val(k + 1) - val(k)) / h1;
  if (!(d0 * d1 > 1e-14)) return 0;
  const m = (h1 * d0 + h0 * d1) / (h0 + h1);
  const lim = 3 * Math.min(Math.abs(d0), Math.abs(d1));
  return Math.abs(m) > lim ? Math.sign(m) * lim : m;
}
const MIN_JERK: EasingFn = (x) => { const u = Math.min(1, Math.max(0, x)); return u * u * u * (10 - 15 * u + 6 * u * u); };
/** A stroke that stops at both ends: minimum jerk for the eased-in-and-out moves, the key's own easing otherwise. */
function stopEase(name: string | undefined, u: number): number {
  return (name ?? '').trim().toLowerCase() === 'ease_in_out' ? MIN_JERK(u) : keyEasing(name)(u);
}
const _pqa = new Quaternion(), _pqb = new Quaternion();
/** Joint rotation on a plateau segment: per-component cubic Hermite, or the stop easing's slerp when both ends are flat. */
function plateauJoint(keys: HumanoidClip['keys'], i: number, j: JointName, u: number, e: number): Quaternion {
  const a = keyQuats(keys), J = JOINTS.length, ji = JOINT_INDEX[j];
  const h = keys[i + 1].tMs - keys[i].tMs;
  const m: number[] = [];
  let any = false;
  for (let c = 0; c < 4; c++) {
    const v = (k: number) => a[(k * J + ji) * 4 + c];
    const ma = plateauTangent(keys, i, v), mb = plateauTangent(keys, i + 1, v);
    m.push(ma, mb);
    if (ma !== 0 || mb !== 0) any = true;
  }
  if (!any) {
    const o = (i * J + ji) * 4, p = ((i + 1) * J + ji) * 4;
    _pqa.set(a[o], a[o + 1], a[o + 2], a[o + 3]);
    _pqb.set(a[p], a[p + 1], a[p + 2], a[p + 3]);
    return _hq.copy(slerpUnclamped(_pqa, _pqb, e));
  }
  const u2 = u * u, u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
  const c = (k: number) => h00 * a[(i * J + ji) * 4 + k] + h10 * h * m[2 * k] + h01 * a[((i + 1) * J + ji) * 4 + k] + h11 * h * m[2 * k + 1];
  return _hq.set(c(0), c(1), c(2), c(3)).normalize();
}
/** PLATEAU on: the clip's keys play C1 through its beat keys (compile.ts stamps a generic clip's `tangents`). */
function smoothOf(clip: HumanoidClip): Smooth {
  return clip.recorded ? false : (clip as LaggedClip).tangents === 'plateau' ? 'plateau' : true;
}

/** Personality arc: the segment's offset scaled by sin(pi * eased progress), 0 at both keys. */
function withArc(v: Euler, arc: Euler | undefined, e: number): Euler {
  if (!arc) return v;
  const k = Math.sin(Math.PI * Math.min(1, Math.max(0, e)));
  return [v[0] + arc[0] * k, v[1] + arc[1] * k, v[2] + arc[2] * k];
}

// ---------- per-part transition timing ----------
/**
 * Heavy parts move slower than the hands (docs/gen-bench.md "Part timing"). Keys give every joint one transition time,
 * so a rest-to-rest move took the head 533 ms and the chest 433 (real takes: 700 and 633; the wrists already match real
 * at 500-600). PartTime (LivelySpec.partTime): each listed trunk joint is sampled as a Gaussian average of its own key
 * path (sigma[j] ms, centred shift[j] ms after its overlap-lag time): a move starts a little sooner, lands a little later
 * and has no corner at either end, a hold longer than ~2 sigma keeps its pose exactly. Inside `off` windows (dance,
 * cycles, hands on the floor; faded over PART_FADE_MS) the kernel narrows to nothing: the keys as they are.
 */
export interface PartTime { sigma: Partial<Record<JointName, number>>; shift: Partial<Record<JointName, number>>; off: [number, number][] }
export const PART_FADE_MS = 150;
const PART_TAPS = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2];
const PART_W = PART_TAPS.map((k) => Math.exp(-(k * k) / 2));
function partTimeOf(clip: HumanoidClip): PartTime | undefined {
  return clip.recorded ? undefined : (clip as LaggedClip).lively?.partTime;
}
/** Kernel width factor at t: 0 inside an off window, 1 PART_FADE_MS away from all of them (smoothstep). */
export function partGate(pt: PartTime, t: number): number {
  let g = 1;
  for (const [a, b] of pt.off) {
    const d = t < a ? a - t : t > b ? t - b : 0;
    const x = Math.min(1, d / PART_FADE_MS);
    g = Math.min(g, x * x * (3 - 2 * x));
    if (g <= 0) return 0;
  }
  return g;
}
const _pq = new Quaternion();
/** Joint j at t through its PartTime kernel (the plain key path where the kernel is closed). */
function partJointAt(keys: HumanoidClip['keys'], j: JointName, t: number, pt: PartTime, smooth: Smooth): Euler {
  const c = t - (pt.shift[j] ?? 0);
  const sg = (pt.sigma[j] ?? 0) * partGate(pt, c);
  if (sg < 1) return jointAt(keys, j, t, smooth);
  let x = 0, y = 0, z = 0, w = 0, r0x = 0, r0y = 0, r0z = 0, r0w = 1;
  for (let k = 0; k < PART_TAPS.length; k++) {
    eulerToQuat(jointAt(keys, j, c + PART_TAPS[k] * sg, smooth), _pq);
    if (k === 0) { r0x = _pq.x; r0y = _pq.y; r0z = _pq.z; r0w = _pq.w; }
    const s = r0x * _pq.x + r0y * _pq.y + r0z * _pq.z + r0w * _pq.w < 0 ? -PART_W[k] : PART_W[k];
    x += s * _pq.x; y += s * _pq.y; z += s * _pq.z; w += s * _pq.w;
  }
  return quatToEuler(_pq.set(x, y, z, w).normalize());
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
  // hand-to-face touches (docs/handface.md): the hand re-solved onto the face as the layers left it
  const face = (clip as LaggedClip).face;
  if (face?.length && !clip.recorded) s = { ...s, joints: applyFaceWindows(s.joints, face, Math.max(0, Math.min(tMs, clip.durationMs))) };
  // planted feet locked on their spots, stepping when the pose carries them away (footlock.ts; generic clips only)
  const fl = (clip as LaggedClip).footlock;
  if (fl && !clip.recorded) {
    const tt = Math.max(0, Math.min(tMs, clip.durationMs));
    // hold life (lively/spec.ts HOLD_BOB, opt-in): the hips sink and rise a few mm where the stance stands on both locked feet
    const bob = (clip as LaggedClip).lively?.stance.bob;
    s = applyFootLock(footLockPlanOf(clip as LaggedClip, fl), s, tt, bob ? -evalGate((clip as LaggedClip).lively!.stance.gate, tt) * bobAt(bob, tt) : 0);
  }
  if (opts?.anatomy === false || clip.recorded) return s;
  s = feasibleSample(s);
  // looking at something held (docs/handlook.md): the eyes on the watch face / the phone / the page
  const gaze = (clip as LaggedClip & { gaze?: ClipGaze[] }).gaze;
  if (gaze?.length) {
    const eyes = applyHandLookGaze(s.joints, s.root, s.eyes, gaze, Math.max(0, Math.min(tMs, clip.durationMs)));
    if (eyes) s = { ...s, eyes };
  }
  return s;
}

const footLockPlans = new WeakMap<object, FootLockPlan>();
/** The clip's foot-lock plan (cached per clip), from the sample under it (keys, layers, secondary, face). */
export function footLockPlanOf(clip: LaggedClip, spec: FootLockSpec): FootLockPlan {
  let p = footLockPlans.get(clip);
  if (!p) {
    p = planFootLock(clip.durationMs, spec, (tt) => {
      let s = sampleLayered(clip, tt);
      if (clip.secondary) s = withSecondary(clip, s, tt);
      if (clip.face?.length) s = { ...s, joints: applyFaceWindows(s.joints, clip.face, Math.max(0, Math.min(tt, clip.durationMs))) };
      return s;
    });
    footLockPlans.set(clip, p);
  }
  return p;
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
  let s = sampleBase(clip, tMs);
  const t = Math.max(0, Math.min(tMs, clip.keys[clip.keys.length - 1].tMs));
  // joint-angle coupling (docs/coupling.md): learned deltas on the free upper-body DOFs, pre-computed per clip
  if ((clip as LaggedClip).coupling && !clip.recorded) {
    const tab = couplingTable(clip as LaggedClip, (tt) => sampleBase(clip, tt));
    if (tab?.dofs.length) s = { ...s, joints: applyCoupling(tab, s.joints, t) };
  }
  const real = (clip as LaggedClip).real;
  return real?.length ? withReal(clip, s, real, t) : s;
}

/** Keys + overlap lag + style + lively + idle (the layers under the coupling layer and the real-motion windows). */
function sampleBase(clip: HumanoidClip, tMs: number, noIdle = false): ClipSample {
  let s = sampleKeys(clip, tMs);
  const s0 = s;
  const idle = (clip as LaggedClip).idle;
  const style = (clip as LaggedClip).style;
  const t = Math.max(0, Math.min(tMs, clip.keys[clip.keys.length - 1].tMs));
  if (style?.events?.length) {
    const r = applyStyleEvents(s.joints, s.root, style, t, s.shoulders);
    s = { joints: r.joints, root: r.root, beatIndex: s.beatIndex, ...(r.shoulders ? { shoulders: r.shoulders } : {}) };
  }
  const lively = (clip as LaggedClip).lively;
  if (lively) {
    const r = applyLively(s.joints, s.root, lively, t, (tt, only) => jointsAtTime(clip, tt, only));
    s = { joints: r.joints, root: r.root, beatIndex: s.beatIndex, eyes: r.eyes, ...(s.shoulders ? { shoulders: s.shoulders } : {}) };
  }
  if (idle && idle.strength > 0 && !noIdle) {
    const lift = s.root.y - groundOffset(s.joints, ZERO_ROOT);
    const r = applyIdle(s.joints, s.root, lift, idle, t, idle.smoothGate ? idleGateAt(clip, t) : undefined);
    s = { joints: r.joints, root: r.root, beatIndex: s.beatIndex, ...(s.eyes ? { eyes: s.eyes } : {}), ...(s.shoulders ? { shoulders: s.shoulders } : {}) };
  }
  if (idle?.layerClear && s !== s0 && layerClearOn()) s = clearLayered(s0, s);
  return s;
}

/** false = the layers over a generic clip's keys play as they come (IdleSpec.layerClear; env HUMANOID_LAYER_CLEAR=0, read at call time). */
export const layerClearOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_LAYER_CLEAR !== '0';
/** How deep (m) the layers may take an arm into the torso: LAYER_CLEAR_M, or this past the keys' own depth. */
export const LAYER_CLEAR_M = 0.02;
const LAYER_CLEAR_SLACK = 0.005;
const LAYER_CLEAR_JOINTS = { l: ['spine', 'chest', 'l_shoulder', 'l_elbow', 'l_wrist'], r: ['spine', 'chest', 'r_shoulder', 'r_elbow', 'r_wrist'] } as const;
/**
 * IdleSpec.layerClear: per arm, where the layered pose `s` holds the elbow / wrist deeper in the torso than the keys
 * `s0` (past LAYER_CLEAR_M, or the keys' own depth + 5 mm), the trunk's and that arm's layer offsets are taken back by
 * the share that brings it to that depth (depth taken as linear in the share: a continuous function of the two poses,
 * so the correction has no step of its own).
 */
function clearLayered(s0: ClipSample, s: ClipSample): ClipSample {
  let joints = s.joints;
  for (const side of ['l', 'r'] as const) {
    const dk = armDepth(s0.joints, s0.root, side), dl = armDepth(joints, s.root, side);
    const lim = Math.max(LAYER_CLEAR_M, dk + LAYER_CLEAR_SLACK);
    if (!(dl > lim) || !(dl > dk)) continue;
    const f = Math.min(1, (dl - lim) / (dl - dk));
    if (joints === s.joints) joints = { ...s.joints };
    for (const j of LAYER_CLEAR_JOINTS[side]) { const a = joints[j], b = s0.joints[j]; joints[j] = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]; }
  }
  return joints === s.joints ? s : { ...s, joints };
}

/** The idle arm sway's gates per clip (IdleSpec.smoothGate): 30 Hz off the layers under the idle, each the smallest
 *  within IDLE_GATE_FR frames either side, then averaged over the same window (cached per clip). */
const idleGateTracks = new WeakMap<object, Float64Array>();
const IDLE_GATE_FR = 3;
function idleGateAt(clip: HumanoidClip, t: number): IdleGates {
  let tr = idleGateTracks.get(clip);
  const fr = 1000 / 30;
  if (!tr) {
    const n = Math.max(2, Math.ceil(clip.durationMs / fr) + 1);
    const raw = new Float64Array(5 * n);
    for (let i = 0; i < n; i++) {
      const s = sampleBase(clip, Math.min(clip.durationMs, i * fr), true);
      const g = idleGatesOf(s.joints, s.root, s.root.y - groundOffset(s.joints, ZERO_ROOT));
      raw[5 * i] = g.l.clear; raw[5 * i + 1] = g.l.floor; raw[5 * i + 2] = g.r.clear; raw[5 * i + 3] = g.r.floor; raw[5 * i + 4] = g.shift!;
    }
    const lo = new Float64Array(5 * n);
    tr = new Float64Array(5 * n);
    for (let c = 0; c < 5; c++) {
      for (let i = 0; i < n; i++) { let m = Infinity; for (let k = Math.max(0, i - IDLE_GATE_FR); k <= Math.min(n - 1, i + IDLE_GATE_FR); k++) m = Math.min(m, raw[5 * k + c]); lo[5 * i + c] = m; }
      for (let i = 0; i < n; i++) { let sm = 0, w = 0; for (let k = Math.max(0, i - IDLE_GATE_FR); k <= Math.min(n - 1, i + IDLE_GATE_FR); k++) { sm += lo[5 * k + c]; w++; } tr[5 * i + c] = sm / w; }
    }
    idleGateTracks.set(clip, tr);
  }
  const n = tr.length / 5, f = Math.max(0, Math.min(n - 1, t / fr)), i = Math.min(n - 2, Math.floor(f)), u = f - i;
  const v = (c: number) => tr![5 * i + c] + (tr![5 * (i + 1) + c] - tr![5 * i + c]) * u;
  return { l: { clear: v(0), floor: v(1) }, r: { clear: v(2), floor: v(3) }, shift: v(4) };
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
function jointsAtTime(clip: HumanoidClip, tMs: number, only: readonly JointName[] = JOINTS): Record<JointName, Euler> {
  const keys = clip.keys;
  const t = Math.max(0, Math.min(tMs, keys[keys.length - 1].tMs));
  const lag = activeLag(clip);
  const pt = partTimeOf(clip);
  const out = {} as Record<JointName, Euler>;
  const sm = smoothOf(clip);
  const hp = handPathOf(clip);
  const list = hp ? withArmPairs(only) : only;
  for (const j of list) out[j] = pt?.sigma[j] ? partJointAt(keys, j, t - (lag?.[j] ?? 0), pt, sm) : jointAt(keys, j, t - (lag?.[j] ?? 0), sm);
  if (hp) applyHandPath(hp, out, t);
  return out;
}

/** A joint list with each arm's shoulder and elbow together (the hand path corrects them as a pair). */
function withArmPairs(only: readonly JointName[]): readonly JointName[] {
  let out: JointName[] | undefined;
  for (const [a, b] of [['l_shoulder', 'l_elbow'], ['r_shoulder', 'r_elbow']] as const) {
    const ha = only.includes(a), hb = only.includes(b);
    if (ha !== hb) (out ??= [...only]).push(ha ? b : a);
  }
  return out ?? only;
}

const handPathPlans = new WeakMap<object, HandPathPlan>();
/** The clip's hand path plan (cached per clip), from its keys as they play without it. */
function handPathOf(clip: HumanoidClip): HandPathPlan | undefined {
  const spec = (clip as LaggedClip).handPath;
  if (!spec || clip.recorded) return undefined;
  let p = handPathPlans.get(clip);
  if (!p) {
    p = planHandPath(clip.durationMs, spec, (tt) => sampleKeys0(clip, tt));
    handPathPlans.set(clip, p);
  }
  return p;
}
/** The clip's hand path plan (undefined when it has none): for tests and metrics. */
export const handPathPlanOf = handPathOf;

/**
 * Plain key interpolation of a keys array at tMs (no overlap lag, no layers, no anatomy projection): joints, root and
 * the lift above the grounded height. Per-array caches: pass an array that is not mutated afterwards (a copy).
 */
export function sampleKeysRaw(keys: HumanoidClip['keys'], tMs: number, tangents?: 'plateau'): { joints: Record<JointName, Euler>; root: RootTransform; lift: number } {
  const s = sampleKeys({ id: '', prompt: '', durationMs: keys[keys.length - 1].tMs, keys, ...(tangents ? { tangents } : {}) } as HumanoidClip, tMs);
  return { joints: s.joints, root: s.root, lift: s.root.y - groundOffset(s.joints, ZERO_ROOT) };
}

function sampleKeys(clip: HumanoidClip, tMs: number): ClipSample {
  const s = sampleKeys0(clip, tMs);
  const hp = handPathOf(clip);
  if (!hp) return s;
  const joints = copyJoints(s.joints);
  applyHandPath(hp, joints, Math.max(0, Math.min(tMs, clip.keys[clip.keys.length - 1].tMs)));
  return { ...s, joints };
}

function sampleKeys0(clip: HumanoidClip, tMs: number): ClipSample {
  const keys = clip.keys;
  if (!keys.length) throw new Error('clip has no keys');
  const t = Math.max(0, Math.min(tMs, keys[keys.length - 1].tMs));
  const i = keyIndex(keys, t);
  const a = keys[i];
  const b = keys[Math.min(i + 1, keys.length - 1)];
  const lag = activeLag(clip);
  const smooth = smoothOf(clip);
  const pt = partTimeOf(clip);
  // Overlapping action: each lagged joint follows the same key path on its own timeline, delayed by lagMs[j], so
  // distal joints start later (drag) and keep moving after the driver has landed (follow-through). A joint with its
  // own transition time (PartTime) is sampled through its kernel on that timeline.
  const lagged = (joints: Record<JointName, Euler>) => {
    if (lag) for (const j of JOINTS) if (lag[j]! > 0 && !pt?.sigma[j]) joints[j] = jointAt(keys, j, t - lag[j]!, smooth);
    if (pt) for (const j of JOINTS) if (pt.sigma[j]) joints[j] = partJointAt(keys, j, t - (lag?.[j] ?? 0), pt, smooth);
    return joints;
  };
  if (a === b || b.tMs <= a.tMs) {
    const joints = lagged(copyJoints(a.joints));
    const root = lag ? { ...a.root, y: groundOffset(joints, ZERO_ROOT) + keyLifts(keys)[i] } : { ...a.root };
    return withShoulders({ joints, root, beatIndex: a.beatIndex }, keys, t, lag);
  }
  const u = (t - a.tMs) / (b.tMs - a.tMs);
  const dense = !!smooth && smoothSeg(keys, i);
  const pl = smooth === 'plateau';
  const plat = pl && !dense && plateauSeg(keys, i);
  const e = dense ? u : plat ? stopEase(a.easing, u) : keyEasing(a.easing)(u);
  const joints = {} as Record<JointName, Euler>;
  for (const j of JOINTS) {
    if ((lag && lag[j]! > 0) || pt?.sigma[j]) continue;
    if (dense) { joints[j] = withArc(quatToEuler(hermiteJoint(keys, i, j, u, pl)), a.arc?.[j], e); continue; }
    if (plat && PLATEAU_JOINT.has(j)) { joints[j] = withArc(quatToEuler(plateauJoint(keys, i, j, u, e)), a.arc?.[j], e); continue; }
    const ej = plat ? keyEasing(a.easing)(u) : e;
    eulerToQuat(a.joints[j], qa);
    eulerToQuat(b.joints[j], qb);
    joints[j] = withArc(quatToEuler(slerpUnclamped(qa, qb, ej)), a.arc?.[j], ej);
  }
  lagged(joints);
  const L = (x: number, y: number) => x + (y - x) * e;
  // Re-ground every sample: interpolate each key's height *above its grounded height* (its lift: 0 on the floor,
  // > 0 airborne) and add the grounded height of the blended pose. Lerping root.y directly lets contacts sink
  // through the floor between keys whose lowest contact differs (stand -> squat -> sit).
  const lifts = keyLifts(keys);
  if (dense) {
    const H = (f: (k: number) => number) => hermite(keys, i, u, f, pl);
    const y = groundOffset(joints, ZERO_ROOT) + H((k) => lifts[k]);
    return withShoulders({ joints, root: { x: H((k) => keys[k].root.x), y, z: H((k) => keys[k].root.z), yaw: H((k) => keys[k].root.yaw) }, beatIndex: b.beatIndex }, keys, t, lag);
  }
  // (plateau: the legs, the pelvis and the root keep the key's own easing, so the grounding and the planted feet
  // interpolate as before: a lunge's leg keys through Hermite tangents put a foot 3 cm into the floor, goalie@9102)
  const eg = plat ? keyEasing(a.easing)(u) : e;
  const Lg = (x: number, y: number) => x + (y - x) * eg;
  const y = groundOffset(joints, ZERO_ROOT) + Lg(lifts[i], lifts[Math.min(i + 1, keys.length - 1)]);
  if (plat) return withShoulders({ joints, root: { x: Lg(a.root.x, b.root.x), y, z: Lg(a.root.z, b.root.z), yaw: Lg(a.root.yaw, b.root.yaw) }, beatIndex: b.beatIndex }, keys, t, lag);
  const root: RootTransform = { x: L(a.root.x, b.root.x), y, z: L(a.root.z, b.root.z), yaw: L(a.root.yaw, b.root.yaw) };
  return withShoulders({ joints, root, beatIndex: b.beatIndex }, keys, t, lag);
}

/** Keys arrays known to carry an elevation (only `true` is cached: compile samples its keys before adding it). */
const hasShoulders = new WeakSet<object>();
/**
 * Shoulder elevation (PoseKey.shoulders, a shrug) at t: interpolated between the bracketing keys with the key's
 * easing, on the shoulder joints' overlap timeline (it moves with the upper arm). Clips without it: unchanged sample.
 */
function withShoulders(s: ClipSample, keys: HumanoidClip['keys'], t: number, lag: Partial<Record<JointName, number>> | undefined): ClipSample {
  if (!hasShoulders.has(keys)) {
    if (!keys.some((k) => k.shoulders && (k.shoulders[0] > 0 || k.shoulders[1] > 0))) return s;
    hasShoulders.add(keys);
  }
  const at = (side: 0 | 1) => {
    const tt = Math.max(0, Math.min(t - (lag?.[side ? 'r_shoulder' : 'l_shoulder'] ?? 0), keys[keys.length - 1].tMs));
    const i = keyIndex(keys, tt);
    const a = keys[i], b = keys[Math.min(i + 1, keys.length - 1)];
    const va = a.shoulders?.[side] ?? 0, vb = b.shoulders?.[side] ?? 0;
    if (a === b || b.tMs <= a.tMs || va === vb) return va;
    const u = (tt - a.tMs) / (b.tMs - a.tMs);
    return va + (vb - va) * (denseSeg(keys, i) ? u : keyEasing(a.easing)(u));
  };
  const l = at(0), r = at(1);
  return l > 0 || r > 0 ? { ...s, shoulders: [Math.round(l * 1e4) / 1e4, Math.round(r * 1e4) / 1e4] } : s;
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
