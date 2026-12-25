import { describe, expect, it } from 'vitest';
import { beatRanges, distToHull, normalizeTrace } from '../../src/humanoid/judge/beats.js';
import { HUMANOID_HARD_CHECKS, LIMITS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { brokenWaveSit, makeDecision, type Scenario, standingWave, waveThenSit } from '../../src/humanoid/judge/scenarios.js';
import { POSES, synthesize } from '../../src/humanoid/judge/synth.js';
import { JOINTS, type JointSample, type Vec3 } from '../../src/humanoid/types.js';

const clone = <T>(x: T): T => structuredClone(x);
const byName = (s: Scenario) => Object.fromEntries(runHumanoidChecks(s.clip, s.trace, s.decision).map((c) => [c.name, c]));
const failing = (s: Scenario) => runHumanoidChecks(s.clip, s.trace, s.decision).filter((c) => !c.pass).map((c) => c.name);
const mutate = (s: Scenario, t0: number, t1: number, fn: (x: JointSample) => void): Scenario => {
  const c = clone(s);
  for (const x of c.trace.samples) if (x.t >= t0 && x.t <= t1) fn(x);
  return c;
};
const shiftAll = (x: JointSample, d: Vec3) => {
  for (const j of JOINTS) x.world[j] = [x.world[j][0] + d[0], x.world[j][1] + d[1], x.world[j][2] + d[2]];
};

describe('humanoid tier 1 checks', () => {
  it('a good standing wave and a good wave-then-sit pass every check', () => {
    expect(failing(standingWave())).toEqual([]);
    expect(failing(waveThenSit())).toEqual([]);
    expect(runHumanoidChecks(standingWave().clip, standingWave().trace)).toHaveLength(9);
  });

  it('only: runs just the named checks, with the same results as the full run (self-correct asks for the hard ones)', () => {
    for (const s of [standingWave(), brokenWaveSit(), mutate(standingWave(), 600, 900, (x) => { x.world.l_knee = [x.world.l_knee[0], -0.08, x.world.l_knee[2]]; })]) {
      const full = runHumanoidChecks(s.clip, s.trace, s.decision);
      const only = runHumanoidChecks(s.clip, s.trace, s.decision, { only: HUMANOID_HARD_CHECKS });
      expect(only.map((c) => c.name)).toEqual([...HUMANOID_HARD_CHECKS].sort((a, b) => full.findIndex((c) => c.name === a) - full.findIndex((c) => c.name === b)));
      expect(only).toEqual(full.filter((c) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)));
    }
    expect(runHumanoidChecks(standingWave().clip, standingWave().trace, undefined, { only: ['timing'] }).map((c) => c.name)).toEqual(['timing']);
    expect(runHumanoidChecks(standingWave().clip, standingWave().trace, undefined, { only: HUMANOID_HARD_CHECKS }).some((c) => c.name === 'floor_penetration')).toBe(true);
  });

  it('works without a decision (beats from clip keys only)', () => {
    const s = standingWave();
    expect(runHumanoidChecks(s.clip, s.trace).filter((c) => !c.pass)).toEqual([]);
  });

  it('knee through the floor -> floor_penetration (hard) on that joint and beat', () => {
    const s = mutate(standingWave(), 600, 900, (x) => {
      x.world.l_knee = [x.world.l_knee[0], -0.08, x.world.l_knee[2]];
    });
    const r = byName(s).floor_penetration;
    expect(r.pass).toBe(false);
    expect(r.elementId).toBe('l_knee');
    expect(r.tRange![0]).toBeGreaterThanOrEqual(600);
    expect(r.tRange![1]).toBeLessThanOrEqual(900);
    expect(r.beats).toEqual([0]);
    expect(r.detail).toMatch(/l_knee is 8 cm below the floor/);
    expect(HUMANOID_HARD_CHECKS).toContain('floor_penetration');
  });

  it('hand inside the torso -> limb_through_body, unless the arm pose is a touch pose', () => {
    const hand = { ...POSES.rest, rWrist: [0.0, 1.2, 0.04] as Vec3 };
    const keys = [
      { tMs: 0, beatIndex: -1, pose: POSES.rest },
      { tMs: 800, beatIndex: 0, pose: hand },
      { tMs: 1400, beatIndex: 0, pose: hand },
      { tMs: 2200, beatIndex: 1, pose: POSES.rest },
    ];
    const { clip, trace } = synthesize('fx-hand', 'puts hand on heart', keys);
    const wave = makeDecision('puts hand on heart', [{ phrase: 'hand on heart', poses: { right_arm: 'wave' } }, { phrase: 'lowers hand' }]);
    const bad = runHumanoidChecks(clip, trace, wave).find((c) => c.name === 'limb_through_body')!;
    expect(bad.pass).toBe(false);
    expect(bad.elementId).toBe('r_wrist');
    expect(bad.detail).toMatch(/right_arm r_wrist passes \d+ cm into the torso/);
    expect(bad.beats).toContain(0);
    const cross = makeDecision('puts hand on heart', [{ phrase: 'hand on heart', poses: { right_arm: 'cross_chest' } }, { phrase: 'lowers hand' }]);
    expect(runHumanoidChecks(clip, trace, cross).find((c) => c.name === 'limb_through_body')!.pass).toBe(true);
  });

  it('planted foot drifting -> foot_sliding', () => {
    const s = mutate(standingWave(), 0, 1700, (x) => {
      const k = x.t / 1700;
      x.world.l_ankle = [x.world.l_ankle[0] + 0.2 * k, x.world.l_ankle[1], x.world.l_ankle[2]];
    });
    const r = byName(s).foot_sliding;
    expect(r.pass).toBe(false);
    expect(r.elementId).toBe('l_ankle');
    expect(r.detail).toMatch(/left foot \(l_ankle\) slides \d+ cm while planted/);
  });

  it('floating body on a grounded beat -> feet_grounded; same lift on a jump_tuck beat passes', () => {
    const s = mutate(standingWave(), 1800, 2600, (x) => shiftAll(x, [0, 0.12 * Math.min(1, (x.t - 1800) / 200), 0]));
    const r = byName(s).feet_grounded;
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/floating/);
    expect(r.beats).toEqual([1]);
    s.decision.beats[1].poses.legs = 'jump_tuck';
    expect(byName(s).feet_grounded.pass).toBe(true);
  });

  it('sinking below standing height -> feet_grounded + floor_penetration', () => {
    const f = failing(brokenWaveSit());
    expect(f).toEqual(expect.arrayContaining(['feet_grounded', 'floor_penetration', 'limb_through_body']));
  });

  it('teleporting wrist -> smoothness pop', () => {
    const s = clone(standingWave());
    const i = s.trace.samples.findIndex((x) => x.t >= 1000);
    const w = s.trace.samples[i].world.r_wrist;
    s.trace.samples[i].world.r_wrist = [w[0] - 0.3, w[1], w[2]];
    const r = byName(s).smoothness;
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/pops|jerks|snaps/);
    expect(r.beats).toEqual([0]);
  });

  it('broken FK (stretched forearm) -> bone_length_stability', () => {
    const s = mutate(standingWave(), 1000, 1200, (x) => {
      x.world.l_wrist = [x.world.l_wrist[0], x.world.l_wrist[1] - 0.1, x.world.l_wrist[2]];
    });
    const r = byName(s).bone_length_stability;
    expect(r.pass).toBe(false);
    expect(r.elementId).toBe('l_wrist');
  });

  it('dead beat and too-short beat -> timing', () => {
    const keys = [
      { tMs: 0, beatIndex: -1, pose: POSES.rest },
      { tMs: 800, beatIndex: 0, pose: POSES.waveUp },
      { tMs: 1600, beatIndex: 1, pose: POSES.waveUp },
      { tMs: 1750, beatIndex: 2, pose: POSES.rest },
    ];
    const { clip, trace } = synthesize('fx-dead', 'waves', keys);
    const r = runHumanoidChecks(clip, trace).find((c) => c.name === 'timing')!;
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/beat 1 is dead/);
    expect(r.detail).toMatch(/beat 2 lasts 150 ms/);
    expect(r.beats).toEqual([1, 2]);
  });

  it('leaning far past the feet -> balance', () => {
    const lean = { ...POSES.rest, hips: [0, 0.85, 0.35] as Vec3, lean: 40 };
    const keys = [
      { tMs: 0, beatIndex: -1, pose: POSES.rest },
      { tMs: 700, beatIndex: 0, pose: lean },
      { tMs: 1400, beatIndex: 0, pose: lean },
    ];
    const { clip, trace } = synthesize('fx-lean', 'leans', keys);
    const r = runHumanoidChecks(clip, trace).find((c) => c.name === 'balance')!;
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/forward outside the support area/);
  });

  it('flags sparse traces and recommends >= 30 samples/s', () => {
    const s = standingWave();
    const sparse = { ...s.trace, samples: s.trace.samples.filter((_, i) => i % 6 === 0) };
    expect(runHumanoidChecks(s.clip, sparse).find((c) => c.name === 'smoothness')!.detail).toMatch(/sparse/);
    expect(recommendedSampleCount(s.clip)).toBe(Math.ceil(2.6 * LIMITS.samplesPerSec) + 1);
  });

  it('beat ranges, seconds-based traces and hull distance', () => {
    const s = waveThenSit();
    expect(beatRanges(s.clip, s.decision).map((b) => [b.index, b.t0, b.t1])).toEqual([[0, 0, 1700], [1, 1700, 2500], [2, 2500, 3900]]);
    const secs = { ...s.trace, samples: s.trace.samples.map((x) => ({ ...x, t: x.t / 1000 })) };
    expect(normalizeTrace(secs, s.clip).samples.at(-1)!.t).toBeCloseTo(3900);
    expect(failing({ ...s, trace: secs })).toEqual([]);
    expect(distToHull([0, 0], [[-1, -1], [1, -1], [1, 1], [-1, 1]])).toBe(0);
    expect(distToHull([2, 0], [[-1, -1], [1, -1], [1, 1], [-1, 1]])).toBeCloseTo(1);
  });
});
