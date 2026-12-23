// Stomps (stomp.ts, legcycle.ts stomp kind, gait.ts stomp option, compile.ts). docs/stomp.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { legCycleKind } from '../../src/humanoid/legcycle.js';
import { STOMP_STAGING, namesStomp, namesStompWalk, stompReps, stompSpec, stompWalkOf } from '../../src/humanoid/stomp.js';
import { stompMetrics } from '../../scripts/stomp-metrics.js';
import type { BeatDecision, BodyPart, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'snappy', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules' }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI runs of 2026-12-23 (seeds 2701-2706)
const angry = decision('angry stomp and point', [
  beat(0, { head: 'look_down', spine: 'lean_forward', legs: 'step_right_forward' }, { root: 'step_forward', steps: 1 }),
  beat(1, { spine: 'lean_forward', right_arm: 'point_forward', legs: 'step_right_forward' }, { hold: 'long' }),
], ['stomps the right foot down', 'points sharply at the viewer']);
const three = decision('stomp three times', [beat(0, { legs: 'march' }, { cycles: 3 })], ['stomps the right foot three times']);
const off = decision('stomps off angrily', [
  beat(0, { spine: 'lean_forward', legs: 'stand_wide' }),
  beat(1, { spine: 'lean_forward', left_arm: 'swing_forward', right_arm: 'swing_back', legs: 'step_left_forward' }, { root: 'step_forward', steps: 4, cycles: 4 }),
], ['sets into an angry stride', 'stomps off with four heavy steps']);

const old = <T>(f: () => T): T => { STOMP_STAGING.on = false; try { return f(); } finally { STOMP_STAGING.on = true; } };
const m = (d: SequenceDecision) => stompMetrics(compileClip(d));

describe('stomp words', () => {
  it('names a foot stomp and a stomping walk', () => {
    expect(namesStomp('stomps the right foot down hard')).toBe(true);
    expect(namesStomp('stamps a letter')).toBe(false);
    expect(namesStomp('rubber-stamps the form')).toBe(false);
    expect(namesStompWalk('stomps off angrily')).toBe(true);
    expect(namesStompWalk('stomps away with four heavy steps')).toBe(true);
    expect(namesStompWalk('stomps the right foot forward')).toBe(false);
    expect(namesStompWalk('stomp your foot')).toBe(false);
    expect(stompWalkOf('walk about four heavy steps forward', 'step_forward', 'stomps off angrily')).toBe(true);
    expect(stompWalkOf('stomps off', 'stay')).toBe(false);
  });

  it('a stomp on a step root / step legs is a stomp on the spot', () => {
    expect(legCycleKind('stomps the right foot down', 'step_right_forward', 'step_forward')).toBe('stomp');
    expect(legCycleKind('stomps the right foot', 'c_plant_the_right_foot', 'stay')).toBe('stomp');
    expect(legCycleKind('stomps away with four heavy steps', 'step_left_forward', 'step_forward')).toBeUndefined();
    expect(old(() => legCycleKind('stomps the right foot down', 'step_right_forward', 'step_forward'))).toBeUndefined();
  });

  it('count and feet from the words', () => {
    expect(stompSpec('stomps the right foot down hard')).toMatchObject({ single: true, sides: ['r'] });
    expect(stompReps(stompSpec('stomps the right foot down hard'))).toBe(1);
    expect(stompReps(stompSpec('stomps the right foot three times'))).toBe(3);
    expect(stompSpec('stomps the right foot three times').sides).toEqual(['r']);
    expect(stompSpec('stomps the right foot, then the left, then the right again')).toMatchObject({ reps: 3, sides: ['r', 'l', 'r'] });
    expect(stompReps(stompSpec('stomps in place twice'))).toBe(2);
    expect(stompReps(stompSpec('stomps three times'), 3)).toBe(3);
    expect(stompSpec('stomps three times').sides).toEqual(['r', 'l']);
    expect(stompReps(stompSpec('stomps both feet in alternating heavy beats', 'a toddler having a tantrum stomping'))).toBe(6);
    expect(stompSpec('stomps', 'a toddler having a tantrum stomping').toddler).toBe(true);
    expect(stompReps(stompSpec('stomps forward and points sharply'))).toBe(1);
    expect(stompReps(stompSpec('finishes with a hard final stomp', 'a toddler having a tantrum stomping'))).toBe(1);
    expect(stompReps(stompSpec('stomps in place repeatedly'))).toBe(4);
    expect(stompSpec('stomps the right foot once, then the left foot once')).toMatchObject({ reps: 2, sides: ['r', 'l'] });
    expect(stompSpec('stomps the right foot, then the left, twice')).toMatchObject({ reps: 4, sides: ['r', 'l'] });
    expect(stompSpec('four stomps: left, right, left, right').reps).toBe(4);
  });
});

describe('stomp motion', () => {
  it('"stomps the right foot down" (step root, step legs): one high, fast, flat stomp on the spot with an impact', () => {
    const a = m(angry);
    expect(a.stomps).toBe(1);
    expect(a.list[0].foot).toBe('r');
    expect(a.thigh).toBeGreaterThan(60);
    expect(a.thigh).toBeLessThan(82);
    expect(a.vDown).toBeGreaterThan(3);
    expect(a.flat).toBeLessThan(0.5);
    expect(a.dip).toBeGreaterThan(2);
    expect(a.slide).toBeLessThan(1);
    expect(a.travel).toBeLessThan(5);
    expect(a.jolt).toBeGreaterThan(1.5);
    // before: an ordinary walking step (no lift, heel first, slow contact, a stride)
    const b = old(() => m(angry));
    expect(b.stomps).toBe(0);
    expect(b.list[0].travel).toBeGreaterThan(30);
  });

  it('a stomping step after a crouch (no gait from crouch legs) stomps on the spot (before: a pose blend, no stomp)', () => {
    const d = decision('angry stomp and point', [
      beat(0, { spine: 'lean_forward', legs: 'crouch' }),
      beat(1, { spine: 'lean_forward', right_arm: 'point_forward', legs: 'step_right_forward' }, { root: 'step_forward', steps: 1, hold: 'long' }),
    ], ['winds up with a tense forward lean', 'stomps forward and points sharply']);
    expect(m(d).stomps).toBe(1);
    expect(old(() => m(d)).stomps).toBe(0);
  });

  it('"stomps the right foot three times": three right-foot stomps (before: 5-6 alternating march lifts)', () => {
    const a = m(three);
    expect(a.stomps).toBe(3);
    expect(a.list.every((e) => e.foot === 'r')).toBe(true);
    expect(a.dip).toBeGreaterThan(2);
    const b = old(() => m(three));
    expect(b.events).toBeGreaterThan(3);
    expect(b.dip).toBeLessThan(1);
  });

  it('"stomps off": high-knee flat-footed stomping steps with a landing drop', () => {
    const a = m(off);
    expect(a.stomps).toBeGreaterThanOrEqual(4);
    expect(a.thigh).toBeGreaterThan(55);
    expect(a.vDown).toBeGreaterThan(1.8);
    expect(a.flat).toBeLessThan(0.5);
    expect(a.dip).toBeGreaterThan(1.5);
    expect(a.slide).toBeLessThan(1);
    expect(a.travel).toBeGreaterThan(40);
    const b = old(() => m(off));
    expect(b.stomps).toBe(0);
    expect(b.flat).toBeGreaterThan(2);
  });
});
