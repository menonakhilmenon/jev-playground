// Metrics over the RunRecord stream, for the dashboard and the benchmark table.
import { recipeQuestionName } from '../decide/questions.js';
import type { Intensity, RecipeCategory, RunRecord } from '../types';
import type { ScenarioExpect } from '../data/scenarios';

const INTENSITY_RANK: Record<Intensity, number> = { subtle: 0, moderate: 1, bold: 2 };

export interface MetricsOptions {
  window?: number;                                          // rolling window, default 20
  /** Maps a recipe name to its category. Pass the engine catalog lookup; a name heuristic is the fallback. */
  categoryOf?: (recipe: string) => RecipeCategory | undefined;
}

export interface AddExtras {
  /** Gold label when the event comes from data/scenarios.json. */
  expect?: ScenarioExpect;
}

export interface SeriesPoint {
  i: number;
  ts: number;
  source: string;
  reward: number | null;
  rollingReward: number | null;
  escalated: boolean;
  overridden: boolean;
  agreement: number | null;          // fraction of elements where decision argmax == final choice (non-escalated)
  rollingAgreement: number | null;
  goldAgree: boolean | null;          // decision argmax satisfies the scenario expectation
  rollingGoldAgreement: number | null;
  cumulativeCostUsd: number;
  latencyMs: number;
}

export interface LatencyStats { n: number; p50: number; p95: number; mean: number }

export interface MetricsSnapshot {
  count: number;
  judged: number;
  meanReward: number | null;
  rollingReward: number | null;
  escalationRate: number;
  overrideRate: number;
  agreementRate: number | null;       // decision argmax vs bandit/final choice
  goldAgreementRate: number | null;   // decision argmax vs gold label
  goldAgreementFinalRate: number | null; // final (post-bandit/escalation) choice vs gold label
  goldCases: number;
  cost: { decisionUsd: number; judgeUsd: number; totalUsd: number; perThousandDecisionsUsd: number };
  latency: Record<string, LatencyStats>;
  window: number;
}

/** Name-based fallback when no catalog lookup is supplied. */
export function guessCategory(recipe: string): RecipeCategory {
  const r = recipe.toLowerCase();
  if (r === 'none' || r.startsWith('none') || r === 'static') return 'none';
  if (/(_out|exit|dismiss|collapse|shrink_away|slide_away)/.test(r)) return 'exit';
  if (/(shake|nudge|check|press|ripple|flash|success|error|tap|confirm)/.test(r)) return 'feedback';
  if (/(idle|breathe|float|shimmer|loop)/.test(r)) return 'idle';
  if (/(pulse|wiggle|glow|lift|bounce|jiggle|highlight|tilt|grow)/.test(r)) return 'emphasis';
  return 'entrance';
}

