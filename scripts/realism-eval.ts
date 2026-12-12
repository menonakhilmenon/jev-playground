// Realism judge evaluation.
//   npx tsx scripts/realism-eval.ts robust          # offline: generated vs real for the 12 mocap-matched prompts,
//                                                   # 77 real clips (fold models), "fix" demo -> out/realism/robust.json
//   npx tsx scripts/realism-eval.ts decisions [--yes] [--n 60]   # Model B on held-out windows (paid; prints estimate without --yes)
//   npx tsx scripts/realism-eval.ts examples        # example explanations
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { HumanoidClip, JointSample } from '../src/humanoid/types.js';
import { compileClipDetailed } from '../src/humanoid/compile.js';
import { bellEasing, denseTrace, microMotion, mulberry32, staggerClip } from '../src/humanoid/realism/augment.js';
import { buildCorpus, loadRealClips, loadRecordedDecisions, type CorpusItem } from '../src/humanoid/realism/corpus.js';
import { computeFeatures, MODEL_FEATURES, sliceSamples } from '../src/humanoid/realism/features.js';
import { judgeRealism, loadPosePool, loadRealismModel, realismPerBeat } from '../src/humanoid/realism/index.js';
import { judgeRealismDecisions } from '../src/humanoid/realism/decisions-judge.js';
import { rocAuc, type RealismModelFile } from '../src/humanoid/realism/model.js';
import { crossValidate, EASY, fitModel, HARD, type Dataset } from '../src/humanoid/realism/train.js';
import { renderStickSheet } from '../src/humanoid/judge/stick.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const cmd = process.argv[2] ?? 'robust';
const flag = (n: string) => process.argv.includes(n);
const num = (n: string, d: number) => (process.argv.indexOf(n) >= 0 ? Number(process.argv[process.argv.indexOf(n) + 1]) : d);
mkdirSync('out/realism', { recursive: true });
const ds = JSON.parse(readFileSync('data/realism/dataset.json', 'utf8')) as Dataset;
const pool = loadPosePool();
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const f3 = (x: number) => x.toFixed(3);

function score(clip: HumanoidClip, model: RealismModelFile, excludeSource?: string) {
  return judgeRealism(clip, undefined, { model, pool, excludeSource });
}

