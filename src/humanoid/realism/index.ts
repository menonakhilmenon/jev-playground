// Realism judge: does this clip MOVE like real motion capture?
//   judgeRealism(clip, trace?)                      -> learned tree model only (free, ~ms)
//   await judgeRealism(clip, trace, {decisions: true}) -> + Decisions API motion-summary judge, ensembled
//   realismPerBeat(clip, trace?)                    -> one score per beat window (credit assignment for the learner)
// Node-only (loads data/realism/model.json and pose-pool.json lazily); features/model code is pure.
import { readFileSync } from 'node:fs';
import type { HumanoidClip, JointSample, JointTrace } from '../types.js';
import { beatTimes } from '../sample.js';
import { denseTrace } from './augment.js';
import { computeFeatures, sliceSamples, type WindowFeatures } from './features.js';
import { gbdtContributions, parseModel, sigmoid, type RealismModelFile } from './model.js';
import type { PosePool } from './posepool.js';
import { explain, flagsFor, REALISM_FLAGS, type Explanation, type RealismFlag } from './explain.js';
import { judgeRealismDecisions, type DecisionsRealismOptions, type DecisionsRealismResult } from './decisions-judge.js';

export interface RealismOptions {
  model?: RealismModelFile;
  pool?: PosePool;
  /** Exclude this real source clip from the pose pool (scoring real clips without leakage). */
  excludeSource?: string;
  /** Add Model B (Decisions API) and ensemble. Costs one API call (~$0.0003). */
  decisions?: boolean;
  decisionsOptions?: DecisionsRealismOptions;
  /** Window length / stride for clips longer than windowMs (default 3000 / 1000). */
  windowMs?: number;
  strideMs?: number;
}

export interface RealismWindow { t0: number; t1: number; score: number }

export interface RealismResult {
  /** 0..1, probability-like: 1 = moves like real mocap. */
  score: number;
  /**
   * Mean window logit of the tree model (unbounded). The probability saturates near 0 for clearly generated clips;
   * the logit keeps improving as individual problems are fixed, so it is the better shaping signal for a learner.
   */
  logit: number;
  model: 'tree' | 'decisions' | 'ensemble';
  flags: Record<RealismFlag, boolean>;
  explanations: string[];
  /** Structured explanations (worst window): feature, logit contribution, time span. */
  details: Explanation[];
  windows: RealismWindow[];
  treeScore: number;
  decisions?: DecisionsRealismResult;
  latencyMs: number;
  costUsd: number;
}

const DATA = (f: string) => new URL(`../../../data/realism/${f}`, import.meta.url);
let cachedModel: RealismModelFile | undefined;
let cachedPool: PosePool | undefined;
export function loadRealismModel(): RealismModelFile {
  return (cachedModel ??= parseModel(readFileSync(DATA('model.json'), 'utf8')));
}
export function loadPosePool(): PosePool {
  return (cachedPool ??= JSON.parse(readFileSync(DATA('pose-pool.json'), 'utf8')) as PosePool);
}

/** Uses the given trace when it is dense (median step 20-45 ms), else samples the clip at 30 Hz. */
export function denseSamples(clip: HumanoidClip, trace?: JointTrace): JointSample[] {
  const s = trace?.samples;
  if (s && s.length >= 6) {
    const dts = s.slice(1).map((x, i) => x.t - s[i].t).sort((a, b) => a - b);
    const med = dts[Math.floor(dts.length / 2)];
    if (med >= 20 && med <= 45) return s;
  }
  return denseTrace(clip).samples;
}

export interface ScoredWindow { t0: number; t1: number; prob: number; margin: number; features: WindowFeatures; contrib: number[] }

export function scoreWindow(samples: JointSample[], opts: RealismOptions = {}): ScoredWindow {
  const model = opts.model ?? loadRealismModel();
  const wf = computeFeatures(samples, { pool: opts.pool ?? loadPosePool(), excludeSource: opts.excludeSource });
  const x = model.features.map((f) => wf.values[f] ?? 0);
  const { bias, contrib } = gbdtContributions(model.gbdt, x);
  const margin = bias + contrib.reduce((a, b) => a + b, 0);
  return { t0: wf.t0, t1: wf.t1, prob: sigmoid(margin), margin, features: wf, contrib };
}

export function clipWindows(durationMs: number, windowMs = 3000, strideMs = 1000): Array<[number, number]> {
  if (durationMs <= windowMs + 1000) return [[0, durationMs]];
  const out: Array<[number, number]> = [];
  for (let s = 0; s + windowMs <= durationMs; s += strideMs) out.push([s, s + windowMs]);
  if (durationMs - out[out.length - 1][1] > 1) out.push([durationMs - windowMs, durationMs]);
  return out;
}

