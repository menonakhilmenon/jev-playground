// Renders the demo scene/decision to out/demo-sheet.png (+ per-frame SVG) for eyeballing.
// Usage: npx tsx scripts/render-demo.ts [--write-fixtures] [--recipe=<name>] [--reduced]
//   --write-fixtures  also writes fixtures/example-plan.json and fixtures/example-sheet.png
//   --recipe=<name>   apply one recipe to every element (handy for checking a single recipe)
//   --reduced         compile with reducedMotion

import { mkdir, writeFile } from 'node:fs/promises';
import { compilePlanDetailed, DEMO_DECISION, DEMO_EVENT, DEMO_SCENE, renderContactSheet, renderFrameSvg, sampleTrace } from '../src/engine/index.js';
import type { Decision, MotionEvent } from '../src/types.js';

const args = process.argv.slice(2);
const recipeArg = args.find((a) => a.startsWith('--recipe='))?.split('=')[1];
const reduced = args.includes('--reduced');
const writeFixtures = args.includes('--write-fixtures');

const scene = DEMO_SCENE;
const event: MotionEvent = { ...DEMO_EVENT, reducedMotion: reduced || undefined };
const decision: Decision = recipeArg
  ? { ...DEMO_DECISION, recipeByElement: Object.fromEntries(scene.elements.map((e) => [e.id, recipeArg])) }
  : DEMO_DECISION;

const { plan, warnings } = compilePlanDetailed(scene, event, decision);
for (const w of warnings) console.warn('warning:', w);

await mkdir('out', { recursive: true });
const png = await renderContactSheet(scene, plan);
await writeFile('out/demo-sheet.png', png);
await writeFile('out/demo-frame-mid.svg', renderFrameSvg(scene, plan, plan.totalMs / 2));
console.log(`plan ${plan.id}: ${plan.tracks.length} tracks, totalMs=${plan.totalMs}`);
console.log('wrote out/demo-sheet.png');

if (writeFixtures) {
  const trace = sampleTrace(scene, plan);
  await writeFile('fixtures/example-plan.json', JSON.stringify({ scene, event, decision, plan, trace }, null, 2) + '\n');
  await writeFile('fixtures/example-sheet.png', png);
  console.log('wrote fixtures/example-plan.json, fixtures/example-sheet.png');
}
