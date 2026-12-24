# The macarena, tying the shoes, binoculars (mlb.ts)

`src/humanoid/mlb.ts` stages three prompts for the whole clip, solved per frame:

- **"do the macarena"** (and "macarena dance");
- **"tie your shoes"** (and "tie your shoelaces", "lace up your boots", "tie your right shoe");
- **"look through binoculars"** (and "use binoculars", "bird watching", "birdwatching", "field glasses").

mlb.ts also stages a camera at the eye (`cameraProg`) and a baby in the arms (`babyProg`). See docs/twohand.md. The
waltz (`waltzProg`) is in docs/waltz.md; the hula hoop, the floss and salsa (`hulaProg`, `flossProg`, `salsaProg`) in
docs/party.md.

Look-alikes are left alone: "tie the knot", "tied up at work", "walk a mile in your shoes", "buy new shoes",
"reach for your shoe" (still floorreach.ts), "tie a tie", "binocular vision", "macaroni", "listen to the macarena".

## Why

In audit 1223g and the before runs (`out/mlb/before`, seeds 6201-6206):

- **Macarena.** The macarena card put the arms through the sequence, but the hands floated 24-59 cm from where they
  belong (the opposite shoulder, the back of the head, the opposite hip, the buttock). The pelvis moved only 3 cm,
  so there was no hip swirl, and there was no jump or turn. The clip ran 9.3 s.
- **Tying the shoes.** floorreach.ts knelt or crouched with the hands at the foot (on 3 of 6 seeds the knee never
  went down). The hands then circled 2.5 cm for 0.4-3.3 s. There were no loops, no cross and no pull.
- **Binoculars.** Both hands came to the face for 1.4-2.3 s with no binoculars. The head turned 8-59 deg with no
  reversals, so there was no scan.

## What is staged

