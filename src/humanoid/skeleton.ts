// Humanoid skeleton: joint hierarchy, bone offsets, joint limits and forward kinematics.
//
// ---------------------------------------------------------------------------------------
// COORDINATE + AXIS CONVENTIONS (read this before authoring poses)
// ---------------------------------------------------------------------------------------
// World: meters, +Y up, the character faces +Z at yaw 0. The character's LEFT is +X
// (a camera at +Z looking back at the character sees the character's left on screen right).
//
// Root: RootTransform {x, y, z, yaw}. (x, z) is the point on the floor under the character,
// y is a vertical offset of the whole body (0 when standing; negative when crouching because
// the compiler re-grounds the feet; positive when airborne). yaw is degrees about +Y;
// positive yaw turns the character toward its left (+Z rotates toward +X).
// The hips joint sits at root + (0, HIPS_HEIGHT, 0) rotated by yaw.
//
// Every joint's local frame is aligned with the world frame in the bind pose (identity
// rotations, arms hanging straight down, legs straight). A joint's Euler [x, y, z] (degrees)
// is applied in three.js 'XYZ' order relative to its parent. Right-hand rule throughout:
//   +X about the side axis   : a bone pointing UP tips FORWARD (spine/neck/head lean or look
//                              down); a bone pointing DOWN swings BACKWARD (so hip/shoulder
//                              flexion = NEGATIVE X).
//   +Y about the vertical    : turns toward the character's LEFT (head look_left = +Y,
//                              spine twist_left = +Y).
//   +Z about the forward axis: a bone pointing UP tilts toward the character's RIGHT
//                              (head tilt_right = +Z); a bone pointing DOWN swings toward the
//                              character's LEFT (left-arm / left-leg abduction = +Z,
//                              right-arm / right-leg abduction = -Z).
// Hinge joints (single axis, X only):
//   knee  : +X flexes (shin swings back).            limit [0, 150]
//   elbow : -X flexes (forearm swings toward the front of the upper arm). limit [-150, 0]
//   ankle : +X plantar-flexes (toes down), -X dorsi-flexes (toes up).
// Mirroring left <-> right: swap l_/r_ joint names and map [x, y, z] -> [x, -y, -z].
// ---------------------------------------------------------------------------------------

import { Euler, Quaternion, Vector3 } from 'three';
import { JOINTS, type JointName, type RootTransform, type Vec3, type Euler as EulerDeg } from './types.js';

export const DEG = Math.PI / 180;

/** Height of the hips joint above the root (floor) in the bind pose. */
export const HIPS_HEIGHT = 0.95;
/** Height of the ankle joint above the floor when the foot is flat. */
export const ANKLE_HEIGHT = 0.08;

export const PARENT: Record<JointName, JointName | null> = {
  hips: null,
  spine: 'hips',
  chest: 'spine',
  neck: 'chest',
  head: 'neck',
  l_shoulder: 'chest',
  l_elbow: 'l_shoulder',
  l_wrist: 'l_elbow',
  r_shoulder: 'chest',
  r_elbow: 'r_shoulder',
  r_wrist: 'r_elbow',
  l_hip: 'hips',
  l_knee: 'l_hip',
  l_ankle: 'l_knee',
  r_hip: 'hips',
  r_knee: 'r_hip',
  r_ankle: 'r_knee',
};

/** Bone offset of each joint from its parent joint in the bind pose (meters). hips: from root. */
export const OFFSETS: Record<JointName, Vec3> = {
  hips: [0, HIPS_HEIGHT, 0],
  spine: [0, 0.1, 0],
  chest: [0, 0.2, 0],
  neck: [0, 0.22, 0],
  head: [0, 0.08, 0],
  l_shoulder: [0.185, 0.18, -0.01],
  l_elbow: [0, -0.29, 0],
  l_wrist: [0, -0.255, 0],
  r_shoulder: [-0.185, 0.18, -0.01],
  r_elbow: [0, -0.29, 0],
  r_wrist: [0, -0.255, 0],
  l_hip: [0.095, -0.05, 0],
  l_knee: [0, -0.42, 0],
  l_ankle: [0, -0.4, 0],
  r_hip: [-0.095, -0.05, 0],
  r_knee: [0, -0.42, 0],
  r_ankle: [0, -0.4, 0],
};

