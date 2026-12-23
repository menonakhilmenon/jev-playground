// Floor exercises and weight lifting (gym.ts, compile.ts gymSegment, props.ts GYM_PROPS, selfcorrect.ts gymPart,
// judge/checks.ts clip.gym). docs/gym.md. With HUMANOID_GYM=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { GYM_STAGING, gymOf, gymRunOf } from '../../src/humanoid/gym.js';
import { gymPart } from '../../src/humanoid/direct/selfcorrect.js';
import { gymMetrics } from '../../scripts/gym-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { fkFull } from '../../src/humanoid/skeleton.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/gym/before, seed 4701)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const push = decision('do push-ups', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'squat' }, t(1200, 400)),
  beat(1, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'squat' }, t(1800, 400)),
  beat(2, {}, t(1100, 800)),
], ['lowers toward the floor to prepare', 'performs three push-up-like presses from the low position', 'rises and settles back into a relaxed stance']);
const push10 = decision('do 10 push-ups', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }, t(1200, 300)),
  beat(1, { head: 'look_down', spine: 'lean_forward' }, t(900, 500)),
], ['lowers to the floor and sets up for push-ups', 'does 10 push-ups']);
const sit = decision('do sit-ups', [
  beat(0, { head: 'look_down', spine: 'lean_back', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'sit' }, t(1200, 300)),
  beat(1, { head: 'nod', spine: 'lean_back', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'sit' }, t(2500, 500)),
], ['settles onto the floor to begin', 'rocks back and curls forward for three sit-ups']);
const plank = decision('hold a plank', [beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'kneel_left' }, t(1200, 2500))], ['lowers into a braced, plank-like hold']);
const burpee = decision('do burpees', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', legs: 'squat' }, t(600, 100)),
  beat(1, { left_arm: 'fist_pump', right_arm: 'fist_pump', legs: 'jump_tuck' }, { root: 'hop', ...t(600, 100) }),
  beat(2, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'squat' }, t(700, 100)),
  beat(3, { spine: 'proud_chest', legs: 'jump_tuck' }, { root: 'hop', ...t(700, 900) }),
], ['drops into a deep squat to begin the first burpee', 'drives up into a compact jump', 'lands and drops straight into a second deep squat', 'drives up into a second compact jump and settles upright']);
const lift = decision('lift weights', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }, t(800, 300)),
  beat(1, { spine: 'proud_chest', left_arm: 'raise_overhead', right_arm: 'raise_overhead' }, t(900, 800)),
], ['sets up for the lift', 'lifts the imagined weight overhead']);
const curls = decision('do bicep curls', [beat(0, { left_arm: 'beckon', right_arm: 'beckon' }, t(1200, 1800))], ['does three bicep curls with both arms']);
const dead = decision('deadlift a barbell', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }, t(1000, 300)),
  beat(1, { left_arm: 'reach_forward', right_arm: 'reach_forward' }, t(1200, 600)),
  beat(2, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }, t(1200, 500)),
], ['sets up over an imaginary barbell', 'deadlifts the imagined barbell to standing', 'lowers the imagined barbell to the floor and resets']);
const one = (p: string, action: string) => decision(p, [beat(0, {}, t(1200, 2000))], [action]);

/** Runs f with the staging off (restoring whatever it was: under HUMANOID_GYM=0 it stays off). */
const old = <T>(f: () => T): T => { const was = GYM_STAGING.on; GYM_STAGING.on = false; try { return f(); } finally { GYM_STAGING.on = was; } };
const heldOf = (c: HumanoidClip) => (c as { held?: { object: string }[] }).held ?? [];
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => {
  const r = gymMetrics(clipOf(d), d);
  const [, hi] = r.elbow.split('-').map(Number);
  const [share, grip] = r.held === '-' ? [0, NaN] : r.held.split('/').map((x) => parseFloat(x));
  return { ...r, elbowMax: hi, heldShare: share / 100, grip };
};
const hardFails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => `${r.name}: ${r.detail}`); };

