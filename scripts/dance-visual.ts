// Dance mode visuals (docs/dance.md): front + side contact sheets, a dense strip through the phase change, and an mp4
// with a metronome click on every count (static sheets cannot show rhythm).
//
// usage: npx tsx scripts/dance-visual.ts <run.json> <outPrefix> [--as-is] [--mp4] [--strip a,b] [--view front34|side|front]
//   run.json   a saved run ({ decision, clip }); recompiled with the current engine unless --as-is
//   --strip    counts (relative to the grid's count 0) for the dense strip, default 6,10 (16 frames)
//   --mp4      also write <outPrefix>.mp4 (30 fps, count / beat label, click track; needs ffmpeg on PATH)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileWithCustoms } from '../src/humanoid/anchor/stage.js';
import { createCapturer, type RenderView } from '../src/humanoid/capture.js';
import { beatAt } from '../src/humanoid/sample.js';
import type { CompiledClip } from '../src/humanoid/compile.js';

const args = process.argv.slice(2);
const [inp, out] = args;
const flag = (n: string) => args.includes(n);
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
if (!inp || !out) { console.error('usage: dance-visual.ts <run.json> <outPrefix> [--as-is] [--mp4] [--strip a,b]'); process.exit(2); }
mkdirSync(dirname(out), { recursive: true });
const run = JSON.parse(readFileSync(inp, 'utf8'));
const a = run.decision?.plan?.anchor;
if (a?.card && !flag('--as-is')) { try { a.card.dance = JSON.parse(readFileSync(new URL(`../data/anchor/cards/${a.card.id}.json`, import.meta.url), 'utf8')).dance; } catch { /* keep */ } }
const clip: CompiledClip = flag('--as-is') ? run.clip : (compileWithCustoms(run.decision) as CompiledClip);
const grid = clip.dance?.[0];
// count -> ms (a clip without a grid: the 132-bpm grid anchored at its first beat-1 key, for comparison strips)
const countMs = grid?.countMs ?? 60000 / (a?.card?.rhythm?.bpm ?? 120);
const t0 = grid?.t0Ms ?? (clip.keys.find((k) => k.beatIndex >= 0)?.tMs ?? 0);
const view = (opt('--view') ?? 'front34') as RenderView;
const cap = await createCapturer();
const sharp = (await import('sharp')).default;
try {
  writeFileSync(`${out}_front.png`, await cap.contactSheet(clip, { view: 'front34', cols: 4, rows: 4, tileWidth: 300 }));
  writeFileSync(`${out}_side.png`, await cap.contactSheet(clip, { view: 'side', cols: 4, rows: 4, tileWidth: 300 }));
  // dense strip: 16 frames between counts a and b (default 6..10: through the reins -> lasso change of an 8 + 8 dance)
  const [ca, cb] = (opt('--strip') ?? '6,10').split(',').map(Number);
  const b1 = clip.keys.find((k) => k.beatIndex === 1)?.tMs;
  const base = grid ? t0 : b1 !== undefined ? b1 - 8 * countMs : t0; // before-clips: align count 8 with beat 2's start
  const times = Array.from({ length: 16 }, (_, i) => Math.round(base + (ca + ((cb - ca) * i) / 15) * countMs)).map((x) => Math.max(0, Math.min(clip.durationMs, x)));
  for (const v of ['front34', 'side'] as RenderView[]) {
    const tiles = await cap.frames(clip, times, { view: v, width: 220, height: 280 });
    const comps = tiles.flatMap((buf, i) => {
      const left = (i % 8) * 224, top = Math.floor(i / 8) * 308 + 24;
      const c = (times[i] - base) / countMs;
      const label = `count ${c.toFixed(2)}  b${beatAt(clip, times[i])}`;
      return [{ input: buf, left, top }, { input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="220" height="22"><text x="4" y="16" font-family="Helvetica" font-size="13" fill="#222">${label}</text></svg>`), left, top: top + 282 }];
    });
    const title = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1792" height="22"><text x="4" y="16" font-family="Helvetica" font-size="15" font-weight="600" fill="#222">${clip.prompt} · ${clip.id} · counts ${ca}-${cb} (${v})${grid ? ` · ${grid.bpm} bpm` : ' · no grid (acting timing)'}</text></svg>`);
    writeFileSync(`${out}_strip_${v === 'front34' ? 'front' : 'side'}.png`, await sharp({ create: { width: 8 * 224, height: 2 * 308 + 24, channels: 3, background: '#f4f1ec' } }).composite([{ input: title, left: 0, top: 0 }, ...comps]).png().toBuffer());
  }
  if (flag('--mp4')) {
    const fps = 30;
    const n = Math.floor((clip.durationMs / 1000) * fps) + 1;
    const dir = `${out}_frames`;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const W = 480, H = 576;
    for (let s = 0; s < n; s += 60) {
      const ts = Array.from({ length: Math.min(60, n - s) }, (_, i) => Math.round(((s + i) * 1000) / fps));
      const tiles = await cap.frames(clip, ts, { view, width: W, height: H });
      for (let i = 0; i < tiles.length; i++) {
        const t = ts[i];
        const c = (t - t0) / countMs;
        const onBeat = grid && c >= -0.05 && Math.abs(c - Math.round(c)) < 0.12 && c <= grid.counts + 0.1;
        const label = `${(t / 1000).toFixed(2)} s${grid ? `  count ${c >= 0 ? Math.floor(c + 1e-6) + 1 : '-'}` : ''}  beat ${beatAt(clip, t)}`;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="40"><rect width="${W}" height="40" fill="${onBeat ? '#ffcc33' : 'rgba(255,255,255,0.85)'}"/><text x="10" y="27" font-family="Helvetica" font-size="20" fill="#222">${label}</text></svg>`;
        await sharp(tiles[i]).composite([{ input: Buffer.from(svg), left: 0, top: 0 }]).png().toFile(`${dir}/f${String(s + i).padStart(5, '0')}.png`);
      }
    }
    // click track: a short tick on every count of the grid (downbeat of each 8 louder)
    const sr = 44100, len = Math.ceil((clip.durationMs / 1000 + 0.5) * sr);
    const pcm = new Int16Array(len);
    if (grid) for (let c = 0; c <= grid.counts; c++) {
      const at = Math.round(((t0 + c * countMs) / 1000) * sr);
      const amp = c % 8 === 0 ? 0.5 : 0.28, f = c % 8 === 0 ? 1760 : 1320;
      for (let i = 0; i < 0.03 * sr && at + i < len; i++) pcm[at + i] = Math.round(32767 * amp * Math.sin((2 * Math.PI * f * i) / sr) * (1 - i / (0.03 * sr)));
    }
    const wav = Buffer.alloc(44 + pcm.length * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + pcm.length * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(sr, 24); wav.writeUInt32LE(sr * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(pcm.length * 2, 40);
    Buffer.from(pcm.buffer).copy(wav, 44);
    writeFileSync(`${dir}/click.wav`, wav);
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', `${dir}/f%05d.png`, '-i', `${dir}/click.wav`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', `${out}.mp4`], { stdio: 'inherit' });
    if (r.status !== 0) console.error('ffmpeg failed');
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ clip: clip.id, durationMs: clip.durationMs, grid }));
} finally {
  await cap.close();
}
