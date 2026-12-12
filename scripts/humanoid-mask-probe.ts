// Body-part mask probe: gold scores (data/humanoid-prompts.json) with and without the mask on the SAME recorded LLM beat
// plans (out/humanoid-probe.json from scripts/humanoid-probe.ts --all), so only the director changes.
// Per prompt: Decisions single-call with mask off and on (interleaved, same conditions), LLM-only with mask, rules
// (unmasked vs masked, no network). Reports gold hits / mustNotInclude violations on the RENDERED poses, two-arm
// gestures on one-hand phrases, how often each part is predicted active, the hand distribution, latency and tokens.
// Usage: npx tsx scripts/humanoid-mask-probe.ts [--limit N] [--no-llm]
// Writes out/humanoid-mask-probe.json and out/humanoid-mask-probe.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  CANONICAL_POSE_OPTIONS,
  HumanoidDecisionsProvider,
  HumanoidLlmProvider,
  HumanoidRulesProvider,
  phraseNamesPart,
  scoreGold,
  type GoldScore,
  type HumanoidPromptCase,
} from '../src/humanoid/direct/index.js';
import { resolvePoses } from '../src/humanoid/poses.js';
import { BODY_PARTS, type BeatPlan, type BodyPart, type SequenceDecision } from '../src/humanoid/types.js';

if (process.env.OPENAI_API_KEY === undefined && existsSync('.env')) process.loadEnvFile('.env');
const args = process.argv.slice(2);
const val = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const BUDGET = 0.4;

const data = JSON.parse(readFileSync('data/humanoid-prompts.json', 'utf8')) as { prompts: HumanoidPromptCase[] };
const probe = JSON.parse(readFileSync('out/humanoid-probe.json', 'utf8')) as {
  results: { id: string; prompt: string; plan: { beats: { phrase: string; emotion?: string }[] } }[];
};
let cases = probe.results.map((r) => ({ r, c: data.prompts.find((p) => p.id === r.id)! })).filter((x) => x.c);
if (val('--limit')) cases = cases.slice(0, Number(val('--limit')));

const MODES = ['decisions_nomask', 'decisions_mask', 'llm_mask', 'rules_nomask', 'rules_mask'] as const;
type Mode = (typeof MODES)[number];
interface Run { score: GoldScore; latencyMs: number; inputTokens: number; costUsd: number; twoArm: number; d: SequenceDecision }

const ARM_GESTURES = new Set(['wave', 'raise_overhead', 'point_forward', 'reach_forward', 'beckon', 'salute', 'arm_out_side', 'fist_pump', 'hand_to_ear']);
/** Beats whose rendered pose has the same one-hand-able gesture on both arms although the phrase names neither both hands nor arms. */
function twoArmGestures(d: SequenceDecision): number {
  const eff = resolvePoses(d.beats);
  return d.plan.beats.filter((b, i) => {
    const e = eff[i];
    const both = phraseNamesPart(b.phrase, 'left_arm') && phraseNamesPart(b.phrase, 'right_arm');
    return e && !both && e.left_arm === e.right_arm && ARM_GESTURES.has(e.left_arm);
  }).length;
}
const strip = (d: SequenceDecision): SequenceDecision => ({ ...d, beats: d.beats.map(({ active: _a, hand: _h, ...b }) => b) });
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] : NaN;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

