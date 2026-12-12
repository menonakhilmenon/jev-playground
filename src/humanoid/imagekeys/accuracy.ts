// Pose-extraction accuracy: per-bone direction angle error (degrees) between an extracted pose and the known pose,
// in each pose's own pelvis-yaw-removed body frame (facing yaw is a camera/framing matter, not a pose matter).
// Bones: upper arms, forearms, thighs, shins, the trunk (hips->neck), the neck and the head's up axis.
// Pure.
import { Vector3 } from 'three';
import type { Euler, JointName, RootTransform } from '../types.js';
import { fkFull } from '../skeleton.js';

export const BONE_GROUPS = ['trunk', 'head', 'upper_arm', 'forearm', 'thigh', 'shin'] as const;
export type BoneGroup = (typeof BONE_GROUPS)[number];

export interface BoneDef { name: string; group: BoneGroup; from: JointName; to: JointName | 'head_up' }
export const BONE_DEFS: BoneDef[] = [
  { name: 'trunk', group: 'trunk', from: 'hips', to: 'neck' },
  { name: 'head_up', group: 'head', from: 'head', to: 'head_up' },
  { name: 'l_upper_arm', group: 'upper_arm', from: 'l_shoulder', to: 'l_elbow' },
  { name: 'r_upper_arm', group: 'upper_arm', from: 'r_shoulder', to: 'r_elbow' },
  { name: 'l_forearm', group: 'forearm', from: 'l_elbow', to: 'l_wrist' },
  { name: 'r_forearm', group: 'forearm', from: 'r_elbow', to: 'r_wrist' },
  { name: 'l_thigh', group: 'thigh', from: 'l_hip', to: 'l_knee' },
  { name: 'r_thigh', group: 'thigh', from: 'r_hip', to: 'r_knee' },
  { name: 'l_shin', group: 'shin', from: 'l_knee', to: 'l_ankle' },
  { name: 'r_shin', group: 'shin', from: 'r_knee', to: 'r_ankle' },
];

/**
 * Unit bone directions in the PELVIS-yaw-removed frame, BONE_DEFS order. The facing is taken from the pelvis (hips
 * joint) left axis, so a root yaw that the hips joint undoes (as solvers produce for twisted torsos) does not count.
 */
export function boneDirections(joints: Record<JointName, Euler>, root?: RootTransform): Vector3[] {
  const { pos, rot } = fkFull(joints, { x: 0, y: 0, z: 0, yaw: root?.yaw ?? 0 });
  const left = new Vector3(1, 0, 0).applyQuaternion(rot.hips);
  const yaw = Math.atan2(-left.z, left.x);
  const unYaw = (v: Vector3) => v.applyAxisAngle(new Vector3(0, 1, 0), -yaw);
  return BONE_DEFS.map((b) => {
    if (b.to === 'head_up') return unYaw(new Vector3(0, 1, 0).applyQuaternion(rot.head).normalize());
    return unYaw(pos[b.to].clone().sub(pos[b.from]).normalize());
  });
}

const angle = (a: Vector3, b: Vector3) => (Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) * 180) / Math.PI;

export interface PoseError { perBone: Record<string, number>; perGroup: Record<BoneGroup, number>; mean: number; swappedMean: number }

/**
 * Angle errors of `est` vs `truth`. Both are compared WITHOUT their root yaw (body frame). `swappedMean` is the mean
 * error after mirroring est left<->right (if it is much lower than `mean`, the extractor confused the sides).
 */
export function poseError(truth: { joints: Record<JointName, Euler>; root?: RootTransform }, est: { joints: Record<JointName, Euler>; root?: RootTransform }): PoseError {
  const t = boneDirections(truth.joints, truth.root);
  const e = boneDirections(est.joints, est.root);
  const perBone: Record<string, number> = {};
  BONE_DEFS.forEach((b, i) => (perBone[b.name] = angle(t[i], e[i])));
  const perGroup = {} as Record<BoneGroup, number>;
  for (const g of BONE_GROUPS) {
    const xs = BONE_DEFS.map((b, i) => (b.group === g ? perBone[b.name] : NaN)).filter(Number.isFinite);
    perGroup[g] = xs.reduce((a, x) => a + x, 0) / xs.length;
  }
  const mean = Object.values(perBone).reduce((a, x) => a + x, 0) / BONE_DEFS.length;
  // mirrored estimate: swap l/r bones and negate x
  const mirror = (v: Vector3) => new Vector3(-v.x, v.y, v.z);
  let sw = 0;
  BONE_DEFS.forEach((b, i) => {
    const other = b.name.startsWith('l_') ? 'r_' + b.name.slice(2) : b.name.startsWith('r_') ? 'l_' + b.name.slice(2) : b.name;
    const k = BONE_DEFS.findIndex((x) => x.name === other);
    sw += angle(t[i], mirror(e[k]));
  });
  return { perBone, perGroup, mean, swappedMean: sw / BONE_DEFS.length };
}
