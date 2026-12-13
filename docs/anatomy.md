# Anatomical feasibility

Every pose the engine plays has to be one a human body can make. The anatomy layer
(`src/humanoid/anatomy/`) models each joint's range of motion, projects any out-of-range pose onto
the nearest feasible one, keeps key-to-key paths inside the ranges, and fails Tier 1 when a clip
still asks for an impossible pose. It came out of the Gangnam lasso: the old overhead circle
swept the upper-arm twist through ±170° and swung the forearm round sideways, and the text-solved
card poses produced a lunge with a forearm punching forward. Each of those looked wrong because
it was physically impossible or nearly so.

## Constraint model

Skeleton conventions are in `skeleton.ts` (+Y up, faces +Z, character left = +X, Euler XYZ in
degrees). Ranges are in the left-side convention; right joints are mirrored (`[x, -y, -z]`).

### Ball joints: swing-twist (shoulder, hip)

`anatomy/swing.ts` splits a ball joint's rotation into **swing**, the bone direction as
elevation (0 = hanging down) and plane (0 = forward, 90 = out, 180 = back, -90 = across), and
**twist**, the axial rotation about the bone. Twist is measured from the centre of the cone
(Q_ref(d) = R(c→d)·R(a→c), with bone axis a = (0, -1, 0) and centre c = (0.55, -0.5, 0.67) for
the shoulder and (0.2, -0.9, 0.38) for the hip). The reference is continuous everywhere a limb can
point, so a twist limit means the same thing at every elevation. Positive twist is internal
rotation.

| joint | limit | values | source |
|---|---|---|---|
| shoulder swing | max elevation by plane | forward 180, out 180, back 60, across 30–50 | AAOS; Norkin & White |
| shoulder overhead | pole cap | elevation above 160 is allowed in any plane | (arm vertical) |
| shoulder twist | varies with elevation | IR 115 → 40 and ER 100 → 120 → 95 as the arm rises (0 → 180) | Wang 2012; Ludewig 2009 |
| hip swing | max elevation by plane | flexion 130 (knee bent), 110 with the knee straight (hamstrings), extension 30, abduction 45, adduction 30 | AAOS; Soucie 2011 |
| hip twist | | IR 45 / ER 55 standing, ER up to 90 when flexed | Norkin & White |

The excess of an out-of-range swing is the angular distance to the nearest feasible direction,
which keeps it continuous across the overhead pole.

### Hinges, boxes, trunk, neck

| joint | range | notes |
|---|---|---|
| elbow | flexion 0–150, ≤ 5 hyperextension, off-axis 0.5 | forearm pronation/supination sits in the wrist (±80) |
| knee | flexion 0–145, ≤ 10 hyperextension, twist ≤ 20 when flexed | |
| wrist | flex ±80, deviation ±80 / ±70 | |
| ankle | dorsi 50 / plantar 60, inversion 40/45, rotation ±30 | widened from AAOS to fit the mocap data |
| trunk (spine + chest) | flexion 80, extension 30, lateral 35, twist 45 | White & Panjabi |
| neck | flexion 80, extension 60, lateral 48, rotation 85 | Ferrario 2002 |

All values and citations are in `anatomy/limits.ts`.

### Hinge canonicalization

Retargeted mocap sometimes stores a straight elbow or knee as hyperextended, with the ball joint
turned 180° about the bone. The geometry is identical to a normal flexed hinge.
`canonicalHinges` flips the twist by 180°, negates the hinge, and compensates the distal joint,
so the pose is read correctly instead of being clamped.

### Data envelope (sanity check)

`scripts/anatomy-envelope.ts` reads the 174 real takes (37 850 frames) and writes
`data/anatomy/envelope.json`: 0.5–99.5 percentiles per joint axis, elevation by plane, and twist
binned by swing (twist only where the distal hinge is bent more than 25°, since a straight limb
does not show it). Real human motion bounds the literature ranges from below. The ranges were
widened where the data clearly needed it (ankle, hip external rotation, wrist, neck, knee
hyperextension). The rest of what the data shows outside them is retargeting noise: ankle
tracking glitches, and hip twist at p99.5 = 155°, which is a hinge flip. With the final limits,
6.45 % of mocap frames are more than 3° outside a range. Most of those are ankle glitches
(3.4 % deviation, 2.8 % / 1.7 % flexion), then hip external rotation (2.5 %, small excesses),
hip swing (0.6 %), wrist (0.8 %) and neck (0.3 %). Shoulder twist is about 0.

### Balance

`balanceOf(pose)` puts the centre of mass (judge/beats `centerOfMass`) over the support polygon
of the heels and toes that touch the floor (within 2 cm of the lowest contact; a flat foot
counts as a 9 cm wide strip). It is used when authoring card poses: the Gangnam gallop raises one
heel onto the ball of the foot instead of lifting the foot, so both feet stay down and the weight
stays centred. The Tier 1 `balance` check, which allows for steps and jumps, still judges whole
clips.

## Where it is applied

