# Household chores (chores.ts)

`src/humanoid/chores.ts` stages these prompts for the whole clip:

- Dishes: "wash the dishes", "do the dishes", "scrub the plates", "do the washing-up".
- Ironing: "iron a shirt", "iron the clothes", "do the ironing", "press a shirt".
- Folding: "fold laundry", "fold the towels", "fold the clothes", and "do the laundry" (staged as folding).
- Watering: "water the plants", "water the flowers", "use a watering can".

Left-handed variants ("with your left hand", "left-handed") are mirrored. Prompts that name a machine ("load the
washing machine", "run the dishwasher"), a move (walk / run / jump / dance) or a seat are left to the router. So are
the look-alikes: "air your dirty laundry", "a laundry list", "iron out the details", "iron man", "pump iron", "fold
under pressure", "water the horses", "dish out" and "wash your hands" (groom.ts).

The props are in props.ts. The furniture is `CHORE_PROPS`, drawn by `seatObject` → `choreSeatObject`:

- A sink counter with a basin of water, a tap (its stream runs in the rinse windows), a stack of dirty plates and a
  drying rack. The plates leave the stack and appear in the rack as they are washed.
- An ironing board on X legs with a striped shirt. The shirt slides along the board when the figure shifts it.
- A laundry table with a basket of clothes and a stack of folded shirts.
- Two potted plants on low stands, 0.9 m apart.

The things in the hand are `CHORE_HAND`: a plate, a sponge, an iron and a watering can. The can's stream and drops
fall to the soil while it is tipped.

The shirt being folded is a hinged cloth (`shirtObject` / `shirtPose`). It has a body, two side strips with the
sleeves, and a collar half, with pivots at the fold lines. It also has a "bunched" state for the basket and a
shake swing. The clip carries its fold state as a path (`held.cloth.path`).

`HUMANOID_CHORES=0` gives the old behaviour. With it set, the 30 before-runs (plus the 78 table / door before-runs)
recompile byte-identical to HEAD. No mocap is used. Every pose is solved per frame from geometry on door.ts's standing
body model (`solveDoorFrame`, fall.ts `solveBody`), with table.ts's hand machinery (`HandLine`, `bestGrip`, the named
grips) for the hands.

## Why it broke (audit 2026-12-23g; UI-path runs seeds 5301-5306, `out/chores/before`)

The router has no chore poses, so it picked the nearest standing ones: look_down / lean_forward with reach_forward,
cross_chest, beckon / swing_forward or a custom reach card. The figure stands bent forward with the arms held out or
pointing. There is no sink, board, table or plant, and nothing in the hands. The working hand makes no circles
(0.2-1.4 turns over the clip), no strokes along a board and no pours. Folding is two held poses. Watering is one arm
held out over nothing, and the figure never moves (0.0-0.1 m). The clips are 4.9-7.6 s long, and every run passed
Tier-1.

## What it does

### Words and run (`choreOf`, `choreRunOf`)

`choreOf` checks the prompt against the word lists above and takes the earliest hit. The run is every beat of the
clip, as for table.ts. compile.ts `choreSegment` pushes per-frame keys ('real' window, all joints). It also places
the furniture at the run's origin (`clip.seats`, with the plates / tap / shift / pots timing) and adds the held
records (`clip.held`, with the cloth path and the pour windows), plus `clip.chore`
(`{ kind, side, t0, t1, dyn, strokes, circles, plates, pours, folds, steps, shift, stacked }`). Self-correct keeps
every part (`selfcorrect.ts chorePart`). The judge treats a watering clip's steps as a stepping window (`hopAt`), and
the new furniture is not sittable (`NOT_SITTABLE`).

The upper body blends in from the clip's start pose over 450 ms. The head aims at the work throughout.

### The chores

