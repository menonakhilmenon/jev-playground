// Grooming near the body: brushing the teeth, combing / brushing the hair, washing the hands and the face, scratching
// the head, a hat on / off, tying the hair up (groom.ts, compile.ts groomSegment, selfcorrect.ts groomPart, props.ts
// GROOM_PROPS). docs/groom.md. With HUMANOID_GROOM=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { GROOM_STAGING, groomOf, groomRunOf } from '../../src/humanoid/groom.js';
import { groomPart } from '../../src/humanoid/direct/selfcorrect.js';
import { groomMetrics } from '../../scripts/groom-metrics.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/index.js';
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

// the router's picks in the UI-path runs (out/groom/before, seed 4301)
const teeth = decision('brush your teeth', [
  beat(0, { head: 'look_down', spine: 'lean_forward' }, { timing: { moveMs: 700, holdMs: 300 } }),
  beat(1, { head: 'look_down', spine: 'lean_forward', right_arm: 'hand_to_mouth' }, { timing: { moveMs: 1000, holdMs: 2400 } }),
], ['looks down and prepares to brush', 'mimes brushing the teeth with the right hand']);
const comb = decision('comb your hair', [beat(0, { head: 'look_down', right_arm: 'scratch_head' }, { timing: { moveMs: 800, holdMs: 1200 } })], ['combs the hair with the right hand in three strokes']);
const hands = decision('wash your hands', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'clap', right_arm: 'clap' }, { timing: { moveMs: 900, holdMs: 300 } }),
  beat(1, { head: 'look_down', spine: 'lean_forward', left_arm: 'clap', right_arm: 'clap' }, { timing: { moveMs: 1200, holdMs: 1200 } }),
], ['brings both hands together to begin washing', 'rubs both hands together briskly']);
const face = decision('wash your face', [beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'hand_to_forehead', right_arm: 'hand_to_forehead' }, { timing: { moveMs: 1200, holdMs: 600 } })], ['washes the face with both hands']);
const scratch = decision('scratch your head', [beat(0, { head: 'tilt_left', spine: 'lean_forward', right_arm: 'scratch_head' }, { timing: { moveMs: 900, holdMs: 1800 } })], ['scratches the top of the head with the right hand three times']);
const hat = decision('put on a hat', [beat(0, { head: 'look_down', right_arm: 'salute' }, { timing: { moveMs: 1100, holdMs: 500 } })], ['mimes putting on a hat']);
const hatOff = decision('take off your hat', [beat(0, { right_arm: 'salute' }, { timing: { moveMs: 1100, holdMs: 500 } })], ['takes the hat off']);
const tie = decision('tie your hair up', [beat(0, { right_arm: 'scratch_head' }, { timing: { moveMs: 800, holdMs: 1200 } })], ['ties the hair up']);

/** Runs f with the staging off (restoring whatever it was: under HUMANOID_GROOM=0 it stays off). */
const old = <T>(f: () => T): T => { const was = GROOM_STAGING.on; GROOM_STAGING.on = false; try { return f(); } finally { GROOM_STAGING.on = was; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => groomMetrics(clipOf(d), d);
const fails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && ['floor_penetration', 'limb_through_body', 'bone_length_stability', 'anatomically_impossible'].includes(r.name)).map((r) => `${r.name}: ${r.detail}`); };

describe('grooming words', () => {
  it('names the action and the hand', () => {
    expect(groomOf('brush your teeth')?.kind).toBe('teeth');
    expect(groomOf('she brushes her teeth before bed')?.kind).toBe('teeth');
    expect(groomOf('comb your hair')?.kind).toBe('comb');
    expect(groomOf('brush your hair')?.kind).toBe('hairbrush');
    expect(groomOf('wash your hands')?.kind).toBe('hands');
    expect(groomOf('wash your face')?.kind).toBe('face');
    expect(groomOf('scratch your head')?.kind).toBe('scratch');
    expect(groomOf('he scratches his head in confusion')?.kind).toBe('scratch');
    expect(groomOf('put on a hat')?.kind).toBe('hat_on');
    expect(groomOf('take off your hat')?.kind).toBe('hat_off');
    expect(groomOf('tie your hair up')?.kind).toBe('tie');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['brush off the criticism', 'brush past someone', 'wash your hands of it', 'comb through the data', 'hats off to you', 'scratch the surface', 'face the music', 'wash the car', 'brush the dog', 'paint with a brush', 'walk forward'])
      expect(groomOf(p), p).toBeUndefined();
  });
});

