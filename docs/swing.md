# Swinging an implement and throwing a disc (swing.ts)

`src/humanoid/swing.ts` stages these prompts for the whole clip:

- Baseball: "swing a baseball bat", "swing a bat", "batting practice", "hit a baseball", "hit a home run" (also
  "homer", "grand slam", "out of the park"). With a ball word the pitch comes in and is hit; a home run leaves high.
- Tennis: "play tennis" (ready, forehand, recover, backhand), "hit a forehand", "hit a backhand" (two-handed; "one-handed
  backhand" is one-handed), "hit a tennis serve" / "serve" / "ace" with a tennis word.
- Golf: "swing a golf club", "tee off", "drive the ball down the fairway", "swing a driver / an iron".
- Frisbee: "throw a frisbee", "toss / fling / flick a disc", "ultimate frisbee", "disc golf" (a backhand throw).
- "left-handed" / "lefty" mirrors any of them.

Sword and axe swings are not staged.

The props are in props.ts (`SWING_HAND`, `swingObject`): a wooden bat (0.84 m), a golf club (0.9 m, an iron's head), a
tennis racket (0.68 m, an oval head with strings) and a 27 cm disc with a stripe. Each is rigid in its butt hand:
the handle runs through the fist out of the thumb side, the racket's face is in the palm's plane, the disc lies flat
under the thumb. Balls use ball.ts's flight (`bounceTo` is exported for the tennis ball's bounce): a baseball, a
tennis ball and a golf ball, drawn with their colours and seams. The disc flies on its own path with 7 rev/s of spin.

`HUMANOID_SWING=0` gives the old behaviour. With it set, the 36 before-runs recompile byte-identical to HEAD. No mocap
is used: the timing and the ranges come from the biomechanics literature (below), the poses are solved from geometry.

## Why it broke (UI-path runs seeds 4901-4906, `out/swing/before`)

The router has no implement poses, so it picked the nearest held ones:

- **Bat:** cross_chest or a two-hand clap at the shoulder, then a twist and a step. No bat. The hands move at
  2.8-4.1 m/s, the chest turns 43-157 deg, and the hips' and the hands' peaks come in no order (1 of 6 in order).
- **Home run:** the same, plus a raise_overhead. No bat and no ball.
- **Tennis:** a crouch, then reach_forward or a twist. No racket, no stroke, the chest turns 45-67 deg. One run fails
  Tier-1 (anatomically_impossible).
- **Serve:** raise_overhead and lean picks; the hand ends on the same side of the body in 5 of 6.
- **Golf:** lean_forward reach_forward, then cross_chest with a twist. No club, the hands at 1.4-3.2 m/s.
- **Frisbee:** the throw staging's overhand (a baseball throw): released at 1.6 m going down 33-36 deg, no disc.

## What it does

### Words (`swingOf`, on the prompt)

- Bat: "swing ... bat", "baseball / softball bat", "batting stance / practice / cage", "home run", "homer", "grand slam",
  "step up to the plate", "hit / smash / swing at a baseball / pitch / fastball".
- Golf: "golf", "golfing", "tee off", "drive the ball off the tee / down the fairway", "swing a club / driver / iron /
  wedge". Not "golf clap", "mini golf", "putt", "golf cart / course", "watch golf".
- Tennis: "tennis", "racket", "racquet", "forehand", "backhand". A serve: "serve", "ace". Not "table tennis", "ping
  pong", "badminton", "squash", "tennis shoes / elbow", "watch tennis", "on TV", "backhanded compliment", "make a racket".
- Frisbee: "frisbee", "flying disc", "throw / toss / fling / flick / huck a disc". Not "catch a frisbee" (unless it is
  thrown back), "frisbee dog", "watch the frisbee".
- Left alone: "swing by later", "mood swings", "swing dance", "swing music", "in full swing", "take a swing at it",
  "watch a baseball game", "golf on TV", "serve dinner", "throw a baseball" (throw.ts).

### Run and pipeline

- **Run.** Every beat of the clip. The clip is played raw in a real window (joints 'all').
- **Compile.** compile.ts `swingSegment` pushes the keys, adds the implement and the balls / disc to `clip.held`, and
  records `clip.swing` `{kind, side, t0, t1, air, dyn, fast, strokes, implement}`. The run blends in from the
  previous pose over 300 ms.
- **Precedence.** After the robot / swim / hop runs, before the ball run. It excludes the ball, greet, gym, table,
  instrument, tool, chair, acro, fall, stair, groom, look, clap, box and 100 m stagings, the dance and the throw.
- **Self-correct** keeps every part (`swingPart`).
- **Judge** (checks.ts). In a stroke's fast window (the downswing to the finish, `clip.swing.fast`) the smoothness
  limits are raised: joint speed 14 m/s, acceleration 400 m/s², bone turn 2400 deg/s. A bat swing's hands peak at
  7-11 m/s (Blast Motion: amateurs 7-9, MLB 9.5-11), a golf swing's at 8-10; the lead forearm turns 1500-2200 deg/s
  near contact (Escamilla 2009, Nesbit 2005), a serve's forearm pronates at ~2000 (Fleisig 1996). Outside those
  windows the usual limits apply. The run's window is a moving support for grounding / sliding / balance, like the
  ball and greet runs (the stride, the split step, the rear foot up on its ball).

### The body

The whole clip is a program of tracks:

- the feet's steps (a foot only moves while it is off the floor);
- the rear foot's heel lift and its turn on the ball of the foot;
- the pelvis's and the chest's world yaw, the trunk's pitch and side bend, the knees' drop;
- the gaze. The neck and head share up to ~88 deg of turn, so the batter's eyes stay on the pitcher and the server's
  on the toss.

The legs are solved to the feet each frame (gait.ts `solveLeg`). The root carries 45% of the pelvis's turn, so the
hip joint stays inside +-45 deg. The chest turns at most 43 deg against the pelvis (the trunk's 45).

The kinematic sequence: the pelvis's sweep starts first, the chest's a little later and longer, the hands' later and
longer still. The yaw-rate peaks then come pelvis -> chest -> hands (Putnam 1993; baseball Welch 1995; golf Cheetham
2008).

### The hands

Each hand key puts the grip at a point (chest frame or the stance's frame) with the implement along an axis. It is
solved once:

- table.ts `solveGoal`, on the root's own frame (floorreach's arm solve mirrors the right arm and keeps the root's yaw);
- a search over the grip's roll about the handle, the elbow's swivel, and a cone of tilts of the axis (24 deg, a
  contact 14-16);
- the cost: the grip's miss, the axis's angle off the asked one (0.05 per deg), the wrist and elbow clear of the
  judge's torso capsule and head, the distance from the previous key's arm, and, for the butt hand, whether the other
  hand can reach the handle from there.

Between the keys the arm is played in joint space: a C1 Hermite, the shoulder on its quaternion, the elbow and the
wrist in Euler space inside their boxes. A swing is an arc, never a chord. A fast phase is one minimum-jerk move over
several keys passed at given times, so the hands keep moving through contact (a contact key keeps its pace through
the key). The second hand is solved onto the drawn handle every frame, its palm opposite the first's, and kept
continuous from frame to frame; in the tennis ready position it is on the racket's throat.

### The strokes

- **Bat.** A side-on stance (feet 0.62 m apart), the hands together by the rear shoulder, the bat up and back, a
  waggle. The load: the front foot lifts and strides 13 cm, opened 36 deg; the hips and the chest coil back. The swing:
  - the pelvis turns 92 deg over 320 ms, the chest 140 deg over 324 ms starting 26 ms later;
  - the hands go through the slot to contact in front of the plate, the bat level (-5 to -6 deg at contact);
  - the rear heel comes up 38 deg and the rear foot turns 72 deg on its ball;
  - the bat wraps round, up over the front shoulder, both hands on it.

  The finish holds for 0.9-1.2 s, then the bat comes down and the rear foot steps in.
  - With a ball, a pitch comes from 17.5 m in 0.48 s to the sweet spot at contact and leaves at 33 m/s, 14 deg.
  - A home run leaves at 44 m/s, 29 deg, and the eyes follow it.
- **Tennis.** The ready position: knees bent, the racket in front, the other hand on its throat. Each stroke:
  - a split step, then the unit turn (the shoulders 72 deg side-on, the outside foot back and open);
  - the racket drop, the front foot steps across, a low-to-high swing through contact in front of the body;
  - the back foot up on its ball and turned, the finish over the far shoulder (forehand) or the racket-side shoulder
    (two-handed backhand: both hands; one-handed: the arm out high to the side);
  - the recovery steps back to the ready stance.

  A ball comes in from the far court with one bounce to the strings at contact and leaves at 24 m/s.
- **Serve.** Side-on, the front foot toward the target. The toss arm goes up straight and releases the ball at
  ~2.4 m. The knees bend into the trophy pose (the racket up behind the head, the trunk arched), then:
  - the racket drops behind the back and comes up to meet the ball above the head, straight up;
  - the forearm pronates, the follow-through goes across the body to the far hip;
  - the back foot comes through to land in front.

  The ball leaves at 40 m/s, 7 deg down.
- **Golf.** Address: bent 30 deg at the hips, the club to the ball on the floor, a waggle. Then:
  - the takeaway and the top (the shoulders 76 deg, the hips 30);
  - the downswing led by the hips, impact with the club to the ball, the release;
  - a high finish: the rear foot up on its toe (62 deg) and turned 48 deg, the hands high behind the head;
  - the relax, with the rear foot stepping in.

  The ball launches at 38 m/s, 19 deg.
- **Frisbee.** Side-on, the throwing shoulder to the target. The disc is flat in the hand. The windup curls the arm
  across the body with the trunk turned away (74 deg). The hips, then the trunk, uncoil with a step to the target.
  The disc comes out flat at chest height (1.2 m), level (tilt 1 deg), 4 deg up at 12.5 m/s with spin. It glides (lift
  carries most of its weight while it is fast), slows and lands. The follow-through points at the target and the
  eyes follow the disc.

## Results (fresh UI-path runs, seeds 4901-4906, `out/swing/after`; `scripts/swing-metrics.ts`)

| prompt | before | after |
|---|---|---|
| swing a baseball bat | cross_chest / clap and a twist, no bat; hands 2.8-4.1 m/s; sequence in order 1/6; chest 43-157 deg | a bat, the second hand on the handle (median 0.2-0.4 cm, 97-99% within 2 cm); the sweet spot 29.5-30.6 m/s peak, 25.0-25.6 at contact; the bat -5 to -6 deg at contact, 20-27 cm height spread over +-30 ms; pelvis -> chest -> hands 6/6 (112-117 / 139-145 / 149-157 ms); chest 142-143 deg, pelvis 92; rear heel 38 deg, turn 72 deg; the hands 13 cm over and 27 cm past the front shoulder at the finish |
| hit a home run | the same, plus raise_overhead; no bat, no ball | as the bat (30.3-30.7 / 24.2-25.1 m/s, 6/6 in order), the pitch hit at the sweet spot, leaving at 44 m/s, 29 deg |
| play tennis | a crouch, reach / twist; no racket; chest 45-67 deg; 1/6 fails Tier-1 | a racket, forehand + backhand with a ball each; the second hand on the throat / grip (median 0-0.1 cm, 95% within 2 cm); racket head 17.9 m/s peak, 11.5-13.2 at contact; sequence in order 4/6 (2 peak before the window); chest 124 deg; back heel 28 deg, turn 35 |
| hit a tennis serve | raise_overhead picks; the hand ends on the same side 5/6 | the toss, trophy, racket drop, contact above the head (racket straight up), pronation, follow-through across the body 6/6 (-42 cm, 12-13 cm across); racket head 30.6-31.2 m/s peak, 13.4-16.6 at contact; the ball tossed and served |
| swing a golf club | lean / reach, then cross_chest; no club; hands 1.4-3.2 m/s | a club, both hands (median 0.1-0.2 cm, 91-98% within 2 cm); club head 28.5-29.0 m/s peak, 22.1-24.2 at impact; pelvis -> chest -> hands 6/6 (169-175 / 263-270 / 393-405 ms); shoulders 177-178 deg, hips 86; rear heel 62 deg, turn 43; hands 11 cm over the lead shoulder at the finish; the ball launched |
| throw a frisbee | the overhand throw: released at 1.6 m going down 33-36 deg, no disc | a disc, the backhand: released at 1.2 m, tilt 1 deg, launch 4 deg up, 12.5 m/s, gliding with spin; pelvis -> chest -> hand 6/6; chest 130-131 deg; the arm across the body at the finish 6/6 |

36/36 pass every Tier-1 hard check after (35/36 before). No smoothness, sliding, grounding or balance offenders in
the 36 after-runs.

Read by eye (front and side sheets, `out/swing/sheets`): each reads as the stroke. The bat: a stance, a load with the
stride, a level sweep, the bat wrapped over the shoulder. Tennis: ready, the takeback, a low-to-high forehand, the
recovery, a two-handed backhand finishing over the shoulder. The serve: the toss, the trophy, the hit high above.
Golf: address, the top, the finish with the hands high. Frisbee: the curl across the body, the flat release, the arm
pointing at the target.

## Tests and tools

- `tests/humanoid/swing.test.ts`: the words and look-alikes, the run, and per stroke (from the router's seed-4901
  picks):
  - the bat in both hands, its speed, a level contact, the sequence, the pivot, the finish;
  - the home run's ball;
  - the tennis strokes and their balls, the serve's contact height and follow-through;
  - the disc's release;
  - golf;
  - Tier-1.

  They fail with `HUMANOID_SWING=0`.
- `scripts/swing-metrics.ts <runs...> [--recompile <dir>] [--json]`: the grip, the head's speed, the level, the
  kinematic sequence, the rotation, the rear foot's pivot, the finish, the disc's release, Tier-1. It works on clips
  without a swing record (the before runs) too.
- `SWING_DEBUG=1` logs each solved key: the grip's miss, the axis's angle off, the second hand's reach.

## Rough edges

- The racket and club heads peak after contact, not at it (tennis 11.5-13.2 of 17.9 m/s, the serve 13-17 of 31, golf
  22-24 of 29). The arm's keys at contact still slow the sweep through it. A forehand's real head speed is 25-30 m/s,
  a serve's 35-45, a 7-iron's ~35.
- The bat's sweet spot is at 25 m/s at contact (amateur 27-31, MLB 31-36).
- The tennis ready position holds the racket head low (forward and down), not up at chest height.
- The golf top has the club near vertical rather than parallel to the ground behind the head.
- The second hand comes off the club / bat by up to ~2 cm through the finish (the p90). The one-handed backhand's
  free hand comes back to the throat at ~5.5 m/s (one smoothness note).
- The tennis rally's hand-speed peak falls before the stroke's window in 2 of 6 (the drop), so the metric shows the
  sequence out of order there.
- Only the backhand frisbee throw is staged (no forehand flick). Sword and axe swings are not staged.
