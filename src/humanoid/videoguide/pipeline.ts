// Video-guided motion, end to end (Node-only: ffmpeg for frames, MediaPipe in headless Chrome, sharp for crops).
// Opt-in: nothing in the default prompt pipeline calls this.
//
//   video -> frames (ffmpeg) -> MediaPipe VIDEO mode (world + image landmarks, visibility)
//         -> cleanTrack (front/back Viterbi, gap bridging, smoothing) -> trackToMotion (retarget, contacts, root travel/lift)
//   A  code-only: selectKeys (holds + peaks) at video times, fitted easing; engine in-betweens / lag / idle / anatomy
//   B  A + decision-model fill-in on the keys (head, trunk lean, knee bend, low-confidence parts)
//   C  B's poses, but the decision model picks the keys and their timing (engine Fitts timing)
//   D  direct playback of every cleaned retargeted frame
// (E, the text-prompt pipeline, is run by the evaluation script through the server code path.)
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { BODY_PARTS, type BodyPart, type Euler, type JointName } from '../types.js';
import type { CompiledClip } from '../compile.js';
import { callDecisions } from '../../decide/client.js';
import type { MpLandmark } from '../imagekeys/landmarks.js';
import type { PoseLandmarker } from '../imagekeys/mediapipe.js';
import { cleanTrack, type FrameDet, type TrackOptions, type TrackedFrame } from './track.js';
import { personCropBox } from './wire.js';
import { refineDetections, type RefineOptions } from './refine.js';
import { trackToMotion, type MotionOptions, type VideoMotion } from './motion.js';
import { denseClip, keysToClip, selectKeys, type KeyOptions, type KeyPick } from './keys.js';
import { fillPose, readBins, verifyParts, type BinsReading, type FillPart, type FillPolicy } from './fill.js';
import { layerClip, layerMotion, passThroughKeys, type ClipLayerOptions, type VideoLayer } from './layers.js';
import { KEY_INPUT, TIMING_INPUT, candidateFrames, engineTiming, keyQuestions, parseKeyAnswers, parseTimingAnswers, timingQuestions, type KeyTiming } from './choose.js';

// ---------------- frames ----------------

export interface FrameSet { dir: string; files: string[]; times: number[]; width: number; height: number }

/** Extract frames with ffmpeg (the video is treated as data only). start/dur in seconds; fps cap; max height. */
export function extractFrames(video: string, outDir: string, opts: { start?: number; dur?: number; fps?: number; maxHeight?: number } = {}): FrameSet {
  mkdirSync(outDir, { recursive: true });
  const vf = [`fps=${opts.fps ?? 30}`, `scale=-2:'min(${opts.maxHeight ?? 720},ih)'`].join(',');
  const args = ['-v', 'error', '-y', ...(opts.start ? ['-ss', String(opts.start)] : []), '-i', video, ...(opts.dur ? ['-t', String(opts.dur)] : []), '-vf', vf, '-start_number', '0', join(outDir, 'f%05d.png')];
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr.slice(-400)}`);
  const files = readdirSync(outDir).filter((f) => /^f\d{5}\.png$/.test(f)).sort().map((f) => join(outDir, f));
  const fps = opts.fps ?? 30;
  return { dir: outDir, files, times: files.map((_, i) => Math.round((i * 1000) / fps)), width: 0, height: 0 };
}

/** Run MediaPipe over a frame set in VIDEO mode. */
export async function detectFrames(mp: PoseLandmarker, files: string[], times: number[]): Promise<FrameDet[]> {
  await mp.reset();
  const out: FrameDet[] = [];
  for (let i = 0; i < files.length; i++) {
    const d = await mp.detect(readFileSync(files[i]), times[i]);
    out.push({ tMs: times[i], world: d?.world ?? null, image: d?.image ?? null });
  }
  return out;
}

/** Crop a frame around the detected person (2D landmarks, 20% padding), for the decision model. */
export async function cropPerson(png: Buffer, image: MpLandmark[] | null, pad = 0.2): Promise<Buffer> {
  const meta = await sharp(png).metadata();
  const box = personCropBox(image, meta.width ?? 1, meta.height ?? 1, pad);
  if (!box) return png;
  const out = sharp(png).extract(box);
  return (box.height > 768 ? out.resize({ height: 768 }) : out).png().toBuffer();
}

/** Numbered contact strip of frames (variant C). */
export async function numberedStrip(pngs: Buffer[], opts: { tileH?: number; cols?: number; marked?: Set<number> } = {}): Promise<Buffer> {
  const tileH = opts.tileH ?? 240;
  const tiles = await Promise.all(pngs.map((p) => sharp(p).resize({ height: tileH }).png().toBuffer()));
  const metas = await Promise.all(tiles.map((t) => sharp(t).metadata()));
  const tileW = Math.max(...metas.map((m) => m.width ?? 1));
  const cols = opts.cols ?? Math.min(8, pngs.length);
  const rows = Math.ceil(pngs.length / cols);
  const comps: { input: Buffer; left: number; top: number }[] = [];
  tiles.forEach((t, i) => {
    const left = (i % cols) * tileW, top = Math.floor(i / cols) * (tileH + 28);
    comps.push({ input: t, left, top: top + 28 });
    const mark = opts.marked?.has(i + 1);
    comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${tileW}" height="28"><rect width="${tileW}" height="28" fill="${mark ? '#c0392b' : '#222'}"/><text x="8" y="20" font-family="Helvetica" font-size="18" font-weight="700" fill="#fff">${i + 1}${mark ? ' KEY' : ''}</text></svg>`), left, top });
  });
  return sharp({ create: { width: cols * tileW, height: rows * (tileH + 28), channels: 3, background: '#ffffff' } }).composite(comps).png().toBuffer();
}

