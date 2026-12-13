// Leg and arm construction from bone directions / foot targets (docs/anatomy.md): two-bone IK that keeps the knee and
// elbow pure hinges, the knee over the toes, and the foot flat. Used to author the Gangnam straddle and to bounce a
// stance by lowering the pelvis with the feet planted (instead of adding the same Euler angles to every leg, which
// tips a turned-out foot). Pure, browser-safe.
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from '../types.js';
import { OFFSETS, eulerToQuat, quatToEuler, type JointPose } from '../skeleton.js';

const THIGH = Math.abs(OFFSETS.l_knee[1]);
const SHIN = Math.abs(OFFSETS.l_ankle[1]);
const D2R = Math.PI / 180;

/**
 * Hip + knee + ankle of one leg from directions in the PELVIS frame (left convention handled by the caller via
 * `side`): thigh = hip -> knee, shin = knee -> ankle, footYaw = turn-out of the flat foot (deg, + = toes out).
 * `pelvis` = the hips joint's rotation (world), so the foot is flat in the world.
 */
export function legFromDirs(side: 'l' | 'r', thigh: Vector3, shin: Vector3, footYaw: number, pelvis: Quaternion = new Quaternion(), footPitch = 0): Partial<Record<JointName, Euler>> {
  const t = thigh.clone().normalize(), s = shin.clone().normalize();
  const flex = Math.acos(Math.max(-1, Math.min(1, t.dot(s)))) / D2R;
  // the shin bends toward the thigh frame's -Z (backward); the knee "points" along +Z
  let back = s.clone().sub(t.clone().multiplyScalar(s.dot(t)));
  if (back.length() < 1e-4) back = new Vector3(0, 0, -1).sub(t.clone().multiplyScalar(-t.z));
  back.normalize();
  const yAxis = t.clone().negate();
  const zAxis = back.clone().negate();
  const xAxis = new Vector3().crossVectors(yAxis, zAxis).normalize();
  const hipQ = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(xAxis, yAxis, zAxis));
  const kneeQ = eulerToQuat([flex, 0, 0]);
  const sgn = side === 'l' ? 1 : -1;
  // flat foot turned out by footYaw; footPitch > 0 = toes down (heel raised)
  const footW = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), sgn * footYaw * D2R).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), footPitch * D2R));
  // ankle local = (pelvis * hip * knee)^-1 * foot
  const shinW = pelvis.clone().multiply(hipQ).multiply(kneeQ);
  const ankleQ = shinW.clone().invert().multiply(footW);
  return { [`${side}_hip`]: quatToEuler(hipQ), [`${side}_knee`]: quatToEuler(kneeQ), [`${side}_ankle`]: quatToEuler(ankleQ) } as Partial<Record<JointName, Euler>>;
}

/**
 * Two-bone IK in the pelvis frame: hip at `hip`, ankle at `ankle`, the knee bending toward `kneeDir` (where the knee
 * points). Returns thigh and shin directions (the ankle target is clamped to reach).
 */
export function legIK(hip: Vector3, ankle: Vector3, kneeDir: Vector3): { thigh: Vector3; shin: Vector3 } {
  const w = ankle.clone().sub(hip);
  const d = Math.min(THIGH + SHIN - 1e-3, Math.max(Math.abs(THIGH - SHIN) + 1e-3, w.length()));
  const wn = w.clone().normalize();
  const cosA = (THIGH * THIGH + d * d - SHIN * SHIN) / (2 * THIGH * d);
  const a = Math.acos(Math.max(-1, Math.min(1, cosA)));
  let n = kneeDir.clone().sub(wn.clone().multiplyScalar(kneeDir.dot(wn)));
  if (n.length() < 1e-4) n = new Vector3(0, 0, 1).sub(wn.clone().multiplyScalar(wn.z));
  n.normalize();
  const knee = hip.clone().add(wn.clone().multiplyScalar(Math.cos(a) * THIGH)).add(n.multiplyScalar(Math.sin(a) * THIGH));
  const ankleP = hip.clone().add(wn.clone().multiplyScalar(d));
  return { thigh: knee.clone().sub(hip).normalize(), shin: ankleP.sub(knee).normalize() };
}

const HIP_OFF: Record<'l' | 'r', Vector3> = { l: new Vector3(...OFFSETS.l_hip), r: new Vector3(...OFFSETS.r_hip) };

