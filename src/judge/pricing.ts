// Price constants in USD per 1M tokens. ESTIMATES ONLY — not verified against
// official price sheets; override via setPrice() or the per-call costPerM option.
//
// Every API call is priced by its own model from the usage the API returns (usageCostUsd): the Responses calls
// (script writer, escalation, judges) and the Decisions calls alike. Cached input tokens
// (usage.input_tokens_details.cached_tokens) are billed at cachedInputPerM when the model has one.

export interface Price {
  inputPerM: number;
  outputPerM: number;
  /** Rate for the cached part of the input (usage.input_tokens_details.cached_tokens); absent = the input rate. */
  cachedInputPerM?: number;
  estimate: true;
  /** Set when no list price is known and the rate is an assumption (logged once on first use). */
  assumed?: string;
}

export const PRICES: Record<string, Price> = {
  // Decisions API: third-party reported $0.10 / 1M input, output free (ACTION_PLAN §2). No cached rate known: the
  // cached part is billed at the input rate. The Responses calls on gpt-6-luna (the fast script writer, the judge's
  // luna Tier 3) use the same table entry.
  'gpt-6-luna': { inputPerM: 0.1, outputPerM: 0, estimate: true },
  // gpt-5 family: cached input at 10% of the input rate (OpenAI's usual discount for this family; estimate).
  'gpt-5.5': { inputPerM: 5, outputPerM: 30, cachedInputPerM: 0.5, estimate: true },
  'gpt-5.4': { inputPerM: 2.5, outputPerM: 15, cachedInputPerM: 0.25, estimate: true },
  'gpt-5.4-mini': { inputPerM: 0.75, outputPerM: 4.5, cachedInputPerM: 0.075, estimate: true },
  // No list price in the code or the docs: priced as gpt-5.5 (the old FALLBACK it already fell to), made explicit.
  'gpt-6.3-astra': { inputPerM: 5, outputPerM: 30, cachedInputPerM: 0.5, estimate: true, assumed: 'no list price known; priced as gpt-5.5' },
  'claude-sonnet-5-5': { inputPerM: 3, outputPerM: 15, estimate: true },
};

const FALLBACK: Price = { inputPerM: 5, outputPerM: 30, estimate: true, assumed: 'model not in src/judge/pricing.ts; priced at the 5 / 30 fallback' };

export function setPrice(model: string, inputPerM: number, outputPerM: number, cachedInputPerM?: number): void {
  PRICES[model] = { inputPerM, outputPerM, ...(cachedInputPerM !== undefined ? { cachedInputPerM } : {}), estimate: true };
}

const warned = new Set<string>();
function warnAssumed(model: string, p: Price): void {
  if (!p.assumed || warned.has(model) || process.env.VITEST) return;
  warned.add(model);
  console.warn(`[pricing] ${model}: ${p.assumed} (${p.inputPerM} / ${p.outputPerM} per 1M tokens)`);
}

/** Looks up by exact id, then by longest known prefix (e.g. "gpt-5.5-2026-04-23" -> "gpt-5.5"). */
export function priceFor(model: string): Price {
  let p = PRICES[model];
  if (!p) {
    const key = Object.keys(PRICES)
      .filter((k) => model.startsWith(k))
      .sort((a, b) => b.length - a.length)[0];
    p = key ? PRICES[key] : FALLBACK;
  }
  warnAssumed(model, p);
  return p;
}

export function estimateCost(model: string, inputTokens = 0, outputTokens = 0, override?: Partial<Price>, cachedTokens = 0): number {
  const p = { ...priceFor(model), ...override };
  const cached = Math.min(Math.max(0, cachedTokens), inputTokens);
  const cachedRate = p.cachedInputPerM ?? p.inputPerM;
  return ((inputTokens - cached) * p.inputPerM + cached * cachedRate + outputTokens * p.outputPerM) / 1e6;
}

/** Usage as the OpenAI APIs return it (Responses: input/output_tokens + details; chat-style prompt/completion tokens too). */
export interface ApiUsage {
  input_tokens?: number;
  output_tokens?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
  prompt_tokens_details?: { cached_tokens?: number };
}

/** Cost of one call from the usage the API returned, priced by the call's own model (cached input at its cached rate). */
export function usageCostUsd(model: string, usage: ApiUsage | undefined): number {
  if (!usage) return 0;
  const inTok = usage.input_tokens ?? usage.prompt_tokens ?? 0;
  const outTok = usage.output_tokens ?? usage.completion_tokens ?? 0;
  const cached = usage.input_tokens_details?.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
  return estimateCost(model, inTok, outTok, undefined, cached);
}