// ---------------- variants ----------------

export interface VideoInput {
  /** What the person does (used by C's questions, the judges and E). */
  move: string;
  dets: FrameDet[];
  /** Frame PNG paths, aligned with dets. */
  files: string[];
  aspect: number;
  subject?: 'person' | 'mannequin';
  track?: TrackOptions;
  motion?: MotionOptions;
  keys?: KeyOptions;
  /** Retargeting configuration (docs/video-guided.md "Retargeting"). Default VIDEO_RETARGET; RETARGET_LEGACY = before. */
  retarget?: RetargetConfig;
}

export interface RetargetConfig {
  /** Make MediaPipe's world landmarks agree with its image landmarks before tracking (refine.ts). */
  refine?: false | RefineOptions;
  /**
   * Head calibration: the nose elevation above the ear line (deg) that reads as a level head. MediaPipe reads the nose
   * of a person looking ahead 13-27 deg above the ear line (our mannequin's rest landmarks: 5 deg below), so without
   * this every head looks up. 'auto' = the clip's own median, clamped (clipNoseElevation). Unset = our rest geometry.
   */
  noseElevDeg?: number | 'auto';
}

/**
 * 'auto' head calibration: the clip's median nose elevation above the ear line (deg, in the plane of the trunk), clamped
 * to [lo, hi]: people look ahead on average, and the clamp keeps a clip that looks down throughout from being levelled.
 */
export function clipNoseElevation(track: TrackedFrame[], lo = 0, hi = 25): number {
  const xs: number[] = [];
  for (const f of track) {
    const l = f.landmarks;
    const ear = l.lEar.clone().add(l.rEar).multiplyScalar(0.5);
    const x = l.lEar.clone().sub(l.rEar).normalize();
    const up = l.lShoulder.clone().add(l.rShoulder).sub(l.lHip).sub(l.rHip).normalize();
    const g = l.nose.clone().sub(ear);
    g.sub(x.clone().multiplyScalar(g.dot(x)));
    const h = g.clone().sub(up.clone().multiplyScalar(g.dot(up))).length();
    if (g.lengthSq() > 1e-8) xs.push((Math.atan2(g.dot(up), h) * 180) / Math.PI);
  }
  if (!xs.length) return lo;
  xs.sort((a, b) => a - b);
  return Math.min(hi, Math.max(lo, xs[xs.length >> 1]));
}

/** The video path's retargeting default. */
export const VIDEO_RETARGET: RetargetConfig = { refine: { level: true, neck: true }, noseElevDeg: 'auto' };
/** The retargeting before 2026-12-20 (MediaPipe's world landmarks as they are, our rest head geometry). */
export const RETARGET_LEGACY: RetargetConfig = { refine: false };
/**
 * For the rig lifter's 3D (lifter.ts; docs/video-guided-results/lifter.md): its landmarks already agree with the image
 * and use our rig's head geometry, so no limb rebuild, no neck shift and the rest-pose nose; only the camera-pitch level.
 */
