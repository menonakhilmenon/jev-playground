# Humanoid judge live probe

<!-- findings:start -->
## Findings (hand-written; preserved across probe reruns)

- **The pipeline discriminates.** Combined reward good 0.83 vs broken 0.41 (the broken clip also hits the 0.5 hard-fail cap
  through Tier 1 alone). Tier 2 goodness 0.81 vs 0.35, Tier 3 mean rubric 3.7 vs 1.9. Pairwise picked the good clip in both
  presentation orders. The good clip judged against an unrelated prompt ("does three jumping jacks") drops `matches_prompt`
  from 0.86 to 0.04 and every `beat_i_shows` to 0.00, so the per-beat predicates track prompt adherence, not just image quality.
- **Decisions API is deterministic.** The same sheet gave identical probabilities in both rounds (~0.5-0.9 s, ~1.9k input
  tokens, ~$0.0002 per call). Re-asking does not reduce noise, so ask once.
- **Per-beat predicates are the most useful Tier 2 signal.** The broken clip got beat_0_shows 0.24 and beat_1_shows 0.03,
  while the good clip got 0.96-1.00 on every beat. These feed `perBeat` directly.
- **VLMs can't see penetration on stick sheets. Code owns it.** `limb_through_body` fired at 0.87 on the clean sheet and 0.92 on
  the broken one with the first wording. With the current wording ("clearly buried inside the chest ... ignore arms that merely
  cross in front"), it scores 0.21 on the clean sheet and 0.10 on the broken one. Fewer false positives, still no detection.
  A trial `below_floor` predicate gave 0.99 / 1.00, which is useless. Tier 3 also never mentioned the hand in the chest. It did
  catch the 15 cm sink, but only because the numeric summary reports the lowest joint height. Tier 1 caught all three defects
  with exact joint, time and beat (floor_penetration on the ankles at 2333-3400 ms, feet_grounded sinking 15 cm,
  limb_through_body on r_wrist with 11 cm depth).
- **Tier 3 critiques follow the format.** Every bullet named a beat, a time range, one body part and a fix in pose-library
  terms (for example "legs: stand for beat 0, then transition to legs: sit"). Beat verdicts were ✓✓✓ for the good clip and ✗✗
  for the broken one in both rounds. Scores moved by at most 1 point between rounds. gpt-5.5 at reasoning=low took 4.5-8.5 s
  and ~$0.022-0.028 (estimate).
- **Stick sheets cap the taste scores.** The good clip only reached weight_and_balance 3, timing_and_spacing 3 and
  expressiveness 3-4. The critiques asked for more wave oscillation and a root shift into the sit, which are fair notes on the
  synthetic clip. Expect the real 3D sheet to judge taste better and geometry no better.
- **Real 3D sheet** (engine fixture, "waves hello then sits down"). Tier 1 found a real engine bug that neither VLM tier saw:
  during the sit transition (beat 1, 2746-2929 ms) both ankles go 10 cm below the floor, and feet_grounded reports an 18 cm sink
  from 2013 ms. Tile t=2631 shows it once you know to look. The 82 cm foot slide is the legs extending into `sit`: it's real
  skating, but expected for this pose, so it stays a soft check. Tier 2 rated the clip highly (goodness 0.94, both beats ≥ 0.93)
  and so did Tier 3 (prompt_adherence 5, both beats ✓). The Tier 3 critique repeated the synthetic-clip notes: the wave is
  static, and the sit needs a weight shift or a step_back. The stick fallback for the same trace gave nearly the same answers
  (Tier 2 goodness 0.95, rubric within 1 point), so it works as a no-browser substitute. The engine example trace has only
  24 samples (183 ms apart), so jerk detection was skipped. Sample at ≥ 30/s (`recommendedSampleCount`).
- Live calls this session: 17 (11 synthetic + 2 wording trial + 4 real), about $0.20 estimated.
<!-- findings:end -->


Run: 2026-12-12T13:47:48.322Z · live API calls: 11

Fixtures (src/humanoid/judge/scenarios.ts, rendered with renderStickSheet: `out/humanoid-judge-{good,bad}.png`):
- **good**: "waves hello then sits down" — beat 0 waves (right hand), beat 1 crouches with arms forward, beat 2 sits on the floor knees up.
- **bad**: same prompt and same claimed poses (right_arm=wave, legs=sit), but beat 0 squats with the right hand jammed through the chest, beat 1 stands up and sinks 15 cm into the floor.
- **good-vs-wrong-prompt**: the good clip judged against "does three jumping jacks" (Tier 2 only).
- fixtures/humanoid/example-clip.json + example-sheet.png not present at probe time; real-sheet run skipped.

## Tier 1 (code)

| run | failed checks | reward |
|---|---|---|
| good | none | 0.822 |
| bad | floor_penetration (l_ankle 2333-3400ms), feet_grounded (legs 2000-3400ms), limb_through_body (r_wrist 500-3400ms) | 0.399 |

**bad#1 Tier 1 details**

- floor_penetration: l_ankle is 7 cm below the floor at 2333-3400ms (beat 1) (+1 more: r_ankle is 7 cm below the floor at 2333-3400ms (beat 1))
- feet_grounded: legs: both feet sinking (-15 cm vs standing ankle height) at 2000-3400ms (beat 1, not an airborne pose)
- limb_through_body: right_arm r_wrist passes 11 cm into the torso at 500-3400ms (beat 1, pose rest)

## Tier 2 (Decisions API predicates on the contact sheet)

_This run used the first `limb_through_body` wording. It has since been replaced (see Findings)._

| run | pose_unnatural | limb_through_body | off_balance | matches_prompt | beat_0_shows | beat_1_shows | beat_2_shows | goodness | latency ms | in tok | est. cost |
|---|---|---|---|---|---|---|---|---|---|---|---|
| good#1 | 0.20 | 0.87 | 0.07 | 0.86 | 1.00 | 1.00 | 0.96 | 0.81 | 496 | 1981 | $0.0002 |
| bad#1 | 0.23 | 0.92 | 0.07 | 0.03 | 0.24 | 0.03 | – | 0.35 | 861 | 1801 | $0.0002 |
| good#2 | 0.20 | 0.87 | 0.07 | 0.86 | 1.00 | 1.00 | 0.96 | 0.81 | 573 | 1981 | $0.0002 |
| bad#2 | 0.23 | 0.92 | 0.07 | 0.03 | 0.24 | 0.03 | – | 0.35 | 678 | 1801 | $0.0002 |
| good-vs-wrong-prompt | 0.63 | 0.96 | 0.07 | 0.04 | 0.00 | 0.00 | 0.00 | 0.20 | 626 | 1985 | $0.0002 |

## Tier 3 (VLM rubric)

| run | model | prompt_adherence | naturalness | weight_and_balance | timing_and_spacing | expressiveness | beats ok | latency ms | in/out tok | est. cost | reward |
|---|---|---|---|---|---|---|---|---|---|---|---|
| good#1 | gpt-5.5-2026-04-23 | 5 | 4 | 3 | 3 | 3 | ✓✓✓ | 4580 | 2411/345 | $0.0224 | 0.822 |
| bad#1 | gpt-5.5-2026-04-23 | 1 | 2 | 2 | 2 | 2 | ✗✗ | 7325 | 2292/525 | $0.0272 | 0.399 |
| good#2 | gpt-5.5-2026-04-23 | 5 | 4 | 3 | 3 | 4 | ✓✓✓ | 4488 | 2411/335 | $0.0221 | 0.842 |
| bad#2 | gpt-5.5-2026-04-23 | 2 | 2 | 2 | 2 | 2 | ✗✗ | 8515 | 2292/551 | $0.0280 | 0.419 |

**good#1** critique:

- beat 2 @ 2500-3400ms, root: The sit lands with the hips very low and the center of mass shifted well backward, but the root stays fixed, so the descent reads a bit like collapsing backward rather than deliberately sitting down. -> fix: root: add step_back or shift back into the sit; tempo: slow for the descent with a clearer settle.
- beat 1 @ 1700-2500ms, spine: The transition into sitting is readable, but the forward lean and reaching arms feel mechanical and under-supported by a weight shift. -> fix: spine: use lean_forward more clearly through the crouch, then transition to lean_back; legs: crouch held slightly longer before sit.
- beat 0 @ 0-1700ms, right_arm: The right-hand wave reads, but it is mostly a held raised pose with limited visible side-to-side greeting motion, making the hello a little static. -> fix: right_arm: alternate wave with raise_overhead/arm_out_side accents or use tempo: snappy with a short hold at the top.

**bad#1** critique:

- beat 1 @ 1700-3400ms, legs: The planned floor sit is not achieved; hips remain around standing height by the end and the pose reads as standing, not seated. -> fix: legs: use sit with a slower descent and a final long hold in the seated pose.
- beat 0 @ 0-1700ms, right_arm: The right-hand wave is too low and not shaped like a greeting; it reads more like an arm held out while crouching. -> fix: right_arm: use wave with the hand raised near head height; keep spine: upright and legs: stand.
- beat 0 @ 433-1700ms, legs: The body sinks into a squat/crouch during the wave, which distracts from the hello and anticipates sitting too early. -> fix: legs: stand for beat 0, then transition to legs: sit only after 1700ms; tempo: normal or slow for the sit.

beat verdicts: beat 0 ✗ The hello wave does not read clearly: the right arm stays low/sideways and the body drops into a crouch instead of presenting an upright greeting.; beat 1 ✗ The sit-down beat is essentially missing; the character returns toward standing with hips still high and never settles onto the floor.

**good#2** critique:

- beat 2 @ 2500-3400ms, root: The sit reads, but with root=stay the hips drop almost straight down/back into a floor sit, giving little sense of transferring weight or intentionally placing the body. -> fix: root: use step_back or add a slight backward root shift before legs=sit; tempo: slow for the descent.
- beat 1 @ 1700-2500ms, legs: The transition into sitting is readable but mechanical: the crouch is a simple knee bend without much preparatory settling or weight shift. -> fix: legs: use squat instead of crouch, or tempo: slow with a longer hold before beat 2.
- beat 0 @ 500-1433ms, right_arm: The right-hand hello is clear, but it holds a fairly similar raised pose across the wave, so the gesture feels more like a held salute than a lively wave. -> fix: right_arm: keep wave but use snappy tempo or alternate with raise_overhead/ wave spacing for a clearer oscillation.

**bad#2** critique:

- beat 1 @ 1700-3400ms, legs: The planned sit is missing: the final pose reads standing rather than seated, and the hips remain high instead of lowering to the floor. -> fix: legs: use sit with a clearer lowered seated pose; tempo: slow for the descent and add a short settle hold at the end.
- beat 0 @ 0-1700ms, right_arm: The hello wave is not legible because the right hand never gets into a friendly raised waving silhouette; it stays low/sideways and blends with a crouch-like body motion. -> fix: right_arm: use wave with the hand raised near head height; spine: upright; legs: stand.
- beat 0 @ 433-1700ms, legs: The body sinks into a squat during the wave, which distracts from the greeting and makes the first beat feel like preparation to crouch rather than waving hello. -> fix: legs: keep stand during beat 0; root: stay; reserve the lowering action for beat 1.

beat verdicts: beat 0 ✗ The right arm action does not read as a clear hello wave; it looks more like a low side reach while the body drops into a crouch.; beat 1 ✗ The character does not sit down on the floor; it rises back toward standing, with hips still high and legs mostly vertical.

## Per-beat scores

| run | beat | phrase | score | t1 | t2 | t3 |
|---|---|---|---|---|---|---|
| good#1 | 0 | waves hello with the right hand | 0.90 | 1.00 | 1.00 | 0.75 |
| good#1 | 1 | lowers the arm and bends the knees to sit | 0.90 | 1.00 | 1.00 | 0.75 |
| good#1 | 2 | sits down on the floor | 0.89 | 1.00 | 0.96 | 0.75 |
| bad#1 | 0 | waves hello with the right hand | 0.40 | 0.88 | 0.24 | 0.00 |
| bad#1 | 1 | sits down on the floor | 0.26 | 0.63 | 0.03 | 0.00 |
| good#2 | 0 | waves hello with the right hand | 0.90 | 1.00 | 1.00 | 0.75 |
| good#2 | 1 | lowers the arm and bends the knees to sit | 0.90 | 1.00 | 1.00 | 0.75 |
| good#2 | 2 | sits down on the floor | 0.89 | 1.00 | 0.96 | 0.75 |
| bad#2 | 0 | waves hello with the right hand | 0.40 | 0.88 | 0.24 | 0.00 |
| bad#2 | 1 | sits down on the floor | 0.26 | 0.63 | 0.03 | 0.00 |

## Pairwise (good=A vs bad=B, both orders)

winner: **A** · per-order: A / A · 2952 ms (parallel) · est. $0.0323

- order 1: Candidate 1 clearly reads the prompt: in beat 0 from 0-1700ms the red/right arm lifts and waves while the body stays standing, then beat 1 from 1700-2500ms lowers both arms forward with knees bending, and beat 2 from 2500-3900ms brings the hips down near the floor into a seated pose. Candidate 2 starts crouching during beat 0 instead of a clean hello wave, and in beat 1 from 1700-3400ms it rises back toward standing with hips around 0.8 and even an ankle below the floor, so it does not actually sit down.
- order 2: Candidate 2 reads the prompt more clearly: beat 0 from 0-1700ms has the right/red arm lifted and waving while the body stays upright, then beat 1 at 1700-2500ms adds a believable knee bend and forward reach before beat 2 at 2500-3900ms lowers the hips to the floor. Candidate 1 loses readability because during beat 0 the legs crouch oddly while waving, and in beat 1 from 2133-3400ms the hips rise back toward standing rather than sitting, with feet/ankles dipping below the floor.

## Discrimination summary

- reward: good 0.832 vs bad 0.409
- Tier 2 goodness: good 0.811 vs bad 0.347
- Tier 3 mean rubric: good 3.70 vs bad 1.90
- matches_prompt: good 0.86 · same clip vs wrong prompt 0.04

## Errors

none

Total est. cost: $0.1330 (estimates from src/judge/pricing.ts constants, not billed amounts).

<!-- real:start -->
## Real 3D sheet

Real clip: "waves hello then sits down", 4210 ms, 24 trace samples (real-3d = engine sheet, real-stick = same trace through renderStickSheet).

**real-3d** · reward 0.500 · est. $0.0307

- Tier 1 failures: floor_penetration: l_ankle is 10 cm below the floor at 2746-2929ms (beat 1) (+1 more: r_ankle is 10 cm below the floor at 2746-2929ms (beat 1)) | feet_grounded: legs: both feet sinking (-18 cm vs standing ankle height) at 2013-2929ms (beat 1, not an airborne pose) | foot_sliding: left foot (l_ankle) slides 82 cm while planted at 2013-4210ms (beat 1, root stay) (+1 more: right foot (r_ankle) slides 82 cm while planted at 2013-4210ms (beat 1, root stay))
- Tier 2: pose_unnatural=0.10, limb_through_body=0.01, off_balance=0.06, matches_prompt=0.90, beat_0_shows=0.93, beat_1_shows=0.99 (goodness 0.94, 869 ms)
- Tier 3 (5439 ms): prompt_adherence=5, naturalness=3, weight_and_balance=3, timing_and_spacing=4, expressiveness=3; beats 0✓; 1✓

- beat 1 @ 1810-2631ms, root: The sit-down happens with root=stay, so the body drops into a seated position without a convincing backward/downslope weight transfer; the COM ends far behind the feet, making the descent feel tippy until the seated pose is reached. -> fix: root: use step_back or add a preparatory backward weight shift before legs=sit; keep tempo=slow with ease_in_out.
- beat 0 @ 526-1579ms, right_arm: The hello reads, but the wave is mostly a held raised arm with limited side-to-side hand variation, so it feels closer to a static raised greeting than an active wave. -> fix: right_arm: use wave with more oscillation/follow-through, or add a short hold only after the waving motion.
- beat 1 @ 2631-4210ms, spine: Final seated pose is readable, but the repeated long hold with a leaned-back torso feels a bit stiff and neutral rather than settled comfortably on the floor. -> fix: spine: soften from lean_back toward upright/slump during the hold; head: neutral or slight look_down to support the seated settle.

**real-stick** · reward 0.500 · est. $0.0219

- Tier 1 failures: floor_penetration: l_ankle is 10 cm below the floor at 2746-2929ms (beat 1) (+1 more: r_ankle is 10 cm below the floor at 2746-2929ms (beat 1)) | feet_grounded: legs: both feet sinking (-18 cm vs standing ankle height) at 2013-2929ms (beat 1, not an airborne pose) | foot_sliding: left foot (l_ankle) slides 82 cm while planted at 2013-4210ms (beat 1, root stay) (+1 more: right foot (r_ankle) slides 82 cm while planted at 2013-4210ms (beat 1, root stay))
- Tier 2: pose_unnatural=0.12, limb_through_body=0.04, off_balance=0.05, matches_prompt=0.95, beat_0_shows=0.96, beat_1_shows=1.00 (goodness 0.95, 404 ms)
- Tier 3 (4890 ms): prompt_adherence=4, naturalness=3, weight_and_balance=3, timing_and_spacing=3, expressiveness=3; beats 0✓; 1✓

- beat 1 @ 1810-3112ms, root: The sit-down reads, but with root=stay the body drops back into a seated floor pose without a convincing weight transfer or controlled lowering; the center of mass ends far behind the feet/seat, making the transition feel tippy and staged. -> fix: root: use step_back or add a small backward root shift into legs=sit; tempo: slow with a clearer settle hold at the end.
- beat 0 @ 549-1464ms, right_arm: The right hand is raised for hello, but the wave has limited visible side-to-side change, so it reads more like a held raised hand than an active wave. -> fix: right_arm: keep wave but use a snappier tempo or alternate wave extremes more clearly during the beat.
- beat 1 @ 2013-2563ms, spine: During the descent the torso stays fairly stiff and then leans back late, which reduces the sense of a person deliberately sitting down. -> fix: spine: use lean_forward during the lowering, then lean_back only once legs=sit is established.

<!-- real:end -->
