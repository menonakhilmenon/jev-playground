// Video-guided motion on GROUND TRUTH (docs/video-guided.md). Public videos have no 3D truth, so CMU mocap takes of
// similar moves (free for all uses; mocap.cs.cmu.edu, NSF EIA-0196217) are rendered with our renderer (front and
// three-quarter views) and every variant is run on the renders as if they were videos.
//
//   npx tsx scripts/videoguide-gt.ts render              # frames -> out/video-guided/gt/<take>__<view>/
//   npx tsx scripts/videoguide-gt.ts detect              # MediaPipe VIDEO mode -> dets.json
//   npx tsx scripts/videoguide-gt.ts run [--yes] [--reps 1,2,3]   # variants; paid decision-model parts need --yes (cached)
//   npx tsx scripts/videoguide-gt.ts report              # -> out/video-guided/gt/report.md + report.json
//   npx tsx scripts/videoguide-gt.ts sheet --only <seq>  # side-by-side strip (render input | variants)
//
// Caveat: the input is our mannequin, not a human: MediaPipe sees a faceless figure (front/back confusion, no head
// orientation), so absolute errors are worse than on people and the decision model's head reading is favoured.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import type { HumanoidClip } from '../src/humanoid/types.js';
import { sampleClip } from '../src/humanoid/sample.js';
import { poseError, BONE_GROUPS } from '../src/humanoid/imagekeys/accuracy.js';
import { poseVector, speedCurve } from '../src/humanoid/videoguide/keys.js';
import type { FrameDet } from '../src/humanoid/videoguide/track.js';
import type { VideoInput } from '../src/humanoid/videoguide/pipeline.js';
import { OUT, bootCI, fmt, fmtCI, loadCache, mean, runSequence, type VariantSet } from './videoguide-lib.js';

const argv = process.argv.slice(2);
const cmd = argv[0];
const has = (f: string) => argv.includes(f);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
export const GT = `${OUT}/gt`;
mkdirSync(GT, { recursive: true });

export const TAKES: Array<{ id: string; move: string; maxMs?: number }> = [
  { id: 'cmu_13_29_jumping_jacks', move: 'Does jumping jacks' },
  { id: 'cmu_113_25_walk', move: 'Walks forward' },
  { id: 'cmu_143_25_waving', move: 'Waves hello' },
  { id: 'cmu_113_02_bow', move: 'Takes a deep bow' },
  { id: 'cmu_143_18_sit_getup', move: 'Sits down, then gets up' },
  { id: 'cmu_143_34_chicken_dance', move: 'Does the chicken dance' },
  { id: 'cmu_113_16_shrug', move: 'Shrugs' },
];
const VIEWS = ['front', 'front34'] as const;
const FPS = 24;
export const seqs = () => TAKES.flatMap((t) => VIEWS.map((v) => ({ take: t, view: v, seq: `${t.id}__${v}` }))).filter((s) => !val('--only') || val('--only')!.split(',').includes(s.seq) || val('--only')!.split(',').includes(s.take.id));

export const loadTake = (id: string): HumanoidClip => ({ ...(JSON.parse(readFileSync(`out/mocap/clips/${id}.json`, 'utf8')) as HumanoidClip), recorded: true });

