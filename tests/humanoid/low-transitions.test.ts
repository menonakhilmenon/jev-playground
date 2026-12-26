// Low transitions (docs/gen-bench.md "Low transitions"): direct paths between standing, crouch, squat, kneel, floor
// sit, all fours and lying, each change with its own switch (HUMANOID_SIT_PATH, HUMANOID_KNEEL_BAL, HUMANOID_LOW_KNEEL,
// HUMANOID_FLOOR_PATH, HUMANOID_ARM_BEND, HUMANOID_LEG_TWIST, HUMANOID_LIE_FIT, HUMANOID_LIE_CURL, HUMANOID_TUCK_AIR).
import { afterEach, describe, expect, it } from 'vitest';
import { compileClip, sampleClip } from '../../src/humanoid';
import { eulerToQuat, fkFull } from '../../src/humanoid/skeleton';
import { lieRunOf } from '../../src/humanoid/fall';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge';
import { sampleTrace } from '../../src/humanoid/sample';
import { type HumanoidClip, type SequenceDecision } from '../../src/humanoid/types';

function dec(prompt: string, beats: { action: string; legs: string; arms?: string }[]): SequenceDecision {
  return {
    prompt,
    plan: { prompt, beats: beats.map((b, i) => ({ index: i, phrase: b.action })), source: 'llm', script: { character: { emotion: 'calm', energy: 0.3, style: '', archetype: '', adjectives: [] }, beats: beats.map((b) => ({ action: b.action, body: { legs: b.action } })) } },
    beats: beats.map((b, i) => ({ beatIndex: i, poses: { head: 'neutral', spine: 'upright', left_arm: b.arms ?? 'rest', right_arm: b.arms ?? 'rest', legs: b.legs }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'long', confidence: 0.7, timing: { moveMs: 1200, holdMs: 800 } })),
    source: 'llm', confidence: 0.7, latencyMs: 0, costUsd: 0, inputTokens: 0, escalated: false, lively: { seed: 9101, stance: 'square', intensity: 'clear', headTilt: 'level' },
  } as unknown as SequenceDecision;
}
const SWITCHES = ['HUMANOID_SIT_PATH', 'HUMANOID_KNEEL_BAL', 'HUMANOID_LOW_KNEEL', 'HUMANOID_FLOOR_PATH', 'HUMANOID_ARM_BEND', 'HUMANOID_LEG_TWIST', 'HUMANOID_LIE_FIT', 'HUMANOID_LIE_CURL', 'HUMANOID_TUCK_AIR'];
afterEach(() => { for (const k of SWITCHES) delete process.env[k]; });

const window = (clip: HumanoidClip, bi: number) => {
  const end = (i: number) => Math.max(...clip.keys.filter((k) => k.beatIndex === i).map((k) => k.tMs));
  return [bi === 0 ? 0 : end(bi - 1), end(bi)] as const;
};
function peakHips(clip: HumanoidClip, bi: number): number {
  const [t0, t1] = window(clip, bi);
  let hi = 0;
  for (let t = t0; t <= t1; t += 20) { const s = sampleClip(clip, t); hi = Math.max(hi, fkFull(s.joints, s.root).pos.hips.y); }
  return hi;
}
/** The largest rotation (deg) of any of `joints` between two frames 1/30 s apart. */
function maxStep(clip: HumanoidClip, joints: string[]): number {
  let prev: ReturnType<typeof sampleClip> | undefined, mx = 0;
  for (let t = 0; t <= clip.durationMs; t += 1000 / 30) {
    const s = sampleClip(clip, t);
    if (prev) for (const j of joints) mx = Math.max(mx, (eulerToQuat((prev.joints as any)[j]).angleTo(eulerToQuat((s.joints as any)[j])) * 180) / Math.PI);
    prev = s;
  }
  return mx;
}
const failed = (d: SequenceDecision, clip: HumanoidClip) => runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((r) => !r.pass).map((r) => r.name);

