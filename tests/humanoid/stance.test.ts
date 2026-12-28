// Script fidelity (docs/gen-bench.md "Script fidelity"): a stance step lands in the stance the words ask for and the
// held beats keep it (HUMANOID_STANCE_STEP), a standing pose's hovering foot is planted (HUMANOID_GROUND_STANCE), the
// hand goes where the arm line puts it (HUMANOID_HAND_TARGET, opt-in), and the fidelity metric (judge/fidelity.ts).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileWithEdits } from '../../src/humanoid/critic/edits.js';
import { clipFidelity, poseMeasures, scriptTargets } from '../../src/humanoid/judge/fidelity.js';
import { getPose } from '../../src/humanoid/poses.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { Vector3 } from 'three';
import { FOOT_HEEL, FOOT_TOE, fkFull, type JointPose } from '../../src/humanoid/skeleton.js';
import { groundStance, stanceStepOf } from '../../src/humanoid/stance.js';
import { handGoalOf, placeHandAtGoal } from '../../src/humanoid/hand-target.js';
import type { BeatScript, SequenceDecision } from '../../src/humanoid/types.js';

// do a karate chop (a generated decision): step into a staggered stance, chamber the right hand by the ear, chop with
// the front knee bent and the weight forward, recover
const KARATE = JSON.parse(readFileSync('tests/humanoid/strike-fixture.json', 'utf8')) as SequenceDecision;
const ENV = ['HUMANOID_STANCE_STEP', 'HUMANOID_GROUND_STANCE', 'HUMANOID_HAND_TARGET'];
afterEach(() => { for (const k of ENV) delete process.env[k]; });
const off = () => { process.env.HUMANOID_STANCE_STEP = '0'; process.env.HUMANOID_GROUND_STANCE = '0'; };

/** The ankles' stagger (left ahead = +) at t, and both feet's height. */
function feet(d: SequenceDecision, t: number) {
  const c = compileWithEdits(d);
  const s = sampleClip(c, t);
  return poseMeasures(s.joints, s.root);
}
const holdEnd = (d: SequenceDecision, beat: number) => { const c = compileWithEdits(d); const ks = c.keys.filter((k) => k.beatIndex === beat); return ks[ks.length - 1].tMs; };

describe('stance step', () => {
  it('reads one foot stepping into a stance, not a walk', () => {
    expect(stanceStepOf('step_forward', 1, 'step_left_forward', 'step the left foot half a step forward into a shoulder-width staggered stance', true)).toMatchObject({ foot: 'l', legs: 'step_left_forward', move: 'step_forward', stagger: 0.3 });
    // the words' foot wins over the pick's: stepping back with the right foot leaves the left ahead
    expect(stanceStepOf('step_back', 1, 'step_right_forward', 'step back with the right foot, shifting weight away', true)).toMatchObject({ foot: 'r', legs: 'step_left_forward', move: 'step_back' });
    expect(stanceStepOf('step_forward', 2, 'step_left_forward', 'walk two steps forward', true)).toBeUndefined();
    expect(stanceStepOf('step_forward', 1, 'step_left_forward', 'take four small steps forward while searching', true)).toBeUndefined();
    expect(stanceStepOf('step_forward', 1, 'stand', 'step the left foot forward', true)).toBeUndefined();
    // a stay beat steps only into a named stance from feet side by side
    expect(stanceStepOf('stay', undefined, 'step_left_forward', 'plant the feet shoulder-width apart with the left foot half a step forward', true)).toMatchObject({ foot: 'l', stagger: 0.3 });
    expect(stanceStepOf('stay', undefined, 'step_left_forward', 'plant the feet shoulder-width apart with the left foot half a step forward', false)).toBeUndefined();
    expect(stanceStepOf('stay', undefined, 'step_left_forward', 'shift the weight slowly onto the left foot', true)).toBeUndefined();
    expect(stanceStepOf('stay', undefined, 'step_left_forward', 'step the left foot forward into a fighting stance', true)).toMatchObject({ foot: 'l' });
  });
  it('keeps the karate stance from the step through the chop', () => {
    const t1 = holdEnd(KARATE, 1), t0 = holdEnd(KARATE, 0);
    const on0 = feet(KARATE, t0), on1 = feet(KARATE, t1);
    expect(on0.stagger).toBeGreaterThan(0.2);
    expect(on1.stagger).toBeGreaterThan(0.2);
    off();
    expect(Math.abs(feet(KARATE, holdEnd(KARATE, 1)).stagger)).toBeLessThan(0.12);
  });
});

