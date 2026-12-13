# Real-motion retrieval (improvement #8, `motionlib`)

Beats can now play short pieces of real motion-capture recordings instead of being staged from poses. A library of
labelled 0.5–5 s segments is cut from 174 retargeted mocap takes. For each script beat, retrieval offers 5–8
candidates and the Decisions API picks one or "none", plus how to play it. System 0 crossfades the segment in with the
feet planted and the root aligned, and layers the liveliness passes on top where that makes sense. A Tier 1 guard
drops any segment whose adapted version fails a hard check. With no segments, the compiled clip is byte-identical to
the clip from before this change.

**Update (improvement 12, `docs/defaults.md`):** real motion now defaults to **auto**: the Decisions API classes
each beat (`b{i}__motion_kind`) and only whole-body acts play segments (plain walks were tried and dropped: astra pairwise preferred poses on every walk comparison), and self-correct drops a segment whose beat fails its intent check. The request field is
`realMotion: 'auto' | true | false` (absent = auto), and the dashboard toggle is Off / Auto / On. The text below
describes the original opt-in version (`realMotion: true`, every beat may play a segment).

The feature was **opt-in**: the request flag is `realMotion: true`, and the dashboard has a "Real motion" toggle. The
measured results are below. On the judges this project uses, it does not beat the pose path:

- The scorecard is flat: 0.555 against 0.561 for the same decisions without segments, with strict leakage exclusion.
- The VLM pairwise loses clearly.
- The VLM also prefers today's poses over the *actual* real mocap clip, 15 to 2. Contact-sheet VLM judging rewards
  readable key poses, not real motion.

Where real motion wins is mostly whole-body acts and walks: walks, a proud bow, a curtsey, a pick-up, a dance, a
fighting stance. It loses most often on arm gestures such as waves, where the posed version holds a large, readable
silhouette.

## Library

| | |
|---|---|
| takes | 174: 50 Bandai Namco (47 catalog + 3 extras), 124 CMU (30 catalog + 94 new) |
| segments | 984 (620 atomic, 364 phrases); duration p10/p50/p90 = 1.5 / 2.4 / 4.4 s |
| by source | Bandai 215, CMU 769 |
| storage | `data/motionlib/index.json` (840 KB: metadata) and `data/motionlib/tracks.json.gz` (2.7 MB: 30 fps frames, 0.1° / 1 mm, takes capped at 20 s) |
| build | `npx tsx scripts/motionlib-build.ts [--fetch]` (`--fetch` downloads missing BVH files with curl into `out/mocap-raw/cmu2/`; downloads are parsed as text only) |
| selection | `scripts/motionlib-selection.ts`: every take, with its label, description, style and source file |

Segments per category:

| category | segments | labels |
|---|---|---|
| greeting / social | 215 | bye 41, direct_traffic 36, bow 35, byebye 25, curtsey 11, wave-* 36, shake_hands 8, guide 7, call 5, raise-up-* 8, give_directions 2, high_five 1 |
| locomotion | 169 | walk 120 (normal, sad, happy, tired, old, sneaky, brisk, …), turn 15, pace 7, walk_back 6, walk_turn 6, walk_side 4, walk-left 3, march 3, hopscotch 3, run 2 |
| sport / action | 136 | throw 33, punch 15, jump 14, kick 12, swing_bat 12, box 12, flex 11, duck 7, exercise 7, basketball 7, throw_catch 3, golf 3 |
| idle | 127 | idle 103 (waiting styles: bored, impatient, cold, drunk, elderly, teen, …), look_around 14, stretch 10 |
| everyday | 123 | pick_up 30, sit 25, drink 20, groom 14, swat 7, pay 7, peekaboo 6, write_board 6, stand_up 5, put_on_hat 3 |
| emotion | 118 | emotion 51 (happy, sad, scared, upset, cold, …), laugh 28, cry 21, mope 12, shrug 6 |
| talk | 58 | talk_gesture 29, argue 23, respond 3, phone 3 |
| dance | 38 | dance 31, dance-short 7 |

