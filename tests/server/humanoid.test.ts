import { mkdtempSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  agreementCounts, banditBeatOverride, beatContext, beatPartContext, beatVerb, goldAgreement, HumanoidMetrics, humanoidCompareRows,
  toClientJudge, toClientRaw, updateBanditFromJudge, type BeatOverrideNote, type HumanoidRunStat,
} from '../../src/server/humanoid-logic';
import { HumanoidService } from '../../src/server/humanoid';
import { RecipeBandit } from '../../src/learn/bandit';
import { HumanoidRouter, HumanoidRulesProvider, RulesPlanner, ScriptWriter, type HumanoidDirector, type BeatEscalator, type BeatsDecision } from '../../src/humanoid/direct';
import { poseMeta } from '../../src/humanoid';
import { BODY_PARTS, type BeatDecision, type BeatPlan } from '../../src/humanoid/types';
import type { HumanoidJudgeDetail } from '../../src/humanoid/judge';

const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const plan: BeatPlan = {
  prompt: 'Wave hello, then take a bow',
  beats: [{ index: 0, phrase: 'waves hello', emotion: 'happy' }, { index: 1, phrase: 'slowly bows' }],
  source: 'llm',
  latencyMs: 900,
  costUsd: 0.0007,
};

/** Fake System 1: rules picks, each part with a 2-option distribution (chosen pose 0.7, alternative 0.3). */
function fakeDecisions(conf: number[], alt: Record<string, string> = {}): HumanoidDirector {
  return {
    name: 'decisions',
    async decide(p) {
      const d = new HumanoidRulesProvider().decideSync(p, POSES);
      d.beats.forEach((b, i) => {
        b.confidence = conf[i] ?? 0.9;
        delete b.active; // unmasked: every part's pick is rendered
        for (const part of BODY_PARTS) {
          const other = alt[part] ?? (b.poses[part] === 'neutral' ? 'look_up' : 'neutral');
          b.probabilities[`b${b.beatIndex}__${part}`] = [{ value: b.poses[part], probability: 0.7 }, { value: other, probability: 0.3 }];
        }
      });
      return { ...d, source: 'decisions_api', latencyMs: 300, costUsd: 0.0004, raw: { refusals: ['b1__hold'], calls: [{ state: 'BIG STATE' }] } };
    },
  };
}
const fakeLlm: HumanoidDirector & BeatEscalator = {
  name: 'llm',
  async decideBeats(p, _poses, idx): Promise<BeatsDecision> {
    const d = new HumanoidRulesProvider().decideSync(p, POSES);
    return { beats: d.beats.filter((b) => idx.includes(b.beatIndex)).map((b) => ({ ...b, poses: { ...b.poses, head: 'look_down' }, confidence: 0.95, probabilities: {} })), latencyMs: 1200, costUsd: 0.002, raw: { output: 'x', user: 'BIG' } };
  },
  async decide(p) {
    const r = await this.decideBeats(p, POSES, p.beats.map((b) => b.index));
    return { prompt: p.prompt, plan: p, beats: r.beats, source: 'llm_escalation', confidence: 0.95, latencyMs: r.latencyMs, costUsd: r.costUsd, raw: r.raw };
  },
};

describe('humanoid bandit contexts', () => {
  it('extracts a stemmed verb, skipping adverbs and light verbs', () => {
    expect(beatVerb('waves hello with the right hand')).toBe('wave');
    expect(beatVerb('slowly bows the head')).toBe('bow');
    expect(beatVerb('crouches down')).toBe('crouch');
    expect(beatVerb('take a bow')).toBe('bow');
    expect(beatVerb('pass')).toBe('pass');
    expect(beatVerb('')).toBe('none');
  });
  it('keys per beat and part with emotion, defaulting to neutral', () => {
    expect(beatPartContext({ phrase: 'jumps up', emotion: 'excited' }, 'legs')).toBe('excited|legs|jump');
    expect(beatPartContext({ phrase: 'sits down' }, 'spine')).toBe('neutral|spine|sit');
    expect(beatContext({ phrase: 'sits down' })).toBe('neutral|sit');
  });
});

