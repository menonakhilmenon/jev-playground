// Model A: gradient-boosted shallow regression trees on the logistic loss (plain TS), plus a logistic-regression
// baseline, group k-fold CV and evaluation metrics. JSON export/import; per-prediction feature contributions
// (Saabas path attribution: exact decomposition of the margin into bias + one term per feature).

import { mulberry32 } from './augment.js';

// ---------------- GBDT ----------------
/** Flat tree node. Leaf when f < 0. `v` is the (learning-rate scaled) node value, also stored on internal nodes. */
export interface TreeNode { f: number; thr: number; l: number; r: number; v: number }

export interface GbdtModel {
  kind: 'gbdt';
  features: string[];
  base: number;
  trees: TreeNode[][];
  params: GbdtParams;
}

export interface GbdtParams {
  rounds: number;
  depth: number;
  lr: number;
  lambda: number;
  minChildHess: number;
  subsample: number;
  colsample: number;
  bins: number;
  seed: number;
}
export const DEFAULT_GBDT: GbdtParams = { rounds: 120, depth: 3, lr: 0.1, lambda: 1, minChildHess: 1, subsample: 0.8, colsample: 0.8, bins: 32, seed: 7 };

export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

function quantileThresholds(col: number[], bins: number): number[] {
  const s = [...col].sort((a, b) => a - b);
  const uniq: number[] = [];
  for (const x of s) if (!uniq.length || x > uniq[uniq.length - 1]) uniq.push(x);
  if (uniq.length <= bins) return uniq.slice(0, -1).map((x, i) => (x + uniq[i + 1]) / 2);
  const out: number[] = [];
  for (let b = 1; b < bins; b++) {
    const v = s[Math.floor((b / bins) * (s.length - 1))];
    const k = uniq.findIndex((u) => u >= v);
    const next = uniq[Math.min(uniq.length - 1, k + 1)];
    const thr = (uniq[k] + next) / 2;
    if (!out.length || thr > out[out.length - 1]) out.push(thr);
  }
  return out;
}

/** Index of the first threshold >= x (so x <= thr[b] <=> bin <= b). */
function binOf(thr: number[], x: number): number {
  let lo = 0, hi = thr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (thr[m] < x) lo = m + 1; else hi = m;
  }
  return lo;
}

export function trainGbdt(X: number[][], y: number[], w: number[], features: string[], p: Partial<GbdtParams> = {}): GbdtModel {
  const P = { ...DEFAULT_GBDT, ...p };
  const n = X.length, F = features.length;
  const rng = mulberry32(P.seed);
  const wsum = w.reduce((a, b) => a + b, 0);
  const W = w.map((x) => (x * n) / wsum);
  const pos = y.reduce((a, yi, i) => a + yi * W[i], 0) / n;
  const base = Math.log(Math.max(1e-6, pos) / Math.max(1e-6, 1 - pos));
  const thr = Array.from({ length: F }, (_, f) => quantileThresholds(X.map((r) => r[f]), P.bins));
  const B = X.map((r) => r.map((x, f) => binOf(thr[f], x)));
  const margin = new Array(n).fill(base);
  const trees: TreeNode[][] = [];
  const g = new Array(n).fill(0), h = new Array(n).fill(0);

  for (let round = 0; round < P.rounds; round++) {
    for (let i = 0; i < n; i++) {
      const pi = sigmoid(margin[i]);
      g[i] = W[i] * (pi - y[i]);
      h[i] = W[i] * Math.max(1e-6, pi * (1 - pi));
    }
    const rows: number[] = [];
    for (let i = 0; i < n; i++) if (rng() < P.subsample) rows.push(i);
    const cols: number[] = [];
    for (let f = 0; f < F; f++) if (rng() < P.colsample) cols.push(f);
    if (!cols.length) cols.push(Math.floor(rng() * F));
    const tree: TreeNode[] = [];
    const build = (idx: number[], depth: number): number => {
      let G = 0, H = 0;
      for (const i of idx) { G += g[i]; H += h[i]; }
      const id = tree.length;
      tree.push({ f: -1, thr: 0, l: -1, r: -1, v: (-G / (H + P.lambda)) * P.lr });
      if (depth >= P.depth || idx.length < 4) return id;
      const parentScore = (G * G) / (H + P.lambda);
      let best = { gain: 1e-9, f: -1, b: -1 };
      for (const f of cols) {
        const nb = thr[f].length + 1;
        if (nb < 2) continue;
        const hg = new Float64Array(nb), hh = new Float64Array(nb);
        for (const i of idx) { const b = B[i][f]; hg[b] += g[i]; hh[b] += h[i]; }
        let GL = 0, HL = 0;
        for (let b = 0; b < nb - 1; b++) {
          GL += hg[b]; HL += hh[b];
          const GR = G - GL, HR = H - HL;
          if (HL < P.minChildHess || HR < P.minChildHess) continue;
          const gain = (GL * GL) / (HL + P.lambda) + (GR * GR) / (HR + P.lambda) - parentScore;
          if (gain > best.gain) best = { gain, f, b };
        }
      }
      if (best.f < 0) return id;
      const L: number[] = [], R: number[] = [];
      for (const i of idx) (B[i][best.f] <= best.b ? L : R).push(i);
      tree[id].f = best.f;
      tree[id].thr = thr[best.f][best.b];
      tree[id].l = build(L, depth + 1);
      tree[id].r = build(R, depth + 1);
      return id;
    };
    build(rows, 0);
    trees.push(tree);
    for (let i = 0; i < n; i++) margin[i] += leafValue(tree, X[i]);
  }
  return { kind: 'gbdt', features, base, trees, params: P };
}

