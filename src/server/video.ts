// Video input for the humanoid page (docs/video-guided.md "Using it in the UI").
//   POST /api/humanoid/video  { frames (MediaPipe landmarks only), aspect, prompt?, styleIdle?, headFill? } -> HRunResponse & { video }
//   GET  /api/humanoid/mp/<file>  MediaPipe Tasks Vision wasm (node_modules) and the pose model (out/imagekeys/models), served
//                                 locally so the page loads nothing from a CDN.
// The browser tracks the video; the server never receives the video. Variant A+L (code keys + realism layers, $0) by
// default; with headFill (JPEG crops of the person at A+L's key frames) Bhd+L: one Decisions call per key frame reads
// the head, with the server's key. The crops are decoded and re-encoded in memory (sharp) and never written to disk.
import { createReadStream, existsSync, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import sharp from 'sharp';
import type { HumanoidClip, SequenceDecision, BodyPart } from '../humanoid/types.js';
import { BODY_PARTS } from '../humanoid/types.js';
import { RIG_LIFTER_RETARGET, videoMotion, variantAL, variantBL, type VideoInput } from '../humanoid/videoguide/pipeline.js';
import type { FrameDet } from '../humanoid/videoguide/track.js';
import { readBins, type BinsReading } from '../humanoid/videoguide/fill.js';
import { VIDEO_LAYERS_DEFAULT } from '../humanoid/videoguide/layers.js';
import {
  VIDEO_CROP_MAX_BYTES, VIDEO_FPS, VIDEO_MAX_CROPS, WireError, detectionSummary, unpackDets,
  type VideoRunInfo, type VideoRunRequest,
} from '../humanoid/videoguide/wire.js';
import { sampleTrace } from '../humanoid/sample.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../humanoid/judge/index.js';
import { judgeRealism } from '../humanoid/realism/index.js';
import { judgeRealismV2 } from '../humanoid/realism/v2.js';
import { HttpError, REPO_ROOT } from './service.js';
import type { HRunResponse, HJudge } from '../app/humanoid/api.js';

export type VideoRunResponse = HRunResponse & { video: VideoRunInfo };

export interface VideoDeps {
  hasKey(): boolean;
  /** Head reading of one person crop (PNG); default the Decisions API bins reading (fill.ts readBins). */
  readBins?(png: Buffer): Promise<BinsReading>;
  /** Rig lifter (the default; request lift: 'mediapipe' skips it); default src/server/lifter-runtime.ts liftDetections (onnxruntime-node). */
  lift?(dets: FrameDet[], aspect: number): Promise<FrameDet[]>;
  log?(m: string): void;
}

const JPEG = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

function bad(e: unknown): never {
  if (e instanceof WireError) throw new HttpError(400, e.message);
  throw e;
}

/** A one-beat decision around a video clip (the page's panels read a SequenceDecision; nothing here was decided). */
function videoDecision(prompt: string, info: VideoRunInfo, costUsd: number): SequenceDecision {
  const poses = Object.fromEntries(BODY_PARTS.map((p) => [p, 'from_video'])) as Record<BodyPart, string>;
  return {
    prompt,
    plan: { prompt, beats: [{ index: 0, phrase: prompt }], source: 'rules', latencyMs: info.computeMs, costUsd: 0 },
    beats: [{ beatIndex: 0, poses, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'none', confidence: 1, probabilities: {} }],
    source: 'rules', confidence: 1, latencyMs: info.computeMs, costUsd,
    raw: { video: { variant: info.variant } },
  };
}

/** Free code judges only (Tier 1 physics + realism models); no decision-model or LLM judge, no learning. */
export function videoJudge(clip: HumanoidClip): HJudge & { realism: { v1: number; v2?: number } } {
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const t1 = runHumanoidChecks(clip, trace);
  const pass = t1.filter((c) => c.pass).length / Math.max(1, t1.length);
  const hard = t1.some((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name));
  const v1 = judgeRealism(clip, trace).score;
  let v2: number | undefined;
  try { v2 = judgeRealismV2(clip).score; } catch { v2 = undefined; }
  const motion = v2 ?? v1;
  const reward = Math.min(hard ? 0.5 : 1, 0.5 * motion + 0.5 * pass);
  return {
    clipId: clip.id,
    tier1: t1.map(({ beats: _b, ...c }) => c),
    reward,
    perBeat: [],
    critique: `Video run: only the free code judges ran (Tier 1 physics checks ${Math.round(pass * 100)}% pass${hard ? ', a hard fail caps the score at 0.5' : ''}; realism v1 ${v1.toFixed(2)}${v2 !== undefined ? `, v2 ${v2.toFixed(2)}` : ''}). Score = mean of realism v2 and the Tier 1 pass rate. No decision-model or LLM judge, and no learning from video runs.`,
    realism: { v1, ...(v2 !== undefined ? { v2 } : {}) },
  };
}

export async function videoRun(body: VideoRunRequest, deps: VideoDeps): Promise<VideoRunResponse> {
  const t0 = performance.now();
  if (!body || typeof body !== 'object') throw new HttpError(400, 'expected a JSON body');
  const aspect = Number(body.aspect);
  if (!Number.isFinite(aspect) || aspect < 0.1 || aspect > 10) throw new HttpError(400, 'aspect: expected the frame width / height (0.1-10)');
  let dets;
  try { dets = unpackDets(body.frames); } catch (e) { bad(e); }
  const { detected, enough } = detectionSummary(dets);
  if (!enough) throw new HttpError(422, detected === 0 ? 'No person found in the video.' : `A person was found in only ${detected} of ${dets.length} frames; need at least 20%. Try a clip where one person is fully in view.`);
  const name = typeof body.name === 'string' ? body.name.replace(/[^\w .()-]/g, '').slice(0, 80) : undefined;
  const prompt = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.trim().slice(0, 400) : `Motion from video${name ? ` (${name})` : ''}`;
  const styleIdle = body.styleIdle !== false;
  if (body.lift !== undefined && body.lift !== 'mediapipe' && body.lift !== 'rig-lifter') throw new HttpError(400, "lift: expected 'mediapipe' or 'rig-lifter'");
  let lift: VideoRunInfo['lift'];
  const liftWarnings: string[] = [];
  // Default 3D source: our rig lifter (docs/video-guided-results/lifter.md). lift: 'mediapipe' = MediaPipe's own 3D.
  if (body.lift !== 'mediapipe') {
    const tL = performance.now();
    const run = deps.lift ?? (async (d: FrameDet[], a: number) => (await import('./lifter-runtime.js')).liftDetections(d, a));
    try {
      dets = await run(dets, aspect);
      lift = { model: 'rig-lifter', ms: Math.round(performance.now() - tL) };
    } catch (e) {
      if (body.lift === 'rig-lifter') throw new HttpError(503, `The rig lifter is not available on this server: ${(e as Error).message}`);
      deps.log?.(`video lift: rig lifter failed, using MediaPipe 3D: ${(e as Error).message}`);
      liftWarnings.push("the rig lifter could not run on the server; MediaPipe's own 3D was used");
    }
  }
  const v: VideoInput = { move: prompt, dets, files: [], aspect, subject: 'person', track: { facing: 'auto' }, ...(lift ? { retarget: RIG_LIFTER_RETARGET } : {}) };
  const layers = [...VIDEO_LAYERS_DEFAULT];
  let motion;
  try { motion = videoMotion(v); } catch (e) { throw new HttpError(422, `Could not build a motion from the landmarks: ${(e as Error).message}`); }
  const L = variantAL(v, motion, layers, { styleIdle });
  const headFillFrames = [...new Set(L.keys.map((k) => k.index))];
  let clip: HumanoidClip = L.clip;
  let variant: VideoRunInfo['variant'] = 'A+L';
  let headFill: VideoRunInfo['headFill'];
  const warnings: string[] = [...liftWarnings];
  let costUsd = 0;
  if (body.headFill) {
    if (!deps.hasKey()) throw new HttpError(503, 'Head fill needs the Decisions API, but OPENAI_API_KEY is not set on the server. Turn "Head fill" off to use the free A+L mode.');
    const crops = body.headFill.crops;
    if (!Array.isArray(crops) || !crops.length) throw new HttpError(400, 'headFill.crops: expected a non-empty array');
    if (crops.length > VIDEO_MAX_CROPS) throw new HttpError(400, `headFill.crops: at most ${VIDEO_MAX_CROPS}`);
    const wanted = new Set(headFillFrames);
    const pngs = new Map<number, Buffer>();
    for (const c of crops) {
      if (!c || !Number.isInteger(c.index) || !wanted.has(c.index)) throw new HttpError(400, `headFill.crops: index ${JSON.stringify(c?.index)} is not one of this clip's key frames`);
      if (typeof c.jpeg !== 'string' || c.jpeg.length > (VIDEO_CROP_MAX_BYTES * 4) / 3 + 8) throw new HttpError(400, 'headFill.crops: each crop must be a base64 JPEG under 1.5 MB');
      const buf = Buffer.from(c.jpeg, 'base64');
      if (!JPEG(buf)) throw new HttpError(400, 'headFill.crops: not a JPEG');
      // decode + re-encode: only pixels go on to the Decisions API; bounded size (the scripts' crops are <= 768 tall)
      let png: Buffer;
      try {
        const img = sharp(buf, { limitInputPixels: 4096 * 4096 });
        const meta = await img.metadata();
        png = await (meta.height && meta.height > 768 ? img.resize({ height: 768 }) : img).png().toBuffer();
      } catch { throw new HttpError(400, `headFill.crops: frame ${c.index} is not a readable JPEG`); }
      pngs.set(c.index, png);
    }
    const read = deps.readBins ?? ((png: Buffer) => readBins(png, { subject: 'person' }));
    const readings: Record<number, BinsReading> = {};
    const tH = performance.now();
    const todo = [...pngs.keys()];
    let i = 0;
    let failed = 0;
    await Promise.all(Array.from({ length: Math.min(6, todo.length) }, async () => {
      while (i < todo.length) {
        const idx = todo[i++];
        try {
          const r = await read(pngs.get(idx)!);
          readings[idx] = r;
          costUsd += r.costUsd;
        } catch (e) {
          failed++;
          deps.log?.(`video head fill: frame ${idx}: ${(e as Error).message}`);
        }
      }
    }));
    const n = Object.keys(readings).length;
    if (!n) throw new HttpError(502, 'Head fill failed: the Decisions API returned no reading. The A+L clip (without head fill) is still shown.');
    if (failed) warnings.push(`head fill: ${failed} of ${todo.length} key frames could not be read; those keys keep the video's head`);
    const missing = headFillFrames.filter((k) => !pngs.has(k)).length;
    if (missing) warnings.push(`head fill: ${missing} key frames had no crop (no person box); those keys keep the video's head`);
    clip = variantBL(v, L, readings, layers, ['head'], { styleIdle });
    variant = 'Bhd+L';
    headFill = { read: n, costUsd, latencyMs: Math.round(performance.now() - tH), ...(Object.values(readings)[0]?.model ? { model: Object.values(readings)[0].model } : {}) };
  }
  if (detected < dets.length) warnings.push(`no person in ${dets.length - detected} of ${dets.length} frames (bridged from the neighbours)`);
  // 25 fps for a video; a GIF keeps its own (uneven) frame times
  const gaps = dets.slice(1).map((d, k) => d.tMs - dets[k].tMs).sort((a, b) => a - b);
  const medGap = gaps.length ? gaps[gaps.length >> 1] : 1000 / VIDEO_FPS;
  const fps = Math.abs(medGap - 1000 / VIDEO_FPS) <= 1 ? VIDEO_FPS : Math.round(10000 / Math.max(1, medGap)) / 10;
  const info: VideoRunInfo = {
    variant, ...(name ? { name } : {}), frames: dets.length, detected, fps,
    spanS: Math.round(dets[dets.length - 1].tMs) / 1000, ...(Number.isFinite(body.sourceS) ? { sourceS: Number(body.sourceS) } : {}),
    aspect, layers, keys: L.keys.map((k) => ({ index: k.index, tMs: k.tMs, kind: k.kind })), headFillFrames,
    ...(headFill ? { headFill } : {}), computeMs: 0,
    ...(Number.isFinite(body.trackMs) ? { trackMs: Math.round(Number(body.trackMs)) } : {}),
    ...(typeof body.delegate === 'string' ? { delegate: body.delegate.slice(0, 8) } : {}), ...(lift ? { lift } : {}), warnings,
  };
  const judge = videoJudge(clip);
  info.computeMs = Math.round(performance.now() - t0);
  const decision = videoDecision(prompt, info, costUsd);
  return { prompt, decision, clip, judge, ts: Date.now(), video: info };
}

// ---------------- MediaPipe assets ----------------

const MP_WASM_DIR = `${REPO_ROOT}node_modules/@mediapipe/tasks-vision/wasm/`;
const MP_FILES: Record<string, { path: () => string; type: string }> = {
  'vision_wasm_internal.js': { path: () => MP_WASM_DIR + 'vision_wasm_internal.js', type: 'text/javascript' },
  'vision_wasm_internal.wasm': { path: () => MP_WASM_DIR + 'vision_wasm_internal.wasm', type: 'application/wasm' },
  'vision_wasm_module_internal.js': { path: () => MP_WASM_DIR + 'vision_wasm_module_internal.js', type: 'text/javascript' },
  'vision_wasm_module_internal.wasm': { path: () => MP_WASM_DIR + 'vision_wasm_module_internal.wasm', type: 'application/wasm' },
  'pose_landmarker_heavy.task': { path: () => `${REPO_ROOT}out/imagekeys/models/pose_landmarker_heavy.task`, type: 'application/octet-stream' },
};

let modelP: Promise<unknown> | undefined;

/** Serve a whitelisted MediaPipe asset (true), or false when the name is unknown. Downloads the model once if absent. */
export async function serveMediaPipe(name: string, res: ServerResponse): Promise<boolean> {
  const f = MP_FILES[name];
  if (!f) return false;
  let path = f.path();
  if (!existsSync(path) && name.endsWith('.task')) {
    // the scripts' copy (Google's model bucket, Apache-2.0), fetched once by the server, never by the page
    const { ensurePoseModel, POSE_MODEL_PATH } = await import('../humanoid/imagekeys/mediapipe.js');
    modelP ??= ensurePoseModel().finally(() => { modelP = undefined; });
    await modelP;
    path = `${REPO_ROOT}${POSE_MODEL_PATH}`;
  }
  if (!existsSync(path)) throw new HttpError(404, `MediaPipe asset ${name} is missing (run npm install)`);
  res.writeHead(200, { 'content-type': f.type, 'content-length': statSync(path).size, 'cache-control': 'max-age=86400' });
  createReadStream(path).pipe(res);
  return true;
}
