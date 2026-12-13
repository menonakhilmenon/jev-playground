# Secondary motion: follow-through, weight and overlap

Status: shipped. Defaults: `dancer` on dance runs, `off` on acting beats (measured, below). The interface was
written first so the critic loop could code against it.

## Interface (for the generation / critic loop)

Code: `src/humanoid/secondary/params.ts` (types, presets, resolve), `simulate.ts` (pre-simulation), `apply.ts`
(sample time).

```ts
import type { SecondaryDecision, SecondaryParams, SecondarySetting } from './secondary/params.js';

// on the decision (types.ts SequenceDecision)
decision.secondary?: SecondaryDecision;            // absent = SECONDARY_DEFAULTS
interface SecondaryDecision { acting?: SecondarySetting; dance?: SecondarySetting }  // acting beats / dance runs
type SecondarySetting =
  | 'off' | 'subtle' | 'natural' | 'dancer'        // a preset
  | ({ preset?: SecondaryPreset } & Partial<knobs>) // a preset with overrides (the edit space)

interface SecondaryParams {
  springs: Record<'torso' | 'head' | 'arm' | 'forearm', { hz: number; zeta: number }>; // per chain
  inertia: number;          // 0..2.5  coupling to the parent joint's linear acceleration (lag + spring back)
  bounceCoupling: number;   // 0..2.5  extra weight on the vertical part (footwork bounce -> torso, head, arms)
  lag: number;              // 0..120 ms  follow-through delay at the distal end of each chain
  counterRotation: number;  // 0..2.5  hip-shoulder counter-rotation on weight shifts
  headLag: number;          // 0..1.5  head stabilisation (resists the chest's rotation, catches up late)
  armMomentum: number;      // 0..2.5  arms resist their own angular acceleration (drag, overshoot + settle)
  accentPop: number;        // 0..8 deg  chest pop on accents
}
```

- Chains: torso = spine, chest; head = neck, head; arm = shoulders; forearm = elbows, wrists.
- `resolveSecondary(setting, fallbackPreset)` gives a full, clamped `SecondaryParams` (`sanitize` ranges above;
  springs 0.8-8 Hz, zeta 0.2-1.5).
- Every gain at 0 is the identity. `'off'` for both acting and dance = no `clip.secondary`, and the clip compiles
  byte-identically to the pre-layer engine.
- `CompileOptions.secondary?: SecondaryDecision` overrides the decision for one compile, and
  `CompileOptions.noSecondary` turns the layer off. `HUMANOID_SECONDARY=0` turns it off globally (A/B).
- The compiled clip carries `clip.secondary: SecondarySpec` (resolved params for acting and dance, the dance
  windows and the accent times). `sampleClip` applies it.
- Presets: `off`, `subtle`, `natural`, `dancer` (`PRESET_PARAMS`). Defaults: `SECONDARY_DEFAULTS`.

## Why

The dances (and the acting clips) read as a puppet: every segment is keyed or solved directly, so the head and hands
carry the pelvis's bounce rigidly and at zero delay, the shoulders turn with the hips, and an arm that stops on a hit
stops dead. On the dance window of Gangnam the zero-lag velocity correlation along the body chain (`linkCorr`, below)
is 0.97; real mocap is 0.70 (all 174 takes) and 0.72 (the 6 dance takes).

## Model (`secondary/simulate.ts`)

The layer runs at sample time, after the primary pose (keys + lag + style + lively + idle + real-motion windows) and
before the anatomy projection. It is pre-simulated once per clip on a fixed 120 Hz grid (2 substeps), and the result
is a table of per-joint rotations, so `sampleClip(t)` stays a pure function of `t`: any query order and any copy of
the clip give the same pose. The table is cached per clip object (rebuilt when its keys, duration or spec change)
and costs about 0.25 s for an 11 s clip.

Each upper-body segment (spine, chest, neck, head, shoulders, elbows, wrists) is an angular mass-spring about its
joint, in its parent's frame, with a deflection δ that is added in front of the primary local rotation:

    δ'' = ω² (δ_static − δ) − 2ζω δ' − m · α_primary + impulses        (ω = 2π · hz of the chain)

- **Inertia / bounce coupling.** `δ_static = C · r̂ × (−a_eff) / g` is the deflection of the segment's centre of mass
  `r` under its joint's linear acceleration (from the primary FK: pelvis bounce, chest sway, upper-arm swing for the
  forearm). `a_eff = inertia · a_horizontal + bounceCoupling · a_vertical`. The trunk also folds a little under vertical
  load (flexion `0.06 rad/g · a_vertical`), so the whole body bounces with the step instead of only the pelvis.
