# Stick and ball sports: a hockey slapshot, a volleyball spike, a cricket delivery (sport.ts)

"take a hockey slapshot" (and "hockey slapshot", "a slap shot", "shoot a hockey puck", "play ice hockey"), "spike a
volleyball" (and "volleyball spike", "play volleyball", "spike the ball") and "bowl a cricket ball" (and "bowl in
cricket", "bowl a bouncer", "bowl a yorker", "fast bowling") are staged for the whole clip by `src/humanoid/sport.ts`.
It rides on swing.ts's run: `swingOf` asks `sportOf` first, and `swingRoutine` hands the three kinds to `sportProg`.
The programs use swing.ts's machinery:
- the feet's `FootLine` steps (a new `run` flag gives half-cosine running steps)
- pelvis and trunk `Track`s
- the stick's top hand on `ImpKey`s with the bottom hand on the shaft (`grips`, with a slide)
- for the spike and the cricket arms, `Prog.dirArms`: per-frame arm directions (upper arm, forearm or a straight-arm
  bend and twist) that sport.ts's `DirLine` interpolates with a C1 Hermite and swing.ts's `dirArm` turns into
  shoulder / elbow / wrist angles (projected feasible)

New `Prog` hooks:
- `rootXZ`: the body's path
- `fly` / `feetFly`: a ballistic jump
- `sole`: skates
- `scenery`: the net, the pitch, the goal
- `skates`
- `limits`

Look-alikes are left alone:
- "play hooky", "hockey mom", "a hockey stick graph", "field hockey", "watch hockey on tv"
- "spike in prices", "a spiked drink", "spike the punch", "a volley of insults", "watch volleyball"
- "cricket chirping", "it's not cricket", "a bowl of soup", "bowl me over"

Off switches: `HUMANOID_SLAPSHOT=0`, `HUMANOID_SPIKE=0`, `HUMANOID_CRICKET=0`. With all three off, every clip
recompiles byte-identical to the commit before this one.

## Why it broke (audit 1224, batch 5; UI-path runs seeds 7501-7506, `out/sport2/before`)

Nothing in the router could act these out, so the beats' pose picks played as written:
- **slapshot**: a lean then a lunge with the hands apart. There was no stick, puck, wind-up or skates. 6/6 runs had
  foot sliding or smoothness fails, and 1 failed limb_through_body.
- **spike**: a crouch, then a `jump_tuck` with `raise_overhead`. There was no approach, arm whip, ball or net. 6/6 runs
  failed smoothness, and **2/6 failed the hard check anatomically_impossible**:
  - s7502: the right shoulder rotated 60 deg past its range at 2136 ms
  - s7506: the left shoulder 62 deg past at 2198 ms, plus limb_through_body
- **cricket**: a step into a lunge with the arm overhead. There was no run-up, bound, straight arm over the top or ball,
  and "bowl ..." words could fall to fencebowl.ts's ten-pin bowling.

**The anatomically_impossible cause:**
1. compile.ts `planJump` builds the jump's upper body as dense 'pose' keys blended per joint (a slerp) from the prep
   pose (`swing_back` / `arm_out_side`) to the jump's arm pose (`raise_overhead`).
2. Both end poses are feasible, but the slerp takes the short way round, and that path passes ~60 deg beyond the
   shoulder's internal rotation.
3. The final pass projects those keys frame by frame (Euler pops) and records them as an impossible *decided* pose,
   which makes `clip.anatomy.worst.excess` > 15.

The fix is `anatomy/feasible.ts blendPath(a, b)`. If `pathFeasible(a, b)` fails, it returns the anatomical blend path
that is already used elsewhere. planJump uses it in `upperAt`, and gait.ts `planGait` uses it in `frameAt`, which has the
same per-joint blend. It is gated by `HUMANOID_SPIKE`. It is general code, but it only changes a clip whose blend leaves
the range. I recompiled 424 saved decisions from `out/*/{before,after}` (every saved one with a jump or a hop, plus one
per prompt) with it on and off. Only the spike clips differ, and the spike staging is also on that switch. The
structural-regress set is identical.

