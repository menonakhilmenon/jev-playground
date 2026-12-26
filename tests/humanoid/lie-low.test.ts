// Floor transitions of a lying run (src/humanoid/fall.ts lieRunOf / lieDownLow / riseLow / logRoll, docs/gen-bench.md
// "Floor transitions"): down to lying from a crouch, kneel or floor sit where the body is (HUMANOID_LIE_FROM), up into a
// low next beat and on from there (HUMANOID_LIE_TO), a log roll between the back and the front (HUMANOID_LOG_ROLL), the
// run fitted to the clip's 15 s (HUMANOID_LIE_BUDGET), lying arms kept out of the floor (HUMANOID_LIE_FLOOR) and the
// phases timed for the hands (HUMANOID_LIE_SMOOTH).
import { afterEach, describe, expect, it } from 'vitest';
import { compileClip, sampleClip } from '../../src/humanoid';
import { lieRunOf, surfaceClearance } from '../../src/humanoid/fall';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge';
import { sampleTrace } from '../../src/humanoid/sample';
import { fkFull } from '../../src/humanoid/skeleton';
import { type HumanoidClip, type SequenceDecision } from '../../src/humanoid/types';

function dec(prompt: string, beats: { action: string; legs: string; arms?: string; head?: string }[]): SequenceDecision {
  return {
    prompt,
    plan: { prompt, beats: beats.map((b, i) => ({ index: i, phrase: b.action })), source: 'llm', script: { character: { emotion: 'calm', energy: 0.3, style: '', archetype: '', adjectives: [] }, beats: beats.map((b) => ({ action: b.action, body: {} })) } },
    beats: beats.map((b, i) => ({ beatIndex: i, poses: { head: b.head ?? 'neutral', spine: 'upright', left_arm: b.arms ?? 'rest', right_arm: b.arms ?? 'rest', legs: b.legs }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'long', confidence: 0.7, timing: { moveMs: 1200, holdMs: 800 } })),
    source: 'llm', confidence: 0.7, latencyMs: 0, costUsd: 0, inputTokens: 0, escalated: false,
  } as unknown as SequenceDecision;
}
const SWITCHES = ['HUMANOID_LIE_FROM', 'HUMANOID_LIE_TO', 'HUMANOID_LIE_BUDGET', 'HUMANOID_LIE_SMOOTH', 'HUMANOID_LIE_FLOOR', 'HUMANOID_LOG_ROLL'];
afterEach(() => { for (const k of SWITCHES) delete process.env[k]; });

/** The hips' highest point (m) over the clip's beats [b0, b1]. */
function peakHips(clip: HumanoidClip, b0: number, b1: number): number {
  const ts = clip.keys.filter((k) => k.beatIndex >= b0 && k.beatIndex <= b1).map((k) => k.tMs);
  let hi = 0;
  for (let t = Math.min(...ts); t <= Math.max(...ts); t += 20) { const s = sampleClip(clip, t); hi = Math.max(hi, fkFull(s.joints, s.root).pos.hips.y); }
  return hi;
}
const HARD = ['floor_penetration', 'limb_through_body', 'bone_length_stability', 'anatomically_impossible', 'smoothness'];
function fails(d: SequenceDecision, clip = compileClip(d)): string[] {
  return runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((r) => !r.pass && (HARD.includes(r.name) || r.name === 'timing')).map((r) => `${r.name}: ${r.detail}`);
}

const CROUCH = dec('roll over like a dog', [
  { action: 'crouches low', legs: 'crouch' },
  { action: 'lies back on the floor', legs: 'lie_back' },
  { action: 'gets up', legs: 'stand' },
]);
const KNEEL = dec('lie on your stomach', [
  { action: 'kneels on the left knee', legs: 'kneel_left' },
  { action: 'lies on the stomach', legs: 'lie_front' },
  { action: 'stands up', legs: 'stand' },
]);
const SIT_UP = dec('lie down and sit up', [
  { action: 'lies on the back', legs: 'lie_back' },
  { action: 'sits up', legs: 'sit' },
  { action: 'stands', legs: 'stand' },
]);
const ROLL = dec('roll over', [
  { action: 'lies on the back', legs: 'lie_back' },
  { action: 'rolls onto the stomach', legs: 'lie_front' },
  { action: 'gets up', legs: 'stand' },
]);
const ANGEL = dec('make a snow angel', [
  { action: 'lies back in the snow', legs: 'lie_back' },
  { action: 'sweeps the arms', legs: 'lie_back', arms: 'arm_out_side' },
  { action: 'sweeps again', legs: 'lie_back', arms: 'raise_overhead' },
  { action: 'sweeps once more', legs: 'lie_back', arms: 'arm_out_side' },
  { action: 'admires the angel', legs: 'lie_back' },
  { action: 'gets up', legs: 'stand' },
]);

