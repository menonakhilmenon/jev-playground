// Walking styles: a tightrope, a runway walk, a limp / hobble, a zombie walk (walkstyle.ts, staged through handtool.ts's
// run: compile.ts handToolSegment; props.ts tightropeObject / catwalkObject, terrainAt for the wire). docs/walkstyle.md.
// With HUMANOID_TIGHTROPE=0 / HUMANOID_RUNWAY=0 / HUMANOID_LIMP=0 / HUMANOID_ZOMBIE=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { handToolRunOf } from '../../src/humanoid/handtool.js';
import { WALKSTYLE_STAGING, walkStyleOf } from '../../src/humanoid/walkstyle.js';
import { handToolPart } from '../../src/humanoid/direct/selfcorrect.js';
import { walkStyleMetrics } from '../../scripts/walkstyle-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import { TIGHTROPE, terrainAt } from '../../src/humanoid/props.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], seed = 7801): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
  lively: { seed, stance: 'staggered', intensity: 'subtle', headTilt: 'level' },
} as unknown as SequenceDecision);

// (the router's picks in the UI-path runs, out/walkstyle/before)
const walk = { root: 'step_forward' } as Partial<BeatDecision>;
const rope = decision('walk on a tightrope', [
  beat(0, { left_arm: 'arms_out_t', right_arm: 'arms_out_t' }),
  beat(1, { head: 'look_down', left_arm: 'arms_out_t', right_arm: 'arms_out_t', legs: 'step_left_forward' }, walk),
], ['spreads both arms out for balance', 'steps carefully forward along the rope']);
const runway = decision('walk like a model on a runway', [
  beat(0, { head: 'chin_up', right_arm: 'hand_on_hip' }, walk),
  beat(1, { head: 'look_left' }),
], ['struts forward with long confident steps', 'pauses and strikes a pose']);
const limp = decision('limp with an injured leg', [
  beat(0, { spine: 'hunch', right_arm: 'hand_on_thigh', legs: 'step_left_forward' }, walk),
], ['limps forward, favouring the right leg']);
const hobble = decision('hobble across the room', [beat(0, { spine: 'hunch' }, walk)], ['hobbles forward']);
const zombie = decision('walk like a zombie', [
  beat(0, { head: 'tilt_left', left_arm: 'reach_forward', right_arm: 'reach_forward' }, walk),
], ['shambles forward with the arms out']);

const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => walkStyleMetrics(clipOf(d), d)!;
const fails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && ((HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) || ['smoothness', 'foot_sliding', 'balance', 'feet_grounded', 'timing'].includes(r.name))).map((r) => `${r.name}: ${r.detail}`); };
const ev = (c: HumanoidClip) => (c as { handtool?: { walkstyle?: Record<string, unknown>; slides?: unknown[] }[] }).handtool?.[0];

describe('walking-style words', () => {
  it('reads the style', () => {
    for (const p of ['walk a tightrope', 'walk on a tightrope', 'balance on a tightrope', 'tightrope walker', 'walk across the high wire', 'walk a tightrope between two buildings']) expect(walkStyleOf(p)?.kind, p).toBe('tightrope');
    for (const p of ['walk down a runway', 'strut down the catwalk', 'model walk', 'runway walk', 'walk like a model on a runway', 'sashay down the runway', 'walk like a fashion model']) expect(walkStyleOf(p)?.kind, p).toBe('runway');
    for (const p of ['walk with a limp', 'limp', 'limp on an injured leg', 'hobble', 'limping across the room', 'walk with a sprained ankle']) expect(walkStyleOf(p)?.kind, p).toBe('limp');
    for (const p of ['walk like a zombie', 'zombie walk', 'shamble like a zombie', 'stagger like a zombie toward the camera', 'pretend to be a zombie']) expect(walkStyleOf(p)?.kind, p).toBe('zombie');
    expect(walkStyleOf('hobble')?.hobble).toBe(true);
    expect(walkStyleOf('limp on your left leg')?.side).toBe('l');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['walk a fine line', 'the tightrope of a negotiation', 'walking a tightrope between work and family', 'walk a political tightrope', 'airport runway', 'runway lights', 'the plane lands on the runway', 'taxi down the runway',
      'be a role model', 'build a model airplane', 'a limp handshake', 'limp lettuce', 'go limp', 'his body went limp', 'zombie apocalypse movie', 'feel like a zombie this morning', 'kill a zombie process', 'the room is in shambles', 'walk forward', 'walk proudly', 'walk the dog'])
      expect(walkStyleOf(p), p).toBeUndefined();
  });
  it('switches off per kind', () => {
    const was = { ...WALKSTYLE_STAGING };
    try {
      WALKSTYLE_STAGING.tightrope = false; expect(walkStyleOf('walk on a tightrope')).toBeUndefined(); expect(walkStyleOf('model walk')?.kind).toBe('runway');
      WALKSTYLE_STAGING.runway = false; expect(walkStyleOf('model walk')).toBeUndefined(); expect(walkStyleOf('limp')?.kind).toBe('limp');
      WALKSTYLE_STAGING.limp = false; expect(walkStyleOf('limp')).toBeUndefined(); expect(walkStyleOf('zombie walk')?.kind).toBe('zombie');
      WALKSTYLE_STAGING.zombie = false; expect(walkStyleOf('zombie walk')).toBeUndefined();
      expect(handToolRunOf(zombie)).toBeUndefined();
    } finally { Object.assign(WALKSTYLE_STAGING, was); }
  });
  it('stages the whole clip; self-correct keeps every part', () => {
    expect(handToolRunOf(rope)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(handToolPart(runway, 1, p)).toBe(true);
  });
});

