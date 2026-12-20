// 3D body landmarks (MediaPipe Pose Landmarker world landmarks, or our own skeleton) -> joint rotations on our
// 17-joint skeleton, by REUSING the mocap retargeter (src/humanoid/mocap/retarget.ts): the landmark sets are written
// into a synthetic, flat BVH (every point is a child of the root with its world position in its position channels;
// only the head carries a rotation, from the ears and nose), frame 0 being OUR rest pose expressed with the same
// landmark definitions (the retargeter's standing reference frame: head, wrists and feet are calibrated there).
// Pure (three.js math only); browser/Node-safe.
import { Matrix4, Quaternion, Vector3, Euler as ThreeEuler } from 'three';
import { JOINTS, type Euler, type JointName, type RootTransform } from '../types.js';
import { FOOT_TOE, HEAD_TOP, fkFull, groundOffset, restJoints } from '../skeleton.js';
import type { Bvh, BvhChannel, BvhJoint } from '../mocap/bvh.js';
import { retargetBvh, type SkeletonMap } from '../mocap/retarget.js';

/** A landmark set in OUR world convention (meters, +Y up, the person's left = +X when facing +Z). */
export interface BodyLandmarks {
  nose: Vector3; lEar: Vector3; rEar: Vector3;
  lShoulder: Vector3; rShoulder: Vector3; lElbow: Vector3; rElbow: Vector3; lWrist: Vector3; rWrist: Vector3;
  lHand: Vector3; rHand: Vector3;
  lHip: Vector3; rHip: Vector3; lKnee: Vector3; rKnee: Vector3; lAnkle: Vector3; rAnkle: Vector3; lToe: Vector3; rToe: Vector3;
}

export interface MpLandmark { x: number; y: number; z: number; visibility?: number }

/** MediaPipe Pose (33 landmarks) indices; "left" = the person's left. */
export const MP = {
  nose: 0, lEar: 7, rEar: 8, lShoulder: 11, rShoulder: 12, lElbow: 13, rElbow: 14, lWrist: 15, rWrist: 16,
  lPinky: 17, rPinky: 18, lIndex: 19, rIndex: 20, lHip: 23, rHip: 24, lKnee: 25, rKnee: 26, lAnkle: 27, rAnkle: 28,
  lHeel: 29, rHeel: 30, lFootIndex: 31, rFootIndex: 32,
} as const;

/**
 * MediaPipe world landmarks (meters, origin at the hip center, +x image right, +y DOWN, +z AWAY from the camera)
 * -> our frame with the camera on +Z looking at the subject: (x, -y, -z) (a 180 degree turn about X, handedness kept).
 * hand = mean of index and pinky knuckles; toe = foot index.
 */
export function fromMediaPipe(world: MpLandmark[]): BodyLandmarks {
  if (world.length < 33) throw new Error(`expected 33 MediaPipe landmarks, got ${world.length}`);
  const v = (i: number) => new Vector3(world[i].x, -world[i].y, -world[i].z);
  const mid = (a: number, b: number) => v(a).add(v(b)).multiplyScalar(0.5);
  return {
    nose: v(MP.nose), lEar: v(MP.lEar), rEar: v(MP.rEar),
    lShoulder: v(MP.lShoulder), rShoulder: v(MP.rShoulder), lElbow: v(MP.lElbow), rElbow: v(MP.rElbow),
    lWrist: v(MP.lWrist), rWrist: v(MP.rWrist), lHand: mid(MP.lIndex, MP.lPinky), rHand: mid(MP.rIndex, MP.rPinky),
    lHip: v(MP.lHip), rHip: v(MP.rHip), lKnee: v(MP.lKnee), rKnee: v(MP.rKnee), lAnkle: v(MP.lAnkle), rAnkle: v(MP.rAnkle),
    lToe: v(MP.lFootIndex), rToe: v(MP.rFootIndex),
  };
}

/** Facing direction (unit, horizontal) of a landmark set: (hip + shoulder left axes) x up. */
export function facingOf(l: BodyLandmarks): Vector3 {
  const left = l.lHip.clone().sub(l.rHip).normalize().add(l.lShoulder.clone().sub(l.rShoulder).normalize());
  const f = new Vector3().crossVectors(left, new Vector3(0, 1, 0));
  f.y = 0;
  return f.lengthSq() > 1e-10 ? f.normalize() : new Vector3(0, 0, 1);
}

/**
 * Front/back ambiguity fix. A faceless mannequin gives MediaPipe no cue for which way it faces, and it often reads a
 * front view as a back view: its 3D answer is then the depth-mirrored body with left/right labels swapped (both
 * project to the same image). When we know the subject faces the camera (+Z here; all our key images are front or
 * three-quarter views), mirror depth (z -> -z) and swap the labels to get the camera-facing interpretation.
 */
export function faceCamera(l: BodyLandmarks): { landmarks: BodyLandmarks; flipped: boolean } {
  if (facingOf(l).z >= 0) return { landmarks: l, flipped: false };
  const m = {} as Record<string, Vector3>;
  for (const [k, v] of Object.entries(l)) m[k] = new Vector3((v as Vector3).x, (v as Vector3).y, -(v as Vector3).z);
  return { landmarks: swapSides(m as unknown as BodyLandmarks), flipped: true };
}

