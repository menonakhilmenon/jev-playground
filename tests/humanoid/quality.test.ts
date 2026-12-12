import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HumanoidClip } from '../../src/humanoid/types.js';
import { compileClip, DEMO_DECISIONS, sampleTrace } from '../../src/humanoid/index.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { compileClipDetailed } from '../../src/humanoid/compile.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/index.js';
import {
  clipFeatures, clipSeries, comparePrompt, components, findBursts, frozenAt, headline, lockstepStats, nearestDistances,
  pearson, poseDescriptors, quantile, timeScaled, wasserstein1, WEIGHTS, type PhysicsSummary, type PromptMetrics,
} from '../../src/humanoid/quality/index.js';
import { buildScorecard, compareMarkdown, historyRow, promptScore, scorecardMarkdown, type PromptRow } from '../../src/humanoid/quality/scorecard.js';

const load = (id: string): HumanoidClip => JSON.parse(readFileSync(`data/mocap/examples/${id}.json`, 'utf8'));
const WAVE = load('bandai_bye_happy');
const SIT = load('cmu_143_18_sit_getup');

function physics(clip: HumanoidClip): PhysicsSummary {
  const r = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)));
  const fails = r.filter((c) => !c.pass).map((c) => c.name);
  return { passRate: r.filter((c) => c.pass).length / r.length, hardFails: fails.filter((n) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(n)).length, fails };
}

/** Score `gen` against `real`, with the pose pool = the two example clips. */
function score(gen: HumanoidClip, real: HumanoidClip): { m: PromptMetrics; h: number } {
  const pool = [...poseDescriptors(clipSeries(WAVE)), ...poseDescriptors(clipSeries(SIT))];
  const gs = clipSeries(gen);
  const m = comparePrompt(clipFeatures(gs), clipFeatures(clipSeries(real)), { genNearest: nearestDistances(poseDescriptors(gs), pool) }, { gen: physics(gen), real: physics(real) });
  return { m, h: headline(components(m)) };
}

