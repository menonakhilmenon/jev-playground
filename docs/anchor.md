# Signature-move anchoring

"Do the gangnam style" failed through three rounds of feedback. The script described a move that was not the real
one, and every check afterwards (self-correct, revise, the judge's intent gate) verified the render against that
script. So a wrong script always passed. Nothing in the pipeline knew what the real move looks like.

Anchoring adds that knowledge. When a prompt names a known move, the pipeline fetches a **move card**: a precise
description of the real move. The script is written from the card, the card's key poses and rhythm are staged on the
mannequin, and the render is judged against the card. The script is no longer the reference.

```
prompt ─► detect (Decisions API: names a known move? which?) ─► card (data/anchor/cards, else the card writer)
       ─► ScriptWriter.writeAnchored (cardKey / cardCycle per beat) ─► validate vs card (+1 repair)
       ─► router decide ─► stageCard (card key poses -> custom poses where the library is off; card cycles -> alternate)
       ─► [self-correct: per-beat "move_key" + global "looks like the real <move>" checks]
       ─► compile ─► judge: reference-aware check (contact sheet + key frames vs card) -> reward gate
feedback "it looks nothing like the real one" ─► revise path "anchor": refresh card, re-script, validate, re-stage
```

Code: `src/humanoid/anchor/*`, `src/humanoid/judge/reference.ts`. Hooks in `direct/script.ts` (writeAnchored,
ANCHOR_NOTE), `direct/selfcorrect.ts` (move checks), `direct/revise.ts` (anchor path), `judge/reward.ts` (move gate),
`server/humanoid.ts` (wiring), `app/humanoid/feedback.ts` (dashboard).

## Move knowledge

- **Catalog** (`anchor/catalog.ts`): 23 moves with keyword patterns. Dances: gangnam_style, ymca, macarena, floss,
  dab, the_twist, moonwalk, disco_point, chicken_dance, robot_dance. Celebrations and sports: jumping_jacks, victory_v,
  cheerleader_jump, air_guitar, lightning_bolt, muscle_flex, superhero_landing, bow_flourish. Iconic poses and
  gestures: salute, thinker (Rodin, seated), thinking_pose (hand on chin, standing), facepalm, shrug.
- **Detection** (`anchor/detect.ts`) is one Decisions API call with 3 questions: a predicate (does the prompt name a
  known move?), a choice of class, and a choice of move (catalog ids + `other` + `none`). The move is detected when
  P ≥ 0.5. If the model answers `other`/`none` but a catalog keyword matches, the keyword wins. If the API fails, the
  keyword match is the fallback. Results are cached in memory per normalized prompt.
  The model's catalog pick is checked against the prompt (`ANCHOR_MATCH`, off with `HUMANOID_ANCHOR_MATCH=0`): when
  no keyword matched, the prompt must share a content word with the move. A word counts by its first 5 letters, and
  the move's words are its id, name, hint and the literal words of its patterns. Filler like do / the / dance /
  move / pose / style / like / arms is ignored. A pick with no shared word becomes `other`, so the move gets a card of
  its own. Before this check, "do the thriller dance" was answered Gangnam Style, the first choice and the preamble's
  example, and the Gangnam card played. "celebrate a touchdown" still reaches victory_v, and "spell out the Village
  People song" still reaches ymca. A scan of every recorded detection under `out/` (52 distinct prompt / pick
  pairs) flips only the thriller.
