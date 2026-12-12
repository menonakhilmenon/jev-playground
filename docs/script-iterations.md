# Director's-script iterations (improvement 6)

Goal: the director's script (System 2, `src/humanoid/direct/script.ts`) was terse: 1–2 beats, most parts "hold",
generic directions, little acting. This pass improves it in measured rounds, changing one thing per round and keeping
or reverting it.

Code: `scripts/script-iterate.ts` (harness), `src/humanoid/direct/script.ts` (writer variants, prompts v1–v3,
worked examples, schema v2/v3, revise pass, modes), `src/humanoid/compile.ts` (`applyIntensity`, only used by a
decision with `intensity`), `src/server/humanoid.ts` (`scriptMode`), dashboard `src/app/humanoid/*`. Tests:
`tests/humanoid/script-iterate.test.ts`.

## Result

| mode | writer | prompt | writer P50 / P95 | end to end P50 / P95 | vs original writer (pairwise, 35 prompts, both orders) |
|---|---|---|---|---|---|
| original (round 0) | gpt-5.5, reasoning none | v1 | 2.7 / 4.3 s | 3.2 / 6.2 s | – |
| **fast** (live default) | gpt-6-luna, reasoning low | v3 + examples | 2.1 / 3.1 s | 3.3 / 7.3 s | expressive 16-4 (15 ties), natural 11-7 (17 ties) |
| **quality** (dashboard toggle) | gpt-6.3-astra, reasoning low | v3 + examples | 7.3 / 12.8 s | 10.8 / 18.2 s | expressive 24-3 (8 ties), natural 9-9 (17 ties), prompt 18-9 |

Latency: sequential, 10 prompts, writer + Decisions API + repair (`ScriptDirector`) + router. The P95 includes a
repair round trip. The harness table below runs 6 prompts in parallel, so its latencies are higher.

Kept: the v1 → v2 → v3 prompt rewrite (performance directing, then staging rules), the worked examples, and a
per-mode model. Reverted: per-part intensity (schema v2), the revise pass, the structured gaze/weight schema (v3) as a
writer default, and reasoning "low" on gpt-5.5. The dashboard has a Fast / Quality toggle next to Script / Phrases
and an expandable "Director's script" panel.

## Harness (`scripts/script-iterate.ts`)

