// Humanoid benchmark over the 43 gold-labelled prompts in data/humanoid-prompts.json.
//
// Usage: npm run bench:humanoid -- [--limit N] [--tier3-sample N] [--concurrency N] [--modes rules,decisions,...]
//                                  [--budget 4] [--dry-run] [--yes] [--no-capture]
//
// Modes
//   rules                 RulesPlanner + HumanoidRulesProvider (no network; its own plan)
//   decisions             LLM plan -> Decisions API (one call, confidenceSlots = POSE_SLOTS), no escalation
//   decisions+escalation  same Decisions answer, beats with confidence < tau (0.5) re-decided by the LLM in one call
//   llm                   LLM plan -> LLM director (gpt-5.5)
// The LLM plan is made ONCE per prompt and reused by all three LLM-planned modes, and decisions+escalation reuses the
// decisions mode's System 1 answer, so the modes differ only in the director. No bandit (the bench is static).
//
// Judging (same for every mode): dense trace (recommendedSampleCount) -> Tier 1 checks; 3x3 contact sheet from one
// shared headless-Chrome capturer (stick-figure fallback) -> Tier 2 Decisions predicates (incl. beat_i_shows);
// Tier 3 VLM rubric on a deterministic sample (same prompts in every mode). Identical clips are judged once.
// Writes out/humanoid-bench.json (read by GET /api/humanoid/compare) and out/humanoid-bench.md (copied to docs/).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { compileClip, poseMeta, sampleTrace } from '../src/humanoid/index.js';
import type { Capturer } from '../src/humanoid/capture.js';
import {
  HumanoidDecisionsProvider, HumanoidLlmProvider, HumanoidRouter, HumanoidRulesProvider, LlmPlanner, POSE_SLOTS, RulesPlanner,
  scoreGold, type GoldScore, type HumanoidPromptCase, type HumanoidRouterRaw, type PoseOption,
} from '../src/humanoid/direct/index.js';
import {
  combineHumanoidReward, HUMANOID_HARD_CHECKS, humanoidTier2Goodness, judgeHumanoid, meanHumanoidRubric, recommendedSampleCount,
  type HumanoidJudgeDetail,
} from '../src/humanoid/judge/index.js';
import type { BeatPlan, BodyPart, SequenceDecision } from '../src/humanoid/types.js';
import { percentile } from '../src/learn/metrics.js';
import { pool, tier3Sample } from '../src/server/bench-lib.js';
import { goldAgreement } from '../src/server/humanoid-logic.js';

// ---------- args ----------
const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string, d: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
type Mode = 'rules' | 'decisions' | 'decisions+escalation' | 'llm';
const ALL_MODES: Mode[] = ['rules', 'decisions', 'decisions+escalation', 'llm'];
const modes = opt('modes', ALL_MODES.join(',')).split(',').map((m) => m.trim()) as Mode[];
for (const m of modes) if (!ALL_MODES.includes(m)) throw new Error(`unknown mode ${m}; valid: ${ALL_MODES.join(', ')}`);
const limit = Number(opt('limit', '0')) || undefined;
const tier3PerMode = Number(opt('tier3-sample', '8'));
const concurrency = Math.max(1, Number(opt('concurrency', '4')));
const budget = Number(opt('budget', '4'));
const TAU = 0.5;

if (process.env.OPENAI_API_KEY === undefined && existsSync('.env')) process.loadEnvFile('.env');
const hasKey = !!process.env.OPENAI_API_KEY;
const activeModes = hasKey ? modes : modes.filter((m) => m === 'rules');

let cases = (JSON.parse(readFileSync('data/humanoid-prompts.json', 'utf8')) as { prompts: HumanoidPromptCase[] }).prompts;
if (limit) cases = cases.slice(0, limit);
const t3Idx = tier3Sample(cases.length, hasKey ? tier3PerMode : 0);