async function render() {
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const cap = await createCapturer();
  try {
    for (const s of seqs()) {
      const dir = `${GT}/${s.seq}`;
      if (existsSync(`${dir}/times.json`) && !has('--fresh')) continue;
      mkdirSync(dir, { recursive: true });
      const clip = loadTake(s.take.id);
      const dur = Math.min(clip.durationMs, s.take.maxMs ?? 12_000);
      const times = Array.from({ length: Math.floor((dur * FPS) / 1000) + 1 }, (_, i) => Math.round((i * 1000) / FPS));
      const t0 = performance.now();
      for (let i = 0; i < times.length; i += 24) {
        const pngs = await cap.frames(clip, times.slice(i, i + 24), { view: s.view, width: 480, height: 640 });
        pngs.forEach((p, k) => writeFileSync(`${dir}/f${String(i + k).padStart(5, '0')}.png`, p));
      }
      writeFileSync(`${dir}/times.json`, JSON.stringify(times));
      console.log(`[render] ${s.seq}: ${times.length} frames in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    }
  } finally {
    await cap.close();
  }
}

async function detect() {
  const { createPoseLandmarker } = await import('../src/humanoid/imagekeys/mediapipe.js');
  const { detectFrames } = await import('../src/humanoid/videoguide/pipeline.js');
  const mp = await createPoseLandmarker({ mode: 'VIDEO' });
  try {
    for (const s of seqs()) {
      const dir = `${GT}/${s.seq}`;
      if (existsSync(`${dir}/dets.json`) && !has('--fresh')) continue;
      const times = JSON.parse(readFileSync(`${dir}/times.json`, 'utf8')) as number[];
      const files = times.map((_, i) => `${dir}/f${String(i).padStart(5, '0')}.png`);
      const t0 = performance.now();
      const dets = await detectFrames(mp, files, times);
      writeFileSync(`${dir}/dets.json`, JSON.stringify(dets));
      console.log(`[detect] ${s.seq}: ${dets.filter((d) => d.world).length}/${dets.length} frames with a pose, ${((performance.now() - t0) / dets.length).toFixed(0)} ms/frame`);
    }
  } finally {
    await mp.close();
  }
}

export function inputOf(s: ReturnType<typeof seqs>[number]): VideoInput {
  const dir = `${GT}/${s.seq}`;
  const dets = JSON.parse(readFileSync(`${dir}/dets.json`, 'utf8')) as FrameDet[];
  return { move: s.take.move, dets, files: dets.map((_, i) => `${dir}/f${String(i).padStart(5, '0')}.png`), aspect: 480 / 640, subject: 'mannequin', track: { facing: 'camera' } };
}

// ---------------- metrics ----------------
type Clipish = HumanoidClip;
interface SeqMetrics {
  perFrame: Record<string, number>; // group -> mean deg over frames (time-aligned)
  keyPose: Record<string, number>; // group -> mean deg at the variant's keys
  timing?: { recallMs: number; precisionMs: number; hit100: number; nKeys: number; nPeaks: number };
}

/** True peaks: local minima of the GT whole-body speed that are clear stops (speed < 40% of the surrounding max). */
export function truePeaks(gt: HumanoidClip, times: number[]): number[] {
  const vecs = times.map((t) => { const s = sampleClip(gt, t); return poseVector({ joints: s.joints, root: s.root }); });
  const sp = speedCurve(vecs, times);
  const out: number[] = [];
  const W = Math.round(FPS * 0.4);
  for (let i = 1; i < sp.length - 1; i++) {
    if (!(sp[i] <= sp[i - 1] && sp[i] < sp[i + 1])) continue;
    const lo = Math.max(0, i - W), hi = Math.min(sp.length - 1, i + W);
    const mx = Math.max(...sp.slice(lo, hi + 1));
    if (mx > 0.15 && sp[i] < 0.4 * mx) out.push(times[i]);
  }
  return out;
}

function timingErr(keyTimes: number[], peaks: number[]) {
  const near = (t: number, xs: number[]) => Math.min(...xs.map((x) => Math.abs(x - t)));
  const inner = keyTimes.slice(1, -1); // first / last keys are clip bounds, not choices
  const rec = peaks.map((p) => near(p, keyTimes));
  const prec = inner.map((k) => near(k, peaks));
  return { recallMs: mean(rec), precisionMs: mean(prec), hit100: peaks.length ? rec.filter((x) => x <= 100).length / peaks.length : NaN, nKeys: keyTimes.length, nPeaks: peaks.length };
}

export function metricsFor(gt: HumanoidClip, clip: Clipish, times: number[], keyTimes: number[] | undefined, keyFrameTimes: number[] | undefined, peaks: number[]): SeqMetrics {
  const acc: Record<string, number[]> = { mean: [], ...Object.fromEntries(BONE_GROUPS.map((g) => [g, []])) };
  for (const t of times) {
    const a = sampleClip(gt, t), b = sampleClip(clip, t);
    const e = poseError({ joints: a.joints, root: a.root }, { joints: b.joints, root: b.root });
    acc.mean.push(e.mean);
    for (const g of BONE_GROUPS) acc[g].push(e.perGroup[g]);
  }
  const kp: Record<string, number[]> = { mean: [], ...Object.fromEntries(BONE_GROUPS.map((g) => [g, []])) };
  if (keyTimes && keyFrameTimes) {
    keyTimes.forEach((kt, i) => {
      const a = sampleClip(gt, keyFrameTimes[i]), b = sampleClip(clip, kt);
      const e = poseError({ joints: a.joints, root: a.root }, { joints: b.joints, root: b.root });
      kp.mean.push(e.mean);
      for (const g of BONE_GROUPS) kp[g].push(e.perGroup[g]);
    });
  }
  const m = (r: Record<string, number[]>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, mean(v)]));
  return { perFrame: m(acc), keyPose: m(kp), ...(keyTimes ? { timing: timingErr(keyTimes, peaks) } : {}) };
}

const VARIANTS = ['D', 'A', 'B', 'Bh', 'Bv', 'Cs', 'C', 'B:head', 'B:trunk', 'B:knee', 'B:lowvis', 'B:head+trunk', 'B:head+trunk+knee'] as const;
type V = (typeof VARIANTS)[number];

async function run() {
  const reps = (val('--reps') ?? '1').split(',').map(Number);
  const paid = has('--yes');
  let cap: import('../src/humanoid/capture.js').Capturer | undefined;
  if (paid) cap = await (await import('../src/humanoid/capture.js')).createCapturer();
  const rows: Record<string, unknown>[] = [];
  try {
    for (const s of seqs()) {
      const gt = loadTake(s.take.id);
      const v = inputOf(s);
      const times = v.dets.map((d) => d.tMs);
      const peaks = truePeaks(gt, times);
      for (const rep of reps) {
        let vs: VariantSet;
        try {
          vs = await runSequence(`gt_${s.seq}`, v, { paid, rep, capturer: cap });
        } catch (e) {
          console.log(`  ${s.seq} rep ${rep}: ERROR ${(e as Error).message}`);
          continue;
        }
        const clips: Partial<Record<V, HumanoidClip>> = { D: vs.D, A: vs.A, B: vs.B, Bh: vs.Bh, Bv: vs.Bv, Cs: vs.Cs, C: vs.C, ...(vs.ablate ?? {}) };
        const keyInfo = (name: V): [number[], number[]] | [undefined, undefined] => {
          const c = clips[name];
          if (!c || name === 'D') return [undefined, undefined];
          // video frame of each clip key: A/B/Cs keys sit at video times; C keys at engine times (frame = chosen frame)
          if (name === 'C' && vs.choose) {
            const ks = (c.keys as Array<{ tMs: number; kind: string }>).filter((k) => k.kind !== 'hold').slice(0, vs.choose.keep.length);
            return [ks.map((k) => k.tMs), vs.choose.keep.map((i) => times[i])];
          }
          const idx = name === 'Cs' && vs.choose ? vs.choose.keep : vs.keysA.map((k) => k.index);
          return [idx.map((i) => times[i] - times[0]), idx.map((i) => times[i])];
        };
        for (const name of VARIANTS) {
          const c = clips[name];
          if (!c) continue;
          const [kt, kft] = keyInfo(name);
          const m = metricsFor(gt, c, times, kt, kft, peaks);
          rows.push({ seq: s.seq, take: s.take.id, view: s.view, rep, variant: name, durationMs: c.durationMs, gtMs: times[times.length - 1], ...m });
        }
        const c = loadCache(`gt_${s.seq}`);
        const rk = String(rep);
        const binCost = (idx: number[]) => [...new Set(idx)].reduce((a, i) => a + (c.bins[rk]?.[i]?.costUsd ?? 0), 0);
        rows.push({ seq: s.seq, rep, variant: '_cost', motionMs: vs.timing.motionMs, keysA: vs.keysA.length, keysC: vs.choose?.keep.length, costB: binCost(vs.keysA.map((k) => k.index)), costC: (vs.choose?.spend ?? []).reduce((a, x) => a + x.costUsd, 0) + binCost(vs.choose?.keep ?? []), costV: binCost(vs.keysA.map((k) => k.index)) + vs.keysA.reduce((a, k) => a + 0, 0) });
        const A = rows.find((r) => r.seq === s.seq && r.rep === rep && r.variant === 'A') as unknown as { perFrame: Record<string, number>; timing: { recallMs: number } };
        const B = rows.find((r) => r.seq === s.seq && r.rep === rep && r.variant === 'B') as unknown as { perFrame: Record<string, number> } | undefined;
        const D = rows.find((r) => r.seq === s.seq && r.rep === rep && r.variant === 'D') as unknown as { perFrame: Record<string, number> };
        console.log(`  ${s.seq.padEnd(40)} r${rep} keys ${vs.keysA.length}${vs.choose ? `/${vs.choose.keep.length}` : ''} peaks ${peaks.length} | D ${fmt(D.perFrame.mean)} A ${fmt(A.perFrame.mean)} (t ${fmt(A.timing.recallMs, 0)} ms)${B ? ` B ${fmt(B.perFrame.mean)}` : ''}`);
      }
    }
  } finally {
    await cap?.close();
  }
  writeFileSync(`${GT}/rows${paid ? '' : '-free'}.json`, JSON.stringify(rows, null, 1));
}

function report() {
  const file = existsSync(`${GT}/rows.json`) ? `${GT}/rows.json` : `${GT}/rows-free.json`;
  const rows = JSON.parse(readFileSync(file, 'utf8')) as Array<Record<string, any>>;
  const groups = ['mean', ...BONE_GROUPS];
  const vrows = rows.filter((r) => r.variant !== '_cost');
  const present = VARIANTS.filter((v) => vrows.some((r) => r.variant === v));
  const lines: string[] = ['# Video-guided motion on ground truth (CMU takes rendered as video)', '', `Rows: ${vrows.length} (sequences x reps x variants), file ${file}.`, ''];
  for (const what of ['perFrame', 'keyPose'] as const) {
    lines.push(`## ${what === 'perFrame' ? 'Per-frame pose error, time-aligned (deg)' : 'Key-pose error at each variant\'s keys (deg)'}`, '', `| variant | ${groups.join(' | ')} | 95% CI (mean) |`, `|---|${groups.map(() => '---').join('|')}|---|`);
    for (const v of present) {
      const rs = vrows.filter((r) => r.variant === v && Number.isFinite(r[what].mean));
      if (!rs.length) continue;
      lines.push(`| ${v} | ${groups.map((g) => fmt(mean(rs.map((r) => r[what][g])))).join(' | ')} | ${fmtCI(bootCI(rs.map((r) => r[what].mean)))} |`);
    }
    lines.push('');
  }
  // paired diffs vs A
  lines.push('## Paired differences vs A (per sequence x rep; negative = better than A)', '', `| variant | ${groups.join(' | ')} | CI (mean) |`, `|---|${groups.map(() => '---').join('|')}|---|`);
  for (const v of present.filter((x) => x !== 'A')) {
    const pairs = vrows.filter((r) => r.variant === v).map((r) => [r, vrows.find((a) => a.variant === 'A' && a.seq === r.seq && a.rep === r.rep)]).filter(([, a]) => a) as Array<[any, any]>;
    if (!pairs.length) continue;
    lines.push(`| ${v} − A | ${groups.map((g) => fmt(mean(pairs.map(([r, a]) => r.perFrame[g] - a.perFrame[g])))).join(' | ')} | ${fmtCI(bootCI(pairs.map(([r, a]) => r.perFrame.mean - a.perFrame.mean)))} |`);
  }
  lines.push('', '## Timing (key times vs true peaks of the GT motion)', '', '| variant | peak→nearest key, ms [CI] | key→nearest peak, ms | peaks hit within 100 ms | keys / clip | clip dur / GT dur |', '|---|---|---|---|---|---|');
  for (const v of present.filter((x) => x !== 'D')) {
    const rs = vrows.filter((r) => r.variant === v && r.timing);
    if (!rs.length) continue;
    lines.push(`| ${v} | ${fmt(mean(rs.map((r) => r.timing.recallMs)), 0)} ${fmtCI(bootCI(rs.map((r) => r.timing.recallMs)), 0)} | ${fmt(mean(rs.map((r) => r.timing.precisionMs)), 0)} | ${fmt(mean(rs.map((r) => r.timing.hit100)) * 100, 0)}% | ${fmt(mean(rs.map((r) => r.timing.nKeys)), 1)} | ${fmt(mean(rs.map((r) => r.durationMs / r.gtMs)), 2)} |`);
  }
  lines.push('', '## Per sequence (per-frame mean deg; reps averaged)', '', `| seq | ${present.join(' | ')} |`, `|---|${present.map(() => '---').join('|')}|`);
  for (const seq of [...new Set(vrows.map((r) => r.seq))]) lines.push(`| ${seq} | ${present.map((v) => fmt(mean(vrows.filter((r) => r.seq === seq && r.variant === v).map((r) => r.perFrame.mean)))).join(' | ')} |`);
  const costs = rows.filter((r) => r.variant === '_cost');
  lines.push('', `Cost per sequence (mean): B $${fmt(mean(costs.map((c) => c.costB)), 4)}, C $${fmt(mean(costs.map((c) => c.costC)), 4)}; keys A ${fmt(mean(costs.map((c) => c.keysA)), 1)}, keys C ${fmt(mean(costs.map((c) => c.keysC)), 1)}; motion (clean + retarget + keys) ${fmt(mean(costs.map((c) => c.motionMs)), 0)} ms.`);
  writeFileSync(`${GT}/report.md`, lines.join('\n') + '\n');
  writeFileSync(`${GT}/report.json`, JSON.stringify({ file, present }, null, 1));
  console.log(lines.join('\n'));
}

async function sheet() {
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const cap = await createCapturer();
  const rep = Number(val('--rep', '1'));
  try {
    for (const s of seqs()) {
      const v = inputOf(s);
      const vs = await runSequence(`gt_${s.seq}`, v, { paid: existsSync(`${OUT}/cache/gt_${s.seq}.json`) && has('--cached'), rep, capturer: cap, withChoose: has('--cached') });
      const gt = loadTake(s.take.id);
      const times = v.dets.map((d) => d.tMs);
      const N = 8;
      const ts = Array.from({ length: N }, (_, i) => times[Math.round((i * (times.length - 1)) / (N - 1))]);
      const W = 160, H = 213;
      const rowsImg: Array<[string, Buffer[]]> = [['input render', ts.map((t) => readFileSync(v.files[times.indexOf(t)]))], ['truth (side)', await cap.frames(gt, ts, { view: 'side', width: W, height: H })]];
      for (const [name, c] of [['D direct', vs.D], ['A code', vs.A], ['B fill', vs.B], ['C DM keys', vs.C]] as const) if (c) rowsImg.push([name, await cap.frames(c, ts, { view: s.view, width: W, height: H })], [`${name} (side)`, await cap.frames(c, ts, { view: 'side', width: W, height: H })]);
      const comps: { input: Buffer; left: number; top: number }[] = [];
      let top = 0;
      for (const [label, pngs] of rowsImg) {
        comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="${H}"><text x="6" y="${H / 2}" font-family="Helvetica" font-size="13" font-weight="600">${label}</text></svg>`), left: 0, top });
        for (let i = 0; i < pngs.length; i++) comps.push({ input: await sharp(pngs[i]).resize(W, H, { fit: 'contain', background: '#f4f1ec' }).png().toBuffer(), left: 120 + i * W, top });
        top += H + 4;
      }
      const out = await sharp({ create: { width: 120 + N * W, height: top, channels: 3, background: '#ffffff' } }).composite(comps).png().toBuffer();
      mkdirSync(`${GT}/sheets`, { recursive: true });
      writeFileSync(`${GT}/sheets/${s.seq}.png`, out);
      console.log(`[sheet] ${GT}/sheets/${s.seq}.png`);
    }
  } finally {
    await cap.close();
  }
}

// run only as a script (scripts/videoguide-layers.ts imports the helpers above)
const main = { render, detect, run, report, sheet }[cmd as 'render'];
if (/videoguide-gt\.ts$/.test(process.argv[1] ?? '')) {
  if (!main) { console.log('usage: render | detect | run [--yes] [--reps 1,2,3] | report | sheet --only <seq>'); process.exit(1); }
  Promise.resolve().then(main).catch((e) => { console.error(e); process.exit(1); });
}
void readdirSync;
