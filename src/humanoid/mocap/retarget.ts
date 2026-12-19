// Retarget BVH motion capture onto the 17-joint humanoid (src/humanoid/skeleton.ts) as a HumanoidClip.
//
// Approach: DIRECTION-BASED, from source WORLD positions. For every resampled frame we run BVH forward kinematics,
// convert to our frame (meters, Y up, start facing +Z) and, joint by joint, build the world rotation whose bind-pose
// bone direction points along the corresponding source segment. Twist about the bone (which positions alone do not
// fix) comes from neighbouring landmarks:
//   hips   : up = pelvis->spine, side = right hip -> left hip          spine: up = its segment, side = hips/chest blend
//   chest  : up = its segment, side = right shoulder -> left shoulder  neck : up = its segment, side = chest/head blend
//   head   : up = head->head top, side = a source head-joint axis (picked at the reference frame), rest-calibrated
//   shoulder/hip (ball): bone direction + elbow/knee bend plane (blended to a body-frame hint when nearly straight),
//                        so elbow and knee stay PURE X hinges like the hand-authored poses
//   elbow/knee: signed hinge angle in that plane;  wrist/ankle: hand/foot direction, rest-calibrated
// Because each joint's world rotation is solved directly, any twist error in a parent is undone in its children, so
// joint POSITIONS (what the judge measures) depend only on bone directions. Source rest poses (CMU's T-pose,
// Bandai's all-zero pose that lies along +X) therefore do not matter: nothing uses source local rotations except the
// head twist axis. Only end-effector segments whose direction is an artifact of the source rig (head end site, hand,
// foot/toe joint) are calibrated at a reference STANDING frame of the clip: there, head and wrist get identity local
// rotations and the foot is made flat (its toe-out kept).
//
// Root: (x, z) = pelvis ground projection, scaled by the hip-height ratio (HIPS_HEIGHT / source standing hips height);
// yaw = facing from the pelvis and shoulder left-right axes (unwrapped); y = grounded height of our pose plus the
// source's lift of its lowest point above its floor (so contacts land where the source's did, and jumps keep their
// air time). The clip is normalized to start at the origin facing +Z (optional).
import { Matrix4, Quaternion, Vector3 } from 'three';
import { JOINTS, type Euler, type HumanoidClip, type JointName, type PoseKey, type RootTransform } from '../types.js';
import { DEG, HIPS_HEIGHT, JOINT_LIMITS, PARENT, groundOffset, quatToEuler } from '../skeleton.js';
import { type Bvh, type BvhPose, bvhFkAt } from './bvh.js';

// ---------------------------------------------------------------------------------------------------------------
// Skeleton maps
// ---------------------------------------------------------------------------------------------------------------

/** A source point: a joint name, or "Joint/end" for that joint's End Site. */
export type PointRef = string;

export type Landmark =
  | 'pelvis' | 'headTop'
  | 'lShoulder' | 'lElbow' | 'lWrist' | 'lHand'
  | 'rShoulder' | 'rElbow' | 'rWrist' | 'rHand'
  | 'lHip' | 'lKnee' | 'lAnkle' | 'lToe'
  | 'rHip' | 'rKnee' | 'rAnkle' | 'rToe';

export interface SkeletonMap {
  name: string;
  points: Record<Landmark, PointRef>;
  /** Source segment [from, to] whose direction drives each torso joint's +Y (bind "up") axis. */
  torso: Record<'hips' | 'spine' | 'chest' | 'neck' | 'head', [PointRef, PointRef]>;
  /** Source joint whose rotation provides the head's twist (look left/right). */
  headJoint: string;
  /** Leading source frames to drop (e.g. the CMU conversions' T-pose calibration frame 0). */
  skipFrames?: number;
}