// ---------- cost estimate (USD; estimates from token usage x price constants in the probes) ----------
const EST = { planner: 0.0008, decisions: 0.0004, llm: 0.0037, escalationPerPrompt: 0.0012, tier2: 0.0003, tier3: 0.03 };
function estimate(): { total: number; lines: string[] } {
  const n = cases.length;
  const lines: string[] = [];
  let total = 0;
  const llmPlanned = activeModes.some((m) => m !== 'rules');
  if (llmPlanned) {
    total += n * EST.planner;
    lines.push(`  planner (once per prompt)     ${n} x $${EST.planner} = $${(n * EST.planner).toFixed(3)}`);
  }
  for (const m of activeModes) {
    const dec = m === 'rules' ? 0 : m === 'llm' ? EST.llm : m === 'decisions' ? EST.decisions : (activeModes.includes('decisions') ? 0 : EST.decisions) + EST.escalationPerPrompt;
    const t2 = hasKey ? EST.tier2 : 0;
    const t3 = Math.min(t3Idx.size, n) * EST.tier3;
    const c = n * (dec + t2) + t3;
    lines.push(`  ${m.padEnd(22)} ${n} x (decide $${dec.toFixed(4)} + tier2 $${t2}) + ${t3Idx.size} x tier3 $${EST.tier3} = $${c.toFixed(3)}`);
    total += c;
  }
  return { total, lines };
}
const est = estimate();
console.log(`Humanoid bench: ${cases.length} prompts; modes ${activeModes.join(', ')}; tier3 sample ${t3Idx.size}/mode; concurrency ${concurrency}`);
console.log(`Estimated cost (upper-ish; identical clips are judged once):\n${est.lines.join('\n')}\n  TOTAL ~ $${est.total.toFixed(2)} (budget $${budget})`);
if (!hasKey) console.log('OPENAI_API_KEY not set: only rules mode runs, Tier 1 only.');
if (est.total > budget && !flag('yes')) {
  console.error(`Estimated cost exceeds --budget $${budget}; rerun with --yes or a higher --budget.`);
  process.exit(1);
}
if (flag('dry-run')) process.exit(0);

// ---------- pipeline ----------
const POSES: PoseOption[] = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const POSE_LIBRARY: Partial<Record<BodyPart, string[]>> = {};
for (const p of POSES) (POSE_LIBRARY[p.part] ??= []).push(p.name);
const rulesPlanner = new RulesPlanner();
const llmPlanner = new LlmPlanner();
const rules = new HumanoidRulesProvider();
const decisionsProvider = new HumanoidDecisionsProvider({ confidenceSlots: POSE_SLOTS, cacheSize: 0 });
const llm = new HumanoidLlmProvider();

let spend = 0;
const overBudget = () => spend > budget;

let capturer: Capturer | null = null;
if (hasKey && !flag('no-capture')) {
  try {
    const { createCapturer } = await import('../src/humanoid/capture.js');
    const t0 = performance.now();
    capturer = await createCapturer();
    console.log(`capturer ready in ${Math.round(performance.now() - t0)} ms`);
  } catch (e) {
    console.log(`capturer unavailable (${(e as Error).message.split('\n')[0]}); Tier 2/3 use stick-figure sheets`);
  }
}
let captureQueue: Promise<unknown> = Promise.resolve();
const captureMs: number[] = [];
function sheetFor(clip: ReturnType<typeof compileClip>): Promise<Buffer | undefined> {
  const job = captureQueue.then(async () => {
    if (!capturer) return undefined;
    const t0 = performance.now();
    try {
      const png = await capturer.contactSheet(clip);
      captureMs.push(performance.now() - t0);
      return png;
    } catch (e) {
      console.log(`  capture failed for ${clip.id}: ${(e as Error).message.split('\n')[0]}`);
      return undefined;
    }
  });
  captureQueue = job.catch(() => undefined);
  return job;
}

interface Row {
  id: string;
  mode: Mode;
  ok: boolean;
  error?: string;
  beats?: number;
  plannerLatencyMs?: number;
  decisionLatencyMs?: number;
  latencyMs?: number;
  costUsd?: number;        // planner + director
  judgeCostUsd?: number;
  escalatedBeats?: number;
  gold?: GoldScore;
  tier1Pass?: number;
  tier1AllPass?: boolean;
  hardFail?: boolean;
  failedChecks?: string[];
  tier2Goodness?: number;
  beatAdherence?: number;
  reward12?: number;
  tier3?: { rubric: number; reward123: number; scores: Record<string, number> };
  sheetSource?: string;
  clipId?: string;
  picks?: string[];
}

