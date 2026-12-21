// Stage 0 bake-off: image-based 3D pose models vs MediaPipe, offline, evaluation only (docs/video-guided-results/bakeoff.md).
// No default changes: candidates are converted to MediaPipe-format detections and scored with the existing metrics.
//
//   npx tsx scripts/videoguide-bakeoff.ts manifest            # frame lists (+ MediaPipe person boxes) -> out/bakeoff/manifest.json
//   (run the model runners: scripts/bakeoff/rtmw3d_run.py, scripts/bakeoff/vision3d.swift; see bakeoff.md)
//   npx tsx scripts/videoguide-bakeoff.ts convert             # raw model outputs -> out/bakeoff/dets/<model>/<seq>.json (FrameDet[])
//   npx tsx scripts/videoguide-bakeoff.ts gt                  # GT: direct 3D + through the retarget (D, A+L), per bone, depth sign
//   npx tsx scripts/videoguide-bakeoff.ts reproj              # Commons reprojection vs MediaPipe 2D (regression guard)
//   npx tsx scripts/videoguide-bakeoff.ts report              # -> out/bakeoff/report.md (+ report.json)
//   npx tsx scripts/videoguide-bakeoff.ts video jjburpee armylunge   # source | MediaPipe | candidates, front + side
//
// Inputs: GT renders + MediaPipe dets (scripts/videoguide-gt.ts), Commons frames + dets (scripts/videoguide-e2e.ts).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { Vector3 } from 'three';
import type { HumanoidClip, JointName } from '../src/humanoid/types.js';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import { BONE_DEFS, BONE_GROUPS, poseError } from '../src/humanoid/imagekeys/accuracy.js';
import { MP, fromMediaPipe, type BodyLandmarks, type MpLandmark } from '../src/humanoid/imagekeys/landmarks.js';
import { cleanTrack, type FrameDet } from '../src/humanoid/videoguide/track.js';
import { LIFTER_RAISE_RETARGET, LIFTER_RETARGET, RETARGET_LEGACY, RIG_LIFTER_RETARGET, VIDEO_RETARGET, variantAL, videoMotion, type RetargetConfig, type VideoInput } from '../src/humanoid/videoguide/pipeline.js';
import { VIDEO_LAYERS_DEFAULT, type VideoLayer } from '../src/humanoid/videoguide/layers.js';
import { PROJ_GROUPS, PROJ_POINTS, referenceScale, reprojectFrame } from '../src/humanoid/videoguide/reproject.js';
import { bootCI, fmt, fmtCI, mean } from './videoguide-lib.js';
import * as GTS from './videoguide-gt.js';
import * as E2 from './videoguide-e2e.js';

