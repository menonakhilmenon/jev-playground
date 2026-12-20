# Pipeline experiments: noise floor, subtree loop, parameter sweep, pipeline changes

Summary (2026-12-14):

- **Noise floor.** Five regenerations of the default pipeline (fresh script and seed each) differ by up to ±5 astra
  wins of 32 and ±0.015 eval20 realism with nothing changed. Earlier one-rep A/Bs smaller than that were noise.
- **Multi-pass subtree loop** (critique per subtree → re-decide only the flagged subtrees → gate, 1-3 passes; LLM /
  vision / both critics; top-down or critique-first; before or after self-correct; structural whole-part poses): no
  measurable gain. Gated it changes ≤ 3 of 24 prompts; ungated it changes 12-18 and the held-out judge prefers base.
  It stays as an opt-in request field.
- **Best-of-K** on the combined judge raises that judge (+0.027 at K=4) but not the held-out one (13-13).
- **Sweep.** Idle-layer strength is the only knob the held-out judge reacts to: ×1.5 wins astra 15-6, 19-5, 22-2 on
  three regenerations with realism unchanged. It is now an opt-in "Lively" idle toggle. Self-correct light is neutral
  on both judges and costs ~4 s per run.
- **Defaults unchanged**: nothing beats the floor on both the held-out judge and realism.

Code: `scripts/pipeline-eval.ts` (harness), `src/humanoid/direct/subtree.ts` (the subtree loop, opt-in request field
`subtreeLoop`), `src/server/humanoid.ts` (hook), eval-only knobs `ScriptVariant.beats`, `BeatPlan.staging`,
`HUMANOID_COMPILE`; lively idle: `IDLE_LIVELY` / `parseIdleRequest` (`src/humanoid/idle.ts`), `SequenceDecision.idle`, the
"Idle" toggle in the dashboard. Tests: `tests/humanoid/subtree.test.ts`, `tests/humanoid/idle-lively.test.ts`. Reports: `out/pipeline/*.md` (not committed).

## Setup

Everything runs through the UI server path (`HumanoidService.run`, UI defaults: script writer fast (gpt-6-luna),
self-correct light, real motion auto, timeline auto, critic off, tree off, coupling off) on the 32 prompts of the tree
and coupling A/Bs: eval20, 8 extras (walk-while-waving, emotional, bow, gangnam, YMCA, jump, proud walk,
look-and-point) and 4 Gangnam seeds. Motion-library retrieval excludes each eval20 prompt's own take.

A spec is `<variant>@<rep>`. A rep fixes the script namespace and the seed:

- `base@1` ... `base@5` are five independent regenerations: a fresh script from the writer and a fresh seed each. This
  is what a user gets when they press Generate twice.
- Every other variant of rep r stages the **same memoised script with the same seed** as `base@1`. With the script
  and seed fixed the rest of the pipeline turned out to be deterministic: the loop variants reproduce `base@1`
  exactly on every prompt they do not change (31-32 of 32 identical clips). So `variant@1` vs `base@1` isolates the
  variant, and `base@k` vs `base@1` is the regeneration noise a variant has to beat.