const judgeCache = new Map<string, Promise<HumanoidJudgeDetail>>();
function judgeOnce(decision: SequenceDecision, tier3: boolean) {
  const clip = compileClip(decision);
  const key = `${clip.id}|${JSON.stringify(decision.plan.beats)}|${tier3}`;
  let p = judgeCache.get(key);
  if (!p) {
    p = (async () => {
      const trace = sampleTrace(clip, recommendedSampleCount(clip));
      const sheetPng = hasKey ? await sheetFor(clip) : undefined;
      const r = await judgeHumanoid({ clip, trace, decision, sheetPng, poseLibrary: POSE_LIBRARY }, { tier2: hasKey, tier3: hasKey && tier3 && !overBudget() });
      spend += r.costUsd;
      for (const e of r.errors) console.log(`  judge ${e.tier} (${decision.prompt}): ${e.message}`);
      return r;
    })();
    judgeCache.set(key, p);
    return { clip, p, cached: false };
  }
  return { clip, p, cached: true };
}

const picksOf = (d: SequenceDecision) =>
  d.beats.map((b) => `${b.beatIndex}: ${Object.entries(b.poses).filter(([p, v]) => v !== ({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' } as Record<string, string>)[p]).map(([p, v]) => `${p}=${v}`).join(' ') || '(rest)'} | ${b.root} ${b.tempo} ${b.easing} hold=${b.hold}`);

async function evaluate(c: HumanoidPromptCase, idx: number, mode: Mode, plan: BeatPlan, decision: SequenceDecision, dirLatency: number, dirCost: number, escalated: number): Promise<Row> {
  const { clip, p, cached } = judgeOnce(decision, t3Idx.has(idx));
  const j = await p;
  const hard = j.tier1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name));
  const beatProbs = (j.tier2 ?? []).filter((r) => /^beat_\d+_shows$/.test(r.name)).map((r) => r.probability);
  const m3 = j.tier3 ? meanHumanoidRubric(j.tier3.scores) : undefined;
  const plannerLatencyMs = plan.source === 'llm' ? plan.latencyMs : 0;
  return {
    id: c.id,
    mode,
    ok: true,
    beats: decision.beats.length,
    plannerLatencyMs,
    decisionLatencyMs: dirLatency,
    latencyMs: plannerLatencyMs + dirLatency,
    costUsd: (plan.costUsd ?? 0) + dirCost,
    judgeCostUsd: cached ? 0 : j.costUsd,
    escalatedBeats: escalated,
    gold: scoreGold(decision, c.gold),
    tier1Pass: j.tier1.filter((x) => x.pass).length / j.tier1.length,
    tier1AllPass: j.tier1.every((x) => x.pass),
    hardFail: hard.length > 0,
    failedChecks: j.tier1.filter((x) => !x.pass).map((x) => x.name),
    tier2Goodness: j.tier2 ? humanoidTier2Goodness(j.tier2) : undefined,
    beatAdherence: beatProbs.length ? beatProbs.reduce((a, b) => a + b, 0) / beatProbs.length : undefined,
    reward12: combineHumanoidReward(j.tier1, j.tier2),
    ...(j.tier3 && m3 !== undefined ? { tier3: { rubric: m3, reward123: j.reward, scores: j.tier3.scores } } : {}),
    sheetSource: j.sheetSource,
    clipId: clip.id,
    picks: picksOf(decision),
  };
}

