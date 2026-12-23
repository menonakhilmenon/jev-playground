# In-place leg cycles (march, run / jog, stomp, foot tap)

`src/humanoid/legcycle.ts`, wired in `compile.ts` (hold of a beat), `lively/spec.ts` (stance gate) and
`direct/selfcorrect.ts` (`legCyclePart`). Metrics: `scripts/legcycle-metrics.ts`; feet close-up sheets:
`scripts/run-sheet.ts --feet`.

## Root cause (audit 2026-12-23)

- The router picks legs `march` for every leg action on the spot (run / jog / march / stomp, and 2/3 of foot taps;
  `stand` for the rest). There is no run, stomp or tap pose.
- `march` is a still (left knee up) with an oscillation layered on it (`bias` cancels the still). Compiled as a pose,
  the move into the beat lifted the left knee, the hold alternated knees at one fixed period (1.15 s, ~1.7 steps/s
  for everything), and the hold ended back on the still: **the left knee stayed lifted through the settle**
  (knee 17-18 cm up at the clip end in 34/36 march-legs runs).
- Arms: the still-frame verifier fails "swing the arms forward and back" (a still cannot show a swing), so
  self-correct re-picked `point_forward` / `reach_forward` or solved a custom arm held straight forward (the zombie
  arms). The library swing poses are stills too; only the personality walk swing moved them.
- A foot tap on `march` legs was a knee lift; on `stand` legs nothing moved.

## What the engine does now

A beat on the spot (root `stay`) with legs `march` (or `stand` / `stand_wide` when its words name the action on the
spot) is classified from the beat's words (`legCycleKind`; on `march` legs a prompt that names exactly one leg action
wins over a rewritten beat, e.g. "tap foot impatiently" scripted as "marches impatiently in place"). The beat lands on
both feet and the hold plays, in whole periods (at least 2 s unless the script gives a count), ending on both feet:

| kind | period | legs | arms (rest / swing / custom-swing picks only) |
|---|---|---|---|
| march | 1080 ms (1.85 steps/s) | hip 62 / knee 88, knee leads so the foot rises vertically | near straight, +-24 deg, opposite |
| run (run / jog / sprint) | 720 ms (2.8 steps/s) | hip 56 / knee 98, stance knee absorbs 13 deg (the hips bob ~0.8 cm) | elbows ~90 deg, +-30 deg pump, opposite; trunk 7 / 3 deg lean |
| stomp | 1100 ms | hip 52 / knee 72, slow rise, fast flat strike | small swing |
| tap | 440 ms (380 impatient, 500 to music) | one forefoot lifts 13 deg, the heel held in place (hip/knee Newton solve) | untouched |

Tempo scales periods (snappy 0.92, slow 1.25). The lively stance treats the cycle as a walk window (gate fades, each
foot keeps its placement until its first lift: the foot hand-off), so lifting knees do not fade the stance in and out
under planted feet. Self-correct keeps the parts a cycle drives (script or keep only). `HUMANOID_LEGCYCLE=0` = old
engine (A/B). Cadences: CMU 113_09 march 1.63 steps/s, Bandai run/dash 3-3.75 steps/s travelling (aggregate stats).

## Measured (UI path, seeds 1801-1806, medians; before = b064311)

| prompt | knee held >= 1 s | knee up at end (cm) | cadence (steps/s) | elbow (deg) | arm p2p (cm) | taps / Hz / heel lift (cm) |
|---|---|---|---|---|---|---|
| run in place | 4/6 -> 0/6 | 17.1 -> 0.3 | 1.84 -> 3.06 | 23 -> 95 | 8 -> 36 | |
| jog on the spot | 5/6 -> 0/6 | 17.0 -> 0.5 | 1.73 -> 2.82 | 29 -> 96 | 24 -> 35 | |
| march in place | 6/6 -> 0/6 | 17.9 -> 0.0 | 1.73 -> 1.91 | 25 -> 33 | 22 -> 43 | |
| stomp your feet | 5/6 -> 0/6 | 17.7 -> 0.1 | 1.87 -> 2.01 | | | |
| cross arms and tap foot impatiently | 4/6 -> 0/6 | 17.3 -> 0.7 | | | | 0 -> 6 / 2.9 Hz / 0.0 |
| tap your foot to the music | 5/6 -> 0/6 | 17.2 -> 0.2 | | | | 0 -> 5 / 2.0 Hz / 0.0 |

Foot contact drift (summed heel+toe, both feet) 110-150 -> 10-35 cm per clip. Dances / acting
(`structural-regress`): identical keys; quality scorecard unchanged (0.541).

## One-footed hops

"hop on one foot" was staged as `jump_tuck` legs + a `hop` root (one two-footed tuck jump, both knees up; s1805 retrieved
the two-footed CMU 49_02 hop): 6/6 broken. Words naming one-footed hops ("hops on the left foot", "on one foot ... hops",
"one-footed hop", hopscotch; or a bare "hops" beat under such a prompt) on `jump_tuck` / `march` / `stand` legs with a
`hop` or `stay` root now play a `hop` cycle on the spot (no retrieved segment): the free leg folds up behind (hip -28 /
knee 80) from the beat's start, the named foot (default right) hops every 520 ms: 40% flight with a 6 cm apex and the toe
pointing, then a 22 deg landing bend and push-off. A one-footed hop "forward" also stays on the spot (no travel yet).

| hop on one foot (6 seeds, recompiled UI decisions) | before | after |
|---|---|---|
| flights per clip | 1 (0 for s1805) | 4-5 |
| hops/s | - | 1.76-1.96 |
| flight apex (cm) | 50 (tuck jump) | 6.0 |
| free foot up (% of clip) | 12-14 (both feet) | 69-83 (one foot; the other 5-7) |

By eye 0/6 -> 6/6 one-footed hops (s1801 keeps its router point arm / forward lean).
