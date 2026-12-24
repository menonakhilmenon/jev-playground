// Writing on a whiteboard, conducting an orchestra and a magic trick (perform.ts whiteboardProg / conductProg /
// magicProg on mlb.ts's frame loop, compile.ts mlbSegment, checks.ts hopAt clip.mlb, selfcorrect.ts mlbPart,
// props.ts / performprops.ts the props). docs/perform.md.
// With HUMANOID_WHITEBOARD=0 / HUMANOID_CONDUCT=0 / HUMANOID_MAGIC=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { mlbOf, mlbRunOf, type ClipMlb } from '../../src/humanoid/mlb.js';
import { CONDUCT_STAGING, MAGIC_STAGING, WHITEBOARD_STAGING } from '../../src/humanoid/perform.js';
import { mlbPart } from '../../src/humanoid/direct/selfcorrect.js';
import { performMetrics } from '../../scripts/perform-metrics.js';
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
// the planner's beats in the UI-path runs (out/perform/before, seed 7901)
const wb = decision('write on a whiteboard', [
  beat(0, { head: 'look_up', right_arm: 'reach_up' }, t(800, 1200)),
  beat(1, { head: 'look_up', right_arm: 'reach_forward' }, t(700, 1500)),
], ['raises the marker to the board', 'writes across the board']);
const conduct = decision('conduct an orchestra', [
  beat(0, { left_arm: 'raise_side', right_arm: 'raise_forward' }, t(700, 900)),
  beat(1, { left_arm: 'arm_out_side', right_arm: 'point_forward' }, t(600, 1200)),
], ['raises the baton', 'beats the time']);
const magic = (prompt: string) => decision(prompt, [
  beat(0, { head: 'look_down', spine: 'lean_forward', right_arm: 'cross_chest' }, t(800, 400)),
  beat(1, { head: 'look_up', spine: 'proud_chest', left_arm: 'point_side', right_arm: 'arm_out_side' }, t(900, 1100)),
], ['sets up a mysterious trick', 'sweeps the arms open for the reveal']);
const card = magic('do a magic trick'), rabbit = magic('pull a rabbit out of a hat'), coin = magic('make a coin disappear');
const mlbOfClip = (c: HumanoidClip) => (c as { mlb?: ClipMlb[] }).mlb?.[0];
const heldOf = (c: HumanoidClip) => ((c as { held?: { object: string }[] }).held ?? []).map((h) => h.object);
const clips = new Map<SequenceDecision, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d)) clips.set(d, compileClip(d)); return clips.get(d)!; };
const judged = (m: { tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string }) => {
  expect(m.tier1).toBe('pass');
  for (const k of ['smooth', 'balance', 'grounded', 'sliding', 'timing'] as const) expect(m[k], k).toBe('pass');
};

