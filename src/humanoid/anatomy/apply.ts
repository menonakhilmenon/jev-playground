// The anatomy layer's last pass over a compiled clip (docs/anatomy.md): every key is projected into the feasible set
// (whatever layer put it there: library / custom / card poses, cycles, personality and liveliness offsets, real-motion
// blends, timeline track blends), the feet are re-grounded when the legs changed, and a key-to-key slerp that leaves
// the feasible set gets via-keys. The pass records what it had to fix, so Tier 1 can tell an impossible INTENT (a
// decision that asked for a pose no body can make) from a clip that was always fine. Pure, browser-safe.
import type { JointName, PoseKey } from '../types.js';
import { groundOffset, type JointPose } from '../skeleton.js';
import { keyEasing } from '../sample.js';
import { ANATOMY, jointViolations, projectFeasible, viaKeys, type Violation } from './feasible.js';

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
export function finalizeKeys(keys: Key[]): AnatomyRecord | undefined {
  if (!ANATOMY.enabled || !keys.length) return undefined;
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
    const vs = viaKeys(a.joints, b.joints, 3);
    if (!vs.length) continue;
    const dt = b.tMs - a.tMs;
    const ins: Key[] = [];
    let prevT = a.tMs;
    for (const x of vs) {
      // eased segments: the via keys are interpolated C1 by the sampler (sample.ts smoothSeg), which starts from the
      // previous segment's speed (0 after a hold or an anticipation): time them by path progress, not by the old
      // easing's progress, or a fast-start easing (a jump's rise) crams half the arm swing into ~80 ms (docs/jitter.md)
      const t = Math.round(a.tMs + (a.easing && a.easing !== 'linear' ? x.u : timeAt(a.easing, x.u)) * dt);
      if (t <= prevT || t >= b.tMs) continue;
      prevT = t;
      const L = (p: number, q: number) => p + (q - p) * x.u;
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
