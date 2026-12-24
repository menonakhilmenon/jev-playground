# Ball play with a visible ball (ball.ts)

"catch a ball", "dribble a basketball", "shoot a basketball" (and "free throw"), "bounce a ball" and "kick a
football" / "kick a ball" are staged by `src/humanoid/ball.ts` for the whole clip, with a ball that flies on a
ballistic path. "throw a ball" keeps its CMU mocap and gets a ball that leaves the hand at release.
`HUMANOID_BALL=0` gives the old behaviour (clips byte-identical to HEAD).
Juggling ("juggle", "juggle three balls") is jugyoga.ts's, with this ball prop (docs/jugyoga.md).

## Why it broke (audit 2026-12-23e; UI-path runs seeds 4401-4406, `out/ball/before`)

- No prompt ever showed a ball. There was no ball prop, so nothing could be caught, bounced or kicked.
- **"catch a ball"** was arm poses: arms wide and up in a squat, then crossed at the chest, or a bow with the arms
  forward. Nothing came towards the body, and the head didn't track anything.
- **"kick a football"** was a look_down + lean_forward hold (head down 0.8-1.3 s) and then a kick_right pose with
  an arm thrown out. There was no approach, no plant foot and nothing to kick.
- **"dribble a basketball"** was a crouch with a reach forward. **"shoot a basketball"** was a jump_tuck with the arms
  raised overhead. **"bounce a ball"** was a hand cycle.
- **"throw a ball"** read well (CMU 124_09 / 124_12) but threw nothing.

## What it does

- **Words** (`ballOf`, on the prompt). catch / dribble / shoot, free throw, "shoot hoops" / bounce / kick a ball,
  football or soccer ball. The ball type comes from the words (basketball, football, plain ball). "Dribble" with a
  football is left to the old path. Left alone: "have a ball", "on the ball", "catch a cold / a bus / my breath",
  "shoot a video", "the ball is in your court".
- **Run.** It covers every beat of the clip, like hop.ts, and takes the place of every other staging. It starts from
  the standing rest after the lead-in and plays raw in a real-motion window. Self-correct keeps every part
  (`ballPart`). The side comes from the prompt, else the script's words, else the beat's hand.
- **The solve.** Each frame (30 fps) runs on the fall pass's body model (`fall.solveBody`):
  - The palms go to goals on the ball's surface (floorreach `solveArm`, a swivel per phase).
  - The feet are planted or follow ankle tracks.
  - The head aims at the ball (handlook `aimHead`), and the anatomy projection runs.
- **The ball.** It is stored per frame in `clip.held` (`kind: 'ball'`, `ball.path` [t, x, y, z]) and drawn by props.ts
  (`ballObject`, with basketball seams, football patches or a red band). It spins with its speed. While it is in
  contact it rides the palms. In the air it flies with g = 9.81 (`flight`). It bounces with restitution 0.78
  (basketball), 0.65 (football) or 0.72 (ball), keeps 0.92 of its horizontal speed per bounce, and rolls with
  0.6 m/s² friction. Exact samples are inserted at each event (bounce, kick, release, catch) so the drawn line
  doesn't cut corners.

### The moves

- **Catch.** The ball is thrown from 7.2 m in front, about 1.1 s in the air. Six variants by seed: chest, high, side,
  low. The eyes follow it from the thrower. The hands come up to a ready pose (palms forward, elbows down) and meet
  the ball 7 cm short of its predicted point. They give with it, draw it to the chest, and hold it there, with a
  small step and a knee bend that recovers.
- **Dribble.** A low athletic stance (pelvis 14 cm down, a 20° lean, the guard arm up). The ball takes 470-540 ms
  a bounce (~2 Hz), with the hand on it 36% of the cycle and pushing it down. A crossover to the other hand happens
  in 60% of the seeds. At the end the ball is gathered in both hands.
- **Shoot / free throw.** A hoop prop (props.ts `hoopObject`: rim 3.05 m, net, backboard, post) is 3.6 m away
  (4.2 m for a free throw). The shooter dips 11-13 cm, sets the ball above the forehead with the guide hand on the
  side, then extends onto the toes. The arm extends with a wrist flick and holds a follow-through. The ball leaves at
  about 52° for the rim, drops through the net, which slows it, and bounces away.
- **Bounce.** A two-hand bounce at waist height and a catch, 3-4 times.
- **Kick.** The ball sits on the floor ahead. There are two approach steps, and the plant foot lands beside the ball
  (13 cm to the side). The kicking leg swings back and through, and the instep meets the ball at the exact contact
  frame. A follow-through follows, the foot comes down, and the other foot steps up. The ball leaves at 10.5-12 m/s
  and rises 2.4-3.6 m/s. The head looks down at the ball only around the contact. The opposite arm swings out for
  balance.
- **Throw.** The mocap clip is unchanged. compile.ts samples the finished clip and finds the release (peak forward
  palm speed). From there a small ball flies with the palm's velocity.
- **Juggling** is not staged.

The judge reuses the hop windows for `clip.ball` (not for the throw): balance isn't checked in the dynamic parts,
and a foot on its toe counts as standing.

## Results (UI-path runs seeds 4401-4406, `scripts/ball-metrics.ts`; `out/ball/before`, `out/ball/after`)

| prompt | before | after |
|---|---|---|
| catch | no ball; hands 42-58 cm apart for 0.3-1.5 s | caught 4.0-4.6 cm from the predicted point; gaze on the ball 0° error; hands on the ball 0.4 cm (p90 0.4); held 2.6-2.7 s |
| dribble | no ball; crouch + reach | 7-8 floor bounces at 1.95-2.1 /s, every one planned (0 ms off); hand on the ball 0.4 cm (p90 1.0-1.2) |
| shoot | no ball, no hoop; a jump tuck | released at 50°, 6.2-6.3 m/s, through the rim (2.0-2.3 cm from its centre); hold 0.4 cm (p90 0.8-0.9) |
| bounce | no ball; a hand cycle | 4 bounces at 0.8 /s, all planned; caught 2.5-2.7 cm from the predicted point |
| kick | no ball; head down 0.8-1.3 s | instep on the ball at contact 0.1-1.1 cm (15-20 ms within 3 cm); ball 10.9-12.2 m/s; head down 0.5 s |
| throw | no ball | mocap unchanged; small ball released at -1 to 6°, 9.5-9.9 m/s |

- All 30 staged clips pass every Tier-1 hard check, and they read as the action by eye (front and side sheets).
- The throw clips with the ball differ from the HUMANOID_BALL=0 compile only by the ball. The limb_through_body
  failure these throw decisions had (there with HUMANOID_BALL=0 too) was the staged overhand follow-through's glove
  arm going into the chest, not the CMU take; it is fixed by a clearance projection in throw.ts (docs/greet.md).
- Structural regress (`out/structural/eval/runs.json`): 19/19 clips are byte-identical to HEAD, with the staging on
  and with HUMANOID_BALL=0 (the acting/tired_walk slide FAIL predates this).
- The quality scorecard is unchanged (0.541).

## Rough edges

- In the follow-camera sheets the hoop is off-frame, and only the shot is visible.
- The ball appears when the hands reach it (~0.4 s); there is no pick-up.
- The throw's ball is small and fast, so it is visible in one or two frames.
- Juggling isn't staged.

## Credits

The throw keeps the CMU Graphics Lab Motion Capture Database clips (mocap.cs.cmu.edu; funded by NSF EIA-0196217).
No new mocap is committed: the ball moves are procedural.