async function runPrompt(c: HumanoidPromptCase, idx: number): Promise<Row[]> {
  const rows: Row[] = [];
  const fail = (mode: Mode, e: unknown): Row => ({ id: c.id, mode, ok: false, error: (e as Error).message });
  if (overBudget()) return activeModes.map((m) => fail(m, new Error('skipped: live spend exceeded budget')));
  // plans
  const rulesPlan = rulesPlanner.planSync(c.prompt);
  let llmPlan: BeatPlan | undefined;
  let planErr: unknown;
  if (activeModes.some((m) => m !== 'rules')) {
    try {
      llmPlan = await llmPlanner.plan(c.prompt);
      spend += llmPlan.costUsd ?? 0;
    } catch (e) {
      planErr = e;
    }
  }
  let s1: SequenceDecision | undefined;
  let s1Err: unknown;
  for (const mode of activeModes) {
    try {
      if (mode === 'rules') {
        const d = rules.decideSync(rulesPlan, POSES);
        rows.push(await evaluate(c, idx, mode, rulesPlan, d, d.latencyMs, 0, 0));
        continue;
      }
      if (!llmPlan) throw planErr ?? new Error('no plan');
      if (mode === 'decisions' || mode === 'decisions+escalation') {
        if (!s1 && !s1Err) {
          try {
            s1 = await decisionsProvider.decide(llmPlan, POSES);
            spend += s1.costUsd ?? 0;
          } catch (e) {
            s1Err = e;
          }
        }
        if (!s1) throw s1Err;
        if (mode === 'decisions') {
          rows.push(await evaluate(c, idx, mode, llmPlan, s1, s1.latencyMs, s1.costUsd ?? 0, 0));
        } else {
          const fixed = s1;
          const router = new HumanoidRouter({ primary: { name: 'decisions', decide: async () => fixed }, escalation: llm, tau: TAU });
          const d = await router.decide(llmPlan, POSES);
          spend += (d.costUsd ?? 0) - (s1.costUsd ?? 0);
          const esc = (d.raw as HumanoidRouterRaw).escalatedBeats.length;
          rows.push(await evaluate(c, idx, mode, llmPlan, d, d.latencyMs, d.costUsd ?? 0, esc));
        }
      } else {
        const d = await llm.decide(llmPlan, POSES);
        spend += d.costUsd ?? 0;
        rows.push(await evaluate(c, idx, mode, llmPlan, d, d.latencyMs, d.costUsd ?? 0, d.beats.length));
      }
    } catch (e) {
      rows.push(fail(mode, e));
    }
  }
  const r = rows.map((x) => `${x.mode}:${x.ok ? x.reward12?.toFixed(2) : 'ERR'}`).join(' ');
  console.log(`[${idx + 1}/${cases.length}] ${c.id.padEnd(26)} ${r}  (spend ~$${spend.toFixed(3)})`);
  return rows;
}

const t0 = performance.now();
const all = (await pool(cases, concurrency, runPrompt)).flat();
await capturer?.close();
const wallS = (performance.now() - t0) / 1000;

// ---------- summarize ----------
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
const num = (x: number | undefined): x is number => typeof x === 'number' && Number.isFinite(x);
const CHECKS = ['floor_penetration', 'limb_through_body', 'bone_length_stability', 'feet_grounded', 'foot_sliding', 'balance', 'smoothness', 'timing'];

