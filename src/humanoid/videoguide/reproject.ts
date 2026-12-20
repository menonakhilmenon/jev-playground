// GT-free check of a video retarget: project the mannequin's joints back into the source image and compare them with
// MediaPipe's 2D image landmarks (docs/video-guided.md "Retargeting"). This is what the eye judges when the source
// video and the mannequin play side by side.
//
// Camera: weak perspective (orthographic + scale), looking along -Z of MediaPipe's world frame, which our landmark
// bridge maps to the motion's frame (camera on +Z, image x = world x, image y down = -world y). Per frame, scale and
// image translation are fitted in closed form (visibility-weighted least squares); there is no rotation to fit, so a
// wrong facing yaw or torso lean shows up as error. Errors are reported in centimetres on the mannequin (image error
// divided by the fitted scale), so they do not depend on the video's resolution or the subject's size.
// Pure (three.js math only).
import { Vector3 } from 'three';
import type { Euler, JointName, RootTransform } from '../types.js';
import { HEAD_TOP, fkFull } from '../skeleton.js';
import { MP, type MpLandmark } from '../imagekeys/landmarks.js';

export interface ProjPoint { name: string; mp: number; joint: JointName; local?: [number, number, number] }

/** Mannequin points compared with MediaPipe image landmarks. The nose is a point on the head (see ourLandmarks). */
export const PROJ_POINTS: ProjPoint[] = [
  { name: 'nose', mp: MP.nose, joint: 'head', local: [0, HEAD_TOP * 0.4, 0.11] },
  { name: 'l_shoulder', mp: MP.lShoulder, joint: 'l_shoulder' }, { name: 'r_shoulder', mp: MP.rShoulder, joint: 'r_shoulder' },
  { name: 'l_elbow', mp: MP.lElbow, joint: 'l_elbow' }, { name: 'r_elbow', mp: MP.rElbow, joint: 'r_elbow' },
  { name: 'l_wrist', mp: MP.lWrist, joint: 'l_wrist' }, { name: 'r_wrist', mp: MP.rWrist, joint: 'r_wrist' },
  { name: 'l_hip', mp: MP.lHip, joint: 'l_hip' }, { name: 'r_hip', mp: MP.rHip, joint: 'r_hip' },
  { name: 'l_knee', mp: MP.lKnee, joint: 'l_knee' }, { name: 'r_knee', mp: MP.rKnee, joint: 'r_knee' },
  { name: 'l_ankle', mp: MP.lAnkle, joint: 'l_ankle' }, { name: 'r_ankle', mp: MP.rAnkle, joint: 'r_ankle' },
];

/** Joint groups for reporting (left and right pooled). */
export const PROJ_GROUPS: Record<string, string[]> = {
  head: ['nose'], shoulder: ['l_shoulder', 'r_shoulder'], elbow: ['l_elbow', 'r_elbow'], wrist: ['l_wrist', 'r_wrist'],
  hip: ['l_hip', 'r_hip'], knee: ['l_knee', 'r_knee'], ankle: ['l_ankle', 'r_ankle'],
};

/** World positions (root at the origin, its yaw kept) of PROJ_POINTS for a pose. */
export function posePoints(joints: Record<JointName, Euler>, yaw: number): Vector3[] {
  const { pos, rot } = fkFull(joints, { x: 0, y: 0, z: 0, yaw });
  return PROJ_POINTS.map((p) => (p.local ? new Vector3(...p.local).applyQuaternion(rot[p.joint]).add(pos[p.joint]) : pos[p.joint].clone()));
}

/** Image landmark -> 2D point in image-height units with y up ((x * aspect, -y)). */
export const imagePoint = (l: MpLandmark, aspect: number): [number, number] => [l.x * aspect, -l.y];

export interface OrthoFit { s: number; tx: number; ty: number; /** per point: projected 2D (same units as imagePoint) */ proj: Array<[number, number]>; /** per point: error in cm on the mannequin */ errCm: number[] }

/**
 * Fit image = s * (X, Y) + t to weighted 2D targets (closed form), and report each point's residual in cm
 * (residual / s * 100). Points with weight 0 are fitted with weight 0 but still get an error.
 */