export function argmaxValue(dist: { value: string; probability: number }[] | undefined): string | undefined {
  if (!dist || dist.length === 0) return undefined;
  let best = dist[0];
  for (const d of dist) if (d.probability > best.probability) best = d;
  return best.value;
}

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = values.slice().sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * s.length);
  return s[Math.min(s.length - 1, Math.max(0, rank - 1))];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export class MetricsTracker {
  readonly window: number;
  private categoryOf: (recipe: string) => RecipeCategory | undefined;
  private points: SeriesPoint[] = [];
  private latencies = new Map<string, number[]>();
  private decisionUsd = 0;
  private judgeUsd = 0;
  private agreeNum = 0;
  private agreeDen = 0;
  private goldAgree: boolean[] = [];
  private goldAgreeFinal: boolean[] = [];

  constructor(opts: MetricsOptions = {}) {
    this.window = opts.window ?? 20;
    this.categoryOf = opts.categoryOf ?? guessCategory;
  }

  add(rec: RunRecord, extras: AddExtras = {}): SeriesPoint {
    const d = rec.decision;
    const escalated = !!d.escalated || d.source === 'llm_escalation';

    // decision argmax vs final choice, per element
    let agree = 0;
    let total = 0;
    let anyDiff = false;
    for (const [elId, finalRecipe] of Object.entries(d.recipeByElement)) {
      const top = argmaxValue(d.probabilities[recipeQuestionName(elId)]);
      if (top === undefined) continue;
      total++;
      if (top === finalRecipe) agree++;
      else anyDiff = true;
    }
    const overridden = d.source === 'bandit_override' || (!escalated && anyDiff);
    let agreement: number | null = null;
    if (!escalated && total > 0) {
      agreement = agree / total;
      this.agreeNum += agree;
      this.agreeDen += total;
    }

    // gold labels
    let goldAgree: boolean | null = null;
    if (extras.expect) {
      const argmaxPick = (id: string) => argmaxValue(d.probabilities[recipeQuestionName(id)]) ?? d.recipeByElement[id];
      const finalPick = (id: string) => d.recipeByElement[id];
      goldAgree = this.satisfies(rec, extras.expect, argmaxPick);
      this.goldAgree.push(goldAgree);
      this.goldAgreeFinal.push(this.satisfies(rec, extras.expect, finalPick));
    }

    // cost
    this.decisionUsd += d.costUsd ?? 0;
    this.judgeUsd += rec.judge?.tier3?.costUsd ?? 0;

    // latency
    this.pushLatency(d.source, d.latencyMs);
    for (const t2 of rec.judge?.tier2 ?? []) this.pushLatency('judge_tier2', t2.latencyMs);
    if (rec.judge?.tier3) this.pushLatency('judge_tier3', rec.judge.tier3.latencyMs);

    const reward = rec.judge ? rec.judge.reward : null;
    const i = this.points.length;
    const prev = this.points.slice(Math.max(0, i - this.window + 1));
    const recentRewards = [...prev.map((p) => p.reward), reward].filter((r): r is number => r !== null);
    const recentAgree = [...prev.map((p) => p.agreement), agreement].filter((r): r is number => r !== null);
    const recentGold = [...prev.map((p) => p.goldAgree), goldAgree].filter((r): r is boolean => r !== null);

    const point: SeriesPoint = {
      i,
      ts: rec.ts,
      source: d.source,
      reward,
      rollingReward: mean(recentRewards),
      escalated,
      overridden,
      agreement,
      rollingAgreement: mean(recentAgree),
      goldAgree,
      rollingGoldAgreement: mean(recentGold.map((g) => (g ? 1 : 0))),
      cumulativeCostUsd: this.decisionUsd + this.judgeUsd,
      latencyMs: d.latencyMs,
    };
    this.points.push(point);
    return point;
  }

  series(): SeriesPoint[] {
    return this.points.slice();
  }

  snapshot(): MetricsSnapshot {
    const n = this.points.length;
    const rewards = this.points.map((p) => p.reward).filter((r): r is number => r !== null);
    const decisions = this.points.length;
    const latency: Record<string, LatencyStats> = {};
    for (const [src, xs] of this.latencies) {
      latency[src] = { n: xs.length, p50: percentile(xs, 50), p95: percentile(xs, 95), mean: mean(xs) ?? 0 };
    }
    const rate = (pred: (p: SeriesPoint) => boolean) => (n ? this.points.filter(pred).length / n : 0);
    const frac = (xs: boolean[]) => (xs.length ? xs.filter(Boolean).length / xs.length : null);
    return {
      count: n,
      judged: rewards.length,
      meanReward: mean(rewards),
      rollingReward: n ? this.points[n - 1].rollingReward : null,
      escalationRate: rate((p) => p.escalated),
      overrideRate: rate((p) => p.overridden),
      agreementRate: this.agreeDen ? this.agreeNum / this.agreeDen : null,
      goldAgreementRate: frac(this.goldAgree),
      goldAgreementFinalRate: frac(this.goldAgreeFinal),
      goldCases: this.goldAgree.length,
      cost: {
        decisionUsd: this.decisionUsd,
        judgeUsd: this.judgeUsd,
        totalUsd: this.decisionUsd + this.judgeUsd,
        perThousandDecisionsUsd: decisions ? (this.decisionUsd / decisions) * 1000 : 0,
      },
      latency,
      window: this.window,
    };
  }

  private satisfies(rec: RunRecord, expect: ScenarioExpect, pickFor: (id: string) => string | undefined): boolean {
    for (const id of rec.event.targetIds) {
      const r = pickFor(id);
      if (r === undefined) continue;
      const cat = this.categoryOf(r) ?? guessCategory(r);
      if (!expect.categories.includes(cat)) return false;
    }
    for (const id of expect.mustNotAnimate ?? []) {
      const r = pickFor(id);
      if (r === undefined) continue;
      if ((this.categoryOf(r) ?? guessCategory(r)) !== 'none') return false;
    }
    return INTENSITY_RANK[rec.decision.intensity] <= INTENSITY_RANK[expect.maxIntensity];
  }

  private pushLatency(src: string, ms: number) {
    if (!Number.isFinite(ms)) return;
    let xs = this.latencies.get(src);
    if (!xs) this.latencies.set(src, (xs = []));
    xs.push(ms);
  }
}
