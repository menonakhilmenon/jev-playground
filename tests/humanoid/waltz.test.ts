// The waltz (mlb.ts waltzProg, compile.ts mlbSegment, checks.ts hopAt clip.mlb, selfcorrect.ts mlbPart). docs/waltz.md.
// With HUMANOID_WALTZ=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { WALTZ_STAGING, mlbOf, mlbRunOf, type ClipMlb } from '../../src/humanoid/mlb.js';
import { mlbPart } from '../../src/humanoid/direct/selfcorrect.js';
import { waltzMetrics } from '../../scripts/waltz-metrics.js';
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
// the planner's beats in the UI-path runs (out/waltz/before, seed 6301)
const waltz = decision('waltz with a partner', [
  beat(0, { left_arm: 'raise_side', right_arm: 'reach_forward', legs: 'step_forward' }, t(800, 0)),
  beat(1, { legs: 'step_side' }, t(800, 0)),
  beat(2, { legs: 'stand' }, t(800, 200)),
], ['glides forward onto the left foot', 'floats sideways onto the right forefoot', 'closes the left foot beside the right']);
const mlbOfClip = (c: HumanoidClip) => (c as { mlb?: ClipMlb[] }).mlb?.[0];
let clip: HumanoidClip | undefined;
const clipOf = () => (clip ??= compileClip(waltz));

describe('waltz words', () => {
  it('names the waltz; leaves look-alikes alone', () => {
    for (const p of ['waltz with a partner', 'dance a waltz', 'waltz', 'ballroom dance', 'do the waltz', 'a viennese waltz']) expect(mlbOf(p)?.kind, p).toBe('waltz');
    for (const p of ['waltz in late', 'waltz through the exam', 'waltzing matilda', 'sing waltzing matilda', 'listen to a waltz', 'play a waltz on the piano', 'waltz into the room'])
      expect(mlbOf(p), p).toBeUndefined();
  });
  it('stages the whole clip; self-correct keeps every part; off = the old clip', () => {
    expect(mlbRunOf(waltz)?.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(mlbPart(waltz, 1, p)).toBe(true);
    const was = WALTZ_STAGING.on;
    WALTZ_STAGING.on = false;
    try {
      expect(mlbRunOf(waltz)).toBeUndefined();
      expect(mlbOfClip(compileClip(waltz))).toBeUndefined();
    } finally { WALTZ_STAGING.on = was; }
  });
});

describe('the waltz', () => {
  it('holds the closed frame through a box step and natural turns in 3/4 at 85-90 BPM with rise and fall, an underarm turn and a bow', () => {
    const c = clipOf();
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('waltz');
    expect(f.bpm!).toBeGreaterThanOrEqual(85);
    expect(f.bpm!).toBeLessThanOrEqual(90);
    expect(f.bars!.length).toBe(5);
    expect(f.counts!.length).toBe(15);
    expect(f.steps!.length).toBe(16);
    expect(f.turns).toEqual([-135, -270, -360]);
    for (const k of ['hold', 'box', 'turn', 'underarm', 'bow']) expect(f.phases?.[k], k).toBeDefined();
    expect(c.durationMs).toBeLessThanOrEqual(15000);
    const m = waltzMetrics(c, waltz)!;
    expect(m.box).toBeGreaterThanOrEqual(1);
    expect(m.steps).toBeGreaterThanOrEqual(14);
    expect(m.bpm).toBeGreaterThanOrEqual(80);
    expect(m.bpm).toBeLessThanOrEqual(94);
    expect(m.barRatio).toBeGreaterThanOrEqual(2.7);
    expect(m.barRatio).toBeLessThanOrEqual(3.3);
    expect(m.riseCm).toBeGreaterThanOrEqual(4);
    expect(m.riseCm).toBeLessThanOrEqual(7);
    expect(m.frameMs).toBeGreaterThanOrEqual(7000);
    expect(Math.abs(m.lhEyeCm)).toBeLessThanOrEqual(6);
    expect(m.elbowCm).toBeGreaterThanOrEqual(-6);
    expect(m.wobbleCm).toBeLessThanOrEqual(1);
    expect(m.netTurn).toBe(-360);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
    expect(m.timing).toBe('pass');
  });
});
