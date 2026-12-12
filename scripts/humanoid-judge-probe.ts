// Live probe of the humanoid judge (Tier 2 Decisions predicates + Tier 3 VLM rubric + pairwise).
// Usage: npx tsx scripts/humanoid-judge-probe.ts        (needs OPENAI_API_KEY; 11 live calls + 4 with the real sheet, ~$0.20 est.)
//        npx tsx scripts/humanoid-judge-probe.ts --real-only   (4 calls: only the engine's real sheet; replaces the
//        "Real 3D sheet" section of docs/probes/humanoid-judge.md and leaves the rest of the report alone)
// Builds a plausible "waves hello then sits down" clip and a deliberately broken one with the judge's own tiny IK
// (src/humanoid/judge/synth.ts), renders both with renderStickSheet, and checks whether the tiers discriminate.
// If fixtures/humanoid/example-clip.json + example-sheet.png exist (engine agent), also judges the real 3D sheet.
// Writes out/humanoid-judge-probe.md and copies it to docs/probes/humanoid-judge.md. Hand-written findings between
// <!-- findings:start --> and <!-- findings:end --> in docs/probes/humanoid-judge.md are preserved.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { FetchLike } from '../src/judge/http.js';
import { beatRanges } from '../src/humanoid/judge/beats.js';
import { compareClips, type HumanoidJudgeDetail, judgeHumanoid, renderStickSheet, STICK_SHEET_NOTE, type HumanoidJudgeInputs } from '../src/humanoid/judge/index.js';
import { brokenWaveSit, type Scenario, waveThenSit } from '../src/humanoid/judge/scenarios.js';
import type { BodyPart } from '../src/humanoid/types.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
mkdirSync('out', { recursive: true });
mkdirSync('docs/probes', { recursive: true });

const MAX_CALLS = 25;
let calls = 0;
const liveFetch: FetchLike = async (url, init) => {
  if (++calls > MAX_CALLS) throw new Error(`call budget ${MAX_CALLS} exceeded`);
  const res = await fetch(url, init);
  const text = await res.text();
  return { ok: res.ok, status: res.status, text: async () => text };
};
const t2o = { fetchImpl: liveFetch };
const t3o = { fetchImpl: liveFetch };

// Pose names for fixes in pose-library terms (optional: the engine module may not exist).
let poseLibrary: Partial<Record<BodyPart, string[]>> | undefined;
try {
  const mod: any = await import('../src/humanoid/poses' + '.js');
  poseLibrary = {};
  for (const p of mod.POSE_LIBRARY ?? []) (poseLibrary[p.part as BodyPart] ??= []).push(p.name);
} catch {
  poseLibrary = undefined;
}

async function withSheet(s: Scenario, file: string): Promise<HumanoidJudgeInputs> {
  const sheetPng = await renderStickSheet(s.trace, { beats: beatRanges(s.clip, s.decision) });
  writeFileSync(file, sheetPng);
  return { ...s, sheetPng, sheetNote: STICK_SHEET_NOTE, poseLibrary };
}


const REAL_ONLY = process.argv.includes('--real-only');

async function realRuns(): Promise<{ runs: Array<{ label: string; r: HumanoidJudgeDetail }>; note: string }> {
  if (!existsSync('fixtures/humanoid/example-clip.json') || !existsSync('fixtures/humanoid/example-sheet.png')) {
    return { runs: [], note: 'fixtures/humanoid/example-clip.json + example-sheet.png not present at probe time; real-sheet run skipped.' };
  }
  const ex = JSON.parse(readFileSync('fixtures/humanoid/example-clip.json', 'utf8'));
  const real: HumanoidJudgeInputs = { clip: ex.clip, trace: ex.trace, decision: ex.decision, sheetPng: readFileSync('fixtures/humanoid/example-sheet.png'), poseLibrary };
  const out: Array<{ label: string; r: HumanoidJudgeDetail }> = [];
  out.push({ label: 'real-3d', r: await judgeHumanoid(real, { tier2: true, tier3: true, tier2Options: t2o, tier3Options: t3o }) });
  // Same clip through the stick fallback, to compare renderers.
  const st = await judgeHumanoid({ ...real, sheetPng: undefined }, { tier2: true, tier3: true, tier2Options: t2o, tier3Options: t3o });
  out.push({ label: 'real-stick', r: st });
  if (st.sheetPng) writeFileSync('out/humanoid-judge-real-stick.png', st.sheetPng);
  return { runs: out, note: `Real clip: "${ex.decision?.prompt ?? ex.clip.prompt}", ${ex.clip.durationMs} ms, ${ex.trace.samples.length} trace samples (real-3d = engine sheet, real-stick = same trace through renderStickSheet).` };
}

