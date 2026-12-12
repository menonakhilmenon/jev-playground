# Humanoid benchmark (2026-12-12T14:08:21.526Z)

43 gold-labelled prompts from `data/humanoid-prompts.json`, 4 modes. The LLM plan (gpt-5.5, reasoning none) is made once per prompt and shared by every LLM-planned mode; rules mode uses the rules planner. Decisions = one Decisions API call per prompt with beat confidence = min over the pose and root slots (`POSE_SLOTS`); escalation re-decides beats below tau 0.5 with gpt-5.5 in one call, on top of the same Decisions answer. No bandit. Judge: dense trace (30 samples/s) -> Tier 1 checks; 3x3 contact sheet from headless Chrome (median 414 ms per sheet) -> Tier 2 Decisions predicates; Tier 3 gpt-5.5 rubric on 8 prompts per mode (same prompts for every mode). Requests ran 4 prompts at a time; wall time 105 s. Costs are estimates from token usage x price constants.

## Headline

| Mode | Planner + decision P50 / P95 | Cost / prompt | Gold hit rate | Gold violations | Prompts fully correct | Tier 1 pass | Hard-fail rate | Tier 2 goodness | Per-beat adherence | Reward (T1+T2) | T3 rubric (n) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Rules (System 0) | <1 ms / <1 ms | $0 | 99% | 0/24 | 42/43 | 91% | 0% | 0.85 | 0.89 | 0.89 | 3.35 (8) |
| Decisions API (System 1, no escalation) | 1345 ms / 1942 ms | $0.00106 | 97% | 0/24 | 41/43 | 91% | 0% | 0.82 | 0.75 | 0.88 | 3.47 (8) |
| Decisions + LLM escalation (tau 0.5) | 1457 ms / 3349 ms | $0.00211 | 100% | 0/24 | 43/43 | 90% | 0% | 0.83 | 0.77 | 0.88 | 3.45 (8) |
| LLM only (gpt-5.5) | 2355 ms / 3690 ms | $0.00434 | 100% | 0/24 | 43/43 | 88% | 0% | 0.85 | 0.84 | 0.87 | 3.75 (8) |

