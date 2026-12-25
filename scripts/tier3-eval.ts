// Tier 3 settings on the judge meta-benchmark (docs/gen-bench.md, HUMANOID_TIER3). Needs the sheets (judge-bench.ts render
// --kinds sheet) and the caches: judge-bench.ts run tier3_55,tier3_luna --yes. Prints the accuracy table, the per-beat
// verdict signal, agreement, latency and cost.  npx tsx scripts/tier3-eval.ts
import * as lib from './judge-bench-lib.js';
import { judgeAccuracy, scalarVerdict } from '../src/humanoid/judge/bench.js';
import { meanHumanoidRubric } from '../src/humanoid/judge/tier3.js';
const L = lib.loadSet();
const pairs = L.set.pairs;
const t2 = lib.loadCache('tier2');
const get = (c: Record<string, any>, key: string, prompt: string) => c[lib.promptKey(L.set.clips[key], prompt)];
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '–');
const row = (name: string, f: (e: any, p: any) => number | undefined, c: Record<string, any>) => {
  const v: Record<string, any> = {};
  for (const p of pairs) { const a = get(c, p.a, p.prompt), b = get(c, p.b, p.prompt); if (a && b) v[p.id] = scalarVerdict(f(a, p), f(b, p), 1e-6); }
  const acc = judgeAccuracy(pairs, v) as any;
  const cats = ['a', 'b', 'c', 'd', 'e'].map((k) => (acc.byCat[k] ? `${f2(acc.byCat[k].acc)} (${acc.byCat[k].n})` : '–'));
  console.log(`| ${name} | ${cats.join(' | ')} | ${f2(acc.byAxis.natural?.acc)} | ${f2(acc.byAxis.prompt?.acc)} | **${f2(acc.macro)}** |`);
};
console.log('| judge | (a) | (b) | (c) | (d) | (e) | natural | prompt | macro |\n|---|---|---|---|---|---|---|---|---|');
const okFrac = (e: any) => (e.beats?.length ? e.beats.filter((b: any) => b.ok).length / e.beats.length : undefined);
const t2beats = (e: any) => { const r = (e.results ?? []).filter((x: any) => /beat_?\d+/.test(x.name)); return r.length ? r.reduce((a: number, x: any) => a + x.probability, 0) / r.length : undefined; };
for (const [j, label] of [['tier3', 'gpt-5.5 (cached, Dec 13, old prompt order)'], ['tier3_55', 'gpt-5.5 (rerun, static sections first)'], ['tier3_luna', 'gpt-6-luna (static sections first)']] as const) {
  const c = lib.loadCache(j);
  console.log(`<!-- ${j}: ${Object.keys(c).length} entries -->`);
  row(`${label}: rubric mean`, (e) => meanHumanoidRubric(e.scores), c);
  row(`${label}: axis score`, (e, p) => (p.axis === 'natural' ? e.scores.naturalness : e.scores.prompt_adherence), c);
  if (j !== 'tier3') row(`${label}: per-beat ok fraction`, okFrac, c);
}
row('Tier 2 beat predicates (mean P(beat shows))', t2beats, t2);
// agreement
const c55 = lib.loadCache('tier3_55'), cl = lib.loadCache('tier3_luna'), c0 = lib.loadCache('tier3');
let n = 0, agree = 0, nb = 0, ab = 0, okL = 0, ok5 = 0, crit5 = 0, critL = 0, nc = 0, tokIn5 = 0, tokInL = 0, lat5: number[] = [], latL: number[] = [], cost5 = 0, costL = 0;
const corr = (xs: number[], ys: number[]) => { const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length; let sxy = 0, sxx = 0, syy = 0; xs.forEach((x, i) => { sxy += (x - mx) * (ys[i] - my); sxx += (x - mx) ** 2; syy += (ys[i] - my) ** 2; }); return sxy / Math.sqrt(sxx * syy); };
const m55: number[] = [], mL: number[] = [], m0: number[] = [], m55b: number[] = [];
for (const k of Object.keys(c55)) {
  const a = c55[k], b = cl[k];
  if (c0[k]) { m0.push(meanHumanoidRubric(c0[k].scores)!); m55b.push(meanHumanoidRubric(a.scores)!); }
  lat5.push(a.latencyMs); cost5 += a.costUsd; tokIn5 += a.inputTokens;
  crit5 += a.bullets.length; ok5 += a.beats.filter((x: any) => x.ok).length;
  if (!b) continue;
  n++; m55.push(meanHumanoidRubric(a.scores)!); mL.push(meanHumanoidRubric(b.scores)!);
  latL.push(b.latencyMs); costL += b.costUsd; tokInL += b.inputTokens; critL += b.bullets.length; okL += b.beats.filter((x: any) => x.ok).length;
  for (const v of a.beats) { const w = b.beats.find((x: any) => x.beat === v.beat); if (w) { nb++; if (w.ok === v.ok) ab++; } }
}
const med = (x: number[]) => x.sort((p, q) => p - q)[Math.floor(x.length / 2)];
console.log(`\nclips both: ${n}; per-beat verdict agreement luna vs gpt-5.5: ${(ab / nb).toFixed(3)} over ${nb} beats`);
console.log(`rubric-mean correlation: gpt-5.5 rerun vs cached ${corr(m55b, m0).toFixed(3)} (${m0.length}); luna vs gpt-5.5 rerun ${corr(mL, m55).toFixed(3)}`);
console.log(`beats ok: gpt-5.5 ${ok5}, luna ${okL}; critique bullets/clip gpt-5.5 ${(crit5 / Object.keys(c55).length).toFixed(2)}, luna ${(critL / n).toFixed(2)}`);
console.log(`latency p50: gpt-5.5 ${med(lat5)} ms, luna ${med(latL)} ms; $/clip gpt-5.5 ${(cost5 / Object.keys(c55).length).toFixed(4)}, luna ${(costL / n).toFixed(5)}; in tok/clip ${Math.round(tokIn5 / Object.keys(c55).length)} / ${Math.round(tokInL / n)}`);
// example critiques
const ex = Object.keys(cl).filter((k) => c55[k]).slice(0, 3);
for (const k of ex) console.log(`\n${k}\n 5.5: ${JSON.stringify(c55[k].bullets.map((b: any) => `${b.bodyPart}: ${b.issue} -> ${b.fix}`))}\n luna: ${JSON.stringify(cl[k].bullets.map((b: any) => `${b.bodyPart}: ${b.issue} -> ${b.fix}`))}`);