### Segmentation and descriptors (`src/humanoid/motionlib/track.ts`)

- **Activity** is the sum of the body-frame speeds of the wrists, ankles, head and hips, plus the root speed,
  smoothed over 5 frames.
- **Atomic cuts** come from dynamic programming over the local activity minima. Pieces are 0.5–3 s long, with
  1.2–2.4 s preferred.
- **Phrases** join 2–3 consecutive atomic pieces, up to 5 s, so that a whole gesture is available as one piece (for
  example a bow that goes down and comes back up). Quiet pieces inside a gesture take are labelled `idle`.
- **Descriptors**:
  - label, style, the take's description, emotion and style tags;
  - the parts that move;
  - which hand is used;
  - arm height, measured as the shoulder-to-wrist elevation in the chest's own frame, so a bow does not read as a
    "low hand";
  - side-to-side swings, counted by hysteresis reversals of the wrist and of the elbow and wrist angles;
  - trunk bow or lean, head turns and nods;
  - contact state: planted, stepping, travel (net travel > 0.35 m), airborne, low, or seated;
  - travel and turn amounts;
  - whether the piece starts and ends at rest;
  - a one-line description for the Decisions API.
- **Leg-less takes**: 10 CMU takes have dead leg channels. They are kept with `upperOnly`, so they never play
  `whole_body`.

## Retrieval and decision

### Shortlist

The shortlist is built in `retrieve.ts` (pure) and `library.ts` (Node). Each beat is queried with its action, the
prompt, its directions, the character's emotion and style, its active parts, its root move, its hand and its
duration. Scoring:

- **Action**: a label hit on the beat action +3, on the prompt +2.2, on a direction +1.5; a miss −1.
- **Words**: token overlap, up to +1.5.
- **Style**: a match +1.
- **Parts**: overlap of the parts that move.
- **Duration**: −0.4·|log(duration ratio)|.
- **Completeness**: a gesture that goes rest → rest +0.25, a complete phrase +0.25, a mid-action piece −0.4.
- **Hand**: a two-handed recording on a one-handed beat −0.4.
- **Locomotion**: a walking beat with no arm action +1 for a walking recording. A walking beat that also gestures
  (waving, talking, …) −2.5 for a walking recording, because it would drop the gesture; the gesture's recording plays
  on the upper body over the engine's walk instead.
- **Hard exclusions**: travelling recordings on in-place beats, and idle pieces when the beat asks for an action.

The top 6 are offered, at most 2 from one take, each scoring at least 2.5.

### Questions

The Decisions API gets five questions per beat with candidates. The option order is fixed. The questions are appended
after the lively questions in the same call, so they cost no extra round trip.

| question | options |
|---|---|
| `b{i}__segment` | `none`, `m1` … `mK`. Each candidate reads `Real recording (<label>, <style>): <measured notes>. Uses <hand>; moves <parts>[, travels …].` The instruction says the label is reliable and the notes are automatic and approximate. |
| `b{i}__seg_speed` | 0.75 / 1 / 1.25 |
| `b{i}__seg_parts` | whole_body (default for in-place beats: the performer's weight shifts come with it) / upper_body (over the beat's own legs) / one_arm |
| `b{i}__seg_mirror` | no / yes |
| `b{i}__seg_amp` | 0.8 / 1 / 1.2 (upper-body joints scaled about rest) |

### Mapping rules (`questions.ts`)

- A travelling recording on an in-place beat is dropped.
- A walking or turning beat with an in-place recording plays it on `upper_body` over the engine's gait. This is how
  "walk while waving" works.
- A walking recording on a walking beat plays whole.
- An `upperOnly` take is never `whole_body`.
- `one_arm` needs a one-handed recording. The exception is a one-handed beat playing a recording that raises both
  hands: it takes only the matching arm.
- The mirror follows the beat's hand.

Beats that play a whole-body segment are not escalated: their confidence is max(beat confidence, p).

## System 0: blending (`compile.ts`, `adapt.ts`, `sample.ts`)

