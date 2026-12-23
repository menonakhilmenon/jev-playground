// Hand tasks at a desk, a table or a counter (table.ts, compile.ts tableSegment, props.ts TABLE_PROPS / TABLE_HAND,
// chair.ts seatedParams, selfcorrect.ts tablePart). docs/table.md. With HUMANOID_TABLE=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { TABLE_STAGING, tableOf, tableRunOf } from '../../src/humanoid/table.js';
import { tablePart } from '../../src/humanoid/direct/selfcorrect.js';
import { tableMetrics } from '../../scripts/table-metrics.js';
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

// the router's picks in the UI-path runs (out/table/before, seed 4801)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const down = { head: 'look_down', spine: 'lean_forward' } as const;
const typing = decision('type on a keyboard', [
  beat(0, down, t(700, 300)),
  beat(1, { ...down, left_arm: 'reach_forward', right_arm: 'reach_forward' }, t(600, 2400)),
], ['looks down toward the keyboard', 'types briskly on the keyboard with both hands']);
const stir = decision('cook stirring a pot', [
  beat(0, down, t(700, 300)),
  beat(1, { ...down, left_arm: 'cross_chest', right_arm: 'reach_forward' }, t(1000, 2400)),
], ['looks down toward the pot', 'stirs the imaginary pot with the right hand in steady circles']);
const eat = decision('eat with a fork', [beat(0, { ...down, right_arm: 'reach_forward' }, t(1100, 500))], ['mimes lifting a forkful to the mouth and eating']);
const drink = decision('drink from a cup', [beat(0, { ...down, right_arm: 'hand_to_mouth' }, t(1200, 500))], ['mimes bringing a cup to the mouth for a sip, then lowering the hand']);
const coffee = decision('sip a hot coffee', [beat(0, { ...down, right_arm: 'hand_to_mouth' }, t(1100, 600))], ['carefully mimes lifting a hot coffee and taking a sip']);
const one = (p: string, action: string) => decision(p, [beat(0, {}, t(1200, 2000))], [action]);

/** Runs f with the staging off (restoring whatever it was: under HUMANOID_TABLE=0 it stays off). */
const old = <T>(f: () => T): T => { const was = TABLE_STAGING.on; TABLE_STAGING.on = false; try { return f(); } finally { TABLE_STAGING.on = was; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => tableMetrics(clipOf(d), d);
const num = (s: string) => parseFloat(s);
const heldOf = (c: HumanoidClip) => (c as { held?: { object: string }[] }).held ?? [];
const hardFails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => `${r.name}: ${r.detail}`); };

describe('table words', () => {
  it('names the task, the vessel and the variant', () => {
    expect(tableOf('type on a keyboard')?.kind).toBe('type');
    expect(tableOf('work at your computer')).toMatchObject({ kind: 'type', mouse: true });
    expect(tableOf('cook stirring a pot')?.kind).toBe('stir');
    expect(tableOf('stir the soup')?.kind).toBe('stir');
    expect(tableOf('eat with a fork')?.kind).toBe('eat');
    expect(tableOf('eat soup with a spoon')?.kind).toBe('soup');
    expect(tableOf('drink from a cup')).toMatchObject({ kind: 'drink', vessel: 'cup' });
    expect(tableOf('sip a hot coffee')).toMatchObject({ kind: 'drink', vessel: 'mug' });
    expect(tableOf('drink a glass of water')).toMatchObject({ kind: 'drink', vessel: 'glass', gulps: true });
    expect(tableOf('write a letter')?.kind).toBe('write');
    expect(tableOf('sign the paper')).toMatchObject({ kind: 'write', sign: true });
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['what type of person are you', 'cook up a plan', 'eat your words', 'drink in the view', 'stir up trouble', 'walk forward', 'type on a keyboard while standing'])
      expect(tableOf(p), p).toBeUndefined();
  });
});

describe('table runs', () => {
  it('stage the whole clip; self-correct keeps every part', () => {
    expect(tableRunOf(typing)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(tablePart(typing, 1, p)).toBe(true);
    expect(tableRunOf(one('walk forward', 'walks forward'))).toBeUndefined();
    expect(old(() => tableRunOf(typing))).toBeUndefined();
  });
});

describe('typing', () => {
  it('seated at a desk, the hands on the keyboard, bursts of taps, the eyes on the monitor', () => {
    const c = clipOf(typing);
    expect((c as { seats?: { kind: string }[] }).seats?.[0]?.kind).toBe('computer');
    const r = m(typing);
    expect(num(r.seated)).toBeGreaterThan(95);
    expect(num(r.kb)).toBeLessThan(4);
    expect(r.tap).toBeGreaterThan(3);
    expect(num(r.gaze)).toBeGreaterThan(70);
    expect(hardFails(typing)).toEqual([]);
  });
});

describe('cooking', () => {
  it('a ladle circling in the pot at ~1 Hz, the other hand on the handle', () => {
    const c = clipOf(stir);
    expect((c as { seats?: { kind: string }[] }).seats?.[0]?.kind).toBe('stove');
    expect(heldOf(c).some((h) => h.object === 'ladle')).toBe(true);
    const r = m(stir);
    expect(num(r.stirR)).toBeGreaterThan(3);
    expect(num(r.stirR)).toBeLessThan(9);
    expect(num(r.rev)).toBeGreaterThan(0.7);
    expect(num(r.rev)).toBeLessThan(1.3);
    expect(num(r.inPot)).toBeGreaterThan(50);
    expect(hardFails(stir)).toEqual([]);
  });
});

describe('eating', () => {
  it('seated at a plate, the fork to the mouth 3-5 times', () => {
    const c = clipOf(eat);
    expect(heldOf(c).some((h) => h.object === 'fork')).toBe(true);
    const r = m(eat);
    expect(num(r.seated)).toBeGreaterThan(95);
    expect(r.mouth).toBeGreaterThanOrEqual(3);
    expect(r.mouth).toBeLessThanOrEqual(5);
    expect(hardFails(eat)).toEqual([]);
  });
});

describe('drinking', () => {
  it('the cup at the lips with the head back 15-30 deg; a hot mug in two hands', () => {
    for (const d of [drink, coffee]) {
      const r = m(d);
      expect(r.mouth, d.prompt).toBeGreaterThanOrEqual(2);
      expect(num(r.pitch)).toBeGreaterThanOrEqual(15);
      expect(num(r.pitch)).toBeLessThanOrEqual(30);
      expect(num(r.lips)).toBeLessThan(2);
      expect(hardFails(d)).toEqual([]);
    }
    expect(heldOf(clipOf(drink)).some((h) => h.object === 'cup')).toBe(true);
    expect(heldOf(clipOf(coffee)).some((h) => h.object === 'mug')).toBe(true);
  });
});
