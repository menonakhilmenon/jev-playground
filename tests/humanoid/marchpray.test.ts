// Marching / attention (march.ts) and praying (pray.ts): compile.ts marchSegment / praySegment, selfcorrect.ts
// marchPart / prayPart, checks.ts march / pray windows. docs/marchpray.md. With HUMANOID_MARCH=0 / HUMANOID_PRAY=0 the
// staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { MARCH_STAGING, marchOf, marchRunOf } from '../../src/humanoid/march.js';
import { PRAY_STAGING, prayOf, prayRunOf } from '../../src/humanoid/pray.js';
import { marchPart, prayPart } from '../../src/humanoid/direct/selfcorrect.js';
import { marchMetrics, prayMetrics } from '../../scripts/marchpray-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/marchpray/before, seed 5101)
const soldier = decision('march like a soldier', [beat(0, { spine: 'proud_chest', left_arm: 'swing_forward', right_arm: 'swing_back', legs: 'march' })], ['marches in place like a soldier']);
const inPlace = decision('march in place', [beat(0, { left_arm: 'swing_forward', right_arm: 'swing_forward', legs: 'march' })], ['marches in place at an even pace']);
const salute = decision('salute and march', [
  beat(0, { spine: 'proud_chest', right_arm: 'swing_back' }),
  beat(1, { spine: 'proud_chest', right_arm: 'salute' }),
  beat(2, { spine: 'proud_chest' }),
  beat(3, { spine: 'proud_chest', left_arm: 'swing_forward', right_arm: 'swing_forward', legs: 'march' }, { root: 'step_forward' } as Partial<BeatDecision>),
], ['snaps to attention', 'salutes crisply with the right hand', 'snaps the right arm back to attention', 'marches forward four steps']);
const pray = decision('pray', [beat(0, { head: 'look_down', spine: 'bow', left_arm: 'cross_chest', right_arm: 'cross_chest' })], ['bows the head and clasps both hands in prayer']);
const kneel = decision('kneel and pray', [
  beat(0, { legs: 'kneel_right' }),
  beat(1, { head: 'look_down', spine: 'bow', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'kneel_right' }),
], ['kneels down on the right knee', 'bows the head and clasps the hands in prayer']);

const T = 120_000;
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };

describe('marching (march.ts)', () => {
  it('reads march / attention words and leaves look-alikes alone', () => {
    expect(MARCH_STAGING.on).toBe(true);
    expect(marchOf('march like a soldier')).toMatchObject({ kind: 'march', inPlace: false, salute: false, goose: false });
    expect(marchOf('march in place')?.inPlace).toBe(true);
    expect(marchOf('salute and march')).toMatchObject({ kind: 'march', salute: true });
    expect(marchOf('stand at attention')?.kind).toBe('attention');
    expect(marchOf('goose step across the square')?.goose).toBe(true);
    expect(marchOf('march ten paces')?.paces).toBe(10);
    for (const p of ['march madness', 'the march of time', 'a party in March', 'pay attention to the teacher', 'march up the stairs', 'march while playing the drum', 'march 3rd birthday']) expect(marchOf(p), p).toBeUndefined();
    expect(marchRunOf(salute)?.beats.length).toBe(4);
    expect(marchPart(salute, 3, 'legs')).toBe(true);
  });

  it('marches forward: the arms swing opposite to the legs up to shoulder height, the trunk rigid, the knees high, a halt', () => {
    const x = marchMetrics(clipOf(soldier), soldier);
    expect(x.staged).toMatch(/^march /);
    expect(x.travel).toBeGreaterThan(3);
    expect(x.armAmp).toBeGreaterThan(90);
    expect(x.armFwd).toBeGreaterThan(70);
    expect(Number(x.phase)).toBeGreaterThan(0.7);
    expect(x.pitchSd).toBeLessThan(2);
    expect(x.knee).toBeGreaterThan(45);
    expect(x.feet).toBeLessThan(18);
    expect(x.tier1).toBe('pass');
  }, T);

  it('marks time in place with higher knees, the arms opposite', () => {
    const x = marchMetrics(clipOf(inPlace), inPlace);
    expect(x.staged).toMatch(/spot/);
    expect(x.armFwd).toBeGreaterThan(70);
    expect(Math.abs(x.travel)).toBeLessThan(0.15);
    expect(x.knee).toBeGreaterThan(55);
    expect(Number(x.phase)).toBeGreaterThan(0.7);
    expect(x.tier1).toBe('pass');
  }, T);

  it('salutes (the right hand at the brow) before marching off', () => {
    const c = clipOf(salute);
    const m = (c as { march?: { salute?: boolean; events: { salute?: [number, number] } }[] }).march?.[0];
    expect(m?.salute).toBe(true);
    expect(m?.events.salute).toBeDefined();
    const x = marchMetrics(c, salute);
    expect(x.travel).toBeGreaterThan(3);
    expect(x.tier1).toBe('pass');
  }, T);
});

describe('praying (pray.ts)', () => {
  it('reads prayer words and leaves look-alikes alone', () => {
    expect(PRAY_STAGING.on).toBe(true);
    expect(prayOf('pray')).toMatchObject({ kneel: false, bow: false });
    expect(prayOf('kneel and pray')?.kneel).toBe(true);
    expect(prayOf('bow your head in prayer')?.bow).toBe(true);
    expect(prayOf('pray with hands together')).toBeDefined();
    for (const p of ['prey on the weak', 'pray it works', 'praying mantis', 'pray that it rains', 'a prayer mat on the floor', 'the lion stalks its prey']) expect(prayOf(p), p).toBeUndefined();
    expect(prayRunOf(kneel)?.beats.length).toBe(2);
    expect(prayPart(kneel, 1, 'left_arm')).toBe(true);
  });

  it('presses the palms together before the sternum, fingers up, the head bowed', () => {
    const x = prayMetrics(clipOf(pray), pray);
    expect(x.staged).toBe('stand');
    expect(x.palms).toBeLessThan(4);
    expect(x.sternum).toBeLessThan(15);
    expect(x.fingers).toBeLessThan(30);
    expect(x.head).toBeGreaterThan(18);
    expect(x.tier1).toBe('pass');
  }, T);

  it('kneels on both knees with the shins on the floor, then prays', () => {
    const x = prayMetrics(clipOf(kneel), kneel);
    expect(x.staged).toBe('kneel');
    const [knees, shins] = x.kneel.split('/').map(Number);
    expect(knees).toBeGreaterThan(95);
    expect(shins).toBeGreaterThan(95);
    expect(x.palms).toBeLessThan(4);
    expect(x.sternum).toBeLessThan(15);
    expect(x.tier1).toBe('pass');
  }, T);
});
