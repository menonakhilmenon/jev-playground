// Shared contracts for the humanoid pipeline.
// Text prompt -> (System 2) beat planner -> (System 1) Decisions API picks per-part poses, tempo, easing
// -> (System 0) compiler builds joint keyframes with constraints -> Three.js renders -> judge scores -> learner.
import type { CheckResult, DecisionSource, OptionProb, Tier2Result, Tier3Result } from '../types.js';
import type { SegmentChoice } from './motionlib/types.js';
import type { TimelineDecision, TimelineScript } from './timeline/types.js';
import type { SecondaryDecision } from './secondary/params.js';
import type { CouplingRequest } from './coupling/params.js';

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

/**
 * Locomotion amount (Decisions choice questions, fixed option order). STEP_COUNTS: walking steps for a step_* root
 * move (b{i}__steps). TURN_ANGLES: degrees for a turn_* root move (b{i}__turn). Absent on a BeatDecision = legacy
 * behaviour (one 0.35 m step, a 90 degree turn).
 */
export const STEP_COUNTS = ['1', '2', '4', '6', '8'] as const;
export const TURN_ANGLES = ['45', '90', '180'] as const;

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

export interface BeatPlan {
  prompt: string;
  beats: Beat[];
  source: 'llm' | 'rules';
  latencyMs: number;
  costUsd?: number;
  /** Director's script (planner 'script'): script.beats[i] directs beats[i]. Absent on the phrase-only path. */
  script?: AnimationScript;
  /** Personality the user typed or picked (e.g. "a shy kid"); the writer casts it and System 1 reads it. */
  userPersonality?: string;
  /** Script writer mode that wrote plan.script ('fast' | 'quality'), and its writer calls (2 with the revise pass). */
  scriptWriter?: { mode: string; calls: number };
  /** Per-run variation seed for the liveliness layer (uint32); the decision provider draws one when absent. */
  seed?: number;
  /**
   * Decision structure (docs/tree.md): 'tree' = after the flat request, the Decisions API re-decides the body-part
   * poses down the kinematic tree (parent-conditioned), then siblings, then conflicts. Absent = flat (one request).
   */
  decisionTree?: 'tree';
  /**
   * Staging / blocking notes an LLM wrote before the decision model picks (docs/pipeline.md, eval-only): appended to the
   * decision state. Absent = the state is unchanged.
   */
  staging?: string;
}

// ---------- Animation script (System 2 acting notes, consumed by System 1 and System 0) ----------
/** Body part that initiates a movement (drives the overlap lag chain). */
export const LEAD_PARTS = ['hips', 'chest', 'head', 'right_arm', 'left_arm'] as const;
export type LeadPart = (typeof LEAD_PARTS)[number];
export const ANTICIPATIONS = ['none', 'small', 'big'] as const;
export type Anticipation = (typeof ANTICIPATIONS)[number];
export const ACCENTS = ['snappy', 'soft'] as const;
export type Accent = (typeof ACCENTS)[number];

/** One beat of an animator's acting script: what happens, why, when, and a concrete direction per body part. */
export interface BeatScript {
  action: string;                             // short present-tense action, e.g. "waves goodbye"
  intent: string;                             // subtext / why, e.g. "warm farewell to a friend leaving"
  emotion: string | null;                     // beat-level emotion override (single lowercase word) or null
  startS: number;                             // seconds from clip start: the movement begins
  endS: number;                               // seconds: the movement arrives at its key pose (endS - startS = move time)
  holdS: number;                              // seconds the pose is held (or the gesture repeats) after endS
  body: Record<BodyPart, string>;             // per-part direction in natural language, or "hold" = not involved
  lead: LeadPart;                             // which part initiates the movement
  dominantHand: 'left' | 'right' | 'both' | 'none';
  anticipation: Anticipation;
  accent: Accent;
  gaze: string;                               // where the eyes/head aim, e.g. "at the viewer"
  weightShift: string;                        // e.g. "onto the left foot" or "none"
  secondary: string;                          // follow-through / secondary motion notes
  returnToRest: boolean;                      // gesture parts relax back to rest at the end of the beat
  /** How big each part's movement is, 0 (barely) .. 1 (full pose); schema v2 writers only. Absent = full. */
  intensity?: Partial<Record<BodyPart, number>>;
  /**
   * Structured handoff (schema v3) for the gaze / stance engine pass: where the eyes aim and where the weight goes in
   * this beat. Not read by System 0 yet. Older scripts: derive from the free text with direct/script.ts
   * gazeTargetOf / weightOf.
   */
  gazeTarget?: GazeTarget;
  weight?: WeightShift;
}

