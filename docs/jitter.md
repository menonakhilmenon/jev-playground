# Jitter: measuring it and where it came from

Status: shipped. User feedback: "a bit too jittery; improve the script logic and the layering part".

## The metric

Code: `src/humanoid/quality/jitter.ts`, CLI `scripts/jitter-eval.ts`, visuals `scripts/jitter-video.ts`.

- **Spectral share** (`hfFrac`): the share of a joint group's (trunk, head, arms, wrists, legs, ankles) or a point's
  (root, head position, hands, feet; points in the body frame, the root in the world) motion power above 6 Hz, at
  30 fps (Hann window). Also `hfRms`, jerk p50/p95/p99, reversals per second (a direction change of 20 deg / 5 cm or more)
  and the largest frame-to-frame jump.
- **Pops** (`findPops`): a velocity step. A joint's angular-velocity change in one frame is more than 3x the median of
  its neighbourhood (2 to 4 frames either side), is a local peak, and is over 40 deg/s per 30 fps frame (scaled with fps).
  The dashboard draws at 60 fps, so pops are counted at 60 fps. Mocap pops at 30 fps (median 11.6/s) are mostly tracking
  noise. Mocap is the reference for the spectral share, not for pops.
- `jitter-eval.ts real` measures all 174 mocap takes (`out/jitter/real.json`). `clips` measures decisions or saved runs,
  recompiled by this tree. `compare a.json b.json` gives a before / after table against the mocap medians. `attrib` and
  `pops` turn layers off one at a time (cumulative stages: keys, +lag, +style, +lively, +idle, +real, +secondary,
  +anatomy).

## What the measurements said

On the spectral share, acting clips were already smoother than mocap. Script logic was not the cause either: scripts
have 1 to 4 beats, no tiny beats, and reversals below mocap. What looked jittery were velocity steps at 60 fps, plus
the sharp 4.4 Hz Gangnam bounce. Pops at 60 fps were counted over eval20 and 24 fresh UI-path runs (bows, explain,
heartbroken, jumps, walk-and-wave, Gangnam, Macarena, YMCA; 3 seeds each). At HEAD (0b65e2d), each stage added:

| keys | +lag | +style | +lively | +idle | +real | +secondary | +anatomy |
|---|---|---|---|---|---|---|---|
| 1597 | 145 | 2 | 590 | 25 | 153 | 120 | 8 |

Causes, by layer:

1. **Dense key chains were slerped piecewise.** The dance grid (1/12 count), the gait (40 ms), cycles (50 ms),
   real-motion segments (33 ms) and the timeline's 30 fps blend are samples of a continuous curve. Interpolating them
   segment by segment makes the velocity a staircase that steps at every key: the largest source of pops.
2. **Lively layer (sample time):**
   - The gaze direction switched in one frame (a 6 deg head step).
   - The first gaze segment started from a different state.
   - The viewer-yaw clamp wrapped.
   - The stance knee switched at |w| 0.2, the airborne gate cut hard, and the stance IK result was applied in one frame.
   - The arm-relax gate is a function of the pose, so a fast arm crossed its fade band in about 40 ms and got its whole
     elbow relax offset in one step.
3. **Clearance via keys.** These are anatomy path keys (`finalizeKeys`) and `clearArmPaths` keys. They were slerped
   with ease_in into the key and ease_out out of it, so the speed did not match at the via key. On a jump, the
   anatomy via key sat at the rise easing's progress point, which put half the arm swing into 78 ms. The shoulder speed
   changed by about 2000 deg/s in one frame.
4. **Dance footwork:**
   - The weight-shift window ran 0.1 unit past its event, so the pelvis stepped at the hand-over.
   - The free foot's sideways motion started at full speed (sin), and its lift was sin^1.5, whose curvature is infinite
     at lift-off.
   - 12 keys per count missed the hop's peak (a flat top, then a kink).
5. **Secondary springs.**
   - Accent kicks were one-step impulses.
   - The drive used the raw primary acceleration, which spiked at every key kink.
   - The dancer forearm (zeta 0.4) rang against the gallop's bounce, putting about 40 elbow and wrist pops into a 9 s
     Gangnam.

## What changed

- `sample.ts`: dense linear runs (gap <= 130 ms) and segments into or out of a `clear` via key are interpolated with a
  cubic Hermite.
  - It runs on sign-aligned quaternion components, plus root x / z / yaw and the lift.
  - Where two secants have the same sign, the tangent is the Fritsch-Carlson monotone one, so a hit still stops dead on
    its key with no overshoot. Next to a hold the tangent is 0. Where the curve turns, it is the weighted average.
  - At the chain ends the tangent is the neighbouring segment's own speed (its easing's slope), so a walk no longer
    starts at full stride speed.
  - Recorded mocap stays linear. `SAMPLING.denseC1 = false` (or `HUMANOID_DENSE_C1=0`) restores the slerp.
  - Sampling cost is unchanged (quaternions are cached per keys array, and the lively chain samples only the joints it
    needs).
- `lively/layer.ts`:
  - The gaze starts from its first segment, and the gaze direction blends continuously.
  - The viewer yaw fades out near +-90 deg instead of wrapping.
  - Stance: the airborne gate fades over 2 to 12 mm of lift, the knee target is a smoothstep of the weight, and the IK
    result is slerp-blended in.
  - The arm-relax gate is averaged over a +-60 ms window of the key path. A 150 ms window cost realism (0.567) and
    removed no more pops.
  - The replant lift is sin^2.
