// Pose library: named per-part poses (the Decisions API's choices) and their joint rotations.
// Axis conventions: see skeleton.ts. Arm poses are authored by direction (upper-arm direction +
// forearm direction in the chest frame) and converted to shoulder/elbow Eulers, so they read
// naturally and the elbow stays a pure hinge.

import { Matrix4, Quaternion, Vector3 } from 'three';
import { BODY_PARTS, type BeatDecision, type BodyPart, type Euler, type JointName, type PartPose } from './types.js';
import { DEG, quatToEuler } from './skeleton.js';
import { projectFeasible } from './anatomy/feasible.js';

/** Oscillation layered on a pose while a beat holds:
 *  value += bias + amplitude * wave(2π (t/period + phase)), wave = sin, or max(0, sin) for shape 'half'.
 *  Every cycle must be 0 at t = 0 so the hold starts exactly on the pose. */
export interface PoseCycle {
  joint: JointName;
  axis: 0 | 1 | 2;          // Euler component (0=x, 1=y, 2=z)
  amplitude: number;        // degrees, sign sets direction of the first half-cycle
  periodMs: number;
  phase?: number;           // fraction of a period, default 0
  /** 'sine' (default) or 'half' = max(0, sin): a one-sided pulse, e.g. lifting a knee then resting. */
  shape?: 'sine' | 'half';
  /** Constant added on top of the wave (degrees). */
  bias?: number;
}

export interface LibraryPose extends PartPose {
  cycle?: PoseCycle[];
  /** Legs only: the pose is airborne at its peak (root lifted by this many meters above grounded). */
  airborne?: number;
  /** Arms only: the pose lifts its shoulder girdle this many meters (a shrug; skeleton.ts shoulderOffset, compile.ts addShoulderLift). */
  shoulderLift?: number;
}

type Dir = [number, number, number];
const v = (d: Dir) => new Vector3(...d).normalize();

/**
 * Left-arm joints from directions in the chest frame (+X = character's left, +Y up, +Z forward).
 * upper: direction shoulder -> elbow; fore: direction elbow -> wrist. hint: bend side when straight.
 */
export function leftArm(upper: Dir, fore: Dir, wrist: Euler = [0, 0, 0], hint: Dir = [0, 0, 1]): Partial<Record<JointName, Euler>> {
  const d = v(upper);
  const f = v(fore);
  const flex = Math.acos(Math.max(-1, Math.min(1, d.dot(f)))) / DEG;
  let b = f.clone().sub(d.clone().multiplyScalar(f.dot(d)));
  if (b.length() < 1e-3) {
    const h = v(hint);
    b = h.sub(d.clone().multiplyScalar(h.dot(d)));
    if (b.length() < 1e-3) b = new Vector3(0, 1, 0).sub(d.clone().multiplyScalar(d.y));
  }
  b.normalize();
  const yAxis = d.clone().negate(); // local +Y points from elbow back to shoulder
  const xAxis = new Vector3().crossVectors(yAxis, b).normalize();
  const m = new Matrix4().makeBasis(xAxis, yAxis, b);
  const q = new Quaternion().setFromRotationMatrix(m);
  return { l_shoulder: quatToEuler(q), l_elbow: [-Math.round(flex * 10) / 10, 0, 0], l_wrist: wrist };
}

export function mirrorJointName(j: JointName): JointName {
  if (j.startsWith('l_')) return ('r_' + j.slice(2)) as JointName;
  if (j.startsWith('r_')) return ('l_' + j.slice(2)) as JointName;
  return j;
}

export function mirrorEuler(e: Euler): Euler {
  return [e[0], -e[1] + 0, -e[2] + 0];
}

export function mirrorJoints(joints: Partial<Record<JointName, Euler>>): Partial<Record<JointName, Euler>> {
  const out: Partial<Record<JointName, Euler>> = {};
  for (const [j, e] of Object.entries(joints) as [JointName, Euler][]) out[mirrorJointName(j)] = mirrorEuler(e);
  return out;
}

