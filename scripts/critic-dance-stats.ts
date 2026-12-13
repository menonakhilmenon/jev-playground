// Reference dance statistics for the motion critic (docs/critic.md): AIST++ 3D keypoints (CC BY 4.0, downloaded into
// out/mocap-raw/aistpp/, read with a non-executing pickle walker) and our own dance mocap takes (data/motionlib).
// Only aggregate feature statistics are written (data/critic/dance-stats.json); no raw AIST++ data enters the repo.
//
//   curl -L -o out/mocap-raw/aistpp/keypoints3d.zip https://github.com/google/aistplusplus_dataset/releases/download/v1.0/keypoints3d.zip
//   unzip -q out/mocap-raw/aistpp/keypoints3d.zip 'keypoints3d/*.pkl' -d out/mocap-raw/aistpp/x
//   npx tsx scripts/critic-dance-stats.ts [--aist out/mocap-raw/aistpp/x/keypoints3d] [--max 600]
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPickleArrays } from '../src/humanoid/critic/pklarrays.js';
import { clipSkel, cocoSkel, danceFeatures, DANCE_FEATURES, featureStats, type DanceFeatures, type DanceStats } from '../src/humanoid/critic/dancefeat.js';
import { loadMotionLibrary } from '../src/humanoid/motionlib/library.js';
import { decodeFrame } from '../src/humanoid/motionlib/track.js';
import type { HumanoidClip, PoseKey } from '../src/humanoid/types.js';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const dir = opt('--aist') ?? 'out/mocap-raw/aistpp/x/keypoints3d';
const max = Number(opt('--max') ?? 100000);

const rows: Record<string, DanceFeatures[]> = { aist_basic: [], aist_advanced: [], aist_all: [], takes: [] };
const byGenre: Record<string, DanceFeatures[]> = {};
let aistN = 0, skipped = 0;
if (existsSync(dir)) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.pkl')).sort().slice(0, max);
  for (const f of files) {
    try {
      const arrs = readPickleArrays(readFileSync(join(dir, f)));
      const a = arrs.find((x) => x.key === 'keypoints3d_optim') ?? arrs.find((x) => x.key === 'keypoints3d');
      if (!a || a.shape[1] !== 17 || a.shape[0] < 240) { skipped++; continue; }
      // 60 fps -> 30 fps; drop the first and last second (entering / leaving)
      const n = a.shape[0];
      const tr = cocoSkel(a.data.subarray(60 * 51, (n - 60) * 51), n - 120, 60, 2);
      if (tr.frames.some((fr) => Object.values(fr).some((p) => !p.every(Number.isFinite)))) { skipped++; continue; }
      const feat = danceFeatures(tr);
      if (!DANCE_FEATURES.every((k) => Number.isFinite(feat[k]))) { skipped++; continue; }
      const genre = f.slice(1, 3), sit = f.split('_')[1];
      rows.aist_all.push(feat);
      (sit === 'sBM' ? rows.aist_basic : rows.aist_advanced).push(feat);
      (byGenre[`aist_${genre}`] ??= []).push(feat);
      aistN++;
    } catch (e) {
      skipped++;
      if (skipped < 5) console.log(`skip ${f}: ${(e as Error).message}`);
    }
  }
}
console.log(`AIST++: ${aistN} sequences (${skipped} skipped)`);

// our dance takes: every clip with a dance segment, its whole track
const lib = loadMotionLibrary();
let takesN = 0;
if (lib) {
  const clips = [...new Set(lib.segments.filter((s) => /dance/.test(s.label)).map((s) => s.clip))];
  for (const id of clips) {
    const segs = lib.segments.filter((s) => s.clip === id);
    const a = Math.min(...segs.map((s) => s.startFrame)), b = Math.max(...segs.map((s) => s.endFrame));
    const frames = lib.frames({ ...segs[0], startFrame: a, endFrame: b }).map(decodeFrame);
    if (frames.length < 60) continue;
    const keys: PoseKey[] = frames.map((fr, k) => ({ tMs: (k * 1000) / lib.fps, beatIndex: 0, joints: fr.joints, root: fr.root, easing: 'linear', kind: 'pose' }));
    const clip: HumanoidClip = { id, prompt: id, durationMs: keys[keys.length - 1].tMs, keys, recorded: true };
    rows.takes.push(danceFeatures(clipSkel(clip, 30)));
    takesN++;
  }
}
console.log(`dance takes: ${takesN}`);

const out: DanceStats = {
  version: 1,
  builtAt: new Date().toISOString(),
  sources: [
    { id: 'aistpp', name: 'AIST++ 3D keypoints (keypoints3d_optim, 60 fps -> 30 fps)', licence: 'CC BY 4.0 (annotations, Google LLC); AIST Dance Video Database videos are under their own terms of use and were not downloaded', attribution: 'Li, Yang, Ross, Kanazawa. AI Choreographer: Music Conditioned 3D Dance Generation with AIST++. ICCV 2021. Tsuchida, Fukayama, Hamasaki, Goto. AIST Dance Video Database. ISMIR 2019.', sequences: aistN },
    { id: 'takes', name: 'dance takes of the motion library (data/motionlib, Bandai Namco / CMU)', licence: 'per take (data/motionlib/index.json)', attribution: 'Bandai Namco Research Motion Dataset; CMU Graphics Lab Motion Capture Database', sequences: takesN },
  ],
  sets: Object.fromEntries([...Object.entries(rows), ...Object.entries(byGenre)].filter(([, r]) => r.length).map(([k, r]) => [k, featureStats(r)])),
};
mkdirSync('data/critic', { recursive: true });
writeFileSync('data/critic/dance-stats.json', JSON.stringify(out, null, 1) + '\n');
const show = (k: string) => out.sets[k] ? DANCE_FEATURES.map((f) => `${f}=${out.sets[k][f].median.toFixed(3)}`).join(' ') : '-';
for (const k of ['aist_basic', 'aist_all', 'takes']) console.log(`${k}: ${show(k)}`);
