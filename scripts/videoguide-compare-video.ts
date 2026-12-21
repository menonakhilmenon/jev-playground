// Side-by-side comparison video: source | code only (A) | code + realism layers (A+L) | text only (E).
//   npx tsx scripts/videoguide-compare-video.ts jjburpee armylunge [--rep 1] [--side]
// Retargeting before / after (docs/video-guided.md "Retargeting"): source | A+L, old retarget | A+L, new retarget,
// front row and side row, the clips built here from the detections:
//   npx tsx scripts/videoguide-compare-video.ts --retarget jjburpee armylunge farmerwalk [--reel]
// Rig lifter before / after (the video default since 2026-12-21): source | A+L from MediaPipe's 3D | A+L from the rig
// lifter's 3D, exactly as the server builds them:
//   npx tsx scripts/videoguide-compare-video.ts --lifter jjburpee armylunge farmerwalk [--reel]
// Output: out/video-guided/compare/<clip>.mp4 / <clip>-retarget.mp4 / <clip>-lifter.mp4 (+ *-reel.mp4); out/ is gitignored
// (it contains source-video frames).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import sharp, { type OverlayOptions } from 'sharp';
import type { HumanoidClip } from '../src/humanoid/types.js';
import { OUT } from './videoguide-lib.js';
import * as E2 from './videoguide-e2e.js';
import { RETARGET_LEGACY, RIG_LIFTER_RETARGET, VIDEO_RETARGET, variantAL, videoMotion, type RetargetConfig } from '../src/humanoid/videoguide/pipeline.js';
import { VIDEO_LAYERS_DEFAULT, type VideoLayer } from '../src/humanoid/videoguide/layers.js';

