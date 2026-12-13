// Layered per-part timeline (improvement #11, docs/timeline.md): the script format v4 and its decisions.
//
// A timeline has one lane ("track") per body part. Every track holds its own actions with their own start/end times
// (0.1 s resolution); actions on DIFFERENT tracks overlap freely (keep walking while waving, glance mid-gesture, the arm
// finishes its follow-through while the spine starts the next action), actions on ONE track are sequential. Each action
// has implicit sub-moments: rise (move into its key pose) -> sustain (hold, or repeat `cycles` times) -> release (back
// to rest unless `hold`, or straight into the track's next action). "Beats" stay as the acting structure (labels,
// moments) for the UI and the judges; every action links to one beat.
//
// Track names are the BodyPart names: 'legs' is the root/legs lane (locomotion, stance changes, sit/kneel, weight
// shifts), 'spine', 'head' (head + gaze), 'left_arm', 'right_arm'. The always-on base layer (breathing, weight, idle)
// is not authored: the liveliness and idle layers play it under every clip.
import type { OptionProb } from '../../types.js';
import type { BeatEasing, BodyPart, CustomPartPose, GazeTarget, RootMove, Tempo, WeightShift } from '../types.js';
import type { SegmentChoice } from '../motionlib/types.js';

/** Lanes in display order (top to bottom): legs/root, spine, head, left arm, right arm. */
export const TRACKS = ['legs', 'spine', 'head', 'left_arm', 'right_arm'] as const satisfies readonly BodyPart[];
export type TrackName = (typeof TRACKS)[number];
/** Short id prefix per track (action ids are e.g. "ra2" = the 2nd right-arm action). */
export const TRACK_PREFIX: Record<TrackName, string> = { legs: 'lg', spine: 'sp', head: 'hd', left_arm: 'la', right_arm: 'ra' };
export const TRACK_LABEL: Record<TrackName, string> = { legs: 'legs / root', spine: 'spine', head: 'head / gaze', left_arm: 'left arm', right_arm: 'right arm' };

export const ACTION_SIZES = ['small', 'medium', 'large'] as const;
export type ActionSize = (typeof ACTION_SIZES)[number];
/** Amplitude factor (fraction of the key pose's distance from rest) per size. Cyclic poses always play in full. */
export const SIZE_FACTOR: Record<ActionSize, number> = { small: 0.6, medium: 0.82, large: 1 };

/** One action on one track (script side, seconds). */
export interface TimelineAction {
  /** Stable id within the script: TRACK_PREFIX + 1-based index on the track (ids are re-assigned by the normalizer). */
  id: string;
  track: TrackName;
  /** Seconds from the clip start (0.1 s resolution): the rise begins. */
  start: number;
  /** Seconds: the action is over (its pose is released, or handed to the track's next action). end > start. */
  end: number;
  /** What this part does, in plain words ("raise the right hand beside the head and wave from the elbow"). */
  action: string;
  /** Why (subtext), one short clause. */
  intent: string;
  size: ActionSize;
  easing: BeatEasing;
  /** Repeats of a repeating gesture (wave, nod, beckon, tap) during the sustain; 0 = none. */
  cycles: number;
  /** true = the pose stays after `end` (until the track's next action); false = it relaxes back to rest at `end`. */
  hold: boolean;
  /** Index of the acting beat this action belongs to. */
  beat: number;
}

/** One acting moment (beat) of a timeline: a label for the UI and the judges, with its span. */
export interface TimelineBeat {
  label: string;
  intent: string;
  emotion: string | null;
  start: number;
  end: number;
}

/** Script format v4: beats (the acting structure) + actions on per-part tracks. */
export interface TimelineScript {
  version: 4;
  beats: TimelineBeat[];
  actions: TimelineAction[];
  /** Normalizer notes (what was clamped or fixed). */
  notes?: string[];
}

