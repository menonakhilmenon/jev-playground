// Kitchen prep and sawing: chopping vegetables, kneading dough, sawing a plank (prep.ts riding on handtool.ts's run,
// compile.ts handToolSegment, props.ts KITCHEN / PREP_HAND, script.ts promptNote, selfcorrect.ts handToolPart).
// docs/prep.md. With HUMANOID_CHOP=0 / HUMANOID_KNEAD=0 / HUMANOID_SAW=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { handToolRunOf } from '../../src/humanoid/handtool.js';
import { PREP_STAGING, prepOf, sawVerbOf } from '../../src/humanoid/prep.js';
import { promptNote } from '../../src/humanoid/direct/script.js';
import { handToolPart } from '../../src/humanoid/direct/selfcorrect.js';
import { prepMetrics } from '../../scripts/prep-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], seed = 7101): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
  lively: { seed, stance: 'square', intensity: 'subtle', headTilt: 'level' },
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/kitchen/before, seeds 7101-7106): a forward bend with the arms reaching low
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const bend = { head: 'look_down', spine: 'lean_forward' } as const;
const chop = decision('chop vegetables', [beat(0, bend, t(700, 300)), beat(1, { ...bend, right_arm: 'reach_down' }, t(900, 1600))], ['steps up to the counter', 'chops the vegetables with quick knife strokes']);
const chopL = decision('dice carrots with your left hand', chop.beats, ['dices the carrots'], 7104);
const knead = decision('knead dough', [beat(0, { ...bend, left_arm: 'reach_down', right_arm: 'reach_down' }, t(800, 2000))], ['kneads the dough with both hands']);
const saw = decision('saw a piece of wood', [beat(0, bend, t(700, 300)), beat(1, { ...bend, right_arm: 'reach_forward' }, t(800, 1500))], ['sets up to saw the wood', 'saws the wood with push-pull strokes']);
const saw2 = decision('cut a plank with a handsaw', saw.beats, ['braces the plank', 'saws through it'], 7105);

const clips = new Map<string, HumanoidClip>();
const key = (d: SequenceDecision) => `${d.prompt}#${(d as { lively?: { seed: number } }).lively?.seed}`;
const clipOf = (d: SequenceDecision) => { if (!clips.has(key(d))) clips.set(key(d), compileClip(d)); return clips.get(key(d))!; };
const m = (d: SequenceDecision) => prepMetrics(clipOf(d), d)!;
const heldOf = (c: HumanoidClip) => (c as { held?: { object: string; side: string }[] }).held ?? [];
const seatOf = (c: HumanoidClip) => (c as { seats?: { kind: string; prep?: { kind: string; slices?: unknown[]; drop?: number } }[] }).seats?.[0];
const hardFails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => `${r.name}: ${r.detail}`); };
const smooth = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).find((r) => r.name === 'smoothness')?.pass; };

describe('prep words', () => {
  it('reads the work', () => {
    for (const p of ['chop vegetables', 'chop an onion', 'dice carrots', 'cut vegetables on a cutting board', 'slice a cucumber', 'mince garlic', 'chop up the vegetables']) expect(prepOf(p)?.kind, p).toBe('chop');
    expect(prepOf('chop an onion')?.food).toBe('onion');
    expect(prepOf('chop vegetables')?.food).toBe('carrot');
    for (const p of ['knead dough', 'knead bread dough', 'make bread', 'knead the pizza dough', 'kneading dough']) expect(prepOf(p)?.kind, p).toBe('knead');
    for (const p of ['saw a piece of wood', 'saw wood', 'cut a plank with a handsaw', 'saw the plank in half', 'saw a log', 'saw a board', 'saw off a branch', 'sawing a piece of wood', 'cut wood with a saw']) expect(prepOf(p)?.kind, p).toBe('saw');
    expect(prepOf('dice carrots with your left hand')?.side).toBe('l');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['chop chop', 'karate chop', 'do a karate chop', 'eat with chopsticks', 'chop wood with an axe', 'chop down a tree', 'eat a pork chop', 'cut the cake', 'roll the dice', 'knead a muscle', 'knead my shoulders', 'knead the knots in your back', 'saw the movie', 'i saw a bird', 'he saw a ghost and ran', 'play on a seesaw', 'she saw a piece of wood and picked it up', 'you saw a ghost', 'walk and chop vegetables', 'wave hello'])
      expect(prepOf(p), p).toBeUndefined();
  });
  it('"saw" is the verb only in its imperative / cutting uses (the script writer is told so)', () => {
    for (const p of ['saw a piece of wood', 'saw the plank in half', 'sawing a log', 'cut a board with a handsaw']) { expect(sawVerbOf(p), p).toBe(true); expect(promptNote(p), p).toMatch(/verb/); }
    for (const p of ['i saw a bird', 'he saw a ghost and ran', 'saw the movie', 'they saw the plank fall', 'look at what you saw', 'chop vegetables']) { expect(sawVerbOf(p), p).toBe(false); expect(promptNote(p), p).toBe(''); }
  });
});