export function mirrorCycle(c: PoseCycle): PoseCycle {
  const k = c.axis === 0 ? 1 : -1;
  return { ...c, joint: mirrorJointName(c.joint), amplitude: k * c.amplitude, ...(c.bias !== undefined ? { bias: k * c.bias } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Arms (authored for the LEFT arm; right arm poses are mirrored, descriptions say "right").
// ---------------------------------------------------------------------------------------------
interface ArmDef { name: string; desc: string; joints: Partial<Record<JointName, Euler>>; cycle?: PoseCycle[]; shoulderLift?: number }

const ARM_DEFS: ArmDef[] = [
  { name: 'rest', desc: 'arm hangs relaxed at the side', joints: leftArm([0.13, -1, -0.02], [0.1, -1, 0.14]) },
  {
    name: 'wave',
    desc: 'hand raised beside the head, forearm waving side to side',
    joints: leftArm([1, 0.3, 0.12], [0.15, 1, 0.05], [0, 0, 0]),
    cycle: [{ joint: 'l_elbow', axis: 0, amplitude: 22, periodMs: 600 }], // real waves: median period 570-670 ms
  },
  { name: 'raise_overhead', desc: 'arm straight up above the head', joints: leftArm([0.3, 1, 0.05], [0.16, 1, 0.08], [0, 0, 0]) },
  { name: 'point_forward', desc: 'arm straight out in front at shoulder height, pointing', joints: leftArm([-0.05, 0.08, 1], [-0.05, 0.1, 1], [0, 0, 0], [0, 1, 0]) },
  // pointing off to one side / behind (docs/point.md): ~82 / ~150 deg from forward, anchored to the body by the compiler
  // (aim.ts levelAimedArms): a torso turn toward the target does not carry the arm past the shoulder line (arm_out_side
  // + twist did: ~125 deg, "reaching back")
  { name: 'point_side', desc: 'arm extended to the side, a bit forward, at shoulder height, pointing left / right', joints: leftArm([0.99, 0.1, 0.14], [0.99, 0.14, 0.14], [0, 0, 0], [0, 1, 0]) },
  { name: 'point_back', desc: 'arm swung behind the body at shoulder height, pointing backward (behind you)', joints: leftArm([0.5, 0.12, -0.866], [0.48, 0.16, -0.87], [0, 0, 0], [0, 1, 0]) },
  { name: 'reach_forward', desc: 'arm extended forward and low, reaching to grab', joints: leftArm([0.08, -0.55, 1], [0.05, -0.4, 1], [-25, 0, 0], [0, 1, 0]) },
  { name: 'hand_on_hip', desc: 'hand resting on the hip, elbow out to the side', joints: leftArm([0.75, -0.62, -0.15], [-0.8, -0.58, 0.12], [0, 0, 20]) },
  { name: 'cross_chest', desc: 'forearm folded across the chest', joints: leftArm([0.1, -0.85, 0.5], [-1, 0.22, 0.1]) },
  { name: 'cover_face', desc: 'hand covering the face', joints: leftArm([-0.05, -0.4, 0.9], [-0.35, 0.9, -0.3], [-20, 0, 0]) },
  { name: 'fist_pump', desc: 'bent arm thrust up in victory, fist above the head', joints: leftArm([0.55, 0.55, 0.25], [-0.05, 1, 0.1]) },
  // shrug: shoulder raised (shoulderLift, the rig's girdle channel), upper arm ~25 deg out, elbow ~95 deg, forearm out
  // and forward, palm turned up (wrist supinated); hands at lower-chest height (CMU 113_16, data/anchor/cards/shrug.json)
  { name: 'shrug', desc: 'shoulder raised, elbow at the side, forearm out, palm up, as in "I don\'t know"', joints: leftArm([0.26, -0.95, -0.08], [0.8, 0.2, 0.58], [15, 60, 0]), shoulderLift: 0.06 },
  { name: 'salute', desc: 'hand at the brow in a salute, elbow out', joints: leftArm([0.75, 0.05, 0.6], [-0.78, 0.6, -0.12], [0, 0, 0]) },
  {
    name: 'beckon',
    desc: 'forearm forward, palm up, curling in to say "come here"',
    joints: leftArm([0.12, -0.95, 0.3], [0.05, 0.15, 1], [-20, 0, 0]),
    cycle: [{ joint: 'l_elbow', axis: 0, amplitude: -18, periodMs: 650 }, { joint: 'l_wrist', axis: 0, amplitude: -25, periodMs: 650 }],
  },
  { name: 'swing_forward', desc: 'arm swung forward as when walking or running', joints: leftArm([0.08, -0.75, 0.66], [0.1, -0.35, 1]) },
  { name: 'swing_back', desc: 'arm swung back behind the body', joints: leftArm([0.1, -0.88, -0.48], [0.08, -0.95, -0.2]) },
  { name: 'arm_out_side', desc: 'arm straight out to the side at shoulder height', joints: leftArm([1, 0.04, 0], [1, 0.06, 0], [0, 0, 0], [0, 1, 0]) },
  // anatomy (docs/anatomy.md): elbow 146 deg (was 155, past the elbow's ~150)
  { name: 'hand_to_ear', desc: 'hand cupped behind the ear, listening', joints: leftArm([0.75, -0.25, 0.15], [-0.62, 0.78, -0.05]) },
  { name: 'clap', desc: 'hand in front of the chest meeting the other hand (pick on both arms)', joints: leftArm([0.0, -0.62, 0.78], [-0.72, 0.12, 0.68], [0, 0, 0]) },
  // hand-to-face touches (docs/handface.md): joint angles as solved onto an upright head (face-reach.ts); the compiler
  // re-solves the hand onto the face of each beat's actual head / trunk pose, and the head leans into the hand
  { name: 'hand_to_mouth', desc: 'hand over the mouth (a yawn, a gasp, "oops", shock, a secret, blowing a kiss)', joints: { l_shoulder: [-83, -34, -17], l_elbow: [-130, 0, 0], l_wrist: [70, 54, -40] } },
  { name: 'hand_on_chin', desc: 'hand on the chin, elbow down, thinking / pondering', joints: { l_shoulder: [-77, -49, -33], l_elbow: [-136, 0, 0], l_wrist: [-1, 42, 26] } },
  { name: 'hand_to_forehead', desc: 'palm on the forehead (a facepalm, "oh no", a headache, wiping the brow)', joints: { l_shoulder: [-113, -33, -3], l_elbow: [-108, 0, 0], l_wrist: [70, 60, -40] } },
  {
    name: 'scratch_head',
    desc: 'fingers scratching the side / top of the head, confused or puzzled',
    joints: { l_shoulder: [-95, -39, 76], l_elbow: [-118, 0, 0], l_wrist: [0, 0, 0] },
    // scratching: the hand rocks on its fingertips (~2.6 Hz), the fingertips stay on the scalp (face-reach.ts)
    cycle: [{ joint: 'l_wrist', axis: 0, amplitude: 14, periodMs: 380 }],
  },
];

// ---------------------------------------------------------------------------------------------
// Head (neck + head)
// ---------------------------------------------------------------------------------------------
const HEAD: Omit<LibraryPose, 'part'>[] = [
  { name: 'neutral', description: 'head level, looking straight ahead', joints: { neck: [0, 0, 0], head: [0, 0, 0] } },
  { name: 'look_up', description: 'chin raised, looking up at the sky', joints: { neck: [-15, 0, 0], head: [-25, 0, 0] } },
  { name: 'look_down', description: 'chin dropped, looking at the floor', joints: { neck: [14, 0, 0], head: [22, 0, 0] } },
  { name: 'look_left', description: "head turned to the character's left", joints: { neck: [0, 30, 0], head: [0, 35, 0] } },
  { name: 'look_right', description: "head turned to the character's right", joints: { neck: [0, -30, 0], head: [0, -35, 0] } },
  { name: 'tilt_left', description: 'head tilted toward the left shoulder, curious', joints: { neck: [0, 0, -10], head: [0, 0, -18] } },
  { name: 'tilt_right', description: 'head tilted toward the right shoulder, curious', joints: { neck: [0, 0, 10], head: [0, 0, 18] } },
  {
    name: 'nod',
    description: 'nodding yes, head bobbing up and down',
    joints: { neck: [5, 0, 0], head: [5, 0, 0] },
    cycle: [{ joint: 'head', axis: 0, amplitude: 16, periodMs: 480 }, { joint: 'neck', axis: 0, amplitude: 6, periodMs: 480 }],
  },
  {
    name: 'shake',
    description: 'shaking head no, turning side to side',
    joints: { neck: [0, 0, 0], head: [0, 0, 0] },
    cycle: [{ joint: 'head', axis: 1, amplitude: 28, periodMs: 440 }, { joint: 'neck', axis: 1, amplitude: 10, periodMs: 440 }],
  },
];

// ---------------------------------------------------------------------------------------------
// Spine (spine + chest)
// ---------------------------------------------------------------------------------------------
const SPINE: Omit<LibraryPose, 'part'>[] = [
  { name: 'upright', description: 'torso straight and relaxed', joints: { spine: [0, 0, 0], chest: [0, 0, 0] } },
  { name: 'lean_forward', description: 'torso leaning forward, eager', joints: { spine: [14, 0, 0], chest: [10, 0, 0] } },
  { name: 'lean_back', description: 'torso leaning back, surprised or relaxed', joints: { spine: [-12, 0, 0], chest: [-10, 0, 0] } },
  { name: 'slump', description: 'shoulders rounded and back hunched, tired or sad', joints: { spine: [5, 0, 0], chest: [20, 0, 0] } },
  { name: 'bow', description: 'deep polite bow from the waist', joints: { spine: [42, 0, 0], chest: [12, 0, 0] } },
  { name: 'twist_left', description: "upper body twisted toward the character's left", joints: { spine: [0, 15, 0], chest: [0, 22, 0] } },
  { name: 'twist_right', description: "upper body twisted toward the character's right", joints: { spine: [0, -15, 0], chest: [0, -22, 0] } },
  { name: 'side_bend_left', description: 'torso bending sideways to the left', joints: { spine: [0, 0, -12], chest: [0, 0, -14] } },
  { name: 'side_bend_right', description: 'torso bending sideways to the right', joints: { spine: [0, 0, 12], chest: [0, 0, 14] } },
  { name: 'proud_chest', description: 'chest puffed out, shoulders back, confident', joints: { spine: [-5, 0, 0], chest: [-14, 0, 0] } },
];

// ---------------------------------------------------------------------------------------------
// Legs (hips pelvis + both legs). Foot kept flat by ankle = -(hip + knee) unless noted.
// ---------------------------------------------------------------------------------------------
function leg(side: 'l' | 'r', hipX: number, knee: number, opts: { hipZ?: number; hipY?: number; ankle?: number; pelvis?: number } = {}) {
  const sgn = side === 'l' ? 1 : -1;
  const pelvis = opts.pelvis ?? 0;
  const ankle = opts.ankle ?? -(hipX + knee + pelvis);
  const hipZ = (opts.hipZ ?? 0) * sgn;
  return {
    [`${side}_hip`]: [hipX, (opts.hipY ?? 0) * sgn, hipZ],
    [`${side}_knee`]: [knee, 0, 0],
    [`${side}_ankle`]: [ankle, 0, -hipZ],
  } as Partial<Record<JointName, Euler>>;
}
const legs = (l: Partial<Record<JointName, Euler>>, r: Partial<Record<JointName, Euler>>, pelvis = 0) => ({ hips: [pelvis, 0, 0] as Euler, ...l, ...r });

const LEGS: Omit<LibraryPose, 'part'>[] = [
  { name: 'stand', description: 'standing naturally, feet under the hips', joints: legs(leg('l', 0, 2, { hipZ: 2 }), leg('r', 0, 2, { hipZ: 2 })) },
  { name: 'stand_wide', description: 'feet planted wide apart, steady stance', joints: legs(leg('l', 0, 3, { hipZ: 11 }), leg('r', 0, 3, { hipZ: 11 })) },
  { name: 'step_left_forward', description: 'left foot stepped forward, weight shifting', joints: legs(leg('l', -26, 12), leg('r', 14, 6, { ankle: -8 })) },
  { name: 'step_right_forward', description: 'right foot stepped forward, weight shifting', joints: legs(leg('l', 14, 6, { ankle: -8 }), leg('r', -26, 12)) },
  { name: 'crouch', description: 'knees bent in a half crouch, ready', joints: legs(leg('l', -55, 80, { hipZ: 5, pelvis: 12 }), leg('r', -55, 80, { hipZ: 5, pelvis: 12 }), 12), hipsDrop: 0.2 },
  { name: 'squat', description: 'deep squat, hips down near the heels', joints: legs(leg('l', -105, 135, { hipZ: 8, pelvis: 18, ankle: -40 }), leg('r', -105, 135, { hipZ: 8, pelvis: 18, ankle: -40 }), 18), hipsDrop: 0.5 },
  { name: 'kneel_left', description: 'down on the left knee, right foot planted in front', joints: legs(leg('l', 5, 95, { ankle: 40 }), leg('r', -88, 88)), hipsDrop: 0.4 },
  { name: 'kneel_right', description: 'down on the right knee, left foot planted in front', joints: legs(leg('l', -88, 88), leg('r', 5, 95, { ankle: 40 })), hipsDrop: 0.4 },
  { name: 'sit', description: 'sitting on the floor, legs stretched out in front', joints: legs(leg('l', -90, 10, { hipZ: 6, ankle: 0 }), leg('r', -90, 10, { hipZ: 6, ankle: 0 })), hipsDrop: 0.8 },
  { name: 'jump_tuck', description: 'airborne jump with knees pulled up', joints: legs(leg('l', -75, 110, { hipZ: 6, ankle: 20 }), leg('r', -75, 110, { hipZ: 6, ankle: 20 })), airborne: 0.42 },
  // anatomy (docs/anatomy.md): the rear hip extends 34 deg with the pelvis tipped 6 deg forward (was 40 with a level
  // pelvis, past the hip's ~40 at that abduction); the legs keep the same world geometry
  { name: 'lunge_left', description: 'deep lunge with the left leg forward', joints: legs(leg('l', -66, 62, { hipZ: 4, pelvis: 6 }), leg('r', 34, 5, { hipZ: 4, ankle: -40 }), 6), hipsDrop: 0.3 },
  { name: 'lunge_right', description: 'deep lunge with the right leg forward', joints: legs(leg('l', 34, 5, { hipZ: 4, ankle: -40 }), leg('r', -66, 62, { hipZ: 4, pelvis: 6 }), 6), hipsDrop: 0.3 },
  { name: 'tiptoe', description: 'up on the toes, heels raised', joints: legs(leg('l', 0, 0, { hipZ: 2, ankle: 38 }), leg('r', 0, 0, { hipZ: 2, ankle: 38 })) },
  { name: 'kick_right', description: 'right leg kicking forward high, standing on the left', joints: legs(leg('l', 0, 6, { hipZ: 1 }), leg('r', -78, 8, { ankle: 25 })) },
  {
    name: 'march',
    description: 'marching in place, knees lifting in turn',
    // pose = left knee up; the hold alternates left / right knee lifts (period = real march/walk gait cycle, ~1.17 s)
    joints: legs(leg('l', -55, 80), leg('r', 0, 3)),
    cycle: [
      { joint: 'l_hip', axis: 0, amplitude: -55, bias: 55, shape: 'half', periodMs: 1150, phase: 0.25 },
      { joint: 'l_knee', axis: 0, amplitude: 77, bias: -77, shape: 'half', periodMs: 1150, phase: 0.25 },
      { joint: 'l_ankle', axis: 0, amplitude: -22, bias: 22, shape: 'half', periodMs: 1150, phase: 0.25 },
      { joint: 'r_hip', axis: 0, amplitude: -55, shape: 'half', periodMs: 1150, phase: 0.75 },
      { joint: 'r_knee', axis: 0, amplitude: 77, shape: 'half', periodMs: 1150, phase: 0.75 },
      { joint: 'r_ankle', axis: 0, amplitude: -22, shape: 'half', periodMs: 1150, phase: 0.75 },
    ],
  },
];

function armPoses(): LibraryPose[] {
  const out: LibraryPose[] = [];
  for (const def of ARM_DEFS) {
    out.push({ name: def.name, part: 'left_arm', description: `left ${def.desc}`, joints: def.joints, cycle: def.cycle, ...(def.shoulderLift ? { shoulderLift: def.shoulderLift } : {}) });
  }
  for (const def of ARM_DEFS) {
    out.push({ name: def.name, part: 'right_arm', description: `right ${def.desc}`, joints: mirrorJoints(def.joints), cycle: def.cycle?.map(mirrorCycle), ...(def.shoulderLift ? { shoulderLift: def.shoulderLift } : {}) });
  }
  return out;
}

export const POSE_LIBRARY: LibraryPose[] = [
  ...HEAD.map((p) => ({ ...p, part: 'head' as const })),
  ...SPINE.map((p) => ({ ...p, part: 'spine' as const })),
  ...armPoses(),
  ...LEGS.map((p) => ({ ...p, part: 'legs' as const })),
];

/** Default ("do nothing special") pose name per part. */
export const DEFAULT_POSE: Record<BodyPart, string> = { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' };

/** Joints each part owns. */
export const PART_JOINTS: Record<BodyPart, JointName[]> = {
  head: ['neck', 'head'],
  spine: ['spine', 'chest'],
  left_arm: ['l_shoulder', 'l_elbow', 'l_wrist'],
  right_arm: ['r_shoulder', 'r_elbow', 'r_wrist'],
  legs: ['hips', 'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'],
};

const INDEX = new Map(POSE_LIBRARY.map((p) => [`${p.part}:${p.name}`, p]));

export function posesFor(part: BodyPart): LibraryPose[] {
  return POSE_LIBRARY.filter((p) => p.part === part);
}

/** Looks up a pose; returns undefined for unknown names. */
export function getPose(part: BodyPart, name: string): LibraryPose | undefined {
  return INDEX.get(`${part}:${name}`) ?? (CUSTOM.size ? customPose(part, name) : undefined);
}

// Self-correct custom poses (BeatDecision.customPoses, see custom-pose.ts): names are content-hashed, so this
// process-wide registry never maps one name to two poses. Empty unless a decision carries custom poses.
const CUSTOM = new Map<string, LibraryPose>();
export function registerCustomPose(p: PartPose): void {
  if (CUSTOM.has(p.name)) return;
  // anatomy (docs/anatomy.md): a part's ranges depend only on its own joints, so a custom pose is projected into the
  // feasible set once, here: decisions recorded before the anatomy layer (old solver output) play feasibly too
  const joints = projectFeasible(p.joints);
  CUSTOM.set(p.name, (joints === p.joints ? p : { ...p, joints }) as LibraryPose);
}
function customPose(part: BodyPart, name: string): LibraryPose | undefined {
  const p = CUSTOM.get(name);
  if (!p) return undefined;
  if (p.part === part) return p;
  // an arm pose used on the other arm (e.g. the "other hand" fast path): mirrored
  const arms = ['left_arm', 'right_arm'];
  return arms.includes(p.part) && arms.includes(part) ? { ...p, part, joints: mirrorJoints(p.joints) } : undefined;
}

/** Looks up a pose, falling back to the part's default pose for unknown names. */
export function getPoseOrDefault(part: BodyPart, name: string): LibraryPose {
  return getPose(part, name) ?? INDEX.get(`${part}:${DEFAULT_POSE[part]}`)!;
}

/** Name/part/description list for the decision model (one entry per pose per part). */
export function poseMeta(): { name: string; part: BodyPart; description: string; cyclic: boolean }[] {
  return POSE_LIBRARY.map((p) => ({ name: p.name, part: p.part, description: p.description, cyclic: !!p.cycle?.length }));
}

/**
 * Poses an uninvolved (inactive) part keeps from the previous beat: STANCES, not gestures. "Crosses arms, then taps a
 * foot" keeps the arms crossed and "sits down, then waves" stays seated, but a finished gesture or a gaze/twist aimed
 * at the previous action relaxes to rest (raised arms after a stretch, a twist after "turns left", looking down after
 * sitting). Cyclic, airborne and mid-stride poses are never held.
 */
export const HOLDABLE: Record<BodyPart, ReadonlySet<string>> = {
  head: new Set(),
  spine: new Set(['slump', 'proud_chest']),
  left_arm: new Set(['cross_chest', 'hand_on_hip']),
  right_arm: new Set(['cross_chest', 'hand_on_hip']),
  legs: new Set(['stand_wide', 'crouch', 'squat', 'kneel_left', 'kneel_right', 'sit', 'lunge_left', 'lunge_right', 'tiptoe']),
};
function holdable(part: BodyPart, name: string): string {
  return HOLDABLE[part].has(name) ? name : DEFAULT_POSE[part];
}

/** Parts a returnToRest beat relaxes (never the legs: a seated or kneeling character stays down). */
export const RETURN_PARTS: readonly BodyPart[] = ['head', 'spine', 'left_arm', 'right_arm'];
const UPPER_REST = Object.fromEntries(RETURN_PARTS.map((p) => [p, DEFAULT_POSE[p]])) as Partial<Record<BodyPart, string>>;

/** Legs poses with the hips well below standing height. */
const LOW_LEGS = new Set(['sit', 'kneel_left', 'kneel_right', 'squat', 'crouch']);

/**
 * Effective per-part pose names for each beat (sorted by beatIndex), honouring BeatDecision.active: an inactive part
 * holds its previous beat's effective pose if that is a stance (HOLDABLE), else relaxes to rest (first beat: rest). Exception:
 * when the legs change level (standing <-> sitting/kneeling/crouching) the head and spine follow their picks even if
 * inactive, because a level change re-poses the whole trunk (otherwise "sits down, then gets up" stands up still
 * looking at the seat). Parts with no `active` flag (or no `active` field at all) use the picked pose, i.e. exactly
 * the unmasked behaviour. A beat with `returnToRest` ends with its upper body (head, spine, arms) back at rest
 * (compile.ts adds the return move), so the next beat's inactive upper parts start from rest, not from a held stance.
 */
export function resolvePoses(beats: readonly BeatDecision[]): Record<BodyPart, string>[] {
  let prev: Record<BodyPart, string> = { ...DEFAULT_POSE };
  return [...beats].sort((a, b) => a.beatIndex - b.beatIndex).map((b) => {
    const out = {} as Record<BodyPart, string>;
    const legs = b.active?.legs === false ? holdable('legs', prev.legs) : b.poses.legs;
    const levelChange = LOW_LEGS.has(legs) !== LOW_LEGS.has(prev.legs);
    for (const part of BODY_PARTS) {
      const trunk = part === 'head' || part === 'spine';
      out[part] = b.active?.[part] === false && !(trunk && levelChange) ? holdable(part, prev[part]) : b.poses[part];
    }
    prev = b.returnToRest ? { ...out, ...UPPER_REST } : out;
    return out;
  });
}

export { BODY_PARTS };
