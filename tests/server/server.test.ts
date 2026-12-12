import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Decision, MotionEvent, RunRecord, Scene } from '../../src/types';
import { demoScenes, buildRunEvent, pickKind, pickTargets, sanitizeTargets } from '../../src/server/targets';
import { applyBanditOverride, banditOverrideFn, updateBanditFromRun } from '../../src/server/override';
import { compareRows, ModeStats, simToApiMetrics, toApiMetrics } from '../../src/server/metrics';
import { goldCheck, pool, summarizeMode, tier3Sample, type CaseResult } from '../../src/server/bench-lib';
import { ArbiterService } from '../../src/server/service';
import { RecipeBandit, contextKey } from '../../src/learn/bandit';
import { MetricsTracker } from '../../src/learn/metrics';
import { createSimulation } from '../../src/learn/simulate';
import { RulesProvider } from '../../src/decide/rules-provider';
import { Router } from '../../src/decide/router';
import { getRecipe } from '../../src/engine/recipes';
import { EVENT_KINDS, TEMPLATES, sceneTemplate } from '../../src/data/generate';

const scenes = demoScenes();
const byTemplate = (t: string) => scenes.find((s) => sceneTemplate(s) === t)!;

describe('demo scenes + target picking', () => {
  it('serves one deterministic scene per template', () => {
    expect(scenes.map((s) => sceneTemplate(s))).toEqual([...TEMPLATES]);
    expect(demoScenes().map((s) => s.id)).toEqual(scenes.map((s) => s.id));
  });

  it('picks existing, role-appropriate targets for every kind on every scene', () => {
    for (const scene of scenes) {
      for (const kind of EVENT_KINDS) {
        const { targetIds } = pickTargets(scene, kind, 3);
        expect(targetIds.length).toBeGreaterThan(0);
        for (const id of targetIds) expect(scene.elements.some((e) => e.id === id)).toBe(true);
      }
    }
    const checkout = byTemplate('checkout_form');
    const roleOf = (id: string) => checkout.elements.find((e) => e.id === id)!.role;
    expect(pickTargets(checkout, 'click').targetIds.map(roleOf)).toEqual(['button']);
    expect(pickTargets(checkout, 'error').targetIds.map(roleOf)).toEqual(['input']);
    expect(pickTargets(checkout, 'success').targetIds).toEqual(['pay_button']);
  });

  it('cycles kinds starting with enter', () => {
    expect(pickKind(0)).toBe('enter');
    expect(new Set(EVENT_KINDS.map((_, i) => pickKind(i))).size).toBe(EVENT_KINDS.length);
  });

  it('sanitizes client targets and falls back to server picks', () => {
    const s = byTemplate('pricing_tiers');
    expect(sanitizeTargets(s, ['heading', 'nope', 'heading', 3])).toEqual(['heading']);
    const ev = buildRunEvent(s, { eventKind: 'hover', targetIds: ['nope'] }, 5, 1000);
    expect(ev.kind).toBe('hover');
    expect(ev.targetIds.length).toBe(1);
    expect(ev.sceneId).toBe(s.id);
    const ev2 = buildRunEvent(s, { eventKind: 'click', targetIds: ['tier_button_2'], reducedMotion: true }, 6, 1000);
    expect(ev2.targetIds).toEqual(['tier_button_2']);
    expect(ev2.reducedMotion).toBe(true);
    expect(ev2.id).not.toBe(ev.id);
  });
});

// ---------- bandit override wiring ----------
const scene: Scene = {
  id: 's1', width: 960, height: 600, tone: 'playful', density: 0.3,
  elements: [
    { id: 'cta', role: 'button', box: { x: 10, y: 10, w: 100, h: 40 } },
    { id: 'card-1', role: 'card', box: { x: 200, y: 10, w: 200, h: 200 } },
  ],
};
const event: MotionEvent = { id: 'e1', sceneId: 's1', kind: 'click', targetIds: ['cta', 'card-1'] };
function decision(over: Partial<Decision> = {}): Decision {
  return {
    eventId: 'e1',
    recipeByElement: { cta: 'press_squash', 'card-1': 'glow_pulse' },
    intensity: 'moderate',
    stagger: 'sequential',
    tooBusy: 0.2,
    confidence: 0.55,
    probabilities: {
      recipe__cta: [{ value: 'press_squash', probability: 0.55 }, { value: 'spring_pop', probability: 0.45 }],
      recipe__card_1: [{ value: 'glow_pulse', probability: 0.9 }, { value: 'pulse', probability: 0.1 }],
    },
    source: 'decisions_api',
    latencyMs: 300,
    ...over,
  };
}

