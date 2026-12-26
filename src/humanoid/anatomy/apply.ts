// The anatomy layer's last pass over a compiled clip (docs/anatomy.md): every key is projected into the feasible set
// (whatever layer put it there: library / custom / card poses, cycles, personality and liveliness offsets, real-motion
// blends, timeline track blends), the feet are re-grounded when the legs changed, and a key-to-key slerp that leaves
// the feasible set gets via-keys. The pass records what it had to fix, so Tier 1 can tell an impossible INTENT (a
// decision that asked for a pose no body can make) from a clip that was always fine. Pure, browser-safe.
import type { JointName, PoseKey, RootTransform } from '../types.js';
import { fk, groundOffset, type JointPose } from '../skeleton.js';
import { keyEasing } from '../sample.js';
import { ANATOMY, anatomicalBlend, armPathOn, jointViolations, pathFeasible, projectFeasible, slerpJoints, viaKeys, type Violation } from './feasible.js';

/** What the final pass changed (absent on clips it did not touch). */
export interface AnatomyRecord {
  /** Keys projected (by more than FIX_TOL). */
  fixed: number;
  /** Via-keys inserted to keep key-to-key paths feasible. */
  via: number;
  /** Largest fix of a decided pose (not of an anticipation / overshoot extrapolation): when, joint, how far, what. */
  worst?: { tMs: number; joint: JointName; excess: number; msg: string };
}

/** Violations below this (deg) are projected silently and not recorded. */
export const FIX_TOL = 1;
/** Max via-keys per clip. */
const VIA_BUDGET = 48;
/** Key kinds made by extrapolating past the decided poses (compile.ts anticipation / overshoot). */
const EXTRAPOLATED = new Set(['anticipation', 'overshoot']);
const LEGS: JointName[] = ['hips', 'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'];
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const r3 = (x: number) => Math.round(x * 1000) / 1000;

type Key = PoseKey & { lift?: number; role?: string };

/** Re-ground a key whose legs changed: keep its lift above the grounded height. */
function reground(k: Key, before: JointPose, after: JointPose): void {
  if (LEGS.every((j) => before[j] === after[j])) return;
  const lift = k.root.y - groundOffset(before, ZERO);
  k.root = { ...k.root, y: r3(groundOffset(after, ZERO) + lift) };
}

/** Eased progress -> time fraction (inverse of the key's easing; bisection). */
function timeAt(easing: string | undefined, u: number): number {
  const f = keyEasing(easing);
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (f(m) < u) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
}

/**
 * Project every key and keep the paths between keys feasible. Mutates `keys` (in order, tMs strictly increasing).
 * Returns the record (undefined when nothing needed fixing).
 */
export interface FinalizeOptions {
  /**
   * Arm paths (generic clips; docs/gen-bench.md "Arm paths"; off with HUMANOID_ARM_PATH=0): via-keys go round the
   * shoulder's cone instead of along its edge (feasible.ts shoulderDetour) and are timed by how far the body travels
   * between them (a bell-shaped speed profile on an eased move, an even one on a linear chain), and a feasible but long
   * arm slerp (a twist change that swings the hand out and round: 1.3-1.8x the direct path) gets via-keys on the
   * direct upper-arm path, when that path does not sweep the hand deeper into the body (`intrusion`).
   */
  arm?: { intrusion?: (j: JointPose, side: 'l' | 'r') => number };
}

