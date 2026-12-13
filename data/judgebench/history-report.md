# Re-judging past decisions with the new judges

Generated 2026-12-13T01:18:36.612Z by `npx tsx scripts/judge-bench.ts history-report`. Cell = new-side wins - old-side wins (ties). Clips recompiled from the recorded decisions with today's engine and baked (30 fps), like the benchmark. Combined weights: fitted on the benchmark.

| past comparison | old verdict (source) | combined (new default) | combined motion part | combined intent part | realism v2 | video Decisions motion | video Decisions intent | Tier 2 matches_prompt | video pairwise astra natural | video pairwise astra prompt | video pairwise astra overall | video pairwise gpt-5.5 overall |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| liveliness pass vs the same decisions without it (77 prompts) (n=83) | sheet VLM: lively wins natural 28-12 (37 ties), overall 28-12 -> kept | 48-35 (0 ties) | 50-33 (0 ties) | 52-31 (0 ties) | 55-28 (0 ties) | 41-42 (0 ties) | 40-43 (0 ties) | 52-29 (2 ties) | 36-35 (12 ties) | 15-18 (50 ties) | 34-37 (12 ties) | – |
| fast script writer (r10) vs the original writer (r0), 35 prompts (n=35) | sheet VLM: expressive 16-4, natural 11-7, prompt 12-8 -> fast mode default | 17-18 (0 ties) | 19-16 (0 ties) | 14-21 (0 ties) | 13-22 (0 ties) | 21-14 (0 ties) | 14-21 (0 ties) | 15-15 (5 ties) | 21-11 (3 ties) | 11-12 (12 ties) | 20-11 (4 ties) | – |
| quality script writer (r9) vs the original writer (r0), 35 prompts (n=35) | sheet VLM: expressive 24-3, natural 9-9, prompt 18-9 -> quality mode | 17-18 (0 ties) | 22-13 (0 ties) | 18-17 (0 ties) | 20-15 (0 ties) | 24-11 (0 ties) | 17-18 (0 ties) | 16-18 (1 ties) | 19-14 (2 ties) | 19-4 (12 ties) | 21-11 (3 ties) | – |
| personality pass (v1) vs script-easing, eval20 (n=20) | sheet VLM: script-easing preferred 11-3 (6 ties) -> fixed to v2 | 9-11 (0 ties) | 10-10 (0 ties) | 8-11 (1 ties) | 11-9 (0 ties) | 9-11 (0 ties) | 9-10 (1 ties) | 10-8 (2 ties) | 10-6 (4 ties) | 5-3 (12 ties) | 10-5 (5 ties) | – |
| personality pass (v2, shipped) vs script-easing, eval20 (n=20) | not re-run (pairwise skipped after the fix) | 8-12 (0 ties) | 8-12 (0 ties) | 8-12 (0 ties) | 8-12 (0 ties) | 7-13 (0 ties) | 8-12 (0 ties) | 9-10 (1 ties) | 11-5 (4 ties) | 4-3 (13 ties) | 12-5 (3 ties) | – |
| real-motion segments vs the same decisions as poses (strict leakage), eval20 + broad57 (n=62) | sheet VLM: poses win overall 10-1 (eval20) and 31-6 (broad57) -> real motion opt-in, off by default | 46-16 (0 ties) | 55-7 (0 ties) | 19-43 (0 ties) | 60-2 (0 ties) | 27-34 (1 ties) | 23-39 (0 ties) | 16-45 (1 ties) | 15-39 (8 ties) | 15-45 (2 ties) | 12-45 (5 ties) | – |
| CONTROL: the actual real mocap reference vs our posed clip, eval20 (n=20) | sheet VLM: poses win 15-2 (natural 14-3) | 18-2 (0 ties) | 20-0 (0 ties) | 3-17 (0 ties) | 20-0 (0 ties) | 7-13 (0 ties) | 7-13 (0 ties) | 1-19 (0 ties) | 8-11 (1 ties) | 5-12 (3 ties) | 7-13 (0 ties) | – |
| signature-move anchoring: anchored vs unanchored, 59 named-move runs (n=60) | sheet VLM "looks more like <move>": anchored 39-14 (6 ties) -> kept | 25-35 (0 ties) | 21-39 (0 ties) | 31-29 (0 ties) | 33-27 (0 ties) | 24-36 (0 ties) | 31-28 (1 ties) | 32-28 (0 ties) | 21-29 (10 ties) | 42-14 (4 ties) | 38-17 (5 ties) | – |
| anchored + self-correct vs anchored, 59 runs (n=59) | sheet VLM: +self-correct 23-8 (28 ties) | 26-10 (23 ties) | 22-14 (23 ties) | 28-8 (23 ties) | 16-20 (23 ties) | 23-13 (23 ties) | 21-15 (23 ties) | 26-7 (26 ties) | 21-10 (28 ties) | 20-12 (27 ties) | 21-13 (25 ties) | – |
| visual self-correct after vs before, 16 named-move prompts (n=16) | sheet VLM shows-prompt after 6-3 (7 ties); natural after 4-2 (10 ties) -> kept | 8-3 (5 ties) | 5-6 (5 ties) | 6-5 (5 ties) | 6-5 (5 ties) | 4-7 (5 ties) | 6-5 (5 ties) | 6-4 (6 ties) | 4-5 (7 ties) | 4-3 (9 ties) | 5-5 (6 ties) | – |

