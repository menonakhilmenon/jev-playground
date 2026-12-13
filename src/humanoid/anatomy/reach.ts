// Reach-preserving arm solving (docs/structural.md). Two-bone IK for an arm whose HAND must be somewhere (a hand
// placement target, a point on a lasso loop), with the elbow's swivel about the shoulder-wrist line chosen so the arm
// stays inside the joint ranges (anatomy/limits.ts) and clear of the torso and head.
//
// The plain projection (projectFeasible) clamps each joint on its own: an out-of-range shoulder is pulled back and the
// hand moves with it, so a wide loop overhead shrinks to a fist pump. Here the projection is redistributed instead:
// the hand stays on its target and the shoulder's swing / twist, the elbow's flexion and the swivel share the motion.
// Only when no swivel reaches feasibly does the target move (toward the shoulder), and the result reports by how much.
// Pure, deterministic, browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from '../types.js';
import { OFFSETS, clampEuler, fkFull, restJoints, type JointPose } from '../skeleton.js';
import { leftArm, mirrorJoints } from '../poses.js';
import { maxViolation, projectFeasible } from './feasible.js';

export const UPPER_LEN = Math.abs(OFFSETS.l_elbow[1]);
export const FORE_LEN = Math.abs(OFFSETS.l_wrist[1]);
/** Longest shoulder-to-wrist distance used (a straight arm is 0.545 m; keep a little bend). */
export const MAX_REACH = UPPER_LEN + FORE_LEN - 0.012;
export const MIN_REACH = 0.12;
/** Swivel candidates (deg about the shoulder-wrist line, 0 = toward the preferred pole). */
const SWIVELS = Array.from({ length: 19 }, (_, i) => -90 + i * 10);

const TORSO_R = 0.13, HEAD_R = 0.11, HEAD_ABOVE = 0.09;

/**
 * Left-convention arm (chest frame, relative to the shoulder joint) reaching `target` with the elbow swivelled `swivel`
 * deg from the preferred `pole` direction. Returns the joints and where the wrist really ends (after the reach clamp).
 */
export function armIK(target: Vector3, pole: Vector3, swivel: number, wrist: Euler = [0, 0, 0]): Partial<Record<JointName, Euler>> {
  const d = Math.min(MAX_REACH, Math.max(MIN_REACH, target.length()));
  const wn = target.clone().normalize();
  const cosA = (UPPER_LEN ** 2 + d * d - FORE_LEN ** 2) / (2 * UPPER_LEN * d);
  const sA = Math.acos(Math.max(-1, Math.min(1, cosA)));
  let n = pole.clone().sub(wn.clone().multiplyScalar(pole.dot(wn)));
  if (n.lengthSq() < 1e-8) n = new Vector3(0, 1, 0).sub(wn.clone().multiplyScalar(wn.y));
  n.normalize();
  if (swivel) n.applyQuaternion(new Quaternion().setFromAxisAngle(wn, (swivel * Math.PI) / 180));
  const elbow = wn.clone().multiplyScalar(Math.cos(sA) * UPPER_LEN).add(n.multiplyScalar(Math.sin(sA) * UPPER_LEN));
  const w = wn.clone().multiplyScalar(d);
  const upper = elbow.clone().normalize();
  const fore = w.clone().sub(elbow).normalize();
  return leftArm([upper.x, upper.y, upper.z], [fore.x, fore.y, fore.z], wrist, [1, 0, 0]);
}

/** Deepest intrusion (m) of the left arm's elbow, forearm or wrist into the torso / head of `pose` (> 0 = inside). */
export function leftArmIntrusion(pose: JointPose): number {
  const { pos } = fkFull(pose, { x: 0, y: 0, z: 0, yaw: 0 });
  const top = pos.chest.clone().lerp(pos.neck, 0.4);
  const nh = pos.head.clone().sub(pos.neck).normalize();
  const hc = pos.head.clone().add(nh.multiplyScalar(HEAD_ABOVE));
  const seg = (p: Vector3, a: Vector3, b: Vector3) => {
    const ab = b.clone().sub(a);
    const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / (ab.lengthSq() || 1)));
    return p.distanceTo(a.clone().add(ab.multiplyScalar(t)));
  };
  let worst = -Infinity;
  for (const p of [pos.l_elbow, pos.l_elbow.clone().lerp(pos.l_wrist, 0.5), pos.l_wrist]) worst = Math.max(worst, TORSO_R - seg(p, pos.hips, top), HEAD_R - p.distanceTo(hc));
  return worst;
}

export interface ReachResult {
  /** Arm joints (left convention unless mirrored by the caller), projected into the ranges. */
  joints: Partial<Record<JointName, Euler>>;
  swivel: number;
  /** Wrist distance from the target after projection (m). */
  err: number;
  /** Largest joint-range violation before projection (deg; 0 = feasible as solved). */
  violation: number;
  intrusion: number;
}

/** Wrist position of the left arm (shoulder-relative, chest frame) for arm joints on an otherwise upright body. */
export function leftWristOf(arm: Partial<Record<JointName, Euler>>, body: JointPose = restJoints()): Vector3 {
  const p = { ...body, ...arm } as JointPose;
  const { pos, rot } = fkFull(p, { x: 0, y: 0, z: 0, yaw: 0 });
  return pos.l_wrist.clone().sub(pos.l_shoulder).applyQuaternion(rot.chest.clone().invert());
}

/**
 * Solve the left arm reaching `target` (shoulder-relative, chest frame): the swivel with the least cost, where cost =
 * joint-range violation, torso / head intrusion, distance from the preferred pole and (for paths) from `prevSwivel`.
 * The joints are projected; `err` says how far the projection moved the wrist (0 when a feasible swivel exists).
 */
