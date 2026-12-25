// Flipping pancakes, painting at an easel and playing pool (craft.ts on handtool.ts's run, compile.ts
// handToolSegment; props craftprops.ts). docs/craft.md.
// With HUMANOID_PANCAKE=0 / HUMANOID_CANVAS=0 / HUMANOID_POOL=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { CRAFT_STAGING, craftOf } from '../../src/humanoid/craft.js';
import { handToolRunOf } from '../../src/humanoid/handtool.js';
import { handToolPart } from '../../src/humanoid/direct/selfcorrect.js';
import { tableOf } from '../../src/humanoid/table.js';
import { toolOf } from '../../src/humanoid/tool.js';
import { craftViewYaw } from '../../src/humanoid/stage.js';
import { craftMetrics, type CraftMetrics } from '../../scripts/craft-metrics.js';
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
  beat(0, { head: 'look_down', spine: 'lean_forward' }, t(800, 400)),
  beat(1, { head: 'look_down', spine: 'lean_forward', right_arm: 'reach_forward' }, t(900, 600)),
], ['leans in', 'reaches forward']);
const pancake = two('flip pancakes in a frying pan'), canvas = two('paint on a canvas'), pool = two('play pool');
const lefty = two('paint with your left hand');
type Ht = { kind: string; craft?: Record<string, unknown> };
const htOf = (c: HumanoidClip) => (c as { handtool?: Ht[] }).handtool?.find((h) => h.craft);
const clips = new Map<SequenceDecision, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d)) clips.set(d, compileClip(d)); return clips.get(d)!; };
const judged = (m: CraftMetrics) => {
  expect(m.tier1).toBe('pass');
  for (const k of ['smooth', 'balance', 'grounded', 'sliding', 'timing'] as const) expect(m[k], `${k}: ${m.failDetail}`).toBe('pass');
  expect(m.durS).toBeLessThanOrEqual(15);
};