/** Gaze targets (docs/blandness-diagnosis.md step 2). */
export const GAZE_TARGETS = ['viewer', 'active_hand', 'action_direction', 'down', 'away_left', 'away_right', 'up', 'object'] as const;
export type GazeTarget = (typeof GAZE_TARGETS)[number];
/** Weight shift per beat (docs/blandness-diagnosis.md step 1). Sides are the character's own. */
export const WEIGHT_SHIFTS = ['none', 'left', 'right', 'forward', 'back'] as const;
export type WeightShift = (typeof WEIGHT_SHIFTS)[number];

export interface AnimationScript {
  /**
   * energy 0..1; style = age/style note. archetype/adjectives (personality pass): the specific character the writer
   * casts, e.g. "cocky teenage athlete" + ["swaggering", "loose", "showy"]; absent on scripts written before it.
   */
  character: { emotion: string; energy: number; style: string; archetype?: string; adjectives?: string[] };
  beats: BeatScript[];
  /** Validation/clamping notes from normalizeScript (what was fixed). */
  notes?: string[];
  /**
   * Layered per-part timeline (script format v4, docs/timeline.md): actions on per-part tracks with their own timing.
   * When present, `beats` are derived from it (the acting structure for the UI and the judges). Absent = beat script.
   */
  timeline?: TimelineScript;
}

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
  // ---- script path (planner 'script'); all optional, absent = phrase-path behaviour ----
  /** Part that initiates the beat's movement; drives the overlap lag chain (sample.ts overlapDelays). */
  lead?: LeadPart;
  /** Explicit cycle count for a cyclic pose's hold (wave/nod/beckon/march), from the script's direction. */
  cycles?: number;
  /** Target durations from the script (ms), already clamped to the timing-study ranges (compile.ts clamps again). */
  timing?: { moveMs?: number; holdMs?: number };
  /** After the hold, the beat's gesture parts (head/spine/arms, never legs) move back to rest. */
  returnToRest?: boolean;
  /** Root motion: number of walking steps for a step_* root move (absent = one legacy 0.35 m step). */
  steps?: number;
  /** Root motion: turn angle in degrees (> 0) for a turn_* root move (absent = 90). */
  turnDeg?: number;
  /** Personality pass: a small accent/flourish on arrival (System 0 plays it as a style event), p = its probability. */
  flourish?: { kind: Flourish; p: number };
  /**
   * Script intensity per part, 0..1 (script BeatScript.intensity): System 0 plays that fraction of the pose's distance
   * from rest (compile.ts intensityFactor, never above the full pose). Absent = full poses.
   */
  intensity?: Partial<Record<BodyPart, number>>;
  /**
   * Liveliness pass (System 1 b{i}__gaze / b{i}__weight, from the script's gaze / weightShift): where the eyes and head
   * aim in this beat, and where the weight goes (hips lead). Absent = no gaze / weight layer for this beat.
   */
  gaze?: GazeTarget;
  weight?: WeightShift;
  /**
   * Self-correct pass (direct/selfcorrect.ts, docs/selfcorrect.md): part poses built from joint angles when no library
   * pose fits. poses[part] names one of these; System 0 registers them before compiling. Absent = library poses only.
   */
  customPoses?: CustomPartPose[];
  /**
   * Self-correct pass (cycles.ts): during the hold the beat alternates between its own pose (A) and pose B (the beat's
   * poses overridden by alternate.poses) `count` times, one A->B->A cycle per periodMs, with an optional knee bounce on
   * each pass (a dance step such as the Gangnam gallop). Absent = the usual hold.
   */
  alternate?: AlternateSpec;
  /**
   * Real-motion pass (docs/motionlib.md): a retrieved mocap segment this beat plays, with the decision model's
   * adaptations (speed, mirror, parts, amplitude). System 0 blends it in; absent = the pose path (unchanged).
   */
  segment?: SegmentChoice;
  /**
   * Dance mode (docs/dance.md): the beat is danced on a beat grid. Card staging sets the decision model's energy for an
   * anchored dance beat (the tempo comes from the card); a script beat that dances without a card gets bpm from the
   * decision model. Absent = acting timing (or the card's defaults on an anchored dance beat).
   */
  dance?: { bpm?: number; energy?: DanceEnergy };
}

/** Dance energy (decision model, fixed option order): the size of the accents (knee dips, chest pops, footwork). */
export const DANCE_ENERGIES = ['low', 'medium', 'high'] as const;
export type DanceEnergy = (typeof DANCE_ENERGIES)[number];
/** Tempo options for a script beat that dances without a move card (fixed option order); 'none' = not a dance. */
export const DANCE_TEMPOS = { none: 0, slow: 96, medium: 112, fast: 128 } as const;