const argv = process.argv.slice(2);
const val = (f: string, d: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const rep = Number(val('--rep', '1'));
const lifterMode = argv.includes('--lifter');
const retargetMode = argv.includes('--retarget') || lifterMode;
const side = argv.includes('--side') || retargetMode;
const suffix = lifterMode ? '-lifter' : retargetMode ? '-retarget' : '';
const names = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--rep');

const CREDIT: Record<string, string> = {
  jjburpee: 'Source: "Jumping jacks and burpees", Taco Fleur (Cavemantraining), CC BY-SA 4.0, Wikimedia Commons',
  armysquat: 'Source: "Conditioning Drill 3 - Alternate Staggered Squat Jump", U.S. Army, public domain, Wikimedia Commons',
  armylunge: 'Source: "Strength Training Circuit - Forward Lunge", U.S. Army, public domain, Wikimedia Commons',
  farmerwalk: 'Source: "Kettlebell Farmer Walks", Taco Fleur (Cavemantraining), CC BY-SA 4.0, Wikimedia Commons',
  sandwalk: 'Source: "Walking in the sands", sgu18ify, CC BY 3.0, Wikimedia Commons',
  squat: 'Source: "Squat - exercise demonstration video", FitnessScape, CC BY 3.0, Wikimedia Commons',
  parasolturn: 'Source: Eadweard Muybridge, Animal Locomotion pl. 461 (1887), public domain, Wikimedia Commons',
  dressdance: 'Source: Eadweard Muybridge, Animal Locomotion pl. 187 (1887), public domain, Wikimedia Commons',
};

const LY = `${OUT}/layers`;
const load = (v: E2.VideoSpec, variant: string): HumanoidClip | undefined => {
  if (['A', 'D', 'E'].includes(variant)) return E2.loadClip(v, variant, rep);
  const p = `${LY}/e2e/${v.name}/${variant}@${rep}.json`;
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : undefined;
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const svgText = (w: number, h: number, text: string, size: number, weight = 700, fill = '#f4f1ec', bg = '#1c2128') =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${bg}"/><text x="${w / 2}" y="${h / 2 + size * 0.35}" text-anchor="middle" font-family="Helvetica" font-size="${size}" font-weight="${weight}" fill="${fill}">${esc(text)}</text></svg>`);

async function main() {
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const cap = await createCapturer();
  const H = 480, HEAD = 56, FOOT = 34;
  const W = retargetMode ? 420 : 360;
  const cols: Array<[string, string]> = lifterMode
    ? [['before', "Before: MediaPipe's 3D (A+L)"], ['after', 'Now: our ML rig lifter (A+L)']]
    : retargetMode
    ? [['before', 'Before: old retarget (A+L)'], ['after', 'After: new retarget (A+L)']]
    : [['A', 'Code only (A)'], ['A+L', 'Code + realism layers (A+L)'], ['E', 'Text prompt only (E)']];
  const reel: string[] = [];
  try {
    for (const v of E2.VIDEOS.filter((x) => !names.length || names.includes(x.name))) {
      const input = await E2.inputOf(v);
      const times = input.dets.map((d) => d.tMs);
      const built = (rt: RetargetConfig) => { const i = { ...input, retarget: rt }; return variantAL(i, videoMotion(i), [...VIDEO_LAYERS_DEFAULT] as VideoLayer[]).clip; };
      const liftedOf = async () => (await import('../src/server/lifter-runtime.js')).liftDetections(input.dets, input.aspect);
      const lifted = (dets: typeof input.dets) => { const i = { ...input, dets, retarget: RIG_LIFTER_RETARGET }; return variantAL(i, videoMotion(i), [...VIDEO_LAYERS_DEFAULT] as VideoLayer[]).clip; };
      const clips = lifterMode ? [built(VIDEO_RETARGET), lifted(await liftedOf())] : retargetMode ? [built(RETARGET_LEGACY), built(VIDEO_RETARGET)] : cols.map(([k]) => load(v, k));
      const dt = times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : 40;
      const fps = Math.round(1000 / dt);
      const rows = side ? 2 : 1;
      const SW = Math.min(720, Math.round(H * (input.aspect || 4 / 3)));
      const FW = SW + cols.length * W, FH = HEAD + rows * H + FOOT;
      const dir = `${OUT}/compare/${v.name}-frames`;
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      console.log(`[compare] ${v.name}: ${times.length} frames @ ${fps} fps`);
      // Render each variant's frames in one batch per view.
      const t0 = times[0];
      // One shared renderer: render the variants one after another, never concurrently.
      const rendered: Array<{ front: Buffer[]; side?: Buffer[] } | undefined> = [];
      for (const c of clips) {
        if (!c) { rendered.push(undefined); continue; }
        const ts = times.map((t) => Math.min(Math.max(0, t - t0), c.durationMs));
        const front = await cap.frames(c, ts, { view: 'front', width: W, height: H, follow: true });
        const sideV = side ? await cap.frames(c, ts, { view: 'side', width: W, height: H, follow: true }) : undefined;
        rendered.push({ front, side: sideV });
      }
      const header = await Promise.all([['video', 'Source video'], ...cols].map(([, l], c) => sharp(svgText(c ? W : SW, HEAD, l, 22)).png().toBuffer()));
      const foot = await sharp(svgText(FW, FOOT, CREDIT[v.name] ?? v.name, 14, 400, '#b8c0cc')).png().toBuffer();
      const sideLabel = await sharp(svgText(SW, H, retargetMode ? 'same clips, side view →' : 'side view →', 22, 400, '#b8c0cc')).png().toBuffer();
      for (let i = 0; i < times.length; i++) {
        const comps: OverlayOptions[] = header.map((b, c) => ({ input: b, left: c ? SW + (c - 1) * W : 0, top: 0 }));
        const src = await sharp(readFileSync(input.files[i])).resize(SW, H, { fit: 'contain', background: '#ffffff' }).png().toBuffer();
        comps.push({ input: src, left: 0, top: HEAD });
        rendered.forEach((r, c) => {
          if (!r) return;
          comps.push({ input: r.front[i], left: SW + c * W, top: HEAD });
          if (r.side) comps.push({ input: r.side[i], left: SW + c * W, top: HEAD + H });
        });
        if (side) comps.push({ input: sideLabel, left: 0, top: HEAD + H });
        comps.push({ input: foot, left: 0, top: HEAD + rows * H });
        await sharp({ create: { width: FW, height: FH, channels: 3, background: '#1c2128' } }).composite(comps).png().toFile(`${dir}/${String(i).padStart(5, '0')}.png`);
      }
      const outFile = `${OUT}/compare/${v.name}${suffix || (side ? '-side' : '')}.mp4`;
      reel.push(outFile);
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', `${dir}/%05d.png`, '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', outFile]);
      rmSync(dir, { recursive: true, force: true });
      writeFileSync(`${OUT}/compare/${v.name}.credit.txt`, (CREDIT[v.name] ?? '') + '\n');
      console.log(`[compare] ${outFile}`);
    }
    if (argv.includes('--reel') && reel.length > 1) {
      // concatenate: the clips differ in size, so each is scaled and padded to the largest width and height
      const list = `${OUT}/compare/reel-list.txt`;
      const probe = (f: string) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f], { encoding: 'utf8' }).trim().split(',').map(Number);
      const [rw, rh] = reel.map(probe).reduce((a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
      const parts = reel.map((f, i) => {
        const o = `${OUT}/compare/reel-part${i}.mp4`;
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', f, '-vf', `scale=${rw}:${rh}:force_original_aspect_ratio=decrease,pad=${rw}:${rh}:(ow-iw)/2:(oh-ih)/2:color=0x1c2128,fps=25`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', o]);
        return o;
      });
      writeFileSync(list, parts.map((p) => `file '${p.split('/').pop()}'`).join('\n') + '\n');
      const reelOut = `${OUT}/compare/${suffix ? `${suffix.slice(1)}-reel` : 'reel'}.mp4`;
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', reelOut]);
      for (const p of [...parts, list]) rmSync(p, { force: true });
      console.log(`[compare] ${reelOut}`);
    }
  } finally {
    await cap.close();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
