// Walk arm swing (docs/gait-style.md "Arm swing"): opt-in multipliers and the speed-matched swing (WALK_ARMS_SPEED).
// Absent = byte-identical clips; slow walks swing less, normal-tempo walks are unchanged.
import { describe, expect, it } from 'vitest';
import { compileClipDetailed, sampleClip } from '../../src/humanoid/index.js';
import { WALK_ARMS_SPEED } from '../../src/humanoid/gait.js';
import type { BeatDecision, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const walk = (tempo: string, steps = 6): SequenceDecision => {
  const b: BeatDecision = {
    beatIndex: 0, poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' }, root: 'step_forward', steps, tempo,
    easing: 'ease_in_out', hold: 'short', confidence: 1, probabilities: {},
  } as BeatDecision;
  return { prompt: 'walks', plan: { prompt: 'walk', beats: [{ index: 0, phrase: 'walk' }], source: 'rules', latencyMs: 0 }, beats: [b], source: 'rules', confidence: 1, latencyMs: 0 } as SequenceDecision;
};
/** Peak-to-peak of the left shoulder's pitch (deg) over the clip. */
const shoulderP2P = (c: HumanoidClip) => {
  const xs: number[] = [];
  for (let t = 0; t <= c.durationMs; t += 20) xs.push(sampleClip(c, t).joints.l_shoulder[0]);
  return Math.max(...xs) - Math.min(...xs);
};

describe('walk arm swing', () => {
  it('absent or all-1 options compile byte-identical clips', () => {
    for (const tempo of ['slow', 'normal']) {
      const d = walk(tempo);
      const a = JSON.stringify(compileClipDetailed(d, {}).clip.keys);
      expect(JSON.stringify(compileClipDetailed(d, { walkArms: {} }).clip.keys)).toBe(a);
      expect(JSON.stringify(compileClipDetailed(d, { walkArms: { swing: 1, elbow: 1, counter: 1 } }).clip.keys)).toBe(a);
    }
  });

  it('swing scales the shoulder swing', () => {
    const d = walk('normal');
    expect(shoulderP2P(compileClipDetailed(d, { walkArms: { swing: 0.5 } }).clip)).toBeLessThan(0.7 * shoulderP2P(compileClipDetailed(d, {}).clip));
  });

  it('WALK_ARMS_SPEED: slow walks swing less, normal walks barely change, snappy walks are unchanged', () => {
    const slow = walk('slow');
    // the gait alone (the idle and secondary layers add their own arm motion)
    const g = { idle: 0, noSecondary: true } as const;
    const s0 = shoulderP2P(compileClipDetailed(slow, g).clip), s1 = shoulderP2P(compileClipDetailed(slow, { ...g, walkArms: WALK_ARMS_SPEED }).clip);
    // slow tempo: 0.5 m / 850 ms = 0.59 m/s -> (0.59 / 1.15)^0.5 = 0.72
    expect(s1 / s0).toBeGreaterThan(0.6);
    expect(s1 / s0).toBeLessThan(0.85);
    // the normal tempo (0.66 m / 575 ms = 1.148 m/s) sits just under the reference: x0.999
    const n = walk('normal');
    expect(shoulderP2P(compileClipDetailed(n, { ...g, walkArms: WALK_ARMS_SPEED }).clip) / shoulderP2P(compileClipDetailed(n, g).clip)).toBeGreaterThan(0.995);
    const f = walk('snappy');
    expect(JSON.stringify(compileClipDetailed(f, { walkArms: WALK_ARMS_SPEED }).clip.keys)).toBe(JSON.stringify(compileClipDetailed(f, {}).clip.keys));
  });
});
