# Visual self-correct loop

The pipeline used to be open loop: the writer scripts, the Decisions API stages, System 0 compiles, and nobody looks at
the result. The self-correct loop renders the compiled clip, lets the decision model look at it, and fixes what does
not match, up to N rounds, never accepting a worse version.

**Update (improvement 12, `docs/defaults.md`):** before round 1 there is a real-motion fallback. A beat that plays a
recorded segment and fails its intent check, or verifies below `SEGMENT_FALLBACK_BELOW` (0.55), is re-verified staged
from poses. The poses version is kept when that beat verifies better and gains no Tier 1 hard fail. It is logged as
level `poses` in round 0. To turn it off, pass `segmentFallback: false`.

**Update (engine-bound guard, `docs/custompose.md`):** some library picks carry more than joint angles: an oscillation
(wave, nod, march), a jump, a sit, a hand contact (clap), or the gait on a travelling beat. The `custom` and `reference`
levels never replace these, and the `cycle` level is not offered on travelling beats or over an oscillating or contact
limb pose. Such parts can still be re-picked from the library. Across 80 UI-path runs this took the broken runs from
6 to 0. To turn it off, pass `selfCorrect.protectEngine: false`.

```
compile -> VERIFY (render key moments, ask per-part / per-beat questions, measure angles)
        -> mismatches -> CHOOSE LEVEL (decision model) -> CORRECT -> re-VERIFY changed beats -> GUARD (keep best)
        -> repeat until every check passes, nothing is left to try, or N rounds
```

Code: `src/humanoid/direct/selfcorrect.ts` (verifier, level choice, corrections, loop, report),
`src/humanoid/custom-pose.ts` (angle-bin questions -> clamped, collision-guarded custom poses, angle measurement),
`src/humanoid/cycles.ts` (pose-pair cycles), small hooks in `src/humanoid/compile.ts` / `poses.ts`, server in
`src/server/humanoid.ts` (`selfCorrect`, `selfCorrectVersion`, `referencePose`), UI in `src/app/humanoid/feedback.ts`,
tests `tests/humanoid/selfcorrect.test.ts`, eval `scripts/selfcorrect-eval.ts`.

## 1. Verify

For every beat the verifier takes its **key moments** (`keyMoments`): the end of the move into the beat's pose (the
first hold key), plus the B phase of a pose-pair cycle when the beat has one. It renders them with the offscreen
capturer (front 3/4 plus a side view of the key pose), and asks one Decisions API call per beat (in parallel), with the
frames as images:

| check | kind | question (abridged) | weight |
|---|---|---|---|
| `part_<part>` | part | "Look at the left arm. Does it match the direction 'raise the left arm high to the side'?" (every directed part; held parts are skipped) | 1.0 |
| `feat_<part>` | feature | a concrete, visible restatement of the target ("is the left hand above the head?"), derived from the text-angle targets | 0.7 |
| `angle_<part>` | angle | not a question: the clip's joints measured as the 19 imagekeys parameters vs the target angles the model read from the script text (one text-angle call per beat, cached), tolerance 25 deg | 0.8 |
| `intent` | intent | "Does the frame clearly and recognisably show the character doing <action>, as its part of <prompt>? (a named dance must look like the real move)" | 1.2 |
| `natural` | natural | "Does the pose look natural and stable?" (mismatch only below 0.3: it sits at 0.3-0.5 on most stylised poses) | 0.5 |
| `ending` | ending | last beat only: "an intentional, natural ending (settled, or the signature pose held in balance)?" (mismatch below 0.4) | 0.8 |
| `feedback` | feedback | with user feedback: "do the frames now satisfy <feedback>? (yes if it is about another moment)" | 1.2 |
| `cycle` | cycle | beats with a pose-pair cycle: "does the character visibly alternate between two clearly different positions?" | 0.8 |
| `rhythmic` | (info) | "is the beat's action a rhythmic repeated movement?" gates the cycle level; not scored | 0 |
| `g_prompt`, `g_feedback` | prompt | once per clip on the contact sheet: "does this read as <prompt>?", "does it satisfy <feedback>?" | 1.0 |

A beat's score is the weighted mean of its check probabilities; the clip score is 0.75 x mean beat score + 0.25 x
global checks. Unchanged beats (same decision fingerprint) are not re-asked. Per-part checks (part + feature + angle)
are aggregated into one per-part verdict (`partVerdicts`), so a part fails only when the combined evidence says so
(`aggregateMismatches`), with confidence = 1 - p.

