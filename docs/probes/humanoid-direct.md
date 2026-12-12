# Humanoid director probe (2026-12-12T13:50:27.216Z)

43 gold-labelled prompts from `data/humanoid-prompts.json`. Each prompt is planned once by the LLM planner (gpt-5.5, reasoning none); every director then decides on the same beats. Pose options: the canonical names with short descriptions (`src/humanoid/direct/canonical-poses.ts`). Router tau = 0.5 per beat, beat confidence = min over all 9 slots. Total live spend ~$0.321 (estimates: Decisions $0.10/1M input, gpt-5.5 $1.25/$10 per 1M).

## Directors

| Mode | mustInclude hit rate | mustNotInclude violations | tempo gold | prompts fully correct | P50 / P95 latency (ms) | cost / prompt | mean seq. confidence |
|---|---|---|---|---|---|---|---|
| decisions_single | 100% (78/78) | 0/24 | 6/6 | 43/43 | 338 / 703 | $0.00039 | 0.50 |
| decisions_sequential | 100% (78/78) | 0/24 | 6/6 | 43/43 | 332 / 927 | $0.00041 | 0.45 |
| rules | 99% (77/78) | 0/24 | 6/6 | 42/43 | <1 / <1 | $0 | 1.00 |
| llm_only | 100% (78/78) | 0/24 | 6/6 | 43/43 | 1205 / 1998 | $0.00364 | 0.94 |
| router (34/67 beats, 24/43 prompts escalated) | 100% (78/78) | 0/24 | 6/6 | 43/43 | 1293 / 2021 | $0.00236 | 0.76 |
| rules_planner+rules | 99% (77/78) | 0/24 | 6/6 | 42/43 | <1 / <1 (no network, own plan) | $0 | - |

Latency is the director only (planner excluded). Router latency = Decisions single call + LLM escalation when it fires.

## Slot agreement with LLM-only (gpt-5.5) picks

Gold only checks the key picks; this compares every slot against the LLM-only director as a reference (not ground truth).

| Mode | pose+root slots | style slots (tempo/easing/hold) |
|---|---|---|
| decisions_single | 79% (316/402) | 78% (157/201) |
| decisions_sequential | 79% (319/402) | 80% (160/201) |
| rules | 77% (309/402) | 80% (161/201) |
| router | 87% (351/402) | 90% (180/201) |

Single-call vs sequential Decisions, pose+root slot agreement: 94% (377/402).

## Planner

| Planner | beat count within gold range | P50 / P95 latency (ms) | cost / prompt |
|---|---|---|---|
| LLM (gpt-5.5) | 43/43 | 973 / 1467 | $0.00067 |
| Rules | 42/43 | <1 | $0 |

## Escalation rate vs tau (from single-call API confidences)

| Slots counted | tau 0.3 | tau 0.4 | tau 0.5 | tau 0.6 | tau 0.7 |
|---|---|---|---|---|---|
| all9 | 10% | 28% | 51% | 64% | 78% |
| poses_root | 1% | 7% | 27% | 33% | 57% |

Slot that is the beat's minimum confidence (count of beats): hold 28, spine 11, easing 8, tempo 7, head 6, left_arm 4, legs 2, right_arm 1.
Mean API confidence per slot: head 0.86, spine 0.79, left_arm 0.86, right_arm 0.89, legs 0.96, root 0.99, tempo 0.86, easing 0.84, hold 0.67.

## Per prompt (mustInclude hits / total, ! = mustNotInclude violations)

| id | beats (LLM plan) | decisions_single | decisions_sequential | rules | llm_only | router | rules e2e |
|---|---|---|---|---|---|---|---|
| greet-wave | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| greet-left-wave | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| greet-bow | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| greet-salute | 2 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| greet-beckon | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| greet-wave-bow | 2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| emo-tired | 1 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| emo-excited | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| emo-sad | 2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| emo-angry | 2 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| emo-nervous | 2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 1/2 |
| emo-proud | 1 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| emo-confused | 1 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| emo-surprised | 2 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| sport-goal | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| sport-kick | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| sport-lunge | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| sport-squat | 1 | 2/2 | 2/2 | 1/2 | 2/2 | 2/2 | 2/2 |
| sport-cheer | 2 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| sport-march | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| everyday-sit | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| everyday-kneel | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| everyday-pickup | 2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| everyday-lookaround | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| everyday-point | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| everyday-listen | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| everyday-lookup | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| everyday-nod | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| everyday-walk | 1 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| everyday-turn | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| multi-sit-stand-wave | 3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| multi-surprise-celebrate | 3 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| multi-tired-day | 3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| multi-search | 4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| multi-proposal | 3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| multi-after | 2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| multi-five | 5 | 5/5 | 5/5 | 5/5 | 5/5 | 5/5 | 5/5 |
| tricky-no-feet | 1 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| tricky-slow-bow | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| tricky-left-point | 1 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| tricky-sneak | 1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| tricky-quick-duck | 1 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| tricky-balance | 1 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |

`t` = tempo gold missed.

## Misses (single-call Decisions vs LLM-only)


## Caveats

- Small sample; gold labels and the rules baseline were written by the same author at the same time, so the rules row is optimistic.
- Beat-specific gold picks assume the planner splits the prompt the way the gold expects; a different split counts as a miss for every director equally.
- Costs are estimates from token usage x price constants, not billed amounts.
