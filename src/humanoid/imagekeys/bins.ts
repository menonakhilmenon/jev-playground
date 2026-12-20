// A small, human-readable pose parametrization ("pose params") shared by the image-reading extractors:
//   - Decisions API angle-bin questions (one choice question per parameter; the probability distribution over bins
//     becomes a probability-weighted continuous angle plus a confidence), and
//   - the VLM JSON extractor (same parameters as plain numbers).
// Params -> joint rotations on our skeleton (arms by direction via poses.ts leftArm, legs/spine/head by Euler split).
// Pure.
import { JOINTS, type Euler, type JointName } from '../types.js';
import { Quaternion, Vector3 } from 'three';
import { clampEuler, fkFull, restJoints } from '../skeleton.js';
import { leftArm, mirrorJoints } from '../poses.js';
import type { DecisionQuestion } from '../../decide/client.js';

export type Side = 'left' | 'right';

/** Angles in degrees. Arm directions: elevation from straight DOWN (0) through horizontal (90) to straight UP (180);
 *  azimuth of the horizontal component from FORWARD (0) toward the arm's own side (90 = out to the side, 180 = back,
 *  negative = across the body). */
export interface ArmParams { upperElev: number; upperAz: number; foreElev: number; foreAz: number }
/** thighFlex: forward hip flexion (0 = straight down, 90 = thigh horizontal forward, negative = behind);
 *  thighOut: sideways (abduction); kneeFlex: 0 straight .. 150. */
export interface LegParams { thighFlex: number; thighOut: number; kneeFlex: number }
/** lean: forward bend of the torso from the hips (negative = backward); side: + toward the character's RIGHT;
 *  twist: + toward the character's LEFT. Head: pitch + = looking down; yaw + = turned to the character's left. */
export interface PoseParams {
  leftArm: ArmParams; rightArm: ArmParams;
  leftLeg: LegParams; rightLeg: LegParams;
  spine: { lean: number; side: number; twist: number };
  head: { pitch: number; yaw: number };
}

// ---------------------------------------------------------------------------------------------------------------
// Bins (Decisions API choices)
// ---------------------------------------------------------------------------------------------------------------

export interface Bin { value: string; angle: number; description: string }
export interface ParamQuestion { name: string; path: string; circular?: boolean; instructions: string; bins: Bin[] }

const elevBins = (what: string): Bin[] => [
  { value: 'down_0', angle: 0, description: `${what} points straight down` },
  { value: 'low_30', angle: 30, description: `${what} points down, about 30 degrees away from vertical` },
  { value: 'mid_60', angle: 60, description: `${what} points down at about 60 degrees from vertical (between down and horizontal)` },
  { value: 'level_90', angle: 90, description: `${what} is roughly horizontal` },
  { value: 'raised_120', angle: 120, description: `${what} points upward, about 30 degrees above horizontal` },
  { value: 'high_150', angle: 150, description: `${what} points steeply upward` },
  { value: 'up_180', angle: 180, description: `${what} points straight up` },
];
const azBins = (what: string): Bin[] => [
  { value: 'forward', angle: 0, description: `${what} points toward the front of the body (toward the viewer for a front view)` },
  { value: 'forward_out', angle: 45, description: `${what} points diagonally forward and out to its own side` },
  { value: 'out', angle: 90, description: `${what} points straight out to its own side, away from the body` },
  { value: 'back_out', angle: 135, description: `${what} points diagonally backward and out to its own side` },
  { value: 'back', angle: 180, description: `${what} points behind the body` },
  { value: 'back_in', angle: -135, description: `${what} points backward and in toward the body's midline (e.g. a hand on the hip or behind the back)` },
  { value: 'in', angle: -90, description: `${what} points sideways IN toward the body's midline / the other side (e.g. a forearm folded across the chest)` },
  { value: 'forward_in', angle: -45, description: `${what} points forward and across toward the other side (e.g. toward the face or the other shoulder)` },
];

