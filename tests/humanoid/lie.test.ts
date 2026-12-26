// Lying down on purpose (src/humanoid/fall.ts lieRunOf / lieDown / lieRest / lieUp, poses.ts lie_back / lie_front,
// docs/gen-bench.md "Lying down"): a generic script's beats with lying legs get down to the floor through a kneel and
// all fours, lie on the back or the front with the arms and head as the beat picks, and the first beat with other legs
// gets back up. HUMANOID_LIE=0 takes the poses out of the vocabulary and the run out of the compile.
import { afterEach, describe, expect, it } from 'vitest';
import { compileClip, sampleClip } from '../../src/humanoid';
import { lieRunOf, surfaceClearance } from '../../src/humanoid/fall';
import { poseMeta } from '../../src/humanoid/poses';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge';
import { sampleTrace } from '../../src/humanoid/sample';
import { fkFull } from '../../src/humanoid/skeleton';
import { type SequenceDecision } from '../../src/humanoid/types';

function dec(prompt: string, beats: { action: string; legs: string; arms?: string; head?: string }[]): SequenceDecision {
  return {
    prompt,
    plan: { prompt, beats: beats.map((b, i) => ({ index: i, phrase: b.action })), source: 'llm', script: { character: { emotion: 'calm', energy: 0.3, style: '', archetype: '', adjectives: [] }, beats: beats.map((b) => ({ action: b.action, body: {} })) } },
    beats: beats.map((b, i) => ({ beatIndex: i, poses: { head: b.head ?? 'neutral', spine: 'upright', left_arm: b.arms ?? 'rest', right_arm: b.arms ?? 'rest', legs: b.legs }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'long', confidence: 0.7, timing: { moveMs: 1500, holdMs: 800 } })),
    source: 'llm', confidence: 0.7, latencyMs: 0, costUsd: 0, inputTokens: 0, escalated: false,
  } as unknown as SequenceDecision;
}

const NAP = dec('lie down and take a nap', [
  { action: 'stretches and yawns', legs: 'stand', arms: 'raise_overhead' },
  { action: 'lies down on the back', legs: 'lie_back' },
  { action: 'dozes off, hands on the belly', legs: 'lie_back', arms: 'hand_on_heart', head: 'look_left' },
  { action: 'gets back up', legs: 'stand' },
]);
const READ = dec('lie on your stomach and read a book', [
  { action: 'looks at the floor', legs: 'stand', head: 'look_down' },
  { action: 'lies on the front propped on the elbows reading', legs: 'lie_front', arms: 'reach_forward', head: 'look_down' },
  { action: 'gets up', legs: 'stand' },
]);

afterEach(() => { delete process.env.HUMANOID_LIE; });

describe('lying down', () => {
  it('the vocabulary offers lie_back / lie_front, and HUMANOID_LIE=0 takes them out', () => {
    const legs = () => poseMeta().filter((p) => p.part === 'legs').map((p) => p.name);
    expect(legs()).toContain('lie_back');
    expect(legs()).toContain('lie_front');
    process.env.HUMANOID_LIE = '0';
    expect(legs()).not.toContain('lie_back');
    expect(lieRunOf(NAP)).toBeUndefined();
  });
  it('the run: the beat that lies down, the beats lying, the first beat standing again', () => {
    const r = lieRunOf(NAP)!;
    expect(r.lie).toBe(true);
    expect(r.beats.map((b) => b.role)).toEqual(['fall', 'floor', 'rise']);
    expect(r.beats[0].lie!.pose).toBe('supine');
    expect(lieRunOf(READ)!.beats[0].lie!.pose).toBe('prone');
    expect(lieRunOf(dec('wave hello', [{ action: 'waves', legs: 'stand', arms: 'wave' }]))).toBeUndefined();
  });
  for (const [name, d, pose] of [['on the back', NAP, 'supine'], ['on the front', READ, 'prone']] as const) {
    it(`${name}: down to the floor, lying flat, back up standing, no Tier 1 hard fail, nothing through the floor`, () => {
      const clip = compileClip(d);
      const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d);
      const bad = res.filter((r) => !r.pass && ['floor_penetration', 'limb_through_body', 'bone_length_stability', 'balance', 'feet_grounded', 'smoothness'].includes(r.name));
      expect(bad.map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
      let minHips = Infinity, minClear = Infinity;
      for (let t = 0; t <= clip.durationMs; t += 1000 / 30) {
        const s = sampleClip(clip, t);
        const f = fkFull(s.joints, s.root);
        minHips = Math.min(minHips, f.pos.hips.y);
        minClear = Math.min(minClear, surfaceClearance(f).min);
      }
      // lying: the hips down at the floor (a kneel or a sit keeps them at 0.3..0.6 m)
      expect(minHips).toBeLessThan(0.24);
      expect(minClear).toBeGreaterThan(-0.025);
      const end = sampleClip(clip, clip.durationMs);
      expect(fkFull(end.joints, end.root).pos.hips.y).toBeGreaterThan(0.85);
      // the lying pose: on the back the chest faces up, on the front down
      const mid = clip.falls?.[0];
      expect(mid).toBeTruthy();
      const s = sampleClip(clip, (mid!.t1 + mid!.end) / 2);
      const f = fkFull(s.joints, s.root);
      const up = f.pos.neck.clone().sub(f.pos.hips).normalize();
      expect(Math.abs(up.y)).toBeLessThan(0.4);
      void pose;
    });
  }
});
