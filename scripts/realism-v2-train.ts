// Realism v2 (improvement #10): corpus, group k-fold CV (v1 features vs v1 + v2 features) and the model file.
//
//   npx tsx scripts/realism-v2-train.ts [--rebuild] [--k 5]
//
// REAL (label 1): every motionlib take (data/motionlib/tracks.json.gz, 174 takes, 30 fps, <= 20 s) + its mirror.
//   Group = performer (index.clips[].performer): Bandai = dataset (bandai-1 / bandai-2), CMU = subject.
// HARD NEGATIVES (label 0, same performer group): keyframe / compress / freeze / sync variants of each take (augment.ts).
// GENERATED (label 0): every recorded decision set compiled with today's engine (motionlib sets both with and without
//   segments), plus the stored clips of the anchor / self-correct records. Group = normalized prompt. Deduped by keys.
// Windows: 1.5-4 s random length, stride 1 s (freeze: windows overlapping an inserted hold).
// Outputs: out/realism/v2-dataset.json (feature cache), out/realism/v2-cv.{md,json}, data/realism/model-v2.json.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import type { ClipTrack, MotionLibIndex } from '../src/humanoid/motionlib/types.js';
import { compileClipDetailed } from '../src/humanoid/compile.js';
import { compressClip, freezeClip, keyframeClip, mirrorClip, mulberry32, seedOf } from '../src/humanoid/realism/augment.js';
import { computeFeaturesV2, FEATURE_NAMES_V2, V1_NAMES_IN_V2, V2_ONLY_NAMES, FEATURES_V2 } from '../src/humanoid/realism/features-v2.js';
import { denseFramesV2, poolExclusion, realismGroupKey, trackToClip, type RealismV2File } from '../src/humanoid/realism/v2.js';
import { loadPosePool } from '../src/humanoid/realism/index.js';
import { featureRefs, gbdtImportance, gbdtMargin, groupKFold, rocAuc, sigmoid, trainGbdt, type GbdtParams } from '../src/humanoid/realism/model.js';
import { rowWeights, type DatasetRow } from '../src/humanoid/realism/train.js';
import { syncClip } from '../src/humanoid/realism/augment.js';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const K = Number(val('--k') ?? 5);
const OUT = 'out/realism';
const CACHE = `${OUT}/v2-dataset.json`;
mkdirSync(OUT, { recursive: true });

interface Item { key: string; clip: HumanoidClip; y: 0 | 1; kind: string; group: string; source: string; holds?: Array<[number, number]>; upperOnly?: boolean }
interface Row { k: string; g: string; y: 0 | 1; kind: string; src: string; t0: number; t1: number; x: number[] }

const readJson = <T,>(p: string): T | undefined => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : undefined);

