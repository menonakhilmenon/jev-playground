# Fishing and archery (fishbow.ts)

`src/humanoid/fishbow.ts` stages these prompts for the whole clip:

- Fishing: "fish with a rod", "go fishing", "cast a fishing line", "reel in a fish" (and "catch a fish", "fly fishing",
  "fishing rod / pole / line").
- Archery: "shoot a bow and arrow", "shoot an arrow", "draw a bow" (and "draw a recurve bow", "shoot a longbow",
  "aim a bow at the target", "nock an arrow", "archery").

"with your left hand" / "left-handed" mirrors it (the rod hand, the draw hand). These are left alone: "fishing for
compliments", "fish out of water", "fish something out", "fishy", fish food / tanks, "bow to the audience", "take a bow",
"bow your head", "bow tie", a violin / cello bow, "Cupid" (and the cupid shuffle), "arrow keys", "straight as an arrow",
"draw a picture". Prompts that sit, run, jump, dance, swim, ski, surf or ride a boat / horse go to the router.

Off switches: `HUMANOID_FISH=0`, `HUMANOID_ARCHERY=0`. With both set, the 12 before-runs (`out/fisharch/before`) and
150 swing / throw / board / handtool / chores runs recompile byte-identical to HEAD (6249174). The structural regression
set (`out/critic/eval/runs.json`) is byte-identical with them on.

## Why it broke (UI-path runs seeds 5701-5706, `out/fisharch/before`)

