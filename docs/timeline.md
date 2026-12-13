# Layered per-part timeline (improvement 11)

The user asked for a more granular script, "maybe even have multiple motions on a given frame". The beat script
moves every part through the same beat boundaries: the arm waves *after* the walk, the head glance waits for the
gesture to end. The layered timeline gives each body part its own track of actions with their own start and end
times, so parts overlap the way real people do. Examples: keep walking while the arm waves, glance in the middle of
a gesture, react before the previous action is over.

It was opt-in: `timeline: true` on `POST /api/humanoid/run`, or the "Layered timeline" checkbox on the dashboard.
**Update (improvement 12, `docs/defaults.md`):** the field is now `timeline: 'auto' | true | false` (absent = auto)
and the dashboard toggle is Off / Auto / On. Auto uses the timeline writer only for prompts that ask for simultaneous
actions ("while", "at the same time"); everything else stays on the beat script, which reads more clearly on the
judges. Three known issues were fixed: knee-bend legs (curtsey) no longer stage as `stand`, a spine bow goes to full
size and pulls the head down with it (a derived follow action in compile), and a written "look down" keeps the eyes
down instead of being capped by the gaze-to-viewer rule.
Beat runs are unchanged: a decision without `timeline` compiles byte-identically (the golden tests pass unmodified).

## Format (script schema v4)

`AnimationScript.timeline` (`src/humanoid/timeline/types.ts`) has two parts.

**Beats** are the acting structure. Each beat has a label, an intent, an emotion and a start/end in seconds. Beats
may overlap. They name the moments for the viewer, the judges, the personality flourishes and the dashboard.

**Actions** sit on 5 tracks: `legs` (root and legs, the always-on base layer), `spine`, `head` (head and gaze),
`left_arm` and `right_arm`. Each action has these fields:

| field | meaning |
|---|---|
| `start`, `end` | seconds, in 0.1 s steps |
| `action` | a short direction for that part only |
| `intent` | why the part does it |
| `size` | small, medium or large |
| `easing` | one of the beat easings |
| `cycles` | repeats of a repeating gesture |
| `hold` | the pose stays after `end` |
| `beat` | the beat the action belongs to |

Actions are sequential within a track and overlap freely across tracks. Each action has implicit sub-moments:
rise → sustain (hold, or repeat `cycles` times) → release (back to rest, or a direct hand-off to the track's next
action).

The writer is `TimelineWriter` (`src/humanoid/timeline/script.ts`). It uses the same models as the beat writer:

- fast: gpt-6-luna at low reasoning
- quality: gpt-6.3-astra at low reasoning

It returns strict JSON. Its instructions put overlap first ("OVERLAP IS THE POINT"):

- the eyes and head lead the action
- follow-through overlaps the next action
- part starts are staggered by 0.1-0.4 s
- imagined props are mimed

There are 4 worked examples:

- walking while beckoning
- a glance at the clock in the middle of a hand gesture
- a shrug that starts while the point is still releasing
- raising a hand while sitting down

`normalizeTimeline` then does the following:

