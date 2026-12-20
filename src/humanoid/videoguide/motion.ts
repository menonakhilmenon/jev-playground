// Video-guided motion, step 2: the clean landmark track -> per-frame poses on our skeleton, with root motion.
//   - joints and facing yaw: the mocap retargeter via the image-keys landmark bridge (landmarksToPoses), unchanged;
//   - foot contacts: a foot is planted when its lowest point is within CONTACT_M of the grounded pose's floor;
//   - root travel (x, z): MediaPipe world landmarks are hip-centred, so travel is integrated from the planted feet
//     (the body moves so that a planted foot stays put); in flight the last velocity carries on, decaying;
//   - root lift (jumps): from the 2D image, the lowest foot's rise above the local floor line (a running max of the
//     lowest foot over +-0.7 s, static camera), scaled to metres by the person's apparent leg + torso length.
// Pure.
import { Vector3 } from 'three';
import { BODY_PARTS, JOINTS, type BodyPart, type Euler, type JointName, type RootTransform } from '../types.js';
import { FOOT_HEEL, FOOT_TOE, fkFull, groundOffset } from '../skeleton.js';
import { MP, landmarksToPoses, type MpLandmark } from '../imagekeys/landmarks.js';
import type { LandmarkName, TrackedFrame } from './track.js';

export interface MotionFrame {
  tMs: number;
  joints: Record<JointName, Euler>;
  root: RootTransform;
  contact: { l: boolean; r: boolean };
  /** 0..1 per body part: the mean landmark confidence of the part's landmarks. */
  conf: Record<BodyPart, number>;
}

export interface VideoMotion { frames: MotionFrame[]; fps: number }

export const CONTACT_M = 0.04;

const PART_LANDMARKS: Record<BodyPart, LandmarkName[]> = {
  head: ['nose', 'lEar', 'rEar'],
  spine: ['lShoulder', 'rShoulder', 'lHip', 'rHip'],
  left_arm: ['lElbow', 'lWrist', 'lHand'],
  right_arm: ['rElbow', 'rWrist', 'rHand'],
  legs: ['lKnee', 'rKnee', 'lAnkle', 'rAnkle', 'lToe', 'rToe'],
};

export function partConfidence(conf: Record<LandmarkName, number>): Record<BodyPart, number> {
  const out = {} as Record<BodyPart, number>;
  for (const p of BODY_PARTS) out[p] = PART_LANDMARKS[p].reduce((s, k) => s + conf[k], 0) / PART_LANDMARKS[p].length;
  return out;
}

/** World foot points (heel, toe) of a pose at root (0, y, 0, yaw). */
export function footPoints(joints: Record<JointName, Euler>, root: RootTransform): { l: Vector3[]; r: Vector3[] } {
  const f = fkFull(joints, root);
  const at = (side: 'l' | 'r') => {
    const a = `${side}_ankle` as JointName;
    return [new Vector3(...FOOT_HEEL).applyQuaternion(f.rot[a]).add(f.pos[a]), new Vector3(...FOOT_TOE).applyQuaternion(f.rot[a]).add(f.pos[a])];
  };
  return { l: at('l'), r: at('r') };
}

/** Metres per normalized-image-height unit from the 2D skeleton (hip->knee->ankle + shoulder->hip, both sides). */
export function imageScale(img: MpLandmark[], aspect: number): number | undefined {
  const p = (i: number) => [img[i].x * aspect, img[i].y] as const;
  const d = (a: number, b: number) => Math.hypot(p(a)[0] - p(b)[0], p(a)[1] - p(b)[1]);
  const px = (d(MP.lHip, MP.lKnee) + d(MP.lKnee, MP.lAnkle) + d(MP.rHip, MP.rKnee) + d(MP.rKnee, MP.rAnkle)) / 2 + (d(MP.lShoulder, MP.lHip) + d(MP.rShoulder, MP.rHip)) / 2;
  const metres = 0.42 + 0.4 + 0.5;
  return px > 1e-4 ? metres / px : undefined;
}

/** Lowest visible foot point (max image y, normalized) of a frame. */
export function lowestFootY(img: MpLandmark[]): number | undefined {
  const ids = [MP.lAnkle, MP.rAnkle, MP.lHeel, MP.rHeel, MP.lFootIndex, MP.rFootIndex];
  const ys = ids.filter((i) => (img[i].visibility ?? 1) > 0.3).map((i) => img[i].y);
  return ys.length ? Math.max(...ys) : undefined;
}

/** Shot index per frame: a new shot starts where the person's apparent size jumps (a camera cut or zoom). */
export function shotIndex(scale: Array<number | undefined>, jump = 0.18): number[] {
  let shot = 0;
  let prev: number | undefined;
  return scale.map((s) => {
    if (s !== undefined && prev !== undefined && Math.abs(Math.log(s / prev)) > jump) shot++;
    if (s !== undefined) prev = s;
    return shot;
  });
}