describe('low transitions', () => {
  it('sits down on the floor from standing without sliding the feet (HUMANOID_SIT_PATH)', () => {
    const d = dec('sit on the floor', [{ action: 'sits down on the floor', legs: 'sit' }, { action: 'stands up', legs: 'stand' }]);
    expect(failed(d, compileClip(d))).not.toContain('foot_sliding');
    process.env.HUMANOID_SIT_PATH = '0';
    expect(failed(d, compileClip(d))).toContain('foot_sliding');
  });

  it('kneels from a crouch in balance (HUMANOID_LOW_KNEEL)', () => {
    const c = dec('crouches down low, then kneels down on the right knee', [{ action: 'crouches down low', legs: 'crouch' }, { action: 'kneels down on the right knee', legs: 'kneel_right' }]);
    expect(failed(c, compileClip(c))).not.toContain('balance');
    process.env.HUMANOID_LOW_KNEEL = '0';
    expect(failed(c, compileClip(c))).toContain('balance');
  });

  it('goes between a kneel and lying without rising onto the front foot (HUMANOID_FLOOR_PATH)', () => {
    const d = dec('kneel then lie on your back', [{ action: 'kneels on the left knee', legs: 'kneel_left' }, { action: 'lies on the back', legs: 'lie_back' }]);
    expect(peakHips(compileClip(d), 1)).toBeLessThan(0.6);
    process.env.HUMANOID_FLOOR_PATH = '0';
    expect(peakHips(compileClip(d), 1)).toBeGreaterThan(0.7);
  });

  it('gets up from the back to a kneel by the side sit and all fours, not up over the feet (HUMANOID_FLOOR_PATH)', () => {
    const d = dec('lie down then kneel', [{ action: 'lies on the back', legs: 'lie_back' }, { action: 'kneels on the left knee', legs: 'kneel_left' }]);
    expect(peakHips(compileClip(d), 1)).toBeLessThan(0.65);
    process.env.HUMANOID_FLOOR_PATH = '0';
    expect(peakHips(compileClip(d), 1)).toBeGreaterThan(0.75);
  });

  it('puts the hands behind the head lying without the shoulder snapping (HUMANOID_ARM_BEND)', () => {
    const d = dec('lie on your back with your hands behind your head', [{ action: 'lies back', legs: 'lie_back', arms: 'scratch_head' }, { action: 'looks at the stars', legs: 'lie_back', arms: 'scratch_head' }]);
    expect(maxStep(compileClip(d), ['l_shoulder', 'r_shoulder'])).toBeLessThan(30);
    process.env.HUMANOID_ARM_BEND = '0';
    expect(maxStep(compileClip(d), ['l_shoulder', 'r_shoulder'])).toBeGreaterThan(90);
  });

  it('straightens the lying legs without the foot turning round in a frame (HUMANOID_LEG_TWIST)', () => {
    const d = dec('lie on your back and look at the stars', [{ action: 'lies back', legs: 'lie_back' }, { action: 'looks up', legs: 'lie_back' }]);
    expect(maxStep(compileClip(d), ['l_hip', 'r_hip'])).toBeLessThan(40);
    process.env.HUMANOID_LEG_TWIST = '0';
    expect(maxStep(compileClip(d), ['l_hip', 'r_hip'])).toBeGreaterThan(40);
  });

  it('fits two rolls and a get-up into 15 s (HUMANOID_LIE_FIT)', () => {
    const d = dec('roll3', [{ action: 'lies on the back', legs: 'lie_back' }, { action: 'rolls onto the front', legs: 'lie_front' }, { action: 'rolls onto the back', legs: 'lie_back' }, { action: 'stands up', legs: 'stand' }]);
    const clip = compileClip(d);
    expect(clip.durationMs).toBeLessThanOrEqual(15000);
    expect(failed(d, clip)).not.toContain('smoothness');
  });

  it('a crouch between all fours and lying lies down already (HUMANOID_LIE_CURL)', () => {
    const d = dec('roll over like a dog', [{ action: 'drops to all fours', legs: 'all_fours' }, { action: 'tips onto the side and curls up', legs: 'crouch' }, { action: 'rolls onto the back', legs: 'lie_back' }]);
    expect(lieRunOf(d)!.beats[0].beatIndex).toBe(1);
    expect(peakHips(compileClip(d), 1)).toBeLessThan(0.6);
    process.env.HUMANOID_LIE_CURL = '0';
    expect(lieRunOf(d)!.beats[0].beatIndex).toBe(2);
  });

  it('a tuck jump flies long enough for the tuck (HUMANOID_TUCK_AIR)', () => {
    const d = dec('tuck jump', [{ action: 'tuck jumps', legs: 'jump_tuck' }, { action: 'tuck jumps again', legs: 'jump_tuck' }]);
    const clip = compileClip(d);
    expect(failed(d, clip)).not.toContain('smoothness');
    let hi = 0;
    for (let t = 0; t <= clip.durationMs; t += 20) { const s = sampleClip(clip, t); hi = Math.max(hi, fkFull(s.joints, s.root).pos.hips.y); }
    expect(hi).toBeGreaterThan(1.15);
  });
});
