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
is 2 counts per letter (`keyCounts`), and chicken is 4. A card with `repeats` plays its `sequence` that many times
(`repeatPasses`, YMCA below). If the card has no phase lengths, they are derived from the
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
  "footwork": { "pattern": "L l R r", "unit": 0.5, "dip": 0.05, "hop": 0.04, "shift": 0.08, "lift": 0.09, "out": 0.04, "heel": 8, "pump": 0.025, "heelPop": false },
  "phaseCounts": { "reins_left": 8, "lasso_left": 8 },
  "keyCounts": 2, "cycleCounts": 2, "circleCounts": 2,
  "repeats": 2,                          // passes of `sequence` per run (1-4)
  "between": { "key": "clap", "counts": 2 },  // a key pose (reviewed joints) held between passes
  "ending": "rest"                       // always close back to rest (arms down, feet in), as returnToRest would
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
  bottom 12%, up; on the measured shift `smoothDipKernel`, see "Smooth top of the bounce"), deeper on accents. The airborne part is single-support: the free foot clears the floor by about
  5 cm and the weight foot never leaves it.
- **Hop and pump** (docs/structural.md). `hop` (m) springs the pelvis above the stance between events, with the
  full amount on accents and 30 % on soft events, so the vertical bounce is dip + hop. `pump` (m) bobs hands that
  are not overhead with the bounce. Gangnam: `dip 0.05, hop 0.04, lift 0.09, pump 0.025`.
- **Reach.** `reachable()` lowers the hips so both ankles stay within leg reach, so no knee hyperextends.
- **Heel pop** (`heelPop`). The free heel rises and falls (sin²) over the first 60 % of its free window (`HEEL_POP`)
  instead of peeling off and staying up, so a step-touch keeps the toes on the floor and the heel is down before the
  pelvis heads over to that foot. In a run it pops only as far as the pelvis is over the weight foot (a key pose that
  sets the hips over one foot, the YMCA's C, cancels part of the shift away from it).
- **Measured groove** (`groove`, `grooveParts`; docs/groove.md). `groove: "<key>"` takes an AIST++ template
  (`anatomy/groove-data.ts`, generated by `scripts/aist-groove.ts` from dancers d01-d15): the weight transfer centred
  where real dancers centre it (near the beat, 0.6 count long) and/or their bounce curve over the count. `grooveParts`
  picks `shift`, `bounce` or `both`; unset `dip` / `shift` take the template's sizes. YMCA and floss use the shift.
- **Cards without a pattern** use `PULSE` (`B`, one dip per count).

## The run (`src/humanoid/dance/run.ts`)

Keys are made every 1/12 count. They are `role: 'dance'`, `kind: 'pose'` on counts and `'hold'` in between, with
linear easing. The compiler plays them raw through a real-motion window, so the lag, idle and lively layers do not
smear the hits.

- **Entry** lasts 1-2 counts. It is 2 counts when the arms' first swing needs more than a count at a real hand
  speed (`swingWindow`; rest to a Y overhead is about 1.1 m of hand path). If a foot has to move more than 5 cm, the entry is 2 counts: the pelvis moves over
  the first downbeat's weight foot by count -1.5, the other foot steps out on an arc, and the body sinks into the
  stance by count 0. The whole dance is translated so that the staying foot does not slide. Otherwise the entry is
  1 count. When the clip opens with a dance, the lead-in is half a count.
- **Feet that need no step stay put.** With `legs: 'poses'`, when no foot of the card's stance is more than 5 cm from
  where the dancer stands, the feet keep their place and turn-out (`keepFeet`); before, they slid up to 5 cm into the
  card's stance on the entry and back on the closing (the chicken dance's planted drift went 0.012-0.017 -> 0.003-0.005 m).
- **Upper body.** Only the parts that change move. Each A/B and phase change is a **hit**: `hit(u) = 1-(1-u³)²`,
  a fast arrival that decelerates into the count, held until the next change. Long swings (wrist travel > 0.45 m, the
  lasso raise) get a smooth one-count window instead. A fast swing gets a window sized by its travel, so wrist speed
  stays under about 3.5 m/s. Blends go through `anatomicalBlend`. Arm paths that would pass through the body get a
  cleared via key (`armIntrusion`).
