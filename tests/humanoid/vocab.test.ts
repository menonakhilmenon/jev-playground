// The extra pose vocabulary (docs/gen-bench.md "Vocabulary"): poses, repeating moves and floor postures the script
// writer asks for (poses.ts EXTRA_POSES, posture.ts).
import { describe, expect, it } from 'vitest';
import { EXTRA_POSES, FOOT_TAP_LEGS, getPose, poseMeta, poseVocabOn } from '../../src/humanoid/poses.js';
import { addCycles, armIntrusion, compileClip, composePose, viaPath } from '../../src/humanoid/compile.js';
import { JOINT_LIMITS, fkFull, groundOffset, restJoints, type JointPose } from '../../src/humanoid/skeleton.js';
import { maxViolation } from '../../src/humanoid/anatomy/feasible.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { recommendedSampleCount, runHumanoidChecks, HUMANOID_HARD_CHECKS } from '../../src/humanoid/judge/checks.js';
import { buildOptionSets } from '../../src/humanoid/direct/options.js';
import { poseVocabulary } from '../../src/humanoid/direct/script.js';
import { legCycleOf } from '../../src/humanoid/legcycle.js';
import { FOURS_SUPPORT_ARMS, planCrawl } from '../../src/humanoid/posture.js';
import type { JointName } from '../../src/humanoid/types.js';

const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const grounded = (j: JointPose) => fkFull(j, { ...ZERO, y: groundOffset(j, ZERO) });
const withEnv = <T>(k: string, v: string, f: () => T): T => {
  const prev = process.env[k];
  process.env[k] = v;
  try { return f(); } finally { if (prev === undefined) delete process.env[k]; else process.env[k] = prev; }
};
const checks = (d: ReturnType<typeof makeDecision>) => {
  const clip = compileClip(d);
  return { clip, res: runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d) };
};

