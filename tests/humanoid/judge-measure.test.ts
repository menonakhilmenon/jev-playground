// Judge measurement pieces (docs/gen-bench.md "Measurement"): k-sample averaging and the answer cache, reliability /
// ICC, the A/B bootstrap, soft splits and the facing yaw of realism v2.1. No network.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { ClipTrack } from '../../src/humanoid/motionlib/types.js';
import type { HumanoidClip, JointSample } from '../../src/humanoid/types.js';
import { compileClip } from '../../src/humanoid/compile.js';
import { DEMO_DECISIONS } from '../../src/humanoid/demo.js';
import { MemoryJudgeCache, defaultJudgeSamples, meanByName, requestKey, sampled } from '../../src/humanoid/judge/sampling.js';
import { diffBootstrap, pairedBootstrap, pearson, reliability, spearman, type AbObs } from '../../src/humanoid/judge/measure.js';
import { meanTier2Runs, meanVideo, judgeHumanoid } from '../../src/humanoid/judge/index.js';
import { gbdtContributions, gbdtContributionsSoft, gbdtMargin, normCdf, type GbdtModel } from '../../src/humanoid/realism/model.js';
import { facingYaws, yawTravel } from '../../src/humanoid/realism/features.js';
import { defaultRealismV2Variant, denseFramesV2, judgeRealismV2, trackToClip } from '../../src/humanoid/realism/v2.js';
import { sampleTrace } from '../../src/humanoid/index.js';
import { recommendedSampleCount } from '../../src/humanoid/judge/checks.js';

describe('judge sampling', () => {
  it('caches each sample index and only adds the missing ones', async () => {
    const cache = new MemoryJudgeCache();
    let calls = 0;
    const fn = async () => ++calls;
    expect(await sampled('k', 2, fn, cache)).toEqual([1, 2]);
    expect(await sampled('k', 2, fn, cache)).toEqual([1, 2]);
    expect(calls).toBe(2);
    expect(await sampled('k', 3, fn, cache)).toEqual([1, 2, 3]);
    expect(calls).toBe(3);
    expect(await sampled('other', 1, fn)).toEqual([4]);
  });
  it('drops failed samples and rethrows only when all fail', async () => {
    let i = 0;
    const flaky = async () => { if (i++ === 0) throw new Error('boom'); return 7; };
    expect(await sampled('f', 2, flaky)).toEqual([7]);
    await expect(sampled('g', 2, async () => { throw new Error('down'); })).rejects.toThrow('down');
  });
  it('keys requests by content', () => {
    expect(requestKey('tier2', Buffer.from('a'), 'p')).toBe(requestKey('tier2', Buffer.from('a'), 'p'));
    expect(requestKey('tier2', Buffer.from('a'), 'p')).not.toBe(requestKey('tier2', Buffer.from('b'), 'p'));
    expect(requestKey('tier2', Buffer.from('a'), 'p')).not.toBe(requestKey('video', Buffer.from('a'), 'p'));
  });
  it('reads JUDGE_SAMPLES', () => {
    expect(defaultJudgeSamples({})).toBe(1);
    expect(defaultJudgeSamples({ JUDGE_SAMPLES: '3' })).toBe(3);
    expect(defaultJudgeSamples({ JUDGE_SAMPLES: 'x' })).toBe(1);
  });
  it('averages Tier 2 runs and video results', () => {
    const run = (p: number) => ({ results: [{ name: 'matches_prompt', probability: p, latencyMs: 1 }, { name: 'beat_0_shows', probability: p / 2, latencyMs: 1 }], perBeat: [p / 2], model: 'm', latencyMs: 1, costUsd: 0.001, refusals: [] });
    const m = meanTier2Runs([run(0.2), run(0.6)]);
    expect(m.results.find((r) => r.name === 'matches_prompt')!.probability).toBeCloseTo(0.4);
    expect(m.perBeat[0]).toBeCloseTo(0.2);
    expect(m.costUsd).toBeCloseTo(0.002);
    const v = (x: number) => ({ scores: { natural: x, prompt: x }, motion: x, intent: x, costUsd: 0.0004, latencyMs: 5, model: 'm' });
    const mv = meanVideo([v(0.1), v(0.3), v(0.5)]);
    expect(mv.motion).toBeCloseTo(0.3);
    expect(mv.scores.prompt).toBeCloseTo(0.3);
    expect(meanByName([[{ name: 'a', probability: 1 }], [{ name: 'a', probability: 0 }, { name: 'b', probability: 0.5 }]])).toEqual([{ name: 'a', probability: 0.5 }, { name: 'b', probability: 0.5 }]);
  });
  it('judgeHumanoid takes k samples per LLM part and reuses cached answers', async () => {
    const clip = compileClip(DEMO_DECISIONS['wave-then-sit']);
    const trace = sampleTrace(clip, recommendedSampleCount(clip));
    let calls = 0;
    const fetchImpl = (async () => { calls++; return new Response(JSON.stringify({ model: 'm', answers: [{ type: 'predicate', name: 'matches_prompt', probability: calls % 2 ? 0.2 : 0.6 }], usage: { input_tokens: 10 } }), { status: 200 }); }) as typeof fetch;
    const cache = new MemoryJudgeCache();
    const opts = { tier2: true, video: false, samples: 2, cache, tier2Options: { fetchImpl, apiKey: 'test' } };
    const a = await judgeHumanoid({ clip, trace, sheetPng: Buffer.from('sheet') }, opts);
    expect(calls).toBe(2);
    expect(a.tier2!.find((r) => r.name === 'matches_prompt')!.probability).toBeCloseTo(0.4);
    const b = await judgeHumanoid({ clip, trace, sheetPng: Buffer.from('sheet') }, opts);
    expect(calls).toBe(2);
    expect(b.combined.score).toBe(a.combined.score);
  });
});

