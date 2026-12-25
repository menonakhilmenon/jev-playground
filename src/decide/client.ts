// Raw-fetch client for the OpenAI Decisions API (POST /v1/decisions).
// No SDK method exists for Node, so this is a thin typed wrapper around fetch.

import { usageCostUsd } from '../judge/pricing.js';

export const DECISIONS_URL = 'https://api.openai.com/v1/decisions';
export const DEFAULT_DECISIONS_MODEL = 'gpt-6-luna';

/** Reported (third-party) pricing: $0.10 per 1M input tokens, output free. A flat override (opts.pricing); by default a
 *  call is priced by its model from src/judge/pricing.ts (usageCostUsd), which has the same rate for gpt-6-luna. */
export const DEFAULT_DECISIONS_PRICING: Pricing = { inputPerMTok: 0.1, outputPerMTok: 0 };

export interface Pricing {
  inputPerMTok: number;
  outputPerMTok: number;
}

// ---------- Request types ----------
export interface ChoiceOption { value: string; description?: string }
export interface ScoreLevel { label: string; description?: string }

export type DecisionQuestion =
  | { type: 'choice'; name: string; instructions: string; choices: ChoiceOption[] }
  | { type: 'score'; name: string; instructions: string; levels: ScoreLevel[] }
  | { type: 'predicate'; name: string; instructions: string };

export type ContentPart =
  | { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string }
  | { type: 'input_json'; data: unknown }; // verified live: field is `data` (not `json`)

export interface MessageItem {
  role: 'user' | 'developer' | 'system';
  content: string | ContentPart[];
}

/** Image passed to callDecisions; Buffers are converted to base64 data URLs. */
export interface ImageInput {
  data: Buffer | Uint8Array | string; // string = already a URL / data URL
  mimeType?: string; // default image/png
}

export interface DecisionsRequest {
  model?: string;
  input: string | MessageItem[];
  questions: DecisionQuestion[];
  prompt_cache_key?: string;
  /** Convenience: images appended as input_image parts to a single user message. */
  images?: ImageInput[];
}

// ---------- Response types ----------
export interface ChoiceAnswer {
  type: 'choice';
  name: string;
  choice: string;
  confidence: number;
  probabilities: { value: string; probability: number }[];
}
export interface ScoreAnswer {
  type: 'score';
  name: string;
  score: number; // 0..1 normalized
  confidence: number;
  probabilities: { value: number; label: string; probability: number }[];
}
export interface PredicateAnswer { type: 'predicate'; name: string; probability: number }
export interface RefusalAnswer { type: 'refusal'; name: string }
export type DecisionAnswer = ChoiceAnswer | ScoreAnswer | PredicateAnswer | RefusalAnswer;

export interface DecisionsUsage {
  input_tokens: number;
  output_tokens?: number;
  total_tokens?: number;
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  [k: string]: unknown;
}

export interface DecisionsResult {
  model: string;
  answers: DecisionAnswer[];
  /** answers keyed by question name */
  byName: Record<string, DecisionAnswer>;
  usage: DecisionsUsage;
  latencyMs: number;
  costUsd: number;
  attempts: number;
  raw: unknown;
}

export interface CallOptions {
  apiKey?: string;
  model?: string;
  url?: string;
  timeoutMs?: number; // per attempt, default 10s
  maxRetries?: number; // on 429/5xx/network, default 2
  backoffMs?: number; // base backoff, default 250ms (exponential + jitter)
  pricing?: Pricing;
  fetch?: typeof fetch;
}

export class DecisionsApiError extends Error {
  constructor(message: string, readonly status?: number, readonly body?: unknown) {
    super(message);
    this.name = 'DecisionsApiError';
  }
}

export function toDataUrl(img: ImageInput): string {
  if (typeof img.data === 'string') return img.data;
  const b64 = Buffer.from(img.data).toString('base64');
  return `data:${img.mimeType ?? 'image/png'};base64,${b64}`;
}

export function buildBody(req: DecisionsRequest, model: string): Record<string, unknown> {
  let input: string | MessageItem[] = req.input;
  if (req.images && req.images.length) {
    const parts: ContentPart[] = [];
    if (typeof input === 'string') {
      parts.push({ type: 'input_text', text: input });
      input = [];
    }
    for (const img of req.images) parts.push({ type: 'input_image', image_url: toDataUrl(img) });
    input = [...input, { role: 'user', content: parts }];
  }
  const body: Record<string, unknown> = { model: req.model ?? model, input, questions: req.questions };
  if (req.prompt_cache_key) body.prompt_cache_key = req.prompt_cache_key.slice(0, 64);
  return body;
}

