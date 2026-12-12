# Mocap evaluation of the humanoid pipeline

This doc covers real motion-capture clips retargeted onto our 17-joint skeleton. They are used to (a) calibrate the Tier 1 physics checks against real human motion, (b) measure how well Tier 2 recognises a prompt, (c) compare real clips with clips the pipeline generates for the same prompt, and (d) check the 68-pose library against the nearest real frames.

Reproduce:

```
npx tsx scripts/mocap-convert.ts            # BVH -> out/mocap/clips/*.json, sheets, data/mocap/catalog.json + examples
npx tsx scripts/mocap-eval.ts tier1          # offline
npx tsx scripts/mocap-eval.ts poses          # offline
npx tsx scripts/mocap-eval.ts tier2|generate|judge   # paid: prints the estimate; add --yes to spend
npx tsx scripts/mocap-eval.ts report         # out/mocap/eval/report.md (tables below)
npx vitest run tests/humanoid/mocap
```

The raw BVH files go in `out/mocap-raw/<source>/` (gitignored). The scripts fetch them with plain `curl`; the URLs are listed below and in `scripts/mocap-selection.ts`. The downloads are treated as untrusted text: they are only parsed with `parseBvh` (numbers checked for finiteness), and nothing from them is executed.

## Sources, licenses, attribution

