# Dance mode: dancing on a beat grid

Before this change, a named dance such as Gangnam Style was compiled like acting. Every beat got rest,
anticipation, overshoot and settle keys, keys were spaced by tempo words, and the gallop stopped while the arms
changed pose (about 1 s at reins -> lasso). Real dancing runs on a count: the legs never stop, phase changes land on
a count, only the parts that change move, and the entry and ending each last 1-2 counts.

With dance mode, beats that dance compile on a beat grid.

## When a beat dances

`src/humanoid/dance/plan.ts` (`planDance`) decides which beats dance:

- **Card beats.** A beat dances when it stages a key pose of an anchored card that has a tempo: `rhythm.bpm`, plus
  `class: 'dance'` or a `dance` block. That covers gangnam, YMCA, macarena, floss, chicken dance and the twist.
- **Script beats without a card.** The decision model is asked `b{i}__dance_tempo` (none | slow | medium | fast,
  i.e. 0/96/112/128 bpm). It is only asked when the beat's text mentions dancing and the plan has no anchor
  (`direct/dance-decide.ts`). An answer other than `none` sets `BeatDecision.dance.bpm`.
- **Timeline plans** (`timeline auto` with a plan timeline) keep their own timing and never dance.
- **Switches.** `HUMANOID_DANCE=0` turns dance mode off for A/B comparisons, and `CompileOptions.noDance` turns it off
  for one compile.

Consecutive dancing beats form one **run**: one grid and one continuous footwork. A run is made of **phases** of
whole counts. Consecutive beats that stage the two keys of one card cycle (reins_left then reins_right) merge into
one phase. Phase lengths come from the card's `dance.phaseCounts`: gangnam is 8 counts of reins and 8 of lasso, YMCA
is 2 counts per letter (`keyCounts`), and chicken is 4. If the card has no phase lengths, they are derived from the
cycle's `count x periodMs`, snapped to even counts. The A -> B cycle length snaps to 0.5/1/2/4 counts
(`cycleCounts`), and so does the lasso loop (`circleCounts`). A run fills at most `DANCE_MAX_MS` (11 s), so clips stay
under Tier 1's 15 s cap.

The beat's tempo, easing, hold, timing, cycles and alternate period are **ignored** inside a dance run. That is how
self-correct and revise stay on the grid: when they edit those fields, the beat is re-snapped, and no key moves (this
is tested). Edits to poses, custom poses, the circle size and the energy still apply.

## The card `dance` block

The block is optional and is validated by `normalizeDance` in `anchor/card.ts`:

```json
"dance": {
  "legs": "pattern",                     // 'pattern': symmetric stance + footwork; 'poses' (default): feet planted where the card's leg poses put them
  "footwork": { "pattern": "L l R r", "unit": 0.5, "dip": 0.05, "hop": 0.04, "shift": 0.08, "lift": 0.09, "out": 0.04, "heel": 8, "pump": 0.025 },
  "phaseCounts": { "reins_left": 8, "lasso_left": 8 },
  "keyCounts": 2, "cycleCounts": 2, "circleCounts": 2
}
```

## Footwork (`src/humanoid/anatomy/footwork.ts`)

The footwork is a small leg space with two-bone IK. `legFrameOf` reads each foot's position, yaw and pitch and the
pelvis from a pose, and `solveLegs` writes the legs back through `legIK`. The pelvis offset becomes root motion, so
a planted ankle stays still in world space.

- **Pattern strings.** Events are written `L l R r B b -`, one per `unit` counts. Upper case is an accented event,
  `B` is both feet and `-` is a rest. Gangnam's hop-step is `"L l R r"` with a unit of half a count:
  left-accent, left, right-accent, right. That gives the same-foot double accents the script validation asked for.
- **Weight and free foot.** The weight foot stays planted. The free foot leaves when the other foot's first event
  starts: its heel peels in the first 20%, it is in the air from 30% (lift `sin^1.5`), and it lands flat on its own
  next event. The pelvis shifts over the weight foot, and each event is a knee dip (`dipKernel`: down 32%,
  bottom 12%, up), deeper on accents. The airborne part is single-support: the free foot clears the floor by about
  5 cm and the weight foot never leaves it.
- **Hop and pump** (docs/structural.md). `hop` (m) springs the pelvis above the stance between events, with the
  full amount on accents and 30 % on soft events, so the vertical bounce is dip + hop. `pump` (m) bobs hands that
  are not overhead with the bounce. Gangnam: `dip 0.05, hop 0.04, lift 0.09, pump 0.025`.
- **Reach.** `reachable()` lowers the hips so both ankles stay within leg reach, so no knee hyperextends.
- **Cards without a pattern** use `PULSE` (`B`, one dip per count).

## The run (`src/humanoid/dance/run.ts`)

