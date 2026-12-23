# Rhythmic exercises (jumping jacks, jump rope, squats, arm circles, high knees)

`src/humanoid/exercise.ts`, played through the leg-cycle plumbing (`legcycle.ts`: kinds `jack` / `rope` / `squat` /
`circles`, and `run` with `high`), wired in `compile.ts` (hold of a beat) and kept by self-correct (`legCyclePart`).
Metrics: `scripts/exercise-metrics.ts` (`--recompile <dir>` recompiles saved decisions); front-view sheets:
`scripts/run-sheet.ts --front`.

## Root cause (audit 2026-12-23, seeds 2401-2406)

- **Jumping jacks / star jumps / "do ten jumping jacks"**: the anchor card (`jumping_jacks`) staged the beat as a
  pose-pair cycle (`cycles.ts` alternate) between its two solved key poses. The blend runs on the floor, so the feet
  slid open and shut (~5.6 m of planted-foot slide per clip), both key poses had the knees bent ~44 deg (a lunge-ish
  crouch), the solved open right arm pointed forward at shoulder height, the router's `hop` root added one 25 cm jump
  at the start, and "ten" played the card's 4 cycles. 0/18 fine.
- **Jump rope**: `jump_tuck` legs + a `hop` root = one 50 cm tuck jump; arms whatever the router picked. 0/6.
- **Do some squats**: `squat` / `crouch` legs held once (the script's count of 3 was not a cycle), arms
  `reach_forward`; 2/6 played a retrieved CMU 13_29 take (labelled exercise: jumping jacks + side twists) because
  the retrieval mapped "squat" to the exercise label. 0/6 fine.
- **Arm circles**: self-correct staged a two-pose alternate (arms out <-> arms a bit forward / up) or the router held
  `raise_overhead`; no circle anywhere. 0/6.
- **High knees**: already a run cycle (legcycle.ts), but at the run's 56 deg hip the knee rose 18 cm (thigh ~35 deg
  below horizontal). Looked like jogging.

## What the engine does now

A beat whose own words name the exercise (`exerciseKind`; on the spot / hop / jump root, any standing legs; not a
"sets up / gets ready" or "finishes / stops" beat unless it names repetitions) plays the cycle in its hold, in whole
repetitions from its stance: the count from the words ("ten jumping jacks"), else the script's (at least the
default), capped at 20 reps / 9 s. The card cycle, the hop root, jump legs and any retrieved take are dropped.

| kind | period | body |
|---|---|---|
| jack | 800 ms (1.25 /s) | each half: contact (land, 24 deg knee absorb, push) then a 180 ms flight (apex ~3.5 cm); ankles 23 -> 64 cm apart, moved only in the air; straight arms through the side plane from the thighs to hands meeting overhead (open landing) and back |
| rope | 440 ms (2.3 Hz) | feet together on the balls of the feet, 200 ms flights (apex 4-5 cm), soft knees; elbows in, hands out at hip height, wrists circling once per bounce |
| squat | 2200 ms | hips back 16 cm and down 34 cm (knees ~100 deg, out over the toes), heels down, trunk ~40 deg, arms forward to shoulder height; a lean_forward pick is not added on top |
| circles | 900 ms | both arms straight out to the sides, 22 deg cones; forward circles for half the reps, a half-period reversal, backward for the rest |
| high knees | 640 ms (3.1 steps/s) | run cycle with the thigh to horizontal (hip 88 / knee 96) |

Tempo scales the period (snappy 0.92, slow 1.25). A finishing beat that names the exercise ("finishes on the open
landing of the tenth jack") stands at rest instead of replaying the card cycle. Exercise / high-knee holds use 32 keys
per period (flights keep their arc; fewer keys let the fast feet scuff). `HUMANOID_LEGCYCLE=0` = old engine.

Squats scripted one beat per half rep ("lowers into the first squat", "rises from the squat", ...; 1 in 3 runs)
play as one set from the first descent (`splitSquatRuns`; the rest of the run is skipped like a danced phrase).
The beat before an exercise drops the card's custom key-pose legs (they slid into the stance). The motion library no
longer maps "squat" to its only exercise take (CMU 13_29, jumping jacks + side twists).

## Measured (UI path, seeds 2401-2406, medians; before = 1a289e8 fresh batch, after = fresh batch on the final engine)

| prompt | flights / apex (cm) | rate | opens / arms overhead | planted slide (cm) | other | by eye |
|---|---|---|---|---|---|---|
| jumping jacks | 1 / 25 -> 8 / 3.4 | - -> 1.35 jacks/s | 4 / 4 -> 4 / 4 (4-5 as scripted) | 565 -> 29 | knees at the landings 44 deg always -> 27 deg at mid-contact, ~5 in the air; arm-spread coupling 0.9 | 0/6 -> 6/6 |
| do ten jumping jacks | 1 / 25 -> 20 / 3.4 | -> 1.35 /s | 4 -> 10 | 568 -> 54 | | 0/6 -> 6/6 |
| star jumps | 1 / 25 -> 10 / 3.4 | -> 1.35 /s | 4 -> 4-5 | 571 -> 35 | | 0/6 -> 6/6 |
| jump rope | 1 / 50 -> 9-18 / 4.8 | -> 2.2 Hz | | 65 -> 29 | pelvis bounce 40 -> 9 cm; hands 6 cm above the pelvis, elbows 49 deg | 0/6 -> 6/6 (s2405 keeps a router bow on its set-up beat) |
| do some squats | | | | 95 -> 27 | squats 0-1 -> 3, depth 26 -> 35 cm, heels up 1.7 -> 0 cm, hands 26 -> 82 cm forward | 0/6 -> 6/6 |
| arm circles | | | | 25 -> 13 | loops forward / backward 0.5 / 0.4 -> 3.2 / 3.2 | 0/6 -> 6/6 |
| high knees | | 3.0 -> 3.4 steps/s | | 36 -> 36 | knee lift 18 -> 40 cm (thigh ~horizontal) | 0/6 -> 6/6 |

Metrics: `scripts/exercise-metrics.ts` (flights = both feet >= 1.5 cm up for >= 60 ms; slide = summed horizontal
motion of heel / toe points within 8 mm of the floor). Floor penetration -0.1 cm worst. Of 1597 saved UI runs only
the 3 audit jumping-jacks runs compile differently; `structural-regress` identical; scorecard 0.541 (unchanged).