- **Momentum.** `m · α_primary`: a segment resists its own primary angular acceleration (arms: `armMomentum`, head:
  `headLag`, trunk: a little of `inertia`). Relative damping means no drift at constant speed: drag while a swing
  speeds up, overshoot and settle when it stops (a hit). Elbows only flex/extend (hinge axis).
- **Head stabilisation.** Neck and head also resist the chest's world angular acceleration (`headLag`, split
  0.55 / 0.45, the trunk's own secondary motion included), so the head turns later and less than a fast chest move,
  then catches up and settles.
- **Hip-shoulder counter-rotation.** The weight signal is the pelvis's lateral offset over the feet (a full transfer
  = 8 cm), high-passed (1.2 s, so a held offset does not twist the body for good) and filtered by the trunk spring.
  The pelvis yaws (7°) and rolls (4°) toward the weight foot per unit `counterRotation`; spine and chest counter by
  −0.6 / −0.8 of it, so the shoulders end turned the other way. Only on standing / straddle legs (pelvis ≥ 0.45 m
  over the ankles).
- **Chest pop.** A velocity kick into spine/chest extension on each accent: every footwork event of a dance run
  (accented events at full strength, the others 0.45, times the dance energy scale), sized so the peak is about
  `accentPop` degrees.
- **Lag.** An explicit follow-through delay, `lag` ms at the head and hands, the chest at 0.2 of it and the elbows at
  0.6 (the overlap shares of `sample.ts`).

**Feet.** The pelvis counter-rotation would move the legs, so both legs are re-solved by the leg-space IK of
`anatomy/footwork.ts` to the primary's ankle positions and foot orientation (the root does not move). Where the
re-solved legs would leave their joint ranges (the anatomy projection would then move a planted foot), the pelvis
rotation is scaled down (largest of 1, 0.8 … 0 that stays feasible), and the scale is smoothed (±80 ms running min,
then mean) so it never pops. Measured: ankle positions identical to the layer off (< 1 mm) on every tested clip.

**Cycle-driven limbs** (docs/jitter.md). An arm that follows a cycle's path (an overhead circle; `spec.cycleLimbs`) is
under active control. Its springs keep 0.25 of their drive, damp at zeta >= 1, and its shoulder cancels 0.85 of the
trunk's secondary rotation and of the shoulder displacement it causes. The hand keeps its loop instead of riding the
trunk's rocking at the bounce rate.

**Feasibility.** The output still goes through `projectFeasible`; deflections are capped at 0.35 rad per segment.
Tier 1 `anatomically_impossible` reads the raw sample (`anatomy: false`), which includes the layer.

**Where.** `compile.ts` stores `clip.secondary` (`secondary/spec.ts`): resolved acting and dance parameters, the dance
runs' real-motion windows (the dance parameters fade in and out over 150 ms) and the accent times. Recorded mocap
clips (`clip.recorded`) never get the layer. Timeline clips (`timeline/compile.ts`) get the acting parameters.

Static deflection saturates (docs/structural.md). The inertial term is soft-limited, `cap · tanh(|δ|/cap)`, with
the cap at 0.12 rad for arm and forearm chains (`maxStaticArm`) and 0.06 rad for the trunk (`maxStaticTorso`). A
gallop hop accelerates the pelvis at 2–3 g, and without the cap the hands flapped 30 cm. Responses below about 0.5 g
are unchanged.

## Puppet-ness (`secondary/puppet.ts`)

Sampled at 60 fps, body frame (root yaw removed), over the dance window (dance clips) or the whole clip:

| stat | what | puppet | real mocap, all 174 takes | real dance takes (6) |
|---|---|---|---|---|
| `linkCorr` | mean zero-lag Pearson correlation of the body-frame velocity of the two ends of each chain link (pelvis→chest, chest→head top, chest→elbows, elbows→wrists) | → 1 | 0.70 | 0.72 |
| `vertCorr` | the same on the vertical velocity only (the bounce channel) | → 1 | 0.72 | 0.70 |
| `followLagMs` | lag (0-200 ms) that maximises that correlation | 0 | 13.5 | 2.8 |
| `headStab` | RMS world angular speed of the head / of the chest | ≥ 1 | 1.43 | 1.03 |
| `distalRatio` | RMS wrist speed relative to the chest / chest speed relative to the pelvis | large = only the arms move | 4.5 | 3.7 |