Keys are made every 1/12 count. They are `role: 'dance'`, `kind: 'pose'` on counts and `'hold'` in between, with
linear easing. The compiler plays them raw through a real-motion window, so the lag, idle and lively layers do not
smear the hits.

- **Entry** lasts 1-2 counts. If a foot has to move more than 5 cm, the entry is 2 counts: the pelvis moves over
  the first downbeat's weight foot by count -1.5, the other foot steps out on an arc, and the body sinks into the
  stance by count 0. The whole dance is translated so that the staying foot does not slide. Otherwise the entry is
  1 count. When the clip opens with a dance, the lead-in is half a count.
- **Upper body.** Only the parts that change move. Each A/B and phase change is a **hit**: `hit(u) = 1-(1-u³)²`,
  a fast arrival that decelerates into the count, held until the next change. Long swings (wrist travel > 0.45 m, the
  lasso raise) get a smooth one-count window instead. A fast swing gets a window sized by its travel, so wrist speed
  stays under about 3.5 m/s. Blends go through `anatomicalBlend`. Arm paths that would pass through the body get a
  cleared via key (`armIntrusion`).
- **Lasso.** The overhead circle phase is `phase0 + (count - c0) / circleCounts`: one loop every 2 counts, locked to
  the grid. `circleEntryPhase` starts the loop where the raise arrives.
- **Accents.** Each count adds a chest pop (+0.05 count) and a small head bob (+0.15). Both scale with the energy,
  and so does the footwork dip.
- **Energy.** The decision model is asked `dance_energy` (low | medium | high, fixed order). The question rides in
  the anchored card's existing staging call (`anchor/stage.ts`). The scales are 0.7 / 1 / 1.3.
- **Ending.** Without `returnToRest` it lasts 1 count: the hips settle partway up and the lasso stops overhead.
  With `returnToRest` it lasts 2 counts and reverses the entry. By N+0.5 the weight is on the entry's staying foot.
  From N+0.4 to N+1 the other foot steps back in under the hips. From N+1 to N+2 the body rises to standing, so the
  dancer ends where they started. The arms go to rest over 1-1.5 counts, and the lasso arm comes down in front of the
  face. The clip then ends with a 120 ms final hold, not the usual settle and hold.
- **Absorbed settle beats** (`plan.closers`, `isSettleBeat`). Feedback such as "the ending looks weird" makes revise
  add a beat that only goes back to rest after the dance: `returnToRest` on, every pose rest-like, no travel, no
  cycle. That beat does not become a separate acting move and hold (about 3 s). It becomes the run's 2-count closing,
  and the closing keys carry its beat index.
- **Swing windows.** A hit's window is sized from the wrist and elbow **path** along the anatomical blend, not the
  chord, because a shoulder swinging 160° moves the hand along a long arc. The window grows until the peak speed is
  under about 3.5 m/s (`swingWindow`). At the entry it can take up to the whole entry, and later up to half the
  previous phase. Targets are projected into the joint limits before interpolation, so a hit never stops dead at a
  limit.
- **Feasibility.** Every key goes through `projectFeasible`, so Tier 1 `anatomically_impossible` stays at 0.

`CompiledClip.dance` records the grid (`bpm`, `countMs`, `t0Ms` = first downbeat, entry/ending counts, phase
starts). Self-correct reads the beat's key moments from the counts (`keyMoments`).

## Tools

- `npx tsx scripts/dance-metrics.ts [--json out] [--recompile] <run.json...>` measures time to stance, the longest
  pause in leg and hips motion, beat alignment (velocity peaks within ±60 ms of a count or a half count), hits on the
  count (wrist arrivals within ±60 ms of a count), and time at rest, along with move-reference, reward and Tier 1/2 results.
- `npx tsx scripts/dance-visual.ts <run.json> <outPrefix> [--as-is] [--mp4] [--strip a,b]` renders front and side
  contact sheets, a dense 16-frame strip between counts a and b, and an mp4 with a count label and a click track on
  every count.

## Known limits

- **Soft balance check during the gallop.** The check uses a static support polygon. During the hop-step the free
  foot is in the air and the centre of mass is between the feet, so balance flags about 35-40 cm. The real dance is
  dynamic in the same way, with alternating single support at 132 bpm. Hard checks pass.
- **Cards with `legs: 'poses'`.** On chicken and YMCA, the feet stay where the first phase put them, and the knees
  only pulse. Steps between key poses are not choreographed.
- **Acting beats before or after the dance** compile as before, with their own anticipation and settle. The one
  exception is a pure settle-to-rest beat right after a run, which is absorbed into the run's closing. Only the dance
  run is on the grid.
- **Realism v2 score.** The realism model was trained on everyday mocap, not dance, and it scores dance clips lower.
  It reads perfectly planted feet (`ankles_speed_p10` about 0) and sharp hit onsets (`snap_start_frac`) as less real,
  so it drops by about 0.1 on Gangnam. The video judge's timing, foot contact and alive scores go up.