/** Bandai Namco Research Motiondataset 1 & 2 (centimeters, all joints have 6 channels). */
export const BANDAI_MAP: SkeletonMap = {
  name: 'bandai',
  points: {
    pelvis: 'Hips', headTop: 'Head/end',
    lShoulder: 'UpperArm_L', lElbow: 'LowerArm_L', lWrist: 'Hand_L', lHand: 'Hand_L/end',
    rShoulder: 'UpperArm_R', rElbow: 'LowerArm_R', rWrist: 'Hand_R', rHand: 'Hand_R/end',
    lHip: 'UpperLeg_L', lKnee: 'LowerLeg_L', lAnkle: 'Foot_L', lToe: 'Toes_L',
    rHip: 'UpperLeg_R', rKnee: 'LowerLeg_R', rAnkle: 'Foot_R', rToe: 'Toes_R',
  },
  torso: {
    hips: ['Hips', 'Spine'],
    spine: ['Spine', 'Chest'],
    chest: ['Chest', 'Neck'],
    neck: ['Neck', 'Head'],
    head: ['Head', 'Head/end'],
  },
  headJoint: 'Head',
};

/** CMU Graphics Lab mocap, cgspeed BVH conversion (31 joints, ~1/0.45 inch units, 120 fps). */
export const CMU_MAP: SkeletonMap = {
  name: 'cmu',
  points: {
    pelvis: 'Hips', headTop: 'Head/end',
    lShoulder: 'LeftArm', lElbow: 'LeftForeArm', lWrist: 'LeftHand', lHand: 'LeftHandIndex1',
    rShoulder: 'RightArm', rElbow: 'RightForeArm', rWrist: 'RightHand', rHand: 'RightHandIndex1',
    lHip: 'LeftUpLeg', lKnee: 'LeftLeg', lAnkle: 'LeftFoot', lToe: 'LeftToeBase',
    rHip: 'RightUpLeg', rKnee: 'RightLeg', rAnkle: 'RightFoot', rToe: 'RightToeBase',
  },
  // CMU has only two thoracic segments (LowerBack->Spine->Spine1); Spine1 sits at shoulder level and Neck/Neck1 rotate
  // with head nods, so the chest uses the upper-back segment and the neck spans Spine1->Head.
  torso: {
    hips: ['Hips', 'Spine'],
    spine: ['Hips', 'Spine1'],
    chest: ['Spine', 'Spine1'],
    neck: ['Spine1', 'Head'],
    head: ['Head', 'Head/end'],
  },
  headJoint: 'Head',
  // Frame 0 of every cgspeed conversion is a T-pose calibration frame, not part of the motion.
  skipFrames: 1,
};

/**
 * 100STYLE (Mason, Starke, Komura 2022; CC BY 4.0): Xsens-style 23-joint hierarchy, centimeters, 60 fps, YXZ
 * rotation channels. Four chest segments (Chest..Chest4) and collars; no hand joints (the wrist End Site is the hand).
 * Our spine (10 cm above the hips, 30 cm to the chest) spans Chest -> Chest3, our chest Chest3 -> Neck.
 */
export const STYLE100_MAP: SkeletonMap = {
  name: 'style100',
  points: {
    pelvis: 'Hips', headTop: 'Head/end',
    lShoulder: 'LeftShoulder', lElbow: 'LeftElbow', lWrist: 'LeftWrist', lHand: 'LeftWrist/end',
    rShoulder: 'RightShoulder', rElbow: 'RightElbow', rWrist: 'RightWrist', rHand: 'RightWrist/end',
    lHip: 'LeftHip', lKnee: 'LeftKnee', lAnkle: 'LeftAnkle', lToe: 'LeftToe',
    rHip: 'RightHip', rKnee: 'RightKnee', rAnkle: 'RightAnkle', rToe: 'RightToe',
  },
  torso: {
    hips: ['Hips', 'Chest'],
    spine: ['Chest', 'Chest3'],
    chest: ['Chest3', 'Neck'],
    neck: ['Neck', 'Head'],
    head: ['Head', 'Head/end'],
  },
  headJoint: 'Head',
};

export const SKELETON_MAPS: Record<string, SkeletonMap> = { bandai: BANDAI_MAP, cmu: CMU_MAP, style100: STYLE100_MAP };

/** Pick a map whose point names all exist in the file. */
export function detectSkeletonMap(bvh: Bvh): SkeletonMap | undefined {
  const names = new Set(bvh.joints.map((j) => j.name));
  return Object.values(SKELETON_MAPS).find((m) => [...Object.values(m.points), ...Object.values(m.torso).flat()].every((p) => names.has(p.split('/')[0])));
}

