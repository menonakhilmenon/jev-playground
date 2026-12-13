# Decision tree mode (experiment)

Code: `src/humanoid/direct/tree.ts` (passes), `src/humanoid/direct/tree-assoc.ts` (tree, rules, mining),
`src/humanoid/quality/coord.ts` (coordination metrics). Data: `data/tree/associations.json` (aggregate lifts,
`scripts/tree-assoc.ts`). Eval: `scripts/tree-eval.ts`. Tests: `tests/humanoid/tree.test.ts`.
Switch: request field `decisionTree: 'flat' | 'tree'` (absent = flat), env `DECISION_TREE=tree`, dashboard
toggle **Decisions: flat / Tree** (default flat).

## How decisions worked before (flat)

The pose choices come from ONE Decisions API request (`gpt-6-luna`) per generation, made by
`HumanoidDecisionsProvider` ('single' mode) under the `ScriptDirector` and `HumanoidRouter`:

- Per beat: the 9 slot choices (`b{i}__head|spine|left_arm|right_arm|legs|root|tempo|easing|hold`), plus `lead`,
  `cycles`, 2 validation predicates, 0-2 locomotion questions, a flourish, gaze and weight. Per clip: 9 personality
  knobs and 3-6 liveliness questions. Real-motion auto adds segment questions. A 1-beat prompt sends 29-31
  questions, a 2-beat prompt 44-46, all in the same request.
- Every body part is an independent question. A part sees the director's note for itself and the prompt/script in
  the shared state, but never the other parts' answers. Coordination came only from the script (one writer wrote all
  parts) and from the engine (overlap chain, secondary motion, anatomy projection).
- The timeline path (`while` prompts) is the same shape: one request with `{action}__pose` per track action.
- Extra requests per generation that already existed: the anchor resolver (1), a script repair re-decide (+1 when a
  beat fails validation), self-correct verification. Measured flat decide latency (decision requests only, the A/B
  below): see the latency table.

## What the tree mode does

The skeleton is grouped into the director's decision nodes, following the kinematic chain:

```
root (travel: stay / step / turn / hop)          - from the flat request, not re-decided
 └─ legs   (pelvis height + thighs, shins, feet)
     └─ spine  (spine + chest)
         ├─ head      (neck + head)
         ├─ left_arm  (shoulder, upper arm, forearm, hand)
         └─ right_arm
```

After the flat request (kept byte-identical; it still decides everything else), up to five more requests re-decide
the pose nodes. Each uses the flat state as a shared, cacheable prefix (`prompt_cache_key` per state) plus a pass note.

1. **Pass 1, top-down**: one request per depth level (legs, then spine, then head + both arms, the siblings in one
   request; every beat of the clip in the same request). A question names the choices already made up the chain
   ("legs = crouch; travel = stay"), lists the options real motion most often pairs with the parent, and drops the
   options whose association with the parent's choice is below 0.25 (keeping at least 4).
2. **Pass 2, siblings and bottom-up**: one request. Every active part again, now seeing its parent, children,
   sibling and cross-chain partners (left/right arm, arm swing vs leg stride, hands vs gaze), with the matching
   coordination hint. Children push back on the trunk (two-handed contacts keep the chest square, reaches bring it
   forward); the travel and leg choice constrain the arms.
3. **Pass 3, conflicts** (only when needed): a part still in a rare combination with a neighbour (lift < 0.3) is
   re-decided with the conflict named. Of a conflicting pair, only the weaker side is re-asked.

Every answer is combined with the association model, `score = log p_api + sum over neighbours of log lift`, and
answers in one request are resolved top-down against the neighbours' current picks (so two arms cannot swap). A pick
changes only when the new option beats the current one by 0.15 in log probability. Only the pose choices change:
confidence (router escalation), the mask, root, tempo and every other answer stay the flat request's. Held parts (the
script says "hold") are not re-decided; they are neighbours only.

### Associations

- **Mined** (`scripts/tree-assoc.ts`): the 174 motion-library takes (Bandai Namco CC BY-NC 4.0, CMU) are sampled at
  5 Hz; each part gets its nearest non-cyclic library pose (RMS joint angle, unlabelled beyond 40 deg), the root its
  move over ±0.4 s. Co-occurrence per edge is counted with every take weighing 1, and turned into a lift with a
  0.5-take pseudo-count, clamped to [0.1, 8]. Only these aggregate lifts are committed. Mined lifts count with
  exponent 0.5 (nearest-pose labels are coarse).
- **Rules** (`ASSOC_RULES`): anatomy and coordination the mocap cannot show (it has few kneels, claps or salutes):
  travel keeps the feet under the body, a hop bends the knees, a bow or slump looks down, a clap needs both hands,
  arms swing opposite the forward leg, a cover-face looks down. Travelling legs prefer `stand` (the engine's gait
  plays the strides; mocap frames mid-walk look like step poses, which the mined lift would wrongly reward). A
  twisted chest is left to the mined lifts, which show the head counter-rotating to keep the gaze.

