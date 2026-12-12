// Hand-written SequenceDecisions for demos, fixtures and tests.
import type { BeatDecision, BodyPart, SequenceDecision } from './types.js';

type BeatSpec = Partial<Record<BodyPart, string>> & Partial<Pick<BeatDecision, 'root' | 'tempo' | 'easing' | 'hold'>> & { phrase: string; emotion?: string };

export function makeDecision(prompt: string, specs: BeatSpec[]): SequenceDecision {
  const beats: BeatDecision[] = specs.map((s, i) => ({
    beatIndex: i,
    poses: {
      head: s.head ?? 'neutral',
      spine: s.spine ?? 'upright',
      left_arm: s.left_arm ?? 'rest',
      right_arm: s.right_arm ?? 'rest',
      legs: s.legs ?? 'stand',
    },
    root: s.root ?? 'stay',
    tempo: s.tempo ?? 'normal',
    easing: s.easing ?? 'ease_in_out',
    hold: s.hold ?? 'short',
    confidence: 1,
    probabilities: {},
  }));
  return {
    prompt,
    plan: { prompt, beats: specs.map((s, i) => ({ index: i, phrase: s.phrase, emotion: s.emotion })), source: 'rules', latencyMs: 0 },
    beats,
    source: 'rules',
    confidence: 1,
    latencyMs: 0,
  };
}

export const DEMO_DECISIONS: Record<string, SequenceDecision> = {
  'wave-then-sit': makeDecision('waves hello then sits down', [
    { phrase: 'waves hello with the right hand', emotion: 'friendly', head: 'tilt_right', right_arm: 'wave', left_arm: 'rest', easing: 'anticipate_overshoot', hold: 'long' },
    { phrase: 'sits down on the floor', head: 'neutral', spine: 'lean_back', left_arm: 'rest', right_arm: 'rest', legs: 'sit', tempo: 'slow', hold: 'long' },
  ]),
  'jump-for-joy': makeDecision('jumps for joy with fist pump', [
    { phrase: 'crouches, excited', emotion: 'excited', spine: 'lean_forward', legs: 'crouch', left_arm: 'swing_back', right_arm: 'swing_back', tempo: 'snappy', hold: 'none' },
    { phrase: 'jumps with a fist pump', emotion: 'joyful', head: 'look_up', spine: 'proud_chest', right_arm: 'fist_pump', left_arm: 'fist_pump', legs: 'jump_tuck', tempo: 'snappy', easing: 'ease_out', hold: 'short' },
    { phrase: 'lands and pumps the fist again', emotion: 'joyful', spine: 'proud_chest', right_arm: 'fist_pump', left_arm: 'hand_on_hip', legs: 'stand_wide', tempo: 'normal', easing: 'anticipate_overshoot', hold: 'long' },
  ]),
  'tired-look-up': makeDecision('tired slump then looks up', [
    { phrase: 'slumps, exhausted', emotion: 'tired', head: 'look_down', spine: 'slump', legs: 'stand', tempo: 'slow', easing: 'ease_in_out', hold: 'long' },
    { phrase: 'looks up hopefully', emotion: 'hopeful', head: 'look_up', spine: 'upright', right_arm: 'hand_to_ear', tempo: 'normal', easing: 'ease_out', hold: 'long' },
  ]),
  'polite-bow': makeDecision('bows politely', [
    { phrase: 'steps forward', head: 'neutral', root: 'step_forward', tempo: 'normal', hold: 'none' },
    { phrase: 'bows politely', emotion: 'respectful', head: 'look_down', spine: 'bow', left_arm: 'rest', right_arm: 'cross_chest', tempo: 'slow', easing: 'ease_in_out', hold: 'long' },
    { phrase: 'rises back up', head: 'neutral', spine: 'upright', right_arm: 'rest', tempo: 'slow', easing: 'ease_out', hold: 'short' },
  ]),
};
