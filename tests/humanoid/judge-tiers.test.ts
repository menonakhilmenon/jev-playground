import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { judgeHumanoid } from '../../src/humanoid/judge/index.js';
import { beatRanges } from '../../src/humanoid/judge/beats.js';
import { combineHumanoidReward, HARD_FAIL_CAP, perBeatScores } from '../../src/humanoid/judge/reward.js';
import { brokenWaveSit, waveThenSit } from '../../src/humanoid/judge/scenarios.js';
import { pickSheetTimes, renderStickSheet } from '../../src/humanoid/judge/stick.js';
import { buildHumanoidTier2Request, humanoidTier2Goodness, runHumanoidTier2 } from '../../src/humanoid/judge/tier2.js';
import { buildHumanoidJudgePrompt, compareClips, HUMANOID_RUBRIC_KEYS, parseHumanoidRubric, runHumanoidTier3 } from '../../src/humanoid/judge/tier3.js';
import { mockFetch, responsesPayload } from '../judge/helpers.js';

const good = waveThenSit();
const bad = brokenWaveSit();
const ctx = { prompt: good.decision.prompt, beats: good.decision.plan.beats };
const png = Buffer.from('fakepng');

const decisionsAnswer = (p: Record<string, number>) => ({
  model: 'gpt-6-luna',
  answers: Object.entries(p).map(([name, probability]) => ({ type: 'predicate', name, probability })),
  usage: { input_tokens: 1200 },
});
const goodAnswers = { pose_unnatural: 0.05, limb_through_body: 0.02, off_balance: 0.05, matches_prompt: 0.95, beat_0_shows: 0.9, beat_1_shows: 0.8, beat_2_shows: 0.9 };

const rubric = (s: number, beatsOk = [true, true, true]) => ({
  scores: Object.fromEntries(HUMANOID_RUBRIC_KEYS.map((k) => [k, s])),
  beats: beatsOk.map((ok, beat) => ({ beat, ok, issue: ok ? '' : 'does not read' })),
  critique: [
    { beat: 1, tStartMs: 1700, tEndMs: 2500, bodyPart: 'right_arm', issue: 'arm drops too early', fix: 'right_arm: keep wave for the hold' },
    { beat: 9, tStartMs: 0, tEndMs: 1, bodyPart: 'legs', issue: 'unknown beat', fix: '' },
    { beat: 0, tStartMs: 0, tEndMs: 100, bodyPart: 'elbow', issue: 'invalid part', fix: '' },
  ],
});

describe('stick sheet', () => {
  it('renders a 3x3 PNG and picks one tile per beat', async () => {
    const beats = beatRanges(good.clip, good.decision);
    const times = pickSheetTimes(good.clip.durationMs, beats, 9);
    expect(times).toHaveLength(9);
    expect(times[0]).toBe(0);
    for (const b of beats) expect(times.some((t) => t > b.t0 && t <= b.t1)).toBe(true);
    const out = await renderStickSheet(good.trace, { beats });
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('png');
    expect([meta.width, meta.height]).toEqual([768, 768]);
  });
});