describe('bandit override wiring', () => {
  it('leaves the decision alone when the bandit agrees with the prior', () => {
    const b = new RecipeBandit({ seed: 1 });
    const r = applyBanditOverride(b, scene, event, decision(), { greedy: true });
    expect(r.decision).toBeUndefined();
    expect(r.notes).toEqual([]);
  });

  it('overrides per element using the sanitized question name and keeps probabilities intact', () => {
    const b = new RecipeBandit({ seed: 1 });
    const ctx = contextKey(scene, event, scene.elements[0]);
    expect(ctx).toBe('playful|click|button');
    for (let i = 0; i < 30; i++) {
      b.update(ctx, 'press_squash', 0.1);
      b.update(ctx, 'spring_pop', 0.95);
    }
    const d = decision();
    const r = applyBanditOverride(b, scene, event, d, { greedy: true });
    expect(r.decision).toBeDefined();
    expect(r.decision!.source).toBe('bandit_override');
    expect(r.decision!.recipeByElement).toEqual({ cta: 'spring_pop', 'card-1': 'glow_pulse' });
    expect(r.decision!.probabilities).toBe(d.probabilities);
    expect(d.recipeByElement.cta).toBe('press_squash'); // original not mutated
    expect(r.notes).toEqual([{ elementId: 'cta', ctx, from: 'press_squash', to: 'spring_pop' }]);
  });

  it('never overrides escalated, LLM or rules decisions', () => {
    const b = new RecipeBandit({ seed: 1 });
    const ctx = contextKey(scene, event, scene.elements[0]);
    for (let i = 0; i < 30; i++) b.update(ctx, 'spring_pop', 1);
    for (const over of [{ escalated: true, source: 'llm_escalation' as const }, { source: 'rules' as const }]) {
      expect(applyBanditOverride(b, scene, event, decision(over), { greedy: true }).decision).toBeUndefined();
    }
  });

  it('plugs into the Router as the override hook', async () => {
    const b = new RecipeBandit({ seed: 1 });
    const ctx = contextKey(scene, event, scene.elements[0]);
    for (let i = 0; i < 30; i++) {
      b.update(ctx, 'press_squash', 0);
      b.update(ctx, 'spring_pop', 1);
    }
    const primary = { name: 'fake', decide: async () => decision({ confidence: 0.9 }) };
    const router = new Router({ primary, tau: 0.6, override: banditOverrideFn(b, { greedy: true }) });
    const out = await router.decide(scene, event, []);
    expect(out.source).toBe('bandit_override');
    expect(out.recipeByElement.cta).toBe('spring_pop');
  });

  it('updates one bandit arm per target element with the judge reward', () => {
    const b = new RecipeBandit({ seed: 1 });
    expect(updateBanditFromRun(b, scene, event, decision(), 0.8)).toBe(2);
    expect(b.posterior('playful|click|button', 'press_squash').n).toBe(1);
    expect(b.posterior('playful|click|card', 'glow_pulse').mean).toBeCloseTo(1.8 / 3);
  });
});

// ---------- metrics mapping ----------
function rec(i: number, over: Partial<Decision>, reward: number): RunRecord {
  return {
    scene,
    event: { ...event, id: `e${i}`, targetIds: ['cta'] },
    decision: decision({ recipeByElement: { cta: 'press_squash' }, latencyMs: 100 + i * 10, costUsd: 0.0002, ...over }),
    plan: { id: `p${i}`, eventId: `e${i}`, sceneId: 's1', tracks: [], totalMs: 300 },
    judge: { planId: `p${i}`, tier1: [], reward },
    ts: i,
  };
}

