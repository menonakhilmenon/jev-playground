// Judge meta-benchmark: data model and scoring (pure). The data and runner are scripts/judge-bench.ts and
// data/judgebench/; the design and results are in docs/judges.md.
//
// Every item is a PAIR of clips with a known answer on one axis:
//   natural: which moves more like a real person (real mocap vs generated / degraded; our clip vs a broken copy);
//   prompt:  which performs the prompt (right clip vs wrong pose / wrong hand / dropped beat / another prompt's clip).
// A judge answers 'a' | 'b' | 'tie' per pair (scalar judges: the higher score; |diff| <= eps is a tie).
// Accuracy counts a tie as half right (chance = 0.5 whatever the tie rate).

export const BENCH_CATEGORIES = {
  a: 'real mocap vs our generated clip (same prompt)',
  b: 'real mocap vs a degraded copy of itself',
  c: 'our clip vs a deliberately broken copy',
  d: 'gangnam: the user-rejected (unanchored) versions vs anchored ones',
  e: 'prompt match: the clip for the prompt vs a clip for another prompt',
} as const;
export type BenchCategory = keyof typeof BENCH_CATEGORIES;
export type Axis = 'natural' | 'prompt';
export type Verdict = 'a' | 'b' | 'tie';

export interface BenchClipMeta {
  key: string;
  prompt: string;
  kind: 'real' | 'gen' | 'degraded' | 'broken';
  /** How it was made, e.g. "mocap cmu_141_16_wave 0-2500" or "lively eval20 bandai_bye_normal ~frozen". */
  recipe: string;
  /** Realism-v2 out-of-fold group (realismGroupKey): perf:<performer> for real-derived, prompt:<prompt> for generated. */
  group: string;
  /** Action label of the source (for a scorecard reference take of the same action). */
  label?: string;
  /** Real take the clip comes from (real / degraded). */
  take?: string;
  /** Move card id when the prompt names a known move (reference-aware judge). */
  cardId?: string;
  hash: string;
}

export interface BenchPair {
  id: string;
  cat: BenchCategory;
  /** Sub-kind, e.g. 'frozen', 'lockstep', 'wrong_hand'. */
  sub: string;
  /** The prompt the pair is judged against. */
  prompt: string;
  a: string;
  b: string;
  expected: 'a' | 'b';
  axis: Axis;
  note?: string;
}

export interface BenchSet { version: number; builtAt: string; clips: Record<string, BenchClipMeta>; pairs: BenchPair[] }

export function scalarVerdict(sa: number | undefined, sb: number | undefined, eps = 1e-9): Verdict | undefined {
  if (sa === undefined || sb === undefined || !Number.isFinite(sa) || !Number.isFinite(sb)) return undefined;
  const d = sa - sb;
  return Math.abs(d) <= eps ? 'tie' : d > 0 ? 'a' : 'b';
}

export const credit = (v: Verdict, expected: 'a' | 'b'): number => (v === 'tie' ? 0.5 : v === expected ? 1 : 0);

export interface AccuracyCell { n: number; acc: number; ties: number; wrong: number; /** 95% CI half-width (normal approx.) */ ci: number }

export function accuracy(items: Array<{ v: Verdict; expected: 'a' | 'b' }>): AccuracyCell {
  const n = items.length;
  if (!n) return { n: 0, acc: NaN, ties: 0, wrong: 0, ci: NaN };
  const c = items.map((x) => credit(x.v, x.expected));
  const acc = c.reduce((a, b) => a + b, 0) / n;
  const varc = c.reduce((a, x) => a + (x - acc) ** 2, 0) / Math.max(1, n - 1);
  return { n, acc, ties: items.filter((x) => x.v === 'tie').length, wrong: c.filter((x) => x === 0).length, ci: 1.96 * Math.sqrt(varc / n) };
}

/** Per-category, per-axis and overall accuracy for one judge's verdicts (pairs without a verdict are skipped). */
export function judgeAccuracy(pairs: BenchPair[], verdicts: Record<string, Verdict | undefined>) {
  const rows = pairs.filter((p) => verdicts[p.id] !== undefined).map((p) => ({ p, v: verdicts[p.id] as Verdict, expected: p.expected }));
  const by = <K extends string>(f: (p: BenchPair) => K) => {
    const m = new Map<K, typeof rows>();
    for (const r of rows) { const k = f(r.p); if (!m.has(k)) m.set(k, []); m.get(k)!.push(r); }
    return Object.fromEntries([...m.entries()].map(([k, xs]) => [k, accuracy(xs)])) as Record<K, AccuracyCell>;
  };
  // Macro mean over categories so the largest category (b) does not dominate.
  const cats = by((p) => p.cat);
  const catAccs = Object.values(cats).map((c) => c.acc).filter(Number.isFinite);
  return {
    all: accuracy(rows),
    macro: catAccs.length ? catAccs.reduce((a, b) => a + b, 0) / catAccs.length : NaN,
    byCat: cats,
    byAxis: by((p) => p.axis),
    bySub: by((p) => `${p.cat}:${p.sub}`),
    coverage: rows.length / Math.max(1, pairs.length),
  };
}

/** Deterministic hash-based coin (stable a/b placement so "prefer the first clip" scores 0.5). */
export function coin(s: string): boolean {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) & 1) === 1;
}

export const normPrompt = (p: string) => p.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