`npx tsx scripts/secondary-eval.ts puppet-real` writes the real-take values (`out/secondary/puppet-real.json`).

## Defaults

| where | default | why |
|---|---|---|
| dance runs (dance-mode beats) | **`dancer`** (with `lag: 0`) | Gangnam: combined 0.379 → 0.420, astra 8-0, linkCorr 0.97 → 0.80. Other dance cards: combined 5-2 (3), astra 5-2 (3). |
| acting beats (everything else) | **`off`** | eval20: combined flat (0.434 → 0.430 / 0.434 / 0.435), astra preferred the layer **off** (subtle 3-11, natural 3-9, dancer 7-10), scorecard realism +0.002 / +0.006 / +0.008 (inside its sensitivity). |

`natural` did not measure better on acting clips, so it is not a default. It stays available, along with `subtle`, for the critic loop and for decisions that ask for it. With the defaults, eval20 clips (no dance) compile byte-identically to the engine before the layer: the scorecard realism is 0.568 for both.

The `dancer` explicit lag was 40 ms at first. With lag 0 the other dance cards went from astra 3-4 (3) to 5-2 (3) and combined
from 0.375 to 0.382. Gangnam was unchanged (8-0). Wrist hits stay on the count without the lag.

## Evidence

All runs use fixed decisions. The dance decisions were recorded through `HumanoidService.run` with the dashboard defaults
(script writer fast, real motion auto, timeline auto, self-correct light): Gangnam with 8 seeds, and YMCA, Macarena,
Floss, Chicken and the Twist with 2 seeds each (`out/secondary/runs.json`, $1.03). eval20 uses
`data/quality/decisions-defaults-final.json`. Each preset was applied to acting and to dance. The cells below compare the
preset against the layer off.

- **combined**: the default reward (docs/judges.md).
- **astra**: gpt-6.3-astra pairwise on rendered evidence boards, run in both orders; a disagreement counts as a tie.
  Cells are preset wins - off wins (ties).

Reports: `out/secondary/report.md`, and `report-dance-lag.md` for the lag variants.

### Gangnam (8 seeds)

| preset | combined | motion | realism v2 logit | combined W-L-T | astra overall | astra natural | astra prompt | Tier 1 hard | linkCorr | vertCorr | followLag | headStab |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| off | 0.379 | 0.332 | −7.64 | – | – | – | – | 0 | 0.972 | 0.945 | 0 | 1.02 |
| subtle | 0.415 | 0.379 | −5.49 | 8-0 | 7-0 (1) | 7-0 (1) | 8-0 | 0 | 0.921 | 0.885 | 0 | 1.45 |
| natural | 0.402 | 0.359 | −5.06 | 7-0 (1) | 8-0 | 8-0 | 8-0 | 0 | 0.850 | 0.776 | 8 | 1.39 |
| dancer (lag 40) | 0.424 | 0.376 | −4.53 | 8-0 | 8-0 | 8-0 | 8-0 | 0 | 0.799 | 0.685 | 11 | 1.28 |
| **dancer (lag 0, shipped)** | 0.420 | 0.375 | −4.57 | 8-0 | 8-0 | 8-0 | 8-0 | 0 | 0.799 | 0.687 | 11 | 1.25 |

Caveat: the eight Gangnam seeds stage almost the same card dance. The clips differ only in small details, so this is
close to one motion judged eight times.

### Other dance cards (YMCA, Macarena, Floss, Chicken, Twist; 2 seeds each)

| preset | combined | combined W-L-T | astra overall | Tier 1 hard | linkCorr | vertCorr | headStab | distalRatio |
|---|---|---|---|---|---|---|---|---|
| off | 0.368 | – | – | 0 | 0.666 | 0.627 | 1.37 | 12.1 |
| subtle | 0.380 | 4-2 (4) | 3-1 (6) | 0 | 0.663 | 0.624 | 1.35 | 10.1 |
| natural | 0.378 | 4-1 (5) | 3-5 (2) | 0 | 0.652 | 0.595 | 1.34 | 7.9 |
| dancer (lag 40) | 0.375 | 4-3 (3) | 3-4 (3) | 0 | 0.640 | 0.555 | 1.34 | 5.9 |
| **dancer (lag 0, shipped)** | 0.382 | 5-2 (3) | 5-2 (3) | 0 | 0.642 | 0.565 | 1.30 | 6.0 |

