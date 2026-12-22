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

3. **Into and out of a jump** (clap→jump, all 6 seeds). The jump was staged as a 150 ms crouch, then a rise that
   starts at full speed (pelvis acceleration 234 m/s² at take-off). It hung at the apex for 100 ms with zero vertical
   speed, then landed at full speed and rebounded in one frame (265-338 m/s² peak per clip). See "Jumps" below.

Seen while measuring but not changed:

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

## Change: physically staged jumps (`JUMP_STAGING.physical`)

The reference is a real CMU jump (16_01):

- a ~500 ms countermovement that drops the pelvis about 18 cm
- a ~200 ms push-off
- a parabolic flight
- a ~150 ms landing bend of about 8 cm
- pelvis acceleration within about 25 m/s²

Other real jumps (143_06, 49_02) peak at 93-130 m/s² at their landings.

`planJump` (compile.ts) replaces the rise / hang / fall keys of an airborne-legs beat with dense frames. The pelvis
height is the master curve:

- **Countermovement.** 0.7 × the airborne transition time, clamped to 280-600 ms (it was 150 ms).
- **Push-off.** Constant acceleration up to the take-off speed `sqrt(2 g h)`. The feet stay planted, and the legs
  extend along the crouch→stand line to match the pelvis height. They are 80% extended at take-off, so the knees are
  not locked straight.
- **Flight.** A parabola under gravity. The knees finish extending in the air and tuck to the target legs at the
  apex, then mirror on the way down, so the leg path is C1. The lift is what the curve leaves above the grounded
  height. A hop's root travel happens in the air.
- **Landing.** Constant deceleration from the touch-down speed to rest in 150 ms. The knees bend as deep as that
  needs, at most 0.6 of the crouch.
- **Recovery.** Unchanged.

The upper body reaches the target pose by the apex. Keys: `apex` (selfcorrect key moment), `air`, and `land`.
`HUMANOID_JUMP=0` restores the old staging. Hops without airborne legs are unchanged.

Measured on clap→jump, 6 seeds, whole clip at 60 fps:

| metric | before | after |
|---|---|---|
| pelvis vertical acceleration, peak | 265-338 m/s² | 52-84 m/s² |
| pelvis vertical acceleration, p99 | 89-147 m/s² | 44-47 m/s² |
| knee angular acceleration, peak | 17-27k deg/s² | 34-37k deg/s² |

- The knee rise comes from the fast 120-150 ms tuck and untuck of a ~0.4 s flight. Real jumps 143_06 and 49_02 peak
  at 35-43k deg/s².
- In flight the pelvis decelerates at about g. The test checks a mean between -6 and -14 m/s².
- Across all 51 boundaries, peak pelvis acceleration at the joins dropped from a mean of 35 to 22 m/s², and the P90
  from 205 to 71.
- By eye (`out/transitions/jump-full.png` before/after, `jump-full-2.png`, `jump-span-clap_then_jump.png`): before,
  0/6 fine (all off: instant crouch, apex hang, landing slam). After, 6/6 fine: a crouch with the arms dropping, an
  extension, a short flight, and a landing bend.

## Before / after (same decisions), phrase overlap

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
- Jumps: the structural set and the scorecard are again identical (neither has a jump). No golden hash changed. Two
  tests that encoded the old staging now check that every airborne key floats exactly its lift
  (engine.test), and that only `apex` / `air` keys are off the floor (grounding.test).
- Golden hashes: only `motionlib-golden.json` `bandai_guide_normal` changed. Its decision has a return followed by a
  beat, and with `phraseOverlap: 0` it reproduces the old hash.
- Test: `tests/humanoid/transitions.test.ts`.

## Change: landing recovery (`JUMP_RISE_MS`, `JUMP_RETURN_LEAD`)

**What was wrong.** After the last jump of a clip, one eased `recover` key stood the figure back up 0.7 × T after
the landing bend, which was about 210 ms. The pelvis got back to standing 130 ms after its lowest point. Then it stood
dead still with the arms frozen in the jump pose for about 650 ms before the return to rest. By eye, all 22 physically
staged final jumps (36 UI runs, below) were **off**: the bend was gone by about 260 ms after touch-down, then a frozen
stand.

