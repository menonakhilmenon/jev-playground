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
import { cleanTrack, type FrameDet, type TrackOptions } from './track.js';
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
  const W = meta.width ?? 1, H = meta.height ?? 1;
  if (!image) return png;
  const pts = image.filter((p) => (p.visibility ?? 1) > 0.2);
  if (pts.length < 5) return png;
  let x0 = Math.min(...pts.map((p) => p.x)) * W, x1 = Math.max(...pts.map((p) => p.x)) * W;
  let y0 = Math.min(...pts.map((p) => p.y)) * H, y1 = Math.max(...pts.map((p) => p.y)) * H;
  const h = y1 - y0, w = x1 - x0;
  const s = Math.max(h, w * 1.2);
  y0 -= s * pad; y1 += s * pad * 0.6;
  const cx = (x0 + x1) / 2;
  x0 = cx - (s * (1 + pad)) / 2; x1 = cx + (s * (1 + pad)) / 2;
  const L = Math.max(0, Math.floor(x0)), T = Math.max(0, Math.floor(y0));
  const Wc = Math.min(W - L, Math.ceil(x1 - x0)), Hc = Math.min(H - T, Math.ceil(y1 - y0));
  if (Wc < 16 || Hc < 16) return png;
  const out = sharp(png).extract({ left: L, top: T, width: Wc, height: Hc });
  return (Hc > 768 ? out.resize({ height: 768 }) : out).png().toBuffer();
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
}

export interface Spend { kind: string; costUsd: number; latencyMs: number }

export interface FillRun { keys: KeyPick[]; readings: Record<number, BinsReading>; verified?: Record<number, Record<BodyPart, number>>; spend: Spend[] }

export function videoMotion(v: VideoInput): VideoMotion {
  return trackToMotion(cleanTrack(v.dets, v.track), { aspect: v.aspect, ...v.motion });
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