- **Dishes:** two plates (three if the beats' budget is ≥ 9 s). For each plate, the free hand takes it off the stack
  and holds it face-up over the basin. The working hand scrubs it with the sponge in circles (1.7 Hz, ~4 cm). Then the plate is rinsed under the tap: it is tipped and turned under the stream
  while the sponge wipes it. Finally it is set upright in the rack.
- **Ironing:** the iron is flat on the shirt. It makes long back-and-forth strokes along the board (1.5 s period,
  ~20 cm), drifting across the shirt. The free hand smooths the cloth ahead of the iron. Midway the iron is lifted and
  tipped back, and the free hand pinches the shirt's edge and pulls it along the board. Then the strokes go on.
- **Folding:** the hand reaches into the basket and pulls out a bunched shirt. The hands take it by the shoulders,
  lift it and shake it out once. They lay it flat, collar toward the figure, and smooth it. Each side strip (with its
  sleeve) is lifted and folded over, one after the other. The collar half is folded over the hem. The figure pats the
  shirt, carries it with one hand onto the folded stack, and pats the stack.
- **Watering:** the can is carried by its top handle, hanging from the fist. It is raised so the rose is over the
  first pot and tipped ~45 deg for ~2 s, with a slight rocking. Then it is set upright and lowered, the figure takes
  two side steps (0.45 m each, `footSpot`) to the second pot, and pours again.

## Results (fresh UI-path runs, seeds 5301-5306, `out/chores/after`; `scripts/chores-metrics.ts`)

| prompt | before | after |
|---|---|---|
| wash the dishes | arms out, no sink / plate / sponge, 0.4-1.4 hand turns, 0 plates | 2 plates scrubbed, rinsed and racked; 7.2-7.5 sponge circles; the sponge's face on the plate (0.0 cm) |
| iron a shirt | arms out, no board / iron, 0 strokes | 10-12 strokes, 20.3-20.5 cm long; the soleplate on the cloth (0.2-0.3 cm) 76-81% of the clip; one lift-and-shift |
| fold laundry | two held poses, no cloth | 3 folds (2 sides, the half), shaken first, stacked after; the pinch 0.9 cm from the folding edge |
| do the laundry | the same | the same as fold laundry |
| water the plants | one arm out, no can / pot, 0.0-0.1 m moved | the can tipped to 43-53 deg, 4.5-5.2 s poured over 2 pots, the rose 3.8-4.0 cm from the pot's centre, 0.9 m moved |

30/30 pass every Tier-1 hard check, before and after. After clips are 10.6-13.4 s long (before: 4.9-7.6 s).

## Tests and tools

- `tests/humanoid/chores.test.ts`: the words and look-alikes, the run and self-correct parts, and one test per chore
  (from the router's seed-5301 picks). They check the scrub circles and racked plates, the stroke count, length and
  soleplate contact, the folds / shake / stack and pinch distance, the tilt, pour time and travel, and the left
  hand, plus Tier-1. They fail with `HUMANOID_CHORES=0`.
- `scripts/chores-metrics.ts <runs...> [--recompile <dir>] [--json out.json]` measures: circles of the working hand,
  hand-to-tool contact (sponge→plate, sole→cloth, pinch→folding edge, rose→pot), strokes / plates racked, stroke
  length, soleplate-on-cloth share, folds, can tilt, pour time, travel, and Tier-1.
- Sheets: `out/chores/sheets/{before,after}_<prompt>.png` (`scripts/run-sheet.ts`, seeds 5301-5303).

## Rough edges

- The clips are long (10.6-13.4 s) and their length does not follow the beats' budget, except for the third plate.
- The routines are nearly the same across seeds. Only the timing jitter and the stroke counts vary. The router's
  picks do not change the routine.
- Watering: in the first frames the can is already in the hand and tilted with the resting wrist, until the 450 ms
  blend-in lifts it. The tilt from upright reaches ~43-53 deg, below the 52 deg asked, because the wrist limits it.
  The stream is a thin translucent line, faint in sheets.
- Watering soft-fails `feet_grounded` during the side steps. The steps are short and lifted: Tier-2, not hard.
- Ironing: the iron is not unplugged or set on its heel. The shirt does not change between stroke passes beyond the
  one shift.
- Folding: the cloth is rigid panels (no drape). While it hangs from the shoulders the sleeves stay flat.
- The washing machine ("load the washing machine") is not staged and is left to the router.
