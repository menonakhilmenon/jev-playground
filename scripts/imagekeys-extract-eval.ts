// Step 2 of the image-keys probe: pose-extraction accuracy on GROUND TRUTH. Renders our mannequin in ~30 known poses
// (random pose-library combos + real mocap frames), extracts the pose from each render with every method, and
// measures per-bone direction angle error vs the known pose (src/humanoid/imagekeys/accuracy.ts).
//
//   npx tsx scripts/imagekeys-extract-eval.ts [--methods mediapipe,bins,library,vlm] [--n 30] [--yes]
//
// Paid methods print an estimate and are skipped without --yes. Results are cached per (pose, method) in
// out/imagekeys/extract/cache.json; report -> out/imagekeys/extract/report.md + report.json; renders -> out/imagekeys/gt/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { createCapturer } from '../src/humanoid/capture.js';
import { composePose } from '../src/humanoid/compile.js';
import { posesFor, DEFAULT_POSE } from '../src/humanoid/poses.js';
import { BODY_PARTS, JOINTS, type BodyPart, type Euler, type HumanoidClip, type JointName } from '../src/humanoid/types.js';
import { clampJoints } from '../src/humanoid/skeleton.js';
import { poseError, BONE_GROUPS, type PoseError } from '../src/humanoid/imagekeys/accuracy.js';
import { extractPose, hybridExtraction, type ExtractMethod, type Extraction } from '../src/humanoid/imagekeys/extract.js';
import { jointsToParams, paramQuestions, paramsToJoints, getParam, setParam } from '../src/humanoid/imagekeys/bins.js';
import { createPoseLandmarker, type PoseLandmarker } from '../src/humanoid/imagekeys/mediapipe.js';
import { poseClip, spend, guardBudget } from '../src/humanoid/imagekeys/ledger.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);

const GT = 'out/imagekeys/gt';
const DIR = 'out/imagekeys/extract';
mkdirSync(GT, { recursive: true });
mkdirSync(DIR, { recursive: true });
const CACHE = `${DIR}/cache.json`;
const cache: Record<string, Extraction> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
const saveCache = () => writeFileSync(CACHE, JSON.stringify(cache));

const METHODS = (val('--methods', 'mediapipe,bins,library,vlm')!.split(',') as ExtractMethod[]);
const N = Number(val('--n', '30'));
const EST: Record<ExtractMethod, number> = { mediapipe: 0, bins: 0.0004, library: 0.0003, vlm: 0.02, hybrid: 0.0004 };

interface Case { id: string; source: 'library' | 'mocap'; label: string; joints: Record<JointName, Euler> }

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildCases(): Case[] {
  const r = rng(7);
  const cases: Case[] = [];
  const nLib = Math.round(N * 0.6);
  for (let i = 0; i < nLib; i++) {
    const poses = {} as Record<BodyPart, string>;
    for (const p of BODY_PARTS) {
      const opts = posesFor(p).filter((x) => x.name !== 'march' && x.name !== 'jump_tuck');
      // arms/spine vary most; legs/head default half the time
      const keepDefault = (p === 'legs' || p === 'head') && r() < 0.45;
      poses[p] = keepDefault ? DEFAULT_POSE[p] : opts[Math.floor(r() * opts.length)].name;
    }
    cases.push({ id: `lib${String(i).padStart(2, '0')}`, source: 'library', label: BODY_PARTS.map((p) => poses[p]).join('/'), joints: composePose(poses).joints });
  }
  // mocap frames: the frame farthest (joint space) from the clip's first frame, from a spread of clips
  const catalog = JSON.parse(readFileSync('data/mocap/catalog.json', 'utf8')) as { id: string; label: string }[];
  const byLabel = new Map<string, string>();
  for (const c of catalog) if (!byLabel.has(c.label)) byLabel.set(c.label, c.id);
  const ids = [...byLabel.values()];
  const nMo = N - nLib;
  for (let i = 0; i < nMo && i < ids.length; i++) {
    const id = ids[Math.floor((i * ids.length) / nMo)];
    const clip = JSON.parse(readFileSync(`out/mocap/clips/${id}.json`, 'utf8')) as HumanoidClip;
    const k0 = clip.keys[0];
    let best = k0, bestD = -1;
    for (const k of clip.keys) {
      let d = 0;
      for (const j of JOINTS) for (let a = 0; a < 3; a++) d += Math.abs(k.joints[j][a] - k0.joints[j][a]);
      if (d > bestD) (bestD = d), (best = k);
    }
    cases.push({ id: `mo${String(i).padStart(2, '0')}`, source: 'mocap', label: `${id}@${best.tMs}ms`, joints: clampJoints(structuredClone(best.joints)) });
  }
  return cases;
}

