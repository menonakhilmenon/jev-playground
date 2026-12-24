# Stomps (stomp on the spot, stomping walk)

`src/humanoid/stomp.ts`, used through the leg-cycle plumbing (`legcycle.ts` stomp kind: words, hold, foot hand-off,
self-correct `legCyclePart`) and `gait.ts` (`stomp` option, the stomping walk); wired in `compile.ts`. Metrics:
`scripts/stomp-metrics.ts` (`--events`, `--recompile <dir>`). `HUMANOID_STOMP=0` = the old engine (A/B).

Tantrum prompts ("throw a tantrum", "a toddler having a tantrum", "stomp your feet in anger") are now staged for the
whole clip by react.ts (docs/react.md) before this engine sees them; `HUMANOID_REACT=0` hands them back.

## Root cause (UI runs, seeds 2701-2706, 2026-12-23)

- **angry stomp and point / stomp your foot**: the script writes "stomps the right foot down (hard)" and the router
  picks `step_right_forward` legs with a `step_forward` root (or step legs on the spot, once a custom legs pose). The
  in-place leg cycle only took a stomp on `march` / stand legs with a `stay` root, so the beat was an ordinary walking
  step (70 cm stride, heel first, 0.8 m/s at contact, no impact) or a pose blend (no lift at all).
- **stomp three times**: `march` legs + `stay` got the cycle, but the old stomp kind was a mild march (thigh 52 deg, no
  hang, no impact, arms at rest) alternating feet for >= 2 s whatever the words asked: 5 lifts for "three", alternating
  when "the right foot" was named.
- **stomps off angrily**: the plain walk (heel strike, no lift, no landing).
- **toddler tantrum stomping**: the same mild march cycle.

## What the engine does now

A beat whose own words stomp / stamp a foot (not "stamps a letter") on standing / stepping / custom legs with a root
that stays or steps plays stomps on the spot (the root becomes `stay`, no retrieved take). Each stomp (800 ms adult,
500 ms toddler / tantrum, tempo-scaled): the knee comes up fast (thigh ~73 deg from vertical, toddler ~61), a brief
hang, the foot drives straight down flat (accelerating, ~4 m/s at contact) onto the spot it left; on impact both knees
give over a braced stance (pelvis drop ~2.9 cm, toddler ~2.1), the trunk and head jolt forward ~3 deg, the tense
arms (fists low, elbows bent ~65 deg; only arms picked rest / swing) drive down. Count / feet from the words: "three
times", "twice", "once", "4 stomps", "the right foot, then the left, then the right" (that order), "... twice" (the
order twice); else the script's cycles; else one stomp unless the words repeat (feet / alternating / repeatedly /
stomping) or it is a tantrum (4 adult, 6 toddler). A single foot named stomps that foot every time.

A stepping beat whose words stomp off / away / forward ("stomps away with four heavy steps"; or a walking beat under a
prompt that does) walks with stomping steps (660 ms, 0.56 m): the swing foot rises 20 cm early and fast, travels most
of the way, hangs, then drives straight down flat (no heel strike), a 3 cm pelvis drop and a 4 deg trunk jolt on each
landing, tense arms with half the swing, 20 ms keys. A stomping step that cannot walk (after a crouch: not gait legs)
stomps on the spot.

Lively stance fix (all walks): inside a foot hand-off, a pelvis the stance lowers for a handed foot now re-solves the
other leg onto its own ankle; kept as keyed it went through the floor and the grounding lifted the whole body (a
stomping walk's landing foot hovered 2 cm for 120 ms). Plain walks: hover -20..-110 ms per clip, contact slide within
+-1.2 cm.

## Measured (UI path, seeds 2701-2706, medians; before = 4fb3cd9, after = a fresh batch on the final engine)

| prompt | stomps (per seed) | thigh (deg) | descent at contact (m/s) | heel-toe at contact (cm) | impact dip (cm) | slide after contact (cm) | jolt (deg) |
|---|---|---|---|---|---|---|---|
| angry stomp and point | 0x6 -> 1x6 | 53 -> 75 | 0.8 -> 4.3 | 3.7 -> 0 | 0.6 -> 2.9 | 1.1 -> 0.1 | 0.8 -> 3.3 |
| stomp your foot | 1/3/0/0/0/0 -> 1x6 | 52 -> 73 | 0.8 -> 4.3 | 3.8 -> 0 | 0.2 -> 2.8 | 0.7 -> 0.1 | 0 -> 3.2 |
| stomp three times | 5/5/5/3/5/5 -> 3x6 | 52 -> 74 | 1.9 -> 4.3 | 0.2 -> 0 | 0 -> 2.9 | 1.9 -> 0.1 | 0.1 -> 3.2 |
| stomps off angrily | 0x6 -> 4/4/0/4/4/4 | 46 -> 65 | 0.7 -> 2.4 | 3.7 -> 0 | 0.2 -> 2.3 | 0.9 -> 0.1 | 0.1 -> 3.0 |
| toddler tantrum stomping | mild march lifts -> 3-4 stomps | 52 -> 61 | 1.3 -> 5.1 | 0 -> 0 | 0 -> 2.1 | 0.9 -> 0.3 | 0 -> 2.7 |

("before" stomps for the march-like cycles count lifts passing the stomp thresholds, thigh >= 45 deg and >= 1 m/s.)
By eye (after): angry stomp and point 6/6, stomp your foot 6/6, stomp three times 6/6, toddler 6/6 fine; stomps off
5/6 fine, s2703 broken (the script put "stomps away with four heavy steps" on a `turn_right` root: it turns, no steps).
Dances / acting (`structural-regress`): identical; quality scorecard 0.541 (unchanged); golden hashes unchanged.
