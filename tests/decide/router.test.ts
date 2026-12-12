import { describe, expect, it, vi } from 'vitest';
import { Router, type RouterEvent } from '../../src/decide/router.js';
import type { Decision, DecisionProvider } from '../../src/types.js';
import { CLICK, FAKE_CATALOG, SCENE } from './helpers.js';

const dec = (over: Partial<Decision>): Decision => ({
  eventId: 'e1', recipeByElement: { cta: 'press' }, intensity: 'subtle', stagger: 'none', tooBusy: 0.1,
  confidence: 0.9, probabilities: { recipe__cta: [{ value: 'press', probability: 0.5 }] }, source: 'decisions_api', latencyMs: 100, costUsd: 0.00001, ...over,
});
const prov = (d: Decision | Error): DecisionProvider & { calls: number } => {
  const p = { name: 'x', calls: 0, async decide() { p.calls++; if (d instanceof Error) throw d; return d; } };
  return p;
};

describe('Router', () => {
  it('acts on confident primary decisions without escalating', async () => {
    const esc = prov(dec({ source: 'llm_escalation' }));
    const r = new Router({ primary: prov(dec({ confidence: 0.7 })), escalation: esc });
    const d = await r.decide(SCENE, CLICK, FAKE_CATALOG);
    expect(d.source).toBe('decisions_api');
    expect(esc.calls).toBe(0);
  });

  it('escalates below tau and preserves primary probabilities', async () => {
    const events: RouterEvent[] = [];
    const esc = prov(dec({ source: 'llm_escalation', recipeByElement: { cta: 'pulse' }, latencyMs: 900, costUsd: 0.001 }));
    const r = new Router({ primary: prov(dec({ confidence: 0.4 })), escalation: esc, onDecision: (e) => events.push(e) });
    const d = await r.decide(SCENE, CLICK, FAKE_CATALOG);
    expect(d).toMatchObject({ source: 'llm_escalation', escalated: true, recipeByElement: { cta: 'pulse' }, latencyMs: 1000 });
    expect(d.costUsd).toBeCloseTo(0.00101);
    expect((d.raw as any).primary.probabilities.recipe__cta[0].value).toBe('press');
    expect(events[0]).toMatchObject({ ctx: 'playful|click|button', tau: 0.6, escalated: true, overridden: false });
  });

  it('uses per-context tau and respects disableEscalation', async () => {
    const esc = prov(dec({ source: 'llm_escalation' }));
    const r = new Router({ primary: prov(dec({ confidence: 0.7 })), escalation: esc, tauByContext: new Map([['playful|click|button', 0.8]]) });
    expect((await r.decide(SCENE, CLICK, FAKE_CATALOG)).escalated).toBe(true);
    r.disableEscalation = true;
    expect((await r.decide(SCENE, CLICK, FAKE_CATALOG)).escalated).toBeUndefined();
    expect(esc.calls).toBe(1);
  });

  it('applies the override hook and falls back on primary errors', async () => {
    const override = vi.fn((ctx: string, d: Decision) => ({ ...d, source: 'bandit_override' as const, recipeByElement: { cta: 'wiggle' } }));
    const r = new Router({ primary: prov(new Error('boom')), fallback: prov(dec({ source: 'rules', confidence: 1 })), override });
    const d = await r.decide(SCENE, CLICK, FAKE_CATALOG);
    expect(d).toMatchObject({ source: 'bandit_override', recipeByElement: { cta: 'wiggle' } });
    expect(override.mock.calls[0][0]).toBe('playful|click|button');
    await expect(new Router({ primary: prov(new Error('boom')) }).decide(SCENE, CLICK, FAKE_CATALOG)).rejects.toThrow('boom');
  });

  it('returns the primary decision if escalation fails', async () => {
    const events: RouterEvent[] = [];
    const r = new Router({ primary: prov(dec({ confidence: 0.1 })), escalation: prov(new Error('llm down')), onDecision: (e) => events.push(e) });
    const d = await r.decide(SCENE, CLICK, FAKE_CATALOG);
    expect(d.source).toBe('decisions_api');
    expect(events[0].error).toMatch(/llm down/);
  });
});
