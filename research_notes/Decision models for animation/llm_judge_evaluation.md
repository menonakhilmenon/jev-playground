# LLMs / VLMs as Judges and Critics for Generated Animation and Motion

Research date: 2026-12-12. Sources run from 2024 to late 2026. Each finding carries a date where one is known. Some 2026 arXiv IDs come from search results; the main ones (MotionGraphicsBench, MoVer, LogoMotion) were checked against the papers themselves.

## Q1: Papers and tools on VLM-as-judge for video, animation and motion quality

### Takeaway
The best results for motion graphics come from **programmatic or verifiable checks fed back to an LLM**. MoVer (2025) and MotionGraphicsBench (Nov 2026) both work this way, and VLM judges alone lag behind them. VLM judges and learned critics (VBench-2.0, VideoScore2, MotionCritic) work for coarse or holistic quality and for ranking, but they are less reliable on fine-grained motion.

### Cited Findings
- **MoVer** (Ma & Agrawala, Stanford; arXiv 2502.13372, Feb 2025, v2 May 2025; ACM TOG / SIGGRAPH 2025). It is a first-order-logic DSL for checking spatio-temporal properties of 2D SVG motion graphics. Its atomic attributes are agent, type, direction, magnitude, origin, duration and postcondition. Its temporal relations use Allen's 13 interval relations, and its spatial relations use the 169 relations of rectangle algebra. Per-frame SVG transforms are factored into translation, rotation and scale, which gives an object × frame matrix. — [MoVer arXiv](https://arxiv.org/html/2502.13372v2); [project](https://mover-dsl.github.io)
  - GPT-4o generates GSAP animation code plus a MoVer program from the prompt. The verification report is fed back to the model for correction. — [MoVer arXiv](https://arxiv.org/html/2502.13372v2)
  - Results on 5,600 synthetic prompts:
    - MoVer programs were synthesized correctly 95.1% of the time.
    - 58.8% of animations were correct on the first try.
    - Another 34.8% were fixed by iteration, for a total of about 93.6% within 50 iterations. Fixed prompts averaged 5.8 iterations (range 1–38).
    - With no feedback, the iteration-fixed share fell to 12.1% (fail 29.0%). With bare pass/fail feedback it was 19.2% (fail 22.1%).
    - So **detailed, predicate-level feedback is what drives the refinement loop**. — [MoVer arXiv](https://arxiv.org/html/2502.13372v2)
  - Stated limitations:
    - It needs low-level motion descriptions, so vague prompts such as "dance" are hard.
    - Reports explain failures but do not suggest fixes.
    - Self-contradictory prompts always fail.
  - Common LLM errors:
    - Confusing before/after.
    - Mixing up relative position with motion direction.
    - Ignoring object width or height.
    - Defaulting to translation when rotation or scale was asked for. — [MoVer arXiv](https://arxiv.org/html/2502.13372v2)
- **MotionGraphicsBench** (Ma, Jindal, Wang, Bhakthavatsalam; arXiv 2611.10592, Nov 7 2026, v3 Nov 30 2026). It has 100 expert-curated instances, each asking a model to animate a static SVG from a motion edit prompt. The inputs come from real Lottie designs. Each instance has a deterministic, human-readable verification program.
  - On 180 animations, the programs reached 93.3% agreement with humans. The paper reports this as **4.4–12.8 points higher than frontier VLM judges**.
  - It tested 32 LLMs in 47 configurations. Pass@1 ranged from 5.0% to 68.0%, and pass@32 from 38.0% to 95.0% (15 models at maximum reasoning effort).
  - GRPO fine-tuning of Qwen3.8-27B, using the verifiers as reward, raised held-out pass@1 from 30.31% to 52.19%. — [arXiv abstract](https://arxiv.org/abs/2611.10592)
  - A secondary summary gives slightly different figures: VLM baseline 83.3%, pass@1 6.0–67.7%. **The arXiv abstract figures take precedence.** — [OpenTrain summary](https://www.opentrain.ai/papers/motiongraphicsbench-evaluating-motion-graphics-generation-with-programmatic-veri--arxiv-2611.10592/)
- **LogoMotion** (Liu, Kazi, Wei, Fisher, Langlois, Walker, Chilton; Adobe/Columbia; arXiv 2405.07065, May 2024; CHI 2025). It generates logo animation code (JS) from layered designs and runs a visually grounded repair loop.
  - The loop checks only the **last frame** against the original layout: each layer's bbox (left, top, width, height) and opacity.
  - On an error, the model gets the element ID, a bug description, the code, and an image pair (the element at its target vs. at the last frame, with other layers hidden). The model is GPT-4V, with up to 4 attempts.
  - About 68% of first runs were error-free.
  - Repair solve rate with images was 0.64 / 0.85 / 0.92 / 0.96 at k = 1–4. Without images it was 0.64 / 0.68 / 0.75 / 0.82. The odds ratio was 1.97 but p = 0.08, so the benefit of images is suggestive, not significant.
  - The loop does **not** check timing, easing, sequencing or intermediate-frame occlusions.
  - Expert ratings of sequencing and execution quality showed no significant difference across conditions. — [LogoMotion arXiv](https://arxiv.org/html/2405.07065v2)
- **MotionCritic** (Wang, Zhu et al.; arXiv 2407.02272, Jul 2024; ICLR 2025). It is a learned critic for human (skeletal) motion quality, trained on MotionPercept: 52,590 human preference pairs.
  - It aligns with human perception much better than FID or ground-truth error metrics.
  - It can be used as a training signal to fine-tune generators. — [arXiv](https://arxiv.org/abs/2407.02272); [project](https://motioncritic.github.io/)
  - The follow-up PP-Motion (arXiv 2508.08179) argues that fidelity should not rest on human perception alone. — [arXiv](https://arxiv.org/html/2508.08179v3)
- **VBench-2.0** (arXiv 2503.21755, Mar 2025). It measures "intrinsic faithfulness" along 5 dimensions (Human Fidelity, Controllability, Creativity, Physics, Commonsense) split into 18 sub-abilities.
  - It mixes generalist VLM/LLM evaluators with specialist anomaly detectors.
  - It uses two VLM/LLM methods:
    - Text-description alignment: a VLM captions the video and an LLM reasons over the caption.
    - Video-based multi-question QA.
  - It is validated against human preference annotations. — [VBench-2.0 arXiv](https://arxiv.org/html/2503.21755v2); [project](https://vchitect.github.io/VBench-2.0-project)
- **VideoScore2** (TIGER-Lab; arXiv 2509.22799, Sep 2025). It is Qwen2.5-VL-7B trained with SFT then GRPO on VideoFeedback2 (27,168 videos with human scores and rationales). It scores visual quality, text alignment and physical/commonsense consistency, with chain-of-thought.
  - The authors report 44.35 in-domain accuracy and 50.37 out-of-domain average. They also used it for best-of-5 selection. — [arXiv](https://arxiv.org/abs/2509.22799)
  - An independent check by IsoVRBench (arXiv 2610.17234, 2026) put VideoScore2 at 47.9%, versus VideoReward 73.3% and VideoScore v1.1 64.5%. It also found VideoScore2 ties on 27% of pairs. — [IsoVRBench](https://arxiv.org/pdf/2610.17234)
- **VQ-Insight** (arXiv 2506.18564, 2025). It argues that SFT-only VLM video evaluators lose general reasoning and become "merely a scoring specialist". It adds temporal-modeling rewards via RL. — [arXiv](https://arxiv.org/pdf/2506.18564v1.pdf)
- **VIPER** (arXiv 2512.24952, Dec 2025). It warns that evaluating only the last or best frame misses process errors ("outcome hacking"). It uses a VLM judge with a hierarchical rubric over intermediate steps. — [VIPER](https://arxiv.org/html/2512.24952v1)
- **AnimationBench** (arXiv 2604.15299, Apr 2026). It targets character-centric animation with a VLM-based evaluation pipeline. Twenty expert annotators were used, and a secondary summary reports Spearman > 0.8 with humans on most dimensions. — [alphaXiv](https://www.alphaxiv.org/abs/2604.15299)
- **NextMotionQA** (arXiv 2606.04773, 2026). VLM-judge agreement with humans **degrades as motion granularity increases**. The judge is reliable for coarse criteria and system-level ranking, but "not yet suitable for fine-grained part-level evaluation". — [arXiv](https://arxiv.org/pdf/2606.04773)

### Inferences
- For keyframe or vector animation (SVG/Lottie/CSS/GSAP), the strongest evidence favors a hybrid judge:
  - Deterministic predicates or metrics extracted from the animation data handle correctness.
  - A VLM handles holistic, aesthetic and intent judgments, which are hard to express as predicates.
- MoVer and MotionGraphicsBench share an author (Jiaju Ma), and both report that programmatic verification beats VLM judges. Treat this as one research line, not two independent confirmations.

### Gaps
- MotionGraphicsBench's abstract does not name the VLM judges it compared against. I did not read the full paper.
- MoVer's Appendix D model comparison (o3-mini, Gemini 2.0 Flash, Llama) was not retrieved.

## Q2: Input strategies (frame grids, native video, keyframe JSON plus metrics, programmatic checks)

### Takeaway
There are three practical input channels:
- **Structured data and metrics** — exact, cheap, and best for timing, overlap and path checks.
- **Sampled frames** — a contact sheet or image sequence; works with any VLM, including Claude.
- **Native video** — Gemini, but its default 1 fps sampling misses most UI-speed motion unless fps is raised.

The evidence favors extracting structured motion data and running checks on it, then using frames or video for perceptual judgment.

### Cited Findings
- **MoVer: structured extraction.** Motion attributes are extracted from per-frame SVG transforms into an object × frame matrix. Predicates are then evaluated over intervals, using an interval tree. — [MoVer](https://arxiv.org/html/2502.13372v2)
- **LogoMotion: hybrid input.** Bbox and opacity numbers detect errors. The fix prompt then adds an image pair (target vs. actual, other layers hidden), and isolating one layer at a time reduces what the model must handle. — [LogoMotion](https://arxiv.org/html/2405.07065v2)
- **Single-frame evaluation is insufficient.** Final-frame checks miss intermediate errors. LogoMotion explicitly misses intermediate-frame occlusions, and VIPER documents outcome hacking. — [LogoMotion](https://arxiv.org/html/2405.07065v2); [VIPER](https://arxiv.org/html/2512.24952v1)
- **Gemini native video** (docs, retrieved Dec 2026):
  - The default is **1 fps**, which "may miss details in videos with rapid motion". A custom `fps` in the range (0, 24] can be set in the `processing` object.
  - Each frame costs 258 tokens at default resolution or 66 at low resolution. That comes to about 300 tokens/s (default) or about 100 tokens/s (low), including 32 tokens/s of audio.
  - `start_offset` / `end_offset` clipping is supported, and only the clipped interval is billed. Timestamps can be referenced as MM:SS.
  - Up to 3 hours of video at low resolution, or 1 hour at default, fits in a 1M context. — [Gemini video docs](https://aistudio.google.com/docs/video-understanding)
- **Claude takes no native video; use frames.**
  - The vision docs describe images only: up to 600 images per request (100 for 200k-context models), 8000×8000 px maximum.
  - Above 20 images per request, a stricter per-image dimension limit applies; staying under 3000 px per side or ≤ 20 images avoids it.
  - Requests are capped at 128 MB, and the Files API is recommended for many images. — [Claude vision docs](https://platform.claude.com/docs/en/build-with-claude/vision)
- **Claude limitations.** Coordinate and localization outputs are "approximate", and counting is imprecise. — [Claude vision docs](https://platform.claude.com/docs/en/build-with-claude/vision)
- **More frames help.** Vinoground found that adding frames improves performance, and that temporality is genuinely needed for its tasks. — [Vinoground](https://arxiv.org/html/2410.02763v1)
- **Higher-resolution frames help.** World JEN feeds frames at native resolution to a VLM grader that answers Likert questionnaires rather than binary questions. — [arXiv 2605.03475](https://arxiv.org/pdf/2605.03475v1)

### Inferences
- A 300–600 ms UI animation at Gemini's default 1 fps yields 0–1 frames, so either set fps up to 24 or send dense frames.
- A contact sheet (e.g., 3×4 grid of evenly spaced frames, with frame indices and timestamps burned in) gives one image with temporal layout. This is cheaper than many separate images. It trades resolution, which matters given Claude's approximate localization.
- Send the keyframe JSON plus computed metrics alongside the images, so the judge can tie visual impressions to exact values. Candidate metrics:
  - Duration and stagger offsets.
  - Easing curve identifiers.
  - Max velocity and acceleration, plus jerk (third derivative) for smoothness.
  - Overlap/occlusion intervals between elements.
  - Final-state vs. layout deltas.
- I found no head-to-head study of contact-sheet grids vs. separate frames vs. native video for animation judging.

### Gaps
- No primary source found comparing grid/contact-sheet input with individual frames for VLM judging.
- No study found specifically validating jerk or smoothness metrics against human ratings for UI or motion-graphics animation. MotionCritic covers human-body motion only.

## Q3: Rubric design, pairwise vs. absolute scoring, biases, VLM temporal weaknesses

### Takeaway
- Use **pairwise comparison** (with position swapping) for preference or quality decisions. Use **checklist or Likert rubrics broken into specific, observable questions** for absolute gates.
- Expect position bias, self-preference bias, and weak fine-grained temporal reasoning.
- I found no validated rubric based on the 12 principles of animation for LLM judges.

### Cited Findings
- **MLLM-as-a-Judge** (arXiv 2402.04788, 2024). MLLMs show "remarkable human-like discernment in Pair Comparison", but diverge significantly from humans in Scoring Evaluation and Batch Ranking.
  - LLaVA models showed strong position bias (they favored "A"). Qwen-VL-Max showed less. — [arXiv](https://arxiv.org/pdf/2402.04788)
- **Position bias in text LLM judges** (Shi et al., ICLR 2025). LLM judges do best at pairwise comparison. But position bias is "prevalent across all categories" (pointwise, listwise, pairwise), so pairwise does not remove it. — [arXiv 2406.07791](https://arxiv.org/pdf/2406.07791v4)
- **MM-JudgeBias** (ACL 2026, arXiv 2604.18164). It covers 1,804 samples, 26 MLLMs and 9 bias types, including position and verbosity bias. — [arXiv](https://arxiv.org/pdf/2604.18164)
- **Self-preference bias** (arXiv 2604.11589, 2026). MLLMs typically favor their own generations. A panel of evaluators reduces model-specific bias. — [arXiv](https://arxiv.org/pdf/2604.11589)
- **Temporal weakness of VLMs:**
  - Vinoground (Oct 2024): GPT-4o scored about 50% on text/video scores (24.6 group score) on 1,000 short counterfactual video-caption pairs. Humans scored about 90%. Open-source models were near chance. — [Vinoground](https://arxiv.org/html/2410.02763v1)
  - TemporalBench (Oct 2024): GPT-4o scored 38.5% QA accuracy, about 30 points below humans. — [TemporalBench](https://arxiv.org/html/2410.10818v1)
  - **Caveat:** these are 2024 model results. I did not find updated numbers for late-2026 frontier models.
- **Granularity matters.** VLM-judge agreement drops for fine-grained, part-level motion but is reliable for coarse criteria and system ranking. — [NextMotionQA](https://arxiv.org/pdf/2606.04773)
- **Likert questionnaires work better than binary questions.** World JEN found graded questions more informative than binary ones for its VLM grader. — [arXiv 2605.03475](https://arxiv.org/pdf/2605.03475v1)
- **Fine-tuned scorers lose general reasoning.** SFT-only VLM scorers lose general reasoning, so prompted frontier judges or RL-trained evaluators may generalize better. — [VQ-Insight](https://arxiv.org/pdf/2506.18564v1.pdf)
- **Coarse expert criteria.** LogoMotion's expert ratings covered sequencing and execution quality, which is a coarse but animation-specific rubric. — [LogoMotion](https://arxiv.org/html/2405.07065v2)

### Inferences
- Split the rubric into two parts:
  - **Verifiable items** (did X move left, did it end at its layout position, does A start after B, no overlap) go to code.
  - **Perceptual items** go to the VLM, each as a specific question with anchored Likert levels. Examples: is easing natural or mechanical; is there anticipation or follow-through where appropriate; is staging readable, with one focal motion at a time; is timing appropriate to element size and distance; does the motion match the intent or brand tone.
- For choosing among candidates, use pairwise comparison and run both orders (A/B and B/A). Count inconsistent verdicts as ties.
- Prefer a judge from a different model family than the generator, or a multi-model panel, to reduce self-preference.
- Avoid asking the VLM to judge sub-100 ms timing or exact order of near-simultaneous events from frames. The temporal benchmarks above suggest those calls are unreliable.

### Gaps
- No published validated rubric based on the 12 principles of animation for VLM judges was found.
- No late-2026 temporal-reasoning numbers for Claude Opus 5.x, Gemini 4, or GPT-5-class models were retrieved.

## Q4: Feedback loops (self-refine, best-of-N, evolutionary search, judge-guided optimization)

### Takeaway
Generate, evaluate and refine loops work well for animation code when the feedback is **specific and localized**:
- MoVer: about 59% → 94% success.
- LogoMotion: repair solve rate 0.64 → 0.96 in 4 tries.

Best-of-N with a verifier, and RL with verifiers as reward, are also documented. Bare pass/fail feedback gives much weaker gains.

### Cited Findings
- **MoVer loop.** It goes from 58.8% to 93.6% within 50 iterations (average 5.8). Detailed reports beat no feedback (fail 29.0%) and pass/fail-only feedback (fail 22.1%) by a wide margin. — [MoVer](https://arxiv.org/html/2502.13372v2)
- **LogoMotion repair loop.** It allows up to 4 attempts, and image context raised the solve rate at k = 4 from 0.82 to 0.96 (not statistically significant, p = 0.08). — [LogoMotion](https://arxiv.org/html/2405.07065v2)
- **Best-of-N and pass@k gains.** MotionGraphicsBench pass@1 of 5–68% rises to pass@32 of 38–95%, which shows how much sampling plus a reliable verifier can gain. — [MotionGraphicsBench](https://arxiv.org/abs/2611.10592)
- **Verifier as RL reward.** GRPO with verification programs as reward raised Qwen3.8-27B pass@1 from 30.31% to 52.19%. — [MotionGraphicsBench](https://arxiv.org/abs/2611.10592)
- **Critic as training signal.** VideoScore2 has been used for best-of-5 selection, and MotionCritic as a fine-tuning signal for motion generators. — [VideoScore2](https://arxiv.org/abs/2509.22799); [MotionCritic](https://arxiv.org/abs/2407.02272)
- **VLM critic loops in 2026 papers** (search-result summaries; not read in full):
  - ArtiMo (arXiv 2608.20699): a VLM critic diagnoses motion errors and an actor updates the motion plan until no errors remain or the iteration cap is hit.
  - IntroSVG (arXiv 2603.09312): one VLM acts as both generator and critic in a "generate-review-refine" cycle.
  - PhysicsSolutionAgent (arXiv 2601.13453): screenshot-driven VLM feedback for Manim.
  - ManimCode (arXiv 2611.08294): learns visual self-correction from render-guided data.
  - Kubrick (arXiv 2408.10453, 2024): a VLM reviewer and an LLM programmer for Blender. — [search results: ArtiMo](https://arxiv.org/pdf/2608.20699), [IntroSVG](https://arxiv.org/html/2603.09312v1), [PhysicsSolutionAgent](https://arxiv.org/pdf/2601.13453), [ManimCode](https://arxiv.org/pdf/2611.08294), [Kubrick](https://arxiv.org/html/2408.10453v2)

### Inferences
- A suggested loop:
  1. Generate N candidates.
  2. Run cheap programmatic checks and reject failures, feeding predicate-level reports back.
  3. Render frames for the survivors.
  4. Run a pairwise VLM tournament with position swapping, or a rubric score.
  5. Send the winner's VLM critique back as targeted edits.
  6. Cap iterations: MoVer averaged about 6, and LogoMotion saw most gains by 2–3.
- Keep the judge's critique actionable: name the element ID, the time range, and the property. LogoMotion's per-layer isolation and MoVer's per-predicate reports both support this.

### Gaps
- No primary source found on evolutionary or genetic search with an LLM judge specifically for animation parameters such as easing or timing.
- No quantified evidence found on reward hacking of VLM judges in animation loops. VIPER's "outcome hacking" concerns video generators, not judge exploitation.

## Q5: Current model capabilities and costs for image/video input (late 2026)

### Takeaway
- **Gemini** is the only one of the three confirmed here to take native video, at configurable fps up to 24 and about 300 tokens/s (default resolution) or about 100 tokens/s (low).
- **Claude** takes image sequences: up to 600 images per request, about 1.3k tokens per 1 MP image.
- **GPT video and image input** pricing was not verified in this research.

### Cited Findings
- **Gemini** (docs retrieved Dec 2026):
  - All Gemini models can process video.
  - Agentic video processing is limited to Gemini 4 Carbon/Argon/Neon/Hydrogen, 3.8 Flash, 3.6 Flash and 3.5 Flash Lite.
  - Frames cost 258 tokens (default) or 66 (low); fps is configurable in (0, 24]; default is 1 fps. — [Gemini video docs](https://aistudio.google.com/docs/video-understanding)
- **Claude** (docs retrieved Dec 2026):
  - Vision is supported on current models, including Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable/Mythos 5.x.
  - Image token counts: 1000×1000 = 1,296 tokens; 1092×1092 = 1,521; 1920×1080 = 1,560 in the standard tier (resized to 1456×819) or 2,691 in the high-resolution tier.
  - Cost examples from the docs: about $1.30 per 1,000 1-MP images on Haiku 4.5 ($1/M input). About $5.18 per 1,000 on Opus 5.5 ($4/M, high-res tier). About $19.14 per 1,000 4K images on Opus 5.5. — [Claude vision docs](https://platform.claude.com/docs/en/build-with-claude/vision)

### Inferences
- **Rough Claude estimate:**
  - A 12-frame contact sheet as one ~1 MP image costs about 1.3k tokens.
  - 12 separate 1 MP frames cost about 15.5k tokens, which is about $0.06 per evaluation on Opus 5.5 at $4/M input before output tokens.
- **Rough Gemini estimate:** a 2 s clip at 24 fps is 48 frames × 258 ≈ 12.4k tokens (≈ 3.2k at low resolution). The per-token price was not retrieved.

### Gaps
- Gemini per-token pricing and OpenAI (GPT) video and image input support and pricing as of late 2026 were not retrieved in this session. Check the provider pricing pages.
- No retrieved benchmark compares Claude, Gemini and GPT directly as animation judges.
