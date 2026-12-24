# One-foot hops, skipping, hopscotch, balancing on one leg (hop.ts)

"hop on one foot", "hop on your left foot", "hop forward on one leg", "hop three times on your right foot", "skip
happily", "play hopscotch" and "balance on one leg" are staged by `src/humanoid/hop.ts` for the whole clip.
`HUMANOID_HOP=0` gives the old behaviour (byte-identical clips: the 42 before-runs recompile to the same JSON).
Yoga balances ("tree pose", "stand on one leg yoga") go to jugyoga.ts first (docs/jugyoga.md).

## Why it broke (audit 2026-12-23e; UI-path runs seeds 4201-4206, `out/hop/before`)

- **"hop on one foot"** got jump_tuck legs on a hop root. A retrieved two-footed CMU hop (49_02) was picked, and
  legcycle.ts's `hop` cycle played it as a stand on one leg with the pelvis bobbing 6 cm. The ~140 ms "flights" had the
  stance knee straight, no toe-off and no landing absorb, and the arms stayed at rest or a hand stayed on the hip. A
  set-up beat (s3902) lifted the wrong leg (kick_right) before hopping on the left. By eye it was walking in place.
- **"hop forward on one leg"** had a step_forward root, so no leg cycle ran: a kick_right pose and one step, with
  0 one-foot hops.
- **"skip happily"** was a march in place, or two walking steps: 0 hops.
- **"play hopscotch"** hopped on one foot in 4/6 runs (no two-foot landings, no grid) and did one two-foot jump in 2/6.
- **"balance on one leg"** was a kick_right pose: the free foot was up 0.55 s in 4/6 runs, and never in one run.

## What it does

- **Words** (`hopOf`, on the prompt).
  - One-foot hops: "hop ... on one / the left / your right foot / leg", "one-legged hops", "on one foot ... hop".
  - Skipping: "skip" followed by an adverb, a direction or nothing.
  - Hopscotch: "hopscotch".
  - Balance: "balance / stand / pose / hold on one / the left ... leg / foot", "flamingo stand".
  - The foot comes from the prompt, else from the script's words ("hops several times on the left foot"), else from
    the seed. The count comes from the prompt only ("three times", "twice", "5 hops"). "forward", "across", "along",
    "down the street" travel. A skip travels unless it says "in place".
  - Left alone: "hop in the car", "hop on the bus", "hip hop dance", "hop up and down" (two feet), "bunny hop", "skip
    breakfast / class / the intro / a beat", "skip to the end", "skip rope", "balance a book on your head".
- **Run.** Every beat of the clip, like the swim. It takes the place of every other staging, a card's too. It starts
  from the standing rest after the lead-in and is played raw in a real-motion window. Self-correct keeps every part
  (`hopPart`). The beats share the time: the first beat is the lead-in, the last one the finish.
- **The solve.** The clip is planned as foot contacts (where and when each foot is on the floor) and flights, then
  solved per frame (30 fps) on the fall pass's body model (`fall.solveBody`): each foot gets an ankle target and a
  pitch (two-bone `gait.solveLeg`, knee forward), the arms get direction poses, and the anatomy projection runs.
  - In the air the pelvis follows a ballistic arc (take-off speed g x flight / 2).
  - On the floor it follows a Hermite curve that meets the flights' speeds, with a dip: the stance knee absorbs the
    landing and extends to push off.
  - A planted foot rolls up onto its toe only as far as the pelvis' height needs. The toe stays put, so take-offs and
    landings are on the forefoot and nothing slides.
  - At take-off and touch-down the foot eases along the floor to and from its contact point over ~50 ms (no
    acceleration spike), keeping the body's vertical speed.
  - In single support the pelvis sits over the stance foot. The offset is solved once so the centre of mass is over
    the foot's middle, with the free leg tucked or raised.
- **hop:** weight onto the stance foot, the free foot up behind (thigh ~15 deg forward, knee ~90-95, the ankle 0.27 m
  behind and 0.51 m under the hip), the arms out ~40 deg and a little bent (lifting ~14 deg at each take-off).
  - Timing: 260 ms on the floor and 230 ms in the air (~2 hops/s).
  - Count: the words' count, else 6-9 by the beats' time.
  - Forward: 0.4 m a hop with a 9-11 deg lean.
  - The free foot comes back down beside the stance foot at the end.
- **skip:** step-hop alternating. A step onto a foot, a hop on it, then a step onto the other foot (250 ms on the floor
  between two 190 ms flights).
  - The swing knee is driven up in front (thigh ~65 deg) through the other foot's hop, and the opposite arm swings
    forward (elbow ~75 deg).
  - The pelvis sways toward the support, speeds up to ~0.95 m/s, and slows to a stop with the trailing foot stepping up.
  - 8 hops by default.
