// Swimming (swim.ts, compile.ts swimSegment, selfcorrect.ts swimPart, judge/checks.ts clip.swim). docs/swim.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { SWIM_STAGING, swimOf, swimRunOf } from '../../src/humanoid/swim.js';
import { swimPart } from '../../src/humanoid/direct/selfcorrect.js';
import { swimMetrics } from '../../scripts/swim-metrics.js';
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

// the router's picks in the UI-path runs (out/swim/before, seed 4101)
const free = decision('swim freestyle', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'raise_overhead', right_arm: 'swing_back' }, { timing: { moveMs: 700, holdMs: 300 } }),
  beat(1, { head: 'look_left', spine: 'twist_left', left_arm: 'swing_back', right_arm: 'raise_overhead', legs: 'march' }, { timing: { moveMs: 1600, holdMs: 1800 } }),
], ['gets into a freestyle swimming rhythm in place', 'swims freestyle in place with alternating arm strokes']);
const breast = decision('swim breaststroke', [
  beat(0, { spine: 'lean_forward', left_arm: 'arm_out_side', right_arm: 'arm_out_side' }, { timing: { moveMs: 2100, holdMs: 300 } }),
], ['mimes three breaststroke cycles in place']);
const back = decision('swim backstroke', [
  beat(0, { head: 'look_up', spine: 'lean_back' }, { timing: { moveMs: 800, holdMs: 300 } }),
  beat(1, { head: 'look_up', spine: 'lean_back', left_arm: 'raise_overhead', right_arm: 'raise_overhead' }, { timing: { moveMs: 2400, holdMs: 400 } }),
], ['leans back to set up the backstroke', 'mimes two alternating backstroke cycles with overhead arm sweeps']);
const dog = decision('doggy paddle', [
  beat(0, { head: 'look_up', spine: 'lean_forward' }, { timing: { moveMs: 500, holdMs: 1000 } }),
  beat(1, { head: 'look_up', spine: 'lean_forward' }, { timing: { moveMs: 600, holdMs: 600 } }),
], ['mimes alternating short doggy-paddle strokes', 'finishes the paddle with the right arm reaching forward']);
const tread = decision('tread water', [
  beat(0, { left_arm: 'swing_forward', right_arm: 'swing_back', legs: 'march' }, { timing: { moveMs: 800, holdMs: 3000 } }),
], ['marches in place with loose alternating arm swings']);
const laps = decision('swim laps', [beat(0, { spine: 'lean_forward' }, { timing: { moveMs: 2000, holdMs: 1000 } })], ['swims laps']);

const old = <T>(f: () => T): T => { SWIM_STAGING.on = false; try { return f(); } finally { SWIM_STAGING.on = true; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const metrics = (d: SequenceDecision) => swimMetrics(clipOf(d), d.prompt);
const seatsOf = (c: HumanoidClip) => ((c as HumanoidClip & { seats?: { kind: string }[] }).seats ?? []).map((s) => s.kind);
const fails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass).map((r) => `${r.name}: ${r.detail}`); };

