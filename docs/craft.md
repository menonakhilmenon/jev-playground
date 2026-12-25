# Flipping pancakes, painting at an easel and playing pool (craft.ts)

`src/humanoid/craft.ts` stages three hand crafts for the whole clip on handtool.ts's run, next to the kitchen prep
(prep.ts) and the strolls (stroll.ts): `handToolRunOf` asks `craftOf` after the others, `handToolRoutine` hands the
kind to `craftRoutine`, and compile.ts `handToolSegment` takes the keys, the seat (the furniture) and the held record
(the things in the hands) as for prep. The props are drawn by `src/humanoid/craftprops.ts` through props.ts (seat kinds
`cooktop` / `easel` / `pool_table`, held kinds `pancake` / `canvas` / `pool`).

- Pancake: "flip pancakes in a frying pan", "flip a pancake", "make pancakes", "toss a pancake" (and "cook pancakes",
  "make pancakes on the stove", "flip a crepe", "pancakes"). "With your left hand" uses the left hand.
- Canvas: "paint on a canvas", "paint a picture", "paint on an easel", "paint like an artist" (and "paint", "paint a
  landscape / portrait / sunset", "paint like Bob Ross / Van Gogh", "paint with a brush", "oil painting").
- Pool: "play pool", "shoot pool", "play billiards", "take a pool shot" (and "play snooker", "play a game of pool",
  "line up a shot at the pool table", "lean over the pool table"). "Left-handed" mirrors the stance.

Off switches: `HUMANOID_PANCAKE=0`, `HUMANOID_CANVAS=0`, `HUMANOID_POOL=0`. With each one set, that kind's prompts go
back to the router (and "cook pancakes" back to table.ts's stir) exactly as before. The 18 before decisions
(`out/craft/before`) and audit-1225's six runs recompile byte-identical to HEAD with all three set.
`HUMANOID_CANVAS_VIEW=0` keeps the render page's fixed views for an easel clip.

## Why it broke (UI-path runs seeds 8701-8706, `out/craft/before`)

Nothing staged these prompts, so the beats' pose picks acted them out with nothing in the hands:

- **Pancake:** `lean_forward` with `reach_forward` or a written forearm flick (`c_flick_the_forearm_forward`,
  `c_scoop_forward_and_flick`), 4.4-6.3 s. No stove, no pan, no pancake: a forearm flicked at nothing. Smoothness and
  balance failed 1/6.
- **Canvas:** `lean_forward` and a `reach_forward` / `point_forward` arm held, 6.0-6.9 s. No easel, no brush, no
  palette, no paint, no step back.
- **Pool:** `twist_right` / `lean_forward` with both arms `reach_forward` and `step_left_forward` / `crouch` /
  `stand_wide` legs, 5.1-8.2 s, the trunk at most 29 deg from upright (14-17 on five seeds). No table, no cue, no
  bridge, no strokes, no balls. foot_sliding failed 3/6, balance 2/6, feet_grounded 1/6.

## What it does

The constants are in `CRAFT` (craft.ts); its comment names every timing and distance. Each kind is one prop plan
(the pan, the brush, the cue and the balls planned first) and a per-frame solve: door.ts's standing model for the
body (steps, lean, twist, drop) and table.ts's hand lines (`HandLine`, `byDir` / `byPalm` goals, a grip searched once
per hold) for the hands.

**Pancake.** A cooker (four rings, the front one lit) with a counter on the free side and a plate on it. The tool hand
takes the frying pan by its handle (the handle rising 14 deg, the fist 12 cm along it) and lifts it 5.5 cm off the
ring; the free hand rests on the counter. A swirl (1.5 turns, 2.2 cm, tilted 4 deg toward where it goes, 1150 ms)
spreads the batter. Then 2-3 tosses: the pan dips back 3.5 cm, flicks up 7 cm and forward 5 cm in 130 ms with the far
rim lifting 24 deg, and the pancake leaves at the release on a ballistic arc 31-40 cm over the pan, turning half a
turn about the pan's cross axis so it lands on its other face (golden one side, pale the other, so the flip reads).
The pan waits under it and dips 3.2 cm on the catch, then a little jiggle settles it. The eyes follow the pancake up
and down. Then the pan goes over the plate, tips 34 deg, the pancake slides out over the rim and drops onto the plate,
and the pan goes back on its ring.

**Canvas.** An easel with a white canvas (tilted back 8 deg) in front, the palette on the free hand (the thumb through
its hole, palm up at the waist) and the brush in the painting hand, held like a pen. Three dips (into blue, green,
yellow: a swirl in the blob, 6 mm), each followed by strokes with the bristle tip on the canvas's plane at 0.44-0.50
m/s (two sky strokes, a line of hills, then a sun), the tip lifting 1.6 cm between strokes. The paint is recorded off
the posed tip whenever it is within 12 mm of the canvas, so the strokes on the canvas are where the brush really went
(4 strokes, 90-93 cm of paint). Between the hills and the sun the painter steps back 34 cm (two steps), looks with the
head tilted 10 deg, holds the brush up at arm's length to size it up, and steps back in. At the end the brush comes
down and the head tilts the other way. The render page's views turn 35 deg to the brush side (stage.ts
`craftViewYaw`): front-3/4 looks past the canvas's edge at the painter and side looks onto the canvas's face from
behind the painting shoulder.

