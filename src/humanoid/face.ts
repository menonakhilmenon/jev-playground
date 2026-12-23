// Hand-to-face contact (docs/handface.md): where on the head each face-touch arm pose puts the hand, the mannequin's
// head and hand geometry (rig.ts), and the measurements (hand point to face point, hand inside the head).
//
// Geometry, from rig.ts: the head is an ellipsoid in the head joint's frame, centre HEAD_C, radii HEAD_R (+Y up, +Z
// forward, +X character's left); the mouth is drawn at [0, 0.055, 0.094]. The hand is a box under the wrist joint:
// palm centre ~6 cm down the wrist's -Y, fingertips ~11 cm, 3 cm thick along the wrist's X.
// Pure, browser-safe (three math only).
import { Quaternion, Vector3 } from 'three';
import type { JointName, RootTransform, Vec3 } from './types.js';
import { fkFull, type FkResult, type JointPose } from './skeleton.js';

export const HEAD_C: Vec3 = [0, 0.1, 0.005];
export const HEAD_R: Vec3 = [0.093, 0.112, 0.103];

/** Hand points in the wrist frame. */
export const PALM: Vec3 = [0, -0.06, 0.005];
export const FINGERTIP: Vec3 = [0, -0.11, 0.005];
export const HAND_BOX: Vec3[] = [];
for (const x of [-0.015, 0, 0.015]) for (const y of [-0.015, -0.06, -0.11]) for (const z of [-0.03, 0.005, 0.04]) HAND_BOX.push([x, y, z]);

export type FaceSpot = 'face' | 'mouth' | 'chin' | 'forehead' | 'ear' | 'brow' | 'crown';

/** Face points in the head frame for the LEFT hand (x > 0 = the hand's own side; the right hand mirrors x). */
export const FACE_POINTS: Record<FaceSpot, Vec3> = {
  face: [0, 0.11, 0.105],        // eyes / bridge of the nose
  mouth: [0, 0.055, 0.099],
  chin: [0, 0.005, 0.065],
  forehead: [0, 0.17, 0.085],
  ear: [0.093, 0.1, 0],
  brow: [0.04, 0.15, 0.085],     // outer brow above the eye (a salute's fingertips)
  crown: [0.06, 0.19, -0.01],    // top / side of the head (scratching)
};

/** A face-touch arm pose: which spot, which hand point lands on it, how far off the surface, and how the head meets it. */
export interface FaceTouch {
  spot: FaceSpot;
  /** Hand point that touches: the palm or the fingertips. */
  hand: 'palm' | 'tips';
  /** Hand point's distance off the surface along its normal (m): the palm's half thickness plus a little. */
  standoff: number;
  /** Head meets the hand (deg): neck+head pitch (+ = down, into the hand) and roll toward the hand's side. */
  headPitch: number;
  headRoll: number;
  /** Preferred elbow direction (chest frame, left arm): the IK's swivel reference. */
  pole: Vec3;
}

/** Arm poses (poses.ts) that put a hand on the face / head. */
export const FACE_TOUCH: Record<string, FaceTouch> = {
  cover_face: { spot: 'face', hand: 'palm', standoff: 0.022, headPitch: 10, headRoll: 0, pole: [0.4, -1, 0.6] },
  hand_to_mouth: { spot: 'mouth', hand: 'palm', standoff: 0.022, headPitch: 4, headRoll: 3, pole: [0.4, -1, 0.5] },
  hand_on_chin: { spot: 'chin', hand: 'palm', standoff: 0.035, headPitch: 6, headRoll: 6, pole: [0.15, -1, 0.35] },
  hand_to_forehead: { spot: 'forehead', hand: 'palm', standoff: 0.022, headPitch: 14, headRoll: 4, pole: [0.5, -0.6, 0.7] },
  hand_to_ear: { spot: 'ear', hand: 'palm', standoff: 0.03, headPitch: 0, headRoll: -6, pole: [1, -0.3, 0.2] },
  salute: { spot: 'brow', hand: 'tips', standoff: 0.012, headPitch: 0, headRoll: 0, pole: [1, -0.15, 0.35] },
  scratch_head: { spot: 'crown', hand: 'tips', standoff: 0.012, headPitch: 3, headRoll: 8, pole: [1, 0.1, 0.2] },
};