/** Swap the person's left and right (the most common landmark failure; useful for diagnostics). */
export function swapSides(l: BodyLandmarks): BodyLandmarks {
  const out = { ...l } as Record<string, Vector3>;
  const pairs: Array<[keyof BodyLandmarks, keyof BodyLandmarks]> = [
    ['lEar', 'rEar'], ['lShoulder', 'rShoulder'], ['lElbow', 'rElbow'], ['lWrist', 'rWrist'], ['lHand', 'rHand'],
    ['lHip', 'rHip'], ['lKnee', 'rKnee'], ['lAnkle', 'rAnkle'], ['lToe', 'rToe'],
  ];
  for (const [a, b] of pairs) [out[a], out[b]] = [l[b], l[a]];
  return out as unknown as BodyLandmarks;
}

/**
 * The same landmark definitions measured on OUR skeleton (used for the rest reference and for tests). `noseElevDeg`
 * (optional) places the nose that many degrees above the ear line instead of our default (5.2 deg below): the rest
 * reference then matches a detector whose neutral face reads the nose higher (MediaPipe on people, see
 * docs/video-guided.md "Retargeting"), so that reading retargets to a level head.
 */
export function ourLandmarks(joints: Record<JointName, Euler>, root: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 }, noseElevDeg?: number): BodyLandmarks {
  const { pos, rot } = fkFull(joints, root);
  const local = (j: JointName, v: [number, number, number]) => new Vector3(...v).applyQuaternion(rot[j]).add(pos[j]);
  const headC: [number, number, number] = [0, HEAD_TOP * 0.45, 0];
  const noseY = noseElevDeg === undefined ? HEAD_TOP * 0.4 : headC[1] + 0.11 * Math.tan((noseElevDeg * Math.PI) / 180);
  return {
    nose: local('head', [0, noseY, 0.11]),
    lEar: local('head', [0.075, headC[1], 0]),
    rEar: local('head', [-0.075, headC[1], 0]),
    lShoulder: pos.l_shoulder.clone(), rShoulder: pos.r_shoulder.clone(),
    lElbow: pos.l_elbow.clone(), rElbow: pos.r_elbow.clone(),
    lWrist: pos.l_wrist.clone(), rWrist: pos.r_wrist.clone(),
    lHand: local('l_wrist', [0, -0.09, 0]), rHand: local('r_wrist', [0, -0.09, 0]),
    lHip: pos.l_hip.clone(), rHip: pos.r_hip.clone(), lKnee: pos.l_knee.clone(), rKnee: pos.r_knee.clone(),
    lAnkle: pos.l_ankle.clone(), rAnkle: pos.r_ankle.clone(),
    lToe: local('l_ankle', FOOT_TOE), rToe: local('r_ankle', FOOT_TOE),
  };
}

/** Head frame from ears and nose: +X = right ear -> left ear, +Z = toward the nose, +Y = up. */
export function headFrame(l: BodyLandmarks): { center: Vector3; q: Quaternion } {
  const center = l.lEar.clone().add(l.rEar).multiplyScalar(0.5);
  const x = l.lEar.clone().sub(l.rEar).normalize();
  let z = l.nose.clone().sub(center);
  z.sub(x.clone().multiplyScalar(z.dot(x)));
  if (z.lengthSq() < 1e-10) z = new Vector3(0, 0, 1);
  z.normalize();
  const y = new Vector3().crossVectors(z, x);
  return { center, q: new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z)) };
}

/** Rescale a landmark set so its limb lengths match our skeleton (MediaPipe's metric scale varies per person). */
export function normalizeScale(l: BodyLandmarks): BodyLandmarks {
  const ours = 2 * (0.29 + 0.255 + 0.42 + 0.4);
  const len = (a: Vector3, b: Vector3) => a.distanceTo(b);
  const theirs =
    (len(l.lShoulder, l.lElbow) + len(l.lElbow, l.lWrist) + len(l.lHip, l.lKnee) + len(l.lKnee, l.lAnkle) +
      len(l.rShoulder, l.rElbow) + len(l.rElbow, l.rWrist) + len(l.rHip, l.rKnee) + len(l.rKnee, l.rAnkle));
  const k = theirs > 1e-6 ? ours / theirs : 1;
  const out = {} as Record<string, Vector3>;
  for (const [key, v] of Object.entries(l)) out[key] = (v as Vector3).clone().multiplyScalar(k);
  return out as unknown as BodyLandmarks;
}

// ---- synthetic BVH ----
const POINTS = ['Pelvis', 'Spine', 'Chest', 'Neck', 'Head', 'HeadTop', 'LShoulder', 'LElbow', 'LWrist', 'LHand', 'RShoulder', 'RElbow', 'RWrist', 'RHand', 'LHip', 'LKnee', 'LAnkle', 'LToe', 'RHip', 'RKnee', 'RAnkle', 'RToe'] as const;
type PointName = (typeof POINTS)[number];