function summarize(mode: Mode) {
  const rows = all.filter((r) => r.mode === mode);
  const ok = rows.filter((r) => r.ok);
  const lat = ok.map((r) => r.latencyMs!).filter(num);
  const dlat = ok.map((r) => r.decisionLatencyMs!).filter(num);
  const golds = ok.map((r) => r.gold!).filter(Boolean);
  const t3 = ok.filter((r) => r.tier3);
  const beats = ok.reduce((a, r) => a + (r.beats ?? 0), 0);
  const perCheck: Record<string, number> = {};
  for (const c of CHECKS) perCheck[c] = ok.length ? ok.filter((r) => !r.failedChecks!.includes(c)).length / ok.length : 0;
  return {
    mode,
    n: ok.length,
    errors: rows.length - ok.length,
    p50LatencyMs: lat.length ? percentile(lat, 50) : 0,
    p95LatencyMs: lat.length ? percentile(lat, 95) : 0,
    p50DecisionMs: dlat.length ? percentile(dlat, 50) : 0,
    p95DecisionMs: dlat.length ? percentile(dlat, 95) : 0,
    costPerPromptUsd: mean(ok.map((r) => r.costUsd ?? 0)) ?? 0,
    costPer1kUsd: (mean(ok.map((r) => r.costUsd ?? 0)) ?? 0) * 1000,
    escalationRate: mode === 'decisions+escalation' ? (beats ? ok.reduce((a, r) => a + (r.escalatedBeats ?? 0), 0) / beats : 0) : mode === 'llm' ? 1 : 0,
    goldHitRate: golds.length ? golds.reduce((a, g) => a + g.mustHits, 0) / Math.max(1, golds.reduce((a, g) => a + g.mustTotal, 0)) : 0,
    goldViolations: golds.reduce((a, g) => a + g.violations, 0),
    goldNotTotal: golds.reduce((a, g) => a + g.notTotal, 0),
    goldFullyCorrect: golds.filter((g) => g.mustHits === g.mustTotal && g.violations === 0).length,
    goldAgreement: goldAgreement(golds),
    beatsInRange: golds.filter((g) => g.beatsInRange).length,
    tier1PassRate: mean(ok.map((r) => r.tier1Pass!)) ?? 0,
    tier1AllPassRate: ok.length ? ok.filter((r) => r.tier1AllPass).length / ok.length : 0,
    hardFailRate: ok.length ? ok.filter((r) => r.hardFail).length / ok.length : 0,
    perCheck,
    tier2Goodness: mean(ok.map((r) => r.tier2Goodness).filter(num)) ?? null,
    beatAdherence: mean(ok.map((r) => r.beatAdherence).filter(num)) ?? null,
    meanReward: mean(ok.map((r) => r.reward12!).filter(num)) ?? 0,
    tier3: {
      n: t3.length,
      meanRubric: mean(t3.map((r) => r.tier3!.rubric)) ?? null,
      meanReward123: mean(t3.map((r) => r.tier3!.reward123)) ?? null,
      meanReward12: mean(t3.map((r) => r.reward12!)) ?? null,
    },
    sheetSources: Object.fromEntries([...new Set(ok.map((r) => r.sheetSource ?? 'none'))].map((s) => [s, ok.filter((r) => (r.sheetSource ?? 'none') === s).length])),
    judgeCostUsd: ok.reduce((a, r) => a + (r.judgeCostUsd ?? 0), 0),
  };
}
const summaries = activeModes.map(summarize);
// ---------- write ----------
const LABEL: Record<Mode, string> = {
  rules: 'Rules (System 0)',
  decisions: 'Decisions API (System 1, no escalation)',
  'decisions+escalation': `Decisions + LLM escalation (tau ${TAU})`,
  llm: 'LLM only (gpt-5.5)',
};
const pct = (x: number | null | undefined) => (x === null || x === undefined ? '-' : `${Math.round(x * 100)}%`);
const f2 = (x: number | null | undefined) => (x === null || x === undefined ? '-' : x.toFixed(2));
const msS = (x: number) => (x < 1 ? '<1 ms' : `${Math.round(x)} ms`);
const usd = (x: number) => (x === 0 ? '$0' : `$${x < 0.01 ? x.toFixed(5) : x.toFixed(4)}`);

