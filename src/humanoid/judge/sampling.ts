// Judge sampling and caching (docs/judges.md "Measurement", docs/gen-bench.md "Measurement").
//
// The LLM parts of the combined judge (Tier 2 matches_prompt, the evidence-board video judge, the move reference) are
// not deterministic: the Decisions API takes no temperature or seed (both are rejected as unknown parameters), and the
// same image + questions can come back with different probabilities. Two cheap levers make the number comparable:
//
//   - k samples per part, averaged (opts.samples / JUDGE_SAMPLES): the within-clip noise falls as 1/sqrt(k).
//   - a cache keyed by the exact request (image bytes, prompt, questions, model) and the sample index: a clip that
//     recompiles byte-identically gets the same judge answers in both arms of an A/B, so it adds no noise to the
//     difference. Sample i of a request is stored once; asking for more samples later adds only the missing ones.
//
// Pure except FileJudgeCache (Node fs).
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface JudgeCache {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

/** In-memory cache (tests, one process). */
export class MemoryJudgeCache implements JudgeCache {
  readonly map = new Map<string, unknown>();
  get(key: string) { return this.map.get(key); }
  set(key: string, value: unknown) { this.map.set(key, value); }
}

/** Append-only JSONL cache on disk: one `{k, v}` line per entry, last line per key wins. */
export class FileJudgeCache implements JudgeCache {
  private readonly map = new Map<string, unknown>();
  constructor(readonly path: string) {
    if (existsSync(path)) {
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { const e = JSON.parse(line) as { k: string; v: unknown }; this.map.set(e.k, e.v); } catch { /* torn last line */ }
      }
    } else mkdirSync(dirname(path), { recursive: true });
  }
  get size() { return this.map.size; }
  get(key: string) { return this.map.get(key); }
  set(key: string, value: unknown) {
    this.map.set(key, value);
    appendFileSync(this.path, JSON.stringify({ k: key, v: value }) + '\n');
  }
}

/** Stable key for one judge request: part name + whatever determines the answer (image bytes, prompt, questions, model). */
export function requestKey(part: string, ...inputs: Array<Buffer | string | undefined>): string {
  const h = createHash('sha1').update(part);
  for (const x of inputs) { h.update('\u0000'); if (x !== undefined) h.update(x); }
  return `${part}:${h.digest('hex').slice(0, 24)}`;
}

/** Default sample count for the LLM parts: JUDGE_SAMPLES (1..16), else 1 (the server's judge). */
export function defaultJudgeSamples(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.JUDGE_SAMPLES);
  return Number.isFinite(n) && n >= 1 ? Math.min(16, Math.round(n)) : 1;
}

/**
 * k samples of one request, cached per sample index. Samples run concurrently; a failed sample is dropped (the
 * result has fewer entries), all failing rethrows the first error.
 */
export async function sampled<T>(key: string, k: number, fn: () => Promise<T>, cache?: JudgeCache): Promise<T[]> {
  const jobs = Array.from({ length: Math.max(1, k) }, async (_, i) => {
    const kk = `${key}#${i}`;
    const hit = cache?.get(kk);
    if (hit !== undefined) return hit as T;
    const v = await fn();
    cache?.set(kk, v);
    return v;
  });
  const settled = await Promise.allSettled(jobs);
  const ok = settled.filter((s): s is PromiseFulfilledResult<Awaited<T>> => s.status === 'fulfilled').map((s) => s.value as T);
  if (!ok.length) throw (settled[0] as PromiseRejectedResult).reason;
  return ok;
}

/** Mean of numbers present (undefined / non-finite skipped). */
export function meanOf(xs: Array<number | undefined>): number | undefined {
  const v = xs.filter((x): x is number => x !== undefined && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : undefined;
}

/** Average named probabilities over samples: name -> mean over the samples that answered it. */
export function meanByName<T extends { name: string; probability: number }>(runs: T[][]): Array<{ name: string; probability: number }> {
  const names: string[] = [];
  for (const r of runs) for (const x of r) if (!names.includes(x.name)) names.push(x.name);
  return names.map((name) => ({ name, probability: meanOf(runs.map((r) => r.find((x) => x.name === name)?.probability))! }));
}
