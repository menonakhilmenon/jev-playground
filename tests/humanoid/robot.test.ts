// The robot (robot.ts, compile.ts robotSegment, anchor catalog excludes). docs/robot.md.
// Fixture: a saved UI-path decision for "dance like a robot" (seed 2601; robot_dance card, beats ready / locks /
// piston / power down), probabilities stripped.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { ROBOT_STAGING, robotKindOf, robotRunOf, snapAt } from '../../src/humanoid/robot.js';
import { keywordDetect, excludedMove } from '../../src/humanoid/anchor/catalog.js';
import { robotMetrics } from '../../scripts/robot-metrics.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import type { BeatDecision, SequenceDecision } from '../../src/humanoid/types.js';

const fixture = JSON.parse(readFileSync(new URL('./robot-fixture.json', import.meta.url), 'utf8')) as SequenceDecision;
const withPrompt = (prompt: string, seed?: number): SequenceDecision => ({ ...fixture, prompt, plan: { ...fixture.plan, prompt }, ...(seed !== undefined && fixture.lively ? { lively: { ...fixture.lively, seed } } : {}) });
const old = <T>(f: () => T): T => { ROBOT_STAGING.on = false; try { return f(); } finally { ROBOT_STAGING.on = true; } };

const walkDecision = (): SequenceDecision => {
  const beat = (i: number, extra: Partial<BeatDecision>): BeatDecision => ({ beatIndex: i, poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' }, root: 'stay', tempo: 'normal', easing: 'linear', hold: 'short', confidence: 1, ...extra } as BeatDecision);
  const beats = [beat(0, {}), beat(1, { root: 'step_forward', steps: 6, poses: { head: 'neutral', spine: 'upright', left_arm: 'swing_forward', right_arm: 'rest', legs: 'march' } }), beat(2, {})];
  const phrases = ['stands stiffly and powers on', 'marches forward with rigid steps', 'stops and stands still'];
  return { prompt: 'walk like a robot', plan: { prompt: 'walk like a robot', beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: phrases[k] })), source: 'rules' }, beats, source: 'rules', confidence: 1, lively: { ...fixture.lively!, seed: 2602 } } as unknown as SequenceDecision;
};

describe('robot words', () => {
  it('names a robot dance / walk', () => {
    for (const p of ['dance like a robot', 'do the robot', 'robot dance', 'move like a robot', 'robotic dance']) expect(robotKindOf(p)).toBe('dance');
    expect(robotKindOf('walk like a robot')).toBe('walk');
    expect(robotKindOf('march like a robot across the room')).toBe('walk');
    expect(robotKindOf('vacuum with the robot vacuum')).toBeUndefined();
    expect(robotKindOf('walk forward')).toBeUndefined();
  });
  it('a robot walk is not the robot dance card', () => {
    expect(keywordDetect('do the robot')?.id).toBe('robot_dance');
    expect(keywordDetect('walk like a robot')).toBeUndefined();
    expect(excludedMove('robot_dance', 'walk like a robot')).toBe(true);
    expect(excludedMove('robot_dance', 'dance like a robot')).toBe(false);
  });
  it('the run covers every beat of a robot prompt', () => {
    expect(robotRunOf(fixture)?.beats).toEqual(fixture.beats.map((b) => b.beatIndex));
  });
  it('a hit overshoots a little and settles exactly', () => {
    const p = [...Array(40).keys()].map((k) => snapAt(k * 10, 150, 90, 0.05));
    expect(Math.max(...p)).toBeCloseTo(1.05, 2);
    expect(p[p.length - 1]).toBe(1);
  });
});

describe('robot dance', () => {
  const before = robotMetrics(old(() => compileClip(fixture))).m;
  const after = robotMetrics(compileClip(fixture)).m;
  it('the old staging was never still and ended slumped', () => {
    expect(before.still).toBeLessThan(0.1);
    expect(before.holdV).toBeGreaterThan(50);
    expect(before.headEnd).toBeGreaterThan(20);
  });
  it('snaps into poses and holds dead still', () => {
    expect(after.t90).toBeLessThan(before.t90);
    expect(after.t90).toBeLessThanOrEqual(260);
    expect(after.holdV).toBeLessThan(2);
    expect(after.still).toBeGreaterThan(0.3);
    expect(after.moves).toBeGreaterThanOrEqual(8);
  });
  it('elbows at 90, wrists flat, upright at the end', () => {
    expect(after.elb90).toBeGreaterThan(0.85);
    expect(after.wrist).toBeLessThan(1);
    expect(Math.abs(after.trunkEnd)).toBeLessThan(3);
    expect(Math.abs(after.headEnd)).toBeLessThan(3);
  });
  it('seeds and prompts give different routines', () => {
    const sig = (d: SequenceDecision) => JSON.stringify(compileClip(d).keys.filter((k) => k.kind === 'pose').map((k) => [Math.round(k.joints.l_shoulder[0]), Math.round(k.joints.head[1])]));
    expect(sig(withPrompt('dance like a robot', 2601))).not.toBe(sig(withPrompt('dance like a robot', 2602)));
    expect(sig(withPrompt('dance like a robot', 2601))).not.toBe(sig(withPrompt('do the robot', 2601)));
  });
  it('passes every Tier 1 check (the snaps stay under the speed / turn-rate limits; balance on the side steps)', () => {
    for (const seed of [2601, 2603, 2604]) {
      const d = withPrompt('dance like a robot', seed);
      const clip = compileClip(d);
      expect(clip.durationMs).toBeLessThan(15000);
      const fails = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((r) => !r.pass);
      expect(fails.map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
    }
  });
});

describe('robot walk', () => {
  it('marches: steps, travels, stiff knees, 90 deg elbows, still between steps', () => {
    const m = robotMetrics(compileClip(walkDecision())).m;
    expect(m.steps).toBeGreaterThanOrEqual(6);
    expect(m.travel).toBeGreaterThan(1.2);
    expect(m.kneeMax).toBeLessThan(45);
    expect(m.elb90).toBeGreaterThan(0.85);
    expect(m.holdV).toBeLessThan(2);
    const clip = compileClip(walkDecision());
    expect(runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), walkDecision()).filter((r) => !r.pass).map((r) => r.name)).toEqual([]);
  });
});
