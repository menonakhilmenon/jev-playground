// Mounts: a car, a horse, a lasso (mount.ts, staged through board.ts's run on ride.ts's frame loop: compile.ts
// boardSegment, props.ts / mountprops.ts mountMesh / mountScenery / mountSeatPose, judge/checks.ts the car's floor and
// the horse's stirrups as decks, their seats as support, the vehicle's travel taken off the smoothness check,
// selfcorrect.ts boardPart). docs/mount.md. With HUMANOID_CAR=0 / HUMANOID_HORSE=0 / HUMANOID_LASSO=0 the staging is off
// and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { boardOf } from '../../src/humanoid/board.js';
import { rideOf } from '../../src/humanoid/ride.js';
import { MOUNT_STAGING, mountOf, mountRunOf } from '../../src/humanoid/mount.js';
import { boardPart } from '../../src/humanoid/direct/selfcorrect.js';
import { mountMetrics } from '../../scripts/mount-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import { CAR_VIEW, clipBounds, mountViewYaw } from '../../src/humanoid/stage.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], seed = 8301): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
  lively: { seed, stance: 'staggered', intensity: 'subtle', headTilt: 'level' },
} as unknown as SequenceDecision);

// (the router's picks in the UI-path runs, out/mount/before)
const car = decision('drive a car', [
  beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }),
  beat(1, { spine: 'twist_left', left_arm: 'reach_forward', right_arm: 'reach_forward' }),
], ['grips the wheel', 'turns the wheel']);
const horse = decision('ride a horse', [
  beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'stand_wide' }),
  beat(1, { head: 'nod', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }),
], ['mounts and holds the reins', 'rides on at a trot'], 8302);
const lasso = decision('swing a lasso like a cowboy', [
  beat(0, { head: 'look_left', spine: 'twist_right', left_arm: 'hand_on_hip', right_arm: 'swing_back', legs: 'stand' }),
  beat(1, { head: 'look_up', spine: 'twist_right', left_arm: 'hand_on_hip', right_arm: 'raise_overhead', legs: 'stand' }),
], ['readies the rope', 'swings the lasso overhead'], 8303);

const clips = new Map<string, HumanoidClip>();
const key = (d: SequenceDecision) => `${d.prompt}#${(d as { lively?: { seed: number } }).lively?.seed}`;
const clipOf = (d: SequenceDecision) => { if (!clips.has(key(d))) clips.set(key(d), compileClip(d)); return clips.get(key(d))!; };
const m = (d: SequenceDecision) => mountMetrics(clipOf(d), d)!;
const seatOf = (c: HumanoidClip) => (c as { seats?: { kind: string; board?: { kind: string } }[] }).seats?.find((s) => s.board);
const fails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && ((HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) || ['smoothness', 'foot_sliding', 'balance', 'feet_grounded', 'timing'].includes(r.name))).map((r) => `${r.name}: ${r.detail}`); };

describe('mount words', () => {
  it('reads the mount', () => {
    for (const p of ['drive a car', 'drive', 'steer a car', 'go for a drive', 'drive to work', 'drive home', 'driving down the highway', 'test drive a car', 'behind the wheel', 'turn the steering wheel', 'drive a race car', 'go on a road trip']) expect(mountOf(p)?.sport, p).toBe('car');
    for (const p of ['ride a horse', 'horseback riding', 'gallop on a horse', 'ride a pony', 'ride a horse like a cowboy', 'go horse riding', 'mount a horse', 'trot on a horse']) expect(mountOf(p)?.sport, p).toBe('horse');
    for (const p of ['swing a lasso like a cowboy', 'swing a lasso', 'lasso a cow', 'twirl a lasso', 'throw a lasso', 'rope a calf', 'spin a lariat', 'swing a lasso on a horse', 'calf roping', 'swing a rope like a cowboy']) expect(mountOf(p)?.sport, p).toBe('lasso');
    // (board.ts and ride.ts do not take them)
    for (const p of ['drive a car', 'ride a horse', 'swing a lasso']) { expect(boardOf(p), p).toBeUndefined(); expect(rideOf(p), p).toBeUndefined(); }
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['drive a hard bargain', 'drive a nail', 'drive a nail into the wall', 'hard drive', 'flash drive', 'drive me crazy', 'a golf drive', 'drive the ball down the fairway', 'test drive the new software', 'drive sales', 'screwdriver', 'drive-thru', 'a charity drive', 'drive a bus', 'drive a truck', 'drive a boat', 'drive cattle', 'wash the car', 'push a stalled car', 'ride in a car', 'drive the point home', 'steer clear', 'steer a boat',
      'horse around', 'rocking horse', 'ride a rocking horse', 'hold your horses', 'a dark horse', 'do the horse riding dance', 'horse stance', 'feed a horse', 'lead a horse', 'ride a bull', 'ride a camel', 'ride a bike', 'gallop', 'pommel horse', 'fall off a horse', 'horsepower',
      'lasso tool', 'use the lasso tool in photoshop', 'lasso regression', 'watch ted lasso', 'do the ymca', 'do the gangnam style', 'swing a rope', 'jump rope', 'climb a rope', 'pretend to swing a lasso', 'walk forward'])
      expect(mountOf(p), p).toBeUndefined();
  });
  it('switches off per mount', () => {
    const was = { ...MOUNT_STAGING };
    try {
      MOUNT_STAGING.car = false; expect(mountOf('drive a car')).toBeUndefined(); expect(mountOf('ride a horse')?.sport).toBe('horse');
      MOUNT_STAGING.horse = false; expect(mountOf('ride a horse')).toBeUndefined(); expect(mountOf('swing a lasso')?.sport).toBe('lasso');
      MOUNT_STAGING.lasso = false; expect(mountOf('swing a lasso')).toBeUndefined();
      expect(mountRunOf(car)).toBeUndefined();
    } finally { Object.assign(MOUNT_STAGING, was); }
  });
  it('stages the whole clip; self-correct keeps every part', () => {
    expect(mountRunOf(car)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(boardPart(horse, 1, p)).toBe(true);
  });
});

