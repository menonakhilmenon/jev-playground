// Group k-fold CV + ablations for the realism model, then fits the final model on all data.
//   npx tsx scripts/realism-train.ts            -> out/realism/cv.json, out/realism/train-report.md, data/realism/model.json
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { FEATURES, MODEL_FEATURES } from '../src/humanoid/realism/features.js';
import { gbdtImportance, serializeModel } from '../src/humanoid/realism/model.js';
import { columns, crossValidate, fitModel, type CvResult, type Dataset } from '../src/humanoid/realism/train.js';

const ds = JSON.parse(readFileSync('data/realism/dataset.json', 'utf8')) as Dataset;
mkdirSync('out/realism', { recursive: true });
const t0 = performance.now();

const POSE = FEATURES.filter((f) => f.group === 'pose').map((f) => f.name);
const DUR = FEATURES.filter((f) => f.durationLike).map((f) => f.name);
const MICRO = MODEL_FEATURES.filter((f) => /_p10$/.test(f) || ['hold_rms_mm', 'longest_still_s', 'longest_group_freeze_s'].includes(f) || f.startsWith('still_frac'));
const ROOTF = FEATURES.filter((f) => f.group === 'root').map((f) => f.name);
const variants: Record<string, { features: string[]; model?: 'gbdt' | 'logreg' }> = {
  gbdt: { features: MODEL_FEATURES },
  logreg: { features: MODEL_FEATURES, model: 'logreg' },
  'gbdt -pose': { features: MODEL_FEATURES.filter((f) => !POSE.includes(f)) },
  'gbdt -duration-like': { features: MODEL_FEATURES.filter((f) => !DUR.includes(f)) },
  'gbdt -pose -duration-like': { features: MODEL_FEATURES.filter((f) => !POSE.includes(f) && !DUR.includes(f)) },
  'gbdt -micro-motion (p10 speeds, env_p10, hold_rms, stillness)': { features: MODEL_FEATURES.filter((f) => !MICRO.includes(f)) },
  'gbdt -root (yaw/travel)': { features: MODEL_FEATURES.filter((f) => !ROOTF.includes(f)) },
  'pose only': { features: POSE },
  'window length only': { features: ['window_s'] },
  'stillness+speed only': { features: FEATURES.filter((f) => f.group === 'stillness' || f.group === 'speed').map((f) => f.name) },
};
const results: Record<string, CvResult> = {};
for (const [name, v] of Object.entries(variants)) {
  results[name] = crossValidate(ds, v.features, { model: v.model });
  const m = results[name].metrics;
  console.log(`${name.padEnd(28)} AUC ${m.auc.toFixed(3)} (w ${m.aucWeighted.toFixed(3)})  easy ${m.aucEasy.toFixed(3)}  hard ${m.aucHard.toFixed(3)}  acc ${m.accuracy.toFixed(3)}  ECE ${m.ece.toFixed(3)}  ` +
    Object.entries(m.aucByKind).map(([k, a]) => `${k} ${a.toFixed(2)}`).join(' '));
}

// Final model on all data + global importances.
const model = fitModel(ds, MODEL_FEATURES);
const X = columns(ds, MODEL_FEATURES);
const imp = gbdtImportance(model.gbdt, X);
const importance = MODEL_FEATURES.map((f, i) => ({ feature: f, meanAbsContribution: imp[i] })).sort((a, b) => b.meanAbsContribution - a.meanAbsContribution);
model.cv = Object.fromEntries(Object.entries(results).map(([k, r]) => [k, { ...r.metrics, reliability: undefined }]));
writeFileSync('data/realism/model.json', serializeModel(model));

// Inference latency (margin only).
const { gbdtMargin } = await import('../src/humanoid/realism/model.js');
const tL = performance.now();
let sink = 0;
for (let rep = 0; rep < 5; rep++) for (const x of X) sink += gbdtMargin(model.gbdt, x);
const perPred = (performance.now() - tL) / (5 * X.length);

writeFileSync('out/realism/cv.json', JSON.stringify({
  rows: ds.rows.map((r, i) => ({ k: r.k, g: r.g, y: r.y, kind: r.kind, t0: r.t0, t1: r.t1, oof: results.gbdt.oof[i], oofLogreg: results.logreg.oof[i], fold: results.gbdt.folds[i] })),
  metrics: Object.fromEntries(Object.entries(results).map(([k, r]) => [k, r.metrics])),
  importance,
  treeInferenceMs: perPred,
}));

const f3 = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : 'n/a');
const lines = [
  '| variant | AUC all | AUC all (length-balanced weights) | AUC easy (generated) | AUC hard | keyframe | compress | freeze | sync | acc | acc real | acc easy | acc hard | ECE | Brier |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ...Object.entries(results).map(([k, r]) => {
    const m = r.metrics;
    return `| ${k} | ${f3(m.auc)} | ${f3(m.aucWeighted)} | ${f3(m.aucEasy)} | ${f3(m.aucHard)} | ${f3(m.aucByKind.keyframe)} | ${f3(m.aucByKind.compress)} | ${f3(m.aucByKind.freeze)} | ${f3(m.aucByKind.sync)} | ${f3(m.accuracy)} | ${f3(m.accReal)} | ${f3(m.accEasy)} | ${f3(m.accHard)} | ${f3(m.ece)} | ${f3(m.brier)} |`;
  }),
  '',
  'Reliability (GBDT, out-of-fold):',
  '',
  '| bin | n | mean predicted | fraction real |',
  '|---|---|---|---|',
  ...results.gbdt.metrics.reliability.filter((b) => b.n).map((b) => `| ${b.lo.toFixed(1)}-${b.hi.toFixed(1)} | ${b.n} | ${b.meanPred.toFixed(3)} | ${b.fracPos.toFixed(3)} |`),
  '',
  'Top features (final model, mean |contribution| to the logit):',
  '',
  '| feature | mean abs contribution | real p50 | generated p50 |',
  '|---|---|---|---|',
  ...importance.slice(0, 15).map((r) => `| ${r.feature} | ${r.meanAbsContribution.toFixed(3)} | ${model.realRefs[r.feature].p50.toFixed(3)} | ${model.fakeRefs[r.feature].p50.toFixed(3)} |`),
  '',
  `Tree inference: ${(perPred * 1000).toFixed(1)} us per window (${sink > 0 ? '' : ''}${model.gbdt.trees.length} trees, depth ${model.gbdt.params.depth}).`,
];
writeFileSync('out/realism/train-report.md', lines.join('\n') + '\n');
console.log(lines.join('\n'));
console.log(`done in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
