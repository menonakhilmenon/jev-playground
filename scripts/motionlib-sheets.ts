// Side-by-side sheets for the real-motion pass: REAL reference mocap (top), the pose path (middle, segments stripped) and
// the real-motion path (bottom), same normalised times, same renderer (capturer: Playwright channel 'chrome').
//
//   npx tsx scripts/motionlib-sheets.ts <decisions.json> [id ...] [--out out/motionlib/sheets]
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { compileClipDetailed } from '../src/humanoid/compile.js';
import { createCapturer } from '../src/humanoid/capture.js';
import { inPlace, rootSpread } from '../src/humanoid/quality/series.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const argv = process.argv.slice(2);
const oi = argv.indexOf('--out');
const OUT = oi >= 0 ? argv[oi + 1] : 'out/motionlib/sheets';
const rest = argv.filter((_, i) => i !== oi && i !== oi + 1 || oi < 0);
const file = rest[0];
const entries = JSON.parse(readFileSync(file, 'utf8')).entries as Record<string, { prompt: string; decision: SequenceDecision }>;
const ids = rest.length > 1 ? rest.slice(1).flatMap((s) => s.split(',')) : Object.keys(entries);
mkdirSync(OUT, { recursive: true });
const refOf = (id: string) => (id.startsWith('rep_wave') ? 'cmu_143_25_waving' : id.startsWith('rep_bye') ? 'bandai_bye_normal' : id);

const N = 7, TW = 200, TH = 250, GAP = 4, LEFT = 130, HEAD = 46;
const sharp = (await import('sharp')).default;
const cap = await createCapturer();
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const txt = (s: string, w: number, h: number, size = 14, weight = 600, color = '#2b241e') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><text x="6" y="${h / 2 + 5}" font-family="Helvetica, Arial" font-size="${size}" font-weight="${weight}" fill="${color}">${esc(s)}</text></svg>`);
const show = (c: HumanoidClip) => (rootSpread(c) > 1.2 ? inPlace(c) : c);
try {
  for (const id of ids) {
    const e = entries[id];
    if (!e) continue;
    const refPath = `out/mocap/clips/${refOf(id)}.json`;
    const real = existsSync(refPath) ? (JSON.parse(readFileSync(refPath, 'utf8')) as HumanoidClip) : undefined;
    const poses = compileClipDetailed(e.decision, { noSegments: true }).clip;
    const seg = compileClipDetailed(e.decision).clip;
    poses.id = `${id}-poses`; seg.id = `${id}-real`;
    const segs = e.decision.beats.map((b) => (b.segment ? `b${b.beatIndex + 1}: ${b.segment.clip} [${b.segment.label}] ${b.segment.parts}${b.segment.mirror ? ' mirror' : ''} x${b.segment.speed} amp ${b.segment.amplitude} p=${b.segment.p}` : `b${b.beatIndex + 1}: poses`)).join('  |  ');
    const rows: Array<[HumanoidClip, string, string]> = [...(real ? [[real, 'REAL (reference)', '#1d4f7a'] as [HumanoidClip, string, string]] : []), [poses, 'POSES (today)', '#6b6b6b'], [seg, 'REAL MOTION', '#8a3b12']];
    const W = LEFT + N * (TW + GAP), H = HEAD + rows.length * (TH + GAP + 18);
    const comps: { input: Buffer; left: number; top: number }[] = [];
    comps.push({ input: txt(`"${e.prompt}" (${id})`, W, 22, 15), left: 0, top: 0 });
    comps.push({ input: txt(segs.slice(0, 190), W, 20, 11, 400), left: 0, top: 22 });
    for (let r = 0; r < rows.length; r++) {
      const [clip, label, color] = rows[r];
      const c = show(clip);
      const times = Array.from({ length: N }, (_, i) => Math.round((c.durationMs * (i + 0.5)) / N));
      const tiles = await cap.frames(c, times, { view: 'front34', width: TW, height: TH });
      const top = HEAD + r * (TH + GAP + 18);
      comps.push({ input: txt(label, LEFT, 30, 13, 700, color), left: 0, top: top + TH / 2 - 15 });
      comps.push({ input: txt(`${(clip.durationMs / 1000).toFixed(1)} s`, LEFT, 24, 12, 400), left: 0, top: top + TH / 2 + 12 });
      tiles.forEach((b, i) => {
        comps.push({ input: b, left: LEFT + i * (TW + GAP), top });
        comps.push({ input: txt(`${(times[i] / 1000).toFixed(1)} s`, TW, 18, 11, 400), left: LEFT + i * (TW + GAP), top: top + TH });
      });
    }
    await sharp({ create: { width: W, height: H, channels: 3, background: '#f4f1ec' } }).composite(comps).png().toFile(`${OUT}/${id}.png`);
    console.log(`${OUT}/${id}.png`);
  }
} finally {
  await cap.close();
}