describe('numeric helpers', () => {
  it('wasserstein1 is 0 for equal samples and equals the shift for shifted ones', () => {
    const a = Array.from({ length: 100 }, (_, i) => i / 10);
    expect(wasserstein1(a, a)).toBeCloseTo(0, 9);
    expect(wasserstein1(a, a.map((x) => x + 2))).toBeCloseTo(2, 6);
    expect(wasserstein1([0], [])).toBeNaN();
  });
  it('quantile interpolates; pearson detects (anti)correlation', () => {
    expect(quantile([0, 10], 0.5)).toBe(5);
    expect(quantile([3, 1, 2], 1)).toBe(3);
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 9);
    expect(pearson([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1, 9);
    expect(pearson([1, 1, 1], [1, 2, 3])).toBeNaN();
  });
  it('weights sum to 1', () => {
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
  });
});

describe('series', () => {
  it('resamples at 30 fps from 0 to the clip duration', () => {
    const s = clipSeries(WAVE);
    expect(s.t[0]).toBe(0);
    expect(s.t[1]).toBeCloseTo(1000 / 30, 6);
    expect(s.t[s.t.length - 1]).toBeLessThanOrEqual(WAVE.durationMs);
    expect(WAVE.durationMs - s.t[s.t.length - 1]).toBeLessThan(1000 / 30);
    expect(s.world[0]).toHaveLength(17);
  });
});

describe('lockstep', () => {
  it('identical joint envelopes give lockstep 1 and zero spread; shifted ones give a spread', () => {
    const bump = (shift: number) => Array.from({ length: 60 }, (_, i) => Math.max(0, 100 * Math.sin(((i - 10 - shift) / 20) * Math.PI)) * (i >= 10 + shift && i < 30 + shift ? 1 : 0));
    const same = lockstepStats([bump(0), bump(0), bump(0), bump(0)], 30);
    expect(same.index).toBe(1);
    expect(same.onsetSpreadMs).toBeCloseTo(0, 6);
    const stag = lockstepStats([bump(0), bump(2), bump(4), bump(6)], 30);
    expect(stag.events).toBe(1);
    expect(stag.onsetSpreadMs!).toBeGreaterThan(50);
    expect(stag.index!).toBeLessThan(1);
    expect(findBursts([[0, 5, 9, 5, 0]], 30)).toHaveLength(0); // below burstLow
  });
  // A plain eased multi-joint move (no anticipation key, whose small reverse dip delays low-amplitude joints' onsets).
  const RAISE = makeDecision('raise', [{ phrase: 'raises both arms and looks up', left_arm: 'raise_overhead', right_arm: 'raise_overhead', head: 'look_up', spine: 'lean_back', tempo: 'snappy', hold: 'long' }]);
  it('compiled keyframe clips start joints in lockstep; real mocap staggers them', () => {
    const real = clipFeatures(clipSeries(SIT)).lockstep;
    const gen = clipFeatures(clipSeries(compileClipDetailed(RAISE, { overlap: 0, idle: 0 }).clip)).lockstep;
    expect(gen.onsetSpreadMs!).toBeLessThan(15);
    expect(real.onsetSpreadMs!).toBeGreaterThan(40);
    expect(gen.index!).toBeGreaterThan(real.index!);
  });
  it('overlapping action staggers compiled onsets toward real mocap', () => {
    // idle off: these compare key timing only (the idle layer adds small ambient angular speeds)
    const lock = clipFeatures(clipSeries(compileClipDetailed(RAISE, { overlap: 0, idle: 0 }).clip)).lockstep;
    const ov = clipFeatures(clipSeries(compileClipDetailed(RAISE, { idle: 0 }).clip)).lockstep;
    expect(ov.onsetSpreadMs!).toBeGreaterThan(lock.onsetSpreadMs! + 15);
    expect(ov.index!).toBeLessThan(lock.index!);
  });
});

describe('sanity: real vs real and real vs degraded variants', () => {
  it('a real clip scored against itself is perfect', () => {
    for (const c of [WAVE, SIT]) {
      const { m, h } = score(c, c);
      expect(h).toBeCloseTo(1, 6);
      expect(m.timing.durationRatio).toBe(1);
      expect(m.texture.speedW1).toBeCloseTo(0, 9);
      expect(m.pose.meanDeg).toBeCloseTo(0, 6);
    }
  });
  it('3x time compression is clearly worse (duration, speed, jerk)', () => {
    const fast = timeScaled(SIT, 1 / 3);
    const { m, h } = score(fast, SIT);
    expect(m.timing.durationRatio).toBeCloseTo(1 / 3, 2);
    expect(m.timing.meanSpeed.ratio).toBeGreaterThan(2);
    expect(m.texture.jerk.ratioP95).toBeGreaterThan(5);
    expect(h).toBeLessThan(0.75);
    const c = components(m);
    expect(c.duration!).toBeLessThan(0.25);
    expect(c.pose!).toBeGreaterThan(0.9); // same poses, only the timing is wrong
  });
  it('a frozen statue is clearly worse (frozen fraction, speed distribution)', () => {
    for (const c of [WAVE, SIT]) {
      const frozen = frozenAt(c, c.durationMs / 2);
      const { m, h } = score(frozen, c);
      expect(m.timing.frozenFrac.gen).toBe(1);
      expect(m.timing.meanSpeed.ratio).toBeLessThan(0.5);
      expect(h).toBeLessThan(0.75);
    }
  });
  it('degradation is monotone in the compression factor', () => {
    const h = [1, 0.67, 0.33, 0.2].map((f) => score(f === 1 ? SIT : timeScaled(SIT, f), SIT).h);
    for (let i = 1; i < h.length; i++) expect(h[i]).toBeLessThan(h[i - 1]);
  });
});

describe('scorecard', () => {
  it('aggregates, renders markdown/history and diffs two runs', () => {
    const row = (id: string, gen: HumanoidClip, real: HumanoidClip): PromptRow => {
      const { m } = score(gen, real);
      const s = promptScore(m);
      return { id, prompt: real.prompt, label: 'x', beats: ['b'], escalatedBeats: [], genDurationMs: gen.durationMs, metrics: m, components: s.components, headline: s.headline, sibling: { id: 'y', headline: 0.8, components: {} } };
    };
    const base = { date: '2026-12-12T00:00:00.000Z', git: 'abc1234', decisionsFile: 'd.json', flags: [], runtimeMs: 1000, costUsd: 0 };
    const a = buildScorecard({ ...base, label: 'a', prompts: [row('w', frozenAt(WAVE, 1000), WAVE), row('s', timeScaled(SIT, 0.5), SIT)] });
    const b = buildScorecard({ ...base, label: 'b', prompts: [row('w', WAVE, WAVE), row('s', SIT, SIT)] });
    expect(b.headline).toBeCloseTo(1, 6);
    expect(a.headline).toBeLessThan(b.headline);
    expect(a.siblingCeiling).toBeCloseTo(0.8, 9);
    expect(scorecardMarkdown(a)).toContain('Realism score');
    expect(historyRow(a).split('|').length).toBe(19);
    const diff = compareMarkdown(a, b);
    expect(diff).toContain('better');
    expect(diff).toMatch(/realism score[^\n]*better/);
  });
});
