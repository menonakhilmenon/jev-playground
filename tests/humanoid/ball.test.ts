// Ball play with a visible ball (ball.ts, compile.ts ballSegment / throwBall, selfcorrect.ts ballPart, judge/checks.ts
// clip.ball, props.ts 'ball' / 'hoop'). docs/ball.md. With HUMANOID_BALL=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { BALL_STAGING, ballOf, ballRunOf, flight, throwsBall } from '../../src/humanoid/ball.js';
import { ballPart } from '../../src/humanoid/direct/selfcorrect.js';
import { ballMetrics } from '../../scripts/ball-metrics.js';
import { recommendedSampleCount, runHumanoidChecks, HUMANOID_HARD_CHECKS } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import { Vector3 } from 'three';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/ball/before, seed 4401; custom arm poses replaced by library ones)
const catchD = decision('catch a ball', [
  beat(0, { head: 'look_up', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }, { hand: 'both', timing: { moveMs: 600, holdMs: 300 } } as Partial<BeatDecision>),
  beat(1, { head: 'look_down', spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'crouch' }, { hand: 'both', tempo: 'snappy', timing: { moveMs: 800, holdMs: 800 } } as Partial<BeatDecision>),
], ['tracks the incoming ball', 'catches the ball with both hands and draws it to the chest']);
const dribble = decision('dribble a basketball', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'hand_on_hip', right_arm: 'reach_forward', legs: 'crouch' }, { timing: { moveMs: 600, holdMs: 300 } }),
  beat(1, { head: 'look_down', spine: 'lean_forward', left_arm: 'hand_on_hip', right_arm: 'reach_forward', legs: 'crouch' }, { hand: 'right', timing: { moveMs: 1200, holdMs: 2400 } } as Partial<BeatDecision>),
], ['looks down and sets up to dribble', 'dribbles an imagined basketball with the right hand']);
const shoot = decision('shoot a basketball', [
  beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }, { timing: { moveMs: 800, holdMs: 300 } }),
  beat(1, { head: 'look_up', spine: 'proud_chest', left_arm: 'raise_overhead', right_arm: 'raise_overhead', legs: 'jump_tuck' }, { root: 'hop', hand: 'right', tempo: 'snappy', timing: { moveMs: 700, holdMs: 800 } } as Partial<BeatDecision>),
], ['gathers an imaginary basketball and sets for the shot', 'jumps and shoots the imaginary basketball overhead']);
const bounce = decision('bounce a ball', [
  beat(0, { head: 'look_down', spine: 'lean_forward' }, { timing: { moveMs: 600, holdMs: 300 } }),
  beat(1, { head: 'look_down', spine: 'lean_forward', right_arm: 'reach_forward' }, { hand: 'right', timing: { moveMs: 600, holdMs: 1800 } } as Partial<BeatDecision>),
], ['looks down where the ball will bounce', 'bounces an imaginary ball three times with the right hand']);
const kick = decision('kick a football', [
  beat(0, { head: 'look_down', spine: 'lean_forward' }, { timing: { moveMs: 600, holdMs: 300 } }),
  beat(1, { head: 'look_down', spine: 'twist_left', left_arm: 'arm_out_side', right_arm: 'swing_back', legs: 'kick_right' }, { tempo: 'snappy', timing: { moveMs: 700, holdMs: 500 } }),
], ['looks down and lines up the kick', 'kicks the ball forward with the right foot']);
const throwD = decision('throw a ball', [
  beat(0, { spine: 'twist_right', left_arm: 'reach_forward', right_arm: 'cross_chest' }, { hand: 'right', timing: { moveMs: 900, holdMs: 300 } } as Partial<BeatDecision>),
  beat(1, { spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'swing_forward', legs: 'step_left_forward' }, { root: 'step_forward', hand: 'right', tempo: 'snappy', timing: { moveMs: 900, holdMs: 700 } } as Partial<BeatDecision>),
], ['winds up an imaginary ball', 'throws the imaginary ball forward']);

/** Runs f with the staging off (restoring whatever it was: under HUMANOID_BALL=0 it stays off). */
const old = <T>(f: () => T): T => { const was = BALL_STAGING.on; BALL_STAGING.on = false; try { return f(); } finally { BALL_STAGING.on = was; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => ballMetrics(clipOf(d), d);
const hard = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => `${r.name}: ${r.detail}`); };
const num = (s: string, i = 0) => Number(s.split(/[ /]/)[i].replace(/[^\d.-]/g, ''));

