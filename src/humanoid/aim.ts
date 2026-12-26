// Aimed arm poses (docs/point.md): a point is aimed at something in the world, so the pointing arm keeps its
// authored elevation when the torso leans. Library arm poses are authored in the chest frame, so a lean_forward
// (spine + chest ~24 deg) or a bow tipped a shoulder-height point down toward the floor, and from the front-3/4 camera
// the foreshortened arm read as a hand across the chest.
//   point_forward: the torso's turn (yaw) is kept. "Point at something" names no direction, so a twist toward the
//                  target is what aims it.
//   point_side / point_back: the direction is anchored to the body (root frame): side ~82 deg, back ~150 deg from
//                  forward, whatever the torso does. In the chest frame a twist toward the target stacked on top
//                  (arm_out_side + twist_right: ~125 deg, reaching back), and an untwisted torso left the arm short.
import { Quaternion } from 'three';
import type { BeatDecision, BodyPart, SequenceDecision } from './types.js';
import { eulerToQuat, quatToEuler, type JointPose } from './skeleton.js';
import { jointViolations, projectFeasible } from './anatomy/feasible.js';
import { composeJoint, decomposeJoint } from './anatomy/swing.js';

/**
 * The re-aimed shoulder keeps a legal axial twist (docs/gen-bench.md "Played speed"): re-expressing a body-anchored
 * point (point_back) under a side bend turned the upper arm about its own axis too, 17 deg past the external rotation
 * (lava: side_bend_right + point_back), a twist the decided pose never asked for. Where the re-aimed shoulder is past
 * its range by more than the authored one, it keeps the new direction with the authored twist, projected into range.
 * HUMANOID_AIM_TWIST=0 (read at call time) restores the re-expressed rotation as it comes.
 */
export const aimTwistOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_AIM_TWIST !== '0';
const shoulderExcess = (j: 'l_shoulder' | 'r_shoulder', e: [number, number, number]): number => jointViolations({ [j]: e }, 0.5).reduce((m, v) => Math.max(m, v.excess), 0);

/** Library arm poses that aim at a target (the arm keeps its world elevation; only the torso's yaw carries it). */
export const AIMED_ARM_POSES: ReadonlySet<string> = new Set(['point_forward', 'point_side', 'point_back']);
/** Aimed poses whose direction is fixed in the root frame (the torso's yaw does not carry them either). */
const BODY_ANCHORED = new Set(['point_side', 'point_back']);

/** The yaw (about +Y) part of a rotation (swing-twist decomposition). */
function yawPart(q: Quaternion): Quaternion {
  const t = new Quaternion(0, q.y, 0, q.w);
  return t.lengthSq() < 1e-12 ? new Quaternion() : t.normalize();
}

/**
 * For each arm playing an aimed pose, re-express its shoulder rotation so the arm's direction relative to the root is
 * the authored direction turned by the torso's yaw only (point_forward; the hips / spine / chest pitch and roll are
 * cancelled) or the authored direction itself (point_side / point_back). Returns `joints` itself when no arm is aimed.
 */
export function levelAimedArms(joints: JointPose, poses: Partial<Record<BodyPart, string>>): JointPose {
  const sides = (['l', 'r'] as const).filter((s) => AIMED_ARM_POSES.has(poses[s === 'l' ? 'left_arm' : 'right_arm'] ?? ''));
  if (!sides.length) return joints;
  // chest world rotation (root yaw 0): hips -> spine -> chest
  const chest = eulerToQuat(joints.hips).multiply(eulerToQuat(joints.spine)).multiply(eulerToQuat(joints.chest));
  // chest^-1 * yaw(chest): maps the yaw-only torso frame into the chest frame; chest^-1 alone: the root frame
  const inv = chest.clone().invert();
  const fix = inv.clone().multiply(yawPart(chest));
  const out = { ...joints };
  for (const s of sides) {
    const j = `${s}_shoulder` as const;
    const anchored = BODY_ANCHORED.has(poses[s === 'l' ? 'left_arm' : 'right_arm'] ?? '');
    out[j] = quatToEuler((anchored ? inv : fix).clone().multiply(eulerToQuat(joints[j])));
    if (aimTwistOn() && shoulderExcess(j, out[j]) > shoulderExcess(j, joints[j]) + 2) {
      const a = decomposeJoint(j, out[j]), o = decomposeJoint(j, joints[j]);
      if (a && o) out[j] = projectFeasible({ [j]: composeJoint(j, a.d, o.twist) }, 0.25)[j]!;
    }
  }
  return out;
}

/** Side and back points: the arm on the side the body turns to does the pointing. */
const SIDE_AIMED = new Set(['point_side', 'point_back']);
const TURN: Record<string, number> = { twist_left: 1, twist_right: -1, look_left: 1, look_right: -1 };

/**
 * Pointing coherence for a beat (docs/point.md); returns the beat itself when it is coherent.
 * - A single arm_out_side with a twisted torso becomes point_side (below), on the side the body turns to.
 * - A side / back point whose head and torso turn the other way ("look over the left shoulder" with the right arm on
 *   point_back: the arm then points off to the right while the eyes look left): the turn names the target's side, so
 *   the point moves to the other (free) arm, and the beat's hand with it.
 */
export function coherentAim(beat: BeatDecision): BeatDecision {
  let p = beat.poses;
  // one arm straight out to the side with the torso twisted is a side point / guide gesture ("point to the left", "this
  // way"): arm_out_side is authored at the shoulder line in the chest frame, so a twist toward it carried it ~35 deg
  // behind the shoulders ("reaching back"), and a twist away from it aimed it forward-opposite while the eyes looked
  // the other way. point_side is authored for the twist; the swap below puts it on the side the body turns to. Two
  // arms out (T-pose, dances) or an untwisted torso keep arm_out_side.
  if (p.spine === 'twist_left' || p.spine === 'twist_right') {
    for (const [a, o] of [['left_arm', 'right_arm'], ['right_arm', 'left_arm']] as const) {
      if (p[a] === 'arm_out_side' && p[o] === 'rest') {
        p = { ...p, [a]: 'point_side' };
        beat = { ...beat, poses: p };
      }
    }
  }
  const turn = Math.sign((TURN[p.spine] ?? 0) + (TURN[p.head] ?? 0));
  if (!turn) return beat;
  const arm = turn > 0 ? 'right_arm' : 'left_arm';       // the arm on the far side from the turn
  const other = turn > 0 ? 'left_arm' : 'right_arm';
  if (!SIDE_AIMED.has(p[arm]) || p[other] !== 'rest') return beat;
  const swap = <T>(r: Partial<Record<BodyPart, T>> | undefined) => (r && (arm in r || other in r) ? { ...r, [arm]: r[other], [other]: r[arm] } : r);
  const out: BeatDecision = { ...beat, poses: { ...p, [arm]: p[other], [other]: p[arm] } };
  if (beat.active) out.active = swap(beat.active);
  if (beat.intensity) out.intensity = swap(beat.intensity);
  if (beat.hand === 'left' || beat.hand === 'right') out.hand = turn > 0 ? 'left' : 'right';
  return out;
}

/** coherentAim over a decision's beats; the decision itself when no beat changes. */
export function coherentAimDecision(d: SequenceDecision): SequenceDecision {
  let changed = false;
  const beats = d.beats.map((b) => { const c = coherentAim(b); if (c !== b) changed = true; return c; });
  return changed ? { ...d, beats } : d;
}
