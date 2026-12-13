# Structural edits

The actor-critic loop (docs/critic.md) could only nudge: rotate a key pose's arm 12°, scale the bounce 1.4×, shift a
part 60 ms. It could not fix the reasons the Gangnam dance still looked wrong, because those were structural:

1. **Reins.** The crossed wrists were folded against the belly, 14 cm in front of it (the card's own named mistake,
   "folding the arms against the chest instead of projecting crossed wrists forward"). No ±25° nudge gets them
   forward, because the elbows were bent 88° and a nudge rotates the folded arm as a whole.
2. **Lasso.** The hand loop over the head was 5.5–9.5 cm in radius, and the plain anatomy projection made it smaller
   still: measured, the hand path was an ellipse of 12 × 6 cm half-axes that did not even close (0.79 loops per
   loop). It read as a fist pump.
3. **Gallop.** The pelvis bounced 3.4 cm peak to peak. Real dancers bounce about 10 cm (AIST++ median `bounce_amp`
   0.087 of leg length).

This change adds structural edits to the edit space, makes the anatomy layer reach targets by redistributing motion
across joints instead of shrinking it, fixes the Gangnam card with the same machinery, and lets the loop discover
such fixes for other cards.

Code: `src/humanoid/anatomy/reach.ts`, `src/humanoid/cycles.ts` (overhead circle), `src/humanoid/anatomy/footwork.ts`
(hop), `src/humanoid/dance/run.ts` (arm pump), `src/humanoid/critic/{types,edits,director,structure,learn,loop,vision}.ts`.
Tests: `tests/humanoid/structural.test.ts`. Measurement: `scripts/structural-runs.ts`, `scripts/structural-metrics.ts`.

## Reach-preserving anatomy (`anatomy/reach.ts`)

`projectFeasible` clamps each joint on its own. When a shoulder is out of range it is pulled back, and the hand moves
with it, so a wide loop overhead shrinks. Here the projection is **redistributed**: the hand stays on its target,
and the elbow's swivel about the shoulder–wrist line is chosen so the shoulder's swing and twist, the elbow's flexion
and the wrist share the motion inside the swing-twist ranges (docs/anatomy.md).

- `armIK(target, pole, swivel)`: two-bone IK, the elbow swivelled from the preferred pole.
- `reachLeftArm` / `reachArm`: searches 19 swivels (±90°). Cost = joint-range violation, torso/head intrusion of the
  elbow, forearm and wrist, distance from the preferred pole, and (along a path) distance from the previous swivel.
  The result is projected, and `err` reports how far the wrist ended from the target. In the test case, a hand high
  over the head with the elbow pointing across has a 25° shoulder violation; plain projection moves the hand 17 cm,
  the swivel search keeps it within 1 cm.
- `placeHand(full, arm, {fwd, height, side})` / `handPlacementOf`: hand placement relative to the torso of the pose
  (forward of the hips–chest centreline, height above the hips joint, sideways toward the hand's own side, negative =
  crossed). These are the units of the structural `reach` edit and of the director's state.

The plain projection is unchanged everywhere else (sampling, finalize, card staging), so clips that do not use
circles or reach targets compile exactly as before.

## Overhead circle (`cycles.ts`)

The lasso is now a horizontal hand loop over the head, built from several joints at once:

- The hand path is a circle of `radius` around a centre above the shoulder, a little in toward the head and in front,
  with the plane tilted 8° (front lower). Every point is reached with `reachLeftArm`. The swivel is precomputed per
  shape (32 phases, two passes round the loop for continuity) and interpolated.
- The centre is lowered until every point is within reach (the loop is never shrunk). A big loop moves out to the
  arm's side so its inner edge stays at most 9 cm past the midline, clear of the head.
- `CircleShape`: `size` (default radius 15 / 19 / 23 cm), `radius` (0.04–0.26 m), `height` (centre above the
  shoulder, 0.30–0.50 m), `tilt` (±30°), `carrier`, and `lead` (phase offset).
- `carrier` picks which joints do the work. `shoulder`: centre over the shoulder, nearly constant reach, so the upper
  arm cones. `mixed` (default): centre 7 cm in, so the elbow flexes and extends round the loop. `forearm`: centre
  12 cm in and lower, so the elbow does most of it and the wrist circles 22°.