describe('bandit override per beat', () => {
  const beat = (): BeatDecision => ({
    beatIndex: 1,
    poses: { head: 'neutral', spine: 'bow', left_arm: 'rest', right_arm: 'rest', legs: 'stand' },
    root: 'stay', tempo: 'slow', easing: 'ease_in_out', hold: 'long', confidence: 0.8,
    probabilities: { b1__spine: [{ value: 'bow', probability: 0.6 }, { value: 'slump', probability: 0.4 }], b1__head: [{ value: 'neutral', probability: 1 }] },
  });
  const ctx = { key: 'neutral|bow', beat: plan.beats[1], plan };

  it('keeps the decision when the bandit agrees with the prior', () => {
    const b = new RecipeBandit({ seed: 3 });
    expect(banditBeatOverride(b, [], { greedy: true })(ctx, beat())).toBeUndefined();
  });

  it('overrides a part using b{i}__{part} as the prior once the judge prefers another pose', () => {
    const bandit = new RecipeBandit({ seed: 3 });
    for (let i = 0; i < 40; i++) {
      bandit.update('neutral|spine|bow', 'bow', 0.1);
      bandit.update('neutral|spine|bow', 'slump', 0.95);
    }
    const notes: BeatOverrideNote[] = [];
    const orig = beat();
    const out = banditBeatOverride(bandit, notes, { greedy: true })(ctx, orig);
    expect(out?.poses.spine).toBe('slump');
    expect(out?.poses.head).toBe('neutral'); // single-option prior: never touched
    expect(orig.poses.spine).toBe('bow'); // not mutated
    expect(out?.probabilities).toBe(orig.probabilities);
    expect(notes).toEqual([{ beat: 1, part: 'spine', ctx: 'neutral|spine|bow', from: 'bow', to: 'slump' }]);
  });

  it('updates one arm per beat and part with the per-beat score', () => {
    const bandit = new RecipeBandit({ seed: 1 });
    const d = new HumanoidRulesProvider().decideSync(plan, POSES);
    for (const b of d.beats) delete b.active;
    const n = updateBanditFromJudge(bandit, d, [{ beat: 0, score: 0.9 }, { beat: 1, score: 0.2 }]);
    expect(n).toBe(10);
    expect(bandit.posterior('happy|right_arm|wave', d.beats[0].poses.right_arm).n).toBe(1);
    expect(bandit.posterior('neutral|spine|bow', d.beats[1].poses.spine).mean).toBeCloseTo((1 + 0.2) / 3);
  });

  it('skips masked-out (inactive) parts: their picks were not rendered', () => {
    const bandit = new RecipeBandit({ seed: 1 });
    const d = new HumanoidRulesProvider().decideSync(plan, POSES);
    d.beats[0].active = { head: false, spine: false, left_arm: false, right_arm: true, legs: false };
    d.beats[1].active = { head: true, spine: true, left_arm: false, right_arm: false, legs: false };
    expect(updateBanditFromJudge(bandit, d, [{ beat: 0, score: 0.9 }, { beat: 1, score: 0.2 }])).toBe(3);
    expect(bandit.posterior('happy|left_arm|wave', d.beats[0].poses.left_arm).n).toBe(0);
  });
});

describe('decision.raw for the page', () => {
  it('passes the body-part mask and hand through primary.beats[]', async () => {
    const primary: HumanoidDirector = { name: 'decisions', decide: async (p) => ({ ...new HumanoidRulesProvider().decideSync(p, POSES), source: 'decisions_api' }) };
    const d = await new HumanoidRouter({ primary, tau: 0.5 }).decide(plan, POSES);
    const raw = toClientRaw(d);
    expect(raw.primary?.beats[0].hand).toBe('right');
    expect(raw.primary?.beats[0].active).toMatchObject({ right_arm: true, left_arm: false });
    expect(d.beats[0].active?.left_arm).toBe(false); // final beats carry it too (sent as decision.beats)
  });

  it('maps router raw to primary.beats[] + escalatedBeats and drops API payloads', async () => {
    const router = new HumanoidRouter({ primary: fakeDecisions([0.9, 0.3]), escalation: fakeLlm, tau: 0.5 });
    const d = await router.decide(plan, POSES);
    const raw = toClientRaw(d, { banditOverrides: [] });
    expect(raw.escalatedBeats).toEqual([1]);
    expect(raw.primary?.beats.map((b) => [b.beatIndex, b.confidence])).toEqual([[0, 0.9], [1, 0.3]]);
    expect(Object.keys(raw.primary!.beats[1].probabilities)).toContain('b1__spine');
    expect(raw.primary!.beats[1].poses.root).toBe('stay');
    expect(raw.beatSources).toEqual(['decisions_api', 'llm_escalation']);
    expect(raw.refusals).toEqual(['b1__hold']);
    expect(raw.planner).toEqual({ source: 'llm' });
    const s = JSON.stringify(raw);
    expect(s).not.toContain('BIG');
    // the final (escalated) beat differs from System 1's pick, which the page shows from raw.primary
    expect(d.beats[1].poses.head).toBe('look_down');
  });

  it('non-router decisions get an empty escalation list', () => {
    const d = new HumanoidRulesProvider().decideSync(plan, POSES);
    expect(toClientRaw(d, { plannerError: 'boom' })).toEqual({ escalatedBeats: [], overriddenBeats: [], planner: { source: 'llm', error: 'boom' } });
  });

  it('agreement counts compare final picks to System 1 argmax on kept beats only', async () => {
    const bandit = new RecipeBandit({ seed: 2 });
    for (let i = 0; i < 40; i++) {
      bandit.update('happy|spine|wave', 'upright', 0);
      bandit.update('happy|spine|wave', 'proud_chest', 1);
    }
    const router = new HumanoidRouter({ primary: fakeDecisions([0.9, 0.3], { spine: 'proud_chest' }), escalation: fakeLlm, tau: 0.5, override: banditBeatOverride(bandit, [], { greedy: true }) });
    const d = await router.decide(plan, POSES);
    expect(d.beats[0].poses.spine).toBe('proud_chest');
    expect(agreementCounts(d)).toEqual({ agree: 4, compared: 5 }); // beat 1 escalated: excluded
  });
});