## 2. Correct

One Decisions API call (`fix_<k>` choice questions) lets the model pick, for every mismatch, the level to correct at,
among the levels still available for that beat/part (`availableLevels`: a level that already failed is not offered
again):

| level | what it does | limits |
|---|---|---|
| `repick` | re-pick a library pose for the part, excluding the failed ones; "full intensity" when the pose was right but too small | twice per part |
| `custom` | ask the 19 angle-bin questions (imagekeys/bins.ts) for the part from the direction text, solve joints (`solvePart`), clamp by JOINT_LIMITS, cap standing stance (22 deg), push arms out of the body (`guardArm`, `armIntrusion`); registered as a named custom pose `c_<slug>_<hash>` on the beat (`customPoses`) | once |
| `reference` | the image model edits a picture of our mannequin into the beat's key pose ("the recognisable key pose of <action> in <prompt>"), the hybrid extractor (MediaPipe landmarks + bins) reads the angles, solved like `custom`; per part, or every directed part for an intent / feedback mismatch; cached by text | once; off in the auto run |
| `cycle` | a pose pair A/B alternating N times at a tempo with a knee bounce (gallop, march, flap); the model answers count (2-8), tempo (600 / 900 / 1300 ms), bounce, which parts move, and angle bins for both phases; stored as `alternate` on the beat | rhythmic beats only (`rhythmic` >= 0.5); twice |
| `script` | the ScriptReviser rewrites the failing beats' directions with the rendered frames and the mismatch list as visual evidence; re-staged and merged (untouched beats keep their decisions) | once; alone in its round |
| `keep` | leave it | |

### Guards (never accept a worse version)

- **Per beat** (`guardBeats`): a corrected beat is kept only if its own score rises by more than 0.02; other beats are
  untouched (`mergeAccepted` keeps the same objects).
- **Tier 1**: a beat whose correction alone adds a hard fail (floor penetration, limb through body, bone length) is
  rejected.
- **Realism** (tree model, `REALISM_GUARD` 0.3): a beat losing more than 0.3 realism (part rounds), or a clip losing
  more (script rounds), is rejected. Added after the first eval, where script re-staging dropped realism by 0.5.
- **Clip** (`acceptClip`): a script round is kept only if the clip score rises.

### Fast loop (`SelfCorrectOptions.fast`, default on; `HUMANOID_SC_FAST=0` restores the serial loop)

The same levels and guards with less waiting (docs/gen-bench.md "Self-correct fast"):

- the verify captures the frames while the target-angle calls run (the frames do not depend on them);
- the part corrections (repick / custom / reference) of different beats run in parallel, each beat's in order; cycles,
  keeps and the script level stay serial;
- the Tier 1 / realism guard checks the merge of the score-accepted beats once (the version that would ship) and runs
  the per-beat checks only if that merge fails; the best version's hard fails and realism are computed once;
- `hardFails` computes only the hard Tier 1 checks (`CheckOptions.only`); the soft ones, `timing`'s idle-free resample
  above all, took 2-3 s on a 10-15 s clip;
- without feedback, a round whose corrections were kept ends the loop (`stopAfterKept`): on the bench the round after
  such a round kept nothing in 0 of 17 runs, against 6 of 17 after a round that kept nothing, which is still followed by the next one.

### Engine hooks (inactive unless the new fields are present)

- `poses.ts`: `getPose` falls back to registered custom poses (`registerCustomPose`) only for names the library does
  not have; arm customs used on the other arm are mirrored.
- `compile.ts`: registers a beat's `customPoses` before resolving; a beat with `alternate` (and no jump / gait) emits
  `alternateFrames` keys during its hold (role `cycle`) instead of the usual cycles. Without these fields the compiled
  clip is byte-identical (golden tests; `selfcorrect.test.ts` "engine hooks").

## 3. Where it runs

- **After generation**: the "Self-correct" switch in the prompt bar (`#selfcorrect`, stored in localStorage) sends
  `selfCorrect: { rounds: 2, allowReference: false }` with the run (script planner, Decisions mode). The response carries
  `selfCorrect` (the report) and the corrected clip.
- **On every revise** with the switch on: the revise route runs the reviser first, then verify -> correct with the
  user's feedback as extra checks (`feedback` per beat, `g_feedback` on the contact sheet), 3 rounds.
