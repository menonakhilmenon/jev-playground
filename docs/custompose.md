# Custom poses vs engine-bound library poses

Self-correct (`docs/selfcorrect.md`) could replace a good library pose with a worse one, and a few common prompts came out
clearly broken on some seeds. A "walk forward" crouched and shuffled. A "wave goodbye" held its arm across the face.
This page shows the evidence, the cause, the fix, and the before/after counts.

## Evidence

UI-path runs (`scripts/structural-runs.ts`, the same request the dashboard sends: script planner fast, self-correct
2 rounds, real motion auto, timeline auto) used 10 everyday prompts with 8 seeds each (401–408). The front34 and side
contact sheets (`scripts/run-sheet.ts`) were classified by eye as fine, off or broken.

All 6 broken runs, and 3 of the off ones, were the same kind of failure. A self-correct `custom` pose (angle bins from
the text) or a `cycle` (a text-solved pose pair) had replaced a library pick that carries engine behaviour beyond its
joint angles:

| run | library pick | replaced by | what was lost |
|---|---|---|---|
| walk forward s402, s403 (and audit s301) | legs `march` on a `step_forward` beat | custom legs / cycle | the gait: it turned off, leaving a crouched shuffle with flared arms |
| wave goodbye s407, s408 (and audit s301) | right arm `wave` (has its own oscillation) | cycle of 2 static arm poses | the wave: the arm sticks out sideways or across the face |
| clap s401, s408 | both arms `clap` (contact pose) | cycle / custom arms | the hand contact: forearms crossed over the face |
| jump for joy s405 | legs `jump_tuck` (airborne) | custom legs | the jump: a lunge instead |
| sit down then get up s402 | legs `sit` (hipsDrop 0.8) | custom legs | sitting down: a squat instead |

The verifier judges still frames. From one frame it cannot see an oscillation, a gait, a jump or a clap, so it flags
these parts every time. The angle-bin custom then wins its noisy still-frame check and gets accepted. For example,
on walk s301 the intent check scored 0.08 on the good walk and 0.21 on the broken cycle. A custom part pose is joint
angles only (`CustomPartPose`), so whatever the engine attaches to the library pose is lost:

- the pose's own `cycle`
- `airborne`
- `hipsDrop`
- touch contact
- the gait (`GAIT_LEGS` turns the gait off for any other legs)

None of the 66 runs without an accepted custom or cycle broke.

## Fix: the engine-bound guard (`src/humanoid/engine-bound.ts`)

`engineBinding(beat, part)` names why a pick must not be replaced:

| binding | which picks |
|---|---|
| `oscillation` | the library pose has a `cycle`: wave, nod, head shake, march, ... |
| `airborne` | jump legs |
| `grounded` | `hipsDrop` legs: sit, squat, kneel, crouch, lunge |
| `contact` | `TOUCH_POSES` arms: clap, cover_face, hand_on_hip, cross_chest, hand_to_ear, salute |
| `locomotion` | legs on any beat whose root moves; arms on a `step_*` beat, where the arm swing is coupled to the gait |

Custom picks (`c_*`) and plain library poses stay free.

The guard is applied in three places:

- **Self-correct (`direct/selfcorrect.ts`).**
  - For a bound part, `availableLevels` offers only `repick` (other library poses, which keep their own behaviour),
    `script` and `keep`. It never offers `custom` or `reference`.
  - The `cycle` level is not offered when the beat's root moves, or when an arm or the legs already play an
    oscillating or contact pose (`cycleAllowed`). The head is excluded, so a nod in a dance beat does not block a
    cycle. Card-staged beats keep their card cycle.
  - As defence in depth, the corrections also check:
    - `correctOne` refuses a custom or reference pose on a bound part.
    - A whole-beat reference skips bound parts.
    - `buildCycle` never re-poses a bound part.
- **Subtree loop (`direct/subtree.ts`, opt-in `structural`).** A bound pick gets no angle-bin custom candidate, only
  the re-pick.
- **Option.** `selfCorrect.protectEngine` defaults to true. Setting it to `false` (request field; `structural-runs.ts
  --no-protect`) restores the old behaviour.

The guard is not applied in these places:

- `anchor/stage.ts`, where move cards stage their own reviewed poses.
- The actor-critic edits (`critic/edits.ts`, `critic/learn.ts`), which are off on the UI path.

## Before / after (same prompts, same seeds, fresh decisions)

`out/custompose/base` is main at 821a8e0. `out/custompose/fix` has the guard on. Each cell is fine / off / broken over
8 seeds, classified by eye on the sheets in `out/custompose/{base,fix}/sheets/`.

| prompt | before | after | notes |
|---|---|---|---|
| walk forward | 6 / 0 / 2 | **8 / 0 / 0** | before: custom legs over `march` (s402, s403) |
| wave goodbye happily | 6 / 1 / 1 | **7 / 1 / 0** | before: cycles over `wave` (s407 off, s408 broken). After: s402 is a hunched wave |
| wave hello | 8 / 0 / 0 | 8 / 0 / 0 | no customs either time |
| shrug | 0 / 8 / 0 | 0 / 8 / 0 | weak on every seed, before and after: the library `shrug` barely lifts the shoulders (not custom-related) |
| bow politely | 7 / 1 / 0 | 8 / 0 / 0 | |
| sit down then get up | 7 / 1 / 0 | **8 / 0 / 0** | before: custom legs over `sit` gave a squat (s402) |
| jump for joy | 6 / 1 / 1 | **8 / 0 / 0** | before: custom legs over `jump_tuck` (s405) |
| nod yes | 8 / 0 / 0 | 8 / 0 / 0 | no customs |
| point at something | 8 / 0 / 0 | 6 / 2 / 0 | after: s407 has a custom on a free arm (point too high, hand near the face); s405 has no custom and points across the body |
| clap | 6 / 0 / 2 | **8 / 0 / 0** | before: cycle or customs over `clap` (s401, s408) |
| **total (80 runs)** | **62 / 12 / 6** | **69 / 11 / 0** | |

The decisions change from run to run, so these counts are not paired. For a paired check,
`out/custompose/replay.ts` takes every saved broken or off baseline decision, applies the guard after the fact (each
bound part goes back to its primary library pick, and a refused cycle is dropped), and recompiles. All 9 runs from
this batch and the 3 from `out/audit-1222` read correctly afterwards: walk with arm swing, a real wave, hands meeting in
front, airborne, sitting on the floor. Sheets: `out/custompose/replay/sheets/{walk,wave,clap,jump_sit}_pair.png`, each
showing the original row and then the replayed row.

## Other checks

| check | result |
|---|---|
| Tier 1 hard fails (80 runs) | 1 before, 0 after |
| Self-correct final verify score (mean) | 0.602 before, 0.635 after |
| Realism (tree model, mean over 80 runs) | 0.504 before, 0.500 after; on the paired replays 0.645 before, 0.656 after |
| `scripts/structural-regress.ts` | 19/19 byte-identical; the guard does not touch the compiler |
| Offline scorecard (`quality-scorecard.ts`) | realism 0.536 before and after (identical; it compiles cached decisions without self-correct) |

The two realism results move in opposite directions and both differences are small. The realism model does not see
these failures. It scores a squat above sitting on the floor, and rates a crouched shuffle about the same as a walk.
The by-eye counts are the measure that matters here.

## Still open

- Customs on free parts can still be off, for example point s407: the arm too high, the hand near the face.
- Shrug is weak on every seed. That comes from the library pose, not from customs. Fixed in docs/shrug.md: the rig had no shoulder lift, and self-correct did replace the library shrug in 5/12 runs.

## Re-pick stays within the binding (2026-12-22)

After pointing added `point_side` to the library (docs/point.md), "wave hello" waved on 6 of 8 seeds instead of 8:
self-correct's `repick` level (still allowed for engine-bound parts) swapped `wave` for `salute` (s702) and
`point_side` (s708). Same blind spot as above: the still-frame verifier cannot see the oscillation. A re-pick of an
engine-bound pick now offers only library poses with the same binding (a wave re-picks only among oscillating arm
poses, a contact only among contacts, an aimed point only among points); `protectEngine: false` restores the full
list. "wave hello" seeds 701–708 after the change: 8/8 keep `wave`, all read as a wave
(`out/point/wavefix/`). Test: `selfcorrect.test.ts` "a re-pick of a bound pick offers only poses of the same kind".
