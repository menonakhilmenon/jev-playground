# Timing study: how long real movements, holds and cycles take

Input for improvement #2 (timing and stillness). Measures the 77 real mocap clips (`data/mocap/catalog.json`,
`out/mocap/clips/`) and, for comparison, the generated clips of the 20-prompt eval set, the same way. The compiler's
timing constants (`src/humanoid/compile.ts`) and the idle layer (`src/humanoid/idle.ts`) are calibrated on it.

```sh
npx tsx scripts/timing-study.ts            # real clips -> out/quality/timing-study-real.json + tables
npx tsx scripts/timing-study.ts --gen      # + generated eval-set clips (fixed decisions) -> out/quality/timing-study.json
npx tsx scripts/timing-study.ts --gen --clips   # + one line per clip
```

## Method

Every clip is resampled at 30 fps through the engine's sampler (`clipSeries`); positions are smoothed with a 3-frame
mean, like the scorecard.

- **activity(t)**: max body-frame speed of the end effectors (head, wrists, ankles) and the hips' vertical speed.
- **movement**: a run with activity >= 0.3 m/s, extended while it stays >= 0.12 m/s (hysteresis); gaps < 150 ms are
  merged and runs < 200 ms dropped. Per movement: duration, the dominant effector's straight-line displacement D,
  peak and mean speed, and where the peak falls (0 = start, 1 = end).
- **hold**: gap between consecutive movements. **lead-in / lead-out**: before the first / after the last.
- **cycle period**: autocorrelation of the wrist's lateral position while it is above the shoulder (waves) and of
  the ankle height (walk/march, a full gait cycle).
