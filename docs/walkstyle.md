# Walking styles: a tightrope, a runway walk, a limp, a zombie walk (walkstyle.ts)

`src/humanoid/walkstyle.ts` stages these prompts for the whole clip:

- Tightrope: "walk a tightrope", "walk on a tightrope", "balance on a tightrope", "tightrope walker", "walk across
  the high wire", "walk a tightrope between two buildings" (also tightwire, slackline, funambulist).
- Runway: "walk down a runway", "strut down the catwalk", "model walk", "runway walk", "walk like a model on a
  runway", "walk like a (fashion / super) model", "sashay down the runway".
- Limp: "walk with a limp", "limp", "limp on an injured leg", "limping across the room", "walk with a sprained
  ankle" (an injured / hurt / sprained / broken / sore leg, ankle, knee, foot or hip). "hobble" (and "hobble across
  the room") is the hobble variant. "left leg / foot / ankle / knee / ..." picks the injured side; else the right on
  3 seeds in 4.
- Zombie: "walk like a zombie", "zombie walk", "shamble like a zombie", "stagger / lurch / shuffle like a zombie",
  "act like a zombie", "pretend to be a zombie", "shamble forward", a bare "zombie". A zombie that limps is the
  zombie's walk.

These are left alone:

- Tightrope metaphors: "walk a fine line" (no rope in the words), "the tightrope of a negotiation", "walking a
  tightrope between work and family" (a tightrope between two things that aren't buildings, towers, poles,
  platforms, trees, cliffs, ...), "a political / diplomatic / financial tightrope".
- Runways for planes and money: "airport runway", "runway lights", "the plane lands on the runway", "taxi down the
  runway", "18 months of runway". Models that aren't fashion models: "be a role model", "build a model airplane".
- Limp as an adjective: "a limp handshake", "limp lettuce", "a limp wrist", "go / hang / fall limp", "his body went
  limp". A hobble skirt.
- Zombie as a feeling, a film or a process: "feel like a zombie this morning", "I look like a zombie today",
  "zombie apocalypse movie", "kill a zombie process". "The room is in shambles".

Off switches: `HUMANOID_TIGHTROPE=0`, `HUMANOID_RUNWAY=0`, `HUMANOID_LIMP=0`, `HUMANOID_ZOMBIE=0`. With all four
set, every clip recompiles byte-identical to HEAD (the 24 before runs, and the structural regression set
`out/critic/eval/runs.json`). With them on, no item of that set changes, because none of its prompts names these
styles.

## Why it broke (audit 1224, batch 8; UI-path runs seeds 7801-7806, `out/walkstyle/before`)

The router walked an ordinary hip-width gait for all four. gait.ts's styled walks (100STYLE, docs/gait-style.md)
only set the idle and are opt-in for the gait, so no style word changed the foot placement. The ankles landed
25-29 cm apart on every run.

- **Tightrope**: T-arms (wrists 139-145 cm apart) on an ordinary 0.54 m/s walk. There was no rope or platform, the
  feet stayed hip-width instead of on a line, and there was no wobble or arm correction.
- **Runway**: an ordinary walk of 2.2-2.8 m in 5-9 s. There was no crossover (0 % of landings on the midline), the
  hip roll was a normal walk's 5-6 deg, and there was no catwalk, end pose or turn.
- **Limp**: a hunched walk of 1-2.8 m. The two feet's ground time was nearly even on most seeds (short / long
  0.76-0.83). The bad leg wasn't light or short, and the trunk didn't lean over the good leg. 1/6 failed
  foot_sliding.
- **Zombie**: a hunched shuffle. The arms were forward on no seed by the metric (wrists ≥ 35 cm ahead at shoulder
  height: 0 %). There was no dragged foot (both feet's swing clearance 11-12 cm) and no lolling head (head roll
  2-7 deg).

## How it's built

walkstyle.ts rides on handtool.ts's run, as stroll.ts does. `handToolRunOf` asks `walkStyleOf` after the vacuum,
hammer, prep and stroll words, and `handToolRoutine` hands a walking-style kind to `walkStyleRoutine`. So the
precedence in compile.ts is the hand-tool run's, and self-correct keeps every part (`handToolPart`). The body is
door.ts's standing body model (`solveDoorFrame`). A hand on the hip or thigh uses table.ts's `solveGoal` on the
posed body, with the grip searched once. `clip.handtool` marks the clip as a moving support (`dyn`), as for the
other walking runs.

- **Steps** (`Planner`): each foot's spot is the body's centre line plus a lateral offset (+ = left) and a
  toe-out. `walk` lands each foot `len` ahead of the other and ends with the feet level. `turn` steps on the spot
  about the centre, `deg / n` a step. `wait` holds the pelvis. Each swing (`footAt`) is eased along, lifted, and
  bulged sideways round the stance foot. Its pitch follows a profile:
  - `walk`: the heel rises 160 ms before the lift, toe-off, and a heel strike with the toe coming down over 130 ms.
  - `soft`: a ball-first placement.
  - `stiff`: a flat foot with a low lift.
  - `drag`: the toe down with a 1.2 cm lift.
  - `turn`: a small pivot lift.