export function reachLeftArm(target: Vector3, opts: { pole?: Vector3; wrist?: Euler; body?: JointPose; prevSwivel?: number; swivels?: number[] } = {}): ReachResult {
  const pole = (opts.pole ?? new Vector3(1, -0.3, -0.2)).clone().normalize();
  const body = opts.body ?? restJoints();
  let best: ReachResult & { cost: number } | undefined;
  for (const s of opts.swivels ?? SWIVELS) {
    const j = armIK(target, pole, s, opts.wrist);
    const viol = maxViolation(j);
    const intr = leftArmIntrusion({ ...body, ...j } as JointPose);
    const cont = opts.prevSwivel === undefined ? 0 : Math.abs(s - opts.prevSwivel) / 15;
    const cost = viol * 2 + Math.max(0, intr + 0.01) * 400 + Math.abs(s) / 40 + cont;
    if (!best || cost < best.cost) best = { joints: j, swivel: s, err: 0, violation: viol, intrusion: intr, cost };
  }
  const r = best!;
  const proj = projectFeasible({ ...body, ...r.joints } as JointPose);
  const joints: Partial<Record<JointName, Euler>> = { l_shoulder: clampEuler('l_shoulder', proj.l_shoulder), l_elbow: clampEuler('l_elbow', proj.l_elbow), l_wrist: clampEuler('l_wrist', proj.l_wrist) };
  const reach = Math.min(MAX_REACH, Math.max(MIN_REACH, target.length()));
  const err = leftWristOf(joints, body).distanceTo(target.clone().normalize().multiplyScalar(reach)) + (target.length() - reach > 0 ? target.length() - reach : 0);
  return { joints, swivel: r.swivel, err, violation: r.violation, intrusion: r.intrusion };
}

/** Either arm: the right arm solves its mirror image (x flipped) and is mirrored back. */
export function reachArm(arm: 'left_arm' | 'right_arm', target: Vector3, opts: Parameters<typeof reachLeftArm>[1] = {}): ReachResult {
  if (arm === 'left_arm') return reachLeftArm(target, opts);
  const body = opts.body ? (mirrorPose(opts.body)) : undefined;
  const r = reachLeftArm(new Vector3(-target.x, target.y, target.z), { ...opts, ...(body ? { body } : {}) });
  return { ...r, joints: mirrorJoints(r.joints) };
}

function mirrorPose(p: JointPose): JointPose {
  return { ...p, ...mirrorJoints(p) } as JointPose;
}

// ---------- hand placement relative to the torso ----------

/** Where a hand should be, relative to the torso of the pose it is placed in (metres). */
export interface HandPlacement {
  /** Forward of the torso centreline (the hips-chest line), along the body's facing. */
  fwd: number;
  /** Above the hips joint (navel ~ 0.12, lower chest ~ 0.28, shoulders ~ 0.48 when upright). */
  height: number;
  /**
   * Sideways from the midline toward the hand's OWN side (m). Negative = across the midline (crossed wrists: each
   * wrist ends this far on the other side).
   */
  side: number;
}

/**
 * Arm joints putting the wrist of `arm` at a torso-relative placement in pose `full` (its spine and legs as they are).
 * The target is converted into the chest frame, solved with reachArm (feasible swivel), and projected.
 */
export function placeHand(full: JointPose, arm: 'left_arm' | 'right_arm', h: HandPlacement, opts: { pole?: Vector3; wrist?: Euler } = {}): ReachResult {
  const { pos, rot } = fkFull(full, { x: 0, y: 0, z: 0, yaw: 0 });
  const s = arm === 'left_arm' ? 'l' : 'r';
  const lr = pos.l_shoulder.clone().sub(pos.r_shoulder);
  const F = new Vector3(-lr.z, 0, lr.x).normalize();
  const L = new Vector3(F.z, 0, -F.x); // toward character left
  const own = arm === 'left_arm' ? L : L.clone().negate();
  const base = pos.hips.clone().add(new Vector3(0, h.height, 0));
  // the torso centreline at that height: hips -> chest line
  const axis = pos.chest.clone().sub(pos.hips);
  const u = axis.y ? h.height / axis.y : 0;
  const centre = pos.hips.clone().add(axis.multiplyScalar(u));
  const world = new Vector3(centre.x, base.y, centre.z).add(F.clone().multiplyScalar(h.fwd)).add(own.multiplyScalar(h.side));
  const local = world.sub(pos[`${s}_shoulder` as JointName]).applyQuaternion(rot.chest.clone().invert());
  return reachArm(arm, local, { body: full, ...(opts.pole ? { pole: opts.pole } : {}), ...(opts.wrist ? { wrist: opts.wrist } : {}) });
}

/** Measure a pose's hand placement (inverse of placeHand). */
export function handPlacementOf(full: JointPose, arm: 'left_arm' | 'right_arm'): HandPlacement {
  const { pos } = fkFull(full, { x: 0, y: 0, z: 0, yaw: 0 });
  const s = arm === 'left_arm' ? 'l' : 'r';
  const lr = pos.l_shoulder.clone().sub(pos.r_shoulder);
  const F = new Vector3(-lr.z, 0, lr.x).normalize();
  const L = new Vector3(F.z, 0, -F.x);
  const own = arm === 'left_arm' ? L : L.clone().negate();
  const w = pos[`${s}_wrist` as JointName];
  const height = w.y - pos.hips.y;
  const axis = pos.chest.clone().sub(pos.hips);
  const centre = pos.hips.clone().add(axis.multiplyScalar(axis.y ? height / axis.y : 0));
  const rel = w.clone().sub(new Vector3(centre.x, w.y, centre.z));
  return { fwd: rel.dot(F), height, side: rel.dot(own) };
}
