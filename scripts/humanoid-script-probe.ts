// Director's-script probe: gold scores (data/humanoid-prompts.json, 43 prompts) for the phrase planner vs the script
// planner, plus the script path's body-part mask variants on the SAME script, cost and latency.
//
// Per prompt:
//   phrases        LlmPlanner -> HumanoidDecisionsProvider (mask questions)            [no router: System 1 only]
//   script         ScriptWriter -> ScriptDirector(Decisions, scriptMask derive, repair)  [no router]
//   script_norep   same script, Decisions derive, no repair
//   script_hybrid  same script, Decisions hybrid mask (subtle directions asked), no repair
//   script_ask     same script, Decisions ask mask (5 predicates + hand, with directions), no repair
// Gold is scored on the RENDERED poses (resolvePoses); "2arm" = beats whose rendered pose has the same one-hand-able
// gesture on both arms although the phrase names neither both hands nor arms (as in scripts/humanoid-mask-probe.ts).
// Usage: npx tsx scripts/humanoid-script-probe.ts [--limit N] [--concurrency 3]
// Writes out/humanoid-script-probe.json and .md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  HumanoidDecisionsProvider, LlmPlanner, POSE_SLOTS, ScriptDirector, ScriptWriter, phraseNamesPart, scoreGold,
  type GoldScore, type HumanoidPromptCase, type ScriptMaskMode,
} from '../src/humanoid/direct/index.js';
import { poseMeta, resolvePoses } from '../src/humanoid/index.js';
import type { BeatPlan, SequenceDecision } from '../src/humanoid/types.js';

if (process.env.OPENAI_API_KEY === undefined && existsSync('.env')) process.loadEnvFile('.env');
const args = process.argv.slice(2);
const val = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const BUDGET = 0.8;

const data = JSON.parse(readFileSync('data/humanoid-prompts.json', 'utf8')) as { prompts: HumanoidPromptCase[] };
let cases = data.prompts;
if (val('--limit')) cases = cases.slice(0, Number(val('--limit')));
const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));

const MODES = ['phrases', 'script', 'script_norep', 'script_hybrid', 'script_ask'] as const;
type Mode = (typeof MODES)[number];
interface Run {
  score: GoldScore; twoArm: number; d: SequenceDecision;
  plannerMs: number; directorMs: number; e2eMs: number; costUsd: number;
  plannerIn?: number; plannerOut?: number; decisionsIn: number; questions?: number; repaired?: number; repairAccepted?: boolean;
}

const ARM_GESTURES = new Set(['wave', 'raise_overhead', 'point_forward', 'reach_forward', 'beckon', 'salute', 'arm_out_side', 'fist_pump', 'hand_to_ear']);
function twoArmGestures(d: SequenceDecision): number {
  const eff = resolvePoses(d.beats);
  return d.plan.beats.filter((b, i) => {
    const e = eff[i];
    const text = `${b.phrase} ${d.plan.script?.beats[i]?.action ?? ''}`;
    const both = phraseNamesPart(text, 'left_arm') && phraseNamesPart(text, 'right_arm');
    return e && !both && e.left_arm === e.right_arm && ARM_GESTURES.has(e.left_arm);
  }).length;
}
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] : NaN;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

async function pool<T>(xs: T[], n: number, fn: (x: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (next < xs.length) { const i = next++; await fn(xs[i], i); } }));
}