const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
export const BO = 'out/bakeoff';
/** Where gt.json / reproj.json / report.md / compare/ go (default BO; the Stage 2 lifter uses out/lifter/eval/<run>). */
const RES = val('--res', BO)!;
mkdirSync(RES, { recursive: true });
const progress = (s: string) => { const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${s}`; writeFileSync(`${BO}/PROGRESS.txt`, line + '\n', { flag: 'a' }); console.log(line); };
const LAYERS = [...VIDEO_LAYERS_DEFAULT] as VideoLayer[];
/** Candidate models (raw outputs under out/bakeoff/raw/<model>/<seq>.json). */
export const MODELS = (val('--models', 'rtmw3d,vision3d')!).split(',');

// ---------------- sequences ----------------
interface Seq { name: string; kind: 'gt' | 'commons'; input: () => Promise<VideoInput>; width: number; height: number; gt?: { take: string; view: string } }
export async function allSeqs(): Promise<Seq[]> {
  const out: Seq[] = [];
  for (const s of GTS.seqs()) out.push({ name: `gt_${s.seq}`, kind: 'gt', input: async () => GTS.inputOf(s), width: 480, height: 640, gt: { take: s.take.id, view: s.view } });
  for (const v of E2.VIDEOS) {
    const meta = await sharp(E2.framePath(v, 0)).metadata();
    out.push({ name: v.name, kind: 'commons', input: () => E2.inputOf(v), width: meta.width!, height: meta.height! });
  }
  const only = val('--seqs')?.split(','); // (not --only: scripts/videoguide-gt.ts reads that flag itself)
  return out.filter((s) => !only || only.includes(s.name));
}

async function manifest() {
  const rows = [];
  for (const s of await allSeqs()) {
    const v = await s.input();
    const mpBox = v.dets.map((d) => {
      if (!d.image) return null;
      const xs = d.image.map((l) => l.x * s.width), ys = d.image.map((l) => l.y * s.height);
      return [Math.max(0, Math.min(...xs)), Math.max(0, Math.min(...ys)), Math.min(s.width, Math.max(...xs)), Math.min(s.height, Math.max(...ys))];
    });
    rows.push({ name: s.name, kind: s.kind, width: s.width, height: s.height, files: v.files.map((f) => `${process.cwd()}/${f}`), times: v.dets.map((d) => d.tMs), mpBox });
  }
  writeFileSync(`${BO}/manifest.json`, JSON.stringify(rows));
  progress(`manifest: ${rows.length} sequences, ${rows.reduce((a, r) => a + r.files.length, 0)} frames`);
}

// ---------------- convert: raw model outputs -> MediaPipe-format detections ----------------
// MediaPipe world convention: metres, origin at the hip centre, +x image right, +y down, +z away from the camera.
// Image: normalized [0, 1], origin top-left. Points a model does not have are synthesized (convertVision).
type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const mid3 = (a: V3, b: V3): V3 => mul(add(a, b), 0.5);
const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return mul(a, 1 / l); };
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** COCO-WholeBody (133) index for each MediaPipe (33) landmark. Hands: MCP joints (index 5, pinky 17), thumb tip. */
const WB_FOR_MP = [0, 1, 1, 1, 2, 2, 2, 3, 4, 23 + 54, 23 + 48, 5, 6, 7, 8, 9, 10, 91 + 17, 112 + 17, 91 + 5, 112 + 5, 91 + 4, 112 + 4, 11, 12, 13, 14, 15, 16, 19, 22, 17, 20];
const RTM_Z_RANGE = 2.1744869, RTM_Z_HALF = 144; // MMPose SimCC3DLabel: input_size z = 288 -> half = 144 bins (x split ratio 2 already removed)

interface RtmFrame { box: number[]; boxSrc: string; center: number[]; scale: number[]; k: V3[]; s: number[] }
/** Bones (MediaPipe indices) for the RTMW3D metric-scale fit. */
const FIT_BONES: Array<[number, number]> = [[11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28], [11, 12], [23, 24], [11, 23], [12, 24]];

/** RTMW3D 3D in "crop units" (x, y crop px / 384, z metres), MediaPipe order. */
function rtmPoints(f: RtmFrame): V3[] {
  return WB_FOR_MP.map((j) => [f.k[j][0] / 384, f.k[j][1] / 384, (f.k[j][2] / RTM_Z_HALF - 1) * RTM_Z_RANGE]);
}
/**
 * Metres per crop unit for x and y: RTMW3D predicts x, y in crop pixels and z in metres, so the two are joined by one
 * scale. Fitted per clip without ground truth: the scale that keeps the 12 limb/width bone lengths most constant over
 * the clip (a wrong scale makes a bone's length depend on how foreshortened it is).
 */
export function fitRtmScale(frames: Array<RtmFrame | null>): { K: number; cv: number } {
  const pts = frames.filter((f): f is RtmFrame => !!f).map((f) => ({ p: rtmPoints(f), s: WB_FOR_MP.map((j) => f.s[j]) }));
  let best = { K: NaN, cv: Infinity };
  for (let K = 0.4; K <= 5.0001; K += 0.02) {
    let cv = 0;
    for (const [a, b] of FIT_BONES) {
      const ls = pts.filter((x) => x.s[a] >= 0.3 && x.s[b] >= 0.3).map(({ p }) => Math.hypot((p[a][0] - p[b][0]) * K, (p[a][1] - p[b][1]) * K, p[a][2] - p[b][2]));
      if (ls.length < 5) continue;
      const m = mean(ls);
      cv += Math.sqrt(mean(ls.map((l) => (l - m) ** 2))) / m;
    }
    if (cv < best.cv) best = { K, cv };
  }
  return best;
}

/**
 * The x/y scale used (metres per crop height). The per-clip fit above is unstable (it often runs to the 5.0 bound,
 * where depth noise is flattened away), so one fixed value is used: 2.6, the median of the fits that did not hit a
 * bound. Sensitivity (GT direct mean): see bakeoff.md; --rtm-k overrides.
 */
const RTM_K = 2.6;

/** RTMW3D score -> visibility. Its SimCC confidences sit lower than MediaPipe's visibility; 0.3 is RTMPose's usual keypoint threshold. */
const rtmVis = (s: number) => (s >= 0.3 ? 0.95 : 0.3);

function convertRtm(raw: { frames: RtmFrame[] }, W: number, H: number, K: number): FrameDet[] {
  return raw.frames.map((f, i) => {
    if (!f) return { tMs: i, world: null, image: null };
    const p = rtmPoints(f).map((q) => [q[0] * K, q[1] * K, q[2]] as V3);
    const hip = mid3(p[23], p[24]);
    const vis = WB_FOR_MP.map((j) => rtmVis(f.s[j]));
    const world = p.map((q, k) => ({ x: q[0] - hip[0], y: q[1] - hip[1], z: q[2] - hip[2], visibility: vis[k] }));
    const image = WB_FOR_MP.map((j, k) => {
      const u = (f.k[j][0] / 288) * f.scale[0] + f.center[0] - 0.5 * f.scale[0];
      const v = (f.k[j][1] / 384) * f.scale[1] + f.center[1] - 0.5 * f.scale[1];
      return { x: u / W, y: v / H, z: 0, visibility: vis[k] };
    });
    return { tMs: i, world, image };
  });
}

interface VisJoint { pos: V3; cam?: V3; img?: [number, number]; m?: number[] }
interface VisFrame { j: Record<string, VisJoint>; height: number; camOrigin: number[] }
/**
 * Apple model space (root-aligned: it turns and tilts with the pelvis) -> camera frame (x right, y up, z toward the
 * camera): camOrigin's rotation, applied as is. Checked on 4 GT sequences against its transpose and against no rotation
 * (direct error 15.4/12.5/16.1/26.0 vs 30.3/14.7/26.6/34.5 vs 19.5/11.7/16.2/34.8 deg on jj/walk/walk34/bow).
 */
function visCam(f: VisFrame, p: V3): V3 {
  const m = f.camOrigin; // column-major 4x4
  return [m[0] * p[0] + m[4] * p[1] + m[8] * p[2], m[1] * p[0] + m[5] * p[1] + m[9] * p[2], m[2] * p[0] + m[6] * p[1] + m[10] * p[2]];
}
/**
 * Apple Vision's 17 joints -> 33 MediaPipe landmarks. Real: shoulders, elbows, wrists, hips, knees, ankles. Synthesized
 * (Vision has no face or feet points and identity joint rotations): head centre and up axis from centerHead/topHead,
 * facing from the shoulders and hips -> nose (10 cm ahead, 5 deg below the ear line, our rest geometry) and ears
 * (+-7.5 cm); hands 8 cm past the wrist along the forearm; heels and toes from the ankle and the facing.
 */
function convertVision(raw: { frames: Array<VisFrame | null> }, aspect: number): FrameDet[] {
  return raw.frames.map((f, i) => {
    const need = ['centerHead', 'topHead', 'leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist', 'leftHip', 'rightHip', 'leftKnee', 'rightKnee', 'leftAnkle', 'rightAnkle'];
    if (!f || need.some((n) => !f.j[n])) return { tMs: i, world: null, image: null };
    const c = (n: string) => visCam(f, f.j[n].pos); // ours: x right, y up, z toward camera
    const J = Object.fromEntries(need.map((n) => [n, c(n)])) as Record<string, V3>;
    const up: V3 = norm(sub(J.topHead, J.centerHead));
    const left = norm(add(sub(J.leftShoulder, J.rightShoulder), sub(J.leftHip, J.rightHip)));
    const fwd = norm(cross(left, [0, 1, 0])); // person's forward (horizontal): left x up
    let hf = sub(fwd, mul(up, dot(fwd, up))); hf = norm(hf);
    const hl = norm(cross(up, hf));
    const e5 = Math.sin((5 * Math.PI) / 180);
    const nose = add(J.centerHead, add(mul(hf, 0.1), mul(up, -0.1 * e5)));
    const lEar = add(J.centerHead, mul(hl, 0.075)), rEar = add(J.centerHead, mul(hl, -0.075));
    const hand = (w: V3, e: V3) => add(w, mul(norm(sub(w, e)), 0.08));
    const heel = (a: V3) => add(a, add(mul(fwd, -0.05), [0, -0.05, 0]));
    const toe = (a: V3) => add(a, add(mul(fwd, 0.14), [0, -0.06, 0]));
    const lH = hand(J.leftWrist, J.leftElbow), rH = hand(J.rightWrist, J.rightElbow);
    const P: V3[] = new Array(33);
    P[0] = nose; P[1] = P[2] = P[3] = add(mid3(nose, lEar), mul(up, 0.02)); P[4] = P[5] = P[6] = add(mid3(nose, rEar), mul(up, 0.02));
    P[7] = lEar; P[8] = rEar; P[9] = add(nose, add(mul(hl, 0.025), mul(up, -0.04))); P[10] = add(nose, add(mul(hl, -0.025), mul(up, -0.04)));
    P[11] = J.leftShoulder; P[12] = J.rightShoulder; P[13] = J.leftElbow; P[14] = J.rightElbow; P[15] = J.leftWrist; P[16] = J.rightWrist;
    P[17] = P[19] = P[21] = lH; P[18] = P[20] = P[22] = rH;
    P[23] = J.leftHip; P[24] = J.rightHip; P[25] = J.leftKnee; P[26] = J.rightKnee; P[27] = J.leftAnkle; P[28] = J.rightAnkle;
    P[29] = heel(J.leftAnkle); P[30] = heel(J.rightAnkle); P[31] = toe(J.leftAnkle); P[32] = toe(J.rightAnkle);
    const hip = mid3(J.leftHip, J.rightHip);
    const REAL = new Set([11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]);
    const world = P.map((q) => ({ x: q[0] - hip[0], y: -(q[1] - hip[1]), z: -(q[2] - hip[2]), visibility: 0.95 }));
    // image: Vision's own 2D for real joints (origin bottom-left -> top-left); synthesized points through a per-frame
    // weak-perspective fit of the camera-frame 3D to those 2D points
    const IMG: Record<number, string> = { 11: 'leftShoulder', 12: 'rightShoulder', 13: 'leftElbow', 14: 'rightElbow', 15: 'leftWrist', 16: 'rightWrist', 23: 'leftHip', 24: 'rightHip', 25: 'leftKnee', 26: 'rightKnee', 27: 'leftAnkle', 28: 'rightAnkle' };
    const known = Object.entries(IMG).filter(([, n]) => f.j[n].img).map(([k, n]) => ({ k: Number(k), u: f.j[n].img![0] * aspect, v: f.j[n].img![1] }));
    const fitPts = known.map(({ k }) => P[k]);
    let sx = 0, sy = 0, su = 0, sv = 0;
    known.forEach(({ u, v }, i) => { sx += fitPts[i][0]; sy += fitPts[i][1]; su += u; sv += v; });
    const n = known.length || 1; sx /= n; sy /= n; su /= n; sv /= n;
    let num = 0, den = 0;
    known.forEach(({ u, v }, i) => { const ax = fitPts[i][0] - sx, ay = fitPts[i][1] - sy; num += ax * (u - su) + ay * (v - sv); den += ax * ax + ay * ay; });
    const s = den > 0 ? num / den : 1;
    const image = P.map((q, k) => {
      const nm = IMG[k];
      if (nm && f.j[nm].img) return { x: f.j[nm].img![0], y: 1 - f.j[nm].img![1], z: 0, visibility: 0.95 };
      return { x: (s * (q[0] - sx) + su) / aspect, y: 1 - (s * (q[1] - sy) + sv), z: 0, visibility: REAL.has(k) ? 0.95 : 0.9 };
    });
    return { tMs: i, world, image };
  });
}

const detsPath = (model: string, seq: string) => `${BO}/dets/${model}/${seq}.json`;

async function convert() {
  const scales: Record<string, unknown>[] = [];
  for (const s of await allSeqs()) {
    const v = await s.input();
    for (const model of MODELS) {
      const rp = `${BO}/raw/${model}/${s.name}.json`;
      if (!existsSync(rp)) { console.log(`[convert] ${model} ${s.name}: no raw output`); continue; }
      const raw = JSON.parse(readFileSync(rp, 'utf8'));
      let dets: FrameDet[];
      if (model === 'rtmw3d') {
        const fit = fitRtmScale(raw.frames);
        const K = Number(val('--rtm-k', String(RTM_K)));
        scales.push({ seq: s.name, ...fit, used: K });
        dets = convertRtm(raw, s.width, s.height, K);
      } else if (model === 'vision3d') dets = convertVision(raw, s.width / s.height);
      else throw new Error(`unknown model ${model}`);
      if (dets.length !== v.dets.length) throw new Error(`${model} ${s.name}: ${dets.length} frames vs ${v.dets.length}`);
      dets = dets.map((d, i) => ({ ...d, tMs: v.dets[i].tMs }));
      mkdirSync(`${BO}/dets/${model}`, { recursive: true });
      writeFileSync(detsPath(model, s.name), JSON.stringify(dets));
    }
  }
  writeFileSync(`${BO}/rtmw3d-scale.json`, JSON.stringify(scales, null, 1));
  const ks = scales.map((x) => x.K as number);
  progress(`convert: ${MODELS.join(',')}; RTMW3D K used ${val('--rtm-k', String(RTM_K))}; per-clip bone-constancy fit ${fmt(mean(ks), 2)} m/crop-height (range ${fmt(Math.min(...ks), 2)}-${fmt(Math.max(...ks), 2)})`);
}

/** A model's detections for a sequence ('mediapipe' = the existing ones). */
export async function inputFor(model: string, s: Seq): Promise<VideoInput | undefined> {
  const v = await s.input();
  if (model === 'mediapipe') return v;
  if (!existsSync(detsPath(model, s.name))) return undefined;
  return { ...v, dets: JSON.parse(readFileSync(detsPath(model, s.name), 'utf8')) as FrameDet[] };
}

// ---------------- GT ----------------
/** Camera basis (world) of a GT render view (same as scripts/videoguide-retarget.ts). */
function camBasis(view: string) {
  const az = (view === 'front' ? 0 : view === 'side' ? -90 : -35) * (Math.PI / 180);
  const elev = view === 'side' ? 0.05 : 0.12;
  const z = new Vector3(Math.sin(az), elev, Math.cos(az)).normalize();
  const x = new Vector3(0, 1, 0).cross(z).normalize();
  const y = new Vector3().crossVectors(z, x);
  return { to: (v: Vector3) => new Vector3(v.dot(x), v.dot(y), v.dot(z)) };
}
function worldDirs(joints: Record<JointName, [number, number, number]>, yaw: number): Vector3[] {
  const { pos, rot } = fkFull(joints, { x: 0, y: 0, z: 0, yaw });
  return BONE_DEFS.map((b) => (b.to === 'head_up' ? new Vector3(0, 1, 0).applyQuaternion(rot.head) : pos[b.to].clone().sub(pos[b.from]).normalize()));
}
/** Landmark bone directions in the camera frame (same as scripts/videoguide-retarget.ts diag: head up from ears + nose). */
function landmarkDirs(l: BodyLandmarks): Vector3[] {
  const mid = (a: Vector3, b: Vector3) => a.clone().add(b).multiplyScalar(0.5);
  const d = (a: Vector3, b: Vector3) => b.clone().sub(a).normalize();
  const pel = mid(l.lHip, l.rHip), neck = mid(l.lShoulder, l.rShoulder), ear = mid(l.lEar, l.rEar);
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
const ang = (a: Vector3, b: Vector3) => (Math.acos(Math.max(-1, Math.min(1, a.dot(b) / (a.length() * b.length() || 1)))) * 180) / Math.PI;
const elevDeg = (v: Vector3) => (Math.asin(Math.max(-1, Math.min(1, v.z / (v.length() || 1)))) * 180) / Math.PI;

const RTS_ALL: Record<string, RetargetConfig> = { legacy: RETARGET_LEGACY, default: VIDEO_RETARGET, lifter: LIFTER_RETARGET, raise: LIFTER_RAISE_RETARGET };
const RTS: Record<string, RetargetConfig> = Object.fromEntries(val('--rts', 'legacy,default')!.split(',').map((k) => [k, RTS_ALL[k]]));
/** Per (model, seq, method): per-group mean error, depth-sign-wrong rate, depth error. */
interface GtRow { model: string; seq: string; view: string; method: string; mean: number; group: Record<string, number>; flip: Record<string, number>; dep: Record<string, number>; flipAll: number }

function summarize(model: string, seq: string, view: string, method: string, errs: Record<string, number[]>, flips: Record<string, number[]>, deps: Record<string, number[]>): GtRow {
  const g = (src: Record<string, number[]>) => Object.fromEntries(BONE_GROUPS.map((G) => [G, mean(BONE_DEFS.filter((b) => b.group === G).flatMap((b) => src[b.name] ?? []))]));
  return { model, seq, view, method, mean: mean(BONE_DEFS.map((b) => mean(errs[b.name]))), group: g(errs), flip: g(flips), dep: g(deps), flipAll: mean(BONE_DEFS.flatMap((b) => flips[b.name] ?? [])) };
}

async function gt() {
  const rows: GtRow[] = [];
  const models = ['mediapipe', ...MODELS];
  for (const s of (await allSeqs()).filter((x) => x.kind === 'gt')) {
    const gtc = GTS.loadTake(s.gt!.take);
    const cam = camBasis(s.gt!.view);
    for (const model of models) {
      const v = await inputFor(model, s);
      if (!v) continue;
      const times = v.dets.map((d) => d.tMs);
      const truth = times.map((t) => { const tr = sampleClip(gtc, t); return { tr, T: worldDirs(tr.joints as never, tr.root.yaw).map(cam.to) }; });
      const acc = () => Object.fromEntries(BONE_DEFS.map((b) => [b.name, [] as number[]])) as Record<string, number[]>;
      const score = (E: Vector3[], i: number, e: Record<string, number[]>, fl: Record<string, number[]>, dp: Record<string, number[]>) => {
        const T = truth[i].T;
        BONE_DEFS.forEach((b, k) => {
          e[b.name].push(ang(E[k], T[k]));
          dp[b.name].push(Math.abs(elevDeg(E[k]) - elevDeg(T[k])));
          if (Math.abs(T[k].z) > 0.35) fl[b.name].push(Math.sign(E[k].z) !== Math.sign(T[k].z) ? 1 : 0);
        });
      };
      // direct: the model's own 3D landmarks (front/back choice of the track, no smoothing), camera frame
      {
        const track = cleanTrack(v.dets, { ...v.track, smoothMs: 0 });
        const e = acc(), fl = acc(), dp = acc();
        track.forEach((f, i) => score(landmarkDirs(f.landmarks), i, e, fl, dp));
        rows.push(summarize(model, s.name, s.gt!.view, 'direct', e, fl, dp));
      }
      // through the retarget: D (every frame) and A+L (keys + layers), body-frame poseError like scripts/videoguide-retarget.ts gt
      for (const [rtName, rt] of Object.entries(RTS)) {
        const vi = { ...v, retarget: rt };
        const motion = videoMotion(vi);
        const e = acc(), fl = acc(), dp = acc();
        const eb = acc();
        motion.frames.forEach((f, i) => {
          score(worldDirs(f.joints as never, f.root.yaw), i, e, fl, dp);
          const pe = poseError({ joints: truth[i].tr.joints, root: truth[i].tr.root }, { joints: f.joints, root: f.root });
          for (const b of BONE_DEFS) eb[b.name].push(pe.perBone[b.name]);
        });
        rows.push({ ...summarize(model, s.name, s.gt!.view, `D/${rtName}`, eb, fl, dp) });
        const AL = variantAL(vi, motion, LAYERS).clip;
        const ea = acc();
        times.forEach((t, i) => { const b = sampleClip(AL, t - times[0]); const pe = poseError({ joints: truth[i].tr.joints, root: truth[i].tr.root }, { joints: b.joints, root: b.root }); for (const bd of BONE_DEFS) ea[bd.name].push(pe.perBone[bd.name]); });
        rows.push(summarize(model, s.name, s.gt!.view, `A+L/${rtName}`, ea, {}, {}));
      }
      const r = rows.filter((x) => x.model === model && x.seq === s.name);
      console.log(`[gt] ${s.name.padEnd(42)} ${model.padEnd(10)} ${r.map((x) => `${x.method} ${fmt(x.mean)}`).join('  ')}  flip(direct) ${fmt(r[0].flipAll * 100, 0)}%`);
    }
  }
  writeFileSync(`${RES}/gt.json`, JSON.stringify(rows));
  progress(`gt: ${rows.length} rows`);
}

// ---------------- Commons reprojection (regression guard) ----------------
interface RpRow { model: string; clip: string; method: string; mean: number; perGroup: Record<string, number>; frames: number }
function reprojOf(model: string, clip: string, method: string, poseAt: (i: number) => { joints: never; root: { yaw: number } } | undefined, dets: FrameDet[], aspect: number): RpRow {
  // target: MediaPipe's 2D image landmarks for every model (the common reference); scale: MediaPipe's world-to-image fit
  const per: Record<string, number[]> = Object.fromEntries(PROJ_POINTS.map((p) => [p.name, []]));
  const all: number[] = [];
  let frames = 0;
  const errAt = (pitch: number, stride: number) => {
    const xs: number[] = [];
    for (let i = 0; i < dets.length; i += stride) {
      const d = dets[i]; const p = d.image && d.world ? poseAt(i) : undefined;
      if (!p) continue;
      const r = reprojectFrame(p.joints, p.root, d.image!, aspect, 0.5, referenceScale(d.world!, d.image!, aspect), pitch);
      if (Number.isFinite(r.fit.s)) r.errCm.forEach((e, k) => { if (r.vis[k] >= 0.5) xs.push(e); });
    }
    return mean(xs);
  };
  let pitch = 0, best = Infinity;
  for (let a = -30; a <= 30; a += 2.5) { const e = errAt(a, 3); if (e < best) (best = e), (pitch = a); }
  dets.forEach((d, i) => {
    if (!d.image || !d.world) return;
    const p = poseAt(i);
    if (!p) return;
    const ref = referenceScale(d.world, d.image, aspect);
    if (!Number.isFinite(ref)) return;
    const r = reprojectFrame(p.joints, p.root, d.image, aspect, 0.5, ref, pitch);
    frames++;
    r.vis.forEach((x, k) => { if (x >= 0.5) { const e = Number.isFinite(r.fit.s) ? r.errCm[k] : 100; per[PROJ_POINTS[k].name].push(e); all.push(e); } });
  });
  return { model, clip, method, mean: mean(all), perGroup: Object.fromEntries(Object.entries(PROJ_GROUPS).map(([g, ns]) => [g, mean(ns.flatMap((n) => per[n]))])), frames };
}

async function reproj() {
  const rows: RpRow[] = [];
  for (const s of (await allSeqs()).filter((x) => x.kind === 'commons')) {
    const mp = await s.input();
    for (const model of ['mediapipe', ...MODELS]) {
      const v = await inputFor(model, s);
      if (!v) continue;
      for (const [rtName, rt] of Object.entries(RTS)) {
        const vi = { ...v, retarget: rt };
        const motion = videoMotion(vi);
        const AL = variantAL(vi, motion, LAYERS).clip;
        const t0 = v.dets[0].tMs;
        rows.push(reprojOf(model, s.name, `D/${rtName}`, (i) => motion.frames[i] as never, mp.dets, mp.aspect));
        rows.push(reprojOf(model, s.name, `A+L/${rtName}`, (i) => sampleClip(AL, mp.dets[i].tMs - t0) as never, mp.dets, mp.aspect));
      }
      console.log(`[reproj] ${s.name.padEnd(12)} ${model.padEnd(10)} ${rows.filter((r) => r.model === model && r.clip === s.name).map((r) => `${r.method} ${fmt(r.mean)}`).join('  ')}`);
    }
  }
  writeFileSync(`${RES}/reproj.json`, JSON.stringify(rows));
  progress(`reproj: ${rows.length} rows`);
}

// ---------------- report ----------------
function report() {
  const G = JSON.parse(readFileSync(`${RES}/gt.json`, 'utf8')) as GtRow[];
  const models = [...new Set(G.map((r) => r.model))];
  const methods = ['direct', 'D/legacy', 'D/default', 'D/lifter', 'D/raise', 'A+L/legacy', 'A+L/default', 'A+L/lifter', 'A+L/raise'].filter((me) => G.some((r) => r.method === me));
  const L: string[] = ['# Stage 0 bake-off: aggregate numbers', '', `Generated by \`scripts/videoguide-bakeoff.ts report\`. GT: ${new Set(G.map((r) => r.seq)).size} CMU sequences rendered on our mannequin (front + three-quarter).`, ''];
  const noHead = (r: GtRow) => mean(BONE_GROUPS.filter((g) => g !== 'head').map((g) => r.group[g]));
  L.push('## GT: mean bone error (deg) per group', '', `| model | method | mean | mean w/o head | ${BONE_GROUPS.join(' | ')} |`, `|---|---|---|---|${BONE_GROUPS.map(() => '---').join('|')}|`);
  for (const me of methods) for (const m of models) {
    const rs = G.filter((r) => r.model === m && r.method === me);
    if (!rs.length) continue;
    L.push(`| ${m} | ${me} | ${fmt(mean(rs.map((r) => r.mean)))} | ${fmt(mean(rs.map(noHead)))} | ${BONE_GROUPS.map((g) => fmt(mean(rs.map((r) => r.group[g])))).join(' | ')} |`);
  }
  L.push('', '## GT: depth sign wrong (% of frames where the true bone points > 20 deg toward / away from the camera)', '', `| model | method | all | ${BONE_GROUPS.join(' | ')} |`, `|---|---|---|${BONE_GROUPS.map(() => '---').join('|')}|`);
  for (const me of methods.filter((x) => !x.startsWith('A+L'))) for (const m of models) {
    const rs = G.filter((r) => r.model === m && r.method === me);
    if (!rs.length) continue;
    L.push(`| ${m} | ${me} | ${fmt(mean(rs.map((r) => r.flipAll)) * 100, 0)} | ${BONE_GROUPS.map((g) => fmt(mean(rs.map((r) => r.flip[g])) * 100, 0)).join(' | ')} |`);
  }
  L.push('', '## GT: paired difference vs MediaPipe (per sequence; 95% bootstrap CI; negative = better than MediaPipe)', '', `| model | method | Δ mean [CI] | ${BONE_GROUPS.map((g) => `Δ ${g}`).join(' | ')} | Δ depth-sign-wrong (pp) [CI] |`, `|---|---|---|${BONE_GROUPS.map(() => '---').join('|')}|---|`);
  for (const me of methods) for (const m of models.filter((x) => x !== 'mediapipe')) {
    const pairs = G.filter((r) => r.model === m && r.method === me).map((r) => [r, G.find((x) => x.model === 'mediapipe' && x.method === me && x.seq === r.seq)!] as const).filter(([, b]) => b);
    if (!pairs.length) continue;
    const d = (f: (r: GtRow) => number) => pairs.map(([a, b]) => f(a) - f(b));
    const df = d((r) => r.flipAll * 100);
    L.push(`| ${m} | ${me} | ${fmt(mean(d((r) => r.mean)))} ${fmtCI(bootCI(d((r) => r.mean)))} | ${BONE_GROUPS.map((g) => `${fmt(mean(d((r) => r.group[g])))} ${fmtCI(bootCI(d((r) => r.group[g])))}`).join(' | ')} | ${me.startsWith('A+L') ? '–' : `${fmt(mean(df), 1)} ${fmtCI(bootCI(df), 1)}`} |`);
  }
  L.push('', '## GT by view (direct, mean deg / depth sign wrong %)', '', `| model | front | front34 |`, '|---|---|---|');
  for (const m of models) L.push(`| ${m} | ${['front', 'front34'].map((vw) => { const rs = G.filter((r) => r.model === m && r.method === 'direct' && r.view === vw); return `${fmt(mean(rs.map((r) => r.mean)))} / ${fmt(mean(rs.map((r) => r.flipAll)) * 100, 0)}%`; }).join(' | ')} |`);
  L.push('', '## GT per sequence (direct mean deg)', '', `| seq | ${models.join(' | ')} |`, `|---|${models.map(() => '---').join('|')}|`);
  for (const seq of [...new Set(G.map((r) => r.seq))]) L.push(`| ${seq.replace('gt_', '')} | ${models.map((m) => fmt(G.find((r) => r.model === m && r.seq === seq && r.method === 'direct')?.mean ?? NaN)).join(' | ')} |`);
  if (existsSync(`${RES}/reproj.json`)) {
    const R = JSON.parse(readFileSync(`${RES}/reproj.json`, 'utf8')) as RpRow[];
    const clips = [...new Set(R.map((r) => r.clip))];
    const rpm = ['D/legacy', 'D/default', 'A+L/default', 'D/lifter', 'A+L/lifter'].filter((me) => R.some((r) => r.method === me));
    const cols = models.flatMap((m) => rpm.filter((me) => R.some((r) => r.model === m && r.method === me)).map((me) => [m, me] as const));
    L.push('', '## Commons reprojection (cm on the mannequin; target = MediaPipe 2D for every model; one camera pitch per clip)', '', `| clip | ${cols.map(([m, me]) => `${m} ${me}`).join(' | ')} |`, `|---|${cols.map(() => '---').join('|')}|`);
    for (const c of clips) L.push(`| ${c} | ${cols.map(([m, me]) => fmt(R.find((r) => r.clip === c && r.model === m && r.method === me)?.mean ?? NaN)).join(' | ')} |`);
    L.push(`| **mean** | ${cols.map(([m, me]) => fmt(mean(R.filter((r) => r.model === m && r.method === me).map((r) => r.mean)))).join(' | ')} |`);
    L.push('', '| model | method | Δ vs MediaPipe, cm [CI] |', '|---|---|---|');
    for (const m of models.filter((x) => x !== 'mediapipe')) for (const me of rpm) {
      const d = clips.map((c) => (R.find((r) => r.clip === c && r.model === m && r.method === me)?.mean ?? NaN) - (R.find((r) => r.clip === c && r.model === 'mediapipe' && r.method === me)?.mean ?? NaN));
      L.push(`| ${m} | ${me} | ${fmt(mean(d))} ${fmtCI(bootCI(d))} |`);
    }
  }
  writeFileSync(`${RES}/report.md`, L.join('\n') + '\n');
  console.log(L.join('\n'));
}