## What it does

### Slapshot (`slapProg`)
- **Setting.** Skates (`sole` 0.07; compile.ts adds an `iceskates` seat with a `board` record, so the judge's
  skate support and glides apply), a rink (ride.ts `rideScenery`), a goal 10 m toward the target, a puck, and a stick.
- **The stick** (props.ts `SWING_HAND.stick`): a 1.42 m shaft and a 0.3 m blade at a 36 deg lie. The top hand is on the
  knob. The bottom hand starts 0.22 m down the shaft and slides to 0.34 m for the shot. `bladeOf` gives the blade's
  heel, middle and direction exactly as props.ts draws it.
- **Address and waggle.** Side-on to the goal, the skates ~0.68 m apart, knees bent, a hip hinge, the blade on the ice.
- **Wind-up.** The stick is raised back to ~2.5 m, the blade 1.2 m above the shoulders. The pelvis turns 16 deg and the
  chest 72 deg, and the weight goes over the back skate.
- **Downswing.** Hips first, then chest, then hands. The blade reaches the ice (0-6 cm) at the puck.
- **Puck.** It leaves at 32 m/s and lands in the goal's mouth.
- **Back leg.** It drives and extends: the back skate kicks up off the ice and lands in toward the front one.
- **Follow-through.** Low toward the target: the blade at ~0.7 m, the shaft ~53 deg off the line.

### Spike (`spikeProg`)
- **Approach.** 3 running steps, left-right-left for a right-hander: a 330 ms first step, then a long penultimate step
  and a quick close, reaching 3.5-4 m/s.
- **Arm swing.** Both arms swing back on the penultimate step and forward-up through the take-off.
- **Jump.** Two-footed, `v0` 2.95-3.15 m/s, giving 0.59-0.63 m and ~630 ms in the air. The feet point in the air.
- **In the air.** The hitting arm goes on up and draws back into the bow (the elbow at shoulder height, the hand 38 cm
  behind the head) while the other arm points up at the ball, 46 cm above the head.
- **Whip and contact.** The whip is one even (hand-path-weighted) minimum-jerk sweep of 400 ms. Contact is at the
  sweep's middle, just before the apex: the palm at 2.42-2.49 m, against a standing reach of 2.04 m, in front of the
  hitting shoulder. The trunk's jack-knife is centred on contact.
- **Ball.**
  - Before the set: a pass from the back court, already in the air when the clip starts.
  - The set: from the setter's spot at the net, arriving at the contact point.
  - The spike: out at 21 m/s, 13 deg down, over the tape (6-10 cm clear) into the far court.
- **Landing.** Two feet together on bent knees (~88 deg), then a settling step.
- **Net.** 2.24 m to the tape, 0.5 m ahead of the hand at contact. The body never reaches it (12 cm at closest, the
  hand in the follow-through). The mesh is see-through and casts no shadow.

### Cricket (`cricketProg`)
- **Run-up.** 7-9 strides, accelerating to 4.7-5.1 m/s, with the arms swinging against the legs.
- **Bound.** Off the left foot (for a right-armer), the pelvis rising ~20 cm. The bowling hand gathers by the chin,
  and the front arm goes up high toward the batter.
- **Back-foot landing.** Side-on: the pelvis turned 62 deg and the shoulders 100 deg.
- **Arm over the top.** The bowling arm drops down and back and circles over the top in one even 360 ms sweep. It stays
  straight: the elbow bends at most 6-7 deg from horizontal-behind to the release, under the 15 deg law.
- **Release.** At the top (the hand at ~1.96 m, the arm 8-14 deg off vertical, the hand at ~15 m/s), while the front arm
  pulls down and in.
- **Ball.** It bounces ~4 m short of the far stumps and hits them at 0.45 m (27 m/s). A bouncer is pitched short and
  rears to head height (31 m/s).
