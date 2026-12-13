# Actor-critic generation

Code: `src/humanoid/critic/`. Server: `src/server/humanoid.ts` (`actorCritic` run option, `POST /api/humanoid/critic`,
stored refinements applied after card staging). Dashboard: `src/app/humanoid/critic.ts` (Critic off / fast / quality
toggle, ◎ Critic button, rounds panel). Eval: `scripts/critic-eval.ts`. Tests: `tests/humanoid/critic.test.ts`.

The aim is to compare a generation with the real move when no video of the user is available. Several critics review
the clip, and each one sees different things. Their notes are tied to a time range and a body part. The actor
answers with small typed edits. An edit is kept only when the critics improve and a judge the loop never optimises
does not get worse. Edits that are kept on a named move are written into a refinement of that move card, so later
generations of the move start from the refined version.

## Loop

```
generate (UI defaults) -> render key moments -> critics -> proposer -> actor applies K candidates (validated)
   -> re-render + critics re-score each candidate -> best improving candidate (and the top-2 composition)
   -> held-out judge + decision-model before/after vote -> accept / reject -> next round (N rounds or time budget)
   -> learning: refinement sidecar for the card, edit-type priors for the prompt class
```

| | fast | quality |
|---|---|---|
| critics in the loop | decision model + reference (motion) critic | + vision critic (gpt-5.5) |
| proposer | rule proposer (critique -> edits, plus a double-step variant), ranked by the decision model (`best_edit` choice) and learned priors | LLM director (gpt-6.3-astra), top 3, then rule candidates |
| candidates per round | 6 (+ composition of the 2 best) | 5 (+ composition) |
| rounds / budget | 2 / 45 s | 3 / 240 s |
| held-out judge | evidence-board Decisions judge (`videoAbsolute`, stick board; tolerance 0.03) | astra pairwise on rendered evidence boards, both orders; rejected only when it prefers *before* |

## Critics (each returns localized critiques `{critic, t0, t1, part, issue, direction, severity, confidence}`)

- **Decision critic** (`decision.ts`, Decisions API). One call per look. It checks predicates over labelled front
  frames at each key moment (dance: the counts of each phase), side frames, and the motion-trail and speed board.
  Predicates come from the move card: defining features, mistakes, and one key-pose check per moment. Acting clips
  get one check per script beat instead. Generic checks cover recognisable, natural, balanced, alive, overlap and
  bounce (dance only). User feedback becomes an extra predicate. The score is a weighted mean, with mistakes
  inverted. Answers can flip when the picture changes slightly, so every version is scored on two looks (a second
  render 50 ms later) and the two are averaged (`CRITIC_DECISION_LOOKS`). It catches missing defining features,
  named mistakes (for example "arms folded against the chest"), key poses that don't match, and stiffness.
- **Reference critic** (`motion.ts`, deterministic, about 50 ms). This compares the clip with real people:
  - *dance statistics* (dances; weight 0.4). 18 features (bounce, knee bend mean/range, stance width, sway, trunk
    lean, head bob, wrist and ankle speed, sync, accent sharpness, planted fraction, …). They are compared as robust
    z-scores against **AIST++** basic choreographies (1408 sequences, `data/critic/dance-stats.json`, built by
    `scripts/critic-dance-stats.ts`). Each deviation maps to suggested edits, for example "knees bent 77° vs 37° in
    real dancing → legs higher".
  - *key-pose references* (0.2): per-part joint distance to the image-model reference key poses (`data/anchor/refs`).
  - *mocap references* (acting; 0.3): ACT features against the top motion-library segments for each beat.
  - *realism v2* (0.25) and *foot contact / slide* (0.15).
- **Vision critic** (`vision.ts`, quality mode, gpt-5.5). It writes choreographer notes on the evidence board and a
  labelled frame strip. It returns `looks_like` plus notes, each with a time, part, issue and concrete direction.
- **User critic.** Text typed in the feedback box goes to the decision critic as a predicate and to the director as a
  critique. The user's note wins when critics conflict.
- **Director** (`director.ts`, quality mode, gpt-6.3-astra). It merges all critiques, resolves conflicts (it says
  which critic it trusts and why), and returns up to 5 proposals in a flat strict schema. These are mapped to typed
  ops, clamped, and de-duplicated against edits already rejected.