/** Error floor of the bin parametrization: true params snapped to their nearest bin. */
function oracleBinError(c: Case): PoseError {
  const p = jointsToParams(c.joints);
  for (const q of paramQuestions()) {
    const v = getParam(p, q.path);
    const dist = (a: number) => (q.circular ? Math.abs(((((a - v) % 360) + 540) % 360) - 180) : Math.abs(a - v));
    const best = q.bins.reduce((b, x) => (dist(x.angle) < dist(b.angle) ? x : b));
    setParam(p, q.path, best.angle);
  }
  return poseError({ joints: c.joints }, { joints: paramsToJoints(p) });
}

async function main() {
  const cases = buildCases();
  writeFileSync(`${DIR}/cases.json`, JSON.stringify(cases, null, 1));
  // 1. renders (front34, the view our key images use)
  const missing = cases.filter((c) => !existsSync(`${GT}/${c.id}.png`));
  if (missing.length) {
    const cap = await createCapturer();
    try {
      for (const c of missing) {
        const [png] = await cap.frames(poseClip(c.id, c.joints), [0], { view: 'front34', width: 512, height: 768 });
        writeFileSync(`${GT}/${c.id}.png`, png);
      }
    } finally {
      await cap.close();
    }
    console.log(`[extract] rendered ${missing.length} ground-truth images -> ${GT}`);
  }
  // 2. estimate
  const todo = METHODS.filter((m) => m !== 'hybrid').flatMap((m) => cases.filter((c) => !cache[`${c.id}:${m}`]).map((c) => ({ c, m })));
  const est = todo.reduce((a, t) => a + EST[t.m], 0);
  console.log(`[extract] ${cases.length} cases x ${METHODS.join(',')}; ${todo.length} uncached runs, estimate ~$${est.toFixed(3)}`);
  const paid = todo.filter((t) => EST[t.m] > 0);
  if (paid.length && !has('--yes')) console.log('  paid methods skipped: add --yes');
  else if (paid.length) guardBudget(est);
  // 3. run
  let mp: PoseLandmarker | undefined;
  if (todo.some((t) => t.m === 'mediapipe')) mp = await createPoseLandmarker();
  try {
    const runnable = todo.filter((t) => EST[t.m] === 0 || has('--yes'));
    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < runnable.length) {
          const { c, m } = runnable[next++];
          const png = readFileSync(`${GT}/${c.id}.png`);
          try {
            const r = m === 'mediapipe' ? await extractPose(m, png, { mp }) : await extractPose(m, png);
            if (r.costUsd > 0) spend({ kind: `extract-${m}`, model: m, costUsd: r.costUsd, latencyMs: r.latencyMs, note: c.id });
            // drop bulky detail before caching
            const detail = r.detail as Record<string, unknown> | undefined;
            cache[`${c.id}:${m}`] = { ...r, detail: detail ? { ...detail, image: undefined } : undefined };
            saveCache();
          } catch (e) {
            console.log(`  ${c.id}/${m}: ERROR ${(e as Error).message}`);
          }
        }
      }),
    );
  } finally {
    await mp?.close();
  }
  // hybrid = cached MediaPipe arms + cached bins body (no new calls)
  for (const c of cases) {
    const m = cache[`${c.id}:mediapipe`], b = cache[`${c.id}:bins`];
    if (m && b) cache[`${c.id}:hybrid`] = hybridExtraction(m, b);
  }
  saveCache();
  const REPORTED = [...METHODS.filter((m) => m !== 'hybrid'), ...(cases.some((c) => cache[`${c.id}:hybrid`]) ? ['hybrid' as const] : [])];
  // 4. report
  type Row = { id: string; source: string; label: string; method: string; err: PoseError; latencyMs: number; costUsd: number; ok: boolean; confidence?: number };
  const rows: Row[] = [];
  for (const c of cases) {
    rows.push({ id: c.id, source: c.source, label: c.label, method: 'oracle_bins', err: oracleBinError(c), latencyMs: 0, costUsd: 0, ok: true });
    rows.push({ id: c.id, source: c.source, label: c.label, method: 'rest_baseline', err: poseError({ joints: c.joints }, { joints: composePose({}).joints }), latencyMs: 0, costUsd: 0, ok: true });
    for (const m of REPORTED) {
      const r = cache[`${c.id}:${m}`];
      if (!r) continue;
      rows.push({ id: c.id, source: c.source, label: c.label, method: m, err: poseError({ joints: c.joints }, r), latencyMs: r.latencyMs, costUsd: r.costUsd, ok: r.ok, confidence: r.confidence });
    }
  }
  const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.round((s.length - 1) * p))] : NaN; };
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  const methods = ['rest_baseline', 'oracle_bins', ...REPORTED];
  const lines: string[] = ['# Pose extraction accuracy on ground truth', '', `${cases.length} renders of our mannequin (front34, 512x768): ${cases.filter((c) => c.source === 'library').length} random pose-library combos + ${cases.filter((c) => c.source === 'mocap').length} real mocap frames. Error = angle between true and extracted bone directions in the pelvis-yaw-removed body frame (deg).`, ''];
  for (const subset of ['all', 'library', 'mocap'] as const) {
    lines.push(`## ${subset}`, '', `| method | mean | p90 | ${BONE_GROUPS.map((g) => `${g} mean/p90`).join(' | ')} | mirrored-better | latency ms | $/image |`, `|---|---|---|${BONE_GROUPS.map(() => '---').join('|')}|---|---|---|`);
    for (const m of methods) {
      const rs = rows.filter((r) => r.method === m && (subset === 'all' || r.source === subset));
      if (!rs.length) continue;
      const all = rs.flatMap((r) => Object.values(r.err.perBone));
      const g = BONE_GROUPS.map((gr) => {
        const xs = rs.flatMap((r) => Object.entries(r.err.perBone).filter(([b]) => (b.endsWith(gr) || b === gr || (gr === 'head' && b === 'head_up'))).map(([, v]) => v));
        return `${mean(xs).toFixed(1)}/${q(xs, 0.9).toFixed(0)}`;
      });
      const mirrored = rs.filter((r) => r.err.swappedMean + 5 < r.err.mean).length;
      lines.push(`| ${m} | ${mean(all).toFixed(1)} | ${q(all, 0.9).toFixed(0)} | ${g.join(' | ')} | ${mirrored}/${rs.length} | ${mean(rs.map((r) => r.latencyMs)).toFixed(0)} | ${mean(rs.map((r) => r.costUsd)).toFixed(5)} |`);
    }
    lines.push('');
  }
  lines.push('## Per case (mean error, deg)', '', `| case | pose | ${methods.join(' | ')} |`, `|---|---|${methods.map(() => '---').join('|')}|`);
  for (const c of cases) lines.push(`| ${c.id} | ${c.label} | ${methods.map((m) => { const r = rows.find((x) => x.id === c.id && x.method === m); return r ? r.err.mean.toFixed(1) : '–'; }).join(' | ')} |`);
  writeFileSync(`${DIR}/report.md`, lines.join('\n') + '\n');
  writeFileSync(`${DIR}/report.json`, JSON.stringify(rows.map((r) => ({ ...r, err: { mean: r.err.mean, swappedMean: r.err.swappedMean, perGroup: r.err.perGroup, perBone: r.err.perBone } })), null, 1));
  console.log(lines.slice(0, 40).join('\n'));

  // 5. visual check sheet: truth render | each method's extracted pose
  if (has('--sheet')) {
    const show = cases.filter((_, i) => i % 3 === 0);
    const cap = await createCapturer();
    try {
      const W = 200, H = 300;
      const comps: { input: Buffer; left: number; top: number }[] = [];
      for (const [ri, c] of show.entries()) {
        comps.push({ input: await sharp(readFileSync(`${GT}/${c.id}.png`)).resize(W, H).toBuffer(), left: 0, top: ri * H });
        for (const [mi, m] of REPORTED.entries()) {
          const r = cache[`${c.id}:${m}`];
          if (!r) continue;
          const [png] = await cap.frames(poseClip(`${c.id}-${m}`, r.joints), [0], { view: 'front34', width: W, height: H });
          comps.push({ input: png, left: (mi + 1) * W, top: ri * H });
        }
      }
      const label = `<svg xmlns="http://www.w3.org/2000/svg" width="${(REPORTED.length + 1) * W}" height="24">${['truth', ...REPORTED].map((m, i) => `<text x="${i * W + 8}" y="17" font-family="Helvetica" font-size="14">${m}</text>`).join('')}</svg>`;
      comps.push({ input: Buffer.from(label), left: 0, top: 0 });
      await sharp({ create: { width: (REPORTED.length + 1) * W, height: show.length * H, channels: 3, background: '#fff' } }).composite(comps).png().toFile(`${DIR}/sheet.png`);
      console.log(`[extract] sheet -> ${DIR}/sheet.png`);
    } finally {
      await cap.close();
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
