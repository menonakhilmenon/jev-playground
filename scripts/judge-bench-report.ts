// Accuracy report for the judge meta-benchmark (scripts/judge-bench.ts report). Writes data/judgebench/report.{md,json}.
import { writeFileSync } from 'node:fs';
import type { BenchPair, Verdict } from '../src/humanoid/judge/bench.js';
import { BENCH_CATEGORIES, judgeAccuracy, scalarVerdict } from '../src/humanoid/judge/bench.js';
import { combinedScore, COMBINED_WEIGHTS, type CombinedInputs, type CombinedWeights } from '../src/humanoid/judge/combined.js';
import { firstPositionRate, PAIR_KEYS } from '../src/humanoid/videojudge/judge.js';
import { clipSignals, loadCache, pairVerdicts, scalarVerdicts, sigOf, type ClipSignals, type Loaded } from './judge-bench-lib.js';

export interface JudgeDef {
  name: string;
  family: 'old' | 'new';
  desc: string;
  verdicts: Record<string, Verdict | undefined>;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '–');

export function combinedInputs(s: ClipSignals, use: { video?: boolean; t2?: boolean; move?: boolean } = {}): CombinedInputs {
  return {
    tier1: s.tier1, hardFail: s.tier1HardFail,
    matchesPrompt: use.t2 === false ? undefined : s.match,
    videoIntent: use.video === false ? undefined : s.vdecIntent,
    videoMotion: use.video === false ? undefined : s.vdecMotion,
    moveReference: use.move === false ? undefined : s.moveref,
    realismLogit: s.realism2Logit,
  };
}

/** Component accuracies on their own axis -> weights (acc - 0.5, floored at 0). */
export function fitCombinedWeights(L: Loaded, sig: Record<string, ClipSignals>, keep: (p: BenchPair) => boolean = () => true): CombinedWeights {
  const pairs = L.set.pairs.filter(keep);
  const accOn = (axis: 'natural' | 'prompt', f: (s: ClipSignals) => number | undefined) => {
    const v: Record<string, Verdict | undefined> = {};
    for (const p of pairs) if (p.axis === axis) v[p.id] = scalarVerdict(f(sigOf(sig, p.a, p.prompt)), f(sigOf(sig, p.b, p.prompt)), 1e-6);
    const a = judgeAccuracy(pairs.filter((p) => p.axis === axis), v);
    return Number.isFinite(a.macro) ? a.macro : 0.5;
  };
  const m = (x: number) => Math.max(0, x - 0.5);
  const w: CombinedWeights = {
    ...COMBINED_WEIGHTS,
    matchesPrompt: m(accOn('prompt', (s) => s.match)),
    videoIntent: m(accOn('prompt', (s) => s.vdecIntent)),
    moveReference: COMBINED_WEIGHTS.moveReference,
    realism: m(accOn('natural', (s) => s.realism2Logit)),
    videoMotion: m(accOn('natural', (s) => s.vdecMotion)),
    tier1: m(accOn('natural', (s) => s.tier1)),
  };
  return w;
}