const ZERO_ROOT: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 };
const TRAVEL_JOINTS = ['l_wrist', 'r_wrist', 'l_elbow', 'r_elbow', 'head', 'l_ankle', 'r_ankle'] as const;
/** Largest body-frame travel (m) of the hands, elbows, head and feet between two poses. */
function travel(p: JointPose, q: JointPose): number {
  const a = fk(p, ZERO_ROOT), b = fk(q, ZERO_ROOT);
  let m = 0;
  for (const j of TRAVEL_JOINTS) m = Math.max(m, Math.hypot(a[j][0] - b[j][0], a[j][1] - b[j][1], a[j][2] - b[j][2]));
  return m;
}
/** Hand path length (m) of one side along a pose path sampled at n steps. */
function handPath(f: (u: number) => JointPose, side: 'l' | 'r', n = 16): number {
  let L = 0, prev = fk(f(0), ZERO_ROOT)[`${side}_wrist`];
  for (let i = 1; i <= n; i++) {
    const w = fk(f(i / n), ZERO_ROOT)[`${side}_wrist`];
    L += Math.hypot(w[0] - prev[0], w[1] - prev[1], w[2] - prev[2]);
    prev = w;
  }
  return L;
}
/** Minimum-jerk progress -> time fraction (inverse of 10t^3 - 15t^4 + 6t^5). */
function minJerkTime(s: number): number {
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    if (m * m * m * (10 - 15 * m + 6 * m * m) < s) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
}
/** A long-path arm slerp: hand path at least this much longer than the direct upper-arm path (ratio and metres). */
const LONG_ARM_RATIO = 1.2, LONG_ARM_M = 0.12;
/**
 * Via-keys on the direct upper-arm path (great circle + linear twist, feasible.ts anatomicalBlend) for a feasible arm
 * slerp whose hand goes the long way round; [] when the slerp is near-direct or the direct path would sweep a hand
 * deeper into the body than the slerp does.
 */
function directArmVias(a: JointPose, b: JointPose, intrusion?: (j: JointPose, side: 'l' | 'r') => number): { u: number; joints: JointPose }[] {
  const direct = (u: number) => {
    const s = slerpJoints(a, b, u);
    if (u <= 0 || u >= 1) return s;
    const an = anatomicalBlend(a, b, u, 0.5, { detour: true });
    return { ...s, l_shoulder: an.l_shoulder, r_shoulder: an.r_shoulder };
  };
  const long = (['l', 'r'] as const).some((side) => {
    const ls = handPath((u) => slerpJoints(a, b, u), side), ld = handPath(direct, side);
    return ls > LONG_ARM_RATIO * ld && ls - ld > LONG_ARM_M;
  });
  if (!long) return [];
  const us = [0.25, 0.5, 0.75];
  const vias = us.map((u) => ({ u, joints: direct(u) }));
  if (vias.some((v) => jointViolations(v.joints, 2).length)) return [];
  if (intrusion) {
    for (const side of ['l', 'r'] as const) {
      let worstS = Math.max(intrusion(a, side), intrusion(b, side)), worstD = 0;
      for (let i = 1; i < 8; i++) {
        worstS = Math.max(worstS, intrusion(slerpJoints(a, b, i / 8), side));
        worstD = Math.max(worstD, intrusion(direct(i / 8), side));
      }
      if (worstD > Math.max(0.02, worstS + 0.01)) return [];
    }
  }
  return vias;
}

/**
 * Clearance along the via path (generic clips, docs/gen-bench.md "Clearance"; HUMANOID_ARM_CLEAR=0, read at call time,
 * restores the old vias): the via-keys keep the arm in the shoulder's cone, but the way round the cone can carry the
 * hand through the torso (a fist pump from a hand across the hip: the path round the back, 9 cm into it), which the
 * end keys' clearance (compile.ts clearArmPaths) never saw. Where the via path goes deeper into the body than its end
 * keys (2 cm, 1 cm past the ends), the plain detour vias, the direct vias or none are taken instead if they stay
 * clearer without going further out of the joints' range along the way (the direct path's twist went 60 deg past the
 * shoulder's limit when taken on clearance alone).
 */
export const viaClearOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_ARM_CLEAR !== '0';
function viaPathCost(a: JointPose, b: JointPose, vs: { joints: JointPose }[], intrusion: (j: JointPose, side: 'l' | 'r') => number): { over: number; range: number } {
  const pts = [a, ...vs.map((v) => v.joints), b];
  let over = 0, range = 0;
  const lim = { l: Math.max(0.02, Math.max(intrusion(a, 'l'), intrusion(b, 'l')) + 0.01), r: Math.max(0.02, Math.max(intrusion(a, 'r'), intrusion(b, 'r')) + 0.01) };
  for (let k = 0; k + 1 < pts.length; k++) for (const u of [0, 0.25, 0.5, 0.75]) {
    const p = u ? slerpJoints(pts[k], pts[k + 1], u) : pts[k];
    for (const side of ['l', 'r'] as const) over = Math.max(over, intrusion(p, side) - lim[side]);
    for (const v of jointViolations(p)) if (/shoulder|elbow|wrist/.test(v.joint)) range = Math.max(range, v.excess);
  }
  return { over: Math.max(0, over), range };
}
function clearestVias(a: JointPose, b: JointPose, vs: { u: number; joints: JointPose }[], intrusion: (j: JointPose, side: 'l' | 'r') => number): { u: number; joints: JointPose }[] {
  const c0 = viaPathCost(a, b, vs, intrusion);
  if (c0.over <= 0) return vs;
  let best = { vs, over: c0.over };
  for (const c of [viaKeys(a, b, 3, 2, { detour: true }), viaKeys(a, b, 3, 2), []]) {
    const cc = viaPathCost(a, b, c, intrusion);
    if (cc.over < best.over - 0.005 && cc.range <= c0.range + 2) best = { vs: c, over: cc.over };
  }
  return best.vs;
}

