// Board sports: skateboarding, skiing, surfing, snowboarding (board.ts, compile.ts boardSegment, props.ts BOARD_PROPS /
// boardSeatObject / HANDTOOL_HAND.pole, judge/checks.ts board windows, selfcorrect.ts boardPart). docs/board.md. With
// HUMANOID_BOARD=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { BOARD_STAGING, boardOf, boardRunOf } from '../../src/humanoid/board.js';
import { boardPart } from '../../src/humanoid/direct/selfcorrect.js';
import { boardMetrics } from '../../scripts/board-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], seed = 5601): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
  lively: { seed, stance: 'staggered', intensity: 'subtle', headTilt: 'level' },
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/board/before, seed 5601)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const skate = decision('ride a skateboard', [
  beat(0, { head: 'look_left', spine: 'lean_forward', left_arm: 'arm_out_side', legs: 'step_left_forward' }, { root: 'step_forward', ...t(800, 300) } as Partial<BeatDecision>),
  beat(1, { head: 'look_right', spine: 'twist_right', left_arm: 'arm_out_side', right_arm: 'point_back', legs: 'crouch' }, t(1000, 800)),
], ['steps into a staggered riding stance', 'mimes coasting and carving on a skateboard']);
const ski = decision('ski down a slope', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'swing_forward', legs: 'crouch' }, t(800, 300)),
  beat(1, { head: 'look_down', spine: 'twist_left', right_arm: 'point_side', legs: 'crouch' }, t(2300, 500)),
  beat(2, { spine: 'lean_forward', legs: 'crouch' }, t(800, 800)),
], ['sets a compact skiing stance', 'mimes skiing downhill with two smooth carving turns', 'finishes the run in a steady crouch']);
const surf = decision('surf a wave', [
  beat(0, { head: 'look_right', spine: 'lean_forward', left_arm: 'arm_out_side', right_arm: 'beckon', legs: 'crouch' }, t(700, 300)),
  beat(1, { head: 'look_right', spine: 'twist_right', left_arm: 'arm_out_side', right_arm: 'swing_back', legs: 'crouch' }, t(1100, 1000)),
], ['sets a balanced surfing stance', 'rides the imaginary wave, carving from left to right']);
const snow = decision('snowboard down the mountain', surf.beats, ['sets a stance', 'rides down the mountain'], 5602);
const skate4 = decision('ride a skateboard', skate.beats, ['steps into a staggered riding stance', 'mimes coasting and carving on a skateboard'], 5604);

const clips = new Map<string, HumanoidClip>();
const key = (d: SequenceDecision) => `${d.prompt}#${(d as { lively?: { seed: number } }).lively?.seed}`;
const clipOf = (d: SequenceDecision) => { if (!clips.has(key(d))) clips.set(key(d), compileClip(d)); return clips.get(key(d))!; };
const m = (d: SequenceDecision) => boardMetrics(clipOf(d), d)!;
const heldOf = (c: HumanoidClip) => (c as { held?: { object: string; side: string }[] }).held ?? [];
const seatOf = (c: HumanoidClip) => (c as { seats?: { kind: string; board?: unknown }[] }).seats?.find((s) => s.board);
const hardFails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => `${r.name}: ${r.detail}`); };

describe('board words', () => {
  it('reads the sport', () => {
    for (const p of ['ride a skateboard', 'skateboard down the street', 'go skateboarding', 'skate on a skateboard', 'do an ollie', 'kickflip on a skateboard']) expect(boardOf(p)?.sport, p).toBe('skate');
    for (const p of ['ski down a slope', 'go skiing', 'ski down the mountain', 'downhill skiing']) expect(boardOf(p)?.sport, p).toBe('ski');
    for (const p of ['surf a wave', 'go surfing', 'ride a wave on a surfboard', 'catch a wave']) expect(boardOf(p)?.sport, p).toBe('surf');
    for (const p of ['snowboard down the mountain', 'go snowboarding']) expect(boardOf(p)?.sport, p).toBe('snow');
    expect(boardOf('do an ollie')?.ollie).toBe(true);
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['board a plane', 'board the train', 'board meeting', 'on board with the plan', 'ski jump in the polls', 'surf the web', 'surf the internet', 'channel surf', 'couch surfing', 'walk forward', 'ice skate', 'roller skate', 'wax a surfboard', 'carry a skateboard', 'sit on a surfboard', 'swim in the sea', 'jet ski'])
      expect(boardOf(p), p).toBeUndefined();
  });
});