describe('craft words', () => {
  it('names the pancake flip, the easel and pool; leaves look-alikes alone', () => {
    for (const p of ['flip pancakes in a frying pan', 'flip a pancake', 'make pancakes', 'toss a pancake', 'cook pancakes', 'make pancakes on the stove', 'flip a crepe', 'pancakes'])
      expect(craftOf(p)?.kind, p).toBe('pancake');
    for (const p of ['paint on a canvas', 'paint a picture', 'paint on an easel', 'paint like an artist', 'paint', 'paint a landscape', 'paint with your left hand', 'paint like bob ross'])
      expect(craftOf(p)?.kind, p).toBe('canvas');
    for (const p of ['play pool', 'shoot pool', 'play billiards', 'take a pool shot', 'play snooker', 'play a game of pool', 'play pool left-handed', 'line up a shot at the pool table', 'shoot pool at the bar'])
      expect(craftOf(p)?.kind, p).toBe('pool');
    expect(craftOf('paint with your left hand')?.side).toBe('l');
    expect(craftOf('play pool')?.side).toBe('r');
    for (const p of ['pancake makeup', 'flat as a pancake', 'eat pancakes', 'order pancakes', 'a stack of pancakes', 'pancake day',
      'paint the walls', 'paint the fence', 'paint a wall', 'spray paint', 'paint your nails', 'face paint', 'paint the town red', 'watch paint dry',
      'pool party', 'swim in the pool', 'jump in the pool', 'relax by the pool', 'dive into the pool', 'car pool', 'carpool to work', 'pool your money', 'play pool and then dance'])
      expect(craftOf(p), p).toBeUndefined();
    // the roller keeps the walls; the table keeps eating and stirring; cooking pancakes leaves the stir (decided)
    expect(toolOf('paint the walls')).toBeDefined();
    expect(tableOf('eat pancakes')?.kind).toBe('eat');
    expect(tableOf('stir the pancake batter')?.kind).toBe('stir');
    expect(tableOf('cook pancakes')).toBeUndefined();
    expect(tableOf('cook dinner on the stove')?.kind).toBe('stir');
  });
  it('stages the whole clip; self-correct keeps every part; off = the old clip', () => {
    for (const [d, k] of [[pancake, 'pancake'], [canvas, 'canvas'], [pool, 'pool']] as const) {
      expect(handToolRunOf(d)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
      for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(handToolPart(d, 0, p)).toBe(true);
      const was = CRAFT_STAGING[k];
      CRAFT_STAGING[k] = false;
      try {
        expect(craftOf(d.prompt)).toBeUndefined();
        expect(htOf(compileClip(d))).toBeUndefined();
      } finally { CRAFT_STAGING[k] = was; }
    }
  });
});

describe('flipping pancakes', () => {
  it('the pan by its handle; 2-3 tosses that flip once and land back in the pan; plated; passes the judge', () => {
    const c = clipOf(pancake), ev = htOf(c)!.craft as { tosses: { h: number }[]; plate: [number, number] };
    expect(ev.tosses.length).toBeGreaterThanOrEqual(2);
    expect(ev.tosses.length).toBeLessThanOrEqual(3);
    expect(ev.plate).toBeDefined();
    const m = craftMetrics(c, pancake);
    expect(m.prop).toBe('pancake');
    expect(m.tosses).toBe(ev.tosses.length);
    expect(m.flips).toBe(m.tosses);
    expect(m.caught).toBe(m.tosses);
    expect(m.apexCm).toBeGreaterThan(20);
    expect(m.apexCm).toBeLessThan(45);
    expect(m.gripCm).toBeLessThan(6);
    expect(m.plateCm).toBeLessThan(4);
    judged(m);
  });
});

describe('painting at an easel', () => {
  it('dips, strokes of paint on the canvas, a step back with the head tilted, the brush held up, more paint; passes the judge', () => {
    for (const d of [canvas, lefty]) {
      const c = clipOf(d), ev = htOf(c)!.craft as { dips: unknown[]; back: unknown[]; fwd: unknown[]; sight?: unknown };
      expect(ev.dips.length).toBeGreaterThanOrEqual(3);
      expect(ev.back.length).toBe(1);
      expect(ev.fwd.length).toBe(1);
      expect(ev.sight).toBeDefined();
      const m = craftMetrics(c, d);
      expect(m.prop).toBe('canvas');
      expect(m.strokes).toBeGreaterThanOrEqual(4);
      expect(m.inkCm).toBeGreaterThan(60);
      expect(m.colours).toBeGreaterThanOrEqual(3);
      expect(m.backCm).toBeGreaterThan(25);
      expect(m.tiltDeg).toBeGreaterThan(7);
      judged(m);
    }
    // the views turn to the brush side, past the canvas
    expect(craftViewYaw(clipOf(canvas))).toBe(-35);
    expect(craftViewYaw(clipOf(pool))).toBeUndefined();
  });
});

describe('playing pool', () => {
  it('bent over the cue, the bridge planted on the cloth, practice strokes, the shot pots the object ball; passes the judge', () => {
    const c = clipOf(pool), ev = htOf(c)!.craft as { practice: unknown[]; shot: { hit: number }; collide: number; pocket: number };
    expect(ev.practice.length).toBeGreaterThanOrEqual(2);
    expect(ev.collide).toBeGreaterThan(ev.shot.hit);
    expect(ev.pocket).toBeGreaterThan(ev.collide);
    const m = craftMetrics(c, pool);
    expect(m.prop).toBe('pool');
    expect(m.trunkDeg).toBeGreaterThan(50);
    expect(m.chinCm).toBeLessThan(35);
    expect(m.bridgeCm).toBeLessThan(1);
    expect(m.bridgeYCm).toBeLessThan(3);
    expect(m.cueBallM).toBeGreaterThan(0.15);
    expect(m.potted).toBe(1);
    judged(m);
  });
});