| layer | how |
|---|---|
| `projectFeasible(pose)` | identity on feasible poses. Otherwise: canonicalize hinges, clamp hinges and zero off-axis, project the swing onto the cone keeping the twist, then clamp the twist; clamp boxes; shrink trunk and neck sums. |
| `poses.ts` `registerCustomPose` | each custom pose is projected once when it is registered (a part's ranges depend only on its own joints), so decisions recorded before this layer, with old solver output, play feasibly |
| `custom-pose.ts` `solvePart` | every solved part (card text staging, self-correct custom and cycle poses, decision angle bins) is projected in the beat's context |
| `anchor/stage.ts` | reviewed seed-card key poses carry exact `joints` (projected, then staged as is, with no angle questions) |
| `cycles.ts` | A ↔ B blends are anatomical: legs in leg space (`blendLegs`: ankles, knee directions and foot yaw/pitch interpolate, then two-bone IK, so planted feet stay planted and flat), the rest by bone direction plus a linearly interpolated twist. The bounce drops the pelvis on leg IK. The overhead circle is shoulder circumduction (below). |
| `compile.ts` / `timeline/compile.ts` | `finalizeKeys` after `clearArmPaths`: projects every key (re-grounds the root when the legs change), adds via-keys where the straight key-to-key slerp leaves the ranges (`viaKeys`: anatomical midpoints, depth 3, at most 48 per clip), and records `clip.anatomy = { fixed, via, worst }`. `worst` counts only decided poses; anticipation and overshoot keys extrapolate by construction. This covers library, custom, card, personality, lively, real-motion and timeline-track poses. |
| `sample.ts` `sampleClip` | every sampled frame is projected (`{ anatomy: false }` gives the raw sample). Recorded mocap reference clips (`clip.recorded`) are sampled as recorded, so the realism baselines measure the real data. |
| Tier 1 `anatomically_impossible` (hard) | fails on a decided pose that needed more than 15° of projection (excluding wrists and ankles), or on raw in-between frames more than 20° out of range on a structural joint for at least 2 samples. Reported per frame with the joint and the violation. Used by the stage guard, self-correct and the calibration signals. |

`ANATOMY.enabled` (`HUMANOID_ANATOMY=0` in Node) turns the projection off, for A/B runs and the
"before" counts.

## Gangnam

- **Overhead circle** (`overheadCircleArm`, rewritten in docs/structural.md). The hand follows a
  horizontal loop of 15 / 19 / 23 cm radius (small / medium / big), 8–10 cm above the head top,
  reached by the reach-preserving solver (`anatomy/reach.ts`). The swivel of the elbow is chosen
  per phase, so shoulder circumduction, elbow flexion (35–69°) and the forearm share the loop and
  the upper-arm twist stays within −53…+46°. There is no 360° twist, and the loop is not shrunk by
  projection. `CircleShape` adds `radius`, `height`, `tilt`, `carrier` (shoulder / mixed /
  forearm) and `lead`. (The previous cone gave a 5.5–9.5 cm loop that projection shrank to an
  ellipse 12 × 6 cm across.) Entering the circle from a low arm (for example the reins) goes through
  a path key (`circleRaiseVia`: elbow up in front, forearm already vertical, hand passing the
  face) with 1.5× the move time, instead of a straight blend that swings the forearm across at
  shoulder height.
- **Card key poses** (`scripts/gangnam-joints.ts --write`, reviewed `joints` in
  `data/anchor/cards/gangnam_style.json`):
  - Legs: a symmetric wide, low straddle. The pelvis is 0.2 m low, the ankles 0.73 m apart, the
    feet turned out 35°, and the knees bent 73–84° over the toes. The free side's heel is raised
    onto the ball of the foot.
  - Reins: hands placed by `placeHand` (docs/structural.md). The wrists are crossed (left over
    right) 0.32–0.34 m in front of the torso centreline (≈ 25 cm in front of the belly) and
    0.22 m above the hips, between the navel and the lower chest. Elbows are 60–65°.
  - Torso: upright (4° + 2° lean, no twist or side bend).
  - Lasso: the left hand stays on the rein while the right arm circles.

  The decision model still picks the loop size. All four poses are feasible, balanced, and clear
  of the body.
- **Staging**: a beat whose key pose belongs to a card cycle with a circle gets that cycle even
  when the script omits it (`circleCycles`; two lasso beats in a row twirl once). A self-correct
  cycle correction on a card-keyed beat stages the card's own cycle instead of re-solving the
  card's parts from text. The jump wind-up (anticipation) is guarded against arm intrusion like
  the plain anticipation.

## Tools

- `npx tsx scripts/anatomy-audit.ts [--json f]` checks library poses (with their oscillation),
  reviewed card poses, circle phases, and every recorded decision in
  `data/quality/decisions-*.json` sampled at 30 fps. Prefix `HUMANOID_ANATOMY=0` for the
  "before" numbers.
- `npx tsx scripts/anatomy-envelope.ts` rebuilds the mocap envelope.
- `npx tsx scripts/gangnam-joints.ts [--write]` prints and writes the Gangnam card joints.
- Tests: `tests/humanoid/anatomy.test.ts`.
