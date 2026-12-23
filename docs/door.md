# Door interactions (door.ts)

"open a door and walk through" / "open the door", "push open a door", "pull a door open", "knock on a door" (then it
is opened), "close the door behind you" and "lock / unlock the door with a key" are staged by `src/humanoid/door.ts`
for the whole clip, with a door drawn in front of the character and its leaf turning on its hinges.
`HUMANOID_DOOR=0` gives the old behaviour: with it set, the 42 before-runs recompile byte-identical to HEAD. No mocap
is used. The poses are solved from geometry, and the timings are those of ordinary door use.

## Why it broke (UI-path runs seeds 5001-5006, `out/door/before`)

The library has no door, so the router picked the nearest arm poses:

- "open a door and walk through": look_right, then reach_forward with a trunk twist, then a march / step_forward. There
  was no door and no handle, and the hand never closed on anything. Measured against a closed door where one would be,
  3 of the 6 runs walked 2.0-2.7 m straight through it (10-14 cm deep), and the other 3 did not travel at all.
- "open the door", "push open a door": a reach that was held. No travel.
- "pull a door open": reach_forward, then cross_chest.
- "knock on a door": a held reach at chest height. No raps (0 strokes counted on all 6).
- "close the door behind you", "lock the door with a key": reach / point picks, with no door and no key.

## What it does

### Words (`doorOf`, on the prompt)

- Staged: a door verb on a door: open / push open / pull open / walk / step through the door(way), knock / rap / bang on
  the door, lock / unlock the door, "with a key".
- "push" / "pull" in the prompt picks the swing. Otherwise the script's words pick it, and failing that the seed.
- "knob" / "lever" / "handle" picks the handle. Otherwise the seed picks it.
- "left hand" mirrors everything.
- "knock three times" sets the number of raps.
- "close it behind you" closes a push door after walking through.
- "hold the door for", "peek", "answer the door": the hand stays on the handle and there is no walk-through.
- Left alone:
  - figurative and other doors: "door dash", "open the door to new ideas", "next door", "door to door", "behind closed
    doors", "rush out the door" (no door verb), "open a window", car / fridge / oven / cupboard / garage / sliding doors;
  - "kick the door down", "knock on wood";
  - carrying ("carry a box and open the door": carry.ts keeps the free hand);
  - a bare push or pull ("push a heavy door", "pull the door"): effort.ts's hard push / pull;
  - "close the door" on its own (the door would have to start open).

### Run and pipeline

- **Run.** Every beat of the clip, played raw in a real window (joints 'all').
- **Compile.** compile.ts `doorSegment` pushes the keys and adds the door as a seat prop: `{kind: 'door', door: {hinge,
  handle, path: [tMs, leaf turn deg][], press: [tMs, deg][]}}`. A lock also adds the key to `clip.held`. It records
  `clip.door` `{kind, side, swing, handle, t0, t1, air, dyn, door: {x, z, yaw, hinge, sigma}, events, grips}`.
- **Precedence.** After the robot / swim / hop / swing runs, before the ball run. It excludes every later staging,
  the dance and the throw ball.
- **Self-correct** keeps every part (`doorPart`).
- **Judge** (checks.ts `hopAt`). The run's window is a moving support, like the ball / greet / swing runs: the steps up
  to the door, back out of a pulled leaf's sweep, through the doorway, and the turn to close it. No limit is loosened.

### The door (props.ts `doorObject`, `doorPose`, `DOOR_PROPS`)

- The opening is 0.9 m wide, in a wall plane 1.36 m ahead of the start.
- Two jambs and a head, with a 0.3 m stub of wall each side. The wall and trim are a see-through cutaway (opacity
  0.3-0.45), so the front cameras see the body behind them.
- The leaf is 0.86 x 2.03 x 0.04 m: a wooden frame round two glass panes, with three hinges.
- A lever (1.0 m high) or a knob (0.96 m) sits 6.5 cm in from the latch edge on both faces, with a key cylinder under it
  at 0.91 m.
- The hinges are on the far side from the opening hand (a right hand: the handle on the right).
- The leaf turns about the hinge (`leafYaw` = sigma x the opening): away from the start for a push, toward it for a pull.
- `doorPose` turns the leaf and presses the levers / turns the knobs from the clip's paths every frame. Those paths are
  the same tracks the hand is solved on, sampled at the key times.