/**
 * Shoulder elevation (a shrug). The rig has no clavicle joint: the shoulder ball sits at a fixed offset on the chest, so
 * no joint angle can lift it, and a shrug read as "forearms out" only. Elevation is a separate per-side channel in
 * meters (PoseKey.shoulders -> ClipSample.shoulders -> rig.applyPose): the shoulder joint moves up the chest's +Y and a
 * little toward the neck, as the shoulder girdle does (real shrugs lift the acromion ~4-6 cm). Render-only: fk() and
 * the kinematic checks keep the fixed offset (<= SHOULDER_LIFT_MAX of difference at the hands).
 */
export const SHOULDER_LIFT_MAX = 0.07;
/** Medial shift per meter of elevation (the girdle rotates about the sternoclavicular joint). */
const SHOULDER_LIFT_IN = 0.3;
export function shoulderOffset(side: 'l' | 'r', lift: number): Vec3 {
  const o = OFFSETS[side === 'l' ? 'l_shoulder' : 'r_shoulder'];
  const h = Math.max(0, Math.min(SHOULDER_LIFT_MAX, lift || 0));
  return [o[0] - Math.sign(o[0]) * SHOULDER_LIFT_IN * h, o[1] + h, o[2]];
}

/** Head top above the head joint, for reference (figure height ~= 0.95+0.1+0.2+0.22+0.08+0.2 = 1.75 m). */
export const HEAD_TOP = 0.2;

/** Foot contact points in the ankle frame (heel and toe soles). */
export const FOOT_HEEL: Vec3 = [0, -ANKLE_HEIGHT, -0.05];
export const FOOT_TOE: Vec3 = [0, -ANKLE_HEIGHT, 0.17];

/** Joint limits, degrees, per axis [min, max]. Shoulders are ball joints with wide limits (poses are
 *  authored by direction, see poses.ts); hinges (elbow, knee) only move on X in one direction. */
export type Limits = [[number, number], [number, number], [number, number]];
export const JOINT_LIMITS: Record<JointName, Limits> = {
  hips: [[-30, 30], [-45, 45], [-20, 20]],
  spine: [[-25, 50], [-35, 35], [-25, 25]],
  chest: [[-25, 35], [-35, 35], [-20, 20]],
  neck: [[-40, 45], [-50, 50], [-30, 30]],
  head: [[-35, 35], [-45, 45], [-25, 25]],
  l_shoulder: [[-180, 180], [-180, 180], [-180, 180]],
  r_shoulder: [[-180, 180], [-180, 180], [-180, 180]],
  l_elbow: [[-150, 0], [0, 0], [0, 0]],
  r_elbow: [[-150, 0], [0, 0], [0, 0]],
  l_wrist: [[-70, 70], [-60, 60], [-40, 40]],
  r_wrist: [[-70, 70], [-60, 60], [-40, 40]],
  l_hip: [[-125, 40], [-40, 40], [-20, 50]],
  r_hip: [[-125, 40], [-40, 40], [-50, 20]],
  l_knee: [[0, 150], [0, 0], [0, 0]],
  r_knee: [[0, 150], [0, 0], [0, 0]],
  l_ankle: [[-40, 50], [-15, 15], [-20, 20]],
  r_ankle: [[-40, 50], [-15, 15], [-20, 20]],
};

export type JointPose = Record<JointName, EulerDeg>;

export function restJoints(): JointPose {
  return Object.fromEntries(JOINTS.map((j) => [j, [0, 0, 0] as EulerDeg])) as JointPose;
}

export function clampEuler(joint: JointName, e: EulerDeg): EulerDeg {
  const lim = JOINT_LIMITS[joint];
  return [0, 1, 2].map((i) => Math.min(lim[i][1], Math.max(lim[i][0], e[i]))) as EulerDeg;
}

/**
 * clampEuler that never pulls a value back past where `base` already was: a layer on top of a pose that is itself
 * outside the limits (a video bow pitches the pelvis 120 deg) keeps the pose, and only its own push is limited.
 */
export function clampEulerFrom(joint: JointName, e: EulerDeg, base: EulerDeg): EulerDeg {
  const lim = JOINT_LIMITS[joint];
  return [0, 1, 2].map((i) => Math.min(Math.max(lim[i][1], base[i]), Math.max(Math.min(lim[i][0], base[i]), e[i]))) as EulerDeg;
}