- **idle**: frames outside movements: per-joint world speed and the share of "frozen" frames (every joint < 0.1 m/s,
  the scorecard's definition).

Caveats: segmentation is threshold-based, so a wave (raise + oscillation) is one long "movement"; continuous
activities (walk, kick/punch combos, dance) are one movement that spans the clip. The mocap clips are trimmed, so
lead-in and lead-out are short, and most real clips also contain the return to rest, which the generated clips do
not (that is semantics, a later step).

## Results (real mocap, median (p25–p75))

| group | clips | duration ms | frozen | lead-in ms | lead-out ms | move ms | hold ms | disp m | peak m/s | peak/mean | wave period ms | wave cycles | gait period ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **all real** | 77 | 6000 (4100–6967) | 0.03 (0.00–0.18) | 0 (0–267) | 0 (0–267) | 2183 (1033–5233) | 633 (333–1133) | 0.29 (0.07–0.53) | 1.72 (0.94–2.75) | 2.22 (1.84–2.72) | 667 (433–1367) | 7.1 (3.1–9.0) | 1200 (1100–1333) |
| wave/bye | 20 | 6367 (5267–7325) | 0.01 (0.00–0.17) | 0 (0–33) | 34 (0–217) | 2200 (967–5283) | 1167 (417–3217) | 0.27 | 1.46 | 2.00 | 667 (467–1317) | 7.4 (3.9–9.3) | – |
| bow/curtsey | 11 | 4567 (4217–5584) | 0.25 (0.06–0.33) | 0 (0–317) | 900 (400–1233) | 1583 (1125–2142) | 400 (233–800) | 0.31 | 0.76 | 1.88 | – | – | – |
| sit/get up | 4 | 6600 (5700–7209) | 0.07 | 217 (25–483) | 0 | 3867 (3367–6233) | 833 | – | 2.37 | – | – | – | – |
| raise hands | 5 | 2667 (1933–3033) | 0.16 (0.13–0.22) | 0 | 33 | 833 (683–983) | 700 (500–733) | 0.84 | 2.24 | 1.93 | – | – | – |
| shrug | 1 | 5800 | 0.45 | 1567 | 0 | 333 (283–467) | 1533 | 0.04 | 0.40 | 2.00 | – | – | – |
| stretch | 2 | 5517 | 0.04 | 150 | 117 | 3067 | 333 | 0.77 | 0.94 | 2.17 | – | – | – |
| walk/step | 13 | 6000 | 0.00 | 0 | 0 | (continuous) | – | – | 2.41 | – | – | – | 1200 (1100–1333) |
| point/guide/call | 4 | 3283 (2800–4217) | 0.26 (0.19–0.31) | 33 | 100 | 1100 (1017–1267) | 833 (650–1058) | 0.43 | 1.30 | 2.19 | – | – | – |
| kick/punch | 4 | 7100 | 0.02 | 367 | 17 | (continuous) | – | – | 4.62 | – | – | – | – |
| idle (standing still) | 1 | 7967 | 0.35 | – | – | – | – | – | – | – | – | – | – |

Discrete moves only (duration < 2.5 s, D > 0.2 m, n = 51): duration p25/p50/p75 **867 / 1100 / 1567 ms**,
peak/mean speed **1.67 / 1.93 / 2.29** (minimum-jerk = 1.875), peak at **35% / 47% / 58%** of the move
(bell-shaped, nearly symmetric, slightly early).

Duration vs amplitude (Fitts-like), binned medians:

| D (m) | n | duration p50 | avg speed (D/T) p50 | peak p50 |
|---|---|---|---|---|
| 0.10–0.25 | 2 | 917 ms | 0.23 m/s | 1.10 m/s |
| 0.25–0.40 | 16 | 1117 ms | 0.29 m/s | 0.57 m/s |
| 0.40–0.60 | 18 | 1250 ms | 0.38 m/s | 0.84 m/s |
| 0.60–0.90 | 13 | 867 ms | 0.88 m/s | 1.95 m/s |
| 0.90–3.0 | 4 | 1233 ms | 0.77 m/s | 2.35 m/s |

Duration barely depends on amplitude (the least-squares slope is ~0, dominated by style): people cover bigger
distances by moving faster, not longer. By style (same content): normal 0.6–1.1 s (raise 600–800, guide 967–1100,
bye 867–933, call 1033–1567); quick (happy/angry/childish/peekaboo) 0.5–0.7 s; tired/sad/old/exhausted 1.0–2.5 s
(raise 867–1467, bow 1667–1867, bye 1000–1100, byebye 2200–2500). Real 0.6–1.0 m reaches average 0.5–1.45 m/s
(median ~0.9).

Cycles: wave periods are 430–770 ms for normal/quick takes (bandai normal 500–767, cmu 400, happy 600, childish
433, angry 667) and 930–1530 ms for tired/exhausted/old takes; a wave lasts a median 7 cycles (p25 3–4).
Walk/march gait cycle 1.1–1.3 s (sad 1.7 s, happy 1.0 s), i.e. 550–650 ms per step. No nod/head-shake clips exist,
so those periods are unchanged.

Sit-down / get-up: the hips' 10–90% descent takes 0.3–2.1 s and people stay seated 0.8–3.8 s; the via-pose
stretch (`VIA_STRETCH` 1.5) was left as is.

### Idle (frames outside movements), world speed m/s, median over clips of per-clip p50 / p90

| set | hips | chest | head | l_wrist | r_wrist | l_ankle | fastest joint | frozen share |
|---|---|---|---|---|---|---|---|---|
| all real | 0.02 / 0.04 | 0.02 / 0.04 | 0.03 / 0.06 | 0.06 / 0.11 | 0.06 / 0.09 | 0.01 / 0.01 | 0.09 / 0.14 | 0.57 |
| real "standing still" clip | 0.10 / 0.17 | 0.11 / 0.20 | 0.13 / 0.22 | 0.11 / 0.23 | 0.11 / 0.23 | 0.02 / 0.05 | 0.16 / 0.26 | 0.35 |
| generated, before | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.01 | 0.00 / 0.01 | 0.00 / 0.00 | 0.00 / 0.01 | 1.00 |
| generated, after (idle 1) | 0.01 / 0.02 | 0.02 / 0.02 | 0.03 / 0.04 | 0.07 / 0.11 | 0.08 / 0.12 | 0.00 / 0.00 | 0.09 / 0.13 | 0.54 |

Real people are never still: between movements the wrists drift at ~0.06 m/s and the fastest joint at ~0.09 m/s,
and about half of those frames still count as frozen. A person asked to stand still moves even more (hips 0.1 m/s).

## Eval set, generated vs real (same measurement)

| set | duration ms | frozen | lead-in | lead-out | move ms | hold ms | peak m/s | wave period | wave cycles |
|---|---|---|---|---|---|---|---|---|---|
| real (20) | 5900 (4434–6342) | 0.11 (0.01–0.25) | 0 (0–275) | 33 (0–242) | 1100 (733–4533) | 617 (375–1308) | 1.48 (0.94–2.45) | 550 (425–725) | 8.6 |
| generated before | 1870 (1600–1993) | 0.45 (0.16–0.63) | 33 | 953 | 850 (575–1658) | 233 | 3.26 (1.71–3.68) | 467 | 3.2 |
| generated after | 3373 (2625–5314) | 0.12 (0.06–0.23) | 317 | 853 | 2000 (1100–4867) | 367 | 2.00 (1.16–2.27) | 600 (550–600) | 7.3 |

Generated moves before: 0.4–0.6 m in 567 ms (real 1250), 0.9+ m peaking at 3.7 m/s (real 2.35).
After: 0.4–0.6 m in 933–1233 ms, 0.9+ m peaking at 2.2–4.0 m/s (wave raise + oscillation merged).

## What the compiler uses (src/humanoid/compile.ts)

| constant | old | new | from |
|---|---|---|---|
| transition | `max(TEMPO_MS, D / 3 m/s)`, TEMPO_MS snappy/normal/slow 300/550/900 | `max(TEMPO_MS + TEMPO_MS_PER_M * D, D / MAX_AVG_SPEED)`, 420/650/1050 ms + 250/400/650 ms per m | discrete moves 0.9–1.25 s normal, 0.5–0.7 quick, 1.0–2.5 slow; weak amplitude dependence |
| `MAX_AVG_SPEED` | 3 m/s | 1.5 m/s | real reaches average 0.5–1.45 m/s |
| `STEP_MS` (root steps) | (tempo) | 500 / 600 / 830 | half a gait cycle (1.0 / 1.2 / 1.7 s) |
| jumps/hops | tempo + 3 m/s | unchanged (`AIR_TEMPO_MS`, `AIR_MAX_AVG_SPEED`) | ballistic |
| `HOLD_MS` short/long | 300 / 800 | 450 / 1000, x`HOLD_TEMPO` 0.85 / 1 / 1.3 | holds p25/p50/p75 330 / 630 / 1130 |
| cycle repeats | 2 (any hold) | `CYCLE_REPEATS` none/short/long 2 / 4 / 6, whole periods; 3+ beat clips cap a cyclic hold at 2.4 s | waves: 7 cycles median, p25 3–4 |
| cycle period | as authored | x`CYCLE_TEMPO` 0.85 / 1 / 1.6 | quick 430–670, tired 930–1530 ms |
| wave period (poses.ts) | 520 ms | 600 ms | normal waves 500–767 (median 570–670) |
| march period (poses.ts) | 900 ms | 1150 ms | march/walk gait 1.1–1.3 s |
| cycle start/stop | full amplitude at once | smoothstep ramp over half a period (`CYCLE_RAMP`) | no velocity jump |
| `LEAD_IN_MS` | 0 | 300 | real lead-in p75 267 ms |
| `FINAL_SETTLE_MS` | 250 | 400 | real lead-out p75 267 ms (bows 900) |
| easings | linear = constant speed, ease_out starts at full speed, via/gait keys stop at each key | every transition starts and ends at rest; linear = cubic-bezier(0.3,0,0.7,1), ease_out = (0.3,0,0.4,1) (peak at 32%); via/gait paths ease in, cruise and ease out through their middle keys | real moves are bell-shaped |
