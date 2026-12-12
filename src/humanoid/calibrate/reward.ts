// "Human-aligned reward": a logistic regression from the automated judge signals to P(👍), fit on the person's ratings
// with stratified k-fold cross-validation (pure). The learner may use it instead of the judge reward once there are
// at least MIN_RATINGS ratings (./learner.ts, flag HUMAN_REWARD=1). docs/ratings.md.
import { RATING_AXES } from './types.js';
import type { CalibItem } from './agreement.js';
import type { SignalName, Signals } from './signals.js';
import { auc, crossValidate, fitLogistic, predictLogistic, type LogisticModel } from './metrics.js';

/** The learner ignores the human-aligned reward below this many labelled ratings (and below MIN_PER_CLASS per class). */
export const MIN_RATINGS = 30;
export const MIN_PER_CLASS = 8;

/** Clip-level signals the model may use (available on every live run: no beat-attached or mocap-only signals). */
export const REWARD_FEATURES: SignalName[] = [
  'reward', 'tier1_pass_rate', 'tier1_no_hard_fail', 't2_matches_prompt', 't2_beat_adherence', 't2_not_pose_unnatural',
  't3_prompt_adherence', 't3_naturalness', 't3_weight_and_balance', 't3_timing_and_spacing', 't3_expressiveness', 'realism_tree',
];

export interface HumanRewardModel {
  v: 1;
  kind: 'logistic';
  status: 'ok' | 'too_few';
  n: number;
  nUp: number;
  nDown: number;
  minRatings: number;
  features: SignalName[];
  model?: LogisticModel;
  cv?: { k: number; auc: number; l2: number; baselineAuc: number; baseline: SignalName };
  /** Largest standardized weights, for the report. */
  topWeights?: Array<{ name: SignalName; w: number }>;
  fittedAt: string;
  note: string;
}

/** Binary label: thumb when given, else mean axis >= 3.5 -> 1, <= 2.5 -> 0, else none. */
export function labelOf(it: Pick<CalibItem, 'rating'>): 0 | 1 | undefined {
  if (it.rating.thumb) return it.rating.thumb === 'up' ? 1 : 0;
  const ax = RATING_AXES.map((a) => it.rating.axes?.[a]).filter((v): v is number => typeof v === 'number');
  if (!ax.length) return undefined;
  const m = ax.reduce((a, b) => a + b, 0) / ax.length;
  return m >= 3.5 ? 1 : m <= 2.5 ? 0 : undefined;
}

export function fitHumanReward(items: CalibItem[], opts: { minRatings?: number; features?: SignalName[]; now?: Date } = {}): HumanRewardModel {
  const minRatings = opts.minRatings ?? MIN_RATINGS;
  const features = (opts.features ?? REWARD_FEATURES).filter((f) => items.some((x) => x.signals[f] !== undefined));
  const lab = items.map((x) => ({ x, y: labelOf(x) })).filter((p): p is { x: CalibItem; y: 0 | 1 } => p.y !== undefined);
  const y = lab.map((p) => p.y);
  const nUp = y.filter((v) => v).length, nDown = y.length - nUp;
  const base = { v: 1 as const, kind: 'logistic' as const, n: y.length, nUp, nDown, minRatings, features, fittedAt: (opts.now ?? new Date()).toISOString() };
  if (y.length < minRatings || nUp < MIN_PER_CLASS || nDown < MIN_PER_CLASS || !features.length) {
    return { ...base, status: 'too_few', note: `${y.length} labelled ratings (👍 ${nUp} / 👎 ${nDown}); need >= ${minRatings} with >= ${MIN_PER_CLASS} of each before fitting. Until then the learner keeps the judge reward.` };
  }
  const X = lab.map((p) => features.map((f) => p.x.signals[f]));
  // pick L2 by CV AUC (strong regularization by default: n is small and signals are correlated)
  let best = { l2: 3, auc: -1, k: 0 };
  for (const l2 of [0.3, 1, 3, 10, 30]) {
    const cv = crossValidate(X, y, features, { k: 5, l2 });
    if (cv.auc > best.auc + 1e-9) best = { l2, auc: cv.auc, k: cv.k };
  }
  const model = fitLogistic(X, y, features, { l2: best.l2 });
  const baseline: SignalName = 'reward';
  const baselineAuc = auc(lab.map((p) => p.x.signals[baseline]), y);
  const topWeights = features.map((name, j) => ({ name, w: model.w[j] })).sort((a, b) => Math.abs(b.w) - Math.abs(a.w)).slice(0, 6);
  const better = best.auc > (Number.isFinite(baselineAuc) ? baselineAuc : 0.5) + 0.02;
  return {
    ...base, status: 'ok', model, cv: { k: best.k, auc: best.auc, l2: best.l2, baselineAuc, baseline }, topWeights,
    note: `${best.k}-fold CV AUC ${best.auc.toFixed(2)} vs the current judge reward ${Number.isFinite(baselineAuc) ? baselineAuc.toFixed(2) : 'n/a'} (in-sample).${better ? '' : ' Not clearly better than the judge reward: keep HUMAN_REWARD off.'}`,
  };
}

/** P(👍) for one clip's signals, or undefined when the model is not usable. */
export function humanAlignedReward(m: HumanRewardModel | undefined, s: Signals): number | undefined {
  if (!m || m.status !== 'ok' || !m.model) return undefined;
  return predictLogistic(m.model, m.features.map((f) => s[f]));
}
