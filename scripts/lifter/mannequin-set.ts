// Stage 2 lifter: real MediaPipe detections on our mannequin for TRAINING-split CMU takes (never the GT subjects 13, 113,
// 143), to calibrate the synthetic 2D noise model (landmark offsets, jitter, visibility, label swaps) and for an optional
// fine-tuning experiment. docs/video-guided-results/lifter.md.
//
//   npx tsx scripts/lifter/mannequin-set.ts render [--n 16] [--yaws 2] [--sec 8]   # frames + MediaPipe dets + truth
//   npx tsx scripts/lifter/mannequin-set.ts calib                                   # -> out/lifter/mannequin/calib.json
// Truth per frame: rigMp33 in the render camera's frame (camBasis 'front' with the clip turned by `yaw`), MediaPipe world
// convention, root-relative. Nothing here is committed (frames, dets, truth stay in out/lifter/mannequin/).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { Vector3 } from 'three';
import { parseBvh, deadJoints } from '../../src/humanoid/mocap/bvh.js';
import { retargetBvh } from '../../src/humanoid/mocap/retarget.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import type { HumanoidClip } from '../../src/humanoid/types.js';
import { rigMp33 } from '../../src/humanoid/videoguide/lifter.js';
import type { FrameDet } from '../../src/humanoid/videoguide/track.js';

