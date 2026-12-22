# Transitions between moves

How consecutive beats join: pops, dead stops, robotic blends. Measured on UI-path runs of multi-move prompts (6 seeds
each, 901-906, `scripts/structural-runs.ts`): "wave then bow", "clap then jump", "walk then wave", "sit down then
stand up and stretch", "point to the right then shrug", "salute then turn around". 36 runs, 51 beat boundaries. Before
and after compare the same saved decisions, recompiled with each engine (`--recompile`).

Tools:

- `npx tsx scripts/transition-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]`: per boundary, at
  60 fps with every layer on: peak joint angular acceleration and jerk, peak pelvis acceleration, onset sync and spread
  of the next move's joints, the dead lull between the motion leading into the join and the next move (`dip`: the
  slowest the hands/elbows/head/chest get, summed world speed in m/s; ~0.3-0.5 = only the idle layers move, a full
  stop), and the longest near-still run (`gap`, ms). Definitions in the script header.
- `npx tsx scripts/transition-sheet.ts <out.png> <run.json>... [--span 10]`: contact sheet around each boundary
  (front 3/4 and side). `--span N` spreads N frames from the start of the motion leading into the join to the next
  move's arrival, so variants with different boundary times stay comparable.

## What was wrong

Two kinds of boundary:

1. **Return to rest, then the next move** (11 of 51 boundaries: wave→bow s901/902/903/906, clap→jump s901-905,
   point→shrug s903/905). The first beat's `returnToRest` brought the arm all the way down and stopped. Only then did
   the next move start, from zero speed and with an ease-in. The body stood dead at neutral for 0.5-1 s between the
   two actions. Examples:
   - wave→bow: arm down, then 3 near-identical standing frames, then the bow (`out/transitions/base-span-wave_then_bow.png`).
   - point→shrug: the pointing arm dropped to the side, the figure stood, then both arms came up for the shrug.
   - clap→jump: hands to the sides, stand, then a 150 ms crouch.

   `dip` was 0.37-0.84 m/s on wave→bow and point→shrug, which is idle-only motion, a full stop. On clap→jump it was
   1.8-3.7 m/s: the wrist overlap lag already blurred it a little.
2. **Pose, hold, next move** (37 boundaries). These are deliberate holds. The idle and lively layers keep them alive,
   so `still` is mostly 0. There are no pops: peak upper-body angular acceleration at these joins is in the same range
   as inside the moves. Left as is.

Seen while measuring but not changed in this pass:

- The jump is staged as a 150 ms crouch, then a rise that starts at full speed (pelvis acceleration 234 m/s² at
  take-off). It hangs at the apex for 100 ms with zero vertical speed, then lands at full speed and rebounds in one
  frame (about 360 m/s²).
- Self-correct re-picks with a single candidate fail with `Decisions API 400: questions[0].choices array too short`
  (clap→jump s902/s905).

## Change: phrase overlap (`PHRASE.overlap`, default 0.75)

When a beat ends with its return to rest and another beat follows, the next move starts 75% of the return's duration
before the return lands. The two motions are composed per joint.

- In the window, each joint is `R(t) · R_end⁻¹ · B(t)`. R is the return on its own curve, its arm path cleared like
  any key pair. B is the next move as compiled from the return's end pose.
- A joint that only the return moves follows the return. A joint that only the next move moves follows the next move.
  A joint that both move gets both relative motions, so the pointing arm sweeps straight into the shrug.
- The root and the lift come from B.
- The window becomes keys every 40 ms (a dense chain, which the sampler interpolates C1). B's own keys inside the
  window keep their kind, role and beat (anticipation, apex) with composed poses. Window keys of the next beat have
  role `blend`.
- Every pose and arrival is unchanged. The clip is shorter by the overlap (0.4-0.73 s here), and the gap is gone.

Beats without a return, dances, real-motion segments and timeline clips compile exactly as before.
`HUMANOID_PHRASE_OVERLAP=0` (or `CompileOptions.phraseOverlap: 0`) restores the sequential join.

I checked 0.5, 0.75 and 0.9 on the sheets:

- 0.5: wave→bow still shows a standing frame, because the slow bow's ease-in barely moves at first.
- 0.75: one continuous motion. The bow is under way as the arm finishes coming down.
- 0.9: the bow starts while the arm is still high.

## Before / after (same decisions)

The 11 boundaries that changed (the other 40 are identical):

| metric | before | after |
|---|---|---|
| dip (m/s; ~0.4 = full stop), mean | 1.64 | 10.85 |
| dip, worst | 0.37 | 3.16 |
| near-still gap (ms), mean / worst | 92 / 183 | 47 / 100 |
| peak joint angular acc (deg/s²), mean | 22 900 | 15 100 |
| peak pelvis acc (m/s²), mean | 107 | 97 |
| onset sync (share starting in the same 2 frames) | 0.43 | 0.31 |

Per prompt, `dip` before → after:

| prompt | before | after |
|---|---|---|
| wave→bow | 0.44-0.56 | 3.2-4.3 |
| point→shrug | 0.37 / 0.84 | 3.3 / 4.5 |
| clap→jump | 1.8-3.7 | 16-25 |

By eye on the span sheets, for the 11 return boundaries:

- before: 0 fine, 11 off (a dead stand at neutral), 0 broken
- after: 11 fine, 0 off, 0 broken

The changes read as: the bow under way while the arm lowers, the point sweeping into the shrug, and the hands coming
down into the jump crouch. The jump crouch is still too quick, and that is the jump's own staging, not this change.

Sheets:

- `out/transitions/base-span-*.png` and `out/transitions/ov75-span-*.png` (wave_then_bow, clap_then_jump, shrug, rest)
- `out/transitions/ov50-span-wave_then_bow.png`
- `out/transitions/base-*.png` (fixed offsets around every boundary, all six prompts)

Guards:

- The structural regression set is byte-identical: no eval decision has a return followed by another beat.
- Quality scorecard: identical on all 20 prompts.
- Golden hashes: only `motionlib-golden.json` `bandai_guide_normal` changed. Its decision has a return followed by a
  beat, and with `phraseOverlap: 0` it reproduces the old hash.
- Test: `tests/humanoid/transitions.test.ts`.