export function costFromUsage(usage: { input_tokens?: number; output_tokens?: number } | undefined, pricing: Pricing): number {
  if (!usage) return 0;
  return ((usage.input_tokens ?? 0) * pricing.inputPerMTok + (usage.output_tokens ?? 0) * pricing.outputPerMTok) / 1e6;
}

/** Normalize one raw answer object. Infers type when the `type` field is missing. */
export function parseAnswer(a: any): DecisionAnswer {
  if (!a || typeof a !== 'object' || typeof a.name !== 'string') {
    throw new DecisionsApiError('Malformed answer', undefined, a);
  }
  const type: string | undefined =
    a.type ??
    (typeof a.choice === 'string' ? 'choice' : typeof a.score === 'number' ? 'score' : typeof a.probability === 'number' ? 'predicate' : 'refusal');
  switch (type) {
    case 'choice':
      return {
        type: 'choice',
        name: a.name,
        choice: String(a.choice),
        confidence: Number(a.confidence ?? 0),
        probabilities: Array.isArray(a.probabilities)
          ? a.probabilities.map((p: any) => ({ value: String(p.value), probability: Number(p.probability) }))
          : [],
      };
    case 'score':
      return {
        type: 'score',
        name: a.name,
        score: Number(a.score),
        confidence: Number(a.confidence ?? 0),
        probabilities: Array.isArray(a.probabilities)
          ? a.probabilities.map((p: any) => ({ value: Number(p.value), label: String(p.label), probability: Number(p.probability) }))
          : [],
      };
    case 'predicate':
      return { type: 'predicate', name: a.name, probability: Number(a.probability) };
    default:
      return { type: 'refusal', name: a.name };
  }
}

export function parseResponse(json: any): { model: string; answers: DecisionAnswer[]; usage: DecisionsUsage } {
  if (!json || !Array.isArray(json.answers)) throw new DecisionsApiError('Response missing answers[]', undefined, json);
  return {
    model: String(json.model ?? ''),
    answers: json.answers.map(parseAnswer),
    usage: (json.usage ?? { input_tokens: 0 }) as DecisionsUsage,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function callDecisions(req: DecisionsRequest, opts: CallOptions = {}): Promise<DecisionsResult> {
  const apiKey = opts.apiKey ?? process.env.OPENAI_API_KEY;
  if (!apiKey) throw new DecisionsApiError('OPENAI_API_KEY not set');
  const model = opts.model ?? process.env.DECISIONS_MODEL ?? DEFAULT_DECISIONS_MODEL;
  const f = opts.fetch ?? fetch;
  const maxRetries = opts.maxRetries ?? 2;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const backoff = opts.backoffMs ?? 250;
  const body = JSON.stringify(buildBody(req, model));

  const t0 = performance.now();
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) await sleep(backoff * 2 ** (attempt - 1) * (1 + Math.random() * 0.25));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await f(opts.url ?? DECISIONS_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let json: any;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = text;
      }
      if (!res.ok) {
        const msg = json?.error?.message ?? `HTTP ${res.status}`;
        const err = new DecisionsApiError(`Decisions API ${res.status}: ${msg}`, res.status, json);
        if (res.status === 429 || res.status >= 500) {
          lastErr = err;
          continue;
        }
        throw err;
      }
      const parsed = parseResponse(json);
      const latencyMs = performance.now() - t0;
      const byName: Record<string, DecisionAnswer> = {};
      for (const a of parsed.answers) byName[a.name] = a;
      return {
        ...parsed,
        byName,
        latencyMs,
        costUsd: opts.pricing ? costFromUsage(parsed.usage, opts.pricing) : usageCostUsd(parsed.model || model, parsed.usage),
        attempts: attempt + 1,
        raw: json,
      };
    } catch (e) {
      if (e instanceof DecisionsApiError && e.status !== undefined && e.status !== 429 && e.status < 500) throw e;
      if (e instanceof DecisionsApiError && e.status === undefined) throw e; // parse errors: don't retry
      lastErr = e; // network error / abort / retryable
    } finally {
      clearTimeout(timer);
    }
  }
  if (lastErr instanceof Error && lastErr.name === 'AbortError') {
    throw new DecisionsApiError(`Decisions API timed out after ${timeoutMs}ms (${maxRetries + 1} attempts)`);
  }
  throw lastErr instanceof Error ? lastErr : new DecisionsApiError(String(lastErr));
}