// ---------------------------------------------------------------------------------------------------------------
// Options / results
// ---------------------------------------------------------------------------------------------------------------

export interface Segment { startMs: number; label?: string }

export interface RetargetOptions {
  map?: SkeletonMap;
  id?: string;
  prompt?: string;
  /** Output key rate (default 30 fps). */
  fps?: number;
  /** Trim window in source seconds. */
  startS?: number;
  endS?: number;
  /** Labeled segments (ms from the trimmed start); key beatIndex = index of the last segment started. */
  segments?: Segment[];
  /** Alternative to segments: fixed-length beats of this many ms (beat i = floor(t / segmentMs)). */
  segmentMs?: number;
  /** Translate/rotate so the clip starts at x=z=0 facing +Z (default true). */
  normalize?: boolean;
  /** Source frame used as the standing reference (calibration, floor, scale). Default: auto (see pickRefFrame). */
  refFrame?: number;
  /** Override the meters-per-source-unit scale. */
  scale?: number;
}

export interface RetargetInfo {
  map: string;
  sourceFps: number;
  sourceFrames: number;
  /** Meters per source unit (hip-height ratio). */
  scale: number;
  /** Source floor height (source units) and the standing reference frame. */
  floorY: number;
  refFrame: number;
  /** Source standing hips height above its floor (meters, before scaling to ours). */
  sourceHipsHeightM: number;
  /** Normalization applied to source world positions: p' = R(-yaw0) * (p - origin) * scale. */
  yaw0: number;
  origin: [number, number, number];
  /** Fraction of keys whose joint lies outside JOINT_LIMITS (by > 1 degree), per joint. */
  limitViolations: Partial<Record<JointName, number>>;
  /** Worst excess beyond the limit per joint (degrees). */
  limitExcess: Partial<Record<JointName, number>>;
}

export interface RetargetResult { clip: HumanoidClip; info: RetargetInfo }

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

interface Resolved { idx: number; end: boolean }

function resolve(bvh: Bvh, ref: PointRef): Resolved {
  const [name, end] = ref.split('/');
  const idx = bvh.joints.findIndex((j) => j.name === name);
  if (idx < 0) throw new Error(`retarget: source joint ${JSON.stringify(name)} not found`);
  if (end !== undefined && !bvh.joints[idx].endSite) throw new Error(`retarget: ${name} has no End Site`);
  return { idx, end: end !== undefined };
}

const point = (pose: BvhPose, r: Resolved): Vector3 => (r.end ? pose.end[r.idx]! : pose.pos[r.idx]);

