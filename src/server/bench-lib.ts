// Pure helpers for scripts/bench.ts: gold agreement, per-mode summaries, cost estimate, markdown.
import type { Decision, Intensity, MotionEvent, RecipeCategory } from '../types.js';
import type { ScenarioExpect } from '../data/scenarios.js';
import { percentile } from '../learn/metrics.js';

export type BenchMode = 'rules' | 'decisions' | 'decisions+escalation' | 'llm';
export const BENCH_MODES: BenchMode[] = ['rules', 'decisions', 'decisions+escalation', 'llm'];

const RANK: Record<Intensity, number> = { subtle: 0, moderate: 1, bold: 2 };

export interface GoldCheck { ok: boolean; category: boolean; intensity: boolean; mustNotAnimate: boolean; reasons: string[] }

/**
 * Gold agreement for a scenario: every target's recipe category is in expect.categories, the decision's intensity is
 * <= expect.maxIntensity, and every mustNotAnimate element has a `none`-category recipe (or no recipe at all).
 */
export function goldCheck(
  event: Pick<MotionEvent, 'targetIds'>,
  decision: Pick<Decision, 'recipeByElement' | 'intensity'>,
  expect: ScenarioExpect,
  categoryOf: (recipe: string) => RecipeCategory | undefined,
): GoldCheck {
  const reasons: string[] = [];
  let category = true;
  for (const id of event.targetIds) {
    const r = decision.recipeByElement[id];
    if (r === undefined) continue;
    const c = categoryOf(r) ?? 'none';
    if (!expect.categories.includes(c)) {
      category = false;
      reasons.push(`${id}: ${r} (${c}) not in [${expect.categories.join(',')}]`);
    }
  }
  const intensity = RANK[decision.intensity] <= RANK[expect.maxIntensity];
  if (!intensity) reasons.push(`intensity ${decision.intensity} > ${expect.maxIntensity}`);
  let mustNotAnimate = true;
  for (const id of expect.mustNotAnimate ?? []) {
    const r = decision.recipeByElement[id];
    if (r !== undefined && (categoryOf(r) ?? 'none') !== 'none') {
      mustNotAnimate = false;
      reasons.push(`${id} must not animate but got ${r}`);
    }
  }
  return { ok: category && intensity && mustNotAnimate, category, intensity, mustNotAnimate, reasons };
}

/** One (case, mode) result row. */
export interface CaseResult {
  caseId: string;
  mode: BenchMode;
  ok: boolean;                 // false = decision failed (error)
  error?: string;
  source?: string;
  escalated?: boolean;
  latencyMs?: number;
  decisionCostUsd?: number;
  judgeCostUsd?: number;
  tier1Pass?: number;          // fraction of checks passing
  tier1AllPass?: boolean;
  tier2Goodness?: number;
  reward12?: number;           // combineReward(tier1, tier2) - used for every case
  tier3?: { reward123: number; rubricMean: number; scores: Record<string, number> };
  gold?: GoldCheck;
  recipes?: Record<string, string>;
  intensity?: string;
}