describe('a tightrope', () => {
  it('the wire is the ground only on its line', () => {
    const seats = [{ kind: 'tightrope', x: 0, z: 0, yaw: 0, h: TIGHTROPE.h, t0: 0, t1: -1, len: 2 }];
    expect(terrainAt(seats, 0, TIGHTROPE.z0 + 1)).toBe(TIGHTROPE.h);
    expect(terrainAt(seats, 0.12, TIGHTROPE.z0 + 1)).toBe(0);
    expect(terrainAt(seats, 0.2, 0)).toBe(TIGHTROPE.h);
  });
  it('on a wire between platforms: heel-to-toe on the line, arms out wide, wobbles, every planted foot supported', () => {
    const c = clipOf(rope);
    expect((c as { seats?: { kind: string }[] }).seats?.some((s) => s.kind === 'tightrope')).toBe(true);
    const r = m(rope);
    expect(r.width).toBeLessThan(5);
    expect(r.cross).toBeGreaterThan(0.4);
    expect(r.rope).toBe(1);
    expect(r.arms).toBeGreaterThan(120);
    expect(r.speed).toBeLessThan(0.5);
    expect((ev(c)?.walkstyle?.wobbles as unknown[]).length).toBe(2);
    expect(r.durS).toBeLessThanOrEqual(13);
    expect(fails(rope)).toEqual([]);
  });
  it('a foot off the wire is not supported (the judge sees it)', () => {
    const c = clipOf(rope);
    const off = { ...c, seats: (c as unknown as { seats: { kind: string; x: number }[] }).seats.map((s) => ({ ...s, x: s.x + 0.3 })) } as HumanoidClip;
    expect(runHumanoidChecks(off, sampleTrace(off, recommendedSampleCount(off)), rope).find((x) => x.name === 'feet_grounded')?.pass).toBe(false);
  });
});

describe('a runway walk', () => {
  it('crossover steps with the hips rolling, a pose, a turn and the walk back, on a catwalk', () => {
    const c = clipOf(runway);
    expect((c as { seats?: { kind: string }[] }).seats?.some((s) => s.kind === 'catwalk')).toBe(true);
    const r = m(runway);
    expect(r.width).toBeLessThan(3);
    expect(r.cross).toBeGreaterThan(0.5);
    expect(r.roll).toBeGreaterThan(9);
    expect(r.still).toBeGreaterThan(1.2);
    expect(r.yaw).toBeGreaterThan(170);
    expect(r.speed).toBeGreaterThan(0.9);
    expect(fails(runway)).toEqual([]);
  });
});

describe('a limp', () => {
  it('uneven ground time, the trunk over the good leg, a hand to the thigh', () => {
    const r = m(limp);
    expect(r.ratio).toBeLessThan(0.72);
    expect(r.thigh).toBeGreaterThan(0.1);
    expect(r.lift).toBeLessThan(6);
    expect(fails(limp)).toEqual([]);
  });
  it('hobble: the hand on the thigh throughout, bent over', () => {
    const r = m(hobble);
    expect(r.thigh).toBeGreaterThan(0.5);
    expect(fails(hobble)).toEqual([]);
  });
});

describe('a zombie walk', () => {
  it('arms straight out in front, a slow shuffle with a dragged foot the judge lets slide, the head lolled', () => {
    const c = clipOf(zombie);
    const r = m(zombie);
    expect(r.fwd).toBeGreaterThan(0.8);
    expect(r.speed).toBeLessThan(0.45);
    expect(r.lift).toBeLessThan(2.5);
    expect(r.head).toBeGreaterThan(6);
    expect((ev(c)?.slides ?? []).length).toBeGreaterThan(2);
    expect(fails(zombie)).toEqual([]);
  });
});