describe('gym words', () => {
  it('names the exercise, the count and the variant', () => {
    expect(gymOf('do push-ups')).toEqual({ kind: 'pushup' });
    expect(gymOf('do 10 push-ups')).toEqual({ kind: 'pushup', count: 10 });
    expect(gymOf('do a push up')?.kind).toBe('pushup');
    expect(gymOf('do 20 push ups')).toEqual({ kind: 'pushup', count: 20 });
    expect(gymOf('do knee push-ups')).toEqual({ kind: 'pushup', knees: true });
    expect(gymOf('do sit-ups')?.kind).toBe('situp');
    expect(gymOf('do 5 sit-ups with your arms crossed on your chest')).toEqual({ kind: 'situp', count: 5, cross: true });
    expect(gymOf('do crunches')?.kind).toBe('crunch');
    expect(gymOf('hold a plank')?.kind).toBe('plank');
    expect(gymOf('do burpees')?.kind).toBe('burpee');
    expect(gymOf('lift weights')?.kind).toBe('lift');
    expect(gymOf('do bicep curls')?.kind).toBe('curl');
    expect(gymOf('deadlift a barbell')?.kind).toBe('deadlift');
    expect(gymOf('do barbell squats')?.kind).toBe('squat');
    expect(gymOf('bench press')?.kind).toBe('bench');
    expect(gymOf('do a shoulder press')?.kind).toBe('press');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['it was a weight off my shoulders', 'push up the price', 'they push up the prices', 'lift someone\'s spirits', 'lift my spirits', 'walk the plank', 'crunch the numbers', 'sit up straight', 'press the button', 'curl your hair', 'squat down to pick up a coin', 'walk forward'])
      expect(gymOf(p), p).toBeUndefined();
  });
});

describe('gym runs', () => {
  it('stage the whole clip; self-correct keeps every part', () => {
    expect(gymRunOf(push)?.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(gymPart(push, 1, p)).toBe(true);
    expect(gymRunOf(one('walk forward', 'walks forward'))).toBeUndefined();
    expect(old(() => gymRunOf(push))).toBeUndefined();
  });
});

describe('push-ups', () => {
  it('a straight plank, the chest ~9 cm off the floor, the elbows ~45 deg out, 1.2-2 s a rep, back up at the end', () => {
    for (const d of [push, push10]) {
      const r = m(d);
      expect(r.plank, d.prompt).toBeGreaterThan(6);
      expect(r.line).toBeLessThan(3);
      expect(r.chest).toBeGreaterThanOrEqual(7);
      expect(r.chest).toBeLessThanOrEqual(11);
      expect(r.flare).toBeGreaterThanOrEqual(30);
      expect(r.flare).toBeLessThanOrEqual(60);
      expect(r.reps).toBeGreaterThanOrEqual(5);
      expect(r.plank / r.reps).toBeGreaterThan(1.1);
      const c = clipOf(d);
      expect(fkFull(sampleClip(c, c.durationMs).joints, sampleClip(c, c.durationMs).root).pos.hips.y).toBeGreaterThan(0.9); // standing again
      expect(hardFails(d)).toEqual([]);
    }
    expect(m(push10).reps).toBe(10);
  });
});

describe('sit-ups and the plank', () => {
  it('sit-ups: lying with the knees bent, curling up to vertical, several reps', () => {
    const r = m(sit);
    expect(r.reps).toBeGreaterThanOrEqual(4);
    expect(r.curl).toBeGreaterThanOrEqual(75);
    expect(hardFails(sit)).toEqual([]);
  });
  it('the plank: a held forearm plank, straight', () => {
    const r = m(plank);
    expect(r.plank).toBeGreaterThan(6);
    expect(r.line).toBeLessThan(3);
    expect(hardFails(plank)).toEqual([]);
  });
  it('burpees: down to a plank and up into a jump, several times', () => {
    const r = m(burpee);
    expect(r.plank).toBeGreaterThan(2);
    expect(r.reps).toBeGreaterThanOrEqual(3);
    expect(hardFails(burpee)).toEqual([]);
  });
});

describe('lifts', () => {
  it('curls: a dumbbell in each hand, the elbow flexing to ~140', () => {
    const r = m(curls);
    expect(r.reps).toBeGreaterThanOrEqual(3);
    expect(r.elbowMax).toBeGreaterThanOrEqual(130);
    expect(r.heldShare).toBeGreaterThan(0.9);
    expect(hardFails(curls)).toEqual([]);
  });
  it('lift weights: curls then a press with the dumbbells', () => {
    const r = m(lift);
    expect(r.reps).toBeGreaterThanOrEqual(4);
    expect(r.heldShare).toBeGreaterThan(0.9);
    expect((heldOf(clipOf(lift))).filter((h) => h.object === 'dumbbell')).toHaveLength(2);
    expect(hardFails(lift)).toEqual([]);
  });
  it('deadlift: a barbell from the floor, a vertical bar path, tall at lockout', () => {
    const r = m(dead);
    expect(r.reps).toBeGreaterThanOrEqual(3);
    expect(r.bar).toBeLessThan(3);
    expect(r.grip).toBeLessThan(2);
    expect(heldOf(clipOf(dead)).some((h) => h.object === 'barbell')).toBe(true);
    expect(hardFails(dead)).toEqual([]);
  });
});