const f2 = (n?: number) => (n === undefined ? '–' : n.toFixed(2));
const usd = (n?: number) => (n === undefined ? '–' : `$${n.toFixed(4)}`);

function realSection(rr: { runs: Array<{ label: string; r: HumanoidJudgeDetail }>; note: string }): string {
  const L = ['## Real 3D sheet', '', rr.note, ''];
  for (const x of rr.runs) {
    const r = x.r;
    L.push(`**${x.label}** · reward ${r.reward.toFixed(3)} · est. ${usd(r.costUsd)}${r.errors.length ? ` · errors: ${r.errors.map((e) => e.tier + ': ' + e.message).join('; ')}` : ''}`, '');
    L.push(`- Tier 1 failures: ${r.tier1.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail}`).join(' | ') || 'none'}`);
    L.push(`- Tier 2: ${r.tier2?.map((t) => `${t.name}=${t.probability.toFixed(2)}`).join(', ') ?? '–'} (goodness ${f2(r.tier2Run?.goodness)}, ${r.tier2Run?.latencyMs ?? '–'} ms)`);
    if (r.tier3) {
      L.push(`- Tier 3 (${r.tier3.latencyMs} ms): ${Object.entries(r.tier3.scores).map(([k, v]) => `${k}=${v}`).join(', ')}; beats ${r.tier3.beats.map((b) => `${b.beat}${b.ok ? '✓' : '✗ ' + (b.issue ?? '')}`).join('; ')}`);
      L.push('', r.tier3.critique || '(no critique)');
    }
    L.push('');
  }
  return `<!-- real:start -->\n${L.join('\n')}\n<!-- real:end -->`;
}

const DOC = 'docs/probes/humanoid-judge.md';
if (REAL_ONLY) {
  const sec = realSection(await realRuns());
  const prev = existsSync(DOC) ? readFileSync(DOC, 'utf8') : '# Humanoid judge live probe\n';
  const md = /<!-- real:start -->[\s\S]*?<!-- real:end -->/.test(prev) ? prev.replace(/<!-- real:start -->[\s\S]*?<!-- real:end -->/, sec) : prev.trimEnd() + '\n\n' + sec + '\n';
  writeFileSync(DOC, md);
  writeFileSync('out/humanoid-judge-probe.md', md);
  console.log(sec, `\nlive calls: ${calls}`);
  process.exit(0);
}

const good = await withSheet(waveThenSit(), 'out/humanoid-judge-good.png');
const bad = await withSheet(brokenWaveSit(), 'out/humanoid-judge-bad.png');

const runs: Array<{ label: string; r: HumanoidJudgeDetail }> = [];
for (let round = 1; round <= 2; round++) {
  const [g, b] = await Promise.all([
    judgeHumanoid(good, { tier2: true, tier3: true, tier2Options: t2o, tier3Options: t3o }),
    judgeHumanoid(bad, { tier2: true, tier3: true, tier2Options: t2o, tier3Options: t3o }),
  ]);
  runs.push({ label: `good#${round}`, r: g }, { label: `bad#${round}`, r: b });
}