/** Leg state in the pelvis frame: hip / knee / ankle positions, knee pointing direction, foot world yaw. */
export function legState(p: JointPose, side: 'l' | 'r'): { hip: Vector3; knee: Vector3; ankle: Vector3; kneeDir: Vector3; footYaw: number; footPitch: number; pelvis: Quaternion } {
  const pelvis = eulerToQuat(p.hips);
  const hipQ = eulerToQuat(p[`${side}_hip`]);
  const kneeQ = eulerToQuat(p[`${side}_knee`]);
  const ankleQ = eulerToQuat(p[`${side}_ankle`]);
  const hip = HIP_OFF[side].clone();
  const knee = hip.clone().add(new Vector3(0, -THIGH, 0).applyQuaternion(hipQ));
  const ankle = knee.clone().add(new Vector3(0, -SHIN, 0).applyQuaternion(hipQ.clone().multiply(kneeQ)));
  const kneeDir = new Vector3(0, 0, 1).applyQuaternion(hipQ);
  const footW = pelvis.clone().multiply(hipQ).multiply(kneeQ).multiply(ankleQ);
  const f = new Vector3(0, 0, 1).applyQuaternion(footW);
  const footYaw = (Math.atan2(f.x, f.z) / D2R) * (side === 'l' ? 1 : -1);
  const footPitch = Math.atan2(-f.y, Math.hypot(f.x, f.z)) / D2R;
  return { hip, knee, ankle, kneeDir, footYaw, footPitch, pelvis };
}

/**
 * Lower the pelvis by `drop` meters with both feet planted where they are (knees keep pointing where they point, feet
 * stay flat at their turn-out): the bounce of a dance stance. `lift` raises one foot (meters) for a gallop step.
 */
export function lowerPelvis(p: JointPose, drop: number, lift: Partial<Record<'l' | 'r', number>> = {}): JointPose {
  const out = { ...p };
  for (const side of ['l', 'r'] as const) {
    const st = legState(p, side);
    // the ankle target in the pelvis frame: world-down drop expressed in the pelvis frame
    const down = new Vector3(0, drop + (lift[side] ?? 0), 0).applyQuaternion(st.pelvis.clone().invert());
    const target = st.ankle.clone().add(down);
    const { thigh, shin } = legIK(st.hip, target, st.kneeDir);
    Object.assign(out, legFromDirs(side, thigh, shin, st.footYaw, st.pelvis, st.footPitch));
  }
  return out;
}

/** Knee bend of a pose (max of both legs). */
export const kneeBend = (p: JointPose) => Math.max(p.l_knee[0], p.r_knee[0]);

/**
 * Bounce by `deg` degrees of extra knee bend (the cycles' bounce unit), feet planted: the pelvis drop that bends the
 * more-bent knee by `deg` (bisection).
 */
export function bounceLegs(p: JointPose, deg: number): JointPose {
  if (!deg) return p;
  const k0 = kneeBend(p);
  let lo = 0, hi = 0.3;
  for (let i = 0; i < 18; i++) {
    const m = (lo + hi) / 2;
    if (kneeBend(lowerPelvis(p, m)) - k0 < deg) lo = m; else hi = m;
  }
  return lowerPelvis(p, (lo + hi) / 2);
}

/**
 * Blend the legs of two poses in leg space: ankle positions, knee directions and foot yaw / pitch interpolate and each
 * leg is re-solved (two-bone IK), so a foot planted flat in both poses stays planted and flat in between (a per-joint
 * slerp of a turned-out stance tips the feet). Returns `a`'s joints with the legs (hips + both legs) replaced.
 */
export function blendLegs(a: JointPose, b: JointPose, u: number): JointPose {
  const out = { ...a };
  const pa = eulerToQuat(a.hips), pb = eulerToQuat(b.hips);
  const pelvis = pa.clone().slerp(pb, u);
  out.hips = quatToEuler(pelvis);
  for (const side of ['l', 'r'] as const) {
    const sa = legState(a, side), sb = legState(b, side);
    // positions in the pelvis frame of each pose -> blend in the world-aligned body frame, back to the blended pelvis
    const wa = sa.ankle.clone().applyQuaternion(sa.pelvis), wb = sb.ankle.clone().applyQuaternion(sb.pelvis);
    const ankle = wa.lerp(wb, u).applyQuaternion(pelvis.clone().invert());
    const kd = sa.kneeDir.clone().applyQuaternion(sa.pelvis).lerp(sb.kneeDir.clone().applyQuaternion(sb.pelvis), u).applyQuaternion(pelvis.clone().invert()).normalize();
    const { thigh, shin } = legIK(HIP_OFF[side].clone(), ankle, kd);
    Object.assign(out, legFromDirs(side, thigh, shin, sa.footYaw + (sb.footYaw - sa.footYaw) * u, pelvis, sa.footPitch + (sb.footPitch - sa.footPitch) * u));
  }
  return out;
}