describe('ball words', () => {
  it('name the play, the ball and the hand / foot', () => {
    expect(ballOf('catch a ball')).toMatchObject({ kind: 'catch', ball: 'ball' });
    expect(ballOf('dribble a basketball')).toMatchObject({ kind: 'dribble', ball: 'basketball', side: 'r' });
    expect(ballOf('dribble the ball with your left hand')).toMatchObject({ kind: 'dribble', side: 'l' });
    expect(ballOf('shoot a basketball')).toMatchObject({ kind: 'shoot' });
    expect(ballOf('shoot a free throw')).toMatchObject({ kind: 'shoot', freeThrow: true });
    expect(ballOf('bounce a ball')).toMatchObject({ kind: 'bounce' });
    expect(ballOf('kick a football')).toMatchObject({ kind: 'kick', ball: 'football', side: 'r' });
    expect(ballOf('kick the ball with your left foot')).toMatchObject({ kind: 'kick', side: 'l' });
    expect(throwsBall('throw a ball')).toBe(true);
  });
  it('leave look-alikes alone', () => {
    for (const p of ['have a ball', 'stay on the ball', 'catch a cold', 'catch a bus', 'catch my breath', 'shoot a video', 'the ball is in your court', 'kick the bucket', 'dribble down his chin', 'dribble a football', 'throw a party', 'walk forward'])
      expect(ballOf(p) ?? (throwsBall(p) || undefined), p).toBeUndefined();
  });
  it('a flight bounces off the floor and loses height', () => {
    const f = flight(new Vector3(0, 1, 0), new Vector3(0, 0, 0), 0.9, 0.12, 0.78);
    expect(f.bounces.length).toBe(1);
    expect(f.bounces[0]).toBeCloseTo(Math.sqrt((2 * 0.88) / 9.81), 3);
  });
});

describe('ball runs', () => {
  it('stage the whole clip; self-correct keeps every part', () => {
    expect(ballRunOf(catchD)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(ballPart(kick, 1, p)).toBe(true);
    expect(old(() => ballRunOf(catchD))).toBeUndefined();
  });
  it('had no ball before (HUMANOID_BALL=0)', () => {
    for (const d of [catchD, kick, throwD]) {
      const c = old(() => compileClip(d)) as HumanoidClip & { held?: { object: string }[] };
      expect((c.held ?? []).some((h) => h.object === 'ball'), d.prompt).toBe(false);
    }
  });
});

describe('ball play', () => {
  it('catch: tracked, met at the predicted point, held at the chest', () => {
    const r = m(catchD);
    expect(r.ball).toBe('ball');
    expect(num(r.hold)).toBeLessThan(1.5);
    expect(r.catchErr).toBeLessThan(8);
    expect(r.gaze).toBeLessThan(10);
    expect(num(r.reach)).toBeGreaterThan(35);
    expect(hard(catchD)).toEqual([]);
  });
  it('dribble: ~2 bounces a second off the floor, the hand on the ball', () => {
    const r = m(dribble);
    expect(r.bounces).toBeGreaterThanOrEqual(6);
    expect(r.rate).toBeGreaterThan(1.6);
    expect(r.rate).toBeLessThan(2.4);
    expect(num(r.hold)).toBeLessThan(1.5);
    expect(r.floor.split(' ')[0].split('/')[0]).toBe(r.floor.split(' ')[0].split('/')[1]);
    expect(hard(dribble)).toEqual([]);
  });
  it('shoot: a ~52 deg arc through the hoop', () => {
    const c = clipOf(shoot) as HumanoidClip & { seats?: { kind: string }[] };
    expect(c.seats?.map((s) => s.kind)).toContain('hoop');
    const r = m(shoot);
    expect(num(r.arc)).toBeGreaterThan(45);
    expect(num(r.arc)).toBeLessThan(60);
    expect(Number(r.arc.split('miss ')[1].replace('cm', ''))).toBeLessThan(10);
    expect(hard(shoot)).toEqual([]);
  });
  it('bounce: two-hand bounces and catches', () => {
    const r = m(bounce);
    expect(r.bounces).toBeGreaterThanOrEqual(3);
    expect(num(r.hold)).toBeLessThan(1.5);
    expect(hard(bounce)).toEqual([]);
  });
  it('kick: the instep meets the ball and it flies off; no long head-down hold', () => {
    const r = m(kick);
    expect(num(r.kick)).toBeLessThan(3);
    expect(num(r.kick, 2)).toBeGreaterThan(8);
    expect(r.down).toBeLessThan(0.8);
    expect(hard(kick)).toEqual([]);
  });
  it('throw: the ball leaves the hand forward', () => {
    const r = m(throwD);
    expect(r.ball).toBe('small');
    expect(num(r.arc)).toBeGreaterThan(-10);
    expect(num(r.arc, 1)).toBeGreaterThan(5);
  });
});