export const LIFTER_RETARGET: RetargetConfig = { refine: { rebuild: false, level: true } };
/** VIDEO_RETARGET with depth raised to the foreshortening bound where the 3D source commits to a sign (refine raiseAbove). */
export const LIFTER_RAISE_RETARGET: RetargetConfig = { refine: { level: true, neck: true, raiseAbove: 0.2 }, noseElevDeg: 'auto' };
/**
 * The retarget used with the rig lifter in the server's opt-in path (lift: 'rig-lifter'): the video default plus
 * raised depth (best of default / lifter / raise on GT and Commons reprojection; docs/video-guided-results/lifter.md).
 */
export const RIG_LIFTER_RETARGET: RetargetConfig = LIFTER_RAISE_RETARGET;

export interface Spend { kind: string; costUsd: number; latencyMs: number }

export interface FillRun { keys: KeyPick[]; readings: Record<number, BinsReading>; verified?: Record<number, Record<BodyPart, number>>; spend: Spend[] }

export function videoMotion(v: VideoInput): VideoMotion {
  const rt = v.retarget ?? VIDEO_RETARGET;
  const dets = rt.refine ? refineDetections(v.dets, v.aspect, rt.refine).dets : v.dets;
  // the front/back choice stays on MediaPipe's own reading (refining shrinks depth, which makes the mirrored reading look closer)
  const track = cleanTrack(dets, rt.refine ? { ...v.track, flipsFrom: v.dets } : v.track);
  const noseElevDeg = rt.noseElevDeg === 'auto' ? clipNoseElevation(track) : rt.noseElevDeg;
  return trackToMotion(track, { aspect: v.aspect, noseElevDeg, ...v.motion });
}

export function variantA(v: VideoInput, motion: VideoMotion): { clip: CompiledClip; keys: KeyPick[] } {
  const keys = selectKeys(motion, v.keys);
  return { clip: keysToClip(v.move, motion, keys), keys };
}

/**
 * A+L (opt-in; docs/video-guided.md "Realism layers"): the motion through the motion-level layers (anatomy, ground),
 * keys chosen on it as in A, the clip through the clip-level layers. `parts` = a head-only (or other) fill on the keys
 * from `readings` (Bhd+L); readings must cover the returned keys' frames.
 */
export function variantAL(v: VideoInput, motion: VideoMotion, layers: readonly VideoLayer[], opts: ClipLayerOptions = {}): { clip: CompiledClip; keys: KeyPick[]; motion: VideoMotion } {
  const m = layerMotion(motion, layers);
  const keys = selectKeys(m, v.keys);
  return { clip: layerClip(keysToClip(v.move, m, keys), layers, { pass: passThroughKeys(m, keys), ...opts }), keys, motion: m };
}

/** Bhd+L: the head-only fill (or `parts`) on A+L's keys, then the clip-level layers. */
export function variantBL(v: VideoInput, layered: { keys: KeyPick[]; motion: VideoMotion }, readings: Record<number, BinsReading>, layers: readonly VideoLayer[], parts: FillPart[] = ['head'], opts: ClipLayerOptions = {}): CompiledClip {
  return layerClip(keysToClip(v.move, layered.motion, layered.keys, { poses: filledPoses(layered.motion, layered.keys, readings, 'theory', undefined, parts) }), layers, { pass: passThroughKeys(layered.motion, layered.keys), ...opts });
}

export function variantD(v: VideoInput, motion: VideoMotion): CompiledClip {
  return denseClip(v.move, motion);
}

async function pool<T>(xs: T[], n: number, f: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) await f(xs[i++]); }));
}

/** Bins readings (one Decisions call per distinct key frame), cached by frame index in `cache`. */
export async function readKeyFrames(v: VideoInput, frameIdx: number[], cache: Record<number, BinsReading>, spend: Spend[], parallel = 6): Promise<void> {
  const todo = [...new Set(frameIdx)].filter((i) => !cache[i]);
  await pool(todo, parallel, async (i) => {
    const crop = await cropPerson(readFileSync(v.files[i]), v.dets[i].image);
    const r = await readBins(crop, { subject: v.subject });
    cache[i] = r;
    spend.push({ kind: 'fill-bins', costUsd: r.costUsd, latencyMs: r.latencyMs });
  });
}