const SIDE_NOTE = (s: Side) =>
  `the figure's own ${s.toUpperCase()} (when the figure faces the viewer its ${s} side appears on the ${s === 'left' ? 'RIGHT' : 'LEFT'} of the image)`;

export function paramQuestions(): ParamQuestion[] {
  const qs: ParamQuestion[] = [];
  for (const s of ['left', 'right'] as const) {
    const arm = `${s}Arm`;
    qs.push({ name: `${s}_upper_arm_elevation`, path: `${arm}.upperElev`, instructions: `Direction of ${SIDE_NOTE(s)} UPPER ARM (shoulder to elbow): how high does it point?`, bins: elevBins('the upper arm') });
    qs.push({ name: `${s}_upper_arm_direction`, path: `${arm}.upperAz`, circular: true, instructions: `Horizontal direction of ${SIDE_NOTE(s)} UPPER ARM (shoulder to elbow), relative to the figure's body (ignore how high it points; if it hangs straight down pick the closest).`, bins: azBins('the upper arm') });
    qs.push({ name: `${s}_forearm_elevation`, path: `${arm}.foreElev`, instructions: `Direction of ${SIDE_NOTE(s)} FOREARM (elbow to wrist): how high does it point?`, bins: elevBins('the forearm') });
    qs.push({ name: `${s}_forearm_direction`, path: `${arm}.foreAz`, circular: true, instructions: `Horizontal direction of ${SIDE_NOTE(s)} FOREARM (elbow to wrist), relative to the figure's body.`, bins: azBins('the forearm') });
  }
  for (const s of ['left', 'right'] as const) {
    const leg = `${s}Leg`;
    qs.push({
      name: `${s}_thigh_flexion`, path: `${leg}.thighFlex`, instructions: `${SIDE_NOTE(s)} THIGH (hip to knee) relative to the pelvis/torso: how far is it swung forward?`,
      bins: [
        { value: 'behind_m30', angle: -30, description: 'thigh swung backward behind the body' },
        { value: 'straight_0', angle: 0, description: 'thigh in line with the torso (standing straight)' },
        { value: 'forward_30', angle: 30, description: 'thigh swung slightly forward (e.g. a step)' },
        { value: 'forward_60', angle: 60, description: 'thigh well forward (e.g. half crouch, high step)' },
        { value: 'forward_90', angle: 90, description: 'thigh at a right angle to the torso (e.g. sitting)' },
        { value: 'forward_120', angle: 120, description: 'thigh folded up toward the chest (deep squat)' },
      ],
    });
    qs.push({
      name: `${s}_thigh_outward`, path: `${leg}.thighOut`, instructions: `${SIDE_NOTE(s)} THIGH: how far is it spread out to its own side?`,
      bins: [
        { value: 'none_0', angle: 0, description: 'not spread: under the hip' },
        { value: 'some_20', angle: 20, description: 'spread a little to the side' },
        { value: 'wide_45', angle: 45, description: 'spread wide to the side' },
      ],
    });
    qs.push({
      name: `${s}_knee_flexion`, path: `${leg}.kneeFlex`, instructions: `${SIDE_NOTE(s)} KNEE: how bent is it?`,
      bins: [
        { value: 'straight_0', angle: 0, description: 'leg straight' },
        { value: 'bent_45', angle: 45, description: 'slightly bent' },
        { value: 'bent_90', angle: 90, description: 'bent at a right angle' },
        { value: 'folded_135', angle: 135, description: 'tightly folded (kneeling or deep squat)' },
      ],
    });
  }
  qs.push({
    name: 'torso_lean', path: 'spine.lean', instructions: 'How far is the TORSO bent forward or backward relative to the legs/pelvis (a bow bends forward)?',
    bins: [
      { value: 'back_m20', angle: -20, description: 'leaning backward' },
      { value: 'upright_0', angle: 0, description: 'upright' },
      { value: 'fwd_20', angle: 20, description: 'leaning slightly forward' },
      { value: 'fwd_45', angle: 45, description: 'bent forward about 45 degrees' },
      { value: 'fwd_70', angle: 70, description: 'bent forward deeply' },
      { value: 'fwd_90', angle: 90, description: 'bent forward until roughly horizontal' },
    ],
  });
  qs.push({
    name: 'torso_side_bend', path: 'spine.side', instructions: "Is the TORSO bent sideways? (the figure's own left/right)",
    bins: [
      { value: 'left_m20', angle: -20, description: "bent toward the figure's own left" },
      { value: 'none_0', angle: 0, description: 'not bent sideways' },
      { value: 'right_20', angle: 20, description: "bent toward the figure's own right" },
    ],
  });
  qs.push({
    name: 'torso_twist', path: 'spine.twist', instructions: "Is the upper body TWISTED relative to the hips? (the figure's own left/right)",
    bins: [
      { value: 'right_m30', angle: -30, description: "shoulders turned toward the figure's own right" },
      { value: 'none_0', angle: 0, description: 'no twist' },
      { value: 'left_30', angle: 30, description: "shoulders turned toward the figure's own left" },
    ],
  });
  qs.push({
    name: 'head_pitch', path: 'head.pitch', instructions: 'HEAD pitch relative to the torso.',
    bins: [
      { value: 'up_m30', angle: -30, description: 'looking up, chin raised' },
      { value: 'level_0', angle: 0, description: 'level' },
      { value: 'down_30', angle: 30, description: 'looking down, chin dropped' },
    ],
  });
  qs.push({
    name: 'head_yaw', path: 'head.yaw', instructions: "HEAD turn relative to the torso (the figure's own left/right).",
    bins: [
      { value: 'right_m45', angle: -45, description: "turned toward the figure's own right" },
      { value: 'center_0', angle: 0, description: 'facing the same way as the chest' },
      { value: 'left_45', angle: 45, description: "turned toward the figure's own left" },
    ],
  });
  return qs;
}

