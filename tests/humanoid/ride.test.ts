// Rides: a bicycle, a kayak / canoe, ice skates (ride.ts, staged through board.ts's run: compile.ts boardSegment,
// props.ts rideMesh / rideScenery / rideSeatPose, judge/checks.ts ride support and glides, selfcorrect.ts boardPart).
// docs/ride.md. With HUMANOID_BIKE=0 / HUMANOID_KAYAK=0 / HUMANOID_SKATE=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { boardOf } from '../../src/humanoid/board.js';
import { RIDE_STAGING, rideOf, rideRunOf } from '../../src/humanoid/ride.js';
import { boardPart } from '../../src/humanoid/direct/selfcorrect.js';
import { rideMetrics } from '../../scripts/ride-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], seed = 7301): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
  lively: { seed, stance: 'staggered', intensity: 'subtle', headTilt: 'level' },
} as unknown as SequenceDecision);

// (the router's picks in the UI-path runs, out/ride/before)
const bike = decision('ride a bicycle', [
  beat(0, { spine: 'lean_forward', left_arm: 'swing_forward', right_arm: 'swing_forward', legs: 'march' }),
  beat(1, { spine: 'lean_forward', left_arm: 'swing_forward', right_arm: 'swing_forward', legs: 'march' }),
], ['settles into a cycling posture and begins pedaling in place', 'keeps pedaling at an even pace']);
const kayak = decision('paddle a kayak', [
  beat(0, { spine: 'twist_left', left_arm: 'swing_forward', right_arm: 'swing_back', legs: 'sit' }),
  beat(1, { spine: 'twist_right', left_arm: 'swing_back', right_arm: 'swing_forward', legs: 'sit' }),
], ['strokes on the left', 'strokes on the right']);
const canoe = decision('paddle a canoe', kayak.beats, ['strokes on the right', 'strokes again'], 7302);
const skate = decision('ice skate', [
  beat(0, { spine: 'lean_forward', left_arm: 'swing_forward', right_arm: 'swing_back', legs: 'march' }, { root: 'step_forward' } as Partial<BeatDecision>),
  beat(1, { spine: 'lean_forward', left_arm: 'swing_back', right_arm: 'swing_forward', legs: 'march' }, { root: 'step_forward' } as Partial<BeatDecision>),
], ['pushes off and glides', 'glides on with smooth strides']);

const clips = new Map<string, HumanoidClip>();
const key = (d: SequenceDecision) => `${d.prompt}#${(d as { lively?: { seed: number } }).lively?.seed}`;
const clipOf = (d: SequenceDecision) => { if (!clips.has(key(d))) clips.set(key(d), compileClip(d)); return clips.get(key(d))!; };
const m = (d: SequenceDecision) => rideMetrics(clipOf(d), d)!;
const seatOf = (c: HumanoidClip) => (c as { seats?: { kind: string; board?: unknown }[] }).seats?.find((s) => s.board);
const fails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && ((HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) || r.name === 'smoothness' || r.name === 'foot_sliding' || r.name === 'balance')).map((r) => `${r.name}: ${r.detail}`); };

