// Video input for the humanoid page (docs/video-guided.md "Using it in the UI").
// The video stays in the browser: MediaPipe Pose (Apache-2.0; wasm + model served by our own server under
// /api/humanoid/mp/) tracks it here at the pipeline's 25 fps, and only the landmarks go to the server, which builds the
// A+L clip. With "Head fill" on, JPEG crops of the person at the clip's key frames are sent as well (the server reads
// their head pose with one Decisions API call each: Bhd+L).
import type { FrameDet } from '../../humanoid/videoguide/track';
import {
  VIDEO_FILE_MAX_BYTES, VIDEO_FILE_MAX_S, VIDEO_MAX_H, VIDEO_MAX_S, packDets, personCropBox, sampleTimes,
  type VideoRunInfo, type VideoRunRequest,
} from '../../humanoid/videoguide/wire';
import type { HRunResponse } from './api';

export type VideoRunResponse = HRunResponse & { video: VideoRunInfo };

export class VideoError extends Error {}

interface GifFrame { tMs: number; image: VideoFrame }
interface ImageDecoderLike {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  completed: Promise<void>;
  decode(o: { frameIndex: number }): Promise<{ image: VideoFrame }>;
  close(): void;
}

export interface VideoSource {
  file: File;
  name: string;
  url: string;
  kind: 'video' | 'gif';
  durationS: number;
  width: number;
  height: number;
  /** Frame times (ms) that will be tracked (25 fps for a video, the GIF's own frames), capped at VIDEO_MAX_S. */
  times: number[];
  capped: boolean;
  video?: HTMLVideoElement;
  gif?: { decoder: ImageDecoderLike; frames: number[] };
}

const ACCEPT = /^(video\/(mp4|webm|quicktime|ogg|x-m4v|mpeg)|image\/gif)$/;
const EXT = /\.(mp4|m4v|webm|mov|ogv|ogg|gif)$/i;

const once = <T extends Event>(el: EventTarget, ok: string, bad: string | null, ms: number) => new Promise<T>((resolve, reject) => {
  const done = (f: () => void) => { clearTimeout(timer); el.removeEventListener(ok, onOk); if (bad) el.removeEventListener(bad, onBad); f(); };
  const onOk = (e: Event) => done(() => resolve(e as T));
  const onBad = () => done(() => reject(new VideoError('unreadable')));
  const timer = setTimeout(() => done(() => reject(new VideoError('timeout'))), ms);
  el.addEventListener(ok, onOk);
  if (bad) el.addEventListener(bad, onBad);
});

/** Open a user file as a video or GIF source; throws VideoError with a message for the page. */
export async function openSource(file: File): Promise<VideoSource> {
  if (!ACCEPT.test(file.type) && !EXT.test(file.name)) throw new VideoError(`"${file.name}" is not a video (expected mp4, webm, mov or gif).`);
  if (file.size > VIDEO_FILE_MAX_BYTES) throw new VideoError(`"${file.name}" is ${(file.size / 1e6).toFixed(0)} MB; the limit is ${VIDEO_FILE_MAX_BYTES / 1024 / 1024} MB.`);
  const isGif = file.type === 'image/gif' || /\.gif$/i.test(file.name);
  const url = URL.createObjectURL(file);
  try {
    return isGif ? await openGif(file, url) : await openVideo(file, url);
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e instanceof VideoError && e.message !== 'unreadable' && e.message !== 'timeout' ? e : new VideoError(`Could not read "${file.name}" as a video (unsupported format or damaged file).`);
  }
}

async function openVideo(file: File, url: string): Promise<VideoSource> {
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto'; video.crossOrigin = 'anonymous';
  const meta = once(video, 'loadedmetadata', 'error', 15_000);
  video.src = url;
  await meta;
  let dur = video.duration;
  if (!Number.isFinite(dur)) {
    // MediaRecorder webm has no duration in its header: seek to the end once to learn it
    const ch = once(video, 'durationchange', 'error', 10_000);
    video.currentTime = 1e9;
    await ch.catch(() => undefined);
    dur = video.duration;
    video.currentTime = 0;
  }
  if (!video.videoWidth || !video.videoHeight) throw new VideoError(`"${file.name}" has no video track.`);
  if (!Number.isFinite(dur) || dur <= 0.2) throw new VideoError(`"${file.name}" is too short or its length is unknown.`);
  if (dur > VIDEO_FILE_MAX_S) throw new VideoError(`"${file.name}" is too long (${Math.round(dur)} s). Trim it to the move, at most ${VIDEO_MAX_S} s are used.`);
  if (video.readyState < 2) await once(video, 'loadeddata', 'error', 15_000);
  const { times, capped } = sampleTimes(dur);
  return { file, name: file.name, url, kind: 'video', durationS: dur, width: video.videoWidth, height: video.videoHeight, times, capped, video };
}

