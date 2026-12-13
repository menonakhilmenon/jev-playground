// Actor-critic generation (docs/critic.md, docs/structural.md): shared contracts. Browser-safe (types and small constants only), so the
// dashboard can render rounds, critiques and edits.

/** Body part a critique or edit is about ('whole' = the whole body / clip, 'timing' = rhythm and timing). */
export const CRITIC_PARTS = ['head', 'spine', 'left_arm', 'right_arm', 'legs', 'whole', 'timing'] as const;
export type CriticPart = (typeof CRITIC_PARTS)[number];

export const CRITIC_NAMES = ['vision', 'decision', 'motion', 'user'] as const;
export type CriticName = (typeof CRITIC_NAMES)[number];

/** One localised note: when, which part, what is wrong, which way to fix it. */
export interface Critique {
  critic: CriticName;
  /** Time range in the clip (ms). */
  t0: number;
  t1: number;
  part: CriticPart;
  issue: string;
  /** Suggested direction in words ("raise the lasso hand above the head", "bounce deeper"). */
  direction: string;
  /** 0 (cosmetic) .. 1 (breaks the move). */
  severity: number;
  /** 0..1, how sure the critic is. */
  confidence: number;
  /** Stable id of the check that produced it (predicate name, feature name), for agreement statistics. */
  ref?: string;
}

// ---------------- the typed edit space ----------------

import type { CircleCarrier } from '../types.js';

/** Semantic pose parameters an edit can nudge (imagekeys/bins.ts PoseParams, degrees). */
export const ARM_PARAMS = ['upper_raise', 'upper_out', 'fore_raise', 'fore_out'] as const;
export const SPINE_PARAMS = ['lean', 'side', 'twist'] as const;
export const HEAD_PARAMS = ['pitch', 'yaw'] as const;
export type ArmParam = (typeof ARM_PARAMS)[number];
export type SpineParam = (typeof SPINE_PARAMS)[number];
export type HeadParam = (typeof HEAD_PARAMS)[number];
export type PoseParamName = ArmParam | SpineParam | HeadParam;

/** Which pose a pose edit changes: a move-card key pose (persisted as a card refinement), or a beat's pose. */
export interface PoseTarget { key?: string; beat?: number }

/** Secondary-motion knobs the critic may set (docs/secondary.md SecondaryParams; 'preset' picks a preset). */
export const SECONDARY_KNOBS = ['preset', 'inertia', 'bounceCoupling', 'lag', 'counterRotation', 'headLag', 'armMomentum', 'accentPop'] as const;
export type SecondaryKnob = (typeof SECONDARY_KNOBS)[number];
export type SecondaryParamsLike = Record<string, number | string | boolean>;

export type EditOp =
  /** Nudge one semantic pose parameter of a key pose / beat pose (deg), re-solved and projected into anatomy. */
  | { op: 'pose'; target: PoseTarget; part: 'left_arm' | 'right_arm' | 'spine' | 'head'; param: PoseParamName; delta: number }
  /** Leg stance of a key pose / beat pose in leg space (two-bone IK): width x scale, pelvis depth (m, + = lower), turn-out (deg). */
  | { op: 'legs'; target: PoseTarget; width?: number; depth?: number; turnout?: number }
  /** Dance footwork (card dance block): scales of the knee dip (bounce depth), free-foot lift, weight shift, and the heel raise (deg). */
  | { op: 'footwork'; dip?: number; lift?: number; shift?: number; heel?: number }
  /** Dance accent energy (chest pops, head bobs, dip scale). */
  | { op: 'energy'; level: 'low' | 'medium' | 'high' }
  /** Overhead circle (lasso): loop size and counts per loop. */
  | { op: 'circle'; size?: 'small' | 'medium' | 'big'; counts?: 1 | 2 | 4 }
  /** Grid timing: counts per A -> B -> A cycle (dance), or a beat's move / hold time scale (acting). */
  | { op: 'timing'; cycleCounts?: 1 | 2 | 4; beat?: number; moveScale?: number; holdScale?: number }
  /** Clip level: shift a part's motion later (+) or earlier (-) by ms in a window (overlap / follow-through / lag). */
  | { op: 'lag'; part: 'head' | 'spine' | 'left_arm' | 'right_arm'; ms: number; t0?: number; t1?: number }
  /** Clip level: scale a part's motion around its local (one-count / 0.5 s) mean in a window: bigger / smaller moves. */
  | { op: 'amplitude'; part: 'head' | 'spine' | 'left_arm' | 'right_arm'; scale: number; t0?: number; t1?: number }
  /** Clip level: hit sharpness on the grid (gamma time warp between counts): > 0 = arrive earlier and hold, < 0 = softer. */
  | { op: 'sharpness'; part: 'head' | 'spine' | 'left_arm' | 'right_arm' | 'upper'; amount: number; t0?: number; t1?: number }
  /** Clip level: an arm path via-point: a smooth bump of one arm parameter centred at t (ms) over widthMs. */
  | { op: 'via'; part: 'left_arm' | 'right_arm'; param: ArmParam; delta: number; t: number; widthMs: number }
  /** Clip level: a smooth timing offset of the whole body in a window (ms; early / late against the count). */
  | { op: 'shift'; ms: number; t0: number; t1: number }
  /** Follow-through / secondary motion (docs/secondary.md): one knob of the acting or dance setting (absolute value;
   *  for 'preset', 0..3 = off, subtle, natural, dancer). */
  | { op: 'secondary'; scope: 'acting' | 'dance'; knob: SecondaryKnob; value: number }
  // ---- structural edits (docs/structural.md): change what the move IS, not how much of it there is ----
  /** Rewrite one part of a card key pose (or a beat's pose) to absolute semantic targets (deg), solved + projected. */
  | { op: 'keypose'; target: PoseTarget; part: 'left_arm' | 'right_arm' | 'spine' | 'head'; params: Partial<Record<PoseParamName, number>> }
  /** Hand placement (IK reach): put a wrist at a torso-relative target (m) in a key pose / beat pose; 'both' = both
   *  hands (crossing when `side` < 0). Unset fields keep the current value. */
  | { op: 'reach'; target: PoseTarget; arm: 'left_arm' | 'right_arm' | 'both'; fwd?: number; height?: number; side?: number }
  /** Cycle shape of an overhead circle (lasso): hand-path radius (m), centre height above the shoulder (m), plane
   *  tilt (deg), which joints carry it, phase offset (0..1 loop). Unset fields keep the current value. */
  | { op: 'cycle'; radius?: number; height?: number; tilt?: number; carrier?: CircleCarrier; lead?: number }
  /** Gallop / footwork shape (dance card): absolute pelvis dip and hop (m), free-foot lift (m), hand pump (m), and the
   *  footwork pattern (tokens L l R r B b -). */
  | { op: 'gallop'; dip?: number; hop?: number; lift?: number; pump?: number; pattern?: string };

