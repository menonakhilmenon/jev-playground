// Anatomical feasibility (docs/anatomy.md): joint ranges, projection, paths, the compile / sample passes, the Tier 1
// check, the leg IK, the Gangnam card's reviewed joints.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { compileClip, composePose, poseMeta } from '../../src/humanoid/index.js';
import { addCycles } from '../../src/humanoid/compile.js';
import { getPose, PART_JOINTS } from '../../src/humanoid/poses.js';
import { sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { fk, fkFull, type JointPose } from '../../src/humanoid/skeleton.js';
import { CardStore } from '../../src/humanoid/anchor/store.js';
import { circleRaiseVia, overheadCircleArm } from '../../src/humanoid/cycles.js';
import { handPlacementOf } from '../../src/humanoid/anatomy/reach.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { anatomicalBlend, balanceOf, canonicalHinges, jointViolations, pathFeasible, projectFeasible, viaKeys } from '../../src/humanoid/anatomy/feasible.js';
import { composeJoint, decomposeJoint, dirFrom } from '../../src/humanoid/anatomy/swing.js';
import { maxElev, twistRange } from '../../src/humanoid/anatomy/limits.js';
import { finalizeKeys } from '../../src/humanoid/anatomy/apply.js';
import { bounceLegs, legState } from '../../src/humanoid/anatomy/legs.js';
import { BODY_PARTS, type Euler, type SequenceDecision } from '../../src/humanoid/types.js';

const BASE = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' }).joints;
const ROOT = { x: 0, y: 0, z: 0, yaw: 0 };
const angle = (a: Euler, b: Euler) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('joint ranges (swing-twist)', () => {
  it('literature ranges: shoulder flexion ~180 / extension ~60, hip flexion ~130 / extension ~30, abduction 45', () => {
    expect(maxElev('shoulder', 0)).toBeGreaterThanOrEqual(175); // forward plane (flexion)
    expect(maxElev('shoulder', 180)).toBeLessThanOrEqual(65); // backward plane (extension)
    expect(maxElev('hip', 0)).toBeGreaterThanOrEqual(120);
    expect(maxElev('hip', 180)).toBeLessThanOrEqual(45);
    expect(maxElev('hip', 90)).toBeLessThanOrEqual(60);
    // the twist range narrows overhead (the upper arm cannot rotate internally with the arm up)
    const [, hiLow] = twistRange('shoulder', 30), [, hiUp] = twistRange('shoulder', 170);
    expect(hiUp).toBeLessThan(hiLow - 40);
  });
  it('compose / decompose round-trip', () => {
    for (const [e, p, tw] of [[45, 30, 10], [120, -60, -40], [10, 90, 70]]) {
      const eu = composeJoint('l_shoulder', dirFrom(e, p), tw);
      const st = decomposeJoint('l_shoulder', eu)!;
      expect(st.elev).toBeCloseTo(e, 0);
      expect(st.twist).toBeCloseTo(tw, 0);
    }
  });
  it('the neutral body and every library pose (with its oscillation) are feasible', () => {
    expect(jointViolations(BASE)).toEqual([]);
    for (const m of poseMeta()) {
      const p = getPose(m.part, m.name)!;
      const period = Math.max(1, ...(p.cycle ?? []).map((c) => c.periodMs));
      for (let i = 0; i < (p.cycle?.length ? 12 : 1); i++) {
        const j = addCycles({ ...BASE, ...p.joints } as JointPose, p.cycle ?? [], (i / 12) * period);
        const v = jointViolations(j, 1).filter((x) => (PART_JOINTS[m.part] as readonly string[]).includes(x.joint));
        expect(v, `${m.name} ${i}`).toEqual([]);
      }
    }
  });
  it('flags the impossible: elbow hyperextension, a knee bent sideways, an arm raised behind past extension, a full twist overhead', () => {
    const kinds = (p: Partial<JointPose>) => jointViolations({ ...BASE, ...p }).map((v) => `${v.joint}:${v.kind}`);
    expect(kinds({ l_elbow: [20, 0, 0] })).toContain('l_elbow:hinge');
    expect(kinds({ l_knee: [40, 0, 30] })).toContain('l_knee:off_axis');
    expect(kinds({ l_shoulder: composeJoint('l_shoulder', dirFrom(120, 180), 0) })).toContain('l_shoulder:swing');
    expect(kinds({ r_shoulder: composeJoint('r_shoulder', dirFrom(170, 0), 150) })).toContain('r_shoulder:twist');
    expect(kinds({ spine: [0, 40, 0], chest: [0, 30, 0] }).some((k) => /trunk/.test(k))).toBe(true);
  });
});

describe('projection', () => {
  it('leaves feasible poses untouched (same object) and projects infeasible ones to the boundary', () => {
    expect(projectFeasible(BASE)).toBe(BASE);
    const bad = { ...BASE, l_elbow: [12, 0, 0] as Euler, r_shoulder: composeJoint('r_shoulder', dirFrom(170, 0), 150) };
    const p = projectFeasible(bad);
    expect(jointViolations(p)).toEqual([]);
    expect(p.l_elbow[0]).toBeLessThanOrEqual(5.5);
    // the direction of the raised arm is kept, only the twist moves
    expect(decomposeJoint('r_shoulder', p.r_shoulder)!.elev).toBeCloseTo(170, 0);
  });
  it('a hyperextended hinge with a half-turn twist is the same geometry: canonicalized, not clamped', () => {
    const j = { ...BASE, l_shoulder: [0, 180, 0] as Euler, l_elbow: [30, 0, 0] as Euler };
    const c = canonicalHinges(j);
    expect(c.l_elbow[0]).toBeLessThan(0);
    const a = fk(j, ROOT), b = fk(c, ROOT);
    for (const n of ['l_elbow', 'l_wrist'] as const) for (let i = 0; i < 3; i++) expect(b[n][i]).toBeCloseTo(a[n][i], 3);
  });
  it('anatomical blends interpolate the twist through the feasible interval (a slerp goes the short way through 180)', () => {
    const a = { ...BASE, l_shoulder: composeJoint('l_shoulder', dirFrom(90, 90), -100), l_elbow: [-90, 0, 0] as Euler };
    const b = { ...BASE, l_shoulder: composeJoint('l_shoulder', dirFrom(90, 90), 100), l_elbow: [-90, 0, 0] as Euler };
    for (const u of [0.25, 0.5, 0.75]) expect(jointViolations(anatomicalBlend(a, b, u))).toEqual([]);
    expect(decomposeJoint('l_shoulder', anatomicalBlend(a, b, 0.5).l_shoulder)!.twist).toBeCloseTo(0, 0);
    // via-keys make the straight key-to-key path feasible
    const v = viaKeys(a, b);
    const path = [a, ...v.map((x) => x.joints), b];
    for (let i = 1; i < path.length; i++) expect(pathFeasible(path[i - 1], path[i]).ok).toBe(true);
  });
  it('finalizeKeys projects keys, records the worst decided pose and adds via-keys', () => {
    const keys = [
      { tMs: 0, beatIndex: 0, kind: 'pose' as const, easing: 'ease_in_out', joints: { ...BASE, l_shoulder: composeJoint('l_shoulder', dirFrom(90, 90), -100), l_elbow: [-90, 0, 0] as Euler }, root: { ...ROOT, y: 0.95 } },
      { tMs: 800, beatIndex: 0, kind: 'pose' as const, easing: 'ease_in_out', joints: { ...BASE, l_shoulder: composeJoint('l_shoulder', dirFrom(90, 90), 100), l_elbow: [25, 0, 0] as Euler }, root: { ...ROOT, y: 0.95 } },
    ];
    const rec = finalizeKeys(keys as never)!;
    expect(rec.fixed).toBe(1);
    expect(rec.worst?.joint).toBe('l_elbow');
    expect(keys.length).toBeGreaterThan(2);
    for (const k of keys) expect(jointViolations(k.joints, 1)).toEqual([]);
  });
});

describe('compile / sample / Tier 1', () => {
  const decision = (joints: Partial<JointPose>, name: string): SequenceDecision => {
    return {
      plan: { prompt: 't', beats: [{ index: 0, text: 'x', parts: ['left_arm'] }] } as never,
      beats: [{ beatIndex: 0, poses: { head: 'neutral', spine: 'upright', left_arm: name, right_arm: 'rest', legs: 'stand' }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, probabilities: {}, customPoses: [{ name, part: 'left_arm', joints, description: 'custom: test' }] }],
    } as never;
  };
  it('custom poses are projected when registered; a decided pose no body can make fails Tier 1, every sampled frame is feasible', () => {
    const bad = { l_shoulder: composeJoint('l_shoulder', dirFrom(120, 180), 0), l_elbow: [30, 0, 0] as Euler, l_wrist: [0, 0, 0] as Euler };
    const d = decision(bad, 'c_anatomy_test_bad_arm');
    expect(jointViolations(getPose('left_arm', 'c_anatomy_test_bad_arm')?.joints ?? {})).toEqual([]);
    void compileClip(d);
    // a clip whose keys ask for it directly (what compile's final pass records as intent)
    const keys = [0, 600, 1400].map((tMs, i) => ({ tMs, beatIndex: 0, kind: 'pose', easing: 'ease_in_out', joints: i === 1 ? { ...BASE, ...bad } : { ...BASE }, root: { ...ROOT, y: 0.95 } }));
    const anatomy = finalizeKeys(keys as never);
    const clip = { id: 'anat_t', prompt: 't', durationMs: 1400, keys, anatomy } as never as ReturnType<typeof compileClip>;
    expect(anatomy?.worst?.excess).toBeGreaterThan(15);
    for (let t = 0; t <= 1400; t += 50) expect(jointViolations(sampleClip(clip, t).joints, 0.6)).toEqual([]);
    const c = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip))).find((x) => x.name === 'anatomically_impossible')!;
    expect(c.pass).toBe(false);
    expect(c.detail).toMatch(/impossible pose/);
  });
  it('a feasible decision passes anatomically_impossible', () => {
    const d = decision({ l_shoulder: composeJoint('l_shoulder', dirFrom(80, 60), 10), l_elbow: [-60, 0, 0], l_wrist: [0, 0, 0] }, 'c_anatomy_test_ok_arm');
    const clip = compileClip(d);
    const c = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).find((x) => x.name === 'anatomically_impossible')!;
    expect(c.pass, c.detail).toBe(true);
  });
});