**Reference.** CMU jump landings followed by more than 1 s on the ground: 17 landings in 16_01, 13_10-12, 14_07-08,
118_01/05/10, 143_06, 49_02, 141_05-06. Aggregate statistics only, from mocap.cs.cmu.edu (NSF EIA-0196217). Medians
with the IQR:

- Lowest point 175 ms after touch-down (150-240).
- From the lowest point, the pelvis is back 25 / 50 / 75 / 90% of the way to standing in 110 / 290 / 520 / 570 ms. The
  spread is wide (90%: 260-1060 ms): a quick start out of the bend, then a long settle.
- Within 1.5 cm of the lowest point for about 120 ms.
- Trunk pitch at the lowest point is within about 1° of touch-down (IQR −1.5 to +5°). There is no systematic extra lean,
  so none was added.

**Change.**

- `planJump` also returns `rise`: frames every 33 ms from the lowest point back to the stand over `JUMP_RISE_MS` =
  750 ms. The pelvis height follows `jumpRiseCurve`, a velocity profile ∝ s(1 − s)², so g = 6s² − 8s³ + 3s⁴. It
  starts from rest, peaks a third of the way through, and settles in with zero jerk. The legs follow the same
  crouch → stand line as the landing, with the feet planted.
- With a return to rest, the upper body starts back `JUMP_RETURN_LEAD` = 0.3 into the rise, on the return's own
  easing and duration. The arms come down while the knees straighten. The legs come from the rise, frame by frame.
  The last frame is the return key.
- Only the last beat's physical jump changes. A jump followed by another beat already rises inside the next move
  (jump→wave, r50 180-380 ms). `HUMANOID_JUMP=0` is unchanged.

**Before / after (same decisions).** 36 UI runs (`scripts/structural-runs.ts`): "jump", "jump for joy", "hop in
place", "jump forward", "clap then jump" and "jump then wave", seeds 1001-1006. All were recompiled with each engine.
22 runs end on a physically staged jump. The other 14 are unchanged:

- 10 play a real-motion segment (CMU 49_02 jump/hop).
- 4 jump before another beat.

The 22 changed runs, median [range]:

| metric (from the lowest point unless noted) | before | after | CMU |
|---|---|---|---|
| back 25% | 58 ms [50-100] | 167 ms [158-183] | 110 |
| back 50% | 83 ms [75-150] | 275 ms [250-292] | 290 |
| back 75% | 108 ms [100-200] | 392 ms [358-417] | 520 |
| back 90% | 133 ms [117-250] | 483 ms [425-567] | 570 |
| peak rise speed | 0.78 m/s | 0.21 m/s | ~0.4-0.6 (frame-difference noise included) |
| within 1.5 cm of the lowest point | 75 ms | 183 ms | 117 |
| landing depth, time to lowest, knee at lowest | 7.4 cm, 100 ms, 49° | unchanged | 11 cm, 175 ms, ~50° |
| peak pelvis acceleration around the landing | 45 m/s² [41-67] | 47 [43-75] | – |

The touch-down spike itself is unchanged. The landing frames are identical; the change in the peak is the sampler's
smoothing near the next keys.

**By eye.** Landing sheets show frames at −200, 0, 80, 160, 260, 360, 480, 600, 750, 950 and 1200 ms around each
touch-down, front-¾ and side:

- Before: 0/22 fine, 22 off, 0 broken.
- After: 22/22 fine. The knees stay bent through about 360-480 ms, rise by 600-750 ms, and the arms come down as the
  legs straighten.

Sheets:

- The clearest pair is `out/landing/pair-base.png` vs `out/landing/pair-rise2.png` (jump s1002, jump for joy s1003,
  clap→jump s1002).
- Per prompt: `out/landing/base-<prompt>.png` and `out/landing/rise2-<prompt>.png`.

**Not changed here.** Real-motion jumps are covered in the next section.

