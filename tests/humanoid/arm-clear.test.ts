// Arm clearance of recorded and cycled frames (docs/gen-bench.md "Lying down", the hard fails left by "Played speed"):
// a generic clip's real-motion segment (present_bounce@9101 seed 555555: the elbow 6 cm into the torso) and a held
// sway cycle (concert_sway@9102 seed 44444: the wrist 4 cm in) are turned out of the torso. Each passes with its switch
// on and fails with it off (HUMANOID_REAL_CLEAR / HUMANOID_CYCLE_CLEAR).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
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
afterEach(() => { delete process.env.HUMANOID_REAL_CLEAR; delete process.env.HUMANOID_CYCLE_CLEAR; });

describe('arm clearance of real frames and cycles', () => {
  for (const [name, sw] of [['present_bounce', 'HUMANOID_REAL_CLEAR'], ['concert_sway', 'HUMANOID_CYCLE_CLEAR']] as const) {
    it(`${name}: no arm through the torso with ${sw} on, the old fail with it off`, () => {
      expect(limb(name)).toBeUndefined();
      process.env[sw] = '0';
      expect(limb(name)).toMatch(/into the torso/);
    }, 60000);
  }
});
