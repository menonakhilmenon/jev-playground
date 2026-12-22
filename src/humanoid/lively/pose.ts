// Liveliness pass, compile-time pose helpers (System 0): emotion-intensity cap on the stock slump / look_down poses,
// and the parametric wave's centre pose. Browser-safe, pure.
import { Quaternion } from 'three';
import type { BodyPart, EmotionIntensity, Euler, GazeTarget, JointName, LivelyProfile } from '../types.js';
import { DEFAULT_POSE } from '../poses.js';
import { clampEuler, eulerToQuat, quatToEuler, type JointPose } from '../skeleton.js';
import { INTENSITY_FACTOR, POSE_VARIATION, livelyRng } from './spec.js';
import { wavePoses, type WavePoses } from './wave.js';

const qa = new Quaternion(), qb = new Quaternion();
function slerpJ(j: JointName, a: Euler, b: Euler, t: number): Euler {
  eulerToQuat(a, qa);
  eulerToQuat(b, qb);
  if (qa.dot(qb) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w);
  return clampEuler(j, quatToEuler(qa.slerp(qb, t)));
}

/**
 * Cap the stock emotional posture: slump (spine) and look_down (head) play intensity x their distance from rest
 * (subtle / clear / strong: slump ~10 / 16 / 22 deg, head ~12 / 20 / 29 deg). A beat whose gaze is deliberately "down"
 * keeps its head pose (the gaze layer aims it). Returns `target` itself when nothing changes.
 */
export function capEmotion(target: JointPose, rest: JointPose, poses: Record<BodyPart, string>, intensity: EmotionIntensity, gaze?: GazeTarget): JointPose {
  const f = INTENSITY_FACTOR[intensity];
  let out: JointPose | undefined;
  if (poses.spine === 'slump') {
    out ??= { ...target };
    for (const j of ['spine', 'chest'] as const) out[j] = slerpJ(j, rest[j], target[j], f.spine);
  }
  if (poses.head === 'look_down' && gaze !== 'down') {
    out ??= { ...target };
    for (const j of ['neck', 'head'] as const) out[j] = slerpJ(j, rest[j], target[j], f.head);
  }
  return out ?? target;
}

/** Wave poses per arm for this clip (seeded size jitter; the second arm of a two-handed wave differs a little). */
export function clipWavePoses(p: LivelyProfile): Record<'l' | 'r', WavePoses> | undefined {
  if (!p.wave) return undefined;
  const rnd = livelyRng(p.seed, 7);
  const jl = 2 * rnd() - 1, jr = 2 * rnd() - 1;
  return {
    l: wavePoses('l', p.wave.height, p.wave.elbow, p.wave.driver, jl * 0.6),
    r: wavePoses('r', p.wave.height, p.wave.elbow, p.wave.driver, jr * 0.6),
  };
}

/**
 * Per-run variation of a beat's target pose (seeded): the parts the beat moves (not at their default pose, not a
 * parametric wave arm) are offset by up to POSE_VARIATION. Legs are left to the stance layer.
 */
/** Arm poses that touch the body (judge/checks.ts TOUCH_POSES): varied only a little, so the contact holds. */
const CONTACT_ARM = new Set(['cover_face', 'cross_chest', 'hand_on_hip', 'clap', 'hand_to_ear', 'salute', 'hand_to_mouth', 'hand_on_chin', 'hand_to_forehead', 'scratch_head']);

export function varyPose(target: JointPose, poses: Record<BodyPart, string>, rnd: () => number, skipArms: ('l' | 'r')[] = []): JointPose {
  let k = 1;
  const u = (a: number) => k * a * (2 * rnd() - 1);
  const out = { ...target };
  const V = POSE_VARIATION;
  // a two-handed gesture (same pose on both arms) varies mostly as one: shared draws, mirrored, +-30% per arm
  const both = poses.left_arm === poses.right_arm;
  const shared = [V.shoulder[0], V.shoulder[1], V.shoulder[2], V.elbow, V.wrist[0], V.wrist[1], V.wrist[2]].map((a) => u(a));
  for (const s of ['l', 'r'] as const) {
    k = CONTACT_ARM.has(poses[s === 'l' ? 'left_arm' : 'right_arm']) ? 0.25 : 1;
    const own = [u(V.shoulder[0]), u(V.shoulder[1]), u(V.shoulder[2]), u(V.elbow), u(V.wrist[0]), u(V.wrist[1]), u(V.wrist[2])];
    const draws = both ? shared.map((x, i) => k * x + 0.3 * own[i]) : own;
    const part = s === 'l' ? 'left_arm' : 'right_arm';
    if (poses[part] === DEFAULT_POSE[part] || skipArms.includes(s)) continue;
    const sg = s === 'l' ? 1 : -1;
    const sh = out[`${s}_shoulder`], el = out[`${s}_elbow`], wr = out[`${s}_wrist`];
    out[`${s}_shoulder`] = clampEuler(`${s}_shoulder`, [sh[0] + draws[0], sh[1] + sg * draws[1], sh[2] + sg * draws[2]]);
    out[`${s}_elbow`] = clampEuler(`${s}_elbow`, [el[0] + draws[3], el[1], el[2]]);
    out[`${s}_wrist`] = clampEuler(`${s}_wrist`, [wr[0] + draws[4], wr[1] + sg * draws[5], wr[2] + sg * draws[6]]);
  }
  k = 1;
  const sp = [u(V.spine), u(V.spine), u(V.spine)];
  if (poses.spine !== DEFAULT_POSE.spine) for (const j of ['spine', 'chest'] as const) out[j] = clampEuler(j, [out[j][0] + sp[0] / 2, out[j][1] + sp[1] / 2, out[j][2] + sp[2] / 2]);
  const hd = [u(V.neck[0]), u(V.neck[1]), u(V.neck[2])];
  if (poses.head !== DEFAULT_POSE.head) out.head = clampEuler('head', [out.head[0] + hd[0], out.head[1] + hd[1], out.head[2] + hd[2]]);
  return out;
}