describe('metrics mapping', () => {
  it('maps a tracker snapshot into the dashboard shape with 0..1 rates and series', () => {
    const t = new MetricsTracker();
    t.add(rec(0, {}, 0.8));
    t.add(rec(1, { source: 'bandit_override', recipeByElement: { cta: 'spring_pop' } }, 0.9));
    t.add(rec(2, { source: 'llm_escalation', escalated: true }, 0.7));
    const m = toApiMetrics(t.snapshot(), t.series(), { tauSeries: [0.6, 0.65, 1.4], cumulativeCostUsd: 0.05, latency: { rules: { p50: 0.1, p95: 0.2 } } });
    expect(m.rollingReward).toBeCloseTo(0.8);
    expect(m.escalationRate).toBeCloseTo(1 / 3);
    expect(m.overrideRate).toBeCloseTo(1 / 3);
    expect(m.agreementRate).toBeCloseTo(0.5);
    expect(m.cumulativeCostUsd).toBe(0.05);
    expect(m.series.reward).toHaveLength(3);
    expect(m.series.agreement).toEqual([1, 0.5, 0.5]);
    expect(m.series.tau).toEqual([0.6, 0.65, 1]); // clamped
    expect(Object.keys(m.latency).sort()).toEqual(['bandit_override', 'decisions_api', 'llm_escalation', 'rules']);
    expect(m.latency.decisions_api).toEqual({ p50: 100, p95: 100 });
    expect(m.fastForward).toBeUndefined();
  });

  it('empty tracker gives a valid snapshot', () => {
    const t = new MetricsTracker();
    const m = toApiMetrics(t.snapshot(), t.series(), { tauSeries: [0.6], cumulativeCostUsd: 0 });
    expect(m).toMatchObject({ rollingReward: 0, escalationRate: 0, overrideRate: 0, series: { reward: [], agreement: [], tau: [0.6] } });
  });

  it('maps simulation steps with fast-forward progress', () => {
    const sim = createSimulation({ steps: 30, seed: 3 });
    while (!sim.done()) sim.step();
    const m = simToApiMetrics(sim.steps, sim.steps.map(() => 0.6), { done: 30, total: 30, running: false });
    expect(m.series.reward).toHaveLength(30);
    expect(m.fastForward).toEqual({ done: 30, total: 30, running: false });
    for (const v of [m.rollingReward, m.escalationRate, m.overrideRate, m.agreementRate, ...m.series.agreement]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('compare rows prefer live stats and fall back to bench results', () => {
    const live = new ModeStats();
    live.addDecision(300, 0.0002);
    live.addDecision(500, 0.0004);
    live.addReward(0.8);
    const rows = compareRows({ decisions: live, rules: new ModeStats() }, {
      bench: { modes: [
        { mode: 'rules', p50LatencyMs: 0.1, costPer1kUsd: 0, meanReward: 0.7 },
        { mode: 'decisions+escalation', p50LatencyMs: 900, costPer1kUsd: 1, meanReward: 0.9 },
      ] },
    });
    expect(rows).toEqual([
      { mode: 'decisions', p50LatencyMs: 300, costPer1kUsd: expect.closeTo(0.3, 6), meanReward: 0.8 },
      { mode: 'rules', p50LatencyMs: 0.1, costPer1kUsd: 0, meanReward: 0.7 },
    ]);
  });
});

// ---------- bench helpers ----------
describe('bench helpers', () => {
  const cat = (r: string) => getRecipe(r)?.category;
  it('gold check: category, intensity, mustNotAnimate', () => {
    const ev = { targetIds: ['a'] };
    const expect_ = { categories: ['feedback' as const], maxIntensity: 'moderate' as const, mustNotAnimate: ['b'], notes: '' };
    expect(goldCheck(ev, { recipeByElement: { a: 'press_squash' }, intensity: 'subtle' }, expect_, cat).ok).toBe(true);
    const bad = goldCheck(ev, { recipeByElement: { a: 'fade_rise', b: 'pulse' }, intensity: 'bold' }, expect_, cat);
    expect(bad).toMatchObject({ ok: false, category: false, intensity: false, mustNotAnimate: false });
    expect(goldCheck(ev, { recipeByElement: { a: 'press_squash', b: 'none' }, intensity: 'moderate' }, expect_, cat).ok).toBe(true);
  });

  it('tier3 sample is evenly spaced and bounded', () => {
    expect([...tier3Sample(100, 10)]).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
    expect(tier3Sample(5, 10).size).toBe(5);
    expect(tier3Sample(5, 0).size).toBe(0);
  });

  it('summarizes a mode', () => {
    const rows: CaseResult[] = [
      { caseId: 'a', mode: 'decisions', ok: true, latencyMs: 100, decisionCostUsd: 0.0002, tier1Pass: 1, tier1AllPass: true, tier2Goodness: 0.8, reward12: 0.9, escalated: false },
      { caseId: 'b', mode: 'decisions', ok: true, latencyMs: 300, decisionCostUsd: 0.0004, tier1Pass: 0.5, tier1AllPass: false, tier2Goodness: 0.6, reward12: 0.5, escalated: true,
        tier3: { reward123: 0.6, rubricMean: 3, scores: {} } },
      { caseId: 'c', mode: 'decisions', ok: false, error: 'boom' },
    ];
    const s = summarizeMode('decisions', rows);
    expect(s).toMatchObject({ n: 3, errors: 1, p50LatencyMs: 100, p95LatencyMs: 300, escalationRate: 0.5, tier1PassRate: 0.75, tier1AllPassRate: 0.5 });
    expect(s.costPer1kUsd).toBeCloseTo(0.3);
    expect(s.meanReward).toBeCloseTo(0.7);
    expect(s.tier3).toEqual({ n: 1, meanReward12: 0.5, meanReward123: 0.6, meanRubric: 3 });
  });

  it('pool preserves order and respects the limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await pool([5, 1, 3, 2, 4], 2, async (x) => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, x));
      inFlight--;
      return x * 2;
    });
    expect(out).toEqual([10, 2, 6, 4, 8]);
    expect(peak).toBe(2);
  });
});

