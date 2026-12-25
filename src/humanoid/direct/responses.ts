// Thin OpenAI Responses API helper (strict json_schema output) shared by the planner and LLM director.
import { costFromUsage, type Pricing } from '../../decide/client.js';
import { DEFAULT_LLM_MODEL, extractOutputText, RESPONSES_URL } from '../../decide/llm-provider.js';
import { usageCostUsd } from '../../judge/pricing.js';

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh';

export interface ResponsesOptions {
  apiKey?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort; // default 'none'
  pricing?: Pricing; // flat override; default: priced by the call's own model (src/judge/pricing.ts, estimate)
  timeoutMs?: number; // default 30s
  fetch?: typeof fetch;
  url?: string;
}

export interface JsonCallResult<T> {
  parsed: T;
  latencyMs: number;
  costUsd: number;
  inputTokens?: number;
  model?: string;
  usage?: unknown;
}

export interface JsonCallRequest {
  developer: string;
  user: string;
  schemaName: string;
  schema: Record<string, unknown>;
  /** Optional PNG images appended to the user message (vision models; the self-correct script level). */
  images?: Buffer[];
}

export function buildResponsesBody(req: JsonCallRequest, model: string, effort: ReasoningEffort) {
  return {
    model,
    input: [
      { role: 'developer', content: req.developer },
      { role: 'user', content: req.images?.length ? [{ type: 'input_text', text: req.user }, ...req.images.map((png) => ({ type: 'input_image', image_url: `data:image/png;base64,${png.toString('base64')}` }))] : req.user },
    ],
    text: { format: { type: 'json_schema', name: req.schemaName, strict: true, schema: req.schema } },
    reasoning: { effort },
    store: false,
  };
}

export async function callResponsesJson<T>(req: JsonCallRequest, opts: ResponsesOptions = {}, modelEnv = 'LLM_MODEL'): Promise<JsonCallResult<T>> {
  const apiKey = opts.apiKey ?? process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not set');
  const model = opts.model ?? process.env[modelEnv] ?? DEFAULT_LLM_MODEL;
  const body = buildResponsesBody(req, model, opts.reasoningEffort ?? 'none');
  const f = opts.fetch ?? fetch;
  const t0 = performance.now();
  const res = await f(opts.url ?? RESPONSES_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
  });
  const json: any = await res.json().catch(() => undefined);
  const latencyMs = performance.now() - t0;
  if (!res.ok) throw new Error(`Responses API ${res.status}: ${json?.error?.message ?? 'error'}`);
  const text = extractOutputText(json);
  if (!text) throw new Error('Responses API returned no output_text (refusal or empty)');
  return {
    parsed: JSON.parse(text) as T,
    latencyMs,
    costUsd: opts.pricing ? costFromUsage(json?.usage, opts.pricing) : usageCostUsd(String(json?.model ?? model), json?.usage),
    inputTokens: json?.usage?.input_tokens,
    model: json?.model,
    usage: json?.usage,
  };
}
