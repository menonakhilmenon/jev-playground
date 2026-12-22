// Pointing (docs/point.md): side / back point poses, aimed arms keep their elevation through a lean, and the gaze of
// an aimed arm looks along it (past the hand).
import { describe, expect, it } from 'vitest';
import { composePose, compileClip } from '../../src/humanoid/compile.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { AIMED_ARM_POSES, coherentAim, coherentAimDecision, levelAimedArms } from '../../src/humanoid/aim.js';
import { fkFull, type JointPose } from '../../src/humanoid/skeleton.js';
import { gazeAngles, type LivelyBeatInfo } from '../../src/humanoid/lively/spec.js';
import type { BeatDecision, BodyPart, LivelyProfile, SequenceDecision } from '../../src/humanoid/types.js';
import { rulesBeatDecision } from '../../src/humanoid/direct/rules.js';
import { buildOptionSets } from '../../src/humanoid/direct/options.js';
import { namedPick } from '../../src/humanoid/direct/selfcorrect.js';
import { POSE_LIBRARY } from '../../src/humanoid/poses.js';

const DEG = 180 / Math.PI;
/** Shoulder -> wrist direction of one arm in the root frame: az (0 forward, + = character's left), el (deg). */
function armDir(j: JointPose, s: 'l' | 'r') {
  const { pos } = fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 });
  const d = pos[`${s}_wrist`].clone().sub(pos[`${s}_shoulder`]);
  return { az: Math.atan2(d.x, d.z) * DEG, el: Math.atan2(d.y, Math.hypot(d.x, d.z)) * DEG };
}
const pose = (p: Partial<Record<BodyPart, string>>) => composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...p }).joints;

describe('point poses', () => {
  it('point_side lands at the side (not behind it) with the torso turned toward the target; arm_out_side overshoots', () => {
    const side = armDir(levelAimedArms(pose({ right_arm: 'point_side', spine: 'twist_right' }), { right_arm: 'point_side' }), 'r');
    expect(side.az).toBeLessThan(-80);
    expect(side.az).toBeGreaterThan(-105);
    expect(Math.abs(side.el)).toBeLessThan(15);
    // the old pick: arm_out_side + twist reaches back past the shoulder line
    expect(armDir(pose({ right_arm: 'arm_out_side', spine: 'twist_right' }), 'r').az).toBeLessThan(-115);
    // mirrored for the left arm, character's left = +az
    expect(armDir(pose({ left_arm: 'point_side', spine: 'twist_left' }), 'l').az).toBeGreaterThan(80);
  });

  it('point_back points behind the character on its own side', () => {
    const lv = (p: Partial<Record<BodyPart, string>>) => levelAimedArms(pose(p), p);
    const back = armDir(lv({ right_arm: 'point_back', spine: 'twist_right' }), 'r');
    expect(back.az).toBeLessThan(-140);
    expect(armDir(lv({ left_arm: 'point_back' }), 'l').az).toBeGreaterThan(140);
  });

  it('side and back points are anchored to the body: the same direction with or without a torso twist', () => {
    for (const arm of ['point_side', 'point_back']) {
      const lv = (spine: string) => armDir(levelAimedArms(pose({ right_arm: arm, spine }), { right_arm: arm }), 'r').az;
      expect(Math.abs(lv('twist_right') - lv('upright')), arm).toBeLessThan(1);
      expect(Math.abs(lv('lean_forward') - lv('upright')), arm).toBeLessThan(1);
    }
    expect(armDir(levelAimedArms(pose({ right_arm: 'point_side' }), { right_arm: 'point_side' }), 'r').az).toBeLessThan(-75);
  });

});

describe('levelAimedArms', () => {
  it('an aimed arm keeps its upright elevation through a lean or bow, and keeps the torso yaw', () => {
    const up = armDir(pose({ right_arm: 'point_forward' }), 'r');
    for (const spine of ['lean_forward', 'bow', 'lean_back', 'side_bend_right']) {
      const raw = armDir(pose({ right_arm: 'point_forward', spine }), 'r');
      const lv = armDir(levelAimedArms(pose({ right_arm: 'point_forward', spine }), { right_arm: 'point_forward', spine }), 'r');
      expect(Math.abs(lv.el - up.el), spine).toBeLessThan(1.5);
      if (spine === 'bow') expect(raw.el).toBeLessThan(up.el - 30);
    }
    const tw = pose({ right_arm: 'point_forward', spine: 'twist_right' });
    expect(armDir(levelAimedArms(tw, { right_arm: 'point_forward' }), 'r').az).toBeCloseTo(armDir(tw, 'r').az, 0);
  });

  it('leaves non-aimed arms (and poses without an aimed arm) untouched', () => {
    const j = pose({ right_arm: 'wave', left_arm: 'arm_out_side', spine: 'lean_forward' });
    expect(levelAimedArms(j, { right_arm: 'wave', left_arm: 'arm_out_side' })).toBe(j);
    const k = pose({ right_arm: 'point_forward', left_arm: 'reach_forward', spine: 'lean_forward' });
    const out = levelAimedArms(k, { right_arm: 'point_forward', left_arm: 'reach_forward' });
    expect(out.l_shoulder).toEqual(k.l_shoulder);
    expect(out.r_elbow).toEqual(k.r_elbow);
    expect(AIMED_ARM_POSES.has('arm_out_side')).toBe(false);
  });

  it('compiles a leaning point with the arm level at the hold', () => {
    const beat = { beatIndex: 0, poses: { head: 'neutral', spine: 'lean_forward', left_arm: 'rest', right_arm: 'point_forward', legs: 'stand' }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'medium', confidence: 1, probabilities: {} } as unknown as BeatDecision;
    const d = { prompt: 'point', plan: { prompt: 'point', beats: [{ index: 0, phrase: 'x' }], source: 'rules' }, beats: [beat], source: 'rules', confidence: 1 } as unknown as SequenceDecision;
    const c = compileClip(d);
    let best = -90;
    for (let t = 0; t <= c.durationMs; t += 50) best = Math.max(best, armDir(sampleClip(c, t).joints, 'r').el);
    expect(best).toBeGreaterThan(-3);
  });
});