// ---------------- comparison video + stills ----------------
const LABEL: Record<string, string> = { mediapipe: 'MediaPipe (current)', rtmw3d: 'RTMW3D-x', vision3d: 'Apple Vision 3D', 'rig-lifter': 'Our lifter (rig-lifter)' };
async function video() {
  const { execFileSync } = await import('node:child_process');
  const { rmSync } = await import('node:fs');
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const names = argv.slice(1).filter((a, i, xs) => !a.startsWith('--') && !['--models', '--seqs', '--res'].includes(xs[i - 1] ?? ''));
  const cap = await createCapturer();
  const H = 400, W = 300, HEAD = 48, FOOT = 30;
  const models = ['mediapipe', ...MODELS];
  const svgText = (w: number, h: number, text: string, size: number, fill = '#f4f1ec') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#1c2128"/><text x="${w / 2}" y="${h / 2 + size * 0.35}" text-anchor="middle" font-family="Helvetica" font-size="${size}" font-weight="700" fill="${fill}">${text.replace(/&/g, '&amp;')}</text></svg>`);
  try {
    for (const s of (await allSeqs()).filter((x) => names.includes(x.name))) {
      const base = await s.input();
      const times = base.dets.map((d) => d.tMs);
      const fps = Math.round(1000 / ((times[times.length - 1] - times[0]) / (times.length - 1)));
      const SW = Math.round(H * base.aspect);
      const rendered: Array<{ front: Buffer[]; side: Buffer[] }> = [];
      for (const m of models) {
        const v = (await inputFor(m, s))!;
        const vi = { ...v, retarget: m === 'rig-lifter' ? RIG_LIFTER_RETARGET : VIDEO_RETARGET }; // each model's product path
        const c = variantAL(vi, videoMotion(vi), LAYERS).clip;
        const ts = times.map((t) => Math.min(Math.max(0, t - times[0]), c.durationMs));
        rendered.push({ front: await cap.frames(c, ts, { view: 'front', width: W, height: H, follow: true }), side: await cap.frames(c, ts, { view: 'side', width: W, height: H, follow: true }) });
      }
      const FW = SW + models.length * W, FH = HEAD + 2 * H + FOOT;
      const header = await Promise.all(['Source video', ...models.map((m) => LABEL[m] ?? m)].map((l, c) => sharp(svgText(c ? W : SW, HEAD, l, 20)).png().toBuffer()));
      const foot = await sharp(svgText(FW, FOOT, 'A+L clips through the video retarget (our lifter: its opt-in retarget, D/raise); top: front view, bottom: side view.', 13, '#b8c0cc')).png().toBuffer();
      const frame = async (i: number) => {
        const comps: Array<{ input: Buffer; left: number; top: number }> = header.map((b, c) => ({ input: b, left: c ? SW + (c - 1) * W : 0, top: 0 }));
        comps.push({ input: await sharp(readFileSync(base.files[i])).resize(SW, H, { fit: 'contain', background: '#ffffff' }).png().toBuffer(), left: 0, top: HEAD });
        comps.push({ input: await sharp(svgText(SW, H, 'side view →', 20, '#b8c0cc')).png().toBuffer(), left: 0, top: HEAD + H });
        rendered.forEach((r, c) => { comps.push({ input: r.front[i], left: SW + c * W, top: HEAD }, { input: r.side[i], left: SW + c * W, top: HEAD + H }); });
        comps.push({ input: foot, left: 0, top: HEAD + 2 * H });
        return sharp({ create: { width: FW, height: FH, channels: 3, background: '#1c2128' } }).composite(comps).png().toBuffer();
      };
      const dir = `${RES}/compare/${s.name}-frames`;
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < times.length; i++) writeFileSync(`${dir}/${String(i).padStart(5, '0')}.png`, await frame(i));
      const out = `${RES}/compare/${s.name}.mp4`;
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', `${dir}/%05d.png`, '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', out]);
      // stills: 4 frames spread over the clip
      const picks = [0.15, 0.4, 0.65, 0.9].map((q) => Math.round(q * (times.length - 1)));
      for (const i of picks) writeFileSync(`${RES}/compare/${s.name}-f${i}.png`, readFileSync(`${dir}/${String(i).padStart(5, '0')}.png`));
      rmSync(dir, { recursive: true, force: true });
      progress(`video: ${out} (+ stills f${picks.join(',f')})`);
    }
  } finally {
    await cap.close();
  }
}