## Per-pair agreement with the old verdicts

Where the original eval stored a per-pair verdict: on decisive old verdicts, how often the new combined judge / astra pairwise agree, and how many flip (old said new-side wins, new judge says old-side wins, or vice versa).

| comparison | old question | decisive old | combined agrees / flips | astra overall agrees / flips |
|---|---|---|---|---|
| lively_vs_head | overall | 28 | 18 / 10 | 13 / 12 |
| script_fast_vs_r0 | natural | 18 | 9 / 9 | 11 / 6 |
| script_quality_vs_r0 | natural | 18 | 13 / 5 | 14 / 4 |
| realmotion_vs_poses | overall | 48 | 19 / 29 | 35 / 9 |
| realref_vs_poses | overall | 17 | 2 / 15 | 13 / 4 |
| anchor_after_vs_before | looks_like | 54 | 32 / 22 | 39 / 10 |
| anchor_sc_vs_after | looks_like | 31 | 20 / 11 | 17 / 12 |
| selfcorrect_after_vs_before | natural | 6 | 4 / 2 | 3 / 3 |

## Real motion vs poses by segment category

| category | n | combined | combined motion | realism v2 | video Decisions motion | astra natural | astra prompt | astra overall | old sheet VLM overall |
|---|---|---|---|---|---|---|---|---|---|
| arm_gesture | 27 | 17-10 (0 ties) | 25-2 (0 ties) | 26-1 (0 ties) | 11-15 (1 ties) | 4-21 (2 ties) | 2-25 (0 ties) | 1-22 (4 ties) | 1-18 (8 ties) |
| idle | 1 | 0-1 (0 ties) | 0-1 (0 ties) | 1-0 (0 ties) | 0-1 (0 ties) | 0-1 (0 ties) | 0-1 (0 ties) | 0-1 (0 ties) | 0-1 (0 ties) |
| locomotion | 13 | 11-2 (0 ties) | 11-2 (0 ties) | 13-0 (0 ties) | 9-4 (0 ties) | 1-10 (2 ties) | 1-11 (1 ties) | 1-12 (0 ties) | 3-6 (4 ties) |
| whole_body_act | 21 | 18-3 (0 ties) | 19-2 (0 ties) | 20-1 (0 ties) | 7-14 (0 ties) | 10-7 (4 ties) | 12-8 (1 ties) | 10-10 (1 ties) | 3-16 (2 ties) |

Per prompt (real motion): segment labels -> combined / astra overall

