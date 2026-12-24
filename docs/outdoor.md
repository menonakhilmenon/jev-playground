# An umbrella in the rain, a kite, a snowman, texting while walking (outdoor.ts)

`src/humanoid/outdoor.ts` stages these prompts for the whole clip:

- Umbrella: "open an umbrella in the rain", "walk with an umbrella", "hold an umbrella", "put up your umbrella",
  "open a parasol". Streaks of rain are drawn only when the words have rain in them (rain, drizzle, pouring, storm,
  showers, downpour, wet).
- Kite: "fly a kite", "fly a kite in the park", "flying a kite on the beach", "launch a kite", "kite flying".
  "Go fly a kite" is staged too: it's an idiom, but nobody types it into a motion box to mean "go away".
- Snowman: "build a snowman", "make a snowman", "building a snowman in the yard", "roll a snowman" (a build, make,
  roll, sculpt, create or stack verb within three words of snowman / snowwoman / snow person).
- Texting while walking: "text while walking", "walk while texting", "texting and walking down the street", "walk and
  look at your phone". This is handlook.ts's texting / phone words with a walk word (`textWalkOf`). "With one hand"
  puts the phone in one hand.

These are left alone: umbrella insurance / policies / terms / companies, "under the umbrella of", cocktail, beach,
patio and market umbrellas (planted, not held), the Umbrella Academy, Rihanna's song; kite surfing, kiteboarding,
kite skiing and kite buggies (decided: a board sport, not a hand-held line), "high as a kite", kiting a cheque, red
and black kites (the bird), "fly a plane"; a snowman emoji / costume / pose / plush / song, "Frosty the Snowman"
(unless it's being built), the abominable snowman. Anything that also sits, runs, jogs, jumps, dances, rides, drives
or sings goes to the router.

**Texting.** "Text a friend", "text your mom", "look at your phone" and the other standing phone prompts stay on
handlook.ts's standing texting, unchanged. A walk to or away from the phone, a call ("phone a friend"), a
walkie-talkie, walking the dog, and running, jogging, dancing, sitting, riding or driving while texting are not a
texting walk.

Off switches: `HUMANOID_UMBRELLA=0`, `HUMANOID_KITE=0`, `HUMANOID_SNOWMAN=0`, `HUMANOID_TEXTWALK=0`. With all four set,
every clip recompiles byte-identical to HEAD (the before-runs and the structural regression set,
`out/critic/eval/runs.json`).

## Why it broke (audit 1225, batch 1; UI-path runs seeds 8201-8206, `out/outdoor/before`)

No module knew these words, so the router stitched poses together, and none of them drew a prop.

- **Umbrella.** `look_up` + `lean_back`, then both arms `raise_overhead`, for 3.6-5.4 s. There was no umbrella, no
  opening, no walk (0.1-0.2 m) and no rain.
- **Kite.** It looked up and reached forward with one arm overhead (the wrists at 1.4-2.0 m) for 4.6-6.1 s. There was
  no kite, no line, no tug and no step back.
- **Snowman.** A forward lean with the arms out at the waist (the hips never lower than 0.74 m) for 7.9-11.4 s.
  Nothing was rolled, stacked or built. `foot_sliding` failed on 3 of 6 runs and `feet_grounded` on 1.
- **Texting while walking.** The "while" gives the decision a timeline, so the clip went down the timeline path: a
  slump and a step-forward beat, 2.1-2.8 m in 5.2-6.4 s. There was no phone, no tapping, and the arms were at the
  sides. `foot_sliding` failed on 3 of 6 runs and `balance` on 2.

## How it's built

outdoor.ts rides on handtool.ts's run, as stroll.ts and walkstyle.ts do. `handToolRunOf` asks `outdoorOf` last in its
spec chain, and `handToolRoutine` hands an outdoor kind to `outdoorRoutine`. The body is solved per frame on door.ts's
standing body model (`solveDoorFrame`: the feet, the pelvis, the lean / roll / twist, the head's look). The hands use
table.ts's solve (`HandLine` hold / move, `byPalm`, `byDir`, `bestGrip`) in the root's frame. The walks use stroll.ts's
`StrollPath` (a straight, then an arc), a signed `Progress` (the distance along it every 10 ms; a negative walk steps
backward) and the stroll step planner. Each foot lands where the pelvis will be half a step later. `clip.handtool`
marks the window as moving support (`dyn` when there are steps), as with the other stagings.

**Timelines.** compile.ts checks `outdoorTakesTimeline` before handing a decision with a timeline to
`compileTimelineDetailed`. If the run is an outdoor kind, the staging takes the clip.

**Props.** The prop is a held record of kind `stroll` (`clip.held[i].stroll`, the same plumbing as stroll.ts). Its
path rows are `[t, np points (world), scalars...]`, plus spots. props.ts sends the outdoor kinds to outdoorprops.ts
(`outdoorObject` / `outdoorPose`). stage.ts's framing widens and raises the frame for the open canopy and the kite.

- **Umbrella (13.0-13.3 s clip).** It starts closed, held low at the side with the tip forward and up. It comes up in
  front, tilted 32 deg. The free hand closes on the shaft under the runner and pushes it up (0.24 -> 0.56 m), the ribs
  and stretchers swing out, and the canopy pops open at the latch. The holding fist goes overhead (1.24 m), with the
  shaft 8-9 deg off vertical, and the canopy clears the head by 7.6 cm. There is a glance up (46-48 deg) at the canopy
  and the rain. It walks 4.0-4.4 m at about 1 m/s with the free arm swinging, and glances up a second time
  mid-walk. Then it brings the umbrella down in front, pulls the runner down to close it, and gives it two shakes.
  Rain: 260 streaks, none under the open canopy. Row: [grip, top] + [open, runner, rain].
- **Kite (12.9-13.0 s clip).** The kite flies on a sphere about a fixed anchor: a 2.9 m line, 57-61 deg up, wandering
  7 deg. A sag is drawn on the line. The spool hand is at the chest (1.28 m), and the other hand pinches the line
  22 cm up it. Two tugs (a 13 cm pull down and back, eased over 520 ms) make the kite climb 2 deg each. Three
  backward steps (0.26 m each, 0.79 m in all) keep the line taut, then two more tugs, then a let-out with the spool
  turning. The face stays on the kite the whole time (1.8 deg median error). Row: [reel centre, reel axle, pinch,
  kite] + [sway, spin].
- **Snowman (13.2-14.0 s clip).** A snow field. It bends down with both palms on a small ball (r 0.16 m) and walks it
  forward 1.1-1.2 m at 0.58 m/s, rolling it. The ball rolls without slipping, and its radius grows with the distance
  rolled (r² = r0² + 0.052 s, to 0.29 m). The palms stay 1.2 cm off its surface, and the trunk is 70-88 deg forward with
  the hips at 0.54 m. It turns to a drift on its right and squats (lifting from the knees, the hips down 0.4 m) to take
  the middle ball (r 0.19) in both hands. It lifts it close to the body and sets it on the base. Then it turns to a mound
  on its left for the head (r 0.14) and stacks it. The face and buttons appear once each ball is on. Two sticks stand
  in the snow by their outer end. It takes them and pushes their inner ends into the middle's front-sides. With the left
  hand it takes the carrot from the mound and pushes it into the head (12 cm long). Then it steps back 0.42 m, puts its
  hands on its hips and looks. Row: [base, base axle, middle, head, stick L in / out, stick R in / out, carrot thick
  / tip] + [radii, spin].
- **Texting while walking (9.9-10.4 s clip).** The phone is at the chest (1.1 m, 0.3 m ahead, tilted 52 deg to the eyes)
  in both hands, or one hand with "one hand". The head is bowed (63 deg). The thumbs tap every 290-350 ms, alternating,
  with a small wrist nod, and stop for three glances up at the path. It walks 5.6-6.2 m at 0.9-0.98 m/s along a straight
  and a 14-22 deg arc, then stands 1.5 s. The phone has a lit screen with message bubbles, a keyboard and tap dots.
  Row: [phone centre, up, normal] + [tapL, tapR, who].

## Measured

`scripts/outdoor-metrics.ts <run.json>... [--recompile <outDir>] [--prompt p]` prints, per kind:

- umbrella: open, tilt, fist height, canopy clearance, glance up, rain;
- kite: kite height, line height at the hand, look error, step back, tugs;
- snowman: rolled, radius, palm gap, lowest hips, stacked, sticks in, carrot in;
- textwalk: speed, phone height, palm-phone distance, head bow, taps;

and the judge's failures. `tests/humanoid/outdoor.test.ts` covers the words, the look-alikes, the standing texting
path, the switches and one clip per kind.

## Rough edges

- The middle and head balls are picked from a drift / mound beside the base, not rolled themselves (the clip would
  run past 15 s).
- The snowman clip is the longest of the four (13.2-14.0 s with the lead-in), close to the 15 s timing limit.
- The kite has no wind on the walker (no sway in the line arm beyond the tugs), and the kite's line passes through
  nothing (there's no tree, and no ground anchor shown).
- Rain is streaks only: no splashes, no puddles and no wet look.
