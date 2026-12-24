# A hula hoop, the floss and salsa (mlb.ts hulaProg / flossProg / salsaProg)

`src/humanoid/mlb.ts` stages these prompts for the whole clip, solved per frame on door.ts's standing body model (the
same plumbing as the macarena and the waltz: compile.ts `mlbSegment`, `clip.mlb`, checks.ts `hopAt`, selfcorrect.ts
`mlbPart`):

- Hula hoop: "hula hoop", "spin a hula hoop", "do the hula hoop" (and "hula hooping", "spin a hoop around your
  waist"). Kind `hula`.
- The floss: "do the floss dance", "floss", "the floss" (and "do the floss", "flossing", "floss like the backpack
  kid", "the fortnite floss"). Kind `floss`.
- Salsa: "dance salsa", "salsa dancing", "do a salsa step" (and "salsa dance", "dance the salsa", "salsa", "a salsa
  turn"). Kind `salsa`.

These are left alone: "salsa recipe", "make salsa", "eat chips and salsa", "pour salsa on tacos", "listen to salsa
music"; "floss your teeth", "dental floss", "brush and floss", "floss between your teeth", "candy floss" (grooming
stays with groom.ts); "jump through hoops", "basketball hoop", "spin a hoop on your arm", "buy a hula hoop".

They are in mlb.ts rather than a module of their own because the macarena and the waltz already give everything they
need there: the per-frame standing solve, the keyed hands, the feet's steps, a held prop record, the judge's windows and
the self-correct hook. The only addition to the frame loop is `Prog.arms` (an arm driven by its directions instead of a
hand goal, for the floss's straight arms).

Off switches: `HUMANOID_HULA=0`, `HUMANOID_FLOSS=0`, `HUMANOID_SALSA=0`. With all three set, the before decisions and
the structural regression set compile byte-identical to HEAD.

## Why it broke (UI-path runs seeds 7701-7706, `out/dance3/before`)

- **Hula hoop:** nothing staged it. The beats' picks (`stand_wide`, hip-circle customs) gave a standing sway with no
  hoop. The pelvis circled 0.1-1.4 cm at 0.02-0.39 rev/s. Five of six failed balance and foot_sliding, and one failed
  smoothness and feet_grounded.
- **The floss:** the floss anchor card's poses. It read roughly as the floss (6 swings at 115 BPM, one hand in front
  and one behind at 86% of the extremes), but it was only 6.0-6.5 s long and the hips went the other way at only 29-57%
  of the extremes.
- **Salsa:** the salsa / salsa-basic-step cards the runs wrote. They gave 2-6 touchdowns at no steady tempo (120-1680 ms
  apart), 0-1 groups of three steps, and 2-3.5 deg of hip roll. All six failed smoothness and balance, and five failed
  feet_grounded.

## What is staged

### Hula hoop (~9 s)

The clip opens with the hoop already round the waist, held in both hands 37 deg either side of the front
(`startsHeld`, as the baby). The hoop's centre is 12.5 cm behind the waist.

1. The hoop is wound up 35 deg to the right, the trunk turning 14 deg with it.
2. It is thrown to the left and spins up over 550 ms to 1.8-2.2 rev/s, picked by seed. The hands let go and go out to
   the sides at shoulder height, then up over the head in a wide V (3.7-6.2 s), then out again.
3. The hoop spins down over 400 ms into the hands, which come to the front over it. The spin-down is timed so that the
   hoop's last turn ends at the front.

While the hoop rides, it touches the waist: an ellipse 15 cm across to the side and 12 cm front-back, 11 cm over the
pelvis. Its centre is opposite the contact point, and it is tilted 5 deg with its far side down. The pelvis circles
3 cm round the feet at the hoop's rate, 40 deg ahead of the contact (it drives the hoop). The trunk rocks 2.5 deg with
the circle and the knees are soft (2.5 cm).

The hoop is a held prop: `clip.held` object `hoop`, kind `mlb`. Each sample stores the centre, the centre + a direction
in its plane that turns 0.7 of the orbit (the hoop's own roll), and the centre + its normal. props.ts draws it as
8 striped arcs (`hulaHoopObject`, `MLB_PROPS.hoop` mirrors `HOOP_GEO`: R 0.5 m, tube 1.3 cm), so the turn shows.
`clip.mlb` carries `hoop: { hz, revs }` and the phases hold, windup, spin, steady, armsUp and catch. There are no dyn
windows: the feet stay planted, so balance, grounded and sliding are judged throughout.

### The floss (~10.5-11 s)

16 counts at 112-120 BPM, one swing a count, with a 1 s lead-in and the arms back down at the end.

The arms are straight, with the elbow soft (12 deg). They are driven by their directions from the shoulder in the
chest's frame (`Prog.arms`, door.ts's ArmDir) through four places, keyed with Catmull-Rom tangents and stopping at
every count:

| Place | Where the hand is |
| --- | --- |
| cross | crossed in front of the other hip |
| back | out behind its own hip |
| front | out in front of its own hip (passing) |
| mid | in front of the middle (passing) |

On even counts the arms are out to the right: the left arm crossed in front and the right arm behind its hip. On odd
counts they are out to the left.

Between counts, the near arm comes round its hip to the front and across, while the far arm uncrosses and goes round
its own hip to the back. So at every extreme one hand is in front and one behind, and the one in front alternates.

The body moves against the arms:

- The hips go 8 cm the other way.
- The pelvis rolls 7 deg, that hip up.
- The chest turns 14 deg with the arms.
- The knees are soft (2 cm), with a 1 cm bounce on every count.

There is no hand solve, so there are no swivel flips. A first version with hand goals behind the hip flipped the
shoulder and failed smoothness.

`clip.mlb` carries the bpm, the counts and the crosses. There are no dyn windows.

### Salsa (~11 s)

The leader's part, on 1, at 176-188 BPM. A count of 4 is the lead-in, with the hands coming up into open position.

1. **A basic:**
   - 1: the left foot forward (the break)
   - 2: the right replaced
   - 3: the left back beside it
   - 4: a pause
   - 5: the right back
   - 6: the left replaced
   - 7: the right beside it
   - 8: a pause
2. **Two cross-body leads:**
   - 1: forward
   - 2: replace, turning 45 deg left
   - 3: the left side, out of the slot, turning to 90
   - 5: the right back in, at 135
   - 6: the left, at 180
   - 7: the right closes

   Each lead turns 180 deg, so the two bring the dancer back to the front. The right hand goes to the partner's back on
   1-2 and comes off on 5. The left hand goes up over the head on 3-4, stays over through 5-6 (leading the partner
   across) and comes down on 7.
3. **The finish** on the next 1: the right hand up and the left out low to the side.

The breaks are 20 cm. Each step's foot is off the floor for the half count before it lands (2.5 cm up; 1.2 cm for a
replace), and a foot turns only in the air (45 deg a step at most).

The Cuban hip is driven by the weight foot:

- The pelvis moves 0.42 of the way toward the weight foot.
- The weight leg's hip goes up (6 deg roll) and back (7 deg turn), with the chest held square.
- The knees are soft (2.5 cm), with a 0.8 cm settle on every step.

`clip.mlb` carries the bpm, the counts, the figures' downbeats (`bars`), the steps `[foot, figure, t0, t1]`, the
headings after each lead (180, 360) and the phases (basic, cbl, finish). Its one `dyn` window, from the first step to
the last, is a moving support for the judge, as for the waltz.

## Measuring

`scripts/party-metrics.ts` measures everything on the posed body, so the before runs read the same way:

- **Hula hoop:**
  - the hoop's orbit rate round the pelvis and its revolutions (from the hoop record);
  - the hoop's height range against the pelvis;
  - the ring's miss of the waist;
  - the pelvis's circle (RMS radius round its 0.5 s mean) and its rate;
  - the time both wrists are at shoulder height or above.
- **The floss:**
  - the swings and their tempo;
  - the extremes with one wrist 10 cm in front of the pelvis and the other 5 cm behind;
  - the extremes where the front wrist alternates;
  - the extremes with the hips on the other side;
  - the hips' range;
  - the elbows' angle.
- **Salsa:**
  - the touchdowns and their tempo;
  - the groups of three a count apart with a pause after;
  - the pause over a count;
  - the forward-back break;
  - the pelvis's roll range;
  - the net turn.
- **All three:** the judge's hard checks, smoothness, balance, feet_grounded, foot_sliding and timing.

```
npx tsx scripts/party-metrics.ts out/dance3/{before,after}/*.json
```

## Rough edges

- **Hula hoop:**
  - The hoop rides on a fixed waist ellipse with no physics. It cannot drop, and the pelvis drives it by construction.
  - The hands go out through the swept circle at the throw and come back through it at the catch. The hoop passes
    near them for a fraction of a turn.
- **The floss:**
  - The hands are open (no fist).
  - The crossing arm passes over the belly fairly high, because the arm is straight from the shoulder.
- **Salsa:**
  - The partner is implied: no second body.
  - The cross-body lead's footwork is simplified. Each foot lands in its rest stance under a centre turned 45 deg a
    step, so the feet never pivot on the floor.
  - The arm styling is minimal.