- Virtual specs need no new generation: `k:<knob>@1` recompiles `base@1`'s decisions with a compile knob
  (`k:<knob>/<variant>@r` recompiles `variant@r`'s), and
  `bok<K>@1` picks the best of K other base reps by the combined judge.

Judges: the combined judge (default reward, docs/judges.md) per clip; astra pairwise (gpt-6.3-astra on evidence
boards, both orders, disagreement = tie) per pair, the held-out judge for everything that selects on the combined
judge or its board component; intent = the combined judge's intent part; eval20 realism = the quality scorecard on each
spec's eval20 decisions (per-prompt paired diff, bootstrap CI); pops/s at 60 fps; Tier 1 hard-fail clips; the Gangnam
guards (structural-metrics). Latency figures from the eval runs are inflated (8 runs in parallel, 3 shared renderers);
the latency table at the end was measured separately.

## 1. The noise floor (5 regenerations of the default pipeline)

The old `flat_b` floor repeated `flat` on 25 of 32 prompts because it reused the memoised script and the same seed;
with those fixed the pipeline is deterministic, so it measured almost nothing. Here every rep writes a new script and
draws a new seed: **0 of 32 clips are identical between any two reps.**

| per prompt, over 5 reps (32 prompts) | mean |
|---|---|
| combined judge: sd / range (max − min) | 0.027 / 0.065 |
| eval20 realism: sd | 0.039 |
| rep means, combined | 0.432, 0.435, 0.429, 0.433, 0.435 (spread 0.006) |
| rep means, eval20 realism | 0.561, 0.559, 0.573, 0.557, 0.566 (spread 0.016) |

The widest prompts: walk_normal (combined range 0.21), raise-up-both-hands (0.16), guide (0.13), call (0.12). Dance and
anchored prompts barely move (gangnam 0.02-0.06): the card stages them.

Null comparisons (the same pipeline regenerated):

| null pair (n = 32) | combined W-L (T) | combined diff [95% CI] | intent W-L | astra overall | astra natural | astra prompt | realism diff [CI] | pops/s diff [CI] |
|---|---|---|---|---|---|---|---|---|
| base@2 vs base@1 | 14-8 (10) | +0.003 [−0.020, 0.026] | 15-15 | 10-15 (7) | 10-15 (7) | 10-9 (13) | −0.002 [−0.028, 0.026] | −0.67 [−1.50, −0.04] |
| base@3 vs base@1 | 9-15 (8) | −0.002 [−0.013, 0.009] | 11-19 | 11-14 (7) | 9-15 (8) | 8-7 (17) | +0.012 [−0.005, 0.031] | −0.31 [−0.80, 0.12] |
| base@3 vs base@2 | 9-16 (7) | −0.006 [−0.024, 0.016] | 12-20 | 13-13 (6) | 11-13 (8) | 6-7 (19) | +0.014 [−0.010, 0.037] | +0.36 [−0.22, 1.29] |

What a variant must beat: a combined mean diff larger than ~0.006 with a CI excluding 0; an astra overall margin
larger than ~5 of 32 (null margins were −5, −3, 0); an eval20 realism diff above ~0.015; intent W-L swings of ±8 are
noise (12-20 in a null). Pops differ by up to 0.7/s between regenerations, so a pops change below that is noise too.
The Gangnam guards are identical in every rep (reins front 0.241, lasso radius 0.185 at 1.007 loops, bounce 0.092, knee
lift 0.140, off-hand 0.270, 0 impossible frames): the card owns them.

## 2. Best-of-K (pipeline change i)

Generate K times, keep the clip the combined judge scores highest. Evaluated offline from the base reps: `bokK@1` = the
best of K of base@2..5, compared with base@1 (and `pickK@1`, the K-th rep with no selection, as the null control).

| vs base@1 | combined W-L (T) | combined diff [CI] | astra overall | astra natural | astra prompt | realism a / b |
|---|---|---|---|---|---|---|
| pick1 (null: base@2) | 14-8 (10) | +0.003 [−0.020, 0.026] | 10-15 (7) | 10-15 | 10-9 | 0.559 / 0.561 |
| bok2 | 15-4 (13) | +0.019 [0.005, 0.035] | 12-14 (6) | 11-14 | 10-7 | 0.570 / 0.561 |
| bok4 | 21-3 (8) | +0.027 [0.013, 0.043] | 13-13 (6) | 10-14 | 10-4 | 0.567 / 0.561 |

The selection judge goes up as expected (it is the thing being maximised); the held-out judge does not move (13-13)
and realism is inside the regeneration noise. Best-of-K on the combined judge buys combined-judge score, not motion
a second judge prefers. Not adopted; it would also cost K generations plus K judgings (about 20 s more per prompt).

## 3. The multi-pass subtree loop

`src/humanoid/direct/subtree.ts`, opt-in request field `subtreeLoop` (`true` or `{ passes, critic, order, structural,
tolerance, minSeverity, force, gate, placement }`). One pass:

1. **Critique per subtree.** A critic reads the script, the decided poses per beat and part, what was measured at
   each beat's key moment (the part's actual pose and the intensity it played at), the coordination statistics
   against the mocap means and any failing Tier 1 checks, and returns problems tagged with a subtree (legs/root,
   torso/head, left arm, right arm), the beat and a severity. Critics: `llm` (gpt-6.3-astra on the text evidence),
   `vision` (gpt-5.5 on the rendered evidence board plus the same text), `both` (merged). The critic is told that the
   engine owns foot sliding, timing and gait mechanics.
