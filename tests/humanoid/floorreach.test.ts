// Floor reach (docs/floorreach.md): a beat whose words reach down to the floor (pick up, a coin, touch the toes, tie a
// shoe, pet a small dog, put a box down) gets the hand(s) to the target height, the feet planted, the CoM over the feet,
// then rises (a pick-up brings the hand up in front). Before: lean_forward / bow + reach_forward + crouch held the
// hands at the knees (fingertips 41-79 cm above the floor).
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { FLOOR_REACH, floorBeatsOf, namesFloorReach, floorKindOf } from '../../src/humanoid/floorreach.js';
import { floorPart } from '../../src/humanoid/direct/selfcorrect.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';
import { floorReach } from '../../scripts/floorreach-metrics.js';

/** The audit's "pick something up from the floor" (s1701): bend + reach, then lift and straighten. */
function pickUp(prompt = 'pick something up from the floor', reach = 'bends down and reaches toward the floor', rise = 'lifts the imaginary item and straightens'): SequenceDecision {
  const d = makeDecision(prompt, [
    { phrase: reach, head: 'look_down', spine: 'lean_forward', right_arm: 'reach_forward', legs: 'crouch', tempo: 'slow', hold: 'short' },
    { phrase: rise, right_arm: 'rest', hold: 'short' },
  ]);
  d.beats[0] = { ...d.beats[0], hand: 'right' };
  d.beats[1] = { ...d.beats[1], returnToRest: true };
  return d;
}

function oneBeat(prompt: string, phrase: string, poses: Record<string, string>): SequenceDecision {
  const d = makeDecision(prompt, [{ phrase, ...poses, hold: 'short' }]);
  d.beats[0] = { ...d.beats[0], returnToRest: true, hand: 'right' };
  return d;
}

const off = <T>(f: () => T): T => {
  FLOOR_REACH.on = false;
  try { return f(); } finally { FLOOR_REACH.on = true; }
};

describe('floor reach', () => {
  it('words: reaches down to the floor, not a bow / sit / squat / look down / hands put down', () => {
    for (const w of ['bends down and reaches toward the floor', 'bends down, grasps the coin, and stands back up', 'crouches and reaches down with the right hand', 'bends down and picks up the coin with the right hand',
      'bends forward and touches the toes', 'kneels and mimes tying the shoe', 'kneels and works at the shoe as if tying it', 'kneels to reach the shoe', 'gently pets the dog with the right hand', 'bends to lower an unseen box to the floor',
      'spots something on the floor and reaches down to pick it up']) expect(namesFloorReach(w), w).toBe(true);
    for (const w of ['bows politely', 'sits down on the floor', 'squats down low', 'crouches, ready to jump', 'looks down at the floor', 'puts both hands down at the sides',
      'kneels down on one knee', 'lowers to sit on the floor', 'lowers himself onto the floor', 'picks up the phone from the table', 'reaches forward to shake hands', 'lowers the head sadly']) expect(namesFloorReach(w), w).toBe(false);
    expect(floorKindOf('tie your shoe')).toBe('shoe');
    expect(floorKindOf('pet a small dog')).toBe('dog');
    expect(floorKindOf('pick up a coin')).toBe('coin');
  });

  it('roles: the reach beat and the rise after it; self-correct keeps the parts the reach drives', () => {
    const d = pickUp();
    const m = floorBeatsOf(d);
    expect(m.get(0)?.role).toBe('reach');
    expect(m.get(0)?.hands).toEqual(['r']);
    expect(m.get(0)?.carry).toBe(true);
    expect(m.get(1)?.role).toBe('rise');
    expect(floorPart(d, 0, 'right_arm')).toBe(true);
    expect(floorPart(d, 0, 'legs')).toBe(true);
  });

  it('the old staging: the hand stops near the knees (the audit)', () => {
    const r = off(() => floorReach(pickUp(), compileClip(pickUp())));
    expect(r.tip).toBeGreaterThan(30);
  });

  it('pick something up: fingertips on the floor in front of the feet, a grasp hold, CoM over the feet, no foot slide, the hand brought up', () => {
    const d = pickUp();
    const r = floorReach(d, compileClip(d));
    expect(r.hand).toBe('r');
    expect(r.tip).toBeLessThan(8);
    expect(r.fwd).toBeGreaterThan(0);
    expect(r.fwd).toBeLessThan(30);
    expect(r.lowMs).toBeGreaterThanOrEqual(300);
    expect(r.comMin).toBeGreaterThan(0);
    expect(r.slide).toBeLessThan(2);
    expect(r.gaze).toBeLessThan(25);
    expect(r.carry).toBeGreaterThan(95);
  });

  it('one-beat reaches rise in the same beat: touch the toes (both hands at the toes), pet a small dog (palm at its back)', () => {
    const toes = oneBeat('touch your toes', 'bends forward and touches the toes', { spine: 'bow', left_arm: 'reach_forward', right_arm: 'reach_forward' });
    const t = floorReach(toes, compileClip(toes));
    expect(t.tip).toBeLessThan(9);
    expect(t.comMin).toBeGreaterThan(0);
    const dog = oneBeat('pet a small dog', 'reaches down and gently pets the dog', { spine: 'lean_forward', right_arm: 'reach_forward' });
    const g = floorReach(dog, compileClip(dog));
    expect(g.tip).toBeGreaterThan(25);
    expect(g.tip).toBeLessThan(42);
    // stands back up by the end
    const c = compileClip(dog);
    const last = c.keys[c.keys.length - 1];
    expect(last.joints.l_knee[0]).toBeLessThan(15);
  });

  it('posture: a pick-up / coin / box squats with the trunk fairly upright and the head above the hips; a toe touch hinges on straight legs', () => {
    const cases: [string, SequenceDecision][] = [
      ['pick up', pickUp()],
      ['coin', pickUp('pick up a coin', 'crouches and picks up the coin with the right hand', 'stands up holding the coin')],
      ['box', oneBeat('put a box down on the floor', 'bends to lower an unseen box to the floor', { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' })],
    ];
    for (const [name, d] of cases) {
      const r = floorReach(d, compileClip(d));
      // the pelvis-to-neck line within 70 deg of vertical (not a jackknife, ~100-115 deg before), the head well above the hips
      expect(r.trunk, name).toBeLessThanOrEqual(70);
      expect(r.headHip, name).toBeGreaterThan(10);
      expect(r.knee, name).toBeGreaterThan(110);
      expect(r.tip, name).toBeLessThan(name === 'box' ? 14 : 8);
      expect(r.comMin, name).toBeGreaterThan(0);
      expect(r.slide, name).toBeLessThan(1);
    }
    const toes = oneBeat('touch your toes', 'bends forward and touches the toes', { spine: 'bow', left_arm: 'reach_forward', right_arm: 'reach_forward' });
    const t = floorReach(toes, compileClip(toes));
    expect(t.knee).toBeLessThan(30);
    expect(t.tip).toBeLessThan(12);
  });

  it('bow, sit, squat, crouch, kneel are untouched', () => {
    for (const [phrase, poses] of [['bows politely', { spine: 'bow' }], ['sits down', { legs: 'sit' }], ['squats down', { legs: 'squat' }], ['crouches low', { legs: 'crouch' }], ['kneels on the left knee', { legs: 'kneel_left' }]] as const) {
      const d = oneBeat(phrase, phrase, poses);
      expect(JSON.stringify(compileClip(d).keys), phrase).toBe(JSON.stringify(off(() => compileClip(d)).keys));
    }
  });
});
