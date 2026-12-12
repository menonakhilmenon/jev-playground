import { describe, expect, it } from 'vitest';
import { DecisionsApiProvider } from '../../src/decide/decisions-provider.js';
import { CLICK, ENTER_MANY, FAKE_CATALOG, mockFetch, SCENE } from './helpers.js';

const clickResponse = {
  model: 'gpt-6-luna',
  answers: [
    { type: 'choice', name: 'recipe__cta', choice: 'press', confidence: 0.81, probabilities: [
      { value: 'press', probability: 0.85 }, { value: 'pulse', probability: 0.1 }, { value: 'shake', probability: 0.01 }, { value: 'wiggle', probability: 0.03 }, { value: 'none', probability: 0.01 } ] },
    { type: 'score', name: 'intensity', score: 0.52, confidence: 0.22, probabilities: [
      { value: 0, label: 'subtle', probability: 0.54 }, { value: 1, label: 'moderate', probability: 0.4 }, { value: 2, label: 'bold', probability: 0.06 } ] },
    { type: 'predicate', name: 'too_busy', probability: 0.12 },
  ],
  usage: { input_tokens: 500, output_tokens: 0, total_tokens: 500 },
};

const provider = (fn: typeof fetch) => new DecisionsApiProvider({ call: { apiKey: 'test', fetch: fn, backoffMs: 1 } });

describe('DecisionsApiProvider', () => {
  it('maps answers to a Decision', async () => {
    const m = mockFetch([{ body: clickResponse }]);
    const d = await provider(m.fn).decide(SCENE, CLICK, FAKE_CATALOG);
    expect(d).toMatchObject({
      eventId: 'e1', recipeByElement: { cta: 'press' }, intensity: 'subtle', stagger: 'none', tooBusy: 0.12,
      confidence: 0.81, source: 'decisions_api', inputTokens: 500,
    });
    expect(d.costUsd).toBeCloseTo(500 * 0.1 / 1e6);
    expect(d.probabilities.recipe__cta[0]).toEqual({ value: 'press', probability: 0.85 });
    expect(d.probabilities.intensity.map((p) => p.value)).toEqual(['subtle', 'moderate', 'bold']);
    const body = m.calls[0];
    expect(body.questions.map((q: any) => q.name)).toEqual(['recipe__cta', 'intensity', 'too_busy']);
    expect(body.questions[0].choices.map((c: any) => c.value)).toEqual(['press', 'pulse', 'shake', 'wiggle', 'none']);
    expect(body.prompt_cache_key.length).toBeLessThanOrEqual(64);
  });

  it('serves repeat states from the LRU cache with the same prompt_cache_key', async () => {
    const m = mockFetch([{ body: clickResponse }]);
    const p = provider(m.fn);
    const a = await p.decide(SCENE, CLICK, FAKE_CATALOG);
    const b = await p.decide(SCENE, { ...CLICK, id: 'e9' }, FAKE_CATALOG);
    expect(m.calls).toHaveLength(1);
    expect(b.eventId).toBe('e9');
    expect(b.recipeByElement).toEqual(a.recipeByElement);
    expect(b.costUsd).toBe(0);
    expect((b.raw as any).cacheHit).toBe(true);
    expect(p.cache.hits).toBe(1);
    // different state -> miss
    await p.decide({ ...SCENE, tone: 'calm' }, CLICK, FAKE_CATALOG);
    expect(m.calls).toHaveLength(2);
    expect(m.calls[1].prompt_cache_key).not.toBe(m.calls[0].prompt_cache_key);
  });

  it('confidence = min over choice answers incl. stagger; refusals fall back with confidence 0 and are not cached', async () => {
    const res = {
      model: 'gpt-6-luna',
      answers: [
        { type: 'choice', name: 'recipe__title', choice: 'fade_rise', confidence: 0.9, probabilities: [] },
        { type: 'refusal', name: 'recipe__card_1' },
        { type: 'choice', name: 'recipe__cta', choice: 'not_a_recipe', confidence: 0.9, probabilities: [] },
        { type: 'score', name: 'intensity', score: 1, confidence: 0.9, probabilities: [{ value: 2, label: 'bold', probability: 0.9 }] },
        { type: 'choice', name: 'stagger', choice: 'center_out', confidence: 0.7, probabilities: [] },
        { type: 'predicate', name: 'too_busy', probability: 0.3 },
      ],
      usage: { input_tokens: 10 },
    };
    const m = mockFetch([{ body: res }]);
    const p = provider(m.fn);
    const d = await p.decide(SCENE, ENTER_MANY, FAKE_CATALOG);
    expect(d.confidence).toBe(0);
    expect(d.stagger).toBe('center_out');
    expect(d.intensity).toBe('bold');
    expect(d.recipeByElement.title).toBe('fade_rise');
    expect(FAKE_CATALOG.map((r) => r.name)).toContain(d.recipeByElement['card-1']);
    expect((d.raw as any).refusals).toEqual(['recipe__card_1', 'recipe__cta']);
    await p.decide(SCENE, ENTER_MANY, FAKE_CATALOG);
    expect(m.calls).toHaveLength(2);
  });
});
