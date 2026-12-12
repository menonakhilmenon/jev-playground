// Mapping between learner/tracker metrics and the dashboard contract (src/app/api.ts). Pure.
import type { CompareRow, LatencyStat, MetricsSnapshot as ApiMetrics, RunMode } from '../app/api.js';
import type { MetricsSnapshot as TrackerSnapshot, SeriesPoint } from '../learn/metrics.js';
import { percentile } from '../learn/metrics.js';
import type { SimStep } from '../learn/simulate.js';

export const MAX_SERIES = 300;

const clamp01 = (x: number | null | undefined) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);
const tail = <T>(xs: T[], n = MAX_SERIES) => (xs.length > n ? xs.slice(xs.length - n) : xs);

export interface LiveExtras {
  /** Tau used by the router for each live decisions-mode run, in order. */
  tauSeries: number[];
  /** Total spend across all live runs (decisions + judge tiers 2/3), USD. */
  cumulativeCostUsd: number;
  /** Extra latency entries (e.g. other modes) merged over the tracker's per-source latency. */
  latency?: Record<string, LatencyStat>;
  fastForward?: ApiMetrics['fastForward'];
}

/** MetricsTracker snapshot + series -> dashboard MetricsSnapshot. All rates/series clamped to 0..1. */
export function toApiMetrics(snap: TrackerSnapshot, series: SeriesPoint[], extras: LiveExtras): ApiMetrics {
  const latency: Record<string, LatencyStat> = {};
  for (const [src, l] of Object.entries(snap.latency)) latency[src] = { p50: l.p50, p95: l.p95 };
  Object.assign(latency, extras.latency ?? {});
  const out: ApiMetrics = {
    rollingReward: clamp01(snap.rollingReward),
    escalationRate: clamp01(snap.escalationRate),
    overrideRate: clamp01(snap.overrideRate),
    agreementRate: clamp01(snap.agreementRate ?? (snap.count ? 0 : 1)),
    cumulativeCostUsd: Math.max(0, extras.cumulativeCostUsd),
    latency,
    series: {
      reward: tail(series.map((p) => p.rollingReward).filter((r): r is number => r !== null)).map(clamp01),
      agreement: tail(series.map((p) => p.rollingAgreement).filter((r): r is number => r !== null)).map(clamp01),
      tau: tail(extras.tauSeries).map(clamp01),
    },
  };
  if (extras.fastForward) out.fastForward = extras.fastForward;
  return out;
}

/** Offline simulation steps -> dashboard MetricsSnapshot (agreement = "choice matches the judge's best"). */
export function simToApiMetrics(
  steps: SimStep[],
  meanTauSeries: number[],
  fastForward: NonNullable<ApiMetrics['fastForward']>,
): ApiMetrics {
  const last = steps[steps.length - 1];
  const n = steps.length;
  return {
    rollingReward: clamp01(last?.rollingReward),
    escalationRate: clamp01(last?.rollingEscalation),
    overrideRate: n ? steps.filter((s) => s.overridden).length / n : 0,
    agreementRate: clamp01(last?.rollingCorrect),
    cumulativeCostUsd: last?.cumulativeCostUsd ?? 0,
    latency: {}, // no API calls in the simulation
    series: {
      reward: tail(steps.map((s) => clamp01(s.rollingReward))),
      agreement: tail(steps.map((s) => clamp01(s.rollingCorrect))),
      tau: tail(meanTauSeries.map(clamp01)),
    },
    fastForward,
  };
}

// ---------- per-mode live stats for /api/compare ----------

export class ModeStats {
  latencies: number[] = [];
  costs: number[] = [];
  rewards: number[] = [];
  addDecision(latencyMs: number, costUsd: number | undefined) {
    if (Number.isFinite(latencyMs)) this.latencies.push(latencyMs);
    this.costs.push(costUsd ?? 0);
  }
  addReward(r: number) {
    if (Number.isFinite(r)) this.rewards.push(r);
  }
  get n() {
    return this.costs.length;
  }
  row(mode: RunMode): CompareRow | undefined {
    if (!this.n) return undefined;
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    return { mode, p50LatencyMs: percentile(this.latencies, 50), costPer1kUsd: mean(this.costs) * 1000, meanReward: mean(this.rewards) };
  }
  latencyStat(): LatencyStat | undefined {
    return this.latencies.length ? { p50: percentile(this.latencies, 50), p95: percentile(this.latencies, 95) } : undefined;
  }
}

/** Shape of out/bench-results.json that /api/compare reads (written by scripts/bench.ts). */
export interface BenchFileModeRow {
  mode: string;            // 'rules' | 'decisions' | 'decisions+escalation' | 'llm'
  p50LatencyMs: number;
  costPer1kUsd: number;
  meanReward: number;
}
export interface BenchFile {
  bench?: { modes: BenchFileModeRow[] };
  scenarios?: { modes: BenchFileModeRow[] };
}

/** Which benchmark mode stands in for each live dashboard mode. */
export const BENCH_MODE_FOR: Record<RunMode, string> = { decisions: 'decisions+escalation', rules: 'rules', llm: 'llm' };
export const RUN_MODES: RunMode[] = ['decisions', 'llm', 'rules'];

/** Live rows where available, else the benchmark row for that mode, else omitted. */
export function compareRows(live: Partial<Record<RunMode, ModeStats>>, bench?: BenchFile): CompareRow[] {
  const rows: CompareRow[] = [];
  for (const mode of RUN_MODES) {
    const fromLive = live[mode]?.row(mode);
    if (fromLive) {
      rows.push(fromLive);
      continue;
    }
    const b = bench?.bench?.modes.find((m) => m.mode === BENCH_MODE_FOR[mode]);
    if (b) rows.push({ mode, p50LatencyMs: b.p50LatencyMs, costPer1kUsd: b.costPer1kUsd, meanReward: b.meanReward });
  }
  return rows;
}