- Measured at 32 phases for every size and carrier (`tests/humanoid/structural.test.ts`): radius 0.15 / 0.19 /
  0.23 m gives a hand-path radius within 2 mm of the target. Zero joint violations, no head or torso intrusion, elbow
  35–69°, upper-arm twist within −53…+46° (never a 360° humeral twist). The hand stays 8–10 cm above the head top.

## Gallop (`footwork.ts`, `dance/run.ts`)

- `hop` (m): between events the pelvis springs **above** the stance (`hopKernel`, peaking just past the "and"). Accented
  events get the full hop and soft events 30 % (`SOFT_HOP`), so the spring is on the gallop's "DUM". Vertical bounce =
  dip + hop. The weight foot stays planted; `reachable()` still lowers the pelvis if a leg cannot reach.
- `pump` (m): hands that are not overhead bob this much extra with the dip and hop. It is a shoulder flexion about the
  chest's lateral axis (the outermost Euler axis), sized by the hand's horizontal reach.
- Secondary motion (docs/secondary.md): with a real hop the pelvis accelerates at 2–3 g, and the linear arm springs
  flapped the hands 30 cm. The static (inertial) deflection of the arm and forearm chains now saturates softly at 0.12
  rad (`SEC_K.maxStaticArm`, tanh), and the trunk at 0.06 rad. Arms are held by muscle, not hung. Below about 0.5 g the
  response is unchanged; the eval20 scorecard is unchanged (0.568 vs 0.567).

## Structural edit ops (`critic/types.ts`, `critic/edits.ts`)

Absolute targets. Unset fields keep the current value. All are clamped by `EDIT_LIMITS`, recompiled through the
engine, and checked for Tier 1 hard fails like every other op.

