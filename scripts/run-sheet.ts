// Contact sheet of saved UI-path runs ({ decision, clip } JSON, e.g. from structural-runs.ts): front34 and side rows,
// N evenly spaced frames, the prompt and duration in the header. The clip is rendered as saved (no recompile).
//   npx tsx scripts/run-sheet.ts <out.png> <run.json>... [--n 8] [--apex <ms>] [--closeup] [--from <ms> --to <ms>]
// --closeup: a third and fourth row (front34 and side) framing the head, for hand-to-face checks (docs/handface.md)
// --front: the first row is seen straight from the front instead of front34 (jumping jacks, arm circles)
// --top: a third row seen from straight above (front = bottom of the frame: turns and spins)
// --feet: the close-up rows frame the feet instead (foot taps, docs/legcycle.md)
// --hand: the close-up rows frame the work in the hand instead (a workbench's nail, else the right hand: docs/handtool.md)
// --from/--to: frames span this window (ms) instead of the whole clip
// --apex <ms>: frames span <ms> before to <ms> after the first apex key (a jump's top, a kick's peak) instead of the clip
import { readFileSync } from 'node:fs';
import sharp, { type OverlayOptions } from 'sharp';
import { createCapturer } from '../src/humanoid/capture.js';
import type { HumanoidClip } from '../src/humanoid/types.js';

const args = process.argv.slice(2);
const n = args.includes('--n') ? Number(args[args.indexOf('--n') + 1]) : 8;
const out = args[0];
const apexSpan = args.includes('--apex') ? Number(args[args.indexOf('--apex') + 1]) : 0;
const top = args.includes('--top');
const frontView = args.includes('--front') ? 'front' : 'front34';
const closeup: boolean | 'feet' | 'hand' = args.includes('--feet') ? 'feet' : args.includes('--hand') ? 'hand' : args.includes('--closeup');
const win = args.includes('--from') ? [Number(args[args.indexOf('--from') + 1]), Number(args[args.indexOf('--to') + 1])] : undefined;
const files = args.slice(1).filter((a, i, all) => a.endsWith('.json') && all[i - 1] !== '--n' && all[i - 1] !== '--apex');
const W = 200, H = 240, HEAD = 30;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const label = (w: number, h: number, t: string, size = 15) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#f4f1ec"/><text x="8" y="${h / 2 + size * 0.35}" font-family="Helvetica" font-size="${size}" font-weight="700" fill="#222">${esc(t)}</text></svg>`);

const cap = await createCapturer();
try {
  const comps: OverlayOptions[] = [];
  let y = 0;
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { prompt?: string; decision?: { prompt?: string }; clip: HumanoidClip };
    const clip = run.clip;
    const apex = apexSpan ? (clip.keys as { tMs: number; role?: string }[]).find((k) => k.role === 'apex')?.tMs : undefined;
    const [a, z] = apex !== undefined ? [Math.max(0, apex - apexSpan), Math.min(clip.durationMs, apex + apexSpan)] : win ? [Math.max(0, win[0]), Math.min(clip.durationMs, win[1])] : [0, clip.durationMs];
    const ts = Array.from({ length: n }, (_, i) => a + ((z - a) * i) / (n - 1));
    const prompt = run.prompt ?? run.decision?.prompt ?? clip.id;
    comps.push({ input: await sharp(label(W * n, HEAD, `"${prompt}" · ${(clip.durationMs / 1000).toFixed(1)} s · ${f.split('/').pop()}${apex !== undefined ? ` · ${(a / 1000).toFixed(2)}-${(z / 1000).toFixed(2)} s` : ''}`)).png().toBuffer(), left: 0, top: y });
    y += HEAD;
    for (const view of (top ? [frontView, 'side', 'top'] : [frontView, 'side']) as ('front34' | 'front' | 'side' | 'top')[]) {
      const frames = await cap.frames(clip, ts, { view, width: W, height: H, follow: true });
      frames.forEach((b, i) => comps.push({ input: b, left: i * W, top: y }));
      y += H;
    }
    if (closeup) {
      for (const view of ['front34', 'side'] as const) {
        const frames = await cap.frames(clip, ts, { view, width: W, height: Math.round(W * 0.8), closeup });
        frames.forEach((b, i) => comps.push({ input: b, left: i * W, top: y }));
        y += Math.round(W * 0.8);
      }
    }
  }
  await sharp({ create: { width: W * n, height: y, channels: 3, background: '#f4f1ec' } }).composite(comps).png().toFile(out);
  console.log(out);
} finally {
  await cap.close();
}
