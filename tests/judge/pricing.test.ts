import { describe, expect, it } from 'vitest';
import { estimateCost, priceFor, usageCostUsd } from '../../src/judge/pricing.js';

describe('pricing', () => {
  it('prices each model by its own rates (prefix match on dated ids)', () => {
    expect(usageCostUsd('gpt-5.5-2026-04-23', { input_tokens: 1000, output_tokens: 100 })).toBeCloseTo((1000 * 5 + 100 * 30) / 1e6);
    expect(usageCostUsd('gpt-6-luna', { input_tokens: 1000, output_tokens: 100 })).toBeCloseTo((1000 * 0.1) / 1e6);
    expect(priceFor('gpt-6.3-astra').assumed).toBeTruthy();
    expect(priceFor('some-unknown-model').assumed).toMatch(/fallback/);
  });

  it('bills cached input at the cached rate when the model has one, else at the input rate', () => {
    expect(usageCostUsd('gpt-5.5', { input_tokens: 1000, output_tokens: 0, input_tokens_details: { cached_tokens: 800 } })).toBeCloseTo((200 * 5 + 800 * 0.5) / 1e6);
    expect(usageCostUsd('gpt-6-luna', { input_tokens: 1000, input_tokens_details: { cached_tokens: 800 } })).toBeCloseTo((1000 * 0.1) / 1e6);
    expect(estimateCost('gpt-5.5', 100, 0, undefined, 500)).toBeCloseTo((100 * 0.5) / 1e6); // cached never exceeds input
    expect(usageCostUsd('gpt-5.5', undefined)).toBe(0);
  });
});