if (cmd === 'robust') {
  const gen = JSON.parse(readFileSync('out/mocap/eval/gen/generated.json', 'utf8')) as Array<{ clipId: string; mode: string; clip: HumanoidClip }>;
  const matched = [...new Set(gen.map((g) => g.clipId))];
  const heldGroups = new Set(matched.flatMap((id) => [`real:${id}`, `mocapgen:${id}`]));
  const held = fitModel(ds, MODEL_FEATURES, { keep: (r) => !heldGroups.has(r.g) });
  const realById = new Map(loadRealClips().map((c) => [c.id, c]));
  const recorded = loadRecordedDecisions().filter((r) => r.group.startsWith('mocapgen:'));

  // (1) 12 mocap-matched prompts: real vs generated (legacy clips as evaluated in docs/mocap-eval.md, and the current compiler).
  const matchedRows = matched.map((id) => {
    const real = score(realById.get(id)!, held, id);
    const g = gen.filter((x) => x.clipId === id);
    const legacy = Object.fromEntries(g.map((x) => [x.mode, score(x.clip, held)]));
    const cur = recorded.filter((r) => r.group === `mocapgen:${id}`).map((r) => score(compileClipDetailed(r.decision).clip, held));
    return {
      id,
      real: real.score,
      llm: legacy.llm?.score,
      rules: legacy.rules?.score,
      currentCompiler: mean(cur.map((c) => c.score)),
      llmExplanations: legacy.llm?.explanations,
      llmFlags: legacy.llm ? Object.entries(legacy.llm.flags).filter(([, v]) => v).map(([k]) => k) : [],
      realExplanations: real.explanations,
    };
  });
  console.log('\n12 mocap-matched prompts (model trained without these clips/prompts):');
  console.log('| clip | real | generated (LLM) | generated (rules) | current compiler (working tree) |');
  for (const r of matchedRows) console.log(`| ${r.id} | ${f3(r.real)} | ${f3(r.llm ?? NaN)} | ${f3(r.rules ?? NaN)} | ${f3(r.currentCompiler)} |`);
  console.log(`| mean | ${f3(mean(matchedRows.map((r) => r.real)))} | ${f3(mean(matchedRows.map((r) => r.llm ?? 0)))} | ${f3(mean(matchedRows.map((r) => r.rules ?? 0)))} | ${f3(mean(matchedRows.map((r) => r.currentCompiler)))} |`);

  // (2) all 77 real clips with fold models (each clip scored by a model that never saw it).
  const cv = crossValidate(ds, MODEL_FEATURES);
  const foldOfGroup = new Map(ds.rows.map((r, i) => [r.g, cv.folds[i]]));
  const foldModels = [0, 1, 2, 3, 4].map((f) => fitModel(ds, MODEL_FEATURES, { keep: (r) => foldOfGroup.get(r.g) !== f }));
  const realScores = [...realById.values()].map((c) => ({ id: c.id, score: score(c, foldModels[foldOfGroup.get(`real:${c.id}`)!], c.id).score }));
  const rs = realScores.map((r) => r.score).sort((a, b) => a - b);
  console.log(`\n77 real clips (out-of-fold): mean ${f3(mean(rs))}, median ${f3(rs[38])}, min ${f3(rs[0])}, >= 0.5: ${rs.filter((x) => x >= 0.5).length}/77`);
  console.log('lowest:', [...realScores].sort((a, b) => a.score - b.score).slice(0, 5).map((r) => `${r.id} ${f3(r.score)}`).join(', '));

  // (3) Would the reward pay for fixing the known problems? (held-out model, the 12 LLM clips)
  const steps: Record<string, (c: HumanoidClip, i: number) => HumanoidClip> = {
    original: (c) => c,
    '+bell easing': (c) => bellEasing(c),
    '+staggered onsets': (c) => staggerClip(c),
    '+idle micro-motion': (c, i) => microMotion(c, 100 + i),
    '+bell +stagger': (c) => staggerClip(bellEasing(c)),
    '+bell +stagger +micro': (c, i) => microMotion(staggerClip(bellEasing(c)), 100 + i),
    '+micro at 0.3x amplitude': (c, i) => microMotion(c, 100 + i, 0.3),
  };
  const llm = gen.filter((g) => g.mode === 'llm');
  const fix = Object.entries(steps).map(([name, f]) => {
    const res = llm.map((g, i) => score(f(g.clip, i), held));
    const scores = res.map((r) => r.score);
    const logits = res.map((r) => r.logit);
    const flags = Object.fromEntries(Object.keys(res[0].flags).map((k) => [k, res.filter((r) => r.flags[k as keyof typeof r.flags]).length]));
    return { step: name, mean: mean(scores), min: Math.min(...scores), max: Math.max(...scores), meanLogit: mean(logits), flags, scores };
  });
  console.log('\nFix demo (mean realism of the 12 LLM-generated clips):');
  for (const r of fix) console.log(`  ${r.step.padEnd(48)} ${f3(r.mean)}  [${f3(r.min)}, ${f3(r.max)}]  logit ${r.meanLogit.toFixed(2)}  flags ${JSON.stringify(r.flags)}`);

  // (4) monotonic: frozen hold inserted into real clips scores lower
  const per = realismPerBeat(compileClipDetailed(recorded[0].decision).clip, undefined, { model: held, pool });
  writeFileSync('out/realism/robust.json', JSON.stringify({ matched: matchedRows, real: realScores, fix, perBeatExample: per }, null, 1));
  console.log('\nper-beat example:', per.map((b) => `beat ${b.beatIndex} ${f3(b.score)}`).join(', '));
  console.log('-> out/realism/robust.json');
}

if (cmd === 'examples') {
  const model = loadRealismModel();
  const gen = JSON.parse(readFileSync('out/mocap/eval/gen/generated.json', 'utf8')) as Array<{ clipId: string; mode: string; clip: HumanoidClip }>;
  for (const g of gen.filter((x) => x.mode === 'llm').slice(0, 4)) {
    const r = judgeRealism(g.clip, undefined, { model, pool });
    console.log(`\n${g.clipId} (LLM) score ${f3(r.score)} flags ${Object.entries(r.flags).filter(([, v]) => v).map(([k]) => k).join(',')} latency ${r.latencyMs.toFixed(1)} ms`);
    for (const e of r.explanations) console.log('  - ' + e);
  }
  const real = loadRealClips().find((c) => c.id === 'bandai_bye_happy')!;
  const r = judgeRealism(real, undefined, { model, pool, excludeSource: real.id });
  console.log(`\nbandai_bye_happy (real) score ${f3(r.score)}`);
  for (const e of r.explanations) console.log('  - ' + e);
}

