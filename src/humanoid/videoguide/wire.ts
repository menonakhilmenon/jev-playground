// Video input from the web UI (docs/video-guided.md "Using it in the UI"): the browser runs MediaPipe Pose on the
// user's video and sends only landmarks (and, for the optional head fill, JPEG crops of the person at the key frames).
// This module is the wire format and its limits, shared by the page and the server. Pure (no Node, no DOM).
import type { MpLandmark } from '../imagekeys/landmarks.js';
import type { FrameDet } from './track.js';

/** Sampling rate the video pipeline was tuned and evaluated at (scripts/videoguide-e2e.ts FPS). */
export const VIDEO_FPS = 25;
/** Longest stretch of a video that is tracked (the rest is ignored; the UI says so). */
export const VIDEO_MAX_S = 30;
/** Longer files are refused outright (the UI would only use the first VIDEO_MAX_S anyway). */
export const VIDEO_FILE_MAX_S = 600;
/** Frames are downscaled to at most this height before tracking (as the evaluation's ffmpeg step did). */
export const VIDEO_MAX_H = 720;
/** Largest file the page accepts (bytes). The file never leaves the browser; this only bounds decode memory. */
export const VIDEO_FILE_MAX_BYTES = 500 * 1024 * 1024;
/** Server: frames accepted per request (VIDEO_MAX_S at VIDEO_FPS, plus slack for GIF frame timing). */
export const VIDEO_MAX_FRAMES = VIDEO_MAX_S * VIDEO_FPS + 50;
/** Server: head-fill crops per request, and bytes per crop (base64 decoded). */
export const VIDEO_MAX_CROPS = 120;
export const VIDEO_CROP_MAX_BYTES = 1_500_000;
/** Server: request body limit for POST /api/humanoid/video. */
export const VIDEO_BODY_MAX_BYTES = 24_000_000;
/** Fewer frames with a person than this fraction (or than 5 frames) = "no person found". */
export const VIDEO_MIN_DETECTED = 0.2;

/** One landmark on the wire: [x, y, z, visibility]. */
export type WireLandmark = [number, number, number, number];
/** One frame on the wire: [tMs, world 33 x 4 | null, image 33 x 4 | null]. */
export type WireFrame = [number, WireLandmark[] | null, WireLandmark[] | null];

export interface VideoRunRequest {
  /** Optional text: names the run and drives the style idle (style words such as "tired", "proud"). */
  prompt?: string;
  /** Frame width / height of the tracked frames. */
  aspect: number;
  frames: WireFrame[];
  /** Original file name (display only). */
  name?: string;
  /** Source duration (s) and the tracked span (s), for the UI and the report. */
  sourceS?: number;
  /** 100STYLE style idle from the prompt's style words (default true, the UI's "Style idle" toggle). */
  styleIdle?: boolean;
  /** Bhd+L: JPEG crops of the person at A+L's key frames (from a first call's `video.keys`). Absent = A+L. */
  headFill?: { crops: { index: number; jpeg: string }[] };
  /** Browser-side tracking time (ms) and MediaPipe delegate, reported back in the run. */
  trackMs?: number;
  delegate?: string;
  /**
   * 3D source: 'rig-lifter' (default) = our temporal lifter's 3D from the 2D landmarks; 'mediapipe' = MediaPipe's
   * own world landmarks (docs/video-guided-results/lifter.md; src/server/lifter-runtime.ts).
   */
  lift?: 'mediapipe' | 'rig-lifter';
}

