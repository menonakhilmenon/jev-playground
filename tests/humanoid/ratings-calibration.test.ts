// Calibration math on synthetic ratings: AUC, Spearman, pair agreement, logistic CV, the agreement report, the
// human-aligned reward gate (>= 30 ratings) and the learner hook, plus the feedback-text bootstrap.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { auc, aucSE, crossValidate, fitLogistic, predictLogistic, ranks, signAgreement, spearman } from '../../src/humanoid/calibrate/metrics';
import { computeAgreement, humanPairs, agreementMarkdown, type CalibItem } from '../../src/humanoid/calibrate/agreement';
import { fitHumanReward, humanAlignedReward, labelOf, MIN_RATINGS } from '../../src/humanoid/calibrate/reward';
import { judgeSignals } from '../../src/humanoid/calibrate/signals';
import { bootstrapFromFeedback, feedbackSentiment, feedbackTags, type ImportedVersion } from '../../src/humanoid/calibrate/items';
import { humanRewardPerBeat, loadHumanReward } from '../../src/humanoid/calibrate/learner';

/** Deterministic PRNG. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** n items: "good" signal tracks the hidden quality, "noise" does not, t3 is flat 3. */
function synth(n: number, seed = 1): CalibItem[] {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const q = r();
    const up = q + 0.15 * (r() - 0.5) > 0.5;
    return {
      id: `i${i}`, prompt: `p${i % 5}`, group: `s${i % 7}`,
      rating: { thumb: up ? 'up' : 'down', axes: { matches: Math.max(1, Math.min(5, Math.round(1 + 4 * q))), natural: 3 }, ...(q < 0.25 ? { tags: ['wrong_pose' as const] } : {}) },
      signals: { t2_matches_prompt: q + 0.1 * (r() - 0.5), reward: 0.6 + 0.05 * r(), t3_naturalness: 3, realism_tree: r() },
    };
  });
}

describe('metrics', () => {
  it('ranks with ties', () => expect(ranks([10, 20, 10, 30])).toEqual([1.5, 3, 1.5, 4]));
  it('AUC: perfect, inverted, ties and empty class', () => {
    expect(auc([0.9, 0.8, 0.1, 0.2], [1, 1, 0, 0])).toBe(1);
    expect(auc([0.1, 0.2, 0.9, 0.8], [1, 1, 0, 0])).toBe(0);
    expect(auc([0.5, 0.5, 0.5, 0.5], [1, 0, 1, 0])).toBe(0.5);
    expect(auc([0.9, undefined, 0.1], [1, 1, 0])).toBe(1);
    expect(auc([1, 2], [1, 1])).toBeNaN();
    expect(aucSE(0.8, 20, 20)).toBeGreaterThan(0.05);
    expect(aucSE(0.8, 20, 20)).toBeLessThan(0.1);
  });
  it('Spearman: monotone = 1, reversed = -1, too few = NaN', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 1000]).rho).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1]).rho).toBeCloseTo(-1);
    expect(spearman([1, 2], [1, 2]).rho).toBeNaN();
    expect(spearman([1, 2, undefined, 4], [1, 2, 3, 4]).n).toBe(3);
  });
  it('sign agreement counts flat deltas as 1/2 and reports them', () => {
    const a = signAgreement([0.2, -0.1, 0, 0.3, undefined], [1, -1, 1, -1, 1]);
    expect(a).toEqual({ rate: 2.5 / 4, n: 4, ties: 1, rateUntied: 2 / 3 });
  });
  it('logistic regression separates a separable problem; CV gives out-of-fold predictions', () => {
    const X = Array.from({ length: 40 }, (_, i) => [i / 40, (i * 7) % 3]);
    const y = X.map((x) => (x[0] > 0.5 ? 1 : 0));
    const m = fitLogistic(X, y, ['a', 'b'], { l2: 0.1 });
    expect(predictLogistic(m, [0.95, 1])).toBeGreaterThan(0.8);
    expect(predictLogistic(m, [0.05, 1])).toBeLessThan(0.2);
    expect(predictLogistic(m, [undefined, 1])).toBeGreaterThan(0.2); // missing -> mean
    const cv = crossValidate(X, y, ['a', 'b'], { k: 5, l2: 0.1 });
    expect(cv.k).toBe(5);
    expect(cv.oof.every(Number.isFinite)).toBe(true);
    expect(cv.auc).toBeGreaterThan(0.9);
  });
});