2. **Re-decide only the flagged subtrees.** One Decisions call (gpt-6-luna) asks a choice question per flagged
   (beat, part) with the critic's note, the current pick named, and (when `structural`) numeric questions for a
   whole-part custom target (the tree's structural edit). A part that played at reduced intensity also gets a
   full-intensity candidate. Order `critique` re-decides every flagged subtree in one call; `topdown` re-decides
   legs → torso → arms, one call each, each seeing the previous ones.
3. **Gate.** Candidates: all flagged subtrees together, each subtree alone, and the structural custom pose. A candidate
   is kept only if it has no more Tier 1 hard fails, its board score (the vision judge, `videoAbsolute`) is not lower
   than before (`tolerance`), and the clip changed. The best passing candidate is kept; rejected ones are listed back
   to the critic next pass.
4. Repeat for `passes` (1-3). Placement `pre_sc` (default: before self-correct, so self-correct still polishes) or
   `post_sc` (after self-correct, before the actor-critic). Skipped for anchored moves (the card owns them) and
   timeline prompts; it applies to 24 of the 32 prompts.

### Results (rep 1: same script and seed as base@1, so every unchanged prompt is an identical clip)

Variants: `llmN` = LLM critic, N passes; `vis1` vision critic; `both1` both critics; `td1` top-down order; `post1`
after self-correct; `struct1` with structural (custom whole-part pose) candidates; `luna1` LLM critic on gpt-6-luna;
`tol1` gate tolerance 0.03; `force1` the current pick is removed from the options (the critic said it is wrong);
`free1` force + **no board-score gate** (only "no new hard fail"); `free_struct1` no gate + structural + flags from
severity 0.3. All 1 pass with the LLM critic, critique-first order, before self-correct unless named otherwise.

| variant | prompts changed | combined W-L (T) | combined diff [CI] | astra overall | astra natural | astra prompt | intent W-L | realism diff | pops/s diff | loop p50 (loaded) |
|---|---|---|---|---|---|---|---|---|---|---|
| loop_llm1 | 1/24 | 1-0 (31) | +0.001 [0.000, 0.002] | 1-0 (31) | 1-0 (31) | 0-0 (32) | 0-0 | +0.000 | +0.04 | 4.5 s |
| loop_llm2 | 2/24 | 1-1 (30) | +0.000 [−0.001, 0.002] | 1-1 (30) | 1-1 (30) | 0-1 (31) | 0-1 | −0.001 | +0.02 | 5.1 s |
| loop_llm3 | 1/24 | 0-1 (31) | −0.000 [−0.001, 0.000] | 0-1 (31) | 0-1 (31) | 0-1 (31) | 0-1 | −0.001 | −0.02 | 5.0 s |
| loop_vis1 | 1/24 | 0-0 (32) | +0.000 | 0-0 (32) | 0-1 (31) | 1-0 (31) | 1-0 | +0.006 | −0.00 | 7.3 s |
| loop_both1 | 1/24 | 0-0 (32) | +0.000 | 0-0 (32) | 0-1 (31) | 1-0 (31) | 1-0 | +0.006 | −0.00 | 7.1 s |
| loop_td1 | 2/24 | 1-1 (30) | +0.000 [−0.001, 0.002] | 1-1 (30) | 1-1 (30) | 0-1 (31) | 0-1 | −0.001 | +0.02 | 4.9 s |
| loop_post1 | 1/24 | 1-0 (31) | +0.002 [0.000, 0.008] | 0-1 (31) | 0-1 (31) | 1-0 (31) | 1-0 | +0.001 | +0.00 | 4.8 s |
| loop_struct1 | 2/24 | 1-0 (31) | +0.002 [0.000, 0.005] | 1-0 (31) | 0-1 (31) | 1-0 (31) | 1-0 | +0.007 | −0.00 | 5.3 s |
| loop_luna1 | 0/24 | 0-0 (32) | 0 | 0-0 | 0-0 | 0-0 | 0-0 | 0 | 0 | 3.2 s |
| loop_tol1 | 2/24 | 1-0 (31) | +0.002 [0.000, 0.005] | 1-1 (30) | 1-1 (30) | 1-0 (31) | 2-0 | +0.002 | +0.00 | 5.3 s |
| loop_force1 | 3/24 | 1-0 (31) | +0.003 [0.000, 0.010] | 2-0 (30) | 2-1 (29) | 2-1 (29) | 2-1 | +0.006 | −0.03 | 11.2 s |
| loop_free1 (no gate) | 12/24 | 6-4 (22) | +0.001 [−0.009, 0.011] | 3-6 (23) | 3-7 (22) | 3-4 (25) | 6-5 | +0.005 | −0.31 | 8.5 s |
| loop_free_struct1 (no gate) | 18/24 | 7-9 (16) | −0.006 [−0.020, 0.007] | 6-10 (16) | 6-10 (16) | 6-7 (19) | 9-9 | −0.010 | −0.73 | 9.6 s |

Unloaded (2 runs in parallel) the loop adds p50 6.8 s / p95 9.4 s (`both`, 1 pass) and 6.0 s / 9.1 s
(LLM critic + structural) on top of the ~8 s flat run.

Pass-1 diagnostics (rep 1, 24 prompts): the LLM critic flagged something on 13 prompts, vision on 21, both on 23;
re-decisions produced 3 / 6 / 9 candidate clips that differed from the current one, and the gate passed 1 / 1 / 1. The
structural variant produced 9 candidates and passed 2. What happens in between:

- **The re-decision mostly keeps the pick.** The Decisions model, shown the critic's note and the alternatives, picks
  the same library pose for most flagged parts even with no hysteresis and the instruction to keep it only if the
  problem is not in the pose choice. Removing the current pick (`force1`) gives more candidates but the gate rejects
  most of them.
- **Most critique is about things the pose choice does not own**: timing, amplitude, "stiff", walk mechanics. Leg and
  arm re-picks on gait beats compile to the identical clip (the gait owns the legs and the arm swing).
- **The candidates are worse on the board judge**, e.g. "call: left arm cover_face → rest" drops 0.450 → 0.361. When
  the gate is removed (`free1`, `free_struct1`) the loop changes 12-18 of 24 prompts and the held-out judge prefers
  base (3-6, 6-10), pops get worse, realism does not move. So the gate is doing its job: the critic's proposals are not
  improvements on average, and the few that pass do not move anything measurable.
- Kept examples that are improvements on inspection: guide (right arm point_forward → arm_out_side while guiding;
  board 0.536 → 0.548); bye-tired (a custom tired half-wave; 0.291 → 0.381); jump (custom legs and arms; 0.336 →
  0.392).

More passes do not help (a second pass adds at most one change, kick, which both judges score as a loss), top-down ordering is identical to one-shot on
these prompts, and LLM vs vision vs both differ only in how much they flag. **The loop is not adopted.** It stays as an
opt-in request field (`subtreeLoop`) with tests, no UI toggle.

## 4. Parameter sweep (one at a time, rep 1)

Each row changes one thing against `base@1` (same script and seed unless the knob changes the writer). Pipeline knobs
are real runs; `k:` rows recompile base@1's decisions with a compile option (`HUMANOID_COMPILE`, eval only). Defaults:
writer luna (fast), self-correct light, real motion auto, critic off, tree off, coupling off, overlap lag 0.4, idle
strength 1, lively on, secondary motion on (auto style). `same` = identical clips out of 32. Latency is p50 under the
loaded eval (base 7.9 s); see section 6 for unloaded numbers.

| variant | same | combined W-L (T) | combined diff [CI] | intent W-L | astra overall | astra natural | astra prompt | realism | realism diff [CI] | pops/s diff [CI] | hard fails a/b | p50 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| writer_astra | 1 | 8-15 (9) | −0.007 [−0.020, 0.008] | 11-17 (4) | 12-9 (11) | 14-10 (8) | 11-7 (14) | 0.558 | −0.003 [−0.032, 0.029] | −0.83 [-1.61, −0.15] | 0/0 | 18.4 s |
| beats_fewer | 0 | 11-13 (8) | −0.003 [−0.020, 0.018] | 13-15 (4) | 19-11 (2) | 18-11 (3) | 11-7 (14) | 0.571 | +0.010 [−0.020, 0.042] | −0.29 [−0.74, 0.07] | 0/0 | 8.3 s |
| beats_more | 0 | 11-14 (7) | −0.010 [−0.026, 0.006] | 10-20 (2) | 15-14 (3) | 15-14 (3) | 9-10 (13) | 0.557 | −0.003 [−0.030, 0.026] | −0.69 [-1.55, −0.03] | 0/0 | 12.6 s |
| sc_off | 18 | 7-4 (21) | +0.012 [0.003, 0.023] | 4-9 (19) | 4-4 (24) | 4-4 (24) | 6-3 (23) | 0.564 | +0.003 [−0.006, 0.014] | +0.01 [−0.17, 0.16] | 0/0 | 1.0 s |
| sc_full | 17 | 5-4 (23) | −0.000 [−0.005, 0.004] | 7-7 (18) | 7-4 (21) | 7-4 (21) | 3-4 (25) | 0.565 | +0.004 [−0.004, 0.012] | −0.01 [−0.14, 0.09] | 0/0 | 22.9 s |
| rm_off | 25 | 0-1 (31) | −0.000 [−0.001, 0.001] | 1-4 (27) | 2-0 (30) | 2-0 (30) | 1-0 (31) | 0.563 | +0.002 [0.000, 0.006] | −0.00 [−0.04, 0.03] | 0/0 | 7.2 s |
| rm_on | 23 | 5-1 (26) | +0.004 [−0.000, 0.008] | 3-5 (24) | 1-3 (28) | 1-3 (28) | 1-3 (28) | 0.558 | −0.003 [−0.006, 0.000] | −0.47 [-1.14, 0.01] | 0/0 | 8.0 s |
| tree | 20 | 6-4 (22) | +0.000 [−0.010, 0.010] | 3-8 (21) | 4-3 (25) | 4-2 (26) | 3-1 (28) | 0.559 | −0.002 [−0.008, 0.003] | −0.09 [−0.21, 0.04] | 0/0 | 8.9 s |
| coupling | 0 | 4-10 (18) | −0.003 [−0.008, 0.003] | 10-18 (4) | 3-3 (26) | 3-3 (26) | 3-1 (28) | 0.562 | +0.001 [−0.002, 0.005] | −0.05 [−0.20, 0.05] | 0/0 | 7.8 s |
| revise | 0 | 7-13 (12) | −0.005 [−0.026, 0.017] | 10-21 (1) | 9-14 (9) | 10-14 (8) | 6-11 (15) | 0.577 | +0.016 [−0.011, 0.044] | −0.37 [-1.01, 0.23] | 0/0 | 13.5 s |
| staging | 2 | 11-11 (10) | +0.002 [−0.009, 0.014] | 13-14 (5) | 10-10 (12) | 9-10 (13) | 8-6 (18) | 0.570 | +0.010 [−0.011, 0.030] | −0.26 [−0.59, 0.02] | 0/0 | 9.0 s |
| critic_fast | 11 | 11-2 (19) | +0.006 [0.000, 0.012] | 16-4 (12) | 8-4 (20) | 8-4 (20) | 3-1 (28) | 0.558 | −0.003 [−0.016, 0.008] | −0.04 [−0.20, 0.10] | 0/0 | 44.3 s |
| k:ovl0 | 0 | 6-12 (14) | −0.006 [−0.012, 0.002] | 12-16 (4) | 7-14 (11) | 6-15 (11) | 5-1 (26) | 0.562 | +0.002 [−0.014, 0.017] | +0.37 [0.12, 0.67] | 0/0 | 7.9 s |
| k:ovl02 | 0 | 6-14 (12) | −0.006 [−0.015, 0.001] | 12-16 (4) | 4-10 (18) | 4-11 (17) | 4-2 (26) | 0.569 | +0.008 [−0.004, 0.022] | +0.30 [0.13, 0.48] | 0/0 | 7.9 s |
| k:ovl06 | 0 | 5-11 (16) | −0.003 [−0.010, 0.005] | 9-16 (7) | 6-13 (13) | 6-13 (13) | 2-3 (27) | 0.567 | +0.006 [−0.009, 0.023] | +0.03 [−0.20, 0.26] | 0/0 | 7.9 s |
| k:idle0 | 0 | 11-6 (15) | +0.003 [−0.003, 0.009] | 10-11 (11) | 0-26 (6) | 0-26 (6) | 0-3 (29) | 0.520 | −0.041 [−0.071, −0.013] | −0.04 [−0.10, 0.01] | 0/0 | 7.9 s |
| k:idle2 | 0 | 13-7 (12) | +0.005 [−0.004, 0.013] | 7-17 (8) | 16-6 (10) | 17-6 (9) | 3-7 (22) | 0.561 | +0.001 [−0.024, 0.029] | +0.18 [0.05, 0.36] | 0/0 | 7.9 s |
| k:lively_off | 0 | 4-14 (14) | −0.012 [−0.021, −0.004] | 8-24 (0) | 9-10 (13) | 10-10 (12) | 7-1 (24) | 0.547 | −0.014 [−0.034, 0.007] | −0.86 [-1.58, −0.26] | 0/0 | 7.9 s |
| k:sec_subtle | 0 | 7-11 (14) | −0.004 [−0.011, 0.003] | 13-16 (3) | 9-9 (14) | 9-9 (14) | 1-1 (30) | 0.579 | +0.018 [0.005, 0.034] | +0.05 [−0.09, 0.20] | 0/0 | 7.9 s |
| k:sec_natural | 0 | 8-8 (16) | −0.004 [−0.010, 0.002] | 8-16 (8) | 7-14 (11) | 7-14 (11) | 0-5 (27) | 0.571 | +0.011 [−0.006, 0.030] | +0.13 [−0.18, 0.66] | 0/0 | 7.9 s |
| k:sec_off | 26 | 0-6 (26) | −0.006 [−0.010, −0.001] | 0-5 (27) | 0-6 (26) | 0-6 (26) | 0-0 (32) | 0.561 | +0.000 [0.000, 0.000] | −0.35 [−0.63, −0.09] | 0/0 | 7.9 s |
| k:idle15 | 0 | 8-12 (12) | −0.006 [−0.013, 0.002] | 8-15 (9) | 15-6 (11) | 16-6 (10) | 3-6 (23) | 0.569 | +0.009 [−0.004, 0.023] | +0.05 [−0.09, 0.21] | 0/0 | 7.9 s |
| k:idle3 | 0 | 17-5 (10) | +0.011 [0.002, 0.020] | 9-15 (8) | 15-9 (8) | 16-8 (8) | 4-14 (14) | 0.535 | −0.026 [−0.060, 0.009] | +0.39 [0.10, 0.74] | 1/0 | 7.9 s |
| k:idle2_sub | 0 | 15-9 (8) | +0.004 [−0.004, 0.012] | 12-15 (5) | 17-7 (8) | 17-7 (8) | 4-4 (24) | 0.575 | +0.014 [−0.008, 0.042] | +0.37 [0.10, 0.64] | 0/0 | 7.9 s |
| k:idle2_ovl06 | 0 | 13-10 (9) | +0.002 [−0.006, 0.010] | 11-19 (2) | 16-6 (10) | 17-5 (10) | 4-9 (19) | 0.561 | +0.000 [−0.025, 0.028] | +0.26 [−0.02, 0.54] | 0/0 | 7.9 s |
| k:idle2_ovl02 | 0 | 11-10 (11) | +0.001 [−0.007, 0.008] | 12-16 (4) | 17-7 (8) | 18-6 (8) | 7-7 (18) | 0.563 | +0.002 [−0.023, 0.029] | +0.43 [0.20, 0.65] | 0/0 | 7.9 s |
| k:idle2_ovl06_sub | 0 | 15-6 (11) | +0.006 [−0.002, 0.016] | 9-19 (4) | 17-5 (10) | 18-4 (10) | 3-6 (23) | 0.564 | +0.004 [−0.021, 0.029] | +0.31 [0.04, 0.57] | 0/0 | 7.9 s |
| k:sub_ovl06 | 0 | 9-10 (13) | −0.003 [−0.010, 0.005] | 12-18 (2) | 4-12 (16) | 4-13 (15) | 2-4 (26) | 0.566 | +0.005 [−0.008, 0.019] | +0.13 [−0.11, 0.37] | 0/0 | 7.9 s |

Knob legend: `writer_astra` = script writer gpt-6.3-astra (quality) instead of luna; `beats_fewer` / `beats_more` = the
writer is told to use fewer, longer beats / more, shorter beats; `sc_off` / `sc_full` = no self-correct / self-correct
3 rounds with reference images and script level; `rm_off` / `rm_on` = real motion off / always; `tree` = decision tree
mode; `coupling` = joint-angle coupling on; `revise` = the writer revises its own script once; `staging` = an LLM
blocking pass (below); `critic_fast` = actor-critic fast. `k:ovlX` = overlap drag 0 / 0.2 / 0.6 (default 0.4);
`k:idleX` = idle strength 0 / 1.5 / 2 / 3 (default 1); `k:lively_off` = no liveliness layer; `k:sec_*` = secondary
motion subtle / natural / off; combinations join with `_` (`idle2_ovl06_sub` = idle 2 + overlap 0.6 + secondary subtle).

Reading the table against the noise floor (astra margin > ~5, realism > ~0.015, combined > ~0.006 with CI off 0):

- **Idle strength is the only knob the held-out judge cares about.** Every idle ≥ 1.5 row wins astra overall by 9-12
  (15-6 to 18-4); idle 0 loses it 0-26 and costs realism −0.041. Idle 3 starts to cost realism (−0.026), prompt match
  (4-14) and a hard fail.
- **Self-correct off** changes 14 of 32 clips, gains combined (+0.012, CI off 0), astra 4-4, realism +0.003, and the run
  drops by the self-correct time (4.0 s p50 unloaded, section 6).
- **Secondary subtle** is the only realism gain above the floor (+0.018, CI off 0) but astra 9-9.
- Liveliness off and secondary off lose on combined and pops (the layers do their job). Overlap 0 / 0.2 add pops.
- Nothing in the script writer moves both judges: astra writer is slower (18 s) with more pops; fewer beats wins astra
  19-11 on rep 1 only (see replication); more beats, revise and staging are inside the noise.
- Tree, coupling and real motion on/off reproduce their earlier docs: neutral.
- Actor-critic fast: combined 11-2 (it optimises a close relative of that judge), astra 8-4, 44 s p50.

### Replication on fresh scripts (reps 2 and 3) and the factorial

The three rows that beat or nearly beat a floor on rep 1 were re-run on base@2 and base@3 (different scripts and seeds),
plus the factorial of the two strongest knobs (idle × self-correct) and idle × beats:

| variant | rep | combined W-L | combined diff [CI] | intent W-L | astra overall | astra natural | astra prompt | realism diff [CI] | pops/s diff | p50 |
|---|---|---|---|---|---|---|---|---|---|---|
| idle 1.5 | 1 | 8-12 | −0.006 [−0.013, 0.002] | 8-15 | **15-6** | 16-6 | 3-6 | +0.009 [−0.004, 0.023] | +0.05 | – |
| idle 1.5 | 2 | 11-8 | +0.002 [−0.008, 0.011] | 11-13 | **19-5** | 18-5 | 2-5 | −0.001 [−0.013, 0.013] | +0.01 | – |
| idle 1.5 | 3 | 9-10 | +0.001 [−0.007, 0.009] | 10-14 | **22-2** | 22-2 | 6-4 | +0.002 [−0.016, 0.020] | +0.07 | – |
| idle 2 | 1 | 13-7 | +0.005 [−0.004, 0.013] | 7-17 | **16-6** | 17-6 | 3-7 | +0.001 [−0.024, 0.029] | +0.18 | – |
| idle 2 | 2 | 10-8 | +0.004 [−0.005, 0.014] | 5-16 | **19-6** | 19-5 | 3-8 | −0.004 [−0.023, 0.017] | +0.10 | – |
| idle 2 | 3 | 14-2 | +0.012 [0.005, 0.019] | 17-6 | **19-4** | 20-4 | 5-4 | −0.003 [−0.024, 0.017] | +0.17 | – |
| idle 2 + secondary subtle | 1 / 2 / 3 | 15-9 / 11-6 / 14-7 | +0.004 / +0.003 / +0.006 | 12-15 / 11-15 / 14-16 | **17-7 / 15-7 / 22-3** | | | +0.014 / +0.008 / +0.001 | +0.37 / +0.30 / +0.20 | – |
| idle 3 | 1 / 2 / 3 | 17-5 / 15-6 / 15-5 | +0.011 / +0.012 / +0.012 | 9-15 / 9-15 / 10-12 | 15-9 / 14-9 / 15-8 | | 4-14 / 4-11 / 2-12 | −0.026 / −0.016 / −0.026 | +0.39 / +0.18 / +0.16 | – |
| self-correct off | 1 | 7-4 | +0.012 [0.003, 0.023] | 4-9 | 4-4 | 4-4 | 6-3 | +0.003 [−0.006, 0.014] | +0.01 | 1.0 s |
| self-correct off | 2 | 10-3 | +0.011 [−0.000, 0.026] | 9-6 | 5-4 | 5-5 | 5-1 | +0.019 [−0.008, 0.048] | +0.59 | 2.0 s |
| self-correct off | 3 | 6-4 | +0.009 [−0.001, 0.023] | 6-7 | 4-3 | 5-2 | 4-2 | +0.007 [−0.012, 0.026] | +0.07 | 2.2 s |
| fewer beats | 1 | 11-13 | −0.003 | 13-15 | 19-11 | 18-11 | 11-7 | +0.010 | −0.29 | 8.3 s |
| fewer beats | 2 | 9-16 | −0.008 | 11-17 | 17-13 | 17-13 | 8-7 | −0.018 | +0.19 | 14.1 s |
| fewer beats | 3 | 16-9 | +0.008 | 17-14 | 11-13 | 10-15 | 8-5 | −0.006 | +0.04 | 24.5 s |
| idle 2 + self-correct off | 1 | 16-9 | +0.012 [0.000, 0.025] | 8-23 | **17-6** | 17-5 | 6-8 | −0.003 [−0.026, 0.020] | +0.17 | 1.0 s |
| idle 2 + self-correct off | 2 | 16-6 | +0.021 [0.005, 0.040] | 12-16 | **17-9** | 17-7 | 7-6 | +0.003 [−0.028, 0.036] | +0.62 | 2.0 s |
| idle 2 + self-correct off | 3 | 20-3 | +0.025 [0.015, 0.039] | 22-6 | **19-5** | 20-4 | 10-4 | −0.001 [−0.023, 0.021] | +0.16 | 2.2 s |
| idle 2 + secondary subtle + self-correct off | 1 | 17-8 | +0.016 [0.004, 0.028] | 11-16 | 19-7 | 18-7 | 9-5 | +0.008 [−0.010, 0.027] | +0.46 | 1.0 s |
| idle 2 + fewer beats | 1 | 12-14 | +0.001 | 12-14 | 24-6 | 25-6 | 11-7 | +0.014 | −0.11 | 8.3 s |

(p50 is end-to-end latency under the loaded eval; `–` = compile-only knob, same latency as base.)

- **More idle replicates.** Idle 1.5 wins astra 15-6, 19-5, 22-2 on three independent regenerations (pooled 56-13; the
  null pairs were 10-15, 11-14, 13-13). Realism is unchanged (+0.009, −0.001, +0.002) and pops do not move. It is not
  free on every sub-metric: frozen idle frames drop from 0.12 to 0.02-0.04 against the mocap's 0.15 (`pipeline-*` rows
  in docs/quality/history.md): the figure now moves more between movements than real people do, and the astra judge prefers that.