export interface VideoRunInfo {
  variant: 'A+L' | 'Bhd+L';
  name?: string;
  frames: number;
  detected: number;
  fps: number;
  spanS: number;
  sourceS?: number;
  aspect: number;
  layers: string[];
  keys: { index: number; tMs: number; kind: 'pose' | 'hold' }[];
  /** Key frames the head fill reads (A+L's keys, deduplicated); send crops of these for Bhd+L. */
  headFillFrames: number[];
  headFill?: { read: number; costUsd: number; latencyMs: number; model?: string };
  computeMs: number;
  trackMs?: number;
  delegate?: string;
  /** 'rig-lifter' when the lifter's 3D was used (the default), with its run time; absent = MediaPipe's 3D. */
  lift?: { model: 'rig-lifter'; ms: number };
  warnings: string[];
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** Detections -> wire frames (4 decimals: 0.1 mm / 1e-4 of the image, far below MediaPipe's noise). */
export function packDets(dets: FrameDet[]): WireFrame[] {
  const pack = (ls: MpLandmark[] | null): WireLandmark[] | null => (ls ? ls.map((p) => [r4(p.x), r4(p.y), r4(p.z), r4(p.visibility ?? 1)]) : null);
  return dets.map((d) => [Math.round(d.tMs), pack(d.world), pack(d.image)]);
}

export class WireError extends Error {}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function unpackLandmarks(x: unknown, what: string): MpLandmark[] | null {
  if (x === null || x === undefined) return null;
  if (!Array.isArray(x) || x.length !== 33) throw new WireError(`${what}: expected 33 landmarks`);
  return x.map((p, i) => {
    if (!Array.isArray(p) || p.length < 3 || !p.slice(0, 4).every(finite)) throw new WireError(`${what}[${i}]: expected [x, y, z, visibility] numbers`);
    if (p.slice(0, 3).some((v: number) => Math.abs(v) > 100)) throw new WireError(`${what}[${i}]: coordinate out of range`);
    return { x: p[0], y: p[1], z: p[2], visibility: finite(p[3]) ? Math.min(1, Math.max(0, p[3])) : 1 };
  });
}

/** Wire frames -> detections, validated (throws WireError with a user-readable message). */
export function unpackDets(frames: unknown): FrameDet[] {
  if (!Array.isArray(frames) || !frames.length) throw new WireError('frames: expected a non-empty array');
  if (frames.length > VIDEO_MAX_FRAMES) throw new WireError(`too many frames (${frames.length}; at most ${VIDEO_MAX_FRAMES}, i.e. ${VIDEO_MAX_S} s at ${VIDEO_FPS} fps)`);
  let last = -Infinity;
  return frames.map((f, i) => {
    if (!Array.isArray(f) || f.length !== 3 || !finite(f[0])) throw new WireError(`frames[${i}]: expected [tMs, world, image]`);
    if (f[0] <= last) throw new WireError(`frames[${i}]: timestamps must increase`);
    if (f[0] < 0 || f[0] > (VIDEO_MAX_S + 2) * 1000) throw new WireError(`frames[${i}]: timestamp out of range`);
    last = f[0];
    const world = unpackLandmarks(f[1], `frames[${i}].world`);
    const image = unpackLandmarks(f[2], `frames[${i}].image`);
    return { tMs: f[0], world: world && image ? world : null, image: world && image ? image : null };
  });
}

/** Frames with a person, and whether that is enough to build a motion. */
export function detectionSummary(dets: FrameDet[]): { detected: number; enough: boolean } {
  const detected = dets.filter((d) => d.world).length;
  return { detected, enough: detected >= 5 && detected >= VIDEO_MIN_DETECTED * dets.length };
}

/**
 * Crop box around the detected person (normalized 2D landmarks, 20% padding), in pixels of a W x H frame, or null when
 * too few landmarks are visible or the box is tiny. The same box scripts' cropPerson (pipeline.ts) uses.
 */
export function personCropBox(image: MpLandmark[] | null, W: number, H: number, pad = 0.2): { left: number; top: number; width: number; height: number } | null {
  if (!image) return null;
  const pts = image.filter((p) => (p.visibility ?? 1) > 0.2);
  if (pts.length < 5) return null;
  let x0 = Math.min(...pts.map((p) => p.x)) * W, x1 = Math.max(...pts.map((p) => p.x)) * W;
  let y0 = Math.min(...pts.map((p) => p.y)) * H, y1 = Math.max(...pts.map((p) => p.y)) * H;
  const h = y1 - y0, w = x1 - x0;
  const s = Math.max(h, w * 1.2);
  y0 -= s * pad; y1 += s * pad * 0.6;
  const cx = (x0 + x1) / 2;
  x0 = cx - (s * (1 + pad)) / 2; x1 = cx + (s * (1 + pad)) / 2;
  const L = Math.max(0, Math.floor(x0)), T = Math.max(0, Math.floor(y0));
  const Wc = Math.min(W - L, Math.ceil(x1 - x0)), Hc = Math.min(H - T, Math.ceil(y1 - y0));
  if (Wc < 16 || Hc < 16) return null;
  return { left: L, top: T, width: Wc, height: Hc };
}

/** Frame times (ms) to sample a video of `durationS` at VIDEO_FPS, capped at VIDEO_MAX_S. */
export function sampleTimes(durationS: number): { times: number[]; capped: boolean } {
  const span = Math.min(durationS, VIDEO_MAX_S);
  const n = Math.max(1, Math.floor((span * 1000) / (1000 / VIDEO_FPS) + 1e-6));
  return { times: Array.from({ length: n }, (_, i) => Math.round((i * 1000) / VIDEO_FPS)), capped: durationS > VIDEO_MAX_S + 1e-3 };
}
