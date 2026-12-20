// Stage 2 "rig lifter" (docs/video-guided-results/lifter.md): a small temporal network, trained on mocap retargeted to
// OUR rig (CMU + 100STYLE), that maps a clip's MediaPipe 2D image landmarks to 3D landmarks of our rig. Its output
// replaces MediaPipe's own 3D (world) landmarks, so the rest of the video path (track, retarget, keys, layers) runs
// unchanged. This file is pure (three.js math only): the shared landmark definitions, the input normalisation and the
// output decoding. The ONNX runtime lives in src/server/lifter-runtime.ts (Node only).
import { Vector3 } from 'three';
import type { Euler, JointName, RootTransform } from '../types.js';
import { FOOT_HEEL, FOOT_TOE, HEAD_TOP, fkFull } from '../skeleton.js';
import type { MpLandmark } from '../imagekeys/landmarks.js';
import type { FrameDet } from './track.js';

/**
 * MediaPipe's 33 pose landmarks measured on OUR rig (our world frame: metres, +Y up, person's left = +X when facing +Z).
 * The points the retarget reads (nose, ears, shoulders, elbows, wrists, index/pinky -> hand, hips, knees, ankles, foot
 * index -> toe) are exactly `ourLandmarks()`'s definitions (src/humanoid/imagekeys/landmarks.ts); the rest (eyes, mouth,
 * thumbs, heels) are fixed offsets on the head, wrist and ankle frames.
 */
export function rigMp33(joints: Record<JointName, Euler>, root: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 }): Vector3[] {
  const { pos, rot } = fkFull(joints, root);
  const L = (j: JointName, v: [number, number, number]) => new Vector3(...v).applyQuaternion(rot[j]).add(pos[j]);
  const hc = HEAD_TOP * 0.45, ny = HEAD_TOP * 0.4;
  const eye = (x: number) => L('head', [x, hc + 0.015, 0.09]);
  const P: Vector3[] = new Array(33);
  P[0] = L('head', [0, ny, 0.11]);
  P[1] = eye(0.015); P[2] = eye(0.032); P[3] = eye(0.048);
  P[4] = eye(-0.015); P[5] = eye(-0.032); P[6] = eye(-0.048);
  P[7] = L('head', [0.075, hc, 0]); P[8] = L('head', [-0.075, hc, 0]);
  P[9] = L('head', [0.025, ny - 0.04, 0.1]); P[10] = L('head', [-0.025, ny - 0.04, 0.1]);
  P[11] = pos.l_shoulder.clone(); P[12] = pos.r_shoulder.clone();
  P[13] = pos.l_elbow.clone(); P[14] = pos.r_elbow.clone();
  P[15] = pos.l_wrist.clone(); P[16] = pos.r_wrist.clone();
  // hand = mean(index, pinky) = ourLandmarks' hand point [0, -0.09, 0] on the wrist
  P[17] = L('l_wrist', [0, -0.09, -0.025]); P[18] = L('r_wrist', [0, -0.09, -0.025]);
  P[19] = L('l_wrist', [0, -0.09, 0.025]); P[20] = L('r_wrist', [0, -0.09, 0.025]);
  P[21] = L('l_wrist', [0, -0.055, 0.045]); P[22] = L('r_wrist', [0, -0.055, 0.045]);
  P[23] = pos.l_hip.clone(); P[24] = pos.r_hip.clone();
  P[25] = pos.l_knee.clone(); P[26] = pos.r_knee.clone();
  P[27] = pos.l_ankle.clone(); P[28] = pos.r_ankle.clone();
  P[29] = L('l_ankle', FOOT_HEEL); P[30] = L('r_ankle', FOOT_HEEL);
  P[31] = L('l_ankle', FOOT_TOE); P[32] = L('r_ankle', FOOT_TOE);
  return P;
}

/** Landmarks the lifter reads and writes (all 33, MediaPipe order). */
export const LIFTER_POINTS = 33;
/** Input channels per landmark: normalised x, y and visibility. */
export const LIFTER_IN_CH = 3;

/**
 * Lifter input for a clip: (T, 33, 3) = per-frame image landmarks centred on the hip midpoint, divided by one clip-wide
 * scale (median over frames of the 2D body size, see below), x scaled by the aspect ratio (square pixels), y DOWN as in
 * the image; channel 3 = visibility. Missing frames copy the nearest detection with visibility 0. Must match
 * scripts/lifter/common.py `normalise_2d`.
 */
export function lifterInput(dets: FrameDet[], aspect: number): { data: Float32Array; frames: number } {
  const n = dets.length;
  const found = dets.map((d) => !!d.image && d.image.length >= 33);
  const nearest = (i: number) => { for (let k = 0; k < n; k++) { if (i - k >= 0 && found[i - k]) return i - k; if (i + k < n && found[i + k]) return i + k; } return -1; };
  const img: Array<MpLandmark[] | null> = dets.map((_, i) => { const j = found[i] ? i : nearest(i); return j >= 0 ? dets[j].image! : null; });
  const xy = img.map((im) => (im ? im.map((l) => [l.x * aspect, l.y] as [number, number]) : null));
  const sizes: number[] = [];
  xy.forEach((p, i) => { if (p && found[i]) sizes.push(bodySize2d(p)); });
  sizes.sort((a, b) => a - b);
  const scale = sizes.length ? Math.max(1e-4, sizes[Math.floor(sizes.length / 2)]) : 1;
  const data = new Float32Array(n * 33 * 3);
  xy.forEach((p, i) => {
    if (!p) return;
    const cx = (p[23][0] + p[24][0]) / 2, cy = (p[23][1] + p[24][1]) / 2;
    for (let k = 0; k < 33; k++) {
      const o = (i * 33 + k) * 3;
      data[o] = (p[k][0] - cx) / scale;
      data[o + 1] = (p[k][1] - cy) / scale;
      data[o + 2] = found[i] ? Math.max(0, Math.min(1, img[i]![k].visibility ?? 1)) : 0;
    }
  });
  return { data, frames: n };
}

/** 2D body size: shoulder-mid to hip-mid plus the mean of the two thigh + shin lengths (robust to arm poses). */
export function bodySize2d(p: Array<[number, number]>): number {
  const d = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const mid = (a: [number, number], b: [number, number]): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const torso = d(mid(p[11], p[12]), mid(p[23], p[24]));
  const legs = (d(p[23], p[25]) + d(p[25], p[27]) + d(p[24], p[26]) + d(p[26], p[28])) / 2;
  return torso + legs;
}

/**
 * Lifter output (T, 33, 3): root-relative 3D in MediaPipe's world convention (metres at our rig's size, origin at the
 * hip midpoint, +x image right, +y down, +z away from the camera) -> detections with these world landmarks and the
 * original image landmarks / visibilities.
 */
export function withLiftedWorld(dets: FrameDet[], out: Float32Array): FrameDet[] {
  return dets.map((d, i) => {
    if (!d.world && !d.image) return d;
    const vis = (k: number) => d.world?.[k]?.visibility ?? d.image?.[k]?.visibility ?? 1;
    const world: MpLandmark[] = Array.from({ length: 33 }, (_, k) => { const o = (i * 33 + k) * 3; return { x: out[o], y: out[o + 1], z: out[o + 2], visibility: vis(k) }; });
    return { ...d, world };
  });
}
