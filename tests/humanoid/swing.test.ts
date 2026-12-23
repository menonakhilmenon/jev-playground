// Swinging an implement and throwing a disc (swing.ts, compile.ts swingSegment, props.ts SWING_HAND / swingObject,
// selfcorrect.ts swingPart, checks.ts swing limits). docs/swing.md. With HUMANOID_SWING=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { SWING_STAGING, swingOf, swingRunOf } from '../../src/humanoid/swing.js';
import { swingPart } from '../../src/humanoid/direct/selfcorrect.js';
import { swingMetrics } from '../../scripts/swing-metrics.js';
import { ballAt } from '../../src/humanoid/props.js';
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

// the router's picks in the UI-path runs (out/swing/before, seed 4901)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const bat = decision('swing a baseball bat', [
  beat(0, { head: 'look_left', spine: 'twist_right', left_arm: 'clap', right_arm: 'cross_chest', legs: 'stand_wide' }, t(900, 400)),
  beat(1, { head: 'look_left', spine: 'twist_left', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'step_left_forward' }, t(700, 700)),
], ['sets up an imaginary bat swing', 'swings the imaginary bat across the body']);
const homer = decision('hit a home run', [
  beat(0, { head: 'look_left', spine: 'twist_right', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'stand_wide' }, t(900, 400)),
  beat(1, { head: 'look_up', spine: 'twist_left', left_arm: 'raise_overhead', right_arm: 'raise_overhead', legs: 'step_left_forward' }, t(700, 900)),
], ['settles into the batting stance', 'swings and watches the ball fly']);
const tennis = decision('play tennis', [
  beat(0, { spine: 'lean_forward', legs: 'crouch' }, t(700, 400)),
  beat(1, { right_arm: 'reach_forward', spine: 'twist_left' }, t(600, 500)),
  beat(2, { left_arm: 'reach_forward', right_arm: 'reach_forward', spine: 'twist_right' }, t(600, 500)),
], ['bounces in the ready position', 'hits a forehand', 'hits a backhand']);
const serve = decision('hit a tennis serve', [
  beat(0, { left_arm: 'raise_overhead' }, t(800, 300)),
  beat(1, { right_arm: 'raise_overhead', spine: 'lean_back' }, t(600, 600)),
], ['tosses the ball up', 'serves hard']);
const frisbee = decision('throw a frisbee', [
  beat(0, { right_arm: 'swing_back', spine: 'twist_left' }, t(800, 300)),
  beat(1, { right_arm: 'swing_forward', spine: 'twist_right' }, t(500, 700)),
], ['winds the disc back across the body', 'flicks the frisbee out flat']);
const golf = decision('swing a golf club', [
  beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }, t(900, 500)),
  beat(1, { spine: 'twist_left', left_arm: 'cross_chest', right_arm: 'cross_chest' }, t(800, 800)),
], ['addresses the ball', 'swings through to a high finish']);
/** A clip compiles in 1-4 s (the per-frame solves): the strokes' tests get room. */
const T = 120_000;
const one = (p: string, action: string) => decision(p, [beat(0, {}, t(1200, 2000))], [action]);