// ---------------- decisions (System 1, per action) ----------------
export interface ActionDecision {
  id: string;
  track: TrackName;
  beat: number;
  /** Resolved timing (ms from the timeline origin), after the overlap rules (lead offsets, finish-before). */
  startMs: number;
  endMs: number;
  /** Part pose (library, custom or card pose name) for the action's key pose. */
  pose: string;
  /** Amplitude factor 0..1 (SIZE_FACTOR of the picked size). */
  size: number;
  easing: BeatEasing;
  tempo: Tempo;
  /** Explicit repeat count of a cyclic pose (absent = fill the sustain with whole periods). */
  cycles?: number;
  hold: boolean;
  /** legs track: root motion, its amount, and the weight shift. */
  root?: RootMove;
  steps?: number;
  turnDeg?: number;
  weight?: WeightShift;
  /** head track: where the eyes aim. */
  gaze?: GazeTarget;
  /** Min choice confidence over this action's questions. */
  confidence: number;
  probabilities: Record<string, OptionProb[]>;
  /** Self-correct / card staging: custom part poses this action uses (registered before compiling). */
  customPoses?: CustomPartPose[];
  /** Card cycle (anchored dance moves): alternate the key pose with pose B count times, one A->B->A per periodMs. */
  alternate?: { pose: string; count: number; periodMs: number; bounce?: number };
  /** Real-motion pass: a mocap segment played on this track's joints during the action. */
  segment?: SegmentChoice;
}

/** Overlap check between two concurrent actions on different tracks (a starts first, by start then track order). */
export interface OverlapDecision {
  a: string;
  b: string;
  /** P(the two can happen together). */
  together: number;
  /** Which action leads (moves first) when they start close together. */
  lead: 'a' | 'b' | 'together';
  /** Does one need to finish before the other starts? */
  order: 'free' | 'a_first' | 'b_first';
  /** How far (ms) b (or a) was moved by these rules. 0 = unchanged. */
  shiftMs: number;
}

export interface TimelineDecision {
  version: 4;
  actions: ActionDecision[];
  overlaps: OverlapDecision[];
}

/** Offset (ms) between the leading and the following action of an overlap pair that starts together. */
export const LEAD_OFFSET_MS = 160;
/** Two actions "start together" when their starts are within this (ms). */
export const TOGETHER_WINDOW_MS = 400;
/** Overlap allowed when one action must finish before the other (the follow-through of the first). */
export const FINISH_OVERLAP_MS = 150;
/** Max overlap pairs asked about per clip (3 questions each). */
export const MAX_OVERLAP_PAIRS = 6;
/** Script limits. */
export const TL_MAX_S = 12;
export const TL_MAX_ACTIONS_PER_TRACK = 6;
export const TL_MAX_ACTIONS = 16;
export const TL_MIN_ACTION_S = 0.3;
export const TL_MAX_BEATS = 6;

/** Floor of a head action's size factor (a glance must reach what it looks at). */
export const HEAD_MIN_SIZE = 0.9;

/** The track's rest pose (an action staged with it shows nothing by itself). */
export const TRACK_REST: Record<TrackName, string> = { legs: 'stand', spine: 'upright', head: 'neutral', left_arm: 'rest', right_arm: 'rest' };

/**
 * Ids of the actions that show on the body: a pose off the track's rest, travel, a weight shift, an alternation or a
 * real-motion segment, and not a plain continuation (the same pose and size as the track's previous action, which
 * holds or ends within 300 ms of this start). Pure.
 */
export function visibleActions(acts: readonly ActionDecision[]): Set<string> {
  const out = new Set<string>();
  for (const a of acts) {
    const shows = a.pose !== TRACK_REST[a.track] || (a.root ?? 'stay') !== 'stay' || !!a.alternate || (!!a.weight && a.weight !== 'none') || !!a.segment || (a.cycles ?? 0) > 0;
    if (!shows) continue;
    const prev = acts.filter((b) => b.track === a.track && b.startMs < a.startMs).sort((x, y) => y.startMs - x.startMs)[0];
    const cont = prev && prev.pose === a.pose && prev.size === a.size && (a.root ?? 'stay') === 'stay' && !a.alternate && (prev.hold || prev.endMs >= a.startMs - 300);
    if (!cont) out.add(a.id);
  }
  return out;
}
