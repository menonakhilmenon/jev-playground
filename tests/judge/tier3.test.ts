import { describe, expect, it } from 'vitest';
import { buildJudgePrompt, comparePair, parseRubric, RUBRIC_KEYS, runTier3 } from '../../src/judge/tier3.js';
import { badTrace, event, goodTrace, planFor, scene } from './fixtures/sheet.js';
import { fixture, fixtureJson, mockFetch, responsesPayload } from './helpers.js';

const png = fixture('sheet-good.png');
const input = { scene, event, plan: planFor(goodTrace(), ['toast']), trace: goodTrace(), sheetPng: png };

describe('tier3 rubric judge', () => {
  it('sends image + scene + plan + trace summary to the Responses API with a strict schema', async () => {
    const f = mockFetch(() => [200, fixtureJson('responses-response.json')]);
    const r = await runTier3(input, { fetchImpl: f, apiKey: 'k', provider: 'openai', model: 'gpt-5.5' });
    const body = f.calls[0].body;
    expect(f.calls[0].url).toBe('https://api.openai.com/v1/responses');
    expect(body.model).toBe('gpt-5.5');
    expect(body.text.format.type).toBe('json_schema');
    expect(body.text.format.strict).toBe(true);
    const content = body.input[0].content;
    expect(content[1].type).toBe('input_image');
    expect(content[0].text).toContain('toast: t0(dx0,dy16');
    expect(content[0].text).toContain('static (no change): title, body, pay');
    expect(Object.keys(r.scores).sort()).toEqual([...RUBRIC_KEYS].sort());
    expect(r.critique).toMatch(/^- toast @ \d+-\d+ms, \w+: /);
    expect(r.latencyMs).toBeGreaterThanOrEqual(0);
    expect(r.costUsd).toBeGreaterThan(0);
    expect(r.costIsEstimate).toBe(true);
  });

  it('prompt includes anchored rubric', () => {
    const p = buildJudgePrompt(input);
    for (const k of RUBRIC_KEYS) expect(p).toContain(`${k}:\n  1 = `);
  });

  it('parseRubric clamps scores, drops unknown element ids, keeps ≤3 bullets', () => {
    const b = (id: string) => ({ elementId: id, tStartMs: 0, tEndMs: 100, property: 'scale', issue: 'x' });
    const r = parseRubric({ scores: { easing_naturalness: 9, focal_clarity: 0, tone_match: 3.4, intent_match: 'x', polish: 5 }, critique: [b('ghost'), b('toast'), b('pay'), b('title'), b('body')] }, scene);
    expect(r.scores).toEqual({ easing_naturalness: 5, focal_clarity: 1, tone_match: 3, intent_match: 3, polish: 5 });
    expect(r.bullets.map((x) => x.elementId)).toEqual(['toast', 'pay', 'title']);
    expect(() => parseRubric({})).toThrow();
  });

  it('supports the Anthropic provider via forced tool use', async () => {
    const f = mockFetch(() => [200, {
      model: 'claude-sonnet-5-5', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', name: 'motion_rubric', input: { scores: { easing_naturalness: 4, focal_clarity: 4, tone_match: 4, intent_match: 4, polish: 4 }, critique: [] } }],
      usage: { input_tokens: 2000, output_tokens: 100 },
    }]);
    const r = await runTier3(input, { fetchImpl: f, apiKey: 'k', provider: 'anthropic' });
    const c = f.calls[0];
    expect(c.url).toBe('https://api.anthropic.com/v1/messages');
    expect(c.headers['x-api-key']).toBe('k');
    expect(c.headers['anthropic-version']).toBe('2023-06-01');
    expect(c.body.model).toBe('claude-sonnet-5-5');
    expect(c.body.tool_choice).toEqual({ type: 'tool', name: 'motion_rubric' });
    expect(c.body.messages[0].content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/png' } });
    expect(r.provider).toBe('anthropic');
    expect(r.scores.polish).toBe(4);
  });

  it('throws on incomplete responses', async () => {
    const f = mockFetch(() => [200, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }]);
    await expect(runTier3(input, { fetchImpl: f, apiKey: 'k', provider: 'openai' })).rejects.toThrow(/incomplete/);
  });
});

describe('comparePair', () => {
  const a = { plan: planFor(goodTrace(), ['toast']), trace: goodTrace(), sheetPng: png };
  const b = { plan: planFor(badTrace(), ['toast']), trace: badTrace(), sheetPng: fixture('sheet-bad.png') };
  // Decide by which candidate is presented first: the first prompt shows A first.
  const judgeWith = (pick: (aFirst: boolean) => '1' | '2' | 'tie') =>
    mockFetch((_u, body) => {
      const aFirst = body.input[0].content[0].text.indexOf('dy16') < body.input[0].content[0].text.indexOf('dx260');
      return [200, responsesPayload({ reason: 'r', better: pick(aFirst) })];
    });

  it('returns the consistent winner across both orders', async () => {
    const f = judgeWith((aFirst) => (aFirst ? '1' : '2')); // always prefers A
    const r = await comparePair(scene, event, a, b, { fetchImpl: f, apiKey: 'k', provider: 'openai' });
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0].body.input[0].content.filter((c: any) => c.type === 'input_image')).toHaveLength(2);
    expect(r.winner).toBe('A');
    expect(r.orders).toEqual(['A', 'A']);
  });

  it('position bias (always picks "1") becomes a tie', async () => {
    const r = await comparePair(scene, event, a, b, { fetchImpl: judgeWith(() => '1'), apiKey: 'k', provider: 'openai' });
    expect(r.orders).toEqual(['A', 'B']);
    expect(r.winner).toBe('tie');
  });

  it('consistent preference for B', async () => {
    const r = await comparePair(scene, event, a, b, { fetchImpl: judgeWith((aFirst) => (aFirst ? '2' : '1')), apiKey: 'k', provider: 'openai' });
    expect(r.winner).toBe('B');
  });
});