// ---------- service, offline (rules mode + fake providers, no network) ----------
describe('ArbiterService (offline)', () => {
  const statePath = join(mkdtempSync(join(tmpdir(), 'arbiter-')), 'state.json');

  it('rules mode works without an API key; other modes 503', async () => {
    const svc = new ArbiterService({ statePath, benchPath: join(tmpdir(), 'none.json'), hasApiKey: () => false, log: () => {} });
    const sent: string[] = [];
    svc.onBroadcast((ev) => sent.push(ev));
    const sc = svc.scenes[1];
    const r = await svc.run({ sceneId: sc.id, eventKind: 'click', mode: 'rules', system2: true });
    expect(r.decision.source).toBe('rules');
    expect(r.judge).toBeUndefined();
    expect(r.plan.eventId).toBe(r.event.id);
    await svc.drain();
    expect(sent).toEqual(['judge', 'metrics']);
    await expect(svc.run({ sceneId: sc.id, mode: 'decisions', system2: true })).rejects.toMatchObject({ status: 503 });
    await expect(svc.run({ sceneId: 'nope', mode: 'rules', system2: true })).rejects.toMatchObject({ status: 404 });
    expect(svc.compare().rows.map((x) => x.mode)).toEqual(['rules']);
  });

  it('decisions mode routes, applies tau, learns and reports metrics', async () => {
    const rules = new RulesProvider();
    const fake = { name: 'fake', decide: async (s: Scene, e: MotionEvent, c: any) => ({ ...rules.decideSync(s, e, c), source: 'decisions_api' as const, confidence: 0.95, latencyMs: 200, costUsd: 0.0001 }) };
    const svc = new ArbiterService({ statePath, hasApiKey: () => true, offlineJudge: true, decisions: fake, llm: fake, log: () => {} });
    const r = await svc.run({ sceneId: svc.scenes[0].id, eventKind: 'enter', mode: 'decisions', system2: true });
    expect(r.tau).toBeCloseTo(0.6);
    await svc.drain();
    const m = svc.metrics();
    expect(m.series.reward).toHaveLength(1);
    expect(m.series.tau).toEqual([0.6]);
    expect(m.latency.decisions_api?.p50).toBe(200);
    expect(svc.learners.bandit.contexts().length).toBeGreaterThan(0);
    svc.saveNow();
    const again = new ArbiterService({ statePath, hasApiKey: () => false, log: () => {} });
    expect(again.learners.bandit.contexts()).toEqual(svc.learners.bandit.contexts());
  });

  it('fast-forward streams simulation metrics and finishes with running:false', async () => {
    const svc = new ArbiterService({ statePath, hasApiKey: () => false, ffDelayMs: 0, log: () => {} });
    const metrics: any[] = [];
    svc.onBroadcast((ev, d) => ev === 'metrics' && metrics.push(d));
    expect(svc.fastForward(50)).toMatchObject({ started: true, total: 50 });
    expect(svc.fastForward(50).started).toBe(false);
    await svc.drain();
    expect(metrics.length).toBe(6); // initial + 5 batches of 10
    expect(metrics.at(-1).fastForward).toEqual({ done: 50, total: 50, running: false });
    expect(metrics.at(-1).series.reward).toHaveLength(50);
    expect(svc.live.snapshot().count).toBe(0); // live metrics untouched
  });
});
