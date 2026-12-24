// Putting on makeup, shivering from the cold and blowing a kiss (selfcare.ts makeupProg / shiverProg / kissProg on
// mlb.ts's frame loop, compile.ts mlbSegment, props.ts / selfcareprops.ts the props). docs/selfcare.md.
// With HUMANOID_MAKEUP=0 / HUMANOID_SHIVER=0 / HUMANOID_KISS=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { mlbOf, mlbRunOf, type ClipMlb } from '../../src/humanoid/mlb.js';
import { KISS_STAGING, MAKEUP_STAGING, SHIVER_STAGING } from '../../src/humanoid/selfcare.js';
import { mlbPart } from '../../src/humanoid/direct/selfcorrect.js';
import { selfcareMetrics } from '../../scripts/selfcare-metrics.js';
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
// the planner's beats in the UI-path runs (out/selfcare/before, seed 8001)
const makeup = (prompt: string) => decision(prompt, [
  beat(0, { head: 'tilt_left', spine: 'lean_forward', left_arm: 'hand_on_hip' }, t(700, 300)),
  beat(1, { head: 'tilt_left', spine: 'lean_forward', left_arm: 'hand_on_hip', right_arm: 'hand_to_forehead' }, t(1100, 700)),
], ['checks an imaginary mirror', 'dabs imaginary makeup onto the forehead with the right hand']);
const shiver = decision('shiver from the cold', [beat(0, { head: 'look_down', spine: 'slump', left_arm: 'cross_chest', right_arm: 'cross_chest' }, t(1200, 1500))], ['hunches and shivers']);
const kiss = (prompt: string) => decision(prompt, [beat(0, { head: 'tilt_right', spine: 'lean_forward', right_arm: 'hand_to_mouth' }, t(1100, 500))], ['brings the right hand to the mouth and blows a kiss toward the viewer']);
const brush = makeup('put on makeup'), lipstick = makeup('apply lipstick'), mascara = makeup('put on mascara');
const blow = kiss('blow a kiss'), air = kiss('air kiss');
const mlbOfClip = (c: HumanoidClip) => (c as { mlb?: ClipMlb[] }).mlb?.[0];
const heldOf = (c: HumanoidClip) => ((c as { held?: { object: string }[] }).held ?? []).map((h) => h.object);
const clips = new Map<SequenceDecision, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d)) clips.set(d, compileClip(d)); return clips.get(d)!; };
const judged = (m: { tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string }) => {
  expect(m.tier1).toBe('pass');
  for (const k of ['smooth', 'balance', 'grounded', 'sliding', 'timing'] as const) expect(m[k], k).toBe('pass');
};

