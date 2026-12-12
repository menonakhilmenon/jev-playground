import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildBody, callDecisions, costFromUsage, DecisionsApiError, parseAnswer, parseResponse, toDataUrl } from '../../src/decide/client.js';
import { mockFetch } from './helpers.js';

const fixtureReq = JSON.parse(readFileSync(new URL('../../fixtures/decisions-request.json', import.meta.url), 'utf8'));
const fixtureRes = JSON.parse(readFileSync(new URL('../../fixtures/decisions-response.json', import.meta.url), 'utf8'));
const opts = (fn: typeof fetch) => ({ apiKey: 'test', fetch: fn, backoffMs: 1 });

describe('client parsing', () => {
  it('parses the live fixture into typed answers', () => {
    const r = parseResponse(fixtureRes);
    expect(r.model).toBe('gpt-6-luna');
    const [recipe, intensity, busy] = r.answers;
    expect(recipe).toMatchObject({ type: 'choice', name: 'recipe', choice: 'spring_pop', confidence: 0.93 });
    expect(intensity.type).toBe('score');
    if (intensity.type === 'score') expect(intensity.probabilities[0]).toEqual({ value: 0, label: 'subtle', probability: 0.54 });
    expect(busy).toEqual({ type: 'predicate', name: 'too_busy', probability: 0.5 });
    expect(r.usage.input_tokens).toBe(437);
  });

  it('infers types when missing and handles refusals', () => {
    expect(parseAnswer({ name: 'a', choice: 'x', confidence: 0.5, probabilities: [] }).type).toBe('choice');
    expect(parseAnswer({ name: 'b', probability: 0.2 }).type).toBe('predicate');
    expect(parseAnswer({ type: 'refusal', name: 'c' })).toEqual({ type: 'refusal', name: 'c' });
    expect(parseAnswer({ name: 'd' })).toEqual({ type: 'refusal', name: 'd' });
    expect(() => parseResponse({})).toThrow(DecisionsApiError);
  });

  it('computes cost from usage', () => {
    expect(costFromUsage({ input_tokens: 1_000_000 }, { inputPerMTok: 0.1, outputPerMTok: 0 })).toBeCloseTo(0.1);
  });

  it('converts images to data URLs and truncates cache keys', () => {
    expect(toDataUrl({ data: Buffer.from('hi') })).toBe('data:image/png;base64,aGk=');
    const body = buildBody({ input: 'state', questions: [], images: [{ data: Buffer.from('hi'), mimeType: 'image/jpeg' }], prompt_cache_key: 'k'.repeat(100) }, 'm');
    expect(body.prompt_cache_key).toHaveLength(64);
    expect(body.input).toEqual([
      { role: 'user', content: [{ type: 'input_text', text: 'state' }, { type: 'input_image', image_url: 'data:image/jpeg;base64,aGk=' }] },
    ]);
  });
});

describe('callDecisions', () => {
  it('sends the request and returns answers, usage, cost, latency', async () => {
    const m = mockFetch([{ body: fixtureRes }]);
    const r = await callDecisions(fixtureReq, opts(m.fn));
    expect(m.calls[0].model).toBe('gpt-6-luna');
    expect(m.calls[0].questions).toHaveLength(3);
    expect(r.byName.recipe.type).toBe('choice');
    expect(r.costUsd).toBeCloseTo(437 * 0.1 / 1e6);
    expect(r.latencyMs).toBeGreaterThanOrEqual(0);
    expect(r.raw).toEqual(fixtureRes);
  });

  it('retries 429/5xx up to 2 times', async () => {
    const m = mockFetch([{ status: 429, body: { error: { message: 'slow down' } } }, { status: 503, body: {} }, { body: fixtureRes }]);
    const r = await callDecisions(fixtureReq, opts(m.fn));
    expect(r.attempts).toBe(3);
    const m2 = mockFetch([{ status: 500, body: {} }]);
    await expect(callDecisions(fixtureReq, opts(m2.fn))).rejects.toThrow(/500/);
    expect(m2.calls).toHaveLength(3);
  });

  it('does not retry 4xx', async () => {
    const m = mockFetch([{ status: 400, body: { error: { message: 'bad' } } }]);
    await expect(callDecisions(fixtureReq, opts(m.fn))).rejects.toThrow(/400: bad/);
    expect(m.calls).toHaveLength(1);
  });

  it('times out', async () => {
    const hang = ((_u: any, init: any) =>
      new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as typeof fetch;
    await expect(callDecisions(fixtureReq, { apiKey: 't', fetch: hang, timeoutMs: 5, maxRetries: 0 })).rejects.toThrow(/timed out/);
  });
});