**Guards.**

- The structural regression set is byte-identical: no eval decision ends on a jump.
- Quality scorecard: identical on all 20 prompts.
- No golden hash changed.
- Test: `tests/humanoid/transitions.test.ts`, "jump landings". It checks a final jump: 50% back no sooner than
  200 ms, 90% no sooner than 400 ms, knees still bent 250 ms after the landing, the arms already moving at 0.6 of the
  rise, and pelvis acceleration under 4 m/s² through the rise. Under `HUMANOID_JUMP=0` it fails.

## Change: recorded jumps end standing (`trimAirborneEnd`, `settleLegs`)

**What was wrong.** 8 of the same 36 runs play a CMU real-motion jump as a whole-body segment:

- `cmu_49_02_jump_hop@0-49`: jump s1004, hop in place s1004, jump→wave s1003 and s1004.
- `cmu_118_10_jump@0-71`: jump forward s1001, s1002, s1003 and s1005.

Before this change:

- **49_02 was cut at the apex of the next hop**, with 17.5 cm of lift on the last frame. After the real window the body
  floated down to the floor over about 470 ms in the return key, then stood with the knees bent 38-48° and the pelvis
  pitched 17°.
- **118_10 ends while the knees still absorb the landing** (31-34°). Whole-body segments keep their end legs, feet
  planted, for the rest of the clip and for the next beat (`carryLegs`). The figure stayed hunched to the end. In
  jump→wave s1004 it waved from a half squat.

By eye: 0/8 fine, 5 off (bent-knee end stance), 3 broken (the float-down).

**Change.**

- `trimAirborneEnd` runs in `adaptSegment`. A segment that ends more than 3 cm in the air loses its trailing airborne
  frames and the push-off before them, so it ends at the bottom of its last landing (lowest grounded pelvis). It is
  kept as is if that would cut more than half of it.
- `settleLegs`: after a whole-body segment of a jump or hop beat (airborne legs, root `hop`, or a recorded lift), if
  the knees end bent (mean over 12°), the legs stand up with the feet planted:
  - the pelvis turns to the rest pelvis;
  - each foot turns flat, keeping its recorded heading;
  - both ankles go to the flat-foot height over the recorded floor contact, lowered by the drop that leaves the
    straighter knee at 4°;
  - two-bone IK solves each leg.

  The rise uses `jumpRiseCurve` over `JUMP_RISE_MS`, with the return to rest (if any) eased in alongside it. The next
  beat then carries the straightened legs.

**Before / after (same decisions, the 8 runs).**

| | before | after |
|---|---|---|
| knees at clip end (l/r) | 31-39 / 34-48° | 4-5 / 4-13° |
| pelvis pitch at clip end | 0-17° | 0° |
| foot travel during the stand-up (foot midpoint) | – | ≤ 1.8 cm (49_02, the foot flattening off its toes), ≤ 0.2 cm (118_10) |
| float-down from the air after the real window | 3 runs, 17.5 cm over ~470 ms | none |

By eye: before 0/8 fine (5 off, 3 broken). After 8/8 fine: the recorded landing, then a stand-up into a straight
stance, and the wave from a straight stance.

Sheets:

- `out/landing/seg49-base.png` vs `out/landing/seg49-settle.png` (jump s1004, jump→wave s1004).
- `out/landing/seg-base.png` vs `out/landing/seg-settle.png` (jump forward s1002).
- `out/landing/seg-rest-settle.png`.

**Still open.**

- The 49_02 segment's first jump barely leaves the floor in the engine (lift < 1 mm). It reads as a deep bob, not a
  jump.
- "jump forward" s1004 was decided as a single `step_forward` with no jump.
- "jump then wave" s1005 is a `tiptoe` hop without airborne legs (the old keyed hop arc, no landing bend).

All three are decision or library issues, not landing staging.

**Guards.**

- The structural regression set is byte-identical, and so is the quality scorecard (20 prompts).
- No golden hash changed. The full vitest suite passes.
- Tests: `tests/humanoid/transitions.test.ts`, "recorded jumps".
