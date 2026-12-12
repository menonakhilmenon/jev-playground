// Combines the three tiers into a single 0..1 reward.
import type { CheckResult, Tier2Result, Tier3Result } from '../types.js';
import { HARD_CHECKS } from './checks.js';
import { tier2Goodness } from './tier2.js';
import { meanRubric } from './tier3.js';

export const REWARD_WEIGHTS = { tier1: 0.4, tier2: 0.2, tier3: 0.4 };
export const HARD_FAIL_CAP = 0.5;

export function combineReward(tier1: CheckResult[], tier2?: Tier2Result[], tier3?: Pick<Tier3Result, 'scores'>): number {
  const parts: Array<{ w: number; v: number }> = [];
  if (tier1.length) parts.push({ w: REWARD_WEIGHTS.tier1, v: tier1.filter((c) => c.pass).length / tier1.length });
  const g2 = tier2 ? tier2Goodness(tier2) : undefined;
  if (g2 !== undefined) parts.push({ w: REWARD_WEIGHTS.tier2, v: g2 });
  const m3 = tier3 ? meanRubric(tier3.scores) : undefined;
  if (m3 !== undefined) parts.push({ w: REWARD_WEIGHTS.tier3, v: (m3 - 1) / 4 });
  const wSum = parts.reduce((a, p) => a + p.w, 0);
  let reward = wSum > 0 ? parts.reduce((a, p) => a + p.w * p.v, 0) / wSum : 0;
  const hardFail = tier1.some((c) => !c.pass && (HARD_CHECKS as readonly string[]).includes(c.name));
  if (hardFail) reward = Math.min(reward, HARD_FAIL_CAP);
  return Math.min(1, Math.max(0, reward));
}
