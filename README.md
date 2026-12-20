# Motion Arbiter

Type a prompt ("Sit down, then stand up and wave") and a 3D mannequin acts it out. An LLM splits the prompt into beats,
a fast decision model (OpenAI Decisions API, `gpt-6-luna`) picks a pose for every body part on every beat in one call,
and plain code turns those picks into joint keyframes with physical constraints. A judge scores the clip in the
background (code physics checks, image predicates on a rendered contact sheet, a VLM rubric), and its per-beat scores
feed a bandit that re-ranks future pose picks and a tuner that sets when to escalate low-confidence beats to the LLM.

The same System 0/1/2 design was first built for UI motion (which recipe each UI element should animate with); that
version is kept below as a secondary demo. See `ACTION_PLAN.md` for the design and `reports/` for the research.

## Humanoid pipeline

```
prompt -> beat plan (System 2: gpt-5.5, or rules)                                    src/humanoid/direct/planner.ts
       -> per-beat pose picks: head/spine/arms/legs/root/tempo/easing/hold          src/humanoid/direct/decisions.ts
          (System 1: one Decisions API call; beats with confidence < tau go to the LLM; bandit may override)
       -> joint keyframes, grounding, level-change transitions, collision guards     src/humanoid/compile.ts, sample.ts
          (System 0, deterministic)
       -> Three.js mannequin (browser) / headless Chrome contact sheet (server)      src/humanoid/rig.ts, capture.ts
       -> judge: Tier 1 physics checks on a 30 samples/s trace, Tier 2 Decisions    src/humanoid/judge/
          image predicates (incl. "shows beat i"), Tier 3 gpt-5.5 rubric + critique
       -> learn: bandit per (emotion, body part, verb), escalation threshold tau    src/server/humanoid*.ts, src/learn/
```

| Path | What it does |
|---|---|
| `src/humanoid/types.ts` | Shared contracts: beats, per-part pose decisions, keyframe clips, traces, judge results |
| `src/humanoid/` | Engine: skeleton + FK, 68-pose library, keyframe compiler, sampler, Three.js rig, headless capturer |
| `src/humanoid/direct/` | Planners (LLM, rules), Decisions API director, LLM director, rules baseline, per-beat router, gold scoring |
| `src/humanoid/judge/` | Tier 1 checks, stick-figure fallback sheets, Tier 2 predicates, Tier 3 rubric, per-beat reward |
| `src/server/humanoid.ts` | `/api/humanoid/*` routes: run, async judge/learn, SSE, compare, learner persistence |
| `src/app/humanoid/` | Demo page: 3D viewport, beat timeline, per-beat decisions with probabilities, judge lane |
| `data/humanoid-prompts.json` | 43 gold-labelled prompts (greetings, emotions, sports, everyday, multi-beat, tricky) |

### Run the demo

```bash
npm install
export OPENAI_API_KEY=...        # or put it in .env; without it only "rules" mode works and the judge runs Tier 1 only
npx vite build                   # builds dist/app (humanoid page, UI-motion dashboard, render page for the capturer)
npm run server                   # http://localhost:8787 -> redirects to /humanoid.html  (PORT=... to change)
```

`npm run dev` (second terminal) serves the page with hot reload at http://localhost:5173/humanoid.html and proxies `/api` to :8787. Append `?mock=1`
to run the page with in-browser fake data and no server.

Pick a preset or type a prompt. Optionally choose a **🎞 Video** (or drop one on the viewport): the motion then follows the person in it, tracked in your browser (see `docs/video-guided.md`, "Using it in the UI"). Modes: **Decisions** (LLM plan, one Decisions API call, beats under tau escalate to
gpt-5.5, the bandit may override a part), **Rules** (rules planner + rules director, no network), **LLM** (gpt-5.5
plans and directs). "Kill System 2" switches to the rules planner, turns off escalation and skips Tier 3. The clip plays
as soon as it compiles (about 1-1.5 s in Decisions mode); the judge arrives a few seconds later on the stream.