export function decisionQuestions(qs: ParamQuestion[] = paramQuestions()): DecisionQuestion[] {
  return qs.map((q) => ({ type: 'choice', name: q.name, instructions: q.instructions, choices: q.bins.map((b) => ({ value: b.value, description: b.description })) }));
}

export interface BinEstimate { angle: number; confidence: number; top: string }

/**
 * Probability-weighted continuous angle from a bin distribution. Linear params: expectation. Circular params
 * (azimuths): direction of the probability-weighted sum of unit vectors. Confidence: 1 - (weighted circular or linear
 * spread / half the bin range), clamped to [0, 1]; a one-hot answer gives 1.
 */
export function binsToAngle(q: Pick<ParamQuestion, 'bins' | 'circular'>, probs: { value: string; probability: number }[]): BinEstimate {
  const ps = q.bins.map((b) => Math.max(0, probs.find((p) => p.value === b.value)?.probability ?? 0));
  const z = ps.reduce((a, x) => a + x, 0);
  if (!(z > 0)) return { angle: q.bins.find((b) => b.angle === 0)?.angle ?? q.bins[0].angle, confidence: 0, top: '' };
  const w = ps.map((p) => p / z);
  const top = q.bins[w.indexOf(Math.max(...w))].value;
  if (q.circular) {
    let sx = 0, sy = 0;
    q.bins.forEach((b, i) => {
      sx += w[i] * Math.cos((b.angle * Math.PI) / 180);
      sy += w[i] * Math.sin((b.angle * Math.PI) / 180);
    });
    const R = Math.hypot(sx, sy);
    return { angle: R > 1e-9 ? (Math.atan2(sy, sx) * 180) / Math.PI : 0, confidence: Math.min(1, Math.max(0, R)), top };
  }
  const mean = q.bins.reduce((a, b, i) => a + w[i] * b.angle, 0);
  const sd = Math.sqrt(q.bins.reduce((a, b, i) => a + w[i] * (b.angle - mean) ** 2, 0));
  const range = Math.max(...q.bins.map((b) => b.angle)) - Math.min(...q.bins.map((b) => b.angle));
  return { angle: mean, confidence: Math.min(1, Math.max(0, 1 - sd / (range / 2))), top };
}