- realmotion:eval20:bandai_bye_normal "Waves goodbye" [arm_gesture: wave-right-hand] -> combined new, astra old, old old
- realmotion:eval20:bandai_bye_tired "Waves goodbye in a tired way" [arm_gesture: wave-right-hand] -> combined new, astra old, old tie
- realmotion:eval20:bandai_bye_happy "Waves goodbye happily" [arm_gesture: wave-right-hand] -> combined new, astra tie, old old
- realmotion:eval20:cmu_143_25_waving "Waves hello" [arm_gesture: wave-right-hand] -> combined old, astra old, old old
- realmotion:eval20:bandai_bow_tired "Bows in a tired way" [whole_body_act: bow] -> combined new, astra old, old old
- realmotion:eval20:bandai_wave-both-hands_normal "Waves with both hands" [arm_gesture: byebye] -> combined new, astra new, old tie
- realmotion:eval20:bandai_wave-right-hand_normal "Waves with the right hand" [arm_gesture: wave] -> combined old, astra old, old old
- realmotion:eval20:cmu_113_16_shrug "Shrugs" [whole_body_act: shrug] -> combined new, astra old, old tie
- realmotion:eval20:cmu_113_23_stretch_yawn "Stretches and yawns" [idle: stretch] -> combined old, astra old, old old
- realmotion:eval20:bandai_walk_normal "Walks forward" [locomotion: walk] -> combined new, astra old, old new
- realmotion:eval20:bandai_guide_normal "Gestures to show someone the way" [arm_gesture: direct_traffic] -> combined old, astra tie, old old
- realmotion:eval20:bandai_bow_normal "Bows" [whole_body_act: bow] -> combined new, astra new, old old
- realmotion:eval20:bandai_walk_sad "Walks forward sadly" [locomotion: walk] -> combined new, astra old, old old
- realmotion:eval20:cmu_113_03_curtsey "Curtsies" [whole_body_act: curtsey] -> combined new, astra new, old old
- realmotion:broad:bandai_bow_angry "Bows angrily" [whole_body_act: bow] -> combined new, astra new, old tie
- realmotion:broad:bandai_bow_happy "Bows happily" [whole_body_act: bow] -> combined new, astra new, old old
- realmotion:broad:bandai_bow_sad "Bows sadly" [whole_body_act: bow] -> combined new, astra old, old old
- realmotion:broad:bandai_bye_sad "Waves goodbye sadly" [arm_gesture: wave-right-hand] -> combined new, astra old, old tie
- realmotion:broad:bandai_bow_old "Bows like a frail elderly person" [whole_body_act: bow] -> combined new, astra tie, old old
- realmotion:broad:bandai_bow_feminine "Bows in a graceful, feminine way" [whole_body_act: bow] -> combined new, astra old, old old
- realmotion:broad:bandai_bow_proud "Bows proudly" [whole_body_act: bow] -> combined new, astra new, old new
- realmotion:broad:bandai_bye_angry "Waves goodbye angrily" [arm_gesture: wave-right-hand] -> combined new, astra old, old new
- realmotion:broad:bandai_byebye_normal "Waves goodbye with both hands" [arm_gesture: wave-both-hands] -> combined new, astra old, old old
- realmotion:broad:bandai_bye_proud "Waves goodbye proudly" [arm_gesture: wave-right-hand] -> combined new, astra old, old old
- realmotion:broad:bandai_bye_feminine "Waves goodbye in a graceful, feminine way" [arm_gesture: wave-right-hand] -> combined new, astra old, old old
- realmotion:broad:bandai_byebye_happy "Waves goodbye with both hands happily" [arm_gesture: wave-both-hands] -> combined old, astra old, old old
- realmotion:broad:bandai_bye_childish "Waves goodbye like an excited child" [arm_gesture: wave] -> combined old, astra old, old tie
- realmotion:broad:bandai_byebye_tired "Waves goodbye with both hands in a tired way" [arm_gesture: wave-both-hands] -> combined new, astra old, old old
- realmotion:broad:bandai_bye_old "Waves goodbye like a frail elderly person" [arm_gesture: wave-right-hand] -> combined old, astra old, old old
- realmotion:broad:bandai_walk_tired "Walks forward in a tired way" [locomotion: walk] -> combined new, astra old, old old
- realmotion:broad:bandai_respond_normal "Raises a hand high to answer" [arm_gesture: raise-up-right-hand] -> combined new, astra old, old old
- realmotion:broad:bandai_walk_happy "Walks forward happily" [locomotion: walk] -> combined new, astra old, old tie
- realmotion:broad:bandai_walk_proud "Walks forward proudly" [locomotion: walk] -> combined new, astra old, old tie
- realmotion:broad:bandai_punch_normal "Throws punches" [whole_body_act: punch, punch] -> combined old, astra old, old old
- realmotion:broad:bandai_walk-left_normal "Side-steps to the left" [locomotion: walk_side] -> combined new, astra old, old tie
- realmotion:broad:bandai_wave-left-hand_normal "Waves with the left hand" [arm_gesture: wave] -> combined old, astra old, old tie
- realmotion:broad:bandai_wave-right-hand_exhausted "Waves with the right hand, exhausted" [arm_gesture: bye] -> combined new, astra old, old tie
- realmotion:broad:bandai_walk_old "Walks forward like a frail elderly person" [locomotion: walk] -> combined old, astra old, old old
- realmotion:broad:bandai_wave-both-hands_exhausted "Waves with both hands, exhausted" [arm_gesture: byebye] -> combined new, astra old, old old
- realmotion:broad:bandai_dance-short_normal "Dances" [whole_body_act: dance, jump] -> combined new, astra new, old new
- realmotion:broad:cmu_113_02_bow "Takes a deep theatrical bow" [whole_body_act: bow] -> combined new, astra old, old old
- realmotion:broad:cmu_143_30_stretch_yawn "Stretches and yawns" [arm_gesture: raise-up-both-hands] -> combined old, astra old, old tie
- realmotion:broad:cmu_113_25_walk "Walks forward" [locomotion: walk] -> combined new, astra old, old new
- realmotion:broad:cmu_143_19_sit_stool "Sits on a stool, then stands up" [whole_body_act: sit, stand_up] -> combined new, astra old, old old
- realmotion:broad:cmu_113_15_sit_chair "Sits down on a chair, then stands up" [whole_body_act: stand_up] -> combined new, astra old, old old
- realmotion:broad:cmu_142_05_walk_depressed "Walks forward sadly, depressed" [locomotion: walk] -> combined new, astra old, old old
- realmotion:broad:cmu_143_32_walk "Walks forward" [locomotion: walk] -> combined new, astra old, old tie
- realmotion:broad:cmu_142_08_walk_happy "Walks forward happily" [locomotion: walk] -> combined new, astra new, old new
- realmotion:broad:cmu_16_01_jump "Jumps" [whole_body_act: jump] -> combined old, astra new, old old
- realmotion:broad:cmu_49_02_jump_hop "Jumps up and down, then hops on one foot" [whole_body_act: jump] -> combined new, astra new, old old
- realmotion:broad:cmu_142_19_walk_shy "Walks forward shyly" [locomotion: walk] -> combined old, astra old, old old
- realmotion:broad:cmu_143_11_pick_up_box "Walks over and picks up a box" [whole_body_act: pick_up, pick_up] -> combined new, astra old, old old
- realmotion:broad:cmu_69_70_squat_pick_up "Walks up to an object, squats and picks it up" [locomotion: walk, pick_up, pick_up] -> combined new, astra old, old old
- realmotion:broad:cmu_111_17_pick_up "Bends down and picks something up from the floor" [whole_body_act: pick_up] -> combined new, astra new, old new
- realmotion:broad:cmu_143_24_kick "Kicks" [whole_body_act: kick] -> combined old, astra old, old old
- realmotion:broad:rep_wave_1 "Waves hello" [arm_gesture: wave-right-hand] -> combined new, astra tie, old old
- realmotion:broad:rep_wave_0 "Waves hello" [arm_gesture: wave-right-hand] -> combined old, astra tie, old tie
- realmotion:broad:rep_bye_0 "Waves goodbye" [arm_gesture: wave-right-hand] -> combined new, astra old, old old
- realmotion:broad:rep_wave_2 "Waves hello" [arm_gesture: wave-right-hand] -> combined old, astra old, old old
- realmotion:broad:cmu_143_34_chicken_dance "Does the chicken dance" [whole_body_act: jump] -> combined new, astra new, old old
- realmotion:broad:rep_bye_2 "Waves goodbye" [arm_gesture: wave-right-hand] -> combined new, astra old, old old
- realmotion:broad:rep_bye_1 "Waves goodbye" [arm_gesture: wave-right-hand] -> combined new, astra old, old old