/** A part pose defined by joint angles (self-correct custom pose); name is unique (content-hashed). */
export interface CustomPartPose extends PartPose {
  /** How it was made: 'custom' (angle bins from the text direction) or 'reference' (extracted from a generated image). */
  source?: 'custom' | 'reference';
}

/** A repeated pose-pair cycle within one beat (see BeatDecision.alternate). */
export interface AlternateSpec {
  /** Pose B per part (library or custom names); parts not listed keep pose A. */
  poses: Partial<Record<BodyPart, string>>;
  /** Number of A->B->A cycles (1..8). */
  count: number;
  /** Duration of one A->B->A cycle (ms). */
  periodMs: number;
  /** Extra knee bend (degrees) at each pass between A and B: the bounce. 0 = none. */
  bounce?: number;
  /**
   * An arm traces a parametric overhead circle during the alternation (cycles.ts overheadCircleArm): upper arm near
   * vertical, elbow bent, the hand looping horizontally above the head, one loop per period (the Gangnam lasso).
   * The arm's pose A / B are ignored while it circles. Absent = no circle.
   */
  circle?: OverheadCircle;
  /** Staged from a move card (anchor/stage.ts): self-correct does not rebuild it (docs/anchor.md). */
  fromCard?: boolean;
}

export const CIRCLE_SIZES = ['small', 'medium', 'big'] as const;
export type CircleSize = (typeof CIRCLE_SIZES)[number];
/** A parametric overhead circle (lasso) for one arm (see AlternateSpec.circle). */
export interface OverheadCircle extends CircleShape {
  arm: 'left_arm' | 'right_arm';
}
/** Which joints carry an overhead circle (cycles.ts): the shoulder cone, a mix with elbow flexion, or mostly the forearm. */
export const CIRCLE_CARRIERS = ['shoulder', 'mixed', 'forearm'] as const;
export type CircleCarrier = (typeof CIRCLE_CARRIERS)[number];
/**
 * Shape of an overhead circle (docs/structural.md). Every field is optional: `size` picks a default radius, the rest
 * override it (the structural `cycle` edit and card refinements set them).
 */
export interface CircleShape {
  /** Loop size; the hand-path radius is 15 / 19 / 23 cm unless `radius` is given. Default 'medium'. */
  size?: CircleSize;
  /** Hand-path radius (m, 0.04..0.26). */
  radius?: number;
  /** Loop centre above the shoulder (m, 0.30..0.50; lowered automatically when out of reach). */
  height?: number;
  /** Loop plane tilt (deg, + = the front of the loop lower, -30..30). */
  tilt?: number;
  /** Which joints carry the circle (default 'mixed'). */
  carrier?: CircleCarrier;
  /** Loop phase offset (0..1 of a loop) against the beat grid. */
  lead?: number;
}

// ---------- Liveliness (System 1 decides discrete intent; System 0 ./lively/ turns it into motion) ----------
/** Clip-level resting stance (sides are the character's own). */
export const STANCES = ['square', 'hip_out_left', 'hip_out_right', 'staggered', 'wide'] as const;
export type Stance = (typeof STANCES)[number];
/** How strongly a sad/tired/old emotion shows in the stock slump / look_down poses. */
export const EMOTION_INTENSITIES = ['subtle', 'clear', 'strong'] as const;
export type EmotionIntensity = (typeof EMOTION_INTENSITIES)[number];
/** Per-character head carriage (roll bias). */
export const HEAD_TILTS = ['level', 'slight', 'marked'] as const;
export type HeadTilt = (typeof HEAD_TILTS)[number];
/** Parametric wave (asked only when the script waves). */
export const WAVE_HEIGHTS = ['chest', 'shoulder', 'head', 'overhead'] as const;
export type WaveHeight = (typeof WAVE_HEIGHTS)[number];
export const WAVE_DRIVERS = ['shoulder', 'elbow', 'wrist'] as const;
export type WaveDriver = (typeof WAVE_DRIVERS)[number];
export const WAVE_ELBOWS = ['open', 'bent', 'sharp'] as const;
export type WaveElbow = (typeof WAVE_ELBOWS)[number];

/**
 * Liveliness profile (System 1 picks, per-run seed). Non-critical picks (stance, head tilt, wave style) are sampled
 * from the decision probabilities with the seed; semantic ones (gaze, weight, emotion intensity, wave height) take
 * the most probable option. System 0 output is deterministic given this object. Absent = no liveliness layer.
 */
export interface LivelyProfile {
  /** Per-run variation seed (uint32). Same decisions + same seed = the same clip. */
  seed: number;
  stance: Stance;
  intensity: EmotionIntensity;
  headTilt: HeadTilt;
  /** Present when the clip waves (the wave questions were asked). */
  wave?: { height: WaveHeight; driver: WaveDriver; elbow: WaveElbow };
  /** Full distribution per clip-level question (l__stance, l__intensity, ...). */
  probabilities: Record<string, OptionProb[]>;
  /** Question names whose pick was sampled from the distribution (the rest are the most probable option). */
  sampled: string[];
}