describe('ride words', () => {
  it('reads the ride', () => {
    for (const p of ['ride a bicycle', 'ride a bike', 'go cycling', 'pedal a bike', 'ride my bike to school', 'go for a bike ride', 'cycle down the road', 'stand on the pedals of a bike']) expect(rideOf(p)?.sport, p).toBe('bike');
    for (const p of ['paddle a kayak', 'kayak', 'go kayaking', 'kayak across the lake']) expect(rideOf(p)?.sport, p).toBe('kayak');
    for (const p of ['paddle a canoe', 'row a canoe', 'go canoeing']) expect(rideOf(p)?.sport, p).toBe('canoe');
    for (const p of ['ice skate', 'go ice skating', 'skate on the ice', 'skate around the rink', 'figure skating']) expect(rideOf(p)?.sport, p).toBe('iceskate');
    expect(rideOf('ride a bike and stand on the pedals')?.stand).toBe(true);
    // (board.ts does not take them)
    for (const p of ['ride a bicycle', 'paddle a kayak', 'ice skate']) expect(boardOf(p), p).toBeUndefined();
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['ride a horse', 'do a bicycle kick', 'bicycle crunches', 'ride an exercise bike', 'pedal a stationary bike', 'ride a motorcycle', 'skate by', 'skating on thin ice', 'roller skate', 'kayak through life', 'ride a skateboard', 'ride the bus', 'walk forward', 'life cycle', 'rinse cycle'])
      expect(rideOf(p), p).toBeUndefined();
  });
  it('switches off per ride', () => {
    const was = { ...RIDE_STAGING };
    try {
      RIDE_STAGING.bike = false; expect(rideOf('ride a bike')).toBeUndefined(); expect(rideOf('paddle a kayak')?.sport).toBe('kayak');
      RIDE_STAGING.kayak = false; expect(rideOf('paddle a kayak')).toBeUndefined(); expect(rideOf('paddle a canoe')).toBeUndefined();
      RIDE_STAGING.skate = false; expect(rideOf('ice skate')).toBeUndefined();
      expect(rideRunOf(bike)).toBeUndefined();
    } finally { Object.assign(RIDE_STAGING, was); }
  });
  it('stages the whole clip; self-correct keeps every part', () => {
    expect(rideRunOf(bike)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(boardPart(kayak, 1, p)).toBe(true);
  });
});

describe('a bicycle', () => {
  it('mounted, pedalled seated at 70-90 rpm with the feet on the pedals and the hands on the bars, travelling 15-30 m', () => {
    const c = clipOf(bike);
    expect(seatOf(c)?.kind).toBe('bicycle');
    const r = m(bike);
    expect(r.prop).toBe('yes');
    expect(r.travel).toBeGreaterThan(15);
    expect(r.travel).toBeLessThan(30);
    expect(r.cad).toBeGreaterThanOrEqual(65);
    expect(r.cad).toBeLessThanOrEqual(90);
    expect(r.pedal).toBeLessThan(1);
    expect(r.bars).toBeLessThan(1.5);
    expect(fails(bike)).toEqual([]);
  });
});

describe('a kayak and a canoe', () => {
  it('a kayak: a double paddle, strokes alternating sides at 50-60 a minute with the trunk turning', () => {
    const c = clipOf(kayak);
    expect(seatOf(c)?.kind).toBe('kayak');
    const r = m(kayak);
    expect(r.rate).toBeGreaterThanOrEqual(48);
    expect(r.rate).toBeLessThanOrEqual(62);
    expect(r.yaw).toBeGreaterThan(20);
    expect(r.alt).toBeGreaterThanOrEqual(0.9);
    expect(r.shaft).toBeLessThan(1);
    expect(r.travel).toBeGreaterThan(8);
    expect(fails(kayak)).toEqual([]);
  });
  it('a canoe: a single blade on one side', () => {
    const c = clipOf(canoe);
    expect(seatOf(c)?.kind).toBe('canoe');
    const r = m(canoe);
    expect(r.alt).toBe(0);
    expect(r.travel).toBeGreaterThan(8);
    expect(fails(canoe)).toEqual([]);
  });
});

describe('ice skates', () => {
  it('skates on a rink: push-and-glide strides, travelling 15-25 m, a stop; the gliding blades are not foot sliding', () => {
    const c = clipOf(skate);
    expect(seatOf(c)?.kind).toBe('iceskates');
    const r = m(skate);
    expect(r.travel).toBeGreaterThan(15);
    expect(r.travel).toBeLessThan(25);
    expect(r.strides).toBeGreaterThan(50);
    expect(r.glide).toBeGreaterThan(0.4);
    expect(r.push).toBeGreaterThan(30);
    expect(r.push).toBeLessThan(75);
    expect(((c as { board?: { glides?: unknown[] }[] }).board?.[0].glides ?? []).length).toBeGreaterThan(4);
    expect(fails(skate)).toEqual([]);
  });
});