describe('floor transitions of a lying run', () => {
  it('the run: down from the low beat before it, up into a low beat and on from there', () => {
    expect(lieRunOf(CROUCH)!.lieFrom).toBe('crouch');
    expect(lieRunOf(KNEEL)!.lieFrom).toBe('kneel_l');
    expect(lieRunOf(KNEEL)!.lieSide).toBe('l');
    expect(lieRunOf(SIT_UP)!.beats.map((b) => [b.role, b.low])).toEqual([['fall', undefined], ['rise', 'sit'], ['rise', undefined]]);
    process.env.HUMANOID_LIE_FROM = '0';
    process.env.HUMANOID_LIE_TO = '0';
    expect(lieRunOf(CROUCH)!.lieFrom).toBeUndefined();
    expect(lieRunOf(SIT_UP)!.beats.map((b) => b.role)).toEqual(['fall', 'rise']);
  });
  it('from a crouch: straight down (no standing up first), no pop', () => {
    const clip = compileClip(CROUCH);
    expect(fails(CROUCH, clip)).toEqual([]);
    // the crouch's hips are ~0.75 m up: standing first took them to ~0.95 m
    expect(peakHips(clip, 1, 1)).toBeLessThan(0.86);
    process.env.HUMANOID_LIE_FROM = '0';
    expect(peakHips(compileClip(CROUCH), 1, 1)).toBeGreaterThan(0.9);
  }, 60000);
  it('from a kneel: down from the kneel, lying face down', () => {
    const clip = compileClip(KNEEL);
    expect(fails(KNEEL, clip)).toEqual([]);
    // (the half kneel comes up onto both knees before the hands go down: no standing)
    expect(peakHips(clip, 1, 1)).toBeLessThan(0.86);
    let low = 9;
    for (let t = 0; t <= clip.durationMs; t += 50) { const s = sampleClip(clip, t); low = Math.min(low, fkFull(s.joints, s.root).pos.hips.y); }
    expect(low).toBeLessThan(0.24);
  }, 60000);
  it('lying, then sitting up: the sit stays on the floor, then stands from there', () => {
    const clip = compileClip(SIT_UP);
    expect(fails(SIT_UP, clip)).toEqual([]);
    expect(peakHips(clip, 1, 1)).toBeLessThan(0.45);
    const end = sampleClip(clip, clip.durationMs);
    expect(fkFull(end.joints, end.root).pos.hips.y).toBeGreaterThan(0.85);
  }, 60000);
  it('rolling over: a log roll along the floor (the hips stay low), face down after it', () => {
    const clip = compileClip(ROLL);
    expect(fails(ROLL, clip)).toEqual([]);
    expect(peakHips(clip, 1, 1)).toBeLessThan(0.4);
    process.env.HUMANOID_LOG_ROLL = '0';
    // the turn through all fours lifts the hips ~0.5 m
    expect(peakHips(compileClip(ROLL), 1, 1)).toBeGreaterThan(0.45);
  }, 60000);
  it('a five-beat lying run fits in 15 s, and arms out along the floor keep the body on it', () => {
    const clip = compileClip(ANGEL);
    expect(clip.durationMs).toBeLessThanOrEqual(15000);
    expect(fails(ANGEL, clip)).toEqual([]);
    expect(peakHips(clip, 1, 4)).toBeLessThan(0.2);
    for (let t = 0; t <= clip.durationMs; t += 100) expect(surfaceClearance(fkFull(sampleClip(clip, t).joints, sampleClip(clip, t).root)).min).toBeGreaterThan(-0.03);
  }, 60000);
});