**Macarena** (`macarenaProg`). The tempo is 102-104 BPM, picked by seed. The clip runs one 16-count cycle (two when the prompt asks for it twice: "twice", "two
times", "again"):

- Counts 1-12 are the arm places, one arm per count, the right first. Each place is a goal on the posed body:
  1. out in front with the palm down;
  2. the palm turned up, through thumb-up;
  3. the palm on the top and front of the opposite shoulder (the second hand lies over the first forearm);
  4. the palm on the back of the head on its own side;
  5. the palm on the opposite front hip pocket (the second hand over the first);
  6. the palm on its own buttock.

  Each move takes 0.55-0.78 of a count and lands on the count. It is a C1 spline through via points around the
  body (beside the head, in front of the chest, around the hip), so a hand never cuts through the trunk. A 1.2 cm
  knee bounce marks every count, and the hips sway a little with the arms.
- Counts 13-15 are the hip swirl. The pelvis makes 3 circles of 5 cm radius around the feet's centre, and the trunk
  tips with it. The hands stay on the backside.
- Count 16 is a jump with a quarter turn to the left: a 6 cm crouch, a 300 ms flight 7 cm high, 90 deg of turn, and
  a landing absorbed by 6 cm. The hands come off to a ready position by the waist and go straight out on the next
  count 1.

The elbow swivel for each place is searched once on the rest body (`bestGrip`) and then kept fixed, so the arm
solution does not flip mid-dance. One cycle runs about 12.5 s, inside the judge's 15 s `timing` limit; two cycles run
about 22 s (see Rough edges).

**Tying the shoes** (`shoesRoutine`). The body comes from floorreach.ts:

- `solveLowPose` with a half-kneel: the back foot steps back onto its tucked toes, that knee goes to the floor, and
  the trunk bends over the front foot. Both hands reach the instep.
- `plantedMove` plays the way down and the way up, 1.6 s each.

At the shoe, both hands follow a 5.6-6.2 s choreography, solved per frame. Each goal is a fingertip pinch at a
point in the shoe's frame:

1. pick up the lace ends off the floor;
2. pull them up taut;
3. cross them, right over left;
4. tuck one under;
5. pull tight sideways (the first knot);
6. make a loop in each hand (bunny ears);
7. cross the loops, tuck one, and pull them apart (the bow);
8. do the same again (the double knot);
9. give the bow a tug.

The chest rocks back with each of the 3 pulls, and the head follows the hands.

The laces are a held prop (`clip.held` object `laces`, kind `mlb`): two strands of 12 points per sample, from the top
eyelets. Each strand's shape follows its state:

- lying on the floor;
- held, sagging by its slack;
- knotted at the instep;
- a loop in the hand with a tail;
- a bow held in the hands;
- a tied bow.

Each change of state blends over 140 ms. props.ts draws each strand as 11 thin red tubes.

**Binoculars** (`binocularsProg`). The binoculars hang on the chest. The routine runs:

1. Both hands go to the barrels, and the pair is raised to the eyes: the eyepieces sit 2 cm off the eyes, and the
   barrels are level with them.
2. The lead hand's fingers twitch toward the focus wheel (it slides 1.4 cm in and back), 3 times in the clip.
3. The scan: the gaze sweeps 35-40 deg left over 1.8-2.0 s, pauses, sweeps 35-40 deg right over 2.4-2.7 s, pauses
   with a 4-7 deg tilt up and down, then settles on a spot 18-26 deg to the side and holds it. The trunk takes 0.45 of
   the turn (the chest twists, the pelvis yaws), and the head takes the rest through `aimHead`.
4. The pair is lowered back to the chest, and the lead arm points at the spot (a `point` record with the index
   finger).

The binoculars' frame is computed every frame from the posed head. It is slerped from the hanging frame on the chest
as the pair is raised. The hands are goals on the barrels' top and outer sides, so the elbows sit out and up. The
prop is `clip.held` object `binoculars`, kind `mlb`. Each sample stores the centre, the centre + forward and the
centre + up, and props.ts draws the barrels, the eyepieces, the objective lenses, the bridge and the focus wheel.
The clip runs 14.4-15.0 s.

## The judge

`clip.mlb` carries each window. Its `dyn` windows are a moving support for the judge (checks.ts `hopAt`):

- the macarena's jumps, with their flights in `air`;
- the kneel's way down and up.

Everything else is judged as before, including the 5-6 s on one knee at the shoe and the hip swirl.

## Switches

- `HUMANOID_MACARENA=0`, `HUMANOID_SHOES=0` and `HUMANOID_BINOCULARS=0` give the old clips, byte-identical.
- `HUMANOID_MACARENA_SHORT=0` gives the first macarena staging's two cycles (~22 s) for every macarena prompt.
- The waltz is staged here too (`waltzProg`, `HUMANOID_WALTZ=0`): see docs/waltz.md.
- With the switches on, every other prompt is byte-identical.

## Measuring

`scripts/mlb-metrics.ts` reports these metrics, all measured on the posed body:

- **Macarena:**
  - the closest each palm comes to each place (cm);
  - the time an arm is straight out in front;
  - the swirl's width and how many loops it makes;
  - the number of jumps and the total turn.
- **Tying the shoes:**
  - the time on one knee and the time with both hands at the shoe;
  - the spread of the fingertips, the number of pulls and the length of the hand path.
- **Binoculars:**
  - the time with the hands at the eyes and the elbows' height;
  - the head's scan range and its reversals;
  - the palms' distance to the barrels;
  - the time spent pointing.

The script also reports the judge's hard checks and its smoothness check.

```
npx tsx scripts/mlb-metrics.ts out/mlb/{before,after}/*.json
```

## Rough edges

- A macarena asked for twice runs about 22 s (two cycles of 16 counts at ~103 BPM), so the judge's `timing` check
  fails on the 15 s clip limit there. That check is not a hard check; the default one cycle passes it.
- With the palm up (place 2), the forearm cannot supinate fully, so the elbow bends to about 110 deg on that count.
- The kneel's trunk is deeply bent over the instep. The laces sit 10 cm off the floor, and floorreach.ts's
  least-effort search folds the trunk rather than kneeling taller.
- Only the front shoe is tied. The second shoe is optional and not staged.
- The binoculars have no strap.