export const NEUTRAL_PARAMS: PoseParams = {
  leftArm: { upperElev: 0, upperAz: 0, foreElev: 0, foreAz: 0 },
  rightArm: { upperElev: 0, upperAz: 0, foreElev: 0, foreAz: 0 },
  leftLeg: { thighFlex: 0, thighOut: 0, kneeFlex: 0 },
  rightLeg: { thighFlex: 0, thighOut: 0, kneeFlex: 0 },
  spine: { lean: 0, side: 0, twist: 0 },
  head: { pitch: 0, yaw: 0 },
};

/** Set a dotted path (e.g. "leftArm.upperElev") on a params object. */
export function setParam(p: PoseParams, path: string, v: number): void {
  const [a, b] = path.split('.');
  (p as unknown as Record<string, Record<string, number>>)[a][b] = v;
}
export function getParam(p: PoseParams, path: string): number {
  const [a, b] = path.split('.');
  return (p as unknown as Record<string, Record<string, number>>)[a][b];
}

/** Decisions answers (question name -> distribution) -> params + per-param confidence. */
export function answersToParams(answers: Record<string, { value: string; probability: number }[] | undefined>, qs: ParamQuestion[] = paramQuestions()): { params: PoseParams; confidence: Record<string, number>; top: Record<string, string> } {
  const params = structuredClone(NEUTRAL_PARAMS);
  const confidence: Record<string, number> = {};
  const top: Record<string, string> = {};
  for (const q of qs) {
    const a = answers[q.name];
    if (!a?.length) { confidence[q.name] = 0; continue; }
    const est = binsToAngle(q, a);
    setParam(params, q.path, est.angle);
    confidence[q.name] = est.confidence;
    top[q.name] = est.top;
  }
  return { params, confidence, top };
}

// ---------------------------------------------------------------------------------------------------------------
// Params -> joints
// ---------------------------------------------------------------------------------------------------------------

const rad = (d: number) => (d * Math.PI) / 180;

/** Unit direction in the chest frame of the LEFT arm (+X = character's left, +Y up, +Z forward). */
export function armDir(elev: number, az: number): [number, number, number] {
  const e = rad(Math.min(180, Math.max(0, elev)));
  const a = rad(az);
  return [Math.sin(e) * Math.sin(a), -Math.cos(e), Math.sin(e) * Math.cos(a)];
}

/**
 * Arm joints from directions given in the BODY frame (pelvis-aligned, i.e. how the arm points in the picture, not
 * relative to a bent chest): the directions are moved into the chest frame (undoing spine lean/twist), mirrored into
 * left-arm space for the right arm, solved with poses.ts leftArm, and mirrored back.
 */
export function armJoints(a: ArmParams, side: Side, chestWorld: Quaternion): Partial<Record<JointName, Euler>> {
  const sg = side === 'left' ? 1 : -1;
  const inv = chestWorld.clone().invert();
  const toLeftSpace = (d: [number, number, number]): [number, number, number] => {
    const v = new Vector3(sg * d[0], d[1], d[2]).applyQuaternion(inv);
    return [sg * v.x, v.y, v.z];
  };
  const j = leftArm(toLeftSpace(armDir(a.upperElev, a.upperAz)), toLeftSpace(armDir(a.foreElev, a.foreAz)));
  return side === 'left' ? j : mirrorJoints(j);
}

