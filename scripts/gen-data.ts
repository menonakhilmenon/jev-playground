// Writes data/bench.json (100 seeded scene/event pairs) and data/scenarios.json (curated gold cases).
// Run: npx tsx scripts/gen-data.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBench } from '../src/data/bench';
import { EVENT_KINDS, TEMPLATES } from '../src/data/generate';
import { buildScenarios } from '../src/data/scenarios';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'data');
mkdirSync(dataDir, { recursive: true });

const bench = buildBench(42, 100);
writeFileSync(join(dataDir, 'bench.json'), JSON.stringify(bench, null, 2) + '\n');

const scenarios = buildScenarios();
writeFileSync(join(dataDir, 'scenarios.json'), JSON.stringify(scenarios, null, 2) + '\n');

// distribution table: template x event kind
const pad = (s: string | number, n: number) => String(s).padEnd(n);
const counts = new Map<string, number>();
for (const c of bench) counts.set(`${c.template}|${c.event.kind}`, (counts.get(`${c.template}|${c.event.kind}`) ?? 0) + 1);
console.log(`bench.json: ${bench.length} cases (seed 42)\n`);
console.log(pad('template', 20) + EVENT_KINDS.map((k) => pad(k, 9)).join('') + 'total');
for (const t of TEMPLATES) {
  const row = EVENT_KINDS.map((k) => counts.get(`${t}|${k}`) ?? 0);
  console.log(pad(t, 20) + row.map((v) => pad(v, 9)).join('') + row.reduce((a, b) => a + b, 0));
}
const kindTotals = EVENT_KINDS.map((k) => bench.filter((c) => c.event.kind === k).length);
console.log(pad('total', 20) + kindTotals.map((v) => pad(v, 9)).join('') + bench.length);
const tones = new Map<string, number>();
for (const c of bench) tones.set(c.scene.tone, (tones.get(c.scene.tone) ?? 0) + 1);
console.log(`\ntones: ${[...tones].map(([k, v]) => `${k}=${v}`).join(' ')}`);
console.log(`reducedMotion: ${bench.filter((c) => c.event.reducedMotion).length}`);
const dens = bench.map((c) => c.scene.density);
console.log(`density: min=${Math.min(...dens)} mean=${(dens.reduce((a, b) => a + b, 0) / dens.length).toFixed(2)} max=${Math.max(...dens)}`);
console.log(`\nscenarios.json: ${scenarios.length} curated cases`);
