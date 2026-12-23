// Rhythmic exercise cycles (exercise.ts via legcycle.ts / compile.ts). docs/exercise.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { exerciseCount, exerciseKind } from '../../src/humanoid/exercise.js';
import { legCycleOf } from '../../src/humanoid/legcycle.js';
import { legCyclePart } from '../../src/humanoid/direct/selfcorrect.js';
import { registerCustomPose } from '../../src/humanoid/poses.js';
import { exerciseMetrics } from '../../scripts/exercise-metrics.js';
import { legCycleMetrics } from '../../scripts/legcycle-metrics.js';
import type { BeatDecision, BodyPart, CustomPartPose as CustomPose, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'long', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules' }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the anchor card's jumping-jack key poses as staged in the 2026-12-23 audit (knees bent ~44 deg, one open arm horizontal)
const cp = (name: string, part: BodyPart, joints: CustomPose['joints']): CustomPose => ({ name, part, description: `custom: ${name}`, joints, source: 'custom' } as CustomPose);
const CARD = [
  cp('c_jj_closed_legs', 'legs', { hips: [0, 0, 0], l_hip: [-5.1, 0, 0.2], l_knee: [44.1, 0, 0], l_ankle: [-39, 0, -0.2], r_hip: [-3, 0, 0], r_knee: [44.6, 0, 0], r_ankle: [-40, 0, 0] }),
  cp('c_jj_closed_la', 'left_arm', { l_shoulder: [179.5, -65.1, 179.4], l_elbow: [-0.6, 0, 0], l_wrist: [0, 0, 0] }),
  cp('c_jj_closed_ra', 'right_arm', { r_shoulder: [168, 84.3, -167.8], r_elbow: [-0.9, 0, 0], r_wrist: [0, 0, 0] }),
  cp('c_jj_open_legs', 'legs', { hips: [0, 0, 0], l_hip: [-3.3, 0, 22], l_knee: [40.9, 0, 0], l_ankle: [-37.6, 0, -20], r_hip: [-3.9, 0, -22], r_knee: [43.2, 0, 0], r_ankle: [-39.3, 0, 20] }),
  cp('c_jj_open_la', 'left_arm', { l_shoulder: [-158.3, -27.7, -12.1], l_elbow: [-21.9, 0, 0], l_wrist: [0, 0, 0] }),
  cp('c_jj_open_ra', 'right_arm', { r_shoulder: [-85.4, 63.8, -90.8], r_elbow: [-37.6, 0, 0], r_wrist: [0, 0, 0] }),
];
for (const c of CARD) registerCustomPose(c);
const jackBeat = (extra: Partial<BeatDecision> = {}) => beat(0, { legs: 'c_jj_closed_legs', left_arm: 'c_jj_closed_la', right_arm: 'c_jj_closed_ra' }, {
  root: 'hop', tempo: 'snappy', customPoses: CARD,
  alternate: { poses: { legs: 'c_jj_open_legs', left_arm: 'c_jj_open_la', right_arm: 'c_jj_open_ra' }, count: 4, periodMs: 1000, bounce: 12, fromCard: true },
  ...extra,
} as Partial<BeatDecision>);

describe('exercise kind', () => {
  it('names jumping jacks / star jumps, jump rope, squats, arm circles from the beat words', () => {
    expect(exerciseKind('performs four continuous jumping jacks', 'c_x', 'hop')).toBe('jack');
    expect(exerciseKind('repeats four star jumps', 'stand', 'stay')).toBe('jack');
    expect(exerciseKind('jumps rope in a steady rhythm', 'jump_tuck', 'hop')).toBe('rope');
    expect(exerciseKind('does three controlled squats', 'crouch', 'stay')).toBe('squat');
    expect(exerciseKind('squats three times at an easy pace', 'squat', 'stay')).toBe('squat');
    expect(exerciseKind('rolls both arms in broad circles', 'stand', 'stay')).toBe('circles');
    expect(exerciseKind('makes arm circles', 'stand', 'stay')).toBe('circles');
    // not an exercise: a single squat to pick something up, getting ready, finishing, travelling, kneeling
    expect(exerciseKind('squats down to pick up the coin', 'squat', 'stay')).toBeUndefined();
    expect(exerciseKind('sets up to jump rope', 'stand', 'stay')).toBeUndefined();
    expect(exerciseKind('finishes on the open landing of the tenth jumping jack', 'stand', 'hop')).toBeUndefined();
    expect(exerciseKind('does jumping jacks', 'stand', 'step_forward')).toBeUndefined();
    expect(exerciseKind('does squats', 'kneel_left', 'stay')).toBeUndefined();
  });

  it('reads a repetition count', () => {
    expect(exerciseCount('does ten jumping jacks')).toBe(10);
    expect(exerciseCount('repeats 6 quick jumping jacks')).toBe(6);
    expect(exerciseCount('squats three times')).toBe(3);
    expect(exerciseCount('does some squats')).toBeUndefined();
  });

  it('drives both arms and the legs (kept by self-correct)', () => {
    const c = legCycleOf('performs four jumping jacks', { legs: 'c_x', left_arm: 'raise_overhead', right_arm: 'point_forward' }, 'hop', 'snappy', () => undefined)!;
    expect(c.kind).toBe('jack');
    expect(c.arms).toEqual(['l', 'r']);
    expect(c.reps).toBe(4);
    const d = decision('jumping jacks', [jackBeat()], ['performs four jumping jacks']);
    expect(legCyclePart(d, 0, 'legs') && legCyclePart(d, 0, 'left_arm') && legCyclePart(d, 0, 'right_arm')).toBe(true);
  });
});

describe('compiled exercises', () => {
  it('jumping jacks hop open and closed with the arms overhead as the feet land wide (the card cycle slid the feet ~5.6 m)', () => {
    const m = exerciseMetrics(compileClip(decision('jumping jacks', [jackBeat()], ['performs four continuous jumping jacks'])));
    expect(m.flights).toBe(8); // two hops per jack
    expect(m.opens).toBe(4);
    expect(m.up).toBe(4);
    expect(m.fHz).toBeGreaterThan(2.2);
    expect(m.fHz).toBeLessThan(3.2);
    expect(m.apexCm).toBeGreaterThan(2.5);
    expect(m.apexCm).toBeLessThan(7);
    expect(m.spread95 - m.spread5).toBeGreaterThan(30);
    expect(m.couple).toBeGreaterThan(0.6);
    expect(m.pen).toBeGreaterThan(-0.5);
    expect(m.slide).toBeLessThan(80);
  });

  it('"do ten jumping jacks" plays ten', () => {
    const m = exerciseMetrics(compileClip(decision('do ten jumping jacks', [jackBeat()], ['does ten jumping jacks'])));
    expect(m.opens).toBe(10);
    expect(m.flights).toBe(20);
  });

  it('jump rope: small fast two-footed bounces, hands low at the sides', () => {
    const m = exerciseMetrics(compileClip(decision('jump rope', [beat(0, { legs: 'jump_tuck', spine: 'lean_forward' }, { root: 'hop' })], ['jumps rope in a steady rhythm'])));
    expect(m.flights).toBeGreaterThanOrEqual(6);
    expect(m.fHz).toBeGreaterThan(1.9);
    expect(m.fHz).toBeLessThan(2.7);
    // old engine: one 50 cm tuck jump
    expect(m.apexCm).toBeLessThan(7);
    expect(m.wristHip).toBeLessThan(20);
    expect(m.elbow).toBeGreaterThan(30);
  });

  it('squats: repeated descend / rise with heels down and the arms forward', () => {
    const m = exerciseMetrics(compileClip(decision('do some squats', [beat(0, { legs: 'squat', left_arm: 'reach_forward', right_arm: 'reach_forward', spine: 'lean_forward' }, { cycles: 3 })], ['does three controlled squats'])));
    expect(m.squats).toBe(3);
    expect(m.sqDepth).toBeGreaterThan(28);
    expect(m.heel).toBeLessThan(1);
    expect(m.armFwd).toBeGreaterThan(50);
    expect(m.slide).toBeLessThan(40);
  });

  it('arm circles: forward then backward', () => {
    const m = exerciseMetrics(compileClip(decision('arm circles', [beat(0, { left_arm: 'arm_out_side', right_arm: 'arm_out_side' })], ['makes arm circles with both arms'])));
    expect(m.loopsF).toBeGreaterThan(2.5);
    expect(m.loopsB).toBeGreaterThan(2.5);
  });

  it('high knees bring the thighs to about horizontal (the run cycle lifted the knee ~18 cm)', () => {
    const m = legCycleMetrics(compileClip(decision('high knees', [beat(0, { legs: 'march', left_arm: 'swing_forward', right_arm: 'swing_forward' })], ['runs high knees in place'])));
    expect(m.liftCm).toBeGreaterThan(32);
    expect(m.cad).toBeGreaterThan(2.6);
    expect(m.endCm).toBeLessThan(3);
  });
});

describe('exercise kind (fresh-batch phrasings)', () => {
  it('reads multi-word circle phrasings and skips stance set-up beats', () => {
    expect(exerciseKind('rolls both arms through smooth forward circles', 'stand', 'stay')).toBe('circles');
    expect(exerciseKind('circles both arms forward', 'stand', 'stay')).toBe('circles');
    expect(exerciseKind('sets a steady stance for squats', 'stand_wide', 'stay')).toBeUndefined();
    expect(exerciseKind('gets into a ready stance', 'stand', 'stay', 'jump rope')).toBeUndefined();
    expect(exerciseKind('mimes turning the rope and jumps repeatedly in place', 'jump_tuck', 'hop', 'jump rope')).toBe('rope');
  });
});

describe('exercise kind (second fresh batch)', () => {
  it('a rope mime with jumps, jumping beats under the prompt, "again" = once', () => {
    expect(exerciseKind('mimes turning a rope and jumps in place four times', 'stand', 'hop')).toBe('rope');
    expect(exerciseKind('jumps in a light rhythm', 'tiptoe', 'hop', 'jump rope')).toBe('rope');
    expect(exerciseCount('rises, then squats again and stands')).toBe(1);
  });

  it('the set-up beat before a jack stands on its own legs (the card key-pose legs slid into the stance)', () => {
    const d = decision('do ten jumping jacks', [beat(0, { legs: 'c_jj_closed_legs' }, { customPoses: CARD } as Partial<BeatDecision>), { ...jackBeat(), beatIndex: 1 }], ['sets the closed starting position', 'jumps through ten continuous jumping jacks']);
    const m = exerciseMetrics(compileClip(d));
    expect(m.opens).toBe(10);
    expect(m.slide).toBeLessThan(80);
  });
});

describe('squats scripted one beat per half rep', () => {
  it('play as one set from the first descent (the pose path slid the feet ~3 m between squat and stand legs)', () => {
    const d = decision('do some squats', [
      beat(0, { legs: 'squat', left_arm: 'reach_forward', right_arm: 'reach_forward' }), beat(1, {}),
      beat(2, { legs: 'squat', left_arm: 'reach_forward', right_arm: 'reach_forward' }), beat(3, {}),
    ], ['lowers into the first squat', 'rises from the squat', 'lowers into a second squat', 'stands back up and settles']);
    const m = exerciseMetrics(compileClip(d));
    expect(m.squats).toBe(2);
    expect(m.heel).toBeLessThan(1);
    expect(m.slide).toBeLessThan(40);
  });
});