/** Rotation whose +Y axis is `up` and whose +X axis is as close as possible to `side`. */
function frameFromYX(up: Vector3, side: Vector3, fallbackSide = new Vector3(1, 0, 0)): Quaternion {
  const y = up.clone().normalize();
  let x = side.clone().sub(y.clone().multiplyScalar(side.dot(y)));
  if (x.lengthSq() < 1e-8) x = fallbackSide.clone().sub(y.clone().multiplyScalar(fallbackSide.dot(y)));
  if (x.lengthSq() < 1e-8) x = new Vector3(0, 0, 1).cross(y);
  x.normalize();
  const z = new Vector3().crossVectors(x, y);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

/** Rotation whose +Y axis is `up` and whose +Z axis is as close as possible to `fwd`. */
function frameFromYZ(up: Vector3, fwd: Vector3): Quaternion {
  const y = up.clone().normalize();
  let z = fwd.clone().sub(y.clone().multiplyScalar(fwd.dot(y)));
  if (z.lengthSq() < 1e-8) z = new Vector3(0, 0, 1).sub(y.clone().multiplyScalar(y.z));
  if (z.lengthSq() < 1e-8) z = new Vector3(1, 0, 0);
  z.normalize();
  const x = new Vector3().crossVectors(y, z);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

/** Rotation whose +Z axis is `fwd` and whose +Y axis is as close as possible to `up`. */
function frameFromZY(fwd: Vector3, up: Vector3): Quaternion {
  const z = fwd.clone().normalize();
  let y = up.clone().sub(z.clone().multiplyScalar(up.dot(z)));
  if (y.lengthSq() < 1e-8) y = new Vector3(0, 1, 0).sub(z.clone().multiplyScalar(z.y));
  y.normalize();
  const x = new Vector3().crossVectors(y, z);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

const axisOf = (q: Quaternion, a: 0 | 1 | 2) => new Vector3(a === 0 ? 1 : 0, a === 1 ? 1 : 0, a === 2 ? 1 : 0).applyQuaternion(q);

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Ball joint + hinge child: world rotation of the upper segment (bone along -Y) whose YZ plane contains the lower
 * segment, with the lower segment on the `bendSign` side of +Z (arms: forearm toward +Z; legs: shin toward -Z).
 * Nearly straight limbs (< ~15 deg) take the bend side closest to `hint` (a slight hyperextension becomes a small
 * negative hinge angle instead of a 180 deg twist) and below ~9 deg blend toward the hint so twist stays stable;
 * the off-plane error this allows is bounded by the (small) bend angle.
 */
function limbFrame(upper: Vector3, lower: Vector3, hint: Vector3, bendSign: 1 | -1): Quaternion {
  const d = upper.clone().normalize();
  const f = lower.clone().normalize();
  const perp = f.clone().sub(d.clone().multiplyScalar(f.dot(d)));
  const s = perp.length(); // sin of the bend angle
  const h = hint.clone().sub(d.clone().multiplyScalar(hint.dot(d)));
  if (h.lengthSq() > 1e-8) h.normalize();
  const bend = s > 1e-6 ? perp.multiplyScalar(bendSign / s) : new Vector3();
  const nearlyStraight = s < 0.26 && f.dot(d) > 0; // small bend (not a fully folded limb, which also has small s)
  if (nearlyStraight && bend.dot(h) < 0) bend.negate();
  const w = f.dot(d) > 0 ? smooth(0.03, 0.15, s) : 1;
  const z = bend.multiplyScalar(w).add(h.multiplyScalar(1 - w));
  return frameFromYZ(d.clone().negate(), z.lengthSq() > 1e-8 ? z : hint);
}

/** Signed hinge angle (degrees) about the parent's local X that swings a bind (-Y) bone onto `dirWorld`. */
function hingeAngle(parentWorld: Quaternion, dirWorld: Vector3): number {
  const l = dirWorld.clone().applyQuaternion(parentWorld.clone().invert());
  // Rx(t) * (0,-1,0) = (0, -cos t, -sin t)
  return Math.atan2(-l.z, -l.y) / DEG;
}

const qx = (deg: number) => new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), deg * DEG);
const yawQ = (deg: number) => new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), deg * DEG);

function percentile(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return 0;
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
}

/** Facing yaw (deg) from a left-pointing horizontal axis: forward = left x up. */
function yawFromLeft(left: Vector3): number {
  return Math.atan2(-left.z, left.x) / DEG;
}

// ---------------------------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------------------------

type P = Record<Landmark, Resolved>;

interface SourceFrame {
  pose: BvhPose;
  /** Landmark positions in OUR frame (meters, normalized). */
  lm: Record<Landmark, Vector3>;
  torso: Record<keyof SkeletonMap['torso'], [Vector3, Vector3]>;
  /** Source head joint world rotation, expressed in our frame. */
  headRot: Quaternion;
  /** How far the source is off the ground (m, ours): see `liftOf`. */
  lift: number;
}

/**
 * Picks a standing reference frame: both feet level (planted), legs straight, torso upright (pelvis -> head top close
 * to vertical); earlier frames win near-ties.
 */
export function pickRefFrame(bvh: Bvh, map: SkeletonMap = detectSkeletonMap(bvh) ?? BANDAI_MAP, startF = 0, endF = bvh.frames.length - 1): number {
  const pts = Object.fromEntries(Object.entries(map.points).map(([k, v]) => [k, resolve(bvh, v)])) as P;
  const stride = Math.max(1, Math.round((endF - startF) / 300));
  let best = startF;
  let bestScore = -Infinity;
  for (let f = startF; f <= endF; f += stride) {
    const pose = bvhFkAt(bvh, f);
    let legLen = 0;
    const straight = Math.min(
      ...(['l', 'r'] as const).map((s) => {
        const hip = point(pose, pts[`${s}Hip`]);
        const knee = point(pose, pts[`${s}Knee`]);
        const ankle = point(pose, pts[`${s}Ankle`]);
        legLen = hip.distanceTo(knee) + knee.distanceTo(ankle);
        return hip.distanceTo(ankle) / legLen;
      }),
    );
    const footDy = Math.abs(point(pose, pts.lAnkle).y - point(pose, pts.rAnkle).y) / legLen;
    const trunk = point(pose, pts.headTop).clone().sub(point(pose, pts.pelvis)).normalize();
    const score = straight + trunk.y - 2 * footDy - 0.02 * ((f - startF) / Math.max(1, endF - startF));
    if (score > bestScore) (bestScore = score), (best = f);
  }
  return best;
}