- **Self-correct light buys nothing measurable** on these judges at ~4 s per run (p50): astra 4-4, 5-4, 4-3, realism +0.003 to
  +0.019 (all CIs include 0), combined slightly better without it. This repeats docs/defaults.md ("neutral on these
  judges"). It also hosts the real-motion fallback; on these 32 prompts its absence did not cost prompt match (astra
  prompt 6-3, 5-1, 4-2 for off).
- **Fewer beats does not replicate** (19-11, 17-13, 11-13).
- The two strong knobs stack: idle 2 + self-correct off wins combined on all three reps (CI off 0 on two) and astra
  17-6, 17-9, 19-5, with realism flat, and the run is ~4 s shorter.

## 5. Pipeline changes tried

| change | what it does | result (rep 1 unless noted) | verdict |
|---|---|---|---|
| (i) best-of-K | K regenerations, keep the best by the combined judge | K=2: combined +0.019, astra 12-14; K=4: combined +0.027, astra 13-13 (section 2) | selection-judge gain only; not adopted |
| (ii) LLM blocking pass (`staging`) | before the decisions, gpt-6-luna writes blocking notes per beat (timing, weight, lead part); the notes go into the Decisions input after the script (`BeatPlan.staging`) | combined 11-11, astra 10-10, realism +0.010, pops −0.26 | noise; eval-only |
| (iii) whole-pose candidates | the subtree loop's structural edit: a custom whole-part target from numeric answers, solved and registered as a custom pose (`loop_struct1`, `loop_free_struct1`) | gated: 2 of 24 prompts changed, astra 1-0; ungated: 18 of 24 changed, astra 6-10, pops −0.73 | the gate keeps the rare good one (bye-tired wave); no measurable gain; opt-in only |
| (iv) critique-driven script rewrite | self-correct full: verify critique → re-decide → script level rewrite and reference images (`sc_full`); and the writer revising its own script (`revise`) | sc_full: astra 7-4, realism +0.004, 22.9 s p50 (p95 254 s); revise: astra 9-14, realism +0.016, pops −0.37 | neither beats the floor; sc_full is 3x slower |
| subtree loop (section 3) | critique per subtree → re-decide flagged subtrees → gate, 1-3 passes | ≤ 3 of 24 prompts changed when gated; ungated it is worse | opt-in request field only |

