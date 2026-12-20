// Stage 2 lifter, step 1: mocap -> our rig -> MediaPipe-33 landmark positions per frame (training targets and the
// source of the synthetic 2D inputs). docs/video-guided-results/lifter.md.
//
// Data (licence-clean for training): CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu; "The data used in
// this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.") and
// 100STYLE ("The 100STYLE Dataset - Ian Mason", CC BY 4.0; Mason, Starke, Komura 2022). Optional, separate experiment
// only: Bandai Namco Research Motiondataset (CC BY-NC 4.0) with --bandai. BVH files are parsed as text only.
//
// Split: every CMU take of the subjects used in the GT set (13, 113, 143; scripts/videoguide-gt.ts TAKES) is HELD OUT
// (whole subjects). Validation: CMU subjects VAL_SUBJECTS + 100STYLE styles VAL_STYLES. Everything else trains.
//
//   npx tsx scripts/lifter/make-data.ts [--out out/lifter/data] [--style-max 900] [--bandai]
// -> <out>/{train,val}.f32 (frames x 33 x 3, our world frame: metres, +Y up, root included) + <out>/{train,val}.json
//    (sequence index: name, source, frames, offset, fps). Nothing here is committed.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, openSync, writeSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { Vector3 } from 'three';
import { deadJoints, parseBvh } from '../../src/humanoid/mocap/bvh.js';
import { BANDAI_MAP, STYLE100_MAP, retargetBvh } from '../../src/humanoid/mocap/retarget.js';
import { rigMp33 } from '../../src/humanoid/videoguide/lifter.js';

const argv = process.argv.slice(2);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const OUT = val('--out', 'out/lifter/data')!;
const STYLE_MAX = Number(val('--style-max', '900')); // frames (30 fps) kept per 100STYLE take (they are 1-2 min of locomotion each)
const FPS = 30;
export const HELD_OUT_SUBJECTS = ['13', '113', '143'];
export const VAL_SUBJECTS = ['86', '141'];
export const VAL_STYLES = ['Zombie', 'Elated', 'Robot', 'Stiff', 'Swimming'];
mkdirSync(OUT, { recursive: true });

interface Item { name: string; source: 'cmu' | '100style' | 'bandai'; path: string; startS?: number; endS?: number; map?: typeof STYLE100_MAP; split: 'train' | 'val' }
const items: Item[] = [];
const seen = new Set<string>();
for (const d of ['cmu', 'cmu2', 'cmu3']) {
  const dir = `out/mocap-raw/${d}`;
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.bvh')).sort()) {
    if (seen.has(f)) continue;
    seen.add(f);
    const subj = f.split('_')[0].replace(/^0+/, '');
    if (HELD_OUT_SUBJECTS.includes(subj)) continue;
    items.push({ name: `cmu_${f.replace('.bvh', '')}`, source: 'cmu', path: join(dir, f), split: VAL_SUBJECTS.includes(subj) ? 'val' : 'train' });
  }
}
const SR = 'out/mocap-raw/100style/100STYLE';
if (existsSync(SR)) {
  const cutsTxt = readFileSync(join(SR, 'Frame_Cuts.csv'), 'utf8').trim().split(/\r?\n/);
  const head = cutsTxt[0].split(',').map((h) => h.trim());
  for (const l of cutsTxt.slice(1)) {
    const v = l.split(',').map((x) => x.trim());
    const style = v[0];
    for (const kind of ['BR', 'BW', 'FR', 'FW', 'ID', 'SR', 'SW', 'TR1', 'TR2', 'TR3']) {
      const p = join(SR, style, `${style}_${kind}.bvh`);
      if (!existsSync(p)) continue;
      const a = Number(v[head.indexOf(`${kind}_START`)]), b = Number(v[head.indexOf(`${kind}_STOP`)]);
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      // 100STYLE is 60 fps; keep a centred span of at most STYLE_MAX output frames
      const mid = (a + b) / 2 / 60, half = Math.min((b - a) / 2 / 60, STYLE_MAX / FPS / 2);
      items.push({ name: `style_${style}_${kind}`, source: '100style', path: p, startS: mid - half, endS: mid + half, map: STYLE100_MAP, split: VAL_STYLES.includes(style) ? 'val' : 'train' });
    }
  }
}
if (argv.includes('--bandai')) {
  for (const d of ['bandai', 'bandai2']) {
    const dir = `out/mocap-raw/${d}`;
    if (!existsSync(dir)) continue;
    const walk = (p: string): string[] => readdirSync(p, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(p, e.name)) : e.name.endsWith('.bvh') ? [join(p, e.name)] : []));
    for (const p of walk(dir).sort()) items.push({ name: `bandai_${p.split('/').pop()!.replace('.bvh', '')}`, source: 'bandai', path: p, map: BANDAI_MAP, split: 'train' });
  }
}

const fds = { train: openSync(`${OUT}/train.f32`, 'w'), val: openSync(`${OUT}/val.f32`, 'w') };
const index: Record<'train' | 'val', Array<{ name: string; source: string; offset: number; frames: number; fps: number }>> = { train: [], val: [] };
const offs = { train: 0, val: 0 };
const log: string[] = [];
const t0 = Date.now();
for (const [n, it] of items.entries()) {
  try {
    const bvh = parseBvh(readFileSync(it.path, 'utf8'), { maxFrames: 400_000 });
    const dead = deadJoints(bvh);
    if (dead.length) { log.push(`${it.name}: dead channels ${dead.join(',')}, skipped`); continue; }
    const { clip } = retargetBvh(bvh, { ...(it.map ? { map: it.map } : {}), fps: FPS, ...(it.startS !== undefined ? { startS: it.startS, endS: it.endS } : {}) });
    const buf = new Float32Array(clip.keys.length * 33 * 3);
    clip.keys.forEach((k, i) => {
      const P: Vector3[] = rigMp33(k.joints, k.root);
      P.forEach((p, j) => { buf.set([p.x, p.y, p.z], (i * 33 + j) * 3); });
    });
    writeSync(fds[it.split], Buffer.from(buf.buffer));
    index[it.split].push({ name: it.name, source: it.source, offset: offs[it.split], frames: clip.keys.length, fps: FPS });
    offs[it.split] += clip.keys.length;
  } catch (e) {
    log.push(`${it.name}: ${(e as Error).message}`);
  }
  if (n % 25 === 0) console.log(`[make-data] ${n + 1}/${items.length} ${it.name} train ${offs.train} val ${offs.val} frames, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
closeSync(fds.train); closeSync(fds.val);
for (const s of ['train', 'val'] as const) writeFileSync(`${OUT}/${s}.json`, JSON.stringify({ sequences: index[s], heldOutSubjects: HELD_OUT_SUBJECTS, valSubjects: VAL_SUBJECTS, valStyles: VAL_STYLES }, null, 1));
writeFileSync(`${OUT}/make-data.log`, log.join('\n') + '\n');
const bySrc = (s: 'train' | 'val') => Object.entries(index[s].reduce((a, x) => ((a[x.source] = (a[x.source] ?? 0) + x.frames), a), {} as Record<string, number>)).map(([k, v]) => `${k} ${v}`).join(', ');
console.log(`[make-data] done in ${((Date.now() - t0) / 1000).toFixed(0)} s: train ${index.train.length} seqs (${bySrc('train')}), val ${index.val.length} seqs (${bySrc('val')}); ${log.length} skipped (see make-data.log)`);
