// Engine A/B on fixed decisions (docs/structural.md): compile every "current" decision of a critic-eval runs.json
// with THIS checkout's engine and write { decision, clip } per item plus guard metrics, so the same command run in a
// baseline checkout gives the before side (then compare with scripts/structural-judge.ts).
//   npx tsx scripts/structural-regress.ts <runs.json> <outDir> [--sets dances,acting]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { SequenceDecision } from '../src/humanoid/types.js';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { registerCustomPose } from '../src/humanoid/poses.js';
import { structuralMetrics } from './structural-metrics.js';

const [runsPath, out] = process.argv.slice(2);
const sets = (process.argv.includes('--sets') ? process.argv[process.argv.indexOf('--sets') + 1] : 'dances,acting').split(',');
mkdirSync(out, { recursive: true });
const runs = JSON.parse(readFileSync(runsPath, 'utf8')) as Record<string, { set: string; variants: Record<string, { decision: SequenceDecision }> }>;
const rows: Record<string, unknown> = {};
for (const [key, e] of Object.entries(runs)) {
  if (!sets.includes(e.set) || !e.variants.current?.decision) continue;
  const decision = e.variants.current.decision;
  for (const b of decision.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  const clip = compileWithEdits(decision);
  const m = structuralMetrics(clip, decision);
  const name = key.replace(/[^a-z0-9]+/gi, '_');
  writeFileSync(`${out}/${name}.json`, JSON.stringify({ decision, clip }));
  rows[key] = { hard: m.hard, impossible: m.impossible, slidePass: m.slidePass, slideMax: +m.slideMax.toFixed(4), pauseMs: m.longestPauseMs, pelvisAmp: +m.gallop.pelvisAmp.toFixed(4) };
  console.log(`${key.padEnd(28)} hard ${m.hard.join(',') || '-'} impossible ${m.impossible} slide ${m.slidePass ? 'ok' : 'FAIL'}(${m.slideMax.toFixed(3)}) pause ${m.longestPauseMs} pelvis ${m.gallop.pelvisAmp.toFixed(3)}`);
}
writeFileSync(`${out}/metrics.json`, JSON.stringify(rows, null, 1));
