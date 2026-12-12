// Benchmark: the fixed 100-case set (data/bench.json) or the 33 gold scenarios (data/scenarios.json)
// across rules, decisions (no escalation), decisions + LLM escalation, and LLM-only.
//
// Usage: npm run bench -- [--scenarios] [--limit N] [--tier3-sample N] [--concurrency N] [--modes rules,llm] [--dry-run] [--yes]
//
// Reward is computed the same way for every mode: combineReward(tier1, tier2) ("Reward (T1+T2)").
// Tier 3 (gpt-5.5 rubric, ~$0.02 each) runs only on a deterministic, evenly spaced sample of cases (the same cases
// for every mode); for those we also report the rubric mean and the full combineReward(tier1, tier2, tier3).
// Escalation mode uses a fixed tau = 0.6 (the TauTuner default) and no bandit, so the benchmark is static.
// Requests run with a concurrency limit (default 4); latencies are wall time per decision under that load.
// Writes out/bench-results.json (merged: `bench` and `scenarios` sections) and out/bench-results.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Decision, DecisionProvider, MotionEvent, Scene } from '../src/types.js';
import { CATALOG, catalogMeta, compilePlan, getRecipe, renderContactSheet, sampleTrace } from '../src/engine/index.js';
import { DecisionsApiProvider, LlmProvider, Router, RulesProvider } from '../src/decide/index.js';
import { combineReward, judge, tier2Goodness } from '../src/judge/index.js';
import { meanRubric } from '../src/judge/tier3.js';
import type { ScenarioExpect } from '../src/data/scenarios.js';
import {
  BENCH_MODES,
  estimateBenchCost,
  goldCheck,
  markdownTable,
  MODE_LABEL,
  pool,
  summarizeMode,
  tier3Sample,
  type BenchMode,
  type CaseResult,
  type ModeSummary,
} from '../src/server/bench-lib.js';

// ---------- args ----------
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string, d: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
const useScenarios = flag('scenarios');
const limit = Number(opt('limit', '0')) || undefined;
const tier3PerMode = Number(opt('tier3-sample', '10'));
const concurrency = Math.max(1, Number(opt('concurrency', '4')));
const modes = opt('modes', BENCH_MODES.join(',')).split(',').map((m) => m.trim()) as BenchMode[];
for (const m of modes) if (!BENCH_MODES.includes(m)) throw new Error(`unknown mode ${m}; valid: ${BENCH_MODES.join(', ')}`);
const dryRun = flag('dry-run');
const budget = Number(opt('budget', '5'));

if (process.env.OPENAI_API_KEY === undefined && existsSync('.env')) process.loadEnvFile('.env');
const hasKey = !!process.env.OPENAI_API_KEY;

// ---------- data ----------
interface Case { id: string; scene: Scene; event: MotionEvent; expect?: ScenarioExpect }
const file = useScenarios ? 'data/scenarios.json' : 'data/bench.json';
let cases = JSON.parse(readFileSync(file, 'utf8')) as Case[];
if (limit) cases = cases.slice(0, limit);
const sample = tier3Sample(cases.length, hasKey ? tier3PerMode : 0);

const est = estimateBenchCost(cases.length, hasKey ? modes : modes.filter((m) => m === 'rules'), hasKey ? tier3PerMode : 0);
console.log(`Benchmark: ${cases.length} cases from ${file}; modes ${modes.join(', ')}; tier3 sample ${sample.size}/mode; concurrency ${concurrency}`);
console.log(`Estimated cost (price constants, estimates):\n${est.lines.join('\n')}\n  TOTAL ~ $${est.total.toFixed(2)}`);
if (!hasKey) console.log('OPENAI_API_KEY not set: only rules mode runs, Tier 1 only.');
if (est.total > budget && !flag('yes')) {
  console.error(`Estimated cost exceeds --budget $${budget}; rerun with --yes to proceed.`);
  process.exit(1);
}
if (dryRun) process.exit(0);

