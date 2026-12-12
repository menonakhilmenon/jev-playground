// Compiles cached decisions into clip JSON files with the engine at the current checkout.
// Run it in an older worktree to get "before" clips for side-by-side comparisons.
// Usage: npx tsx scripts/export-clips.ts <decisions.json> <out-dir> [id,id,...]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compileClip } from '../src/humanoid/compile.js';

const [decisionsPath, outDir, idList] = process.argv.slice(2);
if (!decisionsPath || !outDir) throw new Error('usage: export-clips.ts <decisions.json> <out-dir> [ids]');
const entries = JSON.parse(readFileSync(resolve(decisionsPath), 'utf8')).entries as Record<string, { decision: Parameters<typeof compileClip>[0] }>;
const ids = idList ? idList.split(',') : Object.keys(entries);
mkdirSync(resolve(outDir), { recursive: true });
for (const id of ids) {
  const e = entries[id];
  if (!e) { console.warn(`skip ${id}: not in decisions`); continue; }
  const clip = compileClip(e.decision);
  writeFileSync(join(resolve(outDir), `${id}.json`), JSON.stringify(clip));
  console.log(id, `${clip.durationMs}ms`);
}
