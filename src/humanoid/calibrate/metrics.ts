// Agreement metrics for judge calibration (pure, no I/O): ROC AUC with ties, Spearman rank correlation, sign agreement
// on pairs, and a small L2 logistic regression with stratified k-fold cross-validation. Used by ./agreement.ts and
// ./reward.ts (docs/ratings.md).

const finite = (x: number | undefined | null): x is number => typeof x === 'number' && Number.isFinite(x);

/** Average ranks (1-based; ties share their mean rank). */
export function ranks(xs: number[]): number[] {
  const idx = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(xs.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[idx[k][1]] = r;
    i = j + 1;
  }
  return out;
}

/**
 * ROC AUC = P(score of a random positive > score of a random negative), ties count 1/2 (Mann-Whitney U / n1 n0).
 * Pairs with a non-finite score are dropped. NaN when either class is empty.
 */
export function auc(scores: Array<number | undefined>, labels: number[]): number {
  const s: number[] = [];
  const y: number[] = [];
  scores.forEach((v, i) => { if (finite(v)) { s.push(v); y.push(labels[i] ? 1 : 0); } });
  const n1 = y.filter((v) => v === 1).length;
  const n0 = y.length - n1;
  if (!n1 || !n0) return NaN;
  const r = ranks(s);
  const sumPos = r.reduce((a, v, i) => a + (y[i] ? v : 0), 0);
  return (sumPos - (n1 * (n1 + 1)) / 2) / (n1 * n0);
}

/** Hanley & McNeil (1982) standard error of an AUC with n1 positives and n0 negatives. */
export function aucSE(a: number, n1: number, n0: number): number {
  if (!Number.isFinite(a) || !n1 || !n0) return NaN;
  const q1 = a / (2 - a);
  const q2 = (2 * a * a) / (1 + a);
  return Math.sqrt((a * (1 - a) + (n1 - 1) * (q1 - a * a) + (n0 - 1) * (q2 - a * a)) / (n1 * n0));
}

export function pearsonR(a: number[], b: number[]): number {
  const n = a.length;
  if (n < 3 || b.length !== n) return NaN;
  const ma = a.reduce((x, y) => x + y, 0) / n;
  const mb = b.reduce((x, y) => x + y, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; sab += da * db; saa += da * da; sbb += db * db; }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : NaN;
}

/** Spearman rho (Pearson on average ranks) over pairs where both values are finite. NaN when n < 3 or no variance. */
export function spearman(x: Array<number | undefined>, y: Array<number | undefined>): { rho: number; n: number } {
  const a: number[] = [];
  const b: number[] = [];
  x.forEach((v, i) => { const w = y[i]; if (finite(v) && finite(w)) { a.push(v); b.push(w); } });
  return { rho: pearsonR(ranks(a), ranks(b)), n: a.length };
}

/**
 * Pair agreement: for pairs (delta of a signal, human preference sign in {-1, 0, 1}), the share of decisive human
 * preferences (non-zero) whose sign the signal delta matches; a zero delta counts 1/2. NaN when no decisive pair.
 */
export function signAgreement(deltas: Array<number | undefined>, prefs: number[]): { rate: number; n: number; ties: number; rateUntied: number } {
  let ok = 0, n = 0, ties = 0, okUntied = 0;
  deltas.forEach((d, i) => {
    const p = Math.sign(prefs[i] ?? 0);
    if (!p || !finite(d)) return;
    n++;
    if (d === 0) { ties++; ok += 0.5; return; }
    const hit = Math.sign(d) === p ? 1 : 0;
    ok += hit;
    okUntied += hit;
  });
  return { rate: n ? ok / n : NaN, n, ties, rateUntied: n - ties ? okUntied / (n - ties) : NaN };
}

// ---------------- logistic regression ----------------