// ---------- providers ----------
const catalog = catalogMeta(CATALOG);
const categoryOf = (r: string) => getRecipe(r)?.category;
function providerFor(mode: BenchMode): DecisionProvider {
  switch (mode) {
    case 'rules':
      return new RulesProvider();
    case 'decisions':
      return new DecisionsApiProvider({ cacheSize: 0 });
    case 'decisions+escalation':
      return new Router({ primary: new DecisionsApiProvider({ cacheSize: 0 }), escalation: new LlmProvider(), tau: 0.6 });
    case 'llm':
      return new LlmProvider();
  }
}

async function runCase(mode: BenchMode, provider: DecisionProvider, c: Case, idx: number): Promise<CaseResult> {
  let decision: Decision;
  try {
    decision = await provider.decide(c.scene, c.event, catalog);
  } catch (e) {
    return { caseId: c.id, mode, ok: false, error: (e as Error).message };
  }
  const plan = compilePlan(c.scene, c.event, decision);
  const trace = sampleTrace(c.scene, plan, 9);
  const wantT3 = sample.has(idx);
  const sheet = hasKey ? await renderContactSheet(c.scene, plan).catch(() => undefined) : undefined;
  const j = await judge(c.scene, c.event, plan, trace, sheet, { tier2: hasKey && !!sheet, tier3: hasKey && wantT3 });
  for (const e of j.errors) console.warn(`  [${mode}] ${c.id} ${e.tier}: ${e.message}`);
  const r: CaseResult = {
    caseId: c.id,
    mode,
    ok: true,
    source: decision.source,
    escalated: !!decision.escalated,
    latencyMs: decision.latencyMs,
    decisionCostUsd: decision.costUsd ?? 0,
    judgeCostUsd: j.costUsd,
    tier1Pass: j.tier1.length ? j.tier1.filter((x) => x.pass).length / j.tier1.length : 1,
    tier1AllPass: j.tier1.every((x) => x.pass),
    tier2Goodness: j.tier2 ? tier2Goodness(j.tier2) : undefined,
    reward12: combineReward(j.tier1, j.tier2),
    recipes: decision.recipeByElement,
    intensity: decision.intensity,
  };
  if (j.tier3) r.tier3 = { reward123: j.reward, rubricMean: meanRubric(j.tier3.scores) ?? 0, scores: j.tier3.scores };
  if (c.expect) r.gold = goldCheck(c.event, decision, c.expect, categoryOf);
  return r;
}

