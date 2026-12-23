// Household chores (chores.ts, compile.ts choreSegment, props.ts CHORE_PROPS / CHORE_HAND, selfcorrect.ts chorePart).
// docs/chores.md. With HUMANOID_CHORES=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { CHORE_STAGING, choreOf, choreRunOf } from '../../src/humanoid/chores.js';
import { chorePart } from '../../src/humanoid/direct/selfcorrect.js';
import { choreMetrics } from '../../scripts/chores-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/chores/before, seed 5301)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const down = { head: 'look_down', spine: 'lean_forward' } as const;
const dishes = decision('wash the dishes', [
  beat(0, down, t(700, 300)),
  beat(1, { ...down, left_arm: 'beckon', right_arm: 'swing_forward' }, t(1100, 1800)),
], ['looks down, ready to wash', 'mimes washing dishes with steady scrubbing motions']);
const iron = decision('iron a shirt', [
  beat(0, { ...down, left_arm: 'reach_forward' }, t(700, 300)),
  beat(1, { ...down, left_arm: 'reach_forward', right_arm: 'reach_forward' }, t(1200, 2400)),
], ['looks down and prepares to iron', 'makes several smooth ironing strokes with the right hand']);
const fold = decision('fold laundry', [
  beat(0, { ...down, left_arm: 'reach_forward', right_arm: 'reach_forward' }, t(1000, 300)),
  beat(1, { head: 'look_down', left_arm: 'cross_chest', right_arm: 'cross_chest' }, t(1100, 800)),
], ['gathers an imaginary garment from in front', 'folds the imaginary garment neatly']);
const water = decision('water the plants', [
  beat(0, down, t(700, 400)),
  beat(1, { ...down, right_arm: 'reach_forward' }, t(1100, 1200)),
], ['looks down toward the plants', 'carefully waters the plants with a slow pouring motion']);
const leftWater = decision('water the plants with your left hand', water.beats, ['looks down toward the plants', 'waters the plants']);

/** Runs f with the staging off (restoring whatever it was: under HUMANOID_CHORES=0 it stays off). */
const old = <T>(f: () => T): T => { const was = CHORE_STAGING.on; CHORE_STAGING.on = false; try { return f(); } finally { CHORE_STAGING.on = was; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => choreMetrics(clipOf(d), d);
const num = (s: string) => parseFloat(s);
const heldOf = (c: HumanoidClip) => (c as { held?: { object: string; side: string }[] }).held ?? [];
const seatOf = (c: HumanoidClip) => (c as { seats?: { kind: string }[] }).seats?.[0]?.kind;
const hardFails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => `${r.name}: ${r.detail}`); };

describe('chore words', () => {
  it('names the chore and the hand', () => {
    expect(choreOf('wash the dishes')?.kind).toBe('dishes');
    expect(choreOf('do the dishes')?.kind).toBe('dishes');
    expect(choreOf('iron a shirt')?.kind).toBe('iron');
    expect(choreOf('do the ironing')?.kind).toBe('iron');
    expect(choreOf('fold laundry')?.kind).toBe('fold');
    expect(choreOf('fold the towels')?.kind).toBe('fold');
    expect(choreOf('do the laundry')?.kind).toBe('fold');
    expect(choreOf('water the plants')?.kind).toBe('water');
    expect(choreOf('water the flowers')?.kind).toBe('water');
    expect(choreOf('water the plants with your left hand')).toMatchObject({ kind: 'water', side: 'l' });
    expect(choreOf('iron a shirt left-handed')).toMatchObject({ kind: 'iron', side: 'l' });
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['air your dirty laundry', 'a laundry list of complaints', 'iron out the details', 'iron man pose', 'fold under pressure', 'fold your cards', 'water the horses', 'dish out the food', 'wash your hands', 'load the washing machine', 'walk forward', 'run the dishwasher'])
      expect(choreOf(p), p).toBeUndefined();
  });
});

describe('chore runs', () => {
  it('stage the whole clip; self-correct keeps every part', () => {
    expect(choreRunOf(dishes)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(chorePart(dishes, 1, p)).toBe(true);
    expect(choreRunOf(decision('walk forward', [beat(0, {})], ['walks']))).toBeUndefined();
    expect(old(() => choreRunOf(dishes))).toBeUndefined();
  });
});

describe('washing the dishes', () => {
  it('at a sink: plates scrubbed with a sponge in circles, rinsed, racked', () => {
    const c = clipOf(dishes);
    expect(seatOf(c)).toBe('sink');
    expect(heldOf(c).filter((h) => h.object === 'plate').length).toBeGreaterThanOrEqual(2);
    expect(heldOf(c).some((h) => h.object === 'sponge')).toBe(true);
    const r = m(dishes);
    expect(num(r.circ)).toBeGreaterThanOrEqual(4);
    expect(num(r.tool)).toBeLessThan(1.5);
    expect(num(r.strk)).toBeGreaterThanOrEqual(2);
    expect(hardFails(dishes)).toEqual([]);
  });
});

describe('ironing', () => {
  it('at a board: long strokes with the soleplate on the shirt', () => {
    const c = clipOf(iron);
    expect(seatOf(c)).toBe('ironing');
    expect(heldOf(c).some((h) => h.object === 'iron')).toBe(true);
    const r = m(iron);
    expect(num(r.strk)).toBeGreaterThanOrEqual(8);
    expect(num(r.len)).toBeGreaterThanOrEqual(15);
    expect(num(r.tool)).toBeLessThan(1);
    expect(num(r.onCl)).toBeGreaterThanOrEqual(60);
    expect(hardFails(iron)).toEqual([]);
  });
});

describe('folding laundry', () => {
  it('a shirt shaken out, folded in three steps, stacked; the fingers at the folding edge', () => {
    const c = clipOf(fold);
    expect(seatOf(c)).toBe('laundry');
    expect(heldOf(c).some((h) => h.object === 'shirt')).toBe(true);
    const r = m(fold);
    expect(r.folds).toBe('3+shake+stack');
    expect(num(r.tool)).toBeLessThan(3);
    expect(hardFails(fold)).toEqual([]);
  });
});

describe('watering the plants', () => {
  it('a can tipped over a pot, then a step to the second pot', () => {
    const c = clipOf(water);
    expect(seatOf(c)).toBe('plants');
    expect(heldOf(c).find((h) => h.object === 'can')?.side).toBe('r');
    const r = m(water);
    expect(num(r.tilt)).toBeGreaterThanOrEqual(35);
    expect(num(r.pour)).toBeGreaterThanOrEqual(3);
    expect(num(r.tool)).toBeLessThan(8);
    expect(num(r.move)).toBeGreaterThanOrEqual(0.6);
    expect(hardFails(water)).toEqual([]);
  });
  it('the left hand when named', () => {
    expect(heldOf(clipOf(leftWater)).find((h) => h.object === 'can')?.side).toBe('l');
  });
});