function leafValue(tree: TreeNode[], x: number[]): number {
  let k = 0;
  while (tree[k].f >= 0) k = x[tree[k].f] <= tree[k].thr ? tree[k].l : tree[k].r;
  return tree[k].v;
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 erf, |error| < 1.5e-7). */
export function normCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * (Math.abs(z) / Math.SQRT2));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** A soft split for one feature: compare g(x) with g(thr) under Gaussian noise of SD sigma (in g's space). */
export interface SoftSplit { g: (v: number) => number; sigma: number }

/**
 * Saabas contributions of a GBDT whose splits on some features are soft: at a split on feature f with soft[f], the
 * row goes left with probability normCdf((g(thr) - g(x)) / sigma) and both branches are followed with their weights.
 * The margin is then the expected margin under that input noise, so the model's response to f is a smooth ramp
 * instead of a step at each threshold. Features without an entry split hard (soft = [] is gbdtContributions).
 */
export function gbdtContributionsSoft(m: GbdtModel, x: number[], soft: Array<SoftSplit | undefined>): { bias: number; contrib: number[] } {
  const contrib = new Array(m.features.length).fill(0);
  let bias = m.base;
  for (const t of m.trees) {
    bias += t[0].v;
    const visit = (k: number, w: number) => {
      const nd = t[k];
      if (nd.f < 0 || w < 1e-9) return;
      const s = soft[nd.f];
      const pl = s ? normCdf((s.g(nd.thr) - s.g(x[nd.f])) / s.sigma) : x[nd.f] <= nd.thr ? 1 : 0;
      contrib[nd.f] += w * (pl * t[nd.l].v + (1 - pl) * t[nd.r].v - nd.v);
      if (pl > 0) visit(nd.l, w * pl);
      if (pl < 1) visit(nd.r, w * (1 - pl));
    };
    visit(0, 1);
  }
  return { bias, contrib };
}

export function gbdtMargin(m: GbdtModel, x: number[]): number {
  let s = m.base;
  for (const t of m.trees) s += leafValue(t, x);
  return s;
}

/** Saabas contributions: margin = bias + sum(contrib). Positive = toward "real". */
export function gbdtContributions(m: GbdtModel, x: number[]): { bias: number; contrib: number[] } {
  const contrib = new Array(m.features.length).fill(0);
  let bias = m.base;
  for (const t of m.trees) {
    let k = 0;
    bias += t[0].v;
    while (t[k].f >= 0) {
      const next = x[t[k].f] <= t[k].thr ? t[k].l : t[k].r;
      contrib[t[k].f] += t[next].v - t[k].v;
      k = next;
    }
  }
  return { bias, contrib };
}

/** Total split gain proxy: how often each feature is used weighted by |value change| (global importance). */
export function gbdtImportance(m: GbdtModel, X: number[][]): number[] {
  const imp = new Array(m.features.length).fill(0);
  for (const x of X) {
    const { contrib } = gbdtContributions(m, x);
    contrib.forEach((c, f) => (imp[f] += Math.abs(c)));
  }
  return imp.map((v) => v / Math.max(1, X.length));
}

// ---------------- logistic regression (baseline) ----------------
export interface LogregModel { kind: 'logreg'; features: string[]; mean: number[]; std: number[]; w: number[]; b: number }

export function trainLogreg(X: number[][], y: number[], w: number[], features: string[], l2 = 0.01, iters = 600, lr = 0.5): LogregModel {
  const n = X.length, F = features.length;
  const mean = Array.from({ length: F }, (_, f) => X.reduce((a, r) => a + r[f], 0) / n);
  const std = Array.from({ length: F }, (_, f) => Math.sqrt(X.reduce((a, r) => a + (r[f] - mean[f]) ** 2, 0) / n) || 1);
  const Z = X.map((r) => r.map((x, f) => Math.max(-6, Math.min(6, (x - mean[f]) / std[f]))));
  const wsum = w.reduce((a, b) => a + b, 0);
  const W = w.map((x) => x / wsum);
  const coef = new Array(F).fill(0);
  let b = 0;
  for (let it = 0; it < iters; it++) {
    const gw = new Array(F).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      let s = b;
      for (let f = 0; f < F; f++) s += coef[f] * Z[i][f];
      const e = (sigmoid(s) - y[i]) * W[i];
      gb += e;
      for (let f = 0; f < F; f++) gw[f] += e * Z[i][f];
    }
    for (let f = 0; f < F; f++) coef[f] -= lr * (gw[f] + l2 * coef[f]);
    b -= lr * gb;
  }
  return { kind: 'logreg', features, mean, std, w: coef, b };
}