- **"⟳ Self-correct" button** in the feedback panel: `POST /api/humanoid/selfcorrect` on the current version (with the
  text in the feedback box as the feedback check, if any; reference images on), recorded as a new version.
- **Dashboard**: the version's "Self-correct" block shows the score progression per round (kept / rejected), corrections
  by level, and per round the rendered key frames of every beat with ✓/✗ per check (frames served from
  `GET /api/humanoid/scframe/<name>.png`, files in `out/humanoid/selfcorrect/`).

## 4. Eval (`npx tsx scripts/selfcorrect-eval.ts record | session | eval20 | judge`)

Run 2026-12-13 (seed 4242). The verifier score is what the loop optimises (and the guard selects on it), so it is biased;
the pairwise judge (GPT vision on untitled contact sheets, both orders) and the realism tree model are independent.

### Signature-pose / dance prompts (16)

Self-correct: 3 rounds max, reference images allowed. Verifier = the Decisions API checks the loop optimises (biased: the guard selects on it); pairwise = GPT vision on untitled contact sheets, both orders (independent).

| prompt | verify score | part checks pass | best round / rounds | accepted corrections | pairwise shows / natural (winner) | latency | Tier 1 hard fails after |
|---|---|---|---|---|---|---|---|
| gangnam | 0.60 → 0.65 | 18/26 → 18/24 | 1/3 | b2 script | after / after | 26.8 s | 0 |
| dab | 0.50 → 0.50 | 5/10 → 5/10 | 0/3 | – | tie / tie | 17.8 s | 0 |
| ymca | 0.44 → 0.63 | 19/36 → 26/38 | 3/3 | b3 right arm custom, b2 reference, b3 reference, b4 left arm custom, b2 left arm custom, b1 left arm custom, b3 script, b2 script, b2 script | after / after | 38.4 s | 0 |
| disco | 0.69 → 0.74 | 19/26 → 21/26 | 2/3 | b1 left arm reference | after / tie | 27.9 s | 0 |
| superhero | 0.53 → 0.62 | 6/13 → 7/13 | 1/3 | b1 right arm custom, b1 left arm custom | tie / tie | 15.7 s | 0 |
| salute_march | 0.31 → 0.43 | 5/16 → 9/16 | 3/3 | b2 cycle, b1 left arm custom, b1 right arm reference | before / before | 20.1 s | 0 |
| macarena | 0.74 → 0.77 | 28/34 → 24/30 | 1/3 | b4 script | tie / after | 24.2 s | 0 |
| jacks | 0.08 → 0.41 | 1/9 → 3/9 | 1/3 | b1 left arm cycle | before / tie | 19.8 s | 0 |
| chicken | 0.51 → 0.51 | 5/8 → 5/8 | 0/3 | – | tie / tie | 18.6 s | 0 |
| air_guitar | 0.44 → 0.69 | 8/13 → 10/13 | 3/3 | b1 right arm cycle, b1 reference, b1 left arm custom, b1 right arm custom | before / before | 21.6 s | 0 |
| shrug_palms | 0.80 → 0.80 | 8/10 → 8/10 | 0/0 | – | tie / tie | 1.2 s | 0 |
| facepalm | 0.58 → 0.79 | 6/10 → 9/10 | 3/3 | b1 right arm script, b1 left arm repick | after / tie | 7.7 s | 0 |
| thinker | 0.50 → 0.65 | 7/10 → 8/10 | 3/3 | b1 right arm reference | after / after | 24.6 s | 0 |
| victory_v | 0.65 → 0.65 | 6/8 → 6/8 | 0/0 | – | tie / tie | 873 ms | 0 |
| floss | 0.41 → 0.52 | 13/34 → 20/34 | 3/3 | b4 reference, b4 left arm custom, b1 left arm custom, b1 right arm custom, b2 reference, b2 right arm custom, b2 left arm custom | after / tie | 45.3 s | 0 |
| point_sky | 0.79 → 0.79 | 6/8 → 6/8 | 0/1 | – | tie / tie | 1.5 s | 0 |

| metric | before | after |
|---|---|---|
| per-part check pass rate (verifier) | 0.59 (160/271) | 0.69 (185/267) |
| all checks pass rate (verifier) | 0.59 | 0.69 |
| prompts with a Tier 1 hard fail | 0 | 0 |
| realism (tree model) mean | 0.32 | 0.40 |

Pairwise "which better shows the prompt": after wins 6, before wins 3, tie 7; "more natural": after 4, before 2, tie 10.

