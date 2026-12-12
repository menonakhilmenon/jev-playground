// Judge pipeline entry point: Tier 1 (code) always; Tier 2 (Decisions predicates) and
// Tier 3 (VLM rubric) concurrently, tolerant of API failures.
import type { AnimationPlan, JudgeResult, MotionEvent, Scene, Trace } from '../types.js';
import { runChecks } from './checks.js';
import { combineReward } from './reward.js';
import { runTier2, type Tier2Options, type Tier2Run } from './tier2.js';
import { runTier3, type Tier3Detail, type Tier3Options } from './tier3.js';

export interface JudgeOptions {
  /** Default: true when a contact sheet is provided. */
  tier2?: boolean;
  /** Default: false (expensive; caller samples e.g. 1 in 5 runs and all escalations). */
  tier3?: boolean;
  tier2Options?: Tier2Options;
  tier3Options?: Tier3Options;
}

export interface JudgeError { tier: 'tier2' | 'tier3'; message: string }

export interface JudgeResultDetail extends JudgeResult {
  errors: JudgeError[];
  tier2Run?: Tier2Run;
  tier3?: Tier3Detail;
  /** Sum of tier 2 + tier 3 estimated cost, USD. */
  costUsd: number;
}

export async function judge(
  scene: Scene,
  event: MotionEvent,
  plan: AnimationPlan,
  trace: Trace,
  sheetPng?: Buffer,
  opts: JudgeOptions = {},
): Promise<JudgeResultDetail> {
  const tier1 = runChecks(scene, event, plan, trace);
  const errors: JudgeError[] = [];
  const wantT2 = (opts.tier2 ?? !!sheetPng) && !!sheetPng;
  if ((opts.tier2 ?? false) && !sheetPng) errors.push({ tier: 'tier2', message: 'skipped: no contact sheet provided' });
  const wantT3 = opts.tier3 ?? false;

  const [t2, t3] = await Promise.all([
    wantT2
      ? runTier2(scene, event, sheetPng!, opts.tier2Options).catch((e: Error) => {
          errors.push({ tier: 'tier2', message: e.message });
          return undefined;
        })
      : undefined,
    wantT3
      ? runTier3({ scene, event, plan, trace, sheetPng }, opts.tier3Options).catch((e: Error) => {
          errors.push({ tier: 'tier3', message: e.message });
          return undefined;
        })
      : undefined,
  ]);

  return {
    planId: plan.id,
    tier1,
    tier2: t2?.results,
    tier2Run: t2,
    tier3: t3,
    reward: combineReward(tier1, t2?.results, t3),
    errors,
    costUsd: (t2?.costUsd ?? 0) + (t3?.costUsd ?? 0),
  };
}

export { runChecks, HARD_CHECKS, LIMITS } from './checks.js';
export { combineReward, REWARD_WEIGHTS } from './reward.js';
export { runTier2, tier2Goodness, TIER2_PREDICATES, type Tier2Run, type Tier2Options } from './tier2.js';
export { runTier3, comparePair, RUBRIC, RUBRIC_KEYS, type Candidate, type PairResult, type Tier3Detail, type Tier3Options } from './tier3.js';
export { estimateCost, setPrice, PRICES } from './pricing.js';
export { JudgeApiError } from './http.js';