describe('judge + metrics mapping', () => {
  it('slims the judge for SSE: perBeat {beat, score, issue}, critique, no buffers', () => {
    const j = {
      clipId: 'hclip_1', reward: 0.7, costUsd: 0.03, errors: [], sheetPng: Buffer.from('png'), sheetSource: 'provided',
      tier1: [{ name: 'floor_penetration', pass: false, detail: 'x', beats: [0] }],
      tier2: [{ name: 'beat_0_shows', probability: 0.8, latencyMs: 500 }],
      tier2Run: { results: [], perBeat: [], model: 'm', latencyMs: 1 },
      tier3: { scores: { prompt_adherence: 4 }, critique: '- beat 0 @ 0-500ms, legs: sinks -> fix: stand', bullets: [], beats: [], model: 'gpt', latencyMs: 4000, costUsd: 0.03 },
      perBeat: [{ beat: 0, tRange: [0, 500], score: 0.5, tier1: 0.9, issues: ['floor_penetration', 'legs: sinks'] }, { beat: 1, tRange: [500, 900], score: 0.9, tier1: 1, issues: [] }],
    } as unknown as HumanoidJudgeDetail;
    const c = toClientJudge(j, '/api/humanoid/sheet/hclip_1.png');
    expect(c.perBeat).toEqual([{ beat: 0, score: 0.5, issue: 'floor_penetration; legs: sinks' }, { beat: 1, score: 0.9 }]);
    expect(c.critique).toContain('beat 0 @ 0-500ms');
    expect(c.tier1[0]).toEqual({ name: 'floor_penetration', pass: false, detail: 'x' });
    expect(c.sheetUrl).toBe('/api/humanoid/sheet/hclip_1.png');
    const s = JSON.stringify(c);
    expect(s).not.toContain('tier2Run');
    expect(s).not.toContain('sheetPng');
  });

  const stat = (o: Partial<HumanoidRunStat>): HumanoidRunStat => ({
    mode: 'decisions', latencyMs: 1000, plannerLatencyMs: 700, directorLatencyMs: 300, decisionCostUsd: 0.001, judgeCostUsd: 0.03,
    reward: 0.8, beats: 2, escalatedBeats: 1, agree: 3, compared: 4, ...o,
  });

  it('snapshot follows decisions-mode runs for charts and all modes for latency + cost', () => {
    const m = new HumanoidMetrics();
    expect(m.snapshot()).toEqual({ rollingReward: 0, escalationRate: 0, agreementRate: 1, cumulativeCostUsd: 0, latency: {}, series: { reward: [], escalation: [] } });
    m.add(stat({ reward: 0.6 }));
    m.add(stat({ reward: 1.0, escalatedBeats: 0, agree: 4, compared: 4 }));
    m.add(stat({ mode: 'rules', reward: 0.1, latencyMs: 2, plannerLatencyMs: 0, decisionCostUsd: 0 }));
    const s = m.snapshot();
    expect(s.rollingReward).toBeCloseTo(0.8);
    expect(s.escalationRate).toBeCloseTo(0.25);
    expect(s.agreementRate).toBeCloseTo(7 / 8);
    expect(s.series.reward).toEqual([0.6, 0.8]);
    expect(s.series.escalation).toEqual([0.5, 0.25]);
    expect(s.cumulativeCostUsd).toBeCloseTo(0.002 + 0.09);
    expect(Object.keys(s.latency).sort()).toEqual(['decisions_api', 'planner_llm', 'rules']);
    expect(s.latency.rules).toEqual({ p50: 2, p95: 2 });
  });

  it('compare rows prefer live runs and fall back to the bench file', () => {
    const m = new HumanoidMetrics();
    m.add(stat({ mode: 'rules', latencyMs: 1, decisionCostUsd: 0, reward: 0.7, gold: { beatsInRange: true, mustHits: 1, mustTotal: 2, violations: 0, notTotal: 2, missed: [], violated: [] } }));
    const rows = humanoidCompareRows(m.rows(), { modes: [{ mode: 'decisions+escalation', p50LatencyMs: 1500, costPer1kUsd: 2.5, meanReward: 0.8, goldAgreement: 0.95 }, { mode: 'rules', p50LatencyMs: 0, costPer1kUsd: 0, meanReward: 0.1 }] });
    expect(rows).toEqual([
      { mode: 'decisions', p50LatencyMs: 1500, costPer1kUsd: 2.5, meanReward: 0.8, goldAgreement: 0.95 },
      { mode: 'rules', p50LatencyMs: 1, costPer1kUsd: 0, meanReward: 0.7, goldAgreement: 0.75 },
    ]);
    expect(goldAgreement([])).toBe(0);
  });
});