**Pool.** A pool table (green cloth at 0.79 m, cushions, rails, six pockets, sights) with the cue ball and an object
ball on the line to a side pocket and six others about. The player stands holding the cue upright like a staff, the
butt by the foot, sights along the line, then gets down: the front foot steps forward 30 cm, the back foot turns out
42 deg, the trunk bends to 61 deg from upright with the pelvis back 13 cm and down 10 cm, the head over the cue line.
The front hand's bridge goes flat on the cloth (its V at the cue's line, 1 cm over the cloth) and stays planted until
the stand; the back hand slides down the cue to 72 cm behind the bridge. 2-3 practice strokes (12 cm back, to the
ball), the shot (15 cm back, a 260 ms pause, an accelerating 250 ms stroke through the ball, a follow-through). The
cue ball rolls 26 cm (rolling, decelerating) into the object ball, which takes 88% of its speed and rolls into the
pocket and drops. The player stays down watching, then stands, the feet stepping back together and the cue upright
again, and watches the ball. The cue is drawn from the back fist through the bridge's V while the bridge is down.

## The judge

checks.ts adds `cooktop`, `easel` and `pool_table` to `NOT_SITTABLE` (a pool table's cloth at 0.79 m would otherwise
count as a seat under a bent-over player). The run's steps make it a moving support window (as for prep's saw).
Nothing else changes.

## Words

`craftOf` strips the look-alikes first (`NOT_CRAFT`) and leaves moving / seated / riding / dancing / swimming prompts
to the router (`NOT_CRAFT_CTX`). Left alone, and tested:

- pancake makeup / foundation, flat as a pancake, pancake day / breakfast / stack, eat / order / serve pancakes
  (table.ts eats them), stir the pancake batter (table.ts's stir).
- paint the walls / fence / a wall / the house (tool.ts's roller), paint your nails / face, face / spray / war paint,
  paintball, paint the town red, watch paint dry, paint over, paint a grim picture.
- a pool party, swim / jump / dive in the pool (swim.ts), relax by the pool, car pool / carpool, pool your money, a
  gene / talent / office pool, pools of blood, pool noodles / floats, and "play pool and then dance".

Decided: bare "paint" (and "painting", "paint with your left hand") is the easel; "cook pancakes" and "make pancakes
on the stove" are the pan flip, not table.ts's stir (table.ts `tableOf` yields a stir that names pancakes, unless it
also names stirring, a pot, soup, sauce or batter; `HUMANOID_PANCAKE=0` keeps the stir); "flip a pancake with a
spatula" is the pan toss too (there is no spatula variant); "break in pool" is left to the router.

## Numbers (`scripts/craft-metrics.ts`)

UI-path runs `out/craft/after` seeds 8701-8706 (recompiled with this checkout), 18/18 pass every hard check plus
smoothness, balance, feet_grounded, foot_sliding and timing:

| | before | after |
| --- | --- | --- |
| pancake | 4.4-6.3 s, no pan / pancake; smoothness 1/6, balance 1/6 failed | 11.6-13.7 s; 2-3 tosses, each flipped and caught (31.7-39.9 cm over the pan), the hand's drift on the handle 3.7-3.9 cm, plated 0 cm from the plate's centre |
| canvas | 6.0-6.9 s, no easel / brush / paint | 13.2-13.6 s; 3 dips, 4 strokes, 89.7-92.0 cm of paint in 3 colours, a 32.9-36.3 cm step back, the head tilted 10.3 deg, the sighting |
| pool | 5.1-8.2 s, no table / cue; foot_sliding 3/6, balance 2/6, feet_grounded 1/6 failed; the trunk 14-29 deg | 9.4-10.4 s; 3-4 strokes, the trunk 61 deg, the head 27 cm over the cue, the bridge 0 cm drift 1.0-1.1 cm over the cloth, the cue ball 0.26 m, the object ball potted 6/6 |

The variants pass on the before decisions with the prompt swapped (78/78: flip a pancake, make pancakes, toss a
pancake, cook pancakes, flip a pancake with your left hand; paint a picture, paint on an easel, paint like an artist,
paint with your left hand; shoot pool, play billiards, take a pool shot, play pool left-handed).

Rough edges: the pancake's batter does not cook (it is golden from the start on one face); the paint strokes are
ribbons of one width; the pool shot is always a straight shot to the far side pocket, with no chalking.

Tests: `tests/humanoid/craft.test.ts`.
