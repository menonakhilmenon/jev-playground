// Effortful pushes and pulls (effort.ts via compile.ts). docs/push.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { EFFORT_STAGING, effortBeatsOf, effortKindOf } from '../../src/humanoid/effort.js';
import { effortPart } from '../../src/humanoid/direct/selfcorrect.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { fkFull } from '../../src/humanoid/skeleton.js';
import { pushMetrics } from '../../scripts/effort-metrics.js';
import type { BeatDecision, BodyPart, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'long', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules' }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the 2026-12-23 / 2501-2506 audits (a deep lunge with straight arms, cross_chest for a haul)
const door = decision('push a heavy door', [
  beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'point_forward', legs: 'lunge_left' }, { root: 'step_forward', steps: 1 }),
  beat(1, { head: 'look_down', spine: 'lean_forward', left_arm: 'point_forward', right_arm: 'point_forward', legs: 'step_left_forward' }, { tempo: 'snappy' }),
], ['braces to push the heavy door', 'pushes hard against the heavy door']);
const car = decision('push a stalled car', [
  beat(0, { spine: 'lean_forward', legs: 'stand_wide' }),
  beat(1, { spine: 'lean_forward', left_arm: 'point_forward', right_arm: 'point_forward', legs: 'lunge_left' }, { tempo: 'snappy' }),
], ['squares up to the stalled car', 'pushes hard against the car with both hands']);
const rope = decision('pull a rope', [
  beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }),
  beat(1, { head: 'look_up', spine: 'lean_back', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'stand_wide' }, { tempo: 'snappy' }),
], ['reaches forward to grip the rope', 'pulls the rope back with both hands']);
const tug = decision('tug of war', [
  beat(0, { spine: 'lean_back', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'stand_wide' }),
  beat(1, { spine: 'lean_back', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'stand_wide' }, { tempo: 'snappy' }),
], ['braces for the pull', 'hauls the imaginary rope toward the chest in two hard pulls']);
const drawer = decision('open a heavy drawer', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'crouch' }),
  beat(1, { head: 'look_down', spine: 'lean_back', left_arm: 'hand_on_hip', right_arm: 'hand_on_hip', legs: 'crouch' }, { tempo: 'slow' }),
], ['locates the drawer and braces to pull', 'hauls the heavy drawer open with both hands']);

const old = <T>(f: () => T): T => { EFFORT_STAGING.on = false; try { return f(); } finally { EFFORT_STAGING.on = true; } };

describe('effort words', () => {
  it('names pushes and pulls on something heavy', () => {
    expect(effortKindOf('push a heavy door')).toBe('push');
    expect(effortKindOf('shoves the stalled car forward')).toBe('push');
    expect(effortKindOf('pull a rope')).toBe('rope');
    expect(effortKindOf('tug of war')).toBe('tug');
    expect(effortKindOf('open a heavy drawer')).toBe('drawer');
    expect(effortKindOf('pulls the door open')).toBe('drawer');
    // not an effort: exercises, a phone out of a pocket, a button, a pull with nothing to pull on
    expect(effortKindOf('do ten push-ups')).toBeUndefined();
    expect(effortKindOf('pushes himself up off the floor')).toBeUndefined();
    expect(effortKindOf('pulls out a phone')).toBeUndefined();
    expect(effortKindOf('push the button')).toBeUndefined();
    expect(effortKindOf('pulls a face')).toBeUndefined();
    expect(effortKindOf('pull ahead of the pack')).toBeUndefined();
  });

  it('stages the run from the brace to the last pull; a beat that lets go ends it', () => {
    const d = decision('push a heavy door', [beat(0, {}), beat(1, {}), beat(2, {})], ['squares up to the heavy door', 'leans in and pushes the heavy door with both hands', 'steps back and lets go']);
    const m = effortBeatsOf(d);
    expect([...m.keys()]).toEqual([0, 1]);
    expect(m.get(0)!.role).toBe('set');
    expect(m.get(1)!.role).toBe('drive');
    expect(m.get(1)!.last).toBe(true);
    expect(effortBeatsOf(decision('wave hello', [beat(0, {})], ['waves hello'])).size).toBe(0);
    // self-correct keeps the staged parts
    expect(effortPart(door, 1, 'right_arm')).toBe(true);
    expect(effortPart(door, 1, 'legs')).toBe(true);
  });
});