describe('measurement statistics', () => {
  it('ICC: pure noise -> 0, no noise -> 1, and the k-sample reliability grows', () => {
    expect(reliability([[1, 1, 1], [2, 2, 2], [3, 3, 3]]).icc1).toBeCloseTo(1);
    const noise = reliability([[0, 1], [1, 0], [0, 1], [1, 0]]);
    expect(noise.icc1).toBeCloseTo(0);
    expect(noise.withinSd).toBeGreaterThan(0.5);
    const r = reliability([[0, 0.2], [1, 1.2], [2, 1.8], [3, 3.1]]);
    expect(r.icc1).toBeGreaterThan(0.9);
    expect(r.iccK[2]).toBeGreaterThan(r.iccK[0]);
    expect(r.betweenSd).toBeGreaterThan(r.withinSd);
  });
  it('bootstrap: recovers a shift, and run-to-run spread widens the interval past the naive se', () => {
    const obs: AbObs[] = [];
    for (let p = 0; p < 20; p++) for (let run = 0; run < 3; run++) {
      const runFx = (run - 1) * 0.05;
      obs.push({ prompt: `p${p}`, arm: 'a', run: `a${run}`, value: p * 0.01 + runFx });
      obs.push({ prompt: `p${p}`, arm: 'b', run: `b${run}`, value: p * 0.01 + 0.03 - runFx });
    }
    const b = pairedBootstrap(obs, { draws: 800 });
    expect(b.diff).toBeCloseTo(0.03);
    expect(b.lo).toBeLessThan(0.03);
    expect(b.hi).toBeGreaterThan(0.03);
    expect(b.se).toBeGreaterThan(b.naiveSe);
    expect(pairedBootstrap([{ prompt: 'x', arm: 'a', run: 'r', value: 1 }]).prompts).toBe(0);
  });
  it('correlations', () => {
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4], [1, 4, 9, 100])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1);
  });
});

