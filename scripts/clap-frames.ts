// Large frames of a dance run at given counts, front / front34 / side (one row per view), e.g. the YMCA claps on each
// count and each 'and' (docs/dance.md "Claps on the count").
//   npx tsx scripts/clap-frames.ts <run.json> <out.png> 7.5,8,8.5,9 [--recompile]
import { readFileSync, writeFileSync } from 'node:fs';
import { createCapturer, type RenderView } from '../src/humanoid/capture.js';
import { compileWithCustoms } from '../src/humanoid/anchor/stage.js';
const [inp, out, countsArg, ...rest] = process.argv.slice(2);
const run = JSON.parse(readFileSync(inp, 'utf8'));
const clip = rest.includes('--recompile') ? compileWithCustoms(run.decision) : run.clip;
const g = clip.dance[0];
const counts = countsArg.split(',').map(Number);
const cap = await createCapturer();
const sharp = (await import('sharp')).default;
try {
  const comps: any[] = [];
  const views: RenderView[] = ['front', 'front34', 'side'];
  for (const [r, v] of views.entries()) {
    const tiles = await cap.frames(clip, counts.map((c) => Math.round(g.t0Ms + c * g.countMs)), { view: v, width: 300, height: 360 });
    tiles.forEach((buf: Buffer, i: number) => comps.push({ input: buf, left: i * 304, top: r * 364 }));
  }
  writeFileSync(out, await sharp({ create: { width: counts.length * 304, height: 3 * 364, channels: 3, background: '#f4f1ec' } }).composite(comps).png().toBuffer());
} finally { await cap.close?.(); }
process.exit(0);