export function retargetBvh(bvh: Bvh, opts: RetargetOptions = {}): RetargetResult {
  const map = opts.map ?? detectSkeletonMap(bvh);
  if (!map) throw new Error('retarget: unknown skeleton (pass opts.map)');
  const pts = Object.fromEntries(Object.entries(map.points).map(([k, v]) => [k, resolve(bvh, v)])) as P;
  const torso = Object.fromEntries(Object.entries(map.torso).map(([k, [a, b]]) => [k, [resolve(bvh, a), resolve(bvh, b)]])) as Record<keyof SkeletonMap['torso'], [Resolved, Resolved]>;
  const headIdx = resolve(bvh, map.headJoint).idx;
  const allPoints: Resolved[] = bvh.joints.flatMap((j, idx) => (j.endSite ? [{ idx, end: false }, { idx, end: true }] : [{ idx, end: false }]));
  // Foot points: ankles, toe joints and the toe joints' End Sites.
  const footPoints: Resolved[] = (['lAnkle', 'lToe', 'rAnkle', 'rToe'] as const).flatMap((k) => {
    const r = pts[k];
    return !r.end && bvh.joints[r.idx].endSite && k.endsWith('Toe') ? [r, { idx: r.idx, end: true }] : [r];
  });
  const footIdx = new Set(footPoints.map((r) => `${r.idx}/${r.end}`));
  const otherPoints = allPoints.filter((r) => !footIdx.has(`${r.idx}/${r.end}`) && !(bvh.joints[r.idx].name === bvh.joints[pts.lToe.idx].name || bvh.joints[r.idx].name === bvh.joints[pts.rToe.idx].name));

  const srcFps = 1 / bvh.frameTime;
  const lastF = bvh.frames.length - 1;
  const startF = Math.max(map.skipFrames ?? 0, Math.min(lastF, (opts.startS ?? 0) * srcFps));
  const endF = Math.max(startF, Math.min(lastF, opts.endS !== undefined ? opts.endS * srcFps : lastF));
  const fps = opts.fps ?? 30;
  const durationS = (endF - startF) / srcFps;
  const nKeys = Math.max(1, Math.floor(durationS * fps + 1e-3) + 1);

  // ---- reference frame, floor, scale (source units) ----
  const refFrame = opts.refFrame ?? pickRefFrame(bvh, map, Math.floor(startF), Math.ceil(endF));
  const refPose = bvhFkAt(bvh, refFrame);
  const minYs: number[] = [];
  const stride = Math.max(1, Math.round((endF - startF) / 400));
  for (let f = startF; f <= endF; f += stride) {
    const pose = bvhFkAt(bvh, f);
    minYs.push(Math.min(...allPoints.map((r) => point(pose, r).y)));
  }
  const floorY = percentile(minYs, 0.05);
  const srcHips = point(refPose, pts.pelvis).y - floorY;
  const scale = opts.scale ?? HIPS_HEIGHT / srcHips;
  const footRefY = footPoints.map((r) => point(refPose, r).y);

  /**
   * Source lift (m, ours): how far the most-grounded foot point (ankle, toe or toe tip) sits above its own height in
   * the standing reference frame (heel strike and toe-off both read 0, a jump reads its height), capped by the
   * height of any other body point above the floor (hands, knees or seat on the floor => 0). Small values are noise.
   */
  const liftOf = (pose: BvhPose): number => {
    const feet = Math.min(...footPoints.map((r, i) => point(pose, r).y - footRefY[i])) * scale;
    const other = (Math.min(...otherPoints.map((r) => point(pose, r).y)) - floorY) * scale - OTHER_CONTACT_M;
    return Math.max(0, Math.min(feet, other) - LIFT_DEADBAND_M);
  };

  // ---- normalization (start at origin facing +Z) ----
  const pose0 = bvhFkAt(bvh, startF);
  const left0 = point(pose0, pts.lHip).clone().sub(point(pose0, pts.rHip)).add(point(pose0, pts.lShoulder).clone().sub(point(pose0, pts.rShoulder)));
  left0.y = 0;
  const normalize = opts.normalize ?? true;
  const yaw0 = normalize ? yawFromLeft(left0) : 0;
  const o = point(pose0, pts.pelvis);
  const origin: [number, number, number] = normalize ? [o.x, floorY, o.z] : [0, floorY, 0];
  const unYaw = yawQ(-yaw0);
  const toOurs = (v: Vector3) => v.clone().sub(new Vector3(...origin)).applyQuaternion(unYaw).multiplyScalar(scale);

  const sourceFrame = (f: number): SourceFrame => {
    const pose = bvhFkAt(bvh, f);
    const lm = Object.fromEntries(Object.entries(pts).map(([k, r]) => [k, toOurs(point(pose, r))])) as Record<Landmark, Vector3>;
    const tor = Object.fromEntries(Object.entries(torso).map(([k, [a, b]]) => [k, [toOurs(point(pose, a)), toOurs(point(pose, b))]])) as SourceFrame['torso'];
    const headRot = unYaw.clone().multiply(pose.rot[headIdx]);
    return { pose, lm, torso: tor, headRot, lift: liftOf(pose) };
  };

  // ---- raw world frames for one source frame (before calibration of head/wrists/ankles) ----
  interface Solved { world: Record<JointName, Quaternion>; yaw: number; raw: { head: Quaternion; lWrist: Quaternion; rWrist: Quaternion; lAnkle: Quaternion; rAnkle: Quaternion } }
  let headAxis: { axis: 0 | 1 | 2; sign: number } | undefined;

  const seg = (s: SourceFrame, k: keyof SkeletonMap['torso']) => s.torso[k][1].clone().sub(s.torso[k][0]);

  function solve(s: SourceFrame): Solved {
    const L = s.lm;
    const hipSide = L.lHip.clone().sub(L.rHip);
    const shSide = L.lShoulder.clone().sub(L.rShoulder);
    const facingLeft = hipSide.clone().normalize().add(shSide.clone().normalize());
    facingLeft.y = 0;
    const yaw = yawFromLeft(facingLeft);

    const W = {} as Record<JointName, Quaternion>;
    W.hips = frameFromYX(seg(s, 'hips'), hipSide);
    W.chest = frameFromYX(seg(s, 'chest'), shSide, hipSide);
    const midSide = axisOf(W.hips, 0).add(axisOf(W.chest, 0));
    W.spine = frameFromYX(seg(s, 'spine'), midSide);

    // Head twist axis: the source head-joint local axis that best matches the chest's left axis at the ref frame.
    if (!headAxis) {
      const chestX = axisOf(W.chest, 0);
      let best = { axis: 0 as 0 | 1 | 2, sign: 1, d: -Infinity };
      for (const a of [0, 1, 2] as const) {
        const d = axisOf(s.headRot, a).dot(chestX);
        if (Math.abs(d) > best.d) best = { axis: a, sign: Math.sign(d) || 1, d: Math.abs(d) };
      }
      headAxis = best;
    }
    const headSide = axisOf(s.headRot, headAxis.axis).multiplyScalar(headAxis.sign);
    const rawHead = frameFromYX(seg(s, 'head'), headSide, axisOf(W.chest, 0));
    W.neck = frameFromYX(seg(s, 'neck'), axisOf(W.chest, 0).add(headSide));

    const chestFwd = axisOf(W.chest, 2);
    const chestUp = axisOf(W.chest, 1);
    const hipsFwd = axisOf(W.hips, 2);
    for (const side of ['l', 'r'] as const) {
      const sh = L[`${side}Shoulder`], el = L[`${side}Elbow`], wr = L[`${side}Wrist`], hand = L[`${side}Hand`];
      const upper = el.clone().sub(sh);
      const fore = wr.clone().sub(el);
      // Hint for a straight arm: forward of the chest, or up when the arm itself points forward.
      const armHint = Math.abs(upper.clone().normalize().dot(chestFwd)) > 0.9 ? chestUp : chestFwd;
      const S = limbFrame(upper, fore, armHint, 1);
      W[`${side}_shoulder`] = S;
      W[`${side}_elbow`] = S.clone().multiply(qx(hingeAngle(S, fore)));
      W[`${side}_wrist`] = frameFromYX(hand.clone().sub(wr).negate(), axisOf(W[`${side}_elbow`], 0));

      const hip = L[`${side}Hip`], knee = L[`${side}Knee`], ankle = L[`${side}Ankle`], toe = L[`${side}Toe`];
      const thigh = knee.clone().sub(hip);
      const shin = ankle.clone().sub(knee);
      // Straight-leg hint: between pelvis forward and the foot's floor direction (knees track the toes).
      const footFwd = toe.clone().sub(ankle);
      footFwd.y = 0;
      const legHint = hipsFwd.clone().add(footFwd.lengthSq() > 1e-8 ? footFwd.normalize() : hipsFwd);
      const T = limbFrame(thigh, shin, legHint, -1);
      W[`${side}_hip`] = T;
      W[`${side}_knee`] = T.clone().multiply(qx(hingeAngle(T, shin)));
      W[`${side}_ankle`] = frameFromZY(toe.clone().sub(ankle), knee.clone().sub(ankle));
    }
    W.head = rawHead;
    return { world: W, yaw, raw: { head: rawHead, lWrist: W.l_wrist, rWrist: W.r_wrist, lAnkle: W.l_ankle, rAnkle: W.r_ankle } };
  }

  // ---- calibration at the reference frame ----
  const ref = solve(sourceFrame(refFrame));
  const inv = (q: Quaternion) => q.clone().invert();
  const cal = {
    head: inv(ref.world.head).multiply(ref.world.neck),
    l_wrist: inv(ref.world.l_wrist).multiply(ref.world.l_elbow),
    r_wrist: inv(ref.world.r_wrist).multiply(ref.world.r_elbow),
    l_ankle: inv(ref.world.l_ankle).multiply(flatFoot(ref.world.l_ankle)),
    r_ankle: inv(ref.world.r_ankle).multiply(flatFoot(ref.world.r_ankle)),
  } as const;

  // ---- per key ----
  const keys: PoseKey[] = [];
  const limitCount: Partial<Record<JointName, number>> = {};
  const limitExcess: Partial<Record<JointName, number>> = {};
  let prevYaw: number | undefined;
  for (let k = 0; k < nKeys; k++) {
    const tS = k / fps;
    const f = Math.min(endF, startF + tS * srcFps);
    const s = sourceFrame(f);
    const sol = solve(s);
    const W = sol.world;
    for (const j of Object.keys(cal) as (keyof typeof cal)[]) W[j] = W[j].clone().multiply(cal[j]);

    let yaw = sol.yaw;
    if (prevYaw !== undefined) yaw = prevYaw + ((((yaw - prevYaw) % 360) + 540) % 360) - 180;
    prevYaw = yaw;
    const rootQ = yawQ(yaw);

    const joints = {} as Record<JointName, Euler>;
    for (const j of JOINTS) {
      const parent = PARENT[j];
      const pq = parent ? W[parent] : rootQ;
      const local = inv(pq).multiply(W[j]);
      let e = quatToEuler(local);
      if (j.endsWith('_elbow') || j.endsWith('_knee')) e = [e[0], 0, 0]; // pure hinges by construction (y/z ~ 0)
      joints[j] = e;
      const lim = JOINT_LIMITS[j];
      const ex = Math.max(...e.map((v, i) => Math.max(lim[i][0] - v, v - lim[i][1], 0)));
      if (ex > 1) {
        limitCount[j] = (limitCount[j] ?? 0) + 1;
        limitExcess[j] = Math.max(limitExcess[j] ?? 0, Math.round(ex));
      }
    }
    // Root: pelvis ground projection; y = grounded height of our pose + the source's lift above its floor.
    const root0: RootTransform = { x: s.lm.pelvis.x, y: 0, z: s.lm.pelvis.z, yaw: Math.round(yaw * 1000) / 1000 };
    const lift = s.lift;
    const y = groundOffset(joints, root0) + lift;
    const tMs = Math.round(tS * 1000);
    keys.push({
      tMs,
      beatIndex: beatFor(tMs, opts),
      joints,
      root: { x: r4(root0.x), y: r4(y), z: r4(root0.z), yaw: root0.yaw },
      easing: 'linear',
      kind: 'pose',
    });
  }

  const limitViolations: Partial<Record<JointName, number>> = {};
  for (const [j, c] of Object.entries(limitCount)) limitViolations[j as JointName] = Math.round((c / keys.length) * 1000) / 1000;
  const id = opts.id ?? `mocap-${map.name}`;
  return {
    clip: { id, prompt: opts.prompt ?? id, durationMs: keys[keys.length - 1].tMs, keys },
    info: {
      map: map.name,
      sourceFps: srcFps,
      sourceFrames: bvh.frames.length,
      scale,
      floorY,
      refFrame,
      sourceHipsHeightM: srcHips * scale,
      yaw0,
      origin,
      limitViolations,
      limitExcess,
    },
  };
}

