// The torso's rendered surface (rig.ts lathes these profiles) and a cheap signed distance to it, for how close a hand
// sits to the body (docs/gen-bench.md "Free arm"). Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { JointName } from '../types.js';

/** A body of revolution about the joint's Y axis: [y, radius] control points, the Z axis scaled by depth, offset in the joint frame. */
export interface TorsoProfile { joint: JointName; profile: readonly (readonly [number, number])[]; depth: number; offset: readonly [number, number, number] }
/** Pelvis (hips frame), abdomen (spine frame) and chest (chest frame), as rig.ts draws them. */
export const TORSO_PROFILES: readonly TorsoProfile[] = [
  // pelvis: wide at the hip joints, rounded under
  { joint: 'hips', profile: [[-0.135, 0.0], [-0.12, 0.08], [-0.07, 0.145], [0.0, 0.15], [0.06, 0.125], [0.085, 0.095], [0.09, 0.0]], depth: 0.72, offset: [0, 0, -0.005] },
  // abdomen (mostly hidden between pelvis and chest)
  { joint: 'spine', profile: [[-0.02, 0.0], [0.0, 0.08], [0.06, 0.112], [0.14, 0.12], [0.2, 0.09], [0.21, 0.0]], depth: 0.75, offset: [0, 0, 0] },
  // chest: egg, broad at the shoulders
  { joint: 'chest', profile: [[-0.02, 0.0], [0.0, 0.1], [0.06, 0.14], [0.14, 0.165], [0.2, 0.16], [0.245, 0.1], [0.255, 0.0]], depth: 0.68, offset: [0, 0, -0.01] },
];

const radiusAt = (p: TorsoProfile['profile'], y: number): number => {
  for (let i = 1; i < p.length; i++) if (y <= p[i][0]) { const [y0, r0] = p[i - 1], [y1, r1] = p[i]; return r0 + ((y - y0) / (y1 - y0 || 1)) * (r1 - r0); }
  return p[p.length - 1][1];
};
const _q = new Quaternion(), _v = new Vector3();

/**
 * Signed distance (m, - = inside) from a world point to the torso surface, given world joint positions and rotations
 * (skeleton.ts fkFull): per segment the radial gap to the profile at the point's height (the surface point at the same
 * angle about the axis, the depth scale applied), past the segment's ends the vertical gap too; the nearest segment's.
 */
export function torsoClearance(pos: Record<JointName, Vector3>, rot: Record<JointName, Quaternion>, p: Vector3): number {
  let best = Infinity;
  for (const s of TORSO_PROFILES) {
    const q = _v.copy(p).sub(pos[s.joint]).applyQuaternion(_q.copy(rot[s.joint]).invert());
    q.x -= s.offset[0]; q.y -= s.offset[1]; q.z -= s.offset[2];
    const y0 = s.profile[0][0], y1 = s.profile[s.profile.length - 1][0];
    const yc = Math.min(y1, Math.max(y0, q.y));
    // the widest radius at the clamped height (an end cap closes to 0: use the nearest interior radius there)
    const r = Math.max(radiusAt(s.profile, Math.min(y1 - 0.01, Math.max(y0 + 0.01, yc))), 0.001);
    const th = Math.atan2(q.z / s.depth, q.x);
    const sr = Math.hypot(r * Math.cos(th), r * s.depth * Math.sin(th));
    const radial = Math.hypot(q.x, q.z) - sr;
    const dy = Math.abs(q.y - yc);
    const d = dy > 0 ? Math.hypot(Math.max(0, radial), dy) : radial;
    if (d < best) best = d;
  }
  return best;
}

/** The hand's sample points in its wrist frame (rig.ts: the palm box 0.1 m long from 0.01 to 0.11 below the wrist) and their half thickness. */
export const HAND_POINTS: readonly (readonly [number, number, number, number])[] = [[0, 0, 0, 0.03], [0, -0.06, 0.005, 0.02], [0, -0.1, 0.005, 0.015]];

/** Nearest gap (m, - = into the torso) between a hand (wrist joint ball, palm, fingertips) and the torso surface. */
export function handClearance(pos: Record<JointName, Vector3>, rot: Record<JointName, Quaternion>, s: 'l' | 'r'): number {
  const W = pos[`${s}_wrist` as JointName], R = rot[`${s}_wrist` as JointName];
  let best = Infinity;
  const p = new Vector3();
  for (const [x, y, z, r] of HAND_POINTS) {
    p.set(x, y, z).applyQuaternion(R).add(W);
    best = Math.min(best, torsoClearance(pos, rot, p) - r);
  }
  return best;
}
