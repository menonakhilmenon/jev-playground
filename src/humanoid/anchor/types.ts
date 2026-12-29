// Signature-move anchoring (docs/anchor.md): types shared by detection, move cards, the anchored script writer, the
// reference-aware judge and the dashboard. Plain JSON, browser-safe (no Node imports).
import type { BodyPart, Euler, JointName, OverheadCircle } from '../types.js';

export const MOVE_CLASSES = ['dance', 'celebration', 'sports', 'iconic_pose', 'gesture'] as const;
export type MoveClass = (typeof MOVE_CLASSES)[number];

/** One key pose of a move, in precise body terms (character's own left/right). */
export interface KeyPose {
  /** Short slug, unique within the card ("reins", "lasso", "y"). */
  id: string;
  /** Human name ("horse-riding reins"). */
  name: string;
  /** Per part: angles / relations ("right arm straight up, palm forward"); "neutral" when the part does nothing special. */
  body: Record<BodyPart, string>;
  /** One sentence, the whole pose (used for reference images and judge questions). */
  summary: string;
  /**
   * Reviewed seed cards only: exact joints per part (anatomically feasible by construction, docs/anatomy.md). Staging
   * uses them as is instead of solving the part from its text.
   */
  joints?: Partial<Record<BodyPart, Partial<Record<JointName, Euler>>>>;
}

/** A repeated A <-> B alternation that carries the move's rhythm (staged with BeatDecision.alternate). */
export interface CardCycle {
  /** Key pose ids of the two phases. */
  a: string;
  b: string;
  /** A -> B -> A cycles in one pass of the move. */
  count: number;
  /** One A -> B -> A cycle, ms. */
  periodMs: number;
  /** Knee bounce on each pass, degrees (0 = none). */
  bounce: number;
  /** What repeats, in words. */
  note: string;
  /** An arm twirls a parametric overhead circle (lasso) during the cycle, one loop per cycle (cycles.ts). */
  circle?: OverheadCircle;
}

/**
 * Dance mode on a beat grid (docs/dance.md): how a dance card plays when its beats are anchored. Optional: a dance card
 * without it gets the defaults (a knee pulse on every count, key poses 2 counts each, cycles from their periodMs).
 */
export interface CardDance {
  /** Footwork pattern on the grid (anatomy/footwork.ts), e.g. Gangnam's hop-step "L l R r" on half counts. */
  footwork?: { pattern: string; unit: number; dip?: number; shift?: number; lift?: number; out?: number; heel?: number; heelPop?: boolean; hop?: number; pump?: number; groove?: string; grooveParts?: 'both' | 'bounce' | 'shift' };
  /**
   * 'pattern': the legs come from the footwork on a symmetric flat stance taken from the first key pose (a gallop);
   * 'poses' (default): the legs follow the key poses (and their A/B alternation) with the footwork's dip / shift on top.
   */
  legs?: 'pattern' | 'poses';
  /** Counts per phase by key pose id (a phase = an anchored beat staging that key, with its cycle). */
  phaseCounts?: Record<string, number>;
  /** Counts per key pose without a cycle (default 2). */
  keyCounts?: number;
  /** Counts per A -> B -> A cycle (default: the cycle's periodMs snapped to the grid). */
  cycleCounts?: number;
  /** Counts per overhead-circle loop (default: cycleCounts). */
  circleCounts?: number;
  /**
   * Passes of the card's `sequence` a run plays when the script stages it once (the YMCA chorus spells Y-M-C-A twice;
   * default 1). Only a run whose phases are exactly one pass of the sequence is repeated.
   */
  repeats?: number;
  /**
   * Interlude between repeated passes: a key pose of the card (its reviewed joints) for `counts` (a clap). With `open`
   * (arm joints laid over the key pose: the hands apart) it is a rhythmic clap: the key pose on every `every` counts
   * (default 1), `open` on the 'and' between (docs/dance.md "Claps on the count").
   */
  between?: { key: string; counts: number; open?: Partial<Record<JointName, Euler>>; every?: number };
  /** 'rest': the run always closes back to the rest pose (arms down, feet in; two counts), as a returnToRest beat would. */
  ending?: 'rest';
}

export interface MoveRhythm {
  /** Typical tempo of the music / move, beats per minute; null for a held pose. */
  bpm: number | null;
  /** Counts in words ("8 counts: 4 gallop steps, then 4 lasso steps"). */
  counts: string;
  /** What repeats and how often. */
  repeats: string;
}