describe('gaze along an aimed arm', () => {
  const info = (target: JointPose, gaze: LivelyBeatInfo['gaze']): LivelyBeatInfo => ({
    beatIndex: 0, t0: 0, moveEnd: 500, endT: 1500, gaze, legs: 'stand', head: 'neutral', root: 'stay', gait: false, airborne: false,
    target, dominant: 'r', cyclicHead: false,
  });
  const P = { intensity: 'clear' } as LivelyProfile;
  const rnd = () => 0.5;
  it('action_direction looks along a pointing arm (level), not down at the hand', () => {
    const a = gazeAngles(info(pose({ right_arm: 'point_forward' }), 'action_direction'), P, rnd);
    expect(a.aimed).toBe(true);
    expect(Math.abs(a.pitch)).toBeLessThan(6);
    // a bent arm (hand near the body) still draws the look to the hand
    const b = gazeAngles(info(pose({ right_arm: 'beckon' }), 'action_direction'), P, rnd);
    expect(b.aimed).toBeUndefined();
    // active_hand keeps looking at the hand itself
    const h = gazeAngles(info(pose({ right_arm: 'point_forward' }), 'active_hand'), P, rnd);
    expect(h.aimed).toBeUndefined();
    expect(h.pitch).toBeGreaterThan(10);
  });
  it('a side point turns the look toward that side', () => {
    const a = gazeAngles(info(pose({ right_arm: 'point_side', spine: 'twist_right' }), 'action_direction'), P, rnd);
    expect(a.yaw).toBeLessThan(-35);
  });
});

describe('coherentAim', () => {
  const b = (poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}) => ({
    beatIndex: 0, poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
    root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'medium', confidence: 1, probabilities: {}, ...extra,
  }) as unknown as BeatDecision;
  it('a back point turned the other way moves to the free arm on the turn side, with the hand', () => {
    const x = b({ head: 'look_left', spine: 'twist_left', right_arm: 'point_back' }, { hand: 'right', active: { right_arm: true, left_arm: false } });
    const y = coherentAim(x);
    expect(y.poses.left_arm).toBe('point_back');
    expect(y.poses.right_arm).toBe('rest');
    expect(y.hand).toBe('left');
    expect(y.active).toEqual({ right_arm: false, left_arm: true });
  });
  it('leaves coherent, unturned, two-armed and forward points alone', () => {
    for (const x of [
      b({ head: 'look_right', spine: 'twist_right', right_arm: 'point_back' }),
      b({ right_arm: 'point_side' }),
      b({ head: 'look_left', right_arm: 'point_side', left_arm: 'hand_on_hip' }),
      b({ head: 'look_left', spine: 'twist_left', right_arm: 'point_forward' }),
    ]) expect(coherentAim(x)).toBe(x);
  });
  it('a single arm_out_side with a twisted torso becomes a side point on the turn side; a T-pose or untwisted arm does not', () => {
    expect(coherentAim(b({ spine: 'twist_left', left_arm: 'arm_out_side' })).poses.left_arm).toBe('point_side');
    expect(coherentAim(b({ spine: 'twist_right', right_arm: 'arm_out_side' })).poses.right_arm).toBe('point_side');
    for (const x of [
      b({ spine: 'twist_left', left_arm: 'arm_out_side', right_arm: 'arm_out_side' }),
      b({ spine: 'upright', left_arm: 'arm_out_side' }),
    ]) expect(coherentAim(x)).toBe(x);
    // an arm out on the far side from the turn moves to the turn side
    const y = coherentAim(b({ head: 'look_left', spine: 'twist_left', right_arm: 'arm_out_side' }, { hand: 'right' }));
    expect([y.poses.left_arm, y.poses.right_arm, y.hand]).toEqual(['point_side', 'rest', 'left']);
  });
  it('returns the same decision when nothing changes', () => {
    const d = { prompt: 'p', plan: {}, beats: [b({ right_arm: 'wave' })] } as unknown as SequenceDecision;
    expect(coherentAimDecision(d)).toBe(d);
  });
});