export const LANDMARK_MAP: SkeletonMap = {
  name: 'landmarks',
  points: {
    pelvis: 'Pelvis', headTop: 'HeadTop',
    lShoulder: 'LShoulder', lElbow: 'LElbow', lWrist: 'LWrist', lHand: 'LHand',
    rShoulder: 'RShoulder', rElbow: 'RElbow', rWrist: 'RWrist', rHand: 'RHand',
    lHip: 'LHip', lKnee: 'LKnee', lAnkle: 'LAnkle', lToe: 'LToe',
    rHip: 'RHip', rKnee: 'RKnee', rAnkle: 'RAnkle', rToe: 'RToe',
  },
  // Only the pelvis and the shoulder midpoint are observed on the trunk: hips/spine/chest share that direction.
  torso: { hips: ['Pelvis', 'Spine'], spine: ['Spine', 'Chest'], chest: ['Chest', 'Neck'], neck: ['Neck', 'Head'], head: ['Head', 'HeadTop'] },
  headJoint: 'Head',
};

const CH: BvhChannel[] = ['Xposition', 'Yposition', 'Zposition', 'Zrotation', 'Xrotation', 'Yrotation'];

function pointsOf(l: BodyLandmarks): { pos: Record<PointName, Vector3>; headQ: Quaternion } {
  const pelvis = l.lHip.clone().add(l.rHip).multiplyScalar(0.5);
  const neck = l.lShoulder.clone().add(l.rShoulder).multiplyScalar(0.5);
  const { center, q } = headFrame(l);
  const headTop = new Vector3(0, 0.2, 0).applyQuaternion(q).add(center);
  const along = (t: number) => pelvis.clone().lerp(neck, t);
  return {
    pos: {
      Pelvis: pelvis, Spine: along(0.2), Chest: along(0.55), Neck: neck, Head: center, HeadTop: headTop,
      LShoulder: l.lShoulder, LElbow: l.lElbow, LWrist: l.lWrist, LHand: l.lHand,
      RShoulder: l.rShoulder, RElbow: l.rElbow, RWrist: l.rWrist, RHand: l.rHand,
      LHip: l.lHip, LKnee: l.lKnee, LAnkle: l.lAnkle, LToe: l.lToe,
      RHip: l.rHip, RKnee: l.rKnee, RAnkle: l.rAnkle, RToe: l.rToe,
    },
    headQ: q,
  };
}

/** Flat BVH: frame i = landmark set i, each set lifted so its lowest point is at y = 0. */
export function landmarksToBvh(frames: BodyLandmarks[]): Bvh {
  const joints: BvhJoint[] = [{ name: 'Root', parent: -1, offset: [0, 0, 0], channels: CH, channelStart: 0 }];
  POINTS.forEach((n, i) => joints.push({ name: n, parent: 0, offset: [0, 0, 0], channels: CH, channelStart: 6 * (i + 1) }));
  const e = new ThreeEuler();
  const rows = frames.map((l) => {
    const { pos, headQ } = pointsOf(l);
    const minY = Math.min(...Object.values(pos).map((p) => p.y));
    const row = new Float64Array(6 * joints.length);
    POINTS.forEach((n, i) => {
      const p = pos[n];
      const o = 6 * (i + 1);
      row[o] = p.x;
      row[o + 1] = p.y - minY;
      row[o + 2] = p.z;
      if (n === 'Head') {
        e.setFromQuaternion(headQ, 'ZXY'); // R = Rz * Rx * Ry, the channel order above
        row[o + 3] = (e.z * 180) / Math.PI;
        row[o + 4] = (e.x * 180) / Math.PI;
        row[o + 5] = (e.y * 180) / Math.PI;
      }
    });
    return row;
  });
  return { joints, frames: rows, frameTime: 1, channelCount: 6 * joints.length, positionMode: 'replace' };
}

export interface LandmarkPose { joints: Record<JointName, Euler>; root: RootTransform }

/**
 * Landmark sets -> poses on our skeleton (one per set) via retargetBvh. Frame 0 of the synthetic clip is our rest pose
 * (standing reference); the returned root has x = z = 0, the solved facing yaw, and y re-grounded.
 */
export function landmarksToPoses(sets: BodyLandmarks[], opts: { noseElevDeg?: number } = {}): LandmarkPose[] {
  if (!sets.length) return [];
  const rest = ourLandmarks(restJoints(), undefined, opts.noseElevDeg);
  const bvh = landmarksToBvh([rest, ...sets.map(normalizeScale)]);
  const { clip } = retargetBvh(bvh, { map: LANDMARK_MAP, fps: 1, refFrame: 0, normalize: true, id: 'landmarks' });
  return sets.map((_, i) => {
    const k = clip.keys[i + 1];
    const joints = {} as Record<JointName, Euler>;
    for (const j of JOINTS) joints[j] = [...k.joints[j]] as Euler;
    const root: RootTransform = { x: 0, y: 0, z: 0, yaw: k.root.yaw };
    root.y = Math.round(groundOffset(joints, root) * 1e4) / 1e4;
    return { joints, root };
  });
}