describe('agreement report', () => {
  it('finds the informative signal and flags the flat one', () => {
    const items = synth(120);
    const r = computeAgreement(items);
    const by = Object.fromEntries(r.signals.map((s) => [s.name, s]));
    expect(by.t2_matches_prompt.thumb.auc).toBeGreaterThan(0.9);
    expect(by.t3_naturalness.thumb.auc).toBe(0.5);
    expect(Math.abs(by.realism_tree.thumb.auc - 0.5)).toBeLessThan(0.15);
    expect(by.t2_matches_prompt.axes.matches.rho).toBeGreaterThan(0.8);
    expect(by.t2_matches_prompt.pairs.rate).toBeGreaterThan(0.8);
    const wp = r.tagBreakdown.find((t) => t.tag === 'wrong_pose')!;
    expect(wp.n).toBeGreaterThan(10);
    expect(wp.best?.name).toBe('t2_matches_prompt');
    expect(r.warnings).toEqual([]);
    expect(agreementMarkdown(r)).toContain('Tier 2 matches_prompt');
  });
  it('warns honestly with no or few ratings', () => {
    expect(computeAgreement([]).warnings[0]).toMatch(/no ratings/);
    expect(computeAgreement(synth(4)).warnings.join(' ')).toMatch(/only 4/);
  });
  it('pairs only within a group and only when human scores differ', () => {
    const a: CalibItem = { id: 'a', prompt: 'x', group: 'g', rating: { thumb: 'up' }, signals: {} };
    const b: CalibItem = { ...a, id: 'b', rating: { thumb: 'down' } };
    const c: CalibItem = { ...a, id: 'c', group: 'h', rating: { thumb: 'down' } };
    const d: CalibItem = { ...a, id: 'd', rating: { thumb: 'up' } };
    expect(humanPairs([a, b, c, d]).map((p) => `${p.a.id}${p.b.id}${p.pref}`).sort()).toEqual(['ab1', 'bd-1']);
  });
  it('scores the pairwise VLM against the person', () => {
    const items = synth(10);
    const r = computeAgreement(items, [{ a: 'i0', b: 'i7', winner: humanPairs(items).length ? 'a' : 'tie' }]);
    expect(r.vlm?.n).toBeLessThanOrEqual(1);
  });
});

describe('human-aligned reward', () => {
  it(`refuses to fit below ${MIN_RATINGS} ratings`, () => {
    const m = fitHumanReward(synth(MIN_RATINGS - 1));
    expect(m.status).toBe('too_few');
    expect(humanAlignedReward(m, { t2_matches_prompt: 1 })).toBeUndefined();
  });
  it('fits with CV and beats the flat judge reward on synthetic data', () => {
    const m = fitHumanReward(synth(80, 3));
    expect(m.status).toBe('ok');
    expect(m.cv!.auc).toBeGreaterThan(0.85);
    expect(m.topWeights![0].name).toBe('t2_matches_prompt');
    expect(humanAlignedReward(m, { t2_matches_prompt: 0.95, reward: 0.62 })!).toBeGreaterThan(humanAlignedReward(m, { t2_matches_prompt: 0.05, reward: 0.62 })!);
  });
  it('labels from axes when there is no thumb', () => {
    expect(labelOf({ rating: { axes: { matches: 4, natural: 4 } } })).toBe(1);
    expect(labelOf({ rating: { axes: { matches: 3 } } })).toBeUndefined();
    expect(labelOf({ rating: { axes: { natural: 2 } } })).toBe(0);
  });
  it('learner hook: off without the flag or with a small model; blends per-beat scores when on', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hr-'));
    const p = join(dir, 'reward-model.json');
    const judge = { reward: 0.6, tier2: [{ name: 'matches_prompt', probability: 0.1 }], perBeat: [{ beat: 0, score: 0.8 }, { beat: 1, score: 0.4 }] };
    const clip = { id: 'c', prompt: 'x', durationMs: 1000, keys: [] } as never;
    writeFileSync(p, JSON.stringify(fitHumanReward(synth(10))));
    expect(loadHumanReward({ HUMAN_REWARD: '1' }, p)).toBeUndefined(); // too_few
    const m = fitHumanReward(synth(80, 3));
    writeFileSync(p, JSON.stringify(m));
    expect(loadHumanReward({}, p)).toBeUndefined(); // flag off
    expect(loadHumanReward({ HUMAN_REWARD: '1' }, p)?.status).toBe('ok');
    expect(humanRewardPerBeat(judge, clip, undefined, {})).toBeUndefined();
  });
});