describe('prep runs', () => {
  it('stage the whole clip on handtool.ts\'s run; self-correct keeps every part; each switch turns its kind off', () => {
    expect(handToolRunOf(chop)?.spec.kind).toBe('chop');
    expect(handToolRunOf(chop)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    expect(handToolRunOf(knead)?.spec.kind).toBe('knead');
    expect(handToolRunOf(saw)?.spec.kind).toBe('saw');
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(handToolPart(saw, 1, p)).toBe(true);
    for (const k of ['chop', 'knead', 'saw'] as const) {
      const was = PREP_STAGING[k]; PREP_STAGING[k] = false;
      try {
        expect(handToolRunOf({ chop, knead, saw }[k])).toBeUndefined();
        if (k === 'saw') expect(promptNote('saw a piece of wood')).toBe('');
        for (const o of (['chop', 'knead', 'saw'] as const).filter((x) => x !== k)) expect(handToolRunOf({ chop, knead, saw }[o])?.spec.kind).toBe(o);
      } finally { PREP_STAGING[k] = was; }
    }
  });
});

describe('chopping vegetables', () => {
  it('a knife rocking on its tip through the food at ~3.5 Hz, the guide hand on it behind the blade, slices', () => {
    for (const d of [chop, chopL]) {
      const c = clipOf(d);
      expect(seatOf(c)?.kind).toBe('kitchen');
      expect(seatOf(c)?.prep?.kind).toBe('chop');
      expect(heldOf(c).find((h) => h.object === 'chef_knife')?.side).toBe(d === chopL ? 'l' : 'r');
      const r = m(d);
      expect(r.strokes).toBeGreaterThanOrEqual(24);
      expect(r.hz).toBeGreaterThanOrEqual(3);
      expect(r.hz).toBeLessThanOrEqual(4);
      expect(r.lift).toBeGreaterThanOrEqual(3);
      expect(r.lift).toBeLessThanOrEqual(6);
      expect(r.tip).toBeLessThan(0.6);
      expect(r.guide).toBeLessThan(1);
      expect(r.creep).toBeGreaterThanOrEqual(6);
      expect(r.slices).toBeGreaterThanOrEqual(24);
      expect(hardFails(d)).toEqual([]);
      expect(smooth(d)).toBe(true);
    }
  });
});

describe('kneading dough', () => {
  it('both heels push the dough down and away, a fold and a quarter turn, 5-7 cycles at ~0.9 Hz', () => {
    const c = clipOf(knead);
    expect(seatOf(c)?.prep?.kind).toBe('knead');
    const r = m(knead);
    expect(r.strokes).toBeGreaterThanOrEqual(5);
    expect(r.strokes).toBeLessThanOrEqual(7);
    expect(r.hz).toBeGreaterThanOrEqual(0.8);
    expect(r.hz).toBeLessThanOrEqual(1.2);
    expect(r.depth).toBeGreaterThanOrEqual(3);
    expect(r.onDough).toBeLessThan(1);
    expect(r.lean).toBeGreaterThanOrEqual(20);
    expect(r.turns).toBeGreaterThanOrEqual(450);
    expect(hardFails(knead)).toEqual([]);
    expect(smooth(knead)).toBe(true);
  });
});

describe('sawing a plank', () => {
  it('the free hand pins the plank, long strokes at ~45 deg in the kerf with the elbow in line, the offcut drops', () => {
    for (const d of [saw, saw2]) {
      const c = clipOf(d);
      expect(seatOf(c)?.kind).toBe('workbench');
      expect(seatOf(c)?.prep?.drop).toBeGreaterThan(0);
      expect(heldOf(c).find((h) => h.object === 'handsaw')?.side).toBe('r');
      const r = m(d);
      expect(r.strokes).toBeGreaterThanOrEqual(12);
      expect(r.hz).toBeGreaterThanOrEqual(1.5);
      expect(r.hz).toBeLessThanOrEqual(2);
      expect(r.len).toBeGreaterThanOrEqual(25);
      expect(r.len).toBeLessThanOrEqual(35);
      expect(r.angle).toBeGreaterThanOrEqual(38);
      expect(r.angle).toBeLessThanOrEqual(52);
      expect(r.kerf).toBeLessThan(1);
      expect(r.elbow).toBeLessThan(3);
      expect(r.pin).toBeLessThan(1);
      expect(r.drop).toBe('yes');
      expect(hardFails(d)).toEqual([]);
      expect(smooth(d)).toBe(true);
    }
  });
});
