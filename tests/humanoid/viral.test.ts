// The thriller dance, the Carlton and the sprinkler (viral.ts thrillerProg / carltonProg / sprinklerProg on mlb.ts's
// frame loop, compile.ts mlbSegment). docs/viral.md.
// With HUMANOID_THRILLER=0 / HUMANOID_CARLTON=0 / HUMANOID_SPRINKLER=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { mlbOf, mlbRunOf, type ClipMlb } from '../../src/humanoid/mlb.js';
import { CARLTON_STAGING, SPRINKLER_STAGING, THRILLER_STAGING } from '../../src/humanoid/viral.js';
import { walkStyleOf } from '../../src/humanoid/walkstyle.js';
import { mlbPart } from '../../src/humanoid/direct/selfcorrect.js';
import { viralMetrics } from '../../scripts/viral-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const two = (prompt: string) => decision(prompt, [
  beat(0, { left_arm: 'raise_front', right_arm: 'raise_front', legs: 'wide_stance' }, t(800, 400)),
  beat(1, { head: 'tilt_left', left_arm: 'raise_side' }, t(900, 600)),
], ['raises the arms', 'swings the arms to the side']);
const thriller = two('do the thriller dance'), carlton = two('do the carlton'), sprinkler = two('do the sprinkler dance'), lefty = two('do the sprinkler with the left arm');
const mlbOfClip = (c: HumanoidClip) => (c as { mlb?: ClipMlb[] }).mlb?.[0];
const clips = new Map<SequenceDecision, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d)) clips.set(d, compileClip(d)); return clips.get(d)!; };
const judged = (m: { tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; durS: number }) => {
  expect(m.tier1).toBe('pass');
  for (const k of ['smooth', 'balance', 'grounded', 'sliding', 'timing'] as const) expect(m[k], k).toBe('pass');
  expect(m.durS).toBeLessThanOrEqual(15);
};

describe('viral dance words', () => {
  it('names the thriller, the Carlton and the sprinkler; leaves look-alikes alone', () => {
    for (const p of ['do the thriller dance', 'thriller dance', 'dance like a zombie in thriller', 'do the thriller', 'thriller', 'dance to thriller'])
      expect(mlbOf(p)?.kind, p).toBe('thriller');
    for (const p of ['do the carlton', 'carlton dance', 'the carlton', 'do the carlton dance', 'dance like carlton'])
      expect(mlbOf(p)?.kind, p).toBe('carlton');
    for (const p of ['do the sprinkler dance', 'the sprinkler', 'do the sprinkler', 'sprinkler dance'])
      expect(mlbOf(p)?.kind, p).toBe('sprinkler');
    expect(mlbOf('do the sprinkler with the left arm')?.side).toBe('l');
    expect(mlbOf('do the sprinkler dance')?.side).toBe('r');
    for (const p of ['thriller movie', 'a psychological thriller', 'watch a thriller', 'read a thriller novel', 'lawn sprinkler', 'fix the sprinkler',
      'turn on the sprinkler', 'run through the sprinkler', 'carlton hotel', 'carlton the doorman', 'stay at the carlton', 'the ritz-carlton',
      'walk like a zombie', 'zombie walk', 'walk like a zombie in thriller'])
      expect(mlbOf(p), p).toBeUndefined();
    // "walk like a zombie" stays with walkstyle.ts; the thriller dance is not a walk
    expect(walkStyleOf('walk like a zombie')?.kind).toBe('zombie');
    expect(walkStyleOf('dance like a zombie in thriller')).toBeUndefined();
  });
  it('stages the whole clip; self-correct keeps every part; off = the old clip', () => {
    for (const [d, sw] of [[thriller, THRILLER_STAGING], [carlton, CARLTON_STAGING], [sprinkler, SPRINKLER_STAGING]] as const) {
      expect(mlbRunOf(d)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
      for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(mlbPart(d, 0, p)).toBe(true);
      const was = sw.on;
      sw.on = false;
      try {
        expect(mlbRunOf(d)).toBeUndefined();
        expect(mlbOfClip(compileClip(d))).toBeUndefined();
      } finally { sw.on = was; }
    }
  });
});

describe('the thriller dance', () => {
  it('claws, head jerks and shrugs, the side shuffle, the lunge and clap, the hip pumps; passes the judge', () => {
    const c = clipOf(thriller), f = mlbOfClip(c)!;
    expect(f.kind).toBe('thriller');
    expect(f.bpm).toBeGreaterThanOrEqual(117);
    expect(f.bpm).toBeLessThanOrEqual(121);
    for (const k of ['jerks', 'shuffle', 'lunge', 'pumps', 'finish']) expect(f.phases?.[k], k).toBeDefined();
    const m = viralMetrics(c, thriller)!;
    expect(m.card).toBe('-');
    expect(m.jerks).toBeGreaterThanOrEqual(4);
    expect(m.clawPct).toBeGreaterThan(70);
    expect(m.shuffleCm).toBeGreaterThan(70);
    expect(m.lungeCm).toBeGreaterThan(9);
    expect(m.clapCm).toBeLessThan(6);
    expect(m.shrugCm).toBeGreaterThan(4);
    judged(m);
  });
});

describe('the Carlton', () => {
  it('step-touches with the arms swinging across, then the arm thrown up with a snap each side; passes the judge', () => {
    const c = clipOf(carlton), f = mlbOfClip(c)!;
    expect(f.kind).toBe('carlton');
    expect(f.phases?.step_touch).toBeDefined();
    expect(f.phases?.arm_up).toBeDefined();
    const m = viralMetrics(c, carlton)!;
    expect(m.swingCm).toBeGreaterThan(50);
    expect(m.swings).toBeGreaterThanOrEqual(10);
    expect(m.steps).toBeGreaterThanOrEqual(12);
    expect(m.upS).toBeGreaterThan(2);
    expect(m.snaps).toBe(2);
    judged(m);
  });
});

describe('the sprinkler', () => {
  it('a hand behind the head, the other arm out, 3 rounds of 8 ticks across 90 deg with a bounce each, the fast sweep back; passes the judge', () => {
    for (const [d, side] of [[sprinkler, 'r'], [lefty, 'l']] as const) {
      const c = clipOf(d), f = mlbOfClip(c)!;
      expect(f.kind).toBe('sprinkler');
      expect(f.side).toBe(side);
      expect(f.swirls?.length).toBe(3);
      expect(f.counts?.length).toBe(24);
      const m = viralMetrics(c, d)!;
      expect(m.headPct).toBeGreaterThan(60);
      expect(m.outPct).toBeGreaterThan(60);
      expect(m.sweepDeg).toBeGreaterThanOrEqual(85);
      expect(m.ticks).toBeGreaterThanOrEqual(24);
      expect(m.bounces).toBeGreaterThanOrEqual(20);
      judged(m);
    }
  });
});
