// System 2 escalation / LLM-only baseline: OpenAI Responses API with strict JSON-schema output
// restricted to the same candidate options the Decisions provider sees.
import type { Decision, DecisionProvider, Intensity, MotionEvent, OptionProb, RecipeMeta, Scene, Stagger } from '../types.js';
import { INTENSITIES, STAGGERS } from '../types.js';
import { costFromUsage, type Pricing } from './client.js';
import { usageCostUsd } from '../judge/pricing.js';
import { buildQuestions, INTENSITY_DESCRIPTIONS, STAGGER_DESCRIPTIONS } from './questions.js';

export const RESPONSES_URL = 'https://api.openai.com/v1/responses';
export const DEFAULT_LLM_MODEL = 'gpt-5.5';

/**
 * A flat ESTIMATED price (USD per 1M tokens), no longer the default: calls are priced by their own model from
 * src/judge/pricing.ts (usageCostUsd). Kept for callers that pass it as an explicit LlmProviderOptions.pricing.
 */
export const DEFAULT_LLM_PRICING: Pricing = { inputPerMTok: 1.25, outputPerMTok: 10 };

export interface LlmProviderOptions {
  apiKey?: string;
  model?: string;
  /** Verified live: gpt-5.5 accepts none|low|medium|high|xhigh ('minimal' is rejected). Default 'none'. */
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh';
  pricing?: Pricing; // flat override; default: priced by the model (src/judge/pricing.ts)
  timeoutMs?: number; // default 30s
  fetch?: typeof fetch;
  url?: string;
}

const SYSTEM_PROMPT =
  'You are a senior motion designer directing UI animation. Given a scene and an event, choose one recipe per target element ' +
  'from the allowed options, an overall intensity, a stagger order, and estimate the probability (0..1) that adding motion would ' +
  'distract from something more important on screen. Also give your confidence (0..1) in the recipe choices. ' +
  'Prefer restraint in busy or calm scenes; match the brand tone. Respond only with the JSON object.';

export function buildLlmRequest(scene: Scene, event: MotionEvent, catalog: RecipeMeta[], model: string, effort: string) {
  const qs = buildQuestions(scene, event, catalog);
  const recipeEnum = qs.candidates.map((c) => c.value);
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [qname, elementId] of qs.recipeQuestions) {
    properties[qname] = { type: 'string', enum: recipeEnum, description: `Recipe for element ${elementId}` };
    required.push(qname);
  }
  properties.intensity = { type: 'string', enum: INTENSITIES };
  required.push('intensity');
  if (qs.hasStagger) {
    properties.stagger = { type: 'string', enum: STAGGERS };
    required.push('stagger');
  }
  properties.too_busy = { type: 'number', description: 'Probability 0..1 that motion would distract.' };
  properties.confidence = { type: 'number', description: 'Your confidence 0..1 in these choices.' };
  required.push('too_busy', 'confidence');

  const options =
    'Recipe options (same for every element):\n' +
    qs.candidates.map((c) => `- ${c.value}: ${c.description ?? ''}`).join('\n') +
    '\nIntensity: ' +
    INTENSITIES.map((i) => `${i} (${INTENSITY_DESCRIPTIONS[i]})`).join('; ') +
    (qs.hasStagger ? '\nStagger: ' + STAGGERS.map((s) => `${s} (${STAGGER_DESCRIPTIONS[s]})`).join('; ') : '');

  const body = {
    model,
    input: [
      { role: 'developer', content: SYSTEM_PROMPT },
      { role: 'user', content: `${qs.state}\n\n${options}` },
    ],
    text: {
      format: {
        type: 'json_schema',
        name: 'motion_decision',
        strict: true,
        schema: { type: 'object', additionalProperties: false, properties, required },
      },
    },
    reasoning: { effort },
    store: false,
  };
  return { body, qs };
}

/** Extract the output text from a Responses API payload (raw REST has no `output_text` convenience field). */
export function extractOutputText(json: any): string | undefined {
  if (typeof json?.output_text === 'string') return json.output_text;
  for (const item of json?.output ?? []) {
    if (item?.type !== 'message') continue;
    for (const c of item.content ?? []) if (c?.type === 'output_text' && typeof c.text === 'string') return c.text;
  }
  return undefined;
}

const clamp01 = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : d);

export class LlmProvider implements DecisionProvider {
  name = 'llm';
  constructor(readonly opts: LlmProviderOptions = {}) {}

  async decide(scene: Scene, event: MotionEvent, catalog: RecipeMeta[]): Promise<Decision> {
    const apiKey = this.opts.apiKey ?? process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY not set');
    const model = this.opts.model ?? process.env.LLM_MODEL ?? DEFAULT_LLM_MODEL;
    const { body, qs } = buildLlmRequest(scene, event, catalog, model, this.opts.reasoningEffort ?? 'none');
    const f = this.opts.fetch ?? fetch;
    const t0 = performance.now();
    const res = await f(this.opts.url ?? RESPONSES_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
    });
    const json: any = await res.json().catch(() => undefined);
    const latencyMs = performance.now() - t0;
    if (!res.ok) throw new Error(`Responses API ${res.status}: ${json?.error?.message ?? 'error'}`);
    const text = extractOutputText(json);
    if (!text) throw new Error('Responses API returned no output_text (refusal or empty)');
    const parsed = JSON.parse(text) as Record<string, unknown>;

    const recipeByElement: Record<string, string> = {};
    const probabilities: Record<string, OptionProb[]> = {};
    const allowed = new Set(qs.candidates.map((c) => c.value));
    for (const [qname, elementId] of qs.recipeQuestions) {
      const v = String(parsed[qname] ?? 'none');
      recipeByElement[elementId] = allowed.has(v) ? v : 'none';
      probabilities[qname] = [{ value: recipeByElement[elementId], probability: 1 }];
    }
    const intensity = ((INTENSITIES as string[]).includes(String(parsed.intensity)) ? parsed.intensity : 'moderate') as Intensity;
    probabilities.intensity = [{ value: intensity, probability: 1 }];
    let stagger: Stagger = 'none';
    if (qs.hasStagger) {
      stagger = ((STAGGERS as string[]).includes(String(parsed.stagger)) ? parsed.stagger : 'sequential') as Stagger;
      probabilities.stagger = [{ value: stagger, probability: 1 }];
    }
    return {
      eventId: event.id,
      recipeByElement,
      intensity,
      stagger,
      tooBusy: clamp01(parsed.too_busy, scene.density),
      confidence: clamp01(parsed.confidence, 1),
      probabilities,
      source: 'llm_escalation',
      latencyMs,
      inputTokens: json?.usage?.input_tokens,
      costUsd: this.opts.pricing ? costFromUsage(json?.usage, this.opts.pricing) : usageCostUsd(String(json?.model ?? model), json?.usage),
      raw: { model: json?.model, usage: json?.usage, output: parsed, state: qs.state },
    };
  }
}
