// Live probe of the judge pipeline (tier 2 Decisions predicates + tier 3 VLM rubric).
// Usage: npx tsx scripts/probe-judge.ts   (needs OPENAI_API_KEY; ~12 live calls)
// Writes out/probe-judge.md (static findings from scripts/probe-judge.findings.md + fresh tables) and refreshes tests/judge/fixtures/{decisions,responses}-response.json.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { comparePair, judge, type JudgeResultDetail } from '../src/judge/index.js';
import type { FetchLike } from '../src/judge/http.js';
import { badTrace, event, goodTrace, planFor, renderSheet, scene } from '../tests/judge/fixtures/sheet.js';

const FIX = 'tests/judge/fixtures';
mkdirSync('out', { recursive: true });

let calls = 0;
const captured: Record<string, string> = {};
const recordingFetch: FetchLike = async (url, init) => {
  calls++;
  const res = await fetch(url, init);
  const text = await res.text();
  const key = url.includes('/decisions') ? 'decisions' : 'responses';
  if (res.ok && !captured[key]) captured[key] = text;
  return { ok: res.ok, status: res.status, text: async () => text };
};

const good = { plan: planFor(goodTrace(), ['toast']), trace: goodTrace(), sheetPng: await renderSheet(goodTrace()) };
const badPlan = planFor(badTrace(), ['toast', 'pay']);
const bad = { plan: badPlan, trace: badTrace(), sheetPng: await renderSheet(badTrace()) };

const opts = { tier2: true, tier3: true, tier2Options: { fetchImpl: recordingFetch }, tier3Options: { fetchImpl: recordingFetch } };

const runs: Array<{ label: string; r: JudgeResultDetail }> = [];
for (let round = 1; round <= 2; round++) {
  const [g, b] = await Promise.all([
    judge(scene, event, good.plan, good.trace, good.sheetPng, opts),
    judge(scene, event, bad.plan, bad.trace, bad.sheetPng, opts),
  ]);
  runs.push({ label: `good#${round}`, r: g }, { label: `bad#${round}`, r: b });
}
// Extra tier-2-only round (cheap) to see predicate stability.
for (const [label, c] of [['good#3', good], ['bad#3', bad]] as const) {
  runs.push({ label, r: await judge(scene, event, c.plan, c.trace, c.sheetPng, { tier2: true, tier3: false, tier2Options: { fetchImpl: recordingFetch } }) });
}
const pair = await comparePair(scene, event, good, bad, { fetchImpl: recordingFetch });

if (captured.decisions) writeFileSync(`${FIX}/decisions-response.json`, JSON.stringify(JSON.parse(captured.decisions), null, 2) + '\n');
if (captured.responses) writeFileSync(`${FIX}/responses-response.json`, JSON.stringify(JSON.parse(captured.responses), null, 2) + '\n');

// ---------- report ----------
const f2 = (n?: number) => (n === undefined ? '–' : n.toFixed(2));
const f4 = (n?: number) => (n === undefined ? '–' : `$${n.toFixed(5)}`);
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const predNames = runs[0].r.tier2?.map((t) => t.name) ?? [];
const t2Lat = runs.flatMap((x) => (x.r.tier2Run ? [x.r.tier2Run.latencyMs] : []));
const t3Lat = runs.flatMap((x) => (x.r.tier3 ? [x.r.tier3.latencyMs] : []));
const lines: string[] = [];
lines.push('# Judge live probe', '', `Run: ${new Date().toISOString()} · live API calls this run: ${calls}`, '');
lines.push('Fixture scene: checkout screen (400x300, professional), `success` event on `toast` ("user just paid").');
lines.push('- **good**: toast fades in + rises 16px, nothing else moves.');
lines.push('- **bad**: toast flies in from off-screen right (clipped), scales to 1.6x and sweeps over the body text; pay button lurches 60px and scales 1.4x at the same time.', '');
lines.push('## Tier 1 (code)', '', '| run | failed checks | reward |', '|---|---|---|');
for (const x of runs.slice(0, 2)) lines.push(`| ${x.label.replace('#1', '')} | ${x.r.tier1.filter((c) => !c.pass).map((c) => `${c.name} (${c.elementId} ${c.tRange?.join('-')}ms)`).join(', ') || 'none'} | |`);
lines.push('', '## Tier 2 (Decisions API predicates, contact sheet image)', '');
lines.push(`| run | ${predNames.join(' | ')} | latency ms | input tok | est. cost |`, `|---|${predNames.map(() => '---|').join('')}---|---|---|`);
for (const x of runs) {
  const t = x.r.tier2Run;
  lines.push(`| ${x.label} | ${predNames.map((n) => f2(x.r.tier2?.find((r) => r.name === n)?.probability)).join(' | ')} | ${t?.latencyMs ?? '–'} | ${t?.inputTokens ?? '–'} | ${f4(t?.costUsd)} |`);
}
lines.push('', '## Tier 3 (VLM rubric)', '');
const rk = Object.keys(runs[0].r.tier3?.scores ?? {});
lines.push(`| run | model | ${rk.join(' | ')} | latency ms | in/out tok | est. cost | reward |`, `|---|---|${rk.map(() => '---|').join('')}---|---|---|---|`);
for (const x of runs.filter((x) => x.r.tier3)) {
  const t = x.r.tier3!;
  lines.push(`| ${x.label} | ${t.model} | ${rk.map((k) => t.scores[k]).join(' | ')} | ${t.latencyMs} | ${t.inputTokens}/${t.outputTokens} | ${f4(t.costUsd)} | ${x.r.reward.toFixed(3)} |`);
}
for (const x of runs.filter((x) => x.r.tier3)) lines.push('', `**${x.label} critique**`, '', x.r.tier3!.critique || '(none)');
lines.push('', '## Pairwise (good=A vs bad=B, both orders)', '');
lines.push(`winner: **${pair.winner}** · per-order verdicts: ${pair.orders.join(' / ')} · latency ${pair.latencyMs}ms (parallel) · est. cost ${f4(pair.costUsd)}`, '');
pair.reasons.forEach((r, i) => lines.push(`- order ${i + 1}: ${r}`));
lines.push('', '## Latency summary', '');
lines.push(`- Tier 2: n=${t2Lat.length}, p50 ${pct(t2Lat, 0.5)}ms, max ${Math.max(...t2Lat)}ms`);
if (t3Lat.length) lines.push(`- Tier 3: n=${t3Lat.length}, p50 ${pct(t3Lat, 0.5)}ms, max ${Math.max(...t3Lat)}ms`);
const errs = runs.flatMap((x) => x.r.errors.map((e) => `${x.label} ${e.tier}: ${e.message}`));
lines.push('', '## Errors', '', errs.length ? errs.map((e) => `- ${e}`).join('\n') : 'none');
lines.push('', '_Costs are estimates from src/judge/pricing.ts constants, not billed amounts._');

const findings = readFileSync('scripts/probe-judge.findings.md', 'utf8');
const [title, ...rest] = lines;
writeFileSync('out/probe-judge.md', [title, '', findings, '## Latest run', ...rest].join('\n') + '\n');
console.log(lines.join('\n'));
