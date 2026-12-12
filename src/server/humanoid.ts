// Humanoid service: prompt -> beat plan -> per-beat pose decisions -> clip (returned to the client), then
// dense trace -> contact sheet (one shared warm headless Chrome; stick-figure fallback) -> judge -> learn -> SSE.
// Contract: src/app/humanoid/api.ts.
//
// Modes
//   decisions: planner 'script' (default): ScriptWriter (director's script) -> HumanoidRouter(primary ScriptDirector =
//              script-aware Decisions API + script repair); planner 'phrases': LlmPlanner -> HumanoidRouter(primary
//              Decisions API). Both with confidenceSlots = POSE_SLOTS, escalation LLM unless system2=false, fallback
//              rules, bandit override. system2=false: RulesPlanner, no script, no escalation.
//   rules:     RulesPlanner + HumanoidRulesProvider (no network)
//   llm:       ScriptWriter or LlmPlanner (RulesPlanner when system2=false) + HumanoidLlmProvider (reads the script)
// A failing ScriptWriter falls back to LlmPlanner, then RulesPlanner.
// Learners (out/humanoid-state.json, separate from the UI-motion out/state.json): a RecipeBandit over pose names with
// context `${emotion ?? 'neutral'}|${part}|${verb}` (see humanoid-logic.ts), and a TauTuner with one global context.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { HCompareResponse, HMetrics, HRunRequest, HRunResponse, PlannerKind, RunMode } from '../app/humanoid/api.js';
import type { BeatPlan, HumanoidClip, SequenceDecision } from '../humanoid/types.js';
import { compileClip, poseMeta, sampleTrace } from '../humanoid/index.js';
import type { Capturer } from '../humanoid/capture.js';
import {
  HumanoidDecisionsProvider, HumanoidLlmProvider, HumanoidRouter, HumanoidRulesProvider, LlmPlanner, POSE_SLOTS, RulesPlanner, SCRIPT_MODE_NAMES, ScriptDirector, ScriptWriter, type ScriptMode,
  scoreGold, type HumanoidDirector, type HumanoidPromptCase, type HumanoidRouterEvent, type Planner, type PoseOption, type BeatEscalator,
} from '../humanoid/direct/index.js';
import { judgeHumanoid, recommendedSampleCount, type HumanoidJudgeDetail } from '../humanoid/judge/index.js';
import type { BodyPart } from '../humanoid/types.js';
import { HttpError, REPO_ROOT } from './service.js';
import { loadLearners, saveLearners, type Learners } from './state.js';
import {
  agreementCounts, banditBeatOverride, beatContext, HUMANOID_PRESET_IDS, HUMANOID_TAU_CONTEXT, HumanoidMetrics,
  humanoidCompareRows, toClientJudge, toClientRaw, updateBanditFromJudge, type BeatOverrideNote, type HumanoidBenchFile,
} from './humanoid-logic.js';

export interface HumanoidServiceOptions {
  statePath?: string;       // default out/humanoid-state.json
  benchPath?: string;       // default out/humanoid-bench.json
  sheetDir?: string;        // default out/humanoid/sheets
  promptsPath?: string;     // default data/humanoid-prompts.json
  hasApiKey?: () => boolean;
  /** Overrides (tests). */
  llmPlanner?: Planner;
  /** Director's-script writer (planner 'script', mode 'fast'); also repairs flagged beats. */
  scriptWriter?: ScriptWriter;
  /** Writer for scriptMode 'quality' (default: ScriptWriter mode 'quality'). */
  scriptWriterQuality?: ScriptWriter;
  /** Planner when the request does not name one. Default 'script'. */
  defaultPlanner?: PlannerKind;
  decisions?: HumanoidDirector;
  llm?: HumanoidDirector & BeatEscalator;
  /** Capturer factory; null disables the 3D sheet (stick fallback). Default: createCapturer() from ../humanoid/capture. */
  capturer?: (() => Promise<Capturer>) | null;
  /** Disable judge tiers 2/3 regardless of key (tests). */
  offlineJudge?: boolean;
  log?: (msg: string) => void;
}

export type HumanoidBroadcast = (event: 'hjudge' | 'hmetrics', data: unknown) => void;

const POSES: PoseOption[] = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const POSE_LIBRARY: Partial<Record<BodyPart, string[]>> = {};
for (const p of POSES) (POSE_LIBRARY[p.part] ??= []).push(p.name);

