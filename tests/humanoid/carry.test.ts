// Carrying a load (carry.ts, floorreach.ts 'handle' / hold, gait.ts carry option, compile.ts). docs/carry.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { CARRY_STAGING, carryBeatsOf, carryOf, carryRootDecision } from '../../src/humanoid/carry.js';
import { floorBeatsOf } from '../../src/humanoid/floorreach.js';
import { carryMetrics } from '../../scripts/carry-metrics.js';
import type { BeatDecision, BodyPart, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules' }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the 2026-12-23 audit (3101-3106)
const suitcase = decision('carry a heavy suitcase', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'arm_out_side', right_arm: 'reach_forward', legs: 'crouch' }, { tempo: 'slow', hand: 'right' }),
  beat(1, { head: 'look_down', spine: 'lean_back', left_arm: 'arm_out_side', right_arm: 'reach_forward', legs: 'march' }, { root: 'step_forward', steps: 4, tempo: 'slow' }),
], ['bends to grasp the suitcase handle', 'lifts and carries the heavy suitcase forward']);
const box = decision('carry a heavy box across the room', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }, { tempo: 'slow', hand: 'both' }),
  beat(1, { spine: 'slump', left_arm: 'cross_chest', right_arm: 'cross_chest' }, { tempo: 'slow', hand: 'both' }),
  beat(2, { spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'march' }, { root: 'step_forward', steps: 4, tempo: 'slow', hand: 'both' }),
  beat(3, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }, { tempo: 'slow', hand: 'both' }),
], ['braces to lift the heavy box', 'lifts the box against the chest', 'carries the heavy box across the room', 'lowers the box to the floor and straightens']);
const groceries = decision('carry groceries in both hands', [
  beat(0, { spine: 'lean_back', legs: 'step_left_forward' }, { root: 'step_forward', steps: 4, tempo: 'slow', hand: 'both' }),
], ['walks forward carrying a grocery bag in each hand']);
const plain = decision('walk forward', [beat(0, { legs: 'march' }, { root: 'step_forward', steps: 4, tempo: 'slow' })], ['walks forward four steps']);

const old = <T>(f: () => T): T => { CARRY_STAGING.on = false; try { return f(); } finally { CARRY_STAGING.on = true; } };

describe('carry words', () => {
  it('names the carry and how it is held', () => {
    expect(carryOf('carry a heavy suitcase')).toMatchObject({ kind: 'side', object: 'suitcase', heavy: 1 });
    expect(carryOf('carry a bucket of water')).toMatchObject({ kind: 'side', object: 'bucket' });
    expect(carryOf('carry a heavy box across the room')).toMatchObject({ kind: 'front', object: 'box' });
    expect(carryOf('pick up a box and carry it')).toMatchObject({ kind: 'front', object: 'box' });
    expect(carryOf('carry groceries in both hands')).toMatchObject({ kind: 'both', object: 'bag' });
    expect(carryOf('lug a sack over your shoulder')).toMatchObject({ kind: 'shoulder', object: 'sack' });
    expect(carryOf('carry the suitcase in your left hand')?.side).toBe('l');
    for (const p of ['pick up a box', 'carry on dancing', 'lift your arms', 'lift weights at the gym', 'walk forward', 'hold your breath']) expect(carryOf(p)).toBeUndefined();
  });

  it('pick-up, hold until the put-down', () => {
    const c = carryBeatsOf(box);
    expect([...c.entries()].map(([b, x]) => `${b}:${x.role}`)).toEqual(['0:pick', '1:hold', '2:hold', '3:put']);
    // no pick-up beat: held from the start
    expect(carryBeatsOf(groceries).get(0)?.role).toBe('hold');
    // a "prepares to lift" is not the pick-up
    const prep = decision('pick up a box and carry it', [beat(0, { spine: 'lean_forward' }), beat(1, { legs: 'crouch' }), beat(2, {}, { root: 'step_forward', steps: 3 })], ['looks down and prepares to lift', 'bends and lifts the box with both arms', 'carries the box forward']);
    expect(carryBeatsOf(prep).get(0)).toBeUndefined();
    expect(carryBeatsOf(prep).get(1)?.role).toBe('pick');
  });

  it('the pick-up is a floor reach for the load: one hand to a handle, both to a box', () => {
    const fs = floorBeatsOf(suitcase).get(0)!;
    expect(fs).toMatchObject({ role: 'reach', kind: 'handle', hands: ['r'], carry: true });
    // (before: a two-handed box pick-up)
    expect(old(() => floorBeatsOf(suitcase).get(0))).toMatchObject({ kind: 'box', hands: ['l', 'r'] });
    const fb = floorBeatsOf(box);
    expect(fb.get(0)).toMatchObject({ role: 'reach', kind: 'box', carry: true });
    expect(fb.get(1)?.role).toBe('rise');
    expect(fb.get(3)).toMatchObject({ role: 'reach', kind: 'box', carry: false });
  });
});

