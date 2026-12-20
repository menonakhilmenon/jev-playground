// Stage 2 lifter evaluation helpers (docs/video-guided-results/lifter.md).
//
//   npx tsx scripts/lifter/eval.ts infer --onnx out/lifter/runs/e1/lifter.onnx --model lifter-e1
//       MediaPipe detections of every bake-off sequence (GT renders + Commons clips) -> lifter world landmarks
//       -> out/bakeoff/dets/<model>/<seq>.json (FrameDet[]); then score with
//   npx tsx scripts/videoguide-bakeoff.ts gt --models vision3d,lifter-e1 --res out/lifter/eval/e1   (and reproj, report)
//   npx tsx scripts/lifter/eval.ts fuse --a lifter-e1 --b mediapipe --model fuse-e1    # lifter depth + MediaPipe x/y
//   npx tsx scripts/lifter/eval.ts latency --onnx data/lifter/rig-lifter.onnx           # Node ORT ms per frame / clip
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { allSeqs, inputFor, BO } from '../videoguide-bakeoff.js';
import { liftDetections, runLifter } from '../../src/server/lifter-runtime.js';
import { lifterInput } from '../../src/humanoid/videoguide/lifter.js';
import type { FrameDet } from '../../src/humanoid/videoguide/track.js';

const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const progress = (s: string) => { const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${s}`; writeFileSync('out/lifter/PROGRESS.txt', line + '\n', { flag: 'a' }); console.log(line); };

async function infer() {
  const onnx = val('--onnx')!, model = val('--model')!;
  mkdirSync(`${BO}/dets/${model}`, { recursive: true });
  let frames = 0, ms = 0;
  for (const s of await allSeqs()) {
    const v = (await inputFor('mediapipe', s))!;
    const t0 = performance.now();
    const dets = await liftDetections(v.dets, v.aspect, onnx);
    ms += performance.now() - t0; frames += dets.length;
    writeFileSync(`${BO}/dets/${model}/${s.name}.json`, JSON.stringify(dets));
  }
  progress(`infer ${model} (${onnx}): ${frames} frames, ${(ms / frames).toFixed(2)} ms/frame incl. first load`);
}

/** Lifter depth (z) on MediaPipe's own x/y world landmarks, rescaled to the lifter's size (cheap fusion). */
async function fuse() {
  const a = val('--a')!, b = val('--b', 'mediapipe')!, model = val('--model')!;
  mkdirSync(`${BO}/dets/${model}`, { recursive: true });
  for (const s of await allSeqs()) {
    const A = (await inputFor(a, s))!.dets, B = (await inputFor(b, s))!.dets;
    const out: FrameDet[] = A.map((d, i) => {
      const m = B[i];
      if (!d.world || !m.world) return d;
      // scale MediaPipe's x/y to the lifter's (rig) size by the ratio of the 2D spreads
      const spread = (w: typeof d.world) => Math.sqrt(w!.reduce((acc, l) => acc + l.x * l.x + l.y * l.y, 0) / w!.length);
      const k = spread(d.world) / Math.max(1e-6, spread(m.world));
      return { ...d, world: d.world.map((l, j) => ({ ...l, x: m.world![j].x * k, y: m.world![j].y * k })) };
    });
    writeFileSync(`${BO}/dets/${model}/${s.name}.json`, JSON.stringify(out));
  }
  progress(`fuse ${model}: z from ${a}, x/y from ${b}`);
}

async function latency() {
  const onnx = val('--onnx')!;
  const seqs = await allSeqs();
  const s = seqs.find((x) => x.name === 'jjburpee') ?? seqs[0];
  const v = (await inputFor('mediapipe', s))!;
  const { data, frames } = lifterInput(v.dets, v.aspect);
  const t0 = performance.now();
  await runLifter(data, frames, onnx);
  const first = performance.now() - t0;
  const runs: number[] = [];
  for (let i = 0; i < 10; i++) { const t = performance.now(); await runLifter(data, frames, onnx); runs.push(performance.now() - t); }
  runs.sort((x, y) => x - y);
  const med = runs[5];
  const mb = statSync(onnx).size / 1e6;
  progress(`latency ${onnx} (${mb.toFixed(1)} MB): ${s.name} ${frames} frames, first call ${first.toFixed(0)} ms (load + run), then median ${med.toFixed(1)} ms per clip = ${(med / frames).toFixed(3)} ms/frame`);
}

const main = { infer, fuse, latency }[cmd as 'infer'];
if (!main) { console.log('usage: infer | fuse | latency'); process.exit(1); }
main().catch((e) => { console.error(e); process.exit(1); });