- **Adaptation**:
  - mirror (swap l/r, then [x, −y, −z]);
  - speed, resampled at 30 fps;
  - amplitude, as a slerp about rest of the upper-body joints;
  - the root is expressed relative to the first frame.
- **Trimming**: a segment longer than 1.6× the beat's script time is cut at its quietest frame. A complete gesture
  (it ends where it started) is never cut, because its quietest frame is often the held extreme, such as the bottom
  of a bow. The beat runs longer instead.
- **Whole body**:
  - **Keys**: dense 30 fps keys, crossfaded in over 150–500 ms. The fade scales with the joint displacement, so a hand
    travelling 1 m peaks at about 3 m/s.
  - **Feet planted** (`plantFeet`): the root is offset so the recording's feet midpoint lands where the current
    pose's feet are. When the recording's hips and knees are within the joint limits, the legs are re-solved with
    two-bone IK so each foot keeps the current stance; the recorded foot motion is applied as a delta on top.
  - **After the segment**: an extra hold of up to 1.5 s if the script wants more time. Return-to-rest brings the
    upper body back and leaves the feet where they are. If the recording's legs could not be planted (a deep bow
    pitches the pelvis past the limits), the whole body returns.
  - **Sampling**: a `real` window makes the sampler play the raw keys (no overlap lag), crossfaded with the layered
    sample at its edges. If the end pose is outside the joint limits, the window also covers the hold and the return,
    because the layers clamp to the limits.
- **Partial** (upper body, one arm):
  - The owned joints come from the recording.
  - The rest of the body follows the beat's own pose directions, including the gait on walking beats.
  - A `real` window lists the owned joints.
  - Gaze is dropped while the head is owned. Stance and lively layers apply only on pose beats.
- **Unchanged pose path**: `clearArmPaths` blends without clamping only when an end key is already outside the
  limits, which only recorded keys are. Pose-only clips never take that branch. The golden hashes of the
  personality, root-motion and new motionlib tests are unchanged.

## Safety

`guard.ts` compiles each decision with and without its segments and runs Tier 1. A segment beat that introduces a new
hard fail is removed, up to 4 rounds.

- **Recorded runs**: every recorded eval20 and broad57 decision has 0 hard fails with real motion.
- **Guard rejections**: 0–2 per set.
- **Tests**: `tests/humanoid/motionlib.test.ts` (22 tests) covers:
  - encoding, segmentation and reversal counting;
  - retrieval, and leakage exclusion by take and by performer + action;
  - mirror, speed and trimming;
  - golden identity: `tests/humanoid/motionlib-golden.json` holds hashes of the lively set; also `noSegments` equals
    stripping the segments;
  - 0 hard fails for all recorded decisions;
  - bow guard behaviour;
  - walk-while-waving;
  - every mapping rule.

## Server and dashboard

- **Server**: `POST /api/humanoid/run {realMotion: true}` uses a second Decisions provider that has the library. It
  is built on first use. When segments play, the response also carries `clipPoses`: the same decision compiled from
  poses only.
- **Dashboard**:
  - The "Real motion" checkbox in the transport bar is persisted. It applies to the next run. On a run that used
    segments, it switches the viewport between the real-motion clip and the poses-only clip.
  - A strip under the timeline lists each beat's segment: action label, source take, adaptations and probability. The
    tooltip adds the description, licence and the rules applied.
- **Verified** with Playwright (`channel: 'chrome'`) on a separate port. A direct API run of "Walks forward while
  waving with the right hand" returned a real CMU wave on the upper body over the engine's walk.

## Evaluation

Scripts:

| script | what it does |
|---|---|
| `scripts/motionlib-record.ts --set eval20\|broad57 --exclude none\|take\|performer_action` | re-records the decisions (same plans as `lively`) with the new questions |
| `scripts/motionlib-eval.ts --decisions <file> --label <l> [--pairwise --yes] [--control]` | the same decisions compiled with and without segments: coverage, Tier 1, learned realism judge, latency, and VLM pairwise in both orders |
| `scripts/motionlib-sheets.ts <decisions> [ids] [--out dir]` | REAL reference / POSES / REAL MOTION sheets |
| `scripts/quality-scorecard.ts --pool-exclude-segments` | the pose-novelty pool drops the prompt's own take and every segment's source take |