The prompt set has 35 prompts: the 20 quality eval prompts (`data/quality/eval-set.json`), plus multi-action prompts
(looks around and waves a friend over; jumps and cheers then bows; picks something up and inspects it), subtext
prompts (pretends not to be hurt, nervously waits for news, hears a sudden noise and freezes, sighs disappointed),
persona prompts (cocky athlete walks in and waves, shy kid says hello, grumpy old man shakes his head), locomotion
prompts (turns around and walks away, walks over and points at the wall) and imagined-object prompts (knocks on a
door and waits, hands a gift, gets a friend's attention across the room).

For each round: writer → `ScriptDirector` (Decisions API, repair) → router (LLM escalation, rules fallback) →
`compileClip`. Measurements:

- **(a) Critic.** gpt-5.5 (reasoning low) with its own system prompt (senior animation supervisor; knows the pose
  vocabulary). Strict JSON, 1–5 per dimension: specificity, acting/subtext, animation principles, character,
  beat structure, stageability, prompt fidelity, plus the weakest point and 2–4 suggestions. The critic is fixed
  across rounds.
- **(b) Structural metrics.** Beats per prompt; share of 1-beat scripts; hold-length CV within a script; share of
  directed (non-"hold") parts; distinct non-rest poses used across the set (from System 1's picks); poses per prompt;
  head-directed beats; weight-shift use; move-time CV; repair and escalation rates; latency; tokens.
- **(c) Downstream metrics.** Tier 1 hard fails on all 35 clips. Tier 2 (matches_prompt, per-beat adherence) and
  Tier 3 rubric on untitled 3×3 sheets. Realism on eval20 via `scripts/scorecard-seeds.ts` with 4 idle seeds.
  Pairwise VLM preference vs the previous kept round on 4×4 sheets, both presentation orders, where an inconsistent
  verdict counts as a tie ("which is more expressive and appealing while natural", "which is more natural",
  "which performs the prompt more clearly").

Every paid result is cached by script or clip hash in `out/script-iter/cache.json`. Outputs are
`out/script-iter/<round>/{decisions,critic,judges,summary}.json` and `pairwise-vs-<round>.json`, with sheets in
`out/script-iter/sheets/`.

```sh
npx tsx scripts/script-iterate.ts round r3 --variant instructions=v3,examples=true --prev r2   # write + decide + score
npx tsx scripts/script-iterate.ts round fast2 --mode fast --prev r10                            # a mode preset
npx tsx scripts/script-iterate.ts table r0 r1 r2 r3 ...                                         # the table below
npx tsx scripts/script-iterate.ts show r9 x_nervous_wait                                        # script + staging + critique
npx tsx scripts/script-iterate.ts sheet x_nervous_wait r0 r9                                    # 4x4 sheet paths
```

**Noise floor.** r0b re-runs the unchanged baseline. Compared with r0: critic ±0.02, T2 ±0.03, T3 ±0.01 (expr
±0.08), realism ±0.001, and pairwise 12-11-12 (0.51). A pairwise result within about ±4 wins is noise.

## Rounds

Columns: critic = mean of the 7 dimensions (1–5); beats = mean per prompt; 1-beat = share of 1-beat scripts;
hold CV = within-script hold-length CV (real clips 0.44); directed = share of parts not "hold"; poses = distinct
non-rest poses across the set; T1 = clips with a Tier 1 hard fail; T2 = matches_prompt / per-beat adherence;
T3 = rubric mean / expressiveness / naturalness; realism = eval20 headline (4 seeds); pairwise = expressive
(wins-losses-ties) and natural win rate vs the reference round; writer and e2e latency are P50 / P95 with 6
prompts in parallel.

| round | change (vs reference) | critic | beats | 1-beat | hold CV | directed | poses | T1 | T2 match/beats | T3 mean/expr/nat | realism | pairwise expressive (natural) | writer s | e2e s | decision |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| r0 | original writer (v1, gpt-5.5) | 3.22 | 1.5 | 0.60 | 0.37 | 0.49 | 31 | 0 | 0.56/0.72 | 3.22/2.97/3.06 | 0.545 | – | 2.9/5.4 | 4.1/6.7 | baseline |
| r0b | same as r0 (noise floor) | 3.24 | 1.5 | 0.60 | 0.39 | 0.51 | 36 | 0 | 0.53/0.69 | 3.23/2.89/3.00 | 0.544 | 12-11-12 (0.47) vs r0 | 3.0/5.5 | 4.1/7.2 | – |
| r1 | prompt v2: direct a performance | 3.96 | 2.8 | 0.17 | 0.50 | 0.86 | 42 | 0 | 0.49/0.67 | 3.37/3.17/3.11 | 0.534 | **21-6-8** (0.57) vs r0 | 7.8/11.0 | 8.9/14.0 | kept |
| r2 | + 3 worked examples (few-shot) | 3.98 | 3.1 | 0.11 | 0.53 | 0.80 | 41 | 0 | **0.58/0.75** | 3.41/3.23/3.11 | **0.550** | 11-12-12 (0.57) vs r1 | 7.3/10.9 | 9.3/13.2 | kept |
| r3 | prompt v3: + staging rules | 3.97 | 2.8 | 0.14 | 0.46 | 0.65 | 40 | 0 | 0.53/0.78 | 3.45/3.31/3.09 | 0.549 | 12-12-11 (0.49) vs r2 | 6.4/8.8 | 8.0/12.3 | kept (marginal) |
| r4 | + schema v2: per-part intensity → pose amplitude | 3.86 | 2.7 | 0.20 | 0.45 | 0.65 | 43 | 0 | 0.54/0.77 | 3.41/3.17/3.14 | 0.553 | 8-14-13 (0.53) vs r3 | 7.1/9.7 | 7.7/13.0 | reverted |
| r5 | writer model gpt-6-luna (fast candidate) | 3.50 | 1.6 | 0.51 | 0.48 | 0.66 | 40 | 0 | 0.54/0.77 | 3.23/3.00/3.09 | 0.552 | 3-13-19 (0.54) vs r3; 13-11-11 vs r0 | 1.5/2.5 | 2.3/6.4 | superseded by r10 |
| r5b | writer model gpt-5.4-mini | 3.49 | 2.0 | 0.26 | 0.39 | 0.59 | 36 | 0 | 0.50/0.73 | 3.17/2.89/3.06 | 0.547 | 6-20-9 (0.47) vs r3 | 2.4/3.2 | 3.7/6.9 | rejected |
| r6 | + schema v3: gazeTarget / weight enums, hold-variety note | 3.91 | 2.9 | 0.14 | 0.51 | 0.65 | 42 | 0 | 0.51/0.74 | 3.37/3.17/3.09 | 0.546 | 8-11-16 (0.44) vs r3 | 6.5/8.5 | 7.2/11.7 | not default (handoff kept, see below) |
| r7 | + revise pass (draft → self-critique → revise) | 4.03 | 2.9 | 0.17 | 0.49 | 0.65 | 39 | 0 | 0.52/0.73 | 3.37/3.17/3.09 | 0.553 | 9-10-16 (0.53) vs r3 | 14.5/20.8 | 15.4/22.2 | reverted |
| r8 | gpt-5.5 reasoning low | 3.92 | 2.9 | 0.14 | 0.49 | 0.66 | 39 | 0 | 0.51/0.74 | 3.38/3.23/3.14 | 0.541 | 12-10-13 (0.44) vs r3 | 6.2/9.2 | 7.2/11.7 | reverted |
| r9 | writer model gpt-6.3-astra, reasoning low | 3.91 | 2.7 | 0.17 | 0.52 | 0.64 | 42 | 0 | 0.51/0.70 | 3.27/3.11/3.00 | 0.539 | **25-3-7** (0.54) vs r3; 24-3-8 vs r0 | 8.7/13.3 | 9.9/20.7 | **quality mode** |
| r10 | gpt-6-luna, reasoning low (fast) | 3.46 | 1.5 | 0.57 | 0.52 | 0.66 | 37 | 0 | 0.47/0.68 | 3.24/3.00/3.11 | 0.551 | 16-7-12 (0.46) vs r5; **16-4-15** (0.56) vs r0 | 1.9/4.1 | 2.7/7.7 | **fast mode** |

### r1: prompt v2, direct a performance (kept)

- **Hypothesis.** The v1 prompt told the writer to use the fewest beats and to "hold" anything not strictly
  needed, which produces the terse scripts. A prompt that asks for a small scene would fix that: a look or setup,
  the action, then a reaction or settle; gaze that leads; purposeful business for the free parts; visible subtext;
  timing contrast.
- **Result.** Critic +0.74 (acting +0.80, principles +1.06, structure +1.31). Directed parts 0.49 → 0.86, distinct
  poses 31 → 42, 1-beat scripts 60% → 17%. Pairwise expressive 21-6-8 vs r0, natural 0.57, T3 +0.15.
- **Costs.** T2 match −0.07, realism −0.011, writer latency ×2.7 (output ~455 vs ~233 tokens). The physics
  component fell 0.98 → 0.92 because the writer changed the leg pose for every weight shift (stand → stand_wide,
  step or tiptoe), which slides or lifts the feet. It also wrote "thinking" beats in which every part holds, which
  are dead on screen.

### r2: worked examples (kept)

Three full scripts for prompts outside both eval sets: "Reluctantly agrees", "Calls a dog over", "Walks to the window
and looks outside". They show the arc, gaze leading the action, free-hand business and timing contrast.

Expressiveness is unchanged vs r1 (pairwise 11-12-12), but T2 match recovers +0.09 and beat adherence +0.08, and
realism goes from 0.534 to 0.550, above baseline. The repair rate rises (0.23 → 0.37); most repairs are accepted.

### r3: prompt v3, staging rules (kept, marginal)

Rules added from r1's Tier 1 failures:

- legs say "hold" unless the action needs them (a weight shift goes in `weightShift`);
- every beat must visibly move a part (a pause is the previous beat's hold);
- plain single-action prompts get 1–2 beats;
- 2–8 s overall.

Example 1 was edited to match: its legs now say "hold".

Every metric moves within noise: pairwise 12-12-11, critic 3.97, realism 0.549, T2 beats +0.03, T3 expr +0.08.
Foot-sliding fails drop from 11 to 6 clips, and output is shorter. Kept for the physical fixes.

### r4: per-part intensity, schema v2 (reverted)

- **Hypothesis.** "Slightly" directions render as full library poses; a 0–1 intensity per part would let
  System 0 play a fraction of the pose. The engine hook is `applyIntensity`: a slerp from rest, factor 0.4–1,
  never above the full pose, skipping cyclic poses and arms that would intrude.
- **Result.** The writer used it mostly to shrink poses. Critic −0.11, pairwise expressive 8-14-13 vs r3,
  realism +0.004.
- **Reverted** as a writer default. The deterministic, tested engine hook remains: `BeatDecision.intensity`, a no-op
  when absent.

### r5, r5b, r10: smaller writer models (fast mode)

gpt-5.5 with the v3 prompt takes about 7 s end to end, over the ~5 s interactive target, because output length
drives latency.

- **gpt-6-luna, reasoning none (r5).** 1.5 s, but weaker acting (3-13-19 vs r3; 13-11-11 vs r0).
- **gpt-5.4-mini (r5b).** Worse still (6-20-9 vs r3).
- **gpt-6-luna, reasoning low (r10).** 2.1 s writer, 3.3 s end to end. It beats r5 16-7-12 and the original writer
  16-4-15 on expressiveness, with natural 11-7-17. Its costs: T2 match 0.47 vs 0.56 for r0, and it keeps 57% of
  scripts at 1 beat. **Fast mode.**

### r6: structured gaze / weight, schema v3 (not the default)

Requested by the blandness diagnosis (`docs/blandness-diagnosis.md`): hand gaze and weight to the next engine pass
as enums. The schema is `gazeTarget` ∈ viewer | active_hand | action_direction | down | away_left | away_right | up
| object, and `weight` ∈ none | left | right | forward | back. A note also asks for meaningful hold variety.

The enums are not rendered yet. In writing, the extra fields cost a little: critic −0.06, pairwise 8-11-16, T3
−0.08. Hold CV rises 0.46 → 0.51. Decision:

- schema v3 stays available (`variant.schema = 'v3'`) but is not a mode default;
- the handoff is provided for every script by `gazeTargetOf(beat)` and `weightOf(beat)` in `direct/script.ts`. They
  read the enum when present, else derive it deterministically from the free-text `gaze` / `weightShift` the
  writer always writes.

The engine pass can wire these (gaze system, stance layer) and then re-measure v3, which will render once wired.

### r7: revise pass (reverted)

The writer reviews its own draft against a checklist and rewrites it, in two calls. Critic +0.06, and repairs are
halved (0.29 → 0.14), but rendered output does not improve (pairwise 9-10-16, T3 −0.08), and latency doubles to
14.5 s writer P50. Not worth it, even for quality mode. The code path stays available as `variant.revise`.

### r8, r9: reasoning and a stronger model (quality mode)

- **r8, gpt-5.5 at reasoning low.** Neutral (12-10-13), realism −0.008.
- **r9, gpt-6.3-astra at reasoning low.** Won the pairwise **25-3-7 vs r3** and 24-3-8 vs the original writer.
  It also won "performs the prompt more clearly" 18-9 vs r0. The rubric judges and realism score it a bit lower:
  T3 −0.18, T2 beats −0.08, realism 0.539 vs 0.545 for r0.
- **Visual check.** On `x_nervous_wait` I agree with the pairwise judge. r9 goes glance → arms fold → hand on hip,
  look away → lean in → sag. r3 spends the last third in a neutral stand.
- **Why the rubric differs.** The rubric judges grade adherence to a longer plan beat by beat, on a 3×3 sheet that
  undersamples 5-beat clips.
- **Quality mode, opt-in.** The fast default keeps realism at 0.551.

## Example: "Nervously waits for news" (before and after)

r0, the original writer: 3 beats, generic, with a tiptoe on the legs for a weight shift.

```
Character: anxious office worker (fidgety, guarded, restless); nervous, energy 0.35.
1 "shifts weight while listening anxiously"  head: turn slightly to the left | spine: small slump | both arms: fold across the chest | legs: shift into a narrow standing wait
2 "looks down and waits frozen"              head: drop the chin to look at the floor | spine: deepen the slump slightly | legs: raise the heels onto tiptoe, then settle
3 "glances up, still waiting"                head: raise to look straight ahead | spine: straighten only a little
staged: look_left/slump/cross_chest x2 -> look_down/slump/tiptoe -> neutral/slump
```

r10, fast mode (gpt-6-luna):

```
Character: anxious person awaiting important news (fidgety, guarded, uneasy); anxious, energy 0.35.
1 "glances aside, then down" (tries to distract from the uncertainty)            head: turn right, then drop the chin | spine: round the shoulders, lean forward
2 "shifts uneasily and folds one arm across the chest" (seeks comfort)            head: back to the viewer with a small tilt | left arm: fold across the chest
3 "looks up as the shoulders sag" (hopes for news but gets no answer yet)          head: tip up to listen | spine: sink into a small slump | left arm: let it fall
staged: look_right/slump -> tilt_left/lean_forward/cross_chest(L) -> look_up/slump/rest
```

r9, quality mode (gpt-6.3-astra), with full directions:

```
Character: worried relative waiting for an update (restless, tense, watchful, guarded); anxious, energy 0.52.
1 "glances sharply to the right" (hopes someone is coming with news) 0.0-0.6 s, hold 0.7, snappy, lead head
  head: turn the head quickly to the right | spine: twist the upper body slightly to the right | left arm: fold the left forearm tightly across the chest
  gaze: toward an imagined doorway on the right; weight: onto the right foot; secondary: the shoulders follow the quick head turn a little late
2 "looks down and folds the other arm in" (tries to contain the worry) 1.3-2.5 s, hold 0.8, soft
  head: lower the chin toward the chest | spine: round the upper back, shoulders inward | right arm: fold across the chest over the left
3 "breaks the folded arms and looks left" (checks whether the news might come from elsewhere) 3.3-3.95 s, hold 0.4, snappy
  head: turn abruptly to the left | spine: straighten without lifting the chest | left arm: drop to the side | right arm: hand on the hip, elbow out
4 "turns back to the right and leans in to listen" (thinks there might finally be news) 4.35-5.05 s, hold 0.95, snappy, anticipation small
  head: turn sharply back to the right | spine: lean forward slightly from the hips | left arm: draw back across the chest
5 "sags and folds both arms again" (still nothing to do but wait) 6.0-7.1 s, hold 0.9, soft, lead chest
  head: let the chin sink again | spine: hunch, chest falls inward | right arm: pull snugly across the chest
staged: look_right/twist_right/cross_chest(L) -> look_down/slump/cross_chest(R) -> look_left/upright/rest/hand_on_hip -> look_right/lean_forward/cross_chest(L) -> look_down/slump/cross_chest x2
```

Per-round arcs for two prompts (beat actions, move + hold seconds):

| round | "Pretends not to be hurt" | "Waves goodbye happily" |
|---|---|---|
| r0 | catches pain, then straightens to look fine [1.2+0.9] | waves goodbye with the right hand [0.7+2.1] |
| r1 | flinches and checks the sore spot → straightens too quickly, forces a casual shrug → tiny dismissive head shake, settles | leans in, lifts the hand → waves five quick times → lowers the hand, pleased finish |
| r2 | flinches, looks down at the hurt spot → catches themself, straightens too casually → fake casual shrug → settles, protects the sore side | brightens, leans toward the departing person → waves five times → lowers the hand, pleased nod |
| r3 | flinches and folds inward → checks if anyone noticed → straightens, plays it casual → tiny confident nod | leans toward the departing person → waves → lowers the hand with a pleased settle |
| r4 | flinches, looks down → straightens too fast → casual dismissive shrug → forced okay stance | brightens, leans → waves five times → pleased nod |
| r5 | flinches, hunches over the sore spot → straightens abruptly, brushes it off with a shrug | waves goodbye with the right hand |
| r6 | flinches, folds inward → checks if anyone noticed → forces a casual shrug → stands proud but guarded | leans in, lifts the hand → waves five times → settles, pleased |
| r7 | flinches, curls inward → straightens too carefully → awkward casual shrug → settles into a brave mask | leans toward the person → waves → pleased nod |
| r8 | flinches, looks down → catches themself → exaggerated casual shrug → holds the brave pose while pain leaks through | perks up → waves five times → pleased nod |
| r9 | flinches, curls around the sore left side → looks up to see if anyone noticed → breezy one-handed shrug → looks away, guards the sore side again | leans forward with a delighted head tilt → waves enthusiastically five times |
| r10 | flinches, protects the sore spot → brushes it off with a dismissive shrug | waves goodbye with the right hand |

Contact sheets I inspected (4×4, `out/script-iter/sheets/`):

- `x_not_hurt` r0 `93db4e2f4a26d9128a23-4x4.png`: one crouch-and-clutch pose held for 2 s.
- `x_not_hurt` r3 `cb79b6bd124a16a34ec6-4x4.png`: looks down clutching the ribs → looks away → casual open-arm
  gesture → relaxes.
- `x_nervous_wait` r3 `465a2baa63e582b30927-4x4.png`.
- `x_nervous_wait` r9 `e1db421a92af927cae0c-4x4.png`: clearly more silhouettes and acting; it ends folded and sagging.

## Safety and compatibility

- Tier 1 hard fails: 0 in every round (13 rounds × 35 clips).
- Soft fails (foot_sliding, feet_grounded, timing) rose with the richer scripts in r1 and were partly brought back by
  r3. They are engine limits on leg-pose transitions, for the stance pass.
- Old decisions compile byte-identically. `tests/humanoid/personality-golden.json` and the rootmotion tests pass
  unchanged. `applyIntensity` and the new script fields only run when present.
- Old scripts normalise exactly as before (no new keys).

## Server and dashboard

- `POST /api/humanoid/run` takes `scriptMode: 'fast' | 'quality'` (default fast). Each mode has its own writer and
  repairing `ScriptDirector`. `BeatPlan.scriptWriter = { mode, calls }` records which writer wrote the plan.
- The dashboard has a Fast / Quality toggle next to Script / Phrases; it is disabled on Phrases.
- **Beat-header tooltip.** Shows the action and subtext, timing, lead, hand, anticipation and accent, each part's
  direction, gaze, weight and follow-through. The enum targets appear in brackets when present.
- **"Director's script" panel.** Collapsed by default. It shows the character, mode and beat count; per beat the
  action, intent, timing and the directed parts (held parts are omitted); and gaze, weight, anticipation, accent and
  follow-through. While it is open the System 1 lane scrolls.
- `scripts/quality-scorecard.ts --planner script` takes `--script-mode fast|quality` (default fast).

## Follow-ups

- **Engine pass (blandness diagnosis steps 1–2).** Wire `gazeTargetOf` / `weightOf` into a gaze system and a
  stance layer, then re-measure schema v3 (r6), which only pays off once rendered.
- **Fast mode.** Still 57% 1-beat scripts. A deterministic reaction beat, or a director-side "reaction" choice
  (diagnosis step 3), could add the second moment without writer latency.
- **Pairwise vs rubric judges.** They disagree on multi-beat clips (r9). Tier 2 and Tier 3 use 3×3 sheets, which
  undersample 8–10 s clips; consider sheet density scaled to beat count.
- **Leg-pose changes.** Leg-pose changes between standing variants still slide the feet (foot_sliding in about 6 of
  35 clips); this is for the stance layer.
- **Intensity hook.** Unused by default. It could serve "small/subtle" personality gestures if a later round finds
  a use that does not just shrink the acting.