/** Foot frame made flat: +Y up, +Z = the foot's forward direction projected on the floor. */
function flatFoot(q: Quaternion): Quaternion {
  const z = axisOf(q, 2);
  z.y = 0;
  if (z.lengthSq() < 1e-8) z.set(0, 0, 1);
  return frameFromYZ(new Vector3(0, 1, 0), z);
}

function beatFor(tMs: number, opts: RetargetOptions): number {
  if (opts.segments?.length) {
    let b = 0;
    opts.segments.forEach((s, i) => {
      if (tMs >= s.startMs) b = i;
    });
    return b;
  }
  if (opts.segmentMs && opts.segmentMs > 0) return Math.floor(tMs / opts.segmentMs);
  return 0;
}

/** Source lift below this (m) is marker/foot-roll noise, not air time. */
export const LIFT_DEADBAND_M = 0.015;
/** A non-foot point (knee, hand, pelvis) this close to the floor (m) counts as a ground contact. */
export const OTHER_CONTACT_M = 0.05;

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/**
 * Pairs [our parent joint, our child joint] with the source points whose direction they copy, for verification.
 * Torso bones use the map's torso segments; limbs use landmarks.
 */
export function boneCorrespondence(map: SkeletonMap): Array<{ parent: JointName; child: JointName; from: PointRef; to: PointRef }> {
  const p = map.points;
  return [
    { parent: 'hips', child: 'spine', from: map.torso.hips[0], to: map.torso.hips[1] },
    { parent: 'spine', child: 'chest', from: map.torso.spine[0], to: map.torso.spine[1] },
    { parent: 'chest', child: 'neck', from: map.torso.chest[0], to: map.torso.chest[1] },
    { parent: 'neck', child: 'head', from: map.torso.neck[0], to: map.torso.neck[1] },
    ...(['l', 'r'] as const).flatMap((s) => [
      { parent: `${s}_shoulder` as JointName, child: `${s}_elbow` as JointName, from: p[`${s}Shoulder`], to: p[`${s}Elbow`] },
      { parent: `${s}_elbow` as JointName, child: `${s}_wrist` as JointName, from: p[`${s}Elbow`], to: p[`${s}Wrist`] },
      { parent: `${s}_hip` as JointName, child: `${s}_knee` as JointName, from: p[`${s}Hip`], to: p[`${s}Knee`] },
      { parent: `${s}_knee` as JointName, child: `${s}_ankle` as JointName, from: p[`${s}Knee`], to: p[`${s}Ankle`] },
    ]),
  ];
}

/** World position of a source point in our normalized frame (meters), for tests/diagnostics. */
export function sourcePointOurs(bvh: Bvh, info: RetargetInfo, ref: PointRef, frame: number): Vector3 {
  const pose = bvhFkAt(bvh, frame);
  const r = resolve(bvh, ref);
  return point(pose, r).clone().sub(new Vector3(...info.origin)).applyQuaternion(yawQ(-info.yaw0)).multiplyScalar(info.scale);
}
