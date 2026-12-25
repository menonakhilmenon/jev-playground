import { describe, expect, it } from 'vitest';
import { buildLlmRequest, LlmProvider } from '../../src/decide/llm-provider.js';
import { ENTER_MANY, FAKE_CATALOG, mockFetch, SCENE } from './helpers.js';

describe('LlmProvider', () => {
  it('builds a strict json_schema restricted to candidate options', () => {
    const { body } = buildLlmRequest(SCENE, ENTER_MANY, FAKE_CATALOG, 'gpt-5.5', 'none');
    const schema = body.text.format.schema as any;
    expect(body.text.format.strict).toBe(true);
    expect(schema.properties.recipe__cta.enum).toEqual(['fade_rise', 'slide_in', 'spring_pop', 'none']);
    expect(schema.required).toEqual(expect.arrayContaining(['recipe__title', 'recipe__card_1', 'intensity', 'stagger', 'too_busy', 'confidence']));
  });

  it('parses output text into a Decision', async () => {
    const out = { recipe__title: 'fade_rise', recipe__card_1: 'slide_in', recipe__cta: 'bogus', intensity: 'bold', stagger: 'center_out', too_busy: 0.2, confidence: 0.8 };
    const m = mockFetch([{ body: { model: 'gpt-5.5', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(out) }] }], usage: { input_tokens: 1000, output_tokens: 100 } } }]);
    const d = await new LlmProvider({ apiKey: 't', fetch: m.fn }).decide(SCENE, ENTER_MANY, FAKE_CATALOG);
    expect(d).toMatchObject({ source: 'llm_escalation', intensity: 'bold', stagger: 'center_out', confidence: 0.8, tooBusy: 0.2,
      recipeByElement: { title: 'fade_rise', 'card-1': 'slide_in', cta: 'none' } });
    expect(d.costUsd).toBeCloseTo((1000 * 5 + 100 * 30) / 1e6); // priced by its own model (gpt-5.5), src/judge/pricing.ts
  });

  it('prices cached input at the model rate and honours a flat pricing override', async () => {
    const body = { model: 'gpt-5.5-2026-04-23', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ recipe__title: 'none', recipe__card_1: 'none', recipe__cta: 'none', intensity: 'subtle', stagger: 'none', too_busy: 0, confidence: 1 }) }] }],
      usage: { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 800 } } };
    const d = await new LlmProvider({ apiKey: 't', fetch: mockFetch([{ body }]).fn }).decide(SCENE, ENTER_MANY, FAKE_CATALOG);
    expect(d.costUsd).toBeCloseTo((200 * 5 + 800 * 0.5 + 100 * 30) / 1e6);
    const o = await new LlmProvider({ apiKey: 't', fetch: mockFetch([{ body }]).fn, pricing: { inputPerMTok: 1.25, outputPerMTok: 10 } }).decide(SCENE, ENTER_MANY, FAKE_CATALOG);
    expect(o.costUsd).toBeCloseTo((1000 * 1.25 + 100 * 10) / 1e6);
  });
});
