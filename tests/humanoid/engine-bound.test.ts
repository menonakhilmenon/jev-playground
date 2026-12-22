// Engine-bound poses (src/humanoid/engine-bound.ts, docs/custompose.md): which library picks a custom pose / text-solved
// cycle must not replace, and how the self-correct level choice respects it.
import { describe, expect, it } from 'vitest';
import { cycleAllowed, engineBinding, engineBoundParts } from '../../src/humanoid/engine-bound.js';
import { availableLevels } from '../../src/humanoid/direct/selfcorrect.js';
import { DEFAULT_POSE } from '../../src/humanoid/poses.js';
import { parseSelfCorrect } from '../../src/server/humanoid-logic.js';
import { BODY_PARTS, type BeatDecision, type BodyPart, type RootMove } from '../../src/humanoid/types.js';

const beat = (poses: Partial<Record<BodyPart, string>>, root: RootMove = 'stay'): Pick<BeatDecision, 'poses' | 'root'> => ({ poses: { ...DEFAULT_POSE, ...poses }, root });

describe('engineBinding', () => {
  it('oscillating, airborne, grounded and contact library poses are bound', () => {
    expect(engineBinding(beat({ right_arm: 'wave' }), 'right_arm')).toBe('oscillation');
    expect(engineBinding(beat({ head: 'nod' }), 'head')).toBe('oscillation');
    expect(engineBinding(beat({ legs: 'march' }), 'legs')).toBe('oscillation');
    expect(engineBinding(beat({ legs: 'jump_tuck' }), 'legs')).toBe('airborne');
    expect(engineBinding(beat({ legs: 'sit' }), 'legs')).toBe('grounded');
    expect(engineBinding(beat({ legs: 'squat' }), 'legs')).toBe('grounded');
    expect(engineBinding(beat({ left_arm: 'clap', right_arm: 'clap' }), 'left_arm')).toBe('contact');
    expect(engineBinding(beat({ right_arm: 'hand_on_hip' }), 'right_arm')).toBe('contact');
  });
  it('plain poses and custom poses are free on a standing beat', () => {
    expect(engineBinding(beat({ right_arm: 'reach_forward' }), 'right_arm')).toBeUndefined();
    expect(engineBinding(beat({ legs: 'stand' }), 'legs')).toBeUndefined();
    expect(engineBinding(beat({ spine: 'bow' }), 'spine')).toBeUndefined();
    expect(engineBinding(beat({ right_arm: 'c_custom_abcd1234' }), 'right_arm')).toBeUndefined();
  });
  it('point poses are aimed (docs/point.md): leveled, body-anchored, followed by the gaze', () => {
    for (const p of ['point_forward', 'point_side', 'point_back']) expect(engineBinding(beat({ right_arm: p }), 'right_arm')).toBe('aimed');
    expect(cycleAllowed(beat({ right_arm: 'point_forward' }), ['right_arm'])).toBe(true);
  });
  it('a travelling beat binds the legs (gait) and, on steps, the arms (arm swing); a hop binds the legs only', () => {
    const walk = beat({ legs: 'stand', left_arm: 'swing_forward', right_arm: 'rest', spine: 'upright' }, 'step_forward');
    expect(engineBinding(walk, 'legs')).toBe('locomotion');
    expect(engineBinding(walk, 'left_arm')).toBe('locomotion');
    expect(engineBinding(walk, 'right_arm')).toBe('locomotion');
    expect(engineBinding(walk, 'spine')).toBeUndefined();
    const hop = beat({ legs: 'stand', right_arm: 'raise_overhead' }, 'hop');
    expect(engineBinding(hop, 'legs')).toBe('locomotion');
    expect(engineBinding(hop, 'right_arm')).toBeUndefined();
    expect(engineBoundParts(walk, BODY_PARTS)).toEqual(['left_arm', 'right_arm', 'legs']);
  });
});

describe('cycleAllowed', () => {
  const limbs = ['left_arm', 'right_arm', 'legs'] as const;
  it('no text-solved cycle on a travelling beat or over an oscillating / contact limb pose', () => {
    expect(cycleAllowed(beat({ legs: 'march' }, 'step_forward'), limbs)).toBe(false);
    expect(cycleAllowed(beat({}, 'hop'), limbs)).toBe(false);
    expect(cycleAllowed(beat({ right_arm: 'wave' }), limbs)).toBe(false);
    expect(cycleAllowed(beat({ left_arm: 'clap', right_arm: 'clap' }), limbs)).toBe(false);
  });
  it('a standing beat with plain poses (a dance step written as text) may still get one; a head nod does not block it', () => {
    expect(cycleAllowed(beat({ right_arm: 'raise_overhead', legs: 'stand_wide' }), limbs)).toBe(true);
    expect(cycleAllowed(beat({ head: 'nod', legs: 'crouch' }), limbs)).toBe(true);
  });
});

describe('availableLevels with the guard', () => {
  const o = { allowReference: true, allowScript: true, allowCycle: true, libraryLeft: 5 };
  it('a bound part keeps repick / script / keep only', () => {
    expect(availableLevels({ part: 'legs', kind: 'part' }, {}, undefined, { ...o, bound: 'locomotion', rhythmic: 0.2 })).toEqual(['repick', 'script', 'keep']);
    expect(availableLevels({ part: 'right_arm', kind: 'part' }, {}, undefined, { ...o, bound: 'oscillation', cycleOk: false })).toEqual(['repick', 'script', 'keep']);
  });
  it('cycleOk false removes the cycle level for whole-beat mismatches too; unbound parts are unchanged', () => {
    expect(availableLevels({ kind: 'intent' }, {}, undefined, { ...o, cycleOk: false })).toEqual(['reference', 'script', 'keep']);
    expect(availableLevels({ part: 'spine', kind: 'part' }, {}, undefined, { ...o, cycleOk: true })).toEqual(['repick', 'custom', 'reference', 'cycle', 'script', 'keep']);
  });
});

describe('request parsing', () => {
  it('selfCorrect.protectEngine: false is passed through; absent = guard on', () => {
    expect(parseSelfCorrect({ rounds: 2, protectEngine: false })).toEqual({ rounds: 2, allowReference: false, protectEngine: false });
    expect(parseSelfCorrect({ rounds: 2 })).toEqual({ rounds: 2, allowReference: false });
  });
});