export function filledPoses(motion: VideoMotion, keys: KeyPick[], readings: Record<number, BinsReading>, policy: FillPolicy, verified?: Record<number, Record<BodyPart, number>>, parts?: FillPart[]): Array<{ joints: Record<JointName, Euler> }> {
  return keys.map((k) => {
    const f = motion.frames[k.index];
    const r = readings[k.index];
    if (!r) return { joints: f.joints };
    return { joints: fillPose(f.joints, r.params, { policy, conf: f.conf, verified: verified?.[k.index], parts }) };
  });
}

export function variantBClip(v: VideoInput, motion: VideoMotion, keys: KeyPick[], readings: Record<number, BinsReading>, policy: FillPolicy = 'theory', verified?: Record<number, Record<BodyPart, number>>, parts?: FillPart[]): CompiledClip {
  return keysToClip(v.move, motion, keys, { poses: filledPoses(motion, keys, readings, policy, verified, parts) });
}

/** 'verified' policy inputs: per key, the decision model compares the frame with our render of the video pose. */
export async function verifyKeyFrames(v: VideoInput, motion: VideoMotion, frameIdx: number[], render: (i: number) => Promise<Buffer>, cache: Record<number, Record<BodyPart, number>>, spend: Spend[], parallel = 6): Promise<void> {
  const todo = [...new Set(frameIdx)].filter((i) => !cache[i]);
  await pool(todo, parallel, async (i) => {
    const crop = await cropPerson(readFileSync(v.files[i]), v.dets[i].image);
    const r = await verifyParts(crop, await render(i));
    cache[i] = r.matches;
    spend.push({ kind: 'fill-verify', costUsd: r.costUsd, latencyMs: r.latencyMs });
  });
  void motion;
}

export interface ChooseRun { cands: number[]; probs: number[]; keep: number[]; timing: KeyTiming[]; spend: Spend[] }

/** Variant C's two decision calls (key choice, then timing). */
export async function chooseKeys(v: VideoInput, motion: VideoMotion, opts: { candMs?: number; max?: number } = {}): Promise<ChooseRun> {
  const spend: Spend[] = [];
  const cands = candidateFrames(motion.frames, opts.candMs ?? 333, opts.max ?? 24);
  const crops = await Promise.all(cands.map((i) => cropPerson(readFileSync(v.files[i]), v.dets[i].image)));
  const strip = await numberedStrip(crops);
  const r1 = await callDecisions({ input: KEY_INPUT(v.move), questions: keyQuestions(cands.length), images: [{ data: strip }] }, { timeoutMs: 90_000, maxRetries: 4 });
  spend.push({ kind: 'choose-keys', costUsd: r1.costUsd, latencyMs: r1.latencyMs });
  const { keep, probs } = parseKeyAnswers(r1, cands);
  const numbers = keep.map((i) => cands.indexOf(i) + 1);
  const strip2 = await numberedStrip(crops, { marked: new Set(numbers) });
  const r2 = await callDecisions({ input: TIMING_INPUT(v.move, numbers), questions: timingQuestions(numbers), images: [{ data: strip2 }] }, { timeoutMs: 90_000, maxRetries: 4 });
  spend.push({ kind: 'choose-timing', costUsd: r2.costUsd, latencyMs: r2.latencyMs });
  return { cands, probs, keep, timing: parseTimingAnswers(r2, numbers), spend };
}

/** C: decision-model keys + engine timing, poses filled as in B (readings must cover `run.keep`). */
export function variantCClip(v: VideoInput, motion: VideoMotion, run: ChooseRun, readings: Record<number, BinsReading>, policy: FillPolicy = 'theory', verified?: Record<number, Record<BodyPart, number>>): CompiledClip {
  const { keys, times } = engineTiming(motion.frames, run.keep, run.timing);
  return keysToClip(v.move, motion, keys, { times, poses: filledPoses(motion, keys, readings, policy, verified), easings: keys.map(() => 'ease_in_out') });
}

/** C-select: decision-model keys at the VIDEO times (isolates key choice from timing; GT ablation). */
export function variantCSelectClip(v: VideoInput, motion: VideoMotion, run: ChooseRun, readings: Record<number, BinsReading>, policy: FillPolicy = 'theory', verified?: Record<number, Record<BodyPart, number>>): CompiledClip {
  const keys: KeyPick[] = run.keep.map((i) => ({ index: i, tMs: motion.frames[i].tMs, kind: 'pose' }));
  return keysToClip(v.move, motion, keys, { poses: filledPoses(motion, keys, readings, policy, verified) });
}

export { BODY_PARTS };