export function fitOrtho(pts: Vector3[], target: Array<[number, number]>, w: number[], refScale?: number): OrthoFit {
  let W = 0, px = 0, py = 0, qx = 0, qy = 0;
  pts.forEach((p, i) => { W += w[i]; px += w[i] * p.x; py += w[i] * p.y; qx += w[i] * target[i][0]; qy += w[i] * target[i][1]; });
  if (W <= 1e-9) return { s: NaN, tx: NaN, ty: NaN, proj: pts.map(() => [NaN, NaN]), errCm: pts.map(() => NaN) };
  px /= W; py /= W; qx /= W; qy /= W;
  let num = 0, den = 0;
  pts.forEach((p, i) => {
    const ax = p.x - px, ay = p.y - py;
    num += w[i] * (ax * (target[i][0] - qx) + ay * (target[i][1] - qy));
    den += w[i] * (ax * ax + ay * ay);
  });
  // fewer than 6 usable points, or a fit that has to shrink the figure to nothing (pose and image disagree on its
  // layout entirely): no fit
  const used = w.filter((x) => x > 0).length;
  if (used < 6 || den < 1e-12 || num <= 0) return { s: NaN, tx: NaN, ty: NaN, proj: pts.map(() => [NaN, NaN]), errCm: pts.map(() => NaN) };
  const s = num / den;
  const tx = qx - s * px, ty = qy - s * py;
  const proj = pts.map((p) => [s * p.x + tx, s * p.y + ty] as [number, number]);
  const errCm = proj.map((q, i) => (Math.hypot(q[0] - target[i][0], q[1] - target[i][1]) / (refScale ?? s)) * 100);
  return { s, tx, ty, proj, errCm };
}

export interface ReprojFrame { errCm: number[]; vis: number[]; fit: OrthoFit }

/** Reprojection error of one pose against one frame's image landmarks (visibility-weighted fit, vis < minVis ignored). */
export function reprojectFrame(joints: Record<JointName, Euler>, root: Pick<RootTransform, 'yaw'>, image: MpLandmark[], aspect: number, minVis = 0.5, refScale?: number, pitchDeg = 0): ReprojFrame {
  return reprojectPoints(pitchPoints(posePoints(joints, root.yaw), pitchDeg), image, aspect, minVis, refScale);
}

/**
 * Camera pitch for the weak-perspective camera: rotate points about x (deg; positive = the camera looks down on the
 * subject, so the top of the body comes toward it). A retarget that levels the body needs this camera to project back.
 */
export function pitchPoints(pts: Vector3[], pitchDeg: number): Vector3[] {
  if (!pitchDeg) return pts;
  const axis = new Vector3(1, 0, 0);
  return pts.map((p) => p.clone().applyAxisAngle(axis, (-pitchDeg * Math.PI) / 180));
}

/**
 * A pose-independent image scale for the error unit: the fit scale of MediaPipe's own world landmarks (metric, and
 * consistent with its image landmarks to a few cm). Dividing by the evaluated pose's own fitted scale instead would
 * let a pose that shrinks in the fit look better.
 */
export function referenceScale(world: MpLandmark[], image: MpLandmark[], aspect: number, minVis = 0.5): number {
  const pts = PROJ_POINTS.map((p) => new Vector3(world[p.mp].x, -world[p.mp].y, -world[p.mp].z));
  return reprojectPoints(pts, image, aspect, minVis).fit.s;
}

/** The same fit for raw 3D points (e.g. MediaPipe's own world landmarks, mapped to our frame), for a baseline. */
export function reprojectPoints(pts: Vector3[], image: MpLandmark[], aspect: number, minVis = 0.5, refScale?: number): ReprojFrame {
  const tgt = PROJ_POINTS.map((p) => imagePoint(image[p.mp], aspect));
  const vis = PROJ_POINTS.map((p) => image[p.mp].visibility ?? 1);
  const fit = fitOrtho(pts, tgt, vis.map((v) => (v >= minVis ? v : 0)), refScale);
  return { errCm: fit.errCm, vis, fit };
}