// ---------- Personality (System 1 decides a profile; System 0 applies it, see ./personality/) ----------
/** Style knobs, each a Decisions choice question with this fixed option order (ordinal knobs low -> high). */
export const PERSONALITY_KNOBS = {
  energy: ['low', 'medium', 'high'],
  exaggeration: ['subtle', 'natural', 'broad'],
  tempo: ['slower', 'neutral', 'quicker'],
  posture: ['neutral', 'slumped', 'hunched', 'proud', 'loose'],
  symmetry: ['twinned', 'asymmetric'],
  arcs: ['straight', 'arced'],
  settle: ['soft', 'crisp', 'springy'],
  gesture_size: ['small', 'medium', 'large'],
  mannerism: ['none', 'fidget', 'head_tilt', 'weight_shift', 'hand_on_hip', 'shrug'],
} as const;
export type PersonalityKnob = keyof typeof PERSONALITY_KNOBS;
export const FLOURISHES = ['none', 'head_tilt', 'shrug', 'hand_flick', 'bounce', 'lean_in'] as const;
export type Flourish = (typeof FLOURISHES)[number];

export interface PersonalityProfile {
  /** Who the character is (from the script writer), e.g. "shy kid". */
  archetype: string;
  adjectives: string[];
  /** Chosen (most probable) option per knob. */
  knobs: Record<PersonalityKnob, string>;
  /** Full distribution per knob (fixed option order); System 0 uses probability-weighted values. */
  probabilities: Record<PersonalityKnob, OptionProb[]>;
  /** Where the knobs came from. */
  source: 'decisions_api' | 'preset' | 'default';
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
  /** Personality profile (script planner). Absent = no personality layer: System 0 output is exactly as before. */
  personality?: PersonalityProfile;
  /** Liveliness profile (stance, head tilt, wave style, per-run seed). Absent = no liveliness layer (System 0 as before). */
  lively?: LivelyProfile;
  /**
   * Layered per-part timeline decisions (docs/timeline.md): when present System 0 compiles per-track keyframes and
   * blends the layers; `beats` are a derived per-beat summary (UI, judges). Absent = the beat compiler (unchanged).
   */
  timeline?: TimelineDecision;
  /**
   * Secondary-motion layer (docs/secondary.md): follow-through / weight / overlap springs applied at sample time, per
   * acting beats and dance runs (preset name or parameter overrides). Absent = the measured defaults.
   */
  secondary?: SecondaryDecision;
  /**
   * Joint-angle coupling (docs/coupling.md): the mocap-learned coupling layer on the DOFs the decisions left free, and/or
   * the mocap overlap timing. 'on' / 'off' / a setting; absent = COUPLING_DEFAULT (coupling/params.ts).
   */
  coupling?: CouplingRequest;
  /**
   * Idle-layer strength for this decision (docs/pipeline.md; IDLE_STRENGTH in idle.ts when absent). The "lively idle"
   * opt-in sets IDLE_LIVELY. CompileOptions.idle overrides it.
   */
  idle?: number;
  /**
   * 100STYLE style-conditioned gait and idle (docs/gait-style.md; request `gaitStyle`): style words pick measured
   * walk / idle statistics. Absent = the default, idle only (STYLE100_DEFAULT); false = off. CompileOptions.style100
   * overrides it.
   */
  gaitStyle?: import('./style100/style.js').Style100Options | false;
}

// ---------- Clip (System 0 output) ----------
export interface PoseKey {
  tMs: number;
  beatIndex: number;                          // -1 for the rest pose at t=0
  joints: Record<JointName, Euler>;           // full-body local rotations
  root: RootTransform;
  easing: string;                             // easing from this key to the next: linear|ease_in_out|ease_out|cubic-bezier(...)
  kind: 'pose' | 'anticipation' | 'overshoot' | 'hold' | 'rest';
  /** Personality arcs: Euler offset added on the way to the next key, scaled by sin(pi * eased progress) (0 at both keys). */
  arc?: Partial<Record<JointName, Euler>>;
  /** Shoulder elevation [left, right] in meters (a shrug, skeleton.ts shoulderOffset); absent = 0. */
  shoulders?: [number, number];
}

export interface HumanoidClip {
  id: string;
  prompt: string;
  durationMs: number;
  keys: PoseKey[];                            // sorted by tMs, first at 0
  /** Recorded motion (a real mocap take used as a reference): sampled as recorded, without the anatomy projection
   *  (docs/anatomy.md), so the realism baselines measure the real data. Generated clips never set it. */
  recorded?: boolean;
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