| source | files used | size | license | attribution |
|---|---|---|---|---|
| Bandai Namco Research Motion Dataset 1 and 2 (`github.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset`, `dataset/Bandai-Namco-Research-Motiondataset-{1,2}/data/*.bvh`) | 50 BVH, 47 used | 13 MB | **CC BY-NC 4.0** (both datasets; the repo's Blender scripts are MIT). Non-commercial use only. | "Bandai Namco Research Motion Dataset, (c) 2022 Bandai Namco Research Inc., CC BY-NC 4.0." Cite: Kobayashi, Liao, Inoue, Yojima, Takahashi, *Motion Capture Dataset for Practical Use of AI-based Motion Editing and Stylization*, arXiv:2306.08861 (2023). |
| CMU Graphics Lab Motion Capture Database, BVH conversion by Bruce Hahne (cgspeed), mirrored at `github.com/una-dinosauria/cmu-mocap` | 35 BVH, 30 used | 30 MB | Free for research and commercial use (READMEFIRST.txt). | "The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217." |

The derived files in `data/mocap/` are subject to those licenses:

- `catalog.json`: 77 clips, 7.3 min.
- `examples/bandai_bye_happy.json`: CC BY-NC 4.0, non-commercial.
- `examples/cmu_143_18_sit_getup.json`: CMU.

Each catalog entry has a `license` field. **Do not ship Bandai-derived data in a commercial product.**

Data notes:

- **Bandai:** 30 fps, centimetres, 6 channels on every joint (position values replace the OFFSET). Three actors, content × style: bow, bye, byebye, guide, respond, call, kick, punch, walk, dance-short, wave-*, raise-up-* in normal, happy, sad, tired, proud, childish, etc.
- **CMU:** 120 fps, inches×(1/0.45). Frame 0 is a T-pose (skipped).
- Five CMU files have all-zero leg channels: 111_02, 111_32, 111_37 (left leg) and 113_12, 113_27 (right leg). `deadJoints()` detects them and they are skipped.
- 75_20 has a foot flip in the source data: the foot points backwards from t ≈ 1.27 s.

## Files

- `src/humanoid/mocap/bvh.ts`: BVH parser and FK.
  - Exports `parseBvh`, `bvhFk`, `bvhFkAt` (slerp between frames), `bvhRestFk`, `deadJoints`.
  - Handles any rotation channel order, and both 'replace' and 'add' position semantics on child joints.
  - Errors carry line numbers.
- `src/humanoid/mocap/retarget.ts`: `retargetBvh(bvh, {map, startS, endS, fps, segments})` → `{clip, info}`.
  - Skeleton maps: `BANDAI_MAP`, `CMU_MAP`, and `detectSkeletonMap`. Maps are landmark → joint or end site, and are configurable.
- `src/humanoid/mocap/stats.ts`: motion statistics (`motionStats`) and the pose distance used by (d).
- `scripts/mocap-selection.ts`: the clip list, with labels, styles, descriptions, prompts and trims.
- `scripts/mocap-convert.ts`: produces the clips, contact sheets, catalog and examples.
- `scripts/mocap-eval.ts`: the four experiments, with a spend ledger and a `--yes` gate.
- `tests/humanoid/mocap.test.ts`: 17 tests.
  - Parser, FK, channel order, malformed input, dead channels.
  - Synthetic human: rest maps to rest, T-pose, random poses have bone-direction error under 3°, yaw normalisation, standing sway stays on the floor, a jump lifts.
  - Committed examples are grounded.
- `data/mocap/catalog.json` and `data/mocap/examples/*.json` (≤ 6 s, 15 fps).

## Retargeting approach

The retargeting is direction-based and independent of the rest pose. The source rest pose is never used. Each frame is run through source FK, and our joint rotations are rebuilt from world-space landmark positions.

1. **Reference frame, scale and floor.**
   - Pick a standing reference frame: legs straight, trunk upright, feet level.
   - floor = the 5th percentile of the per-frame lowest point.
   - scale = 0.95 m / (reference pelvis height above the floor). This converts units to metres and normalises body size; root translation uses the same hip-height ratio.
   - The first frame is moved to the origin and turned to face +Z (Y up).
2. **Torso** (hips, spine, chest, neck):
   - Build orthonormal frames from each segment's direction and a side axis (hip line, shoulder line, or their average).
   - Head: segment direction, plus twist from the source head joint's axis closest to the chest side axis at the reference frame.
3. **Limbs.**
   - The upper bone direction plus the bend plane give a frame for the shoulder or hip.
   - The bend plane comes from the limb's own bend. When the limb is nearly straight, it is blended toward a hint: chest forward for arms, foot direction for legs.
   - Elbow and knee are pure hinges: the angle is measured in the parent frame, so the hinge constraint holds exactly.
4. **End joints.**
   - Wrists: forearm-to-hand frame.
   - Ankles: toe direction plus shin.
   - Head, wrists and ankles are calibrated at the reference frame: identity for head and wrists, a flat foot for ankles (toe-out kept). Differing rest conventions between sources cancel out.
5. **Root.**
   - x/z = pelvis.
   - Yaw = facing, from the hip line plus the shoulder line, unwrapped.
   - y = `groundOffset(our pose)` + *lift*. Lift is how far the most-grounded source foot point (ankle, toe or toe tip) sits above its own height in the reference frame, capped by any other body point that is within 5 cm of the floor, with a 1.5 cm deadband. Heel-strike and toe-off therefore read as grounded, and a jump reads its real height.
6. 30 fps output, `kind: 'pose'`, linear easing. `beatIndex` comes from `segments`, or 0.
7. Joint limits are **not** clamped. `info.limitViolations` records the fraction of keys more than 1° outside `JOINT_LIMITS`, per joint.

Accuracy on the synthetic test skeleton (our proportions): worst bone-direction error < 3° over 12 random poses; rest pose to within 1°. Visual review of all 77 sheets (`out/mocap/sheets/*.png`, `out/mocap/review/*.png`): poses read naturally, facing is correct, and feet are on the floor.

**Limits:**

- No hand or knee contact IK. Hands placed on the floor can end up below it: 49_02, 8 cm.
- No props. Chair and stool sits sit on air, which Tier 1 reads as "off balance".
- Proportions differ: our arms and legs are not the actor's. Hands that touch the face or hips in the source can miss or intersect slightly.
- Shoulders (clavicles) and fingers are dropped, so a shrug is mostly lost: 113_16 reads as idle, both visually and to Tier 2.
- The head twist uses an axis snap, so it is accurate to about 10°.
- Wrist and ankle twist come from the reference calibration. Extreme plantarflexion (kicks) and source foot flips produce Euler values above 140° in ankles.
- Clips that travel more than 2.5 m are rendered *in place* for the sheets. `src/app/render.ts` frames the whole path and fogs at 9–18 m, so a long walk otherwise renders as an empty frame (see proposals).
- 9-frame sheets of long real clips miss short events. The jump in 143_06 is never airborne in its sheet, which explains its low Tier 2 score.

## Findings summary

### (a) Tier 1 calibration on 77 real clips (7.3 min of motion)

Real motion is the ground truth here, so every single-beat failure is either a retargeting artifact or an over-strict check. Results (full tables are in the Results section below):

- **floor_penetration**, 1/77: **artifact**. In 49_02 the hands go to the floor, but our arms are not the actor's (no hand-contact IK), so the wrists end up 8 cm below the floor. Keep the check.
- **feet_grounded**, 10/77 single beat (18/77 on 1 s windows): **over-strict, the check's reference is wrong.** It compares the *lower ankle* with `standAnkle` = the lower ankle at t = 0.
  - walk_tired starts mid-stride: the lower ankle is 12.8 cm high at t = 0, so the whole walk reads as "sinking −5 cm".
  - In walks, a march and stand-ups, toe-off raises the lower ankle by 3–7 cm while the toes stay planted, which reads as "floating".
  - Only 75_20 (+47 cm) is real, and it is a source foot-flip artifact.
- **foot_sliding**, 0/77 single beat (4/77 windowed, 5–6 cm): OK. Planted slide p90 is 6 cm (stationary beats).
- **limb_through_body** 0/77, **bone_length** 0/77: OK.
- **balance**, 1/77 single beat (143_23 boxing stance, centre of mass 14 cm forward); 8/77 windowed:
  - two chair sits (no chair in our scene)
  - pick-ups and bends: 26_09 is 67 cm backward while reaching to the floor
  - punches
  - the chicken dance

  balanceOut p90 is 0.27 m. The static support-polygon test misfires on dynamic and supported motion.
- **smoothness**, 12/77: **over-strict.** These are real human speeds and accelerations, not pops:
  - wrists 5.1–7.0 m/s in waves, punches, the dance and a walk
  - ankles 7–10 m/s in kicks and walks
  - acceleration up to 253 m/s² at jump landings
  - bone angular rate up to 1512°/s

  Distribution: maxJointSpeed p50 2.5, p90 6.2, max 10.0 m/s; maxAccel p90 110, max 253; maxBoneDeg/s p90 803, max 1512.
- **timing**, 0/77 single beat. On 1 s windows, 36/77 have a "dead" 1 s window, because real motion contains holds ≥ 1 s. The check is only meaningful per planned beat.
  - Bug found and fixed in my selection: dance-short was trimmed to its 10 s idle lead-in, and Tier 1 correctly called it dead.
- **JOINT_LIMITS:**
  - Ankles are outside ±15° y (toe-out) in 50/77 (right) and 33/77 (left) clips; median excess 15–17°.
  - `hips` x (±30) is exceeded in 15/77 clips, up to 75° in deep bows and pick-ups.
  - hip flexion −125 is exceeded in 6–7/77 clips (sits, pick-ups), by up to 60°.
  - wrists slightly; one elbow by 15°.

### (b) Tier 2 prompt recognition (15 clips × 15 prompts, untitled sheets)

- True prompt vs the next clip's prompt: **the true prompt wins 11/15, mean gap 0.37.**
- Top-1 retrieval among 15 prompts: **6/15**, mean rank 2.9.
- Mean P(match): **0.47 for the true prompt vs 0.09 for wrong prompts.**
- Recognised well: walk (0.74), sit and get up (0.90), bow (0.82), pick up (0.78), punch (0.76), raise hand (0.74).
- Missed:
  - shrug, 0.10: retargeting drops the clavicle.
  - call (cupped hands), 0.05, and kick, 0.07: the 9-frame sheet misses the brief event.
  - jumping jacks, 0.05.
  - jump, 0.23: the sheet never shows the airborne moment.
- Title-leak control: the capturer's default title prints the prompt and clip id. With titled sheets, mean P(true) is about the same (0.46 vs 0.47), but **P(wrong) drops from 0.10 to 0.03**: the model reads the title and penalises prompts that disagree with it. The judge pipeline passes titled sheets, so (b) and (c) here use `title: false`.
- `pose_unnatural` on real motion: 0.06–0.20, mean 0.09. That is a useful floor: generated clips at 0.12 are close to real.

### (c) Real vs generated (12 prompts, LLM pipeline and rules baseline)

- **Generated clips score as well as or better than real motion on every judge signal:**

  | signal | real | LLM | rules |
  |---|---|---|---|
  | Tier 2 matches_prompt | 0.37 | 0.55 | 0.46 |
  | Tier 3 adherence | 3.08 | 3.75 | — |
  | Tier 3 expressiveness | 2.42 | 2.92 | — |
  | combined reward | 0.73 | 0.76 | 0.91 |

  compareClips prefers generated 6/12, real 5/12, with 1 tie. Single-order verdicts favour real only 11/24.
- **Motion stats show what the judges do not reward:**

  | stat | real | generated |
  |---|---|---|
  | still fraction | 0.07 | 0.40–0.53 |
  | median limb speed (m/s) | 0.19 | 0.06–0.07 |
  | root travel (m) | 0.79 | 0.03 |
  | duration (s) | 5.4 | 1.9 |

  Generated motion is short, pose-to-pose and holds still; real motion never stops moving (weight shifts, sway, follow-through).

  T3 naturalness is 3/5 for every clip, real or generated: it does not discriminate.

  Generated p95 and max limb speeds are *higher* than real (2.2 vs 1.5 and 4.3 vs 3.0 m/s): linear key-to-key snaps.
- Where real wins in compareClips: tired bow, sad walk, stretch-yawn, pick-up and punch. These are longer, multi-phase actions. Real wins when timing and phrasing carry the meaning.

  Where generated wins: wave, raise hand, shrug, sit-getup, jump and peekaboo. These are iconic, held poses that read in 9 frames.

  The judges reward legibility of the key pose, not realism.
- Tier 1 on generated clips:
  - sit-getup and pick-up (LLM) fail foot_sliding (the feet move with the hips when sitting).
  - the LLM bye, jump and peekaboo clips fail smoothness (> 5 m/s snaps).
  - the rules walk fails feet_grounded.
  - the rules punch fails timing: a dead beat, with no arm motion at all (wrist range 0). That is the only true generator bug Tier 1 found here.
- LLM plan quality:
  - walk_sad plans `march` legs: stiff, not sad.
  - the punch plan is `point_forward/cross_chest`, which reads as pointing.
  - the jump plan uses `jump_tuck`, which reads clearly.

### (d) Pose library vs the nearest real frame (68 poses, 4435 real frames)

Distance is the mean bone-direction angle in the chest frame for arms, the head relative to the chest, the chest relative to the hips, and the legs in the yaw frame. Most poses have a real frame within 10°:

- rest, wave, swing_*, fist_pump, beckon, reach_forward, stand, crouch, step_*, march, twist_*, slump, lean_forward and look_* are all within 2–9°.

The largest gaps are mostly poses absent from the data (kneels at 23°, floor `sit` at 21°). Concrete suggestions where the data does cover the action:

| pose | now | real nearest | suggestion |
|---|---|---|---|
| raise_overhead (both sides, 14–16°) | elbow −8, shoulder [−49, ±69, ∓126] | elbow −22/−27, shoulder [−96, ±50, ∓73] (Bandai raise-hand / wave) | elbow −8 → −20; real overhead arms go up more in front (x −49 → −90) than out to the side |
| arm_out_side (R, 13°) | elbow −1 | elbow −27 | elbow −1 → −15 (straight-locked arms look robotic) |
| hand_to_ear (21°) | shoulder z ∓76, elbow −150 | shoulder [−58, 16, −40], elbow −129 | elbow −150 → −130, abduct less (z ∓76 → ∓50) |
| bow (spine, 10°) | spine 42, chest 12 | spine 15, chest 30 (Bandai tired bow) | spread the flexion: spine 42 → 25, chest 12 → 28 |
| squat (15°) | knee 135, ankle −40 | knee 104 (sit-getup) | knee 135 → 115, ankle −40 → −30 |
| kick_right (14°) | hips 0 | hips x −24 (lean back), support hip +33 | add hips x −15 for counterbalance |
| hand_on_hip (16–20°) | shoulder [84, 39, −77], elbow −105 | [65, 55, −89], elbow −95 | small: x 84 → 70, elbow −105 → −95 |
| lean_back / proud_chest (8–11°) | spine and chest both back | spine −21, chest +9 | real lean-back hinges at the lumbar spine only |

The legs metric is dominated by thigh and shin: foot pitch moves it by only about 1–2°. Treat tiptoe and the ankle values with caution.

## Proposals (outside my scope, not edited)

All the evidence below comes from the Results section.

1. **`src/humanoid/judge/checks.ts` `checkFeetGrounded` and the `standAnkle` setup (line ~422):**
   - Use the lowest heel or toe contact point (`contactPoints`) relative to y = 0, instead of the lower ankle relative to the ankle at t = 0. If that is too much change, at least set `standAnkle = ANKLE_HEIGHT` (0.08), not the t = 0 sample.
   - Fixes 9 of the 10 single-beat false positives: walk_tired is "−5 cm" because t = 0 is mid-stride with the ankle at 0.128; toe-off is "+3–7 cm" in walks, march, curtsey and pick-ups.
   - Planted detection in `checkFootSliding` and `supportPoints` uses the same `standAnkle` and would benefit too.
2. **`LIMITS.maxJointSpeed`: 5 → 10 m/s.** Real max is 9.99 (kick ankle) and p90 is 6.2. Better still, make it per joint: 10 for wrists and ankles, 6 for the rest.
3. **`LIMITS.maxAccel`: 150 → 300 m/s².** Real max is 253, at jump landings.
4. **`LIMITS.maxBoneDegPerSec`: 1080 → 1600.** Real max is 1512 (jump arm swing).
5. **Balance (`LIMITS.balanceMarginM` 0.1 → 0.2):**
   - Also skip samples where the hips are below 0.6 m (seated or crouched: there are no props) and beats that move.
   - Real windowed false positives: 8/77, at 14–67 cm, from sits, pick-ups, punches and a dance. balanceOut p90 is 0.27.
6. **`LIMITS.footSlideM`: 0.05 → 0.07.** Four real windows at 5–6 cm (sit, jump, bend, chicken dance); stationary planted-slide p90 is 6 cm.
7. **`JOINT_LIMITS` in `src/humanoid/skeleton.ts`** (Tier 1 does not enforce these, but the sampler or pose authors may):

   | limit | change | evidence |
   |---|---|---|
   | ankle y | ±15 → ±35 | toe-out is normal; median excess 15–17°, 50/77 clips |
      | `hips` x | ±30 → [−30, 75] | deep bows and pick-ups reach 75° |
   | hip flexion | −125 → −140 | sits and pick-ups |
   | wrist | ±70 → ±80 | 7/77 clips, median excess 6–17° |
8. **Tier 2 / judge input:** render the judge's contact sheet with `title: false`, or with a title that omits the prompt.
   - Evidence: titled sheets drive P(match | wrong prompt) from 0.10 to 0.03 through the prompt printed in the image, which inflates the judge's confidence.
   - For clips longer than about 3 s, consider more frames, or frames chosen at motion extrema: 9 uniform frames miss the airborne frame of a 3.3 s jump and the cupped-hands call.
9. **`src/app/render.ts`:** scale the fog (9–18 m) and the camera with the root-path extent. Clips that travel more than about 3 m (real walks) render as an empty sheet, which is why my sheets show long clips in place.
10. **Generator realism** (the judges don't catch this; motion stats do): add idle micro-motion or settle between holds and ease-in/out instead of linear easing.
    - Generated clips are still 40–53% of the time vs 7% for real, and peak speeds are higher than real because of linear snaps.
    - A cheap Tier 1 signal: flag `stillFrac > 0.5`.

## Spend

| phase | calls | cost |
|---|---|---|
| tier2 matrix | 255 | $0.071 |
| generate | 12 | $0.028 |
| judge (Tier 2 ×36, Tier 3 ×24) | 60 | $0.647 |
| compareClips | 24 | $0.711 |
| **total** | | **$1.457** (estimate was $1.80) |

---

# Results (generated by `scripts/mocap-eval.ts report`)

### (a) Tier 1 on 77 real clips

| check | fail rate (single beat) | fail rate (1 s windows) | failing clips (single beat) |
|---|---|---|---|
| floor_penetration | 1/77 (1%) | 1/77 (1%) | 49_02_jump_hop |
| feet_grounded | 10/77 (13%) | 18/77 (23%) | walk_tired, walk_proud, 113_03_curtsey, 143_30_stretch_yawn, 113_15_sit_chair, 75_20_low_sit, 113_25_walk, 113_09_march, 26_09_bend_pick_up, 143_11_pick_up_box |
| foot_sliding | 0/77 (0%) | 4/77 (5%) |  |
| limb_through_body | 0/77 (0%) | 0/77 (0%) |  |
| balance | 1/77 (1%) | 8/77 (10%) | 143_23_punch |
| bone_length_stability | 0/77 (0%) | 0/77 (0%) |  |
| smoothness | 12/77 (16%) | 12/77 (16%) | bye_childish, kick_normal, walk_happy, dance-short_normal, 143_25_waving, 75_20_low_sit, 143_32_walk, 143_06_jump, 49_02_jump_hop, 143_11_pick_up_box, 143_23_punch, 143_24_kick |
| timing | 0/77 (0%) | 36/77 (47%) |  |

Per-clip maxima of the quantities behind each check (distribution over clips):

| metric | limit | p10 | p50 | p90 | max | clips beyond limit |
|---|---|---|---|---|---|---|
| minJointY | >= -0.02 | 0.08 | 0.08 | 0.08 | 0.08 | 1 |
| groundDev | <= 0.03 | 0 | 0.01 | 0.07 | 0.89 | 24 |
| plantedSlide | <= 0.05 | 0.01 | 0.03 | 0.25 | 0.59 | 24 |
| plantedSlideStationary | <= 0.05 | 0 | 0.01 | 0.06 | 0.22 | 11 |
| penetration | <= 0.04 | 0 | 0 | 0 | 0.01 | 0 |
| balanceOut | <= 0.1 | 0 | 0.02 | 0.27 | 0.67 | 31 |
| maxJointSpeed | <= 5 | 0.76 | 2.51 | 6.35 | 9.99 | 12 |
| maxBoneDegPerSec | <= 1080 | 136.98 | 380.56 | 920.37 | 1512.06 | 4 |
| maxAccel | <= 150 | 6.03 | 22.53 | 113.94 | 253.48 | 4 |
| maxYawDegPerSec | <= 720 | 9.15 | 41.76 | 232.4 | 673.76 | 0 |

Failure details (single beat):

- **bandai_bye_childish**: smoothness: r_wrist pops 21 cm in 33 ms (6.35 m/s > 5) at 33-3273ms (beat 0)
- **bandai_kick_normal**: smoothness: r_ankle pops 24 cm in 33 ms (7.19 m/s > 5) at 1833-2233ms (beat 0) (+2 more: r_wrist pops 18 cm in 33 ms (5.52 m/s > 5) at 2300-2533ms (beat 0); r_elbow pops 17
- **bandai_walk_tired**: feet_grounded: legs: both feet sinking (-5 cm vs standing ankle height) at 233-5533ms (beat 0, not an airborne pose)
- **bandai_walk_happy**: smoothness: l_wrist pops 17 cm in 33 ms (5.11 m/s > 5) at 1500-1533ms (beat 0)
- **bandai_walk_proud**: feet_grounded: legs: both feet floating (+5 cm vs standing ankle height) at 500-6000ms (beat 0, not an airborne pose)
- **bandai_dance-short_normal**: smoothness: r_wrist pops 23 cm in 33 ms (6.95 m/s > 5) at 967-6200ms (beat 0) (+1 more: bone l_elbow->l_wrist snaps 43° in 33 ms at 1967-7033ms (beat 0))
- **cmu_113_03_curtsey**: feet_grounded: legs: both feet floating (+5 cm vs standing ankle height) at 1100-1933ms (beat 0, not an airborne pose)
- **cmu_143_30_stretch_yawn**: feet_grounded: legs: both feet floating (+3 cm vs standing ankle height) at 66-66ms (beat 0, not an airborne pose)
- **cmu_143_25_waving**: smoothness: r_wrist pops 21 cm in 33 ms (6.38 m/s > 5) at 3280-3545ms (beat 0) (+1 more: l_wrist pops 19 cm in 33 ms (5.62 m/s > 5) at 3346-3545ms (beat 0))
- **cmu_113_15_sit_chair**: feet_grounded: legs: both feet floating (+3 cm vs standing ankle height) at 7766-7866ms (beat 0, not an airborne pose)
- **cmu_75_20_low_sit**: feet_grounded: legs: both feet floating (+47 cm vs standing ankle height) at 1333-3000ms (beat 0, not an airborne pose) / smoothness: r_ankle pops 20 cm in 33 ms (6.16 m/s > 5) at 1300-3067ms (beat 0) (+12 more: l_ankle pops 20 cm in 33 ms (6.07 m/s > 5) at 1300-3067ms (beat 0); r_hip jerks (a
- **cmu_113_25_walk**: feet_grounded: legs: both feet floating (+5 cm vs standing ankle height) at 600-2700ms (beat 0, not an airborne pose)
- **cmu_143_32_walk**: smoothness: l_ankle pops 24 cm in 33 ms (7.3 m/s > 5) at 531-6102ms (beat 0) (+3 more: r_ankle pops 23 cm in 33 ms (7.09 m/s > 5) at 829-5870ms (beat 0); r_knee pops 20 cm 
- **cmu_113_09_march**: feet_grounded: legs: both feet floating (+7 cm vs standing ankle height) at 564-7270ms (beat 0, not an airborne pose)
- **cmu_143_06_jump**: smoothness: l_wrist jerks (accel 253 m/s² > 150) at 1353-1980ms (beat 0) (+3 more: r_wrist jerks (accel 233 m/s² > 150) at 1914-1980ms (beat 0); r_elbow jerks (accel 223 m/
- **cmu_49_02_jump_hop**: floor_penetration: r_wrist is 8 cm below the floor at 4515-7270ms (beat 0) (+1 more: l_wrist is 8 cm below the floor at 4515-7270ms (beat 0)) / smoothness: l_knee jerks (accel 248 m/s² > 150) at 6506-6573ms (beat 0) (+1 more: l_wrist pops 17 cm in 33 ms (5.12 m/s > 5) at 4946-4946ms (beat 0))
- **cmu_26_09_bend_pick_up**: feet_grounded: legs: both feet floating (+4 cm vs standing ankle height) at 1567-2867ms (beat 0, not an airborne pose)
- **cmu_143_11_pick_up_box**: feet_grounded: legs: both feet floating (+7 cm vs standing ankle height) at 994-4606ms (beat 0, not an airborne pose) / smoothness: r_ankle pops 24 cm in 33 ms (7.4 m/s > 5) at 1392-3744ms (beat 0) (+3 more: l_ankle pops 24 cm in 33 ms (7.17 m/s > 5) at 1127-3512ms (beat 0); r_knee pops 19 c
- **cmu_143_23_punch**: balance: center of mass 14 cm forward outside the support area at 1891-5108ms (beat 0) / smoothness: l_wrist pops 22 cm in 33 ms (6.7 m/s > 5) at 1824-4976ms (beat 0) (+3 more: r_elbow pops 20 cm in 33 ms (6.2 m/s > 5) at 2554-5739ms (beat 0); l_elbow pops 21 c
- **cmu_143_24_kick**: smoothness: r_ankle pops 33 cm in 33 ms (9.99 m/s > 5) at 3984-5411ms (beat 0) (+3 more: l_knee pops 28 cm in 34 ms (8.27 m/s > 5) at 2224-2390ms (beat 0); l_ankle pops 26 

### Joint limits vs real motion

| joint | limits [x],[y],[z] | clips with >5% keys outside | median worst excess (deg) | max excess |
|---|---|---|---|---|
| l_ankle | [[-40,50],[-15,15],[-20,20]] | 1/1 | 155 | 155 |
| chest | [[-25,35],[-35,35],[-20,20]] | 0/1 | 9 | 9 |
| r_ankle | [[-40,50],[-15,15],[-20,20]] | 1/1 | 152 | 152 |
| r_elbow | [[-150,0],[0,0],[0,0]] | 0/1 | 14 | 14 |
| r_hip | [[-125,40],[-40,40],[-50,20]] | 1/1 | 12 | 12 |
| neck | [[-40,45],[-50,50],[-30,30]] | 1/1 | 9 | 9 |
| hips | [[-30,30],[-45,45],[-20,20]] | 0/1 | 2 | 2 |

### (d) Pose library vs nearest real frame (4435 frames)

| part | pose | nearest dist (deg) | nearest real frame | library joints | nearest real joints |
|---|---|---|---|---|---|
| legs | kneel_left | 23.03 | cmu_143_24_kick @1200ms | {"hips":[0,0,0],"l_hip":[5,0,0],"l_knee":[95,0,0],"l_ankle":[40,0,0],"r_hip":[-88,0,0],"r_knee":[88,0,0],"r_ankle":[0,0,0]} | {"hips":[-4,3,2],"l_hip":[4,8,3],"l_knee":[92,0,0],"l_ankle":[15,8,-12],"r_hip":[-17,5,8],"r_knee":[41,0,0],"r_ankle":[-17,-21,4]} |
| legs | kneel_right | 22.67 | cmu_142_08_walk_happy @3600ms | {"hips":[0,0,0],"l_hip":[-88,0,0],"l_knee":[88,0,0],"l_ankle":[0,0,0],"r_hip":[5,0,0],"r_knee":[95,0,0],"r_ankle":[40,0,0]} | {"hips":[-5,-3,-1],"l_hip":[-28,9,2],"l_knee":[37,0,0],"l_ankle":[-22,2,2],"r_hip":[17,-5,0],"r_knee":[49,0,0],"r_ankle":[38,-11,8]} |
| legs | sit | 21.35 | cmu_75_20_low_sit @1800ms | {"hips":[0,0,0],"l_hip":[-90,0,6],"l_knee":[10,0,0],"l_ankle":[0,0,-6],"r_hip":[-90,0,-6],"r_knee":[10,0,0],"r_ankle":[0,0,6]} | {"hips":[-11,4,-1],"l_hip":[-122,6,12],"l_knee":[47,0,0],"l_ankle":[-149,-11,-178],"r_hip":[-122,-6,-21],"r_knee":[43,0,0],"r_ankle":[-141,-8,-160]} |
| right_arm | hand_to_ear | 21.26 | cmu_77_09_duck @3200ms | {"r_shoulder":[-78,-16,-76],"r_elbow":[-150,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[-58,16,-40],"r_elbow":[-129,0,0],"r_wrist":[-20,4,-9]} |
| left_arm | hand_to_ear | 21.16 | cmu_13_29_jumping_jacks @4000ms | {"l_shoulder":[-78,16,76],"l_elbow":[-150,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-49,-5,71],"l_elbow":[-116,0,0],"l_wrist":[19,1,8]} |
| right_arm | hand_on_hip | 20.28 | bandai_bow_normal @800ms | {"r_shoulder":[84,39,-77],"r_elbow":[-105,0,0],"r_wrist":[0,0,-20]} | {"r_shoulder":[65,55,-89],"r_elbow":[-95,0,0],"r_wrist":[-8,0,0]} |
| head | look_left | 15.87 | cmu_26_09_bend_pick_up @6100ms | {"neck":[0,30,0],"head":[0,35,0]} | {"neck":[12,18,-3],"head":[6,36,-13]} |
| right_arm | clap | 14.99 | bandai_dance-short_normal @1400ms | {"r_shoulder":[-52,54,0],"r_elbow":[-63,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[-18,72,-36],"r_elbow":[-80,0,0],"r_wrist":[0,0,0]} |
| legs | squat | 14.87 | cmu_143_18_sit_getup @4000ms | {"hips":[18,0,0],"l_hip":[-105,0,8],"l_knee":[135,0,0],"l_ankle":[-40,0,-8],"r_hip":[-105,0,-8],"r_knee":[135,0,0],"r_ankle":[-40,0,8]} | {"hips":[16,-3,1],"l_hip":[-102,1,6],"l_knee":[104,0,0],"l_ankle":[-9,6,-6],"r_hip":[-103,-1,1],"r_knee":[104,0,0],"r_ankle":[-7,-17,3]} |
| left_arm | hand_on_hip | 14.86 | bandai_dance-short_normal @2700ms | {"l_shoulder":[84,-39,77],"l_elbow":[-105,0,0],"l_wrist":[0,0,20]} | {"l_shoulder":[70,-26,64],"l_elbow":[-101,0,0],"l_wrist":[-11,0,0]} |
| right_arm | salute | 14.28 | cmu_77_09_duck @5600ms | {"r_shoulder":[-66,21,-57],"r_elbow":[-131,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[-83,23,-50],"r_elbow":[-135,0,0],"r_wrist":[-15,2,-5]} |
| left_arm | raise_overhead | 14.06 | bandai_wave-left-hand_normal @4300ms | {"l_shoulder":[-49,-69,126],"l_elbow":[-8,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-96,-50,74],"l_elbow":[-27,0,0],"l_wrist":[4,0,0]} |
| legs | kick_right | 13.95 | cmu_143_24_kick @5100ms | {"hips":[0,0,0],"l_hip":[0,0,1],"l_knee":[6,0,0],"l_ankle":[-6,0,-1],"r_hip":[-78,0,0],"r_knee":[8,0,0],"r_ankle":[25,0,0]} | {"hips":[-24,4,-12],"l_hip":[33,1,8],"l_knee":[0,0,0],"l_ankle":[9,-1,-10],"r_hip":[-55,22,6],"r_knee":[32,0,0],"r_ankle":[-10,-29,5]} |
| right_arm | cover_face | 13.94 | cmu_143_33_peekaboo @3000ms | {"r_shoulder":[-68,29,3],"r_elbow":[-128,0,0],"r_wrist":[-20,0,0]} | {"r_shoulder":[-53,44,11],"r_elbow":[-134,0,0],"r_wrist":[2,-3,-27]} |
| left_arm | cross_chest | 13.5 | bandai_kick_normal @2000ms | {"l_shoulder":[-4,-77,27],"l_elbow":[-103,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-9,-71,46],"l_elbow":[-102,0,0],"l_wrist":[1,0,0]} |
| right_arm | arm_out_side | 12.91 | bandai_byebye_tired @700ms | {"r_shoulder":[-90,2,-90],"r_elbow":[-1,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[-77,1,-90],"r_elbow":[-27,0,0],"r_wrist":[-9,0,0]} |
| left_arm | point_forward | 11.62 | bandai_byebye_happy @3900ms | {"l_shoulder":[-95,0,-3],"l_elbow":[-1,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-68,-58,18],"l_elbow":[-12,0,0],"l_wrist":[-17,0,0]} |
| spine | side_bend_right | 11.6 | bandai_kick_normal @2000ms | {"spine":[0,0,12],"chest":[0,0,14]} | {"spine":[0,5,6],"chest":[-1,5,13]} |
| legs | jump_tuck | 10.99 | cmu_143_19_sit_stool @2300ms | {"hips":[0,0,0],"l_hip":[-75,0,6],"l_knee":[110,0,0],"l_ankle":[20,0,-6],"r_hip":[-75,0,-6],"r_knee":[110,0,0],"r_ankle":[20,0,6]} | {"hips":[-17,-2,-1],"l_hip":[-57,13,16],"l_knee":[107,0,0],"l_ankle":[24,5,-9],"r_hip":[-57,-13,-3],"r_knee":[105,0,0],"r_ankle":[39,-13,18]} |
| legs | lunge_left | 10.96 | cmu_113_09_march @7300ms | {"hips":[0,0,0],"l_hip":[-60,0,4],"l_knee":[62,0,0],"l_ankle":[-2,0,-4],"r_hip":[40,0,-4],"r_knee":[5,0,0],"r_ankle":[-40,0,4]} | {"hips":[7,-4,0],"l_hip":[-43,-1,1],"l_knee":[44,0,0],"l_ankle":[-17,-5,-2],"r_hip":[15,8,-4],"r_knee":[23,0,0],"r_ankle":[3,26,-13]} |
| legs | lunge_right | 10.71 | cmu_142_08_walk_happy @3000ms | {"hips":[0,0,0],"l_hip":[40,0,4],"l_knee":[5,0,0],"l_ankle":[-40,0,-4],"r_hip":[-60,0,-4],"r_knee":[62,0,0],"r_ankle":[-2,0,4]} | {"hips":[-3,4,1],"l_hip":[30,9,-3],"l_knee":[18,0,0],"l_ankle":[-7,1,2],"r_hip":[-38,4,2],"r_knee":[43,0,0],"r_ankle":[21,-5,1]} |
| spine | lean_back | 10.57 | bandai_dance-short_normal @2800ms | {"spine":[-12,0,0],"chest":[-10,0,0]} | {"spine":[-21,4,-15],"chest":[4,5,11]} |
| right_arm | shrug | 10.47 | bandai_bye_normal @400ms | {"r_shoulder":[-16,-48,-17],"r_elbow":[-86,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[-35,-49,-35],"r_elbow":[-82,0,0],"r_wrist":[-25,1,-9]} |
| left_arm | wave | 10.41 | cmu_13_29_jumping_jacks @2700ms | {"l_shoulder":[-90,-17,83],"l_elbow":[-65,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-82,-24,80],"l_elbow":[-66,0,0],"l_wrist":[38,-1,-8]} |
| spine | bow | 10.34 | bandai_bow_tired @3000ms | {"spine":[42,0,0],"chest":[12,0,0]} | {"spine":[15,1,1],"chest":[30,3,3]} |
| right_arm | raise_overhead | 10.17 | bandai_dance-short_normal @3000ms | {"r_shoulder":[-49,69,-126],"r_elbow":[-8,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[13,3,-167],"r_elbow":[0,0,0],"r_wrist":[-16,0,0]} |
| left_arm | arm_out_side | 9.77 | bandai_punch_normal @3800ms | {"l_shoulder":[-90,-2,90],"l_elbow":[-1,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-8,1,84],"l_elbow":[-6,0,0],"l_wrist":[-19,0,0]} |
| spine | side_bend_left | 9.76 | bandai_bye_childish @2100ms | {"spine":[0,0,-12],"chest":[0,0,-14]} | {"spine":[1,-2,-6],"chest":[3,-2,-12]} |
| left_arm | cover_face | 9.4 | cmu_143_33_peekaboo @3000ms | {"l_shoulder":[-68,-29,-3],"l_elbow":[-128,0,0],"l_wrist":[-20,0,0]} | {"l_shoulder":[-55,-40,-2],"l_elbow":[-134,0,0],"l_wrist":[19,0,21]} |
| head | tilt_left | 9.22 | cmu_113_16_shrug @5400ms | {"neck":[0,0,-10],"head":[0,0,-18]} | {"neck":[-7,-9,-18],"head":[-2,12,-2]} |
| right_arm | beckon | 8.98 | cmu_77_09_duck @700ms | {"r_shoulder":[-18,-2,-7],"r_elbow":[-81,0,0],"r_wrist":[-20,0,0]} | {"r_shoulder":[-13,5,-9],"r_elbow":[-73,0,0],"r_wrist":[-1,-1,2]} |
| left_arm | shrug | 8.78 | bandai_byebye_normal @2100ms | {"l_shoulder":[-16,48,17],"l_elbow":[-86,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-21,55,30],"l_elbow":[-88,0,0],"l_wrist":[4,2,43]} |
| right_arm | point_forward | 8.69 | bandai_byebye_happy @3100ms | {"r_shoulder":[-95,0,3],"r_elbow":[-1,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[-95,7,-6],"r_elbow":[-3,0,0],"r_wrist":[2,0,0]} |
| right_arm | cross_chest | 8.27 | cmu_113_02_bow @900ms | {"r_shoulder":[-4,77,-27],"r_elbow":[-103,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[-4,71,-37],"r_elbow":[-101,0,0],"r_wrist":[-4,-4,-25]} |
| spine | proud_chest | 8.21 | bandai_guide_normal @1500ms | {"spine":[-5,0,0],"chest":[-14,0,0]} | {"spine":[-21,1,3],"chest":[9,1,1]} |
| left_arm | salute | 8.15 | cmu_77_09_duck @6500ms | {"l_shoulder":[-66,-21,57],"l_elbow":[-131,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-59,-32,52],"l_elbow":[-132,0,0],"l_wrist":[-58,5,18]} |
| left_arm | clap | 7.82 | bandai_dance-short_normal @1100ms | {"l_shoulder":[-52,-54,0],"l_elbow":[-63,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-52,-45,4],"l_elbow":[-59,0,0],"l_wrist":[4,0,0]} |
| legs | march | 7.24 | bandai_dance-short_normal @1300ms | {"hips":[0,0,0],"l_hip":[-55,0,0],"l_knee":[80,0,0],"l_ankle":[-25,0,0],"r_hip":[0,0,0],"r_knee":[3,0,0],"r_ankle":[-3,0,0]} | {"hips":[-5,-3,-1],"l_hip":[-48,-8,-5],"l_knee":[74,0,0],"l_ankle":[29,42,-26],"r_hip":[-5,1,4],"r_knee":[18,0,0],"r_ankle":[9,-11,-1]} |
| left_arm | reach_forward | 7.07 | bandai_bow_tired @2100ms | {"l_shoulder":[-60,-11,4],"l_elbow":[-7,0,0],"l_wrist":[-25,0,0]} | {"l_shoulder":[-46,-46,14],"l_elbow":[-18,0,0],"l_wrist":[-2,0,0]} |
| right_arm | reach_forward | 6.69 | cmu_69_70_squat_pick_up @7600ms | {"r_shoulder":[-60,11,-4],"r_elbow":[-7,0,0],"r_wrist":[-25,0,0]} | {"r_shoulder":[-48,11,-6],"r_elbow":[-20,0,0],"r_wrist":[-25,-2,-8]} |
| legs | stand_wide | 6.53 | bandai_dance-short_normal @1800ms | {"hips":[0,0,0],"l_hip":[0,0,11],"l_knee":[3,0,0],"l_ankle":[-3,0,-11],"r_hip":[0,0,-11],"r_knee":[3,0,0],"r_ankle":[-3,0,11]} | {"hips":[1,-5,-4],"l_hip":[2,-9,16],"l_knee":[2,0,0],"l_ankle":[-9,-7,-13],"r_hip":[-22,-13,-6],"r_knee":[25,0,0],"r_ankle":[13,-49,7]} |
| right_arm | fist_pump | 6.46 | bandai_wave-right-hand_normal @500ms | {"r_shoulder":[-101,42,-65],"r_elbow":[-48,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[-91,42,-70],"r_elbow":[-43,0,0],"r_wrist":[15,0,0]} |
| left_arm | beckon | 6.3 | cmu_113_09_march @3800ms | {"l_shoulder":[-18,2,7],"l_elbow":[-81,0,0],"l_wrist":[-20,0,0]} | {"l_shoulder":[-17,4,6],"l_elbow":[-93,0,0],"l_wrist":[1,-1,-4]} |
| left_arm | fist_pump | 6.29 | bandai_wave-left-hand_normal @2400ms | {"l_shoulder":[-101,-42,65],"l_elbow":[-48,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-86,-47,82],"l_elbow":[-42,0,0],"l_wrist":[6,0,0]} |
| spine | twist_left | 5.95 | cmu_13_29_jumping_jacks @4800ms | {"spine":[0,15,0],"chest":[0,22,0]} | {"spine":[2,17,-2],"chest":[2,17,-2]} |
| left_arm | swing_back | 5.93 | cmu_142_08_walk_happy @3500ms | {"l_shoulder":[29,-3,6],"l_elbow":[-17,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[24,40,0],"l_elbow":[-14,0,0],"l_wrist":[-8,-1,4]} |
| legs | crouch | 5.2 | cmu_143_34_chicken_dance @500ms | {"hips":[12,0,0],"l_hip":[-55,0,5],"l_knee":[80,0,0],"l_ankle":[-37,0,-5],"r_hip":[-55,0,-5],"r_knee":[80,0,0],"r_ankle":[-37,0,5]} | {"hips":[16,-2,-4],"l_hip":[-53,-5,8],"l_knee":[70,0,0],"l_ankle":[-26,15,-5],"r_hip":[-54,-3,1],"r_knee":[71,0,0],"r_ankle":[-20,-24,1]} |
| left_arm | swing_forward | 4.94 | cmu_143_18_sit_getup @4900ms | {"l_shoulder":[-42,3,5],"l_elbow":[-29,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[-35,3,7],"l_elbow":[-33,0,0],"l_wrist":[2,0,8]} |
| legs | step_left_forward | 4.91 | bandai_walk-left_normal @1300ms | {"hips":[0,0,0],"l_hip":[-26,0,0],"l_knee":[12,0,0],"l_ankle":[14,0,0],"r_hip":[14,0,0],"r_knee":[6,0,0],"r_ankle":[-8,0,0]} | {"hips":[1,5,0],"l_hip":[-23,8,2],"l_knee":[3,0,0],"l_ankle":[-16,5,7],"r_hip":[5,1,5],"r_knee":[16,0,0],"r_ankle":[0,-12,-10]} |
| head | look_right | 4.68 | cmu_111_17_pick_up @400ms | {"neck":[0,-30,0],"head":[0,-35,0]} | {"neck":[-8,-39,-3],"head":[9,-25,2]} |
| right_arm | swing_forward | 4.14 | cmu_69_70_squat_pick_up @7800ms | {"r_shoulder":[-42,-3,-5],"r_elbow":[-29,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[-41,11,-5],"r_elbow":[-33,0,0],"r_wrist":[-9,-3,-11]} |
| legs | step_right_forward | 4.11 | bandai_walk_normal @4000ms | {"hips":[0,0,0],"l_hip":[14,0,0],"l_knee":[6,0,0],"l_ankle":[-8,0,0],"r_hip":[-26,0,0],"r_knee":[12,0,0],"r_ankle":[14,0,0]} | {"hips":[0,4,3],"l_hip":[6,-6,-5],"l_knee":[17,0,0],"l_ankle":[9,-4,1],"r_hip":[-23,-5,-4],"r_knee":[6,0,0],"r_ankle":[-9,-18,-3]} |
| legs | tiptoe | 4.02 | bandai_call_normal @4300ms | {"hips":[0,0,0],"l_hip":[0,0,2],"l_knee":[0,0,0],"l_ankle":[38,0,-2],"r_hip":[0,0,-2],"r_knee":[0,0,0],"r_ankle":[38,0,2]} | {"hips":[0,-1,0],"l_hip":[-3,10,0],"l_knee":[4,0,0],"l_ankle":[-1,14,1],"r_hip":[1,2,4],"r_knee":[5,0,0],"r_ankle":[-7,-15,-3]} |
| head | look_up | 3.97 | bandai_dance-short_normal @2300ms | {"neck":[-15,0,0],"head":[-25,0,0]} | {"neck":[-35,-3,-1],"head":[-8,5,0]} |
| head | tilt_right | 3.8 | bandai_byebye_normal @2700ms | {"neck":[0,0,10],"head":[0,0,18]} | {"neck":[6,1,14],"head":[-5,-3,12]} |
| legs | stand | 3.69 | bandai_call_normal @4300ms | {"hips":[0,0,0],"l_hip":[0,0,2],"l_knee":[2,0,0],"l_ankle":[-2,0,-2],"r_hip":[0,0,-2],"r_knee":[2,0,0],"r_ankle":[-2,0,2]} | {"hips":[0,-1,0],"l_hip":[-3,10,0],"l_knee":[4,0,0],"l_ankle":[-1,14,1],"r_hip":[1,2,4],"r_knee":[5,0,0],"r_ankle":[-7,-15,-3]} |
| right_arm | rest | 3.65 | bandai_walk_sad @3900ms | {"r_shoulder":[3,10,-8],"r_elbow":[-9,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[5,11,-11],"r_elbow":[-11,0,0],"r_wrist":[-2,0,0]} |
| spine | twist_right | 3.39 | cmu_13_29_jumping_jacks @6900ms | {"spine":[0,-15,0],"chest":[0,-22,0]} | {"spine":[1,-20,1],"chest":[1,-20,0]} |
| head | look_down | 3.35 | bandai_wave-both-hands_exhausted @1100ms | {"neck":[14,0,0],"head":[22,0,0]} | {"neck":[38,-3,-2],"head":[-2,0,0]} |
| right_arm | swing_back | 3.09 | cmu_49_02_jump_hop @6600ms | {"r_shoulder":[29,3,-6],"r_elbow":[-17,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[32,6,-6],"r_elbow":[-23,0,0],"r_wrist":[-30,-6,10]} |
| right_arm | wave | 3.05 | bandai_bye_tired @5900ms | {"r_shoulder":[-90,17,-83],"r_elbow":[-65,0,0],"r_wrist":[0,0,0]} | {"r_shoulder":[-87,15,-89],"r_elbow":[-67,0,0],"r_wrist":[-7,0,0]} |
| head | nod | 1.72 | bandai_walk_tired @2900ms | {"neck":[5,0,0],"head":[5,0,0]} | {"neck":[12,-2,1],"head":[-2,1,-1]} |
| left_arm | rest | 1.25 | bandai_bow_childish @0ms | {"l_shoulder":[3,-10,8],"l_elbow":[-9,0,0],"l_wrist":[0,0,0]} | {"l_shoulder":[1,-15,8],"l_elbow":[-8,0,0],"l_wrist":[0,0,0]} |
| spine | slump | 0.8 | bandai_byebye_tired @9500ms | {"spine":[5,0,0],"chest":[20,0,0]} | {"spine":[9,0,0],"chest":[17,0,0]} |
| head | neutral | 0.69 | bandai_bow_sad @3600ms | {"neck":[0,0,0],"head":[0,0,0]} | {"neck":[14,-1,0],"head":[-15,0,1]} |
| head | shake | 0.69 | bandai_bow_sad @3600ms | {"neck":[0,0,0],"head":[0,0,0]} | {"neck":[14,-1,0],"head":[-15,0,1]} |
| spine | lean_forward | 0.54 | bandai_bow_tired @1500ms | {"spine":[14,0,0],"chest":[10,0,0]} | {"spine":[8,0,0],"chest":[16,0,0]} |
| spine | upright | 0.42 | cmu_113_09_march @6400ms | {"spine":[0,0,0],"chest":[0,0,0]} | {"spine":[0,0,0],"chest":[0,0,0]} |

### (b) Tier 2 matches_prompt retrieval

| clip | P(match | true prompt) | P(match | next clip prompt) | mean P over 14 wrong prompts | max wrong | rank of true prompt (of 15) | pose_unnatural | off_balance | limb_through_body |
|---|---|---|---|---|---|---|---|---|
| bandai_bye_happy | 0.57 | 0.06 | 0.11 | 0.88 | 2 | 0.06 | 0.02 | 0.05 |
| bandai_bow_tired | 0.82 | 0 | 0.05 | 0.27 | 1 | 0.08 | 0.06 | 0.05 |
| bandai_wave-both-hands_normal | 0.36 | 0.51 | 0.14 | 0.7 | 3 | 0.07 | 0.02 | 0.04 |
| bandai_raise-up-right-hand_normal | 0.74 | 0.05 | 0.07 | 0.46 | 1 | 0.07 | 0.01 | 0.05 |
| bandai_walk_sad | 0.74 | 0 | 0 | 0.02 | 1 | 0.09 | 0.05 | 0.02 |
| cmu_113_16_shrug | 0.1 | 0.05 | 0.02 | 0.16 | 2 | 0.06 | 0.05 | 0.08 |
| cmu_113_23_stretch_yawn | 0.61 | 0 | 0.14 | 0.69 | 2 | 0.09 | 0.05 | 0.05 |
| cmu_143_18_sit_getup | 0.9 | 0 | 0.05 | 0.32 | 1 | 0.13 | 0.06 | 0.04 |
| cmu_143_06_jump | 0.23 | 0.05 | 0.09 | 0.35 | 3 | 0.1 | 0.1 | 0.05 |
| cmu_111_17_pick_up | 0.78 | 0 | 0.07 | 0.63 | 1 | 0.09 | 0.06 | 0.03 |
| cmu_143_23_punch | 0.76 | 0.01 | 0.15 | 0.65 | 1 | 0.08 | 0.05 | 0.07 |
| cmu_143_33_peekaboo | 0.27 | 0.53 | 0.2 | 0.53 | 6 | 0.06 | 0.04 | 0.08 |
| bandai_call_normal | 0.05 | 0 | 0.16 | 0.61 | 7 | 0.09 | 0.09 | 0.03 |
| cmu_13_29_jumping_jacks | 0.05 | 0.05 | 0.1 | 0.41 | 6 | 0.2 | 0.07 | 0.02 |
| bandai_kick_normal | 0.07 | 0.21 | 0.08 | 0.21 | 7 | 0.16 | 0.12 | 0.05 |

Title-leak control (15 clips; titled sheet prints the true prompt and clip id): mean P(match | true) titled 0.46 vs untitled 0.47; mean P(match | wrong) titled 0.03 vs untitled 0.1.

True vs next-clip prompt: true wins 11/15; mean gap 0.37. Top-1 retrieval among 15 prompts: 6/15; mean rank 2.93. Mean P(true) 0.47 vs mean P(wrong) 0.09.

### (c) Real vs generated

| clip | kind | dur (s) | Tier 1 fails | T2 matches_prompt | T2 pose_unnatural | T2 goodness (fixed) | T3 adh/nat/wgt/tim/exp | reward |
|---|---|---|---|---|---|---|---|---|
| bandai_bye_happy | real | 7.4 | - | 0.32 | 0.05 | 0.81 | 2/3/4/2/2 | 0.72 |
| bandai_bye_happy | llm | 1.59 | smoothness | 0.42 | 0.05 | 0.84 | 4/3/5/3/3 | 0.78 |
| bandai_bye_happy | rules | 1.71 | smoothness | 0.58 | 0.05 | 0.88 | - | 0.88 |
| bandai_bow_tired | real | 5.47 | - | 0.63 | 0.12 | 0.78 | 4/3/3/3/3 | 0.78 |
| bandai_bow_tired | llm | 1.95 | - | 0.58 | 0.17 | 0.82 | 4/3/3/3/4 | 0.81 |
| bandai_bow_tired | rules | 1.95 | - | 0.69 | 0.12 | 0.87 | - | 0.96 |
| bandai_wave-both-hands_normal | real | 6.67 | - | 0.16 | 0.09 | 0.76 | 3/3/4/3/2 | 0.75 |
| bandai_wave-both-hands_normal | llm | 1.84 | - | 0.67 | 0.05 | 0.91 | 4/3/4/3/2 | 0.8 |
| bandai_wave-both-hands_normal | rules | 1.84 | - | 0.44 | 0.05 | 0.85 | - | 0.96 |
| bandai_raise-up-right-hand_normal | real | 1.93 | - | 0.72 | 0.07 | 0.89 | 5/3/4/3/3 | 0.84 |
| bandai_raise-up-right-hand_normal | llm | 1.6 | - | 0.86 | 0.05 | 0.94 | 5/3/4/3/2 | 0.83 |
| bandai_raise-up-right-hand_normal | rules | 1.6 | - | 0.89 | 0.05 | 0.95 | - | 0.99 |
| bandai_walk_sad | real | 6 | - | 0.38 | 0.1 | 0.81 | 3/3/3/3/2 | 0.74 |
| bandai_walk_sad | llm | 2.95 | - | 0.22 | 0.18 | 0.74 | 4/3/3/3/4 | 0.79 |
| bandai_walk_sad | rules | 1.95 | feet_grounded | 0.73 | 0.1 | 0.89 | - | 0.88 |
| cmu_113_16_shrug | real | 5.8 | - | 0.05 | 0.05 | 0.72 | 2/3/4/2/2 | 0.71 |
| cmu_113_16_shrug | llm | 1.6 | - | 0.5 | 0.09 | 0.84 | 3/3/5/2/3 | 0.78 |
| cmu_113_16_shrug | rules | 1.6 | - | 0.36 | 0.05 | 0.83 | - | 0.95 |
| cmu_113_23_stretch_yawn | real | 7.97 | - | 0.27 | 0.1 | 0.77 | 3/3/4/3/3 | 0.77 |
| cmu_113_23_stretch_yawn | llm | 1.95 | - | 0.48 | 0.13 | 0.82 | 4/3/4/3/4 | 0.83 |
| cmu_113_23_stretch_yawn | rules | 1.95 | - | 0.28 | 0.38 | 0.71 | - | 0.9 |
| cmu_143_18_sit_getup | real | 6.23 | - | 0.71 | 0.14 | 0.88 | 3/3/2/2/2 | 0.72 |
| cmu_143_18_sit_getup | llm | 3.33 | foot_sliding | 0.92 | 0.39 | 0.86 | 4/3/2/3/3 | 0.73 |
| cmu_143_18_sit_getup | rules | 3.33 | foot_sliding | 0.95 | 0.08 | 0.95 | - | 0.91 |
| cmu_143_06_jump | real | 3.27 | smoothness | 0.09 | 0.1 | 0.72 | 2/3/2/2/2 | 0.61 |
| cmu_143_06_jump | llm | 1.23 | smoothness | 0.83 | 0.11 | 0.91 | 4/3/4/3/2 | 0.76 |
| cmu_143_06_jump | rules | 1.23 | smoothness | 0.35 | 0.11 | 0.8 | - | 0.86 |
| cmu_111_17_pick_up | real | 4.67 | - | 0.62 | 0.11 | 0.86 | 4/3/3/3/3 | 0.79 |
| cmu_111_17_pick_up | llm | 1.65 | foot_sliding | 0.5 | 0.12 | 0.82 | 3/3/3/2/3 | 0.69 |
| cmu_111_17_pick_up | rules | 1.6 | - | 0.05 | 0.09 | 0.72 | - | 0.87 |
| cmu_143_23_punch | real | 6.77 | balance, smoothness | 0.29 | 0.09 | 0.78 | 3/3/3/2/2 | 0.62 |
| cmu_143_23_punch | llm | 0.97 | foot_sliding, smoothness | 0.09 | 0.07 | 0.75 | 2/3/3/2/2 | 0.6 |
| cmu_143_23_punch | rules | 1.6 | timing | 0 | 0 | 0.75 | - | 0.78 |
| cmu_143_33_peekaboo | real | 3 | - | 0.17 | 0.08 | 0.73 | 3/3/4/2/3 | 0.75 |
| cmu_143_33_peekaboo | llm | 2.56 | smoothness | 0.47 | 0.07 | 0.84 | 4/3/4/3/3 | 0.76 |
| cmu_143_33_peekaboo | rules | 2.45 | - | 0.25 | 0.06 | 0.78 | - | 0.94 |

Means:

| metric | real | llm | rules |
|---|---|---|---|
| Tier 1 checks failed (count) | 0.25 | 0.58 | 0.42 |
| T2 matches_prompt | 0.37 | 0.55 | 0.46 |
| T2 pose_unnatural | 0.09 | 0.12 | 0.1 |
| T2 off_balance | 0.05 | 0.05 | 0.03 |
| T3 prompt_adherence | 3.08 | 3.75 | - |
| T3 naturalness | 3 | 3 | - |
| T3 weight_and_balance | 3.33 | 3.67 | - |
| T3 timing_and_spacing | 2.5 | 2.75 | - |
| T3 expressiveness | 2.42 | 2.92 | - |
| combined reward | 0.73 | 0.76 | 0.91 |
| duration (s) | 5.43 | 1.94 | 1.9 |
| limb speed p50 (m/s, root-relative) | 0.19 | 0.07 | 0.06 |
| limb speed p95 | 1.54 | 2.23 | 1.71 |
| limb speed max | 3.02 | 4.29 | 4.11 |
| still fraction (all joints < 0.1 m/s) | 0.07 | 0.4 | 0.53 |
| hips height range (m) | 0.11 | 0.14 | 0.1 |
| wrist height range (m) | 0.58 | 0.65 | 0.62 |
| root travel (m) | 0.79 | 0.03 | 0.03 |
| max accel (m/s^2) | 52.29 | 71.53 | 64.83 |

Per clip motion stats (real / llm / rules):

| clip | duration s | limb p95 m/s | still frac | hips range m | wrist range m | root travel m |
|---|---|---|---|---|---|---|
| bandai_bye_happy | 7.4 / 1.59 / 1.71 | 0.42 / 2.78 / 1.06 | 0.2 / 0.17 / 0.17 | 0.01 / 0 / 0 | 0.69 / 0.88 / 0.91 | 0.25 / 0 / 0 |
| bandai_bow_tired | 5.47 / 1.95 / 1.95 | 0.57 / 0.44 / 0.44 | 0.01 / 0.58 / 0.58 | 0.03 / 0 / 0 | 0.19 / 0.08 / 0.08 | 0.79 / 0 / 0 |
| bandai_wave-both-hands_normal | 6.67 / 1.84 / 1.84 | 1.28 / 2.58 / 2.58 | 0 / 0.18 / 0.18 | 0 / 0 / 0 | 0.78 / 0.88 / 0.88 | 0.1 / 0 / 0 |
| bandai_raise-up-right-hand_normal | 1.93 / 1.6 / 1.6 | 1.51 / 1.36 / 1.36 | 0.14 / 0.67 / 0.67 | 0 / 0 / 0 | 0.73 / 1.07 / 1.07 | 0.07 / 0 / 0 |
| bandai_walk_sad | 6 / 2.95 / 1.95 | 1.39 / 1.52 / 0.58 | 0 / 0.11 / 0.61 | 0.05 / 0 / 0.01 | 0.07 / 0.07 / 0.15 | 3.75 / 0.35 / 0.35 |
| cmu_113_16_shrug | 5.8 / 1.6 / 1.6 | 0.21 / 1.05 / 1.05 | 0.37 / 0.69 / 0.69 | 0.01 / 0 / 0 | 0.03 / 0.29 / 0.29 | 0.1 / 0 / 0 |
| cmu_113_23_stretch_yawn | 7.97 / 1.95 / 1.95 | 0.66 / 2.8 / 2.28 | 0.05 / 0.54 / 0.54 | 0.01 / 0 / 0 | 1.02 / 1.02 / 0.99 | 0.2 / 0 / 0 |
| cmu_143_18_sit_getup | 6.23 / 3.33 / 3.33 | 2.02 / 2.87 / 2.9 | 0 / 0.43 / 0.43 | 0.4 / 0.77 / 0.77 | 0.62 / 0.77 / 0.77 | 1.78 / 0 / 0 |
| cmu_143_06_jump | 3.27 / 1.23 / 1.23 | 3.82 / 4.54 / 5.03 | 0.02 / 0.3 / 0.27 | 0.56 / 0.41 / 0.41 | 0.62 / 0.63 / 1.4 | 0.72 / 0 / 0 |
| cmu_111_17_pick_up | 4.67 / 1.65 / 1.6 | 1.12 / 1.34 / 0.52 | 0.01 / 0.38 / 0.67 | 0.14 / 0.51 / 0 | 1.03 / 0.55 / 0.3 | 0.73 / 0 / 0 |
| cmu_143_23_punch | 6.77 / 0.97 / 1.6 | 2.93 / 3.06 / 0 | 0.02 / 0.57 / 1 | 0.07 / 0.02 / 0 | 0.58 / 0.67 / 0 | 0.77 / 0 / 0 |
| cmu_143_33_peekaboo | 3 / 2.56 / 2.45 | 2.61 / 2.38 / 2.67 | 0.03 / 0.23 / 0.57 | 0.02 / 0 / 0 | 0.57 / 0.88 / 0.65 | 0.15 / 0 / 0 |

Generated plans (LLM pipeline):

- **bandai_bye_happy** "Waves goodbye happily": [waves goodbye] neutral/upright/wave/wave/stand stay snappy (1593 ms, $0.0008)
- **bandai_bow_tired** "Bows in a tired way": [bows tiredly] look_down/bow/rest/rest/stand stay slow (1950 ms, $0.0009)
- **bandai_wave-both-hands_normal** "Waves with both hands": [waves with both hands] neutral/upright/wave/wave/stand stay normal (1840 ms, $0.0009)
- **bandai_raise-up-right-hand_normal** "Raises the right hand": [raises the right hand] neutral/upright/rest/raise_overhead/stand stay normal (1600 ms, $0.0009)
- **bandai_walk_sad** "Walks forward sadly": [walks forward] look_down/slump/swing_forward/swing_forward/march step_forward slow (2950 ms, $0.0008)
- **cmu_113_16_shrug** "Shrugs": [shrugs shoulders] tilt_left/upright/shrug/shrug/stand stay normal (1600 ms, $0.0009)
- **cmu_113_23_stretch_yawn** "Stretches and yawns": [stretches arms overhead while yawning] look_up/lean_back/raise_overhead/raise_overhead/stand stay slow (1950 ms, $0.0040)
- **cmu_143_18_sit_getup** "Sits down, then gets up": [sits down] look_down/lean_forward/rest/rest/sit stay normal → [gets up] neutral/lean_forward/rest/rest/stand stay normal (3330 ms, $0.0043)
- **cmu_143_06_jump** "Jumps straight up": [jumps straight up] neutral/upright/swing_forward/swing_forward/jump_tuck hop snappy (1230 ms, $0.0040)
- **cmu_111_17_pick_up** "Bends down and picks something up from the floor": [bends down toward the floor] look_down/lean_forward/reach_forward/reach_forward/crouch stay normal → [picks something up from the floor] look_down/lean_forward/reach_forward/reach_forward/squat stay normal (1650 ms, $0.0054)
- **cmu_143_23_punch** "Throws punches": [throws punches] neutral/twist_left/point_forward/cross_chest/stand_wide stay snappy (970 ms, $0.0039)
- **cmu_143_33_peekaboo** "Covers face with hands, then plays peekaboo": [covers face with both hands] neutral/upright/cover_face/cover_face/stand stay normal → [reveals face and plays peekaboo] neutral/upright/wave/wave/stand stay snappy (2560 ms, $0.0013)

#### compareClips (both orders; inconsistent = tie)

Real preferred 5/12, generated 6/12, tie 1/12. Single-order verdicts favoring real: 11/24.

| clip | winner | order 1 / order 2 | reason (order 1) |
|---|---|---|---|
| bandai_bye_happy | tie | real / generated | Candidate 1, beat 0 from 0-7400ms, reads more like a goodbye: the right arm lifts beside the head around 925-6475ms while the body stays grounded on both feet, but the hand mostly holds a pose with only small side-to-sid |
| bandai_bow_tired | real | real / real | Candidate 1 reads more like a tired bow: in beat 0 from about 2050–2734ms the spine and head slump forward deeply with arms hanging straight down, then it slowly recovers through 3417–5467ms, giving a weary tempo. Candid |
| bandai_wave-both-hands_normal | generated | generated / generated | Candidate 2 is clearer: in beat 0 from about 460-1840ms both arms lift high with wrists at head/above-head level (numeric wrist_y 1.76/1.76) and make readable alternating outward/inward wave poses while the feet and hips |
| bandai_raise-up-right-hand_normal | generated | generated / generated | Candidate 2, beat 0 from 0-600ms, clearly raises the right arm from the side to overhead, with the right wrist reaching about 1.96m and then holding through 1600ms while hips/feet stay grounded. Candidate 1 only brings t |
| bandai_walk_sad | real | real / real | Candidate 1, beat 0 from 0-6000ms, shows a continuous forward walk with alternating leg contacts and modest arm hang, so the travel reads better as walking, though the upright head/chest underplays sadness. Candidate 2,  |
| cmu_113_16_shrug | generated | generated / generated | Candidate 2 reads as a shrug in beat 0 from about 400-1600ms: both forearms lift outward with palms up and shoulders/upper torso subtly raised, with wrists reaching about 1.18m. Candidate 1 over 0-5800ms mostly idles wit |
| cmu_113_23_stretch_yawn | real | real / real | Candidate 1 uses beat 0 over 0–7967ms to build and release a full stretch: elbows lift by 1992–3984ms, arms open wide by 4979–5975ms, then shoulders and wrists drop back down by 6971–7967ms, which reads like a complete s |
| cmu_143_18_sit_getup | generated | generated / generated | Candidate 2 reads the action more clearly: beat 0 from 0-1290ms lowers the hips from standing into an actual seated position on the floor, then beat 1 from 1290-3330ms drives the legs/hips back under the torso and return |
| cmu_143_06_jump | generated | generated / generated | Candidate 2 clearly reads as a vertical jump within beat 0: at 154ms it compresses through hips/knees/ankles, at 308-615ms both feet are airborne with hips lifted, then 769-923ms lands and recovers by 1076-1230ms. Candid |
| cmu_111_17_pick_up | real | real / real | Candidate 1 reads as a complete pickup: in beat 0 from about 0-1750ms the hips hinge and knees flex while both hands reach to floor level, and by 2917-4667ms the arms come up holding an implied object at the torso. Candi |
| cmu_143_23_punch | real | real / real | Candidate 1 shows multiple readable punch beats across beat 0: guarded hands at 0-2538ms, a right/lead arm extension around 3384-4229ms, then recovery/another chamber by 5075-6767ms, with some torso lean and weight shift |
| cmu_143_33_peekaboo | generated | generated / generated | Candidate 2 clearly separates beat 0 (0-850ms) covering the face with both hands at t=640-960ms, then beat 1 (850-2560ms) opens both arms wide/up for a readable peekaboo reveal. Candidate 1 stays in a single beat 0 and c |

Estimated live spend (ledger): tier2-matrix $0.0709, generate $0.0279, judge $0.6472, compare $0.7107; total $1.4566.
