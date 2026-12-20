// Video -> skeleton retargeting: diagnosis and evaluation (docs/video-guided.md "Retargeting").
//
//   npx tsx scripts/videoguide-retarget.ts diag  [--retarget bvh|fit]   # GT error decomposition -> out/video-guided/retarget/diag-<r>.json
//   npx tsx scripts/videoguide-retarget.ts gt    [--retarget bvh|fit]   # GT per-bone error of A, A+L, D -> gt-<r>.json
//   npx tsx scripts/videoguide-retarget.ts reproj [--retarget bvh|fit]  # 2D reprojection error, 8 Commons clips + GT -> reproj-<r>.json
//   npx tsx scripts/videoguide-retarget.ts compare --a bvh --b fit      # paired diffs (GT per bone, reprojection) -> stdout
//   npx tsx scripts/videoguide-retarget.ts overlay [--retarget bvh|fit] # source frame + MediaPipe 2D + projected mannequin PNGs
//   npx tsx scripts/videoguide-retarget.ts realism [--retarget bvh|fit] # free realism v1/v2 + Tier 1 on A+L, Commons clips
//
// Inputs: the GT renders + dets (scripts/videoguide-gt.ts) and the Commons frames + dets (scripts/videoguide-e2e.ts).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { Vector3 } from 'three';
import type { HumanoidClip, JointName } from '../src/humanoid/types.js';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import { BONE_DEFS, BONE_GROUPS, poseError } from '../src/humanoid/imagekeys/accuracy.js';
import { fromMediaPipe } from '../src/humanoid/imagekeys/landmarks.js';
import { cleanTrack } from '../src/humanoid/videoguide/track.js';
import { refineDetections } from '../src/humanoid/videoguide/refine.js';
import type { VideoMotion } from '../src/humanoid/videoguide/motion.js';
import { RETARGET_LEGACY, VIDEO_RETARGET, variantA, variantAL, videoMotion, type VideoInput } from '../src/humanoid/videoguide/pipeline.js';
import { VIDEO_LAYERS_DEFAULT, type VideoLayer } from '../src/humanoid/videoguide/layers.js';
import { PROJ_GROUPS, PROJ_POINTS, imagePoint, posePoints as posePointsAt, referenceScale, reprojectFrame, reprojectPoints } from '../src/humanoid/videoguide/reproject.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { judgeRealism } from '../src/humanoid/realism/index.js';
import { judgeRealismV2 } from '../src/humanoid/realism/v2.js';
import { OUT, bootCI, fmt, fmtCI, mean } from './videoguide-lib.js';
import * as GTS from './videoguide-gt.js';
import * as E2 from './videoguide-e2e.js';