- rounds times to 0.1 s
- drops "hold"-only actions (a part that just keeps its pose)
- makes each track sequential (a start inside the previous action moves to that action's end)
- caps the counts (6 per track, 16 actions in total)
- scales into 12 s
- re-spans and orders the beats
- assigns ids (`lg1`, `sp1`, `hd1`, `la1`, `ra1`, …)

Per-beat `BeatScript`s are derived from the timeline (`deriveBeatScripts`), so the existing consumers (the script
panel, the judges, and the personality and liveliness questions) keep working.

Real example: timeline fast, "Walks forward while waving", from `out/timeline/overlap.json`. These are the writer's
actions after normalization, followed by the per-action decisions:

```
beat 0 0.0-3.2 s "walks forward while waving" (friendly)
hd1 head      0.0-0.5 "look toward the viewer"                                    small ease_out hold -> neutral, gaze viewer
lg1 legs      0.4-3.2 "walk about five steps forward at an easy, steady pace"      medium        -> stand + step_forward x4, weight forward
ra1 right_arm 0.7-3.1 "raise the right hand beside the head and wave from the elbow" medium x4   -> wave, size 0.82, 4 cycles
overlap lg1/ra1: together 0.99, lead a (legs), order free -> no shift
```

## Decisions (System 1, one request)

`TimelineDirector` (`src/humanoid/timeline/decide.ts`) asks everything in ONE Decisions API call. Option order is
fixed.

**Per action** (name `{id}__slot`):

| slot | asked for | options |
|---|---|---|
| `pose` | every action | the track's part poses (legs: legs poses) |
| `root` | legs | `ROOT_MOVES` |
| `steps`, `turn` | legs, when the text mentions travel or turning | step counts, turn angles |
| `weight` | legs | `WEIGHT_SHIFTS` |
| `size` | head, spine and arms | small, medium, large |
| `easing` | every action | `EASINGS` |
| `cycles` | when the text repeats something | counts |
| `gaze` | head | `GAZE_CHOICES` |

Tempo is derived from the character's energy and the action's speed words. It is not asked.

**Per overlapping pair**: up to 6 pairs that overlap by at least 0.2 s, ranked by how likely they are to conflict
(an arm against the other arm or the spine, the head against an arm, legs against an arm). The questions are:

| name | type | question | options |
|---|---|---|---|
| `o{n}__together` | predicate | can these two happen at the same time? | |
| `o{n}__lead` | choice | which part leads? | a, b, together |
| `o{n}__order` | choice | must one finish before the other starts? | free, a_first, b_first |

`resolveOverlaps` moves start times:

- An action that must wait starts 150 ms before the other one ends. The same applies when the answer is "free" but
  P(together) < 0.35. Later actions on its track cascade.
- When the two start within 400 ms of each other, the follower starts at least 160 ms after the leader.

The same request also carries the personality knobs and per-beat flourishes, and the clip-level liveliness questions.

After mapping, a beat whose actions all stage as invisible folds into its neighbour (`foldIdleBeats`). An invisible
action uses a rest pose with no travel, weight shift or repeat, or plainly continues the track's previous pose. A
"looks ahead" beat staged as a neutral head would otherwise be a dead beat.

Summary `BeatDecision`s per beat are derived for the router, the dashboard and the judges. The router keeps
`timeline`, skips beat escalation (the beats are summaries) and does not apply `applyScript`.

Costs and latency are in the eval section.

## Engine (System 0, `src/humanoid/timeline/compile.ts`)

`compileClipDetailed(decision)` branches to `compileTimelineDetailed` when `decision.timeline` is set (and
`noTimeline` is not).

1. **Base layer: legs.** The legs actions become a synthetic beat sequence compiled by the beat compiler with all
   layers off. So the gait (planted feet, root travel), the level changes (squat, seat tuck), jumps and card bounces
   are the same code as before. A non-standing legs pose that does not hold gets a stand-up beat. Gaps longer than
   the 3 s hold cap get filler beats. Hold times are solved in up to 3 passes, so each legs action starts at its
   scripted time: measure each beat's real start, then correct the hold before it.
2. **Upper tracks: spine, head, left arm and right arm.** Each action is keyed per track as rise → sustain →
   release:
   - **Rise.** The rise time is `transitionMs(tempo, displacement)` × the personality tempo × the per-run tempo,
     capped at 0.8 of the action span and floored by the speed cap. `anticipate_overshoot` adds anticipation and
     overshoot keys.
   - **Sustain.** A hold, the pose's cycle (nod, shake, beckon), the parametric wave, or a card alternation.
   - **Release.** Back to rest, unless the action holds or the track's next action starts within 150 ms.
   - **Interruption.** A new action interrupts whatever was playing (`cutAt`).
   - **Target pose.** The part pose goes through the same steps as before: personality style, emotion cap, per-run
     variation, wave centre, then scaled by `size` from rest. A head action's size is at least 0.9, so a glance
     reaches its target.
   - **Gate.** Each track has an activity gate (0 = idle, 1 = acting).
   - **Start jitter.** ±50 ms per action from the liveliness seed.
3. **Blend at 30 fps, per joint.** The legs and root come from the base layer. Each upper joint is the track's angle
   plus the base layer's offset from rest, times a weight. Contested joints follow this priority rule:
   - **Arms:** the gesture overrides. The walk's arm swing fades out while that arm acts (weight = 1 − activity) and
     stays on the other arm.
   - **Spine:** additive (weight 1). A lean during a walk keeps the walk's trunk motion on top.
   - **Head:** additive (weight 1). The gaze layer is applied last, at sampling time.

   Keys are then thinned: a key is dropped when its neighbours reproduce it within 0.15° / 1 mm. The first and last
   key of each beat or kind run is kept.
4. **Key attribution.** A key's `beatIndex` is the beat whose first visible action has started, but not before the
   previous beat's in-flight rises have arrived (and never after the beat's own first arrival). While the legs
   travel, keys take the legs action's beat. So the judges see each beat with its motion.
