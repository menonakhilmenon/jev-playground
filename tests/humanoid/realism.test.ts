// Realism judge: features, CV splits, model I/O, explanations, monotonic sanity. No network.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HumanoidClip } from '../../src/humanoid/types.js';
import { compileClip } from '../../src/humanoid/compile.js';
import { DEMO_DECISIONS } from '../../src/humanoid/demo.js';
import { compressClip, denseTrace, freezeClip, keyframeClip, mirrorClip, mulberry32, syncClip } from '../../src/humanoid/realism/augment.js';
import { computeFeatures, FEATURE_NAMES, jointMoves, MODEL_FEATURES, sliceSamples } from '../../src/humanoid/realism/features.js';
import {
  gbdtContributions, gbdtMargin, groupKFold, parseModel, rocAuc, rocAucWeighted, serializeModel, sigmoid, trainGbdt, type RealismModelFile,
} from '../../src/humanoid/realism/model.js';
import { describeFeature, explain, flagsFor, REALISM_FLAGS } from '../../src/humanoid/realism/explain.js';
import { judgeRealism, loadPosePool, loadRealismModel, realismPerBeat, scoreWindow } from '../../src/humanoid/realism/index.js';
import { buildRealismRequest, motionSummary } from '../../src/humanoid/realism/decisions-judge.js';
import { judgeHumanoid } from '../../src/humanoid/judge/index.js';

const REAL = JSON.parse(readFileSync('data/mocap/examples/bandai_bye_happy.json', 'utf8')) as HumanoidClip;
// Plain key interpolation of a compiled clip (drops the compiler's optional overlap/idle layers, which are in flux):
// the pose-to-pose baseline the realism judge must reject.
const COMPILED = compileClip(DEMO_DECISIONS['wave-then-sit']);
const GEN: HumanoidClip = { id: COMPILED.id, prompt: COMPILED.prompt, durationMs: COMPILED.durationMs, keys: COMPILED.keys };

describe('realism features', () => {
  it('are deterministic and finite for every feature', () => {
    const s = denseTrace(REAL).samples.slice(0, 90);
    const pool = loadPosePool();
    const a = computeFeatures(s, { pool });
    const b = computeFeatures(structuredClone(s), { pool });
    expect(a.values).toEqual(b.values);
    expect(Object.keys(a.values).sort()).toEqual([...FEATURE_NAMES].sort());
    for (const v of Object.values(a.values)) expect(Number.isFinite(v)).toBe(true);
  });

  it('separate a frozen generated clip from real motion on the obvious stats', () => {
    const real = computeFeatures(denseTrace(REAL).samples.slice(0, 90));
    const gen = computeFeatures(denseTrace(GEN).samples);
    expect(gen.values.still_frac_05).toBeGreaterThan(real.values.still_frac_05);
    expect(gen.values.env_p10).toBeLessThan(real.values.env_p10);
  });

  it('leave-one-clip-out pose distance is larger than with the clip itself in the pool', () => {
    const pool = loadPosePool();
    const real = loadRealClipOrExample('bandai_bow_normal');
    const s = denseTrace(real).samples.slice(0, 90);
    const withSelf = computeFeatures(s, { pool }).values.pose_dist_med;
    const loo = computeFeatures(s, { pool, excludeSource: real.id }).values.pose_dist_med;
    expect(loo).toBeGreaterThanOrEqual(withSelf);
  });

  it('jointMoves finds one bell-shaped movement', () => {
    const v = Array.from({ length: 30 }, (_, i) => Math.sin((Math.PI * i) / 29) ** 2);
    const m = jointMoves('l_wrist', v);
    expect(m).toHaveLength(1);
    expect(m[0].peak).toBeGreaterThan(10);
  });

  it('hard-negative transforms are deterministic and keep keys sorted', () => {
    for (const f of [(c: HumanoidClip) => keyframeClip(c, mulberry32(3)), (c: HumanoidClip) => freezeClip(c, mulberry32(3)).clip, (c: HumanoidClip) => syncClip(c, mulberry32(3)), (c: HumanoidClip) => compressClip(c), mirrorClip]) {
      const a = f(REAL), b = f(REAL);
      expect(a).toEqual(b);
      for (let i = 1; i < a.keys.length; i++) expect(a.keys[i].tMs).toBeGreaterThan(a.keys[i - 1].tMs);
    }
  });
});