describe('carry staging', () => {
  it('one-hand carry: the loaded arm hangs at the side, no swing, the trunk leans away, the free arm out, slower shorter steps', () => {
    const m = carryMetrics(suitcase, compileClip(suitcase))!;
    const o = old(() => carryMetrics(suitcase, compileClip(suitcase), carryOf(suitcase.prompt)))!;
    const p = carryMetrics(groceries, compileClip(plain), { kind: 'side', object: 'suitcase', side: 'r', heavy: 1 })!;
    // the hand at hip level, out from the thigh (before: held out in front at chest height)
    expect(m.hand).toBeGreaterThan(80);
    expect(m.hand).toBeLessThan(98);
    expect(o.hand).toBeGreaterThan(105);
    expect(m.gap).toBeGreaterThan(2);
    expect(m.gap).toBeLessThan(14);
    expect(m.held).toBeGreaterThan(0.9);
    expect(o.held).toBeLessThan(0.3);
    // the loaded arm does not swing (a plain walk's arm swings ~25+ deg)
    expect(m.arm).toBeLessThan(10);
    expect(p.arm).toBeGreaterThan(18);
    // leans away from the load, the free arm out for balance
    expect(m.lat).toBeGreaterThan(3);
    expect(m.lat).toBeLessThan(12);
    expect(m.free).toBeGreaterThan(10);
    // slower, shorter steps than the same slow walk
    expect(m.step).toBeLessThan(p.step - 5);
    expect(m.cad).toBeLessThan(p.cad);
    expect(m.slide).toBeLessThan(4);
  }, 30000);

  it('a box held in front at the waist, elbows bent and close, the trunk leaning back; put down at the end', () => {
    const clip = compileClip(box);
    const m = carryMetrics(box, clip)!;
    const o = old(() => carryMetrics(box, compileClip(box), carryOf(box.prompt)))!;
    expect(m.held).toBeGreaterThan(0.9);
    expect(m.hand).toBeGreaterThan(100);
    expect(m.hand).toBeLessThan(125);
    expect(m.back).toBeLessThan(-3);
    expect(o.back).toBeGreaterThan(0);
    expect(m.arm).toBeLessThan(10);
    // the prop: picked up at the grasp, released at the put-down
    const held = (clip as { held?: { object: string; kind: string; t0: number; t1: number }[] }).held!;
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ object: 'box', kind: 'front' });
    expect(held[0].t0).toBeGreaterThan(0);
    expect(held[0].t1).toBeGreaterThan(held[0].t0);
    expect(old(() => (compileClip(box) as { held?: unknown }).held)).toBeUndefined();
  }, 30000);

  it('groceries in both hands: both arms hang loaded, no swing, no lean to a side', () => {
    const m = carryMetrics(groceries, compileClip(groceries))!;
    const o = old(() => carryMetrics(groceries, compileClip(groceries), carryOf(groceries.prompt)))!;
    expect(m.held).toBeGreaterThan(0.9);
    expect(m.gap).toBeGreaterThan(2);
    expect(Math.abs(m.lat)).toBeLessThan(3);
    expect(m.arm).toBeLessThan(10);
    expect(o.arm).toBeGreaterThan(15);
  }, 30000);

  it('the roots follow the words: a stay beat that carries it across the room walks, a put-down on a step root stays; heavy steps are not stomps', () => {
    // fresh UI run 3101: the walk words on a stay beat, the steps on "sets the box down"
    const mis = decision('carry a heavy box across the room', [
      beat(0, { head: 'look_down', spine: 'slump', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }, { hand: 'both' }),
      beat(1, { head: 'look_down', spine: 'slump', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }, { hand: 'both' }),
      beat(2, { head: 'look_down', spine: 'lean_forward', left_arm: 'swing_back', right_arm: 'swing_back', legs: 'march' }, { root: 'step_forward', steps: 4, tempo: 'slow', hand: 'both' }),
    ], ['braces to lift the heavy box', 'lifts the box and carries it across the room in four heavy steps', 'sets the box down and eases upright']);
    const fixed = carryRootDecision(mis);
    expect(fixed.beats.map((b) => `${b.root}${b.steps ?? ''}`)).toEqual(['stay', 'step_forward4', 'stay']);
    const m = carryMetrics(mis, compileClip(mis))!;
    expect(m.walkS).toBeGreaterThan(2);
    expect(m.held).toBeGreaterThan(0.9);
    const held = (compileClip(mis) as { held?: { t1: number }[] }).held!;
    expect(held[0].t1).toBeGreaterThan(0);
    // "three heavy steps" with a suitcase: the loaded arm still hangs (a stomping walk bent the elbows ~60 deg)
    const heavy = decision('carry a heavy suitcase', [
      beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }),
      beat(1, { spine: 'slump', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'march' }, { root: 'step_forward', steps: 4, tempo: 'slow' }),
    ], ['looks down and braces to lift', 'carries the suitcase forward for three heavy steps']);
    const h = carryMetrics(heavy, compileClip(heavy))!;
    expect(h.hand).toBeLessThan(95);
    expect(h.arm).toBeLessThan(10);
  }, 30000);

  it('off = the engine before the carry (no prop, no carry gait)', () => {
    const a = old(() => JSON.stringify(compileClip(plain)));
    expect(JSON.stringify(compileClip(plain))).toBe(a);
  }, 30000);
});
