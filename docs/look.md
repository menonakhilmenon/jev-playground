# Looking, searching, glancing

**Problem (audit 1222b).** "look around nervously" barely turned the head. The arms carried the beat.

**Root cause.** The lively gaze layer (`src/humanoid/lively/`) steered the head toward a fixed target: ±30° for `away_left` / `away_right`. It ignored the beat's own head pose. A `look_left` head pose (neck 30° + head 35° = 65°) was pulled back to about 35-40°, and a twisted chest made it worse (the head counter-rotated). The turn timing was the key interpolation over the whole move (~150-260°/s), with no trunk follow. A "searches the ground from side to side" beat was one look. When the beat picked `nod`/`shake`, that gave a sine-wave bob, and the plain `down` target (~22°) let the head drift back up. Two smaller bugs were also found:
- glance segments dropped `vdir`, so a glance inside a look-up hold pulled the head back to 22°;
- the `vdir` blend had a corner at 0 (one-frame pop on a fast down → up switch).

**What changed** (all in the lively layer; off when the decision has no `lively`):
- **Own look.** On an `away_*` beat whose head pose turns ≥25° the same way (or whose trunk twists that way), the gaze target is the pose's own turn. The segment is marked `own`: steered at w = 1 with a wide steer range, and the next segment gets `wide` so the head does not snap back while the keys catch up. The head arrives first, in a head-saccade-fast min-jerk turn: `LOOK_TURN_MS` = 200 + 2.8·amp ms, 240-680 ms (65° → ~320°/s, 130° → ~430°/s). Up/down gazes over a `look_up` / `look_down` pose do the same for pitch, except over a bent-forward trunk (bows, slumps).
- **Trunk follows.** On own-look turns, spine + chest add 18% of the remaining look (max 14°), 120 ms after the head and 1.6× slower. The head keeps its world target.
- **Scans.** A beat whose action is a scan (`SCAN_RE`: look around, scan, search, side to side, ...), or a side-look beat of a looking-around prompt, holds a series of fixations. Holds are 380-680 ms, with steps of 24-38° (min-jerk turns, eyes lead) and ±5° of pitch. A `nod`/`shake` cycle on such a beat is dropped; the scan replaces it. A scan of the ground/floor keeps the head ≥40° down.
- **Fixes:** glances carry `vdir`; the `vdir` blend is weighted by vdir².

**Metric.** `npx tsx scripts/look-metrics.ts <run.json>... [--recompile <dir>] [--trace]`. It reports head direction in the root frame from the rendered sample: yaw/pitch range, fixations (<40°/s for ≥200 ms), distinct fixations, turn peak speed and head-before-chest lead.

**Before → after** (same 36 UI-path decisions, 6 prompts × seeds 1301-1306, recompiled; medians):

| prompt | yaw range | max yaw | distinct fix. | turn peak °/s | head lead ms |
|---|---|---|---|---|---|
| look around nervously | 90 → 156 | 54 → 89 | 4 → 5 | 247 → 380 | 130 → 145 |
| look left and right | 70 → 129 | 40 → 70 | 3 → 3 | 263 → 425 | – → 130 |
| glance over your shoulder | 55 → 98 | 51 → 102 | 3 → 2 | 199 → 375 | 65 → 165 |
| hear a noise and turn to look | 59 → 104 | 63 → 109 | 3 → 4 | 186 → 297 | 0 → 215 |
| search for something on the ground | 23 → 74 | 18 → 42 | 5 → 6 (4 turns, was 2) | 113 → 259 | – |
| look up at the sky | 14 → 18 | – | 4 → 4 | 149 → 210 | pitch held up (glance fix) |

**Side effects.** On the 40 clips of the quality decision sets, only up/down holds changed (bye_tired, bow_tired/normal, stretch_yawn, walk_sad, curtsey). The changes come from the glance `vdir` fix and the one-move head tip. There are no extra turns; fixation counts are flat or lower. Results:
- Dances: the structural regression is identical.
- Acting: bow and nervous pause less.
- The tired_walk / box slide FAILs were already there before this change.
- The scorecard is unchanged at 0.537.

Test: `tests/humanoid/look.test.ts` (fixtures in `tests/humanoid/look-fixtures.json`).
