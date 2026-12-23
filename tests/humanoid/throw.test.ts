// Throws (docs/throw.md): a beat whose words name a throw is staged as a real throw (cocked arm with the hand behind
// the head, a fast whip to the release, a follow-through across and down, the weight onto the front foot), not the
// router's swing_back / swing_forward picks moved into and held.
import { describe, expect, it } from 'vitest';
import { compileClip, type CompiledPoseKey } from '../../src/humanoid/compile.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { contactPoints, fkFull } from '../../src/humanoid/skeleton.js';
import { namesThrow, planThrow, THROW_STAGING, throwBeatsOf, throwKindOf } from '../../src/humanoid/throw.js';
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

  it('the wind-up flows into the throw: a set at the chest, then the cock is passed through, not held', () => {
    // the old wind-up beat arrived cocked and held it ~0.5 s (the audit's fresh runs: a frozen T before the release)
    const [t] = clipThrows(compileClip(throwABall()));
    expect(t.holdMs).toBeLessThan(150);
  });

  it('the cock: an L-shaped throwing arm (elbow ~90 deg, hand above the head) and the glove arm aimed, elbow bent', () => {
    const rest = sampleClip(compileClip(oneBeat('stand', 'stands still')), 0).joints;
    const plan = planThrow(rest, { x: 0, z: 0, yaw: 0 }, { role: 'release', kind: 'overhand', hand: 'r', power: 0.75 }, rest);
    const cock = plan.frames.find((f) => f.t === 520)!;
    const fk = fkFull(cock.joints, { x: 0, y: 0, z: 0, yaw: 0 });
    const deg = (a: { angleTo(b: unknown): number }, b: unknown) => (a.angleTo(b) * 180) / Math.PI;
    const seg = (a: string, b: string) => fk.pos[b as 'hips'].clone().sub(fk.pos[a as 'hips']);
    // throwing (right) arm: bent ~90 deg (the old cock: 57, a near-straight arm out to the side), the hand over the head
    expect(deg(seg('r_shoulder', 'r_elbow'), seg('r_elbow', 'r_wrist'))).toBeGreaterThan(75);
    expect(deg(seg('r_shoulder', 'r_elbow'), seg('r_elbow', 'r_wrist'))).toBeLessThan(105);
    expect(fk.pos.r_wrist.y).toBeGreaterThan(fk.pos.head.y);
    // glove (left) arm: toward the target (+z) within 35 deg, the elbow bent 20-60 deg (the old: 8, a straight arm)
    const g = seg('l_shoulder', 'l_wrist').setY(0);
    expect(deg(g, g.clone().set(0, 0, 1))).toBeLessThan(35);
    const gb = deg(seg('l_shoulder', 'l_elbow'), seg('l_elbow', 'l_wrist'));
    expect(gb).toBeGreaterThan(20);
    expect(gb).toBeLessThan(60);
  });

  it('a wind-up beat the router knelt for stands (the words name no kneel): the throw ends standing', () => {
    const d = throwABall();
    d.beats[0] = { ...d.beats[0], poses: { ...d.beats[0].poses, legs: 'kneel_right' } };
    const clip = compileClip(d);
    const s = sampleClip(clip, (clip.keys as CompiledPoseKey[]).filter((k) => k.beatIndex === 0).pop()!.tMs);
    expect(fkFull(s.joints, s.root).pos.hips.y).toBeGreaterThan(0.85);
    const [t] = clipThrows(clip);
    expect(t.offMs).toBeLessThan(100);
  });

  it('the beat after a throw settles standing (not the router\'s lunge held to the end of the clip)', () => {
    const d = makeDecision('throw a baseball as hard as you can', [
      { phrase: 'winds up for a hard throw', right_arm: 'swing_back', hold: 'short' },
      { phrase: 'hurls the baseball forward as hard as possible', right_arm: 'swing_forward', legs: 'lunge_left', tempo: 'snappy', hold: 'short' },
      { phrase: 'settles after the throw', right_arm: 'cross_chest', legs: 'lunge_left', hold: 'long' },
    ]);
    d.beats[1] = { ...d.beats[1], root: 'step_forward', hand: 'right' };
    const [t] = clipThrows(compileClip(d));
    expect(t.recMs).toBeGreaterThan(0);
    expect(t.recMs).toBeLessThan(800);
    expect(t.offMs).toBeLessThan(100);
    expect(throwBeatsOf(d).get(2)?.role).toBe('settle');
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
    for (const s of ['throw a ball', 'throws the imaginary ball forward', 'toss a ball underhand', 'throw a dart', 'pass a basketball to a friend', 'hurl a rock', 'lob a tennis ball', 'pitch a fastball', 'aims and releases the dart', 'plays darts', 'mimes a throw with the right arm', 'makes a quick overhand throw']) expect(namesThrow(s), s).toBe(true);
    for (const s of ['throw your hands up in the air', 'throws a punch', 'punch the air', 'point at the door', 'wave hello', 'reach for the top shelf', 'throws his head back laughing', 'pitch a tent', 'passes by slowly', 'pass the salt', 'throw a fit', 'throw up', 'tosses and turns', 'looks down, then darts the head back toward the viewer', 'darts across the room', 'eyes dart left and right', 'throws one sharp punch straight forward with the right arm', 'throws one straight punch into empty air', 'throws the bent right arm overhead in a lasso flourish']) expect(namesThrow(s), s).toBe(false);
    expect(throwKindOf('toss a ball underhand')).toBe('underhand');
    expect(throwKindOf('throw a dart')).toBe('dart');
    expect(throwKindOf('pass a basketball to a friend')).toBe('chest_pass');
    expect(throwKindOf('throw a baseball as hard as you can')).toBe('overhand');
    expect(throwKindOf('throw a ball')).toBeUndefined();
  });

  it('beats: the wind-up before the release gathers the set; a celebration after it is not a throw (it settles)', () => {
    const d = throwABall();
    const tb = throwBeatsOf(d);
    expect(tb.get(0)?.role).toBe('windup');
    expect(tb.get(1)?.role).toBe('release');
    // "... and winds up to throw" is a wind-up, not a second throw (a fresh run threw twice)
    const w2 = throwABall();
    w2.plan.beats[0] = { ...w2.plan.beats[0], phrase: 'looks toward the target and winds up to throw' };
    if (w2.plan.script) w2.plan.script.beats[0] = { ...w2.plan.script.beats[0], action: 'looks toward the target and winds up to throw' };
    expect(throwBeatsOf(w2).get(0)?.role).toBe('windup');
    const w3 = throwABall();
    w3.plan.beats[0] = { ...w3.plan.beats[0], phrase: 'coils into a powerful throwing windup' };
    if (w3.plan.script) w3.plan.script.beats[0] = { ...w3.plan.script.beats[0], action: 'coils into a powerful throwing windup' };
    expect(throwBeatsOf(w3).get(0)?.role).toBe('windup');
    const dd = makeDecision('throw a dart', [{ phrase: 'sights an imaginary dartboard', right_arm: 'cross_chest' }, { phrase: 'throws an imaginary dart with the right hand', right_arm: 'point_forward' }]);
    expect(throwBeatsOf(dd).get(0)?.role).toBe('windup');
    expect(throwBeatsOf(dd).get(1)?.role).toBe('release');
    const c = makeDecision('throw then celebrate', [{ phrase: 'throws the ball' }, { phrase: 'celebrates with both fists up', left_arm: 'fist_pump', right_arm: 'fist_pump' }]);
    const tc = throwBeatsOf(c);
    expect(tc.get(0)?.role).toBe('release');
    expect(tc.get(1)?.role).toBe('settle');
    expect(throwPart(c, 1, 'right_arm')).toBe(false);
    expect(throwPart(c, 1, 'legs')).toBe(true);
    expect(throwBeatsOf(makeDecision('wave hello', [{ phrase: 'waves hello', right_arm: 'wave' }])).size).toBe(0);
    // self-correct keeps the parts the throw drives
    expect(throwPart(d, 1, 'right_arm')).toBe(true);
    expect(throwPart(d, 0, 'right_arm')).toBe(true);
    expect(throwPart(d, 0, 'legs')).toBe(false);
    expect(off(() => throwPart(d, 1, 'right_arm'))).toBe(false);
  });
});
