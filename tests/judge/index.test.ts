import { describe, expect, it } from 'vitest';
import { judge } from '../../src/judge/index.js';
import { badTrace, event, goodTrace, planFor, scene } from './fixtures/sheet.js';
import { fixture, fixtureJson, mockFetch } from './helpers.js';

const png = fixture('sheet-good.png');
const plan = planFor(goodTrace(), ['toast']);

describe('judge()', () => {
  it('tier1 only without a sheet; no network', async () => {
    const f = mockFetch(() => [500, 'nope']);
    const r = await judge(scene, event, plan, goodTrace(), undefined, { tier2Options: { fetchImpl: f } });
    expect(f.calls).toHaveLength(0);
    expect(r.tier1).toHaveLength(8);
    expect(r.tier2).toBeUndefined();
    expect(r.tier3).toBeUndefined();
    expect(r.reward).toBe(1);
    expect(r.planId).toBe(plan.id);
  });

  it('runs tier2 and tier3 concurrently and combines reward', async () => {
    let inFlight = 0, maxInFlight = 0;
    const f2 = mockFetch(() => [200, fixtureJson('decisions-response.json')]);
    const f3 = mockFetch(() => [200, fixtureJson('responses-response.json')]);
    const slow = (f: typeof f2) => (async (url: string, init: any) => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight--;
      return f(url, init);
    }) as typeof f2;
    const r = await judge(scene, event, plan, goodTrace(), png, {
      tier2: true, tier3: true,
      tier2Options: { fetchImpl: slow(f2), apiKey: 'k' },
      tier3Options: { fetchImpl: slow(f3), apiKey: 'k', provider: 'openai' },
    });
    expect(maxInFlight).toBe(2);
    expect(r.tier2).toHaveLength(5);
    expect(r.tier3?.scores.focal_clarity).toBe(5);
    expect(r.errors).toEqual([]);
    expect(r.reward).toBeGreaterThan(0.85);
    expect(r.costUsd).toBeGreaterThan(0);
  });

  it('records API failures and still returns a reward', async () => {
    const r = await judge(scene, event, planFor(badTrace(), ['toast', 'pay']), badTrace(), png, {
      tier2: true, tier3: true,
      tier2Options: { fetchImpl: mockFetch(() => [503, 'down']), apiKey: 'k' },
      tier3Options: { fetchImpl: mockFetch(() => [200, 'not json']), apiKey: 'k', provider: 'openai' },
    });
    expect(r.errors.map((e) => e.tier).sort()).toEqual(['tier2', 'tier3']);
    expect(r.tier2).toBeUndefined();
    expect(r.reward).toBeCloseTo(4 / 8);
  });
});
