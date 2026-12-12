# Human ratings and judge calibration

The automated judges (Tier 1 physics checks, Tier 2 Decisions-API image predicates, Tier 3 VLM rubric, the realism
tree judge, the mocap scorecard) decide what the learner reinforces. When they disagree with the person using the
page, the learner optimizes the wrong thing. In the "do the gangnam style" session the reward stayed around 0.6
("fine") while the user wrote "looks super weird" and then "looks nothing like the original".

This feature records the person's ratings as data, measures which judges agree with them, and (behind a flag, once
there is enough data) lets the learner use a reward fit to the ratings.

## How to rate (so it is useful)

The rating row sits under the viewport (below the Feedback panel) and always rates **what is in the viewport**: the
fresh run, or whichever feedback version you clicked (the row says `Rate v2`).

- **👍 / 👎** (keys **+** and **−**, when no text box has focus). This is the most useful signal: give it on every clip
  you look at, including the boring-but-fine ones. A ratings set with only 👎 cannot tell which judge is right.
- **1–5 on three axes** (optional): `asked` = matches what I asked, `natural` = looks natural, `character` = has
  character. Use them when the clip is mixed (right action but stiff: asked 4, natural 2). Click again to clear.
- **Tags** (open with `tags · note`, opens by itself after a 👎): wrong pose, wrong body part, timing off, stiff, weird
  ending, feet slide, too subtle, too much. Tags tell us *which* judge should have caught it.
- **Note** (optional): one line in your own words; Enter saves.
- **About a beat** (optional): select a beat the same way as for feedback (click its header in the System 1 table or
  its timeline segment); the rating then carries `about beat N`. Click the chip to rate the whole clip instead.
- Rate **several versions of the same run** (v1, v2, v3…): pairs of versions you rated differently are the cleanest
  test of a judge (same prompt, same character, only the change differs).
- Rate fast and honestly; a gut 👍/👎 in a second is better than a careful score you skip. You can change a rating any
  time: it saves automatically (`saved` / `updated`), and the server keeps the latest revision.

`your ratings: N` (right of the row) opens a small panel: counts, the judges that agree most / least with your 👍/👎,
warnings while n is small, the human-aligned-reward status, **import feedback history**, and a link to the raw JSON.

**Import feedback history** sends this browser's feedback sessions (prompts, feedback texts, kept versions, their
judges and decisions; they live only in localStorage) to the server as bootstrap evidence. Do this once in the
browser where you ran the gangnam session: that session is not on disk anywhere else.

## API

| route | body / result |
|---|---|
| `POST /api/humanoid/rate` | `{ ratingId, clipId, prompt, rating: { thumb?, axes?: {matches?, natural?, character?}, tags?, note?, beats? }, version?: { sessionId, versionId, parentVersionId, n, kind, feedback, accepted }, settings?: { mode, planner, scriptMode, system2, personality, rootMotion, selfCorrect }, decision, clip?, judge? }` → `{ ok, ratingId, rev, n, judgeSource }`. Re-posting the same `ratingId` updates the rating (append-only log; latest wins). 400 on an empty rating, bad ids or axis values outside 1–5. |
| `GET /api/humanoid/ratings/summary` | counts (thumbs, axes, tags, beat-attached, sessions, prompts), per-signal agreement (AUC, Spearman per axis, pair agreement), best / worst judges for 👍/👎, per-tag most sensitive signal, warnings, human-reward status, feedback-import counts. |
| `POST /api/humanoid/ratings/import-feedback` | `{ versions: [{ sessionId, id, n, parentId?, kind?, feedback?, accepted?, prompt, clipId, judge?, decision? }] }` → `{ imported, skipped }` (dedupes by session/version). |

Routes are registered in `src/server/index.ts`; handlers in `src/server/ratings.ts`.

## What is stored

`data/ratings/ratings.jsonl`, one JSON line per save (`RatingRecord`, `src/humanoid/calibrate/types.ts`):