async function main() {
  const poses = CANONICAL_POSE_OPTIONS;
  const off = new HumanoidDecisionsProvider({ cacheSize: 0, mask: false });
  const on = new HumanoidDecisionsProvider({ cacheSize: 0 });
  const llm = new HumanoidLlmProvider();
  const rules = new HumanoidRulesProvider();
  const useLlm = !args.includes('--no-llm');
  let spend = 0;
  const results: { id: string; prompt: string; beats: number; runs: Partial<Record<Mode, Run>> }[] = [];
  for (const [n, { r, c }] of cases.entries()) {
    if (spend > BUDGET) { console.log(`budget $${BUDGET} reached`); break; }
    const plan: BeatPlan = { prompt: r.prompt, beats: r.plan.beats.map((b, i) => ({ index: i, ...b })), source: 'llm', latencyMs: 0 };
    const runs: Partial<Record<Mode, Run>> = {};
    const rec = (m: Mode, d: SequenceDecision) => {
      runs[m] = { score: scoreGold(d, c.gold), latencyMs: d.latencyMs, inputTokens: d.inputTokens ?? 0, costUsd: d.costUsd ?? 0, twoArm: twoArmGestures(d), d };
      spend += d.costUsd ?? 0;
    };
    // alternate which variant goes first so neither always sees a warm connection
    const order = n % 2 ? [['decisions_mask', on], ['decisions_nomask', off]] as const : [['decisions_nomask', off], ['decisions_mask', on]] as const;
    for (const [m, p] of order) {
      try { rec(m, await p.decide(plan, poses)); } catch (e) { console.log(`  ${c.id} ${m}: ${(e as Error).message}`); }
    }
    if (useLlm) {
      try { rec('llm_mask', await llm.decide(plan, poses)); } catch (e) { console.log(`  ${c.id} llm: ${(e as Error).message}`); }
    }
    const rd = rules.decideSync(plan, poses);
    rec('rules_mask', rd);
    rec('rules_nomask', strip(rd));
    results.push({ id: c.id, prompt: c.prompt, beats: plan.beats.length, runs });
    console.log(`${c.id}: ${MODES.map((m) => { const x = runs[m]; return x ? `${m}=${x.score.mustHits}/${x.score.mustTotal}${x.score.violations ? `!${x.score.violations}` : ''}${x.twoArm ? ` 2arm${x.twoArm}` : ''}` : `${m}=-`; }).join(' ')}  $${spend.toFixed(4)}`);
  }

  // ---------- aggregate ----------
  const L: string[] = [`# Body-part mask probe (${new Date().toISOString()})`, ''];
  L.push(`${results.length} gold prompts, LLM beat plans recorded in out/humanoid-probe.json (same plans for every mode). Gold is scored on the RENDERED poses (inactive parts hold their previous pose). Spend $${spend.toFixed(4)}.`, '');
  L.push('| Mode | mustInclude hits | mustNotInclude violations | prompts fully correct | two-arm gestures on one-hand phrases (beats) | P50 / P95 latency ms | mean input tokens | cost / prompt |', '|---|---|---|---|---|---|---|---|');
  const agg: Record<string, unknown> = {};
  for (const m of MODES) {
    const rs = results.map((x) => x.runs[m]).filter((x): x is Run => !!x);
    if (!rs.length) continue;
    const hits = rs.reduce((a, x) => a + x.score.mustHits, 0);
    const tot = rs.reduce((a, x) => a + x.score.mustTotal, 0);
    const vio = rs.reduce((a, x) => a + x.score.violations, 0);
    const notTot = rs.reduce((a, x) => a + x.score.notTotal, 0);
    const full = rs.filter((x) => x.score.mustHits === x.score.mustTotal && !x.score.violations && x.score.tempoOk !== false).length;
    const two = rs.reduce((a, x) => a + x.twoArm, 0);
    const lat = rs.map((x) => x.latencyMs);
    const net = !m.startsWith('rules');
    agg[m] = { n: rs.length, hits, tot, vio, notTot, full, two, p50: pct(lat, 50), p95: pct(lat, 95), tokens: mean(rs.map((x) => x.inputTokens)), cost: mean(rs.map((x) => x.costUsd)) };
    L.push(`| ${m} | ${hits}/${tot} | ${vio}/${notTot} | ${full}/${rs.length} | ${two} | ${net ? `${pct(lat, 50).toFixed(0)} / ${pct(lat, 95).toFixed(0)}` : '<1'} | ${net ? mean(rs.map((x) => x.inputTokens)).toFixed(0) : '-'} | $${mean(rs.map((x) => x.costUsd)).toFixed(5)} |`);
  }

  L.push('', '## How often each part is active (share of beats)', '', `| Mode | ${BODY_PARTS.join(' | ')} | hand none/right/left/both |`, `|---|${BODY_PARTS.map(() => '---').join('|')}|---|`);
  const rates: Record<string, unknown> = {};
  for (const m of ['decisions_mask', 'llm_mask', 'rules_mask'] as const) {
    const beats = results.flatMap((x) => x.runs[m]?.d.beats ?? []);
    if (!beats.length) continue;
    const r = Object.fromEntries(BODY_PARTS.map((p) => [p, beats.filter((b) => b.active?.[p] !== false).length / beats.length])) as Record<BodyPart, number>;
    const hands = ['none', 'right', 'left', 'both'].map((h) => beats.filter((b) => (b.hand ?? 'none') === h).length);
    rates[m] = { ...r, hands, n: beats.length };
    L.push(`| ${m} (${beats.length} beats) | ${BODY_PARTS.map((p) => `${(100 * r[p]).toFixed(0)}%`).join(' | ')} | ${hands.join('/')} |`);
  }
  // legs sanity: beats with active legs and what they are
  const legsBeats = results.flatMap((x) => (x.runs.decisions_mask?.d.beats ?? []).filter((b) => b.active?.legs !== false).map((b) => `${x.id}#${b.beatIndex} "${x.runs.decisions_mask!.d.plan.beats[b.beatIndex]?.phrase}" legs=${b.poses.legs} root=${b.root}`));
  L.push('', `Decisions beats with legs active (${legsBeats.length}):`, '', ...legsBeats.map((s) => `- ${s}`));

  // pose picks: mask on vs off (does asking the extra questions move the pose answers?)
  let same = 0;
  let n = 0;
  for (const x of results) {
    const a = x.runs.decisions_nomask?.d;
    const b = x.runs.decisions_mask?.d;
    if (!a || !b) continue;
    a.beats.forEach((ab, i) => BODY_PARTS.forEach((p) => { n++; if (b.beats[i]?.poses[p] === ab.poses[p]) same++; }));
  }
  L.push('', `Pose picks identical with vs without the mask questions: ${same}/${n} (${((100 * same) / Math.max(1, n)).toFixed(0)}%).`);

  L.push('', '## Per prompt (hits/total, !violations, 2arm = two-arm gesture beats; rendered non-rest parts for decisions)', '', '| id | beats | ' + MODES.join(' | ') + ' | decisions_nomask rendered | decisions_mask rendered (hand) |', '|---|---|' + MODES.map(() => '---').join('|') + '|---|---|');
  const D: Record<string, string> = { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' };
  const render = (d?: SequenceDecision) => (d ? resolvePoses(d.beats).map((e, i) => Object.entries(e).filter(([k, v]) => v !== D[k]).map(([k, v]) => `${k}=${v}`).join(' ') + (d.beats[i].hand && d.beats[i].hand !== 'none' ? ` (${d.beats[i].hand})` : '') || '(rest)').join(' ; ') : '-');
  for (const x of results) {
    L.push(`| ${x.id} | ${x.beats} | ${MODES.map((m) => { const r = x.runs[m]; return r ? `${r.score.mustHits}/${r.score.mustTotal}${r.score.violations ? ` !${r.score.violations}` : ''}${r.twoArm ? ` 2arm` : ''}` : '-'; }).join(' | ')} | ${render(x.runs.decisions_nomask?.d)} | ${render(x.runs.decisions_mask?.d)} |`);
  }
  mkdirSync('out', { recursive: true });
  writeFileSync('out/humanoid-mask-probe.json', JSON.stringify({ ts: new Date().toISOString(), spend, agg, rates, results: results.map((x) => ({ ...x, runs: Object.fromEntries(Object.entries(x.runs).map(([m, r]) => [m, { ...r, d: { beats: r!.d.beats, latencyMs: r!.d.latencyMs, inputTokens: r!.d.inputTokens } }])) })) }, null, 1));
  writeFileSync('out/humanoid-mask-probe.md', L.join('\n') + '\n');
  console.log('\n' + L.slice(0, 30).join('\n'));
}

main().catch((e) => { console.error(e); process.exit(1); });
