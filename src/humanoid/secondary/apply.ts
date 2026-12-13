// Secondary-motion layer, sample time (docs/secondary.md): reads the clip's pre-simulated table (built once per clip on
// first use, cached) and pre-multiplies each stored rotation onto the primary pose. When the pelvis counter-rotates,
// both legs are re-solved by two-bone IK to the primary's ankle positions and foot orientation, so planted feet stay
// exactly where they were (no sliding) and the root does not move. Pure given the clip, browser-safe.
import { Quaternion, Vector3 } from 'three';
import { JOINTS, type Euler, type JointName, type RootTransform } from '../types.js';
import { OFFSETS, eulerToQuat, quatToEuler, type JointPose } from '../skeleton.js';
import { legFrameOf, solveLegs } from '../anatomy/footwork.js';
import { SEC_JOINTS, simulateSecondary, type PrimarySample, type SecondaryTable } from './simulate.js';
import type { SecondarySpec } from './params.js';

interface CacheEntry { keys: unknown; n: number; dur: number; spec: SecondarySpec; table: SecondaryTable }
const cache = new WeakMap<object, CacheEntry>();

/** The clip's table (simulated on first use; rebuilt if the clip's keys, duration or spec object changed). */
export function secondaryTable(clip: { keys: unknown[]; durationMs: number; secondary?: SecondarySpec }, primaryAt: (t: number) => PrimarySample): SecondaryTable | undefined {
  const spec = clip.secondary;
  if (!spec) return undefined;
  const c = cache.get(clip);
  if (c && c.keys === clip.keys && c.n === clip.keys.length && c.dur === clip.durationMs && c.spec === spec) return c.table;
  const table = simulateSecondary(spec, clip.durationMs, primaryAt);
  cache.set(clip, { keys: clip.keys, n: clip.keys.length, dur: clip.durationMs, spec, table });
  return table;
}

const qa = new Quaternion(), qb = new Quaternion(), qj = new Quaternion();
const LEG_REACH = Math.abs(OFFSETS.l_knee[1]) + Math.abs(OFFSETS.l_ankle[1]) - 0.006;
const HIP_OFF = { l: new Vector3(...OFFSETS.l_hip), r: new Vector3(...OFFSETS.r_hip) };

/** Interpolated table rotation of SEC joint index li at time t. */
function tableQ(tab: SecondaryTable, li: number, t: number, out: Quaternion): Quaternion {
  const J = SEC_JOINTS.length;
  const x = Math.max(0, Math.min(tab.n - 1, t / tab.dt));
  const k0 = Math.floor(x), k1 = Math.min(tab.n - 1, k0 + 1), u = x - k0;
  const o0 = (k0 * J + li) * 4, o1 = (k1 * J + li) * 4;
  qa.set(tab.q[o0], tab.q[o0 + 1], tab.q[o0 + 2], tab.q[o0 + 3]);
  qb.set(tab.q[o1], tab.q[o1 + 1], tab.q[o1 + 2], tab.q[o1 + 3]);
  return out.copy(qa).slerp(qb, u);
}

/** The primary sample with the secondary layer applied at t (joints only; the root is unchanged). */
export function applySecondary(tab: SecondaryTable, joints: Record<JointName, Euler>, root: RootTransform, t: number): { joints: Record<JointName, Euler>; root: RootTransform } {
  const out = { ...joints };
  for (let li = 1; li < SEC_JOINTS.length; li++) {
    const j = SEC_JOINTS[li];
    const d = tableQ(tab, li, t, qj);
    if (Math.abs(d.w) > 1 - 1e-10) continue;
    out[j] = quatToEuler(d.multiply(eulerToQuat(joints[j], qb)));
  }
  const dh = tableQ(tab, 0, t, qj);
  if (Math.abs(dh.w) <= 1 - 1e-9) pelvisWithPlantedFeet(out, joints, dh.clone());
  return { joints: out, root };
}

/**
 * Rotate the pelvis by `d` (root frame) and re-solve both legs so the ankles keep their primary positions and the feet
 * their orientation. If a leg cannot reach (straight knee), the rotation is scaled down until it can.
 */
function pelvisWithPlantedFeet(out: Record<JointName, Euler>, primary: Record<JointName, Euler>, d: Quaternion): void {
  const f = legFrameOf(primary as JointPose);
  const p0 = f.pelvis.clone();
  const id = new Quaternion();
  for (const s of [1, 0.5, 0.25]) {
    const pel = id.clone().slerp(d, s).multiply(p0);
    let ok = true;
    for (const side of ['l', 'r'] as const) {
      const hip = HIP_OFF[side].clone().applyQuaternion(pel).add(f.hips);
      const reach = hip.distanceTo(f[side].pos);
      const reach0 = HIP_OFF[side].clone().applyQuaternion(p0).add(f.hips).distanceTo(f[side].pos);
      if (reach > Math.max(LEG_REACH, reach0)) ok = false;
    }
    if (!ok) continue;
    f.pelvis = pel;
    const sol = solveLegs(f);
    for (const j of JOINTS) if (j in sol.joints) out[j] = (sol.joints as Record<string, Euler>)[j];
    return;
  }
}