describe('a car', () => {
  it('seated in a car, the hands at 10 and 2, the wheel turned push-pull through a bend, a shoulder check, travelling 30-70 m', () => {
    const c = clipOf(car);
    expect(seatOf(c)?.kind).toBe('car');
    const r = m(car);
    expect(r.prop).toBe('yes');
    expect(Math.abs(r.seat)).toBeLessThan(2);
    expect(r.ten2).toBe('-60/60');
    const [lo, hi] = r.wheel.split('..').map(Number);
    expect(hi - lo).toBeGreaterThan(100);
    expect(r.rim).toBeLessThan(1);
    expect(r.rimMax).toBeLessThan(4);
    expect(r.look).toBeGreaterThan(70);
    expect(r.travel).toBeGreaterThan(30);
    expect(r.travel).toBeLessThan(70);
    expect(r.durS).toBeLessThanOrEqual(13);
    expect(fails(car)).toEqual([]);
  });
});

describe('a horse', () => {
  it('astride the saddle, the feet in the stirrups and the reins in the fists: a walk, a rising trot, a canter, travelling 20-40 m', () => {
    const c = clipOf(horse);
    expect(seatOf(c)?.kind).toBe('horse');
    const r = m(horse);
    const [w, t, k] = r.gaits.split('/').map(Number);
    expect(w).toBeGreaterThan(2);
    expect(t).toBeGreaterThan(2);
    expect(k).toBeGreaterThan(1.5);
    expect(r.post).toBeGreaterThan(5);
    expect(r.postRate).toBeGreaterThan(0.85);
    expect(r.postRate).toBeLessThan(1.8);
    expect(r.stir).toBeLessThan(1);
    expect(r.rein).toBeLessThan(1);
    expect(r.knee).toBeGreaterThan(24);
    expect(r.travel).toBeGreaterThan(20);
    expect(r.travel).toBeLessThan(40);
    expect(fails(horse)).toEqual([]);
  });
});

describe('a lasso', () => {
  it('the wrist circles overhead counterclockwise 5+ times at 1-1.5 rev/s, the loop thrown and caught on the dummy', () => {
    const c = clipOf(lasso);
    expect(seatOf(c)?.kind).toBe('roping');
    const r = m(lasso);
    expect(r.revs).toBeGreaterThan(5);
    expect(r.rate).toBeGreaterThan(0.9);
    expect(r.rate).toBeLessThan(1.5);
    expect(r.dir).toBe('ccw');
    expect(r.loop).toBeGreaterThan(0.6);
    expect(r.throw).toBeGreaterThan(3);
    expect(r.caught).toBe('yes');
    expect(r.durS).toBeLessThanOrEqual(12.5);
    expect(fails(lasso)).toEqual([]);
  });
});

describe('the car framing (stage.ts CAR_VIEW)', () => {
  it('frames the driver (1.3 m, the chest), turns the views with the car; the horse and the lasso keep their framing', () => {
    const c = clipOf(car);
    const b = clipBounds(c);
    expect(b.width).toBe(1.3);
    expect(b.focusY).toBeGreaterThan(0.8);
    expect(b.focusY).toBeLessThan(1.2);
    expect(mountViewYaw(c, 0)).toBeCloseTo(0, 0);
    // after the bend to the right the views have turned with the car
    expect(mountViewYaw(c, c.durationMs)!).toBeLessThan(-15);
    for (const [d, w] of [[horse, 2.5], [lasso, 3.0]] as const) {
      expect(clipBounds(clipOf(d)).width).toBe(w);
      expect(clipBounds(clipOf(d)).focusY).toBeUndefined();
      expect(mountViewYaw(clipOf(d), 2000)).toBeUndefined();
    }
    CAR_VIEW.on = false;
    try { expect(clipBounds(c).width).toBe(1.9); expect(mountViewYaw(c, 2000)).toBeUndefined(); } finally { CAR_VIEW.on = true; }
  });
});