- `compile.ts` `clearArmPaths`: inserted runs are re-timed by arm path length. `anatomy/apply.ts`: on eased segments,
  via keys are timed by path progress. The sampler then passes through them C1.
- `anatomy/footwork.ts`:
  - The shift arrives on its event.
  - The sideways motion and the lift are both sin^2 (zero speed at lift-off and at landing, same peak).
  - The dance entry dip is sin^2. The entry step's lift stays sin: sin^2 there kept the foot low while it travelled
    and failed foot_sliding.
- `dance/run.ts`: `STEPS = 24` keys per count (the hop peak is now sampled).
- `secondary/simulate.ts`:
  - Accent kicks are spread over a 60 ms raised cosine (same total).
  - The drive (angular velocity and acceleration of the primary) is taken half a step ahead and Gaussian-smoothed
    (18 ms).
  - Dancer preset: forearm zeta 0.4 -> 0.7.

## Results

Measured on eval20 and the 24 UI-path runs. Before = HEAD 0b65e2d, recompiled in a HEAD worktree. Pops are
counted at 60 fps; the other columns are at 30 fps, medians, with the mocap median in brackets.

| set | pops/s (mean) | big pops/s (>= 150 deg/s step) | all hfFrac | head hfFrac | wrists hfFrac | hands hfFrac | headPos hfFrac |
|---|---|---|---|---|---|---|---|
| acting (35) | 6.0 -> **2.8** | 3.1 -> **1.6** | 0.053 -> 0.008 (0.105) | 0.004 -> 0.002 (0.088) | 0.032 -> 0.017 (0.240) | 0.008 -> 0.003 (0.026) | 0.002 -> 0.001 (0.083) |
| dance (9) | 16.4 -> **9.1** | 6.3 -> **4.0** | 0.016 -> 0.021 (0.143) | 0.054 -> 0.039 (0.089) | 0.038 -> 0.042 (0.313) | 0.038 -> 0.028 (0.015) | 0.095 -> 0.075 (0.060) |

Per clip:

- Gangnam: 34.4 -> about 16 pops/s, and big pops 13.5 -> 5.3.
- Jumps for joy: 23.0 -> 12.5 (seed 301), 25.5 -> 18.5 (seed 302).
- Waves, bows, stretch, curtsy and raise-hands: down to 0 to 0.5 pops/s.
- The eval20 head pops from the gaze layer (walk sadly, tired bow, stretch) are gone; a test covers this.

Pops added by each layer stage, summed over the set (HEAD -> now):

| stage | keys | +lag | +style | +lively | +idle | +real | +secondary | +anatomy |
|---|---|---|---|---|---|---|---|---|
| HEAD | 1597 | 145 | 2 | 590 | 25 | 153 | 120 | 8 |
| now | **858** | **61** | 2 | **460** | 23 | **85** | 160 | 14 |

Guards:

- eval20 realism (no critic): **0.574** (was 0.568). Tier 1 hard fails 0/0. The jerk ratio vs mocap fell
  0.61 -> 0.58: mocap jerk includes tracking noise.
- Gangnam structural means (19 runs, before -> after):
  - reins forward 0.244 -> 0.241
  - lasso radius 0.186 -> 0.181, at 1.01 -> 1.02 loops per expected loop
  - gallop amplitude 0.083 -> 0.091 m (24 keys per count now catch the hop peak)
  - knee lift 0.139 -> 0.140
  - off-hand height 0.282 -> 0.269
  - impossible frames 0, planted-foot slide 0.016 -> 0.009 m, no foot_sliding fails
- `structural-regress` (out/structural/eval, dances and acting): no new hard fails or slide fails, impossible 0,
  slide equal or lower on every dance. The tired_walk and box slide FAILs were there before.
- Judges (`out/jitter/judge/report.md`, 19 pairs, before boards rendered by the HEAD engine):
  - Combined judge mean 0.411 -> 0.403.
  - astra pairwise W/T/L 0/8/5 (after vs before). Before was preferred on Gangnam x2, jumps s302, walk-and-wave and
    twist, mostly on "overlap", "ease" and "natural".
  - Six pairs had identical keys (the change is sample-time only), so astra did not judge them.
  - The evidence boards sample about 30 fps stills and speed curves. They cannot show 60 fps velocity steps, and the
    walk pair's boards are nearly identical frame for frame.
  - This is a weak negative and is listed under Remaining.
- Videos: `out/jitter/video/*_{before,after}.mp4` (60 fps) and `*_speed.png` (hand, head and pelvis speed at 60 fps).
  - Gangnam s301 / s302: front, side.
  - Jumps s302: front, side.
  - Walk-and-wave s301: side.
  - YMCA s302 and walk-sadly: front.

## Remaining

- **Gangnam lasso hand.** It wobbles at the bounce rate. Hands reversals rose 4.9 -> 5.6 /s (mocap dance 2.45). The
  rest of the Gangnam root and hands jerk is still about 2x mocap dance. The secondary arm spring responds to the
  smoother (C1) primary bounce more coherently. The evidence board shows the lasso hand's speed oscillating at about
  4 Hz, and astra preferred before on Gangnam. Next levers: a softer hop/dip kernel at the same 8 cm amplitude, or
  less dancer arm inertia on the circling arm.
- **Walk knees.** The gait IK still makes a V at heel strike (the knee is near full extension, where the angle is
  hypersensitive to the hip-ankle distance): about 5 big pops/s on walks. A soft leg-length clamp made it worse and
  was not kept.
- **Jump arm swing.** It is now C1 through the via key, but the hand speed dips mid-swing where the path bends.
- **Wave wrist follow-through.** Small (about 100-250 deg/s) steps remain.