The first judged run starts one headless Chrome (Playwright, `channel: 'chrome'`) and keeps it warm; each 3x3 contact
sheet then takes about 0.4 s. If Chrome cannot start, the judge falls back to stick-figure sheets (`sheetSource` in the
judge message). Sheets the judge saw are saved to `out/humanoid/sheets/<clipId>.png` and served at
`/api/humanoid/sheet/<clipId>.png`.

| Route | What it does |
|---|---|
| `GET /api/humanoid/presets` | `{prompts}`: 12 demo prompts from the dataset |
| `POST /api/humanoid/run` | `{prompt, mode, system2}` -> `HumanoidRun & {tau}` (returns once the clip is compiled) |
| `GET /api/stream` | SSE: `hjudge` `{clipId, judge}` (Tier 1-3, `perBeat`, `critique`), then `hmetrics` |
| `GET /api/humanoid/compare` | per-mode P50 latency / cost per 1k prompts / mean reward / gold agreement from live runs, falling back to `out/humanoid-bench.json` |
| `GET /api/humanoid/metrics` | current `hmetrics` snapshot |
| `POST /api/humanoid/video` | MediaPipe landmarks tracked in the page (never the video) -> A+L clip, or Bhd+L with key-frame crops (`docs/video-guided.md`, "Using it in the UI") |
| `GET /api/humanoid/mp/<file>` | MediaPipe wasm + pose model for the page's tracker, served locally (whitelisted names) |

Contract: `src/app/humanoid/api.ts`. Learner state is saved to `out/humanoid-state.json` (separate from the UI-motion
`out/state.json`); delete it to reset. Bandit context per beat and body part is `emotion|part|verb` (verb = first
non-adverb word of the beat phrase, stemmed: "slowly bows" -> `bow`); its prior is System 1's `b{i}__{part}`
distribution and its reward is the judge's per-beat score. Tau has one global context (initial 0.5); beat confidence
counts only the pose and root slots (`POSE_SLOTS`), which escalates about a quarter of beats instead of half.
Reward / escalation / agreement charts follow Decisions-mode runs; every mode feeds latency, cost and the compare table.

### Benchmark

```bash
npm run bench:humanoid -- --limit 8 --tier3-sample 2   # sanity check (~$0.20)
npm run bench:humanoid                                  # 43 prompts x 4 modes, Tier 3 on 8 prompts per mode (~$1)
npm run bench:humanoid -- --dry-run                     # cost estimate only
npx tsx scripts/humanoid-tier1-audit.ts                 # Tier 1 over every prompt, no network
```

Flags: `--modes rules,decisions,decisions+escalation,llm`, `--concurrency 4`, `--budget 4` (refuses to start above it
unless `--yes`), `--no-capture` (stick-figure sheets). The LLM plan is made once per prompt and shared by the three
LLM-planned modes, and escalation reuses the Decisions answer, so the modes differ only in the director. Writes
`out/humanoid-bench.{json,md}` and copies the markdown to `docs/humanoid-bench.md`.

### Results

Full tables, per-check pass rates and per-prompt results: [`docs/humanoid-bench.md`](docs/humanoid-bench.md).
43 prompts x 4 modes; Tier 1 + Tier 2 on every clip (real 3D contact sheets), Tier 3 on the same 8 prompts per mode.
Latency includes the planner (the LLM plan, ~1 s, is shared by the three LLM-planned modes); costs are estimates from
token usage x price constants, judge excluded.

