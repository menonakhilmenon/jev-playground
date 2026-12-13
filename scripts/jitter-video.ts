// Jitter visuals (docs/jitter.md): a 60 fps mp4 of a clip (the dashboard's render rate, where velocity steps show) and
// speed curves of the hands, head and pelvis sampled at 60 fps (a jittery clip shows spikes and sawtooth there).
//
// usage: npx tsx scripts/jitter-video.ts <run.json | decisions.json#i> <outPrefix> [--view front34|side] [--fps 60]
//        [--no-mp4] [--label text]
//   The decision is recompiled with the engine of the working tree the script runs in (run it in a HEAD worktree for
//   the "before" side).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileWithCustoms } from '../src/humanoid/anchor/stage.js';
import { createCapturer, type RenderView } from '../src/humanoid/capture.js';
import { sampleClip } from '../src/humanoid/sample.js';
import { fk } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision, Vec3 } from '../src/humanoid/types.js';

const args = process.argv.slice(2);
const [inp, out] = args;
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
if (!inp || !out) { console.error('usage: jitter-video.ts <run.json|decisions.json#i> <outPrefix> [--view v] [--fps 60] [--no-mp4]'); process.exit(2); }
mkdirSync(dirname(out), { recursive: true });
const [p, pick] = inp.split('#');
const raw = JSON.parse(readFileSync(p, 'utf8'));
const decision: SequenceDecision = raw.entries ? (Object.values(raw.entries) as { decision: SequenceDecision }[])[Number(pick)].decision : raw.decision;
const clip = compileWithCustoms(decision) as HumanoidClip;
const fps = Number(opt('--fps') ?? 60);
const view = (opt('--view') ?? 'front34') as RenderView;
const label = opt('--label') ?? '';
const n = Math.floor((clip.durationMs / 1000) * fps) + 1;
const times = Array.from({ length: n }, (_, i) => (i * 1000) / fps);

// speed curves (body frame for the hands and head, world for the pelvis)
const series: Record<string, number[]> = { 'r hand': [], 'l hand': [], head: [], pelvis: [] };
let prev: Record<string, Vec3> | undefined;
for (const t of times) {
  const s = sampleClip(clip, t);
  const w = fk(s.joints, s.root);
  const a = (-s.root.yaw * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
  const body = (v: Vec3): Vec3 => { const d: Vec3 = [v[0] - s.root.x, v[1], v[2] - s.root.z]; return [c * d[0] + sn * d[2], d[1], -sn * d[0] + c * d[2]]; };
  const cur: Record<string, Vec3> = { 'r hand': body(w.r_wrist), 'l hand': body(w.l_wrist), head: body(w.head), pelvis: [s.root.x, s.root.y, s.root.z] };
  for (const k of Object.keys(series)) series[k].push(prev ? Math.hypot(cur[k][0] - prev[k][0], cur[k][1] - prev[k][1], cur[k][2] - prev[k][2]) * fps : 0);
  prev = cur;
}
const W = 1400, rowH = 120, colors: Record<string, string> = { 'r hand': '#c0392b', 'l hand': '#2471a3', head: '#7d3c98', pelvis: '#1e8449' };
const keys = Object.keys(series);
const svg: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${keys.length * rowH + 40}"><rect width="100%" height="100%" fill="#fbfaf7"/>`,
  `<text x="8" y="20" font-family="Helvetica" font-size="15" font-weight="600" fill="#222">${(label ? label + ' · ' : '') + clip.prompt} · speed (m/s) at ${fps} fps · ${(clip.durationMs / 1000).toFixed(1)} s</text>`];
keys.forEach((k, r) => {
  const v = series[k], top = 30 + r * rowH, h = rowH - 18;
  const max = Math.max(0.5, ...v);
  const pts = v.map((x, i) => `${(50 + (i / (v.length - 1)) * (W - 60)).toFixed(1)},${(top + h - (x / max) * h).toFixed(1)}`).join(' ');
  svg.push(`<line x1="50" y1="${top + h}" x2="${W - 10}" y2="${top + h}" stroke="#ccc"/>`);
  for (let s = 0; s <= clip.durationMs / 1000; s++) svg.push(`<line x1="${50 + (s * 1000 / clip.durationMs) * (W - 60)}" y1="${top}" x2="${50 + (s * 1000 / clip.durationMs) * (W - 60)}" y2="${top + h}" stroke="#eee"/>`);
  svg.push(`<polyline fill="none" stroke="${colors[k]}" stroke-width="1.3" points="${pts}"/>`, `<text x="4" y="${top + 14}" font-family="Helvetica" font-size="12" fill="${colors[k]}">${k}</text><text x="4" y="${top + 28}" font-family="Helvetica" font-size="10" fill="#666">max ${max.toFixed(1)}</text>`);
});
svg.push('</svg>');
const sharp = (await import('sharp')).default;
await sharp(Buffer.from(svg.join(''))).png().toFile(`${out}_speed.png`);

if (!args.includes('--no-mp4')) {
  const cap = await createCapturer();
  const dir = `${out}_frames`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  try {
    const FW = 480, FH = 576;
    for (let s = 0; s < n; s += 60) {
      const ts = times.slice(s, s + 60).map((t) => Math.round(t));
      const tiles = await cap.frames(clip, ts, { view, width: FW, height: FH });
      for (let i = 0; i < tiles.length; i++) {
        const txt = `${label ? label + '  ' : ''}${(ts[i] / 1000).toFixed(2)} s`;
        const lab = `<svg xmlns="http://www.w3.org/2000/svg" width="${FW}" height="34"><rect width="${FW}" height="34" fill="rgba(255,255,255,0.85)"/><text x="10" y="23" font-family="Helvetica" font-size="18" fill="#222">${txt}</text></svg>`;
        await sharp(tiles[i]).composite([{ input: Buffer.from(lab), left: 0, top: 0 }]).png().toFile(`${dir}/f${String(s + i).padStart(5, '0')}.png`);
      }
    }
  } finally {
    await cap.close();
  }
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', `${dir}/f%05d.png`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', `${out}.mp4`], { stdio: 'inherit' });
  if (r.status !== 0) console.error('ffmpeg failed');
  rmSync(dir, { recursive: true, force: true });
}
writeFileSync(`${out}_speed.json`, JSON.stringify({ clip: clip.id, fps, series }));
console.log(`${out}: ${n} frames`);
