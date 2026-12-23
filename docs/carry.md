# Carrying a load (carry.ts)

A prompt that carries something heavy is staged as a carry (`src/humanoid/carry.ts`): "carry a heavy suitcase",
"carry a bucket of water", "carry a heavy box across the room", "pick up a box and carry it", "carry groceries in both
hands", "lug a sack over your shoulder", "lift a heavy box". The carry needs a carry verb (carry / lug / haul / tote /
heft / hoist / sling / lift / holding) and a load word. `HUMANOID_CARRY=0` gives the old behaviour.

## Why it broke (audit 2026-12-23, seeds 3101-3106, `out/carry/before`)

- The pose library has no loaded-arm pose. The router picked `reach_forward` (arm held straight out), `arm_out_side`
  (groceries s3102 walked in a T-pose), `cross_chest` or `swing_forward`. For the trunk it picked `slump`,
  `lean_forward` or `side_bend`. Nothing hung from the hand, and the trunk leaned forward rather than away from the load.
- The walk was the empty-handed gait. The rest arms swung through 25-55 deg, the steps were plain walk steps and
  there was no pelvic drop.
- The suitcase pick-up was a two-hand box reach (floorreach.ts) or a plain crouch. "bucket" and "suitcase handle" were
  not floor-reach words.
- The idle sway and the lively relax / follow-through still moved a loaded arm.
- Script slips: "carries it across the room in four heavy steps" landed on a `stay` beat with the steps on "sets the
  box down" (no walk, the box slid 40 cm). "three heavy steps" made the walk a stomping walk with bent elbows. A
  script `returnToRest` on the last beat dropped a shouldered sack back to the chest.

## What it does

- **Beats** (`carryBeatsOf`). The pick-up is the first stay beat that bends, squats or grasps, or a lifting beat
  from a crouch or lean pick. Each later beat holds the load until a put-down beat ("sets it down", "lowers it to
  the floor"), where the prop is left. With no pick-up beat the load is held from beat 0.
- **Kind** comes from the load word:
  - side, one hand: suitcase, bucket, bag
  - both, a bag in each hand: groceries, bags, "both hands"
  - front: box, crate, basket
  - shoulder: sack, "over the shoulder"

  The loaded side comes from the prompt or the beat words ("onto the left shoulder"), otherwise from the hand.
- **Roots follow the words** (`carryRootDecision`). A held beat whose words carry it forward / across / N steps
  walks (`step_forward`, steps from the words, default 4). A put-down on a step root stays.
- **Pick-up** (floorreach.ts). Side / both loads use a `handle` floor target beside the foot. The beat squats to the
  handle and rises holding the load (the rise ends on the carry hold pose).
- **Hold pose** (`carryHoldPose`):
  - side: the loaded arm hangs plumb, solved analytically so it hangs straight whatever the trunk does. The hand
    is at hip level, 5-7 cm off the thigh (bucket 9-10). The trunk leans away by 9 deg x weight. The free arm lifts
    out ~15-20 deg.
  - both: each arm hangs ~10 cm out.
  - front: the palms are at the box sides at waist-to-chest height, the elbows bent and by the ribs, the trunk
    back ~6 deg.
  - shoulder: the hand is up at the shoulder, with a slight forward and side lean.
- **Loaded gait** (`carryGait`):
  - slower and shorter steps: step time x1.12-1.25, stride x0.78-0.86
  - more sway and pelvic roll
  - no swing on a loaded arm; the free arm swings at half amplitude
- **Layers.** The idle sway and the lively arm relax / follow-through are gated off on loaded arms
  (`loaded` windows). The lively stance is held off from the clip start when the carry begins on beat 0. A held
  beat keeps the load through a script `returnToRest`. A loaded walk is never a stomping walk.
- **Prop.** `clip.held` (object, kind, side, t0..t1) is drawn by `props.ts heldLayer` on the render page and in the
  dashboard viewport:
  - suitcase with handle
  - bucket with water and a bail
  - shopping bags
  - taped box between the palms
  - sack over the shoulder

  The prop sits where it is picked up before the grasp and stays where it is set down after the release.

## Measured (`scripts/carry-metrics.ts`, medians of 6 seeds)

Before = `out/carry/before`. After = fresh UI runs on the final engine (`out/carry/fresh`, bucket `out/carry/fresh2`).

| prompt | hand cm (before → after) | loaded-arm swing deg | lateral / back lean deg | free-arm abd deg | step cm / cadence | held | foot slide cm |
|---|---|---|---|---|---|---|---|
| heavy suitcase | 112 → 89 | 35 → 7 | -0.9 / 9.0 → 6.4 / 2.2 | 38 → 21 | 38.8/73.5 → 28.8/68 | 0.20 → 1.00 | 5.8 → 2.4 |
| bucket of water | 105 → 90 | 11 → 7 | -0.5 / 2.0 → 6.0 / 2.1 | 11 → 20 | 38.8/73.5 → 28.8/68 | 0.26 → 1.00 | 5.1 → 2.4 |
| heavy box across the room | 107 → 113 | 9 → 6 | back +18 → -5.1 | – | 38.8/74 → 27.9/69 | 0.57 → 1.00 | 8.3 → 2.5 |
| pick up a box and carry it | 99 → 113 | 15 → 6.5 | back +17 → -4.2 | – | 38.8/73.5 → 29.3/70 | 0.36 → 1.00 | 2.9 → 2.4 |
| groceries in both hands | 107 → 87 | 31 → 6 | 1.2 / 3.1 → 0.9 / 2.6 | – | 38.8/73.5 → 28.9/68 | 0.22 → 1.00 | 2.9 → 2.4 |
| sack over the shoulder | hand 28 cm below → 2 cm above the shoulder | – | 15 → 3 lateral | 2 → 16 | (no walk in any script) | 0.00 → 0.77 | 7.5 → 1.1 |

Plain walk for reference: slow 38.8 cm / 73.5 per min, normal 53 / 100, rest-arm swing 25-52 deg. In the sack
row, "held" counts from the start of the heave, so the rise lowers it.

## By eye (front and side sheets, 6 seeds each)

| prompt | before | after |
|---|---|---|
| heavy suitcase | fine 0, off 6 (arms swing or reach out, no lean) | fine 6 |
| bucket of water | fine 0, off 6 | fine 6 |
| heavy box across the room | fine 0, off 6 (no box arms, slumped forward) | fine 6 (2 also set it down) |
| pick up a box and carry it | fine 0, off 6 | fine 6 |
| groceries in both hands | fine 0, off 5, broken 1 (T-pose walk) | fine 6 |
| sack over the shoulder | fine 0, off 5, broken 1 (arms overhead) | fine 6 (no script walks) |

## Elsewhere

- 1500 saved UI runs compiled with carry on vs off: 6 changed. Three are "carry a heavy suitcase". The other three
  are "lift a heavy box", which now squats, grasps and rises holding the box at the chest.
- The structural regression set is byte-identical to HEAD, and the scorecard realism is unchanged at 0.541.
- Tests are in `tests/humanoid/carry.test.ts`.
