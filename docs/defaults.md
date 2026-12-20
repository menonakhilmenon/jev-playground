# Defaults and polish (improvement 12)

This change picks the defaults for the features that used to be opt-in. The decisions were made with the judges
from improvement 10 (`docs/judges.md`):

- **combined judge**: `judgeHumanoid(..., { rewardMode: 'combined' })`, score = 0.2 x intent + 0.8 x motion;
- **astra pairwise**: `gpt-6.3-astra` comparing two evidence boards, run in both orders. When the two orders
  disagree, the result counts as a tie.

Everything was rerun with `scripts/defaults-eval.ts` (record / judge / export / compose).

## Decisions

| feature | default now | request field (absent = default) | dashboard | why (details below) |
|---|---|---|---|---|
| Real motion | **auto: whole-body acts only** | `realMotion: 'auto' \| true \| false` | Off / **Auto** / On | Combined judge prefers it on whole-body acts; astra ties it there. Plain walks lost astra in all 4 comparisons. Arm gestures lost earlier. |
| Real-motion fallback | **on** (inside self-correct) | `selfCorrect` options `segmentFallback` | – | Restores the reading of the prompt that real motion cost (astra prompt-match 26-18 vs no fallback) |
| Layered timeline | **auto: simultaneous-action prompts** ("while", "at the same time", "as he walks") | `timeline: 'auto' \| true \| false` | Off / **Auto** / On | On "while" prompts astra prefers it 8-4 (natural 7-3). On everything else the beat path reads better (whole-body prompt-match 3-10). |
| Self-correct light | on (unchanged; the dashboard already defaulted to it) | `selfCorrect` | toggle on | Neutral on these judges (see caveats); it hosts the real-motion fallback |
| Anchoring (named moves) | on (unchanged) | – | – | Anchored cards always stay on the beat path |
| Lively | on (unchanged) | – | – | – |
| 100STYLE style idle (2026-12-20) | **on: idle only, prompt style words** | `gaitStyle: 'off' \| 'idle' \| 'gait' \| 'style100' \| 'style100-script'` (absent = idle only; `'gait'` = the opt-in styled walk v2) | **Style idle: on** / Off | Astra 11-3 on the 32-prompt set (7 changed / rep), realism 0.574 → 0.580. Accepted cost: styled clips rarely hold still (frozen 0.12 → 0.03). Gait and posture stay opt-in. [docs/gait-style.md](gait-style.md#default-idle-only-2026-12-20) |

Style idle stacks with the opt-in "Idle: Lively" toggle (×1.5) only up to the style100 clamp, ×1.6 in all.

The env overrides are `REAL_MOTION=off|auto|on` and `TIMELINE=off|auto|on`. Old clients still work: `realMotion: true`
and `timeline: true` mean On, and `false` means Off.

## Evidence

The sets add up to **n = 67**:

- eval20 (20);
- overlap (6);
- a broad57 subset (23);
- named moves (8: gangnam, ymca, macarena, floss, dab, salute, chicken, victory);
- simul (10 "while" prompts).

Each prompt is a fresh service run. Retrieval uses a leakage-excluded motion library: a prompt never retrieves its own
source take. Cells are **A wins - B wins (ties)**.

### Noise floor (null A/B: the same config run twice)

| | combined | astra overall | astra natural | astra prompt |
|---|---|---|---|---|
| current_b vs current (n=67) | 28-19 (20) | 23-27 (17) | 25-26 (16) | 20-22 (25) |

Any overall margin of about 9 or less is noise. Per-category cells with n < 10 are anecdotes.

### Real motion

| comparison (whole-body acts, n=18) | combined | combined motion | combined intent | astra overall | astra prompt |
|---|---|---|---|---|---|
| auto vs current (no self-correct) | 10-5 | 12-4 | – | 7-9 | 4-12 |
| stack (auto + SC) vs current_sc | 10-5 (3) | 14-1 (3) | 4-13 (1) | 6-9 (3) | 4-12 (2) |
| stack_auto (+ fallback) vs current_sc | 11-3 (4) | 9-3 (6) | 9-5 (4) | 7-7 (4) | 5-6 (7) |
| final vs current_sc | 9-6 (3) | 7-5 (6) | 9-8 (1) | 8-9 (1) | 4-8 (6) |

| plain walks (n=5) | astra overall |
|---|---|
| auto vs current | 0-4 |
| auto vs same decision from poses | 0-4 |
| stack vs current_sc | 0-5 |
| stack_auto vs current_sc | 0-5 |

Plain walks were removed from auto. After that, walks are poses again, and final vs current_sc on walks is astra
2-2, which is noise.

**Paired check: the same decisions with segments stripped (auto vs auto~poses, the 20 prompts that played a
segment).**

- Realism v2 favours real motion 19-0.
- Combined motion favours it 13-4.
- Every intent reader prefers the poses version: matchesPrompt 6-14, videoIntent 4-15, astra prompt 2-17.

This is the trade-off. A recorded take moves like a person, but a generic take reads less clearly as *the* action the
prompt asked for (a kick that turns into a boxing shuffle, a theatrical bow that is a small nod). The fallback
handles this per beat:

1. Self-correct already verifies every beat ("does the frame show the action?").
2. A segment beat that fails its intent check, or scores below `SEGMENT_FALLBACK_BELOW = 0.55`, is re-verified
   staged from poses.
3. The poses version is kept only when that beat then verifies better, with no new Tier 1 hard fail.

Results for the fallback:

- With it, segments played drop from 27 to 12 of 67 prompts.
- Intent comes back: combined intent 13-5 on whole-body acts, and astra prompt 26-18 overall vs `stack`.
- Some realism is given up: combined motion 3-11 on whole-body acts.

**Is realism v2 in-sample on the segment takes?** No. Scoring the same 20 pairs with the CV fold that never saw that
performer (`judgeRealismV2(..., { groupKey })`) gives 20-0 for real motion, mean 0.355 vs 0.193. With the full model
it was 19-1, 0.357 vs 0.177. So the realism gain is not leakage.

### Layered timeline

| timeline vs current | n | combined | combined motion | astra overall | astra natural | astra prompt |
|---|---|---|---|---|---|---|
| "while" prompts | 13 | 5-6 (2) | 4-5 (4) | **8-4 (1)** | **7-3 (3)** | 6-4 (3) |
| overlap (sequential) | 3 | 1-0 (2) | 1-0 (2) | 3-0 (0) | 3-0 (0) | 1-1 (1) |
| whole-body acts | 18 | 9-7 (2) | 10-4 (4) | 5-10 (3) | 11-6 (1) | **3-10 (5)** |
| arm gestures | 14 | 4-5 (5) | 4-7 (3) | 6-7 (1) | 6-5 (3) | 2-7 (5) |
| all | 67 | 25-27 (15) | 25-24 (18) | 30-30 (7) | 34-22 (11) | 18-27 (22) |

Latency is about the same (P50 3335 vs 3615 ms, P95 13591 vs 15278 ms).

The timeline moves more naturally overall (astra natural 34-22), but it reads the prompt worse on single actions
(prompt 18-27, whole-body acts 3-10). Where the prompt asks for two things at once it wins on both counts. So the
default is **auto**, routed by `SIMULTANEOUS_RE` in `src/server/humanoid.ts`. The same pattern holds with
self-correct and real motion on: stack_auto vs stack on "while" prompts gives astra 9-4.

The three cheap fixes ran before this A/B (all in `src/humanoid/timeline/`):

1. **Knee-bend legs.** The legs question tells the model that a curtsey or dip is `crouch` or deeper. A deterministic
   override also maps stay or hop plus `stand` plus knee-bend wording to `crouch`.
2. **Thin bows.** A spine bow goes to full size. `deriveFollows` (in compile) adds a head `look_down` follow action
   120 ms after a spine bow when nothing else drives the head.
3. **Look down.** A written "look down" keeps gaze `down`, so the gaze-to-viewer cap in `capEmotion` no longer
   overrides it.

### The new default stack vs the current dashboard default

`current_sc` is the dashboard as it was: beat path, lively, anchoring, self-correct light, real motion off and
timeline off. `final` is the new default: real motion auto (whole-body acts), the fallback, timeline auto,
self-correct light, lively and anchoring. The sets are eval20 + broad subset + simul (n = 53; named moves are anchored
and unchanged by this config).

| category | n | combined | mean | combined motion | combined intent | astra overall | astra natural | astra prompt |
|---|---|---|---|---|---|---|---|---|
| whole-body act | 18 | 9-6 (3) | 0.417 / 0.412 | 7-5 (6) | 9-8 (1) | 8-9 (1) | 8-7 (3) | 4-8 (6) |
| overlap ("while") | 10 | 5-5 (0) | 0.386 / 0.373 | 7-2 (1) | 6-4 (0) | 5-3 (2) | **7-2 (1)** | 5-4 (1) |
| arm gesture | 14 | 4-6 (4) | 0.429 / 0.436 | 3-0 (11) | 5-8 (1) | 7-6 (1) | 7-6 (1) | 2-4 (8) |
| plain walk | 5 | 1-3 (1) | 0.438 / 0.461 | 2-3 (0) | 1-4 (0) | 2-2 (1) | 2-2 (1) | 0-1 (4) |
| styled walk | 3 | 1-1 (1) | 0.461 / 0.461 | 0-2 (1) | 2-1 (0) | 2-1 (0) | 1-2 (0) | 2-1 (0) |
| idle | 3 | 1-1 (1) | 0.394 / 0.389 | 1-0 (2) | 2-1 (0) | 0-2 (1) | 0-1 (2) | 1-1 (1) |
| **all** | 53 | 21-22 (10) | 0.418 / 0.417 | **20-12 (21)** | 25-26 (2) | 24-23 (6) | 25-20 (8) | 14-19 (20) |

The earlier stack_auto run (walks still on real motion, n=67 including named moves) gave combined 27-22, motion 28-19
and astra 26-32 vs current_sc. Its plain walks were astra 0-5, which is the reason walks were removed.

Reading of the table:

- **Overall:** at parity with the old default on both judges. That is within the noise floor; no category has a
  significant loss.
- **Combined motion:** gains 20-12.
- **"While" prompts:** improve on astra natural (7-2) and combined motion (7-2).
- **Tier 1:** 0 hard-fail clips in every variant.
- **Offline scorecard (eval20 realism, `docs/quality/history.md`):** defaults-current 0.542, defaults-final 0.567.

### Self-correct light (unchanged default, measured for the record)

| current_sc vs current (n=67) | combined | combined intent | astra overall | latency P50 / P95 |
|---|---|---|---|---|
| | 23-24 (20) | 36-22 (9) | 28-30 (9) | 8496 / 24296 ms vs 3615 / 15278 ms |

On these judges self-correct light is neutral overall, with a small gain on combined intent, and it costs about 5 s
at P50. It stays on because it was already the dashboard default, it hosts the real-motion fallback, and its value is
per-beat check reading that these whole-clip judges see only weakly. It is the obvious thing to revisit if latency
matters more than that.

## Latency of the default path

The figures are end-to-end server runs, including the script writer, decisions, staging and self-correct light
(render + verify).

| set | P50 | P95 |
|---|---|---|
| final, eval20 + broad + simul (n=53) | 7073 ms | 14061 ms |
| stack_auto, all 67 incl. named moves | 6620 ms | 27124 ms |
| old dashboard default (current_sc), same 53 | 7887 ms | 13846 ms |
| no self-correct (current), same 53 | 3226 ms | 8793 ms |

The P95 tail comes from anchored named moves, where self-correct verifies more beats. The real-motion and timeline
defaults themselves add no measurable latency: the motion-kind question rides in the existing Decisions call.

## Polish

- **Labels.** "System 0 / 1 / 2" became **Code / Decision model / LLM** everywhere user-visible: header cards, panel
  titles, baselines ("Rules-only (code)", "LLM-only", "Decisions (decision model + LLM on escalation)"), and
  tooltips. "Kill System 2" became **LLM off**.
- **Follow camera** (`src/app/render.ts`, `followFocus` in `src/humanoid/stage.ts`). When the root travels more than
  0.6 m, the render page and the contact sheets frame the figure, not the whole path, and the camera follows a
  smoothed root (mean over 400 ms). Walk sheets are no longer a tiny figure on a big floor. Use `?follow=0|1` or
  `api.setFollow`; the default is auto.
- **Reward breakdown in the judge panel.** It has two columns, "Does what was asked" (0.2) and "Moves naturally" (0.8),
  with each component's bar (Tier 2 prompt match, motion-board intent, move reference / realism v2, motion-board
  naturalness, Tier 1), gate and cap notes, and the old reward muted. The server sends `judge.breakdown`.
- The dashboard toggles are now Off / Auto / On segmented controls, and each label stays on the same line as its
  control.

## Caveats

- Astra and the combined judge disagree about real motion. The combined judge's motion side (realism v2) is
  trained on mocap and rewards any real take; astra reads the board and rewards the clearest version of the named
  action. The fallback and the whole-body-only gate are the compromise.
- No human ratings exist yet for real-motion clips (`docs/ratings.md`). Those would settle the disagreement.
- Per-category cells are small (n = 3 to 18), and the noise floor is wide.
- The eval uses self-correct light without global (contact-sheet) checks, the same as the dashboard's non-feedback
  runs.
