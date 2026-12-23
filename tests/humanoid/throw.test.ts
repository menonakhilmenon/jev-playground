// Throws (docs/throw.md): a beat whose words name a throw is staged as a real throw (cocked arm with the hand behind
// the head, a fast whip to the release, a follow-through across and down, the weight onto the front foot), not the
// router's swing_back / swing_forward picks moved into and held.
import { describe, expect, it } from 'vitest';
import { compileClip, type CompiledPoseKey } from '../../src/humanoid/compile.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { contactPoints, fkFull } from '../../src/humanoid/skeleton.js';
import { namesThrow, THROW_STAGING, throwBeatsOf, throwKindOf } from '../../src/humanoid/throw.js';
import { throwPart } from '../../src/humanoid/direct/selfcorrect.js';
import type { HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';
import { clipThrows } from '../../scripts/throw-metrics.js';

/** The audit's "throw a ball" (s1701): a wind-up beat, then the throw with a left step. */
function throwABall(prompt = 'throw a ball', throwWords = 'throws the imaginary ball forward'): SequenceDecision {
  const d = makeDecision(prompt, [
    { phrase: 'winds up an imaginary ball', spine: 'twist_right', left_arm: 'reach_forward', right_arm: 'swing_back', hold: 'short' },
    { phrase: throwWords, spine: 'lean_forward', left_arm: 'swing_back', right_arm: 'swing_forward', legs: 'step_left_forward', tempo: 'snappy', hold: 'short' },
  ]);
  d.beats[1] = { ...d.beats[1], root: 'step_forward', returnToRest: true, hand: 'right' };
  return d;
}

function oneBeat(prompt: string, phrase: string): SequenceDecision {
  const d = makeDecision(prompt, [{ phrase, right_arm: 'point_forward', hold: 'short' }]);
  d.beats[0] = { ...d.beats[0], returnToRest: true };
  return d;
}

const off = <T>(f: () => T): T => {
  THROW_STAGING.physical = false;
  try { return f(); } finally { THROW_STAGING.physical = true; }
};

/** Lowest heel / toe height of each foot at time t. */
function feetLow(clip: HumanoidClip, t: number) {
  const s = sampleClip(clip, t);
  const cp = contactPoints(fkFull(s.joints, s.root));
  const low = (side: 'l' | 'r') => Math.min(...cp.filter((p) => p.name === `${side}_heel` || p.name === `${side}_toe`).map((p) => p.y));
  return { l: low('l'), r: low('r') };
}

describe('throws', () => {
  it('the old staging: a slow arm at or under shoulder height, no hand behind the head (the audit)', () => {
    const th = off(() => clipThrows(compileClip(throwABall())));
    const v = th[0]?.vPk ?? 0;
    expect(v).toBeLessThan(5);
    if (th[0]) expect(th[0].upPre).toBeLessThan(0.1);
  });

  it('an overhand throw: cocked behind the head, a fast whip, follow-through across and down, weight forward', () => {
    const clip = compileClip(throwABall());
    const [t] = clipThrows(clip);
    expect(t.hand).toBe('r');
    // the release: 7-13 m/s at the wrist (CMU 124_01 pitch 11.7, toss 8.5), whip 150-350 ms (CMU 267)
    expect(t.vPk).toBeGreaterThan(7);
    expect(t.vPk).toBeLessThan(13);
    expect(t.whipMs).toBeGreaterThan(150);
    expect(t.whipMs).toBeLessThan(350);
    // cocked: the wrist 0.3 m+ behind the shoulder, above it before the whip, the elbow at shoulder height
    expect(t.back).toBeGreaterThan(0.3);
    expect(t.upPre).toBeGreaterThan(0.2);
    expect(Math.abs(t.elbPre)).toBeLessThan(0.25);
    // follow-through: down 0.35 m+ under the shoulder and across the body's midline
    expect(t.fol).toBeGreaterThan(0.35);
    expect(t.cross).toBeGreaterThan(0.05);
    // weight shift: the pelvis travels forward, the left (opposite) foot is ahead at the release
    expect(t.shift).toBeGreaterThan(0.2);
    expect(t.foot).toBe('l');
    // the release is the beat's key moment (self-correct judges it), and the clip ends standing on both feet
    const apex = (clip.keys as CompiledPoseKey[]).find((k) => k.role === 'apex' && k.beatIndex === 1);
    expect(apex).toBeDefined();
    expect(Math.abs(apex!.tMs - t.tMs)).toBeLessThan(120);
    const end = feetLow(clip, clip.durationMs);
    expect(Math.max(end.l, end.r)).toBeLessThan(0.01);
  });

  it('as hard as you can throws faster and strides longer than a gentle throw', () => {
    const hard = clipThrows(compileClip(throwABall('throw a baseball as hard as you can')))[0];
    const soft = clipThrows(compileClip(throwABall('gently throw a ball')))[0];
    expect(hard.vPk).toBeGreaterThan(soft.vPk + 1.5);
    expect(hard.shift).toBeGreaterThan(soft.shift);
  });

  it('an underhand toss: the arm swings back low and through, the hand never goes above the head', () => {
    const [t] = clipThrows(compileClip(oneBeat('toss a ball underhand', 'tosses the ball underhand to a friend')));
    expect(t.vPk).toBeGreaterThan(3);
    expect(t.vPk).toBeLessThan(8);
    expect(t.upPre).toBeLessThan(-0.15);
    expect(t.back).toBeGreaterThan(0.2);
  });

  it('a dart: elbow up, the forearm flicks forward, the feet stay planted', () => {
    const d = oneBeat('throw a dart', 'throws a dart at the board');
    const clip = compileClip(d);
    const [t] = clipThrows(clip);
    expect(t.vPk).toBeGreaterThan(3);
    expect(t.vPk).toBeLessThan(8);
    expect(t.upPre).toBeGreaterThan(0);
    expect(Math.abs(t.shift)).toBeLessThan(0.08);
    const s0 = sampleClip(clip, 0), s1 = sampleClip(clip, clip.durationMs);
    expect(Math.hypot(s1.root.x - s0.root.x, s1.root.z - s0.root.z)).toBeLessThan(0.05);
  });

  it('a chest pass: both hands push out from the chest at once', () => {
    const th = clipThrows(compileClip(oneBeat('pass a basketball to a friend', 'passes the basketball to a friend')));
    const hands = new Set(th.filter((x) => x.vPk > 3).map((x) => x.hand));
    expect(hands.has('l') && hands.has('r')).toBe(true);
  });

  it('words: throws, tosses, passes and darts are throws; hands thrown up, punches, waves and points are not', () => {
    for (const s of ['throw a ball', 'throws the imaginary ball forward', 'toss a ball underhand', 'throw a dart', 'pass a basketball to a friend', 'hurl a rock', 'lob a tennis ball', 'pitch a fastball', 'aims and releases the dart', 'plays darts']) expect(namesThrow(s), s).toBe(true);
    for (const s of ['throw your hands up in the air', 'throws a punch', 'punch the air', 'point at the door', 'wave hello', 'reach for the top shelf', 'throws his head back laughing', 'pitch a tent', 'passes by slowly', 'pass the salt', 'throw a fit', 'throw up', 'tosses and turns', 'looks down, then darts the head back toward the viewer', 'darts across the room', 'eyes dart left and right', 'throws one sharp punch straight forward with the right arm', 'throws one straight punch into empty air']) expect(namesThrow(s), s).toBe(false);
    expect(throwKindOf('toss a ball underhand')).toBe('underhand');
    expect(throwKindOf('throw a dart')).toBe('dart');
    expect(throwKindOf('pass a basketball to a friend')).toBe('chest_pass');
    expect(throwKindOf('throw a baseball as hard as you can')).toBe('overhand');
    expect(throwKindOf('throw a ball')).toBeUndefined();
  });

  it('beats: the wind-up before the release ends cocked; a celebration after it is not a throw', () => {
    const d = throwABall();
    const tb = throwBeatsOf(d);
    expect(tb.get(0)?.role).toBe('windup');
    expect(tb.get(1)?.role).toBe('release');
    const c = makeDecision('throw then celebrate', [{ phrase: 'throws the ball' }, { phrase: 'celebrates with both fists up', left_arm: 'fist_pump', right_arm: 'fist_pump' }]);
    const tc = throwBeatsOf(c);
    expect(tc.get(0)?.role).toBe('release');
    expect(tc.has(1)).toBe(false);
    expect(throwBeatsOf(makeDecision('wave hello', [{ phrase: 'waves hello', right_arm: 'wave' }])).size).toBe(0);
    // self-correct keeps the parts the throw drives
    expect(throwPart(d, 1, 'right_arm')).toBe(true);
    expect(throwPart(d, 0, 'right_arm')).toBe(true);
    expect(throwPart(d, 0, 'legs')).toBe(false);
    expect(off(() => throwPart(d, 1, 'right_arm'))).toBe(false);
  });
});