// Prompt adherence in isolation: the good clip judged against an unrelated prompt (Tier 2 only).
const wrongPromptDecision = structuredClone(good.decision!);
wrongPromptDecision.prompt = 'does three jumping jacks';
wrongPromptDecision.plan.prompt = wrongPromptDecision.prompt;
wrongPromptDecision.plan.beats = [
  { index: 0, phrase: 'jumps with arms and legs spread wide' },
  { index: 1, phrase: 'lands with arms down and feet together' },
  { index: 2, phrase: 'jumps with arms and legs spread wide again' },
];
runs.push({ label: 'good-vs-wrong-prompt', r: await judgeHumanoid({ ...good, decision: wrongPromptDecision }, { tier2: true, tier3: false, tier2Options: t2o }) });

const pair = await compareClips(good, bad, { ...t3o, sheetNote: STICK_SHEET_NOTE });

const real = await realRuns();
runs.push(...real.runs);
const realNote = real.note;

// ---------- report ----------
const L: string[] = [];
L.push('# Humanoid judge live probe', '', `Run: ${new Date().toISOString()} · live API calls: ${calls}`, '');
L.push('Fixtures (src/humanoid/judge/scenarios.ts, rendered with renderStickSheet: `out/humanoid-judge-{good,bad}.png`):');
L.push('- **good**: "waves hello then sits down" — beat 0 waves (right hand), beat 1 crouches with arms forward, beat 2 sits on the floor knees up.');
L.push('- **bad**: same prompt and same claimed poses (right_arm=wave, legs=sit), but beat 0 squats with the right hand jammed through the chest, beat 1 stands up and sinks 15 cm into the floor.');
L.push('- **good-vs-wrong-prompt**: the good clip judged against "does three jumping jacks" (Tier 2 only).', `- ${realNote}`, '');

L.push('## Tier 1 (code)', '', '| run | failed checks | reward |', '|---|---|---|');
for (const x of runs.filter((x) => !x.label.includes('#2') && x.label !== 'good-vs-wrong-prompt')) {
  L.push(`| ${x.label.replace('#1', '')} | ${x.r.tier1.filter((c) => !c.pass).map((c) => `${c.name} (${c.elementId} ${c.tRange?.join('-')}ms)`).join(', ') || 'none'} | ${x.r.reward.toFixed(3)} |`);
}
for (const x of runs.filter((x) => x.label === 'bad#1' || x.label === 'real-3d')) {
  L.push('', `**${x.label} Tier 1 details**`, '');
  for (const c of x.r.tier1.filter((c) => !c.pass)) L.push(`- ${c.name}: ${c.detail}`);
}

const preds = [...new Set(runs.flatMap((x) => x.r.tier2?.map((t) => t.name) ?? []))];
L.push('', '## Tier 2 (Decisions API predicates on the contact sheet)', '');
L.push(`| run | ${preds.join(' | ')} | goodness | latency ms | in tok | est. cost |`, `|---|${preds.map(() => '---|').join('')}---|---|---|---|`);
for (const x of runs) {
  const t = x.r.tier2Run;
  L.push(`| ${x.label} | ${preds.map((n) => f2(x.r.tier2?.find((r) => r.name === n)?.probability)).join(' | ')} | ${f2(t?.goodness)} | ${t?.latencyMs ?? '–'} | ${t?.inputTokens ?? '–'} | ${usd(t?.costUsd)} |`);
}