const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const RT = `${OUT}/retarget`;
mkdirSync(RT, { recursive: true });
const retarget = val('--retarget', 'bvh')!;
const progress = (s: string) => { const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${s}`; writeFileSync(`${RT}/PROGRESS.txt`, line + '\n', { flag: 'a' }); console.log(line); };
const DEFAULT = [...VIDEO_LAYERS_DEFAULT] as VideoLayer[];

/** The motion for an input under the chosen retarget. */
/** Retarget configurations: 'bvh' = before (RETARGET_LEGACY); 'default' = VIDEO_RETARGET; else '+'-joined tokens. */
export function withRetarget(v: VideoInput, rt = retarget): VideoInput {
  if (rt === 'bvh') return { ...v, retarget: RETARGET_LEGACY };
  if (rt === 'default') return { ...v, retarget: VIDEO_RETARGET };
  const tok = new Set(rt.split('+'));
  const pct = [...tok].find((t) => /^p\d+$/.test(t));
  const nose = [...tok].find((t) => /^nose-?\d+$/.test(t));
  const refine = tok.has('fit') ? { ...(pct ? { lengthPct: Number(pct.slice(1)) / 100 } : {}), ...(tok.has('wlen') ? { lengths: 'world' as const } : tok.has('ilen') || pct ? { lengths: 'image' as const } : {}), ...(tok.has('level') ? { level: true } : {}), ...(tok.has('neck') ? { neck: true } : {}) } : false as const;
  return { ...v, retarget: { refine, ...(nose ? { noseElevDeg: Number(nose.slice(4)) } : tok.has('noseauto') ? { noseElevDeg: 'auto' as const } : {}) } };
}
function motionOf(v: VideoInput, rt = retarget): VideoMotion {
  return videoMotion(withRetarget(v, rt));
}

// ---------------- GT camera ----------------
/** Camera basis (world) of a GT render view: x right, y up, z toward the camera (as MediaPipe's frame maps to ours). */
function camBasis(view: string) {
  const az = (view === 'front' ? 0 : view === 'side' ? -90 : -35) * (Math.PI / 180);
  const elev = view === 'side' ? 0.05 : 0.12;
  const z = new Vector3(Math.sin(az), elev, Math.cos(az)).normalize();
  const x = new Vector3(0, 1, 0).cross(z).normalize();
  const y = new Vector3().crossVectors(z, x);
  return { x, y, z, to: (v: Vector3) => new Vector3(v.dot(x), v.dot(y), v.dot(z)) };
}

const BONES = BONE_DEFS.filter((b) => b.to !== 'head_up');
/** World unit bone directions (BONE_DEFS order; head = head up axis). */
function worldDirs(joints: Record<JointName, [number, number, number]>, yaw: number): Vector3[] {
  const { pos, rot } = fkFull(joints, { x: 0, y: 0, z: 0, yaw });
  return BONE_DEFS.map((b) => (b.to === 'head_up' ? new Vector3(0, 1, 0).applyQuaternion(rot.head) : pos[b.to].clone().sub(pos[b.from]).normalize()));
}
const ang = (a: Vector3, b: Vector3) => (Math.acos(Math.max(-1, Math.min(1, a.dot(b) / (a.length() * b.length() || 1)))) * 180) / Math.PI;
const elevDeg = (v: Vector3) => (Math.asin(Math.max(-1, Math.min(1, v.z / (v.length() || 1)))) * 180) / Math.PI;
const groupOf = (name: string) => BONE_DEFS.find((b) => b.name === name)!.group;

// ---------------- diag ----------------
/** Landmark-space bone directions (camera frame) of a landmark set (track output), BONE_DEFS order (head: ears/nose up). */
function landmarkDirs(l: ReturnType<typeof fromMediaPipe>): Vector3[] {
  const mid = (a: Vector3, b: Vector3) => a.clone().add(b).multiplyScalar(0.5);
  const d = (a: Vector3, b: Vector3) => b.clone().sub(a).normalize();
  const pel = mid(l.lHip, l.rHip), neck = mid(l.lShoulder, l.rShoulder);
  const ear = mid(l.lEar, l.rEar);
  const x = l.lEar.clone().sub(l.rEar).normalize();
  const f = l.nose.clone().sub(ear); f.sub(x.clone().multiplyScalar(f.dot(x))).normalize();
  const up = new Vector3().crossVectors(f, x).normalize();
  const m: Record<string, Vector3> = {
    trunk: d(pel, neck), head_up: up,
    l_upper_arm: d(l.lShoulder, l.lElbow), r_upper_arm: d(l.rShoulder, l.rElbow), l_forearm: d(l.lElbow, l.lWrist), r_forearm: d(l.rElbow, l.rWrist),
    l_thigh: d(l.lHip, l.lKnee), r_thigh: d(l.rHip, l.rKnee), l_shin: d(l.lKnee, l.lAnkle), r_shin: d(l.rKnee, l.rAnkle),
  };
  return BONE_DEFS.map((b) => m[b.name]);
}

async function diag() {
  const rows: Record<string, unknown>[] = [];
  for (const s of GTS.seqs()) {
    const gt = GTS.loadTake(s.take.id);
    const v = GTS.inputOf(s);
    const cam = camBasis(s.view);
    const rf = withRetarget(v).retarget?.refine;
    const dd = rf ? refineDetections(v.dets, v.aspect, rf).dets : v.dets;
    const tro = rf ? { ...v.track, flipsFrom: v.dets } : v.track;
    const track = cleanTrack(dd, tro);
    const trackRaw = cleanTrack(dd, { ...tro, smoothMs: 0 });
    const motion = motionOf(v);
    const A = variantA(v, motion).clip;
    const n = motion.frames.length;
    const per: Record<string, { tot: number[]; img: number[]; dep: number[]; depSigned: number[]; flip: number[]; lm: number[]; lmRaw: number[]; A: number[]; estC: Vector3[]; truC: Vector3[] }> = {};
    for (const b of BONE_DEFS) per[b.name] = { tot: [], img: [], dep: [], depSigned: [], flip: [], lm: [], lmRaw: [], A: [], estC: [], truC: [] };
    const lagErr: Record<number, number[]> = {};
    for (let i = 0; i < n; i++) {
      const t = motion.frames[i].tMs;
      const tr = sampleClip(gt, t);
      const T = worldDirs(tr.joints as never, tr.root.yaw).map(cam.to);
      const f = motion.frames[i];
      const E = worldDirs(f.joints as never, f.root.yaw); // MediaPipe frame = camera frame
      const Lm = landmarkDirs(track[i].landmarks);
      const LmR = landmarkDirs(trackRaw[i].landmarks);
      const a = sampleClip(A, t - motion.frames[0].tMs);
      const EA = worldDirs(a.joints as never, a.root.yaw);
      BONE_DEFS.forEach((b, k) => {
        const p = per[b.name];
        p.tot.push(ang(E[k], T[k]));
        p.A.push(ang(EA[k], T[k]));
        p.lm.push(ang(Lm[k], T[k]));
        p.lmRaw.push(ang(LmR[k], T[k]));
        const e2 = new Vector3(E[k].x, E[k].y, 0), t2 = new Vector3(T[k].x, T[k].y, 0);
        if (e2.length() > 0.3 && t2.length() > 0.3) p.img.push(ang(e2, t2));
        p.dep.push(Math.abs(elevDeg(E[k]) - elevDeg(T[k])));
        p.depSigned.push(elevDeg(E[k]) - elevDeg(T[k]));
        if (Math.abs(T[k].z) > 0.35) p.flip.push(Math.sign(E[k].z) !== Math.sign(T[k].z) ? 1 : 0);
        p.estC.push(E[k]); p.truC.push(T[k]);
      });
      // lag: error of the frame-shifted estimate (positive lag = estimate behind truth)
      for (const lag of [-4, -2, -1, 0, 1, 2, 4]) {
        const j = i + lag;
        if (j < 0 || j >= n) continue;
        const Ej = worldDirs(motion.frames[j].joints as never, motion.frames[j].root.yaw);
        (lagErr[lag] ??= []).push(mean(BONES.map((b) => ang(Ej[BONE_DEFS.indexOf(b)], T[BONE_DEFS.indexOf(b)]))));
      }
    }
    // constant bias per bone (camera frame): mean est - mean truth rotation of directions, via mean vectors
    const out: Record<string, unknown> = { seq: s.seq, view: s.view, take: s.take.id, lag: Object.fromEntries(Object.entries(lagErr).map(([k, xs]) => [k, mean(xs)])) };
    for (const b of BONE_DEFS) {
      const p = per[b.name];
      // bias = rotation-free proxy: average offset vector (est - truth); residual error after removing it
      const off = new Vector3();
      p.estC.forEach((e, i) => off.add(e.clone().sub(p.truC[i])));
      off.multiplyScalar(1 / p.estC.length);
      const resid = p.estC.map((e, i) => ang(e.clone().sub(off), p.truC[i]));
      const biasDeg = ang(p.estC.reduce((a, e) => a.add(e), new Vector3()), p.truC.reduce((a, e) => a.add(e), new Vector3()));
      out[b.name] = { tot: mean(p.tot), A: mean(p.A), img: mean(p.img), dep: mean(p.dep), depSigned: mean(p.depSigned), flip: mean(p.flip), lm: mean(p.lm), lmRaw: mean(p.lmRaw), noBias: mean(resid), biasDeg, p90: [...p.tot].sort((x, y) => x - y)[Math.floor(p.tot.length * 0.9)], frac30: p.tot.filter((x) => x > 30).length / p.tot.length };
    }
    rows.push(out);
    console.log(`[diag] ${s.seq}: total ${fmt(mean(BONE_DEFS.map((b) => (out[b.name] as { tot: number }).tot)))} A ${fmt(mean(BONE_DEFS.map((b) => (out[b.name] as { A: number }).A)))}`);
  }
  writeFileSync(`${RT}/diag-${retarget}.json`, JSON.stringify(rows, null, 1));
  // summary by group and view
  const keys = ['A', 'tot', 'lm', 'lmRaw', 'noBias', 'biasDeg', 'img', 'dep', 'depSigned', 'flip', 'frac30'] as const;
  const L: string[] = [`| group | view | ${keys.join(' | ')} |`, `|---|---|${keys.map(() => '---').join('|')}|`];
  for (const view of ['all', 'front', 'front34']) {
    for (const g of BONE_GROUPS) {
      const rs = rows.filter((r) => view === 'all' || r.view === view);
      const vals = keys.map((k) => mean(rs.flatMap((r) => BONE_DEFS.filter((b) => b.group === g).map((b) => (r[b.name] as Record<string, number>)[k]))));
      L.push(`| ${g} | ${view} | ${vals.map((x, i) => fmt(x * (keys[i] === 'flip' || keys[i] === 'frac30' ? 100 : 1))).join(' | ')} |`);
    }
  }
  const lags = [-4, -2, -1, 0, 1, 2, 4].map((l) => `${l}: ${fmt(mean(rows.map((r) => (r.lag as Record<number, number>)[l])), 2)}`);
  L.push('', `Lag (frames at 24 fps; mean limb+trunk error of the per-frame retarget shifted by k frames): ${lags.join(', ')}`);
  writeFileSync(`${RT}/diag-${retarget}.md`, L.join('\n') + '\n');
  console.log(L.join('\n'));
}

// ---------------- GT per-bone error (A, A+L, D) ----------------
async function gt() {
  const rows: Record<string, unknown>[] = [];
  for (const s of GTS.seqs()) {
    const gtc = GTS.loadTake(s.take.id);
    const v = GTS.inputOf(s);
    const motion = motionOf(v);
    const A = variantA(v, motion).clip;
    const AL = variantAL(v, motion, DEFAULT).clip;
    const times = v.dets.map((d) => d.tMs);
    for (const [name, clip] of [['A', A], ['A+L', AL]] as Array<[string, HumanoidClip]>) {
      const acc: Record<string, number[]> = { mean: [], ...Object.fromEntries(BONE_GROUPS.map((g) => [g, []])) };
      for (const t of times) {
        const a = sampleClip(gtc, t), b = sampleClip(clip, t - times[0]);
        const e = poseError({ joints: a.joints, root: a.root }, { joints: b.joints, root: b.root });
        acc.mean.push(e.mean);
        for (const g of BONE_GROUPS) acc[g].push(e.perGroup[g]);
      }
      rows.push({ seq: s.seq, view: s.view, variant: name, ...Object.fromEntries(Object.entries(acc).map(([k, xs]) => [k, mean(xs)])) });
    }
    // D: per frame
    const acc: Record<string, number[]> = { mean: [], ...Object.fromEntries(BONE_GROUPS.map((g) => [g, []])) };
    for (const f of motion.frames) {
      const a = sampleClip(gtc, f.tMs);
      const e = poseError({ joints: a.joints, root: a.root }, { joints: f.joints, root: f.root });
      acc.mean.push(e.mean);
      for (const g of BONE_GROUPS) acc[g].push(e.perGroup[g]);
    }
    rows.push({ seq: s.seq, view: s.view, variant: 'D', ...Object.fromEntries(Object.entries(acc).map(([k, xs]) => [k, mean(xs)])) });
    const r = rows.filter((x) => x.seq === s.seq) as Array<Record<string, number>>;
    console.log(`[gt ${retarget}] ${s.seq.padEnd(40)} ${r.map((x) => `${x.variant} ${fmt(x.mean)}`).join('  ')}`);
  }
  writeFileSync(`${RT}/gt-${retarget}.json`, JSON.stringify(rows, null, 1));
  const L = [`| variant | mean | ${BONE_GROUPS.join(' | ')} |`, `|---|---|${BONE_GROUPS.map(() => '---').join('|')}|`];
  for (const vn of ['A', 'A+L', 'D']) {
    const rs = rows.filter((r) => r.variant === vn) as Array<Record<string, number>>;
    L.push(`| ${vn} | ${fmt(mean(rs.map((r) => r.mean)))} | ${BONE_GROUPS.map((g) => fmt(mean(rs.map((r) => r[g])))).join(' | ')} |`);
  }
  console.log(L.join('\n'));
}

// ---------------- reprojection ----------------
interface ReprojRow { clip: string; variant: string; perGroup: Record<string, number>; mean: number; p90: number; frames: number; kneeStraight?: number; pitch?: number }

/** Median knee flexion (deg) of the pose in frames where the 2D leg is straight (hip-ankle >= 0.97 x thigh + shin). */
function straightKnee(poseAt: (i: number) => { joints: Record<string, [number, number, number]> } | undefined, dets: VideoInput['dets'], aspect: number): number {
  const xs: number[] = [];
  dets.forEach((d, i) => {
    if (!d.image) return;
    const p = poseAt(i);
    if (!p) return;
    for (const [h, k, a, j] of [[23, 25, 27, 'l_knee'], [24, 26, 28, 'r_knee']] as const) {
      const q = (m: number) => [d.image![m].x * aspect, d.image![m].y];
      if (Math.min(d.image[h].visibility ?? 1, d.image[k].visibility ?? 1, d.image[a].visibility ?? 1) < 0.7) continue;
      const dist = (u: number[], w: number[]) => Math.hypot(u[0] - w[0], u[1] - w[1]);
      if (dist(q(h), q(a)) >= 0.97 * (dist(q(h), q(k)) + dist(q(k), q(a)))) xs.push(p.joints[j][0]);
    }
  });
  xs.sort((a, b) => a - b);
  return xs.length ? xs[xs.length >> 1] : NaN;
}

function reprojOf(clipName: string, variant: string, poseAt: (i: number) => { joints: never; root: { yaw: number } } | undefined, dets: VideoInput['dets'], aspect: number): ReprojRow {
  const per: Record<string, number[]> = Object.fromEntries(PROJ_POINTS.map((p) => [p.name, []]));
  const all: number[] = [];
  let frames = 0;
  // one camera pitch per clip (the camera may look up or down at the subject): the grid value with the lowest error
  const errAt = (pitch: number, stride: number) => {
    const xs: number[] = [];
    for (let i = 0; i < dets.length; i += stride) {
      const d = dets[i];
      const p = d.image && d.world ? poseAt(i) : undefined;
      if (!p) continue;
      const r = reprojectFrame(p.joints, p.root, d.image!, aspect, 0.5, referenceScale(d.world!, d.image!, aspect), pitch);
      if (Number.isFinite(r.fit.s)) r.errCm.forEach((e, k) => { if (r.vis[k] >= 0.5) xs.push(e); });
    }
    return mean(xs);
  };
  let pitch = 0;
  if (fitPitch) {
    let best = Infinity;
    for (let a = -30; a <= 30; a += 2.5) { const e = errAt(a, 3); if (e < best) (best = e), (pitch = a); }
  }
  dets.forEach((d, i) => {
    if (!d.image || !d.world) return;
    const p = poseAt(i);
    if (!p) return;
    const ref = referenceScale(d.world, d.image, aspect);
    if (!Number.isFinite(ref)) return;
    const r = reprojectFrame(p.joints, p.root, d.image, aspect, 0.5, ref, pitch);
    if (!Number.isFinite(r.fit.s)) { frames++; r.vis.forEach((x, k) => { if (x >= 0.5) { per[PROJ_POINTS[k].name].push(100); all.push(100); } }); return; }
    frames++;
    r.errCm.forEach((e, k) => { if (r.vis[k] >= 0.5) { per[PROJ_POINTS[k].name].push(e); all.push(e); } });
  });
  const perGroup = Object.fromEntries(Object.entries(PROJ_GROUPS).map(([g, ns]) => [g, mean(ns.flatMap((n) => per[n]))]));
  all.sort((a, b) => a - b);
  return { clip: clipName, variant, perGroup, mean: mean(all), p90: all[Math.floor(all.length * 0.9)] ?? NaN, frames, pitch };
}
const fitPitch = !argv.includes('--no-pitch');

async function reproj() {
  const rows: ReprojRow[] = [];
  for (const vs of E2.VIDEOS) {
    const v = await E2.inputOf(vs);
    const motion = motionOf(v);
    const AL = variantAL(v, motion, DEFAULT).clip;
    const t0 = v.dets[0].tMs;
    rows.push({ ...reprojOf(vs.name, 'D', (i) => motion.frames[i] as never, v.dets, v.aspect), kneeStraight: straightKnee((i) => motion.frames[i] as never, v.dets, v.aspect) });
    rows.push({ ...reprojOf(vs.name, 'A+L', (i) => sampleClip(AL, v.dets[i].tMs - t0) as never, v.dets, v.aspect), kneeStraight: straightKnee((i) => sampleClip(AL, v.dets[i].tMs - t0) as never, v.dets, v.aspect) });
    // MediaPipe's own world landmarks (the ceiling of a pure 3D retarget with free bone lengths)
    rows.push(reprojOfPoints(vs.name, 'MP world', v));
    console.log(`[reproj ${retarget}] ${vs.name.padEnd(12)} ${rows.slice(-3).map((r) => `${r.variant} ${fmt(r.mean)} cm`).join('  ')}`);
  }
  for (const s of GTS.seqs()) {
    const v = GTS.inputOf(s);
    const motion = motionOf(v);
    rows.push(reprojOf(`gt:${s.seq}`, 'D', (i) => motion.frames[i] as never, v.dets, v.aspect));
  }
  writeFileSync(`${RT}/reproj-${retarget}.json`, JSON.stringify(rows, null, 1));
  const G = Object.keys(PROJ_GROUPS);
  const L = [`| clip | variant | mean cm | p90 | ${G.join(' | ')} | knee flexion, 2D-straight legs |`, `|---|---|---|---|${G.map(() => '---').join('|')}|---|`];
  for (const r of rows.filter((x) => !x.clip.startsWith('gt:'))) L.push(`| ${r.clip} | ${r.variant} | ${fmt(r.mean)} | ${fmt(r.p90)} | ${G.map((g) => fmt(r.perGroup[g])).join(' | ')} | ${fmt(r.kneeStraight)} |`);
  for (const vn of ['D', 'A+L', 'MP world']) {
    const rs = rows.filter((x) => !x.clip.startsWith('gt:') && x.variant === vn);
    L.push(`| **Commons mean** | ${vn} | ${fmt(mean(rs.map((r) => r.mean)))} | ${fmt(mean(rs.map((r) => r.p90)))} | ${G.map((g) => fmt(mean(rs.map((r) => r.perGroup[g])))).join(' | ')} | ${fmt(mean(rs.map((r) => r.kneeStraight ?? NaN)))} |`);
  }
  const gr = rows.filter((x) => x.clip.startsWith('gt:'));
  L.push(`| **GT mean** | D | ${fmt(mean(gr.map((r) => r.mean)))} | ${fmt(mean(gr.map((r) => r.p90)))} | ${G.map((g) => fmt(mean(gr.map((r) => r.perGroup[g])))).join(' | ')} |`);
  writeFileSync(`${RT}/reproj-${retarget}.md`, L.join('\n') + '\n');
  console.log(L.join('\n'));
}

function reprojOfPoints(clipName: string, variant: string, v: VideoInput): ReprojRow {
  const per: Record<string, number[]> = Object.fromEntries(PROJ_POINTS.map((p) => [p.name, []]));
  const all: number[] = [];
  let frames = 0;
  v.dets.forEach((d) => {
    if (!d.image || !d.world) return;
    const pts = PROJ_POINTS.map((p) => new Vector3(d.world![p.mp].x, -d.world![p.mp].y, -d.world![p.mp].z));
    const r = reprojectPoints(pts, d.image, v.aspect);
    if (!Number.isFinite(r.fit.s)) return;
    r.errCm = r.errCm.map((e) => e);
    frames++;
    r.errCm.forEach((e, k) => { if (r.vis[k] >= 0.5) { per[PROJ_POINTS[k].name].push(e); all.push(e); } });
  });
  const perGroup = Object.fromEntries(Object.entries(PROJ_GROUPS).map(([g, ns]) => [g, mean(ns.flatMap((n) => per[n]))]));
  all.sort((a, b) => a - b);
  return { clip: clipName, variant, perGroup, mean: mean(all), p90: all[Math.floor(all.length * 0.9)] ?? NaN, frames };
}

// ---------------- compare two retargets ----------------
function compare() {
  const a = val('--a', 'bvh')!, b = val('--b', 'fit')!;
  const ga = JSON.parse(readFileSync(`${RT}/gt-${a}.json`, 'utf8')) as Array<Record<string, number | string>>;
  const gb = JSON.parse(readFileSync(`${RT}/gt-${b}.json`, 'utf8')) as Array<Record<string, number | string>>;
  const L: string[] = [`## GT per-frame error, ${b} vs ${a} (14 sequences; paired diff, 95% bootstrap CI)`, '', `| variant | ${a} mean | ${b} mean | Δ mean [CI] | ${BONE_GROUPS.map((g) => `Δ ${g}`).join(' | ')} |`, `|---|---|---|---|${BONE_GROUPS.map(() => '---').join('|')}|`];
  for (const vn of ['A', 'A+L', 'D']) {
    const pa = ga.filter((r) => r.variant === vn), pb = gb.filter((r) => r.variant === vn);
    const pairs = pa.map((r) => [r, pb.find((x) => x.seq === r.seq)!] as const).filter(([, x]) => x);
    const d = (k: string) => pairs.map(([x, y]) => (y[k] as number) - (x[k] as number));
    L.push(`| ${vn} | ${fmt(mean(pa.map((r) => r.mean as number)))} | ${fmt(mean(pb.map((r) => r.mean as number)))} | ${fmt(mean(d('mean')))} ${fmtCI(bootCI(d('mean')))} | ${BONE_GROUPS.map((g) => `${fmt(mean(d(g)))} ${fmtCI(bootCI(d(g)))}`).join(' | ')} |`);
  }
  const ra = JSON.parse(readFileSync(`${RT}/reproj-${a}.json`, 'utf8')) as ReprojRow[];
  const rb = JSON.parse(readFileSync(`${RT}/reproj-${b}.json`, 'utf8')) as ReprojRow[];
  const G = Object.keys(PROJ_GROUPS);
  L.push('', `## Reprojection error (cm on the mannequin), ${b} vs ${a}`, '', `| clip | variant | ${a} | ${b} | Δ | ${G.map((g) => `Δ ${g}`).join(' | ')} |`, `|---|---|---|---|---|${G.map(() => '---').join('|')}|`);
  for (const vn of ['D', 'A+L']) {
    const ds: number[] = [];
    for (const x of ra.filter((r) => r.variant === vn && !r.clip.startsWith('gt:'))) {
      const y = rb.find((r) => r.clip === x.clip && r.variant === vn);
      if (!y) continue;
      ds.push(y.mean - x.mean);
      L.push(`| ${x.clip} | ${vn} | ${fmt(x.mean)} | ${fmt(y.mean)} | ${fmt(y.mean - x.mean)} | ${G.map((g) => fmt(y.perGroup[g] - x.perGroup[g])).join(' | ')} |`);
    }
    L.push(`| **Commons mean** | ${vn} | ${fmt(mean(ra.filter((r) => r.variant === vn && !r.clip.startsWith('gt:')).map((r) => r.mean)))} | ${fmt(mean(rb.filter((r) => r.variant === vn && !r.clip.startsWith('gt:')).map((r) => r.mean)))} | ${fmt(mean(ds))} ${fmtCI(bootCI(ds))} | |`);
  }
  const gds = ra.filter((r) => r.clip.startsWith('gt:')).map((x) => (rb.find((r) => r.clip === x.clip && r.variant === x.variant)?.mean ?? NaN) - x.mean);
  L.push(`| **GT mean** | D | ${fmt(mean(ra.filter((r) => r.clip.startsWith('gt:')).map((r) => r.mean)))} | ${fmt(mean(rb.filter((r) => r.clip.startsWith('gt:')).map((r) => r.mean)))} | ${fmt(mean(gds))} ${fmtCI(bootCI(gds))} | |`);
  const txt = L.join('\n') + '\n';
  writeFileSync(`${RT}/compare-${a}-vs-${b}.md`, txt);
  console.log(txt);
}

