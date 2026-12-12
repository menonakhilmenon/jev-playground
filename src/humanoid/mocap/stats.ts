// Simple quantitative motion statistics over a joint trace, for comparing real mocap with generated clips,
// plus joint-direction pose descriptors for nearest-neighbour pose matching.
import { JOINTS, type JointName, type JointTrace, type Vec3 } from '../types.js';
import { BONES } from '../judge/beats.js';

export interface Dist { mean: number; p50: number; p95: number; max: number }

export interface MotionStats {
  durationMs: number;
  /** Speed (m/s) of wrists, ankles and head, root-relative (body motion, travel removed). */
  limbSpeed: Dist;
  /** Speed (m/s) of all joints in world space. */
  jointSpeed: Dist;
  /** Fraction of sample intervals where every joint moves < 0.1 m/s relative to the root (a frozen pose). */
  stillFrac: number;
  hipsHeight: { min: number; max: number; range: number };
  wristHeight: { min: number; max: number; range: number };
  /** Horizontal path length of the root and its net displacement (m). */
  rootTravel: number;
  rootNet: number;
  /** Total |yaw change| (deg). */
  yawTravel: number;
  /** Peak root height above its first sample (air time proxy, m). */
  rootLift: number;
}

export function dist(xs: number[]): Dist {
  if (!xs.length) return { mean: 0, p50: 0, p95: 0, max: 0 };
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.round((s.length - 1) * p))];
  return { mean: s.reduce((a, b) => a + b, 0) / s.length, p50: q(0.5), p95: q(0.95), max: s[s.length - 1] };
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const LIMB: JointName[] = ['l_wrist', 'r_wrist', 'l_ankle', 'r_ankle', 'head'];

export function motionStats(trace: JointTrace): MotionStats {
  const S = trace.samples;
  const limb: number[] = [];
  const all: number[] = [];
  let still = 0;
  let intervals = 0;
  let travel = 0;
  let yawTravel = 0;
  for (let i = 1; i < S.length; i++) {
    const a = S[i - 1];
    const b = S[i];
    const dt = (b.t - a.t) / 1000;
    if (dt <= 0) continue;
    intervals++;
    const ra: Vec3 = [a.root.x, 0, a.root.z];
    const rb: Vec3 = [b.root.x, 0, b.root.z];
    let maxRel = 0;
    for (const j of JOINTS) {
      const v = norm(sub(b.world[j], a.world[j])) / dt;
      all.push(v);
      const rel = norm(sub(sub(b.world[j], rb), sub(a.world[j], ra))) / dt;
      maxRel = Math.max(maxRel, rel);
      if (LIMB.includes(j)) limb.push(rel);
    }
    if (maxRel < 0.1) still++;
    travel += Math.hypot(b.root.x - a.root.x, b.root.z - a.root.z);
    yawTravel += Math.abs(b.root.yaw - a.root.yaw);
  }
  const hips = S.map((s) => s.world.hips[1]);
  const wr = S.flatMap((s) => [s.world.l_wrist[1], s.world.r_wrist[1]]);
  const range = (xs: number[]) => ({ min: Math.min(...xs), max: Math.max(...xs), range: Math.max(...xs) - Math.min(...xs) });
  const first = S[0]?.root;
  const last = S[S.length - 1]?.root;
  return {
    durationMs: S.length ? S[S.length - 1].t - S[0].t : 0,
    limbSpeed: dist(limb),
    jointSpeed: dist(all),
    stillFrac: intervals ? still / intervals : 0,
    hipsHeight: range(hips),
    wristHeight: range(wr),
    rootTravel: travel,
    rootNet: first && last ? Math.hypot(last.x - first.x, last.z - first.z) : 0,
    yawTravel,
    rootLift: first ? Math.max(...S.map((s) => s.root.y)) - first.y : 0,
  };
}

/**
 * Pose descriptor: unit direction of every bone (parent -> child) expressed in the character's root frame (yaw
 * removed), so the same pose facing another way matches. Optionally restricted to a subset of bones.
 */
export function boneDirections(world: Record<JointName, Vec3>, yawDeg: number): Vec3[] {
  const r = (-yawDeg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return BONES.map(([p, ch]) => {
    const d = sub(world[ch], world[p]);
    const l = norm(d) || 1;
    // rotate about +Y by -yaw
    return [(c * d[0] + s * d[2]) / l, d[1] / l, (-s * d[0] + c * d[2]) / l] as Vec3;
  });
}

/** Mean angle (deg) between corresponding bone directions, over the bones selected by `mask` (indices into BONES). */
export function directionDistance(a: Vec3[], b: Vec3[], mask?: number[]): number {
  const idx = mask ?? a.map((_, i) => i);
  let sum = 0;
  for (const i of idx) {
    const d = Math.min(1, Math.max(-1, a[i][0] * b[i][0] + a[i][1] * b[i][1] + a[i][2] * b[i][2]));
    sum += (Math.acos(d) * 180) / Math.PI;
  }
  return idx.length ? sum / idx.length : 0;
}

export { BONES };
