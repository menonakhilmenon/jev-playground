// Uniform-rate motion series for the quality scorecard: every clip (real mocap or generated) is resampled at the
// same fixed rate through the engine's own sampler (sampleClip + fk), so the metrics compare like with like.
// Deterministic, no IO.
import { JOINTS, type HumanoidClip, type JointName, type RootTransform, type Vec3 } from '../types.js';
import { sampleClip } from '../sample.js';
import { eulerToQuat, fk } from '../skeleton.js';

export type Quat = [number, number, number, number];

export interface MotionSeries {
  id: string;
  fps: number;
  durationMs: number;
  /** Sample times, ms: i * 1000 / fps, i = 0..n-1 (the last sample is clamped to durationMs). */
  t: number[];
  /** World joint positions per frame, indexed like JOINTS. */
  world: Vec3[][];
  root: RootTransform[];
  /** Local joint rotations per frame (x, y, z, w), indexed like JOINTS. */
  local: Quat[][];
}

export const SERIES_FPS = 30;

/** Resample a clip at `fps` (default 30). n = floor(duration * fps) + 1 frames, plus the end frame if not on the grid. */
export function clipSeries(clip: HumanoidClip, fps = SERIES_FPS): MotionSeries {
  const step = 1000 / fps;
  const t: number[] = [];
  for (let i = 0; i * step <= clip.durationMs + 1e-6; i++) t.push(i * step);
  if (clip.durationMs - t[t.length - 1] > step / 2) t.push(clip.durationMs);
  const world: Vec3[][] = [];
  const root: RootTransform[] = [];
  const local: Quat[][] = [];
  for (const tm of t) {
    const s = sampleClip(clip, tm);
    const w = fk(s.joints, s.root);
    world.push(JOINTS.map((j) => w[j]));
    root.push(s.root);
    local.push(
      JOINTS.map((j) => {
        const q = eulerToQuat(s.joints[j]);
        return [q.x, q.y, q.z, q.w] as Quat;
      }),
    );
  }
  return { id: clip.id, fps, durationMs: clip.durationMs, t, world, root, local };
}

export const jointIndex = (j: JointName): number => JOINTS.indexOf(j);

/** Clip with all key times scaled by `factor` (factor < 1 compresses: 1/3 = 3x faster). For sanity checks. */
export function timeScaled(clip: HumanoidClip, factor: number, id = `${clip.id}~x${factor.toFixed(2)}`): HumanoidClip {
  return { ...clip, id, durationMs: Math.round(clip.durationMs * factor), keys: clip.keys.map((k) => ({ ...k, tMs: Math.round(k.tMs * factor) })) };
}

/** Clip that holds the pose at `atMs` for the whole duration (a frozen statue). For sanity checks. */
export function frozenAt(clip: HumanoidClip, atMs: number, id = `${clip.id}~frozen`): HumanoidClip {
  const s = sampleClip(clip, atMs);
  const k = { tMs: 0, beatIndex: 0, joints: s.joints, root: s.root, easing: 'linear', kind: 'pose' as const };
  return { ...clip, id, keys: [k, { ...k, tMs: clip.durationMs }] };
}

/** Root path spread (m) of a clip: max of the x and z ranges. */
export function rootSpread(clip: HumanoidClip): number {
  const xs = clip.keys.map((k) => k.root.x);
  const zs = clip.keys.map((k) => k.root.z);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
}

/** Same clip with the root held at x = z = 0 (the render page fogs long walks; show them in place). */
export function inPlace(clip: HumanoidClip): HumanoidClip {
  return { ...clip, id: `${clip.id}-inplace`, keys: clip.keys.map((k) => ({ ...k, root: { ...k.root, x: 0, z: 0 } })) };
}