describe('ground stance', () => {
  it('plants the front foot of a staggered pose: the pelvis lower, the back leg longer', () => {
    const j = { ...getPose('legs', 'step_left_forward')!.joints } as JointPose;
    const g = groundStance(j)!;
    expect(g).toBeDefined();
    const sole = (p: JointPose, s: 'l' | 'r') => { const f = fkFull(p, { x: 0, y: 0, z: 0, yaw: 0 }); return Math.min(...[FOOT_HEEL, FOOT_TOE].map((c) => new Vector3(...c).applyQuaternion(f.rot[`${s}_ankle`]).add(f.pos[`${s}_ankle`]).y)); };
    expect(Math.abs(sole(j, 'l') - sole(j, 'r'))).toBeGreaterThan(0.04);
    expect(Math.abs(sole(g, 'l') - sole(g, 'r'))).toBeLessThan(0.016);
    // the front leg as posed, the back foot further back
    expect(g.l_hip).toEqual(j.l_hip);
    const z = (p: JointPose) => fkFull(p, { x: 0, y: 0, z: 0, yaw: 0 }).pos.r_ankle.z;
    expect(z(g)).toBeLessThan(z(j));
    expect(groundStance({ ...getPose('legs', 'stand')!.joints } as JointPose)).toBeUndefined();
  });
  it('bends the karate chop\'s front knee with both feet down', () => {
    const c = compileWithEdits(KARATE);
    const ks = c.keys.filter((k) => k.beatIndex === 2);
    const t = ks[ks.length - 1].tMs;
    const m = feet(KARATE, t);
    expect(m.knee.l - m.knee.r).toBeGreaterThan(15);
    expect(Math.max(m.ankleY.l, m.ankleY.r)).toBeLessThan(0.11);
    expect(m.wL).toBeGreaterThan(0.55);
    off();
    expect(feet(KARATE, holdEnd(KARATE, 2)).ankleY.l).toBeGreaterThan(0.11);
  });
});

describe('hand target', () => {
  it('reads where the arm line puts the hand', () => {
    expect(handGoalOf('angle the upper arm down and forward, bend the elbow 90 degrees, and place the hand at lower chest height')).toBeDefined();
    expect(handGoalOf('bend the arm close to the ribs')).toBeUndefined();
    expect(handGoalOf('wave the hand beside the head')).toBeUndefined();
    expect(handGoalOf('thrust the left arm forward at shoulder height')?.forward).toBe(true);
  });
  it('moves a hanging hand to the chest', () => {
    const body = {} as JointPose;
    const g = handGoalOf('raise the right hand to chest height')!;
    const out = placeHandAtGoal(body, 'right_arm', g)!;
    expect(out).toBeDefined();
    const y = fkFull({ ...body, ...out } as JointPose, { x: 0, y: 0, z: 0, yaw: 0 }).pos.r_wrist.y;
    expect(y).toBeGreaterThan(1.22);
  });
});

describe('fidelity metric', () => {
  it('parses the karate script into measurable targets and keeps the stance through held legs', () => {
    const t = scriptTargets(KARATE.plan!.script!.beats as BeatScript[]);
    const kinds = (i: number) => t[i].targets.map((x) => `${x.part}/${x.kind}`);
    expect(kinds(0)).toEqual(expect.arrayContaining(['legs/stagger', 'legs/width', 'left_arm/height', 'right_arm/elbow']));
    expect(kinds(1)).toEqual(expect.arrayContaining(['legs/stagger', 'spine/twist', 'right_arm/elbowHeight', 'weight/weight']));
    expect(kinds(2)).toEqual(expect.arrayContaining(['legs/knee', 'legs/stagger', 'weight/weight', 'right_arm/forward', 'right_arm/straight']));
  });
  it('meets more of the karate script with the stance fixes than without', () => {
    const share = () => { const f = clipFidelity(KARATE, compileWithEdits(KARATE)); const all = f.flatMap((b) => b.ok.final); return all.filter(Boolean).length / all.length; };
    const on = share();
    off();
    expect(on).toBeGreaterThan(share() + 0.05);
  });
});