async function openGif(file: File, url: string): Promise<VideoSource> {
  const ID = (globalThis as { ImageDecoder?: new (o: { data: ArrayBuffer; type: string }) => ImageDecoderLike }).ImageDecoder;
  if (!ID) throw new VideoError('GIFs need the browser\'s ImageDecoder (Chrome / Edge). Convert the GIF to mp4 or webm, or use Chrome.');
  const decoder = new ID({ data: await file.arrayBuffer(), type: 'image/gif' });
  await decoder.tracks.ready;
  await decoder.completed.catch(() => undefined);
  const n = decoder.tracks.selectedTrack?.frameCount ?? 0;
  if (n < 2) throw new VideoError(`"${file.name}" has ${n} frame(s); a motion needs an animated GIF.`);
  // the GIF's own frames and their (uneven) timestamps, as the evaluation kept them
  const frames: number[] = [];
  let t = 0, w = 0, h = 0;
  for (let i = 0; i < n; i++) {
    const { image } = await decoder.decode({ frameIndex: i });
    if (!i) { w = image.displayWidth; h = image.displayHeight; }
    frames.push(Math.round(t));
    t += (image.duration ?? 100_000) / 1000;
    image.close();
  }
  const durationS = t / 1000;
  if (durationS > VIDEO_FILE_MAX_S) throw new VideoError(`"${file.name}" is too long (${Math.round(durationS)} s).`);
  const times = frames.filter((x) => x < VIDEO_MAX_S * 1000);
  return { file, name: file.name, url, kind: 'gif', durationS, width: w, height: h, times, capped: times.length < frames.length, gif: { decoder, frames } };
}

export function closeSource(s: VideoSource | undefined): void {
  if (!s) return;
  s.gif?.decoder.close();
  if (s.video) { s.video.removeAttribute('src'); s.video.load(); }
  URL.revokeObjectURL(s.url);
}

// ---------------- frames ----------------

/** Tracking canvas size: the source downscaled to at most VIDEO_MAX_H tall (even width). */
export function frameSize(w: number, h: number): { W: number; H: number } {
  const H = Math.min(VIDEO_MAX_H, h);
  return { W: Math.max(2, Math.round((w * H) / h / 2) * 2), H };
}

async function seek(video: HTMLVideoElement, tS: number): Promise<void> {
  if (Math.abs(video.currentTime - tS) < 1e-4 && video.readyState >= 2) return;
  const p = once(video, 'seeked', 'error', 8000);
  video.currentTime = tS;
  await p;
}

/** Draw frame i (index into src.times) into ctx at W x H. */
async function drawFrame(src: VideoSource, i: number, ctx: CanvasRenderingContext2D, W: number, H: number): Promise<void> {
  if (src.kind === 'video') {
    // seek just past the sample time (exact frame boundaries are decoder-dependent)
    await seek(src.video!, Math.min(src.durationS - 0.001, src.times[i] / 1000 + 0.001));
    ctx.drawImage(src.video!, 0, 0, W, H);
  } else {
    const { image } = await src.gif!.decoder.decode({ frameIndex: i });
    ctx.drawImage(image, 0, 0, W, H);
    image.close();
  }
}

// ---------------- MediaPipe ----------------

const MP_BASE = '/api/humanoid/mp';
type Landmarker = { detectForVideo(img: HTMLCanvasElement, tMs: number): { worldLandmarks?: { x: number; y: number; z: number; visibility?: number }[][]; landmarks?: { x: number; y: number; z: number; visibility?: number }[][] }; close(): void };
let filesetP: Promise<unknown> | undefined;

async function makeLandmarker(delegate: 'CPU' | 'GPU'): Promise<Landmarker> {
  const vision = await import('@mediapipe/tasks-vision');
  filesetP ??= vision.FilesetResolver.forVisionTasks(MP_BASE);
  const fileset = await filesetP;
  // the scripts' settings (src/humanoid/imagekeys/mediapipe.ts): heavy model, VIDEO mode, one person, 0.3 thresholds
  return (await vision.PoseLandmarker.createFromOptions(fileset as never, {
    baseOptions: { modelAssetPath: `${MP_BASE}/pose_landmarker_heavy.task`, delegate },
    runningMode: 'VIDEO', numPoses: 1, minPoseDetectionConfidence: 0.3, minPosePresenceConfidence: 0.3,
  })) as unknown as Landmarker;
}