| op | what | limits |
|---|---|---|
| `keypose` | rewrite one part of a card key pose (or a beat's pose) to absolute semantic targets (`upper_raise`, `fore_out`, `lean`, …), solved in context and projected | per-param ranges |
| `reach` | hand placement by IK: `fwd` (m in front of the torso centreline), `height` (above the hips), `side` (negative = crossed) for one arm or `both`, on a key pose (and its cycle partner) or a beat | fwd 0.12–0.5, height −0.15–0.62, side −0.12–0.35 |
| `cycle` | overhead-circle shape: `radius`, `height`, `tilt`, `carrier`, `lead`; written to the beats' alternate and to the card's cycle | radius 0.04–0.26 m |
| `gallop` | dance footwork shape: `dip`, `hop`, `lift`, `pump` (m), `pattern` (tokens `L l R r B b -`) | dip ≤ 0.08, hop ≤ 0.06, lift ≤ 0.14, pump ≤ 0.06 |

A `reach` that the swivel search cannot reach within 5 cm is not applied (reported as inapplicable).

## Proposers

- **Rule proposer** (`structuralProposals`, fast and quality). It reads what the critiques say **and** what the clip
  measures (`critic/structure.ts`). No move names are involved:
  - Hands asked to go forward or away from the chest ("folded", "tucked", "project", "in front") while the key pose's
    hands measure less than 20 cm in front of the belly (`HANDS_TUCKED`) give a `reach` on that key and its cycle partner (+10 cm and a
    +6 cm variant, crossed when they were crossed).
  - A circle, loop, lasso or "fist pump" critique while the loop's hand-path radius measures under 0.13 m gives a
    `cycle` radius (≥ 0.17) plus a carrier variant.
  - Bounce, hop or gallop critiques while the pelvis bounces under 6 cm give a `gallop` (hop +2 cm, dip ×1.2) plus a
    lift variant.
  They get a small prior boost (×1.05–1.2), so they reach the decision model's `best_edit` ranking in fast mode.
- **LLM director** (quality). `EDIT_SPACE_DOC` describes the four structural ops and their units. The prompt carries a
  CURRENT STRUCTURE block (`structureState`): each key pose's hand placement, the circle's resolved shape and its
  measured hand-path radius and loop count, the footwork values, and the measured pelvis bounce and foot lift. The
  director therefore proposes absolute targets from real numbers. Its one-field edits (`keypose` per param, `gallop`
  per field) are merged (`mergeStructural`).

## Every structural candidate is checked by every critic

A structural candidate goes through the whole acceptance rule unchanged: the decision critic (two looks) and the
reference critic re-score it, ensemble +0.01, no critic −0.04, the held-out judge not worse, P(after) ≥ 0.4, and no new
hard fails or `anatomically_impossible`. On top of that, the **vision critic** (gpt-5.5, `visionCompare`) compares the
before and after strips in both orders and has a veto: a structural candidate is rejected if it prefers *before*, or
if the call fails. This runs in fast mode too (`CRITIC_STRUCTURAL_VISION=0` turns it off). The LLM director, in
quality mode, sees the previous round's rejections and the measured structure before it proposes again.

## Learning

`refinementFrom` now records:

- the circle shape (`circle: {radius, carrier, …}`);
- **only the footwork fields that changed**, not the whole footwork object. A card fixed later still gets its new
  values for every field the loop never touched.

`applyRefinement` merges the footwork field by field and applies the circle shape to the beats and the card's cycle.
Structural `reach` and `keypose` edits land in `keyPoses` joints, as pose edits already did. `CRITIC_DIR` points the
store elsewhere (the evaluations below learn into scratch stores).

## The Gangnam card, fixed directly

`scripts/gangnam-joints.ts --write` now places the reins hands with `placeHand`: left wrist 0.34 m in front of the
torso centreline, 0.225 m above the hips, 4 cm past the midline; right wrist 0.32 / 0.215 / 3.5 cm, so the left
crosses over the right. That is about 25 cm in front of the belly, between the navel and the lower chest. Elbows are
60–65°, and the pose is feasible and balanced. A first version held the hands 27 cm out with the elbows at 44–50°.
Astra's `matches_prompt` preferred the old tucked hands over it on 7 of 8 seeds, so the hands came back 3 cm (the
reins ablation is below). The lasso keeps the left hand on the rein. The card's lasso cycle is
`{size: medium, carrier: mixed}`. The decision model's size question now describes 15 / 19 / 23 cm. The dance
footwork is `dip 0.05, hop 0.04, lift 0.09, pump 0.025`. The card text (key-pose arms, cycle notes, review note)
describes the same targets.

## Results (2026-12-13)

Runs go through the UI server code path (`HumanoidService.run` with the UI defaults, `scripts/structural-runs.ts`),
on 8 seeds (201–208) for "do the gangnam style". Before = HEAD 2876687 (its own card and refinement). After = this
change with an empty refinement store (`CRITIC_DIR` scratch). Metrics are from `scripts/structural-metrics.ts`; reins
`fwd` is from the torso centreline and `front` from the belly surface. Judges: `scripts/structural-judge.ts` (astra
pairwise on evidence boards in both orders, plus the combined judge).

| | reins fwd / front / height / bob (m) | lasso radius (axes) / loops per loop / above head (m) | pelvis bounce / foot lift (m) | impossible | slide max (m) | longest pause |
|---|---|---|---|---|---|---|
| before, Critic off | 0.222 / 0.136 / 0.243 / 0.127 | 0.087 (0.124 × 0.060) / 0.79 / 0.179 | 0.034 / 0.086 | 0 | 0.014–0.017 | 0 |
| **after, Critic off** | **0.330 / 0.244 / 0.232 / 0.096** | **0.186 (0.197 × 0.179) / 1.01 / 0.120** | **0.083 / 0.139** | 0 | 0.016–0.017 | 0 |
| before, Critic fast | 0.222 / 0.136 / 0.243 / 0.127 | 0.087 (0.124 × 0.060) / 0.79 / 0.179 | 0.034 / 0.086 | 0 | 0.014–0.017 | 0 |
| **after, Critic fast** | **0.324 / 0.237 / 0.233 / 0.101** | **0.186 (0.197 × 0.178) / 1.01 / 0.120** | **0.081 / 0.138** | 0 | 0.012–0.017 | 0 |
| after + old refinement | 0.361 / 0.275 / 0.218 / 0.071 | 0.178 / 1.32 / 0.117 | 0.063 / 0.086 | 0 | ≤ 0.017 | 0 |