describe('grooming runs', () => {
  it('stage the standing beats; self-correct keeps every part', () => {
    expect(groomRunOf(teeth)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(groomPart(comb, 0, p)).toBe(true);
    expect(groomRunOf(decision('walk forward', [beat(0, {}, { root: 'step_forward' })], ['walks forward']))).toBeUndefined();
    expect(old(() => groomRunOf(teeth))).toBeUndefined();
    expect(old(() => groomPart(comb, 0, 'right_arm'))).toBe(false);
  });
});

describe('brushing the teeth', () => {
  it('scrubs at ~4-5 Hz with a toothbrush over the front and both sides, the hand on the mouth', () => {
    const r = m(teeth);
    expect(r.prop).toContain('toothbrush');
    expect(r.strokes).toBeGreaterThanOrEqual(18);
    expect(r.rate).toBeGreaterThanOrEqual(3.8);
    expect(r.rate).toBeLessThanOrEqual(5.2);
    expect(r.cover).toBe('F+L+R');
    expect(r.err).toBeLessThanOrEqual(2);
    expect(r.pen).toBeLessThanOrEqual(1);
    expect(fails(teeth)).toEqual([]);
  });
});

describe('combing / brushing the hair', () => {
  it('sweeps back over the scalp with the comb (or a hairbrush), on the head', () => {
    for (const d of [comb, decision('brush your hair', comb.beats, ['brushes the hair'])]) {
      const r = m(d);
      expect(r.prop, d.prompt).toMatch(/comb|hairbrush/);
      expect(r.strokes).toBeGreaterThanOrEqual(3);
      expect(r.err).toBeLessThanOrEqual(2);
      expect(r.pen).toBeLessThanOrEqual(3);
      expect(r.penShare).toBeLessThanOrEqual(0.05);
      expect(fails(d)).toEqual([]);
    }
  });
});

describe('washing', () => {
  it('the hands: palm over palm, laced and the backs, ~3 Hz', () => {
    const r = m(hands);
    expect(r.on).toBeGreaterThanOrEqual(3.5);
    expect(r.strokes).toBeGreaterThanOrEqual(9);
    expect(r.rate).toBeGreaterThanOrEqual(2.3);
    expect(r.rate).toBeLessThanOrEqual(3.6);
    expect(r.cover).toBe('P+I+B');
    expect(r.err).toBeLessThanOrEqual(2);
    expect(fails(hands)).toEqual([]);
  });
  it('the face: cupped hands brought up to the face, repeated, not through the head', () => {
    const r = m(face);
    expect(r.strokes).toBeGreaterThanOrEqual(2);
    expect(r.err).toBeLessThanOrEqual(2);
    expect(r.pen).toBeLessThanOrEqual(2.5);
    expect(r.penShare).toBeLessThanOrEqual(0.05);
    expect(fails(face)).toEqual([]);
  });
});

describe('scratching the head', () => {
  it('fingertips on the scalp with a small fast oscillation and a puzzled tilt', () => {
    const r = m(scratch);
    expect(r.strokes).toBeGreaterThanOrEqual(8);
    expect(r.rate).toBeGreaterThanOrEqual(3);
    expect(r.err).toBeLessThanOrEqual(1.5);
    expect(Number(r.cover.replace('tilt', ''))).toBeGreaterThanOrEqual(8);
    expect(fails(scratch)).toEqual([]);
  });
});

describe('a hat, the hair tied up', () => {
  it('puts the hat on the head (and takes it off), the hands on the brim', () => {
    const on = m(hat), off = m(hatOff);
    expect(on.prop).toBe('hat');
    expect(on.cover).toBe('on head');
    expect(on.err).toBeLessThanOrEqual(2);
    expect(off.prop).toBe('hat');
    expect(off.cover).toBe('in hands');
    expect(fails(hat)).toEqual([]);
    expect(fails(hatOff)).toEqual([]);
  });
  it('ties the hair up behind the head without the hands passing through it', () => {
    const r = m(tie);
    expect(r.kind).toBe('tie');
    const g = (clipOf(tie) as { groom?: { kind: string; t0: number; t1: number }[] }).groom?.[0];
    expect(g?.kind).toBe('tie');
    expect(g!.t1 - g!.t0).toBeGreaterThanOrEqual(4000);
    expect(r.pen).toBeLessThanOrEqual(1.5);
    expect(fails(tie)).toEqual([]);
  });
});

describe('the old behaviour', () => {
  it('HUMANOID_GROOM=0 / staging off: no grooming staging, no props', () => {
    const c = old(() => compileClip(teeth));
    expect((c as { groom?: unknown }).groom).toBeUndefined();
    expect(((c as { held?: { object: string }[] }).held ?? []).some((h) => h.object === 'toothbrush')).toBe(false);
  });
});