/**
 * Via-keys at even steps of one anatomical path (with the shoulder detour) instead of recursive midpoints: a detour
 * has a corner where its two arcs meet, which a single via turned into a speed dip; five keys round it. Undefined when
 * a step between them would still leave the feasible set (the recursive vias are kept).
 */
function evenVias(a: JointPose, b: JointPose, n = 6): { u: number; joints: JointPose }[] | undefined {
  const vs = Array.from({ length: n - 1 }, (_, i) => ({ u: (i + 1) / n, joints: anatomicalBlend(a, b, (i + 1) / n, 0.5, { detour: true }) }));
  const pts = [a, ...vs.map((v) => v.joints), b];
  for (let i = 0; i + 1 < pts.length; i++) if (!pathFeasible(pts[i], pts[i + 1], { tol: 2 }).ok) return undefined;
  return vs;
}

/**
 * Peak hand speed (m per unit of move time, world frame) of the a -> b move as finalizeKeys (with `arm`) and the
 * sampler will play it: through the via-keys it would insert (timed by travel on a min-jerk bell), else along the
 * per-joint slerp with the segment's easing; the root (a turn, a step) moves with the segment's easing meanwhile. The
 * compile's arm speed budget divides it by the move's time.
 */
export function handPeakPerUnit(a: JointPose, b: JointPose, easing: string, intrusion?: (j: JointPose, side: 'l' | 'r') => number, ra: RootTransform = ZERO_ROOT, rb: RootTransform = ZERO_ROOT): number {
  let vs = viaKeys(a, b, 3, 2, { detour: true });
  if (vs.length) vs = evenVias(a, b) ?? vs;
  else if (easing !== 'linear') vs = directArmVias(a, b, intrusion);
  const e = keyEasing(easing);
  let poseAt: (tau: number) => JointPose;
  if (vs.length) {
    const pts = [a, ...vs.map((v) => v.joints), b];
    const d = pts.slice(1).map((p, n) => travel(pts[n], p) + 1e-4);
    const tot = d.reduce((x, y) => x + y, 0);
    const cum = [0];
    for (const x of d) cum.push(cum[cum.length - 1] + x / tot);
    poseAt = (tau) => {
      const sp = tau <= 0 ? 0 : tau >= 1 ? 1 : tau * tau * tau * (10 - 15 * tau + 6 * tau * tau);
      let k = 0;
      while (k + 2 < cum.length && cum[k + 1] < sp) k++;
      return slerpJoints(pts[k], pts[k + 1], (sp - cum[k]) / Math.max(1e-9, cum[k + 1] - cum[k]));
    };
  } else poseAt = (tau) => slerpJoints(a, b, e(tau));
  const rootAt = (tau: number): RootTransform => { const f = e(tau); return { x: ra.x + (rb.x - ra.x) * f, y: 0, z: ra.z + (rb.z - ra.z) * f, yaw: ra.yaw + (rb.yaw - ra.yaw) * f }; };
  const n = 60;
  let prev = fk(a, rootAt(0)), peak = 0;
  for (let i = 1; i <= n; i++) {
    const p = fk(poseAt(i / n), rootAt(i / n));
    for (const side of ['l_wrist', 'r_wrist'] as const) peak = Math.max(peak, n * Math.hypot(p[side][0] - prev[side][0], p[side][1] - prev[side][1], p[side][2] - prev[side][2]));
    prev = p;
  }
  return peak;
}