// ---------------- overlays ----------------
const OVERLAY_SETS: Array<{ clip: string; frames: number[] }> = [
  { clip: 'jjburpee', frames: [20, 50, 110, 160, 200, 250] },
  { clip: 'armylunge', frames: [10, 60, 110, 160, 220, 300] },
  { clip: 'farmerwalk', frames: [20, 120, 220, 300, 380, 470] },
  { clip: 'gt:cmu_13_29_jumping_jacks__front34', frames: [10, 30, 50, 70, 90, 110] },
  { clip: 'gt:cmu_113_02_bow__front', frames: [10, 60, 100, 140, 180, 220] },
];
const EDGES: Array<[string, string]> = [['l_shoulder', 'r_shoulder'], ['l_hip', 'r_hip'], ['l_shoulder', 'l_hip'], ['r_shoulder', 'r_hip'], ['l_shoulder', 'l_elbow'], ['l_elbow', 'l_wrist'], ['r_shoulder', 'r_elbow'], ['r_elbow', 'r_wrist'], ['l_hip', 'l_knee'], ['l_knee', 'l_ankle'], ['r_hip', 'r_knee'], ['r_knee', 'r_ankle']];

async function overlay() {
  const dir = `${RT}/overlays-${retarget}`;
  mkdirSync(dir, { recursive: true });
  for (const set of OVERLAY_SETS) {
    let v: VideoInput;
    if (set.clip.startsWith('gt:')) {
      const s = GTS.seqs().find((x) => x.seq === set.clip.slice(3))!;
      v = GTS.inputOf(s);
    } else v = await E2.inputOf(E2.VIDEOS.find((x) => x.name === set.clip)!);
    const gtClip = set.clip.startsWith('gt:') ? GTS.loadTake(GTS.seqs().find((x) => x.seq === set.clip.slice(3))!.take.id) : undefined;
    const cam = set.clip.startsWith('gt:') ? camBasis(set.clip.includes('front34') ? 'front34' : 'front') : undefined;
    // before (bvh) in yellow, the selected retarget in pink (only yellow when it is bvh)
    const runs = [{ rt: 'bvh', col: '#ffd400' }, ...(retarget !== 'bvh' ? [{ rt: retarget, col: '#ff2e88' }] : [])].map((r) => ({ ...r, AL: variantAL(v, motionOf(v, r.rt), DEFAULT).clip }));
    const tiles: Buffer[] = [];
    const TH = 420, SWD = 170;
    for (const i0 of set.frames) {
      const i = Math.min(i0, v.dets.length - 1);
      const d = v.dets[i];
      const png = readFileSync(v.files[i]);
      const meta = await sharp(png).metadata();
      const W = meta.width!, H = meta.height!;
      const svg: string[] = [];
      const side: string[] = [];
      const toPx = (q: [number, number]) => [(q[0] / v.aspect) * W, -q[1] * H] as const;
      const line = (out: string[], a: readonly number[], b: readonly number[], col: string, w: number, dash = '') => out.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${col}" stroke-width="${w}" stroke-linecap="round" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`);
      const labels: string[] = [`f${i}`];
      let box = { left: 0, top: 0, width: W, height: H };
      if (d.image) {
        const xs = PROJ_POINTS.map((p) => d.image![p.mp].x * W), ys = PROJ_POINTS.map((p) => d.image![p.mp].y * H);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        const hh = Math.max(Math.max(...ys) - Math.min(...ys), (Math.max(...xs) - Math.min(...xs)) * 1.2) * 0.75 + 20;
        const top = Math.max(0, Math.round(cy - hh)), bottom = Math.min(H, Math.round(cy + hh));
        const hw = Math.round((bottom - top) * 0.4);
        const left = Math.max(0, Math.round(cx - hw)), right = Math.min(W, Math.round(cx + hw));
        box = { left, top, width: right - left, height: bottom - top };
      }
      const sw = Math.max(1.5, box.height / 200);
      if (d.image) {
        const mp = Object.fromEntries(PROJ_POINTS.map((p) => [p.name, toPx(imagePoint(d.image![p.mp], v.aspect))]));
        for (const [a, b] of EDGES) line(svg, mp[a], mp[b], '#00e5ff', sw * 1.8);
        const ref = d.world ? referenceScale(d.world, d.image, v.aspect) : undefined;
        // side panel: z (toward the camera) to the right, y up; scale 150 px per metre
        const SP = (p: Vector3) => [SWD / 2 + p.z * 150, TH * 0.55 - p.y * 150] as const;
        const sideSticks = (pts: Vector3[], col: string, w: number, dash = '') => {
          const P = Object.fromEntries(PROJ_POINTS.map((p, k) => [p.name, SP(pts[k])]));
          for (const [a, b] of EDGES) line(side, P[a], P[b], col, w, dash);
          side.push(`<circle cx="${P.nose[0]}" cy="${P.nose[1]}" r="4" fill="${col}"/>`);
        };
        if (gtClip && cam) {
          const g = sampleClip(gtClip, d.tMs);
          const { pos } = fkFull(g.joints, { x: 0, y: 0, z: 0, yaw: g.root.yaw });
          const hips = pos.hips.clone();
          const pts = PROJ_POINTS.map((p) => cam.to(pos[p.joint].clone().sub(hips)));
          sideSticks(pts, '#ffffff', 4);
          labels.push('white = truth');
        }
        for (const r of runs) {
          const pose = sampleClip(r.AL, d.tMs - v.dets[0].tMs);
          const rep = reprojectFrame(pose.joints as never, pose.root, d.image, v.aspect, 0.5, ref);
          if (!Number.isFinite(rep.fit.s)) continue;
          const pr = Object.fromEntries(PROJ_POINTS.map((p, k) => [p.name, toPx(rep.fit.proj[k])]));
          for (const [a, b] of EDGES) line(svg, pr[a], pr[b], r.col, sw, r.col === '#ff2e88' ? `${sw * 2.5},${sw * 1.5}` : '');
          const nose = toPx(rep.fit.proj[0]);
          svg.push(`<circle cx="${nose[0]}" cy="${nose[1]}" r="${sw * 2.5}" fill="none" stroke="${r.col}" stroke-width="${sw}"/>`);
          labels.push(`${r.rt} ${fmt(mean(rep.errCm.filter((_, k) => rep.vis[k] >= 0.5)))} cm`);
          const { pos } = fkFull(pose.joints, { x: 0, y: 0, z: 0, yaw: pose.root.yaw });
          const pts = posePointsAt(pose.joints as never, pose.root.yaw).map((p) => p.sub(pos.hips));
          sideSticks(pts, r.col, 2.5);
        }
        const mpn = toPx(imagePoint(d.image[0], v.aspect));
        svg.push(`<circle cx="${mpn[0]}" cy="${mpn[1]}" r="${sw * 2.5}" fill="#00e5ff"/>`);
      }
      const over = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${svg.join('')}</svg>`);
      const crop = await sharp(await sharp(png).composite([{ input: over, left: 0, top: 0 }]).png().toBuffer()).extract(box).resize({ height: TH }).png().toBuffer();
      const cw = (await sharp(crop).metadata()).width!;
      const sidePanel = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SWD}" height="${TH}"><rect width="100%" height="100%" fill="#222"/>${side.join('')}<text x="${SWD - 6}" y="${TH - 8}" text-anchor="end" font-family="Helvetica" font-size="12" fill="#aaa">side: camera →</text></svg>`);
      const head = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${cw + SWD}" height="24"><rect width="100%" height="100%" fill="#000"/><text x="6" y="17" font-family="Helvetica" font-size="14" fill="#fff">${labels.join('  ·  ')}</text></svg>`);
      const tile = await sharp({ create: { width: cw + SWD, height: TH + 24, channels: 3, background: '#111' } })
        .composite([{ input: head, left: 0, top: 0 }, { input: crop, left: 0, top: 24 }, { input: sidePanel, left: cw, top: 24 }]).png().toBuffer();
      tiles.push(tile);
    }
    const metas = await Promise.all(tiles.map((t) => sharp(t).metadata()));
    const tw = Math.max(...metas.map((m) => m.width!));
    const cols = 3, rows = Math.ceil(tiles.length / cols), th = TH + 24;
    const out = await sharp({ create: { width: cols * tw, height: rows * th + 30, channels: 3, background: '#111' } })
      .composite([
        ...tiles.map((t, k) => ({ input: t, left: (k % cols) * tw, top: 30 + Math.floor(k / cols) * th })),
        { input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${cols * tw}" height="30"><text x="8" y="21" font-family="Helvetica" font-size="17" fill="#fff">${set.clip} — cyan: MediaPipe 2D · yellow: A+L, current retarget (bvh)${retarget !== 'bvh' ? ` · pink dashed: A+L, ${retarget}` : ''} · right panel: side view (white: truth)</text></svg>`), left: 0, top: 0 },
      ])
      .png().toBuffer();
    const name = set.clip.replace('gt:', 'gt_');
    writeFileSync(`${dir}/${name}.png`, out);
    console.log(`[overlay] ${dir}/${name}.png`);
  }
}