Per dance: Twist and Chicken win, Floss ties. With a 40 ms lag, Macarena lost both of its clips (crisp arm hits blurred
by the follow-through delay). These cards (except the Twist) are already not lockstep with the layer off
(linkCorr 0.67, close to real), because their arms move on their own.

### eval20 (acting)

| preset | combined | combined W-L-T | astra overall | astra natural | scorecard realism | Tier 1 hard | linkCorr |
|---|---|---|---|---|---|---|---|
| off | 0.434 | – | – | – | 0.568 | 0 | 0.657 |
| subtle | 0.430 | 9-10 (1) | 3-11 (6) | 3-11 (6) | 0.570 | 0 | 0.676 |
| natural | 0.434 | 9-8 (3) | 3-9 (8) | 4-7 (9) | 0.574 | 0 | 0.674 |
| dancer | 0.435 | 7-7 (6) | 7-10 (3) | 7-10 (3) | 0.576 | 0 | 0.649 |

Acting clips already have overlap lag, idle, lively (gaze, contrapposto, wrist follow-through), and they are not lockstep
(linkCorr 0.66, real 0.70), so the layer has little to fix there. Astra reads its extra wobble as worse.

### Rhythm (scripts/dance-metrics.ts `danceMetrics`, dance window)

| | velocity peaks on count | wrist "hits" on count (n) |
|---|---|---|
| Gangnam off / dancer | 0.034 / 0.040 | 0.205 (120) / 0.068 (86) |
| other dances off / dancer | 0.020 / 0.018 | 0.420 (35) / 0.468 (40) |

The Gangnam "hits" are not hits. Most of them are speed minima of the lasso loop and of the reins bouncing with the gallop
(120 in 8 s), and the reins now follow the bounce through a spring, so those minima move off the count. With the
inertia and bounce coupling turned off, the figure goes back to 0.22. On the other cards, where the hits are real arm
moves, the share on the count goes up.

## Videos

`npx tsx scripts/secondary-video.ts <run.json | file#id> <outPrefix> [--presets off,natural,dancer] [--view side] [--tiles a,b]`
renders the same decision with each preset side by side, with a count label on dance clips.

- `out/secondary/gangnam_off_vs_dancer.mp4` (front 3/4) and `gangnam_side_off_vs_dancer.mp4` (side): off on the left, dancer on the right.
- `out/secondary/<move>_sbs.mp4`, four panels from left to right: off | subtle | natural | dancer. Moves: gangnam, ymca, macarena, floss, chicken, twist.
- `out/secondary/eval20_<id>_sbs.mp4`: acting clips (wave, bow, shrug). These were rendered with the dancer lag at 40 ms.

## Tools

- `npx tsx scripts/secondary-eval.ts record | judge [--presets 'subtle;natural;dancer;dancer:lag=0'] [--sets dance,eval20] [--report name] | puppet-real`
- `HUMANOID_SECONDARY=0|off|subtle|natural|dancer`: off, or force one preset on every compile (for example the
  scorecard: `HUMANOID_SECONDARY=natural npx tsx scripts/quality-scorecard.ts --decisions ... --label sec-natural`).
- Tests: `tests/humanoid/secondary.test.ts`. They cover:
  - the golden test: off is byte-identical to no layer;
  - determinism;
  - planted feet and an unchanged root;
  - Tier 1;
  - the drop in linkCorr;
  - arm overshoot and settle;
  - head stabilisation.

## Known limits

- **Head.** The head still moves more than the chest (headStab 1.25-1.3 on dances; real dance takes are at 1.03). Most of
  it comes from the primary head bob and the gaze layer, which the layer only lags, never removes.
- **Arms.** The arm springs act on each arm independently. Two hands that hold each other (the Gangnam reins) can drift
  a few cm apart at the peak of a bounce.
- **Counter-rotation.** It reads the pelvis offset over the feet. A dance whose weight never moves sideways
  (YMCA, Macarena with `legs: 'poses'`) gets none.
- **Cost.** The pre-simulation costs about 0.25 s per 11 s clip, once per clip object, in the browser and in Node.
- **Real-motion windows.** Unlike the lag, idle and lively layers, this layer applies on top of the real-motion windows.
  That is how dance runs, which play raw, get it. A mocap segment inside an acting clip would get the acting
  parameters, which are off by default. Recorded reference clips never get the layer. Timeline clips get the acting
  parameters (off by default).
