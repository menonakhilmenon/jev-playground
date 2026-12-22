// Boundary-focused contact sheet (docs/transitions.md): per run, per beat boundary (transition-metrics.ts
// boundaries), frames at fixed offsets around the boundary, front34 and side rows.
//   npx tsx scripts/transition-sheet.ts <out.png> <run.json>... [--offsets -600,-300,-150,0,150,300,450,600,900]
//   --span N: N frames evenly from the motion leading into the join (a return's start) - 200 ms to the next move's
//   arrival + 300 ms instead (variants with different boundary times stay comparable)
import { readFileSync } from 'node:fs';
import sharp, { type OverlayOptions } from 'sharp';
import { createCapturer } from '../src/humanoid/capture.js';
import type { HumanoidClip } from '../src/humanoid/types.js';
import { boundaries } from './transition-metrics.js';

const args = process.argv.slice(2);
const offs = (args.includes('--offsets') ? args[args.indexOf('--offsets') + 1] : '-600,-300,-150,0,150,300,450,600,900').split(',').map(Number);
const span = args.includes('--span') ? Number(args[args.indexOf('--span') + 1]) : 0;
const out = args[0];
const files = args.slice(1).filter((a) => a.endsWith('.json'));
const W = 150, H = 190, HEAD = 24;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const label = (w: number, h: number, t: string, size = 13) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#f4f1ec"/><text x="6" y="${h / 2 + size * 0.35}" font-family="Helvetica" font-size="${size}" font-weight="700" fill="#222">${esc(t)}</text></svg>`);
const cap = await createCapturer();
try {
  const comps: OverlayOptions[] = [];
  let y = 0;
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision?: { prompt?: string }; clip: HumanoidClip };
    const clip = run.clip;
    for (const { beat, tB, tStart, tArrive } of boundaries(clip)) {
      const a = tStart - 200, b = tArrive + 300;
      const ts = (span ? Array.from({ length: span }, (_, i) => a + ((b - a) * i) / (span - 1)) : offs.map((o) => tB + o)).map((t) => Math.max(0, Math.min(clip.durationMs, t)));
      const what = span ? `${((b - a) / 1000).toFixed(2)} s in ${span} frames (${Math.round((b - a) / (span - 1))} ms apart)` : `offsets ${offs.join(' ')} ms`;
      comps.push({ input: await sharp(label(W * ts.length, HEAD, `${f.split('/').pop()} · beat ${beat - 1}->${beat} @ ${(tB / 1000).toFixed(2)} s · ${what}`)).png().toBuffer(), left: 0, top: y });
      y += HEAD;
      for (const view of ['front34', 'side'] as const) {
        const frames = await cap.frames(clip, ts, { view, width: W, height: H, follow: true });
        frames.forEach((b, i) => comps.push({ input: b, left: i * W, top: y }));
        y += H;
      }
    }
  }
  await sharp({ create: { width: W * (span || offs.length), height: y, channels: 3, background: '#f4f1ec' } }).composite(comps).png().toFile(out);
  console.log(out);
} finally {
  await cap.close();
}
