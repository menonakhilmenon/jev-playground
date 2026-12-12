# Hackathon Stack & Architecture: Fast Decision Models Generate Keyframe Animations, an LLM Judges Them (24-48h build, as of Dec 2026)

## Which animation runtimes are easiest to drive from JSON and render headlessly?

### Takeaway
For a 24-48h build, the lowest-risk path is a browser runtime whose keyframes are already plain arrays or objects: Web Animations API (WAAPI), Motion, GSAP or anime.js v4. Each can be paused and seeked to an exact time, so frame capture is deterministic. Remotion is the best choice if the output should be video, because it is frame-addressed (`useCurrentFrame`) and has first-party headless `renderStill`/`renderMedia`. Lottie is attractive as a JSON-native format, but its schema is hard for generators to get right. Rive, Manim and Blender are higher risk for a hackathon.

### Cited Findings
- **WAAPI (zero dependencies):** `document.getAnimations()` returns every running CSS Animation, CSS Transition and Web Animation in the document — [MDN getAnimations](https://developer.mozilla.org/docs/Web/API/Document/getAnimations). `Animation.currentTime` can be read and set in ms whether the animation is running or paused — [MDN currentTime](https://developer.mozilla.org/docs/Web/API/Animation/currentTime). Assigning `currentTime` is the spec's seek mechanism — [W3C Web Animations L2 (Nov 2025 WD)](https://www.w3.org/TR/2025/WD-web-animations-2-20251120). The spec example pauses every animation from `getAnimations()`, and the spec notes that tests "seek animations to specific times rather than wait" — [W3C WD 2022](https://www.w3.org/TR/2022/WD-web-animations-1-20220908/), [W3C 2016 WD](https://w3.org/TR/2016/WD-web-animations-1-20160913).
- **Motion (formerly Framer Motion):** Works in vanilla JS, React and Vue. `animate()` targets DOM elements, motion values and plain objects. Keyframes are arrays (`x: [0,100,0]`) with optional per-segment `ease` arrays and an `offset` array for timing. `null` wildcard keyframes hold the previous value. A sequence/timeline form can mix HTML, SVG, motion values and 3D objects — [motion.dev animate docs](https://motion.dev/docs/animate), [Motion feature comparison](https://motion.dev/guides/feature-comparison). Motion publishes `llms.txt` / `llms-full.txt` for LLM consumption — [motion.dev/llms.txt](https://motion.dev/llms.txt).
- **GSAP:** Free since 2025, including the formerly paid "Club" plugins (SplitText, MorphSVG and others), and usable commercially under the "No Charge" standard license effective Apr 30, 2025. Webflow owns the IP and can terminate the license if its terms are broken — [Webflow blog](https://webflow.com/blog/gsap-becomes-free), [GSAP standard license](https://gsap.com/community/standard-license/). All bonus plugins install from public npm — [GSAP 3.13 release notes](https://gsap.com/blog/3-13/). A `gsap-video-export` npm package exists for exporting GSAP timelines to video — [npm gsap-video-export](https://npmjs.com/package/gsap-video-export).
- **anime.js v4:** Timelines are created with `createTimeline` (v3's `anime.timeline()` is gone) — [v3 to v4 migration wiki](https://github.com/juliangarnier/anime/wiki/Migrating-from-v3-to-v4). The official seek docs create a timeline with `autoplay:false` and drive `seek()` from a range input — [animejs.com seek](https://animejs.com/documentation/timeline/timeline-methods/seek). The typed signature `seek(time, muteCallbacks?)` comes from an unofficial mirror — [tessl registry](https://tessl.io/registry/tessl/npm-animejs).
- **Remotion:** `renderStill()` renders one frame to an image. `renderMedia()` renders video (it combines `renderFrames` and `stitchFramesToVideo` and is faster). Both take `composition`, `serveUrl`, `output` and `inputProps`, after you bundle the project and select a composition. Chrome Headless Shell is the default, and the `headless` flag is deprecated — [Remotion renderStill](https://remotion.dev/docs/renderer/render-still), [renderMedia](https://remotion.dev/docs/renderer/render-media), [SSR Node](https://remotion.dev/docs/ssr-node).
- **Remotion and LLMs:** Remotion released official Agent Skills for Claude Code in Jan 2026 (`npx skills add remotion-dev/skills`). They cover `<Sequence>`, `interpolate()`, `spring()` and `useCurrentFrame()`. The launch demo reportedly passed 6M views — [StartupHub](https://www.startuphub.ai/ai-news/general/2026/remotion-ai-video-makes-production-code-from-plain-prompts), [Tella guide](https://www.tella.com/blog/how-to-use-remotion-agent-skills-with-claude-code). A secondary source reports an early-2026 price change from $15 to $25 a month (unverified) — [aquallc.jp](https://www.aquallc.jp/remotion-ai-video-guide/). Remotion has a company license for larger orgs; check the license terms before using it commercially.
- **Theatre.js:** `getProject(id, {state})` loads exported JSON keyframe state. Sequences expose a `pointer` usable with `onChange()` and `val()`. `studio.createContentOfSaveFile(projectId)` exports state from code. `sequence.__experimental_getKeyframes` reads keyframes (marked experimental). Gotcha: `config.state` is written to localStorage, and later edits change only the stored copy — [Theatre.js core API](https://theatrejs.com/docs/0.5/api/core), [Sequences manual](https://www.theatrejs.com/docs/0.5/manual/sequences), [Studio API](https://theatrejs.com/docs/0.5/api/studio).
- **Lottie:** OmniLottie (CVPR 2026) reports that direct LLM generation of Lottie JSON "suffers from unsatisfactory success rates" because the nested format is strict. Its own text-to-Lottie failure rate is 2.7%. A common failure is valid top-level fields with an empty `layers` array — [OmniLottie arXiv 2603.02138](https://arxiv.org/pdf/2603.02138), [HF paper page](https://huggingface.co/papers/2603.02138). A CVPR 2026 supplement says GPT-5 and Gemini output schema-valid Lottie that often renders wrongly — [LottieGPT supplemental](https://openaccess.thecvf.com/content/CVPR2026/supplemental/Chen_LottieGPT_Tokenizing_Vector_CVPR_2026_supplemental.pdf). LottieFiles offers a prompt-to-Lottie tool — [LottieFiles text-to-lottie](https://lottiefiles.com/tools/text-to-lottie). An open-source agent skill (`npx skills add diffusionstudio/lottie`) emits lottie-web-compliant JSON — [diffusionstudio/lottie README](https://cdn.jsdelivr.net/gh/diffusionstudio/lottie@main/README.md). OmniLottie is also hosted on fal — [fal.ai omnilottie](https://fal.ai/models/fal-ai/omnilottie/llms.txt).
- **Rive:** The web runtime controls state machines through `stateMachineInputs` (`fire()` for triggers, `.value` for booleans and numbers), queried after `onLoad`. Inputs are deprecated in favor of Data Binding (React hook deprecated in v4.33.0) — [Rive web inputs](https://rive.app/docs/runtimes/web/inputs), [Rive state machines](https://rive.app/docs/runtimes/web/state-machines). Rive drives pre-authored state machines rather than accepting arbitrary keyframes, so someone must author a .riv file in the Rive editor first.

### Inferences
- The best fit for "decision model emits keyframes" is a small, flat JSON DSL, for example `{target, property, keyframes:[{t,value,ease}], duration}`, compiled to WAAPI or Motion `animate()` calls. The fast model can then select or parameterize from a bounded action space (easing curve, duration bucket, overshoot amount, stagger) instead of producing free-form code or full Lottie JSON. Avoid having System 0 emit Lottie, which fails validation often even for frontier LLMs.
- Rough ranking for driving from JSON plus headless capture in a hackathon: WAAPI ≈ Motion > GSAP ≈ anime.js > Remotion (best for video output) > Theatre.js > Lottie (playback is easy, generation is hard) > Three.js (custom) > Rive (needs authored assets) > Manim / Blender Python (slow renders, Python-only, so best kept to an offline "hero" render).
- A pragmatic dual path: use WAAPI or Motion for live interactive demos, and wrap the same keyframe JSON as Remotion `inputProps` to render shareable MP4s for the judge or for the pitch video.

### Gaps
- No primary source found on rendering dotLottie or Rive headlessly in Node without a browser. Assume they need a real or headless browser canvas.
- The official anime.js v4 full method reference was not fetched; seek details come partly from unofficial mirrors.
- Manim, Blender Python and Three.js render times were not researched this session.

## How should headless rendering and frame capture work for evaluation?

### Takeaway
Never screenshot animations against wall-clock time. Either (a) pause all animations and seek to t ∈ {0, 25, 50, 75, 100%}, then screenshot (WAAPI/GSAP/anime.js), or (b) virtualize time (Playwright `page.clock`, timecut/timesnap, puppeteer-capture with `HeadlessExperimental.beginFrame`), or (c) use Remotion `renderStill` per frame. Tile the sampled frames into one contact sheet image with ffmpeg or canvas before sending it to the LLM.

### Cited Findings
- **Playwright Clock:** `page.clock` overrides `Date`, `Temporal.Now`, `setTimeout`/`setInterval`, `requestAnimationFrame`/`cancelAnimationFrame`, `requestIdleCallback`, `performance` and `Event.timeStamp`. Its methods are `runFor` (run for a duration), `pauseAt` (pause at a time) and `fastForward` (all due timers fire once immediately) — [Playwright clock guide](https://playwright.dev/docs/clock), [class Clock](https://playwright.dev/docs/api/class-clock). `install` must come before other clock calls, and the clock applies to the whole BrowserContext — [Playwright Java clock](https://playwright.dev/java/docs/api/class-clock).
- **timecut / timesnap (tungs):** Records smooth video of JS-animated pages by replacing page time functions with virtual time (timeweb). The default is 60fps over 5 virtual seconds, written to video.mp4. timesnap writes PNG frames, and `timecut-core` accepts a custom Puppeteer launcher. Caveat: only JS timing functions are overridden, so CSS transitions may not be captured — [timecut GitHub](https://github.com/tungs/timecut), [timesnap GitHub](https://github.com/tungs/timesnap).
- **Other virtual-time capture tools:** puppeteer-capture uses `HeadlessExperimental` for deterministic frame capture — [puppeteer-capture](https://github.com/alexey-pelykh/puppeteer-capture). overcrank patches time APIs with a virtual clock — [overcrank](https://github.com/upspawn/overcrank).
- **Production case study (PostHog, Sep 2026):** PostHog rasterizes session replays to MP4 for multimodal models with headless Chromium driven by Puppeteer at 8x speed, capturing CDP screencast frames and encoding with ffmpeg. Capture and render initially ran independently, so CPU contention caused frozen and dropped frames and variable video lengths. They fixed it by gating the compositor (`HeadlessExperimental.beginFrame`, one frame per CDP command) and overriding `Date.now`, `performance.now`, `requestAnimationFrame`, `setTimeout` and `setInterval` so time advances exactly one frame per `beginFrame`. Their key lesson is that CPU contention changes how long a job takes, not what it produces. The pipeline has been in production since Mar 2026 and has produced ~3.5M videos — [PostHog blog](https://posthog.com/blog/multimodal-models-need-video).
- **Remotion** renders deterministic frames per index through `renderStill` and `renderMedia` (see the previous section) — [Remotion SSR](https://remotion.dev/docs/ssr-node).
- **ffmpeg contact sheets:** `-vf "select=not(mod(n\,N)),scale=W:H,tile=CxR" -frames:v 1 sheet.png` keeps every Nth frame. Alternatively `fps=1/N,scale=320:-1,tile=4x3`. Add `padding=4` to separate tiles. Without `-frames:v 1`, ffmpeg writes many output files — [FFmpeg wiki tile/mosaic](https://trac.ffmpeg.org/wiki/How%20to%20take%20multiple%20screenshots%20to%20an%20image%20(tile,%20mosaic)), [FreeBSD forum thread](https://forums.freebsd.org/threads/create-thumbnails-from-a-video-and-tile-into-an-image.74113/).
- **Claude vision input constraints (important):** Claude accepts JPEG, PNG, GIF and WebP, but for animated images "only the first frame is used", so sending an animated GIF does not work. Image cost is `ceil(w/28) × ceil(h/28)` visual tokens. Claude 4.7+ models allow a 2,576 px long edge and 4,784 visual tokens; other models allow 1,568 px and 1,568 tokens. A 1000×1000 image costs 1,296 tokens. Requests can hold up to 600 images, but more than 20 images per request triggers a stricter per-image dimension limit (keep each ≤3,000 px or use ≤20 images), and the request size cap is 128 MB — [Claude Vision docs](https://platform.claude.com/docs/en/build-with-claude/vision).

### Inferences
- Recommended capture pipeline (WAAPI, Motion or GSAP): Playwright → load page with keyframe JSON → `document.getAnimations().forEach(a=>{a.pause(); a.currentTime=t})` (or `tl.pause().seek(t)` for GSAP/anime.js) → `page.screenshot()` at 6-9 sample times → composite into a 3×3 grid of about 1000×1000 px (about 1.3k visual tokens) labeled with timestamps. This is likely faster and more deterministic than recording video and then running ffmpeg. Measure it rather than assume.
- For JS/rAF-driven animations such as Three.js or canvas, use Playwright `clock.install()` + `runFor(frameMs)` loops, or timesnap.
- Send the judge numeric motion traces alongside the frames, e.g. element bounding box or transform per frame from `getComputedStyle`/`getBoundingClientRect` at each sample. This compensates for VLM temporal blindness (see the pitfalls section). Curves such as overshoot, velocity and easing shape are easier to judge from numbers than from pixels.

### Gaps
- No source confirmed whether Playwright `page.clock` controls CSS animations or WAAPI timelines; the doc does not mention them. Use explicit pause+seek for those.
- No benchmark found comparing per-frame screenshot latency across Playwright, Puppeteer and Remotion.

## Which decision models run fast, and how can they learn from LLM judge scores?

### Takeaway
Start with a contextual bandit (Vowpal Wabbit `--cb_explore_adf`, or a hand-rolled Thompson-sampling/LinUCB in JS) over a discrete set of animation "recipes", using the LLM judge score as reward. In parallel, log (context, chosen params, LLM score) and periodically fit a scikit-learn decision tree or gradient-boosted model, then transpile it to plain JS with m2cgen for sub-millisecond in-browser inference. Rule engines and state machines are good as a hard-constraint and fallback layer, not as the learner.

### Cited Findings
- **Vowpal Wabbit contextual bandits:** `--cb_explore_adf` handles action-dependent features, with exploration via `--epsilon`, `--first`, `--bag` or `--softmax`. The official Python tutorial (9.6.0) simulates rewards and trains online — [VW CB tutorial](https://vowpalwabbit.org/docs/vowpal_wabbit/python/9.6.0/tutorials/python_Contextual_bandits_and_Vowpal_Wabbit.html). Example config: `pyvw.vw("--cb_explore_adf -q UA --quiet --epsilon 0.2")` — [news-personalization tutorial](https://sparsh-ai.github.io/rec-tutorials/reinforcement%20contextual/2021/04/22/vowpal-wabbit-contextual-recommender.html). JSON input must be a JSON string rather than a dict, and the action index in the label is ignored in ADF mode — [chanind blog](https://chanind.github.io/ai/2022/03/15/vowpal-wabbit-contextual-bandits-python.html). The newer `vowpal_wabbit_next` package has a similar tutorial — [VW next docs](https://vowpal-wabbit-next.readthedocs.io/en/stable/tutorials/contextual_bandit_content_personalization.html). Warm-starting bandits from supervised data is studied in [arXiv 1901.00301](https://arxiv.org/pdf/1901.00301).
- **Tree → JS transpile:** m2cgen transpiles trained models, including trees and ensembles, to dependency-free native code. `m2cgen.export_to_javascript(model)` returns a plain JS function (nested ifs) — [m2cgen README](https://raw.githubusercontent.com/BayesWitnesses/m2cgen/master/README.md), [PyPI m2cgen](https://pypi.org/project/m2cgen/). A JS-native alternative is the npm `decision-tree` package (decision tree, random forest, XGBoost; Node 20+/Bun) — [npm decision-tree](https://app.unpkg.com/decision-tree@1.0.0/files/README.md).
- **Distilling an LLM judge into cheap programs:** One paper distills an LLM judge's logic into a committee of programs. A reward model trained on the programs' verdicts beat one trained on proprietary-LLM labels at about 100× lower API cost — [HF paper 2607.22561](https://huggingface.co/papers/2607.22561) (identifier looks unusual; verify). A judge with single-token output (reward = one next-token probability) keeps reward computation cheap — [arXiv 2604.02621](https://arxiv.org/abs/2604.02621).
- **Calibration warning:** Causal Judge Evaluation shows that uncalibrated cheap surrogate scores can invert rankings ("higher S can predict lower Y"), and recommends calibrating against a small oracle sample — [arXiv 2512.11150](https://arxiv.org/html/2512.11150v3).
- **LLM bandits vs numeric bandits:** Lightweight numeric bandits are compared against LLM-based contextual bandits, with a diagnostic for when each is worth it — [arXiv 2604.05859](https://arxiv.org/html/2604.05859).

### Inferences
- **Concrete loop, "System 0 / System 2":**
  1. Context features: UI event type, element size, brand "energy" slider, user prefers-reduced-motion, device class.
  2. System 0 picks an arm, for example one of 20-50 parameterized recipes (ease × duration × overshoot × stagger), in under 1 ms (bandit or m2cgen tree in browser).
  3. Render, then capture a contact sheet plus a motion trace.
  4. The LLM judge returns a JSON rubric score (smoothness, intent-match, brand-fit, 1-10). Use structured output and temperature 0.
  5. Feed the reward to the bandit. Every K judgments, refit the tree on logs and hot-swap the JS function.
  6. Show the agreement rate between the tree's predicted score and the LLM's actual score rising over time. That is the distillation story.
- Use a rubric with a few discrete criteria and ask for integer scores, which reduces judge variance. Cache identical renders by hashing the keyframe JSON so the same animation is never re-judged.
- Rule engines (json-rules-engine), DMN, behavior trees and XState are good for guardrails such as "never exceed 400 ms for hover", "reduced-motion → fade only", and for showing a deterministic baseline arm to compare against the learned policy. This was not researched in depth this session; no citations collected.
- ONNX Runtime Web is an option for small neural policies but is overkill versus m2cgen JS for trees. Not verified this session.

### Gaps
- No primary sources gathered on json-rules-engine, DMN engines, behavior-tree JS libraries or XState v5 specifics.
- No paper found that specifically uses a decision-tree surrogate trained on LLM-judge rewards for animation or UI. The approach is an inference from the distillation and bandit literature.
- No skl2onnx + onnxruntime-web latency numbers collected.

## What demo ideas would impress judges, and how do you show the System 0 (fast) vs LLM (slow) split with latency and cost numbers?

### Takeaway
Pick one tight, visual loop and put the numbers on screen. A split-screen live UI shows micro-interactions chosen in under 1 ms by System 0 on the left, the LLM judge's score streaming in seconds later on the right, a reward curve rising, and a cost ticker. Showing a judge's verdict changing the fast policy in real time is the memorable moment.

### Cited Findings
- **Claude API prices (official, Dec 2026, per MTok input/output):**

  | Model | Input $/MTok | Output $/MTok |
  | ----- | ----- | ----- |
  | Haiku 5.5 (prompts ≤100k) | $0.10 | $0.50 |
  | Haiku 4.5 | $1 | $5 |
  | Sonnet 5.5 | $2 | $10 |
  | Sonnet 5 | $2 | $10 |
  | Sonnet 4.6 | $3 | $15 |
  | Opus 5.5 | $4 | $20 |

  The Batch API is 50% off. Cache reads cost 0.05× base input on Opus 5.5 and Sonnet 5.5 (0.1× on most other models). Fast mode on Opus 5.5 gives up to 2.5× output tokens/sec at $8/$40. Claude 4.7+ models use a tokenizer producing ~30% more tokens for the same text — [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing).
- Image cost formula and tier limits: see the capture section — [Claude Vision docs](https://platform.claude.com/docs/en/build-with-claude/vision).
- Claude Code + Remotion skills demonstrate that "LLM writes motion code" is now commodity. The Remotion launch demo drew 6M+ views — [StartupHub](https://www.startuphub.ai/ai-news/general/2026/remotion-ai-video-makes-production-code-from-plain-prompts). The novelty must therefore come from the fast-model and learning loop, not from LLM generation alone.

### Inferences
- **Back-of-envelope cost per judgment** (computed from the official prices above, not measured): one ~1000×1000 contact sheet (~1,296 visual tokens) plus ~500 text tokens of rubric and motion trace, and ~200 output tokens.
  - Haiku 5.5: ≈ 1.8k × $0.10/M + 200 × $0.50/M ≈ **$0.0003**.
  - Sonnet 5.5: ≈ 1.8k × $2/M + 200 × $10/M ≈ **$0.0056**.
  - Opus 5.5: ≈ **$0.011**.
  - Assumes visual tokens bill at the input rate; verify with the token-counting endpoint.
  - 1,000 judgments over a hackathon cost roughly $0.30 (Haiku) to $11 (Opus).
  - System 0 inference cost is effectively $0 at <1 ms. Measure and display real p50 latencies; do not quote these numbers without measuring.
- **Demo ideas, ranked by impact vs build risk:**
  1. **Adaptive micro-interactions:** Button, toast and modal entrances where System 0 picks ease, duration and overshoot per context. The LLM judges "does this feel playful vs professional for brand X". Live sliders change context and the animation updates instantly. This is the lowest risk.
  2. **Logo sting generator:** The user uploads an SVG logo, System 0 proposes 8 keyframe variants, the judge ranks them, the winner renders to MP4 with Remotion, and the bandit learns brand preferences.
  3. **Data-driven explainer:** A chart where System 0 picks the transition (morph, stagger, fade) based on data-change type. The judge scores clarity.
  4. **Character or emoji reactions:** A Rive or SVG face with state chosen by System 0 from chat sentiment, judged for appropriateness. This needs authored assets.
- **How to show the split:** two lanes on screen. The fast lane shows the decision with a µs/ms timer and the model's feature importances (tree path highlighted). The slow lane shows the judge's rubric JSON, latency and cumulative $ spent. Add a chart of "% decisions where the tree agrees with the LLM" over time, plus a "kill the LLM" toggle showing the distilled tree still performs.

### Gaps
- No Devpost or prior-hackathon projects with this exact concept were found; the search budget was spent elsewhere.
- No measured Claude latency (TTFT) figures were collected for image-judge calls. Measure live.

## What are the common pitfalls (render time, VLM temporal blindness, eval cost, nondeterminism, scope creep)?

### Takeaway
The biggest technical traps are: (1) VLMs are weak at temporal and motion reasoning, so judging motion from frames is unreliable without structure; (2) wall-clock capture is nondeterministic under load; (3) animated GIFs are silently reduced to their first frame; (4) LLM-generated Lottie and complex JSON often fails to render. Scope creep, such as supporting many runtimes or having System 0 generate free-form keyframes, is the main schedule risk.

### Cited Findings
- **VLM temporal blindness:**
  - Video-language models excel at per-frame spatial features but struggle with purely temporal reasoning (SpookyBench) — [arXiv 2505.24867](https://arxiv.org/html/2505.24867v1).
  - Common video benchmarks can be solved largely from a single frame. On TVBench, which requires temporal reasoning, most models score near random chance — [arXiv 2410.07752](https://arxiv.org/pdf/2410.07752v2.pdf).
  - TOMATO finds existing benchmarks have a multi-frame gain under 5%, versus 66.3% for its design — [TOMATO (Yale)](https://iqr.cs.yale.edu/pubs/shangguan-tomato.pdf).
  - State-of-the-art models struggle with basic motion perception, and some accept only 16-64 frames — [MotionBench arXiv 2501.02955](https://arxiv.org/html/2501.02955v1).
  - Language-prior bias is another failure mode — [TemporalBench arXiv 2410.10818](https://arxiv.org/html/2410.10818v1).
  - VLMs remain limited in dynamic spatiotemporal understanding — [VLM4D arXiv 2508.02095](https://arxiv.org/pdf/2508.02095v1).
- **Animated images:** Claude uses only the first frame of animated images — [Claude Vision docs](https://platform.claude.com/docs/en/build-with-claude/vision).
- **Nondeterministic capture:** Under CPU contention, independent capture and render produced frozen and skipped frames and variable-length videos until PostHog gated frames with `beginFrame` and virtualized time — [PostHog blog](https://posthog.com/blog/multimodal-models-need-video). timecut does not virtualize CSS transitions — [timecut GitHub](https://github.com/tungs/timecut).
- **Generation validity:** LLM-generated Lottie is often schema-valid but renders wrongly, and empty `layers` arrays are a common failure — [OmniLottie arXiv 2603.02138](https://arxiv.org/pdf/2603.02138), [LottieGPT supplemental](https://openaccess.thecvf.com/content/CVPR2026/supplemental/Chen_LottieGPT_Tokenizing_Vector_CVPR_2026_supplemental.pdf).
- **Judge calibration:** Uncalibrated cheap judges can invert rankings — [arXiv 2512.11150](https://arxiv.org/html/2512.11150v3).
- **Request limits:** More than 20 images per request triggers stricter per-image limits — [Claude Vision docs](https://platform.claude.com/docs/en/build-with-claude/vision).
- **Licensing and deprecations:** GSAP's license is revocable by Webflow if its terms are breached — [GSAP standard license](https://gsap.com/community/standard-license/). Rive state-machine inputs are deprecated in favor of Data Binding — [Rive docs](https://rive.app/docs/runtimes/web/inputs).

### Inferences
- **Mitigations:**
  - Send the judge a labeled contact sheet (timestamps on each tile) plus a numeric trace (position, scale and opacity per 16 ms), and optionally a rendered motion-curve plot. Ask about properties that are visible in stills or numbers ("does the overshoot exceed 10%?", "is the end state aligned?") rather than "does it feel smooth".
  - Keep System 0's action space discrete and validated against a JSON Schema. Do not let it emit raw Lottie.
  - Pause and seek, or use virtual time, for every capture. Hash the keyframe JSON to cache renders and judgments.
  - Run the judge at temperature 0 and take a median of N=3 for key decisions only.
  - Use the Batch API for offline bulk labeling to train the tree overnight (50% off). Use Haiku 5.5 for the bulk of judgments and Opus or Sonnet as a small "oracle" set to calibrate Haiku.
  - Keep the judge asynchronous: the UI never waits for the LLM.
- **Scope plan for 24-48h:**
  - Hours 0-6: one runtime (WAAPI or Motion), a JSON DSL, and the Playwright capture plus contact sheet.
  - Hours 6-14: the judge prompt with a rubric and structured output, plus logging.
  - Hours 14-24: a bandit in JS and the reward loop.
  - Hours 24-36: offline tree fit with m2cgen hot-swap, plus the dashboard.
  - Remainder: Remotion MP4 export and polish.
  - Cut Rive, Theatre.js, Lottie generation and 3D unless a teammate already knows them.
- Render time: Remotion `renderMedia` launches Chrome and bundles. Pre-bundle once and reuse `serveUrl` and the browser instance (via `puppeteerInstance` / `openBrowser`) — [Remotion renderStill](https://remotion.dev/docs/renderer/render-still).

### Gaps
- No measured numbers for Remotion bundle or render time per frame, or Playwright screenshot latency.
- No direct studies found on LLM-judge consistency specifically for animation aesthetics.
