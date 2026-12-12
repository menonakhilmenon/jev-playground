import { describe, expect, it } from 'vitest';
import { combineReward } from '../../src/judge/reward.js';
import type { CheckResult, Tier2Result } from '../../src/types.js';

const chk = (name: string, pass: boolean): CheckResult => ({ name, pass, detail: '' });
const allPass = ['end_at_rest', 'in_bounds', 'single_focus', 'reduced_motion'].map((n) => chk(n, true));
const t2 = (good: number, bad: number): Tier2Result[] => [
  { name: 'matches_tone', probability: good, latencyMs: 1 },
  { name: 'element_clipped', probability: bad, latencyMs: 1 },
];
const t3 = (s: number) => ({ scores: { easing_naturalness: s, focal_clarity: s, tone_match: s, intent_match: s, polish: s } });

describe('combineReward', () => {
  it('tier1 only = pass fraction', () => {
    expect(combineReward(allPass)).toBe(1);
    expect(combineReward([chk('in_bounds', true), chk('single_focus', false)])).toBe(0.5);
  });

  it('weights 0.4 / 0.2 / 0.4 with all tiers', () => {
    // tier1 = 1, tier2 = mean(0.5, 1-0.5) = 0.5, tier3 = (3-1)/4 = 0.5
    expect(combineReward(allPass, t2(0.5, 0.5), t3(3))).toBeCloseTo(0.4 + 0.1 + 0.2);
    expect(combineReward(allPass, t2(1, 0), t3(5))).toBeCloseTo(1);
    expect(combineReward(allPass, t2(0, 1), t3(1))).toBeCloseTo(0.4);
  });

  it('renormalizes when tiers are missing', () => {
    // tier1 = 1 (w .4), tier3 = 0 (w .4) → 0.5
    expect(combineReward(allPass, undefined, t3(1))).toBeCloseTo(0.5);
    // tier1 = 1 (w .4), tier2 = 0 (w .2) → 2/3
    expect(combineReward(allPass, t2(0, 1))).toBeCloseTo(2 / 3);
  });

  it('caps at 0.5 when a hard check fails', () => {
    const tier1 = [...allPass.filter((c) => c.name !== 'end_at_rest'), chk('end_at_rest', false)];
    expect(combineReward(tier1, t2(1, 0), t3(5))).toBe(0.5);
    const rm = [...allPass.filter((c) => c.name !== 'reduced_motion'), chk('reduced_motion', false)];
    expect(combineReward(rm, t2(1, 0), t3(5))).toBe(0.5);
    // soft failure does not cap
    const soft = [...allPass.filter((c) => c.name !== 'in_bounds'), chk('in_bounds', false)];
    expect(combineReward(soft, t2(1, 0), t3(5))).toBeCloseTo(0.4 * 0.75 + 0.6);
  });
});