## 6. Latency (unloaded)

Measured on a separate rep (rep 9), 2 runs in parallel and 2 renderers, 32 prompts, end to end through
`HumanoidService.run` with the UI defaults:

| variant | p50 | p95 | note |
|---|---|---|---|
| base (UI defaults) | 8.2 s | 41.4 s | includes the script writer; p95 = anchored named moves (Gangnam 20-40 s) |
| base, the 24 loop prompts | 7.6 s | – | |
| + subtree loop (LLM critic, structural) | 9.4 s total; loop 6.0 s p50 / 9.1 s p95 | 13.6 s | loop runs reuse base's script (no writer time in the total) |
| + subtree loop (both critics) | 10.8 s total; loop 6.8 s / 9.4 s | 14.5 s | same |
| writer astra | 12.9 s | 34.4 s | |
| self-correct off | 0.9 s (+ writer ≈ **3.7 s**) | 27.3 s | reuses base's script, so the total has no writer time; adding the writer's ~2.8 s p50 gives what a user would see |

Where the base run's time goes (p50 of each part): script writer ~2.8 s, decisions + staging ~1 s, self-correct light
4.0 s (p95 13.0 s). Self-correct is about half of the median run and most of the tail outside anchored moves.

## 7. Decision

The rule for a new default: beat the regeneration noise floor on the held-out judge **and** on eval20 realism, with no
regression in intent, pops or the Gangnam guards and acceptable latency. **Nothing qualifies, so the defaults do not
change.**

