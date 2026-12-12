// Live comparison of humanoid directors on gold-labelled prompts from data/humanoid-prompts.json.
// Every mode decides on the SAME LLM-planned beats per prompt, so differences are due to the director alone.
// Modes: Decisions single-call, Decisions sequential (one call per beat), rules, LLM-only, router (single + escalation).
// Also: rules planner + rules director end to end (no network), planner beat-count agreement.
// Usage: npx tsx scripts/humanoid-probe.ts [--all] [--limit N] [--tau 0.5]
// Writes out/humanoid-probe.json, out/humanoid-probe.md and docs/probes/humanoid-direct.md.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  BEAT_SLOTS,
  CANONICAL_POSE_OPTIONS,
  HumanoidDecisionsProvider,
  HumanoidLlmProvider,
  HumanoidRouter,
  HumanoidRulesProvider,
  LlmPlanner,
  POSE_SLOTS,
  RulesPlanner,
  scoreGold,
  type GoldScore,
  type HumanoidDecisionsRaw,
  type HumanoidDirector,
  type HumanoidPromptCase,
  type HumanoidRouterRaw,
} from '../src/humanoid/direct/index.js';
import type { BeatPlan, SequenceDecision } from '../src/humanoid/types.js';

if (process.env.OPENAI_API_KEY === undefined && existsSync('.env')) process.loadEnvFile('.env');

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const val = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const TAU = Number(val('--tau') ?? 0.5);
const BUDGET = 1.0;

const DEFAULT_IDS = [
  'greet-wave', 'greet-left-wave', 'greet-wave-bow', 'emo-tired', 'emo-excited', 'emo-angry', 'emo-nervous', 'sport-goal',
  'sport-lunge', 'everyday-kneel', 'everyday-pickup', 'multi-surprise-celebrate', 'multi-search', 'multi-five',
  'tricky-no-feet', 'tricky-slow-bow', 'tricky-left-point',
];

const data = JSON.parse(readFileSync('data/humanoid-prompts.json', 'utf8')) as { prompts: HumanoidPromptCase[] };
let cases = flag('--all') ? data.prompts : DEFAULT_IDS.map((id) => data.prompts.find((p) => p.id === id)!).filter(Boolean);
if (val('--limit')) cases = cases.slice(0, Number(val('--limit')));

const MODES = ['decisions_single', 'decisions_sequential', 'rules', 'llm_only', 'router'] as const;
type Mode = (typeof MODES)[number];