Latency = planner + director wall time (the rules planner is <1 ms; LLM-planned modes include the shared plan's latency). Cost = planner + director, judge excluded.

## Director only

| Mode | Decision P50 / P95 | Escalated beats | Tier 1 all-pass | Reward w/ T3 (sample) | Reward T1+T2 on the same sample | Judge cost | Sheets |
|---|---|---|---|---|---|---|---|
| Rules (System 0) | <1 ms / <1 ms | 0% | 51% | 0.77 | 0.90 | $0.243 | provided 43 |
| Decisions API (System 1, no escalation) | 320 ms / 759 ms | 0% | 51% | 0.78 | 0.89 | $0.240 | provided 43 |
| Decisions + LLM escalation (tau 0.5) | 339 ms / 2212 ms | 25% | 49% | 0.78 | 0.89 | $0.036 | provided 43 |
| LLM only (gpt-5.5) | 1270 ms / 2540 ms | 100% | 42% | 0.82 | 0.90 | $0.184 | provided 43 |

## Tier 1 pass rate per check

| Mode | floor_penetration | limb_through_body | bone_length_stability | feet_grounded | foot_sliding | balance | smoothness | timing |
|---|---|---|---|---|---|---|---|---|
| Rules (System 0) | 100% | 100% | 100% | 88% | 70% | 88% | 81% | 100% |
| Decisions API (System 1, no escalation) | 100% | 100% | 100% | 88% | 77% | 88% | 79% | 95% |
| Decisions + LLM escalation (tau 0.5) | 100% | 100% | 100% | 88% | 70% | 88% | 77% | 100% |
| LLM only (gpt-5.5) | 100% | 100% | 100% | 88% | 58% | 88% | 72% | 100% |

Hard checks (cap the reward at 0.5): floor_penetration, limb_through_body, bone_length_stability.

## Per prompt (reward T1+T2; * = Tier 3 sampled; ! = hard fail)

| id | rules | decisions | decisions+escalation | llm |
|---|---|---|---|---|
| greet-wave* | 0.99 (gold 1/1) | 0.90 (gold 1/1) | 0.90 (gold 1/1) | 0.98 (gold 1/1) |
| greet-left-wave | 0.98 (gold 1/1) | 0.96 (gold 1/1) | 0.96 (gold 1/1) | 0.96 (gold 1/1) |
| greet-bow | 0.94 (gold 1/1) | 0.92 (gold 1/1) | 0.92 (gold 1/1) | 0.94 (gold 1/1) |
| greet-salute | 0.96 (gold 1/1) | 0.90 (gold 1/1) | 0.98 (gold 1/1) | 0.89 (gold 1/1) |
| greet-beckon | 0.96 (gold 1/1) | 0.98 (gold 1/1) | 0.98 (gold 1/1) | 0.93 (gold 1/1) |
| greet-wave-bow* | 0.98 (gold 2/2) | 0.89 (gold 2/2) | 0.89 (gold 2/2) | 0.89 (gold 2/2) |
| emo-tired | 0.97 (gold 2/2) | 0.97 (gold 2/2) | 0.97 (gold 2/2) | 0.97 (gold 2/2) |
| emo-excited | 0.89 (gold 1/1) | 0.90 (gold 1/1) | 0.89 (gold 1/1) | 0.89 (gold 1/1) |
| emo-sad | 0.96 (gold 2/2) | 0.98 (gold 2/2) | 0.98 (gold 2/2) | 0.98 (gold 2/2) |
| emo-angry | 0.84 (gold 3/3) | 0.82 (gold 3/3) | 0.74 (gold 3/3) | 0.76 (gold 3/3) |
| emo-nervous* | 0.89 (gold 1/2) | 0.92 (gold 2/2) | 0.92 (gold 2/2) | 0.92 (gold 2/2) |
| emo-proud | 0.97 (gold 3/3) | 0.97 (gold 3/3) | 0.97 (gold 3/3) | 0.90 (gold 3/3) |
| emo-confused | 0.97 (gold 2/2) | 0.97 (gold 2/2) | 0.97 (gold 2/2) | 0.96 (gold 2/2) |
| emo-surprised | 0.94 (gold 1/1) | 0.84 (gold 1/1) | 0.87 (gold 1/1) | 0.72 (gold 1/1) |
| sport-goal | 0.87 (gold 1/1) | 0.83 (gold 1/1) | 0.83 (gold 1/1) | 0.79 (gold 1/1) |
| sport-kick | 0.66 (gold 1/1) | 0.62 (gold 1/1) | 0.62 (gold 1/1) | 0.62 (gold 1/1) |
| sport-lunge* | 0.84 (gold 1/1) | 0.89 (gold 1/1) | 0.89 (gold 1/1) | 0.94 (gold 1/1) |
| sport-squat | 0.83 (gold 2/2) | 0.90 (gold 2/2) | 0.88 (gold 2/2) | 0.88 (gold 2/2) |
| sport-cheer | 0.88 (gold 3/3) | 0.87 (gold 3/3) | 0.87 (gold 3/3) | 0.80 (gold 3/3) |
| sport-march | 0.81 (gold 1/1) | 0.80 (gold 1/1) | 0.80 (gold 1/1) | 0.80 (gold 1/1) |
| everyday-sit | 0.90 (gold 1/1) | 0.90 (gold 1/1) | 0.90 (gold 1/1) | 0.89 (gold 1/1) |
| everyday-kneel* | 0.73 (gold 1/1) | 0.72 (gold 1/1) | 0.72 (gold 1/1) | 0.72 (gold 1/1) |
| everyday-pickup | 0.85 (gold 2/2) | 0.89 (gold 2/2) | 0.87 (gold 2/2) | 0.84 (gold 2/2) |
| everyday-lookaround | 0.93 (gold 1/1) | 0.93 (gold 0/1) | 0.94 (gold 1/1) | 0.94 (gold 1/1) |
| everyday-point | 0.98 (gold 1/1) | 0.99 (gold 1/1) | 0.99 (gold 1/1) | 0.97 (gold 1/1) |
| everyday-listen | 0.98 (gold 1/1) | 0.94 (gold 1/1) | 0.97 (gold 1/1) | 0.97 (gold 1/1) |
| everyday-lookup* | 0.94 (gold 1/1) | 0.96 (gold 1/1) | 0.96 (gold 1/1) | 0.96 (gold 1/1) |
| everyday-nod | 0.92 (gold 1/1) | 0.92 (gold 1/1) | 0.92 (gold 1/1) | 0.92 (gold 1/1) |
| everyday-walk | 0.88 (gold 2/2) | 0.84 (gold 2/2) | 0.84 (gold 2/2) | 0.87 (gold 2/2) |
| everyday-turn | 0.87 (gold 1/1) | 0.86 (gold 1/1) | 0.86 (gold 1/1) | 0.88 (gold 1/1) |
| multi-sit-stand-wave | 0.82 (gold 3/3) | 0.89 (gold 3/3) | 0.89 (gold 3/3) | 0.90 (gold 3/3) |
| multi-surprise-celebrate | 0.83 (gold 2/2) | 0.72 (gold 2/2) | 0.72 (gold 2/2) | 0.76 (gold 2/2) |
| multi-tired-day* | 0.86 (gold 3/3) | 0.86 (gold 2/3) | 0.83 (gold 3/3) | 0.83 (gold 3/3) |
| multi-search | 0.91 (gold 4/4) | 0.96 (gold 4/4) | 0.96 (gold 4/4) | 0.95 (gold 4/4) |
| multi-proposal | 0.69 (gold 3/3) | 0.71 (gold 3/3) | 0.66 (gold 3/3) | 0.68 (gold 3/3) |
| multi-after | 0.93 (gold 2/2) | 0.96 (gold 2/2) | 0.96 (gold 2/2) | 0.86 (gold 2/2) |
| multi-five | 0.72 (gold 5/5) | 0.69 (gold 5/5) | 0.69 (gold 5/5) | 0.72 (gold 5/5) |
| tricky-no-feet* | 0.97 (gold 3/3) | 0.98 (gold 3/3) | 0.98 (gold 3/3) | 0.98 (gold 3/3) |
| tricky-slow-bow | 0.93 (gold 1/1) | 0.89 (gold 1/1) | 0.89 (gold 1/1) | 0.89 (gold 1/1) |
| tricky-left-point | 0.94 (gold 2/2) | 0.86 (gold 2/2) | 0.86 (gold 2/2) | 0.93 (gold 2/2) |
| tricky-sneak | 0.79 (gold 1/1) | 0.79 (gold 1/1) | 0.79 (gold 1/1) | 0.79 (gold 1/1) |
| tricky-quick-duck | 0.86 (gold 2/2) | 0.88 (gold 2/2) | 0.88 (gold 2/2) | 0.81 (gold 2/2) |
| tricky-balance | 0.88 (gold 3/3) | 0.88 (gold 3/3) | 0.88 (gold 3/3) | 0.87 (gold 3/3) |

## Caveats

- Gold labels and the rules baseline were written together, so the rules row is optimistic on gold.
- Tier 3 runs on a small sample; differences of a few tenths of a rubric point are noise.
- Tier 2 and Tier 3 see a 9-tile contact sheet, not the motion, so timing and smoothness are judged mostly by Tier 1.
- Identical clips (e.g. decisions vs decisions+escalation when nothing escalated) share one judge result; its judge cost is counted on the first mode that judged it.
- Latencies were measured with several prompts in flight at once and include network time.