5. **Sampling-time layers stay.**
   - **Overlap lag.** The reference time is the median rise; the driver is the track with the biggest move.
     `guardLaggedArms` and the settle extension are unchanged.
   - **Liveliness.** Stance and weight come from the legs track, with holds measured on the base layer and gait
     windows quiet. Gaze segments come from the head actions: the head's target while acting, back to the viewer
     when it releases.
   - **Personality.** Style events fire at action arrivals, with the beat flourishes.
   - **Idle.** As before. The clip id hashes a `tl: 4` marker.

## Feedback, self-correct, anchor

`src/humanoid/timeline/correct.ts`:

- **Feedback edits one track action.** The target is the action clicked in the lanes (`targetAction`, e.g. `ra1`),
  else the action of the track the feedback names ("left hand", "head"), else the whole clip.
  - **Fast path (no call, deterministic):** earlier/later (±300 ms within the track), faster/slower, bigger/smaller,
    longer/shorter, more or fewer repeats, hold/let go. Every other action stays byte-identical.
  - **LLM path:** anything that asks for a different movement goes to the writer's model. It edits the timeline
    JSON (copying the rest verbatim). Changed actions are re-decided in one Decisions call. Unchanged actions keep
    their old decisions.
- **Self-correct verifies each action at its key time.** It renders one front-3/4 frame per visible action at its
  arrival and asks one Decisions call with a predicate per action ("does the right arm do <action>?"). An action
  under 0.5 gets its next-best pose from its own pose distribution (no extra call). The new pose is kept only when
  it verifies better and Tier 1 adds no hard failure. The report uses the `SelfCorrectReport` shape: one entry per
  action.
- **Anchor.** Signature-move prompts (gangnam, YMCA) keep the anchored beat path even with `timeline: true`, because
  the card stages key poses per beat. Converting staged cards into per-part tracks is a follow-up. `anchor: false`
  forces the timeline writer (the eval does this to compare).

## Dashboard

The "Layered timeline" checkbox is persisted. On a timeline run, 5 lanes appear under the timeline
(`src/app/humanoid/lanes.ts`):

- one block per action at its compiled time, with the rise shaded
- dashed blocks for invisible actions
- a playhead that follows the clip
- clicking a block aims the feedback box at that action (chip "→ action ra1")
- clicking a lane elsewhere seeks to that time

## Files

- `src/humanoid/timeline/`
  - `types.ts`
  - `script.ts`
  - `decide.ts`
  - `compile.ts`
  - `correct.ts`
- `src/humanoid/compile.ts`: branch, `noTimeline` and `leadInMs` options, exported helpers
- `src/humanoid/types.ts`: optional `timeline` fields
- `src/humanoid/direct/router.ts`
- `src/humanoid/direct/revise.ts`: `targetAction`
- `src/server/humanoid.ts`: opt-in flag, timeline revise and self-correct branches
- `src/app/humanoid/`
  - `api.ts`
  - `main.ts`
  - `feedback.ts`
  - `lanes.ts`
  - `humanoid.css`
- `src/app/humanoid.html`
- Scripts:
  - `scripts/timeline-run.ts`: one prompt
  - `scripts/timeline-eval.ts`: the eval
- Tests: `tests/humanoid/timeline.test.ts`

## Eval

Run `scripts/timeline-eval.ts`. Reports are in `out/timeline/{overlap,eval20}-report.md`. Evidence boards (frame
strips, trails and speed curves) are in `out/timeline/boards/`. "Current" is the beat-script pipeline (fast writer,
lively, personality) with the same seeds.

### Overlap-rich prompts (8; cards compared with anchoring off)