function treeJudge(clip: HumanoidClip, trace: JointTrace | undefined, opts: RealismOptions) {
  const t0 = performance.now();
  const model = opts.model ?? loadRealismModel();
  const samples = denseSamples(clip, trace);
  const end = samples[samples.length - 1].t;
  const scored = clipWindows(end - samples[0].t, opts.windowMs, opts.strideMs)
    .map(([a, b]) => sliceSamples(samples, samples[0].t + a, samples[0].t + b))
    .filter((s) => s.length >= 6)
    .map((s) => ({ samples: s, w: scoreWindow(s, { ...opts, model }) }));
  if (!scored.length) throw new Error(`judgeRealism: clip ${clip.id} too short (${end} ms)`);
  const worst = scored.reduce((a, b) => (b.w.prob < a.w.prob ? b : a));
  const flags = Object.fromEntries(REALISM_FLAGS.map((f) => [f, false])) as Record<RealismFlag, boolean>;
  for (const { w } of scored) {
    const fl = flagsFor(w.features, model.realRefs);
    for (const f of REALISM_FLAGS) flags[f] ||= fl[f];
  }
  const details = explain(worst.w.features, model.features, worst.w.contrib, model.realRefs);
  const score = scored.reduce((a, s) => a + s.w.prob, 0) / scored.length;
  const logit = scored.reduce((a, s) => a + s.w.margin, 0) / scored.length;
  return { model, score, logit, flags, details, worst, windows: scored.map(({ w }) => ({ t0: w.t0, t1: w.t1, score: w.prob })), latencyMs: performance.now() - t0 };
}

/** Realism of a whole clip: mean window probability; explanations and flags from the least realistic window. */
export function judgeRealism(clip: HumanoidClip, trace?: JointTrace, opts?: RealismOptions & { decisions?: false }): RealismResult;
export function judgeRealism(clip: HumanoidClip, trace: JointTrace | undefined, opts: RealismOptions & { decisions: true }): Promise<RealismResult>;
export function judgeRealism(clip: HumanoidClip, trace?: JointTrace, opts: RealismOptions = {}): RealismResult | Promise<RealismResult> {
  const t = treeJudge(clip, trace, opts);
  const base: RealismResult = {
    score: t.score,
    logit: t.logit,
    model: 'tree',
    flags: t.flags,
    explanations: t.details.map((d) => d.text),
    details: t.details,
    windows: t.windows,
    treeScore: t.score,
    latencyMs: t.latencyMs,
    costUsd: 0,
  };
  if (!opts.decisions) return base;
  return (async () => {
    const d = await judgeRealismDecisions(t.worst.samples, t.worst.w.features, t.model.realRefs, opts.decisionsOptions);
    const treeAtWindow = t.worst.w.prob;
    // Ensemble on the judged window: mean of tree and Decisions scores; shift the clip score by the same amount.
    const ens = (treeAtWindow + d.score) / 2;
    const flags = { ...base.flags };
    for (const f of REALISM_FLAGS) if ((d.predicates[f] ?? 0) > 0.5) flags[f] = true;
    return {
      ...base,
      score: Math.min(1, Math.max(0, t.score + (ens - treeAtWindow))),
      model: 'ensemble' as const,
      flags,
      decisions: d,
      latencyMs: t.latencyMs + d.latencyMs,
      costUsd: d.costUsd,
    };
  })();
}

export interface BeatRealism { beatIndex: number; startMs: number; endMs: number; score: number; logit: number; explanations: string[] }

/**
 * One realism score per beat: the window [start - 250 ms, end + 250 ms] around each beat, widened symmetrically to
 * at least 1.5 s (the shortest training window) and clamped to the clip.
 */
export function realismPerBeat(clip: HumanoidClip, trace?: JointTrace, opts: RealismOptions = {}): BeatRealism[] {
  const model = opts.model ?? loadRealismModel();
  const samples = denseSamples(clip, trace);
  const end = samples[samples.length - 1].t;
  const spans = beatTimes(clip);
  const beats = spans.length ? spans : [{ beatIndex: 0, startMs: 0, endMs: end }];
  return beats.map((b) => {
    let a = b.startMs - 250, z = b.endMs + 250;
    const need = 1500 - (z - a);
    if (need > 0) { a -= need / 2; z += need / 2; }
    if (a < 0) { z -= a; a = 0; }
    if (z > end) { a = Math.max(0, a - (z - end)); z = end; }
    const s = sliceSamples(samples, a, z);
    if (s.length < 6) return { beatIndex: b.beatIndex, startMs: b.startMs, endMs: b.endMs, score: NaN, logit: NaN, explanations: ['window too short'] };
    const w = scoreWindow(s, { ...opts, model });
    return { beatIndex: b.beatIndex, startMs: b.startMs, endMs: b.endMs, score: w.prob, logit: w.margin, explanations: explain(w.features, model.features, w.contrib, model.realRefs).map((e) => e.text) };
  });
}

export { computeFeatures, FEATURES, MODEL_FEATURES, type WindowFeatures } from './features.js';
export { REALISM_FLAGS, type RealismFlag, type Explanation } from './explain.js';
export type { RealismModelFile } from './model.js';