function buildItems(): Item[] {
  const items: Item[] = [];
  const index = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as MotionLibIndex;
  const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString('utf8')) as Record<string, ClipTrack>;
  const upper = new Set(index.segments.filter((s) => s.upperOnly).map((s) => s.clip));
  for (const c of index.clips) {
    const tr = tracks[c.id];
    if (!tr || tr.frames.length < 40) continue;
    const real = trackToClip(tr, c.description || c.label);
    const g = realismGroupKey({ kind: 'real', performer: c.performer });
    const rng = mulberry32(seedOf(real.id));
    const mir = mirrorClip(real);
    const u = upper.has(c.id);
    items.push({ key: real.id, clip: real, y: 1, kind: 'real', group: g, source: c.source, upperOnly: u });
    items.push({ key: mir.id, clip: mir, y: 1, kind: 'mirror', group: g, source: c.source, upperOnly: u });
    const base = (i: number) => (i % 2 ? mir : real);
    items.push({ key: real.id + '~keyframe', clip: keyframeClip(base(0), rng), y: 0, kind: 'keyframe', group: g, source: 'aug' });
    items.push({ key: real.id + '~compress', clip: compressClip(base(1), 2), y: 0, kind: 'compress', group: g, source: 'aug' });
    const fr = freezeClip(base(0), rng);
    items.push({ key: real.id + '~freeze', clip: fr.clip, y: 0, kind: 'freeze', group: g, source: 'aug', holds: fr.holds });
    items.push({ key: real.id + '~sync', clip: syncClip(base(1), rng), y: 0, kind: 'sync', group: g, source: 'aug' });
  }

  const seen = new Set<string>();
  const addGen = (source: string, prompt: string, clip: HumanoidClip, key: string) => {
    if (clip.durationMs < 1200) return;
    const h = createHash('sha1').update(JSON.stringify(clip.keys)).update(String(clip.durationMs)).update(JSON.stringify((clip as { lively?: unknown }).lively ?? null)).digest('hex');
    if (seen.has(h)) return;
    seen.add(h);
    items.push({ key: `${source}:${key}`, clip, y: 0, kind: 'gen', group: realismGroupKey({ kind: 'gen', prompt }), source });
  };
  const compile = (source: string, prompt: string, d: SequenceDecision, key: string, noSegments = false) => {
    try { addGen(source, prompt, compileClipDetailed(d, noSegments ? { noSegments: true } : {}).clip, key + (noSegments ? '~poses' : '')); }
    catch (e) { console.warn(`[skip] ${source}:${key}: ${(e as Error).message.slice(0, 120)}`); }
  };
  type Entries = { entries?: Record<string, { prompt: string; decision: SequenceDecision }> };
  const entrySet = (path: string, source: string, both = false) => {
    const j = readJson<Entries>(path);
    for (const [id, e] of Object.entries(j?.entries ?? {})) {
      if (!e?.decision?.beats) continue;
      compile(source, e.prompt ?? e.decision.prompt, e.decision, id);
      if (both && e.decision.beats.some((b) => b.segment)) compile(source, e.prompt ?? e.decision.prompt, e.decision, id, true);
    }
  };
  for (const f of readdirSync('data/quality').filter((f) => /^decisions.*\.json$/.test(f)).sort()) {
    const name = f.replace(/^decisions-?|\.json$/g, '') || 'base';
    entrySet(`data/quality/${f}`, `quality/${name.startsWith('motionlib') ? 'motionlib' : name.startsWith('personality') ? 'personality' : name}`, true);
  }
  for (const f of ['decisions-broad.json', 'decisions-broad-lively.json']) entrySet(`out/blandness/${f}`, f.includes('lively') ? 'lively' : 'blandness-broad');
  for (const f of readdirSync('out/lively').filter((f) => /^decisions-.*\.json$/.test(f)).sort()) entrySet(`out/lively/${f}`, 'lively');
  for (const f of readdirSync('out/motionlib').filter((f) => /^decisions-.*\.json$/.test(f)).sort()) entrySet(`out/motionlib/${f}`, 'motionlib', true);
  for (const r of readdirSync('out/script-iter').filter((d) => existsSync(`out/script-iter/${d}/decisions.json`)).sort()) entrySet(`out/script-iter/${r}/decisions.json`, 'script-iter');
  type Rec = { items: Array<{ id: string; prompt: string; before?: { decision?: SequenceDecision; clip?: HumanoidClip }; after?: { decision?: SequenceDecision; clip?: HumanoidClip }; afterSc?: { decision?: SequenceDecision } }> };
  const recs: Array<[string, string]> = [
    ...readdirSync('out/anchor').filter((f) => /^record.*\.json$/.test(f)).sort().map((f) => [`out/anchor/${f}`, 'anchor'] as [string, string]),
    ['out/selfcorrect/record.json', 'selfcorrect'],
  ];
  for (const [p, source] of recs) {
    const j = readJson<Rec>(p);
    for (const it of j?.items ?? []) {
      for (const v of ['before', 'after', 'afterSc'] as const) {
        const x = it[v] as { decision?: SequenceDecision; clip?: HumanoidClip } | undefined;
        if (x?.decision?.beats) compile(source, it.prompt, x.decision, `${p}#${it.id}/${v}`);
        if (x?.clip?.keys) addGen(source, it.prompt, x.clip, `${p}#${it.id}/${v}/stored`);
      }
    }
  }
  return items;
}

function windowsOf(it: Item): Array<[number, number]> {
  const rng = mulberry32(seedOf('v2win:' + it.key));
  const D = it.clip.durationMs;
  const out: Array<[number, number]> = [];
  for (let s = 0; s < D; s += 1000) {
    const L = Math.round(1500 + rng() * 2500);
    if (s === 0 && D <= L) { out.push([0, D]); break; }
    if (s + L > D) continue;
    out.push([s, s + L]);
  }
  if (!out.length) out.push([0, D]);
  if (it.holds) return out.filter(([a, b]) => it.holds!.some(([h0, h1]) => Math.min(b, h1) - Math.max(a, h0) >= 300));
  return out;
}