describe('performance words', () => {
  it('names the whiteboard, conducting and the magic trick (and the trick); leaves look-alikes alone', () => {
    for (const p of ['write on a whiteboard', 'draw on a whiteboard', 'write on the chalkboard', 'teach at the blackboard', 'a teacher writes on the board', 'write on the white board'])
      expect(mlbOf(p)?.kind, p).toBe('whiteboard');
    for (const p of ['conduct an orchestra', 'conduct a symphony', 'be a conductor', 'conduct the band', 'wave a baton', 'orchestra conductor']) expect(mlbOf(p)?.kind, p).toBe('conduct');
    for (const [p, k] of [['do a magic trick', 'card'], ['perform a card trick', 'card'], ['do magic', 'card'], ['a magician performs', 'card'],
      ['pull a rabbit out of a hat', 'rabbit'], ['make a coin disappear', 'coin'], ['pull a coin from behind the ear', 'coin']] as const) {
      expect(mlbOf(p)?.kind, p).toBe('magic');
      expect(mlbOf(p)?.trick, p).toBe(k);
    }
    for (const p of ['whiteboard interview question', 'conduct an interview', 'conduct electricity', 'conduct research', 'the magic of friendship', 'ride a magic carpet',
      'answer a trick question', 'score a hat trick in hockey', 'erase the whiteboard', 'train conductor punches tickets', 'pass the baton in a relay', 'do a skateboard trick',
      'watch a magic show', 'conjure up an idea', 'wipe the chalkboard', 'nails on a chalkboard', 'teach a dog a trick', 'copper conducts heat', 'board a plane'])
      expect(mlbOf(p), p).toBeUndefined();
  });
  it('stages the whole clip; self-correct keeps every part; off = the old clip', () => {
    for (const [d, sw] of [[wb, WHITEBOARD_STAGING], [conduct, CONDUCT_STAGING], [card, MAGIC_STAGING]] as const) {
      expect(mlbRunOf(d)?.beats.map((b) => b.beatIndex)).toEqual(d.beats.map((b) => b.beatIndex));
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

describe('the whiteboard', () => {
  it('uncaps the marker, turns to the board, writes words with the tip on the board and lifts between, steps along, glances back, caps it', () => {
    const c = clipOf(wb);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('whiteboard');
    for (const k of ['uncap', 'turn', 'word1', 'word2', 'glance1', 'side', 'word3', 'underline', 'back', 'recap', 'present']) expect(f.phases?.[k], k).toBeDefined();
    expect(heldOf(c)).toEqual(expect.arrayContaining(['whiteboard', 'marker']));
    expect(c.durationMs).toBeLessThanOrEqual(14000);
    const m = performMetrics(c, wb)!;
    expect(m.strokes).toBe(4);
    expect(m.inkCm).toBeGreaterThanOrEqual(80);
    expect(m.penOnMm).toBeLessThanOrEqual(8);
    expect(m.liftMm).toBeGreaterThanOrEqual(15);
    expect(m.sideCm).toBeGreaterThanOrEqual(25);
    expect(m.turnDeg).toBeGreaterThanOrEqual(100);
    expect(Math.abs(m.endDeg)).toBeLessThanOrEqual(30);
    expect(m.glances).toBeGreaterThanOrEqual(1);
    expect(m.capOff).toBe(1);
    expect(m.capOn).toBe(1);
    judged(m);
  });
});

describe('conducting', () => {
  it('beats 4/4 down-left-right-up with the baton at a set tempo, the left hand cues, hushes palm-down and rises for the crescendo, a cut-off', () => {
    const c = clipOf(conduct);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('conduct');
    expect(f.bpm!).toBeGreaterThanOrEqual(110);
    expect(f.bpm!).toBeLessThanOrEqual(126);
    expect(f.counts!.length).toBeGreaterThanOrEqual(12);
    expect(f.bars!.length).toBe(3);
    for (const k of ['prep', 'mf', 'hush', 'cresc', 'cue', 'fermata', 'cutoff', 'bow']) expect(f.phases?.[k], k).toBeDefined();
    expect(heldOf(c)).toEqual(expect.arrayContaining(['baton', 'musicstand']));
    expect(c.durationMs).toBeLessThanOrEqual(13000);
    const m = performMetrics(c, conduct)!;
    expect(m.dips).toBeGreaterThanOrEqual(10);
    expect(Math.abs(m.dipBpm - m.bpm)).toBeLessThanOrEqual(10);
    expect(m.patternCm).toBeGreaterThanOrEqual(30);
    expect(m.patternPct).toBeGreaterThanOrEqual(66);
    expect(m.hushPct).toBeGreaterThanOrEqual(70);
    expect(m.crescCm).toBeGreaterThanOrEqual(20);
    expect(m.cutoff).toBe(1);
    judged(m);
  });
});

describe('the magic trick', () => {
  it('card: a fan, the pick shown, returned, the front card revealed high, a bow', () => {
    const c = clipOf(card);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('magic');
    expect(f.trick).toBe('card');
    for (const k of ['fan', 'present', 'pick', 'return', 'wave', 'reveal', 'bow']) expect(f.phases?.[k], k).toBeDefined();
    expect(heldOf(c)).toContain('cards');
    const m = performMetrics(c, card)!;
    expect(m.spreadDeg).toBeGreaterThanOrEqual(90);
    expect(m.shownCm).toBeGreaterThanOrEqual(-10);
    expect(m.revealCm).toBeGreaterThanOrEqual(0);
    expect(c.durationMs).toBeLessThanOrEqual(13500);
    judged(m);
  });
  it('rabbit: the hat on a table, the wand taps the brim three times, the rabbit lifted out', () => {
    const c = clipOf(rabbit);
    const f = mlbOfClip(c)!;
    expect(f.trick).toBe('rabbit');
    for (const k of ['show', 'flourish', 'taps', 'reach', 'lift', 'tada', 'bow']) expect(f.phases?.[k], k).toBeDefined();
    expect(heldOf(c)).toEqual(expect.arrayContaining(['magictable', 'wand', 'rabbit']));
    const m = performMetrics(c, rabbit)!;
    expect(m.taps).toBe(3);
    expect(m.rabbitCm).toBeGreaterThanOrEqual(30);
    expect(c.durationMs).toBeLessThanOrEqual(12000);
    judged(m);
  });
  it('coin: shown, a fake transfer, the hand opened empty, produced from behind the ear', () => {
    const c = clipOf(coin);
    const f = mlbOfClip(c)!;
    expect(f.trick).toBe('coin');
    for (const k of ['show', 'transfer', 'fist', 'open', 'ear', 'produce', 'bow']) expect(f.phases?.[k], k).toBeDefined();
    expect(heldOf(c)).toContain('coin');
    const m = performMetrics(c, coin)!;
    expect(m.vanishPct).toBeGreaterThanOrEqual(90);
    expect(m.earCm).toBeLessThanOrEqual(15);
    expect(m.produceCm).toBeGreaterThanOrEqual(0);
    expect(c.durationMs).toBeLessThanOrEqual(12000);
    judged(m);
  });
});