- **Pelvis**: a monotone cubic through the stance's centre at each landing (and the holds). On top of that: a sway
  over the stance foot, a per-style side shift, a bob (highest mid-swing), a dip in double support, and a
  per-style height.
- **Trunk**: a lean and a pelvis roll / twist per frame (the frame's). The side lean is added on the spine and chest
  after the solve, so the pelvis keeps its own roll. Head pitch and roll come from `addHead`.

Per style:

- **Tightrope** (`seat` 'tightrope': props.ts `TIGHTROPE`, `tightropeObject`)
  - The prop: a steel wire 1.8-2.0 m long, 0.5 m up, between two platforms. At each end there's a pair of posts
    either side of the wire, a crossbar under it and guy lines.
  - **Ground**: `terrainAt` returns the platform tops, and the wire's top within 6 cm of its line. So the judge's
    grounded-feet, penetration and sliding checks see a planted foot as supported only on the wire or a platform. A
    foot off the line hangs 0.5 m over the floor and fails feet_grounded (a test moves the prop 30 cm sideways to
    check this).
  - **Elevation**: the walker stands on the start platform from the clip's first key. compile.ts raises the
    lead-in keys onto it, and the body is solved on the floor and lifted by the wire's height.
  - **The walk**: the arms rise out wide over 0.8 s. The first foot goes onto the wire 12 cm past its start. Then
    the walker goes heel-to-toe: each foot on the line, toes out 10 deg, 0.28-0.32 m a step, a 0.56 s swing that
    bulges 7.5 cm out round the stance foot, a 0.26 s pause in double support, and knees bent 3.5 cm.
  - **Balance**: a slow correction runs throughout. The trunk rolls about 2 deg at two periods, the arms see-saw
    against it (the arm on the low side goes up), and the hips shift the other way. Twice, standing on the wire,
    there's a wobble: the trunk tips 6-8 deg, the arms see-saw hard, and it comes back with an overshoot (1.05 s).
  - **The end**: two steps onto the far platform at hip width, then the arms come down. The gaze is on the wire
    1.7 m ahead.
- **Runway** (`seat` 'catwalk': props.ts `CATWALK`, `catwalkObject`)
  - The prop: a pale strip 1.3 m wide and 7 m long with dark edges, small lights along both edges and a backdrop.
  - **Crossover steps**: each foot lands 1.2 cm across the midline, and the swing bulges 6 cm round the stance
    foot. Steps are 0.62 m and 0.5 s, toes out 7 deg.
  - **Body**: the hips roll 6 deg (the stance hip up) and turn 8 deg with the swing leg, while the chest is held
    square (counter-twisted). A 3 cm sway, the shoulders back (lean -4 deg), the chin up (-7 deg, the gaze ahead at
    1.75 m), and loose arms with a small swing.
  - **The pose**: after 3.0-3.3 m, a 1.4 s stop. The hips go out 4.5 cm over one leg, there's a lean to it, and that
    side's hand goes on the hip (palm in, fingers forward and down).
  - **The turn and back**: a three-step pivot turn of 180 deg (either way), then 2.0-2.3 m back.
- **Limp**
  - **Timing**: the injured leg swings slowly (0.76 s) and stiff: a 3.2 cm lift, a flat foot, and a 6 cm bulge out
    (the hip hitch, with the pelvis rolling its side up 7 deg). It's stood on briefly: the good foot swings quickly
    (0.33 s) to a short step (0.27 against 0.44 m), with 80 ms of double support after the bad landing and 200 ms
    after the good one.
  - **Weight**: the pelvis stays over the good leg. The sway over the good foot is 4.2 cm and over the bad one
    1.2 cm, with a 1.4 cm bias toward the good side. The trunk leans 5-12 deg over the good leg (more while the bad
    foot stands alone). There's a 3.5 cm dip as the good foot takes the weight.
  - **The wince**: mid-walk, the trunk bends forward (to 19 deg), the head drops, the knees give 3 cm, and the
    injured side's hand goes onto the front of the thigh for 2.4 s.
  - **Hobble**: 25 % slower and bent over 20 deg, with the hand on the thigh throughout.
- **Zombie**
  - **Upper body**: the arms are raised straight out in front at shoulder height over the first 0.9 s, with the
    wrists dropped, bobbing slightly out of phase. The trunk is bent 11 deg. The head is lolled 20-26 deg to one
    side and 16 deg forward, rolling another ±5 deg slowly.
  - **The shuffle**: a slow, uneven shuffle at 0.28-0.31 m/s. Steps are 0.28-0.42 m, with swings of 0.8-1.0 s varied
    per step. The dragged foot (by seed, or the named side) swings longer and shorter with its toe on the floor
    (1.2 cm lift, toe pitched down 20 deg).
  - **Judge window**: `clip.handtool[i].slides` lists the dragged foot's swings ([side, t0, t1]). The judge's
    foot_sliding lets that foot, and only that foot, slide inside them (checks.ts `flowSlide`, as the moonwalk's
    glide).
- `walkStyleClipEvents` puts the events on `clip.handtool[i].walkstyle`: walks, rope, wobbles, pose, turn, bad,
  thigh and slides.

## Results (UI-path runs, seeds 7801-7806; `scripts/walkstyle-metrics.ts`)

Ranges over the 6 seeds. Sheets: `out/walkstyle/sheets/<prompt>_{before,after}.png` (seeds 7801 and 7804; the
tightrope and the runway with a top view). The after runs vary little between seeds, because the staging takes the
whole clip and only its seeded choices differ: the lead foot, the wire's length, the wobbles, the turn's way, the
injured side, the drag foot and the head's loll.

| | tightrope before | tightrope after | runway before | runway after | limp before | limp after | zombie before | zombie after |
|---|---|---|---|---|---|---|---|---|
| clip (s) | 7.9-9.8 | 11.6-11.9 | 5.0-9.3 | 12.1-12.3 | 9.2-13.1 | 10.3-11.3 | 6.3-10.2 | 10.8-11.8 |
| prop drawn | no | wire + platforms | no | catwalk | - | - | - | - |
| travel (m) | 2.2-2.3 | 2.4-2.6 | 2.2-2.8 | 5.4-5.6 | 1.0-2.8 | 4.0-4.4 | 2.2-2.8 | 2.4-2.7 |
| speed (m/s) | 0.53-0.54 | 0.38-0.42 | 0.54-1.0 | 1.05-1.10 | 0.38-0.55 | 0.44-0.47 | 0.39-0.53 | 0.28-0.31 |
| step width (cm) | 25.5-25.6 | 0.7-1.6 | 24.9-27.3 | -1.8 (crossed) | 25.5-28.6 | 25.4-25.7 | 25.5-25.7 | 32-33 |
| landings on / over the midline | 0 | 63-86 % | 0 | 76-81 % | 0 | 0 | 0 | 0 |
| planted feet supported by the prop | - (no prop) | 100 % | - | - | - | - | - | - |
| wrists apart (cm) | 139-145 | 144 | 57-64 | 51-52 | 44-67 | 56 | 33-73 | 49 |
| hip roll per step (deg) | 4.9-5.9 | - (slow) | 5.2-6.0 | 11.8 | 4.9-5.8 | 6.9 | 5.3-5.9 | 0.1-0.2 |
| longest stop (s) / heading range | 0-2.9 / 0 | 0 / 0 (wobbles in place) | 0-1 / 0 | 2.0 / 196 deg | | | | |
| ground time short / long foot | 0.75-0.79 | 0.96-1.00 | 0.62-0.80 | 0.77-0.96 | 0.48-0.83 | 0.66-0.70 | 0.77-0.88 | 0.76-0.87 |
| trunk lean / hips over the more-planted foot | | | | | -13.5..14 deg / -0.5..0.7 cm | 4.3-4.4 deg / 2.1-2.8 cm | | |
| palm on a thigh (share of walking) | | | | | 0-21 % | 15-17 % | | |
| arms forward at shoulder height | | | | | | | 0 % | 100 % |
| head roll (deg) / lower foot's swing clearance (cm) | | | | | 1.9-22.8 / 11.6-21.3 | 3.7-3.8 / 3.2 | 1.7-7.1 / 11.6-11.7 | 10.4-11.9 / 1.2 |
| judge fails | - | - | - | - | foot_sliding 1 | - | - | - |

All 24 after runs pass every check: the hard checks plus smoothness, balance, feet_grounded, foot_sliding and
timing.

## Rough edges

- **Tightrope**:
  - No balance pole: the arms do the balancing.
  - The wire doesn't sag under the walker, and the walker doesn't fall off.
  - The wobbles are in place on two feet: no one-foot catch, no knee dip.
  - The start platform has no ladder: the walker is already up there at the clip's start.
- **Runway**:
  - The hand on the hip is only in the end pose: it walks with both arms loose.
  - The turn is three plain pivot steps, not a model's spin on the ball of the foot.
  - The backdrop stands behind the start, so the front 3/4 view shows it beside the walker.
- **Limp**:
  - The ground-time ratio (0.66-0.70) is less lopsided than a real antalgic gait's (~0.6). The planted-foot
    detection also counts the good foot's quick swing ends as ground.
  - The trunk leans only ~2 deg over the good leg while the hand is on the thigh, so the shoulder can reach it.
  - The bad knee isn't held straighter in stance.
- **Zombie**:
  - The arms are rigid: no reaching or grabbing, no jaw or groan.
  - The step width is a little wide (32 cm).
  - The drag is the toe's: it isn't a foot dragged on its top.
- **Hobble**: its ground-time ratio is close to an even walk's (~0.78), because both feet's timings are scaled
  together. It reads by the bent trunk and the hand on the thigh.