L.push('', '## Tier 3 (VLM rubric)', '');
const rk = Object.keys(runs.find((x) => x.r.tier3)?.r.tier3?.scores ?? {});
L.push(`| run | model | ${rk.join(' | ')} | beats ok | latency ms | in/out tok | est. cost | reward |`, `|---|---|${rk.map(() => '---|').join('')}---|---|---|---|---|`);
for (const x of runs.filter((x) => x.r.tier3)) {
  const t = x.r.tier3!;
  L.push(`| ${x.label} | ${t.model} | ${rk.map((k) => t.scores[k]).join(' | ')} | ${t.beats.map((b) => (b.ok ? '✓' : '✗')).join('')} | ${t.latencyMs} | ${t.inputTokens}/${t.outputTokens} | ${usd(t.costUsd)} | ${x.r.reward.toFixed(3)} |`);
}
for (const x of runs.filter((x) => x.r.tier3)) {
  L.push('', `**${x.label}** critique:`, '', x.r.tier3!.critique || '(none)');
  const bad = x.r.tier3!.beats.filter((b) => !b.ok);
  if (bad.length) L.push('', 'beat verdicts: ' + bad.map((b) => `beat ${b.beat} ✗ ${b.issue ?? ''}`).join('; '));
}

L.push('', '## Per-beat scores', '', '| run | beat | phrase | score | t1 | t2 | t3 |', '|---|---|---|---|---|---|---|');
for (const x of runs.filter((x) => x.r.tier3)) for (const b of x.r.perBeat) L.push(`| ${x.label} | ${b.beat} | ${b.phrase ?? ''} | ${b.score.toFixed(2)} | ${b.tier1.toFixed(2)} | ${f2(b.tier2)} | ${f2(b.tier3)} |`);

L.push('', '## Pairwise (good=A vs bad=B, both orders)', '', `winner: **${pair.winner}** · per-order: ${pair.orders.join(' / ')} · ${pair.latencyMs} ms (parallel) · est. ${usd(pair.costUsd)}`, '');
pair.reasons.forEach((r, i) => L.push(`- order ${i + 1}: ${r}`));

const g = runs.filter((x) => x.label.startsWith('good#'));
const b = runs.filter((x) => x.label.startsWith('bad#'));
const avg = (xs: number[]) => xs.reduce((a, v) => a + v, 0) / Math.max(1, xs.length);
L.push('', '## Discrimination summary', '');
L.push(`- reward: good ${avg(g.map((x) => x.r.reward)).toFixed(3)} vs bad ${avg(b.map((x) => x.r.reward)).toFixed(3)}`);
L.push(`- Tier 2 goodness: good ${avg(g.map((x) => x.r.tier2Run?.goodness ?? NaN)).toFixed(3)} vs bad ${avg(b.map((x) => x.r.tier2Run?.goodness ?? NaN)).toFixed(3)}`);
const m3 = (x: HumanoidJudgeDetail) => (x.tier3 ? avg(Object.values(x.tier3.scores)) : NaN);
L.push(`- Tier 3 mean rubric: good ${avg(g.map((x) => m3(x.r))).toFixed(2)} vs bad ${avg(b.map((x) => m3(x.r))).toFixed(2)}`);
const wp = runs.find((x) => x.label === 'good-vs-wrong-prompt')?.r.tier2;
L.push(`- matches_prompt: good ${f2(g[0]?.r.tier2?.find((t) => t.name === 'matches_prompt')?.probability)} · same clip vs wrong prompt ${f2(wp?.find((t) => t.name === 'matches_prompt')?.probability)}`);
const errs = runs.flatMap((x) => x.r.errors.map((e) => `${x.label} ${e.tier}: ${e.message}`));
L.push('', '## Errors', '', errs.length ? errs.map((e) => `- ${e}`).join('\n') : 'none');
L.push('', `Total est. cost: ${usd(runs.reduce((a, x) => a + x.r.costUsd, 0) + pair.costUsd)} (estimates from src/judge/pricing.ts constants, not billed amounts).`);

const prev = existsSync(DOC) ? readFileSync(DOC, 'utf8') : '';
const m = prev.match(/<!-- findings:start -->[\s\S]*?<!-- findings:end -->/);
const [title, ...rest] = L;
const md = [title, '', m ? m[0] : '<!-- findings:start -->\n<!-- findings:end -->', '', ...rest, '', realSection(real)].join('\n') + '\n';
writeFileSync('out/humanoid-judge-probe.md', md);
writeFileSync(DOC, md);
console.log(md);