export function paramsToJoints(p: PoseParams): Record<JointName, Euler> {
  const out = restJoints();
  for (const [s, leg] of [['l', p.leftLeg], ['r', p.rightLeg]] as const) {
    const sg = s === 'l' ? 1 : -1;
    const hipX = -leg.thighFlex;
    const knee = Math.max(0, leg.kneeFlex);
    out[`${s}_hip`] = [hipX, 0, sg * Math.max(0, leg.thighOut)];
    out[`${s}_knee`] = [knee, 0, 0];
    // keep the foot roughly level (as poses.ts leg() does), within ankle limits
    out[`${s}_ankle`] = [-(hipX + knee), 0, -sg * Math.max(0, leg.thighOut)];
  }
  const L = p.spine.lean;
  const spineX = L >= 0 ? Math.min(50, 0.7 * L) : Math.max(-25, 0.55 * L);
  out.spine = [spineX, 0.4 * p.spine.twist, 0.5 * p.spine.side];
  out.chest = [L - spineX, 0.6 * p.spine.twist, 0.5 * p.spine.side];
  out.neck = [0.4 * p.head.pitch, 0.45 * p.head.yaw, 0];
  out.head = [0.6 * p.head.pitch, 0.55 * p.head.yaw, 0];
  for (const j of JOINTS) out[j] = clampEuler(j, out[j]);
  const chestWorld = fkFull(out, { x: 0, y: 0, z: 0, yaw: 0 }).rot.chest;
  Object.assign(out, armJoints(p.leftArm, 'left', chestWorld), armJoints(p.rightArm, 'right', chestWorld));
  for (const j of JOINTS) out[j] = clampEuler(j, out[j]);
  return out;
}

/** Inverse of the arm/leg/spine/head parametrization, measured on a known pose (for evaluation and tests). */
export function jointsToParams(joints: Record<JointName, Euler>): PoseParams {
  const { pos, rot } = fkFull(joints, { x: 0, y: 0, z: 0, yaw: 0 });
  // body frame = gravity-aligned, facing the pelvis yaw (a tilted pelvis must not tilt the measured arm directions:
  // arms hanging in a bow point DOWN, not forward)
  const left = new Vector3(1, 0, 0).applyQuaternion(rot.hips);
  const yaw = Math.atan2(-left.z, left.x);
  const toBody = (v: Vector3) => v.applyAxisAngle(new Vector3(0, 1, 0), -yaw);
  const elevAz = (d: Vector3, sg: number) => {
    const n = d.clone().normalize();
    const elev = (Math.acos(Math.max(-1, Math.min(1, -n.y))) * 180) / Math.PI;
    const az = Math.hypot(n.x, n.z) > 1e-6 ? (Math.atan2(sg * n.x, n.z) * 180) / Math.PI : 0;
    return { elev, az };
  };
  const arm = (s: 'l' | 'r'): ArmParams => {
    const sg = s === 'l' ? 1 : -1;
    const u = elevAz(toBody(pos[`${s}_elbow`].clone().sub(pos[`${s}_shoulder`])), sg);
    const f = elevAz(toBody(pos[`${s}_wrist`].clone().sub(pos[`${s}_elbow`])), sg);
    return { upperElev: u.elev, upperAz: u.az, foreElev: f.elev, foreAz: f.az };
  };
  const leg = (s: 'l' | 'r'): LegParams => ({ thighFlex: -joints[`${s}_hip`][0], thighOut: Math.abs(joints[`${s}_hip`][2]), kneeFlex: joints[`${s}_knee`][0] });
  return {
    leftArm: arm('l'), rightArm: arm('r'), leftLeg: leg('l'), rightLeg: leg('r'),
    spine: { lean: joints.spine[0] + joints.chest[0], side: joints.spine[2] + joints.chest[2], twist: joints.spine[1] + joints.chest[1] },
    head: { pitch: joints.neck[0] + joints.head[0], yaw: joints.neck[1] + joints.head[1] },
  };
}