// ---------- run ----------
const t0 = Date.now();
const allRows: CaseResult[] = [];
const summaries: ModeSummary[] = [];
for (const mode of modes) {
  if (!hasKey && mode !== 'rules') continue;
  const provider = providerFor(mode);
  const tm = Date.now();
  let done = 0;
  const rows = await pool(cases, mode === 'rules' && !hasKey ? 16 : concurrency, async (c, i) => {
    const r = await runCase(mode, provider, c, i);
    done++;
    if (done % 10 === 0 || done === cases.length) process.stdout.write(`  ${mode}: ${done}/${cases.length}\r`);
    return r;
  });
  process.stdout.write('\n');
  const s = summarizeMode(mode, rows);
  summaries.push(s);
  allRows.push(...rows);
  console.log(
    `${mode.padEnd(22)} n=${s.n} err=${s.errors} p50=${s.p50LatencyMs.toFixed(0)}ms p95=${s.p95LatencyMs.toFixed(0)}ms ` +
      `$/1k=${s.costPer1kUsd.toFixed(4)} esc=${(s.escalationRate * 100).toFixed(0)}% t1=${(s.tier1PassRate * 100).toFixed(1)}% ` +
      `t2=${s.tier2Goodness?.toFixed(3) ?? '-'} reward=${s.meanReward.toFixed(3)} t3(n=${s.tier3.n})=${s.tier3.meanRubric?.toFixed(2) ?? '-'}` +
      (s.gold ? ` gold=${(s.gold.agreement * 100).toFixed(0)}%` : '') +
      ` spend=$${s.totalCostUsd.toFixed(4)} (${((Date.now() - tm) / 1000).toFixed(0)}s)`,
  );
  for (const r of rows.filter((x) => !x.ok).slice(0, 3)) console.log(`    error ${r.caseId}: ${r.error}`);
}
const spend = allRows.reduce((a, r) => a + (r.decisionCostUsd ?? 0) + (r.judgeCostUsd ?? 0), 0);
console.log(`Total spend (estimated from usage x price constants): $${spend.toFixed(4)} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);

// ---------- write ----------
mkdirSync('out', { recursive: true });
const jsonPath = 'out/bench-results.json';
const existing = existsSync(jsonPath) ? (JSON.parse(readFileSync(jsonPath, 'utf8')) as Record<string, unknown>) : {};
const section = {
  generatedAt: new Date().toISOString(),
  config: { file, cases: cases.length, limit: limit ?? null, modes, tier3PerMode: sample.size, concurrency, tau: 0.6, spendUsd: spend },
  modes: summaries,
  cases: allRows,
};
const out = { ...existing, [useScenarios ? 'scenarios' : 'bench']: section };
writeFileSync(jsonPath, JSON.stringify(out, null, 2));
writeFileSync('out/bench-results.md', renderMarkdown(out as Record<string, typeof section>));
console.log(`Wrote ${jsonPath} and out/bench-results.md`);

function renderMarkdown(o: Record<string, typeof section>): string {
  const parts = [
    '# Motion Arbiter benchmark results',
    '',
    'Generated by `npm run bench` (scripts/bench.ts). Costs are estimates: API-reported token usage times the price constants in',
    '`src/decide/client.ts` (Decisions API $0.10/1M input), `src/decide/llm-provider.ts` (gpt-5.5 decisions, $1.25/$10 per 1M)',
    'and `src/judge/pricing.ts` (judge tiers). None of the prices are verified against an official price sheet.',
    '',
    '**How to read it**',
    '',
    '- *Latency* is wall time per decision (System 1, plus System 2 when escalated), measured with ' + `${concurrency}` + ' requests in flight.',
    '- *Cost / 1k decisions* counts the decision calls only (not the judge).',
    '- *Tier 1 checks* = mean share of code checks passing; *all-pass* = share of cases where every check passed.',
    '- *Tier 2 goodness* = mean of the Decisions-API image predicates on the 3x3 contact sheet (good predicates as p, bad as 1-p).',
    '- *Reward (T1+T2)* = `combineReward(tier1, tier2)`, computed identically for every mode on every case. This is the headline reward.',
    '- *T3 rubric* = gpt-5.5 rubric mean (1-5) on a deterministic, evenly spaced sample of cases (the same cases for every mode); ',
    '  *Reward w/ T3* = `combineReward(tier1, tier2, tier3)` on that sample only.',
    '- Escalation mode uses a fixed tau = 0.6 and no bandit (static benchmark, no learning).',
    '',
  ];
  for (const key of ['bench', 'scenarios'] as const) {
    const s = o[key];
    if (!s) continue;
    const gold = key === 'scenarios';
    parts.push(
      `## ${gold ? 'Gold scenarios' : '100-case benchmark'} (${s.config.cases} cases, ${s.generatedAt.slice(0, 16).replace('T', ' ')} UTC)`,
      '',
      markdownTable(s.modes, gold),
      '',
    );
    if (gold) {
      parts.push(
        'Gold agreement = every target recipe\'s category is in the scenario\'s accepted categories, intensity <= maxIntensity, and every',
        '`mustNotAnimate` element stays still. Sub-scores: category / intensity / still.',
        '',
      );
    }
    parts.push(`Spend for this run: $${s.config.spendUsd.toFixed(4)} (estimate). Modes: ${s.modes.map((m) => MODE_LABEL[m.mode]).join('; ')}.`, '');
  }
  return parts.join('\n');
}