const v3 = (a: Vec3) => new Vector3(a[0], a[1], a[2]);

/** Outward surface normal of the head ellipsoid at head-frame point p. */
export function headNormal(p: Vec3): Vector3 {
  return new Vector3((p[0] - HEAD_C[0]) / HEAD_R[0] ** 2, (p[1] - HEAD_C[1]) / HEAD_R[1] ** 2, (p[2] - HEAD_C[2]) / HEAD_R[2] ** 2).normalize();
}

/** Face point of `t` for `side`'s hand in the head frame, moved `standoff` off the surface. */
export function facePoint(t: FaceTouch, side: 'l' | 'r', standoff = t.standoff): Vector3 {
  const p = FACE_POINTS[t.spot];
  const q: Vec3 = [side === 'l' ? p[0] : -p[0], p[1], p[2]];
  return v3(q).add(headNormal(q).multiplyScalar(standoff));
}

/** World position of a point given in a joint's frame. */
export function worldOf(f: FkResult, j: JointName, local: Vec3 | Vector3): Vector3 {
  const v = local instanceof Vector3 ? local.clone() : v3(local);
  return v.applyQuaternion(f.rot[j]).add(f.pos[j]);
}

/** Depth (m, > 0 = inside) of world point w in the head ellipsoid (radial approximation). */
export function headDepth(f: FkResult, w: Vector3): number {
  const l = w.clone().sub(f.pos.head).applyQuaternion(f.rot.head.clone().invert());
  const q = Math.hypot((l.x - HEAD_C[0]) / HEAD_R[0], (l.y - HEAD_C[1]) / HEAD_R[1], (l.z - HEAD_C[2]) / HEAD_R[2]);
  return (1 - q) * Math.min(...HEAD_R);
}

export interface TouchMeasure {
  /** Hand point (palm / tips) to the face point on the surface (m). */
  dist: number;
  /** Hand point to the target (the face point plus its standoff) (m). */
  err: number;
  /** Deepest point of the hand box / forearm inside the head (m; <= 0 = clear). */
  pen: number;
}

/** How well `side`'s hand makes the touch `t` in pose (joints, root). */
export function measureTouch(joints: Partial<JointPose>, root: RootTransform, side: 'l' | 'r', t: FaceTouch, f: FkResult = fkFull(joints, root)): TouchMeasure {
  const w = `${side}_wrist` as JointName, e = `${side}_elbow` as JointName;
  const hp = worldOf(f, w, t.hand === 'palm' ? PALM : FINGERTIP);
  const surf = worldOf(f, 'head', facePoint(t, side, 0));
  const tgt = worldOf(f, 'head', facePoint(t, side));
  let pen = -Infinity;
  for (const b of HAND_BOX) pen = Math.max(pen, headDepth(f, worldOf(f, w, b)));
  for (const u of [0, 0.25, 0.5, 0.75]) pen = Math.max(pen, headDepth(f, f.pos[e].clone().lerp(f.pos[w], u)));
  return { dist: hp.distanceTo(surf), err: hp.distanceTo(tgt), pen };
}

/** Nearest any face spot is to either hand's palm or fingertips (m), and which (for "did a hand reach the face"). */
export function nearestFaceTouch(joints: Partial<JointPose>, root: RootTransform): { d: number; side: 'l' | 'r'; spot: FaceSpot } {
  const f = fkFull(joints, root);
  let best = { d: Infinity, side: 'l' as 'l' | 'r', spot: 'face' as FaceSpot };
  for (const side of ['l', 'r'] as const) {
    const w = `${side}_wrist` as JointName;
    const hs = [worldOf(f, w, PALM), worldOf(f, w, FINGERTIP)];
    for (const spot of Object.keys(FACE_POINTS) as FaceSpot[]) {
      const p = FACE_POINTS[spot];
      const s = worldOf(f, 'head', [side === 'l' ? p[0] : -p[0], p[1], p[2]]);
      for (const h of hs) { const d = h.distanceTo(s); if (d < best.d) best = { d, side, spot }; }
    }
  }
  return best;
}

export { Quaternion };
