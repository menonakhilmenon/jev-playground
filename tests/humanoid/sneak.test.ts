// Sneaking (sneak.ts, gait.ts sneak option, compile.ts). docs/sneak.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { SNEAK_STAGING, sneakBeatsOf, sneakKindOf } from '../../src/humanoid/sneak.js';
import { sneakMetrics } from '../../scripts/effort-metrics.js';
import type { BeatDecision, BodyPart, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules' }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the 2026-12-23 / 2501-2506 audits
const sneak = decision('sneak quietly', [
  beat(0, { head: 'look_left', spine: 'lean_forward', left_arm: 'cross_chest' }, { tempo: 'slow' }),
  beat(1, { head: 'look_left', spine: 'lean_forward', left_arm: 'cross_chest', legs: 'step_left_forward' }, { root: 'step_forward', steps: 4, tempo: 'slow' }),
], ['leans forward to listen', 'takes three small, quiet steps forward']);
const tiptoe = decision('tiptoe across the room', [
  beat(0, { head: 'look_left', spine: 'lean_forward', legs: 'tiptoe' }),
  beat(1, { head: 'look_left', spine: 'lean_forward', legs: 'tiptoe' }, { root: 'step_forward', steps: 4, tempo: 'slow' }),
], ['rises onto the toes and listens', 'tiptoes across the room in small, careful steps']);
const dog = decision('sneak past a sleeping dog', [
  beat(0, { head: 'look_left', spine: 'slump' }),
  beat(1, { head: 'look_left', spine: 'slump', legs: 'march' }, { root: 'step_forward', steps: 4, tempo: 'slow' }),
  beat(2, { legs: 'stand' }, { tempo: 'slow' }),
], ['spots the sleeping dog nearby', 'sneaks quietly past the dog in four short steps', 'eases upright after passing']);

const old = <T>(f: () => T): T => { SNEAK_STAGING.on = false; try { return f(); } finally { SNEAK_STAGING.on = true; } };

describe('sneak words', () => {
  it('names a sneak / tiptoe', () => {
    expect(sneakKindOf('sneak quietly')).toBe('sneak');
    expect(sneakKindOf('creep up on someone')).toBe('sneak');
    expect(sneakKindOf('tiptoe across the room')).toBe('tiptoe');
    expect(sneakKindOf('sneak a peek at the gift')).toBeUndefined();
    expect(sneakKindOf('a creepy smile')).toBeUndefined();
    expect(sneakKindOf('walk forward')).toBeUndefined();
  });

  it('every beat of the sneak until one that straightens up', () => {
    expect([...sneakBeatsOf(dog).keys()]).toEqual([0, 1]);
    expect([...sneakBeatsOf(sneak).keys()]).toEqual([0, 1]);
    // a hand action keeps its arms
    const shh = decision('sneak quietly', [beat(0, {})], ['puts a finger to the lips']);
    expect(sneakBeatsOf(shh).get(0)!.hands).toBe(true);
  });
});

describe('sneak walk', () => {
  it('knees bent, hands up near the chest, toe first, high soft steps, slow; on every beat', () => {
    const m = sneakMetrics(compileClip(sneak));
    const o = old(() => sneakMetrics(compileClip(sneak)));
    expect(m.drop).toBeGreaterThan(9);
    expect(m.drop).toBeLessThan(16);
    expect(o.drop).toBeLessThan(4);
    expect(m.handUp).toBeGreaterThan(15);
    expect(o.handUp).toBeLessThan(12);
    expect(m.toe1).toBeGreaterThan(0.6);
    expect(o.toe1).toBeLessThan(0.2);
    expect(m.liftCm).toBeGreaterThan(14);
    expect(m.cad).toBeLessThan(55);
    expect(m.beatsOk).toBe('1/1');
  });

  it('tiptoe steps (a tiptoe pick on a stepping beat glided with no steps)', () => {
    const m = sneakMetrics(compileClip(tiptoe));
    const o = old(() => sneakMetrics(compileClip(tiptoe)));
    expect(o.cad).toBe(0);
    expect(m.cad).toBeGreaterThan(40);
    expect(m.toe1).toBeGreaterThan(0.6);
    expect(m.handUp).toBeGreaterThan(15);
  });

  it('the beat that eases upright stands up', () => {
    const c = compileClip(dog);
    const m = sneakMetrics(c);
    expect(m.drop).toBeGreaterThan(9);
    // the clip ends standing (the pelvis back to its standing height)
    const k = c.keys[c.keys.length - 1];
    expect(Math.abs(k.root.y ?? 0)).toBeLessThan(0.03);
  });
});
