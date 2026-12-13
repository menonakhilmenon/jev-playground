// Secondary-motion videos (docs/secondary.md): the same decision compiled with the layer off and with each preset,
// rendered side by side into one mp4 (30 fps, preset label, count label on dance clips), plus a frame-tile strip for
// reading the motion without a video player.
//
// usage: npx tsx scripts/secondary-video.ts <run.json | decisions.json#id> <outPrefix> [--presets off,natural,dancer]
//          [--view front34|side|front] [--size 360] [--tiles a,b]
//   run.json        a saved run ({ decision }) or a decisions file entry (path#id)
//   --tiles a,b     also write <outPrefix>_tiles.png: 12 frames from a to b seconds, one row per preset
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileClipDetailed, type CompiledClip } from '../src/humanoid/compile.js';
import { registerCustomPose } from '../src/humanoid/poses.js';
import { createCapturer, type RenderView } from '../src/humanoid/capture.js';
import { beatAt } from '../src/humanoid/sample.js';
import type { SequenceDecision } from '../src/humanoid/types.js';
import type { SecondaryPreset } from '../src/humanoid/secondary/params.js';

const args = process.argv.slice(2);
const [inp, out] = args;
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
if (!inp || !out) { console.error('usage: secondary-video.ts <run.json> <outPrefix> [--presets off,natural,dancer]'); process.exit(2); }
mkdirSync(dirname(out), { recursive: true });

export function loadDecision(spec: string): SequenceDecision {
  const [file, id] = spec.split('#');
  const j = JSON.parse(readFileSync(file, 'utf8'));
  const d: SequenceDecision = id ? (j.entries?.[id]?.decision ?? j.entries?.[id]?.variants?.[Object.keys(j.entries[id].variants)[0]]?.decision) : (j.decision ?? j);
  if (!d) throw new Error(`no decision in ${spec}`);
  // a saved anchored run carries its card: refresh the dance block from the current card file
  const a = (d.plan as { anchor?: { card?: { id: string; dance?: unknown } } }).anchor;
  if (a?.card) { try { a.card.dance = JSON.parse(readFileSync(new URL(`../data/anchor/cards/${a.card.id}.json`, import.meta.url), 'utf8')).dance; } catch { /* keep */ } }
  for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  return d;
}

const presets = (opt('--presets') ?? 'off,natural,dancer').split(',') as SecondaryPreset[];
const d = loadDecision(inp);
const clips: CompiledClip[] = presets.map((p) => compileClipDetailed(d, p === 'off' ? { noSecondary: true } : { secondary: { acting: p, dance: p } }).clip);
const view = (opt('--view') ?? 'front34') as RenderView;
const W = Number(opt('--size') ?? 360), H = Math.round(W * 1.2);
const fps = 30;
const dur = Math.max(...clips.map((c) => c.durationMs));
const n = Math.floor((dur / 1000) * fps) + 1;
const grid = clips[0].dance?.[0];
const cap = await createCapturer();
const sharp = (await import('sharp')).default;
const dir = `${out}_frames`;
try {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const label = (txt: string, w: number, bg = 'rgba(255,255,255,0.85)') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="34"><rect width="${w}" height="34" fill="${bg}"/><text x="8" y="23" font-family="Helvetica" font-size="17" fill="#222">${txt}</text></svg>`);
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
    const cnt = grid ? (t - grid.t0Ms) / grid.countMs : undefined;
    const onBeat = cnt !== undefined && cnt >= -0.05 && Math.abs(cnt - Math.round(cnt)) < 0.12 && cnt <= grid!.counts + 0.1;
    const comps = all.flatMap((fr, i) => [
      { input: fr[f], left: i * W, top: 34 },
      { input: label(`${presets[i]}`, W), left: i * W, top: 34 + H - 34 },
    ]);
    const head = label(`${(t / 1000).toFixed(2)} s${cnt !== undefined ? `  count ${cnt >= 0 ? Math.floor(cnt + 1e-6) + 1 : '-'}` : ''}  beat ${beatAt(clips[0], t)}  ·  ${d.prompt}`, W * clips.length, onBeat ? '#ffcc33' : 'rgba(255,255,255,0.95)');
    await sharp({ create: { width: W * clips.length, height: H + 34, channels: 3, background: '#f4f1ec' } }).composite([{ input: head, left: 0, top: 0 }, ...comps]).png().toFile(`${dir}/f${String(f).padStart(5, '0')}.png`);
  }
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', `${dir}/f%05d.png`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', `${out}.mp4`], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ffmpeg failed');
  const tiles = opt('--tiles');
  if (tiles) {
    const [a, b] = tiles.split(',').map(Number);
    const idx = Array.from({ length: 12 }, (_, i) => Math.round(((a + ((b - a) * i) / 11) * fps)));
    const tw = Math.round(W * 0.6), th = Math.round(H * 0.6);
    const comps: { input: Buffer; left: number; top: number }[] = [];
    for (let r0 = 0; r0 < clips.length; r0++) for (let i = 0; i < idx.length; i++) {
      const k = Math.min(n - 1, idx[i]);
      comps.push({ input: await sharp(all[r0][k]).resize(tw, th).png().toBuffer(), left: i * tw, top: r0 * (th + 24) + 24 });
      comps.push({ input: label(`${presets[r0]} ${(k / fps).toFixed(2)}s`, tw), left: i * tw, top: r0 * (th + 24) + 24 + th - 34 });
    }
    await sharp({ create: { width: tw * 12, height: clips.length * (th + 24) + 24, channels: 3, background: '#f4f1ec' } }).composite(comps).png().toFile(`${out}_tiles.png`);
  }
  rmSync(dir, { recursive: true, force: true });
  console.log(`wrote ${out}.mp4 (${presets.join(' | ')}, ${n} frames)`);
} finally {
  await cap.close();
}