describe('gaze for a steep aim', () => {
  it('pointing at the sky tips the look up without swinging the head round', () => {
    const t = pose({ right_arm: 'raise_overhead' });
    const a = gazeAngles({ beatIndex: 0, t0: 0, moveEnd: 500, endT: 1500, gaze: 'action_direction', legs: 'stand', head: 'look_up', root: 'stay', gait: false, airborne: false, target: t, dominant: 'r', cyclicHead: false }, { intensity: 'clear' } as LivelyProfile, () => 0.5);
    expect(a.aimed).toBe(true);
    expect(a.pitch).toBeLessThan(-20);
    expect(Math.abs(a.yaw)).toBeLessThan(20);
  });
});

describe('a point the words aim is kept (rules.ts point directions, selfcorrect.ts namedPick)', () => {
  const sets = buildOptionSets(POSE_LIBRARY);
  const rules = (t: string) => rulesBeatDecision(t, 0, sets).poses;
  it('rules name the direction: behind -> point_back, to the left / right -> point_side on that arm, else forward', () => {
    expect(rules('point at the door behind you').right_arm).toBe('point_back');
    expect(rules('points back over the left shoulder').left_arm).toBe('point_back');
    expect(rules('point to the right').right_arm).toBe('point_side');
    expect(rules('point to your left').left_arm).toBe('point_side');
    expect(rules('points to the character\'s left').left_arm).toBe('point_side');
    expect(rules('points to the character’s right').right_arm).toBe('point_side');
    expect(rules('points off to the left').left_arm).toBe('point_side');
    expect(rules('point at something').right_arm).toBe('point_forward');
    expect(rules('steps back').right_arm).toBe('rest');
  });
  const d = (phrase: string, part: 'left_arm' | 'right_arm', pick: string) => ({
    prompt: phrase, plan: { prompt: phrase, beats: [{ index: 0, phrase }], source: 'rules' },
    beats: [{ beatIndex: 0, poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', [part]: pick }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'medium', confidence: 1 }],
    source: 'rules', confidence: 1,
  } as unknown as SequenceDecision);
  it('self-correct keeps a named point (script or keep only); a pick the words do not name stays free', () => {
    expect(namedPick(d('points behind toward the door', 'right_arm', 'point_back'), 0, 'right_arm', POSE_LIBRARY)).toBe(true);
    expect(namedPick(d('points to the right', 'right_arm', 'point_side'), 0, 'right_arm', POSE_LIBRARY)).toBe(true);
    // a forward point for "to the right" (the 40 deg diagonal) may still be re-picked
    expect(namedPick(d('points to the right', 'right_arm', 'point_forward'), 0, 'right_arm', POSE_LIBRARY)).toBe(false);
    expect(namedPick(d('points behind toward the door', 'right_arm', 'point_side'), 0, 'right_arm', POSE_LIBRARY)).toBe(false);
  });
});

describe('a named wave / beckon is kept (no same-kind swap to scratch_head)', () => {
  const x = (phrase: string, part: 'left_arm' | 'right_arm', pick: string) => ({
    prompt: phrase, plan: { prompt: phrase, beats: [{ index: 0, phrase }], source: 'rules' },
    beats: [{ beatIndex: 0, poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', [part]: pick }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'medium', confidence: 1 }],
    source: 'rules', confidence: 1,
  } as unknown as SequenceDecision);
  it('"waves hello" keeps its wave on either arm; an unnamed wave stays free', () => {
    expect(namedPick(x('waves hello', 'right_arm', 'wave'), 0, 'right_arm', POSE_LIBRARY)).toBe(true);
    expect(namedPick(x('waves hello', 'left_arm', 'wave'), 0, 'left_arm', POSE_LIBRARY)).toBe(true);
    expect(namedPick(x('beckons someone over', 'right_arm', 'beckon'), 0, 'right_arm', POSE_LIBRARY)).toBe(true);
    expect(namedPick(x('scratches the head', 'right_arm', 'wave'), 0, 'right_arm', POSE_LIBRARY)).toBe(false);
  });
});

describe('a named point on the other arm is kept too (aim.ts coherentAim moves it to the turn side)', () => {
  it('"point to your left" with point_side on the right arm: protected', () => {
    const x = {
      prompt: 'p', plan: { prompt: 'p', beats: [{ index: 0, phrase: 'points to the left' }], source: 'rules' },
      beats: [{ beatIndex: 0, poses: { head: 'look_left', spine: 'twist_left', left_arm: 'rest', right_arm: 'point_side', legs: 'stand' }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'medium', confidence: 1 }],
      source: 'rules', confidence: 1,
    } as unknown as SequenceDecision;
    expect(namedPick(x, 0, 'right_arm', POSE_LIBRARY)).toBe(true);
  });
});