export function clampJoints(joints: JointPose): JointPose {
  const out = {} as JointPose;
  for (const j of JOINTS) out[j] = clampEuler(j, joints[j]);
  return out;
}

export function withinLimits(joint: JointName, e: EulerDeg, tol = 1e-6): boolean {
  const lim = JOINT_LIMITS[joint];
  return e.every((v, i) => v >= lim[i][0] - tol && v <= lim[i][1] + tol);
}

const _e = new Euler();
export function eulerToQuat(e: EulerDeg, out = new Quaternion()): Quaternion {
  _e.set(e[0] * DEG, e[1] * DEG, e[2] * DEG, 'XYZ');
  return out.setFromEuler(_e);
}

export function quatToEuler(q: Quaternion): EulerDeg {
  _e.setFromQuaternion(q, 'XYZ');
  const r = (v: number) => Math.round((v / DEG) * 1000) / 1000 + 0; // +0 normalizes -0
  return [r(_e.x), r(_e.y), r(_e.z)];
}

export function yawQuat(yawDeg: number, out = new Quaternion()): Quaternion {
  return out.setFromAxisAngle(new Vector3(0, 1, 0), yawDeg * DEG);
}

export interface FkResult {
  pos: Record<JointName, Vector3>;
  rot: Record<JointName, Quaternion>; // world rotation of each joint frame
}

/** Full forward kinematics with world rotations (three.js objects). */
export function fkFull(joints: Partial<JointPose>, root: RootTransform): FkResult {
  const pos = {} as Record<JointName, Vector3>;
  const rot = {} as Record<JointName, Quaternion>;
  const rootQ = yawQuat(root.yaw);
  const rootP = new Vector3(root.x, root.y, root.z);
  for (const j of JOINTS) {
    // JOINTS is ordered parents-first
    const parent = PARENT[j];
    const pQ = parent ? rot[parent] : rootQ;
    const pP = parent ? pos[parent] : rootP;
    const off = new Vector3(...OFFSETS[j]).applyQuaternion(pQ);
    pos[j] = pP.clone().add(off);
    rot[j] = pQ.clone().multiply(eulerToQuat(joints[j] ?? [0, 0, 0]));
  }
  return { pos, rot };
}

/** Forward kinematics: world position of every joint. */
export function fk(joints: Partial<JointPose>, root: RootTransform): Record<JointName, Vec3> {
  const { pos } = fkFull(joints, root);
  const out = {} as Record<JointName, Vec3>;
  for (const j of JOINTS) out[j] = [pos[j].x, pos[j].y, pos[j].z];
  return out;
}

/** Bone length (distance from parent joint) in the bind pose. */
export function boneLength(j: JointName): number {
  const [x, y, z] = OFFSETS[j];
  return Math.hypot(x, y, z);
}

/** Ground contact points (world) with the height each must keep above the floor. */
export function contactPoints(fkr: FkResult): { name: string; y: number; minY: number }[] {
  const pts: { name: string; y: number; minY: number }[] = [];
  const local = (j: JointName, v: Vec3) => new Vector3(...v).applyQuaternion(fkr.rot[j]).add(fkr.pos[j]);
  for (const side of ['l', 'r'] as const) {
    const ankle = `${side}_ankle` as JointName;
    const knee = `${side}_knee` as JointName;
    const hip = `${side}_hip` as JointName;
    pts.push({ name: `${side}_heel`, y: local(ankle, FOOT_HEEL).y, minY: 0 });
    pts.push({ name: `${side}_toe`, y: local(ankle, FOOT_TOE).y, minY: 0 });
    pts.push({ name: `${side}_knee`, y: fkr.pos[knee].y, minY: 0.055 });
    pts.push({ name: `${side}_seat`, y: local(hip, [0, -0.02, -0.06]).y, minY: 0.06 });
  }
  return pts;
}

/** Vertical offset to add to root.y so the lowest contact rests on the floor (y=0). */
export function groundOffset(joints: Partial<JointPose>, root: RootTransform): number {
  const pts = contactPoints(fkFull(joints, root));
  let min = Infinity;
  for (const p of pts) min = Math.min(min, p.y - p.minY);
  return -min;
}

export { JOINTS };
