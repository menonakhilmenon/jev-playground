// Training / cross-validation helpers over data/realism/dataset.json (node scripts and tests).
import { FEATURE_INDEX, MODEL_FEATURES } from './features.js';
import {
  accuracy, featureRefs, rocAucWeighted, gbdtMargin, groupKFold, logregMargin, reliability, rocAuc, sigmoid, trainGbdt, trainLogreg,
  type GbdtModel, type GbdtParams, type RealismModelFile,
} from './model.js';

export interface DatasetRow { k: string; g: string; y: 0 | 1; kind: string; t0: number; t1: number; x: number[] }
export interface Dataset { features: string[]; rows: DatasetRow[]; counts?: unknown }

export const HARD = ['keyframe', 'compress', 'freeze', 'sync'];
export const EASY = ['gen', 'gen_legacy'];

const LEN_EDGES = [1.75, 2.5, 3.5];
const lenBin = (sec: number) => LEN_EDGES.filter((e) => sec >= e).length;

/**
 * Class balance: positives sum to 1, easy negatives to 0.5, hard negatives to 0.5 (0.125 per hard kind).
 * Within each bucket, rows are also re-weighted so the window-length distribution matches the positives' (generated
 * clips are shorter, so without this a model could key on window length).
 */
export function rowWeights(rows: DatasetRow[], features?: string[]): number[] {
  const cnt = new Map<string, number>();
  const bucket = (r: DatasetRow) => (r.y === 1 ? 'pos' : EASY.includes(r.kind) ? 'easy' : r.kind);
  for (const r of rows) cnt.set(bucket(r), (cnt.get(bucket(r)) ?? 0) + 1);
  const hardKinds = HARD.filter((k) => cnt.has(k));
  const mass = (b: string) => (b === 'pos' ? 1 : b === 'easy' ? (hardKinds.length ? 0.5 : 1) : (cnt.has('easy') ? 0.5 : 1) / hardKinds.length);
  const wi = features ? features.indexOf('window_s') : -1;
  const lenW = new Map<string, number>();
  if (wi >= 0) {
    const binCnt = new Map<string, number>();
    for (const r of rows) { const k = `${bucket(r)}|${lenBin(r.x[wi])}`; binCnt.set(k, (binCnt.get(k) ?? 0) + 1); }
    const posN = cnt.get('pos') ?? 0;
    for (const [k, c] of binCnt) {
      const [b, bin] = k.split('|');
      const target = posN ? (binCnt.get(`pos|${bin}`) ?? 0) / posN : 0.25;
      lenW.set(k, (target * cnt.get(b)!) / c);
    }
  }
  const n = rows.length;
  return rows.map((r) => (mass(bucket(r)) / cnt.get(bucket(r))!) * (n / 2) * (wi >= 0 ? lenW.get(`${bucket(r)}|${lenBin(r.x[wi])}`)! : 1));
}

export function columns(ds: Dataset, names: string[]): number[][] {
  const idx = names.map((n) => ds.features.indexOf(n));
  if (idx.some((i) => i < 0)) throw new Error(`unknown feature in ${names}`);
  return ds.rows.map((r) => idx.map((i) => r.x[i]));
}

export const stratum = (g: string) => (g.startsWith('real:') ? 'real' : 'gen');

export interface CvResult {
  model: 'gbdt' | 'logreg';
  features: string[];
  oof: number[];
  folds: number[];
  metrics: Metrics;
}

export interface Metrics {
  auc: number;
  /** AUC with the training weights (class + window-length balance). */
  aucWeighted: number;
  aucEasy: number;
  aucHard: number;
  aucByKind: Record<string, number>;
  accuracy: number;
  accEasy: number;
  accHard: number;
  accReal: number;
  ece: number;
  brier: number;
  reliability: ReturnType<typeof reliability>['bins'];
}

