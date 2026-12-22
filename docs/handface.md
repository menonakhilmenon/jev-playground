# Hand-to-face gestures (yawn, facepalm, hand on chin, gasp, blow a kiss, scratch head)

## Why they failed (seeds 1501-1506, 7 prompts, 42 runs)

1. **Missing library poses.** The library had only `cover_face` (hands over the eyes), `salute` and `hand_to_ear`.
   The router used `cover_face` in place of the mouth and the chin, `salute` / `reach_forward` for blowing a kiss, and
   `wave` / `raise_overhead` / custom poses for scratching the head. In 17/42 runs the hand never went near the face.
2. **No contact solve.** A face pose was played as authored FK angles. Spine, head and personality layers move the
   face, so the hand hovered 4-26 cm off it (median 9.1 cm over 26 touch beats) or went up to 6 cm into the head.
   The sample-time layers (overlap lag, idle, gaze, secondary motion) move the head another 5-15 deg after the keys
   are compiled.
3. **Self-correct re-picks.** The still-frame verifier swapped a correct `hand_to_mouth` for `hand_on_chin` ("blow a
   kiss", 3/6), or `hand_to_forehead` for `salute` ("facepalm"). The rules guard did not catch these because the
   generic "raises ..." rule overrode the touch rule on phrases like "raises a hand to the mouth".

## What changed

- **Library** (`poses.ts`): `hand_to_mouth`, `hand_on_chin`, `hand_to_forehead`, `scratch_head` (a wrist-scratch
  cycle). All are added to the contact tables (TOUCH_POSES, CONTACT_ARM, RAISED_ARM, degrade, canonical poses, card
  contact words) and to the rules. The raise rule no longer overrides "raises a hand to the mouth / forehead / ...".
- **Face geometry** (`face.ts`): face points on the head ellipsoid (face, mouth, chin, forehead, ear, brow, crown).
  Each touch pose has a spot, which part of the hand lands there (palm or tips), a standoff, how the head leans
  into the hand, and an elbow pole. `measureTouch` returns hand-to-spot distance and penetration (hand box plus
  forearm into the head).
- **Contact solve** (`face-reach.ts`): two-bone IK with a swivel search. The cost combines anatomy violation,
  elbow/forearm intrusion into the head or torso, palm penetration, distance error and swivel. The wrist is turned
  toward a per-spot palm frame by coordinate descent; clamping an exact Euler flipped between representations.
  The head leans into the hand: pitch and roll split 40% neck / 60% head. For an ear the hand cannot reach, the
  head comes out of a tilt toward the hand (capped at 10 deg).
  - **Compile** (`addFaceContact`): the beat's arrival, hold and cycle keys are solved, and nearby keys are
    weighted by closeness. A C1 via key on the approach makes the reach elbow-led, so the hand no longer comes down
    from above the head. The next beat's anticipation leaves from the face with the elbow opened 30 deg. Windows
    merge across beats that keep the same touch.
  - **Sample** (`applyFaceWindows`): inside each window the arm is re-solved onto the face as it is after all
    sample-time layers (fixed swivel, so there are no elbow flips). The window fades in and out over 400 ms by time.
    During the fade-out, a hand that folds into the head is held on the face.
  - `HUMANOID_FACE=0` turns both passes off (used for the A/B comparison).
- **Self-correct** (`selfcorrect.ts`): a contact pick that the beat's own words name ("blows a kiss" ->
  `hand_to_mouth`) is not re-picked.
- **Tools**:
  - `scripts/handface-metrics.ts <run.json>... [--recompile dir]` reports per touch beat: median / p90 distance
    and penetration over the hold. Per clip it reports the longest stretch with the hand at the face and the
    deepest hand/forearm point in the head.
  - `scripts/run-sheet.ts --closeup` adds two head close-up rows (front-3/4 and side). `--from/--to` restrict the
    time window.

## Results

### Engine only (same decisions, base runs, `HUMANOID_FACE=0` vs on)

| | Touch beats ≤ 4 cm | Distance median | Penetration max | Hand at face ≥ 400 ms | Hand/forearm in head > 2.5 cm |
|---|---|---|---|---|---|
| Off | 0/26 | 9.1 cm | 4.4 cm | 12/42 | 5/42 (max 6.1) |
| On | 26/26 | 2.2 cm | 1.5 cm | 25/42 | 0/42 (max 1.5) |

### Library + rules + engine (fresh runs `out/handface/v1`, recompiled)

- 44/44 touch beats ≤ 4 cm, distance median 2.2 cm (the palm sits about 2 cm off the skin).
- Hand at the face ≥ 400 ms in 42/42 clips; hand/forearm deeper than 2.5 cm into the head in 0/42.
- The same decisions with the engine off: 3/44 beats ≤ 4 cm, 15/42 clips with the hand at the face, 10/42 clips
  deeper than 2.5 cm into the head.

### By eye, fine / off / broken

| Prompt | Before | After | Note |
|---|---|---|---|
| tired yawn and stretch | 0/2/4 | 6/0/0 | |
| think hard with hand on chin | 0/4/2 | 5/1/0 | 1 is hand_to_mouth |
| facepalm | 0/5/1 | 5/1/0 | 1 is a salute re-pick |
| blow a kiss | 0/1/5 | 3/3/0 | after the re-pick guard and rule fix (v2): 5/1/0 |
| gasp and cover your mouth | 0/5/1 | 6/0/0 | |
| scratch your head confused | 0/0/6 | 6/0/0 | |
| yawn | 0/4/2 | 6/0/0 | |

### Side effects

- `salute` is now solved to the brow: fingertips 1.2 cm from the brow, previously 11-17 cm.
- clap, wave and point are unchanged; they have no face touch.
- Quality scorecard realism: 0.537 (off) -> 0.541.
- `structural-regress` output is identical with the engine on and off.
- Golden hashes updated (intended: these clips contain `cover_face`, now solved onto the face):
  - `motionlib-golden.json`: cmu_113_23_stretch_yawn, bandai_call_normal
  - `personality-golden.json`: cmu_113_23_stretch_yawn (both sets), decisions-script bandai_call_normal