describe('push', () => {
  it('leans the body line into the door, hands at shoulder height, staggered feet, elbows extending', () => {
    const m = pushMetrics(door, compileClip(door));
    const o = old(() => pushMetrics(door, compileClip(door)));
    expect(m.handY).toBeGreaterThan(115);
    expect(m.handY).toBeLessThan(140);
    expect(m.lean).toBeGreaterThan(15);
    expect(m.lean).toBeLessThan(30);
    // a straight line from the back heel through the head (the lunge's 90 cm stagger bent the line at the hips)
    expect(m.bend).toBeLessThan(8);
    expect(m.stag).toBeGreaterThan(35);
    expect(m.stag).toBeLessThan(75);
    // the elbows go from bent to near straight as the body drives (the old arms never moved)
    expect(m.pulses).toBeGreaterThanOrEqual(1);
    expect(m.ext).toBeGreaterThan(20);
    expect(o.ext).toBeLessThan(10);
    expect(o.prog).toBeLessThan(3);
    expect(m.prog).toBeGreaterThan(10);
  });

  it('pushes a car lower and leaning further', () => {
    const m = pushMetrics(car, compileClip(car));
    expect(m.handY).toBeGreaterThan(90);
    expect(m.handY).toBeLessThan(112);
    expect(m.lean).toBeGreaterThan(22);
    expect(m.lean).toBeLessThan(36);
    expect(m.ext).toBeGreaterThan(15);
  });

  it('ends standing with the feet together and the arms down', () => {
    const c = compileClip(door);
    const s = sampleClip(c, c.durationMs);
    const f = fkFull(s.joints, s.root);
    const fw = Math.abs(f.pos.l_ankle.z - f.pos.r_ankle.z) + Math.abs(f.pos.l_ankle.x - f.pos.r_ankle.x - 0.25);
    expect(fw).toBeLessThan(0.08);
    expect(f.pos.l_wrist.y).toBeLessThan(f.pos.hips.y);
  });
});

describe('pull', () => {
  it('a rope: leans back on bent knees, the hands pulled in from the reach', () => {
    const m = pushMetrics(rope, compileClip(rope));
    expect(m.lean).toBeLessThan(-10);
    expect(m.handY).toBeGreaterThan(85);
    expect(m.handY).toBeLessThan(115);
    expect(m.pulses).toBeGreaterThanOrEqual(1);
    // elbows bend in (pull: + = bending)
    expect(m.ext).toBeGreaterThan(20);
    const o = old(() => pushMetrics(rope, compileClip(rope)));
    expect(o.lean).toBeGreaterThan(-8);
  });

  it('tug of war steps back', () => {
    const m = pushMetrics(tug, compileClip(tug));
    expect(m.lean).toBeLessThan(-10);
    expect(m.prog).toBeLessThan(-10);
  });

  it('a drawer: the hands on the handle at waist height pull toward the body', () => {
    const m = pushMetrics(drawer, compileClip(drawer));
    expect(m.handY).toBeGreaterThan(65);
    expect(m.handY).toBeLessThan(90);
    const c = compileClip(drawer);
    // the elbows bend as the drawer comes out
    const el = (t: number) => { const s = sampleClip(c, t); return (-s.joints.l_elbow[0] - s.joints.r_elbow[0]) / 2; };
    const ts = Array.from({ length: 60 }, (_, i) => (c.durationMs * i) / 60);
    const e = ts.map(el);
    expect(Math.max(...e)).toBeGreaterThan(45);
  });
});