- **Follow-through.** Across the body (the hand ~30 cm past the midline), running on ~2.5 m.
- **Pitch** (props.ts `cricket_pitch`): the outfield, a 20.12 m strip, the creases, and both sets of stumps.
- **Routing.** fencebowl.ts asks `cricketOf` and leaves cricket words alone. "go bowling" and "bowl a strike" stay
  ten-pin.

## The judge (judge/checks.ts)

- `NOT_SITTABLE` gains `volleyball_net`, `cricket_pitch` and `hockey_goal`.
- A swing window may carry its own fast-motion `limits` (`swingFastLimits`). The others keep 14 m/s / 2400 deg/s.
  - The cricket window (run-up through follow-through) allows 20 m/s: a running foot swings at about twice the body's
    speed, and a bowling hand releases at 15-25 m/s.
  - The spike window allows 22 m/s for the world hand speed. That speed is the hand's own whip (13-20 m/s) plus the
    body's run-up and take-off (3-4 m/s).
- The acceleration limit (400) is unchanged.

## Before -> after (seeds 7501-7506; `scripts/sport-metrics.ts`)

| | before | after |
|---|---|---|
| slapshot props | none | stick + puck + goal + skates |
| slapshot wind-up (blade over the shoulders) | – | +120 cm |
| slapshot blade at the ice / blade speed at contact | – | 0-6 cm / 35-40 m/s |
| puck | – | 32 m/s, 6/6 into the goal |
| spike approach / jump | crouch + tuck | 3 steps at 3.5-4 m/s / 59-63 cm, 610-639 ms |
| spike contact vs standing reach / hand speed | – | 2.44-2.48 vs 2.04 m / 14.6-15 m/s |
| spike ball | – | 21 m/s, -13 deg, 6-10 cm over the tape |
| cricket run-up | 1 step | 7-9 strides, 4.7-5.1 m/s |
| cricket side-on at the back foot (pelvis/shoulders) | – | 62/100 deg |
| cricket elbow bend / release height | – | 6-7 deg / 1.96 m |
| cricket ball | – | 27.4 m/s, bounces 4 m short, stumps at 0.45 m |
| hard checks | 15/18 (spike 2 x anatomically_impossible, 2 x limb_through_body) | 18/18 |
| smoothness / foot sliding / grounded / balance | 15/18 runs with a soft fail | 0/18 |

## Rough edges

- **Blade timing.** The blade's lowest point comes 1-8 ms after contact, not clearly before it. The puck is placed where
  the blade's middle is at contact.
- **Stick lie.** The lie is flatter than a real stick (36 deg against ~45). The top hand's wrist range keeps the shaft
  near 30 deg to the ice, so a real lie would tip the blade's toe up.
- **No other players.** The setter and the batter are not drawn: the ball comes from and goes to empty spots.
- **Hand near the net.** At its closest, the hitter's hand is 12 cm from the net in the follow-through.
- **Spike speed limit.** The 22 m/s world-speed allowance is a judge relaxation for this window only.
- **Even sheets miss the jump.** An evenly spaced 8-frame sheet catches the approach and the landing, not the airborne
  bow. Use `--from/--to` around the jump to see it.

## Files

- `src/humanoid/sport.ts`: the words, the programs and `DirLine`.
- `src/humanoid/swing.ts`: the new Prog hooks and `dirArm`.
- `src/humanoid/props.ts`: the stick, the puck, the volleyball, the cricket ball, the net, the pitch, the goal.
- `src/humanoid/compile.ts`: the skates' seat and board, scenery, and window limits.
- `src/humanoid/judge/checks.ts`
- `src/humanoid/fencebowl.ts`: `cricketOf`.
- `src/humanoid/anatomy/feasible.ts` (`blendPath`) and `src/humanoid/gait.ts`
- `scripts/sport-metrics.ts`
- `tests/humanoid/sport.test.ts`