/** The canonical description of a named move: what it must look like. */
export interface MoveCard {
  /** Stable slug ("gangnam_style"). */
  id: string;
  name: string;
  aliases: string[];
  class: MoveClass;
  /** One or two sentences: the move as a whole. */
  summary: string;
  keyPoses: KeyPose[];
  /** Order the key poses are performed in (key ids; may repeat). */
  sequence: string[];
  rhythm: MoveRhythm;
  /** Pose-pair cycles (empty for a held pose). */
  cycles: CardCycle[];
  /** Footwork in words ("small hops alternating feet, knees bent, like riding a horse"). */
  footwork: string;
  /** What makes it recognisable: 2-5 visible features, each checkable on a frame. */
  defining: string[];
  /** Common mistakes to avoid. */
  mistakes: string[];
  /** 'seed' = hand-reviewed seed in data/anchor/cards; 'llm' = written on demand by the card writer. */
  source: 'seed' | 'llm';
  /** Card format version. */
  v: number;
  /** Notes from review (seed cards). */
  reviewNote?: string;
  /** Dance mode on a beat grid (docs/dance.md); absent = defaults for a dance card with a bpm. */
  dance?: CardDance;
  /** An LLM card written with the iconic-version note (card.ts ICONIC_CARD_NOTE); with HUMANOID_ICONIC_CARD on, an LLM
   *  card without it is written again. */
  iconic?: boolean;
}

/** What the detector found in a prompt. */
export interface MoveDetection {
  /** P(the prompt names a specific known move). */
  pNamed: number;
  moveClass: MoveClass | 'none';
  /** Catalog id, 'other' (named but not in the catalog) or 'none'. */
  moveId: string;
  /** Keyword match in the catalog (prefilter / fallback). */
  keyword?: string;
  /** Detected = named and a card id is known (or 'other'). */
  detected: boolean;
  via: 'decisions' | 'keyword' | 'cache' | 'off';
  latencyMs: number;
  costUsd: number;
  error?: string;
}

/** Per script beat: which key pose of the card it stages, and the B phase of a cycle if it is one. */
export interface BeatAnchor { key: string | null; cycle: string | null }

export interface AnchorValidation {
  /** Per defining feature: P(the script stages it). */
  features: { text: string; p: number }[];
  /** Per common mistake: P(the script makes it). */
  mistakes: { text: string; p: number }[];
  /** P(the key poses appear in the card's order). */
  order?: number;
  score: number;
  pass: boolean;
  repaired: boolean;
  /** Validation of the first draft when it was repaired. */
  before?: { score: number; pass: boolean; problems?: string[] };
  /** The draft failed but was kept without a rewrite (anchor.ts retryWorthIt). */
  noRetry?: true;
  problems: string[];
}

/**
 * The anchor carried on the plan (BeatPlan & { anchor }), so it travels with the decision to the client, the judge,
 * self-correct and revise. Absent = the prompt names no known move (or anchoring is off).
 */
export interface PlanAnchor {
  card: MoveCard;
  detection: MoveDetection;
  /** Script beat i -> card key pose (and cycle B phase). */
  beats: BeatAnchor[];
  validation?: AnchorValidation;
  latencyMs: { detect: number; card: number; validate: number; total: number };
  /** Card came from the cache (seed or earlier write). */
  cardCached: boolean;
  costUsd: number;
  /** Cycles staged from the card (beat index -> note). */
  staged?: { beat: number; note: string }[];
  /** Re-anchored by feedback (revise): how many times. */
  reanchored?: number;
}

/** Result of the reference-aware check ("does the clip look like the real move?"). */
export interface MoveReferenceResult {
  cardId: string;
  name: string;
  /** P(the clip shows the move, recognisably), the headline. */
  p: number;
  /** Per defining feature. */
  features: { text: string; p: number }[];
  /** Combined: 0.5 x overall + 0.5 x mean feature. */
  score: number;
  pass: boolean;
  latencyMs: number;
  costUsd: number;
}

/** Read the anchor off a plan (it is an additive field, not part of BeatPlan's declared type). */
export function planAnchor(plan: unknown): PlanAnchor | undefined {
  const a = (plan as { anchor?: PlanAnchor } | undefined)?.anchor;
  return a && typeof a === 'object' && a.card && Array.isArray(a.card.keyPoses) ? a : undefined;
}