| level | tried | kept by the guard |
|---|---|---|
| repick | 7 | 1 |
| custom | 29 | 14 |
| reference | 19 | 8 |
| cycle | 8 | 3 |
| script | 15 | 6 |
| keep | 11 | 0 |

Latency: total p50 19.8 s, p95 45.3 s; per correction round p50 5.5 s (correct 3.8 s + capture/verify 818 ms), p95 23.2 s. Rounds to the best version: 1, 0, 3, 2, 1, 3, 1, 1, 0, 3, 0, 3, 3, 0, 3, 0. Converged (all checks pass): 0/16.

### The gangnam session (old = revise only, new = self-correct after generation and after each revise)

| version | feedback | old route | new: verify score | new: accepted corrections | pairwise old vs new: shows / natural | new latency |
|---|---|---|---|---|---|---|
| v1 | – | – | 0.50 → 0.59 | b3 left_arm custom, b3  reference | tie / tie | 45.3 s |
| v2 | the ending part looks super weird | llm | 0.45 → 0.54 | b2 legs cycle | tie / tie | 2.0 s |
| v3 | i still don't see the signature one hand above head and other forward step motion | llm | 0.47 → 0.64 | b2  cycle, b2  reference, b2  reference, b2 right_arm custom, b2 left_arm reference | tie / tie | 4.0 s |
| v4 | it looks nothing like the original | llm | 0.52 → 0.52 | – | new / tie | 3.5 s |

Strips: out/selfcorrect/pairs/session_v*.png (top = old, bottom = new; one frame per beat key moment).

### eval20 with self-correct on (2 rounds, no reference images, no script level)

| metric | off | on |
|---|---|---|
| realism (tree model) mean | 0.56 | 0.54 |
| prompts with a Tier 1 hard fail | 0 | 0 |
| clips changed | – | 4/20 |
| verify score mean | 0.66 | 0.67 |

Judging spend this run: $0.924.

Notes on these numbers:

- The session table's "new latency" column for v2-v4 is the revise route only; the self-correct step logged 36 s, 47 s and
  27 s for v2, v3 and v4 (3 rounds, reference images on). Auto self-correct after generation (eval20 settings) takes
  p50 2.3 s, p90 4.2 s, max 5.5 s, so the toggle is on by default.
- Per round: verify (capture + parallel Decisions calls) about 0.8-1.1 s; a correction round 3-5 s; a round with
  reference images 10-25 s (image model); a script round 5-9 s.
- The first eval (before the realism guard) dropped realism 0.53 -> 0.17 on dab / ymca through script re-staging. With
  the guard: 0.32 -> 0.40 on the signature set, 0.56 -> 0.54 on eval20 (within noise; 4 of 20 clips changed).

### Visual verdict on gangnam (looked at the frames)

- Before (fresh v1): hunched crouch with crossed wrists at the chest, then an upright stand with loose arms. It does not
  read as Gangnam Style.
- After self-correct (v1): more upright. Beat 2 alternates between crossed "reins" and both forearms pushed forward at
  shoulder height with alternating knees, and the ending settles cleanly. That is closer to the horse-riding step but
  still not the iconic move.
- v3 ("one hand above head and other forward step"): both old and new show one arm straight overhead. The new version
  adds a wide forward lunge step in the cycle phase and the other forearm across the body, which is closer to the
  lasso move. The pairwise judge still calls it a tie.
- v4 ("looks nothing like the original"): the loop could not fix this. The checks pass against the script, but the
  script itself is not Gangnam Style. Judgement: self-correct reliably fixes "the render does not do what the script
  says" and helps a bit with signature poses. It does not turn a wrong script into the real dance.


## Limits and follow-ups

- The verifier checks the render against the script, so when the script misdescribes a move (YMCA "M" and "A" as crossed
  arms) the checks pass. The `intent` check catches some of these, but a prompt-level reference (one image per signature
  move, chosen before the script is written) would catch more.
- 0 of 16 prompts converged. The naturalness and ending predicates are noisy (0.3-0.5 on most stylised poses).
- The pose-pair cycle works mechanically but is chosen rarely (3 of 8 kept). A gallop with root bounce and a lateral
  step would need the gait engine, which is owned elsewhere.
- Reference extraction runs per part on one image, so arms that cross in front of the body come back ambiguous.
- A user-facing "accept" on a self-corrected version is not yet fed to the learner.