// ---------------- dataset (cached) ----------------
let rows: Row[];
let corpus: Record<string, unknown>;
if (existsSync(CACHE) && !argv.includes('--rebuild')) {
  const c = JSON.parse(readFileSync(CACHE, 'utf8')) as { features: string[]; rows: Row[]; corpus: Record<string, unknown> };
  if (c.features.join() !== FEATURE_NAMES_V2.join()) throw new Error('feature list changed: run with --rebuild');
  rows = c.rows; corpus = c.corpus;
  console.log(`[v2] cached dataset: ${rows.length} windows`);
} else {
  const t0 = performance.now();
  const items = buildItems();
  console.log(`[v2] corpus: ${items.length} clips (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  const pool = loadPosePool();
  rows = [];
  let done = 0;
  for (const it of items) {
    const frames = denseFramesV2(it.clip);
    const excl = it.y === 1 || it.source === 'aug' ? poolExclusion(it.key.split('~')[0], pool) : undefined;
    for (const [a, b] of windowsOf(it)) {
      const s = frames.filter((f) => f.t >= a - 1e-6 && f.t <= b + 1e-6);
      if (s.length < 6) continue;
      const f = computeFeaturesV2(s, { pool, excludeSource: excl });
      rows.push({ k: it.key, g: it.group, y: it.y, kind: it.kind, src: it.source, t0: a, t1: b, x: FEATURE_NAMES_V2.map((n) => Number(f.values[n].toPrecision(5))) });
    }
    if (++done % 200 === 0) console.log(`[v2] ${done}/${items.length} clips, ${rows.length} windows (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
  }
  const by = (f: (i: Item) => string) => Object.fromEntries([...new Set(items.map(f))].sort().map((k) => [k, items.filter((i) => f(i) === k).length]));
  corpus = {
    clips: items.length,
    realTakes: items.filter((i) => i.kind === 'real').length,
    upperOnlyTakes: items.filter((i) => i.kind === 'real' && i.upperOnly).length,
    clipsByKind: by((i) => i.kind),
    genClipsBySource: by((i) => (i.kind === 'gen' ? i.source : '_not_gen')),
    groups: new Set(items.map((i) => i.group)).size,
    performers: [...new Set(items.filter((i) => i.y === 1).map((i) => i.group))].sort(),
  };
  writeFileSync(CACHE, JSON.stringify({ features: FEATURE_NAMES_V2, corpus, rows }));
  console.log(`[v2] dataset: ${rows.length} windows (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
}

// ---------------- CV ----------------
const groups = rows.map((r) => r.g);
const folds = groupKFold(groups, K, 1, (g) => (g.startsWith('perf:') ? 'real' : 'gen'));
const groupFold: Record<string, number> = {};
rows.forEach((r, i) => { groupFold[r.g] = folds[i]; });
const weights = rowWeights(rows.map((r) => ({ k: r.k, g: r.g, y: r.y, kind: r.kind, t0: r.t0, t1: r.t1, x: [(r.t1 - r.t0) / 1000] }) as DatasetRow), ['window_s']);
const FULL: Partial<GbdtParams> = { rounds: 160, depth: 3 };
const FOLD: Partial<GbdtParams> = { rounds: 120, depth: 3 };

function cols(names: string[]): number[][] {
  const idx = names.map((n) => FEATURE_NAMES_V2.indexOf(n));
  return rows.map((r) => idx.map((i) => r.x[i]));
}
function cv(names: string[]) {
  const X = cols(names);
  const oof = new Array(rows.length).fill(NaN);
  const models = [];
  for (let f = 0; f < K; f++) {
    const tr = rows.map((_, i) => i).filter((i) => folds[i] !== f);
    const m = trainGbdt(tr.map((i) => X[i]), tr.map((i) => rows[i].y), tr.map((i) => weights[i]), names, FOLD);
    for (let i = 0; i < rows.length; i++) if (folds[i] === f) oof[i] = sigmoid(gbdtMargin(m, X[i]));
    models.push(m);
    console.log(`[v2] cv ${names.length} features: fold ${f + 1}/${K}`);
  }
  return { oof, models, X };
}
const V1F = V1_NAMES_IN_V2;
const V2F = FEATURE_NAMES_V2;
const a1 = cv(V1F);
const a2 = cv(V2F);
// Ablations (reported only): shortcut checks. Real takes always drift a little in root yaw and never sit perfectly still
// (sensor noise floor); generated clips do both. A model leaning on these is gameable.
const ROOT_F = ['yaw_rate', 'root_speed'];
const FLOOR_F = ['hips_speed_p10', 'ankles_speed_p10', 'wrists_speed_p10', 'elbows_speed_p10', 'head_speed_p10', 'env_p10', 'hold_rms_mm', 'still_frac_05'];
const ablations = argv.includes('--no-ablations') ? [] : [
  { name: 'v2 without root yaw/travel', feats: V2F.filter((f) => !ROOT_F.includes(f)) },
  { name: 'v2 without root + noise-floor features', feats: V2F.filter((f) => !ROOT_F.includes(f) && !FLOOR_F.includes(f)) },
].map((a) => ({ ...a, r: cv(a.feats) }));

const auc = (pred: (r: Row) => boolean, oof: number[]) => {
  const i = rows.map((_, k) => k).filter((k) => rows[k].y === 1 || pred(rows[k]));
  return rocAuc(i.map((k) => oof[k]), i.map((k) => rows[k].y));
};
/** Clip-level: mean window probability per clip key (positives vs the selected negatives). */
const clipAuc = (pred: (r: Row) => boolean, oof: number[]) => {
  const m = new Map<string, { s: number; n: number; y: number }>();
  rows.forEach((r, k) => { if (r.y === 1 || pred(r)) { const e = m.get(r.k) ?? { s: 0, n: 0, y: r.y }; e.s += oof[k]; e.n++; m.set(r.k, e); } });
  const v = [...m.values()];
  return rocAuc(v.map((e) => e.s / e.n), v.map((e) => e.y));
};
const neg = rows.filter((r) => r.y === 0);
const kinds = [...new Set(neg.map((r) => r.kind))].sort();
const sources = [...new Set(neg.filter((r) => r.kind === 'gen').map((r) => r.src))].sort();
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const byKind = Object.fromEntries(kinds.map((k) => [k, { n: neg.filter((r) => r.kind === k).length, auc: r3(auc((r) => r.kind === k, a2.oof)), aucV1: r3(auc((r) => r.kind === k, a1.oof)), clipAuc: r3(clipAuc((r) => r.kind === k, a2.oof)), clipAucV1: r3(clipAuc((r) => r.kind === k, a1.oof)) }]));
const bySource = Object.fromEntries(sources.map((s) => [s, { n: neg.filter((r) => r.kind === 'gen' && r.src === s).length, auc: r3(auc((r) => r.kind === 'gen' && r.src === s, a2.oof)), aucV1: r3(auc((r) => r.kind === 'gen' && r.src === s, a1.oof)), clipAuc: r3(clipAuc((r) => r.kind === 'gen' && r.src === s, a2.oof)), clipAucV1: r3(clipAuc((r) => r.kind === 'gen' && r.src === s, a1.oof)) }]));
const ablationRows = ablations.map((a) => ({ name: a.name, n: a.feats.length, auc: r3(auc(() => true, a.r.oof)), clipAuc: r3(clipAuc(() => true, a.r.oof)), byKind: Object.fromEntries(kinds.map((k) => [k, r3(auc((r) => r.kind === k, a.r.oof))])) }));
const aucAll = r3(auc(() => true, a2.oof)), aucAllV1 = r3(auc(() => true, a1.oof));
const clipAll = r3(clipAuc(() => true, a2.oof)), clipAllV1 = r3(clipAuc(() => true, a1.oof));
const realAcc = (oof: number[]) => r3(rows.filter((r) => r.y === 1).length ? rows.map((r, k) => [r, oof[k]] as const).filter(([r]) => r.y === 1).filter(([, p]) => p >= 0.5).length / rows.filter((r) => r.y === 1).length : NaN);
const genAcc = (oof: number[]) => r3(rows.map((r, k) => [r, oof[k]] as const).filter(([r]) => r.kind === 'gen').filter(([, p]) => p < 0.5).length / Math.max(1, rows.filter((r) => r.kind === 'gen').length));

// ---------------- full model ----------------
const full = trainGbdt(a2.X, rows.map((r) => r.y), weights, V2F, FULL);
const imp = gbdtImportance(full, a2.X.filter((_, i) => i % 3 === 0));
const importance = V2F.map((f, k) => ({ feature: f, v2: V2_ONLY_NAMES.includes(f), importance: r3(imp[k]) })).sort((a, b) => b.importance - a.importance);
const realRows = a2.X.filter((_, i) => rows[i].y === 1);
const genRows = a2.X.filter((_, i) => rows[i].kind === 'gen');
const refs = featureRefs(realRows, V2F);
const genRefs = featureRefs(genRows, V2F);
const file: RealismV2File = {
  version: 2,
  createdAt: new Date().toISOString(),
  features: V2F,
  full,
  folds: a2.models,
  groupFold,
  realRefs: refs,
  cv: {
    k: K, auc: aucAll, aucV1Features: aucAllV1,
    byKind: Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, { n: v.n, auc: v.auc, aucV1: v.aucV1 }])),
    bySource: Object.fromEntries(Object.entries(bySource).map(([k, v]) => [k, { n: v.n, auc: v.auc, aucV1: v.aucV1 }])),
  },
};
const json = JSON.stringify(file);
writeFileSync('data/realism/model-v2.json', json);
console.log(`[v2] wrote data/realism/model-v2.json (${(json.length / 1e6).toFixed(2)} MB)`);

const summary = {
  corpus, windows: rows.length, windowsByKind: Object.fromEntries(['real', 'mirror', ...kinds].map((k) => [k, rows.filter((r) => r.kind === k).length])),
  k: K, folds: 'group k-fold by performer (real + its augmentations) / normalized prompt (generated), stratified real/gen',
  overall: { auc: aucAll, aucV1: aucAllV1, clipAuc: clipAll, clipAucV1: clipAllV1, realAcc: realAcc(a2.oof), realAccV1: realAcc(a1.oof), genAcc: genAcc(a2.oof), genAccV1: genAcc(a1.oof) },
  byKind, bySource, importance, ablations: ablationRows,
  refs: Object.fromEntries(V2_ONLY_NAMES.map((f) => [f, { realP50: refs[f].p50, genP50: genRefs[f].p50, realP10: refs[f].p10, realP90: refs[f].p90 }])),
};
writeFileSync(`${OUT}/v2-cv.json`, JSON.stringify(summary, null, 1));
const desc = new Map(FEATURES_V2.map((f) => [f.name, f.desc]));
const md = [
  '# Realism v2: group k-fold CV (scripts/realism-v2-train.ts)', '',
  `Windows: ${rows.length} (${Object.entries(summary.windowsByKind).map(([k, v]) => `${k} ${v}`).join(', ')}). Clips: ${JSON.stringify(corpus.clipsByKind)}. Groups: ${corpus.groups}.`, '',
  `Folds: ${summary.folds}, k = ${K}. Same folds and weights for both feature sets. "v1 features" = the ${V1F.length} features of the shipped realism model; "v2" adds ${V2_ONLY_NAMES.length} blandness features (${V2F.length} total). Window AUC = real windows vs that negative kind; clip AUC = mean window probability per clip.`, '',
  '| negatives | windows | window AUC v1 feat. | window AUC v2 | clip AUC v1 feat. | clip AUC v2 |', '|---|---|---|---|---|---|',
  `| **all** | ${neg.length} | ${aucAllV1} | **${aucAll}** | ${clipAllV1} | **${clipAll}** |`,
  ...kinds.map((k) => `| kind ${k} | ${byKind[k].n} | ${byKind[k].aucV1} | ${byKind[k].auc} | ${byKind[k].clipAucV1} | ${byKind[k].clipAuc} |`),
  ...sources.map((s) => `| gen source ${s} | ${bySource[s].n} | ${bySource[s].aucV1} | ${bySource[s].auc} | ${bySource[s].clipAucV1} | ${bySource[s].clipAuc} |`),
  ...(ablationRows.length ? ['', '## Ablations (shortcut checks; window AUC)', '', `| feature set | n | all | clip | ${kinds.join(' | ')} |`, `|---|---|---|---|${kinds.map(() => '---|').join('')}`,
    `| v1 features | ${V1F.length} | ${aucAllV1} | ${clipAllV1} | ${kinds.map((k) => byKind[k].aucV1).join(' | ')} |`,
    `| v2 (shipped) | ${V2F.length} | ${aucAll} | ${clipAll} | ${kinds.map((k) => byKind[k].auc).join(' | ')} |`,
    ...ablationRows.map((a) => `| ${a.name} | ${a.n} | ${a.auc} | ${a.clipAuc} | ${kinds.map((k) => a.byKind[k]).join(' | ')} |`)] : []),
  '', `Accuracy at 0.5: real windows ${summary.overall.realAccV1} → ${summary.overall.realAcc}; generated windows ${summary.overall.genAccV1} → ${summary.overall.genAcc}.`, '',
  '## Feature importance (full model, mean |Saabas contribution|)', '', '| feature | new in v2 | importance | description |', '|---|---|---|---|',
  ...importance.slice(0, 25).map((r) => `| ${r.feature} | ${r.v2 ? 'yes' : ''} | ${r.importance} | ${desc.get(r.feature)} |`),
  '', '## v2 features: real vs generated medians', '', '| feature | real p10 / p50 / p90 | generated p50 |', '|---|---|---|',
  ...V2_ONLY_NAMES.map((f) => `| ${f} | ${r3(refs[f].p10)} / ${r3(refs[f].p50)} / ${r3(refs[f].p90)} | ${r3(genRefs[f].p50)} |`),
];
writeFileSync(`${OUT}/v2-cv.md`, md.join('\n') + '\n');
console.log(md.slice(0, 40).join('\n'));
