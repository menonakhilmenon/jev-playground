// Price constants in USD per 1M tokens. ESTIMATES ONLY — not verified against
// official price sheets; override via setPrice() or the per-call costPerM option.

export interface Price { inputPerM: number; outputPerM: number; estimate: true }

export const PRICES: Record<string, Price> = {
  // Decisions API: third-party reported $0.10 / 1M input, output free (ACTION_PLAN §2).
  'gpt-6-luna': { inputPerM: 0.1, outputPerM: 0, estimate: true },
  'gpt-5.5': { inputPerM: 5, outputPerM: 30, estimate: true },
  'gpt-5.4': { inputPerM: 2.5, outputPerM: 15, estimate: true },
  'gpt-5.4-mini': { inputPerM: 0.75, outputPerM: 4.5, estimate: true },
  'claude-sonnet-5-5': { inputPerM: 3, outputPerM: 15, estimate: true },
};

const FALLBACK: Price = { inputPerM: 5, outputPerM: 30, estimate: true };

export function setPrice(model: string, inputPerM: number, outputPerM: number): void {
  PRICES[model] = { inputPerM, outputPerM, estimate: true };
}

/** Looks up by exact id, then by longest known prefix (e.g. "gpt-5.5-2026-04-23" -> "gpt-5.5"). */
export function priceFor(model: string): Price {
  if (PRICES[model]) return PRICES[model];
  const key = Object.keys(PRICES)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return key ? PRICES[key] : FALLBACK;
}

export function estimateCost(model: string, inputTokens = 0, outputTokens = 0, override?: Partial<Price>): number {
  const p = { ...priceFor(model), ...override };
  return (inputTokens * p.inputPerM + outputTokens * p.outputPerM) / 1e6;
}
