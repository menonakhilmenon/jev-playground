# Prior Art: Generating Dynamic/Keyframe Animation with Decision Models, Policies, and Procedural/Programmatic Systems

Scope note: researched 2026-12-12. About 18 search/fetch calls. Items marked **[bg]** are well-known canonical works whose URL comes from background knowledge and was not re-fetched this session. The report writer should treat their details as standard but unverified here. Every other item was checked against a fetched page or search result this session.

## Q1. Classic approaches: motion matching, motion graphs, BTs/FSMs/utility AI, procedural and rule-based motion design

### Takeaway
In shipped games the standard design is a decision layer (FSM or behavior tree) that picks *what* to do, paired with a data-driven motion layer (motion matching or blend trees) that picks *which pose/clip* to play. Motion matching is now built into Unreal Engine, and Ubisoft replaced parts of it with small learned networks ("Learned Motion Matching") to save memory. For UI/motion design, there is no peer-reviewed "12-principles-as-rules" system. The current practitioner version is agent "skills" that encode easing/duration lookup tables and Disney principles as rules for LLMs to follow.

### Cited Findings
- **Learned Motion Matching** (Holden, Kanoun, Perepichka, Popa; Ubisoft La Forge; SIGGRAPH 2020). It splits Motion Matching into steps and replaces each with a neural network. It keeps MM's behavior and control while cutting memory, because classic MM "scales poorly" as the database grows. — [Ubisoft La Forge blog](https://www.ubisoft.com/en-us/studio/laforge/news/3NWqwcMU9lMfumgfPAEfka/learned-motion-matching); [Paper PDF](https://www.theorangeduck.com/media/uploads/other_stuff/Learned_Motion_Matching.pdf); [SIGGRAPH history](https://history.siggraph.org/?p=78733)
- Ubisoft's Choreograph tool, used for Far Cry 6 animation, uses learned motion matching and is described as engine-agnostic. — [Ubisoft La Forge](https://www.ubisoft.com/en-us/studio/laforge/news/6xXL85Q3bF2vEj76xmnmIu/introducing-learned-motion-matching)
- Unreal Engine ships built-in Motion Matching in the Pose Search plugin. — [Epic docs: Motion Matching in UE](https://dev.epicgames.com/documentation/en-US/unreal-engine/motion-matching-in-unreal-engine)
- A Tencent-family patent describes AI characters whose behavior logic runs on a behavior tree that "can be configured by AI planning". It says an animation state machine "is less scalable when facing complex motion behaviors" and that motion matching "requires recording of a large amount of motion capture data". — [USPTO patent 11836841](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/11836841)
- CMU "Behavior Planning for Character Animation": a planner runs a global search over a behavior finite-state machine at runtime to generate motion automatically. This is an early example of a decision/search layer over a motion graph. — [CMU RI project page](https://www.ri.cmu.edu/project/behavior-planning-for-character-animation/)
- **[bg]** Motion Graphs (Kovar, Gleicher, Pighin, SIGGRAPH 2002) build a directed graph of mocap clips with transition edges and find graph walks that satisfy user constraints. — [ACM DL](https://dl.acm.org/doi/10.1145/566654.566605)
- **LottieFiles `motion-design-skill`** (MIT, ~4.5k stars, 2026) is an agent skill of "Universal motion design principles for AI agents". It teaches an LLM to plan timing, easing, choreography and emotional intent *before* writing code. It includes Disney's 12 principles adapted for UI, emotion-to-motion mapping, motion personality archetypes, entrance/exit, state-feedback and stagger recipes, duration and easing lookup tables, and a quality checklist. Targets: CSS, Framer Motion, GSAP, Lottie, springs. — [GitHub: lottiefiles/motion-design-skill](https://github.com/lottiefiles/motion-design-skill)
- A second community agent skill ("12-principles-of-animation", tribunal-kit) applies the 12 principles to web UI, with easing curves and reduced-motion fallbacks. It is a practitioner document, not research. — [unpkg SKILL.md](https://unpkg.com/tribunal-kit@9.2.8/.agent/skills/12-principles-of-animation/SKILL.md)
- LogoMotion explicitly breaks motion into "facets": speed, timing, positioning, duration, easing, motion personality. That gives a candidate parameter schema for a rule or decision layer. — [LogoMotion arXiv](https://arxiv.org/html/2405.07065v1)

### Inferences
- The FSM/BT + motion-matching split maps directly onto "fast decision layer + content generator". The decision layer emits a small discrete or continuous command (state, goal, style tag), and a cheap lookup or learned model turns it into poses or keyframes.
- For UI motion, the encoded knowledge (duration and easing tables keyed by element type, distance, intent) has low dimensionality. A rule table or small classifier could pick these parameters deterministically and leave the LLM to handle semantics and choreography.

### Gaps
- No peer-reviewed paper found that formally encodes Disney's 12 principles as an executable rule system for UI/vector animation and evaluates it. (Older graphics work on "cartoon animation filters" / squash-and-stretch exists but was not verified this session.)
- No GDC talk on utility AI driving animation parameters was retrieved. Utility AI is typically used for action selection, not keyframe parameters (unverified).
- Not verified whether UE 5.4+ ships a learned (neural) motion matching variant.

## Q2. Learned approaches: RL/physics control, text-to-motion, LLM-generated animation code (Keyframer, LogoMotion, MoVer, Lottie/SVG/Manim/Blender)

### Takeaway
Two families matter. (a) Character motion: RL policies (DeepMimic → AMP → MaskedMimic) and text-to-motion generators (MDM, T2M-GPT, MotionGPT), now increasingly combined as "planner + tracking policy" (CLoSD). (b) Motion graphics: LLMs writing animation *code* (CSS, anime.js, SVG, Manim, Blender Python), with render-and-verify loops (LogoMotion visual repair, MoVer logic verification). In 2026, fine-tuned 7-8B VLMs with custom Lottie/SVG tokenizers (LottieGPT, OmniLottie, VAnim) far exceed frontier LLMs at structural validity.

### Cited Findings

**Physics/RL character control**
- **[bg]** DeepMimic (Peng et al., SIGGRAPH 2018): RL policies imitate mocap clips in physics simulation. — [arXiv 1804.02717](https://arxiv.org/abs/1804.02717)
- **[bg]** AMP: Adversarial Motion Priors (Peng et al., SIGGRAPH 2021): a GAN-style style reward replaces per-clip tracking. — [arXiv 2104.02180](https://arxiv.org/abs/2104.02180)
- **MaskedMimic** (NVIDIA, SIGGRAPH Asia 2024, ACM TOG) is a single unified physics controller that treats control as *motion inpainting* from partial constraints: keyframes, joint targets, joystick, paths, objects, text. Unified training gives positive transfer between tasks. In NVIDIA's own numbers it reaches 98.1% success at 58.1 mm tracking error, against 93.4% for PULSE and 37.6% for ASE (self-reported). — [NVIDIA project page](https://research.nvidia.com/labs/par/project/maskedmimic.html); [arXiv 2409.14393](https://arxiv.org/html/2409.14393v1); [NVIDIA dev blog](https://developer.nvidia.com/blog/?p=92803)
- **CLoSD** (Tevet et al., ICLR 2025 spotlight) pairs a real-time text+target-conditioned diffusion planner (DiP) with an RL tracking policy in a closed loop. Simulated motion is fed back as the next prefix. DiP generates 40-frame plans at about 3,500 fps (~175x real time). One model handles navigation, text-specified striking, sitting and getting up. — [arXiv 2410.03441](https://arxiv.org/abs/2410.03441v1); [project page](https://guytevet.github.io/CLoSD-page)

**Text-to-motion**
- **[bg]** MDM, Human Motion Diffusion Model (Tevet et al., ICLR 2023). — [arXiv 2209.14916](https://arxiv.org/abs/2209.14916)
- **[bg]** T2M-GPT (Zhang et al., CVPR 2023): VQ-VAE motion tokens plus a GPT prior. — [arXiv 2301.06052](https://arxiv.org/abs/2301.06052)
- **[bg]** MotionGPT (Jiang et al., NeurIPS 2023): motion treated as a "foreign language" of discrete tokens inside an LLM. — [arXiv 2306.14795](https://arxiv.org/abs/2306.14795)
- "How Much Do LLMs Know about Human Motion?" (2025) has an LLM produce a high-level movement plan and per-step body-part position predictions. These are mapped to animation codes on an SMPL rig and rendered in Unity. — [arXiv 2505.21531](https://arxiv.org/html/2505.21531v2)
- A 2023 paper has an LLM write and execute Unity C# scripts to program animation transitions on humanoid characters. — [arXiv 2310.17838](https://arxiv.org/pdf/2310.17838v1)

**LLM → motion-graphics code**
- **Keyframer** (Tseng, Cheng, Nichols; Apple; arXiv Feb 2024). GPT-4 takes the full SVG XML plus a prompt and returns CSS `@keyframes` snippets, each with a named class so variants can render side by side. CSS was chosen over JS as "more interpretable for beginners". The user study (N=13) found 84.4% of prompts were semantic ("make the clouds wiggle") and decomposed, element-by-element prompting was universal. 69.2% of participants edited code, with the properties editor preferred. About 6.7% of snippets had syntax errors, and average generation took 17.4 s. Limitations: CSS cannot restructure the SVG, and interactivity was out of scope. Code is open source at apple/ml-keyframer. — [arXiv 2402.06071](https://arxiv.org/html/2402.06071v2); [Apple ML Research](https://machinelearning.apple.com/research/keyframer)
- **LogoMotion** (Columbia + Adobe Research; arXiv May 2024; CHI 2025). A GPT-4V pipeline converts the layered logo to an HTML representation and identifies primary and secondary elements. It then writes anime.js timeline code from a design concept, renders it, and *visually debugs* errors. The CHI version adds code-linked widgets for motion, grouping and timing. Across 276 animations it was more content-aware than an industry tool, and in a 16-participant study the widgets beat a prompt-only baseline. — [arXiv 2405.07065](https://arxiv.org/html/2405.07065v2); [Adobe Research](https://research.adobe.com/publication/logomotion-visually-grounded-code-synthesis-for-creating-and-editing-animation)
- **MoVer** (Ma & Agrawala, Stanford; SIGGRAPH 2025 / ACM TOG; arXiv Feb 2025). A first-order-logic DSL verifies spatio-temporal properties of LLM-generated SVG motion graphics, and failed predicates are fed back to the LLM. It succeeds on 58.8% of prompts with no iteration and 93.6% with up to 50 correction rounds. The dataset has 5,600 synthetic prompts with ground-truth verification programs. It needs low-level motion descriptions. — [arXiv 2502.13372](https://arxiv.org/abs/2502.13372); [project site](https://mover-dsl.github.io)
- **Vector Prism** (Yun & Choo, arXiv Dec 2025) restructures SVGs into *semantic groups* by statistically aggregating many weak part predictions, which makes VLM-generated animations more coherent. The test set has 114 instruction/SVG pairs, and the animations are written in CSS. — [arXiv 2512.14336](https://arxiv.org/abs/2512.14336)
- **LottieGPT** (Chen et al., arXiv Apr 2026, CVPR 2026) fine-tunes Qwen2.5-VL-7B with a hierarchical Lottie tokenizer (441 new tokens). For motion it stores *only keyframes plus Bézier easing parameters*, not per-frame data. Datasets: LottieAnimation-660K, LottieImage-15M, LottieSVG-10M. On LottieBench text-to-animation, LottieGPT has a 96.96% valid-render rate. 3-shot baselines: GPT-5 10.87%, Claude Sonnet 4.5 45.22%, Gemini 2.5 Pro 30.00%. Zero-shot LLMs produced no valid Lottie. — [arXiv 2604.11792](https://arxiv.org/html/2604.11792); [CVPR 2026](https://openaccess.thecvf.com/content/CVPR2026/html/Chen_LottieGPT_Tokenizing_Vector_Animation_for_Autoregressive_Generation_CVPR_2026_paper.html)
- **OmniLottie** (Yang et al., arXiv Mar 2026, CVPR 2026) generates Lottie from text, text+image, or video. A Lottie tokenizer turns JSON into command and parameter sequences for shapes, animation functions and control parameters, and the model builds on a pretrained VLM. Dataset: MMLottie-2M. A CVPR supplement reports Qwen2.5-VL at 0.0% success "due to schema hallucination" (search snippet). — [arXiv 2603.02138](https://arxiv.org/abs/2603.02138); [HF papers](https://huggingface.co/papers/2603.02138)
- **VAnim** (Liang et al., arXiv May 2026, ICML 2026) uses "Sparse State Updates" on a persistent SVG DOM: the model emits only changed attributes (`d`, `transform`) keyed by element ID and time, as YAML-style diffs. This takes 24 frames from about 86.0k to 9.2k tokens (9.86x). It is Qwen3-VL-8B with a structure-bound CoT mapping text to SVG IDs, trained with SFT then GRPO (semantic reward plus format-validity reward). The SVGAnim-134k dataset was built from Flaticon Lottie files. Results (semantic alignment / success): VAnim-GRPO 0.281 / 100%, Gemini 3 Pro 0.243 / 86.2%, GPT-5.2 0.234 / 88.5%, LiveSketch 0.158 / 100%. Frontier LLMs tended toward "rigid motion" and drifting or invalid output. — [arXiv 2605.01517](https://arxiv.org/html/2605.01517); [ICML 2026](https://icml.cc/virtual/2026/poster/64100)
- Graphic-Design-Bench (2026) includes Lottie generation on 50 animations and calls it "feasible but far from solved". LiveSVG (2026) evaluates on AniClipart plus a 35-SVG ChallengeSVG set. — [arXiv 2604.04192](https://arxiv.org/pdf/2604.04192); [arXiv 2605.30174](https://arxiv.org/html/2605.30174)
- **Manim/Blender code agents:**
  - Manimator (2025): paper or prompt → structured scene description → code LLM → Manim. — [arXiv 2507.14306](https://arxiv.org/abs/2507.14306)
  - A 2026 study trains 17 open LLMs under 30B with SFT and GRPO for Manim code. — [arXiv 2604.18364](https://arxiv.org/abs/2604.18364)
  - OmniManim (May 2026) adds a Vision Agent that plans keyframes before code generation to fix post-render layout defects. — [arXiv 2605.15585](https://arxiv.org/pdf/2605.15585)
  - Kubrick uses Director, Programmer (Blender Python) and Reviewer (screenshot critique) agents. — [arXiv 2408.10453](https://arxiv.org/html/2408.10453v2)

### Inferences
- A consistent 2024-2026 pattern: generate structured code, render it, then verify with a VLM or a logic DSL and repair. Verification is what moves success rates (MoVer: 58.8% → 93.6%).
- Raw Lottie JSON is a poor target for general LLMs (≤45% valid even few-shot). It becomes viable only with fine-tuning plus custom tokenization, and the wins come from compressing motion to keyframes + easing (LottieGPT) or sparse diffs (VAnim).
- Physics/RL work offers the clearest "policy executes, planner proposes" template (CLoSD, MaskedMimic accepts keyframes/text as partial constraints).

### Gaps
- No After Effects (ExtendScript) LLM-generation paper found.
- No "LLM4SVG" paper was retrieved under that exact name. The cited related work in VAnim lists StarVector, OmniSVG, Chat2SVG, Reason-SVG, SVGThinker, and "Empowering LLMs to understand and generate complex vector graphics" (Xing et al., 2025), which is likely the LLM4SVG paper (unverified).
- Could not read "Generative Animations: A Multi-Model Pipeline for Prompt-Driven Motion Synthesis" ([arXiv 2605.27203](https://arxiv.org/pdf/2605.27203)). The PDF text wasn't extractable in this environment, so its content is unknown.
- OmniLottie quantitative numbers not retrieved (abstract page only).

## Q3. Which output representations are best for a model to emit?

### Takeaway
The evidence favors *compact, keyframe-level, ID-referenced* representations over verbose formats. That means CSS `@keyframes` or JS timeline code (anime.js/GSAP-like) for zero-shot frontier LLMs, and keyframe+easing tokens or sparse attribute diffs for fine-tuned models. Raw Lottie JSON and per-frame SVG are the worst targets for untuned LLMs.

### Cited Findings
- CSS keyframes: chosen by Keyframer for interpretability and a wide effect range, with only about 6.7% syntax errors from GPT-4. It cannot add or restructure geometry. — [Keyframer](https://arxiv.org/html/2402.06071v2)
- JS timeline (anime.js): LogoMotion's choice, which allows staggered, timeline-based choreography and visual debugging. — [LogoMotion](https://arxiv.org/html/2405.07065v2)
- SVG + CSS on semantically regrouped SVG: Vector Prism, where structure preprocessing is the key lever. — [Vector Prism](https://arxiv.org/abs/2512.14336)
- Raw Lottie JSON: frontier LLMs score 10.9-45.2% valid even 3-shot and 0% zero-shot. A fine-tuned tokenized model reaches about 97%. — [LottieGPT](https://arxiv.org/html/2604.11792)
- Keyframes + Bézier easing params only (no per-frame values) is the efficient encoding behind LottieGPT. — [LottieGPT](https://arxiv.org/html/2604.11792)
- Sparse attribute diffs by element ID and time give 9.86x fewer tokens than full per-frame SVG and fix "context explosion and structural drift". — [VAnim](https://arxiv.org/html/2605.01517)
- Logic DSL as a *spec/verification* representation alongside generated SVG animation. — [MoVer](https://mover-dsl.github.io)
- Python scene code (Manim, Blender bpy) works for explainer and 3D scenes but needs doc retrieval and render-time visual checks to avoid hallucinated APIs and layout overlap. — [PhysicsSolutionAgent/related, search summary](https://arxiv.org/pdf/2601.13453); [OmniManim](https://arxiv.org/pdf/2605.15585)
- Motion-design skill guidance targets CSS, Framer Motion, GSAP, Lottie, and springs, and has the model plan in abstract terms (timing, easing, choreography) before emitting code. — [LottieFiles skill](https://github.com/lottiefiles/motion-design-skill)

### Inferences
- A practical design: the model emits a *small JSON keyframe schema*: element IDs → [{t, property, value, easing}], plus stagger/choreography fields. A deterministic compiler then lowers it to CSS, GSAP, or Lottie. This mirrors LottieGPT's keyframe+easing compression and VAnim's ID-keyed sparse updates, and it lets a validator (MoVer-style) check constraints before rendering.
- Rive state machines are a natural target for *interactive* animation (states, inputs, transitions), an area Keyframer explicitly left out of scope.

### Gaps
- No paper found that evaluates LLM generation of GSAP timelines or Rive state machines directly. No head-to-head benchmark across CSS vs GSAP vs Lottie vs JSON-schema output for the same model.

## Q4. Work combining a fast decision layer with an LLM (or other) planner for animation

### Takeaway
Direct "fast classifier/BT + LLM planner → animation parameters" systems are rare in the literature. The closest analogues are physics-character work (a slow or fast planner plus an RL tracking policy), LLM-driven behavior strings feeding procedural systems, and game patents with behavior trees configured by AI planning. In motion graphics, the "fast layer" role is filled by deterministic verifiers and renderers, not learned policies.

### Cited Findings
- CLoSD: a diffusion planner (text + target) emits short plans at about 175x real time, and an RL policy tracks them frame by frame in closed loop. — [CLoSD](https://arxiv.org/abs/2410.03441v1)
- MaskedMimic: one policy accepts sparse high-level constraints (keyframes, text, joystick, paths), so a separate planner can supply only partial goals. — [NVIDIA](https://research.nvidia.com/labs/par/project/maskedmimic.html)
- A December 2025 paper uses an LLM to turn natural-language descriptions into "behavior strings encoding movement, interaction type (e.g., grab, sit, touch), and timing" for procedural narratives. The LLM acts as a planner emitting structured commands for a downstream behavior system. — [arXiv 2512.20550](https://arxiv.org/html/2512.20550v1)
- Patent: behavior-tree-controlled AI characters "configured by AI planning", with motion matching underneath. — [USPTO 11836841](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/11836841)
- 2025 study: an LLM plans step-wise body-part positions, which are mapped to discrete animation codes rendered in Unity. — [arXiv 2505.21531](https://arxiv.org/html/2505.21531v2)
- MoVer / LogoMotion: the LLM generates and a fast deterministic or VLM checker decides pass/fail and drives repair. — [MoVer](https://arxiv.org/abs/2502.13372); [LogoMotion](https://arxiv.org/html/2405.07065v2)
- OmniManim: a Vision Agent plans keyframes *before* code generation, separating planning from execution. — [arXiv 2605.15585](https://arxiv.org/pdf/2605.15585)

### Inferences
- An open niche: for UI/vector motion, a small fast model (decision tree or classifier over element type, size, distance, intent) could set duration, easing and stagger deterministically, as the motion-design skill's lookup tables do. An LLM would handle semantic choreography and structure. No published evaluation of that split was found.
- VAnim's GRPO with a format-validity reward suggests that RL fine-tuning with cheap verifiers (MoVer-like predicates) is a viable way to train the generator itself.

### Gaps
- No GDC talk or paper found that pairs an LLM planner with motion matching or utility AI for animation selection at runtime.
- No published system found that uses decision trees or small classifiers to choose easing/timing parameters for UI animation.
