// Motion library contracts (docs/motionlib.md). Browser-safe: types and small constants only.
import type { BodyPart } from '../types.js';

/** Frame rate of every stored track. */
export const TRACK_FPS = 30;

/** How a segment's feet relate to the floor. */
export const CONTACTS = ['planted', 'stepping', 'travel', 'airborne', 'low', 'seated'] as const;
export type Contact = (typeof CONTACTS)[number];

/** One labelled piece of real motion (0.5-4 s) cut from a retargeted mocap clip. */
export interface SegmentMeta {
  /** `${clip}@${startFrame}-${endFrame}` (stable for a given build). */
  id: string;
  /** Library clip id (eval clips keep their catalog id, e.g. bandai_bye_happy). */
  clip: string;
  source: 'bandai' | 'cmu';
  /** Bandai dataset (actor unknown per file) or CMU subject, for leakage exclusion. */
  performer: string;
  license: string;
  /** Action label: the clip's label, or 'idle' for a quiet stretch of it. */
  label: string;
  clipLabel: string;
  /** Style / emotion of the take (normal, happy, tired, ...). */
  style: string;
  /** Retrieval words: synonyms from the selection plus automatic motion tags (raise_right_hand, oscillating, bows, ...). */
  tags: string[];
  /** Short automatic description of what the body does (shown to the decision model). */
  description: string;
  /** Frames within the clip's track (TRACK_FPS). */
  startFrame: number;
  endFrame: number;
  durationMs: number;
  /** Body parts that visibly move. */
  parts: BodyPart[];
  /** Hand(s) doing the work (the most active arm; both when they move alike). */
  hand: 'left' | 'right' | 'both' | 'none';
  /** Repeated oscillation (a wave, a walk cycle, a nod). */
  cyclic: boolean;
  contact: Contact;
  /** Horizontal root travel (m) and net turn (deg, + = left) over the segment. */
  travelM: number;
  turnDeg: number;
  /** Mean body-frame speed of wrists/ankles/head (m/s). */
  energy: number;
  /** The pose at the start/end is close to standing at rest (arms down, trunk upright, standing). */
  startsRest: boolean;
  endsRest: boolean;
  /** 'atomic' = between two speed minima; 'phrase' = 2-3 consecutive atomic segments. */
  kind: 'atomic' | 'phrase';
  /** The source clip is a mocap-eval catalog clip (its prompt is a scorecard reference). */
  inCatalog: boolean;
  /** The take's leg channels are dead (one leg all-zero in the source): only its upper body may be played. */
  upperOnly?: boolean;
}

/** A clip's stored frames: per frame 17 joints x [x,y,z] deg then root [x, y, z, yaw]; frame k = clip frame start + k. */
export interface ClipTrack { clip: string; fps: number; start: number; frames: number[][] }

export interface MotionLibIndex {
  version: number;
  builtAt: string;
  fps: number;
  clips: Array<{ id: string; source: string; file: string; label: string; style: string; description: string; performer: string; license: string; durationMs: number; inCatalog: boolean }>;
  segments: SegmentMeta[];
}

/** Adaptations the decision model picks (fixed option order). */
export const SEG_SPEEDS = ['0.75', '1', '1.25'] as const;
export const SEG_MIRRORS = ['no', 'yes'] as const;
export const SEG_PARTS = ['whole_body', 'upper_body', 'one_arm'] as const;
export type SegParts = (typeof SEG_PARTS)[number];
export const SEG_AMPS = ['0.8', '1', '1.2'] as const;

/**
 * BeatDecision.segment: the real-motion segment a beat plays (System 1 picked it; System 0 adapts and blends it).
 * `frames` is the raw (unadapted) window of the source track, so the compiler stays pure and needs no library.
 */
export interface SegmentChoice {
  id: string;
  clip: string;
  label: string;
  style: string;
  description: string;
  source: string;
  license: string;
  /** Probability the decision model gave this candidate. */
  p: number;
  /** Adaptations. speed: playback rate (1.25 = faster); amplitude: scale of the upper-body motion around rest. */
  speed: number;
  mirror: boolean;
  parts: SegParts;
  amplitude: number;
  /** For parts 'one_arm': which arm of the character plays it (after mirroring). */
  arm?: 'left' | 'right';
  fps: number;
  frames: number[][];
  /** Why code changed the model's adaptation picks (hand / locomotion consistency rules). */
  notes?: string[];
}