describe('extra vocabulary', () => {
  it('every pose stays inside the joint limits and the feasible set through its cycle; arms stay out of the body', () => {
    for (const p of EXTRA_POSES) {
      const period = Math.max(1, ...(p.cycle ?? []).map((c) => c.periodMs));
      for (let i = 0; i < 12; i++) {
        const j = addCycles({ ...restJoints(), ...p.joints } as JointPose, p.cycle ?? [], (i / 12) * period);
        for (const [n, e] of Object.entries(p.joints) as [JointName, number[]][]) {
          const lim = JOINT_LIMITS[n];
          e.forEach((x, k) => { expect(x, `${p.name} ${n}`).toBeGreaterThanOrEqual(lim[k][0] - 1e-6); expect(x, `${p.name} ${n}`).toBeLessThanOrEqual(lim[k][1] + 1e-6); });
        }
        expect(maxViolation(j), `${p.name} @${i}`).toBeLessThan(1);
        if (p.part === 'left_arm') expect(armIntrusion(j, 'l'), p.name).toBeLessThan(0);
        if (p.part === 'right_arm') expect(armIntrusion(j, 'r'), p.name).toBeLessThan(0);
      }
    }
  });

  it('the picker and the writer see the vocabulary, and HUMANOID_POSE_VOCAB=0 hides it', () => {
    expect(poseVocabOn()).toBe(true);
    const sets = buildOptionSets(poseMeta());
    for (const name of ['all_fours', 'bounce', 'foot_tap_right']) expect(sets.legs.map((o) => o.value)).toContain(name);
    for (const name of ['paw', 'guard', 'flap', 'hand_on_heart']) expect(sets.left_arm.map((o) => o.value)).toContain(name);
    expect(sets.spine.map((o) => o.value)).toContain('sway');
    expect(poseVocabulary()).toMatch(/all_fours/);
    expect(poseVocabulary()).toMatch(/foot_tap_right \([^)]*repeats\)/);
    withEnv('HUMANOID_POSE_VOCAB', '0', () => {
      const off = buildOptionSets(poseMeta());
      expect(off.legs.map((o) => o.value)).not.toContain('all_fours');
      expect(poseVocabulary()).not.toMatch(/all_fours|crawls/);
    });
    // a decision naming one compiles whatever the switch
    expect(getPose('legs', 'all_fours')).toBeDefined();
  });

  it('all fours: knees and palms on the floor, the back about level, the head up; a paw stays lifted', () => {
    const f = grounded(composePose({ legs: 'all_fours' }).joints);
    for (const s of ['l', 'r'] as const) {
      expect(f.pos[`${s}_knee`].y).toBeLessThan(0.07);
      expect(f.pos[`${s}_wrist`].y).toBeLessThan(0.07);
      expect(f.pos[`${s}_wrist`].y).toBeGreaterThan(0.0);
    }
    expect(Math.abs(f.pos.l_shoulder.y - f.pos.l_hip.y)).toBeLessThan(0.18);
    expect(f.pos.l_shoulder.z - f.pos.l_hip.z).toBeGreaterThan(0.35);
    expect(f.pos.head.y).toBeGreaterThan(f.pos.neck.y - 0.05);
    const paw = grounded(composePose({ legs: 'all_fours', left_arm: 'paw' }).joints);
    expect(paw.pos.l_wrist.y).toBeGreaterThan(0.2);
    expect(paw.pos.r_wrist.y).toBeLessThan(0.07);
    // gestures on both arms: the non-dominant (left by default) hand still plants
    const both = grounded(composePose({ legs: 'all_fours', left_arm: 'wave', right_arm: 'wave' }).joints);
    expect(both.pos.l_wrist.y).toBeLessThan(0.07);
    expect(FOURS_SUPPORT_ARMS.has('rest')).toBe(true);
  });

  it('down to all fours hands first (a squat with the palms down, then the knees), a crawl on planted hands and knees, and back up; Tier 1 passes', () => {
    expect(viaPath('stand', 'all_fours')).toEqual(['squat', 'heel_sit']);
    expect(viaPath('all_fours', 'stand')).toEqual(['heel_sit', 'squat']);
    const d = makeDecision('act like a cat', [{ phrase: 'drops onto all fours', legs: 'all_fours' }, { phrase: 'crawls forward', legs: 'all_fours', root: 'step_forward' }, { phrase: 'gets up', legs: 'stand' }]);
    d.beats[1].steps = 4;
    const { clip, res } = checks(d);
    const fail = res.filter((r) => !r.pass).map((r) => r.name);
    for (const h of HUMANOID_HARD_CHECKS) expect(fail, h).not.toContain(h);
    for (const c of ['feet_grounded', 'foot_sliding', 'balance']) expect(fail, c).not.toContain(c);
    const k1 = clip.keys.filter((k) => k.beatIndex === 1);
    expect(k1[k1.length - 1].root.z - k1[0].root.z).toBeGreaterThan(0.6);
    // the planted hand of the first half cycle (the right: the left hand swings first) stays on its spot
    const t0 = k1[0].tMs, half = (k1[k1.length - 1].tMs - t0) / 5;
    const w = (t: number) => { const s = sampleClip(clip, t); return fkFull(s.joints as JointPose, s.root).pos.r_wrist; };
    const a = w(t0 + 0.1 * half), b = w(t0 + 0.9 * half);
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(0.05);
    // on the way down the palms reach the floor before the knees do
    const k0 = clip.keys.filter((k) => k.beatIndex === 0);
    const first = (pred: (p: ReturnType<typeof fkFull>['pos']) => boolean) => k0.find((k) => pred(fkFull(k.joints as JointPose, k.root).pos))?.tMs ?? Infinity;
    expect(first((p) => p.l_wrist.y < 0.08)).toBeLessThan(first((p) => p.l_knee.y < 0.08));
  });

  it('a crawl plan: n + 1 half cycles, the end base n x 0.2 m on, the root on the planted knee', () => {
    const posed = composePose({ legs: 'all_fours' }).joints;
    const p = planCrawl({ posed, start: { x: 0, z: 0, yaw: 90 }, move: 'step_forward', steps: 3, tempo: 'normal' });
    expect(p.durationMs).toBe(4 * 480);
    expect(p.endBase.x).toBeCloseTo(0.6, 5);
    expect(Math.abs(p.endBase.z)).toBeLessThan(1e-9);
    for (const f of p.frames) {
      const fk = fkFull(f.joints, { x: 0, y: f.y, z: 0, yaw: 0 });
      expect(Math.min(fk.pos.l_knee.y, fk.pos.r_knee.y)).toBeGreaterThan(0.054);
      expect(Math.min(fk.pos.l_knee.y, fk.pos.r_knee.y)).toBeLessThan(0.07);
    }
  });

  it('foot-tap legs play the in-place tap on their side; a bounce bobs on planted feet', () => {
    const desc = (p: Parameters<typeof getPose>[0], n: string) => getPose(p, n)?.description;
    expect(legCycleOf('waits', { legs: 'foot_tap_left' }, 'stay', 'normal', desc)?.kind).toBe('tap');
    expect(legCycleOf('waits', { legs: 'foot_tap_left' }, 'stay', 'normal', desc)?.side).toBe('l');
    expect(legCycleOf('waits', { legs: 'foot_tap_right' }, 'stay', 'normal', desc)?.side).toBe('r');
    expect(FOOT_TAP_LEGS.foot_tap_right).toBe('r');
    const { clip, res } = checks(makeDecision('bounce', [{ phrase: 'bounces to the beat', legs: 'bounce', hold: 'long' }]));
    for (const h of HUMANOID_HARD_CHECKS) expect(res.find((r) => r.name === h)?.pass, h).toBe(true);
    expect(res.find((r) => r.name === 'foot_sliding')?.pass).toBe(true);
    const ys = clip.keys.filter((k) => k.beatIndex === 0).map((k) => k.root.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.03);
  });
});
