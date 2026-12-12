# Motion Arbiter

A fast decision model (OpenAI Decisions API, `gpt-6-luna`) picks how every UI element should move. Plain code turns those picks into keyframes, and an LLM/VLM judge scores the result in the background. The judge's scores feed back into future decisions.

See `ACTION_PLAN.md` for the design and `reports/` for the background research.

## Layout

| Path | Layer | What it does |
|---|---|---|
| `src/types.ts` | — | Shared contracts used by every module |
| `src/engine/` | System 0 | Recipe catalog, keyframe compiler, trace sampler, SVG frame and contact-sheet renderer |
| `src/decide/` | System 1 | Decisions API provider, rules and LLM-only baselines, confidence router |
| `src/judge/` | Eval | Tier 1 code checks, Tier 2 Decisions-API image predicates, Tier 3 VLM rubric judge |
| `src/data/` | Test data | Seeded scene and event generator |
| `src/learn/` | Learner | Contextual bandit and threshold tuner |
| `src/app/` | Demo | Browser dashboard (Vite) |
| `src/server/` | Glue | HTTP API the dashboard calls |

## Setup

```bash
npm install
export OPENAI_API_KEY=...        # required
npm test
```