interface ModeRun {
  latencyMs: number;
  costUsd: number;
  inputTokens: number;
  confidence: number;
  score: GoldScore;
  picks: string[];
  slots: Record<string, string>; // b{i}__{slot} -> value
  escalatedBeats?: number[];
  error?: string;
}
interface CaseResult {
  id: string;
  category: string;
  prompt: string;
  plan: { beats: { phrase: string; emotion?: string }[]; latencyMs: number; costUsd: number };
  rulesPlanBeats: string[];
  llmPlanInRange: boolean;
  rulesPlanInRange: boolean;
  rulesE2E: GoldScore;
  modes: Partial<Record<Mode, ModeRun>>;
  confidences?: Record<string, number>;
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
const fmtMs = (x: number) => (Number.isNaN(x) ? '-' : x < 1 ? '<1' : x.toFixed(0));
const pctStr = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(0)}%` : '-');

function picksOf(d: SequenceDecision): string[] {
  return d.beats.map(
    (b) => `${b.beatIndex}: ${Object.entries(b.poses).filter(([p, v]) => v !== { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' }[p]).map(([p, v]) => `${p}=${v}`).join(' ') || '(rest)'} | root=${b.root} ${b.tempo} ${b.easing} hold=${b.hold}`,
  );
}

function slotsOf(d: SequenceDecision): Record<string, string> {
  const out: Record<string, string> = {};
  for (const b of d.beats) {
    for (const [p, v] of Object.entries(b.poses)) out[`b${b.beatIndex}__${p}`] = v;
    out[`b${b.beatIndex}__root`] = b.root;
    out[`b${b.beatIndex}__tempo`] = b.tempo;
    out[`b${b.beatIndex}__easing`] = b.easing;
    out[`b${b.beatIndex}__hold`] = b.hold;
  }
  return out;
}

/** Fraction of slots (pose+root, or style) where mode a and b picked the same value. */
function agreement(a: ModeRun | undefined, b: ModeRun | undefined, style: boolean): [number, number] {
  if (!a || !b) return [0, 0];
  let same = 0;
  let n = 0;
  for (const [k, v] of Object.entries(a.slots)) {
    const isStyle = /__(tempo|easing|hold)$/.test(k);
    if (isStyle !== style || !(k in b.slots)) continue;
    n++;
    if (b.slots[k] === v) same++;
  }
  return [same, n];
}

class Precomputed implements HumanoidDirector {
  name = 'precomputed';
  constructor(private d: SequenceDecision) {}
  async decide() { return this.d; }
}

async function main() {
  const planner = new LlmPlanner();
  const rulesPlanner = new RulesPlanner();
  const single = new HumanoidDecisionsProvider({ cacheSize: 0 });
  const sequential = new HumanoidDecisionsProvider({ mode: 'sequential', cacheSize: 0 });
  const rules = new HumanoidRulesProvider();
  const llm = new HumanoidLlmProvider();
  const poses = CANONICAL_POSE_OPTIONS;

  const results: CaseResult[] = [];
  let spend = 0;
  console.log(`Probing ${cases.length} prompts, tau=${TAU}`);
  for (const c of cases) {
    if (spend > BUDGET) {
      console.log(`Budget $${BUDGET} reached, stopping`);
      break;
    }
    const plan: BeatPlan = await planner.plan(c.prompt);
    spend += plan.costUsd ?? 0;
    const rp = rulesPlanner.planSync(c.prompt);
    const res: CaseResult = {
      id: c.id,
      category: c.category,
      prompt: c.prompt,
      plan: { beats: plan.beats.map(({ phrase, emotion }) => ({ phrase, emotion })), latencyMs: plan.latencyMs, costUsd: plan.costUsd ?? 0 },
      rulesPlanBeats: rp.beats.map((b) => b.phrase),
      llmPlanInRange: plan.beats.length >= c.gold.beatsRange[0] && plan.beats.length <= c.gold.beatsRange[1],
      rulesPlanInRange: rp.beats.length >= c.gold.beatsRange[0] && rp.beats.length <= c.gold.beatsRange[1],
      rulesE2E: scoreGold(rules.decideSync(rp, poses), c.gold),
      modes: {},
    };
    const record = (m: Mode, d: SequenceDecision, extra: Partial<ModeRun> = {}) => {
      res.modes[m] = {
        latencyMs: d.latencyMs,
        costUsd: d.costUsd ?? 0,
        inputTokens: d.inputTokens ?? 0,
        confidence: d.confidence,
        score: scoreGold(d, c.gold),
        picks: picksOf(d),
        slots: slotsOf(d),
        ...extra,
      };
      spend += d.costUsd ?? 0;
    };
    const attempt = async (m: Mode, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        console.log(`  ${m} failed: ${(e as Error).message}`);
      }
    };

    let singleD: SequenceDecision | undefined;
    await attempt('decisions_single', async () => {
      singleD = await single.decide(plan, poses);
      record('decisions_single', singleD);
      res.confidences = (singleD.raw as HumanoidDecisionsRaw).confidences;
    });
    await attempt('decisions_sequential', async () => record('decisions_sequential', await sequential.decide(plan, poses)));
    record('rules', rules.decideSync(plan, poses));
    await attempt('llm_only', async () => record('llm_only', await llm.decide(plan, poses)));
    if (singleD) {
      await attempt('router', async () => {
        const router = new HumanoidRouter({ primary: new Precomputed(singleD!), escalation: llm, tau: TAU });
        const d = await router.decide(plan, poses);
        record('router', d, { escalatedBeats: (d.raw as HumanoidRouterRaw).escalatedBeats });
      });
    }
    results.push(res);
    const line = MODES.map((m) => {
      const r = res.modes[m];
      return r ? `${m}=${r.score.mustHits}/${r.score.mustTotal}${r.score.violations ? ` !${r.score.violations}` : ''}` : `${m}=ERR`;
    }).join(' ');
    console.log(`${c.id} [${plan.beats.length} beats] ${line}  spend=$${spend.toFixed(4)}`);
  }

  // ---------- Aggregate ----------
  interface Agg {
    mode: string;
    n: number;
    mustHits: number;
    mustTotal: number;
    violations: number;
    notTotal: number;
    tempoOk: number;
    tempoTotal: number;
    perfect: number;
    p50: number;
    p95: number;
    costTotal: number;
    costPerPrompt: number;
    meanConfidence: number;
    escalatedBeats?: number;
    totalBeats?: number;
    escalatedPrompts?: number;
  }
  const isPerfect = (s: GoldScore) => s.mustHits === s.mustTotal && s.violations === 0 && s.tempoOk !== false;
  const aggregate = (mode: string, runs: ModeRun[] | GoldScore[], withRuns: boolean): Agg => {
    const scores = withRuns ? (runs as ModeRun[]).map((r) => r.score) : (runs as GoldScore[]);
    const mr = withRuns ? (runs as ModeRun[]) : [];
    const a: Agg = {
      mode,
      n: scores.length,
      mustHits: scores.reduce((s, x) => s + x.mustHits, 0),
      mustTotal: scores.reduce((s, x) => s + x.mustTotal, 0),
      violations: scores.reduce((s, x) => s + x.violations, 0),
      notTotal: scores.reduce((s, x) => s + x.notTotal, 0),
      tempoOk: scores.filter((x) => x.tempoOk === true).length,
      tempoTotal: scores.filter((x) => x.tempoOk !== undefined).length,
      perfect: scores.filter(isPerfect).length,
      p50: pct(mr.map((r) => r.latencyMs), 50),
      p95: pct(mr.map((r) => r.latencyMs), 95),
      costTotal: mr.reduce((s, r) => s + r.costUsd, 0),
      costPerPrompt: mr.length ? mr.reduce((s, r) => s + r.costUsd, 0) / mr.length : 0,
      meanConfidence: mr.length ? mr.reduce((s, r) => s + r.confidence, 0) / mr.length : NaN,
    };
    if (mode === 'router') {
      a.escalatedBeats = mr.reduce((s, r) => s + (r.escalatedBeats?.length ?? 0), 0);
      a.totalBeats = results.filter((r) => r.modes.router).reduce((s, r) => s + r.plan.beats.length, 0);
      a.escalatedPrompts = mr.filter((r) => (r.escalatedBeats?.length ?? 0) > 0).length;
    }
    return a;
  };
  const aggs: Agg[] = MODES.map((m) => aggregate(m, results.map((r) => r.modes[m]).filter((x): x is ModeRun => !!x), true));
  aggs.push(aggregate('rules_planner+rules', results.map((r) => r.rulesE2E), false));

  // Hypothetical per-beat escalation rate from single-call confidences, by tau and slot set.
  const taus = [0.3, 0.4, 0.5, 0.6, 0.7];
  const slotSets = { all9: BEAT_SLOTS as readonly string[], poses_root: POSE_SLOTS as readonly string[] };
  const escTable: { slots: string; tau: number; rate: number }[] = [];
  const beatConfs: Record<string, number[]> = { all9: [], poses_root: [] };
  for (const r of results) {
    if (!r.confidences) continue;
    for (let i = 0; i < r.plan.beats.length; i++) {
      for (const [k, slots] of Object.entries(slotSets)) {
        beatConfs[k].push(Math.min(...slots.map((s) => r.confidences![`b${i}__${s}`] ?? 0)));
      }
    }
  }
  for (const [k, cs] of Object.entries(beatConfs)) for (const t of taus) escTable.push({ slots: k, tau: t, rate: cs.filter((c) => c < t).length / Math.max(1, cs.length) });
  // Which slot is most often the beat's minimum (the escalation driver)?
  const minSlotCounts: Record<string, number> = {};
  const slotMeanConf: Record<string, number[]> = {};
  for (const r of results) {
    if (!r.confidences) continue;
    for (let i = 0; i < r.plan.beats.length; i++) {
      let best = '';
      let bc = Infinity;
      for (const s of BEAT_SLOTS) {
        const v = r.confidences[`b${i}__${s}`] ?? 0;
        (slotMeanConf[s] ??= []).push(v);
        if (v < bc) { bc = v; best = s; }
      }
      minSlotCounts[best] = (minSlotCounts[best] ?? 0) + 1;
    }
  }

  const planAgg = {
    llmInRange: results.filter((r) => r.llmPlanInRange).length,
    rulesInRange: results.filter((r) => r.rulesPlanInRange).length,
    n: results.length,
    llmP50: pct(results.map((r) => r.plan.latencyMs), 50),
    llmP95: pct(results.map((r) => r.plan.latencyMs), 95),
    llmCost: results.reduce((s, r) => s + r.plan.costUsd, 0),
  };

  const ts = new Date().toISOString();
  mkdirSync('out', { recursive: true });
  writeFileSync('out/humanoid-probe.json', JSON.stringify({ ts, tau: TAU, spend, planAgg, aggs, escTable, minSlotCounts, results }, null, 2));

  // ---------- Markdown ----------
  const L: string[] = [];
  L.push(`# Humanoid director probe (${ts})`, '');
  L.push(
    `${results.length} gold-labelled prompts from \`data/humanoid-prompts.json\`. Each prompt is planned once by the LLM planner ` +
      `(gpt-5.5, reasoning none); every director then decides on the same beats. Pose options: the canonical names with short ` +
      `descriptions (\`src/humanoid/direct/canonical-poses.ts\`). Router tau = ${TAU} per beat, beat confidence = min over all 9 slots. ` +
      `Total live spend ~$${spend.toFixed(3)} (estimates: Decisions $0.10/1M input, gpt-5.5 $1.25/$10 per 1M).`,
    '',
  );
  L.push('## Directors', '');
  L.push('| Mode | mustInclude hit rate | mustNotInclude violations | tempo gold | prompts fully correct | P50 / P95 latency (ms) | cost / prompt | mean seq. confidence |');
  L.push('|---|---|---|---|---|---|---|---|');
  for (const a of aggs) {
    const lat = a.mode === 'rules_planner+rules' ? '<1 / <1 (no network, own plan)' : `${fmtMs(a.p50)} / ${fmtMs(a.p95)}`;
    const cost = a.mode === 'rules_planner+rules' || a.mode === 'rules' ? '$0' : `$${a.costPerPrompt.toFixed(5)}`;
    L.push(
      `| ${a.mode}${a.mode === 'router' ? ` (${a.escalatedBeats}/${a.totalBeats} beats, ${a.escalatedPrompts}/${a.n} prompts escalated)` : ''} | ` +
        `${pctStr(a.mustHits, a.mustTotal)} (${a.mustHits}/${a.mustTotal}) | ${a.violations}/${a.notTotal} | ${a.tempoOk}/${a.tempoTotal} | ` +
        `${a.perfect}/${a.n} | ${lat} | ${cost} | ${Number.isNaN(a.meanConfidence) ? '-' : a.meanConfidence.toFixed(2)} |`,
    );
  }
  L.push('', 'Latency is the director only (planner excluded). Router latency = Decisions single call + LLM escalation when it fires.', '');
  L.push('## Slot agreement with LLM-only (gpt-5.5) picks', '');
  L.push('Gold only checks the key picks; this compares every slot against the LLM-only director as a reference (not ground truth).', '');
  L.push('| Mode | pose+root slots | style slots (tempo/easing/hold) |', '|---|---|---|');
  const agreeRows: Record<string, { pose: [number, number]; style: [number, number] }> = {};
  for (const m of MODES.filter((m) => m !== 'llm_only')) {
    const sum = (style: boolean) => results.reduce<[number, number]>((acc, r) => { const [a, n] = agreement(r.modes[m], r.modes.llm_only, style); return [acc[0] + a, acc[1] + n]; }, [0, 0]);
    agreeRows[m] = { pose: sum(false), style: sum(true) };
    L.push(`| ${m} | ${pctStr(...agreeRows[m].pose)} (${agreeRows[m].pose.join('/')}) | ${pctStr(...agreeRows[m].style)} (${agreeRows[m].style.join('/')}) |`);
  }
  const ss = results.reduce<[number, number]>((acc, r) => { const [a, n] = agreement(r.modes.decisions_single, r.modes.decisions_sequential, false); return [acc[0] + a, acc[1] + n]; }, [0, 0]);
  L.push('', `Single-call vs sequential Decisions, pose+root slot agreement: ${pctStr(...ss)} (${ss.join('/')}).`, '');
  L.push('## Planner', '');
  L.push(`| Planner | beat count within gold range | P50 / P95 latency (ms) | cost / prompt |`, '|---|---|---|---|');
  L.push(`| LLM (gpt-5.5) | ${planAgg.llmInRange}/${planAgg.n} | ${fmtMs(planAgg.llmP50)} / ${fmtMs(planAgg.llmP95)} | $${(planAgg.llmCost / Math.max(1, planAgg.n)).toFixed(5)} |`);
  L.push(`| Rules | ${planAgg.rulesInRange}/${planAgg.n} | <1 | $0 |`, '');
  L.push('## Escalation rate vs tau (from single-call API confidences)', '');
  L.push(`| Slots counted | ${taus.map((t) => `tau ${t}`).join(' | ')} |`, `|---|${taus.map(() => '---').join('|')}|`);
  for (const k of Object.keys(slotSets)) L.push(`| ${k} | ${taus.map((t) => `${(100 * escTable.find((e) => e.slots === k && e.tau === t)!.rate).toFixed(0)}%`).join(' | ')} |`);
  L.push('', `Slot that is the beat's minimum confidence (count of beats): ${Object.entries(minSlotCounts).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(', ')}.`);
  const mean = (xs: number[] = []) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  L.push(`Mean API confidence per slot: ${BEAT_SLOTS.map((s) => `${s} ${mean(slotMeanConf[s]).toFixed(2)}`).join(', ')}.`, '');
  L.push('## Per prompt (mustInclude hits / total, ! = mustNotInclude violations)', '');
  L.push(`| id | beats (LLM plan) | ${MODES.join(' | ')} | rules e2e |`, `|---|---|${MODES.map(() => '---').join('|')}|---|`);
  for (const r of results) {
    const cell = (s?: GoldScore) => (s ? `${s.mustHits}/${s.mustTotal}${s.violations ? ` !${s.violations}` : ''}${s.tempoOk === false ? ' t' : ''}` : 'ERR');
    L.push(`| ${r.id} | ${r.plan.beats.length} | ${MODES.map((m) => cell(r.modes[m]?.score)).join(' | ')} | ${cell(r.rulesE2E)} |`);
  }
  L.push('', '`t` = tempo gold missed.', '', '## Misses (single-call Decisions vs LLM-only)', '');
  for (const r of results) {
    const s = r.modes.decisions_single?.score;
    const l = r.modes.llm_only?.score;
    if (!s || !l) continue;
    if (s.missed.length || s.violated.length || l.missed.length || l.violated.length) {
      L.push(`- **${r.id}** "${r.prompt}" -> beats: ${r.plan.beats.map((b) => b.phrase).join(' / ')}`);
      if (s.missed.length || s.violated.length) L.push(`  - decisions missed ${JSON.stringify(s.missed.map((g) => `${g.beat ?? 'any'}:${g.part}:${g.anyOf.join('|')}`))} violated ${JSON.stringify(s.violated.map((g) => `${g.part}:${g.anyOf.join('|')}`))}; picks: ${r.modes.decisions_single!.picks.join(' ; ')}`);
      if (l.missed.length || l.violated.length) L.push(`  - llm missed ${JSON.stringify(l.missed.map((g) => `${g.beat ?? 'any'}:${g.part}:${g.anyOf.join('|')}`))} violated ${JSON.stringify(l.violated.map((g) => `${g.part}:${g.anyOf.join('|')}`))}; picks: ${r.modes.llm_only!.picks.join(' ; ')}`);
    }
  }
  L.push('', '## Caveats', '');
  L.push(
    '- Small sample; gold labels and the rules baseline were written by the same author at the same time, so the rules row is optimistic.',
    '- Beat-specific gold picks assume the planner splits the prompt the way the gold expects; a different split counts as a miss for every director equally.',
    '- Costs are estimates from token usage x price constants, not billed amounts.',
  );
  const md = L.join('\n') + '\n';
  writeFileSync('out/humanoid-probe.md', md);
  mkdirSync('docs/probes', { recursive: true });
  copyFileSync('out/humanoid-probe.md', 'docs/probes/humanoid-direct.md');
  console.log('\n' + md);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
