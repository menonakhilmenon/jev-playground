// Lasso-hand wobble per run (docs/jitter.md "Cycle-driven limbs"; metric in src/humanoid/quality/lasso.ts).
//   npx tsx scripts/lasso-wobble.ts [--recompile] [--variants] [--json out.json] <run.json>...
// --recompile compiles the decision with this tree's engine, its accepted critic clip ops replayed (else the saved clip); --variants adds layer ablations
// (no secondary, no anatomy projection, the circling arm without its secondary, keys only).
import { readFileSync, writeFileSync } from 'node:fs';
import type { HumanoidClip, JointName, SequenceDecision } from '../src/humanoid/types.js';
import type { CompiledClip } from '../src/humanoid/compile.js';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { sampleClip, type ClipSample, type LaggedClip } from '../src/humanoid/sample.js';
import { lassoWindow, lassoWobble } from '../src/humanoid/quality/lasso.js';

{
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json');
  const f = (x: number, k = 3) => (Number.isFinite(x) ? x.toFixed(k) : '-');
  const rows: Record<string, unknown>[] = [];
  const keys = ['revPerS', 'hfFrac', 'hfRms', 'relRevPerS', 'relHfFrac', 'pops60', 'speedCv', 'vertRange'] as const;
  console.log(`${'clip / variant'.padEnd(44)} | ${keys.join(' | ')}`);
  const acc: Record<string, number[][]> = {};
  for (const file of files) {
    const r = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: CompiledClip };
    const clip = args.includes('--recompile') ? (compileWithEdits(r.decision) as CompiledClip) : r.clip;
    const variants: [string, HumanoidClip, ((t: number) => ClipSample) | undefined][] = [['full', clip, undefined]];
    if (args.includes('--variants')) {
      const strip = (k: keyof LaggedClip) => { const c = { ...clip } as LaggedClip; delete c[k]; return c as HumanoidClip; };
      const noSec = strip('secondary');
      variants.push(['-secondary', noSec, undefined]);
      variants.push(['raw (no anatomy)', clip, (t) => sampleClip(clip, t, { anatomy: false })]);
      const w = lassoWindow(clip, r.decision);
      if (w) {
        const arm = [`${w.side}_shoulder`, `${w.side}_elbow`, `${w.side}_wrist`] as JointName[];
        variants.push(['circling arm w/o its secondary', clip, (t) => { const a = sampleClip(clip, t, { anatomy: false }), b = sampleClip(noSec, t, { anatomy: false }); const j = { ...a.joints }; for (const x of arm) j[x] = b.joints[x]; return { ...a, joints: j }; }]);
      }
      variants.push(['keys only', { id: clip.id, prompt: clip.prompt, durationMs: clip.durationMs, keys: clip.keys } as HumanoidClip, undefined]);
    }
    for (const [name, c, sampler] of variants) {
      const m = lassoWobble(c, r.decision, sampler);
      if (!m) continue;
      const label = `${file.split('/').pop()!.replace(/\.json$/, '').slice(-22)} ${name}`;
      console.log(`${label.slice(0, 44).padEnd(44)} | ${keys.map((k) => f(m[k], k.includes('Rev') || k === 'revPerS' || k === 'pops60' ? 2 : 3)).join(' | ')}`);
      rows.push({ file, variant: name, ...m });
      (acc[name] ??= []).push(keys.map((k) => m[k]));
    }
  }
  for (const [name, xs] of Object.entries(acc)) {
    if (xs.length < 2) continue;
    console.log(`${('MEAN ' + name).slice(0, 44).padEnd(44)} | ${keys.map((_, i) => f(xs.reduce((a, x) => a + x[i], 0) / xs.length, i === 0 || i === 3 || i === 5 ? 2 : 3)).join(' | ')}`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