/** Structural ops (docs/structural.md): the critics check them like every other candidate. */
export const STRUCTURAL_OPS = ['keypose', 'reach', 'cycle', 'gallop'] as const;

export type EditKind = EditOp['op'];
/** Ops that act on the compiled (baked) clip; the rest change the decision / move card and recompile. */
export const CLIP_OPS: readonly EditKind[] = ['lag', 'amplitude', 'sharpness', 'via', 'shift'];

/** A proposed edit with where it came from. */
export interface EditProposal {
  id: string;
  ops: EditOp[];
  /** One line for the dashboard ("narrow the stance 15 %, raise the reins 10 deg"). */
  label: string;
  /** Prior / director rank score (higher first). */
  prior: number;
  /** Critique indices / refs it answers. */
  answers: string[];
  source: 'director' | 'rules' | 'learned';
}

// ---------------- scores and rounds ----------------

export interface CriticScores {
  /** Decision-model predicates (0..1). */
  decision?: number;
  /** Motion / reference critic (0..1). */
  motion?: number;
  /** The ensemble the loop optimises. */
  ensemble: number;
  /** Sub-scores for the dashboard. */
  parts: Record<string, number>;
}

export interface HeldOutResult {
  kind: 'video_abs' | 'astra_pair';
  /** video_abs: score of before / after (0..1). astra_pair: overall verdict ('after' | 'before' | 'tie'). */
  before?: number;
  after?: number;
  verdict?: 'after' | 'before' | 'tie';
  /** Not worse (the acceptance condition). */
  ok: boolean;
  detail?: Record<string, string | number>;
  latencyMs: number;
  costUsd: number;
}

export interface TriedEdit {
  proposal: EditProposal;
  scores?: CriticScores;
  /** Hard fails / infeasibility that rejected it before scoring. */
  invalid?: string;
  accepted: boolean;
  reason: string;
  /** Before / after frames (served URLs) at the edit's moment. */
  frames?: { before?: string; after?: string; t: number };
}

export interface CriticRound {
  n: number;
  critiques: Critique[];
  tried: TriedEdit[];
  scoresBefore: CriticScores;
  scoresAfter: CriticScores;
  heldOut?: HeldOutResult;
  accepted: boolean;
  latencyMs: number;
  costUsd: number;
}

export type CriticMode = 'fast' | 'quality';

export interface ActorCriticReport {
  mode: CriticMode;
  rounds: CriticRound[];
  initial: CriticScores;
  final: CriticScores;
  /** Accepted edits, in order. */
  accepted: EditProposal[];
  /** Refinements written for the next generation (card id, prompt class). */
  learned?: { cardId?: string; promptClass: string; refinement: boolean; priors: number };
  /** Refinements that were applied before round 1 (from earlier sessions). */
  applied?: string[];
  stopReason: string;
  latencyMs: number;
  costUsd: number;
  /** Agreement of the critics with each other and with the held-out judge (this run). */
  agreement?: Record<string, number>;
}

/** Request field `actorCritic` (absent = off). */
export interface ActorCriticRequest {
  mode?: CriticMode;
  rounds?: number;
  /** Time budget (ms) for the loop. */
  budgetMs?: number;
  /** Persist accepted edits as refinements (default true). */
  learn?: boolean;
  /** Apply stored refinements before the loop (default true). */
  useRefinements?: boolean;
  /** User feedback as another critic. */
  feedback?: string;
}

/** The decision carries its accepted clip-level edits so a recompile (revise, export) can replay them. */
export interface DecisionCriticField { clipOps: EditOp[]; secondary?: SecondaryParamsLike; report?: { mode: CriticMode; rounds: number; accepted: number } }
