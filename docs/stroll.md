# Pushing a cart, pushing a stroller, walking a dog (stroll.ts)

`src/humanoid/stroll.ts` stages these prompts for the whole clip:

- Shopping cart: "push a shopping cart", "push a trolley", "go grocery shopping", "push a cart down the aisle",
  "wheel a shopping trolley", "shop for groceries".
- Stroller: "push a stroller", "push a pram", "push a baby stroller", "push the buggy", "walk with a stroller",
  "take the baby for a walk in the pram".
- Dog: "walk a dog on a leash", "walk the dog", "take the dog for a walk", "walking my puppy", "walk your dog in the
  park" ("a dog on a leash" only with a walk in the words).

These are left alone: "push your luck", "push the envelope", "the cart before the horse", "upset the apple cart",
golf carts, go-karts, "add to cart" and other web-shop carts, "the trolley problem", trolley buses, dune / buggy code,
"buy a stroller", "go shopping", "dog tired", "walk the walk", hot dogs, "the dog days", dog-eat-dog, downward dog,
the dog paddle, leash laws, "walk the dog" with a yo-yo, "pet the dog".

Off switches: `HUMANOID_CART=0`, `HUMANOID_STROLLER=0`, `HUMANOID_DOGWALK=0`. With all three set, every clip
recompiles byte-identical to HEAD (the 18 before-runs and the structural regression set, `out/critic/eval/runs.json`).

## Why it broke (audit 1224, batch 4; UI-path runs seeds 7401-7406, `out/push/before`)

- **Nothing to push or walk.** No module knew these words. The router stitched poses: `reach_forward` arms with a
  `lean_forward` spine and a few `step_forward` beats. No cart, stroller, dog or leash was drawn, and the hands held
  nothing (their spread wandered 32-76 cm).
- **Too short and going nowhere.** The clips ran 4.9-9.3 s and covered 0.6-2.9 m: four steps, no turn, no stop.
- **No action.** Nothing was picked off a shelf, there was no peek under a canopy, no pull on the leash, no sniff
  and no pat. The judge failed `foot_sliding` on 2 of 6 dog walks and `balance` on 1.

## How it's built

stroll.ts rides on handtool.ts's run, as prep.ts does: `handToolRunOf` asks `strollOf` when no vacuum, hammer or
prep word matches, and `handToolRoutine` hands a stroll kind to `strollRoutine`. The body is solved per frame on
door.ts's standing body model (feet, pelvis, head), with table.ts's hand solve (`HandLine`, `byPalm`, `solveGoal`)
in the root's frame, the same as handtool.ts's loop. `clip.handtool` marks the window as moving support (`dyn`), so
the judge doesn't run the balance check on it.

- **The walk.** `StrollPath` is a straight, an arc and a straight (the turn: 28-40 deg for the cart, 14-22 for the
  stroller, 18-28 for the dog; the side is random per seed). `Progress` is the distance walked along the path every
  10 ms: walks with a cosine start and stop, and stands. `walkSteps` lands each foot at the walk's distance half a step
  ahead, plus a closing step. Steps take 550-600 ms, with an 8 mm bob, a dip and a sway.
- **The prop** is a held record of kind `stroll` (`clip.held[i].stroll`). It keeps a row every 10 ms (time, point
  triples, scalars) and its scenery spots. compile.ts moves the point triples and spots into the world frame.
  props.ts draws it with `cartObject` / `strollerObject` / `dogObject` and `strollScenery`, and poses it each frame
  with `strollPose` from `strollRowAt`.
- **Cart** (`np=4`): the bar sits 0.38 m ahead of the pelvis on the path. The cart's heading is the chord from the bar
  to the front axle, so it yaws through the turn and the hands steer. Both palms are on the bar, face down, 38 cm
  apart. The trunk leans 7 deg. The cart is rigid at the hands (median 0.1 cm, max 0.4-0.8). The four casters roll
  with the travel, and the front pair swivel into the turn. After the turn the walker stops beside a shelf on the
  right (`strollScenery` 0: four levels of goods), lets go with the right hand, reaches, grasps a bottle off the
  shelf at 1.06 m, lifts it, drops it over the basket (it falls in and stays), takes the bar again and walks on.