| Mode | Plan + decide P50 / P95 | Decide only P50 | Cost / prompt | Gold hit rate (fully correct) | Hard-fail rate | Tier 2 per-beat adherence | Reward (T1+T2) | T3 rubric (n=8) |
|---|---|---|---|---|---|---|---|---|
| Rules (System 0) | <1 ms / <1 ms | <1 ms | $0 | 99% (42/43) | 0% | 0.89 | 0.89 | 3.35 |
| Decisions API (System 1) | 1345 / 1942 ms | 320 ms | $0.0011 | 97% (41/43) | 0% | 0.75 | 0.88 | 3.47 |
| Decisions + LLM escalation (tau 0.5, 25% of beats) | 1457 / 3349 ms | 339 ms | $0.0021 | 100% (43/43) | 0% | 0.77 | 0.88 | 3.45 |
| LLM only (gpt-5.5) | 2355 / 3690 ms | 1270 ms | $0.0043 | 100% (43/43) | 0% | 0.84 | 0.87 | 3.75 |

Reading: System 1 picks a whole multi-beat performance in ~0.3 s, and the mode costs about a quarter of LLM-only per prompt; with
escalation (a quarter of beats) it matches the LLM on gold picks at half the cost and keeps the ~0.34 s median. The
reward is flat across modes (0.87-0.89) because Tier 1 is dominated by soft engine issues every mode shares (foot
sliding, wave/kick smoothness). The Tier 2 "shows beat i" predicate favours the LLM director (0.84) over System 1
(0.75-0.77); rules score 0.89 partly because they are graded against their own, simpler beat plan. Tier 3 on 8 prompts
is too small to rank the modes. Engine fixes made for this run: per-sample grounding in the sampler, a seated-tuck
transition for sitting down/getting up, and collision guards for arm overshoot and arm paths took the Tier 1 hard-fail
rate over 262 compiled clips (43 rules + 215 recorded director outputs + 4 demos) from 10.3% to 0%
(`floor_penetration` 90.5% -> 100%, `limb_through_body` 99.2% -> 100%, `feet_grounded` 68.3% -> 87.4%).

## UI-motion version (secondary)

The original demo: a fast decision model picks how every UI element should move, code compiles the picks to
keyframes, and the same three-tier judge scores the result. Dashboard at http://localhost:8787/index.html.

### Layout

| Path | Layer | What it does |
|---|---|---|
| `src/types.ts` | — | Shared contracts used by every module |
| `src/engine/` | System 0 | Recipe catalog, keyframe compiler, trace sampler, SVG frame and contact-sheet renderer |
| `src/decide/` | System 1 | Decisions API provider, rules and LLM-only baselines, confidence router |
| `src/judge/` | Eval | Tier 1 code checks, Tier 2 Decisions-API image predicates, Tier 3 VLM rubric judge |
| `src/data/` | Test data | Seeded scene and event generator |
| `src/learn/` | Learner | Contextual bandit and threshold tuner |
| `src/app/` | Demo | Browser dashboard (Vite): `index.html` (UI motion) and `humanoid.html` |
| `src/server/` | Glue | HTTP API the dashboard calls |

### Setup

```bash
npm install
export OPENAI_API_KEY=...        # or put it in .env (the server and bench load it); without it only "rules" mode works
npm test                         # unit tests, no network
npx tsc --noEmit                 # typecheck
```

### Run the demo

One process (API + built dashboard on the same port):

```bash
npx vite build                   # builds the dashboard into dist/app
npm run server                   # dashboard at http://localhost:8787/index.html  (PORT=... to change)
```

Or with hot reload while editing the dashboard (two terminals):

```bash
npm run server                   # API on :8787
npm run dev                      # dashboard on http://localhost:5173/index.html, proxies /api to :8787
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

### Benchmark

```bash
npm run bench -- --limit 10 --tier3-sample 2   # sanity check (~$0.20)
npm run bench                                   # 100 cases x 4 modes, Tier 3 on 10 cases per mode (~$1)
npm run bench -- --scenarios                    # 33 gold-labelled scenarios, adds gold agreement
npm run bench -- --dry-run                      # print the cost estimate only
```

Flags: `--modes rules,decisions,decisions+escalation,llm`, `--concurrency 4`, `--budget 5` (refuses to start above it
unless `--yes`). Results go to `out/bench-results.json` and `out/bench-results.md`.

### Results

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