export class HumanoidService {
  readonly learners: Learners;
  readonly metricsTracker = new HumanoidMetrics();
  readonly cases: HumanoidPromptCase[];
  private readonly rulesPlanner = new RulesPlanner();
  private readonly llmPlanner: Planner;
  /** Director's-script writers per mode ('fast' default, 'quality'), each with its own repairing director. */
  private readonly scriptWriters: Record<ScriptMode, ScriptWriter>;
  private readonly scriptDirectors: Record<ScriptMode, ScriptDirector>;
  private readonly rules = new HumanoidRulesProvider();
  private readonly decisions: HumanoidDirector;
  private readonly llm: HumanoidDirector & BeatEscalator;
  private readonly pending = new Set<Promise<unknown>>();
  private broadcast: HumanoidBroadcast = () => {};
  private saveTimer?: NodeJS.Timeout;
  private capturerP?: Promise<Capturer | null>;
  private capturerFailedAt = 0;
  private captureQueue: Promise<unknown> = Promise.resolve();

  constructor(readonly opts: HumanoidServiceOptions = {}) {
    this.learners = loadLearners(this.statePath, this.log, { initialTau: 0.5 });
    if (this.learners.loadedFrom) this.log(`humanoid: loaded learner state from ${this.learners.loadedFrom} (${this.learners.bandit.contexts().length} bandit contexts)`);
    const cacheSize = process.env.DECISIONS_CACHE === '1' ? 200 : 0; // off by default so latency numbers are honest
    this.decisions = opts.decisions ?? new HumanoidDecisionsProvider({ confidenceSlots: POSE_SLOTS, cacheSize });
    this.llm = opts.llm ?? new HumanoidLlmProvider();
    this.llmPlanner = opts.llmPlanner ?? new LlmPlanner();
    this.scriptWriters = { fast: opts.scriptWriter ?? new ScriptWriter({ mode: 'fast' }), quality: opts.scriptWriterQuality ?? new ScriptWriter({ mode: 'quality' }) };
    this.scriptDirectors = {
      fast: new ScriptDirector({ decisions: this.decisions, writer: this.scriptWriters.fast, log: (m) => this.log(m) }),
      quality: new ScriptDirector({ decisions: this.decisions, writer: this.scriptWriters.quality, log: (m) => this.log(m) }),
    };
    const p = opts.promptsPath ?? `${REPO_ROOT}data/humanoid-prompts.json`;
    this.cases = existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as { prompts: HumanoidPromptCase[] }).prompts : [];
  }

  get statePath() {
    return this.opts.statePath ?? `${REPO_ROOT}out/humanoid-state.json`;
  }
  get sheetDir() {
    return this.opts.sheetDir ?? `${REPO_ROOT}out/humanoid/sheets`;
  }
  private get log() {
    return this.opts.log ?? ((m: string) => console.log(`[server] ${m}`));
  }
  private hasKey() {
    return this.opts.hasApiKey ? this.opts.hasApiKey() : !!process.env.OPENAI_API_KEY;
  }
  onBroadcast(fn: HumanoidBroadcast) {
    this.broadcast = fn;
  }

  presets(): string[] {
    const byId = new Map(this.cases.map((c) => [c.id, c.prompt]));
    const out = HUMANOID_PRESET_IDS.map((id) => byId.get(id)).filter((p): p is string => !!p);
    return out.length ? out : this.cases.slice(0, 10).map((c) => c.prompt);
  }

  // ---------------- run ----------------

  async run(req: HRunRequest): Promise<HRunResponse> {
    const mode = req?.mode;
    if (mode !== 'decisions' && mode !== 'rules' && mode !== 'llm') throw new HttpError(400, `mode must be decisions|rules|llm (got ${JSON.stringify(mode)})`);
    const prompt = typeof req.prompt === 'string' ? req.prompt.trim().slice(0, 400) : '';
    if (!prompt) throw new HttpError(400, 'prompt is required');
    if (mode !== 'rules' && !this.hasKey()) {
      throw new HttpError(503, `OPENAI_API_KEY is not set on the server, so mode "${mode}" is unavailable. Set it and restart, or use mode "rules".`);
    }
    const system2 = req.system2 !== false;
    const personality = typeof req.personality === 'string' && req.personality.trim() ? req.personality.trim().slice(0, 120) : undefined;
    const plannerKind: PlannerKind = req.planner ?? this.opts.defaultPlanner ?? 'script';
    if (plannerKind !== 'script' && plannerKind !== 'phrases') throw new HttpError(400, `planner must be script|phrases (got ${JSON.stringify(req.planner)})`);
    const scriptMode: ScriptMode = req.scriptMode ?? 'fast';
    if (!(SCRIPT_MODE_NAMES as readonly string[]).includes(scriptMode)) throw new HttpError(400, `scriptMode must be ${SCRIPT_MODE_NAMES.join('|')} (got ${JSON.stringify(req.scriptMode)})`);
    const scriptWriter = this.scriptWriters[scriptMode];

    // 1. plan (director's script, beat phrases, or rules)
    let plan: BeatPlan | undefined;
    let plannerError: string | undefined;
    if (mode === 'rules' || !system2) plan = this.rulesPlanner.planSync(prompt);
    else {
      const planners = plannerKind === 'script' ? [scriptWriter, this.llmPlanner] : [this.llmPlanner];
      for (const p of planners) {
        try {
          // personality: the script writer casts it; the phrase planner has no character slot, so it reads it in the prompt
          plan = p === scriptWriter ? await scriptWriter.plan(prompt, personality) : await p.plan(personality ? `${prompt} (as ${personality})` : prompt);
          break;
        } catch (e) {
          plannerError = `${plannerError ? plannerError + '; ' : ''}${p.name}: ${(e as Error).message}`;
          this.log(`planner ${p.name} failed: ${(e as Error).message}`);
        }
      }
      plan ??= this.rulesPlanner.planSync(prompt);
    }

    // 2. decide
    let tau: number | undefined;
    let decision: SequenceDecision;
    const notes: BeatOverrideNote[] = [];
    let routerEvent: HumanoidRouterEvent | undefined;
    try {
      if (mode === 'rules') decision = this.rules.decideSync(plan, POSES);
      else if (mode === 'llm') decision = await this.llm.decide(plan, POSES);
      else {
        tau = this.learners.tau.tau(HUMANOID_TAU_CONTEXT);
        const router = new HumanoidRouter({
          primary: plan.script ? this.scriptDirectors[scriptMode] : this.decisions,
          escalation: this.llm,
          fallback: this.rules,
          tau,
          contextKey: (beat) => beatContext(beat),
          override: banditBeatOverride(this.learners.bandit, notes),
          disableEscalation: !system2,
          onDecision: (e) => (routerEvent = e),
        });
        decision = await router.decide(plan, POSES);
        if (routerEvent?.error) this.log(`router: ${routerEvent.error}`);
      }
    } catch (e) {
      throw new HttpError(502, `${mode} director failed: ${(e as Error).message}`);
    }

    // 3. compile (System 0) and return
    const clip = compileClip(decision);
    const plannerCost = plan.costUsd ?? 0;
    const clientDecision: SequenceDecision = {
      ...decision,
      latencyMs: decision.latencyMs,
      raw: toClientRaw(decision, { banditOverrides: notes, plannerError }),
    };
    const ts = Date.now();
    const p = this.judgeAndLearn({ mode, system2, plan, decision, clip, tau, plannerCost })
      .catch((e) => this.log(`humanoid judge failed for ${clip.id}: ${(e as Error).stack ?? e}`));
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
    return { prompt, decision: clientDecision, clip, ts, ...(tau !== undefined ? { tau } : {}) };
  }

  async drain(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  // ---------------- contact sheet ----------------

  /** One shared warm capturer, created on first use; retried at most once a minute after a failure. */
  private getCapturer(): Promise<Capturer | null> {
    if (this.opts.capturer === null) return Promise.resolve(null);
    if (!this.capturerP) {
      if (Date.now() - this.capturerFailedAt < 60_000) return Promise.resolve(null);
      const factory = this.opts.capturer ?? (async () => (await import('../humanoid/capture.js')).createCapturer());
      this.log('starting headless Chrome capturer (first judge)…');
      const t0 = performance.now();
      this.capturerP = factory().then(
        (c) => {
          this.log(`capturer ready in ${Math.round(performance.now() - t0)} ms (${c.url})`);
          return c;
        },
        (e: Error) => {
          this.log(`capturer unavailable, using stick-figure sheets: ${e.message.split('\n')[0]}`);
          this.capturerFailedAt = Date.now();
          this.capturerP = undefined;
          return null;
        },
      );
    }
    return this.capturerP;
  }

  /** Render the 3x3 sheet in the shared page (serialized: one clip at a time). Undefined on any failure. */
  async contactSheet(clip: HumanoidClip): Promise<Buffer | undefined> {
    const job = this.captureQueue.then(async () => {
      const cap = await this.getCapturer();
      if (!cap) return undefined;
      try {
        return await cap.contactSheet(clip);
      } catch (e) {
        this.log(`contact sheet failed (${(e as Error).message.split('\n')[0]}); restarting capturer next time`);
        const old = this.capturerP;
        this.capturerP = undefined;
        void old?.then((c) => c?.close());
        return undefined;
      }
    });
    this.captureQueue = job.catch(() => undefined);
    return job;
  }

  private async judgeAndLearn(r: { mode: RunMode; system2: boolean; plan: BeatPlan; decision: SequenceDecision; clip: HumanoidClip; tau?: number; plannerCost: number }): Promise<HumanoidJudgeDetail> {
    const { mode, system2, decision, clip } = r;
    const trace = sampleTrace(clip, recommendedSampleCount(clip));
    const online = this.hasKey() && !this.opts.offlineJudge;
    const sheetPng = online ? await this.contactSheet(clip) : undefined;
    const result = await judgeHumanoid(
      { clip, trace, decision, sheetPng, poseLibrary: POSE_LIBRARY },
      { tier2: online, tier3: online && system2 },
    );
    for (const err of result.errors) this.log(`humanoid judge ${err.tier}: ${err.message}`);
    let sheetUrl: string | undefined;
    if (result.sheetPng) {
      try {
        mkdirSync(this.sheetDir, { recursive: true });
        writeFileSync(`${this.sheetDir}/${clip.id}.png`, result.sheetPng);
        sheetUrl = `/api/humanoid/sheet/${clip.id}.png`;
      } catch (e) {
        this.log(`could not save sheet: ${(e as Error).message}`);
      }
    }

    // learn: bandit per beat/part from per-beat scores; tau per beat (decisions mode)
    updateBanditFromJudge(this.learners.bandit, decision, result.perBeat);
    const raw = toClientRaw(decision);
    if (mode === 'decisions' && r.tau !== undefined) {
      const esc = new Set(raw.escalatedBeats);
      for (const b of decision.beats) {
        const primaryConf = raw.primary?.beats.find((p) => p.beatIndex === b.beatIndex)?.confidence ?? b.confidence;
        const score = result.perBeat.find((p) => p.beat === b.beatIndex)?.score ?? result.reward;
        this.learners.tau.record({ contextKey: HUMANOID_TAU_CONTEXT, confidence: primaryConf, escalated: esc.has(b.beatIndex), reward: score });
      }
      this.learners.tauSeries.push(r.tau);
      if (this.learners.tauSeries.length > 300) this.learners.tauSeries.shift();
    }
    this.scheduleSave();

    // metrics
    const c = this.cases.find((x) => x.prompt.toLowerCase() === decision.prompt.toLowerCase());
    const { agree, compared } = agreementCounts(decision);
    this.metricsTracker.add({
      mode,
      latencyMs: r.plan.latencyMs + decision.latencyMs,
      plannerLatencyMs: r.plan.source === 'llm' ? r.plan.latencyMs : 0,
      directorLatencyMs: decision.latencyMs,
      decisionCostUsd: r.plannerCost + (decision.costUsd ?? 0),
      judgeCostUsd: result.costUsd,
      reward: result.reward,
      beats: decision.beats.length,
      escalatedBeats: raw.escalatedBeats.length,
      agree,
      compared,
      ...(c ? { gold: scoreGold(decision, c.gold) } : {}),
    });

    this.broadcast('hjudge', { clipId: clip.id, judge: toClientJudge(result, sheetUrl) });
    this.broadcast('hmetrics', this.metrics());
    return result;
  }

  // ---------------- metrics / compare ----------------

  metrics(): HMetrics {
    return this.metricsTracker.snapshot();
  }

  compare(): HCompareResponse {
    return { rows: humanoidCompareRows(this.metricsTracker.rows(), this.readBench()) };
  }

  private readBench(): HumanoidBenchFile | undefined {
    const p = this.opts.benchPath ?? `${REPO_ROOT}out/humanoid-bench.json`;
    if (!existsSync(p)) return undefined;
    try {
      return JSON.parse(readFileSync(p, 'utf8')) as HumanoidBenchFile;
    } catch {
      return undefined;
    }
  }

  /** Path of a saved sheet PNG for a clip id, if present. */
  sheetPath(clipId: string): string | undefined {
    if (!/^[\w-]+$/.test(clipId)) return undefined;
    const p = `${this.sheetDir}/${clipId}.png`;
    return existsSync(p) ? p : undefined;
  }

  // ---------------- persistence / shutdown ----------------

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.saveNow();
    }, 250);
  }

  saveNow() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    try {
      saveLearners(this.statePath, this.learners);
    } catch (e) {
      this.log(`could not save humanoid state: ${(e as Error).message}`);
    }
  }

  async close(): Promise<void> {
    const c = await this.capturerP?.catch(() => null);
    this.capturerP = undefined;
    await c?.close().catch(() => {});
  }
}