describe('legs and balance', () => {
  it('bounceLegs drops the pelvis on two-bone IK: knees bend more, ankles stay put, feet stay flat', () => {
    const j = bounceLegs(BASE, 12);
    expect(j.l_knee[0]).toBeGreaterThan(BASE.l_knee[0] + 9);
    const a = legState(BASE, 'l'), b = legState(j, 'l');
    expect(b.footPitch).toBeCloseTo(a.footPitch, 0);
    expect(jointViolations(j)).toEqual([]);
  });
  it('standing is balanced: the centre of mass is over the feet', () => {
    const b = balanceOf(BASE);
    expect(b.bothPlanted).toBe(true);
    expect(b.outside).toBe(0);
  });
});

describe('Gangnam card (reviewed joints)', () => {
  const card = new CardStore().get('gangnam_style')!;
  const pose = (id: string) => {
    const k = card.keyPoses.find((x) => x.id === id)!;
    const j = { ...BASE } as JointPose;
    for (const p of BODY_PARTS) Object.assign(j, k.joints?.[p] ?? {});
    return j;
  };
  it('every key pose carries joints, all feasible and balanced (both feet on the floor, weight over them)', () => {
    for (const k of card.keyPoses) {
      expect(k.joints?.legs, k.id).toBeTruthy();
      const j = pose(k.id);
      expect(jointViolations(j), k.id).toEqual([]);
      const b = balanceOf(j);
      expect(b.bothPlanted, k.id).toBe(true);
      expect(b.outside, k.id).toBeLessThan(0.01);
    }
  });
  it('symmetric low wide straddle (knees out over the toes), reins low and crossed at the belly, torso upright', () => {
    const j = pose('reins_left');
    const w = fkFull(j, ROOT).pos;
    // low: the pelvis ~0.2 m below standing (the ankles that much higher relative to it); wide: the ankles ~0.7 m
    // apart; both knees bent 65-90 deg
    const stand = fkFull(BASE, ROOT).pos;
    expect(w.l_ankle.y - stand.l_ankle.y).toBeGreaterThan(0.15);
    expect(w.l_ankle.x - w.r_ankle.x).toBeGreaterThan(0.6);
    for (const k of [j.l_knee[0], j.r_knee[0]]) { expect(k).toBeGreaterThan(65); expect(k).toBeLessThan(90); }
    expect(Math.abs(j.l_knee[0] - j.r_knee[0])).toBeLessThan(15);
    // knees out over the feet, not in
    expect(w.l_knee.x).toBeGreaterThan(w.l_hip.x);
    expect(w.r_knee.x).toBeLessThan(w.r_hip.x);
    // reins (docs/structural.md): wrists crossed (the left wrist right of the right one), held forward about 25 cm
    // in front of the belly (0.30-0.37 m from the torso centreline) at navel / lower-chest height, elbows bent 45-75
    expect(w.l_wrist.x).toBeLessThan(w.r_wrist.x);
    for (const arm of ['left_arm', 'right_arm'] as const) {
      const h = handPlacementOf(j, arm);
      expect(h.fwd, arm).toBeGreaterThan(0.3);
      expect(h.fwd, arm).toBeLessThan(0.37);
      expect(h.height, arm).toBeGreaterThan(0.12);
      expect(h.height, arm).toBeLessThan(0.28);
      expect(h.side, arm).toBeLessThan(0);
    }
    for (const e of [j.l_elbow[0], j.r_elbow[0]]) { expect(-e).toBeGreaterThan(45); expect(-e).toBeLessThan(75); }
    // torso upright and centred
    expect(Math.abs(j.spine[1]) + Math.abs(j.chest[1]) + Math.abs(j.spine[2]) + Math.abs(j.chest[2])).toBeLessThan(2);
    expect(j.spine[0] + j.chest[0]).toBeLessThan(10);
  });
  it('the lasso entry path key keeps the forearm up and the arm in range', () => {
    const j = { ...pose('reins_left'), ...circleRaiseVia('right_arm') } as JointPose;
    const w = fk(j, ROOT);
    expect(w.r_wrist[1]).toBeGreaterThan(w.r_elbow[1] + 0.2);
    expect(jointViolations(j)).toEqual([]);
    expect(jointViolations({ ...j, ...overheadCircleArm('right_arm', 0, 'medium') } as JointPose)).toEqual([]);
    void Vector3; void angle;
  });
});