describe('humanoid tier 2', () => {
  it('builds fixed predicates + one per beat with the prompt and phrases', () => {
    const req = buildHumanoidTier2Request(ctx, png, 'gpt-6-luna');
    expect(req.questions.map((q) => q.name)).toEqual(['pose_unnatural', 'limb_through_body', 'off_balance', 'matches_prompt', 'beat_0_shows', 'beat_1_shows', 'beat_2_shows']);
    expect(req.questions.find((q) => q.name === 'matches_prompt')!.instructions).toContain('waves hello then sits down');
    expect(req.questions.find((q) => q.name === 'beat_2_shows')!.instructions).toBe("Some frame labeled beat 2 shows the character: 'sits down on the floor'.");
    const [text, image] = req.input[0].content as any[];
    expect(text.text).toContain('t=…ms · beat i');
    expect(image.image_url.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('parses answers into goodness (bad inverted) and per-beat adherence', async () => {
    const f = mockFetch(() => [200, decisionsAnswer({ ...goodAnswers, beat_1_shows: 0.2 })]);
    const run = await runHumanoidTier2(ctx, png, { fetchImpl: f, apiKey: 'k' });
    expect(f.calls[0].url).toBe('https://api.openai.com/v1/decisions');
    expect(run.perBeat).toEqual([0.9, 0.2, 0.9]);
    expect(run.globalGoodness).toBeCloseTo((0.95 + 0.98 + 0.95 + 0.95) / 4);
    expect(run.goodness).toBeCloseTo((0.95 + 0.98 + 0.95 + 0.95 + 0.9 + 0.2 + 0.9) / 7);
    expect(run.costUsd).toBeGreaterThan(0);
    expect(humanoidTier2Goodness([{ name: 'unknown', probability: 1, latencyMs: 0 }])).toBeUndefined();
  });
});

describe('humanoid tier 3', () => {
  it('prompt carries beats, chosen poses, numeric summary and pose library', () => {
    const text = buildHumanoidJudgePrompt({ ...good, sheetPng: png, poseLibrary: { right_arm: ['rest', 'wave', 'raise_overhead'] } });
    expect(text).toContain('beat 0 (0-1700ms): "waves hello with the right hand" | poses head=tilt_left');
    expect(text).toContain('right_arm=wave');
    expect(text).toMatch(/hips_y/);
    expect(text).toContain('right_arm: rest, wave, raise_overhead');
    for (const k of HUMANOID_RUBRIC_KEYS) expect(text).toContain(`${k}:`);
  });

  it('parses scores, verdicts and filters invalid critique bullets', async () => {
    const f = mockFetch(() => [200, responsesPayload(rubric(4, [true, false, true]))]);
    const r = await runHumanoidTier3({ ...good, sheetPng: png }, { fetchImpl: f, apiKey: 'k' });
    expect(f.calls[0].url).toBe('https://api.openai.com/v1/responses');
    expect(f.calls[0].body.text.format.schema.required).toEqual(['scores', 'beats', 'critique']);
    expect(f.calls[0].body.input[0].content[1].type).toBe('input_image');
    expect(r.scores.prompt_adherence).toBe(4);
    expect(r.beats).toEqual([{ beat: 0, ok: true }, { beat: 1, ok: false, issue: 'does not read' }, { beat: 2, ok: true }]);
    expect(r.bullets).toHaveLength(1);
    expect(r.critique).toBe('- beat 1 @ 1700-2500ms, right_arm: arm drops too early -> fix: right_arm: keep wave for the hold');
    expect(r.costUsd).toBeGreaterThan(0);
    expect(() => parseHumanoidRubric({})).toThrow(/missing scores/);
  });

  it('compareClips judges both orders; inconsistent -> tie', async () => {
    const consistent = mockFetch((_u, _b, i) => [200, responsesPayload({ reason: 'x', better: i === 0 ? '1' : '2' })]);
    expect((await compareClips(good, bad, { fetchImpl: consistent, apiKey: 'k' })).winner).toBe('A');
    const positional = mockFetch(() => [200, responsesPayload({ reason: 'first', better: '1' })]);
    const r = await compareClips(good, bad, { fetchImpl: positional, apiKey: 'k' });
    expect(r.orders).toEqual(['A', 'B']);
    expect(r.winner).toBe('tie');
  });
});

describe('reward + judgeHumanoid', () => {
  it('combines tiers with 0.4/0.2/0.4 and caps hard failures at 0.5', () => {
    const pass = [{ name: 'timing', pass: true, detail: '' }];
    const t2 = Object.entries(goodAnswers).map(([name, probability]) => ({ name, probability, latencyMs: 1 }));
    const r = combineHumanoidReward(pass, t2, { scores: Object.fromEntries(HUMANOID_RUBRIC_KEYS.map((k) => [k, 5])) });
    expect(r).toBeCloseTo(0.4 + 0.2 * humanoidTier2Goodness(t2)! + 0.4);
    expect(combineHumanoidReward(pass)).toBe(1);
    const hard = [...pass, { name: 'limb_through_body', pass: false, detail: '' }];
    expect(combineHumanoidReward(hard, t2)).toBeLessThanOrEqual(HARD_FAIL_CAP);
    const soft = [...pass, { name: 'balance', pass: false, detail: '' }];
    expect(combineHumanoidReward(soft)).toBeCloseTo(0.5);
    expect(combineHumanoidReward([{ name: 'balance', pass: false, detail: '' }, ...pass, ...pass, ...pass])).toBeCloseTo(0.75);
  });

  it('per-beat scores merge tier1 offenders, beat predicates and verdicts', () => {
    const beats = beatRanges(bad.clip, bad.decision);
    const tier1 = [
      { name: 'floor_penetration', pass: false, detail: '', beats: [1] },
      { name: 'timing', pass: true, detail: '' },
    ];
    const t2 = [{ name: 'beat_0_shows', probability: 0.1, latencyMs: 1 }, { name: 'beat_1_shows', probability: 0.6, latencyMs: 1 }];
    const pb = perBeatScores(beats, tier1, t2, [{ beat: 0, ok: false, issue: 'squats instead of waving' }, { beat: 1, ok: true }]);
    expect(pb[0].score).toBeCloseTo((0.4 * 1 + 0.2 * 0.1 + 0) / 1);
    expect(pb[0].issues).toEqual(['squats instead of waving']);
    expect(pb[1].score).toBe(HARD_FAIL_CAP); // hard fail in beat 1 caps it
    expect(pb[1].issues).toEqual(['floor_penetration']);
  });

  it('runs tiers 2+3 concurrently, renders a stick fallback sheet, tolerates failures', async () => {
    const f = mockFetch((url) => (url.includes('/decisions') ? [200, decisionsAnswer(goodAnswers)] : [200, responsesPayload(rubric(5))]));
    const r = await judgeHumanoid(good, { rewardMode: 'legacy', tier2: true, tier3: true, tier2Options: { fetchImpl: f, apiKey: 'k' }, tier3Options: { fetchImpl: f, apiKey: 'k' } });
    expect(r.sheetSource).toBe('stick');
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0].body.input[0].content[0].text).toContain('stick figure');
    expect(r.errors).toEqual([]);
    expect(r.tier1.every((c) => c.pass)).toBe(true);
    expect(r.reward).toBeGreaterThan(0.95);
    expect(r.perBeat.map((b) => b.beat)).toEqual([0, 1, 2]);
    expect(r.costUsd).toBeGreaterThan(0);

    const down = mockFetch(() => [500, { error: 'down' }]);
    const r2 = await judgeHumanoid({ ...bad, sheetPng: png }, { rewardMode: 'legacy', tier3: true, tier2Options: { fetchImpl: down, apiKey: 'k' }, tier3Options: { fetchImpl: down, apiKey: 'k' } });
    expect(r2.errors.map((e) => e.tier).sort()).toEqual(['tier2', 'tier3']);
    expect(r2.sheetSource).toBe('provided');
    expect(r2.reward).toBeLessThanOrEqual(HARD_FAIL_CAP);
    expect(r2.perBeat.every((b) => b.tier2 === undefined && b.tier3 === undefined)).toBe(true);

    const t1only = await judgeHumanoid(good, { rewardMode: 'legacy' });
    expect(t1only.tier2).toBeUndefined();
    expect(t1only.reward).toBe(1);
  });

  it('defaults to the combined judge and keeps the legacy reward alongside', async () => {
    const f = mockFetch((url) => (url.includes('/decisions') ? [200, decisionsAnswer(goodAnswers)] : [200, responsesPayload(rubric(5))]));
    const r = await judgeHumanoid(good, { tier2: true, tier3: true, tier2Options: { fetchImpl: f, apiKey: 'k' }, tier3Options: { fetchImpl: f, apiKey: 'k' } });
    expect(r.rewardMode).toBe('combined');
    expect(r.reward).toBe(r.combined.score);
    expect(r.rewardLegacy).toBeGreaterThan(0.95);
    expect(r.realismV2?.logit).toBeTypeOf('number');
    expect(r.combined.parts.realism).toBeGreaterThan(0);
    expect(r.combined.intent).toBeGreaterThan(0.5);
    // per-beat credit follows the chosen reward level
    const legacy = await judgeHumanoid(good, { rewardMode: 'legacy', tier2: true, tier3: true, tier2Options: { fetchImpl: f, apiKey: 'k' }, tier3Options: { fetchImpl: f, apiKey: 'k' } });
    expect(r.perBeat[0].score).toBeCloseTo(Math.min(1, legacy.perBeat[0].score * (r.reward / legacy.reward)), 6);
    const old = process.env.JUDGE_REWARD;
    process.env.JUDGE_REWARD = 'legacy';
    try { expect((await judgeHumanoid(good)).rewardMode).toBe('legacy'); } finally { if (old === undefined) delete process.env.JUDGE_REWARD; else process.env.JUDGE_REWARD = old; }
  });
});

describe('intent gate', () => {
  it('caps the reward when Tier 2 says the clip does not match the request', async () => {
    const { combineHumanoidReward, INTENT_GATE_CAP } = await import('../../src/humanoid/judge/reward.js');
    const pass = [{ name: 'balance', pass: true, detail: '' }];
    const miss = [{ name: 'matches_prompt', probability: 0.25, answer: false } as never];
    const hit = [{ name: 'matches_prompt', probability: 0.9, answer: true } as never];
    expect(combineHumanoidReward(pass, miss)).toBeLessThanOrEqual(INTENT_GATE_CAP);
    expect(combineHumanoidReward(pass, hit)).toBeGreaterThan(INTENT_GATE_CAP);
    expect(combineHumanoidReward(pass)).toBe(1);
  });
});

describe('HUMANOID_TIER3', () => {
  it('defaults to luna; full / off / 0 switch it; only full counts in the per-beat credit', async () => {
    const { tier3Mode, tier3ModeOptions, tier3ModeCredit } = await import('../../src/humanoid/judge/tier3.js');
    expect(tier3Mode({})).toBe('luna');
    expect(tier3Mode({ HUMANOID_TIER3: 'full' })).toBe('full');
    expect(tier3Mode({ HUMANOID_TIER3: 'off' })).toBe('off');
    expect(tier3Mode({ HUMANOID_TIER3: '0' })).toBe('off');
    expect(tier3ModeOptions('luna')).toEqual({ model: 'gpt-6-luna' });
    expect(tier3ModeOptions('full')).toBeUndefined();
    expect([tier3ModeCredit('full'), tier3ModeCredit('luna'), tier3ModeCredit('off')]).toEqual([true, false, false]);
  });

  it('perBeatScores: tier3Score false keeps the verdict in issues but out of the score', async () => {
    const { perBeatScores } = await import('../../src/humanoid/judge/reward.js');
    const beats = [{ index: 0, t0: 0, t1: 1000, phrase: 'wave' }, { index: 1, t0: 1000, t1: 2000, phrase: 'bow' }] as never;
    const t2 = [{ name: 'beat_0_shows', probability: 0.9 }, { name: 'beat_1_shows', probability: 0.9 }] as never;
    const verdicts = [{ beat: 0, ok: true }, { beat: 1, ok: false, issue: 'no bow' }];
    const on = perBeatScores(beats, [], t2, verdicts);
    const off = perBeatScores(beats, [], t2, verdicts, [], { tier3Score: false });
    expect(on[1].score).toBeLessThan(on[0].score);
    expect(off[1].score).toBeCloseTo(off[0].score);
    expect(off[1].issues).toContain('no bow');
    expect(off[1].tier3).toBe(0);
  });
});
