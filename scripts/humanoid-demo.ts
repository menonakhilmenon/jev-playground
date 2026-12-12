// Compiles the demo SequenceDecisions and writes contact sheets to out/humanoid/*.png.
// Usage: npx tsx scripts/humanoid-demo.ts [--write-fixtures] [--only=<name>] [--view=side|front|front34] [--pose=<part>:<name>,...]
//   --write-fixtures  also writes fixtures/humanoid/example-clip.json + example-sheet.png (from "wave-then-sit")
//   --pose            render a single static beat with these picks (handy for tuning one pose)

import { mkdir, writeFile } from 'node:fs/promises';
import { compileClipDetailed } from '../src/humanoid/compile.js';
import { DEMO_DECISIONS, makeDecision } from '../src/humanoid/demo.js';
import { createCapturer, type RenderView } from '../src/humanoid/capture.js';
import { sampleTrace } from '../src/humanoid/sample.js';
import type { BodyPart, SequenceDecision } from '../src/humanoid/types.js';

const args = process.argv.slice(2);
const arg = (k: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const only = arg('only');
const view = (arg('view') as RenderView) ?? 'front34';
const poseArg = arg('pose');

let decisions: Record<string, SequenceDecision> = DEMO_DECISIONS;
if (poseArg) {
  const picks = Object.fromEntries(poseArg.split(',').map((p) => p.split(':'))) as Partial<Record<BodyPart, string>>;
  decisions = { [`pose-${poseArg.replace(/[^a-z0-9_]+/gi, '-')}`]: makeDecision(`pose ${poseArg}`, [{ phrase: poseArg, ...picks, hold: 'long' }]) };
}

await mkdir('out/humanoid', { recursive: true });
const cap = await createCapturer();
try {
  for (const [name, decision] of Object.entries(decisions)) {
    if (only && name !== only) continue;
    const { clip, warnings } = compileClipDetailed(decision);
    for (const w of warnings) console.warn(`[${name}] warning: ${w}`);
    const t0 = performance.now();
    const png = await cap.contactSheet(clip, { view });
    const ms = Math.round(performance.now() - t0);
    const file = `out/humanoid/${name}${view === 'front34' ? '' : '-' + view}.png`;
    await writeFile(file, png);
    console.log(`${file}  clip ${clip.id}  ${clip.keys.length} keys  ${clip.durationMs} ms  (sheet ${ms} ms)`);
    if (args.includes('--write-fixtures') && name === 'wave-then-sit') {
      await writeFile('fixtures/humanoid/example-clip.json', JSON.stringify({ decision, clip, trace: sampleTrace(clip, 24) }, null, 2) + '\n');
      await writeFile('fixtures/humanoid/example-sheet.png', png);
      console.log('wrote fixtures/humanoid/example-clip.json, fixtures/humanoid/example-sheet.png');
    }
  }
} finally {
  await cap.close();
}