describe('swim words', () => {
  it('names the stroke a prompt swims', () => {
    expect(swimOf('swim freestyle')?.stroke).toBe('free');
    expect(swimOf('do the front crawl')?.stroke).toBe('free');
    expect(swimOf('swim')?.stroke).toBe('free');
    expect(swimOf('go for a swim')?.stroke).toBe('free');
    expect(swimOf('swim breaststroke')?.stroke).toBe('breast');
    expect(swimOf('swim backstroke')?.stroke).toBe('back');
    expect(swimOf('swim on your back')?.stroke).toBe('back');
    expect(swimOf('doggy paddle')?.stroke).toBe('dog');
    expect(swimOf('do the dog paddle')?.stroke).toBe('dog');
    expect(swimOf('tread water')?.stroke).toBe('tread');
    expect(swimOf('swim laps')).toEqual({ stroke: 'free', laps: true });
    expect(swimOf('swim across the pool')).toEqual({ stroke: 'free', laps: true });
    expect(swimOf('swim freestyle')?.laps).toBe(false);
  });
  it('leaves the look-alikes alone', () => {
    for (const p of ['my head is swimming', 'swimming in paperwork', 'sink or swim', 'it went swimmingly', 'the room is swimming', 'swimming in debt', 'walk to the swimming pool', 'crawl on the floor', 'wave hello']) {
      expect(swimOf(p), p).toBeUndefined();
    }
  });
  it('stages every beat; off with HUMANOID_SWIM=0', () => {
    expect(swimRunOf(free)!.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    expect(old(() => swimRunOf(free))).toBeUndefined();
    expect(swimPart(free, 1, 'legs')).toBe(true);
    expect(swimPart(decision('wave hello', [beat(0, {})], ['waves']), 0, 'legs')).toBe(false);
  });
});

describe('swimming in a pool', () => {
  it('draws a pool and marks the swim window for the judge', () => {
    for (const d of [free, breast, back, dog, tread]) {
      const c = clipOf(d) as HumanoidClip & { swim?: { kind: string; water: number }[]; seats?: { kind: string; h: number }[] };
      expect(seatsOf(c), d.prompt).toContain('pool');
      expect(c.swim?.[0]?.water).toBe(c.seats!.find((s) => s.kind === 'pool')!.h);
    }
    // the old behaviour: on the floor, no pool
    expect(seatsOf(old(() => compileClip(free)))).not.toContain('pool');
  });
  it('freestyle: prone at the surface, alternating arms with a recovery over the water, breaths, a flutter kick, travel', () => {
    const m = metrics(free);
    expect(m.trunk).toBeLessThan(15);
    expect(m.rate).toBeGreaterThan(45);
    expect(m.rate).toBeLessThan(65);
    expect(m.phase).toBeGreaterThan(140);
    expect(m.above).toBeGreaterThan(0.15);
    expect(m.above).toBeLessThan(0.5);
    expect(m.hi).toBeGreaterThan(20);
    expect(m.lo).toBeLessThan(-40);
    expect(m.breaths).toBeGreaterThanOrEqual(2);
    expect(m.out).toBeLessThan(0.4);
    expect(m.kick).toBeGreaterThan(2);
    expect(m.speed).toBeGreaterThan(0.8);
    expect(m.surface).toBe(1);
  });
  it('breaststroke: symmetric arms under the water, a breath and a frog kick each stroke', () => {
    const m = metrics(breast);
    expect(m.trunk).toBeLessThan(15);
    expect(m.phase).toBeLessThan(30);
    expect(m.hi).toBeLessThan(5);
    expect(m.breaths).toBeGreaterThanOrEqual(3);
    expect(m.kick).toBeGreaterThan(0.4);
    expect(m.kick).toBeLessThan(0.7);
    expect(m.speed).toBeGreaterThan(0.5);
  });
  it('backstroke: supine with the face out, alternating straight-arm recovery, a flutter kick', () => {
    const m = metrics(back);
    expect(m.trunk).toBeLessThan(15);
    expect(m.out).toBeGreaterThan(0.95);
    expect(m.phase).toBeGreaterThan(140);
    expect(m.above).toBeGreaterThan(0.25);
    expect(m.hi).toBeGreaterThan(35);
    expect(m.kick).toBeGreaterThan(1.5);
    expect(m.speed).toBeGreaterThan(0.6);
  });
  it('doggy paddle: inclined, the head out, short alternating paddles', () => {
    const m = metrics(dog);
    expect(m.trunk).toBeGreaterThan(25);
    expect(m.trunk).toBeLessThan(50);
    expect(m.out).toBeGreaterThan(0.9);
    expect(m.rate).toBeGreaterThan(60);
    expect(m.phase).toBeGreaterThan(140);
    expect(m.hi).toBeLessThan(15);
    expect(m.speed).toBeGreaterThan(0.2);
  });
  it('tread water: upright with the head out, sculling, an eggbeater kick, no travel', () => {
    const m = metrics(tread);
    expect(m.trunk).toBeGreaterThan(70);
    expect(m.out).toBeGreaterThan(0.9);
    expect(m.rate).toBeGreaterThan(50);
    expect(m.above).toBe(0);
    expect(m.kick).toBeGreaterThan(0.6);
    expect(m.travel).toBeLessThan(0.2);
  });
  it('laps swim further', () => {
    expect(metrics(laps).travel).toBeGreaterThan(metrics(free).travel + 2);
  });
  it('passes every Tier-1 check in the water', () => {
    for (const d of [free, breast, back, dog, tread, laps]) expect(fails(d), d.prompt).toEqual([]);
  });
  it('the judge holds the body at the surface', () => {
    // a clip whose swimmer sinks to the floor fails feet_grounded (the surface check) in the window
    const c = clipOf(free) as HumanoidClip & { swim: { kind: string; t0: number; t1: number; water: number }[] };
    const sunk = { ...c, swim: c.swim.map((w) => ({ ...w, water: w.water + 1 })) } as HumanoidClip;
    const res = runHumanoidChecks(sunk, sampleTrace(sunk, recommendedSampleCount(sunk)), free);
    expect(res.find((r) => r.name === 'feet_grounded')!.pass).toBe(false);
  });
});