**Leakage**: `take` drops the reference take from retrieval. `performer_action` also drops every take by the same
performer of the same action; this is the strict setting and the one that counts. `none` is reported to show how much
leakage would inflate the numbers.

### Results (final library; eval20 = the scorecard's 20 prompts, broad57 = 63 broad prompts incl. 6 repeats)

Every comparison is paired: the same recorded decisions, compiled with segments (REAL MOTION) and with them stripped
(POSES). Only the real-motion pass differs.

**Scorecard** (`quality-scorecard.ts --pool-exclude-segments`, eval20). Mean of 3 idle seeds; the seed-to-seed spread
is about ±0.005.

| run | realism | W1 rel | jerk ratio | onset spread g/r ms | pose mean/p90° | T1 pass | hard fails | dur ratio |
|---|---|---|---|---|---|---|---|---|
| poses (same decisions, segments stripped) | **0.561** | 0.56 | 0.63 | 70/58 | 7.9/11.0 | 0.97 | 0 | 0.91 |
| real motion, exclusion performer+action (strict) | **0.555** | 0.65 | 0.82 | 60/58 | 7.8/12.3 | 0.89 | 0 | 0.96 |
| real motion, exclusion take | **0.544** | 0.68 | 0.83 | 54/58 | 7.4/10.8 | 0.88 | 0 | 0.91 |
| real motion, no exclusion (leaky: plays the reference take itself) | 0.595 | 0.52 | 0.81 | 53/58 | 7.1/10.5 | 0.94 | 0 | 0.89 |
| history row `motionlib` (strict, default seed) | 0.554 | 0.65 | 0.83 | 58/58 | 7.7/12.4 | 0.89 | 0 | 0.96 |

Real motion moves the onset spread and the jerk ratio to real values, and the duration ratio closer to 1. It worsens
W1, the p90 pose distance and the Tier 1 soft-check pass rate (foot sliding, smoothness and grounding in a few clips).
Without exclusion, the score jumps by +0.04: that is what leakage would look like.

