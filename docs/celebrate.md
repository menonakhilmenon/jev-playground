# A knee slide, the limbo and the dab (celebrate.ts)

`src/humanoid/celebrate.ts` stages these prompts for the whole clip:

- Knee slide: "knee slide celebration", "do a knee slide", "slide on your knees", "celebrate a goal with a knee slide"
  (and "knee-slide across the grass", "get on your knees and slide"). "with fist pumps" picks the pumped fists, "arms
  wide" the spread arms (otherwise the seed picks one); "left knee / leg / foot" puts that side forward.
- Limbo: "do the limbo", "limbo under a bar", "how low can you go" (and "limbo", "do the limbo dance", "go under the
  limbo stick").
- Dab: "do the dab", "dab", "hit a dab", "dab dance move" (and "throw / bust / pull a dab", "dab on them", "celebrate
  with a dab"). "to the left / right" picks the first side pointed to, "twice / three times / four times" the count.

These are left alone (tested in `tests/humanoid/celebrate.test.ts`):

- dab look-alikes: "dab some paint", "dab your eyes with a tissue", "dab on perfume", "dab rig" (and pen / wax / a
  smoked dab), "dab of glue", "dab away the tears", "dab sweat off the forehead", "a dab hand at cooking", "dabble".
- limbo look-alikes: "limbo state", "stuck in limbo", "in limbo", "the souls in limbo", "play limbo the video game".
- knee slide look-alikes: "a slide at the playground", "go down a slide", "slide across the floor", "slide on ice",
  "baseball slide", "knee injury", "hurt your knee", "kneel down", "get on your knees", "knee pads", "watch a knee slide
  replay".
- **"slide into home plate" is left alone (decided).** It is a baseball slide: a feet-first or head-first dive at
  speed, with no kneeling. Only the knee words ("knee slide", "slide on your knees") pick the knee slide.
- Anything that also walks / runs / jogs / sprints / swims / skates / skis / sits / lies down is left to those modules
  for the limbo and the dab ("run and dab", "dab while walking", "do the limbo while sitting"). The knee slide is
  exempt, because it has its own run-up.

In compile.ts, celebrate.ts rides on floorwall.ts's run and routine. `flwOf` asks `celebrateHits`, and `flwRoutine`
hands these kinds to `celebrateProg` (in compile: `fwRunOf ?? flwRunOf`, then `flwSegment`). selfcorrect.ts keeps every
part on its beats (`flwPart`).

Off switches: `HUMANOID_KNEESLIDE=0`, `HUMANOID_LIMBO=0`, `HUMANOID_DAB=0`. With all three set, the 18 before decisions
and the structural regression set compile byte-identical to HEAD (see Checks).

## Why it broke (UI-path runs seeds 8101-8106, `out/celebrate/before`)

No staged module caught these prompts, so the beats' pose picks (anchor cards) acted them out:

- **Knee slide:** the figure stepped forward at 1.0-1.7 m/s into a kneel with the arms out and stayed down. It never
  glided on the knees and never got back up. balance and feet_grounded failed 6/6 (the kneeling body leaned back off
  its support, and the feet floated), foot_sliding failed 5/6 and smoothness 2/6.
- **Limbo:** a 16-18 deg lean back standing still. It travelled 0 m and there was no bar. balance failed 4/6 (the COM
  was 30-38 cm behind the feet), timing failed 3/6 (dead "shuffle" beats) and feet_grounded 1/6.
- **Dab:** a single 2.3-3.9 s pose. The face was 24-26 cm from either elbow crook, so it read as an arm across the face
  and a wave. smoothness failed 5/6 (a 6 m/s wrist pop) and foot_sliding 6/6.

## How it works

Each frame is a fall.ts `Body`, solved by acro.ts `solveSpec`:

- the pelvis position and orientation, and the trunk / neck angles;
- each leg planted on a foot contact, or aimed at knee / ankle points;
- each arm a chest-frame direction pose;
- the anatomy projection, and the body's surface lifted out of the floor.

The routine records its props and windows (`FlwProg`). compile.ts `flwSegment` writes them to `clip.floorwall` /
`clip.seats`, adding `air`, `toe` and `cel` only when present, so the clips of other floorwall kinds are unchanged.

### Knee slide (`kneeSlideProg`, 7.5-8.0 s)

- **Set:** 420 ms.
- **Run-up:** four strides of 400 / 345 / 315 / 300 ms, accelerating to 3.0-3.4 m/s.
  - Each stance foot is planted, and its heel rises over the last 55% of stance.
  - The swing lift grows with the speed, there are short flights, the pelvis bobs and the arms pump.
  - The trunk leans 4-11 deg forward.
- **Jump onto the knees:** 300 ms. The legs turn from plants into aims, taken from the solved frame at the take-off. They
  blend to the kneeling aim while the pelvis falls ballistically to the kneeling height.
- **Glide:** 1.9-2.5 m on the knees and shins at constant deceleration (`v0 = 3.0-3.4 m/s`, `a = v0² / 2d` ≈ 1.8-3.0
  m/s², a friction coefficient of ~0.2-0.3, like wet grass on cloth). The 'touch' ground keeps the shins on the floor.
  - The trunk arches back (34 deg from upright at its widest) and the head goes back, roaring.
  - The arms rise, then either spread wide or pump with the fists.
- **Roar:** 0.9-1.1 s at rest, with two pumps.
- **Get up:** 600 + 800 + 520 ms.
  - One foot comes forward into a half kneel. The pelvis shifts toward the back knee so the COM stays over the back
    knee and shin, and the back leg's aim is compensated for the shift.
  - The body pushes up off that foot, and the back foot steps up beside it.
- **Grass pitch:** a 5 m wide pitch, striped, with a touchline, is drawn under the run.

### Limbo (`limboProg`, 9.9-10.4 s)

- **Bar:** a limbo bar on two stands, 0.98-1.04 m high and 2.2 m wide (`limbo_bar`, drawn by props.ts). It is placed
  0.14 m ahead of the lowest pose's front, so the body has finished sinking before it gets there.
- **Steps:** every 420 ms (a 70% swing), each foot passing the other by 0.14-0.17 m. Flat feet step 3.5 cm up. On the
  balls of the feet the step is a 1.2 cm slide: an inching shuffle.
  - The feet go 0.3 m apart and turn out 22 deg.
  - The pelvis sways over the stance foot (3 cm for a slide, 7.5 cm for a lifted step).
- **Pose:** the body sinks over three steps into the limbo pose.
  - The heels rise 45 deg, and the pelvis drops to 0.62 m.
  - The trunk goes back 83 deg in the joints (pelvis 54, lumbar 15, thoracic 14). That is ~72 deg hips-to-neck.
  - The neck and head go 24 deg further back, so the face points up (0.96).
  - The arms go out for balance.
- **Balance:** the pelvis is pushed forward over the feet so the COM sits over the support: the middle of the feet when
  flat, 3 cm behind the toes on the balls of the feet. That forward offset is solved at plan time per depth, with one
  table for going down and one for rising.
- **Under the bar:** the body inches under until the back of the head is 16 cm past the bar. The top of the body is at
  0.87 m, and every surface sphere (fall.ts `SURFACE`) clears the bar by 6-9 cm, the chest nearest.
- **Rise:** 1100 ms with two steps back to the rest stance. The heels are down flat by half height, so the front foot's
  heel bears the weight while the back foot steps up. The last pose is the rest pose, so the clip ends on rest.
- **Celebration:** 1.5 s. The fists go up in a V with two pumps and a knee bounce, and the head goes back.

### Dab (`dabProg`, 6.5-8.3 s)

- **Tempo and count:** 96-108 BPM, 3-4 dabs (2-4 if the words ask), alternating sides.
  - A groove (a small knee bounce) for two beats first.
  - Each hit lands on a beat over 320 ms, with a 3 cm knee dip.
  - The hit is held 0.85 beat (the last one 260 ms longer), then comes back over 340 ms.
- **Pose toward side S:**
  - The S arm is straight, up and out 28-34 deg above level (22-27 deg in the room's frame, measured shoulder to wrist
    with the trunk's lean).
  - The other arm is bent across the face with its forearm parallel to the straight arm (8 deg).
  - The trunk leans a little forward, twists toward S and rolls.
- **Search:** `plan(S)` searches the bent arm's upper arm and the head's bow / turn / tilt by coordinate descent at plan
  time. The loss is the face point's distance to the elbow crook, with a penalty if the head sphere goes into the arm.
  The face lands 1-3 mm from the crook.

### The judge (checks.ts)

The windows are recorded in `clip.floorwall` (`ClipFlw`).

- **Knee slide floor** (jump to the knees leaving the floor): the knees and shins are the support, and they slide
  inside this window only. `feet_grounded` and `foot_sliding` skip it. `balance` counts the low joints and
  `flwFloorSupport`, as for the crawl.
- **Knee slide dyn** (the run-up and drop, and the back foot's step up): acro limits apply and `balance` is skipped.
  Inside dyn, a foot on its toes counts as standing for `feet_grounded` (the toe exemption is extended to floorwall
  dyn).
- **Knee slide air** (new): the run-up's flights. `feet_grounded` skips them, because both feet are off the floor.
- **Limbo toe** (new): the span on the balls of the feet.
  - `feet_grounded` counts a foot whose toes are on the floor as standing.
  - `balance` adds the toes on the floor to the support (`flwToeSupport`). **Balance is still checked**: this is not a
    skip window, it only says where the support is (the heel is up and the ball of the foot bears the weight).
  - The limbo needs no other window.
- **Dab:** no window.

The new props (`grass_pitch`, `limbo_bar`) are not sittable (`NOT_SITTABLE`).

## Metrics (`scripts/celebrate-metrics.ts`, UI-path runs seeds 8101-8106, min / median / max)

| | before | after |
|---|---|---|
| knee slide: run-up top speed (m/s) | 1.02 / 1.18 / 1.67 | 3.04 / 3.12 / 3.18 |
| knee slide: glide on both knees (m) | 0 | 2.04 / 2.38 / 2.54 |
| knee slide: both shins on the floor (s) | 0 | 2.3 / 2.6 / 2.7 |
| knee slide: arch back (deg) / face up | n/a | 34 / 1.0 |
| knee slide: arms up while kneeling (s) | n/a | 2.4 / 2.7 / 2.8 |
| knee slide: back up at the end | 0/6 | 6/6 |
| limbo: bar clearance (cm, least over the clip, every surface sphere) | no bar | 6.2 / 7.7 / 8.6 (chest) |
| limbo: under the bar and out past it | 0/6 | 6/6 |
| limbo: lean back (deg, hips to neck) | 16 / 18 / 18 | 72 |
| limbo: face up (at the lean) | 0.45 / 0.79 / 0.95 | 0.96 |
| limbo: steps / travel (m) | 2 / 0 | 16-17 / 1.93-2.10 |
| dab: dabs | 0 | 3 / 4 / 4 |
| dab: face to elbow crook (cm) | 24.5 / 24.9 / 25.9 | 0.1 / 0.3 / 0.3 |
| dab: straight arm elevation (deg, room frame) / elbow bend (deg) | n/a | 22-27 / 4 |
| dab: straight arm vs bent forearm (deg) | n/a | 8 |
| duration (s) | knee 5.7-6.7, limbo 8.2-8.5, dab 2.3-3.9 | knee 7.5-8.0, limbo 9.9-10.4, dab 6.5-8.3 |
| soft-check fails (of 6) | knee balance 6, grounded 6, sliding 5, smooth 2; limbo balance 4, timing 3, grounded 1; dab smooth 5, sliding 6 | none |

All 18 after runs pass every hard check, smoothness, balance, feet_grounded, foot_sliding and timing. So do the
variants, recompiled on the after decisions with the prompt swapped:

- "do a knee slide", "slide on your knees", "celebrate a goal with a knee slide", "do a knee slide with fist pumps";
- "limbo under a bar", "how low can you go", "do the limbo dance";
- "dab", "hit a dab", "dab dance move", "dab twice to the left" (2 dabs, left first).

## Rough edges

- **Knee slide:**
  - The glide runs at constant deceleration, so there is no wobble or bump.
  - The get-up is the same three-step sequence every time.
  - The run-up is slower than a footballer's (3.0-3.4 m/s rather than 4-7), so the glide stays 2-2.5 m.
- **Limbo:**
  - The bar is placed for the body, not the other way round: the body goes down to a fixed 0.62 m pelvis and a 0.87 m
    top, and the bar is put at 0.98-1.04 m. "How low can you go" does not lower the bar over repeated passes.
  - The bar clearance uses fall.ts's surface spheres, not the rendered mesh.
  - At the very end, the last key snaps to the rest joints (floorwall `endsUp`), which moves one toe ~1 cm.
- **Dab:**
  - The straight arm's elevation is 28-34 deg in the chest frame. In the room's frame it reads 22-27 deg because the
    trunk leans.
  - The groove is only a knee bounce; there is no arm groove between the dabs.