- **Raises go up in front.** A hit that takes an arm between hanging (wrist 30 cm or more below its shoulder) and
  overhead (wrist above the head joint + 10 cm) along
  an anatomical path that passes through a T (wrist level with the shoulder, more than 42 cm out to the side, less
  than 25 cm in front) gets a path key half way with that arm raised in front instead (`frontVia`, `FRONT_RAISE`:
  forward and about 35° up). The swing window is sized by the path through that key (`swingTravel`), and the closing
  hit back to rest gets the same sizing (up to its two counts), so the hands never pop down from overhead. The
  rest -> Y raise of the YMCA went through a T that read as a wrong pose flashing before the first letter. The
  circling arm of a lasso keeps its own raise path.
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

## YMCA

The card (`data/anchor/cards/ymca.json`) has reviewed joints for every part of its five key poses, built by
`scripts/ymca-joints.ts` (`placeHand` and bone directions, feasible, balanced), so staging asks no angle questions and
self-correct leaves the staged parts alone (`cardStagedParts`). Before, the parts were solved from the card's text or
kept library poses, which gave a narrow Y (`raise_overhead`), an A whose hands stayed 17-51 cm apart, and a C with one
arm up and the other straight out: a slanted Y. `src/humanoid/dance/letters.ts` measures the letters
(`letterShape`, `letterFaults`); `scripts/ymca-metrics.ts` reports them over runs.

| key | shape (as staged) |
|---|---|
| y | straight arms 35° from vertical (V = 70°), a little in front of the shoulder line, hands 13 cm above the head |
| m | fingertips on the crown (3-4 cm from the head surface), elbows 33 cm out from the midline and 25 cm above the shoulders |
| c | both hands to the character's left (wrists 59 / 22 cm left of the chest): the right arm arcs over the head, the left curves up from below (elbow down), 53 cm between the hands, torso bent 15° into it, hips 3 cm onto the left foot |
| a | nearly straight arms (elbows 38°), fingertips touching (3 cm, wrists 9 cm) 17 cm above the head |
| clap | palm to palm at shoulder height in front of the face, fingers up, forearms rising 44° from the elbows; on the 'and' the same arms open the palms 27-29 cm (`dance.between.open`) |