- `ratingId`, `rev` (1 on first save), `ts`, `prompt`, `rating` (thumb, axes, tags, note, beats);
- `ids`: `clipId`, `sessionId`, `versionId`, `parentVersionId`, `versionN`, `decisionId` (hash of the per-beat picks),
  `scriptId` (hash of the director's script); `version` (feedback text that produced it, kept flag); `seed`;
- `settings`: UI mode / planner / script mode / System 2 / personality / root motion / self-correct, plus planner
  source, script-writer mode, the cast personality and escalated beats from the decision; `beats` (index + phrase);
- `judge`: the full judge output the server broadcast for that clip (`judgeSource: "server"`, recorded from the SSE
  `hjudge` event: Tier 1 checks, Tier 2 predicates, Tier 3 scores + critique, reward, per-beat scores, sheet URL),
  falling back to the page's copy (`"client"`);
- `realism`: the realism tree judge (score, logit, flags, per-beat), computed when the rating is saved (~ms, free);
- `clipRef`: `clips/<clipId>.json` under `data/ratings/`, the archived decision **and** the clip exactly as the page
  showed it (~50 KB), written once per clip. `compileClip(decision)` re-renders it; the stored clip is the ground truth
  if System 0 has changed since.

Nothing secret is stored: request fields are whitelisted, and every stored object goes through `sanitize()` (drops
keys like `apiKey` / `authorization` / `token`, redacts `sk-…` and `Bearer …` strings). The decision sent to the page
is already stripped of API payloads (`toClientRaw`).

Also in `data/ratings/`: `feedback-import.jsonl` (imported feedback history), `pairwise.jsonl` (VLM verdicts on rated
pairs, from the `pairwise` command), `reward-model.json` (the fitted human-aligned reward, with its status).

## Calibration (`scripts/judge-calibration.ts`, `src/humanoid/calibrate/`)

```
npx tsx scripts/judge-calibration.ts                  # report: out/ratings/calibration.{md,json}, data/ratings/reward-model.json (offline)
npx tsx scripts/judge-calibration.ts bootstrap        # evidence without ratings: out/ratings/bootstrap.{md,json} (offline, cached)
npx tsx scripts/judge-calibration.ts gangnam --yes    # paid probe (~$1-3): out/ratings/gangnam.json + contact sheets
npx tsx scripts/judge-calibration.ts pairwise --yes   # paid: VLM pairwise on rated pairs -> data/ratings/pairwise.jsonl
```

Signals (`signals.ts`, all oriented higher = better): combined reward; Tier 1 pass rate and no-hard-fail; Tier 2
`matches_prompt`, per-beat "shows X" (mean and worst beat), 1 − `pose_unnatural` / `off_balance` /
`limb_through_body`; the five Tier 3 rubric axes and their mean; realism tree score and logit; mocap scorecard
headline (only for prompts that have a real mocap take in `data/mocap/catalog.json`); for beat-attached ratings, the
same judges restricted to the rated beats.

Metrics (`metrics.ts`, `agreement.ts`):

- **AUC for 👍/👎** per signal (Mann-Whitney with ties; Hanley-McNeil SE). 0.5 = the judge knows nothing about your
  verdict, 1 = it ranks every 👍 above every 👎, < 0.5 = it is backwards.
- **Spearman ρ** of each signal against each 1–5 axis.
- **Per tag**: AUC of each signal for "not tagged" vs "tagged" (which judge drops when you say `feet slide`).
- **Pair agreement**: for two rated versions of the same session with different human scores, how often the signal
  orders them the same way (flat deltas count ½ and are reported separately).
- **Pairwise VLM vs you** on the pairs the `pairwise` command judged.

Warnings are printed instead of conclusions when n is small (< 10 thumbs, one class only, < 5 pairs).

### Human-aligned reward and the learner flag

`reward.ts` fits an L2 logistic regression from the clip-level signals to P(👍) (thumb, else mean axis ≥ 3.5 / ≤ 2.5),
picks the L2 strength by stratified 5-fold CV, and reports the CV AUC next to the current judge reward's AUC. It
refuses to fit (status `too_few`) below **30 labelled ratings or 8 per class** (`MIN_RATINGS`, `MIN_PER_CLASS`): with
12 correlated signals, fewer labels fit noise, and the CV AUC itself has an SE of ~0.1 at n = 30.

The learner uses it only when **`HUMAN_REWARD=1`** is set on the server *and* `data/ratings/reward-model.json` has
status `ok` with n ≥ 30 (`src/humanoid/calibrate/learner.ts`, hooked into `judgeAndLearn` in
`src/server/humanoid.ts`). Then each bandit update uses
`(1 − α)·judgeScore(beat) + α·P(👍 | judge signals)` with `α = HUMAN_REWARD_ALPHA` (default 0.5): the judge's per-beat
contrast is kept for credit assignment, the level moves toward what you like. Otherwise it is a no-op. Re-run the
report after new ratings; the server re-reads the model file when it changes. Turn it on only if the report says the
CV AUC beats the judge reward.

## Bootstrap: what we can say with n = 0 (out/ratings/bootstrap.md)

1. **Pairwise VLM verdicts between script-iteration rounds** (15 files, ~340 decisive verdicts per question; a proxy:
   another VLM, not a person). Only Tier 2 tracks them: `matches_prompt` and per-beat "shows X" agree 0.56–0.63. The
   Tier 3 rubric is near chance (0.47–0.56) mostly because it does not move: naturalness is identical in ~89% of pairs,
   prompt adherence in ~60%. The realism tree judge and Tier 1 are at chance (0.46–0.52); the mocap scorecard only
   agrees on "more natural" (0.60, n = 132). Caveat: Tier 1 / realism / scorecard were recomputed with today's System 0
   from the recorded decisions, so they can differ from what that VLM saw.
2. **Feedback history**: not on disk (localStorage + server memory only). Import it from the page (above) and re-run.
3. **The gangnam probe** (`gangnam.json`, contact sheets in `out/ratings/gangnam/`): "do the gangnam style" on today's
   code (3 fast seeds, 1 quality), then the user's two feedback texts replayed as a session, plus a control prompt.
   - The **combined reward stays 0.60–0.68 on every gangnam version** (control 0.82), so nothing turns red.
   - **Tier 2 `matches_prompt` does catch it**: 0.28 / 0.29 / 0.21 on v1 and the two revisions the user rejected, but it
     carries only ~2–3% of the reward (1 of 6–9 predicates averaged into Tier 2's 20%). A `matches_prompt < 0.5` gate
     would have capped those versions at 0.4.
   - **Per-beat adherence is circular**: it checks the script's own phrases ("sets up with a jaunty bounce"), so v2,
     which the user called "nothing like the original", has the *highest* beat adherence (0.83).
   - **Tier 3 is flat**: 3s on every axis for every gangnam version and the control (values used: {3, 4}).
   - **Realism and Tier 1 flag all gangnam versions** (realism 0.03–0.22 vs control 0.62; foot_sliding, balance,
     smoothness fail) but neither is a hard check nor in the reward, and neither separates good from bad versions of
     the dance.
   - A **reference-aware VLM** question (told what the dance looks like: crossed-wrist gallop, lasso arm, side hop) rates
     the rejected revisions 2/5 and the fresh runs 3/5 (quality mode 4/5), i.e. it follows the user's direction. The
     judges we have never compare against what the thing is supposed to look like; they compare against the script.

Blind spots, in short: the reward averages away the one predicate that saw the problem; the per-beat check grades the
script, not the request; Tier 3 does not discriminate; realism/Tier 1 see "unusual" but not "wrong". Ratings will tell
us how much each matters for you; until then, a matches_prompt gate and a reference-aware question for named
dances / known moves are the obvious candidates to test against your 👍/👎.

## Files

- UI: `src/app/humanoid/rating.ts` (RatingPanel; wired in `main.ts`, host `#rating` in `humanoid.html`, CSS appended to
  `humanoid.css`).
- Server: `src/server/ratings.ts` (routes registered in `src/server/index.ts`).
- Calibration: `src/humanoid/calibrate/{types,store,signals,metrics,agreement,reward,items,scorecard,learner}.ts`.
- Script: `scripts/judge-calibration.ts`. Tests: `tests/humanoid/ratings.test.ts`, `tests/humanoid/ratings-calibration.test.ts`.