- **Cards** (`anchor/types.ts` MoveCard): up to 6 key poses, each with a direction per body part (head, spine, left
  arm, right arm, legs) in precise body terms. Also: the sequence, rhythm (BPM, counts, repeats), cycles (A ⇄ B
  pose pairs with count, period and bounce, clamped to the engine's alternate limits), footwork, defining features
  and common mistakes. The card writer (`anchor/card.ts`, gpt-6.3-astra, strict JSON schema) drafts cards. Cards are
  cached in `data/anchor/cards/<id>.json`. An uncatalogued named move ("the worm") gets a slug id, its card is
  written once, and the prompt → id mapping is stored in `_names.json`.
- **Seeded cards**: all 23 were drafted by the writer and then reviewed by hand. They have `source: "seed"` and a
  `reviewNote`. Corrections made during review:
  - **Gangnam**: the reins pose has crossed wrists, plus a side-to-side gallop. The lasso pose has one arm circling
    overhead. The sequence is reins L/R then lasso L/R, 4 × 909 ms.
  - **YMCA**: Y = wide V overhead, M = hands on the crown with elbows out, C = both arms curved to the character's
    left, A = fingertips touching overhead, plus a clap between the two passes. Every key pose has reviewed joints
    (`scripts/ymca-joints.ts`; docs/dance.md "YMCA").
  - **Chicken dance**: beaks → wings → wiggle → clap.
  - Several cards lost neutral in-between keys.

  A seed card is never overwritten by an LLM card unless forced.

## Anchored script

`ScriptWriter.writeAnchored(prompt, personality, card, repair?)` adds the formatted card and `ANCHOR_NOTE` to the
request. The schema (`anchoredScriptSchema`) adds two enums to every beat: `cardKey` and `cardCycle`, each holding a
key-pose id or `none`. The rules in the note:

- Stage the card's key poses in order.
- Write a rhythm as one beat with `cardCycle`, with `holdS` = count × period.
- Keep the card geometry.
- Never write "hold", "stay" or "keep" for a part that the key pose uses.

The mapping from beat to key goes to `plan.anchor.beats`. `plan.anchor` is an additive field on BeatPlan, read with
`planAnchor(plan)`.

**Validation** (`MoveAnchor.validate`) uses Decisions API predicates on the script text:

- one per defining feature
- one per common mistake
- one for the order of the key poses

Then come structural checks that need no model call:

- Every key pose is staged.
- A card with cycles has a cycle beat.
- No used part is held. A part held over from an earlier beat with the same shape is fine.

Score = 0.45 × features + 0.2 × (1 − mistakes) + 0.15 × order + 0.2 × coverage. If any problem is found, the script
gets one anchored repair, which feeds the problems back to the writer. The better of the two scripts is kept.

## Staging the card (`anchor/stage.ts`)

The library has no "hands on the crown", "V arms" or "dab", so a correct script can still be staged with the wrong
shapes. `stageCard` makes one Decisions call per anchored beat. The call asks the custom-pose angle questions
(`textParamQuestions`) for the card's key pose A, and for phase B when the beat has a cycle. For each part:

- **Library pick kept**: when it is within about 35° of the card (angle score ≥ 0.75), or when the model is unsure.
- **Otherwise replaced**: by a custom pose solved from the card angles. If a cached reference image exists and
  `ANCHOR_REFS=1`, the reference joints are used instead.

Other rules:

- A cycle becomes `BeatDecision.alternate` with the card's count, period and bounce. The compiler plays it during the
  hold.
- Key beats without a cycle hold for at least 450 ms.
- Same text, same pose: a part whose card text was already staged (on this decision, or earlier in the same call)
  reuses that pose. The Gangnam lasso keys repeat the reins' leg text, so the lasso gallops on the reins legs, and a
  revise that re-stages a beat does not re-roll its poses.
- Mirrored gallop: when phase B's text for the legs, torso or head is A's with left and right swapped ("weight on the
  left foot, right foot lifted" vs the reverse), B is A's mirror instead of a separate solve.
- Overhead circle: a card cycle can carry `circle: { arm, size }` (the writer schema field `overheadCircle`). That arm
  then traces a parametric loop over the head (`cycles.ts overheadCircleArm`: upper arm near vertical, elbow bent, hand
  above the head), one loop per cycle, while the other parts alternate A ⇄ B. The decision model picks the size
  (`circle_size`). Before this, the lasso alternated two raised-arm poses, and the interpolation swept the arm out to
  the side.
- Tier 1 guard: a beat whose staging alone adds a hard fail is reverted.
- Protection: parts the card staged (and the circling arm) are not re-posed by self-correct's repick, custom or
  whole-beat reference levels, and a card cycle is not rebuilt by its cycle level. Only a script rewrite, which
  re-stages the card, or keep remain (`availableLevels`, `cardStagedParts`).

Staging runs:

- after the router decides (decisions mode)
- after the decision in llm mode
- after a script-level self-correct or revise, on the edited beats only (`beats` filter)

## Reference images (optional)

`CardReferences` (`anchor/reference.ts`) renders reference images. It takes a render of our mannequin and runs the
image edit model on it, guided by the key pose's body description. Joints are then extracted with the hybrid method
(MediaPipe plus bins). Results are cached in `data/anchor/refs` by card, key and description hash.
`anchor-eval.ts refs` pre-generates them. Self-correct's reference level uses the card reference first. Staging uses
them only with `ANCHOR_REFS=1`.

## Judging against the card

- **Judge** (`judge/reference.ts`, `runMoveReference`): one Decisions call over the contact sheet plus up to 6
  key-moment frames. The server renders those frames. The call asks three kinds of question:
  - Would someone who knows the move recognise it?
  - One question per defining feature: is it visible?
  - One question per key frame: does this frame show key pose X?

  Score = 0.5 × overall + 0.5 × mean(features, keys). It runs in parallel with tiers 2 and 3 when the plan is
  anchored. Results are broadcast as `hjudge.judge.moveReference`.
- **Reward** (`judge/reward.ts`): reward = 0.75 × reward + 0.25 × move score. When the move score is below 0.3, the
  reward is capped at 0.4. This mirrors the intent gate. A clip that does not look like the named move cannot score
  well, however clean it is.
- **Calibration**: on 59 eval clips the check scored low in absolute terms (median about 0.2, because it judges a 3×3
  sheet of a small mannequin). Its Spearman correlation with an independent "looks like <move>" judge was 0.55. The
  pass and gate mark is 0.3 (`MOVE_REFERENCE_PASS`), which agrees best (0.76) with that judge's ≥ 4. A mark of 0.5
  failed 78% of clips. Self-correct's `g_move` uses the same mark.
- **Self-correct** verifies against the card, not just the script:
  - Per beat: `move_key` (does the frame show key pose A?) and `move_key_b` (the other phase).
  - Global: `g_move` ("looks like the real <move>"), which passes at the same 0.3 mark as the judge.
  - The `move` mismatch kind routes to the reference and custom levels, and the reference description uses the card
    geometry.

## Revise: re-anchor

If the prompt names a move, the router asks one more predicate: `fb__not_like_real` ("the feedback says it does not
look like the real move"). When P ≥ 0.5, or when the feedback text matches `NOT_LIKE_REAL_RE`, the revise path is
`anchor`. `FeedbackReviser.reanchor` then does the following:

1. Refreshes the card. An LLM card is rewritten with the feedback and the old card. A reviewed seed card is kept.
2. Validates the current script against the card.
3. Rewrites the script with `writeAnchored`, passing [user feedback, earlier feedback, validation problems] as the
   problems to fix.
4. Validates the rewrite.
5. Re-stages and runs stageCard.

The path is reported as "re-anchored on the move card". The ordinary script reviser is also anchor-aware: the revision
schema carries `cardKey`/`cardCycle`, and kept beats keep their keys (`revisedAnchors`).

## Dashboard

The feedback panel shows a collapsible **Move card** for the current version:

- name, class, and whether the card is reviewed or LLM-written
- the "looks like the real move" result (judge, else self-correct's `g_move`)
- the script-vs-card validation
- key poses (hover for the per-part directions), sequence, rhythm and cycles, footwork, defining features
- staged notes per beat, and the mistakes to avoid
- detection and latency

## Switches

- `ANCHOR=0` (env) turns anchoring off server-wide.
- A run request can pass `anchor: false`.
- `ANCHOR_CARD_MODEL` sets the card writer model.
- `ANCHOR_REFS=1` makes staging use cached reference images.
- Prompts that name no move are unaffected, apart from the detection call (one Decisions call, cached).

## Evaluation

`scripts/anchor-eval.ts` has these commands: `seed`, `record`, `eval20`, `latency`, `refs`, `judge --yes`. Results
are in `out/anchor/report.md` (pooled), with per-recording tables in `report-v1.md`, `report-v2.md` and
`report-v3.md`, and strips in `out/anchor/pairs/`.

The data: 20 named-move prompts, three recordings, 59 prompt-runs.

**What improved:**

- **Pairwise.** An independent VLM judge was asked "which looks more like <move>?" (both orders). It preferred the
  anchored clip 39 times and the unanchored one 14 times, with 6 ties.
- **"Looks like the real move".** Scored 1-5 against an independent description of each move, the mean rose from
  2.80 to 3.22 (3.37 with self-correct). Clips scoring ≥ 4 rose from 12/59 to 24/59 (28/59 with self-correct).

**What did not improve:**

- **Blind recognisability.** A VLM naming the move without being told got 20/59 before and 20/59 after (21/59 with
  self-correct).

  Anchoring brings the clips closer to the real move, but most of them are still not distinctive enough to name
  unprompted on a 3×3 contact sheet. The VLM often answers "Gangnam Style" or "the Dab" for any bent-knee dance or
  any bent-arm pose. The moves where the anchored clip was named correctly when the unanchored one was not include
  the dab, disco point, floss, chicken, thinker and air guitar (in some runs).

**Costs:**

- Latency: the anchoring step adds about 7 s at p50. Detection takes about 0.2 s, and a card cache hit costs nothing.
- Tier 1: 0 hard fails with the final whole-clip guard.

**Known gaps:**

- (Fixed: the YMCA "Y" kept the library arms-straight-up pose, a narrow Y that read as an "I"; the card now has
  reviewed joints for every letter, docs/dance.md "YMCA".)
- The Gangnam lasso phase B reads as "the Sprinkler".
- The moonwalk and the cheerleader jump stay unrecognisable: they need foot sliding and an airborne split, which
  the engine cannot do.