The A/B used a held-out table mined without the 20 eval20 reference takes (`--exclude-eval20`, `TREE_ASSOC`).

## Results (A/B, 2026-12-13, git e00db5b + this change)

Setup: `scripts/tree-eval.ts`. 32 prompts (eval20, 8 extra: walk-while-waving, emotional, bow, gangnam, ymca, jump,
proud walk, look-and-point; 4 gangnam seeds), same seeds, UI defaults (self-correct light, real motion auto,
timeline auto). Scripts are memoised so flat and tree see the same writer output; `flat_b` is a second flat run (the
noise floor). Reports: `out/tree/metrics.md`, `out/tree/judge.md`, `out/tree/judge-ablations.md` (not committed).

The tree changed the final clip on 18 of 32 prompts (1.36 pose changes per generation).

| mean | flat | flat_b | tree | mocap (all / walks) |
|---|---|---|---|---|
| parent-child corr | 0.243 | 0.241 | 0.256 | 0.256 / 0.276 |
| counter-rotation | -0.765 | -0.778 | -0.566 | -0.889 / -0.945 |
| arm-leg opposition | 0.827 | 0.687 | 0.636 | 0.460 / 1.115 |
| knee vs pelvis | 0.708 | 0.647 | 0.716 | 0.386 |
| linkCorr | 0.718 | 0.718 | 0.720 | 0.699 |
| pops / 60 frames | 4.86 | 4.86 | 4.36 | |
| hard-fail clips | 1 | | 0 | |

Paired tree - flat: parent-child corr +0.013 [0.006, 0.022] (the one clearly positive number, toward mocap); pops
-0.50 [-1.51, 0.17]; counter-rotation weaker (further from mocap).

| eval20 realism (scorecard) | flat | flat_b | tree | tree pass 1 only | tree beta 0 |
|---|---|---|---|---|---|
| mean | 0.570 | 0.583 | 0.547 | 0.561 | 0.551 |

Tree lost on bye_happy (-0.08), wave_both (-0.09), walk_normal (-0.13), call (-0.12); won sit_getup (+0.05).

Judges (combined reward, win margin 0.01; astra pairwise, both orders):

| pair (n=32 / 28) | combined W-L (T) | combined diff [95% CI] | intent W-L | astra overall W-L (T) |
|---|---|---|---|---|
| tree vs flat | 4-7 (21) | -0.009 [-0.026, 0.002] | 4-11 | 5-4 (23) |
| tree pass 1 only vs flat | 3-7 (18) | -0.004 [-0.011, 0.003] | 3-10 | 4-6 (18) |
| tree beta 0 vs flat | 4-6 (18) | -0.007 [-0.017, 0.002] | 4-7 | 2-5 (21) |
| null: flat_b vs flat | 2-0 (30) | | | 0-2 (30) |

On eval20 alone the tree is -0.015 combined (2-5); on the extra prompts +0.005 (astra 3-0). Combined-judge self-spread
on identical clips is 0.001; the spread that matters is regeneration.

Gangnam guards are identical for flat and tree (reins 0.241, lasso 0.185 at 1.007 loops, bounce 0.092, knee lift
0.140, off-hand 0.270, 0 impossible frames): the dance layer owns those parts.

Cost: 3.3 extra Decisions calls per generation (4.4 in all), ~300-400 ms each with the shared cached prefix; decide
p50 801 -> 2298 ms, end-to-end p50 6.8 -> 8.3 s, p95 22.8 -> 33.2 s.

Viewed (`out/tree/video/*`, strips `out/tree/*__strip_flat_top_tree_bottom.png`): walk_normal is worse under the tree
(shorter stride, a self-correct custom legs pose); proud_walk similar, flat strides more; emotional near identical,
tree leans more; sit_getup gains an odd left-arm reach while seated.

### Decision

Default stays **flat**. The tree moves parent-child coupling toward mocap and removes the one hard fail, but realism,
the combined judge and intent reading all lean negative (within noise, never positive outside it), counter-rotation
gets worse, and it costs ~1.5 s per generation. Opt in with the UI toggle "Decisions: flat / Tree", `decisionTree:
'tree'` on `/api/humanoid/run`, or `DECISION_TREE=tree`. Knobs: `TREE_BETA`, `TREE_PASSES`, `TREE_ASSOC`.

### Still wrong

- Nearest-pose mined labels are coarse (e.g. waves labelled `side_bend` reward a lean); rules cover some of it.
- Script repair reads the tree distributions, so a tree run can repair to a different script than flat.
- Self-correct can swap in custom poses afterwards, undoing or distorting the tree pick.
- The tree weakens head/chest counter-rotation; the intent judge reads the changed poses as less on-prompt.