/** Per-frame jump lift (m) from the 2D floor line; 0 when the image cue is missing. Windows never cross a cut. */
export function flightLift(track: TrackedFrame[], aspect: number, windowMs = 700, deadbandM = 0.03): number[] {
  const low = track.map((f) => (f.image ? lowestFootY(f.image) : undefined));
  const scale = track.map((f) => (f.image ? imageScale(f.image, aspect) : undefined));
  const shot = shotIndex(scale);
  return track.map((f, i) => {
    if (low[i] === undefined || scale[i] === undefined) return 0;
    let floor = -Infinity;
    const sc: number[] = [];
    for (let k = 0; k < track.length; k++) {
      if (Math.abs(track[k].tMs - f.tMs) > windowMs || shot[k] !== shot[i]) continue;
      if (low[k] !== undefined) floor = Math.max(floor, low[k]!);
      if (scale[k] !== undefined) sc.push(scale[k]!);
    }
    sc.sort((a, b) => a - b);
    const m = sc[sc.length >> 1];
    return Math.max(0, (floor - low[i]!) * m - deadbandM);
  });
}

export interface MotionOptions {
  /** Image width / height (for the 2D scale). Default 1. */
  aspect?: number;
  /** Integrate root travel from planted feet (default true). */
  travel?: boolean;
  /** Lift the root in jumps from the 2D floor cue (default true). */
  lift?: boolean;
  /** Head calibration: the nose elevation above the ear line (deg) that reads as a level head (landmarksToPoses). */
  noseElevDeg?: number;
}

export function trackToMotion(track: TrackedFrame[], opts: MotionOptions = {}): VideoMotion {
  const n = track.length;
  const poses = landmarksToPoses(track.map((f) => f.landmarks), { noseElevDeg: opts.noseElevDeg });
  // unwrap yaw
  for (let i = 1; i < n; i++) {
    let d = poses[i].root.yaw - poses[i - 1].root.yaw;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    poses[i].root.yaw = poses[i - 1].root.yaw + d;
  }
  const lift = opts.lift === false ? new Array(n).fill(0) : flightLift(track, opts.aspect ?? 1);
  const frames: MotionFrame[] = [];
  let x = 0, z = 0, vx = 0, vz = 0;
  let prevFeet: { l: Vector3[]; r: Vector3[] } | undefined;
  let prevContact = { l: true, r: true };
  for (let i = 0; i < n; i++) {
    const joints = poses[i].joints;
    const r0: RootTransform = { x: 0, y: 0, z: 0, yaw: poses[i].root.yaw };
    r0.y = groundOffset(joints, r0);
    const feet = footPoints(joints, r0);
    const minY = (ps: Vector3[]) => Math.min(...ps.map((p) => p.y));
    const air = lift[i] > 0.02;
    const contact = { l: !air && minY(feet.l) < CONTACT_M, r: !air && minY(feet.r) < CONTACT_M };
    const dt = i > 0 ? Math.max(1, track[i].tMs - track[i - 1].tMs) / 1000 : 0;
    if (i > 0 && opts.travel !== false && prevFeet) {
      const sides = (['l', 'r'] as const).filter((s) => contact[s] && prevContact[s]);
      if (sides.length) {
        let dx = 0, dz = 0;
        for (const s of sides) {
          // planted foot: its (mean heel/toe) world position must not move, so the root moves by the opposite of its body-space slip
          const a = prevFeet[s][0].clone().add(prevFeet[s][1]).multiplyScalar(0.5);
          const b = feet[s][0].clone().add(feet[s][1]).multiplyScalar(0.5);
          dx += a.x - b.x;
          dz += a.z - b.z;
        }
        dx /= sides.length;
        dz /= sides.length;
        const cap = 3 * dt; // 3 m/s
        const len = Math.hypot(dx, dz);
        if (len > cap) { dx *= cap / len; dz *= cap / len; }
        vx = dx / dt; vz = dz / dt;
        x += dx; z += dz;
      } else {
        vx *= 0.9; vz *= 0.9;
        x += vx * dt; z += vz * dt;
      }
    }
    prevFeet = feet;
    prevContact = contact;
    const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
    frames.push({
      tMs: track[i].tMs,
      joints: Object.fromEntries(JOINTS.map((j) => [j, [...joints[j]] as Euler])) as Record<JointName, Euler>,
      root: { x: r4(x), y: r4(r0.y + lift[i]), z: r4(z), yaw: Math.round(poses[i].root.yaw * 100) / 100 },
      contact,
      conf: partConfidence(track[i].conf),
    });
  }
  const fps = n > 1 ? (1000 * (n - 1)) / (track[n - 1].tMs - track[0].tMs) : 30;
  return { frames, fps };
}
