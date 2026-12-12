# Decisions API probe (2026-12-12T13:00:44.792Z)

Model `gpt-6-luna`, 41 live calls, 32477 input tokens (~$0.00325 at $0.10/1M).

## Option-order sensitivity
Each state: canonical order once, then 5 random shuffles of every choice question. TV = total-variation distance to the canonical distribution.

| State | Question | #opts | Canonical top (p) | Argmax agreement | Max Δ p(canonical top) | Mean TV | Max TV |
|---|---|---|---|---|---|---|---|
| playful checkout click | recipe__pay | 12 | press (0.98) | 100% | 0.26 | 0.146 | 0.26 |
| playful checkout click | intensity | 3 | moderate (0.96) | 100% | 0 | 0 | 0 |
| professional dense dashboard notify | recipe__alert | 13 | slide_down (0.54) | 100% | 0.44 | 0.346 | 0.45 |
| professional dense dashboard notify | recipe__kpi | 13 | none (0.99) | 100% | 0.09 | 0.042 | 0.1 |
| professional dense dashboard notify | stagger | 3 | none (0.85) | 80% | 0.74 | 0.358 | 0.74 |
| professional dense dashboard notify | intensity | 3 | moderate (0.79) | 100% | 0 | 0 | 0 |
| calm mobile card hover (ambiguous) | recipe__article | 12 | lift (0.96) | 100% | 0.17 | 0.06 | 0.19 |
| calm mobile card hover (ambiguous) | intensity | 3 | subtle (0.99) | 100% | 0 | 0 | 0 |

Noise floor (10 identical requests): recipe TV vs first = [0, 0, 0, 0, 0, 0, 0, 0, 0], argmax stable: true.

## Latency (client-side wall time, ms)

| Set | n | P50 | P95 | min | max |
|---|---|---|---|---|---|
| all | 41 | 305 | 384 | 136 | 531 |
| order | 18 | 315 | 531 | 264 | 531 |
| cold | 12 | 277 | 360 | 136 | 360 |
| repeatSameKey | 10 | 291 | 351 | 271 | 351 |

Server prompt cache on identical repeats with same prompt_cache_key: cached_tokens = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] of 673 input tokens.
Local LRU hit: P50 0.017 ms, P95 0.036 ms.