// ---------------- realism (free judges, A+L) ----------------
async function realism() {
  const rows: Record<string, unknown>[] = [];
  for (const vs of E2.VIDEOS) {
    const v = await E2.inputOf(vs);
    const AL = variantAL(v, motionOf(v), DEFAULT).clip;
    const tr = sampleTrace(AL, recommendedSampleCount(AL));
    const t1 = runHumanoidChecks(AL, tr);
    let v2: number | undefined;
    try { v2 = judgeRealismV2(AL).score; } catch { v2 = undefined; }
    const r = { clip: vs.name, realism: judgeRealism(AL).score, realismV2: v2, tier1: t1.filter((x) => x.pass).length / t1.length, hardFails: t1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).length, fails: t1.filter((x) => !x.pass).map((x) => x.name) };
    rows.push(r);
    console.log(`[realism ${retarget}] ${vs.name.padEnd(12)} v1 ${fmt(r.realism, 3)} v2 ${fmt(r.realismV2 ?? NaN, 3)} tier1 ${fmt(r.tier1, 2)} hard ${r.hardFails} ${r.fails.join(',')}`);
  }
  writeFileSync(`${RT}/realism-${retarget}.json`, JSON.stringify(rows, null, 1));
  const m = (k: string) => mean(rows.map((r) => r[k] as number));
  console.log(`[realism ${retarget}] mean v1 ${fmt(m('realism'), 3)} v2 ${fmt(m('realismV2'), 3)} tier1 ${fmt(m('tier1'), 2)} hard/clip ${fmt(m('hardFails'), 2)}`);
}

const main = { diag, gt, reproj, compare: async () => compare(), overlay, realism }[cmd as 'diag'];
if (!main) { console.log('usage: diag | gt | reproj | compare | overlay | realism [--retarget bvh|fit]'); process.exit(1); }
progress(`start ${cmd} --retarget ${retarget}`);
Promise.resolve().then(main).then(() => progress(`done ${cmd} --retarget ${retarget}`)).catch((e) => { console.error(e); progress(`FAILED ${cmd}: ${(e as Error).message}`); process.exit(1); });
void existsSync;