describe('self-care words', () => {
  it('names makeup (and its applicator), shivering and a blown kiss (and its variant); leaves look-alikes alone', () => {
    for (const [p, tool] of [['put on makeup', 'brush'], ['do your makeup in the mirror', 'brush'], ['apply blush', 'brush'], ['put on some makeup', 'brush'],
      ['apply lipstick', 'lipstick'], ['put on lip gloss', 'lipstick'], ['paint her lips', 'lipstick'], ['put on mascara', 'mascara'], ['apply eyeliner', 'mascara']] as const) {
      expect(mlbOf(p)?.kind, p).toBe('makeup');
      expect(mlbOf(p)?.tool, p).toBe(tool);
    }
    for (const p of ['shiver from the cold', 'shiver', 'freezing cold', 'shiver and rub your arms', "it's so cold", 'teeth chattering in the cold', 'shivering in the snow'])
      expect(mlbOf(p)?.kind, p).toBe('shiver');
    for (const [p, v] of [['blow a kiss', 'blow'], ['blow a kiss to someone', 'blow'], ['blow kisses to the crowd', 'blow'], ['throw a kiss', 'blow'],
      ['blow a kiss with both hands', 'two'], ['air kiss', 'air'], ['kiss on both cheeks', 'air']] as const) {
      expect(mlbOf(p)?.kind, p).toBe('kiss');
      expect(mlbOf(p)?.variant, p).toBe(v);
    }
    expect(mlbOf('apply lipstick with the left hand')?.side).toBe('l');
    for (const p of ['make up a story', 'make up with a friend', 'take a makeup exam', 'kiss and make up', 'remove your makeup', 'apply for a job', 'lay the foundation',
      'send shivers down my spine', 'shiver with fear', 'shiver me timbers', 'freezing rain', 'a cold drink', 'give someone the cold shoulder', 'put food in the freezer',
      'kiss the ground', 'kiss goodbye to the money', 'blow out candles', 'blow your nose', 'blow up a balloon', 'the kiss of death', 'blow a bubble',
      'walk in the freezing cold', 'blow a kiss while walking'])
      expect(mlbOf(p), p).toBeUndefined();
  });
  it('stages the whole clip; self-correct keeps every part; off = the old clip', () => {
    for (const [d, sw] of [[brush, MAKEUP_STAGING], [shiver, SHIVER_STAGING], [blow, KISS_STAGING]] as const) {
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

describe('putting on makeup', () => {
  it('picks up the mirror and the brush, dabs the pot, strokes the cheeks off the skin, checks both sides, puts both down', () => {
    const c = clipOf(brush);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('makeup');
    expect(f.variant).toBe('brush');
    for (const k of ['reach', 'uncap', 'dab', 'up', 'strokes', 'check', 'cap', 'down', 'rest']) expect(f.phases?.[k], k).toBeDefined();
    expect(heldOf(c)).toEqual(expect.arrayContaining(['vanity', 'handmirror', 'makeupbrush']));
    const m = selfcareMetrics(c, brush)!;
    expect(m.strokes).toBeGreaterThanOrEqual(4);
    expect(m.mirrorPct).toBeGreaterThanOrEqual(90);
    expect(m.tipMinMm).toBeGreaterThan(0);
    expect(m.tipMedMm).toBeLessThan(15);
    expect(m.checkDeg).toBeGreaterThanOrEqual(12);
    expect(m.durS).toBeLessThanOrEqual(15);
    judged(m);
  }, 120_000);
  it('a lipstick along the lips (pressed after), a mascara wand up the lashes', () => {
    for (const [d, tool, obj] of [[lipstick, 'lipstick', 'lipstick'], [mascara, 'mascara', 'mascara']] as const) {
      const c = clipOf(d);
      const f = mlbOfClip(c)!;
      expect(f.variant).toBe(tool);
      expect(heldOf(c)).toContain(obj);
      if (tool === 'lipstick') expect(f.phases?.press).toBeDefined();
      const m = selfcareMetrics(c, d)!;
      expect(m.tipMinMm, tool).toBeGreaterThan(0);
      expect(m.tipMedMm, tool).toBeLessThan(15);
      expect(m.mirrorPct, tool).toBeGreaterThanOrEqual(90);
      expect(m.durS, tool).toBeLessThanOrEqual(12);
      judged(m);
    }
  }, 180_000);
});

describe('shivering from the cold', () => {
  it('hunches, hugs and rubs the arms, trembles fast and small, stamps, blows into cupped hands', () => {
    const c = clipOf(shiver);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('shiver');
    for (const k of ['hug', 'rub', 'stamps', 'blow', 'rubHands', 'rub2', 'tremor']) expect(f.phases?.[k], k).toBeDefined();
    const m = selfcareMetrics(c, shiver)!;
    expect(m.tremorHz).toBeGreaterThanOrEqual(7);
    expect(m.tremorHz).toBeLessThanOrEqual(12);
    expect(m.tremorMm).toBeGreaterThan(0.5);
    expect(m.tremorMm).toBeLessThan(5);
    expect(m.hugPct).toBeGreaterThanOrEqual(40);
    expect(m.rubs).toBeGreaterThanOrEqual(8);
    expect(m.shCm).toBeGreaterThanOrEqual(3);
    expect(m.stamps).toBeGreaterThanOrEqual(4);
    expect(m.blows).toBe(2);
    expect(m.cupS).toBeGreaterThanOrEqual(1);
    expect(m.durS).toBeLessThanOrEqual(13);
    judged(m);
  }, 120_000);
});

describe('blowing a kiss', () => {
  it('fingertips to the lips, a hold, the palm sweeping open forward and up; a second kiss', () => {
    const c = clipOf(blow);
    const m = selfcareMetrics(c, blow)!;
    expect(m.variant).toBe('blow');
    expect(m.kisses).toBe(2);
    expect(m.lipsCm).toBeLessThan(3);
    expect(m.holdMs).toBeGreaterThanOrEqual(300);
    expect(m.reachCm).toBeGreaterThanOrEqual(30);
    expect(m.palmUp).toBeGreaterThanOrEqual(0.4);
    expect(m.durS).toBeLessThanOrEqual(9);
    judged(m);
  }, 120_000);
  it('an air kiss leans in to each side with the head turned', () => {
    const c = clipOf(air);
    const m = selfcareMetrics(c, air)!;
    expect(m.variant).toBe('air');
    expect(m.kisses).toBeGreaterThanOrEqual(2);
    expect(m.sideCm).toBeGreaterThanOrEqual(5);
    expect(m.lipsCm).toBeGreaterThan(10);
    judged(m);
  }, 120_000);
});
