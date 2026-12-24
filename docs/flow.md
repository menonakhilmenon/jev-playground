# A moonwalk, a tai chi form and a pre-run stretch routine (flow.ts)

`src/humanoid/flow.ts` stages these prompts for the whole clip:

- Moonwalk: "do the moonwalk", "moonwalk" (and "moonwalk across the stage", "moonwalking", "the moon walk").
- Tai chi: "do tai chi", "practice tai chi", "tai chi in the park" (and "taichi", "tai chi chuan", "tai chi master").
- Stretch routine: "stretch before running", "warm up before a run", "do some stretches", "stretch your legs" (and
  "stretch your hamstrings / quads / calves", "stretch after a run", "runner's stretch", "a quad / hamstring / calf
  stretch", "stretching routine"). "left leg" / "with your left" starts with that side.

These are left alone: "moonwalk on the moon" (and any moonwalk with the moon, lunar, astronaut, Apollo, zero-g),
"the moon landing", "chai tea", "stretch the truth", "stretch goal", "a stretch of road", "run / drive a stretch",
"home stretch", "stretch limo", "stretch jeans / marks", "stretch the budget / your patience", plain "stretch" or
"yawn and stretch" and "stretch your arms overhead" (the router's arm poses read fine), "stretch out on the couch".
In compile.ts the run comes straight after robot and swim, ahead of jugyoga.ts and the other staged modules.

Off switches: `HUMANOID_MOONWALK=0`, `HUMANOID_TAICHI=0`, `HUMANOID_STRETCH=0`. With all three set, the 18 before
runs (`out/mtcs/before`) and every other saved before run (`out/*/before`, 1377 files over 41 modules) recompile
byte-identical to HEAD (847df79). With them on, all but the 18 moonwalk / tai chi / stretch runs compile identical
to HEAD, and the structural regression set (`out/critic/eval/runs.json`, 19 files) is byte-identical to HEAD.

## Why it broke (UI-path runs seeds 6101-6106, `out/mtcs/before`)

None of the staged modules caught these prompts, so the beats' pose picks acted them out:

- **Moonwalk:** 5 beats of `tiptoe` legs, `swing_*` arms and a `lean_forward` spine (an anchor card "moonwalk"
  supplied the custom poses): the body rocked in place on its toes; 0.01-0.17 m of travel back, no foot ever slid
  (slide fraction 0).
- **Tai chi:** 3 beats (`stand_wide`, then `crouch` with `arm_out_side` / `reach_forward`, then stand): one arm
  swing of 0.9-1.8 m/s, knees mostly straight (171-174 deg on 4 of 6 seeds), 5-10 cm of weight shift, no circles.
- **Stretch:** "stretches both arms overhead", then "runs forward about four steps": no leg stretch at all (no quad
  hold, no lunge, hinge 4-30 deg).

## The moonwalk

The toe foot is `spec.side` (default right). The pelvis glides back on a linear key at a steady speed; each half
cycle (560-620 ms) one foot is flat and slides back 25-28 cm along the floor (`slides` events) while the other
stands on its toe with the heel up 38-42 deg and the knee bent forward; at the swap (a 150 ms "pop") the toe foot
drops its heel and becomes the slider, the slider rises onto its toe. 13 slides (the first and last are half
slides), the feet 0.85x narrower than standing. The torso stays upright with a small pelvis dip; the arms hang and
swing a little against the feet (ArmDir in the chest frame). The flourish: both feet up onto the toes (52 deg), a
700-800 ms hold, back down. 3.0-3.3 m of travel at 0.44-0.45 m/s.

**The judge's foot-slide exemption.** clip.flow carries `slides: [side, t0, t1][]` (absolute ms). In
`judge/checks.ts` `flowSlide(ctx, t, ankle)` is true only for that side's ankle inside one of its windows, and
`foot_sliding` does not count that ankle as planted there. The other foot (the toe foot, which pivots on its ball)
and every moment outside the windows are judged as before; no other module carries `slides`. clip.flow windows are
also `hopAt` moving-support windows (`dyn` for the moonwalk: balance is skipped and a foot on its toe counts as
grounded).

## Tai chi

About 13.4 s, a single continuous form keyed with a Catmull-Rom Hermite so nothing stops dead:

1. **Commencement:** the weight over the right foot, the left foot steps out to shoulder width, the knees soften
   (9-11 cm dip), the arms float up to shoulder height (palms down) and press down to the belly.
2. **Cloud hands:** two cycles of 2.0-2.2 s: each hand in turn sweeps an upright circle in front of the body, the
   upper hand palm-in at face height crossing as the lower hand scoops at the belly; the pelvis shifts 7.5 cm to
   the side of the upper hand, the hips turn 20 deg and the chest 12 deg more, the eyes on the upper hand.
3. **Brush knee:** a step forward 0.4 m into a bow stance (the weight forward over the bent knee), the lower hand
   brushes past the front knee, the other pushes forward from by the ear.
4. **Closing:** the weight back, the front foot back and in, the hands cross and lower, the legs straighten.

The hands are a single per-frame hold (`!form`) on keyed targets in the pelvis frame, elbows dropped (the grip
solve's swivel -70). Tai chi's steps (`steps` windows: a foot off the floor plus 200 ms either side) are moving
support for the judge's balance; the stances between them are judged.

## The stretch routine

About 13.7 s:

1. **Quad stretch, each leg:** the weight over the standing foot (the leg straight), the other foot lifted off the
   floor heel first, then the heel folded up behind to the glute (knee 145 deg, the thigh back 20 deg), the same
   hand closing on the instep and holding it 800-900 ms with a small pull back; the free arm out to the side for
   balance. Release: the hand off, the foot down (the last few cm straight down), the weight back to the middle.
2. **Calf stretch:** the front foot steps forward 0.72-0.76 m into a lunge, the back leg straight with its heel
   down, the palms on the front thigh; 800-900 ms.
3. **Hamstring (half split):** the pelvis back and down, the front leg straight with its toes up 10 deg on its heel,
   a 66-70 deg hinge, the palms slid down to just above the knee (the shin is out of reach of this body at that
   hinge); 800-900 ms. Up with the pelvis between the feet, then the front foot steps back.
4. **Shoulder stretch, each arm:** the arm across the chest at shoulder height, the other hand pressing it in at
   the elbow; 550-650 ms.

The quad's hand-to-foot distance is 3.3-4.4 cm (palm to the ankle-toe line; the grip itself on the instep is within
~1.5 cm). The steps are moving-support windows as for tai chi; the quad stance on one leg is judged for balance.

## Measuring

`scripts/flow-metrics.ts <run.json>... [--recompile <outDir>]` (see its header): moonwalk travel / speed / slide
fraction / toe stand; tai chi wrist speed, pelvis side-shift and knee angle; stretch quad hold time and hand-to-foot
distance, calf / hamstring / across hold time and the hinge; the judge's hard checks and smoothness. Before / after
runs: `out/mtcs/{before,after}`, sheets `out/mtcs/sheets/<prompt>_{before,after}.png`.