/** Runs f with the staging off (restoring whatever it was: under HUMANOID_SWING=0 it stays off). */
const old = <T>(f: () => T): T => { const was = SWING_STAGING.on; SWING_STAGING.on = false; try { return f(); } finally { SWING_STAGING.on = was; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => swingMetrics(clipOf(d), d);
const num = (s: string) => parseFloat(s);
const nums = (s: string) => (s.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
type Held = { object: string; t1: number; ball?: { type: string; r: number; path: [number, number, number, number][] } };
const heldOf = (c: HumanoidClip) => (c as { held?: Held[] }).held ?? [];
type Stroke = { kind: string; t: number; t0: number; t1: number };
const strokesOf = (c: HumanoidClip) => ((c as { swing?: { strokes: Stroke[] }[] }).swing ?? []).flatMap((s) => s.strokes);
const hardFails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => `${r.name}: ${r.detail}`); };

describe('swing words', () => {
  it('names the implement, the stroke and the side', () => {
    expect(swingOf('swing a baseball bat')).toMatchObject({ kind: 'bat', side: 'r' });
    expect(swingOf('hit a home run')).toMatchObject({ kind: 'bat', ball: true, homer: true });
    expect(swingOf('swing a bat left-handed')).toMatchObject({ kind: 'bat', side: 'l' });
    expect(swingOf('play tennis')?.kind).toBe('rally');
    expect(swingOf('hit a forehand')?.kind).toBe('forehand');
    expect(swingOf('hit a one-handed backhand')).toMatchObject({ kind: 'backhand', oneHand: true });
    expect(swingOf('hit a tennis serve')?.kind).toBe('serve');
    expect(swingOf('throw a frisbee')?.kind).toBe('frisbee');
    expect(swingOf('swing a golf club')?.kind).toBe('golf');
    expect(swingOf('tee off')?.kind).toBe('golf');
  }, T);
  it('leaves look-alikes alone', () => {
    for (const p of ['swing by later', 'mood swings', 'swing dance', 'take a swing at it', 'play tennis on TV', 'watch tennis', 'a golf clap', 'serve dinner', 'play ping pong', 'catch a frisbee', 'swing your arms', 'swing on a swing', 'throw a baseball'])
      expect(swingOf(p), p).toBeUndefined();
  }, T);
});

describe('swing runs', () => {
  it('stage the whole clip; self-correct keeps every part', () => {
    expect(swingRunOf(bat)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(swingPart(bat, 1, p)).toBe(true);
    expect(swingRunOf(one('walk forward', 'walks forward'))).toBeUndefined();
    expect(old(() => swingRunOf(bat))).toBeUndefined();
  }, T);
});

describe('baseball bat', () => {
  it('a bat in both hands, hips -> chest -> hands, a level fast sweep, the rear foot pivots, the finish over the front shoulder', () => {
    const c = clipOf(bat);
    expect(heldOf(c).map((h) => h.object)).toContain('bat');
    const r = m(bat);
    const [gMed] = nums(r.grip);
    expect(gMed).toBeLessThan(1.5);
    const [vPeak, vContact] = nums(r.vHead);
    expect(vPeak).toBeGreaterThan(24);
    expect(vContact).toBeGreaterThan(20);
    const [spread, pitch] = nums(r.level);
    expect(spread).toBeLessThan(30);
    expect(Math.abs(pitch)).toBeLessThan(15);
    expect(r.seq).toMatch(/ ok /);
    const [chestRange] = nums(r.rot);
    expect(chestRange).toBeGreaterThan(110);
    const [heel, turn] = nums(r.pivot);
    expect(heel).toBeGreaterThan(25);
    expect(turn).toBeGreaterThan(50);
    const [above, across] = nums(r.fin);
    expect(above).toBeGreaterThan(0);
    expect(across).toBeGreaterThan(10);
    expect(hardFails(bat)).toEqual([]);
  }, T);
  it('a home run: the pitch arrives at the bat at contact and leaves high and far', () => {
    const c = clipOf(homer);
    const b = heldOf(c).find((h) => h.object === 'ball' && h.ball?.type === 'baseball')!;
    expect(b).toBeDefined();
    const st = strokesOf(c)[0];
    const at = (tt: number) => ballAt(b.ball!, tt);
    const p0 = at(st.t), p1 = at(st.t + 500);
    expect(p1.y - p0.y).toBeGreaterThan(3);
    expect(Math.hypot(p1.x - p0.x, p1.z - p0.z)).toBeGreaterThan(12);
    expect(hardFails(homer)).toEqual([]);
  }, T);
});

describe('tennis', () => {
  it('play tennis: the ready position, a forehand, the recovery, a backhand, with a racket and two balls', () => {
    const c = clipOf(tennis);
    expect(strokesOf(c).map((s) => s.kind)).toEqual(['forehand', 'backhand']);
    expect(heldOf(c).filter((h) => h.object === 'ball').length).toBe(2);
    const r = m(tennis);
    expect(r.prop).toBe('racket');
    const [gMed, , within] = nums(r.grip);
    expect(gMed).toBeLessThan(1);
    expect(within).toBeGreaterThan(80);
    expect(nums(r.vHead)[0]).toBeGreaterThan(15);
    expect(hardFails(tennis)).toEqual([]);
  }, T);
  it('a serve: the toss, the racket up to meet the ball high above the head, the follow-through across the body', () => {
    const c = clipOf(serve);
    const st = strokesOf(c)[0];
    expect(st.kind).toBe('serve');
    const b = heldOf(c).find((h) => h.ball?.type === 'tennis')!;
    expect(ballAt(b.ball!, st.t).y).toBeGreaterThan(2.3);
    const r = m(serve);
    expect(r.fin).toMatch(/across/);
    expect(nums(r.vHead)[0]).toBeGreaterThan(18);
    expect(hardFails(serve)).toEqual([]);
  }, T);
});

describe('frisbee', () => {
  it('the disc flat in the hand, released flat at chest height, gliding away', () => {
    const r = m(frisbee);
    expect(r.prop).toBe('frisbee');
    const [h, tilt, launch, v] = nums(r.disc);
    expect(h).toBeGreaterThan(1.0);
    expect(h).toBeLessThan(1.45);
    expect(tilt).toBeLessThan(15);
    expect(Math.abs(launch)).toBeLessThan(12);
    expect(v).toBeGreaterThan(10);
    expect(r.seq).toMatch(/ ok /);
    expect(hardFails(frisbee)).toEqual([]);
  }, T);
});

describe('golf', () => {
  it('a club in both hands, the hips lead the downswing, the ball launched, a high finish', () => {
    const c = clipOf(golf);
    const b = heldOf(c).find((h) => h.ball?.type === 'golf')!;
    expect(b).toBeDefined();
    const r = m(golf);
    expect(r.prop).toBe('club');
    expect(nums(r.grip)[0]).toBeLessThan(1);
    expect(nums(r.vHead)[0]).toBeGreaterThan(25);
    expect(r.seq).toMatch(/ ok /);
    expect(nums(r.fin)[0]).toBeGreaterThan(0);
    expect(hardFails(golf)).toEqual([]);
  }, T);
});