export interface LogisticModel {
  features: string[];
  mean: number[];
  std: number[];
  /** Weights on standardized features. */
  w: number[];
  b: number;
  l2: number;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** Column mean imputation for missing values (NaN / undefined) using the given means. */
export function impute(X: Array<Array<number | undefined>>, mean: number[]): number[][] {
  return X.map((row) => row.map((v, j) => (finite(v) ? v : mean[j])));
}

export function columnMeans(X: Array<Array<number | undefined>>, d: number): number[] {
  return Array.from({ length: d }, (_, j) => {
    const vs = X.map((r) => r[j]).filter(finite);
    return vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : 0;
  });
}

/** L2-regularized logistic regression by batch gradient descent on standardized, mean-imputed features. */
export function fitLogistic(X: Array<Array<number | undefined>>, y: number[], features: string[], opts: { l2?: number; iters?: number; lr?: number; weights?: number[] } = {}): LogisticModel {
  const d = features.length;
  const l2 = opts.l2 ?? 1;
  const mean = columnMeans(X, d);
  const Xi = impute(X, mean);
  const std = Array.from({ length: d }, (_, j) => {
    const v = Xi.reduce((a, r) => a + (r[j] - mean[j]) ** 2, 0) / Math.max(1, Xi.length);
    return Math.sqrt(v) || 1;
  });
  const Z = Xi.map((r) => r.map((v, j) => (v - mean[j]) / std[j]));
  const sw = opts.weights ?? y.map(() => 1);
  const W = sw.reduce((a, b) => a + b, 0) || 1;
  const w = new Array<number>(d).fill(0);
  const pos = y.reduce((a, v, i) => a + v * sw[i], 0) / W;
  let b = Math.log(Math.max(1e-3, pos) / Math.max(1e-3, 1 - pos));
  const iters = opts.iters ?? 800, lr = opts.lr ?? 0.3;
  for (let it = 0; it < iters; it++) {
    const gw = new Array<number>(d).fill(0);
    let gb = 0;
    for (let i = 0; i < Z.length; i++) {
      const p = sigmoid(b + Z[i].reduce((a, v, j) => a + v * w[j], 0));
      const e = (p - y[i]) * sw[i];
      gb += e;
      for (let j = 0; j < d; j++) gw[j] += e * Z[i][j];
    }
    for (let j = 0; j < d; j++) w[j] -= (lr * (gw[j] + l2 * w[j])) / W;
    b -= (lr * gb) / W;
  }
  return { features, mean, std, w, b, l2 };
}

export function predictLogistic(m: LogisticModel, x: Array<number | undefined>): number {
  let z = m.b;
  for (let j = 0; j < m.features.length; j++) {
    const v = finite(x[j]) ? x[j]! : m.mean[j];
    z += (m.w[j] * (v - m.mean[j])) / m.std[j];
  }
  return sigmoid(z);
}

/** Deterministic stratified fold ids (round-robin within each class, in input order). */
export function stratifiedFolds(y: number[], k: number): number[] {
  const out = new Array<number>(y.length);
  let c0 = 0, c1 = 0;
  y.forEach((v, i) => { out[i] = v ? c1++ % k : c0++ % k; });
  return out;
}

/** Out-of-fold predictions from k-fold CV (k capped by the minority class count; NaN predictions when k < 2). */
export function crossValidate(X: Array<Array<number | undefined>>, y: number[], features: string[], opts: { k?: number; l2?: number } = {}): { oof: number[]; k: number; auc: number } {
  const minority = Math.min(y.filter((v) => v).length, y.filter((v) => !v).length);
  const k = Math.min(opts.k ?? 5, minority);
  if (k < 2) return { oof: y.map(() => NaN), k, auc: NaN };
  const folds = stratifiedFolds(y, k);
  const oof = new Array<number>(y.length).fill(NaN);
  for (let f = 0; f < k; f++) {
    const tr = y.map((_, i) => i).filter((i) => folds[i] !== f);
    const m = fitLogistic(tr.map((i) => X[i]), tr.map((i) => y[i]), features, { l2: opts.l2 });
    y.forEach((_, i) => { if (folds[i] === f) oof[i] = predictLogistic(m, X[i]); });
  }
  return { oof, k, auc: auc(oof, y) };
}

export const meanOf = (xs: Array<number | undefined>): number => {
  const v = xs.filter(finite);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
};
