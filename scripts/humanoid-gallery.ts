// Renders every library pose of one part (or all) as a labeled grid: out/humanoid/gallery-<part>.png
// Usage: npx tsx scripts/humanoid-gallery.ts [part] [--view=side|front|front34]
import { mkdir, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { compileClip } from '../src/humanoid/compile.js';
import { makeDecision } from '../src/humanoid/demo.js';
import { createCapturer, type RenderView } from '../src/humanoid/capture.js';
import { posesFor } from '../src/humanoid/poses.js';
import { BODY_PARTS, type BodyPart } from '../src/humanoid/types.js';

const args = process.argv.slice(2);
const view = (args.find((a) => a.startsWith('--view='))?.split('=')[1] as RenderView) ?? 'front34';
const parts = (args.filter((a) => !a.startsWith('--')) as BodyPart[]);
const cap = await createCapturer();
await mkdir('out/humanoid', { recursive: true });
try {
  for (const part of parts.length ? parts : BODY_PARTS) {
    const poses = posesFor(part);
    const tiles: Buffer[] = [];
    for (const p of poses) {
      const clip = compileClip(makeDecision(`${part} ${p.name}`, [{ phrase: p.name, [part]: p.name, hold: 'none', tempo: 'snappy' }]));
      const t = clip.keys.find((k) => k.kind === 'pose' && k.role !== 'gait')?.tMs ?? clip.durationMs;
      const [png] = await cap.frames(clip, [t], { view, width: 300, height: 360 });
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="26"><rect width="300" height="26" fill="rgba(255,255,255,0.8)"/><text x="8" y="18" font-family="Helvetica" font-size="14" fill="#333">${p.name}</text></svg>`;
      tiles.push(await sharp(png).composite([{ input: Buffer.from(svg), left: 0, top: 0 }]).png().toBuffer());
    }
    const cols = 6;
    const rows = Math.ceil(tiles.length / cols);
    const out = await sharp({ create: { width: cols * 300, height: rows * 360, channels: 3, background: '#ffffff' } })
      .composite(tiles.map((input, i) => ({ input, left: (i % cols) * 300, top: Math.floor(i / cols) * 360 })))
      .png().toBuffer();
    const file = `out/humanoid/gallery-${part}${view === 'front34' ? '' : '-' + view}.png`;
    await writeFile(file, out);
    console.log('wrote', file);
  }
} finally {
  await cap.close();
}