// ---------------- 2D agreement + own-2D reprojection (why a model's Commons reprojection differs) ----------------
async function agree() {
  const L = ['| clip | model | frames with a pose | 2D vs MediaPipe 2D (cm) | D/default reprojection vs own 2D (cm) | vs MediaPipe 2D (cm) |', '|---|---|---|---|---|---|'];
  for (const s of (await allSeqs()).filter((x) => x.kind === 'commons')) {
    const mp = await s.input();
    for (const model of MODELS) {
      const v = await inputFor(model, s);
      if (!v) continue;
      const ds: number[] = [];
      v.dets.forEach((d, i) => {
        const m = mp.dets[i];
        if (!d.image || !m.image || !m.world) return;
        const ref = referenceScale(m.world, m.image, mp.aspect);
        for (const p of PROJ_POINTS) if ((m.image[p.mp].visibility ?? 1) >= 0.5 && p.name !== 'nose') ds.push((Math.hypot((d.image[p.mp].x - m.image[p.mp].x) * mp.aspect, d.image[p.mp].y - m.image[p.mp].y) / ref) * 100);
      });
      const motion = videoMotion({ ...v, retarget: VIDEO_RETARGET });
      // own 2D target, MediaPipe's scale for the cm unit (own world -> scale: use MediaPipe's for comparability)
      const own = v.dets.map((d, i) => ({ ...d, world: mp.dets[i].world, image: d.image && mp.dets[i].image ? d.image.map((l, k) => ({ ...l, visibility: (mp.dets[i].image![k].visibility ?? 1) >= 0.5 ? 0.95 : 0 })) : null }));
      const r1 = reprojOf(model, s.name, 'own', (i) => motion.frames[i] as never, own, mp.aspect);
      const r2 = reprojOf(model, s.name, 'mp', (i) => motion.frames[i] as never, mp.dets, mp.aspect);
      L.push(`| ${s.name} | ${model} | ${v.dets.filter((d) => d.world).length}/${v.dets.length} | ${fmt(mean(ds))} | ${fmt(r1.mean)} | ${fmt(r2.mean)} |`);
    }
  }
  writeFileSync(`${RES}/agree.md`, L.join('\n') + '\n');
  console.log(L.join('\n'));
}

const main = { manifest, convert, gt, reproj, video, agree, report: async () => report() }[cmd as 'manifest'];
if (/videoguide-bakeoff\.ts$/.test(process.argv[1] ?? '')) {
  if (!main) { console.log('usage: manifest | convert | gt | reproj | report | video <clips>'); process.exit(1); }
  Promise.resolve().then(main).catch((e) => { console.error(e); progress(`FAILED ${cmd}: ${(e as Error).message}`); process.exit(1); });
}