**Learned realism judge** (tree model; the pose pool drops the reference take and every segment's source take) and
**VLM pairwise**. The VLM is shown untitled 3×3 sheets in both orders (an inconsistent pair counts as a tie) and is
asked only about prompts where a segment plays.

| set | exclusion | coverage (beats / prompts) | realism poses → real | VLM overall real / poses / tie | alive | natural | matches prompt |
|---|---|---|---|---|---|---|---|
| eval20 | performer+action | 14/24 / 14/20 | 0.525 → 0.530 | 1 / 10 / 3 | 3/7/4 | 2/9/3 | 1/11/2 |
| eval20 | take | 17/24 / 16/20 | 0.525 → 0.507 | 2 / 10 / 4 | 5/5/6 | 3/9/4 | 2/11/3 |
| eval20 | none | 20/24 / 19/20 | 0.525 → 0.501 | 2 / 11 / 6 | 6/7/6 | 4/9/6 | 2/13/4 |
| broad57 | performer+action | 54/79 / 48/63 | 0.498 → 0.506 | 6 / 31 / 11 | 10/30/8 | 8/30/10 | 6/31/11 |
| broad57 | none | 68/79 / 58/63 | 0.498 → 0.523 | 11 / 31 / 16 | 13/32/13 | 13/30/15 | 10/32/16 |
| **control**: the actual real reference clip vs poses (eval20) | – | – | – | **2 / 15 / 3** | 4/11/5 | 3/14/3 | 2/16/2 |

**Reading the results.**

- **The VLM metric**: in the control row, the VLM prefers the posed clip over the *genuine* mocap of the same action
  15 to 2, and calls it more "natural" 14 to 3. The pairwise judge cannot credit real motion. Retrieved real motion
  does about as well as the real clip itself.
- **Where real motion won** (broad57, strict): a proud bow, a walk, a happy walk, a pick-up, a short dance, an angry
  goodbye.
- **Where it lost**: mostly waves (8 one-hand, 3 two-hand), bows (5), walks (4) and jumps (3). The VLM's reasons
  were "the arm only comes up near the head" against the pose version's high, held wave.
- **Tier 1**: hard fails stayed at 0 everywhere. The guard rejected 0–1 segments per set.

**Latency.** The segment questions ride in the same Decisions API call as the other questions. Per run, retrieval adds
p50 24 ms and the Tier 1 guard adds p50 120–133 ms (max 591 ms). End-to-end System 1 latency was p50 740–810 ms and
p90 0.9–2.0 s.

**Visual check** (sheets viewed by hand: REAL reference / POSES / REAL MOTION, in `out/motionlib/sheets/`).

- **Walks** (`eval20-pa/bandai_walk_normal.png`): real heel-toe steps with arm swing, closer to the reference than
  the posed walk.
- **Tired bow** (`eval20-pa/bandai_bow_tired.png`): a real slow, deep bow that comes back up. Deeper than the
  reference.
- **Goodbye** (`eval20-pa/bandai_bye_normal.png`): a real overhead wave. The reference itself is a smaller wave.
- **Shrug** (`eval20-pa/cmu_113_16_shrug.png`): a real palms-out shrug, similar to the posed one.
- **Raised hand** (`eval20-pa/bandai_raise-up-right-hand_normal.png`, before the hand rule): it raised both hands. The
  mapping now plays only the beat's arm.
- **Walk while waving** (`walk-wave/walk_wave.png`): the engine's walk with a real CMU wave on the upper body. It
  works, but the wave is shorter than the beat (segments are not looped).
- **Curtsey**: a small, real dip that reads less clearly than the exaggerated posed curtsey.

Raw reports: `out/motionlib/eval-<label>.md|json` (per prompt: segment, adaptations, Tier 1, realism, pairwise verdict
and reason). Pairwise sheets: `out/motionlib/pair/<label>/`.

### Follow-ups

1. **Loop cyclic segments** (waves, walks) to fill the beat instead of holding the last frame. Most wave losses are a
   wave that is too short or too low.
2. **Use real motion selectively**: walks, whole-body acts and idles get it by default; arm gestures stay posed or get
   amplitude 1.2. Gate this on a better judge than the contact-sheet VLM, which prefers poses even over the real clip:
   human ratings, or a video-based VLM.
3. **More one-person gesture takes**: the library is thin on high, clear waves and on pointing.
4. **Stitch a walking-with-gesture take**: real legs from a walk with a real arm from a wave. This needs root-synced
   leg ownership.
5. **Self-correct and revise** do not yet know about segments; the router's `keepLively` carries them through
   escalation and bandit overrides only.

## Licences and attribution

The derived files `data/motionlib/index.json` and `data/motionlib/tracks.json.gz` are subject to the licences of
their sources. Each take and segment has a `license` field.

- **Bandai Namco Research Motion Dataset 1 and 2**: **CC BY-NC 4.0**, non-commercial use only. Attribution: "Bandai
  Namco Research Motion Dataset, (c) 2022 Bandai Namco Research Inc., CC BY-NC 4.0." Cite: Kobayashi, Liao, Inoue,
  Yojima, Takahashi, *Motion Capture Dataset for Practical Use of AI-based Motion Editing and Stylization*,
  arXiv:2306.08861 (2023). **Do not ship Bandai-derived segments in a commercial product.** Filter `source ===
  'bandai'` out of the index for that.
- **CMU Graphics Lab Motion Capture Database**: the BVH conversion by Bruce Hahne (cgspeed), mirrored at
  `github.com/una-dinosauria/cmu-mocap`. Free for research and commercial use. Attribution: "The data used in this
  project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217."