- **hopscotch:** a chalk grid on the floor (props.ts `hopscotch`: 0.42 m squares, 1-3 single, 4|5 double, 6 single,
  7|8 double, and a half-round "home").
  - Out: hop, hop, hop on one foot into 1-3, land on both feet astride 4|5, jump onto one foot in 6, land on both in
    7|8.
  - A jump turn (340 ms flight, the arms pulled in, the yaw spread from just before the take-off to just after the
    landing).
  - Back the same way and out past square 1 onto both feet, facing back the way the figure came. The head looks down at
    the grid.
- **balance:** the free knee raised in front (thigh ~75 deg), the arms out ~52 deg, and a 3-5 s hold with small
  corrections.
  - The pelvis sways ~1 cm (a few 0.3-0.9 Hz sines).
  - The arm on the side the body sways to comes out, and the trunk leans against the sway.
  - The foot goes back down at the end.
- The cycle numbers are typical values for one-leg hopping in place (2-2.5 Hz, flights of 0.15-0.25 s) and children's
  skipping. No mocap is used.

## The judge (judge/checks.ts, `clip.hop`)

- `clip.hop: [{ kind, t0, t1, air: [a, b][], dyn }]`. Inside the window the decision's hop root no longer skips the
  whole beat.
- **feet_grounded** is skipped only inside the flights (±40 ms). Stance frames are checked, and a stance foot up on its
  toe (the take-off / landing) counts as standing.
- **foot_sliding:** a foot counts as planted only outside the flights.
- **balance** is skipped for hops, skips and hopscotch (`dyn`: a moving support, as a walk is). A held one-leg balance
  is checked: the CoM has to be over the stance foot.
- The `hopscotch` grid is never a seat.

## Results (`scripts/hop-metrics.ts`, `out/hop/{before,after}`, seeds 4201-4206, fresh UI-path runs)

Medians over 6 runs a prompt. The metric columns:

- **hops:** airborne phases with the same single foot down before and after.
- **air2:** airborne phases that land on both feet.
- **flight:** median airborne time (ms).
- **clear:** the stance foot's highest sole point in a flight (cm).
- **free:** the free foot's highest sole point (cm).
- **knee:** the free knee's flexion (deg).
- **rate:** hops per second.
- **count:** hops / the named count.
- **travel:** the pelvis' start-to-end distance (m).
- **one:** the longest single-support window (s).
- **sway:** the CoM's RMS in that window (cm).

A foot is "down" within 2.5 cm of the floor, so the measured flights are ~40 ms shorter than the planned ones (the toe
peels off).

| prompt | before | after |
|---|---|---|
| hop on one foot | 3-5 hops, flight 140, clear 6, knee 80, rate 1.8-2.0, arms rest / hand on hip | 6 hops, flight 180-200, clear 8.0-8.6, free 35, knee 95, rate 1.9-2.0, travel <= 0.05 |
| hop on your left foot | 2-5 hops, flight 150 | 6 on the left foot, flight 180-200, clear 8-8.6, knee 95, rate 1.9-2.0 |
| hop forward on one leg | 0 hops (one 300 ms two-foot jump), travel 0.36 | 6 hops, flight 180-200, travel 2.4 m, lean 9-11 deg |
| hop three times on your right foot | 3-4 / 3 hops, flight 130-190 | 3/3 in 6/6, flight 180-190 |
| skip happily | 0 hops, march / walk | 8 step-hops alternating (alt 1.0), flight 140-150, swing knee up, rate 2.2, travel 3.6-3.8 m |
| play hopscotch | one-foot hops only (4/6) or one jump (2/6), no grid | 5 single hops + 4-5 two-foot landings, a jump turn, back out; chalk grid drawn |
| balance on one leg | free foot up 0-3.3 s (mostly 0.55 s), a kick pose | held 3.7 s on one leg, knee raised, sway 0.7-0.9 cm |

All 42 after-runs pass every judge check (Tier 1 and the soft checks). 18/42 before-runs did. By eye (front and side
sheets, `out/hop/sheets`), all 7 prompts read as the move in 6/6 seeds.

- Structural regress (`out/structural/eval/runs.json`): 19/19 clips byte-identical to HEAD, both with the staging on
  and with `HUMANOID_HOP=0`. Its acting/tired_walk slide FAIL predates this work.
- The quality scorecard is unchanged (0.541).

## Rough edges

- After the hopscotch the figure stands facing back the way it came (as a real round ends). There is no turn back to
  the camera.
- The compiler's ~0.9 s closing hold plus the lead-out leave ~1.5 s of standing at the end of a skip.
- A skip's knee drive is fast (the swing foot peaks at ~4.5 m/s, under the judge's 5 m/s limit).
- The free foot's tuck is the same in every seed: only the timing, the lean and the arms vary.