### The body

The body is solved per frame (30 fps) on the fall pass's body model:

- `fall.solveBody` with a heading, so the body can turn;
- the feet planted or stepping (a toe-off, the swing's arc, a heel strike; a short pivot barely lifts);
- the pelvis following the stance's centre, swaying over the stance foot and dipping a little in the walk;
- a trunk lean / twist;
- the palm solved onto its goal in the body's heading frame (ball.ts `solveHand`, now exported);
- the head aimed at the handle / the knock spot / the keyhole / ahead (handlook `aimHead`).

The free arm swings with the walk. Off the door, an arm never passes through the trunk (throw.ts `clearArmsOfTorso`).

- **Approach.** Three steps to a stance 0.42 m from the wall, 13 cm toward the handle's side, with the eyes on the handle.
- **Grip.** The hand closes on the handle:
  - a lever: the palm on top of the bar, the fingers over it toward the leaf, the bar pressed 30° down;
  - a knob: the palm over its top half turned in, then turned 50° (a supination).
  From then on the hand is solved onto the handle every frame while the leaf turns.
- **Push.** A slow unlatch (3°), then the leaf pushed to ~42° with the body stepping into the doorway behind the hand.
  The hand lets go and the leaf coasts to ~85°. Three steps take the body through on the latch side, clear of the leaf
  and the jambs.
- **Pull.** The weight back, and two steps back and out to the latch side, turning 40-45° toward the leaf, which keeps
  the body outside its sweep. The leaf is pulled to ~45°, then let go:
  - the hand comes straight back toward the chest, out from round the latch edge;
  - the leaf swings on to ~80°;
  - once it is past ~72°, a turn back and four steps through.
- **Close behind** (a push door):
  - through the doorway, a two-step turn of ~118° toward the hinges, and the hand on the inside lever / knob;
  - the leaf swung shut with the body turning to ~162° and stepping in after it (outside its sweep);
  - let go at ~34°, the leaf latches (`events.latch`).
- **Knock.** The fist comes up at 1.50-1.56 m on the latch stile:
  - 2-4 raps at ~4.2-4.9 Hz (by seed, or the named count): in fast to the leaf, out slower, with the wrist cocking back
    between raps;
  - a pause of 0.7-1.0 s, with the head tilted and the trunk leaning in (listening);
  - on 40% of the seeds, a second knock of two raps;
  - then the grip and the opening.
- **Lock / unlock.** The key is carried in the hand, its bow pinched between the thumb and the index finger (props.ts
  `KEY_HAND`). It goes into the cylinder (2.6 cm in), makes a quarter turn and turns back, and comes out.
  - A lock then tries the handle: the lever goes down and the door rattles (0.6-0.7°) but stays shut.
  - An unlock turns the key the other way, then opens the door and walks through.

## Metrics (`scripts/door-metrics.ts`)

| | before (seeds 5001-5006) | after (fresh UI runs, same seeds) |
|---|---|---|
| door drawn | 0/42 | 42/42 |
| hand on the handle (median / p90) | – | 0-0.1 / 0.1-1.4 cm, 96-100% within 3 cm |
| leaf opening | – | push 85°, pull 80°, closed again after "close behind" 6/6, lock ≤1° |
| body into the leaf / jambs | walk-through runs 10-14 cm (a virtual closed door) | ≤1.7 cm (push), ≤0.8 cm (pull), 0% of frames over 2 cm |
| travel through the doorway | 3/6 "walk through" runs, through a closed door | 36/36 open / knock / close runs 2.1-2.2 m, past the wall |
| knock raps | 0 | 2-6 (2-4 raps plus an optional second knock of 2) |
| Tier-1 | 42/42 pass | 42/42 pass |

Sheets: `out/door/sheets/*_{before,after}.png` (front34, side, top). There is also a knock close-up.

## Rough edges

- "open the door" is pulled on all 6 seeds (the script's words said "pulls").
- The choreography is the same across seeds apart from push / pull, lever / knob, and the knock's count and height.
- The front34 camera sees the start of the clip through the door: the lock rail hides the hand at handle height. The
  side and top views show it.
- "close behind" after a pull door is not staged as a close: the pull door opens and is walked through.
- Plain "close the door" (an already open door) is not staged.
