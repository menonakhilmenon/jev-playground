// Shared contracts for the humanoid pipeline.
// Text prompt -> (System 2) beat planner -> (System 1) Decisions API picks per-part poses, tempo, easing
// -> (System 0) compiler builds joint keyframes with constraints -> Three.js renders -> judge scores -> learner.
import type { CheckResult, DecisionSource, OptionProb, Tier2Result, Tier3Result } from '../types.js';

// ---------- Skeleton ----------
export const JOINTS = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'l_shoulder', 'l_elbow', 'l_wrist',
  'r_shoulder', 'r_elbow', 'r_wrist',
  'l_hip', 'l_knee', 'l_ankle',
  'r_hip', 'r_knee', 'r_ankle',
] as const;
export type JointName = (typeof JOINTS)[number];

/** Local joint rotation, degrees, applied in XYZ order relative to the bind (T-less "A" rest) pose. */
export type Euler = [number, number, number];

/** Character root transform. Units: meters, Y up, character faces +Z at yaw 0. */
export interface RootTransform { x: number; y: number; z: number; yaw: number }

// ---------- Pose library (System 0 data, System 1 options) ----------
export const BODY_PARTS = ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const;
export type BodyPart = (typeof BODY_PARTS)[number];

export interface PartPose {
  name: string;                               // snake_case, unique within its part; a Decisions choice value
  part: BodyPart;
  description: string;                        // short, concrete; shown to the decision model
  joints: Partial<Record<JointName, Euler>>;  // only joints this part owns
  hipsDrop?: number;                          // legs only: how far hips lower (m), e.g. crouch/sit
}

export const ROOT_MOVES = ['stay', 'step_forward', 'step_back', 'step_left', 'step_right', 'turn_left', 'turn_right', 'hop'] as const;
export type RootMove = (typeof ROOT_MOVES)[number];

export const TEMPOS = ['snappy', 'normal', 'slow'] as const;
export type Tempo = (typeof TEMPOS)[number];

export const EASINGS = ['linear', 'ease_in_out', 'ease_out', 'anticipate_overshoot'] as const;
export type BeatEasing = (typeof EASINGS)[number];

export const HOLDS = ['none', 'short', 'long'] as const;
export type Hold = (typeof HOLDS)[number];

// ---------- Planning (System 2, once per prompt) ----------
export interface Beat {
  index: number;
  phrase: string;      // e.g. "waves hello with right hand"
  emotion?: string;    // e.g. "tired", "excited"
}

export interface BeatPlan { prompt: string; beats: Beat[]; source: 'llm' | 'rules'; latencyMs: number; costUsd?: number }

// ---------- Decisions (System 1) ----------
export interface BeatDecision {
  beatIndex: number;
  poses: Record<BodyPart, string>;            // part -> PartPose.name
  root: RootMove;
  tempo: Tempo;
  easing: BeatEasing;
  hold: Hold;
  confidence: number;                         // min choice confidence for this beat
  probabilities: Record<string, OptionProb[]>; // question name -> distribution
  /** Body-part mask: false = the part is not involved and holds its previous pose. Absent part/field = active. */
  active?: Partial<Record<BodyPart, boolean>>;
  /** Which hand(s) perform the beat's manual gesture. */
  hand?: 'left' | 'right' | 'both' | 'none';
}

export interface SequenceDecision {
  prompt: string;
  plan: BeatPlan;
  beats: BeatDecision[];
  source: DecisionSource;
  confidence: number;                         // min across beats
  latencyMs: number;
  costUsd?: number;
  inputTokens?: number;
  escalated?: boolean;
  raw?: unknown;
}

// ---------- Clip (System 0 output) ----------
export interface PoseKey {
  tMs: number;
  beatIndex: number;                          // -1 for the rest pose at t=0
  joints: Record<JointName, Euler>;           // full-body local rotations
  root: RootTransform;
  easing: string;                             // easing from this key to the next: linear|ease_in_out|ease_out|cubic-bezier(...)
  kind: 'pose' | 'anticipation' | 'overshoot' | 'hold' | 'rest';
}

export interface HumanoidClip {
  id: string;
  prompt: string;
  durationMs: number;
  keys: PoseKey[];                            // sorted by tMs, first at 0
}

// ---------- Kinematic trace (for code checks and the judge) ----------
export type Vec3 = [number, number, number];
export interface JointSample { t: number; world: Record<JointName, Vec3>; root: RootTransform }
export interface JointTrace { clipId: string; samples: JointSample[] }

// ---------- Judging ----------
export interface HumanoidJudgeResult {
  clipId: string;
  tier1: CheckResult[];
  tier2?: Tier2Result[];
  tier3?: Tier3Result;
  reward: number;                             // 0..1
}

export interface HumanoidRun {
  prompt: string;
  decision: SequenceDecision;
  clip: HumanoidClip;
  judge?: HumanoidJudgeResult;
  ts: number;
}