export function finalizeKeys(keys: Key[], opts?: FinalizeOptions): AnatomyRecord | undefined {
  if (!ANATOMY.enabled || !keys.length) return undefined;
  const arm = opts?.arm && armPathOn() ? opts.arm : undefined;
  let fixed = 0, via = 0;
  let worst: AnatomyRecord['worst'];
  for (const k of keys) {
    const v = jointViolations(k.joints, FIX_TOL);
    if (!v.length) continue;
    const top = v.reduce((a: Violation, b) => (b.excess > a.excess ? b : a));
    // the record is about intent: anticipation / overshoot keys extrapolate past the decided poses by construction,
    // so their projection is silent
    if (!EXTRAPOLATED.has(String(k.kind)) && (!worst || top.excess > worst.excess)) worst = { tMs: k.tMs, joint: top.joint, excess: Math.round(top.excess * 10) / 10, msg: top.msg };
    const before = k.joints;
    k.joints = projectFeasible(before, FIX_TOL / 2);
    reground(k, before, k.joints);
    fixed++;
  }
  // paths: dense real-motion keys (30 fps) are checked per key only
  for (let i = 0; i + 1 < keys.length && via < VIA_BUDGET; i++) {
    const a = keys[i], b = keys[i + 1];
    if (b.tMs - a.tMs < 80) continue;
    let vs = viaKeys(a.joints, b.joints, 3, 2, arm ? { detour: true } : undefined);
    if (vs.length && arm) vs = evenVias(a.joints, b.joints) ?? vs;
    if (!vs.length && arm && b.tMs - a.tMs >= 150 && a.easing && a.easing !== 'linear' && (a as Key).role !== 'clear' && (b as Key).role !== 'clear') vs = directArmVias(a.joints, b.joints, arm.intrusion);
    if (vs.length && arm?.intrusion && viaClearOn()) vs = clearestVias(a.joints, b.joints, vs, arm.intrusion);
    if (!vs.length) continue;
    const dt = b.tMs - a.tMs;
    const ins: Key[] = [];
    let prevT = a.tMs;
    // arm paths: each via's time from the body's travel along the path (min-jerk on an eased move, even on a linear one)
    let at: number[] | undefined;
    if (arm) {
      const pts = [a.joints, ...vs.map((x) => x.joints), b.joints];
      const d = pts.slice(1).map((p, n) => travel(pts[n], p) + 1e-4);
      const tot = d.reduce((x, y) => x + y, 0);
      let acc = 0;
      at = vs.map((_, n) => { acc += d[n]; return a.easing && a.easing !== 'linear' ? minJerkTime(acc / tot) : acc / tot; });
    }
    for (const [n, x] of vs.entries()) {
      // eased segments: the via keys are interpolated C1 by the sampler (sample.ts smoothSeg), which starts from the
      // previous segment's speed (0 after a hold or an anticipation): time them by path progress, not by the old
      // easing's progress, or a fast-start easing (a jump's rise) crams half the arm swing into ~80 ms (docs/jitter.md)
      const t = Math.round(a.tMs + (at ? at[n] : a.easing && a.easing !== 'linear' ? x.u : timeAt(a.easing, x.u)) * dt);
      if (t <= prevT || t >= b.tMs) continue;
      prevT = t;
      // (the root keeps its old timing: where the eased segment had it at this time)
      const ru = at ? keyEasing(a.easing)(at[n]) : x.u;
      const L = (p: number, q: number) => p + (q - p) * ru;
      const lift = L(a.lift ?? 0, b.lift ?? 0);
      const k: Key = {
        tMs: t, beatIndex: b.beatIndex, joints: x.joints, easing: 'linear', kind: b.kind === 'rest' ? 'pose' : b.kind,
        root: { x: r3(L(a.root.x, b.root.x)), y: r3(groundOffset(x.joints, ZERO) + lift), z: r3(L(a.root.z, b.root.z)), yaw: r3(L(a.root.yaw, b.root.yaw)) },
        role: 'clear',
        ...(lift ? { lift: r3(lift) } : {}),
      };
      ins.push(k);
    }
    if (!ins.length) continue;
    // the path keeps moving through the via-keys: ease in to the first, cruise, ease out of the last
    const eased = a.easing && a.easing !== 'linear';
    if (eased) { a.easing = 'ease_in'; ins[ins.length - 1].easing = 'ease_out'; }
    keys.splice(i + 1, 0, ...ins);
    via += ins.length;
    i += ins.length;
  }
  return fixed || via ? { fixed, via, ...(worst ? { worst } : {}) } : undefined;
}