describe('HumanoidService (offline)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hsvc-'));
  const mk = (key: boolean) =>
    new HumanoidService({
      statePath: join(dir, 'state.json'), benchPath: join(dir, 'none.json'), sheetDir: join(dir, 'sheets'), hasApiKey: () => key,
      offlineJudge: true, capturer: null, log: () => {}, defaultPlanner: 'phrases',
      llmPlanner: { name: 'llm', plan: async (p) => ({ ...new RulesPlanner().planSync(p), source: 'llm', latencyMs: 800, costUsd: 0.0007 }) },
      decisions: fakeDecisions([0.9, 0.3, 0.9]), llm: fakeLlm,
    });

  it('serves 8-12 presets from the dataset', () => {
    const p = mk(false).presets();
    expect(p.length).toBeGreaterThanOrEqual(8);
    expect(p.length).toBeLessThanOrEqual(12);
  });

  it('rules mode works without a key; other modes 503; bad input 400', async () => {
    const s = mk(false);
    const r = await s.run({ prompt: 'Sit down, then stand up and wave', mode: 'rules', system2: true });
    expect(r.clip.keys.length).toBeGreaterThan(2);
    expect(r.decision.raw).toMatchObject({ escalatedBeats: [] });
    await expect(s.run({ prompt: 'x', mode: 'decisions', system2: true })).rejects.toMatchObject({ status: 503 });
    await expect(s.run({ prompt: '', mode: 'rules', system2: true })).rejects.toMatchObject({ status: 400 });
    await expect(s.run({ prompt: 'x', mode: 'nope' as 'rules', system2: true })).rejects.toMatchObject({ status: 400 });
  });

  it('decisions mode routes per beat, streams hjudge/hmetrics, learns and persists', async () => {
    const s = mk(true);
    const events: [string, any][] = [];
    s.onBroadcast((e, d) => events.push([e, d]));
    const r = await s.run({ prompt: 'Wave hello, then take a bow', mode: 'decisions', system2: true });
    expect(r.tau).toBe(0.5);
    expect(r.decision.escalated).toBe(true);
    const raw = r.decision.raw as { primary: { beats: unknown[] }; escalatedBeats: number[]; ctxKeys: string[] };
    expect(raw.primary.beats).toHaveLength(2);
    expect(raw.escalatedBeats).toEqual([1]);
    expect(raw.ctxKeys).toEqual(['neutral|wave', 'neutral|bow']);
    await s.drain();
    expect(events.map((e) => e[0])).toEqual(['hjudge', 'hmetrics']);
    const msg = events[0][1];
    expect(msg.clipId).toBe(r.clip.id);
    expect(msg.judge.perBeat).toHaveLength(2);
    expect(msg.judge.tier1.length).toBeGreaterThan(5);
    expect(events[1][1].series.reward).toHaveLength(1);
    expect(events[1][1].escalationRate).toBeCloseTo(0.5);
    expect(s.learners.bandit.contexts()).toContain('neutral|right_arm|wave');
    s.saveNow();
    expect(existsSync(join(dir, 'state.json'))).toBe(true);
    const rows = s.compare().rows;
    expect(rows.map((x) => x.mode)).toEqual(['decisions']);
    expect(rows[0].goldAgreement).toBeDefined(); // prompt is in the dataset
  });

  it("planner 'script' (default): returns the director's script and applies its timing; falls back to phrases", async () => {
    const beat = (action: string, startS: number, body: Record<string, string>) => ({
      action, intent: 'x', emotion: null, startS, endS: startS + 0.9, holdS: 0.6, lead: 'right_arm', dominantHand: 'right', anticipation: 'none', accent: 'soft',
      gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: true,
      body: { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold', ...body },
    });
    const script = { character: { emotion: 'friendly', energy: 0.5, style: 'adult' }, beats: [beat('waves hello', 0, { right_arm: 'raise and wave' }), beat('bows', 1.5, { spine: 'bend forward' })] };
    const ok = async () => new Response(JSON.stringify({ model: 'gpt-5.5', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(script) }] }], usage: { input_tokens: 2000, output_tokens: 300 } }), { status: 200 });
    const mkS = (fetchFn: typeof fetch) => new HumanoidService({
      statePath: join(dir, 'state-s.json'), benchPath: join(dir, 'none.json'), sheetDir: join(dir, 'sheets'), hasApiKey: () => true, offlineJudge: true, capturer: null, log: () => {},
      llmPlanner: { name: 'llm', plan: async (p) => ({ ...new RulesPlanner().planSync(p), source: 'llm', latencyMs: 800 }) },
      scriptWriter: new ScriptWriter({ apiKey: 'k', fetch: fetchFn }),
      decisions: fakeDecisions([0.9, 0.9]), llm: fakeLlm,
    });
    const s = mkS(ok as typeof fetch);
    const r = await s.run({ prompt: 'Wave hello, then take a bow', mode: 'decisions', system2: true });
    expect(r.decision.plan.script?.beats.map((b) => b.action)).toEqual(['waves hello', 'bows']);
    expect((r.decision.raw as { planner: unknown }).planner).toEqual({ source: 'llm', kind: 'script' });
    expect(r.decision.beats[0]).toMatchObject({ returnToRest: true, timing: { moveMs: 900, holdMs: 600 } });
    expect(r.clip.keys.some((k) => (k as { role?: string }).role === 'return')).toBe(true);
    const ph = await s.run({ prompt: 'Wave hello, then take a bow', mode: 'decisions', system2: true, planner: 'phrases' });
    expect(ph.decision.plan.script).toBeUndefined();
    await expect(s.run({ prompt: 'x', mode: 'decisions', system2: true, planner: 'poems' as 'script' })).rejects.toMatchObject({ status: 400 });
    // writer failure -> LLM phrase planner
    const bad = mkS((async () => new Response('{}', { status: 500 })) as typeof fetch);
    const fb = await bad.run({ prompt: 'Wave hello, then take a bow', mode: 'decisions', system2: true });
    expect(fb.decision.plan.script).toBeUndefined();
    expect((fb.decision.raw as { planner: { error?: string } }).planner.error).toMatch(/script/);
    await s.drain();
    await bad.drain();
  });

  it('system2=false uses the rules planner and never escalates', async () => {
    const s = mk(true);
    const r = await s.run({ prompt: 'Wave hello, then take a bow', mode: 'decisions', system2: false });
    expect(r.decision.plan.source).toBe('rules');
    expect(r.decision.escalated).toBe(false);
    await s.drain();
  });

  it('compare falls back to out/humanoid-bench.json', () => {
    const bench = join(dir, 'bench.json');
    writeFileSync(bench, JSON.stringify({ modes: [{ mode: 'llm', p50LatencyMs: 2000, costPer1kUsd: 4, meanReward: 0.75 }] }));
    const s = new HumanoidService({ statePath: join(dir, 's2.json'), benchPath: bench, hasApiKey: () => false, capturer: null, log: () => {} });
    expect(s.compare().rows).toEqual([{ mode: 'llm', p50LatencyMs: 2000, costPer1kUsd: 4, meanReward: 0.75 }]);
  });
});

