import { describe, expect, it } from 'vitest';
import { buildTier2Request, runTier2, tier2Goodness, TIER2_PREDICATES } from '../../src/judge/tier2.js';
import { event, scene } from './fixtures/sheet.js';
import { fixture, fixtureJson, mockFetch } from './helpers.js';

const png = fixture('sheet-good.png');

describe('tier2', () => {
  it('builds a message-array request with text + base64 image and the 5 predicates', () => {
    const req = buildTier2Request(scene, event, png, 'gpt-6-luna');
    expect(req.input).toHaveLength(1);
    const [text, image] = req.input[0].content as any[];
    expect(text.type).toBe('input_text');
    expect(text.text).toContain('3x3 contact sheet in reading order');
    expect(text.text).toContain('professional');
    expect(image.type).toBe('input_image');
    expect(image.image_url.startsWith('data:image/png;base64,')).toBe(true);
    expect(req.questions.map((q) => q.name)).toEqual(['element_clipped', 'text_unreadable_mid_motion', 'feels_cluttered', 'matches_tone', 'motion_supports_intent']);
    expect(req.questions.every((q) => q.type === 'predicate')).toBe(true);
    expect(req.questions.find((q) => q.name === 'matches_tone')!.instructions).toContain('professional');
    expect(req.questions.find((q) => q.name === 'motion_supports_intent')!.instructions).toContain('user just paid');
  });

  it('parses the recorded live response', async () => {
    const f = mockFetch(() => [200, fixtureJson('decisions-response.json')]);
    const run = await runTier2(scene, event, png, { fetchImpl: f, apiKey: 'test' });
    expect(f.calls[0].url).toBe('https://api.openai.com/v1/decisions');
    expect(f.calls[0].headers.Authorization).toBe('Bearer test');
    expect(f.calls[0].body.model).toBe('gpt-6-luna');
    expect(run.results).toHaveLength(5);
    expect(run.results.find((r) => r.name === 'element_clipped')!.probability).toBeLessThan(0.1);
    expect(run.inputTokens).toBeGreaterThan(0);
    expect(run.costUsd).toBeGreaterThan(0);
    expect(tier2Goodness(run.results)!).toBeGreaterThan(0.8);
  });

  it('records refusals and surfaces HTTP errors', async () => {
    const f = mockFetch(() => [200, { answers: [{ type: 'refusal', name: 'feels_cluttered' }, { type: 'predicate', name: 'matches_tone', probability: 0.4 }] }]);
    const run = await runTier2(scene, event, png, { fetchImpl: f, apiKey: 'k' });
    expect(run.refusals).toEqual(['feels_cluttered']);
    expect(run.results).toHaveLength(1);
    await expect(runTier2(scene, event, png, { fetchImpl: mockFetch(() => [400, { error: 'bad' }]), apiKey: 'k' })).rejects.toThrow(/HTTP 400/);
  });

  it('goodness inverts bad predicates', () => {
    const all = (p: number) => TIER2_PREDICATES.map((q) => ({ name: q.name, probability: q.polarity === 'good' ? p : 1 - p, latencyMs: 1 }));
    expect(tier2Goodness(all(1))).toBeCloseTo(1);
    expect(tier2Goodness(all(0))).toBeCloseTo(0);
    expect(tier2Goodness([])).toBeUndefined();
  });
});