export interface TrackResult { dets: FrameDet[]; aspect: number; trackMs: number; msPerFrame: number; delegate: string }

/** MediaPipe on every sampled frame. onProgress(done, total, phase). signal aborts between frames. */
export async function trackSource(src: VideoSource, onProgress: (done: number, total: number, phase: 'loading' | 'tracking') => void, signal?: AbortSignal): Promise<TrackResult> {
  onProgress(0, src.times.length, 'loading');
  const delegate = (new URLSearchParams(location.search).get('mpDelegate') === 'GPU' ? 'GPU' : 'CPU') as 'CPU' | 'GPU';
  let lm: Landmarker;
  try { lm = await makeLandmarker(delegate); } catch (e) { throw new VideoError(`Could not start the pose tracker (MediaPipe): ${(e as Error).message ?? e}`); }
  const { W, H } = frameSize(src.width, src.height);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const dets: FrameDet[] = [];
  const t0 = performance.now();
  try {
    for (let i = 0; i < src.times.length; i++) {
      if (signal?.aborted) throw new VideoError('cancelled');
      await drawFrame(src, i, ctx, W, H);
      const r = lm.detectForVideo(canvas, src.times[i]);
      const plain = (xs?: { x: number; y: number; z: number; visibility?: number }[]) => xs?.map((p) => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility }));
      const world = r.worldLandmarks?.length ? plain(r.worldLandmarks[0])! : null;
      const image = r.landmarks?.length ? plain(r.landmarks[0])! : null;
      dets.push({ tMs: src.times[i], world: world && image ? world : null, image: world && image ? image : null });
      if (i % 3 === 0 || i === src.times.length - 1) { onProgress(i + 1, src.times.length, 'tracking'); await new Promise((r2) => setTimeout(r2, 0)); }
    }
  } finally {
    lm.close();
  }
  const trackMs = performance.now() - t0;
  return { dets, aspect: W / H, trackMs, msPerFrame: trackMs / Math.max(1, dets.length), delegate };
}

/** JPEG crops of the person at the given frame indices (frames with no person box are skipped). */
export async function personCrops(src: VideoSource, dets: FrameDet[], indices: number[], onProgress?: (done: number, total: number) => void): Promise<{ index: number; jpeg: string }[]> {
  const { W, H } = frameSize(src.width, src.height);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const out: { index: number; jpeg: string }[] = [];
  const sorted = [...indices].sort((a, b) => a - b);
  for (let k = 0; k < sorted.length; k++) {
    const i = sorted[k];
    const box = personCropBox(dets[i]?.image ?? null, W, H);
    onProgress?.(k + 1, sorted.length);
    if (!box) continue;
    await drawFrame(src, i, ctx, W, H);
    const scale = box.height > 768 ? 768 / box.height : 1;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(box.width * scale)); c.height = Math.max(1, Math.round(box.height * scale));
    c.getContext('2d')!.drawImage(canvas, box.left, box.top, box.width, box.height, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
    if (!blob) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let j = 0; j < bytes.length; j += 0x8000) bin += String.fromCharCode(...bytes.subarray(j, j + 0x8000));
    out.push({ index: i, jpeg: btoa(bin) });
  }
  return out;
}

// ---------------- server ----------------

export async function postVideoRun(req: VideoRunRequest): Promise<VideoRunResponse> {
  const res = await fetch('/api/humanoid/video', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { const j = await res.json() as { error?: string }; if (j.error) msg = j.error; } catch { /* keep status */ }
    throw new VideoError(msg);
  }
  return (await res.json()) as VideoRunResponse;
}

export function videoRequest(src: VideoSource, tr: TrackResult, prompt: string, styleIdle: boolean): VideoRunRequest {
  return {
    ...(prompt ? { prompt } : {}), aspect: tr.aspect, frames: packDets(tr.dets), name: src.name, sourceS: Math.round(src.durationS * 100) / 100,
    styleIdle, trackMs: Math.round(tr.trackMs), delegate: tr.delegate,
  };
}

export const VIDEO_LIMITS_TEXT = `mp4 / webm / mov / gif · first ${VIDEO_MAX_S} s used · tracked at 25 fps, ≤${VIDEO_MAX_H}p · the video stays in your browser`;