async function main() {
  const dec = (scriptMask: ScriptMaskMode = 'derive') => new HumanoidDecisionsProvider({ confidenceSlots: POSE_SLOTS, cacheSize: 0, scriptMask });
  const phrasesDec = dec();
  const derive = dec('derive');
  const hybrid = dec('hybrid');
  const ask = dec('ask');
  const planner = new LlmPlanner();
  let spend = 0;
  const results: { id: string; prompt: string; runs: Partial<Record<Mode, Run>>; script?: unknown }[] = [];
  await pool(cases, Number(val('--concurrency') ?? 3), async (c) => {
    if (spend > BUDGET) return;
    const runs: Partial<Record<Mode, Run>> = {};
    const rec = (m: Mode, plan: BeatPlan, d: SequenceDecision, e2eMs: number, extra: Partial<Run> = {}) => {
      const raw = d.raw as { questionCount?: number; repair?: { requests: unknown[]; accepted: boolean } } | undefined;
      runs[m] = {
        score: scoreGold(d, c.gold), twoArm: twoArmGestures(d), d,
        plannerMs: plan.latencyMs, directorMs: d.latencyMs, e2eMs, costUsd: (plan.costUsd ?? 0) + (d.costUsd ?? 0),
        decisionsIn: d.inputTokens ?? 0,
        ...(raw?.questionCount ? { questions: raw.questionCount } : {}),
        ...(raw?.repair ? { repaired: raw.repair.requests.length, repairAccepted: raw.repair.accepted } : {}),
        ...extra,
      };
      spend += runs[m]!.costUsd;
    };
    try {
      const t0 = performance.now();
      const plan = await planner.plan(c.prompt);
      const d = await phrasesDec.decide(plan, POSES);
      rec('phrases', plan, d, performance.now() - t0);
    } catch (e) { console.log(`  ${c.id} phrases: ${(e as Error).message}`); }
    let scriptPlan: BeatPlan | undefined;
    try {
      const t0 = performance.now();
      const w = new ScriptWriter();
      scriptPlan = await w.plan(c.prompt);
      const usage = { plannerIn: w.last?.inputTokens, plannerOut: w.last?.outputTokens };
      const d = await new ScriptDirector({ decisions: derive, writer: new ScriptWriter() }).decide(scriptPlan, POSES);
      rec('script', scriptPlan, d, performance.now() - t0, usage);
    } catch (e) { console.log(`  ${c.id} script: ${(e as Error).message}`); }
    if (scriptPlan) {
      for (const [m, p] of [['script_norep', derive], ['script_hybrid', hybrid], ['script_ask', ask]] as const) {
        try {
          const d = await p.decide(scriptPlan, POSES);
          rec(m, { ...scriptPlan, latencyMs: 0, costUsd: 0 }, d, d.latencyMs);
        } catch (e) { console.log(`  ${c.id} ${m}: ${(e as Error).message}`); }
      }
    }
    results.push({ id: c.id, prompt: c.prompt, runs, script: runs.script?.d.plan.script });
    console.log(`${c.id}: ${MODES.map((m) => { const x = runs[m]; return x ? `${m}=${x.score.mustHits}/${x.score.mustTotal}${x.score.violations ? `!${x.score.violations}` : ''}${x.twoArm ? ` 2arm${x.twoArm}` : ''}` : `${m}=-`; }).join(' ')}${runs.script?.repaired ? ` repair${runs.script.repaired}${runs.script.repairAccepted ? '+' : '-'}` : ''}  $${spend.toFixed(3)}`);
  });
  results.sort((a, b) => cases.findIndex((c) => c.id === a.id) - cases.findIndex((c) => c.id === b.id));

  const L: string[] = [`# Director's-script probe (${new Date().toISOString()})`, ''];
  L.push(`${results.length} gold prompts (data/humanoid-prompts.json). System 1 only (no router escalation). Gold on RENDERED poses. Spend $${spend.toFixed(3)}.`, '');
  L.push('| Mode | mustInclude hits | mustNotInclude violations | tempo gold | prompts fully correct | two-arm gestures on one-hand beats | beats | questions/request (mean) | decisions input tokens (mean) |', '|---|---|---|---|---|---|---|---|---|');
  const agg: Record<string, unknown> = {};
  for (const m of MODES) {
    const rs = results.map((x) => x.runs[m]).filter((x): x is Run => !!x);
    if (!rs.length) continue;
    const hits = rs.reduce((a, x) => a + x.score.mustHits, 0), tot = rs.reduce((a, x) => a + x.score.mustTotal, 0);
    const vio = rs.reduce((a, x) => a + x.score.violations, 0), notTot = rs.reduce((a, x) => a + x.score.notTotal, 0);
    const tempo = rs.filter((x) => x.score.tempoOk !== undefined), tempoOk = tempo.filter((x) => x.score.tempoOk).length;
    const full = rs.filter((x) => x.score.mustHits === x.score.mustTotal && !x.score.violations && x.score.tempoOk !== false).length;
    const two = rs.reduce((a, x) => a + x.twoArm, 0);
    const beats = rs.reduce((a, x) => a + x.d.beats.length, 0);
    const q = rs.filter((x) => x.questions).map((x) => x.questions!);
    agg[m] = { n: rs.length, hits, tot, vio, notTot, tempoOk, tempoN: tempo.length, full, two, beats, questions: mean(q), decisionsIn: mean(rs.map((x) => x.decisionsIn)) };
    L.push(`| ${m} | ${hits}/${tot} | ${vio}/${notTot} | ${tempoOk}/${tempo.length} | ${full}/${rs.length} | ${two} | ${beats} | ${q.length ? mean(q).toFixed(1) : '-'} | ${mean(rs.map((x) => x.decisionsIn)).toFixed(0)} |`);
  }
  L.push('', '## Cost and latency (end to end = planner/writer + System 1 + repair; concurrency 3)', '', '| Mode | planner P50 / P95 ms | System 1 P50 / P95 ms | end-to-end P50 / P95 ms | planner in / out tokens (mean) | cost / prompt | repair rate (prompts) | repairs accepted |', '|---|---|---|---|---|---|---|---|');
  for (const m of ['phrases', 'script'] as const) {
    const rs = results.map((x) => x.runs[m]).filter((x): x is Run => !!x);
    if (!rs.length) continue;
    const pl = rs.map((x) => x.plannerMs), di = rs.map((x) => x.directorMs), e2 = rs.map((x) => x.e2eMs);
    const rep = rs.filter((x) => x.repaired);
    L.push(`| ${m} | ${pct(pl, 50).toFixed(0)} / ${pct(pl, 95).toFixed(0)} | ${pct(di, 50).toFixed(0)} / ${pct(di, 95).toFixed(0)} | ${pct(e2, 50).toFixed(0)} / ${pct(e2, 95).toFixed(0)} | ${rs[0].plannerIn !== undefined ? `${mean(rs.map((x) => x.plannerIn ?? 0)).toFixed(0)} / ${mean(rs.map((x) => x.plannerOut ?? 0)).toFixed(0)}` : '-'} | $${mean(rs.map((x) => x.costUsd)).toFixed(5)} | ${m === 'script' ? `${rep.length}/${rs.length}` : '-'} | ${m === 'script' ? rep.filter((x) => x.repairAccepted).length : '-'} |`);
  }
  L.push('', '## Per prompt (hits/total, !violations, 2arm)', '', `| id | ${MODES.join(' | ')} | script beats (action) |`, `|---|${MODES.map(() => '---').join('|')}|---|`);
  for (const x of results) {
    L.push(`| ${x.id} | ${MODES.map((m) => { const r = x.runs[m]; return r ? `${r.score.mustHits}/${r.score.mustTotal}${r.score.violations ? ` !${r.score.violations}` : ''}${r.twoArm ? ' 2arm' : ''}${m === 'script' && r.repaired ? ` R${r.repairAccepted ? '+' : '-'}` : ''}` : '-'; }).join(' | ')} | ${(x.runs.script?.d.plan.beats ?? []).map((b) => b.phrase).join(' / ')} |`);
  }
  const misses = results.flatMap((x) => (['phrases', 'script'] as const).flatMap((m) => {
    const r = x.runs[m];
    return r ? [...r.score.missed.map((g) => `${m} ${x.id}: missed ${g.part}${g.beat !== undefined && g.beat !== 'any' ? `@${g.beat}` : ''} in [${g.anyOf.join(',')}] (rendered ${resolvePoses(r.d.beats).map((e) => g.part === 'root' ? '' : e[g.part]).join(',')})`), ...r.score.violated.map((g) => `${m} ${x.id}: violated ${g.part} [${g.anyOf.join(',')}]`)] : [];
  }));
  L.push('', '## Misses', '', ...misses.map((s) => `- ${s}`));
  mkdirSync('out', { recursive: true });
  writeFileSync('out/humanoid-script-probe.json', JSON.stringify({ ts: new Date().toISOString(), spend, agg, results: results.map((x) => ({ ...x, runs: Object.fromEntries(Object.entries(x.runs).map(([m, r]) => [m, { ...r, d: { plan: r!.d.plan, beats: r!.d.beats, raw: m === 'script' ? r!.d.raw : undefined } }])) })) }, null, 1));
  writeFileSync('out/humanoid-script-probe.md', L.join('\n') + '\n');
  console.log(L.slice(0, 20).join('\n'));
}

main().catch((e) => { console.error(e); process.exit(1); });