export function metricsFor(rows: DatasetRow[], probs: number[], weights?: number[]): Metrics {
  const sub = (pred: (r: DatasetRow) => boolean) => {
    const i = rows.map((r, k) => k).filter((k) => rows[k].y === 1 || pred(rows[k]));
    return rocAuc(i.map((k) => probs[k]), i.map((k) => rows[k].y));
  };
  const acc = (pred: (r: DatasetRow) => boolean) => {
    const i = rows.map((_, k) => k).filter((k) => pred(rows[k]));
    return accuracy(i.map((k) => probs[k]), i.map((k) => rows[k].y));
  };
  const rel = reliability(probs, rows.map((r) => r.y));
  return {
    auc: rocAuc(probs, rows.map((r) => r.y)),
    aucWeighted: weights ? rocAucWeighted(probs, rows.map((r) => r.y), weights) : NaN,
    aucEasy: sub((r) => EASY.includes(r.kind)),
    aucHard: sub((r) => HARD.includes(r.kind)),
    aucByKind: Object.fromEntries([...HARD, ...EASY].map((k) => [k, sub((r) => r.kind === k)])),
    accuracy: acc(() => true),
    accEasy: acc((r) => EASY.includes(r.kind)),
    accHard: acc((r) => HARD.includes(r.kind)),
    accReal: acc((r) => r.y === 1),
    ece: rel.ece,
    brier: rel.brier,
    reliability: rel.bins,
  };
}

export function crossValidate(ds: Dataset, features: string[], opts: { k?: number; seed?: number; model?: 'gbdt' | 'logreg'; params?: Partial<GbdtParams>; keep?: (r: DatasetRow) => boolean } = {}): CvResult {
  const k = opts.k ?? 5;
  const X = columns(ds, features);
  const y = ds.rows.map((r) => r.y);
  const w = rowWeights(ds.rows, ds.features);
  const folds = groupKFold(ds.rows.map((r) => r.g), k, opts.seed ?? 1, stratum);
  const oof = new Array(ds.rows.length).fill(NaN);
  for (let f = 0; f < k; f++) {
    const tr = ds.rows.map((_, i) => i).filter((i) => folds[i] !== f && (!opts.keep || opts.keep(ds.rows[i])));
    const te = ds.rows.map((_, i) => i).filter((i) => folds[i] === f);
    if (opts.model === 'logreg') {
      const m = trainLogreg(tr.map((i) => X[i]), tr.map((i) => y[i]), tr.map((i) => w[i]), features);
      for (const i of te) oof[i] = sigmoid(logregMargin(m, X[i]));
    } else {
      const m = trainGbdt(tr.map((i) => X[i]), tr.map((i) => y[i]), tr.map((i) => w[i]), features, opts.params);
      for (const i of te) oof[i] = sigmoid(gbdtMargin(m, X[i]));
    }
  }
  return { model: opts.model ?? 'gbdt', features, oof, folds, metrics: metricsFor(ds.rows, oof, w) };
}

export function fitModel(ds: Dataset, features: string[] = MODEL_FEATURES, opts: { params?: Partial<GbdtParams>; keep?: (r: DatasetRow) => boolean } = {}): RealismModelFile {
  const keepIdx = ds.rows.map((_, i) => i).filter((i) => !opts.keep || opts.keep(ds.rows[i]));
  const rows = keepIdx.map((i) => ds.rows[i]);
  const X = columns({ ...ds, rows }, features);
  const w = rowWeights(rows, ds.features);
  const gbdt: GbdtModel = trainGbdt(X, rows.map((r) => r.y), w, features, opts.params);
  const allF = ds.features.filter((f) => !FEATURE_INDEX.get(f)?.excluded);
  const XA = columns({ ...ds, rows }, allF);
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    features,
    gbdt,
    realRefs: featureRefs(XA.filter((_, i) => rows[i].y === 1), allF),
    fakeRefs: featureRefs(XA.filter((_, i) => rows[i].y === 0 && EASY.includes(rows[i].kind)), allF),
  };
}
