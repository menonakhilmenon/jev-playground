// Rig lifter runtime (Node only): runs the ONNX lifter (docs/video-guided-results/lifter.md) with onnxruntime-node on
// a clip's MediaPipe image landmarks and returns detections whose world landmarks are the lifter's 3D.
// The video default (VideoRunRequest.lift absent or 'rig-lifter'); lift: 'mediapipe' skips it. Loaded lazily.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FrameDet } from '../humanoid/videoguide/track.js';
import { lifterInput, withLiftedWorld, LIFTER_IN_CH, LIFTER_POINTS } from '../humanoid/videoguide/lifter.js';

/** Default model: the committed ONNX (data/lifter/rig-lifter.onnx); RIG_LIFTER_ONNX overrides. */
export const RIG_LIFTER_DEFAULT = 'data/lifter/rig-lifter.onnx';

type Ort = typeof import('onnxruntime-node');
interface Loaded { ort: Ort; session: import('onnxruntime-node').InferenceSession }
const sessions = new Map<string, Promise<Loaded>>();

export function lifterPath(root = process.cwd(), path?: string): string {
  return path ?? process.env.RIG_LIFTER_ONNX ?? join(root, RIG_LIFTER_DEFAULT);
}

async function load(path: string): Promise<Loaded> {
  if (!existsSync(path)) throw new Error(`rig lifter model not found: ${path}`);
  const ort = await import('onnxruntime-node');
  const session = await ort.InferenceSession.create(path, { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
  return { ort, session };
}

/** Raw model call: (T, 33, 3) normalised input -> (T, 33, 3) root-relative 3D (MediaPipe world convention). */
export async function runLifter(data: Float32Array, frames: number, path = lifterPath()): Promise<Float32Array> {
  if (!sessions.has(path)) sessions.set(path, load(path).catch((e) => { sessions.delete(path); throw e; }));
  const { ort, session } = await sessions.get(path)!;
  const x = new ort.Tensor('float32', data, [1, frames, LIFTER_POINTS, LIFTER_IN_CH]);
  const out = await session.run({ [session.inputNames[0]]: x });
  return out[session.outputNames[0]].data as Float32Array;
}

/** Detections -> the same detections with the lifter's world landmarks (image landmarks and visibility kept). */
export async function liftDetections(dets: FrameDet[], aspect: number, path?: string): Promise<FrameDet[]> {
  if (!dets.some((d) => d.image)) return dets;
  const { data, frames } = lifterInput(dets, aspect);
  const y = await runLifter(data, frames, path ?? lifterPath());
  return withLiftedWorld(dets, y);
}
