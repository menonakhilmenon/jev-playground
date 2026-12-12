// Builds the realism dataset: data/realism/pose-pool.json and data/realism/dataset.json (features + label + group).
//   npx tsx scripts/realism-dataset.ts [--random-per-config 30]
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildCorpus, EASY_KINDS, HARD_KINDS, itemWindows } from '../src/humanoid/realism/corpus.js';
import { denseTrace } from '../src/humanoid/realism/augment.js';
import { computeFeatures, FEATURE_NAMES, sliceSamples } from '../src/humanoid/realism/features.js';
import { buildPosePool } from '../src/humanoid/realism/posepool.js';

const arg = (name: string, def: number) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? Number(process.argv[i + 1]) : def;
};

const t0 = performance.now();
const items = buildCorpus({ randomPerConfig: arg('--random-per-config', 30) });
console.log(`corpus: ${items.length} clips (${(performance.now() - t0).toFixed(0)} ms)`);

const traces = new Map(items.map((it) => [it.key, denseTrace(it.clip)]));
console.log(`traces: ${(performance.now() - t0).toFixed(0)} ms`);

// Pose pool: real clips + mirrors at 5 Hz, deduped at 5 degrees, directions rounded to 0.01, keyed by the real source clip.
const pool = buildPosePool(
  items.filter((it) => it.kind === 'real' || it.kind === 'mirror').map((it) => ({ source: it.source!, samples: traces.get(it.key)!.samples.filter((_, i) => i % 6 === 0) })),
  5,
);
mkdirSync('data/realism', { recursive: true });
writeFileSync('data/realism/pose-pool.json', JSON.stringify(pool));
console.log(`pose pool: ${pool.src.length} poses from ${pool.sources.length} sources`);

interface Row { k: string; g: string; y: 0 | 1; kind: string; t0: number; t1: number; x: number[] }
const rows: Row[] = [];
for (const it of items) {
  const tr = traces.get(it.key)!;
  for (const [a, b] of itemWindows(it)) {
    const s = sliceSamples(tr.samples, a, b);
    if (s.length < 6) continue;
    const f = computeFeatures(s, { pool, excludeSource: it.source });
    rows.push({ k: it.key, g: it.group, y: it.label, kind: it.kind, t0: a, t1: b, x: FEATURE_NAMES.map((n) => Number(f.values[n].toPrecision(4))) });
  }
}
const count = (pred: (r: Row) => boolean) => rows.filter(pred).length;
const counts = {
  positive: count((r) => r.y === 1),
  positiveReal: count((r) => r.kind === 'real'),
  positiveMirror: count((r) => r.kind === 'mirror'),
  easyNegative: count((r) => EASY_KINDS.includes(r.kind as never)),
  hardNegative: count((r) => HARD_KINDS.includes(r.kind as never)),
  byKind: Object.fromEntries([...new Set(rows.map((r) => r.kind))].map((k) => [k, count((r) => r.kind === k)])),
  groups: new Set(rows.map((r) => r.g)).size,
  clips: items.length,
};
writeFileSync('data/realism/dataset.json', JSON.stringify({ version: 1, createdAt: new Date().toISOString(), features: FEATURE_NAMES, counts, rows }));
console.log(JSON.stringify(counts, null, 1));
console.log(`done in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