- **Fishing: random arm poses.** The router picked `cross_chest`, `point_forward` or `reach_forward` with a lean. It
  held nothing: no rod, no line, no reel. Nothing went back over the shoulder and no hand circled. The "cast" was an arm
  pointing at the horizon (the forearm stops at 7.6-8.3 o'clock). The free hand was 33-58 cm from where a rod's butt
  would be.
- **Archery: the right idea, not the shot.** The bow arm went out with `point_forward`, and the other hand went to the
  chest (`cross_chest`) or behind (`reach_back`). There was no bow and no string. The hand never came to the face (58-76
  cm from the chin), and the draw elbow was 87-129 deg off the arrow line. Nothing was released, and the body faced the
  target square on.
- No module held a two-handed implement where the second hand works on the first hand's prop: a crank on the rod's
  reel, a string on the bow.

## What it does

The body is solved per frame on door.ts's standing model (`solveDoorFrame`), as in handtool.ts / chores.ts. The hands
use table.ts's grip solve (`solveGoal`, `bestGrip`, `HandLine` holds and moves), and the props are rigid in the hand
(handtool.ts `handAxesFor`). The second hand's target is a point of the first hand's prop *as solved on that frame*:
the butt / the crank knob of the rod, the string's nock of the bow. Arm goals are solved in the root-local frame. An
arm whose solution flips between two frames away from the fast windows (the elbow jumps round while the hand barely
moves, the shoulder near its gimbal) is eased across the flip after the solve, with a few frames slerped.

compile.ts `fishBowSegment` pushes 'real' keys for all joints and adds:

- `clip.held`: the `rod` (kind `fishbow`, `fb: { line, load, crank, fish }`), or the `bow` (`fb: { draw, hand }`), the
  `quiver` (`fb: { picks }`) and one `arrow` per shot (`fb: { pick, out, nock, rel, path, bow }`).
- `clip.seats`: a `pond` in front of the angler, or an `archery_target` 12 m off the bow-hand side. Neither is sittable.
- `clip.fishbow`: `{ kind, side, t0, t1, air, dyn, fast, cast?, arrows? }`.

It sits in compile.ts's precedence right after the hop staging. Self-correct keeps every part (`selfcorrect.ts
fishBowPart`).

### Fishing

- A spinning rod (props.ts `ROD_HAND`). The rod hand holds the cork above the reel foot, and the rod leaves the fist
  upward, 35 deg off the fingers. The reel hangs under the rod with its crank on the free-hand side. The blank bends
  toward the line by `load`, and the line sags from the tip to the bobber.
- Waiting pose: the rod at ~10 o'clock out over the water, the free hand on the butt.
- The cast: the free hand lets go for the strokes (a one-handed overhead cast). The rod comes back to 1 o'clock with the
  hand by the ear, pauses 90 ms, then a sharp 260 ms forward stroke stops at 10 o'clock. The line is let go at ~11
  o'clock, and the bobber flies a ballistic arc to land 12-15 m out.
- After the cast: the free hand goes to the crank and closes the bail with one turn. The rod dips back to the waiting
  angle with small twitches, and the angler waits 1.7-2.2 s.
- The bite: two nibbles (the bobber and the tip dip), then the take. A sharp 220 ms lift sets the hook, the trunk going
  back.
- The fight: three pumps. The rod goes down while the crank turns fast and up while it turns slowly, and the fish comes
  in on the line. It is lifted out and hangs under the tip.
- Camera: stage.ts frames fishing clips 2.4 m high, so most of the rod shows. The tip still leaves the frame.

### Archery

- A recurve bow in the bow hand (props.ts `BOW_HAND`): the pivot in the fist, the riser upright, and the limbs bending
  with the draw. Inside each draw window the string runs from the tips to the draw hand's hook, and it vibrates after
  the release. Arrows come out of a hip quiver on the draw side.
- Stance: a step out with the bow-side foot, side-on to the target. The head turns to the target.
- Per arrow:
  1. Take an arrow from the quiver, lift it out, nock it on the string.
  2. Raise the bow with a pre-draw (the string hand 70% of the way to the anchor: at brace the string is out of the
     full arm's reach on the aim line).
  3. Draw to the anchor under the chin on the draw side. The draw elbow is held up and in line by a swivel search
     (props.ts `chinOf`).
  4. Aim and hold for 1.0-1.8 s.
  5. Release: the hand springs 15 cm back past the ear in 90 ms. The arrow flies at 55 m/s under gravity into the
     target. The bow arm drops 5 cm and the bow tips forward. The draw hand swings down and forward toward the quiver.
- 3 or 2 arrows by seed. With 2, the bow is lowered at the end.

### Judge

`pond` and `archery_target` are not sittable (checks.ts `NOT_SITTABLE`). No speed allowance was needed. The rod
hand's wrist peaks at 1.75 m/s on the forward stroke and 2.25 m/s on the hook set. The draw hand's wrist peaks at
2.7-2.9 m/s on a release (~15 cm back in 90 ms). Once the arm-flip easing is in, all of these pass the default
5 m/s / 150 m/s^2 / 1080 deg/s limits. `clip.fishbow fast` (the
forward stroke, the hook set, each release from 35 ms before to 220 ms after the loose) is recorded and kept out of
that easing, so a release is never smoothed away.

## Metrics (`scripts/fishbow-metrics.ts`)

`npx tsx scripts/fishbow-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]`. The before runs hold
nothing, so the same prop points (where the rod / bow would be in that hand) read as pose proxies.

| UI-path runs, seeds 5701-5706     | before          | after       |
|-----------------------------------|-----------------|-------------|
| fishing: duration (s)             | 6.6-9.0         | 14.0-14.3   |
| free hand to the butt / crank knob (cm, median; p90) | 33-58; 47-123 | 0.1; 0.2 |
| rod at the back stop (clock)      | (no cast)       | 1           |
| rod at the forward stop (clock)   | 7.6-8.3 (a point) | 9.9       |
| lure flight (m)                   | -               | 13.2-14.2   |
| crank circles                     | 0-0.1           | 4.4-5.4     |
| archery: duration (s)             | 4.9-7.9         | 11.8-14.2   |
| draw length (cm, AMO)             | 66-99 (wrists apart) | 70.4   |
| hook to the chin anchor (cm)      | 58-76           | 0.1         |
| draw forearm to the arrow line (deg) | 87-129       | 29          |
| draw elbow above the hook (cm)    | 7-35            | 12.7        |
| arrows released / in the target   | 0 / 0           | 2-3 / 2-3   |
| hard checks / smoothness          | pass / pass     | pass / pass |

## Rough edges

- Every seed draws the same geometry (only the timings, the arrow count and the lure's distance vary), so the archery
  numbers are identical across seeds.
- The rod's tip leaves the frame in the sheets. The line's flight is drawn but small at that distance.
- The pre-draw raise is a compromise. A real archer often raises the bow with the string hand already hooked at brace,
  but the arm can't reach the string there on the aim line.
- The quiver is at the side-front of the hip, not on the back.
- Fish and arrows are props only: the fish doesn't fight, and arrows stay in the target until the end of the clip.

Sheets: `out/fisharch/sheets` (`fish_before.png` / `fish_after.png`, `fish_after_cast.png` for the cast window
1.5-4.1 s, `bow_before.png` / `bow_after.png`, `bow_*_closeup.png` for the anchor).
