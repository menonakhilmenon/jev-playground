// Measurement statistics for the judge and the generation bench (docs/gen-bench.md "Measurement"). Pure.
//
//   reliability(rows)     one-way random-effects ICC over repeated judgments of the same clips: within-clip SD (judge
//                         noise), between-clip SD (real differences), ICC(1) and the reliability of a k-sample mean.
//   pairedBootstrap(...)  A/B interval resampling prompts, then runs within each prompt and arm (noise-aware: run-to-run
//                         and judge noise both show up in the spread, unlike an SE over prompt means of one run).
//   spearman / pearson    rank and linear correlation.

export interface Reliability {
  clips: number;
  /** Samples per clip (harmonic mean when unbalanced). */
  k: number;
  mean: number;
  /** sqrt(MSW): the SD of one judgment around its clip's mean. */
  withinSd: number;
  /** sqrt((MSB - MSW) / k), floored at 0: the SD of the clips' true values. */
  betweenSd: number;
  /** ICC(1): share of a single judgment's variance that is the clip, not the noise. */
  icc1: number;
  /** Spearman-Brown reliability of the mean of m samples, for m = 1..maxM. */
  iccK: number[];
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const avg = (xs: number[]) => (xs.length ? sum(xs) / xs.length : NaN);

/** One-way ANOVA ICC over groups of repeated measurements (groups with < 2 samples are dropped). */
export function reliability(groups: number[][], maxM = 5): Reliability {
  const g = groups.map((x) => x.filter(Number.isFinite)).filter((x) => x.length >= 2);
  const n = g.length;
  if (n < 2) return { clips: n, k: NaN, mean: NaN, withinSd: NaN, betweenSd: NaN, icc1: NaN, iccK: [] };
  const N = sum(g.map((x) => x.length));
  const grand = sum(g.map(sum)) / N;
  const ssb = sum(g.map((x) => x.length * (avg(x) - grand) ** 2));
  const ssw = sum(g.map((x) => { const m = avg(x); return sum(x.map((v) => (v - m) ** 2)); }));
  const msb = ssb / (n - 1), msw = ssw / (N - n);
  // k0 for unbalanced designs (Searle)
  const k0 = (N - sum(g.map((x) => x.length ** 2)) / N) / (n - 1);
  const varB = Math.max(0, (msb - msw) / k0);
  const icc1 = varB + msw > 0 ? varB / (varB + msw) : NaN;
  const iccK = Array.from({ length: maxM }, (_, i) => { const m = i + 1; return Number.isFinite(icc1) ? (m * icc1) / (1 + (m - 1) * icc1) : NaN; });
  return { clips: n, k: k0, mean: grand, withinSd: Math.sqrt(msw), betweenSd: Math.sqrt(varB), icc1, iccK };
}

/** Deterministic PRNG (mulberry32). */
export function rng32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface AbObs {
  /** Prompt id (the resampling unit). */
  prompt: string;
  arm: 'a' | 'b';
  /** Run (label / repetition) id: runs are resampled within prompt and arm. */
  run: string;
  value: number;
}

export interface AbInterval {
  /** Mean over prompts of (mean B - mean A). */
  diff: number;
  /** Bootstrap SD of the difference (the honest SE). */
  se: number;
  lo: number;
  hi: number;
  prompts: number;
  /** Naive SE: SD of the per-prompt differences / sqrt(prompts), what the bench used to report. */
  naiveSe: number;
  /** Share of bootstrap draws with diff > 0. */
  pUp: number;
}

/**
 * Two-level bootstrap for an A/B over prompts x runs: resample prompts with replacement; inside each drawn prompt,
 * resample each arm's observations (runs x seeds) with replacement. Prompts present in only one arm are dropped.
 */
export function pairedBootstrap(obs: AbObs[], opts: { draws?: number; seed?: number; level?: number } = {}): AbInterval {
  const draws = opts.draws ?? 2000, level = opts.level ?? 0.95;
  const by = new Map<string, { a: number[]; b: number[] }>();
  for (const o of obs) {
    if (!Number.isFinite(o.value)) continue;
    const e = by.get(o.prompt) ?? { a: [], b: [] };
    e[o.arm].push(o.value);
    by.set(o.prompt, e);
  }
  const P = [...by.values()].filter((e) => e.a.length && e.b.length);
  const n = P.length;
  if (!n) return { diff: NaN, se: NaN, lo: NaN, hi: NaN, prompts: 0, naiveSe: NaN, pUp: NaN };
  const d0 = P.map((e) => avg(e.b) - avg(e.a));
  const diff = avg(d0);
  const naiveSd = Math.sqrt(sum(d0.map((x) => (x - diff) ** 2)) / Math.max(1, n - 1));
  const r = rng32(opts.seed ?? 12345);
  const pick = (xs: number[]) => xs[Math.floor(r() * xs.length)];
  const resampleMean = (xs: number[]) => { let s = 0; for (let i = 0; i < xs.length; i++) s += pick(xs); return s / xs.length; };
  const ds: number[] = [];
  for (let t = 0; t < draws; t++) {
    let s = 0;
    for (let i = 0; i < n; i++) { const e = P[Math.floor(r() * n)]; s += resampleMean(e.b) - resampleMean(e.a); }
    ds.push(s / n);
  }
  ds.sort((x, y) => x - y);
  const m = avg(ds);
  const se = Math.sqrt(sum(ds.map((x) => (x - m) ** 2)) / (draws - 1));
  const q = (p: number) => ds[Math.min(draws - 1, Math.max(0, Math.round(p * (draws - 1))))];
  return { diff, se, lo: q((1 - level) / 2), hi: q(1 - (1 - level) / 2), prompts: n, naiveSe: naiveSd / Math.sqrt(n), pUp: ds.filter((x) => x > 0).length / draws };
}

/**
 * Matched-pair bootstrap: per-pair differences (the same decision compiled / judged two ways), grouped by prompt.
 * Resamples prompts, then the pairs within each drawn prompt. Use it for a compile A/B, where the arms share their
 * decisions; pairedBootstrap is for arms of independent runs.
 */
export function diffBootstrap(rows: Array<{ prompt: string; diff: number }>, opts: { draws?: number; seed?: number; level?: number } = {}): AbInterval {
  const draws = opts.draws ?? 2000, level = opts.level ?? 0.95;
  const by = new Map<string, number[]>();
  for (const r of rows) if (Number.isFinite(r.diff)) (by.get(r.prompt) ?? by.set(r.prompt, []).get(r.prompt)!).push(r.diff);
  const P = [...by.values()];
  const n = P.length;
  if (!n) return { diff: NaN, se: NaN, lo: NaN, hi: NaN, prompts: 0, naiveSe: NaN, pUp: NaN };
  const d0 = P.map(avg);
  const diff = avg(d0);
  const naiveSd = Math.sqrt(sum(d0.map((x) => (x - diff) ** 2)) / Math.max(1, n - 1));
  const r = rng32(opts.seed ?? 12345);
  const ds: number[] = [];
  for (let t = 0; t < draws; t++) {
    let s = 0;
    for (let i = 0; i < n; i++) { const e = P[Math.floor(r() * n)]; let m = 0; for (let j = 0; j < e.length; j++) m += e[Math.floor(r() * e.length)]; s += m / e.length; }
    ds.push(s / n);
  }
  ds.sort((x, y) => x - y);
  const m = avg(ds);
  const se = Math.sqrt(sum(ds.map((x) => (x - m) ** 2)) / (draws - 1));
  const q = (p: number) => ds[Math.min(draws - 1, Math.max(0, Math.round(p * (draws - 1))))];
  return { diff, se, lo: q((1 - level) / 2), hi: q(1 - (1 - level) / 2), prompts: n, naiveSe: naiveSd / Math.sqrt(n), pUp: ds.filter((x) => x > 0).length / draws };
}

/** Pearson correlation (NaN when either side is constant). */
export function pearson(x: number[], y: number[]): number {
  const idx = x.map((_, i) => i).filter((i) => Number.isFinite(x[i]) && Number.isFinite(y[i]));
  if (idx.length < 3) return NaN;
  const mx = avg(idx.map((i) => x[i])), my = avg(idx.map((i) => y[i]));
  let sxy = 0, sxx = 0, syy = 0;
  for (const i of idx) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
}

/** Average ranks (ties share the mean rank). */
export function ranks(x: number[]): number[] {
  const o = x.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(x.length);
  for (let i = 0; i < o.length;) {
    let j = i;
    while (j + 1 < o.length && o[j + 1][0] === o[i][0]) j++;
    for (let k = i; k <= j; k++) r[o[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r;
}

/** Spearman rank correlation. */
export function spearman(x: number[], y: number[]): number {
  const idx = x.map((_, i) => i).filter((i) => Number.isFinite(x[i]) && Number.isFinite(y[i]));
  return pearson(ranks(idx.map((i) => x[i])), ranks(idx.map((i) => y[i])));
}