if (cmd === 'decisions') {
  const cvPath = 'out/realism/cv.json';
  if (!existsSync(cvPath)) throw new Error('run scripts/realism-train.ts first');
  const cv = JSON.parse(readFileSync(cvPath, 'utf8')) as { rows: Array<{ k: string; g: string; y: number; kind: string; t0: number; t1: number; oof: number }> };
  const N = num('--n', 60);
  const rng = mulberry32(42);
  const pickFrom = (pred: (r: (typeof cv.rows)[number]) => boolean, n: number) => {
    const byGroup = new Map<string, (typeof cv.rows)[number][]>();
    for (const r of cv.rows.filter(pred)) { if (!byGroup.has(r.g)) byGroup.set(r.g, []); byGroup.get(r.g)!.push(r); }
    const groups = [...byGroup.keys()].map((g) => [rng(), g] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    return groups.slice(0, n).map((g) => { const rs = byGroup.get(g)!; return rs[Math.floor(rng() * rs.length)]; });
  };
  const third = Math.round(N / 3);
  const sel = [
    ...pickFrom((r) => r.kind === 'real', third),
    ...pickFrom((r) => EASY.includes(r.kind), third),
    ...HARD.flatMap((k) => pickFrom((r) => r.kind === k, Math.round(third / HARD.length))),
  ];
  const variants = ['json-norefs', 'json', 'json+image'] as const;
  const estTokens = { 'json-norefs': 3500, json: 4500, 'json+image': 6000 };
  const est = sel.length * variants.reduce((a, v) => a + estTokens[v], 0) * 0.1 / 1e6;
  console.log(`${sel.length} windows x ${variants.length} variants, estimated cost ~$${est.toFixed(3)}`);
  if (!flag('--yes')) { console.log('add --yes to spend'); process.exit(0); }

  const items = new Map<string, CorpusItem>(buildCorpus().map((it) => [it.key, it]));
  const model = loadRealismModel();
  const jobs = sel.map((r) => {
    const it = items.get(r.k)!;
    const samples = sliceSamples(denseTrace(it.clip).samples, r.t0, r.t1);
    const wf = computeFeatures(samples, { pool, excludeSource: it.source });
    return { r, samples, wf };
  });
  const sheet = async (samples: JointSample[]) => renderStickSheet({ clipId: 'w', samples: samples.map((s) => ({ ...s, t: s.t - samples[0].t })) });
  const out: Record<string, Array<{ k: string; kind: string; y: number; tree: number; score: number; predicates: unknown; latencyMs: number; costUsd: number; inputTokens: number; error?: string }>> = {};
  let spent = 0;
  for (const v of variants) {
    out[v] = [];
    const queue = [...jobs];
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let j = queue.shift(); j; j = queue.shift()) {
        try {
          const res = await judgeRealismDecisions(j.samples, j.wf, model.realRefs, { refs: v !== 'json-norefs', sheetPng: v === 'json+image' ? await sheet(j.samples) : undefined, timeoutMs: 30000 });
          spent += res.costUsd;
          out[v].push({ k: j.r.k, kind: j.r.kind, y: j.r.y, tree: j.r.oof, score: res.score, predicates: res.predicates, latencyMs: res.latencyMs, costUsd: res.costUsd, inputTokens: res.inputTokens });
        } catch (e) {
          out[v].push({ k: j.r.k, kind: j.r.kind, y: j.r.y, tree: j.r.oof, score: NaN, predicates: {}, latencyMs: 0, costUsd: 0, inputTokens: 0, error: (e as Error).message });
        }
      }
    }));
    if (spent > 0.5) { console.log('spend cap reached'); break; }
  }
  const aucOf = (rows: (typeof out)[string], f: (x: (typeof out)[string][number]) => number, pred: (x: (typeof out)[string][number]) => boolean = () => true) => {
    const rr = rows.filter((x) => Number.isFinite(f(x)) && (x.y === 1 || pred(x)));
    return rocAuc(rr.map(f), rr.map((x) => x.y));
  };
  const table = ['| variant | n ok | AUC all | AUC easy | AUC hard | mean latency ms | cost USD (total) | tokens/call |', '|---|---|---|---|---|---|---|---|'];
  const first = out[variants[0]];
  table.push(`| Model A tree (out-of-fold) | ${first.length} | ${f3(aucOf(first, (x) => x.tree))} | ${f3(aucOf(first, (x) => x.tree, (x) => EASY.includes(x.kind)))} | ${f3(aucOf(first, (x) => x.tree, (x) => HARD.includes(x.kind)))} | <1 (features ~ms) | 0 | - |`);
  for (const v of variants) {
    const rows = out[v];
    if (!rows?.length) continue;
    const ok = rows.filter((x) => Number.isFinite(x.score));
    table.push(`| B ${v} | ${ok.length} | ${f3(aucOf(rows, (x) => x.score))} | ${f3(aucOf(rows, (x) => x.score, (x) => EASY.includes(x.kind)))} | ${f3(aucOf(rows, (x) => x.score, (x) => HARD.includes(x.kind)))} | ${mean(ok.map((x) => x.latencyMs)).toFixed(0)} | ${ok.reduce((a, x) => a + x.costUsd, 0).toFixed(4)} | ${mean(ok.map((x) => x.inputTokens)).toFixed(0)} |`);
    const ens = (x: (typeof rows)[number]) => (x.tree + x.score) / 2;
    table.push(`| ensemble A + B ${v} | ${ok.length} | ${f3(aucOf(rows, ens))} | ${f3(aucOf(rows, ens, (x) => EASY.includes(x.kind)))} | ${f3(aucOf(rows, ens, (x) => HARD.includes(x.kind)))} | | | |`);
  }
  console.log(table.join('\n'));
  console.log(`total spend $${spent.toFixed(4)}`);
  const errors = Object.values(out).flat().filter((x) => x.error).map((x) => x.error);
  if (errors.length) console.log(`${errors.length} errors, e.g. ${errors[0]}`);
  writeFileSync('out/realism/decisions-eval.json', JSON.stringify({ table, spent, out }, null, 1));
}
