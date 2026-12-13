// Mine the decision tree's association model from the motion library's mocap takes (docs/tree.md).
//   npx tsx scripts/tree-assoc.ts            -> data/tree/associations.json (aggregate lifts only) + a summary
//   npx tsx scripts/tree-assoc.ts --exclude-eval20 --out out/tree/assoc-heldout.json
//        held out: without the eval20 reference takes (data/quality/eval-set.json), for the A/B (TREE_ASSOC=<file>)
// Every take is sampled at 5 Hz; each frame's parts get their nearest library pose (src/humanoid/direct/tree-assoc.ts),
// the root its move over +-0.4 s. Licences: Bandai Namco (CC BY-NC 4.0) and CMU; only aggregate statistics are written.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { decodeFrame } from '../src/humanoid/motionlib/track.js';
import { labelTake, mineAssociations, TREE_EDGES, TREE_PARTS, edgeKey, type FrameLabels } from '../src/humanoid/direct/tree-assoc.js';

const idx = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { clips: { id: string }[] };
const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString()) as Record<string, { fps: number; frames: number[][] }>;
const argv = process.argv.slice(2);
const outPath = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : 'data/tree/associations.json';
const exclude = new Set<string>(argv.includes('--exclude-eval20') ? (JSON.parse(readFileSync('data/quality/eval-set.json', 'utf8')) as { items: { id: string }[] }).items.map((i) => i.id) : []);
const takes: FrameLabels[][] = [];
let frames = 0, labelled: Record<string, number> = {};
for (const c of idx.clips) {
  const t = tracks[c.id];
  if (!t || exclude.has(c.id)) continue;
  const fr = t.frames.map(decodeFrame);
  const l = labelTake(fr, t.fps, Math.max(1, Math.round(t.fps / 5)));
  takes.push(l);
  frames += l.length;
  for (const x of l) for (const p of TREE_PARTS) if (x[p]) labelled[p] = (labelled[p] ?? 0) + 1;
}
const table = mineAssociations(takes, 'data/motionlib (Bandai Namco CC BY-NC 4.0 + CMU mocap), nearest library pose per part at 5 Hz');
mkdirSync(outPath.replace(/\/[^/]+$/, ''), { recursive: true });
writeFileSync(outPath, JSON.stringify(exclude.size ? { ...table, source: `${table.source}; without the ${exclude.size} eval20 reference takes` } : table, null, 1) + '\n');
console.log(`${takes.length} takes, ${frames} labelled frames; coverage: ${TREE_PARTS.map((p) => `${p} ${((labelled[p] ?? 0) / frames).toFixed(2)}`).join(', ')}`);
for (const p of TREE_PARTS) console.log(`  ${p}: ${Object.entries(table.marginals[p] ?? {}).slice(0, 8).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ')}`);
for (const [f, t] of TREE_EDGES) {
  const rows = Object.entries(table.lift[edgeKey(f, t)] ?? {}).flatMap(([a, m]) => Object.entries(m).map(([b, l]) => ({ a, b, l })));
  rows.sort((x, y) => y.l - x.l);
  console.log(`${edgeKey(f, t)}: top ${rows.slice(0, 5).map((r) => `${r.a}/${r.b} ${r.l.toFixed(2)}`).join(', ')} | bottom ${rows.slice(-3).map((r) => `${r.a}/${r.b} ${r.l.toFixed(2)}`).join(', ')}`);
}
