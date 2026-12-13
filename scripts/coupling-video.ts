// Coupling videos (docs/coupling.md): the same recorded decision compiled flat (coupling off) and with coupling
// variants, rendered side by side into one mp4 (30 fps, labels), plus a 12-frame strip per variant (one row each).
//
//   npx tsx scripts/coupling-video.ts <run.json> <outPrefix> [--variants off,on,b] [--view front34|side|front]
//          [--size 320] [--tiles a,b]   (strip from a to b seconds; default the whole clip)
// A variant is 'off', 'on', or a HUMANOID_COUPLING-style token list ('a', 'b', 'a+b', 'trunk=mocap+mode=nudge').
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import type { CompiledClip } from '../src/humanoid/compile.js';
import { registerCustomPose } from '../src/humanoid/poses.js';
import { createCapturer, type RenderView } from '../src/humanoid/capture.js';
import { beatAt } from '../src/humanoid/sample.js';
import type { SequenceDecision } from '../src/humanoid/types.js';
import { parseCouplingEnv } from '../src/humanoid/coupling/params.js';
import { setCouplingModel } from '../src/humanoid/coupling/layer.js';

const args = process.argv.slice(2);
const [inp, out] = args;
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
if (!inp || !out) { console.error('usage: coupling-video.ts <run.json> <outPrefix> [--variants off,on]'); process.exit(2); }
mkdirSync(dirname(out), { recursive: true });
if (opt('--model') && existsSync(opt('--model')!)) setCouplingModel(JSON.parse(readFileSync(opt('--model')!, 'utf8')));

const d = JSON.parse(readFileSync(inp, 'utf8')).decision as SequenceDecision;
for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
const variants = (opt('--variants') ?? 'off,on').split(',');
const clips: CompiledClip[] = variants.map((v) => compileWithEdits({ ...d, coupling: parseCouplingEnv(v) ?? 'off' }) as CompiledClip);
const view = (opt('--view') ?? 'front34') as RenderView;
const W = Number(opt('--size') ?? 320), H = Math.round(W * 1.2);
const fps = 30;
const dur = Math.max(...clips.map((c) => c.durationMs));
const n = Math.floor((dur / 1000) * fps) + 1;
const cap = await createCapturer();
const sharp = (await import('sharp')).default;
const dir = `${out}_frames`;
try {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const label = (txt: string, w: number, bg = 'rgba(255,255,255,0.85)') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="30"><rect width="${w}" height="30" fill="${bg}"/><text x="8" y="21" font-family="Helvetica" font-size="15" fill="#222">${txt.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text></svg>`);
  const name = (v: string) => (v === 'off' ? 'flat (coupling off)' : v === 'on' ? 'coupling on' : `coupling ${v}`);
  const all: Buffer[][] = [];
  for (const c of clips) {
    const frames: Buffer[] = [];
    for (let s = 0; s < n; s += 60) {
      const ts = Array.from({ length: Math.min(60, n - s) }, (_, i) => Math.min(c.durationMs, Math.round(((s + i) * 1000) / fps)));
      frames.push(...(await cap.frames(c, ts, { view, width: W, height: H, follow: false })));
    }
    all.push(frames);
  }
  for (let f = 0; f < n; f++) {
    const t = Math.round((f * 1000) / fps);
    const comps = all.flatMap((fr, i) => [{ input: fr[Math.min(f, fr.length - 1)], left: i * W, top: 30 }, { input: label(name(variants[i]), W), left: i * W, top: H }]);
    const head = label(`${(t / 1000).toFixed(2)} s  beat ${beatAt(clips[0], t)}  ·  ${d.prompt}`, W * clips.length, 'rgba(255,255,255,0.95)');
    await sharp({ create: { width: W * clips.length, height: H + 30, channels: 3, background: '#f4f1ec' } }).composite([{ input: head, left: 0, top: 0 }, ...comps]).png().toFile(`${dir}/f${String(f).padStart(5, '0')}.png`);
  }
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', `${dir}/f%05d.png`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', `${out}.mp4`], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ffmpeg failed');
  const [a, b] = (opt('--tiles') ?? `0,${(dur / 1000).toFixed(2)}`).split(',').map(Number);
  const idx = Array.from({ length: 12 }, (_, i) => Math.round((a + ((b - a) * i) / 11) * fps));
  const tw = Math.round(W * 0.6), th = Math.round(H * 0.6);
  const comps: { input: Buffer; left: number; top: number }[] = [];
  for (let r0 = 0; r0 < clips.length; r0++) for (let i = 0; i < idx.length; i++) {
    const k = Math.min(all[r0].length - 1, idx[i]);
    comps.push({ input: await sharp(all[r0][k]).resize(tw, th).png().toBuffer(), left: i * tw, top: r0 * th });
    comps.push({ input: label(`${variants[r0]} ${(k / fps).toFixed(2)}s`, tw), left: i * tw, top: r0 * th + th - 30 });
  }
  await sharp({ create: { width: tw * 12, height: clips.length * th, channels: 3, background: '#f4f1ec' } }).composite(comps).png().toFile(`${out}_strip.png`);
  rmSync(dir, { recursive: true, force: true });
  console.log(`wrote ${out}.mp4 + _strip.png (${variants.join(' | ')}, ${n} frames)`);
} finally {
  await cap.close();
}