The gallop alternates L/R on every lift (1.00), before and after. The foot-sliding check passes on all 32 runs, and
there are no Tier 1 hard fails.

**Judges (before vs after, 8 pairs each).**

| | astra overall W/T/L (after) | astra matches_prompt | astra foot_contact | combined judge |
|---|---|---|---|---|
| Critic off | 0 / 8 / 0 | 0 / 7 / 1 | 7 / 1 / 0 | 0.436 → 0.434 |
| Critic fast | 1 / 7 / 0 | 0 / 1 / 7 | 6 / 2 / 0 | 0.448 → 0.433 |
| first card version (hands 27 cm out), Critic off | 0 / 6 / 2 | 0 / 1 / 7 | 7 / 1 / 0 | 0.436 → 0.453 |

Reins ablation (same after-decisions, reins moved by the `reach` op, astra vs before over 8 seeds):

| reins front of belly | astra W/T/L | matches_prompt b | combined |
|---|---|---|---|
| 18 cm | 0/6/2 | 2 | 0.476 |
| 25 cm (shipped) | 0/8/0 | 5 | 0.456 |
| 27 cm | 0/6/2 | 7 | 0.453 |

Further ablations on 3 seeds: going back to no hop, the old tucked reins, or the old small loop did not make astra
favour the new clip: 0 wins, 3 ties, 9 losses over the 12 pairs. The judges do not reward the structural fix: astra calls it a tie and the combined judge is
flat. Astra's matches_prompt still leans to the old clip in the fast runs. The measurements, and the sheets
(`out/structural/sheets/`), show the three structural problems fixed.

**The loop finds structural edits.** It was run with learning on, against before-decisions that still carry the old
card (`structural-runs.ts --from`). In fast mode on 4 seeds, the rule proposer put `reach` and `gallop` candidates
into every run. One was kept: s201, "reins hands placed 33 cm in front of the torso centre, crossed 4 cm", ensemble
0.563 → 0.607, passing the held-out judge and the vision veto. In quality mode on 2 seeds, the LLM director proposed 12
structural edits (reach, cycle radius and carrier, gallop hop). None beat the ensemble, and one was a hard fail (a
24 cm loop carried by the shoulder, combined with armMomentum 0.65). With the fixed card the proposer rarely fires
(the measured structure is fine), and the fast runs keep small pose and legs edits.

**Refinement file.** `data/critic/refinements/gangnam_style.json` was deleted. It was learned against the old card,
and on the fixed card it brings the foot lift back to 8.6 cm and the pelvis bounce to 6.3 cm (row "after + old
refinement" above). The fast runs here learn into scratch stores, so nothing new was written.

**Other dances and acting.** The same 18 decisions (YMCA, Macarena, Floss, Chicken, Robot, Twist × 2 seeds; bow,
tired walk, wave, shrug, nervous, box) were compiled by the HEAD engine and by this one
(`scripts/structural-regress.ts`). The keys are identical to 3 decimals, with the same hard fails (none) and the same
guards. The secondary-motion saturation only bites above about 0.5 g. In critic-fast on those dances, one
structural edit was kept: Twist s2, "gallop: hop 1 cm, foot lift 8 cm".

**eval20 realism.** Defaults-final decisions score 0.568 (0.567 before). With the fast loop re-run on this engine
they score 0.581 (0.581 before). Hard fails 0/0.

Videos and sheets: `out/structural/sheets/{before,after}_s20{1,2}_off{.mp4,_front.png,_side.png,_strip_front.png}`.

## Limits

- The judges do not see the fix as an improvement: astra calls it a tie, and the combined judge is flat (off) or
  −0.015 (fast). The measured structure is what changed.
- During the lasso the rein hand sits lower (about hip height in the front view) than in the reins phase.
- A `pose` nudge on the circling arm is a no-op that the rule proposer still spends a candidate on.
- `structureOf` finds reins and lasso phases from the card's dance block (circle beats). Cards without a dance grid
  get gallop metrics only.