describe('realism model', () => {
  it('group k-fold never splits a group across folds', () => {
    const groups = Array.from({ length: 500 }, (_, i) => (i % 3 ? `real:${i % 37}` : `gen:${i % 11}`));
    const folds = groupKFold(groups, 5, 1, (g) => g.split(':')[0]);
    const foldOf = new Map<string, number>();
    groups.forEach((g, i) => {
      if (foldOf.has(g)) expect(foldOf.get(g)).toBe(folds[i]);
      foldOf.set(g, folds[i]);
    });
    expect(new Set(folds).size).toBe(5);
    if (existsSync('data/realism/dataset.json')) {
      const ds = JSON.parse(readFileSync('data/realism/dataset.json', 'utf8')) as { rows: Array<{ g: string; k: string }> };
      const f = groupKFold(ds.rows.map((r) => r.g), 5, 1, (g) => (g.startsWith('real:') ? 'real' : 'gen'));
      const seen = new Map<string, number>();
      ds.rows.forEach((r, i) => {
        // windows of one clip (and its hard negatives / mirror) all share a group, hence a fold
        const key = r.k.split('~')[0];
        if (r.g.startsWith('real:')) expect(r.g).toBe(`real:${key}`);
        if (seen.has(r.g)) expect(seen.get(r.g)).toBe(f[i]);
        seen.set(r.g, f[i]);
      });
    }
  });

  it('GBDT learns a toy problem, round-trips through JSON, and contributions sum to the margin', () => {
    const rng = mulberry32(5);
    const X = Array.from({ length: 400 }, () => [rng(), rng(), rng()]);
    const y = X.map((x) => (x[0] + 0.5 * x[1] > 0.8 ? 1 : 0));
    const m = trainGbdt(X, y, y.map(() => 1), ['a', 'b', 'c'], { rounds: 40 });
    expect(rocAuc(X.map((x) => gbdtMargin(m, x)), y)).toBeGreaterThan(0.95);
    const file: RealismModelFile = { version: 1, createdAt: 'x', features: ['a', 'b', 'c'], gbdt: m, realRefs: {}, fakeRefs: {} };
    const back = parseModel(serializeModel(file));
    for (const x of X.slice(0, 50)) {
      expect(gbdtMargin(back.gbdt, x)).toBeCloseTo(gbdtMargin(m, x), 4);
      const { bias, contrib } = gbdtContributions(back.gbdt, x);
      expect(bias + contrib.reduce((a, b) => a + b, 0)).toBeCloseTo(gbdtMargin(back.gbdt, x), 6);
    }
    expect(() => parseModel('{"version":2}')).toThrow();
  });

  it('weighted AUC equals plain AUC with unit weights', () => {
    const s = [0.1, 0.4, 0.35, 0.8, 0.8], l = [0, 0, 1, 1, 0];
    expect(rocAucWeighted(s, l, s.map(() => 1))).toBeCloseTo(rocAuc(s, l), 10);
  });

  it('shipped model loads and uses the model features', () => {
    const m = loadRealismModel();
    expect(m.features).toEqual(MODEL_FEATURES);
    expect(m.gbdt.trees.length).toBeGreaterThan(10);
  });
});

describe('realism judge', () => {
  it('scores real motion above generated motion, fast, with explanations', () => {
    const real = judgeRealism(REAL, undefined, { excludeSource: REAL.id });
    const gen = judgeRealism(GEN);
    expect(real.score).toBeGreaterThan(gen.score);
    expect(gen.score).toBeLessThan(0.2);
    expect(gen.model).toBe('tree');
    expect(gen.costUsd).toBe(0);
    expect(gen.explanations.length).toBeGreaterThan(0);
    expect(Object.keys(gen.flags).sort()).toEqual([...REALISM_FLAGS].sort());
    expect(gen.latencyMs).toBeLessThan(500);
  });

  it('monotonic sanity: a frozen-hold variant of a real clip scores lower than the original', () => {
    const real = loadRealClipOrExample('bandai_bye_happy');
    const orig = judgeRealism(real, undefined, { excludeSource: real.id }).score;
    const frozen = judgeRealism(freezeClip(real, mulberry32(11)).clip, undefined, { excludeSource: real.id }).score;
    expect(frozen).toBeLessThan(orig);
  });

  it('per-beat scores cover every beat', () => {
    const beats = realismPerBeat(GEN);
    expect(beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const b of beats) expect(b.score).toBeGreaterThanOrEqual(0);
  });

  it('explanations name joints and time windows', () => {
    const s = denseTrace(GEN).samples;
    const w = scoreWindow(s);
    const ex = explain(w.features, loadRealismModel().features, w.contrib, loadRealismModel().realRefs);
    expect(ex.length).toBeGreaterThan(0);
    expect(ex.some((e) => /\d\.\d s|\d+(\.\d+)? s at/.test(e.text))).toBe(true);
    const wf = { ...w.features, values: { ...w.features.values, onset_sync_max: 12, peak_sync_frac: 0.8 }, evidence: { ...w.features.evidence, onset_sync_max: { t0: 900, joints: ['head', 'l_wrist'], count: 12 } } };
    expect(describeFeature('onset_sync_max', wf)).toBe('onsets synchronized within 40 ms across 12 joints at 0.9 s (head, l wrist); 80% of movements start and peak in lockstep');
    const flags = flagsFor(w.features, loadRealismModel().realRefs);
    expect(flags.frozen_holds || flags.lacks_weight_shift).toBe(true);
  });

  it('Decisions request carries the summary as input_json and asks score + 5 predicates', () => {
    const s = denseTrace(GEN).samples;
    const wf = computeFeatures(s);
    const req = buildRealismRequest(motionSummary(s, wf, loadRealismModel().realRefs));
    const msg = (req.input as Array<{ content: Array<{ type: string; data?: unknown }> }>)[0];
    const json = msg.content.find((c) => c.type === 'input_json');
    expect(json?.data).toBeTruthy();
    expect(req.questions.map((q) => q.name)).toEqual(['realism', ...REALISM_FLAGS]);
    expect(req.questions[0].type).toBe('score');
  });

  it('judge hook is opt-in and leaves the reward unchanged', async () => {
    const trace = denseTrace(GEN);
    const base = await judgeHumanoid({ clip: GEN, trace });
    const withR = await judgeHumanoid({ clip: GEN, trace }, { realism: true });
    expect(base.realism).toBeUndefined();
    expect(withR.realism?.score).toBeGreaterThanOrEqual(0);
    expect(withR.reward).toBe(base.reward);
  });

  it('sigmoid of the window margin is the window probability', () => {
    const w = scoreWindow(sliceSamples(denseTrace(REAL).samples, 0, 3000), { excludeSource: REAL.id });
    expect(w.prob).toBeCloseTo(sigmoid(w.margin), 10);
  });
});

function loadRealClipOrExample(id: string): HumanoidClip {
  const p = `out/mocap/clips/${id}.json`;
  if (existsSync(p)) return JSON.parse(readFileSync(p, 'utf8')) as HumanoidClip;
  return REAL;
}