| prompt | onset spread ms cur/tl | T2 match cur/tl | T1 fails cur/tl | tier3 pairwise | video overall |
|---|---|---|---|---|---|
| Walks forward while waving | 96/78 | 0.29/**0.77** | 0/0 | tie | timeline |
| Sits down while looking at their phone | 67/95 | 0.15/0.05 | 1/1 | current | tie |
| Talks with their hands while shifting their weight | 92/97 | 0.72/0.78 | 0/0 | timeline | timeline |
| Picks up a box and turns around | 102/73 | 0.05/0.20 | 1/1 | timeline | current |
| Waves goodbye, then walks away | 39/58 | 0.85/0.86 | 0/0 | timeline | timeline |
| Nervously waits for news | 121/96 | 0.65/0.61 | 0/1 | current | timeline |
| YMCA (timeline, anchoring off) | 69/71 | 0.44/0.67 | 1/3 | current | timeline |
| Gangnam (timeline, anchoring off) | 50/38 | 0.83/0.13 | 2/3 | current | current |
| **mean; wins tl/cur/tie** | 80/76 | 0.50/0.51 | 5/9 | 3/4/1 | **5/2/1** |

Hard fails are 0/0 everywhere. With the video judge, the timeline also wins "overlap" 5/2/1 and "natural" 5/2/1.

The 4 extra Tier 1 fails on the timeline side come from the two cards run without their anchor, plus one dead-beat
on the nervous clip: a head "look down" that the gaze-to-viewer cap keeps under the 10 degree threshold. With
`timeline: true` the server keeps the cards on their anchored beat path, so in practice they match current.

### eval20 (no-regression set)

Scorecard row `timeline` in `docs/quality/history.md`:

- realism **0.561**, the best row so far (lively 0.554, motionlib 0.554)
- T2 match 0.67 (lively 0.68)
- T1 pass 0.97
- hard fails 0
- onset spread 90 ms against 58 ms for real mocap (lively 70)

The timeline staggers more than real motion now. The previous problem was lockstep (13 ms at baseline).

Pairwise against current on the same 20 prompts:

- **Video judge** (evidence boards, both orders): timeline wins overall 10/5/5, overlap 11/5/4, natural 11/5/4.
- **Tier 3 contact-sheet pairwise:** current wins 12/3/5. The static 3x3 sheet favours clean single key poses. Bows,
  curtsey and "walks forward" lose on both judges.
- **Tier 2 match:** 0.67 vs 0.69.
- **Losses:**
  - "Curtsies": the legs action picked `stand`, not a knee bend.
  - "Bows" and "Bows in a tired way": the single bow on the spine track reads weaker than the full-body beat.
  - "Walks forward": a 4-step walk with no arm action, judged against a 6-step walk.

### Latency and cost (server pipeline, e2e; 8 overlap prompts)

| variant | e2e ms | writer ms | decisions ms | $ / prompt |
|---|---|---|---|---|
| current (beat script, fast) | 7534 | 3419 | 3224 | 0.0285 |
| timeline fast | **5713** | 3758 | 1357 | 0.0222 |
| timeline quality | 16376 | 13537 | 2301 | 0.0228 |

For non-card prompts, timeline fast takes about 3.0-5.5 s e2e. The writer takes about 2.2-4.4 s and the one
Decisions call takes 0.3-0.9 s. Card prompts take the anchored path in every variant, which costs about 10-13 s.

Questions per request run from 33 (walk + wave: 13 action + 3-12 overlap + personality + lively) to 75 (box +
turn, 12 actions: 42 action + 18 overlap + 15 clip). Input is 9-22k tokens at $0.1/MTok, so $0.001-0.0022 per
request. The fast writer costs about $0.012-0.018.

### Visual check

Boards in `out/timeline/boards/overlap-walk_wave-*.png` and `overlap-nervous-*.png`:

- **Walk while waving:** the timeline waves *during* the walk (wave cycles at 1.8-3.6 s while the feet step; the
  left arm keeps its walking swing). The clip is 5.0 s. The beat version walks with the arm up, then does the wave
  cycles after the walk stops (6-8 s). Its clip is 10 s.
- **Nervous:** the timeline has two staggered hand fidgets (left forearm, then right, twice), head turns between
  them, and weight shifts. The beat version has one left-hand movement and then holds. The last 2 s of the timeline
  clip are quiet.
