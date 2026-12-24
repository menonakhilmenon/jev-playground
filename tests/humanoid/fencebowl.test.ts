// Fencing, bowling and a rope climb (fencebowl.ts, compile.ts fwSegment, checks.ts hopAt / onRope clip.fencebowl,
// props.ts foil / bowling ball / lane / rope, selfcorrect.ts fwPart). docs/fencebowl.md.
// With HUMANOID_FENCE=0 / HUMANOID_BOWL=0 / HUMANOID_ROPE=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { BOWL_STAGING, FENCE_STAGING, ROPE_STAGING, fwOf, fwRunOf } from '../../src/humanoid/fencebowl.js';
import { fwPart } from '../../src/humanoid/direct/selfcorrect.js';
import { fwMetrics } from '../../scripts/fencebowl-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/fencebowl/before, seed 6001)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const fence = decision('fence with a sword', [
  beat(0, { head: 'look_right', spine: 'twist_right', left_arm: 'swing_back', right_arm: 'point_forward', legs: 'stand_wide' }, t(900, 400)),
  beat(1, { head: 'look_right', spine: 'lean_forward', left_arm: 'swing_back', right_arm: 'point_forward', legs: 'lunge_right' }, { ...t(600, 400), root: 'step_forward' }),
  beat(2, { head: 'look_right', spine: 'lean_forward', left_arm: 'swing_back', right_arm: 'point_forward' }, t(900, 800)),
], ['raises an imaginary sword into guard', 'lunges forward and thrusts the imaginary sword', 'draws back into guard and holds']);
const bowl = decision('go bowling', [
  beat(0, { head: 'look_left', spine: 'twist_left' }, t(800, 300)),
  beat(1, { head: 'look_left', spine: 'lean_forward', left_arm: 'swing_back', right_arm: 'reach_forward', legs: 'lunge_right' }, { ...t(1100, 800), root: 'step_forward' }),
], ['lines up an imaginary bowling shot', 'steps in and rolls an imaginary bowling ball']);
const rope = decision('climb a rope', [
  beat(0, { head: 'look_up', spine: 'lean_forward', left_arm: 'raise_overhead' }, t(900, 300)),
  beat(1, { head: 'look_up', spine: 'lean_forward', left_arm: 'raise_overhead', right_arm: 'cross_chest', legs: 'crouch' }, t(900, 500)),
], ['reaches up to start the climb', 'climbs the rope with alternating hand-over-hand pulls']);

/** Runs f with the staging off (restoring whatever it was). */
const old = <T>(f: () => T): T => {
  const was = [FENCE_STAGING.on, BOWL_STAGING.on, ROPE_STAGING.on];
  FENCE_STAGING.on = BOWL_STAGING.on = ROPE_STAGING.on = false;
  try { return f(); } finally { [FENCE_STAGING.on, BOWL_STAGING.on, ROPE_STAGING.on] = was; }
};
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
type Held = { object: string; kind?: string; ball?: { type: string; path: number[][] } };
const heldOf = (c: HumanoidClip) => (c as { held?: Held[] }).held ?? [];
const seatsOf = (c: HumanoidClip) => (c as { seats?: { kind: string }[] }).seats ?? [];
const fwOfClip = (c: HumanoidClip) => (c as { fencebowl?: { kind: string; dyn: boolean; hang?: number[]; lunges?: unknown[]; cycles?: unknown[] }[] }).fencebowl?.[0];

describe('fencing / bowling / rope words', () => {
  it('names the fence, the bowl and the rope climb', () => {
    for (const p of ['fence with a sword', 'sword fight', 'fencing', 'have a sword fight', 'fence with a foil', 'do some fencing']) expect(fwOf(p)?.kind, p).toBe('fence');
    for (const p of ['go bowling', 'bowl a strike', 'bowling', 'roll a bowling ball', 'ten pin bowling']) expect(fwOf(p)?.kind, p).toBe('bowl');
    for (const p of ['climb a rope', 'climb up the rope', 'rope climb', 'climb the gym rope']) expect(fwOf(p)?.kind, p).toBe('rope');
    expect(fwOf('fence with a sword left-handed')?.side).toBe('l');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['sword swallowing', 'swallow a sword', 'play swords', 'bowl me over', 'a bowl of soup', 'eat a bowl of cereal', 'Super Bowl party', 'watch the super bowl', 'fence in the yard', 'sit on the fence', 'paint the fence', 'jump over the fence', 'on the ropes', 'learn the ropes', 'jump rope', 'skip rope', 'walk a tightrope', 'climb a ladder', 'bowl in cricket', 'walk to the bowling alley'])
      expect(fwOf(p), p).toBeUndefined();
  });
});

describe('runs', () => {
  it('stage the whole clip; self-correct keeps every part; off = the old clip', () => {
    expect(fwRunOf(fence)?.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(fwPart(bowl, 1, p)).toBe(true);
    expect(fwRunOf(decision('wave hello', [beat(0, {})], ['waves']))).toBeUndefined();
    for (const d of [fence, bowl, rope]) {
      expect(old(() => fwRunOf(d))).toBeUndefined();
      expect(old(() => fwOfClip(compileClip(d)))).toBeUndefined();
    }
  });
});

describe('fencing', () => {
  it('a foil in hand, en garde with the back arm up, advances, a long lunge, recovery; feet never cross', () => {
    const c = clipOf(fence);
    const r = fwOfClip(c)!;
    expect(r).toMatchObject({ kind: 'fence', dyn: true });
    expect(r.lunges!.length).toBeGreaterThanOrEqual(1);
    expect(heldOf(c).some((h) => h.object === 'foil')).toBe(true);
    const m = fwMetrics(c, fence)!;
    expect(m.stance).toBeGreaterThan(0.5);
    expect(m.backArm).toBeGreaterThan(15);
    expect(m.lunge).toBeGreaterThan(0.55);
    expect(m.kneeF).toBeLessThan(135);
    expect(m.recover).toBeLessThan(900);
    expect(m.cross).toBe(0);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('bowling', () => {
  it('a 4-step approach, a pendulum swing, a slide, a low release; the ball rolls into the pins', () => {
    const c = clipOf(bowl);
    expect(fwOfClip(c)?.kind).toBe('bowl');
    const ball = heldOf(c).find((h) => h.object === 'ball');
    expect(ball?.ball?.type).toBe('bowling');
    expect(seatsOf(c).some((s) => s.kind === 'bowling_lane')).toBe(true);
    const m = fwMetrics(c, bowl)!;
    expect(m.steps).toBeGreaterThanOrEqual(4);
    expect(m.slide).toBeGreaterThan(0.25);
    expect(m.backswing).toBeGreaterThan(-20);
    expect(m.release).toBeLessThan(0.5);
    expect(m.strike).toBe('yes');
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('a rope climb', () => {
  it('hand over hand up a hanging rope, the hands on it, 1.5 m+ up and back down; the judge sees the hang', () => {
    const c = clipOf(rope);
    const r = fwOfClip(c)!;
    expect(r.kind).toBe('rope');
    expect(r.hang!.length).toBe(2);
    expect(r.cycles!.length).toBeGreaterThanOrEqual(4);
    expect(seatsOf(c).some((s) => s.kind === 'rope')).toBe(true);
    const m = fwMetrics(c, rope)!;
    expect(m.climb).toBeGreaterThan(1.5);
    expect(m.handMed).toBeLessThan(2);
    expect(m.durS).toBeLessThan(15);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});
