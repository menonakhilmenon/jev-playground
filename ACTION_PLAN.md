# Action plan: decision-driven animation with OpenAI Decisions API + LLM judge

Working name: **Motion Arbiter** — a fast decision model directs animation, a slow LLM judges it, and the system gets better while you watch.

Background research: `reports/Decision models for animation.md`.

---

## 1. The pitch (one sentence)

> OpenAI's Decisions API picks *how* every element should move in ~150 ms from a menu of motion recipes; deterministic code turns that into keyframes; an LLM/VLM judge reviews the result in the background and its scores re-tune the decisions — fast decisions, slow judgment, visible on screen.

System 0/1/2 framing for the pitch (say it's our own mapping):

| Layer | What it is | Speed | Owns |
|---|---|---|---|
| **System 0** | Plain code: guardrails, router, keyframe compiler, motion checks | <1 ms | Math, hard limits, who-decides |
| **System 1** | OpenAI Decisions API (`gpt-6-luna`) | ~150 ms (vendor claim) | Picking recipes, intensity, quick "does this look broken?" on a frame |
| **System 2** | Full LLM/VLM judge (Claude / GPT) | seconds | Taste, intent-match, critique, setup |

**Why Decisions API over Jev:** it accepts **images**, so System 1 can also do a cheap visual sanity check on rendered frames (`predicate`: "Is any element clipped or overlapping text?"). That gives a three-tier eval: code checks → Decisions visual predicate → full LLM judge. Up to 400 questions per request also means one call can decide every element of a scene.

---

## 2. Day-0 checks (do these first — 1 hour, blocks everything)

Sources disagree on several API details. Verify before building on them:

- [ ] **Access:** confirm your key can call `POST https://api.openai.com/v1/decisions` (reported as public beta since 2026-10-06; another source says limited preview). If it fails → fallback in §8.
- [ ] **SDK:** only the Go SDK method (`client.Decisions.New`) is documented. Plan to use **raw `fetch`** from Node/Python; don't depend on `client.decisions`.
- [ ] **Images:** test both a base64 data URL and a hosted URL in `input_image.image_url` (sources conflict). Assume base64.
- [ ] **Roles:** test whether `developer`/`system` messages are accepted; if not, put instructions in each question's `instructions` and pass state as a plain string.
- [ ] **Latency & cost:** fire 50 requests, record P50/P95 and `usage`. Pricing ($0.10 / 1M input, free output) is third-party reported only.
- [ ] **Order sensitivity:** run the same choice question with options shuffled 5×; note how much probabilities move. If a lot, fix option order everywhere.

Minimal smoke-test request:

```json
POST /v1/decisions
{
  "model": "gpt-6-luna",
  "input": "{\"event\":\"button_click\",\"element\":\"cta\",\"brand_tone\":\"playful\",\"screen_busy\":0.2}",
  "questions": [
    {
      "type": "choice",
      "name": "recipe",
      "instructions": "Pick the motion recipe that best fits this UI event and brand tone.",
      "choices": [
        {"value": "spring_pop",  "description": "Quick scale up with overshoot, settles"},
        {"value": "soft_fade",   "description": "Opacity + 4px rise, ease-out"},
        {"value": "wiggle",      "description": "Small rotational shake, playful"},
        {"value": "none",        "description": "No animation"}
      ]
    },
    {
      "type": "score",
      "name": "intensity",
      "instructions": "How strong should the motion be?",
      "levels": [{"label": "subtle"}, {"label": "moderate"}, {"label": "bold"}]
    },
    {
      "type": "predicate",
      "name": "too_busy",
      "instructions": "Adding motion here would distract from something more important on screen."
    }
  ]
}
```

Response fields to use: `answers[].choice`, `.confidence`, `.probabilities[]`, `answers[].score`, `answers[].probability`, plus `type: "refusal"` handling.

---

## 3. Architecture

```
 UI event / scene beat
        │
        ▼
 ┌──────────────┐  state JSON   ┌─────────────────────────┐
 │  System 0    │──────────────▶│ System 1: Decisions API │
 │  router +    │◀──────────────│ choice / score / pred.  │
 │  guardrails  │  typed answer └─────────────────────────┘
 └──────┬───────┘   + confidence
        │ confidence < τ ? ──yes──▶ System 2 LLM decides (slow path, logged)
        ▼
 Recipe → keyframe compiler (code) → WAAPI / Motion playback
        │
        ▼ (async, never blocks UI)
 Capture: Playwright pause+seek → 3×3 contact sheet + motion trace
        │
        ├─▶ Tier 1: code checks (overlap, bounds, ordering, duration)
        ├─▶ Tier 2: Decisions API predicate on contact sheet (cheap visual check)
        └─▶ Tier 3: LLM/VLM judge rubric (taste, intent) — sampled, not every run
                     │
                     ▼
 Learner: contextual bandit reweights Decisions' picks per context;
          tunes τ; logs everything for the dashboard
```

Key rules:
- **Decide per beat, not per frame.** One Decisions call per UI event or 250–500 ms tick.
- **Decisions never outputs numbers.** It picks names; code owns durations, easing curves, pixel values.
- **The judge never blocks playback.** Evaluation runs in the background.
- **Decisions API can't be retrained** → the learning loop lives around it (bandit + threshold + prompt/description tuning).

---

## 4. Components to build

### 4.1 Recipe catalog (System 0) — `src/recipes/`
20–40 named recipes, each a pure function `(element, intensity) → keyframes[]`.
- Categories: entrance (fade_rise, spring_pop, slide_in, scale_in), emphasis (pulse, wiggle, glow), exit, transition, idle.
- Durations/easings from a lookup table (borrow values from LottieFiles `motion-design-skill`).
- Guardrails: max duration 600 ms for UI, no off-screen end states, respect `prefers-reduced-motion`.

### 4.2 Decision client (System 1) — `src/decide.ts`
- Builds state string from the scene (element role, event, tone, screen density, recent history).
- One request with all independent questions (recipe per element, intensity, `too_busy`, `stagger_order`). Dependent questions → separate call.
- Returns `{answers, latencyMs, usage}`; logs every call.

### 4.3 Router (System 0) — `src/router.ts`
- `confidence ≥ τ` → act. Below → escalate to LLM (System 2) with the same options; log the disagreement.
- Per-context `τ` tuned from judge scores.

### 4.4 Renderer + capture — `src/render/`, `scripts/capture.ts`
- Web Animations API (or Motion) driven from compiled keyframes.
- Playwright: load scene, **pause all animations, seek to t = 0, 1/8 … 1**, screenshot; tile with ffmpeg or sharp into a timestamped 3×3 sheet. Never use wall-clock timing.
- Also dump a numeric trace (bbox, opacity, scale per element per sample).

### 4.5 Judge pipeline — `src/judge/`
- **Tier 1 code checks:** end position matches layout, no overlap with text, ordering/stagger respected, within guardrails.
- **Tier 2 Decisions predicates on the contact sheet** (image input): "an element is clipped", "text is unreadable mid-animation", "motion reads as playful".
- **Tier 3 LLM judge** (Claude Sonnet/Opus or GPT — use a different family than the generator): anchored 1–5 rubric on easing naturalness, single focal point, tone match, intent match; plus a critique naming element ID + time range + property. Run on a sample (e.g. 1 in 5) and on all escalations.
- Pairwise mode for A/B: compare in both orders, inconsistent = tie.

### 4.6 Learner — `src/learn/`
- Contextual bandit (simple LinUCB or ε-greedy in JS) over `(context bucket, recipe)`, reward = judge score. It can override Decisions' top pick with its second pick when the history says so.
- Track **agreement rate** between Decisions and the judge over time.

### 4.7 Dashboard (the demo) — `src/app/`
- Left: live scene animating.
- Middle: Decisions API lane — probability bars, chosen recipe, confidence vs τ, latency (ms).
- Right: judge lane — tier results arriving async, rubric scores, critique text, running $ cost.
- Bottom: reward curve, agreement rate, "LLM-only baseline" cost/latency comparison.
- Toggles: **"Kill System 2"** (still works), **"Rules-only baseline"**, **"LLM-only baseline"**.

---

## 5. Timeline (36-hour hackathon; compress proportionally)

| Hours | Goal | Done when |
|---|---|---|
| 0–1 | Day-0 checks (§2), repo scaffold (Vite + TS, Playwright) | Smoke-test request returns answers; latency logged |
| 1–5 | Recipe catalog (10 recipes) + keyframe compiler + playback | Hardcoded recipe animates a button/card scene |
| 5–9 | Decision client + router; wire real events | Clicking things triggers Decisions → animation, latency shown |
| 9–14 | Capture + Tier 1 code checks + contact sheet | Every run produces a sheet + pass/fail report |
| 14–18 | Tier 2 (Decisions image predicates) + Tier 3 LLM judge | Scores and critiques arrive async in logs |
| 18–20 | **Sleep / buffer** | — |
| 20–25 | Learner (bandit + τ tuning) + baselines | Reward curve moves on a scripted run of ~200 events |
| 25–30 | Dashboard polish, toggles, cost/latency counters | Demo runs end-to-end from one button |
| 30–33 | Scale recipes to 25–40; run benchmark; capture numbers for slides | Table: Decisions vs LLM-only vs rules-only |
| 33–36 | Pitch deck, record backup video, rehearse | 3-minute demo rehearsed twice |

**Team split (if 3 people):** A = recipes + renderer + capture; B = Decisions client + router + learner; C = judge pipeline + dashboard + pitch.

**Scope cut order if behind:** drop the bandit (keep τ tuning only) → drop Tier 2 → drop pairwise mode. Never cut: the live probability bars and the cost/latency comparison.

---

## 6. Demo script (3 minutes)

1. **(20 s) Problem:** "LLMs are too slow and expensive to make every micro-decision in a UI. Rules are too dumb."
2. **(40 s) Live:** click around the scene; point at probability bars and ~150 ms latency; show an escalation when confidence drops.
3. **(40 s) Judge:** contact sheet appears, tiers light up, the LLM critique names a specific flaw.
4. **(40 s) Learning:** play a fast-forward of 200 events; reward curve rises, agreement rate climbs, τ adjusts.
5. **(20 s) Kill System 2:** still works. Show cost table: Decisions vs LLM-only per 1,000 decisions.
6. **(20 s) Close:** System 0/1/2 slide.

---

## 7. Metrics to report

- Decision latency P50/P95 (measured, not vendor numbers).
- Cost per 1,000 decisions: Decisions vs LLM-only (from `usage`).
- Judge score: Decisions vs rules-only vs LLM-only on the same 100 scripted events.
- Escalation rate and how it falls as τ tunes.
- Decisions ↔ judge agreement over time.
- Tier 2 (Decisions image predicate) vs Tier 3 (full judge) agreement — a novel, cheap-eval finding.

---

## 8. Risks and fallbacks

| Risk | Fallback |
|---|---|
| No Decisions API access / beta changes | Jev via OpenRouter (`/api/alpha/decisions`) behind the same `decide()` interface — build the interface provider-agnostic from hour 0 |
| Latency far above 150 ms | Pre-decide on hover / scene load; cache by state hash (`prompt_cache_key`) |
| Probabilities shift with option order | Fix canonical option order; report it as a finding |
| VLM judge can't see sub-100 ms timing | Timing is judged by code from the trace; VLM only judges look/feel |
| Judge bias (position, self-preference) | Both-orders pairwise; judge from a different model family |
| Render capture flaky | Pause+seek only; fixed viewport; single runtime (WAAPI) |
| Decisions API "valid but wrong" answers | Guardrails in System 0 still clamp output; log and show in dashboard |
| Scope creep | One scene type (UI micro-interactions) until hour 25 |

---

## 9. Stretch goals (only if ahead)

- SVG creature ensemble (Jevolution-style): Decisions picks each creature's next motion each tick.
- Logo sting generator: brand brief → recipes → judged → best-of-N.
- Distill the learned policy into a decision tree (scikit-learn → m2cgen → JS) to show a fully offline System 0.
