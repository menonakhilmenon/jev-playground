// Clearance (docs/gen-bench.md "Clearance"): saved generic decisions that failed a Tier 1 check (fixtures: the bench
// decisions, the model's raw output and per-beat probabilities dropped, which compile ignores) pass it, and the switch
// that restores the old pass brings the failure back.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileWithEdits } from '../../src/humanoid/critic/edits.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const FIX = JSON.parse(readFileSync('tests/humanoid/clearance-fixtures.json', 'utf8')) as Record<string, { decision: SequenceDecision }>;
const SWITCHES = ['HUMANOID_ARM_CLEAR', 'HUMANOID_ARM_RANGE', 'HUMANOID_SUPPORT', 'HUMANOID_FLOOR_EXIT', 'HUMANOID_TAP_LOCK'];

function decision(name: string, seed?: number, legs?: Record<number, string>): SequenceDecision {
  const d = structuredClone(FIX[name].decision) as SequenceDecision & { lively?: { seed: number } };
  if (seed !== undefined) d.lively!.seed = seed;
  if (legs) for (const b of d.beats) if (legs[b.beatIndex]) b.poses = { ...b.poses, legs: legs[b.beatIndex] };
  return d;
}
function fails(d: SequenceDecision): Record<string, string> {
  const clip = compileWithEdits(d);
  const out: Record<string, string> = {};
  for (const r of runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d)) if (!r.pass) out[r.name] = r.detail ?? '';
  return out;
}

describe('clearance', { timeout: 60000 }, () => {
  afterEach(() => { for (const s of [...SWITCHES, 'HUMANOID_POSE_FIT', 'HUMANOID_TWIST_FIT']) delete process.env[s]; });

  it('an elbow_bent arm mirrored on the off counts, then raised overhead, stays out of the torso (dance_happy@9102)', () => {
    for (const seed of [undefined, 11, 222]) expect(fails(decision('dance_happy', seed)).limb_through_body).toBeUndefined();
    process.env.HUMANOID_ARM_CLEAR = '0';
    process.env.HUMANOID_ARM_RANGE = '0';
    expect(fails(decision('dance_happy')).limb_through_body).toMatch(/into the torso/);
  });

  it('a thrust from the hip is cleared on the path the sampler plays (celebrate_win@9102, seed 222)', () => {
    expect(fails(decision('celebrate_win', 222)).limb_through_body).toBeUndefined();
    process.env.HUMANOID_ARM_CLEAR = '0';
    expect(fails(decision('celebrate_win', 222)).limb_through_body).toMatch(/into the torso/);
  });

  it('a personality and the lively variation do not push a custom V past the shoulder (victory_dance@9101)', () => {
    for (const seed of [11, 222, 3333]) {
      const clip = compileWithEdits(decision('victory_dance', seed)) as { anatomy?: { worst?: { excess: number } } };
      expect(clip.anatomy?.worst?.excess ?? 0).toBeLessThan(15);
    }
    process.env.HUMANOID_ARM_RANGE = '0';
    expect(fails(decision('victory_dance', 11)).anatomically_impossible).toBeDefined();
  });

  it("a landing's return to rest goes round the shoulder's cone (dance_free@9101, seed 3333)", () => {
    expect(fails(decision('dance_free', 3333)).anatomically_impossible).toBeUndefined();
    process.env.HUMANOID_ARM_RANGE = '0';
    expect(fails(decision('dance_free', 3333)).anatomically_impossible).toBeDefined();
  });

  it('a foot the pose leaves hovering after a wide step stands on the floor, the weight over it (cheer_team@9101, seed 222)', () => {
    // (the adjustable poses held off: the fitted arms no longer reach the old balance fail this guards against)
    for (const k of ['HUMANOID_POSE_FIT', 'HUMANOID_TWIST_FIT']) process.env[k] = '0';
    expect(fails(decision('cheer_team', 222)).balance).toBeUndefined();
    process.env.HUMANOID_SUPPORT = '0';
    expect(fails(decision('cheer_team', 222)).balance).toMatch(/sideways/);
  });

  it('up from all fours onto one knee or to a sit keeps the body over its support (cat@9101)', () => {
    expect(fails(decision('cat')).balance).toBeUndefined();
    expect(fails(decision('cat', undefined, { 3: 'sit' })).balance).toBeUndefined();
    process.env.HUMANOID_FLOOR_EXIT = '0';
    expect(fails(decision('cat')).balance).toMatch(/forward/);
    expect(fails(decision('cat', undefined, { 3: 'sit' })).balance).toMatch(/backward/);
  });

  it("a long foot tap's standing foot stays on its spot (impatient_tap@9102)", () => {
    expect(fails(decision('impatient_tap')).foot_sliding).toBeUndefined();
    process.env.HUMANOID_TAP_LOCK = '0';
    expect(fails(decision('impatient_tap')).foot_sliding).toBeDefined();
  });
});