const md: string[] = [];
md.push(`# Humanoid benchmark (${new Date().toISOString()})`, '');
md.push(
  `${cases.length} gold-labelled prompts from \`data/humanoid-prompts.json\`, ${activeModes.length} modes. The LLM plan (gpt-5.5, reasoning none) is made once per prompt and shared by every LLM-planned mode; ` +
    `rules mode uses the rules planner. Decisions = one Decisions API call per prompt with beat confidence = min over the pose and root slots (\`POSE_SLOTS\`); ` +
    `escalation re-decides beats below tau ${TAU} with gpt-5.5 in one call, on top of the same Decisions answer. No bandit. ` +
    `Judge: dense trace (30 samples/s) -> Tier 1 checks; 3x3 contact sheet from headless Chrome (${capturer ? `median ${Math.round(percentile(captureMs, 50) || 0)} ms per sheet` : 'unavailable, stick-figure fallback'}) -> Tier 2 Decisions predicates; Tier 3 gpt-5.5 rubric on ${t3Idx.size} prompts per mode (same prompts for every mode). ` +
    `Requests ran ${concurrency} prompts at a time; wall time ${wallS.toFixed(0)} s. Costs are estimates from token usage x price constants.`,
  '',
);
md.push('## Headline', '');
md.push('| Mode | Planner + decision P50 / P95 | Cost / prompt | Gold hit rate | Gold violations | Prompts fully correct | Tier 1 pass | Hard-fail rate | Tier 2 goodness | Per-beat adherence | Reward (T1+T2) | T3 rubric (n) |');
md.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const s of summaries) {
  md.push(
    `| ${LABEL[s.mode]}${s.errors ? ` (${s.errors} errors)` : ''} | ${msS(s.p50LatencyMs)} / ${msS(s.p95LatencyMs)} | ${usd(s.costPerPromptUsd)} | ${pct(s.goldHitRate)} | ${s.goldViolations}/${s.goldNotTotal} | ${s.goldFullyCorrect}/${s.n} | ${pct(s.tier1PassRate)} | ${pct(s.hardFailRate)} | ${f2(s.tier2Goodness)} | ${f2(s.beatAdherence)} | ${f2(s.meanReward)} | ${f2(s.tier3.meanRubric)} (${s.tier3.n}) |`,
  );
}
md.push('', 'Latency = planner + director wall time (the rules planner is <1 ms; LLM-planned modes include the shared plan\'s latency). Cost = planner + director, judge excluded.', '');
md.push('## Director only', '');
md.push('| Mode | Decision P50 / P95 | Escalated beats | Tier 1 all-pass | Reward w/ T3 (sample) | Reward T1+T2 on the same sample | Judge cost | Sheets |');
md.push('|---|---|---|---|---|---|---|---|');
for (const s of summaries) {
  md.push(`| ${LABEL[s.mode]} | ${msS(s.p50DecisionMs)} / ${msS(s.p95DecisionMs)} | ${pct(s.escalationRate)} | ${pct(s.tier1AllPassRate)} | ${f2(s.tier3.meanReward123)} | ${f2(s.tier3.meanReward12)} | $${s.judgeCostUsd.toFixed(3)} | ${Object.entries(s.sheetSources).map(([k, v]) => `${k} ${v}`).join(', ')} |`);
}
md.push('', '## Tier 1 pass rate per check', '');
md.push(`| Mode | ${CHECKS.join(' | ')} |`, `|---|${CHECKS.map(() => '---').join('|')}|`);
for (const s of summaries) md.push(`| ${LABEL[s.mode]} | ${CHECKS.map((c) => pct(s.perCheck[c])).join(' | ')} |`);
md.push('', `Hard checks (cap the reward at 0.5): ${HUMANOID_HARD_CHECKS.join(', ')}.`, '');
md.push('## Per prompt (reward T1+T2; * = Tier 3 sampled; ! = hard fail)', '');
md.push(`| id | ${activeModes.join(' | ')} |`, `|---|${activeModes.map(() => '---').join('|')}|`);
cases.forEach((c, i) => {
  const cells = activeModes.map((m) => {
    const r = all.find((x) => x.id === c.id && x.mode === m);
    if (!r?.ok) return 'ERR';
    const g = r.gold!;
    return `${f2(r.reward12)}${r.hardFail ? '!' : ''} (gold ${g.mustHits}/${g.mustTotal}${g.violations ? ` ✗${g.violations}` : ''})`;
  });
  md.push(`| ${c.id}${t3Idx.has(i) ? '*' : ''} | ${cells.join(' | ')} |`);
});
const errs = all.filter((r) => !r.ok);
if (errs.length) md.push('', '## Errors', '', ...errs.map((r) => `- ${r.id} / ${r.mode}: ${r.error}`));
md.push('', '## Caveats', '');
md.push(
  '- Gold labels and the rules baseline were written together, so the rules row is optimistic on gold.',
  '- Tier 3 runs on a small sample; differences of a few tenths of a rubric point are noise.',
  '- Tier 2 and Tier 3 see a 9-tile contact sheet, not the motion, so timing and smoothness are judged mostly by Tier 1.',
  '- Identical clips (e.g. decisions vs decisions+escalation when nothing escalated) share one judge result; its judge cost is counted on the first mode that judged it.',
  '- Latencies were measured with several prompts in flight at once and include network time.',
);

const liveSpend = spend;
mkdirSync('out', { recursive: true });
mkdirSync('docs', { recursive: true });
writeFileSync(
  'out/humanoid-bench.json',
  JSON.stringify({ ts: new Date().toISOString(), prompts: cases.length, tau: TAU, tier3PerMode: t3Idx.size, concurrency, estimatedSpendUsd: liveSpend, modes: summaries, rows: all }, null, 2),
);
writeFileSync('out/humanoid-bench.md', md.join('\n') + '\n');
copyFileSync('out/humanoid-bench.md', 'docs/humanoid-bench.md');
console.log(`\n${md.slice(0, 4 + summaries.length + 4).join('\n')}\n`);
console.log(`live spend ~$${liveSpend.toFixed(3)} (estimate); wrote out/humanoid-bench.{json,md} and docs/humanoid-bench.md`);
