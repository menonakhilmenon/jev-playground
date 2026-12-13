// Swing-twist decomposition of the skeleton's ball joints (docs/anatomy.md).
//
// A ball joint's local rotation q (relative to its parent) is split into
//   swing: where the bone points (a unit direction d in the parent frame), as elevation + plane of elevation, and
//   twist: the axial rotation of the bone about itself (humeral / femoral rotation), measured against a reference
//          orientation that varies smoothly with d.
//
// Twist reference ("swing from the centre"): the textbook swing-twist split measures twist after the minimal swing from
// the REST direction. That reference is singular at the rest direction's antipode, which for the shoulder is the arm
// straight up (Codman's paradox: raising the arm by flexion or by abduction ends with forearms 180 deg apart). Here the
// minimal swing starts from a per-joint CENTRE direction c whose antipode lies deep inside the infeasible region (up,
// behind and across the body), so the twist is continuous everywhere a human limb can point:
//   Q_ref(d) = R(c -> d) * R(a -> c),   q = Q_ref(d) * Rot(a, tau)
// with a = the bone's rest axis. At rest (d = a) Q_ref = identity, so tau is the plain axial rotation there.
//
// Right-side joints are mirrored to the left (quaternion (x, -y, -z, w), i.e. Euler [x, -y, -z]) so one set of limits
// serves both sides. Pure, browser-safe (three math only).
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from '../types.js';
import { eulerToQuat, quatToEuler } from '../skeleton.js';

export const R2D = 180 / Math.PI;
export const D2R = Math.PI / 180;

export type BallJoint = 'shoulder' | 'hip';

/** Bone rest axis (parent frame) of the ball joints: both point down in the bind pose. */
export const BONE_AXIS: Record<BallJoint, Vector3> = { shoulder: new Vector3(0, -1, 0), hip: new Vector3(0, -1, 0) };
/**
 * Twist-reference centre (left side; +X = the limb's own side, +Z forward): roughly the middle of each joint's range.
 * Shoulder: in the scapular plane, ~40 deg forward of the frontal plane, ~60 deg elevated; its antipode (up, behind,
 * across) is unreachable. Hip: slightly flexed and abducted; its antipode (up, behind) is unreachable.
 */
export const TWIST_CENTRE: Record<BallJoint, Vector3> = {
  shoulder: new Vector3(0.55, -0.5, 0.67).normalize(),
  hip: new Vector3(0.2, -0.9, 0.38).normalize(),
};

const _qc: Record<BallJoint, Quaternion> = {
  shoulder: new Quaternion().setFromUnitVectors(BONE_AXIS.shoulder, TWIST_CENTRE.shoulder),
  hip: new Quaternion().setFromUnitVectors(BONE_AXIS.hip, TWIST_CENTRE.hip),
};

/** Ball-joint kind and side of a joint name, or undefined. */
export function ballOf(j: JointName): { kind: BallJoint; side: 'l' | 'r' } | undefined {
  const m = /^(l|r)_(shoulder|hip)$/.exec(j);
  return m ? { kind: m[2] as BallJoint, side: m[1] as 'l' | 'r' } : undefined;
}

/** Mirror a rotation across the sagittal plane (left <-> right). */
export const mirrorQuat = (q: Quaternion, out = new Quaternion()) => out.set(q.x, -q.y, -q.z, q.w);

export interface SwingTwist {
  /** Bone direction in the parent frame (left-side convention: +X = the limb's own side). */
  d: Vector3;
  /** Elevation: angle of the bone from straight down (deg, 0..180). */
  elev: number;
  /** Plane of elevation (deg, -180..180): 0 = forward, +90 = out to the limb's own side, +-180 = back, -90 = across. */
  plane: number;
  /** Axial twist about the bone (deg, -180..180), measured from the centre-swing reference; + = internal rotation. */
  twist: number;
}

const _r = new Quaternion();
const _t = new Quaternion();

/** Reference orientation for a bone direction d (left convention). */
export function refOrientation(kind: BallJoint, d: Vector3, out = new Quaternion()): Quaternion {
  _r.setFromUnitVectors(TWIST_CENTRE[kind], d);
  return out.copy(_r).multiply(_qc[kind]);
}

/** Decompose a left-convention local rotation. */
export function decomposeQuat(kind: BallJoint, q: Quaternion): SwingTwist {
  const a = BONE_AXIS[kind];
  const d = a.clone().applyQuaternion(q).normalize();
  const elev = Math.acos(Math.max(-1, Math.min(1, d.dot(a)))) * R2D;
  const plane = Math.atan2(d.x, d.z) * R2D;
  refOrientation(kind, d, _t).invert().multiply(q); // pure rotation about a
  const s = _t.x * a.x + _t.y * a.y + _t.z * a.z;
  let twist = 2 * Math.atan2(s, _t.w) * R2D;
  if (twist > 180) twist -= 360;
  if (twist <= -180) twist += 360;
  // + = internal rotation: a positive rotation about a = (0,-1,0) carries the bend side (+Z) toward -X (medial)
  return { d, elev, plane, twist };
}

/** Compose a left-convention local rotation from a bone direction and a twist. */
export function composeQuat(kind: BallJoint, d: Vector3, twistDeg: number, out = new Quaternion()): Quaternion {
  refOrientation(kind, d.clone().normalize(), out);
  return out.multiply(new Quaternion().setFromAxisAngle(BONE_AXIS[kind], twistDeg * D2R));
}

/** Decompose a joint's Euler (right side mirrored to the left convention). */
export function decomposeJoint(j: JointName, e: Euler): SwingTwist | undefined {
  const b = ballOf(j);
  if (!b) return undefined;
  const q = eulerToQuat(e);
  return decomposeQuat(b.kind, b.side === 'r' ? mirrorQuat(q, q) : q);
}

/** Inverse of decomposeJoint: Euler of a joint from a (left-convention) direction + twist. */
export function composeJoint(j: JointName, d: Vector3, twistDeg: number): Euler {
  const b = ballOf(j)!;
  const q = composeQuat(b.kind, d, twistDeg);
  return quatToEuler(b.side === 'r' ? mirrorQuat(q, q) : q);
}

/** Unit direction from elevation (from straight down) and plane of elevation (deg), left convention. */
export function dirFrom(elev: number, plane: number): Vector3 {
  const e = elev * D2R, p = plane * D2R;
  return new Vector3(Math.sin(e) * Math.sin(p), -Math.cos(e), Math.sin(e) * Math.cos(p));
}