## Edit space (`types.ts`, `edits.ts`; every op is clamped by `EDIT_LIMITS`)

Decision and card ops are recompiled through the engine, so anatomy, cycles, the dance grid and secondary motion all
still apply:

| op | what | limits |
|---|---|---|
| `pose` | nudge a card key pose (`key`, `'*'` = all) or a beat's pose: arm upper/fore raise/out, spine lean/side/twist, head pitch/yaw, solved in param space + `projectFeasible` | ±25° |
| `legs` | stance width scale, pelvis depth (knee bend), foot turn-out via the leg solver | width 0.7–1.3, depth ±0.12 m, ±20° |
| `footwork` | dance footwork dip / lift / weight shift scales, heel raise | 0.5–2×, ±12° |
| `energy`, `circle`, `timing` | dance energy; lasso size / counts per loop; counts per A-B cycle or acting move / hold time | enums, 0.7–1.4× |
| `secondary` | SecondaryParams knob or preset (docs/secondary.md) | knob ranges |
| `keypose`, `reach`, `cycle`, `gallop` | **structural** (docs/structural.md): absolute key-pose targets, hand placement by IK, overhead-circle shape (radius / height / tilt / carrier / lead), dance footwork (dip / hop / lift / pump / pattern) | metres / degrees |

Clip ops are replayed on the baked 30 fps keys after compilation. They are stored in `decision.critic.clipOps`, and
`compileWithEdits` replays them, so the run, revise and self-correct paths all keep them:

| op | what | limits |
|---|---|---|
| `lag` | delay a part (cosine-windowed) | ±160 ms |
| `amplitude` | scale a part's motion around its local mean | 0.6–1.6× |
| `sharpness` | hit-and-hold warp per count (dance) | −0.6…1.5 |
| `via` | Gaussian bump on an arm parameter around a moment | ±30° |
| `shift` | whole-body timing shift in a window | ±120 ms |

Every candidate is validated. A candidate is rejected if it adds Tier 1 hard fails (`hardFails`, which includes
anatomical feasibility), if it does not apply, or if it changes nothing.

## Acceptance rule

1. The critics' ensemble (0.5 decision + 0.5 reference) rises by more than **0.01**.
2. Neither critic drops by more than **0.04**, so a single critic can't be gamed.
3. The **held-out judge** does not get worse: in fast mode the video Decisions score may not drop by more than
   0.03; in quality mode astra must not prefer *before* across both presentation orders.
4. The decision model's before/after vote gives P(after) ≥ 0.4 (both orders).
5. Tier 1 hard fails do not increase.

The rule is checked for the best two candidates of the round. The first one that passes is kept.

## Learning (`learn.ts`)

- **Card refinements**: `data/critic/refinements/<card>.json` holds the refined key-pose joints per part, the dance
  block (footwork, cycles), energy, lasso size, secondary setting, and time-free clip ops, plus a history. The server
  applies the refinement right after card staging, on every generation of that move. Set `CRITIC_REFINE=0` to turn
  it off.
- **Edit-type priors**: a `RecipeBandit` (`data/critic/priors.json`) is keyed by prompt class (`move:<class>`,
  `act:<category>`) and edit type (for example `legs:narrower`). Its posterior mean scales the rule proposer's
  ranking.

## Data licence

AIST++ annotations (3D keypoints) are © Google LLC, licensed CC BY 4.0. Cite Li, Yang, Ross, Kanazawa, *AI Choreographer:
Music Conditioned 3D Dance Generation with AIST++*, ICCV 2021 (arXiv 2101.08779), and Tsuchida et al., *AIST Dance
Video Database*, ISMIR 2019. Only `keypoints3d.zip` (pickled numpy arrays) was downloaded, to
`out/mocap-raw/aistpp/`, which is untrusted and not committed. It is parsed by a non-executing pickle opcode reader
(`pklarrays.ts`) that reads numbers only. Only aggregate feature statistics are committed. No videos were downloaded.

## Results (2026-12-13, `scripts/critic-eval.ts`, `out/critic/eval/report.md`)

