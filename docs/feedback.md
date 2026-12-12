# Feedback + revise loop

After a run, the humanoid dashboard lets you say what to change ("make the wave bigger and slower", "she should look at
the door first") and get a new **version** of the animation. Versions form a history (v1 → v2 → v3 ...) you can view,
A/B against each other, revert to and branch from, or carry over to an edited prompt.

Code: `src/humanoid/direct/revise.ts` (routing, fast path, script reviser, diff), `src/server/humanoid.ts`
(`HumanoidService.revise / session / accept`), `src/server/humanoid-logic.ts` (`FeedbackSessions`,
`parseReviseRequest`), `src/app/humanoid/feedback.ts` (panel + pure history functions), tests in
`tests/humanoid/revise.test.ts` and `tests/humanoid/revise-history.test.ts`, eval in `scripts/feedback-eval.ts`.

## UX

- **Feedback panel** under the timeline (appears after the first run): a text box, chips (bigger, smaller, faster,
  slower, more energetic, calmer, add a reaction, other hand, return to rest) and beat targeting: click a beat header in
  the System 1 table or a timeline segment to aim the feedback at that beat (shown as a removable "→ beat N" chip;
  nothing targeted = the model decides which beats).
- **Revise** produces a new version. The strip shows `v1 original → v2 "make the wave…" → v3 …`; click any version to
  view it. The route line says how it was handled (`routed: size → fast path (no LLM) · 669 ms` or
  `routed: gaze → script reviser (LLM) · 4.3 s`), plus the reviser's one-line explanation.
- **What changed** lists per-beat script and decision changes (`beat 1: tempo normal → slow · move 0.90 → 1.22 s`, new /
  removed beats, style knob moves) and how many untouched beats kept identical decisions. In the System 1 table, changed
  cells are outlined with a "was X" tag and edited / new beat headers are marked.
- **A/B**: the `A/B v3 ⇄ v2` button (or key **B**) swaps between the current version and its parent (or any version
  chosen for comparison) at the same playhead time in the same viewport. **sheets** shows both contact sheets side by side.
- **Revert / branch**: viewing an older version and revising from it starts a branch (history keeps both lines; the
  version strip follows the current lineage).
- **Edit the prompt** (collapsible): re-run with a new prompt while keeping the history; with "carry my feedback"
  checked, the script reviser rewrites the script for the new prompt honoring the earlier notes; unchecked, it is a
  fresh run (same character and seed) recorded as the next version.
- **keep** (👍) marks a version as accepted (optional learner signal, below).
- History persists in `localStorage` (`motion-arbiter.feedback.v1`, pruned to 8 sessions × 24 versions, always keeping
  v1 and the current version; drops oldest sessions on quota errors) and in server memory (`FeedbackSessions`, LRU 50
  sessions × 40 versions). The client always sends the base run and the feedback history, so a server restart loses
  nothing.

Screenshots: `out/feedback/ui-1-after-run.png` … `ui-9-reprompt-carry.png` (`npx tsx scripts/feedback-eval.ts ui`).

## API (additive)

- `POST /api/humanoid/revise` `{sessionId, baseVersionId, base?, feedback, targetBeats?, chip?, kind?: 'feedback'|'reprompt', prompt?, carryFeedback?, history?, scriptMode?}`
  → the usual run payload plus `revision: {versionId, parentId, sessionId, n, kind, feedback, route, changes, applied, explanation}`.
  The run payload is unchanged otherwise; `decision.latencyMs/costUsd` cover the revision.
- `GET /api/humanoid/session/<id>` → versions (id, n, parent, feedback, route) of a session.
- `POST /api/humanoid/accept` `{sessionId, versionId}` → `{updated}`.

## Routing: one Decisions API call

The feedback is routed by the Decisions API (System 1), in a single request, with the base script, the beats (with
their current decisions) and the feedback as state:

| question | kind | options (fixed order) |
|---|---|---|
| `fb__aspect` | choice | timing, amplitude, body_part, emotion, root_motion, structure, gaze, other |
| `fb__knobs_only` | predicate | can this be done only by turning the knobs below (no new / removed / rewritten actions)? |
| `fb__tempo` | choice | unchanged, slower, faster |
| `fb__holds` | choice | unchanged, shorter, longer |
| `fb__size` | choice | unchanged, smaller, bigger |
| `fb__energy` | choice | unchanged, calmer, more_energetic |
| `fb__hand` | choice | unchanged, other_hand |
| `fb__rest` | choice | unchanged, return_to_rest, hold_final_pose |
| `fb__steps` | choice | unchanged, fewer, more |
| `fb__whole_clip` | predicate | does it apply to the whole animation? (only without user targets, >1 beat) |
| `fb__beat_{i}` | predicate | does it apply to beat i? (same condition) |

Mapping: a knob moves when its argmax is not `unchanged` and P(unchanged) < 0.5. Targets: the user's beats if any,
else the beats with P ≥ 0.5 when P(whole clip) < 0.5, else all beats (knob defaults: other hand → gesture beats, return
to rest → last beat, steps → walking beats). **Fast path** iff P(knobs only) ≥ 0.5, at least one knob moves and every
knob is feasible (steps need a stepping root, other hand needs a one-arm gesture); otherwise the **LLM path**. A chip
skips routing entirely (a fixed route, 0 ms). If the Decisions call fails, a keyword router is the fallback (it is also
the baseline in the eval). The route (aspect + probabilities, knobs, targets, reasons, latency route / re-stage /
total, cost) is in `revision.route`.

## Fast path (no LLM)

Only the targeted beats' decisions change; everything else is copied verbatim. One more Decisions call re-asks just
the affected questions (`b{i}__tempo`, `b{i}__hold`, `p__energy`, `p__exaggeration`, `p__gesture_size`, `p__tempo` for
whole-clip timing, ...) with the feedback and the previous pick appended to the state, then guards make sure the move
goes the requested direction (guarded ordinal moves: an answer that doesn't move or moves the wrong way is replaced by
the next step in the right direction). On top: timing factors (slower ×1.35, faster ×0.72, calmer ×1.2, more
energetic ×0.8, re-clamped to the tempo's range), holds (longer ×1.6 / +300 ms min, shorter ×0.5), smaller = intensity
×0.45, bigger = wave height one step up, other hand = mirrored arm poses / lead / hand, return to rest / hold final
pose, steps = next step count. The director's script is synced (body texts, timings) so later LLM revisions see the
real state. If the knobs had nothing left to change (already at the maximum, already returning to rest), the request
escalates to the script reviser.

## LLM path: ScriptReviser

The script writer's model (fast: gpt-6-luna, quality: gpt-6.3-astra) gets the current script, the feedback history and
the new note, and returns a strict-schema revision: an explanation, an optional new character, and a beat list where
each beat is `keep` (from = old index, copied verbatim server-side), `edit` (a full new beat) or `new`. Rules in the
prompt: change only what the feedback asks, keep everything else exactly, order words ("first", "before", "then", "at
the end") mean a separate beat at that point. Merge: kept beats are byte-identical, an `edit` equal to the original
becomes `keep`, the layout keeps kept beats' move / hold times. Then the plan is re-staged with one Decisions call
(router as for runs, no repair loop, so kept beats stay verbatim) and the kept beats' old decisions are substituted
back (remapped to their new index). The personality / lively profile is kept unless the character changed. Diff:
`diffRevision` reports kept / edited / new beats, removed beats, script and decision cell changes, and checks that every
untouched beat's decisions are identical.

Edit-prompt with carry runs the same reviser with the new prompt and the history ("keep honoring these notes").

## Learner signal (accept)

`keep` sends `POST /accept`; the server gives a reward-1 update, once per version, to the bandit arms for the poses that
the accepted version changed relative to its parent (`changedPosePicks`). Rationale: an accepted revision is direct
evidence that those picks are what the user wanted for that beat context, a stronger and cheaper signal than the
judge. Unchanged poses get nothing (no evidence either way); revisions that are not accepted get no negative update
(feedback is often about taste, not wrongness).

## Eval (`scripts/feedback-eval.ts`)

22 labeled (prompt, feedback) pairs over 6 prompts covering every aspect, plus 3 chains of 3 rounds (each round revises
the previous round's version): 31 revisions, recorded through `HumanoidService.revise` in-process, sequentially, fast
script mode, fixed seed. Labels give the expected path (fast vs LLM) and the acceptable aspects. Judged with GPT
vision on untitled 3×3 contact sheets, both orders (inconsistent orders count as a tie), "which better satisfies this
feedback, given the original prompt?" and "which looks more natural?". Realism is the tree model (`judgeRealism`),
Tier 1 = `runHumanoidChecks` hard checks. Report: `out/feedback/report.md`, before/after pairs in `out/feedback/pairs/`.
Judging spent $2.04 (recording well under $1).

### Routing (Decisions API routing questions vs labels; keyword router as a baseline)

| | Decisions routing | keyword baseline |
|---|---|---|
| path accuracy (fast vs LLM) | **1.00** (31/31) | 0.81 |
| aspect accuracy (fb__aspect in the accepted set) | **1.00** | 0.90 |
| label fast -> routed fast / LLM | 19 / 0 | |
| label LLM -> routed LLM / fast | 12 / 0 | |
| fast routes escalated to the reviser (knobs had nothing left to change) | pt_rest, chain_surprise_r1 | |
| final path = label | 29/31 | |

### Does the revision address the feedback? (VLM pairwise on contact sheets, both orders; inconsistent = tie)

| question | revision wins | before wins | tie | revision win rate (excl. ties) |
|---|---|---|---|---|
| satisfies the feedback | 23 | 1 | 7 | 0.96 |
| more natural | 12 | 1 | 18 | 0.92 |
| satisfies, fast path only | 12 | 0 | 5 | 1.00 |
| satisfies, llm path only | 11 | 1 | 2 | 0.92 |

### Preservation and quality

- untouched beats with identical decisions: **27/27** (1.00); fast path 11/11, LLM path 16/16
- realism (tree model, 0-1): before 0.46 -> after 0.49 (mean delta 0.03; fast 0.08, LLM -0.02)
- Tier 1 hard fails on revised clips: **2/31** (su_energetic: limb_through_body; su_left_fist: limb_through_body)

### Latency per route (end to end on the server, sequential)

| path | n | route p50 | re-ask / revise+re-stage p50 | total p50 | total p95 | mean cost |
|---|---|---|---|---|---|---|
| fast (all) | 17 | 202 ms | 249 ms | 436 ms | 720 ms | $0.0003 |
| fast via chip | 4 | 0 ms | 249 ms | 250 ms | 456 ms | $0.0002 |
| fast via routing | 13 | 285 ms | 170 ms | 457 ms | 720 ms | $0.0004 |
| LLM | 14 | 270 ms | 2.06 s | 2.54 s | 3.91 s | $0.0128 |

Notes on the numbers:

- Routing matched the labels on all 31 (path and aspect); the keyword baseline gets 0.81 / 0.90. Two fast routes
  escalated to the reviser because the knobs had nothing to change: `pt_rest` (the point already returns to rest; the
  reviser also kept the script, so v2 equals v1 — correct, but the UI could say "already done") and
  `chain_surprise_r1` "bigger" (exaggeration / gesture size already at the top; the reviser enlarged the beats instead,
  and the VLM preferred it).
- The fast path never lost a pairwise comparison (12 wins, 5 ties); ties are mostly small changes that are hard to see
  on a contact sheet (other hand on a symmetric view, a slightly smaller jump, a longer hold of the last pose).
- The one loss (`chain_walk_r2`, "look back over her shoulder at the end") is a real weakness: the new beat is a head
  turn that is small at this camera distance; the engine's look-back is subtle.
- Both Tier 1 hard fails are inherited, not caused: the base "Look surprised, jump up, then pump your fist" already
  fails `limb_through_body` on beat 1's raise_overhead, and both revisions keep that beat's arm.
- Realism (tree model) is noisy per clip; the drops (e.g. `sw_skip_wave` 0.52 → 0.07, `sw_faster` 0.52 → 0.31) follow
  the feedback (removing the wave leaves a short sit/stand clip; faster sit/stand is less mocap-like). Mean +0.03.
