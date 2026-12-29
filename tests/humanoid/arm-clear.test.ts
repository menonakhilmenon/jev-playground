// Arm clearance of recorded and cycled frames (docs/gen-bench.md "Lying down", the hard fails left by "Played speed"):
// a generic clip's real-motion segment (present_bounce@9101 seed 555555: the elbow 6 cm into the torso) and a held
// sway cycle (concert_sway@9102 seed 44444: the wrist 4 cm in) are turned out of the torso. Each passes with its switch
// on and fails with it off (HUMANOID_REAL_CLEAR / HUMANOID_CYCLE_CLEAR). chicken@9102 seed 11 (docs/gen-bench.md "Floor
// transitions"): a hand from behind the back to in front, 21 ms between a hold key and a clearance key (HUMANOID_CLEAR_SHORT).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compileWithEdits } from '../../src/humanoid/critic/edits.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const FIX = JSON.parse(readFileSync('tests/humanoid/arm-clear-fixtures.json', 'utf8')) as Record<string, { decision: SequenceDecision }>;
const limb = (name: string): string | undefined => {
  const d = structuredClone(FIX[name].decision);
  const clip = compileWithEdits(d);
  return runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).find((r) => r.name === 'limb_through_body' && !r.pass)?.detail;
};
// (the adjustable poses, pose-fit.ts, held off: the fitted arms no longer reach the old fails these switches guard against)
beforeEach(() => { for (const k of ['HUMANOID_POSE_FIT', 'HUMANOID_TWIST_FIT']) process.env[k] = '0'; });
afterEach(() => { delete process.env.HUMANOID_REAL_CLEAR; delete process.env.HUMANOID_CYCLE_CLEAR; delete process.env.HUMANOID_CLEAR_SHORT; delete process.env.HUMANOID_POSE_FIT; delete process.env.HUMANOID_TWIST_FIT; });

describe('arm clearance of real frames and cycles', () => {
  for (const [name, sw] of [['present_bounce', 'HUMANOID_REAL_CLEAR'], ['concert_sway', 'HUMANOID_CYCLE_CLEAR'], ['chicken', 'HUMANOID_CLEAR_SHORT']] as const) {
    it(`${name}: no arm through the torso with ${sw} on, the old fail with it off`, () => {
      expect(limb(name)).toBeUndefined();
      process.env[sw] = '0';
      expect(limb(name)).toMatch(/into the torso/);
    }, 60000);
  }
});
