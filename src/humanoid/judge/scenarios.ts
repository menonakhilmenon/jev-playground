// Canned judge fixtures (tests + live probe): decisions and synthetic traces for "waves hello" style prompts.
import type { BeatDecision, BodyPart, HumanoidClip, JointTrace, RootMove, SequenceDecision } from '../types.js';
import { POSES, type SynthKey, synthesize, type SynthPose } from './synth.js';

export interface BeatSpec { phrase: string; poses?: Partial<Record<BodyPart, string>>; root?: RootMove }

export interface Scenario { clip: HumanoidClip; trace: JointTrace; decision: SequenceDecision }

const DEFAULT: Record<BodyPart, string> = { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' };

export function makeDecision(prompt: string, beats: BeatSpec[]): SequenceDecision {
  const bd: BeatDecision[] = beats.map((b, i) => ({
    beatIndex: i,
    poses: { ...DEFAULT, ...b.poses },
    root: b.root ?? 'stay',
    tempo: 'normal',
    easing: 'ease_in_out',
    hold: 'short',
    confidence: 0.9,
    probabilities: {},
  }));
  return {
    prompt,
    plan: { prompt, beats: beats.map((b, i) => ({ index: i, phrase: b.phrase })), source: 'rules', latencyMs: 0 },
    beats: bd,
    source: 'rules',
    confidence: 0.9,
    latencyMs: 0,
  };
}

function scenario(id: string, prompt: string, beats: BeatSpec[], keys: SynthKey[], fps = 30): Scenario {
  return { ...synthesize(id, prompt, keys, fps), decision: makeDecision(prompt, beats) };
}

const P = POSES;
const waveKeys = (t0: number, b: number): SynthKey[] => [
  { tMs: t0 + 500, beatIndex: b, pose: P.waveUp },
  { tMs: t0 + 800, beatIndex: b, pose: P.waveOut },
  { tMs: t0 + 1100, beatIndex: b, pose: P.waveUp },
  { tMs: t0 + 1400, beatIndex: b, pose: P.waveOut },
  { tMs: t0 + 1700, beatIndex: b, pose: P.waveUp, kind: 'hold' },
];

/** Good: raise right hand and wave (beat 0), lower it (beat 1). */
export function standingWave(): Scenario {
  return scenario(
    'fx-wave',
    'waves hello',
    [{ phrase: 'waves hello with the right hand', poses: { right_arm: 'wave' } }, { phrase: 'lowers the hand and stands relaxed' }],
    [{ tMs: 0, beatIndex: -1, pose: P.rest }, ...waveKeys(0, 0), { tMs: 2300, beatIndex: 1, pose: P.rest }, { tMs: 2600, beatIndex: 1, pose: P.rest, kind: 'hold' }],
  );
}

export const WAVE_SIT_PROMPT = 'waves hello then sits down';

/** Good: waves (beat 0), lowers the arm and crouches (beat 1), sits on the floor knees up (beat 2). */
export function waveThenSit(): Scenario {
  return scenario(
    'fx-wave-sit',
    WAVE_SIT_PROMPT,
    [
      { phrase: 'waves hello with the right hand', poses: { right_arm: 'wave', head: 'tilt_left' } },
      { phrase: 'lowers the arm and bends the knees to sit', poses: { legs: 'crouch', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' } },
      { phrase: 'sits down on the floor', poses: { legs: 'sit', spine: 'lean_back' } },
    ],
    [
      { tMs: 0, beatIndex: -1, pose: P.rest },
      ...waveKeys(0, 0),
      { tMs: 2500, beatIndex: 1, pose: P.crouch },
      { tMs: 3400, beatIndex: 2, pose: P.sitKneesUp },
      { tMs: 3900, beatIndex: 2, pose: P.sitKneesUp, kind: 'hold' },
    ],
  );
}

const handInChest = (p: SynthPose): SynthPose => ({ ...p, rWrist: [0.02, p.hips[1] + 0.3, p.hips[2] + 0.05] });

/**
 * Broken version of the same prompt (the decision still claims wave/sit):
 * beat 0 squats with the right hand jammed through the chest instead of waving;
 * beat 1 stands back up and sinks ~15 cm into the floor instead of sitting.
 */
export function brokenWaveSit(): Scenario {
  const squatChest = handInChest(P.squat);
  const sunk: SynthPose = { ...handInChest(P.rest), sink: 0.15 };
  return scenario(
    'fx-wave-sit-broken',
    WAVE_SIT_PROMPT,
    [
      { phrase: 'waves hello with the right hand', poses: { right_arm: 'wave', head: 'tilt_left' } },
      { phrase: 'sits down on the floor', poses: { legs: 'sit', spine: 'lean_back' } },
    ],
    [
      { tMs: 0, beatIndex: -1, pose: P.rest },
      { tMs: 900, beatIndex: 0, pose: squatChest },
      { tMs: 1700, beatIndex: 0, pose: squatChest, kind: 'hold' },
      { tMs: 2700, beatIndex: 1, pose: sunk },
      { tMs: 3400, beatIndex: 1, pose: sunk, kind: 'hold' },
    ],
  );
}