Every variant starts from the same base decision, generated with the UI defaults and no refinements. The loop ran
with learning off. Astra W/T/L counts the variant against current, both orders, on evidence boards. That judge is
held-out for **fast** only, because quality mode uses astra pairwise as its in-loop held-out check. "Combined" is
the default reward judge (docs/judges.md), which is held-out for both modes. Tier 1 hard fails were 0 in every
group.

| group | variant | combined | ref score | astra W/T/L | changed | loop s p50 | $/run |
|---|---|---|---|---|---|---|---|
| gangnam ×8 | current | 0.425 | 0.610 | – | – | – | – |
| | fast | 0.433 | 0.613 | 3/3/1 | 7/8 | 117* | 0.020 |
| | quality | 0.429 | 0.611 | 4/2/1 | 7/8 | 240* | 0.327 |
| other dances ×12 (YMCA, macarena, floss, chicken, robot, twist ×2) | current | 0.393 | 0.655 | – | – | – | – |
| | fast | 0.397 | 0.657 | 1/5/2 | 8/12 | 81* | 0.017 |
| | quality | 0.392 | 0.655 | 4/2/1 | 7/12 | 172* | 0.254 |
| acting ×6 (bow, tired walk, waves goodbye, shrug, nervous waiting, picks up a box) | current | 0.412 | 0.580 | – | – | – | – |
| | fast | 0.414 | 0.588 | 0/0/2 | 2/6 | 15 | 0.005 |
| | quality | 0.420 | 0.588 | 2/1/0 | 3/6 | 124 | 0.195 |
| eval20 (recorded defaults decisions) | current | 0.434 | 0.552 | – | – | – | – |
| | fast | 0.438 | 0.561 | 5/7/1 | 13/20 | 24 | 0.005 |
| **learning**: gangnam, 8 fresh seeds, no loop | current | 0.424 | 0.607 | – | – | – | – |
| | learned refinement | 0.438 | 0.626 | 1/6/1 | 8/8 | 0 | 0 |

\* Three items ran in parallel and shared one serialized renderer. On its own, a fast gangnam loop takes about
40–60 s (2 rounds) and a quality loop about 95–170 s.

The quality scorecard on eval20 (`critic-fast` row in docs/quality/history.md) gives realism **0.581**, against
0.567 for defaults-final, with hard fails 0/0.

**Learning.** Training ran 8 gangnam seeds through the fast loop with learning on, and 5 edits were kept: weight
shift +40%, stance width −30% on every key pose, pelvis 4 cm lower, softer upper-body hits, and the reins_right right
arm brought in 20°. That refinement was stored in `data/critic/refinements/gangnam_style.json` and applied to
every new gangnam generation. It was **deleted** with the structural fix (docs/structural.md). It was learned against
the old card. On the fixed card it put the foot lift back to 8.6 cm (from 13.9 cm), cut the pelvis bounce from 8.3 to
6.3 cm and overwrote the right reins arm, so it undid two of the three fixes. Set `CRITIC_REFINE=0` to switch
refinements off. Edit-type priors are in
`data/critic/priors.json`.

**Agreement.** Over 829 scored candidates, the decision critic and the reference critic moved in the same direction
only 26% of the time. That disagreement is why the rule requires both critics not to drop. The held-out judge agreed
with 73% of the candidates the critics accepted (71 in total), and the decision model's before/after vote agreed with
66%.

**Visual verdict** (strips and mp4s in `out/critic/`):

- *gangnam_s1_current* vs *_fast*, and *gangnam_fresh101_current* vs *_learned*: the stance is clearly narrower and
  the squat less sumo-like, so the ride reads closer to the real gallop.
- What still doesn't look right: the reins hands stay tucked at the chest, the lasso arm is a raised fist pump with
  no visible loop, and the lifted leg in the lasso phase sometimes looks stiff.
- Other dances changed only slightly (floss before and after are nearly identical).
- So the loop polishes what it gets. It cannot repair structure that the card or engine got wrong, such as the
  crossed-wrist projection or the lasso circle. Those need engine and card work.

## Limits

- The decision critic is deterministic for an identical input but sensitive to small changes in the picture. Two
  averaged looks help. Gains below about 0.02 are close to noise.
- The edits are small by design, so one run moves a clip only a little. Larger changes build up through the learned
  refinements over many runs.
- Fast mode takes tens of seconds, not a few: each candidate is re-rendered (19 frames) and scored twice.
