// Realism judge v2 (improvement #10, docs/judges.md): the v1 tree model's motion-texture features plus the blandness
// features (features-v2.ts), retrained on all 174 motionlib takes vs generated clips from every recorded pipeline
// version, with group k-fold CV by performer (real) / prompt (generated). Additive: v1 (index.ts, model.json) is
// unchanged.
//
//   judgeRealismV2(clip)                         -> full model
//   judgeRealismV2(clip, undefined, { groupKey }) -> the CV fold model trained WITHOUT that group (out-of-fold scoring
//                                                    for benchmarks / re-judging history), when the group is known
//
// The clip is always resampled at 30 Hz through the engine's sampler (local rotations are needed for the stance,
// gaze and wrist features, and a JointTrace does not carry them); a given trace is ignored.
// Node-only (reads data/realism/model-v2.json lazily).
import { readFileSync } from 'node:fs';
import type { HumanoidClip, JointTrace, PoseKey } from '../types.js';

import { sampleClip } from '../sample.js';
import { fk } from '../skeleton.js';
import { decodeFrame } from '../motionlib/track.js';
import type { ClipTrack } from '../motionlib/types.js';
import { computeFeaturesV2, type V2Frame } from './features-v2.js';
import { gbdtContributions, sigmoid, type FeatureRef, type GbdtModel } from './model.js';
import type { PosePool } from './posepool.js';
import { clipWindows, loadPosePool } from './index.js';

export interface RealismV2Cv {
  k: number;
  auc: number;
  aucV1Features: number;
  byKind: Record<string, { n: number; auc: number; aucV1: number }>;
  bySource: Record<string, { n: number; auc: number; aucV1: number }>;
}

export interface RealismV2File {
  version: 2;
  createdAt: string;
  features: string[];
  full: GbdtModel;
  folds: GbdtModel[];
  /** group key (realismGroupKey) -> CV fold whose model was trained without that group. */
  groupFold: Record<string, number>;
  realRefs: Record<string, FeatureRef>;
  cv: RealismV2Cv;
}

export interface RealismV2Result {
  /** Mean window probability of "real mocap" (0..1). */
  score: number;
  /** Mean window margin (unbounded; better shaping signal than the saturating probability). */
  logit: number;
  windows: { t0: number; t1: number; score: number }[];
  /** Largest mean |contribution| features (+ = toward real), averaged over windows. */
  top: { feature: string; contrib: number; value: number }[];
  /** The CV fold used (when groupKey mapped to one); absent = full model. */
  fold?: number;
  latencyMs: number;
}

/** Group used for CV and out-of-fold scoring: a real performer, or a generated clip's normalized prompt. */
export function realismGroupKey(x: { kind: 'real'; performer: string } | { kind: 'gen'; prompt: string }): string {
  return x.kind === 'real' ? `perf:${x.performer}` : `prompt:${x.prompt.toLowerCase().replace(/\s+/g, ' ').trim()}`;
}

let cached: RealismV2File | undefined;
export function loadRealismV2(): RealismV2File {
  return (cached ??= JSON.parse(readFileSync(new URL('../../../data/realism/model-v2.json', import.meta.url), 'utf8')) as RealismV2File);
}

/** Dense frames (world positions + local rotations) at hz, same sample-count rule as denseTrace. */
export function denseFramesV2(clip: HumanoidClip, hz = 30): V2Frame[] {
  const n = Math.max(2, Math.ceil((clip.durationMs / 1000) * hz) + 1);
  return Array.from({ length: n }, (_, i) => {
    const t = Math.round((clip.durationMs * i) / (n - 1));
    const s = sampleClip(clip, t);
    return { t, world: fk(s.joints, s.root), root: s.root, joints: s.joints };
  });
}

/** A stored motionlib track (30 fps) as a clip: one linear key per frame. */
export function trackToClip(track: ClipTrack, prompt = track.clip): HumanoidClip {
  const dt = 1000 / track.fps;
  const keys: PoseKey[] = track.frames.map((a, k) => {
    const f = decodeFrame(a);
    return { tMs: Math.round(k * dt), beatIndex: 0, joints: f.joints, root: f.root, easing: 'linear', kind: 'pose' };
  });
  keys[0] = { ...keys[0], beatIndex: -1 };
  return { id: track.clip, prompt, durationMs: keys[keys.length - 1].tMs, keys };
}

/** Pose-pool source excluded for a clip: explicit, else the clip id before any `~variant` suffix when it is a pool source. */
export function poolExclusion(clipId: string, pool: PosePool, explicit?: string): string | undefined {
  if (explicit) return explicit;
  const base = clipId.split('~')[0];
  return pool.sources.includes(base) ? base : undefined;
}

export function featureRow(features: string[], values: Record<string, number>): number[] {
  return features.map((f) => values[f] ?? 0);
}

export interface JudgeRealismV2Options {
  groupKey?: string;
  model?: RealismV2File;
  pool?: PosePool;
  /** Pose-pool source to exclude (default: the clip's own id when it is a real pool clip). */
  excludeSource?: string;
}

export function judgeRealismV2(clip: HumanoidClip, _trace?: JointTrace, opts: JudgeRealismV2Options = {}): RealismV2Result {
  const t0 = performance.now();
  const file = opts.model ?? loadRealismV2();
  const fold = opts.groupKey !== undefined ? file.groupFold[opts.groupKey] : undefined;
  const model = fold !== undefined && file.folds[fold] ? file.folds[fold] : file.full;
  const pool = opts.pool ?? loadPosePool();
  const excludeSource = poolExclusion(clip.id, pool, opts.excludeSource);
  const frames = denseFramesV2(clip);
  const start = frames[0].t, end = frames[frames.length - 1].t;
  const wins = clipWindows(end - start)
    .map(([a, b]) => frames.filter((f) => f.t >= start + a - 1e-6 && f.t <= start + b + 1e-6))
    .filter((s) => s.length >= 6);
  if (!wins.length) throw new Error(`judgeRealismV2: clip ${clip.id} too short (${clip.durationMs} ms)`);
  const contribSum = new Array(model.features.length).fill(0);
  const valSum = new Array(model.features.length).fill(0);
  const windows: RealismV2Result['windows'] = [];
  let probSum = 0, marginSum = 0;
  for (const w of wins) {
    const f = computeFeaturesV2(w, { pool, excludeSource });
    const x = featureRow(model.features, f.values);
    const { bias, contrib } = gbdtContributions(model, x);
    const m = bias + contrib.reduce((a, b) => a + b, 0);
    probSum += sigmoid(m); marginSum += m;
    contrib.forEach((c, k) => { contribSum[k] += c; valSum[k] += x[k]; });
    windows.push({ t0: f.t0, t1: f.t1, score: sigmoid(m) });
  }
  const W = wins.length;
  const top = model.features
    .map((feature, k) => ({ feature, contrib: contribSum[k] / W, value: valSum[k] / W }))
    .sort((a, b) => Math.abs(b.contrib) - Math.abs(a.contrib))
    .slice(0, 6);
  return { score: probSum / W, logit: marginSum / W, windows, top, ...(fold !== undefined ? { fold } : {}), latencyMs: performance.now() - t0 };
}