export async function judgeDefs(L: Loaded) {
  const sig = await clipSignals(L);
  const S = (f: (s: ClipSignals, p: BenchPair) => number | undefined, eps = 1e-6) => scalarVerdicts(L, sig, (s, p) => f(s, p), eps);
  const axis = (n: (s: ClipSignals) => number | undefined, pr: (s: ClipSignals) => number | undefined) => (s: ClipSignals, p: BenchPair) => (p.axis === 'natural' ? n(s) : pr(s));
  // scorecard: pair-specific reference (same action, not one of the pair's takes)
  const sc = loadCache('scorecard');
  const scV: Record<string, Verdict | undefined> = {};
  for (const p of L.set.pairs) {
    const ma = L.set.clips[p.a], mb = L.set.clips[p.b];
    const ex = [ma.take, mb.take].filter(Boolean);
    const find = (m: typeof ma) => Object.entries(sc).find(([k]) => k.startsWith(`${m.key}@${m.hash}|`) && [...ex, m.take].filter(Boolean).every((t) => k.includes(t as string)))?.[1] as { headline?: number; ref: string } | undefined;
    const A = find(ma), B = find(mb);
    if (A && B && A.ref === B.ref) scV[p.id] = scalarVerdict(A.headline, B.headline, 1e-6);
  }
  const w = fitCombinedWeights(L, sig);
  const comb = (use: Parameters<typeof combinedInputs>[1], ww: CombinedWeights = w) => S((s) => combinedScore(combinedInputs(s, use), ww).score, 1e-6);
  // leave-one-category-out combined: weights fitted without the category being scored
  const loco: Record<string, Verdict | undefined> = {};
  for (const cat of Object.keys(BENCH_CATEGORIES)) {
    const wc = fitCombinedWeights(L, sig, (p) => p.cat !== cat);
    for (const p of L.set.pairs.filter((x) => x.cat === cat)) loco[p.id] = scalarVerdict(combinedScore(combinedInputs(sigOf(sig, p.a, p.prompt)), wc).score, combinedScore(combinedInputs(sigOf(sig, p.b, p.prompt)), wc).score, 1e-6);
  }
  // combined + pairwise video vote: the per-clip combined score decides unless it is within 0.03; then the vpair axis verdict
  const vp = pairVerdicts(L, 'vpair_astra', 'axis');
  const combPair: Record<string, Verdict | undefined> = {};
  for (const p of L.set.pairs) {
    const a = combinedScore(combinedInputs(sigOf(sig, p.a, p.prompt)), w).score, b = combinedScore(combinedInputs(sigOf(sig, p.b, p.prompt)), w).score;
    combPair[p.id] = Math.abs(a - b) > 0.03 ? (a > b ? 'a' : 'b') : vp[p.id] ?? scalarVerdict(a, b, 1e-6);
  }
  const defs: JudgeDef[] = [
    { name: 'sheet VLM pairwise (axis question)', family: 'old', desc: 'gpt-5.5, two untitled 3x3 contact sheets, both orders; natural / matches_prompt question per axis', verdicts: pairVerdicts(L, 'sheetpair', 'axis') },
    { name: 'sheet VLM pairwise (overall)', family: 'old', desc: 'same, "which would a director rather ship"', verdicts: pairVerdicts(L, 'sheetpair', 'overall') },
    { name: 'Tier 1 pass fraction', family: 'old', desc: 'physics checks', verdicts: S((s) => s.tier1) },
    { name: 'Tier 2 matches_prompt', family: 'old', desc: 'Decisions API predicate on the 3x3 sheet', verdicts: S((s) => s.match) },
    { name: 'Tier 2 goodness', family: 'old', desc: 'mean of all Tier 2 predicates (as in the reward)', verdicts: S((s) => s.t2good) },
    { name: 'Tier 3 rubric mean', family: 'old', desc: 'gpt-5.5 1-5 rubric on the sheet + numeric summary', verdicts: S((s) => s.t3mean) },
    { name: 'Tier 3 axis score', family: 'old', desc: 'naturalness for natural pairs, prompt_adherence for prompt pairs', verdicts: S(axis((s) => s.t3nat, (s) => s.t3adh)) },
    { name: 'realism tree v1', family: 'old', desc: 'learned motion-feature model (logit), pose pool excludes the take', verdicts: S((s) => s.realism1) },
    { name: 'mocap scorecard', family: 'old', desc: 'headline vs a real take of the same action (not in the pair)', verdicts: scV },
    { name: 'move reference', family: 'old', desc: 'reference-aware move check (prompts naming a known move only)', verdicts: S((s) => s.moveref) },
    { name: 'old reward (default)', family: 'old', desc: 'Tier1 0.4 / Tier2 0.2 / Tier3 0.4 + intent and move gates', verdicts: S((s) => s.rewardOld) },
    { name: 'realism v2', family: 'new', desc: 'retrained on 171 takes + all generated versions, blandness features, out-of-fold by performer / prompt', verdicts: S((s) => s.realism2Logit) },
    { name: 'video Decisions (rendered board)', family: 'new', desc: 'evidence board, Decisions API scores; motion for natural pairs, intent for prompt pairs', verdicts: S(axis((s) => s.vdecMotion, (s) => s.vdecIntent)) },
    { name: 'video Decisions (stick board)', family: 'new', desc: 'same on the browser-free stick-figure board', verdicts: S(axis((s) => s.vstickMotion, (s) => s.vstickIntent)) },
    { name: 'video VLM pairwise gpt-5.5 (axis)', family: 'new', desc: 'two evidence boards, both orders, natural / matches_prompt per axis', verdicts: pairVerdicts(L, 'vpair', 'axis') },
    { name: 'video VLM pairwise gpt-5.5 (overall)', family: 'new', desc: 'same, overall', verdicts: pairVerdicts(L, 'vpair', 'overall') },
    { name: 'video VLM pairwise astra (axis)', family: 'new', desc: 'gpt-6.3-astra, two evidence boards, both orders', verdicts: pairVerdicts(L, 'vpair_astra', 'axis') },
    { name: 'video VLM pairwise astra (overall)', family: 'new', desc: 'same, overall', verdicts: pairVerdicts(L, 'vpair_astra', 'overall') },
    { name: 'combined (per clip)', family: 'new', desc: 'intent-gated intent + motion, weights from benchmark accuracy (single scalar for both axes)', verdicts: comb({}) },
    { name: 'combined (per clip, leave-one-category-out weights)', family: 'new', desc: 'weights fitted without the scored category', verdicts: loco },
    { name: 'combined, free parts only', family: 'new', desc: 'realism v2 + Tier 1 + Tier 2 matches_prompt (no evidence board call)', verdicts: comb({ video: false }) },
    { name: 'combined + astra pairwise tiebreak', family: 'new', desc: 'per-clip combined; within 0.03 the astra pairwise axis verdict decides', verdicts: combPair },
  ];
  return { defs, sig, weights: w };
}