export function logregMargin(m: LogregModel, x: number[]): number {
  let s = m.b;
  for (let f = 0; f < m.w.length; f++) s += m.w[f] * Math.max(-6, Math.min(6, (x[f] - m.mean[f]) / m.std[f]));
  return s;
}

// ---------------- metrics ----------------
/** ROC-AUC via the rank statistic (ties averaged). NaN when a class is missing. */
export function rocAuc(scores: number[], labels: number[]): number {
  const idx = scores.map((s, i) => [s, i] as const).sort((a, b) => a[0] - b[0]);
  const ranks = new Array(scores.length).fill(0);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) ranks[idx[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  let nPos = 0, sumPos = 0;
  labels.forEach((l, i) => { if (l === 1) { nPos++; sumPos += ranks[i]; } });
  const nNeg = labels.length - nPos;
  if (!nPos || !nNeg) return NaN;
  return (sumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

/** Weighted ROC-AUC (probability a weighted random positive outscores a weighted random negative; ties count half). */
export function rocAucWeighted(scores: number[], labels: number[], weights: number[]): number {
  const idx = scores.map((s, i) => i).sort((a, b) => scores[a] - scores[b]);
  let negBelow = 0, num = 0, wPos = 0, wNeg = 0;
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && scores[idx[j + 1]] === scores[idx[i]]) j++;
    let tp = 0, tn = 0;
    for (let k = i; k <= j; k++) (labels[idx[k]] === 1 ? (tp += weights[idx[k]]) : (tn += weights[idx[k]]));
    num += tp * (negBelow + tn / 2);
    negBelow += tn; wPos += tp; wNeg += tn;
    i = j + 1;
  }
  return wPos && wNeg ? num / (wPos * wNeg) : NaN;
}

export interface ReliabilityBin { lo: number; hi: number; n: number; meanPred: number; fracPos: number }
export function reliability(probs: number[], labels: number[], bins = 10): { bins: ReliabilityBin[]; ece: number; brier: number } {
  const out: ReliabilityBin[] = Array.from({ length: bins }, (_, b) => ({ lo: b / bins, hi: (b + 1) / bins, n: 0, meanPred: 0, fracPos: 0 }));
  let brier = 0;
  probs.forEach((p, i) => {
    const b = Math.min(bins - 1, Math.floor(p * bins));
    out[b].n++; out[b].meanPred += p; out[b].fracPos += labels[i];
    brier += (p - labels[i]) ** 2;
  });
  let ece = 0;
  for (const b of out) if (b.n) { b.meanPred /= b.n; b.fracPos /= b.n; ece += (b.n / probs.length) * Math.abs(b.meanPred - b.fracPos); }
  return { bins: out, ece, brier: brier / Math.max(1, probs.length) };
}

export const accuracy = (probs: number[], labels: number[], thr = 0.5) => probs.filter((p, i) => (p >= thr ? 1 : 0) === labels[i]).length / Math.max(1, probs.length);

// ---------------- group k-fold ----------------
/**
 * Assigns whole groups to k folds. Groups are stratified by `stratum` (e.g. real-clip groups vs generator groups),
 * shuffled with a seeded RNG and dealt largest-first to the fold with the fewest rows of that stratum.
 */
export function groupKFold(groups: string[], k: number, seed = 1, stratum: (g: string) => string = () => ''): number[] {
  const rng = mulberry32(seed);
  const size = new Map<string, number>();
  for (const g of groups) size.set(g, (size.get(g) ?? 0) + 1);
  const byStratum = new Map<string, string[]>();
  for (const g of size.keys()) {
    const s = stratum(g);
    if (!byStratum.has(s)) byStratum.set(s, []);
    byStratum.get(s)!.push(g);
  }
  const foldOf = new Map<string, number>();
  for (const gs of byStratum.values()) {
    const shuffled = gs.map((g) => [rng(), g] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    shuffled.sort((a, b) => size.get(b)! - size.get(a)!);
    const load = new Array(k).fill(0);
    for (const g of shuffled) {
      let f = 0;
      for (let i = 1; i < k; i++) if (load[i] < load[f]) f = i;
      foldOf.set(g, f);
      load[f] += size.get(g)!;
    }
  }
  return groups.map((g) => foldOf.get(g)!);
}

// ---------------- model file ----------------
export interface FeatureRef { p05: number; p10: number; p50: number; p90: number; p95: number }
export interface RealismModelFile {
  version: 1;
  createdAt: string;
  features: string[];
  gbdt: GbdtModel;
  /** Real-mocap feature distribution (training positives) for explanations and flags. */
  realRefs: Record<string, FeatureRef>;
  /** Generated-clip feature medians, for context. */
  fakeRefs: Record<string, FeatureRef>;
  cv?: unknown;
}

export function featureRefs(rows: number[][], features: string[]): Record<string, FeatureRef> {
  const out: Record<string, FeatureRef> = {};
  features.forEach((f, k) => {
    const s = rows.map((r) => r[k]).sort((a, b) => a - b);
    const q = (p: number) => (s.length ? s[Math.round((s.length - 1) * p)] : 0);
    out[f] = { p05: q(0.05), p10: q(0.1), p50: q(0.5), p90: q(0.9), p95: q(0.95) };
  });
  return out;
}

export function serializeModel(m: RealismModelFile): string {
  const round = (x: number) => Math.round(x * 1e6) / 1e6;
  return JSON.stringify(m, (_k, v) => (typeof v === 'number' ? round(v) : v));
}
export function parseModel(json: string): RealismModelFile {
  const m = JSON.parse(json) as RealismModelFile;
  if (m.version !== 1 || m.gbdt?.kind !== 'gbdt' || !Array.isArray(m.features)) throw new Error('not a realism model file');
  return m;
}
