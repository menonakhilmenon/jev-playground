// HUMANOID_CHECK_FAST (docs/gen-bench.md "Anchored fast"): the Tier 1 paths that skip repeated work give the same
// results as the old ones. timing's idle-free resample builds the clip's secondary-motion table once per check run
// (not once per beat); the card staging's guard runs only the hard checks and checks each decision once.
import { afterEach, describe, expect, it, vi } from 'vitest';

const sims = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../src/humanoid/secondary/simulate.js', async (orig) => {
  const m = await orig<typeof import('../../src/humanoid/secondary/simulate.js')>();
  return { ...m, simulateSecondary: (...a: Parameters<typeof m.simulateSecondary>) => { sims.n++; return m.simulateSecondary(...a); } };
});

import { compileClip, poseMeta } from '../../src/humanoid/index.js';
import { RulesPlanner, HumanoidRulesProvider } from '../../src/humanoid/direct/index.js';
import { checkFastOn, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import { stageCard } from '../../src/humanoid/anchor/stage.js';
import { CardStore } from '../../src/humanoid/anchor/store.js';
import type { PlanAnchor } from '../../src/humanoid/anchor/types.js';
import type { DecisionAnswer, DecisionQuestion, DecisionsRequest, DecisionsResult } from '../../src/decide/client.js';
import type { BeatPlan, SequenceDecision } from '../../src/humanoid/types.js';

const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const setFast = (on: boolean) => { if (on) delete process.env.HUMANOID_CHECK_FAST; else process.env.HUMANOID_CHECK_FAST = '0'; };
afterEach(() => setFast(true));

function decision(prompt: string, seed: number): SequenceDecision {
  const plan = { ...new RulesPlanner().planSync(prompt), seed };
  // the acting secondary layer on: the timing check's idle-free copy then has a table to simulate
  return { ...new HumanoidRulesProvider().decideSync(plan, POSES), secondary: { acting: 'natural' } } as SequenceDecision;
}

describe('timing: one idle-free copy per check run', () => {
  it('gives the same results as the per-beat copies, simulating the secondary layer once instead of per beat', () => {
    expect(checkFastOn()).toBe(true);
    const d = decision('wave hello then bow then shrug then clap', 7);
    const clip = compileClip(d);
    expect((clip as { idle?: { strength: number } }).idle?.strength).toBeGreaterThan(0);
    expect((clip as { secondary?: unknown }).secondary).toBeTruthy();
    const trace = sampleTrace(clip, recommendedSampleCount(clip));
    sims.n = 0;
    const fast = runHumanoidChecks(clip, trace, d);
    const nFast = sims.n;
    setFast(false);
    sims.n = 0;
    const slow = runHumanoidChecks(clip, trace, d);
    const nSlow = sims.n;
    expect(JSON.stringify(fast)).toBe(JSON.stringify(slow));
    expect(nFast).toBe(1);
    expect(nSlow).toBeGreaterThan(1);
  }, 30_000);
});

/** Fake Decisions transport: every choice its last value (extreme angles, so some staging is reverted). */
const fake = (async (req: DecisionsRequest): Promise<DecisionsResult> => {
  const answers = (req.questions as DecisionQuestion[]).map((q) => {
    if (q.type !== 'choice') return { type: 'predicate', name: q.name, probability: 0.7 } as DecisionAnswer;
    const v = q.choices[q.choices.length - 1].value;
    return { type: 'choice', name: q.name, choice: v, confidence: 0.9, probabilities: [{ value: v, probability: 0.9 }] } as DecisionAnswer;
  });
  return { model: 'fake', answers, byName: Object.fromEntries(answers.map((a) => [a.name, a])), usage: { input_tokens: 1 }, latencyMs: 1, costUsd: 0, attempts: 1, raw: {} } as DecisionsResult;
}) as never;

describe('stageCard: hard checks only, each decision checked once', () => {
  it('stages the same decision and report as the full checks, with fewer simulations', async () => {
    const card = new CardStore().get('robot_dance')!;
    const keys = card.keyPoses.map((k) => k.id);
    const d0 = decision('stand still then wave then nod then shrug then bow', 11);
    const beats: PlanAnchor['beats'] = d0.plan.beats.map((_, i) => ({ key: keys[i % keys.length], cycle: null }) as PlanAnchor['beats'][number]);
    const anchor: PlanAnchor = { card, detection: { pNamed: 1, moveClass: card.class, moveId: card.id, detected: true, via: 'keyword', latencyMs: 0, costUsd: 0 }, beats, latencyMs: { detect: 0, card: 0, validate: 0, total: 0 }, cardCached: true, costUsd: 0 };
    const d = { ...d0, plan: { ...d0.plan, anchor } as BeatPlan };
    sims.n = 0;
    const fast = await stageCard(d, { callFn: fake });
    const nFast = sims.n;
    setFast(false);
    sims.n = 0;
    const slow = await stageCard(d, { callFn: fake });
    const nSlow = sims.n;
    expect(fast.report.length).toBeGreaterThan(0);
    expect(JSON.stringify({ d: fast.decision, r: fast.report })).toBe(JSON.stringify({ d: slow.decision, r: slow.report }));
    expect(nFast).toBeLessThan(nSlow);
  }, 60_000);
});