export interface ModeSummary {
  mode: BenchMode;
  n: number;
  errors: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  costPer1kUsd: number;        // decision cost only
  escalationRate: number;
  tier1PassRate: number;       // mean fraction of checks passing
  tier1AllPassRate: number;    // fraction of cases with every check passing
  tier2Goodness: number | null;
  meanReward: number;          // = mean reward12 (tier1 + tier2), comparable across modes
  tier3: { n: number; meanReward12: number | null; meanReward123: number | null; meanRubric: number | null };
  gold?: { n: number; agreement: number; category: number; intensity: number; mustNotAnimate: number };
  totalCostUsd: number;        // decisions + judge
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const num = (x: number | undefined): x is number => typeof x === 'number' && Number.isFinite(x);

export function summarizeMode(mode: BenchMode, rows: CaseResult[]): ModeSummary {
  const ok = rows.filter((r) => r.ok);
  const lat = ok.map((r) => r.latencyMs).filter(num);
  const t3 = ok.filter((r) => r.tier3);
  const gold = ok.filter((r) => r.gold);
  const frac = (pred: (r: CaseResult) => boolean, xs: CaseResult[]) => (xs.length ? xs.filter(pred).length / xs.length : 0);
  const s: ModeSummary = {
    mode,
    n: rows.length,
    errors: rows.length - ok.length,
    p50LatencyMs: percentile(lat, 50),
    p95LatencyMs: percentile(lat, 95),
    costPer1kUsd: (mean(ok.map((r) => r.decisionCostUsd ?? 0)) ?? 0) * 1000,
    escalationRate: frac((r) => !!r.escalated, ok),
    tier1PassRate: mean(ok.map((r) => r.tier1Pass).filter(num)) ?? 0,
    tier1AllPassRate: frac((r) => !!r.tier1AllPass, ok),
    tier2Goodness: mean(ok.map((r) => r.tier2Goodness).filter(num)),
    meanReward: mean(ok.map((r) => r.reward12).filter(num)) ?? 0,
    tier3: {
      n: t3.length,
      meanReward12: mean(t3.map((r) => r.reward12).filter(num)),
      meanReward123: mean(t3.map((r) => r.tier3!.reward123)),
      meanRubric: mean(t3.map((r) => r.tier3!.rubricMean)),
    },
    totalCostUsd: rows.reduce((a, r) => a + (r.decisionCostUsd ?? 0) + (r.judgeCostUsd ?? 0), 0),
  };
  if (gold.length) {
    s.gold = {
      n: gold.length,
      agreement: frac((r) => r.gold!.ok, gold),
      category: frac((r) => r.gold!.category, gold),
      intensity: frac((r) => r.gold!.intensity, gold),
      mustNotAnimate: frac((r) => r.gold!.mustNotAnimate, gold),
    };
  }
  return s;
}

/** Deterministic tier-3 sample: evenly spaced case indices (same cases for every mode). */
export function tier3Sample(nCases: number, k: number): Set<number> {
  const out = new Set<number>();
  if (k <= 0 || nCases <= 0) return out;
  if (k >= nCases) {
    for (let i = 0; i < nCases; i++) out.add(i);
    return out;
  }
  for (let j = 0; j < k; j++) out.add(Math.floor((j * nCases) / k));
  return out;
}

/** Per-call cost assumptions used for the up-front estimate (USD). Real spend is summed from API usage. */
export const EST = {
  decision: 0.0001,     // Decisions API, ~1k input tokens at $0.10/1M
  llm: 0.0014,          // gpt-5.5 decision via Responses API (llm-provider pricing)
  tier2: 0.0002,        // Decisions API image predicates
  tier3: 0.02,          // gpt-5.5 rubric judge with image
  escalationRate: 0.35, // assumed share of escalations in decisions+escalation mode
};

export function estimateBenchCost(nCases: number, modes: BenchMode[], tier3PerMode: number): { total: number; lines: string[] } {
  const lines: string[] = [];
  let total = 0;
  for (const m of modes) {
    const dec = m === 'rules' ? 0 : m === 'llm' ? EST.llm : m === 'decisions' ? EST.decision : EST.decision + EST.escalationRate * EST.llm;
    const t3 = Math.min(tier3PerMode, nCases);
    const c = nCases * (dec + EST.tier2) + t3 * EST.tier3;
    lines.push(`  ${m.padEnd(22)} ${nCases} x (decide $${dec.toFixed(5)} + tier2 $${EST.tier2}) + ${t3} x tier3 $${EST.tier3} = $${c.toFixed(3)}`);
    total += c;
  }
  return { total, lines };
}

const f2 = (x: number | null | undefined) => (x === null || x === undefined ? '-' : x.toFixed(2));
const pctS = (x: number | null | undefined) => (x === null || x === undefined ? '-' : `${Math.round(x * 100)}%`);
const msS = (x: number) => (x < 10 ? `${x.toFixed(2)} ms` : `${Math.round(x)} ms`);
const usdS = (x: number) => `$${x < 0.1 ? x.toFixed(4) : x.toFixed(2)}`;

export const MODE_LABEL: Record<BenchMode, string> = {
  rules: 'Rules only (System 0)',
  decisions: 'Decisions API (System 1, no escalation)',
  'decisions+escalation': 'Decisions + LLM escalation (S1 -> S2)',
  llm: 'LLM only (System 2, gpt-5.5)',
};

export function markdownTable(summaries: ModeSummary[], withGold: boolean): string {
  const head = ['Mode', 'n', 'P50 latency', 'P95 latency', 'Cost / 1k decisions', 'Escalation', 'Tier 1 checks', 'Tier 1 all-pass', 'Tier 2 goodness', 'Reward (T1+T2)', 'T3 sample n', 'T3 rubric (1-5)', 'Reward w/ T3 (sample)'];
  if (withGold) head.push('Gold agreement');
  const rows = summaries.map((s) => {
    const r = [
      MODE_LABEL[s.mode] + (s.errors ? ` (${s.errors} errors)` : ''),
      String(s.n),
      msS(s.p50LatencyMs),
      msS(s.p95LatencyMs),
      usdS(s.costPer1kUsd),
      pctS(s.escalationRate),
      pctS(s.tier1PassRate),
      pctS(s.tier1AllPassRate),
      f2(s.tier2Goodness),
      f2(s.meanReward),
      String(s.tier3.n),
      f2(s.tier3.meanRubric),
      f2(s.tier3.meanReward123),
    ];
    if (withGold) r.push(s.gold ? `${pctS(s.gold.agreement)} (cat ${pctS(s.gold.category)}, int ${pctS(s.gold.intensity)}, still ${pctS(s.gold.mustNotAnimate)})` : '-');
    return r;
  });
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

/** Run async tasks with a concurrency limit, preserving result order. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