- **Stroller** (`np=3`): a frame, a bassinet with a baby, a canopy and four wheels. It's a calmer walk at 0.98-1.05
  m/s with a 5 deg lean. At the pause the walker leans in about 30 deg, takes the canopy's visor with one hand, pulls
  the canopy back 32 deg to peek and sets it again. On the second walk the stroller meets a 3 cm kerb strip
  (`strollScenery` 1). The walker bears down on the handle and the front wheels tip about 10 cm onto it about the
  rear axle. The rear wheels follow.
- **Dog**: a quadruped (body, head, ears, collar, four legs and a tail). It trots diagonally (duty 0.55, stride 0.8
  m). The trot's phase is the dog's own travel along its heading, so a paw in stance stands still. The dog's
  progress is a damped follower of the walker's, 1.05 m ahead and 0.33-0.42 m out to the leash side, and the leash's
  length holds it back. The leash is a parabolic sag from the hand loop to the collar, and it goes straight as the
  span nears its length. The leash hand is forward and low by the hip.
  - **The pull**: the dog strains ahead to 2.2 m. The leash goes taut, the hand is drawn forward, the walker slows to
    72 % and leans back 6-9 deg. Then a tug: the hand comes back, the dog falls back to heel and the lean returns.
  - **The sniff**: the dog stops at a grass tuft (`strollScenery` 2) with its head down 92 deg for 1.9 s. The walker
    waits and walks on.
  - **The end**: the dog stops beside the walker and sits, its head turned up to them, wagging fast. The walker bends
    (40 deg, knees down 12 cm, turned toward the dog) and pats its head three times with the leash hand (the palm
    reaches 3 cm of the head top), then stands.
- **Look**: the cart's path ahead and the shelf item, the baby under the canopy, the dog (mostly) and the tuft.
- `strollClipEvents` puts the events on `clip.handtool[i].stroll`: walks, arc, pick, peek, tip, pull, tug, sniff,
  sit and pats.

## Results (UI-path runs, seeds 7401-7406; `scripts/stroll-metrics.ts`)

Ranges over the 6 seeds. Sheets: `out/push/sheets/<prompt>_{before,after}.png`.

| | cart before | cart after | stroller before | stroller after | dog before | dog after |
|---|---|---|---|---|---|---|
| clip (s) | 5.1-9.3 | 13.9-14.2 | 4.9-9.0 | 13.8-14.3 | 5.8-8.3 | 13.8-14.4 |
| prop drawn | no | yes | no | yes | no | yes |
| travel (m) | 1.5-2.9 | 8.0-8.2 | 2.1-2.9 | 7.2-7.5 | 0.6-2.9 | 6.3-6.6 |
| speed (m/s) | 0.55-1.06 | 1.08-1.13 | 0.55-1.05 | 0.98-1.05 | 0.79-1.08 | 0.97-1.02 |
| palms apart (cm) | 35-52 | 38 | 32-46 | 34 | 55-76 | 48-49 (one on the leash) |
| palm to bar (cm, median / max) | - | 0.1 / 0.4-0.8 | - | 0.1 / 0.3-0.4 | - | - |
| prop wander at the hands (cm) | - | 0.4-0.8 | - | 0.6-0.7 | - | - |
| steering yaw (deg) | 0 | 28-38 | 0 | 15-22 | - | - |
| action | - | item into basket 6/6 | - | canopy 32 deg, tip 10 cm | - | 1 taut pull, sniff 1.9 s, pat 2.9-3.2 cm |
| leash slack (span / length) | - | - | - | - | - | 0.49-0.54 |
| dog paw slip (cm, median / p95) | - | - | - | - | - | 1.7-2.2 / 6.9-8.8 |
| judge fails | - | - | - | - | foot_sliding 2, balance 1 | - |

## Rough edges

- The dog's paws still slip a little at the trot's start and stop and in the slow pull (stance slip median about
  2 cm, p95 7-9 cm). The trot amplitude doesn't ease in.
- The dog's sit is a pitch of the body with the hind legs folded. It reads as a sit from the side, but stiffly.
- The shelf is a single unit on the right. In the front three-quarter view the walker stands in front of it, and in
  the side view it is behind them.
- The kerb is a thin strip on flat ground, not a raised pavement.
- The stroller is boxy: a bassinet and a shell canopy, not a fabric hood.