- **Lively idle (idle ×1.5): opt-in, with a UI toggle** ("Idle: normal / Lively", request `idle: 'lively'`, carried on
  the decision as `idle` like coupling, so revisions and re-compiles keep it). It is the one consistent held-out win
  (astra 15-6, 19-5, 22-2), with realism, pops, the Gangnam guards and hard fails unchanged and intent inside the
  noise. It misses the rule only because realism does not *improve*, and the idle layer was calibrated to the mocap's
  idle speed (frozen frames 0.03 vs 0.15 at ×1.5). It is the first thing to try by eye.
- **Self-correct light stays on** (the UI toggle already exists). Three regenerations say it is neutral on astra and
  realism and costs ~4 s p50. Turning it off is the largest latency cut available. Idle ×2 with self-correct off is
  the strongest setting measured (combined +0.012 / +0.021 / +0.025, astra 17-6 / 17-9 / 19-5), but realism is flat, so
  it is a recommendation, not a default.
- **Subtree loop: opt-in request field `subtreeLoop`, no UI.** The critic finds things, but re-deciding the flagged
  subtrees rarely produces a better clip: gated it changes ≤ 3 of 24 prompts, ungated it loses on astra.
- **Eval-only, not in the app:** `ScriptVariant.beats` (fewer / more beats), `BeatPlan.staging` (blocking pass),
  `HUMANOID_COMPILE` (compile knobs from the environment, used by `k:` specs), best-of-K (offline in the harness).