export async function benchReport(L: Loaded) {
  const { defs, weights } = await judgeDefs(L);
  const cats = Object.keys(BENCH_CATEGORIES) as Array<keyof typeof BENCH_CATEGORIES>;
  const rows = defs.map((d) => ({ d, a: judgeAccuracy(L.set.pairs, d.verdicts) }));
  const cell = (c: { n: number; acc: number } | undefined) => (c && c.n ? `${f2(c.acc)} (${c.n})` : '–');
  const md: string[] = [];
  md.push('# Judge meta-benchmark: accuracy', '', `Generated ${new Date().toISOString()} by \`npx tsx scripts/judge-bench.ts report\`. ${L.set.pairs.length} known-answer pairs over ${Object.keys(L.set.clips).length} clips. Accuracy: right = 1, tie = 0.5, wrong = 0 (chance = 0.50). Cell = accuracy (pairs judged). "macro" = mean over the five categories.`, '');
  md.push('| category | pairs | axis |', '|---|---|---|');
  for (const c of cats) md.push(`| (${c}) ${BENCH_CATEGORIES[c]} | ${L.set.pairs.filter((p) => p.cat === c).length} | ${[...new Set(L.set.pairs.filter((p) => p.cat === c).map((p) => p.axis))].join(', ')} |`);
  md.push('', '| judge | family | (a) real vs gen | (b) real vs degraded | (c) ours vs broken | (d) gangnam | (e) prompt match | natural axis | prompt axis | all | macro |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const { d, a } of rows) md.push(`| ${d.name} | ${d.family} | ${cats.map((c) => cell(a.byCat[c])).join(' | ')} | ${cell(a.byAxis.natural)} | ${cell(a.byAxis.prompt)} | ${cell(a.all)} | **${f2(a.macro)}** |`);
  md.push('', '## By sub-kind', '');
  const subs = [...new Set(L.set.pairs.map((p) => `${p.cat}:${p.sub}`))];
  const keyJudges = rows.filter(({ d }) => /sheet VLM pairwise \(axis|Tier 2 matches|Tier 3 axis|realism tree v1|old reward|realism v2|video Decisions \(rendered|astra \(axis|gpt-5.5 \(axis|combined \(per clip\)$|combined \+ astra/.test(d.name));
  md.push(`| sub | n | ${keyJudges.map(({ d }) => d.name).join(' | ')} |`, `|---|---|${keyJudges.map(() => '---').join('|')}|`);
  for (const s of subs) md.push(`| ${s} | ${L.set.pairs.filter((p) => `${p.cat}:${p.sub}` === s).length} | ${keyJudges.map(({ a }) => cell((a.bySub as Record<string, { n: number; acc: number }>)[s])).join(' | ')} |`);
  // position bias
  md.push('', '## Position bias of the pairwise judges', '', 'Share of decisive single-order answers that picked image 1 (0.50 = no bias); order-consistency = share of (pair, question) where both orders agree.', '', '| judge | P(image 1) | answers | order-consistent |', '|---|---|---|---|');
  for (const j of ['sheetpair', 'vpair', 'vpair_astra']) {
    const c = loadCache(j);
    const orders = Object.values(c).flatMap((v: any) => [v.ab, v.ba]);
    const keys = j === 'sheetpair' ? ['alive', 'natural', 'matches_prompt', 'overall'] : [...PAIR_KEYS];
    const fp = firstPositionRate(orders, keys);
    let cons = 0, tot = 0;
    for (const v of Object.values(c) as any[]) for (const k of keys) { tot++; const o1 = v.ab[k], o2 = v.ba[k]; if ((o1 === '1' && o2 === '2') || (o1 === '2' && o2 === '1') || (o1 === 'tie' && o2 === 'tie')) cons++; }
    md.push(`| ${j} | ${f2(fp.rate)} | ${fp.n} | ${f2(cons / Math.max(1, tot))} |`);
  }
  md.push('', '## Combined judge weights (fitted on the whole benchmark)', '', '```', JSON.stringify(weights, null, 1), '```');
  md.push('', '## Judges', '', ...defs.map((d) => `- **${d.name}** (${d.family}): ${d.desc}`));
  writeFileSync('data/judgebench/report.md', md.join('\n') + '\n');
  writeFileSync('data/judgebench/report.json', JSON.stringify({ generatedAt: new Date().toISOString(), pairs: L.set.pairs.length, weights, judges: rows.map(({ d, a }) => ({ name: d.name, family: d.family, desc: d.desc, ...a })) }, null, 1));
  console.log(md.slice(0, 40).join('\n'));
}

void mean;
