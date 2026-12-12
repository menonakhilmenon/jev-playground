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
export OPENAI_API_KEY=...        # or put it in .env (the server and bench load it); without it only "rules" mode works
npm test                         # unit tests, no network
npx tsc --noEmit                 # typecheck
```

## Run the demo

One process (API + built dashboard on the same port):

```bash
npx vite build                   # builds the dashboard into dist/app
npm run server                   # http://localhost:8787  (PORT=... to change)
```

Or with hot reload while editing the dashboard (two terminals):

```bash
npm run server                   # API on :8787
npm run dev                      # dashboard on http://localhost:5173, proxies /api to :8787
```

Open the dashboard and click elements or the event toolbar. Modes: **Decisions** (System 1, escalates to the LLM when
confidence < tau, bandit may override), **Rules** (System 0 only), **LLM** (gpt-5.5 only). "Kill System 2" turns off
escalation and the Tier 3 judge. "Fast-forward" runs 200 simulated events offline (no API calls) so the learning charts
animate. Append `?mock=1` to the dashboard URL to run with in-browser fake data and no server.

Server API (contract in `src/app/api.ts`):

| Route | What it does |
|---|---|
| `GET /api/scenes` | 6 fixed demo scenes, one per template |
| `POST /api/run` | `{sceneId, eventKind?, targetIds?, mode, system2, reducedMotion?}` -> decision + plan (returns as soon as the plan exists) |
| `GET /api/stream` | SSE: `judge` `{planId, judge}` when the judge finishes, `metrics` after every judged run / fast-forward batch |
| `POST /api/fastforward` | `{steps}` -> starts the offline simulation, streams `metrics` with `fastForward` progress |
| `GET /api/compare` | per-mode P50 latency / cost per 1k / mean reward from live runs, falling back to `out/bench-results.json` |
| `GET /api/health` | key present, SSE clients, bandit contexts, current taus |

Learner state (bandit arms + per-event-kind tau) is saved to `out/state.json` after each judged run and reloaded on
start; delete the file to reset. Live charts show decisions-mode runs only (the learning loop); rules/LLM runs feed the
compare table, latency KPIs and the cost counter. Fast-forward uses its own throwaway bandit/tau and never touches the
live learners; while it runs the stream carries simulation metrics, and the next live run switches back.

## Benchmark

```bash
npm run bench -- --limit 10 --tier3-sample 2   # sanity check (~$0.20)
npm run bench                                   # 100 cases x 4 modes, Tier 3 on 10 cases per mode (~$1)
npm run bench -- --scenarios                    # 33 gold-labelled scenarios, adds gold agreement
npm run bench -- --dry-run                      # print the cost estimate only
```

Flags: `--modes rules,decisions,decisions+escalation,llm`, `--concurrency 4`, `--budget 5` (refuses to start above it
unless `--yes`). Results go to `out/bench-results.json` and `out/bench-results.md`.

## Results

Full tables and method: [`docs/bench-results.md`](docs/bench-results.md). Headline, 100-case benchmark (Tier 1 + Tier 2
reward on every case, Tier 3 on 10 cases per mode; costs are estimates from token usage x price constants):

| Mode | P50 / P95 latency | Cost / 1k decisions | Reward (T1+T2) | T3 rubric (n=10) | Gold agreement (33 scenarios) |
|---|---|---|---|---|---|
| Rules only (System 0) | <0.1 ms / <0.1 ms | $0 | 0.91 | 4.06 | 76% |
| Decisions API (System 1) | 294 ms / 503 ms | $0.11 | 0.91 | 3.86 | 79% |
| Decisions + LLM escalation (tau 0.6, 28% escalated) | 316 ms / 1860 ms | $0.56 | 0.92 | 3.92 | 85% |
| LLM only (gpt-5.5) | 1013 ms / 1386 ms | $1.29 | 0.93 | 4.18 | 82% |

Reading: System 1 decides in ~0.3 s at about 1/12 the cost of the LLM. With escalation it keeps the 0.3 s median, gets
the best gold agreement, and costs under half as much as LLM-only. Reward differences between modes are small (0.91 to
0.93): the hand-written rules target the same catalog the judge checks, and a 10-case Tier 3 sample is too small to rank
the modes. LLM decision cost uses the `$1.25/$10` per 1M estimate in `src/decide/llm-provider.ts`. The judge's
`src/judge/pricing.ts` assumes `$5/$30` for the same model, which would make LLM-only about 4x dearer.