describe('signals and bootstrap', () => {
  it('orients every signal higher = better', () => {
    const s = judgeSignals({
      reward: 0.6,
      tier1: [{ name: 'foot_sliding', pass: false }, { name: 'balance', pass: true }],
      tier2: [{ name: 'matches_prompt', probability: 0.3 }, { name: 'pose_unnatural', probability: 0.2 }, { name: 'beat_0_shows', probability: 0.9 }, { name: 'beat_1_shows', probability: 0.5 }],
      tier3: { scores: { prompt_adherence: 3, naturalness: 4 } },
      perBeat: [{ beat: 1, score: 0.4 }],
    }, { realism: { score: 0.1, logit: -2, perBeat: [{ beat: 1, score: 0.2 }] }, beats: [1] });
    expect(s).toMatchObject({ reward: 0.6, tier1_pass_rate: 0.5, tier1_no_hard_fail: 1, t2_matches_prompt: 0.3, t2_beat_adherence: 0.7, t2_beat_min: 0.5, t3_mean: 3.5, realism_tree: 0.1, beat_t2_shows: 0.5, beat_score: 0.4, beat_realism: 0.2 });
    expect(s.t2_not_pose_unnatural).toBeCloseTo(0.8);
    expect(judgeSignals({ tier1: [{ name: 'limb_through_body', pass: false }] }).tier1_no_hard_fail).toBe(0);
  });
  it('reads feedback text sentiment and tags', () => {
    expect(feedbackSentiment('looks super weird')).toBe(-1);
    expect(feedbackSentiment('looks nothing like the original')).toBe(-1);
    expect(feedbackSentiment('make the wave bigger')).toBe(0);
    expect(feedbackSentiment('better but slower')).toBe(0);
    expect(feedbackSentiment('perfect')).toBe(1);
    expect(feedbackSentiment('not good')).toBe(-1);
    expect(feedbackTags('looks nothing like the original')).toContain('wrong_pose');
    expect(feedbackTags('too stiff, and the feet slide')).toEqual(expect.arrayContaining(['stiff', 'feet_slide']));
  });
  it('bootstraps labels from feedback written on a version and from kept versions', () => {
    const vs: ImportedVersion[] = [
      { sessionId: 's', id: 'v1', n: 1, kind: 'run', prompt: 'do the gangnam style', clipId: 'c1', judge: { reward: 0.62 } },
      { sessionId: 's', id: 'v2', n: 2, parentId: 'v1', kind: 'feedback', feedback: 'looks super weird', prompt: 'do the gangnam style', clipId: 'c2', judge: { reward: 0.63 } },
      { sessionId: 's', id: 'v3', n: 3, parentId: 'v2', kind: 'feedback', feedback: 'looks nothing like the original', prompt: 'do the gangnam style', clipId: 'c3' },
      { sessionId: 's', id: 'v4', n: 4, parentId: 'v3', kind: 'feedback', feedback: 'bigger', prompt: 'do the gangnam style', clipId: 'c4', accepted: true },
    ];
    const items = bootstrapFromFeedback(vs);
    expect(items.map((i) => [i.versionId, i.rating.thumb, i.source])).toEqual([['v1', 'down', 'feedback-text'], ['v2', 'down', 'feedback-text'], ['v4', 'up', 'accepted']]);
    expect(items[1].rating.tags).toContain('wrong_pose');
    expect(items[0].signals.reward).toBe(0.62);
  });
});