const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const OUTD = 'out/lifter/mannequin';
const HELD_OUT = ['13', '113', '143'];
const FPS = 24;
const progress = (s: string) => { const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${s}`; writeFileSync('out/lifter/PROGRESS.txt', line + '\n', { flag: 'a' }); console.log(line); };

/** Camera basis of the 'front' render view (scripts/videoguide-bakeoff.ts camBasis): rows x right, y up, z toward camera. */
function camFront() {
  const z = new Vector3(0, 0.12, 1).normalize();
  const x = new Vector3(0, 1, 0).cross(z).normalize();
  const y = new Vector3().crossVectors(z, x);
  return (v: Vector3) => new Vector3(v.dot(x), v.dot(y), v.dot(z));
}

let seed = 7;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

async function render() {
  const n = Number(val('--n', '16')), yaws = Number(val('--yaws', '2')), sec = Number(val('--sec', '8'));
  const files: string[] = [];
  for (const d of ['cmu', 'cmu2', 'cmu3']) if (existsSync(`out/mocap-raw/${d}`)) for (const f of readdirSync(`out/mocap-raw/${d}`).filter((x) => x.endsWith('.bvh'))) if (!HELD_OUT.includes(f.split('_')[0].replace(/^0+/, '')) && !['86', '141'].includes(f.split('_')[0])) files.push(`out/mocap-raw/${d}/${f}`);
  files.sort();
  const picks: string[] = [];
  while (picks.length < n) { const f = files[Math.floor(rand() * files.length)]; if (!picks.includes(f)) picks.push(f); }
  const { createCapturer } = await import('../../src/humanoid/capture.js');
  const { createPoseLandmarker } = await import('../../src/humanoid/imagekeys/mediapipe.js');
  const { detectFrames } = await import('../../src/humanoid/videoguide/pipeline.js');
  const cap = await createCapturer();
  const mp = await createPoseLandmarker({ mode: 'VIDEO' });
  const cam = camFront();
  try {
    for (const f of picks) {
      const bvh = parseBvh(readFileSync(f, 'utf8'));
      if (deadJoints(bvh).length) continue;
      const full = retargetBvh(bvh, { fps: 30 }).clip;
      const startMs = Math.max(0, (full.durationMs - sec * 1000) * rand());
      for (let y = 0; y < yaws; y++) {
        const yaw = Math.round(rand() * 360);
        const name = `${f.split('/').pop()!.replace('.bvh', '')}_y${yaw}`;
        const dir = `${OUTD}/${name}`;
        if (existsSync(`${dir}/truth.json`)) continue;
        mkdirSync(dir, { recursive: true });
        // turn the whole clip about the origin by yaw (root position and heading)
        const c = (yaw * Math.PI) / 180;
        const clip: HumanoidClip = { ...full, recorded: true, keys: full.keys.map((k) => ({ ...k, root: { ...k.root, x: k.root.x * Math.cos(c) + k.root.z * Math.sin(c), z: -k.root.x * Math.sin(c) + k.root.z * Math.cos(c), yaw: k.root.yaw + yaw } })) };
        const dur = Math.min(sec * 1000, full.durationMs - startMs);
        const times = Array.from({ length: Math.floor((dur * FPS) / 1000) + 1 }, (_, i) => Math.round(startMs + (i * 1000) / FPS));
        const pngs: Buffer[] = [];
        for (let i = 0; i < times.length; i += 24) pngs.push(...(await cap.frames(clip, times.slice(i, i + 24), { view: 'front', width: 480, height: 640 })));
        const paths = pngs.map((p, i) => { const q = `${dir}/f${String(i).padStart(5, '0')}.png`; writeFileSync(q, p); return q; });
        const dets: FrameDet[] = await detectFrames(mp, paths, times.map((t) => t - times[0]));
        const truth = times.map((t) => {
          const s = sampleClip(clip, t);
          const P = rigMp33(s.joints, s.root).map(cam);
          const hip = P[23].clone().add(P[24]).multiplyScalar(0.5);
          return P.map((p) => [p.x - hip.x, -(p.y - hip.y), -(p.z - hip.z)]); // MediaPipe world convention
        });
        writeFileSync(`${dir}/dets.json`, JSON.stringify(dets));
        writeFileSync(`${dir}/truth.json`, JSON.stringify(truth));
        for (const p of paths) rmSync(p); // frames are not needed after detection
        progress(`mannequin-set: ${name}: ${dets.filter((d) => d.world).length}/${dets.length} frames with a pose`);
      }
    }
  } finally {
    await cap.close();
    await mp.close();
  }
}

/**
 * Noise-model calibration: per frame, fit scale + translation of the truth's image-plane (x, y) to MediaPipe's 2D
 * (aspect-corrected), then per landmark: mean residual in the body-size unit used by the lifter input (bias, in the
 * image frame), residual sd (jitter), label-swap rate (the swapped labelling fits better), visibility percentiles.
 */
function calib() {
  const dirs = readdirSync(OUTD).filter((d) => existsSync(`${OUTD}/${d}/truth.json`));
  const res: number[][][] = Array.from({ length: 33 }, () => []);
  let frames = 0, swapped = 0, legSwapped = 0, missing = 0;
  const vis: number[] = [];
  const SW = [0, 4, 5, 6, 1, 2, 3, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17, 20, 19, 22, 21, 24, 23, 26, 25, 28, 27, 30, 29, 32, 31];
  const LEG = new Set([23, 24, 25, 26, 27, 28, 29, 30, 31, 32]);
  for (const d of dirs) {
    const dets = JSON.parse(readFileSync(`${OUTD}/${d}/dets.json`, 'utf8')) as FrameDet[];
    const truth = JSON.parse(readFileSync(`${OUTD}/${d}/truth.json`, 'utf8')) as number[][][];
    dets.forEach((det, i) => {
      frames++;
      if (!det.image) { missing++; return; }
      const im = det.image.map((l) => [l.x * 0.75, l.y]);
      for (const l of det.image) vis.push(l.visibility ?? 1);
      const T = truth[i].map((p) => [p[0], p[1]]);
      const fit = (perm: number[]) => {
        // least squares s, tx, ty: im[k] ~ s * T[perm[k]] + t
        let mx = 0, my = 0, ux = 0, uy = 0;
        const ks = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
        for (const k of ks) { mx += T[perm[k]][0]; my += T[perm[k]][1]; ux += im[k][0]; uy += im[k][1]; }
        mx /= ks.length; my /= ks.length; ux /= ks.length; uy /= ks.length;
        let num = 0, den = 0;
        for (const k of ks) { const ax = T[perm[k]][0] - mx, ay = T[perm[k]][1] - my; num += ax * (im[k][0] - ux) + ay * (im[k][1] - uy); den += ax * ax + ay * ay; }
        const s = num / den;
        let err = 0;
        for (const k of ks) err += Math.hypot(s * (T[perm[k]][0] - mx) + ux - im[k][0], s * (T[perm[k]][1] - my) + uy - im[k][1]);
        return { s, mx, my, ux, uy, err };
      };
      const id = Array.from({ length: 33 }, (_, k) => k);
      const a = fit(id), b = fit(SW), c = fit(id.map((k) => (LEG.has(k) ? SW[k] : k)));
      const best = [a, b, c].reduce((x, y) => (y.err < x.err * 0.8 ? y : x));
      if (best === b) swapped++;
      else if (best === c) legSwapped++;
      if (best !== a) return;
      // body size in image units of the truth: torso + legs (lifter.ts bodySize2d) * s
      const P2 = T.map((p) => [p[0] * a.s, p[1] * a.s] as [number, number]);
      const dd = (u: number, v: number) => Math.hypot(P2[u][0] - P2[v][0], P2[u][1] - P2[v][1]);
      const sm = [(P2[11][0] + P2[12][0]) / 2, (P2[11][1] + P2[12][1]) / 2], hm = [(P2[23][0] + P2[24][0]) / 2, (P2[23][1] + P2[24][1]) / 2];
      const size = Math.hypot(sm[0] - hm[0], sm[1] - hm[1]) + (dd(23, 25) + dd(25, 27) + dd(24, 26) + dd(26, 28)) / 2;
      for (let k = 0; k < 33; k++) res[k].push([(im[k][0] - (a.s * (T[k][0] - a.mx) + a.ux)) / size, (im[k][1] - (a.s * (T[k][1] - a.my) + a.uy)) / size]);
    });
  }
  const m = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
  const sd = (xs: number[]) => { const mu = m(xs); return Math.sqrt(m(xs.map((x) => (x - mu) ** 2))); };
  vis.sort((x, y) => x - y);
  const out = {
    sequences: dirs.length, frames, missingRate: missing / frames, swapRate: swapped / frames, legSwapRate: legSwapped / frames,
    visPct: [0.05, 0.1, 0.25, 0.5].map((q) => vis[Math.floor(q * vis.length)]),
    bias: res.map((r) => [m(r.map((x) => x[0])), m(r.map((x) => x[1]))]),
    sd: res.map((r) => [sd(r.map((x) => x[0])), sd(r.map((x) => x[1]))]),
  };
  writeFileSync(`${OUTD}/calib.json`, JSON.stringify(out, null, 1));
  const r3 = (x: number) => x.toFixed(3);
  progress(`calib: ${dirs.length} seqs ${frames} frames; missing ${(out.missingRate * 100).toFixed(1)}%, whole-body swap ${(out.swapRate * 100).toFixed(1)}%, leg swap ${(out.legSwapRate * 100).toFixed(1)}%; vis p5/p10/p25/p50 ${out.visPct.map(r3).join('/')}; bias |mean| ${r3(m(out.bias.map((b) => Math.hypot(b[0], b[1]))))}, sd mean ${r3(m(out.sd.map((s) => (s[0] + s[1]) / 2)))} (body-size units)`);
}

const main = { render, calib }[cmd as 'render'];
if (!main) { console.log('usage: render | calib'); process.exit(1); }
Promise.resolve().then(main).catch((e) => { console.error(e); process.exit(1); });