- Writer astra, revise, self-correct full, critic fast, tree, coupling and real motion on/off: unchanged (none beats
  the floor; writer astra and critic fast are much slower).
- **Style-conditioned gait and idle from 100STYLE** (2026-12-19, docs/gait-style.md): opt-in request field
  `gaitStyle`. Its idle part repeats the lively-idle result on styled prompts (astra 20-4 on the 32 set); its gait
  part improves prompt match on styled walks but loses naturalness. Not a default.
- **Styled walk v2** (2026-12-20, docs/gait-style.md#styled-walk-v2-2026-12-20-opt-in): the gait part rebuilt from an
  ablation (`gaitStyle: 'gait'`, knob `k:s100g2`). Astra 13-2 on the styled prompts (natural 12-2), 32 set unchanged,
  realism unchanged; combined +0.0015 with no rep's CI above 0, so opt-in.

## Videos

`out/pipeline/video/` (MP4 + `__strip.png`; left/top = variant, right/bottom = base), all looked at:

- `eval20__cmu_113_23_stretch_yawn__k_idle2_sc_off_3_vs_base_3`, `eval20__bandai_bye_happy__k_idle2_sc_off_3_vs_base_3`:
  the best combination: same choreography, more weight shift, hip and head motion between and during moves.
- `eval20__cmu_113_21_standing__k_idle15_1_vs_base_1`, `eval20__bandai_bye_normal__k_idle15_1_vs_base_1`: lively idle
  alone; standing is where it shows most (base is nearly still).
- `eval20__bandai_bow_normal__sc_off_1_vs_base_1`: what self-correct does when it acts: without it the bow is a 7 s
  very deep fold (head near the knees); self-correct shortens it to a 3.5 s moderate bow. The combined judge prefers
  the deep one (0.59 vs 0.50); by eye self-correct's is the more natural bow. `gangnam__s202__sc_off_1_vs_base_1`:
  self-correct barely changes Gangnam.
- `eval20__bandai_bye_tired__loop_struct1_1_vs_base_1`: the loop's best change: a tired half-wave instead of an arm
  that barely lifts. `eval20__bandai_wave-both-hands_normal__loop_free_struct1_1_vs_base_1`: the ungated loop: arms
  held straight out like a T for a second, a typical ungated loss.
- `eval20__bandai_guide_normal__loop_vis1_1_vs_base_1`: a gated arm re-pick, nearly the same clip.

## Caveats

- One script per prompt per rep and 32 prompts; the null pairs show ±5 astra margins and ±0.015 realism by chance.
  Lively idle's margin replicated three times; everything else in the sweep table is one rep.
- Astra judges stick-figure evidence boards. Its preference for more idle motion may partly be a preference for
  visible motion on still frames; the mocap statistics say real people are stiller between moves.
- The `k:` knobs change the clip id, and the idle seed is derived from the id, so an idle-strength A/B also re-draws
  the idle noise. The win holds across 3 × 32 different draws, so it is not one lucky seed.
- The loop's gate uses the board judge (`videoAbsolute`), which is part of the combined judge, so loop rows can gain
  combined slightly by construction; astra and realism are the fair columns.
- Latency in the sweep tables is under load (8 runs in parallel, 3 renderers); use section 6 for absolute numbers.
- Self-correct's real-motion fallback was not exercised much by these prompts (docs/defaults.md measured it on "while"
  prompts); turning self-correct off would need that set re-checked.

Reproduce: `npx tsx scripts/pipeline-eval.ts record --variants base --reps 1,2,3 --pool 8`, then `judge --specs ...
--pairs a:b,...`, `realism --specs ...`, `report --out <name> --compare a:b,...`, `spread --reps 1,2,3,4,5`,
`render --compare a:b --only <ids>` (usage at the top of the script).