The feet stay at the standing stance (no step). The run is Y M C A (two counts each), four claps (one per count), Y M
C A, then two counts back to rest (`ending: 'rest'`): 20 counts at 127 bpm plus the entry and the closing, about 11.8 s.
`repeatPasses` uses the script's own beats in order: a script that writes "Y M C A clap Y" keeps its six beats and
gets the missing M, C, A from the first pass; one that writes the letters twice gets the clap between. A run that does
not follow the sequence is left as it is. A repeated phase plays the earlier beat's pose but its keys carry the
latest beat so far (`label`), so each beat stays one span in time (the judges' beat ranges assume it; with the plain
labels a beat read as 0 ms long and failed `timing`). `DanceGrid.phaseBeats` / `phaseKeys` name each phase's beat
label and key (the critic's moments read them, so the clap is judged as the clap).

Results (8 seeds, `do the ymca dance`, Critic off, UI path; before = HEAD 902d552; medians over each letter's hold):

| measure | before | after |
|---|---|---|
| length, letters | 5.7 s, Y M C A once | 10.9 s, Y M C A, clap, Y M C A, back to rest |
| Y: V angle (narrowest arm from vertical) | 26-76° (12-33°) | 67° (34° / 34°) |
| M: fingertips to head; elbows out / above shoulder | 0.07-0.13 m; 0.41-0.47 / -0.08..0.06 m | 0.037 m; 0.33 / 0.25 m |
| C: wrists left of chest (left / right hand); same side | 0.70 / -0.10 m; no | 0.59 / 0.22 m; yes (gap 0.53 m, elbows 48°) |
| A: fingertip gap (max in hold); above head; elbows | 0.17-0.51 m (to 0.51); 0.11 m; 68° | 0.031 m (0.035); 0.17 m; 38° |
| entry: T frames before the downbeat | 133-267 ms | 0 |
| arrival vs the count (median) | -66..+132 ms | -66 ms |
| letter faults (`letterFaults`) | 4-7 | 0 |
| impossible frames, foot slide, wrist pops/s | 0, 0.005 m, 20-21 | 0, 0.001 m, 16.1-16.3 |
| Tier 1 / 2 failures | none | none |

Judges (`scripts/structural-judge.ts`, before vs after on the same seed): astra pairwise W/T/L 7/1/0 with Critic
off (combined 0.382 -> 0.411, n = 8) and 3/0/0 with Critic fast (0.383 -> 0.402); matches_prompt goes to the after on
all 11, weight and not_stiff go to the before on all 11 (the feet stay planted and the letters are held). Critic fast
accepted one edit in three runs (s403: the C's right forearm up 12°), and the letters still pass. Gangnam guards, the
other cards and acting are unchanged (`structural-regress.ts`: max key difference 0 except chicken, whose feet now stay
put, and robot 0.1 cm); eval20 realism 0.574, unchanged.

### Weight and bounce

The letters were right but the body was a post: a 2 cm knee pulse, feet and pelvis still, every letter held for two
counts. The astra judge gave weight and not_stiff to the old version on all 11 pairs. The card now dances the legs:

- `footwork: { pattern: "L R", unit: 1, dip: 0.055, shift: 0.045, heel: 14, heelPop: true }`: the weight goes onto the
  left foot on one count and the right on the next, with a knee dip on every count (down on the count, up on the 'and')
  and the free heel popping up a quarter count after it. The feet stay where the dancer stood (no step, no slide).
- **Hands held in contact stay put.** The bounce and sway made the secondary layer rock the arms (the A's fingertip gap
  rose to 4.6 cm in the hold, the M's hands lifted off the head). A held pose with both wrists above the shoulders and
  the hands together (wrists < 15 cm apart) or on the head (both wrists < 26 cm from the head joint) is a contact span
  (`DanceRunResult.contacts`): both arms are treated like a circling arm there (cycle-driven limbs: less drive, more
  damping, the shoulder holds against the trunk's sway). Gangnam's reins (hands low) and the other cards are untouched.
- **Tried and dropped: letter snaps.** Letter changes as late hits sized for a 4.2 m/s wrist peak (M in 0.75 count,
  C and the clap as a hit instead of an eased count) lost on the judge: astra 4/3/1 and combined 0.433, against 8/0/0
  and 0.447 for the same footwork with the eased changes; ease went to the old version on all 8 and not_mechanical
  mostly too. Faster windows also broke the 5 m/s smoothness check once the bounce is under the hands.

`scripts/ymca-metrics.ts` now reports the groove from the first downbeat to the last count (`grooveMetrics`) and
measures the arrival relative to the pelvis. Results (8 seeds, `do the ymca dance`, Critic off, UI path; before =
HEAD 6782a8b, medians):

| measure | before | after |
|---|---|---|
| pelvis vertical range per count | 1.9 cm | 5.1 cm |
| knee flexion range per count | 12.9° | 29.8° |
| lateral weight shift (whole run / per 2 counts) | 3.0 / 0.0 cm | 12.3 / 9.3 cm |
| ankle excursion from the downbeat (drift / lunge) | 0.1 cm | 2.5 cm (heel pop; planted drift 0.008 m, slide check ok) |
| Y V; M tip to head; C same side; A tip gap (max in hold) | 67°; 0.037 m; yes; 0.031 (0.035) m | 66°; 0.038 m; yes; 0.028 (0.036) m |
| letter faults, entry T frames, impossible, Tier 1 fails | 0, 0, 0, none | 0, 0, 0, none |
| arrival vs the count (pelvis frame) | -66 ms | -57 ms |
| pops/s | 16.1-16.3 | 14.5-14.7 |

Judges (`structural-judge.ts`, same seed before vs after): astra 8/0/0 with Critic off (combined 0.411 -> 0.442) and
3/0/0 with Critic fast (0.402 -> 0.448). Weight, not_stiff, overlap and natural go to the after on all 11, timing on
8 of 11; ease goes to the before on all 11 (the bounce's knee hits read as less eased). Gangnam and the other cards
and acting compile to the same clip ids (`structural-regress.ts`); eval20 realism 0.574, unchanged.

### Claps on the count

The single held clap between the passes (hands at mid-chest, forearms level and converging, which read as crossed
from the side) is now a clap on every count of a 4-count interlude: palm to palm on the count, open on the 'and'.

- Card: `dance.between = { key: "clap", counts: 4, every: 1, open: {...} }`. The clap key pose and its open pose come
  from `scripts/ymca-joints.ts` (`palmArm`: a grid search over the wrist's side offset and wrist joint for a given
  palm gap, palms facing, fingers up, forearms not crossed). `normalizeDance` reads `open` (arm joints only) and `every`.
- `repeatPasses` gives the interlude the card's counts, `cycleCounts = every` and `open`, whether the script wrote the
  clap or not; two clap beats in a row are one interlude. A run that is not repeated (it does not follow the sequence,
  or a letter has a cycle) keeps its phases but its clap still claps on the count.
- `compile.ts` builds the phase's B pose from `open`; `run.ts` adds a target per half count (clap on the count as a
  hit, open on the 'and' eased) and drops clap targets the next phase's swing has already started on. The interlude is
  entered with a via 35 % of the way toward the open pose at the midpoint: straight from the A the wrists swapped sides
  for about 190 ms on the way down (forearms crossed above the head); through the full open pose the swing-in peaked
  at 4.3 m/s against 2.6 and astra gave ease to the old version on 6 of 8.
- `letters.ts` `clapShape` (palm gap from the hand boxes, palms facing, forearms crossed seen from the front or 35° to
  either side, forearm rise, height); `ymca-metrics.ts` reports the clap section (crossing counted from a count before
  it, the swing in); `scripts/clap-frames.ts` renders large front / front34 / side frames at given counts.

Results (8 seeds, `do the ymca dance`, Critic off, UI path decisions; before = HEAD 58cbe3e):

| measure | before | after |
|---|---|---|
| hand contacts in the interlude | 1 (held) | 4 on 8 of 8 |
| palm gap on the counts / on the 'and' | 1.2-1.6 / 1.1 cm (held) | 0 (max 1.1) / 28.7-29.2 cm |
| forearms crossed (share of frames, incl. the swing in) | 0 | 0 (0.09 before the entry via) |
| hands above the chest joint / the shoulder line | 7.6 / -10.4 cm | 23.1 / 5.1 cm |
| forearm rise, palms facing (min) | 19°, 0.95 | 44°, 0.99 |
| wrist peak speed in the section | 4.6 m/s | 4.7 m/s |
| letters (Y V, M tip, C same side, A tip gap), faults | 66°, 3.8 cm, yes, 2.8 cm, 0 | 66°, 3.9 cm, yes, 3.1 cm, 0 (7 of 8; see below) |
| groove, impossible, slide, Tier 1, pops/s | 5.1 cm, 0, ok, none, 14.5-14.7 | same, 14.5-15.1 |

The A's "tip gap max" over its metric window rises from 3.6 to 9.1 cm: the window runs to 0.55 count before the
clap, where the hands now part on their way down; over the held A (to the departure) it is 3.6 cm in both. One run
(s403) had the LLM write the last beat as `y` with cycle `m`, so the run is not repeated (one pass; pre-existing) and
its last Y fails the letter checks; its clap claps on the count.

Judges (`structural-judge.ts`, same seed before vs after): astra 0/7/1 with Critic off (combined 0.443 -> 0.466, up
on all 8): every criterion ties on the 7 normal runs; the loss is s403's one-pass script (matches_prompt to the before,
timing / natural / not_mechanical to the after). With Critic fast 0/1/2 (combined 0.449 -> 0.453); both losses are
runs where the critic kept "gallop: dip 7 cm hop 2 cm" (pops/s 23, wrist peak 6.3 m/s). That edit alone loses to the
old version 2/2; with the same edit, held clap vs claps is 0/1/1. The 12-frame evidence board shows one or two frames
of the interlude, so astra mostly cannot see the claps. Gangnam, the other cards, acting and older YMCA decisions
compile to identical clips; eval20 realism 0.574, unchanged.

### Measured weight shift (AIST++ groove)

The weight shift now follows real dancers (`docs/groove.md`). Measured on the AIST++ keypoints of dancers d01-d15
(CC BY 4.0; aggregate statistics only), the weight moves *through* the beat: the transfer is centred 0.07 count after
it and takes 0.6 count (10-90 %), where the hand footwork finished it 0.29 count before the beat and held. The YMCA and
floss cards take that timing with `footwork.groove: "all", grooveParts: "shift"` (their own dip and shift sizes; the
heel pop stays procedural). The measured bounce shape and the real dancers' smaller amplitudes are available
(`grooveParts: "both"`, unset `dip` / `shift`) but lost on the judge.

Fresh UI runs (before = 6b6747f): astra 17/16/11 over 44 pairs (YMCA 6/4/1, floss 5/3/3; macarena and Gangnam, whose
engine output is unchanged, 6/9/7), combined 0.466 -> 0.486 on YMCA Critic off; ease goes to the new version on 16 of
22 changed pairs (YMCA 10 of 11). Letters, claps, hard fails, acting and eval20 (0.574) unchanged. Its cost, YMCA
pops 15 -> 19 /s, is fixed below.

### Heel pop on the measured shift

The measured shift raised YMCA's pop rate 15 -> 19 /s, all of it in the legs (`out/heelpop/pops.ts` splits pops by leg
and by phase in the count). Two causes:

- **The heel pop landed mid-transfer.** The measured transfer has no hold: the pelvis arrives over the weight foot
  0.57 count after the event and leaves at once. The `HEEL_POP` window (heel down by 0.6) was scaled by how far the
  pelvis was over the weight foot *at that frame*, and that ratio saturated (`min(1, ...)`) while the pelvis was still
  moving: a kink in the heel, so a free hip / knee pop 0.43 count after every event (the 0.4 bin: 128 -> 0).
- **The reach clamp at the top of each rise.** With the pelvis still shifted at the top of the bounce, the far leg ran
  into its reach and `reachable` lowered the pelvis with a hard `max(0, need)`: a kink in the pelvis height and a pop
  in both legs (the 0.7-0.8 bin: 832 -> 680 leg pops over 8 runs).

Fixes (only footwork on the measured shift, `grooveShifts(spec)`; other cards and the hand path are unchanged):

- `footwork.ts` `HEEL_POP_GROOVE`: the pop is timed off the transfer. It rises 0.05 count after the pelvis crosses the
  midline onto the weight foot and is down 0.17 count before it crosses back (YMCA's "L R": 0.12 -> 0.90 of the count,
  sin², peak 0.51 with the pelvis over the weight foot).
- `run.ts` `footworkOn`: one heel scale per free window (constant while the heel is up, so no kink): the pelvis where
  this transfer arrives, over the legs base both then and when the heel lands (so a key pose that blends in late in
  the count, like the C's hips onto the left foot, is counted). Scaling by the arrival alone (v1) failed Tier 1 balance on 8 of 8 runs: a heel more
  than 3 cm up drops that foot from the support polygon, and before the C the centre of mass was 11 cm outside.
- `reachable(f, soft)`: the pelvis lowering eases in over need in [-3, 3] cm (quadratic, never above the hard clamp,
  at most 7.5 mm lower), so the pelvis height stays C1.

Tried: a smooth limiter on the instantaneous ratio (smoothstep, any width) and a heel driven by the pelvis position
(steeper than the time window: 20-22 pops/s); sin⁴ in the window (narrower peak, 17 pops/s); soft widths 1.5-8 cm
(wider = fewer pops but a shallower bounce; 3 cm kept the dip at 4.8 cm).

Results (fresh UI runs `do the ymca dance` s431-438 Critic off and s431-433 Critic fast; before = the same decisions
compiled at 3d51d37; floss s611-618 off and s611-613 fast):

| measure | before | after |
|---|---|---|
| YMCA pops/s, off / fast | 19.1 / 19.1 | 15.5 / 15.5 |
| leg pops/s (free leg in the grid; weight leg) | 12.9 (5.5; 5.2) | 9.6 (3.0; 5.1) |
| floss pops/s, off / fast (entry and exit: soft reach) | 7.1 / 8.2 | 6.0 / 7.1 |
| pelvis dip (beat-locked) / per count | 5.0 / 5.1 cm | 4.8 / 4.9 cm |
| knee flexion range (beat-locked) | 27.9° | 18.8° (held-out AIST++ 22.3°, template 16.6°) |
| lateral shift, transfer centre, 10-90 % | 9.2 cm, +0.08, 0.60 | 9.5 cm, +0.08, 0.61 |
| free ankle rise (heel pop) | 2.7 cm | 3.3 cm |
| letters, claps, faults, slide, Tier 1, realism v2 | Y 66°, M 3.8 cm, A 3.0 cm; 4 claps; 0; 0.008; 1.0; 0.298 | same |

The knee range drops because the free knee no longer snaps nearly straight at the top of the rise. Astra pairwise
(after vs before): YMCA off 7/1/0 (weight 7/1/0, not_stiff 8/0/0, natural 7/1/0, not_mechanical 4/4/0, foot_contact
0/5/3), YMCA fast 3/0/0 (foot_contact 0/1/2), floss 6/5/0 (ease, not_mechanical and natural 6/5/0); combined
0.493 -> 0.488 (off), 0.486 -> 0.482 (fast), 0.403 -> 0.408 (floss). `structural-regress.ts` 18/18 identical, eval20
0.574, 761 tests (two new in `groove.test.ts`).

### Smooth top of the bounce

After the heel-pop fix YMCA still popped 15.5 /s, 9.6 /s of it in the legs, almost all at 0.7-0.8 of each count in
both legs (680 of 816 leg pops over 8 runs; 5.1 /s in the weight leg). The cause was the dip shape: `dipKernel`'s rise
(a half cosine to 0.82) and the next event's descent (sin² from 0.68) overlap there, so the pelvis acceleration
jumped twice in 0.14 count (peak jerk about 5100 /count³ per metre of dip) while the soft reach limit flattened the
top. The pelvis height turned from rising to falling within two frames, and the hip and knee speeds kinked with it.

- `footwork.ts` `smoothDipKernel` (only footwork on the measured shift with a procedural dip, `groove` +
  `grooveParts: "shift"`: YMCA and floss): one smooth periodic bounce per token, `0.5 + 0.5 cos(φ(u))` with
  u = time from the bottom and φ(u) = 2πu - 0.2 (1 - cos 2πu). Bottom +0.12 after the event (unchanged), top at
  0.68 (`SMOOTH_DIP_TOP`), a quicker descent and slower rise like before. Each event owns the window from the top
  before it to the top after it (as `grooveKernel` does), so equal events tile into a C∞ curve, and an accent or the
  final dip changes one window and stays C1. Peak jerk drops to about 240 /count³ per metre.
- The warp keeps the body's speed peaks on the count and the 'and'. A plain raised cosine (top at 0.62) removed
  more pops (leg 3.8 /s) but moved the descent's speed peak 60 ms before the count: `dance-metrics.ts` beat
  alignment 0.57 -> 0.28. Warp 0.1 / 0.15 / 0.2 / 0.25: leg pops 4.7 / 4.9 / 5.4 / 6.3 /s, alignment 0.39 / 0.51 /
  0.58 / 0.58.
- Tried, on the plain cosine: soft reach widths 1.5-6 cm (narrower brings the reach pops back: 11.6 leg pops/s at 0;
  wider flattens the bounce and pops more), a C2 heel bump (`w³(1-w)³`, `w²(1-w)²`) and other heel landings (0.1-0.32
  count before the transfer): none better than the current heel.

Results (fresh UI runs `do the ymca dance` s451-458 Critic off and s451-453 Critic fast; floss s631-638 off and
s631-633 fast; before = the same decisions compiled at 09fb00a):

| measure | before | after |
|---|---|---|
| YMCA pops/s, off / fast | 15.5 / 15.7 | 11.1 / 11.2 |
| leg pops/s (weight leg; free leg in the grid) | 9.6 (5.1; 3.0) | 5.5 (0.2; 3.7) |
| leg pops at 0.7-0.8 of the count (8 runs) | 680 | 204 |
| floss pops/s, off / fast | 5.7 / 6.4 | 5.6 / 6.6 |
| pelvis dip (beat-locked), bottom phase | 4.8 cm, 0.13 | 5.1 cm, 0.12 |
| knee flexion range (beat-locked) | 18.8° | 19.7° |
| beat alignment (speed peaks on the count / half count) | 0.57 / 0.71 | 0.58 / 0.73 |
| letters, claps, faults, slide, hard fails | Y 66°, 4 claps; 0; 0.008; none | Y 67°, same |

The heel landing (0.8-0.9 of the count, free leg) is now most of what is left. Astra pairwise (after vs before) is
0/11/0 on YMCA and 0/11/0 on floss, a tie on every criterion in every pair (foot_contact included; the 12-frame boards
differ by under a centimetre); combined 0.472 -> 0.471 (YMCA) and 0.411 -> 0.415 (floss). `structural-regress.ts`
18/18 identical (other cards keep `dipKernel`), eval20 0.574, 762 tests. Chart: `out/bouncetop/leg_speed.png`.

## Tools

- `npx tsx scripts/dance-metrics.ts [--json out] [--recompile] <run.json...>` measures time to stance, the longest
  pause in leg and hips motion, beat alignment (velocity peaks within ±60 ms of a count or a half count), hits on the
  count (wrist arrivals within ±60 ms of a count), and time at rest, along with move-reference, reward and Tier 1/2 results.
- `npx tsx scripts/ymca-metrics.ts [--json out] [--recompile] <run.json...>` measures each YMCA letter's held shape
  (sampled through every layer), the arrival on the count, T frames in the entry, and the guards.
- `npx tsx scripts/groove-metrics.ts [--recompile] [--footwork '{json}'] <run.json...>` measures the groove (beat-locked
  dip, bottom phase, lateral shift and its transfer timing, knee range) next to the AIST++ held-out dancers.
- `npx tsx scripts/dance-visual.ts <run.json> <outPrefix> [--as-is] [--mp4] [--strip a,b]` renders front and side
  contact sheets, a dense 16-frame strip between counts a and b, and an mp4 with a count label and a click track on
  every count.

## Known limits

- **Soft balance check during the gallop.** The check uses a static support polygon. During the hop-step the free
  foot is in the air and the centre of mass is between the feet, so balance flags about 35-40 cm. The real dance is
  dynamic in the same way, with alternating single support at 132 bpm. Hard checks pass.
- **Cards with `legs: 'poses'`.** On chicken and YMCA, the feet stay where the first phase put them (or where the
  dancer stands, when that is within 5 cm). The YMCA shifts its weight with heel pops; real steps between key poses
  are not choreographed.
- **Acting beats before or after the dance** compile as before, with their own anticipation and settle. The one
  exception is a pure settle-to-rest beat right after a run, which is absorbed into the run's closing. Only the dance
  run is on the grid.
- **Realism v2 score.** The realism model was trained on everyday mocap, not dance, and it scores dance clips lower.
  It reads perfectly planted feet (`ankles_speed_p10` about 0) and sharp hit onsets (`snap_start_frac`) as less real,
  so it drops by about 0.1 on Gangnam. The video judge's timing, foot contact and alive scores go up.