describe('soft splits', () => {
  const stump: GbdtModel = { base: 0, lr: 1, features: ['x', 'y'], trees: [[{ f: 0, thr: 1, l: 1, r: 2, v: 0 }, { f: -1, thr: 0, l: -1, r: -1, v: -1 }, { f: -1, thr: 0, l: -1, r: -1, v: 1 }]] } as unknown as GbdtModel;
  const margin = (c: { bias: number; contrib: number[] }) => c.bias + c.contrib.reduce((a, b) => a + b, 0);
  it('hard splits equal the plain contributions; soft ones ramp through the threshold', () => {
    for (const x of [0, 0.99, 1.01, 3]) expect(margin(gbdtContributionsSoft(stump, [x, 0], []))).toBeCloseTo(gbdtMargin(stump, [x, 0]));
    const soft = [{ g: (v: number) => v, sigma: 0.5 }, undefined];
    const ys = [-1, 0, 1, 2, 3].map((x) => margin(gbdtContributionsSoft(stump, [x, 0], soft)));
    expect(ys[2]).toBeCloseTo(0, 5);
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThan(ys[i - 1]);
    expect(ys[0]).toBeGreaterThan(-1.001);
    expect(ys[4]).toBeLessThan(1.001);
    expect(gbdtContributions(stump, [0, 0]).contrib[1]).toBe(0);
    expect(normCdf(0)).toBeCloseTo(0.5, 6);
    expect(normCdf(1.96)).toBeCloseTo(0.975, 3);
  });
});

describe('realism v2.1 facing yaw', () => {
  it('measures the pelvis + shoulder facing, wrapped', () => {
    const s = (deg: number): JointSample => {
      const r = (deg * Math.PI) / 180, lx = Math.cos(r), lz = -Math.sin(r);
      const w: Record<string, [number, number, number]> = { l_hip: [0.1 * lx, 1, 0.1 * lz], r_hip: [-0.1 * lx, 1, -0.1 * lz], l_shoulder: [0.2 * lx, 1.4, 0.2 * lz], r_shoulder: [-0.2 * lx, 1.4, -0.2 * lz] };
      return { t: 0, world: w as never, root: { x: 0, y: 0, z: 0, yaw: 0 } } as JointSample;
    };
    const y = facingYaws([s(0), s(10), s(170), s(-170)]);
    expect(y[0]).toBeCloseTo(0);
    expect(y[1]).toBeCloseTo(10);
    expect(yawTravel(y)).toBeCloseTo(10 + 160 + 20);
  });
  it('agrees with the root yaw on a real take and keeps it scoring above a compiled demo', () => {
    const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString('utf8')) as Record<string, ClipTrack>;
    const real = trackToClip(tracks.bandai_bye_happy);
    const fr = denseFramesV2(real);
    const root = yawTravel(fr.map((f) => f.root.yaw)), facing = yawTravel(facingYaws(fr));
    expect(facing / root).toBeGreaterThan(0.7);
    expect(facing / root).toBeLessThan(1.4);
    const gen: HumanoidClip = compileClip(DEMO_DECISIONS['wave-then-sit']);
    const a = judgeRealismV2(real, undefined, { variant: 'v2.1' }), b = judgeRealismV2(gen, undefined, { variant: 'v2.1' });
    expect(a.variant).toBe('v2.1');
    expect(a.logit).toBeGreaterThan(b.logit);
    expect(judgeRealismV2(gen, undefined, { variant: 'v2' }).variant).toBe('v2');
    expect(defaultRealismV2Variant({})).toBe('v2.1');
    expect(defaultRealismV2Variant({ REALISM_V2: 'v2' })).toBe('v2');
  });

  it('diffBootstrap: matched pairs, zero diffs give a zero interval', () => {
    const z = diffBootstrap(Array.from({ length: 10 }, (_, i) => ({ prompt: `p${i % 5}`, diff: 0 })));
    expect(z.diff).toBe(0); expect(z.se).toBe(0); expect(z.prompts).toBe(5);
    const rows = Array.from({ length: 40 }, (_, i) => ({ prompt: `p${i % 10}`, diff: 0.02 + ((i * 7919) % 13) / 1000 - 0.006 }));
    const b = diffBootstrap(rows, { draws: 600 });
    expect(b.diff).toBeGreaterThan(0.015); expect(b.lo).toBeGreaterThan(0); expect(b.pUp).toBe(1);
  });
});