describe('board runs', () => {
  it('stage the whole clip; self-correct keeps every part', () => {
    expect(boardRunOf(ski)?.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(boardPart(skate, 1, p)).toBe(true);
    const was = BOARD_STAGING.on; BOARD_STAGING.on = false;
    try { expect(boardRunOf(skate)).toBeUndefined(); } finally { BOARD_STAGING.on = was; }
  });
});

describe('skateboarding', () => {
  it('a four-wheeled board: pushed off with the back foot, ridden side-on with bent knees, carved, travelling', () => {
    const c = clipOf(skate);
    expect(seatOf(c)?.kind).toBe('skateboard');
    const r = m(skate);
    expect(r.board).toBe('yes');
    expect(r.feet).toBeLessThan(1);
    expect(r.feetMax).toBeLessThan(3);
    expect(r.travel).toBeGreaterThan(8);
    expect(r.pushes).toBeGreaterThanOrEqual(2);
    expect(r.pushes).toBeLessThanOrEqual(3);
    expect(r.stance).toBeLessThan(25);
    expect(r.front).toBeGreaterThanOrEqual(60);
    expect(r.front).toBeLessThanOrEqual(80);
    expect(r.knee).toBeGreaterThan(30);
    expect(r.lean).toBeGreaterThan(8);
    expect((c as { board?: { air: unknown[] }[] }).board?.[0].air.length).toBeGreaterThan(0);
    expect(hardFails(skate)).toEqual([]);
  });
  it('goofy riders and other seeds pass the hard checks', () => {
    expect(m(skate4).pushes).toBeGreaterThanOrEqual(2);
    expect(hardFails(skate4)).toEqual([]);
  });
});

describe('skiing', () => {
  it('skis and poles: a flexed parallel stance, linked turns with the upper body downhill, a pole plant at each turn, travel', () => {
    const c = clipOf(ski);
    expect(seatOf(c)?.kind).toBe('skis');
    expect(heldOf(c).filter((h) => h.object === 'pole').map((h) => h.side).sort()).toEqual(['l', 'r']);
    const r = m(ski);
    expect(r.feet).toBeLessThan(1);
    expect(r.feetMax).toBeLessThan(2);
    expect(r.travel).toBeGreaterThan(8);
    expect(r.stance).toBeGreaterThan(60);
    expect(r.knee).toBeGreaterThan(40);
    expect(r.lean).toBeGreaterThan(6);
    expect(r.sway).toBeGreaterThanOrEqual(2);
    expect(r.plants).toBeGreaterThanOrEqual(4);
    expect(hardFails(ski)).toEqual([]);
  });
});

describe('surfing and snowboarding', () => {
  it('a surfboard on the water: a low side-on stance, arms out, a bottom turn and a cutback, travelling', () => {
    const c = clipOf(surf);
    expect(seatOf(c)?.kind).toBe('surfboard');
    const r = m(surf);
    expect(r.feet).toBeLessThan(1);
    expect(r.travel).toBeGreaterThan(10);
    expect(r.stance).toBeLessThan(25);
    expect(r.knee).toBeGreaterThan(40);
    expect(r.lean).toBeGreaterThan(12);
    expect(r.sway).toBeGreaterThanOrEqual(2);
    expect(hardFails(surf)).toEqual([]);
  });
  it('a snowboard: side-on, linked turns down the hill', () => {
    const c = clipOf(snow);
    expect(seatOf(c)?.kind).toBe('snowboard');
    const r = m(snow);
    expect(r.feet).toBeLessThan(1);
    expect(r.travel).toBeGreaterThan(8);
    expect(r.stance).toBeLessThan(25);
    expect(hardFails(snow)).toEqual([]);
  });
});
