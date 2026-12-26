// Humanoid service: prompt -> beat plan -> per-beat pose decisions -> clip (returned to the client), then
// dense trace -> contact sheet (one shared warm headless Chrome; stick-figure fallback) -> judge -> learn -> SSE.
// Contract: src/app/humanoid/api.ts.
//
// Modes
//   decisions: planner 'script' (default): ScriptWriter (director's script) -> HumanoidRouter(primary ScriptDirector =
//              script-aware Decisions API + script repair); planner 'phrases': LlmPlanner -> HumanoidRouter(primary
//              Decisions API). Both with confidenceSlots = POSE_SLOTS, escalation LLM unless system2=false, fallback
//              rules, bandit override. system2=false: RulesPlanner, no script, no escalation.
//              Staged fast path (docs/staged-fast.md; HUMANOID_STAGED_FAST=0 off): a prompt a whole-clip staged module
//              claims (staged-claim.ts, the compile's own wholeClipRuns) skips all of that: the rules decision + a cast
//              call + one Decisions request for the character; no self-correct; the judge runs, the bandit/tau skip it.
//   rules:     RulesPlanner + HumanoidRulesProvider (no network)
//   llm:       ScriptWriter or LlmPlanner (RulesPlanner when system2=false) + HumanoidLlmProvider (reads the script)
// A failing ScriptWriter falls back to LlmPlanner, then RulesPlanner.
// Learners (out/humanoid-state.json, separate from the UI-motion out/state.json): a RecipeBandit over pose names with
// context `${emotion ?? 'neutral'}|${part}|${verb}` (see humanoid-logic.ts), and a TauTuner with one global context.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseCouplingRequest } from '../humanoid/coupling/params.js';
import { IDLE_LIVELY, parseIdleRequest } from '../humanoid/idle.js';
import { parseGaitStyleRequest } from '../humanoid/style100/style.js';
import type { HCompareResponse, HMetrics, HRunRequest, HRunResponse, PlannerKind, RunMode } from '../app/humanoid/api.js';
import type { BeatPlan, HumanoidClip, SequenceDecision } from '../humanoid/types.js';
import { compileClip, compileClipDetailed, poseMeta, sampleTrace } from '../humanoid/index.js';
import { stagedClaimOf } from '../humanoid/compile.js';
import { loadMotionLibrary } from '../humanoid/motionlib/library.js';
import { MOTION_KINDS_AUTO } from '../humanoid/motionlib/types.js';
import type { Capturer } from '../humanoid/capture.js';
import {
  HumanoidDecisionsProvider, HumanoidLlmProvider, HumanoidRouter, HumanoidRulesProvider, LlmPlanner, POSE_SLOTS, RulesPlanner, SCRIPT_MODE_NAMES, ScriptDirector, ScriptWriter, type ScriptMode,
  scoreGold, type HumanoidDirector, type HumanoidPromptCase, type HumanoidRouterEvent, type Planner, type PoseOption, type BeatEscalator,
} from '../humanoid/direct/index.js';
import { stagedClaim, stagedFastOn, type StagedClaimResult } from '../humanoid/staged-claim.js';
import { castLine, mapPersonality } from '../humanoid/direct/personality-decide.js';
import { mapLively } from '../humanoid/direct/lively-decide.js';
import { judgeHumanoid, recommendedSampleCount, tier3Mode, tier3ModeCredit, tier3ModeOptions, type HumanoidJudgeDetail } from '../humanoid/judge/index.js';
import type { BodyPart } from '../humanoid/types.js';
import { HttpError, REPO_ROOT } from './service.js';
import { humanRewardPerBeat } from '../humanoid/calibrate/learner.js';
import { judgeRealism } from '../humanoid/realism/index.js';
import { loadLearners, saveLearners, type Learners } from './state.js';
import { diffRevision, FeedbackReviser, ScriptReviser, type HReviseRequest, type RevisionInfo, type ReviseOutput } from '../humanoid/direct/revise.js';
import { beatPartContext, changedPosePicks, FeedbackSessions, parseReviseRequest, parseSelfCorrect, parsePromptCritic, type FeedbackVersion } from './humanoid-logic.js';
import { SelfCorrector, type SelfCorrectOptions, type SelfCorrectReport, type RenderView } from '../humanoid/direct/selfcorrect.js';
import { createHash } from 'node:crypto';
import type { Euler, JointName } from '../humanoid/types.js';
// signature-move anchoring (docs/anchor.md)
import { MoveAnchor } from '../humanoid/anchor/anchor.js';
import { stageCard } from '../humanoid/anchor/stage.js';
import { CardReferences } from '../humanoid/anchor/reference.js';
import { planAnchor, type MoveCard } from '../humanoid/anchor/types.js';
// actor-critic generation (docs/critic.md; logic in ../humanoid/critic/)
import { ActorCritic } from '../humanoid/critic/loop.js';
// multi-pass subtree critique -> re-decide loop (docs/pipeline.md; logic in ../humanoid/direct/subtree.ts)
import { parseSubtreeLoop, SubtreeLoop, type SubtreeLoopOptions, type SubtreeLoopReport } from '../humanoid/direct/subtree.js';
import { renderedBoard } from '../humanoid/critic/heldout.js';
import { applyRefinement, CriticStore } from '../humanoid/critic/learn.js';
import { compileWithEdits } from '../humanoid/critic/edits.js';
import type { ActorCriticReport, ActorCriticRequest } from '../humanoid/critic/types.js';
// layered per-part timeline (docs/timeline.md; logic in ../humanoid/timeline/)
import { TimelineWriter } from '../humanoid/timeline/script.js';
import { TimelineDirector } from '../humanoid/timeline/decide.js';
import { TimelineReviser, TimelineSelfCorrector } from '../humanoid/timeline/correct.js';
import { keyMoments } from '../humanoid/direct/selfcorrect.js';
import { PromptCritic, type PromptCriticDeps, type PromptCriticOptions, type PromptCriticReport } from '../humanoid/direct/prompt-critic.js';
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
  /** Signature-move anchoring (docs/anchor.md); null disables it. Env ANCHOR=0 disables it too. */
  anchor?: MoveAnchor | null;
  /** Feedback loop overrides (tests): script revisers per writer mode, and the Decisions transport for routing / re-asks. */
  scriptRevisers?: Partial<Record<ScriptMode, ScriptReviser>>;
  feedbackCallFn?: ConstructorParameters<typeof FeedbackReviser>[0]['callFn'];
  /** Motion library override (evaluation: a leakage-excluding copy); default data/motionlib. */
  motionLibrary?: ReturnType<typeof loadMotionLibrary>;
}

/**
 * Request field realMotion: 'auto' (default when absent: whole-body acts play real motion, see
 * docs/defaults.md), true (every beat may), false (off). Env REAL_MOTION=off|auto|on changes the default.
 */
export function parseRealMotion(v: unknown): 'auto' | boolean {
  if (v === true || v === 'on' || v === 'true') return true;
  if (v === false || v === 'off' || v === 'false') return false;
  if (v === 'auto') return 'auto';
  const env = process.env.REAL_MOTION;
  return env === 'off' || env === '0' ? false : env === 'on' || env === '1' ? true : 'auto';
}

/** A prompt that asks for two actions at the same time ("walks while waving"): the layered timeline's case. */
export const SIMULTANEOUS_RE = /\b(while|whilst|at the same time|simultaneously|meanwhile)\b|\bas (he|she|they|it) (walk|talk|turn|sit|stand|look|wave|step)/i;

/**
 * Request field timeline: 'auto' (default when absent: the layered timeline writer only for prompts that ask for
 * simultaneous actions, SIMULTANEOUS_RE; the beat script otherwise, docs/defaults.md), true (always), false (never).
 * Env TIMELINE=off|auto|on changes the default.
 */
export function parseTimeline(v: unknown, prompt: string): boolean {
  const mode = v === true || v === 'on' ? 'on' : v === false || v === 'off' ? 'off' : v === 'auto' ? 'auto'
    : process.env.TIMELINE === 'on' || process.env.TIMELINE === '1' ? 'on' : process.env.TIMELINE === 'off' || process.env.TIMELINE === '0' ? 'off' : 'auto';
  return mode === 'on' || (mode === 'auto' && SIMULTANEOUS_RE.test(prompt));
}

/**
 * Request field decisionTree (docs/tree.md): 'tree' = the Decisions API also walks the kinematic tree (parent-
 * conditioned passes); 'flat' or absent = one flat request (default). Env DECISION_TREE=tree|flat changes the default.
 */
export function parseDecisionTree(v: unknown): boolean {
  if (v === 'tree' || v === true) return true;
  if (v === 'flat' || v === false) return false;
  return process.env.DECISION_TREE === 'tree' || process.env.DECISION_TREE === '1';
}

/** Request field actorCritic: true | 'fast' | 'quality' | { mode, rounds, budgetMs, learn, feedback } (absent = off). */
export function parseActorCritic(v: unknown): ActorCriticRequest | undefined {
  if (v === true || v === 'fast') return { mode: 'fast' };
  if (v === 'quality') return { mode: 'quality' };
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  return {
    mode: o.mode === 'quality' ? 'quality' : 'fast',
    ...(typeof o.rounds === 'number' && Number.isFinite(o.rounds) ? { rounds: Math.max(1, Math.min(5, Math.round(o.rounds))) } : {}),
    ...(typeof o.budgetMs === 'number' && Number.isFinite(o.budgetMs) ? { budgetMs: Math.max(5000, Math.min(600_000, o.budgetMs)) } : {}),
    ...(o.learn === false ? { learn: false } : {}),
    ...(typeof o.feedback === 'string' && o.feedback.trim() ? { feedback: o.feedback.trim().slice(0, 400) } : {}),
  };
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
      fast: new ScriptDirector({ decisions: this.decisions, writer: this.scriptWriters.fast, confidenceSlots: opts.decisions ? undefined : POSE_SLOTS, log: (m) => this.log(m) }),
      quality: new ScriptDirector({ decisions: this.decisions, writer: this.scriptWriters.quality, confidenceSlots: opts.decisions ? undefined : POSE_SLOTS, log: (m) => this.log(m) }),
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

  // real-motion retrieval (docs/motionlib.md): a Decisions provider + script directors that also ask the per-beat
  // segment questions, built on first use; null when the library is not built or a test injected its own provider
  // ---------------- layered timeline (docs/timeline.md) ----------------
  private timelineP?: { writers: Record<ScriptMode, TimelineWriter>; director: TimelineDirector };
  get timeline(): { writers: Record<ScriptMode, TimelineWriter>; director: TimelineDirector } {
    return (this.timelineP ??= {
      writers: { fast: new TimelineWriter({ mode: 'fast' }), quality: new TimelineWriter({ mode: 'quality' }) },
      director: new TimelineDirector({ ...(this.opts.feedbackCallFn ? { callFn: this.opts.feedbackCallFn } : {}), log: (m) => this.log(m) }),
    });
  }

  private realMotionP: Partial<Record<'on' | 'auto', { decisions: HumanoidDirector; directors: Record<ScriptMode, ScriptDirector> } | null>> = {};
  /** Real-motion providers: 'on' = every beat may play a segment; 'auto' = the per-category gate (docs/defaults.md). */
  private realMotion(kind: 'on' | 'auto') {
    if (this.realMotionP[kind] !== undefined) return this.realMotionP[kind]!;
    const lib = this.opts.motionLibrary !== undefined ? this.opts.motionLibrary : this.opts.decisions ? null : loadMotionLibrary();
    if (!lib) return (this.realMotionP[kind] = null);
    const decisions = new HumanoidDecisionsProvider({ confidenceSlots: POSE_SLOTS, cacheSize: process.env.DECISIONS_CACHE === '1' ? 200 : 0, motionlib: lib, ...(kind === 'auto' ? { motionGate: MOTION_KINDS_AUTO } : {}) });
    const director = (writer: ScriptWriter) => new ScriptDirector({ decisions, writer, confidenceSlots: POSE_SLOTS, log: (m) => this.log(m) });
    this.log(`motionlib (${kind}): ${lib.segments.length} real-motion segments loaded`);
    return (this.realMotionP[kind] = { decisions, directors: { fast: director(this.scriptWriters.fast), quality: director(this.scriptWriters.quality) } });
  }

  presets(): string[] {
    const byId = new Map(this.cases.map((c) => [c.id, c.prompt]));
    const out = HUMANOID_PRESET_IDS.map((id) => byId.get(id)).filter((p): p is string => !!p);
    return out.length ? out : this.cases.slice(0, 10).map((c) => c.prompt);
  }

  // ---------------- signature-move anchoring (docs/anchor.md; logic in ../humanoid/anchor/) ----------------
  private anchorP?: MoveAnchor | null;
  get anchorer(): MoveAnchor | null {
    if (this.anchorP === undefined) this.anchorP = this.opts.anchor === null || process.env.ANCHOR === '0' ? null : this.opts.anchor ?? new MoveAnchor({ ...(this.opts.feedbackCallFn ? { callFn: this.opts.feedbackCallFn } : {}), log: (m) => this.log(m) });
    return this.anchorP;
  }
  readonly cardRefs = new CardReferences();

  /** Keep the plan's anchor on the decision (script repair re-plans) and stage the card (key poses, cycles). */
  private async stageAnchor(plan: BeatPlan, decision: SequenceDecision): Promise<SequenceDecision> {
    const anchor = planAnchor(plan);
    if (!anchor) return decision;
    let d = planAnchor(decision.plan) ? decision : { ...decision, plan: { ...decision.plan, anchor } as BeatPlan };
    if (d.plan.beats.length !== anchor.beats.length) return d;
    try {
      const r = await stageCard(d, { ...(this.opts.feedbackCallFn ? { callFn: this.opts.feedbackCallFn } : {}), refJoints: (card, key) => (process.env.ANCHOR_REFS === '1' ? this.cardRefs.cached(card, key)?.joints : undefined), log: (m) => this.log(m) });
      d = r.costUsd ? { ...r.decision, costUsd: (r.decision.costUsd ?? 0) + r.costUsd } : r.decision;
      if (r.report.length) this.log(`anchor stage ${anchor.card.id}: ${r.report.map((x) => `b${x.beat + 1} ${x.key}${x.replaced.length ? ` [${x.replaced.join(',')}]` : ''}${x.cycle ? ' cycle' : ''}${x.reverted ? ` reverted (${x.reverted})` : ''}`).join('; ')} (${Math.round(r.latencyMs)} ms)`);
    } catch (e) {
      this.log(`anchor stage failed: ${(e as Error).message}`);
    }
    return d;
  }

  // ---------------- the staged fast path (docs/staged-fast.md) ----------------

  /**
   * The decision of a prompt a whole-clip staged module claims: the rules decision the claim was made on (its beats are
   * staged by the module whatever they hold) plus the clip's character, which the staging still reads (the personality
   * style on the rest pose and tempo, the liveliness profile's seed, stance and intensity, the pace): the character cast
   * in one small call (ScriptWriter.cast), then one Decisions request of the clip-level questions read against it
   * (decideCharacter); else the local rules picks (mapPersonality / mapLively with no answers).
   */
  private async stagedDecision(plan0: BeatPlan, staged: StagedClaimResult, scriptMode: ScriptMode): Promise<SequenceDecision> {
    const { claim } = staged;
    const emotion = plan0.beats.find((b) => b.emotion)?.emotion ?? 'neutral';
    // the character: cast by the script writer's casting rule in one small call (no beats are written); if that fails,
    // the clip-level questions cast it themselves (castLine)
    let script: NonNullable<BeatPlan['script']> = { character: { emotion, energy: 0.5, style: 'adult, natural' }, beats: [] };
    let cast = false;
    let plan = plan0;
    if (this.hasKey()) {
      try {
        const c = await this.scriptWriters[scriptMode].cast(plan0.prompt, plan0.userPersonality);
        script = { character: c.character, beats: [] };
        cast = true;
        plan = { ...plan0, latencyMs: c.stats.latencyMs, costUsd: c.stats.costUsd };
      } catch (e) {
        this.log(`staged fast path: cast failed (${(e as Error).message})`);
      }
    }
    const t1 = performance.now(); // (the decision's latency is the character request's; the cast's is the plan's)
    const what = `${claim.module}${claim.kind ? ` (${claim.kind})` : ''}`;
    const reason = `staged fast path: ${what} stages the whole clip, so the script writer, the per-beat decisions, escalation and self-correct were skipped`;
    const state = `Animation prompt: ${JSON.stringify(plan.prompt)}.${plan.userPersonality ? ` Personality: ${JSON.stringify(plan.userPersonality)}.` : ''} The whole clip is performed by a fixed staged routine (${what}); decide only the character's style and liveliness.`;
    const base = { ...staged.decision, plan, prompt: plan.prompt };
    const routerRaw = (extra: Record<string, unknown>) => ({ escalatedBeats: [], overriddenBeats: [], beatSources: base.beats.map(() => 'rules'), taus: [], ctxKeys: [], staged: { ...claim, reason, ...(cast ? { character: script.character } : {}) }, ...extra });
    const dp = this.decisions as Partial<HumanoidDecisionsProvider>;
    if (typeof dp.decideCharacter === 'function') {
      try {
        const c = await dp.decideCharacter.call(this.decisions, plan, script, state, cast ? undefined : castLine(plan.prompt, plan.userPersonality));
        const paced = c.tempo ? base.beats.map((b) => ({ ...b, tempo: c.tempo! })) : base.beats;
        // (the claim was made on the rules beats: keep them if the paced beats would not be claimed alike)
        const beats = stagedClaimOf({ ...base, beats: paced })?.module === claim.module ? paced : base.beats;
        return { ...base, beats, source: 'decisions_api', personality: c.personality, lively: c.lively, latencyMs: performance.now() - t1, costUsd: c.costUsd, inputTokens: c.inputTokens, raw: routerRaw({ character: { refusals: c.raw.refusals, latencyMs: Math.round(c.latencyMs) } }) } as SequenceDecision;
      } catch (e) {
        this.log(`staged fast path: character call failed (${(e as Error).message}); local picks`);
      }
    }
    const personality = mapPersonality({}, script).profile;
    const lively = mapLively({}, script, (plan.seed ?? 0) >>> 0).profile;
    return { ...base, personality, lively, latencyMs: performance.now() - t1, costUsd: 0, inputTokens: 0, raw: routerRaw({}) } as SequenceDecision;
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

    const useTimeline = parseTimeline((req as { timeline?: unknown }).timeline, prompt);
    // per-run seed for the liveliness pass's sampled style picks (stance, head tilt, wave style) and timing jitter:
    // the request can pin it (reproduce a run); otherwise every run draws a fresh one, so re-runs differ
    const seed = typeof req.seed === 'number' && Number.isFinite(req.seed) ? Math.floor(Math.abs(req.seed)) >>> 0 : (Math.random() * 0x100000000) >>> 0;
    // 0. the staged fast path (docs/staged-fast.md): a prompt a whole-clip staged module claims skips the LLM pipeline,
    // whose beats the module would override (asked locally, on the same function the compile takes its runs from)
    const acReq = parseActorCritic((req as { actorCritic?: unknown }).actorCritic);
    const stOpts = mode === 'decisions' ? parseSubtreeLoop((req as { subtreeLoop?: unknown }).subtreeLoop) : undefined;
    const fastOn = mode === 'decisions' && stagedFastOn() && (req as { stagedFast?: unknown }).stagedFast !== false && !acReq && !stOpts;
    const staged = fastOn ? stagedClaim(prompt, seed) : undefined;
    // 1. plan (director's script, beat phrases, or rules)
    let plan: BeatPlan | undefined;
    let plannerError: string | undefined;
    let detectCost = 0; // a detection that names no move: its Decisions call is part of planning
    if (staged) plan = { ...staged.plan, ...(personality ? { userPersonality: personality } : {}) };
    else if (mode === 'rules' || !system2) plan = this.rulesPlanner.planSync(prompt);
    else {
      const planners = plannerKind === 'script' ? [scriptWriter, this.llmPlanner] : [this.llmPlanner];
      for (const p of planners) {
        try {
          // personality: the script writer casts it; the phrase planner has no character slot, so it reads it in the prompt
          if (p === scriptWriter && this.anchorer && (req as { anchor?: boolean }).anchor !== false) {
            // a prompt naming a known move: the writer stages the move card (detect -> card -> anchored script -> validate)
            const move = await this.anchorer.resolve(prompt, (usd) => (detectCost += usd)).catch((e: Error) => { this.log(`anchor: ${e.message}`); return undefined; });
            if (move) { plan = await this.anchorer.plan(scriptWriter, prompt, personality, move); break; }
          }
          // timeline: true -> the layered per-part writer (signature moves above keep their anchored beat script)
          if (p === scriptWriter && useTimeline) { plan = await this.timeline.writers[scriptMode].plan(prompt, personality); break; }
          plan = p === scriptWriter ? await scriptWriter.plan(prompt, personality) : await p.plan(personality ? `${prompt} (as ${personality})` : prompt);
          break;
        } catch (e) {
          plannerError = `${plannerError ? plannerError + '; ' : ''}${p.name}: ${(e as Error).message}`;
          this.log(`planner ${p.name} failed: ${(e as Error).message}`);
        }
      }
      plan ??= this.rulesPlanner.planSync(prompt);
      if (detectCost) plan = { ...plan, costUsd: (plan.costUsd ?? 0) + detectCost };
    }
    plan = { ...plan, seed, ...(mode === 'decisions' && parseDecisionTree((req as { decisionTree?: unknown }).decisionTree) ? { decisionTree: 'tree' as const } : {}) };

    // 2. decide
    let tau: number | undefined;
    let decision: SequenceDecision;
    const notes: BeatOverrideNote[] = [];
    let routerEvent: HumanoidRouterEvent | undefined;
    try {
      if (staged) {
        decision = await this.stagedDecision(plan, staged, scriptMode);
        plan = decision.plan; // (with the cast call's cost and latency)
      }
      else if (mode === 'rules') decision = this.rules.decideSync(plan, POSES);
      else if (mode === 'llm') decision = await this.llm.decide(plan, POSES);
      else {
        tau = this.learners.tau.tau(HUMANOID_TAU_CONTEXT);
        const rm = parseRealMotion(req.realMotion);
        const real = rm === false ? null : this.realMotion(rm === true ? 'on' : 'auto');
        const router = new HumanoidRouter({
          primary: plan.script?.timeline ? this.timeline.director : plan.script ? (real?.directors ?? this.scriptDirectors)[scriptMode] : (real?.decisions ?? this.decisions),
          escalation: this.llm,
          fallback: this.rules,
          tau,
          contextKey: (beat) => beatContext(beat),
          override: banditBeatOverride(this.learners.bandit, notes),
          disableEscalation: !system2,
          onDecision: (e) => (routerEvent = e),
        });
        decision = await router.decide(plan, POSES);
        decision = await this.stageAnchor(plan, decision);
        decision = this.refine(decision);
        // Auto real motion never replaces a named move's card poses (docs/defaults.md): drop segments on anchored runs
        if (rm === 'auto' && planAnchor(decision.plan) && decision.beats.some((b) => b.segment)) {
          decision = { ...decision, beats: decision.beats.map(({ segment: _s, ...b }) => b) };
        }
        if (routerEvent?.error) this.log(`router: ${routerEvent.error}`);
      }
    } catch (e) {
      throw new HttpError(502, `${mode} director failed: ${(e as Error).message}`);
    }

    if (mode === 'llm' && planAnchor(plan)) decision = await this.stageAnchor(plan, decision);
    // joint-angle coupling (docs/coupling.md): a compile-time setting carried on the decision ('on' / 'off'; absent =
    // COUPLING_DEFAULT, env HUMANOID_COUPLING overrides at compile time). Self-correct and the critic compile with it.
    const coupling = parseCouplingRequest((req as { coupling?: unknown }).coupling);
    if (coupling) decision = { ...decision, coupling };
    // lively idle (docs/pipeline.md): an opt-in idle-layer strength carried on the decision like coupling
    const idle = parseIdleRequest((req as { idle?: unknown }).idle);
    if (idle !== undefined) decision = { ...decision, idle };
    // 100STYLE style-conditioned gait and idle (docs/gait-style.md): absent = the default (idle only); 'off' or an
    // explicit setting is carried on the decision like idle
    const gaitStyle = parseGaitStyleRequest((req as { gaitStyle?: unknown }).gaitStyle);
    if (gaitStyle !== undefined) decision = { ...decision, gaitStyle };

    // 2a. subtree loop (optional, eval: docs/pipeline.md): critique per body subtree -> re-decide the flagged ones -> gate
    let subtree: SubtreeLoopReport | undefined;
    const runSubtree = async () => {
      try {
        const r = await this.subtreeLoop(decision, stOpts!);
        decision = r.decision;
        subtree = r.report;
      } catch (e) {
        this.log(`subtree loop failed: ${(e as Error).message}`);
      }
    };
    if (stOpts?.placement === 'pre_sc') await runSubtree();

    // 2b. visual self-correct (optional; docs/selfcorrect.md): verify the render against the script, correct, re-verify
    let selfCorrect: SelfCorrectReport | undefined;
    const scOpts = parseSelfCorrect(req.selfCorrect);
    // (never on a staged fast-path clip: it has no script, and the module stages every beat whatever is corrected)
    if (scOpts && mode === 'decisions' && decision.plan.script && !staged) {
      try {
        const sc = await this.selfCorrect(decision, { ...scOpts }, scriptMode);
        decision = sc.decision;
        selfCorrect = sc.report;
      } catch (e) {
        this.log(`self-correct failed: ${(e as Error).message}`);
      }
    }

    if (stOpts?.placement === 'post_sc') await runSubtree();

    // 2b'. prompt critic (docs/gen-bench.md "Prompt critic"): the clip against the prompt as a whole -> script edits on
    // the beats it names -> re-decided, kept only when a pairwise check prefers it
    let promptCritic: PromptCriticReport | undefined;
    const pcOpts = parsePromptCritic((req as { promptCritic?: unknown }).promptCritic);
    if (pcOpts && mode === 'decisions' && decision.plan.script && !staged && !decision.timeline) {
      try {
        const pc = await this.promptCritic(decision, pcOpts, scriptMode);
        decision = pc.decision;
        promptCritic = pc.report;
      } catch (e) {
        this.log(`prompt critic failed: ${(e as Error).message}`);
      }
    }

    // 2c. actor-critic loop (optional; docs/critic.md)
    let actorCritic: ActorCriticReport | undefined;
    let criticClip: HumanoidClip | undefined;
    if (acReq && mode === 'decisions' && !decision.timeline) {
      try {
        const ac = await this.actorCritic(decision, acReq);
        decision = ac.decision;
        criticClip = ac.clip;
        actorCritic = ac.report;
      } catch (e) {
        this.log(`actor-critic failed: ${(e as Error).message}`);
      }
    }

    // 3. compile (System 0) and return
    const clip = criticClip ?? compileWithEdits(decision);
    const plannerCost = plan.costUsd ?? 0;
    const clientDecision: SequenceDecision = {
      ...decision,
      latencyMs: decision.latencyMs,
      raw: toClientRaw(decision, { banditOverrides: notes, plannerError }),
    };
    const ts = Date.now();
    const p = this.judgeAndLearn({ mode, system2, plan, decision, clip, tau, plannerCost, ...(staged ? { staged: true } : {}) })
      .catch((e) => this.log(`humanoid judge failed for ${clip.id}: ${(e as Error).stack ?? e}`));
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
    // real motion: also return the same decision compiled without its segments, so the UI can toggle them
    const clipPoses = decision.beats.some((b) => b.segment) ? compileClipDetailed(decision, { noSegments: true }).clip : undefined;
    return { prompt, decision: clientDecision, clip, ts, ...(tau !== undefined ? { tau } : {}), ...(selfCorrect ? { selfCorrect } : {}), ...(promptCritic ? { promptCritic } : {}), ...(clipPoses ? { clipPoses } : {}), ...(actorCritic ? { actorCritic } : {}), ...(subtree ? { subtree } : {}) } as HRunResponse;
  }

  /** The subtree critique -> re-decide loop on a decision (vision critic boards from the shared capturer). */
  async subtreeLoop(decision: SequenceDecision, opts: SubtreeLoopOptions): Promise<{ decision: SequenceDecision; report: SubtreeLoopReport }> {
    const loop = new SubtreeLoop({
      poses: POSES,
      board: (clip: HumanoidClip) => renderedBoard(clip, (c, t, v, size) => this.captureFrames(c, t, v, size)),
      log: (m) => this.log(m),
    });
    const r = await loop.run(decision, opts);
    this.log(`subtree loop "${decision.prompt.slice(0, 40)}": ${r.report.skipped ? `skipped (${r.report.skipped})` : `${r.report.passes.length} passes, ${r.report.accepted} kept, ${r.report.changes.length} changes`}, ${Math.round(r.report.latencyMs)} ms, $${r.report.costUsd.toFixed(4)}`);
    return { decision: r.decision, report: r.report };
  }

  // ---------------- feedback / revise (docs/feedback.md; pure parts in ../humanoid/direct/revise.ts) ----------------

  readonly feedbackSessions = new FeedbackSessions();
  private reviserP?: FeedbackReviser;
  private get reviser(): FeedbackReviser {
    return (this.reviserP ??= new FeedbackReviser({
      poses: POSES,
      ...(this.opts.feedbackCallFn ? { callFn: this.opts.feedbackCallFn } : {}),
      revisers: this.opts.scriptRevisers ?? { fast: new ScriptReviser({ mode: 'fast' }), quality: new ScriptReviser({ mode: 'quality' }) },
      // re-stage a revised script: Decisions API (no script repair, so kept beats stay verbatim), LLM escalation, rules fallback, no bandit
      restage: (plan) => new HumanoidRouter({ primary: this.decisions, escalation: this.llm, fallback: this.rules, tau: this.learners.tau.tau(HUMANOID_TAU_CONTEXT), contextKey: (b) => beatContext(b) }).decide(plan, POSES),
      log: (m) => this.log(m),
      ...(this.anchorer ? { anchor: this.anchorer, writers: this.scriptWriters } : {}),
    }));
  }

  /** Feedback on a version -> a new version (fast path or script reviser), recorded in the session. */
  async revise(body: HReviseRequest): Promise<HRunResponse & { revision: RevisionInfo }> {
    let r: ReturnType<typeof parseReviseRequest>;
    try { r = parseReviseRequest(body); } catch (e) { throw new HttpError(400, (e as Error).message); }
    if (!this.hasKey()) throw new HttpError(503, 'OPENAI_API_KEY is not set on the server, so feedback revisions are unavailable.');
    this.feedbackSessions.ensure(r.sessionId, r.baseVersionId, r.base);
    const baseV = this.feedbackSessions.version(r.sessionId, r.baseVersionId);
    if (!baseV) throw new HttpError(404, `unknown version ${r.baseVersionId} in session ${r.sessionId} (send base)`);
    const known = this.feedbackSessions.history(r.sessionId, r.baseVersionId);
    const history = known.length ? known : r.history ?? [];
    const base = baseV.run.decision;
    let run: HRunResponse;
    let out: Omit<ReviseOutput, 'decision'>;
    if (r.kind === 'reprompt' && !(r.carryFeedback && history.length && base.plan.script)) {
      // edited prompt, nothing to carry over: a fresh run (same character and seed)
      const t0 = performance.now();
      run = await this.run({ prompt: r.prompt!, mode: 'decisions', system2: true, planner: 'script', scriptMode: r.scriptMode, timeline: !!base.timeline, ...(base.plan.userPersonality ? { personality: base.plan.userPersonality } : {}), ...(base.plan.seed !== undefined ? { seed: base.plan.seed } : {}), ...(base.plan.decisionTree ? { decisionTree: 'tree' } : {}), ...(base.coupling ? { coupling: base.coupling } : {}), ...(base.idle === IDLE_LIVELY ? { idle: 'lively' } : {}), ...(base.gaitStyle !== undefined ? { gaitStyle: base.gaitStyle } : {}) } as HRunRequest);
      const ms = performance.now() - t0;
      out = { route: { path: 'reprompt', via: 'prompt', aspect: 'other', knobs: {}, targetBeats: run.decision.beats.map((b) => b.beatIndex), targetSource: 'all', reasons: ['prompt edited: fresh run'], latencyMs: { route: 0, restage: ms, total: ms }, costUsd: (run.decision.costUsd ?? 0) + (run.decision.plan.costUsd ?? 0) }, changes: diffRevision(base, run.decision, run.decision.beats.map(() => null)) };
    } else {
      let o: ReviseOutput;
      try {
        o = base.timeline && r.kind === 'feedback'
          ? await this.reviseTimeline(base, r.feedback, (body as { targetAction?: unknown }).targetAction, r.targetBeats, history, r.scriptMode, r.forcePath)
          : await this.reviser.revise({ base, feedback: r.feedback, userTargets: r.targetBeats, history, scriptMode: r.scriptMode, forcePath: r.forcePath, ...(r.kind === 'reprompt' ? { newPrompt: r.prompt } : {}) });
      } catch (e) {
        throw new HttpError(502, `revise failed: ${(e as Error).message}`);
      }
      let { decision, ...rest } = o;
      out = rest;
      if (r.selfCorrect && decision.plan.script) {
        try {
          const sc = await this.selfCorrect(decision, { ...r.selfCorrect, feedback: r.feedback || undefined, history }, r.scriptMode);
          if (sc.report.bestRound > 0) {
            const sameShape = sc.decision.beats.length === decision.beats.length;
            const untouched = sc.decision.beats.map((b) => b.beatIndex).filter((i) => !o.route.targetBeats.includes(i));
            out = { ...out, changes: diffRevision(base, sc.decision, sameShape ? o.changes.beatMap : undefined, sameShape ? o.changes.untouched : untouched) };
          }
          decision = sc.decision;
          (out as { selfCorrect?: SelfCorrectReport }).selfCorrect = sc.report;
        } catch (e) {
          this.log(`self-correct after revise failed: ${(e as Error).message}`);
        }
      }
      // the user's feedback as another critic (docs/critic.md): actor-critic after the reviser when asked
      let acReport: ActorCriticReport | undefined;
      let acClip: HumanoidClip | undefined;
      const acReq = parseActorCritic((body as { actorCritic?: unknown }).actorCritic);
      if (acReq && decision.plan.script && !decision.timeline) {
        try {
          const ac = await this.actorCritic(decision, { ...acReq, feedback: r.feedback || acReq.feedback });
          decision = ac.decision; acClip = ac.clip; acReport = ac.report;
        } catch (e) { this.log(`actor-critic after revise failed: ${(e as Error).message}`); }
      }
      const clip = acClip ?? compileWithEdits(decision);
      const p = this.judgeAndLearn({ mode: 'decisions', system2: true, plan: decision.plan, decision, clip, plannerCost: 0 })
        .catch((e) => this.log(`humanoid judge failed for ${clip.id}: ${(e as Error).stack ?? e}`));
      this.pending.add(p);
      void p.finally(() => this.pending.delete(p));
      run = { prompt: decision.prompt, decision: { ...decision, raw: decision.raw }, clip, ts: Date.now(), ...(acReport ? { actorCritic: acReport } : {}) };
    }
    const versionId = `v_${run.clip.id}`.slice(0, 80);
    const feedback = r.kind === 'reprompt' ? `✎ ${r.prompt}${r.feedback ? ` — ${r.feedback}` : ''}` : r.feedback;
    const draft: Omit<FeedbackVersion, 'n'> = { id: versionId, parentId: baseV.id, kind: r.kind, feedback, ts: run.ts, run };
    const v = this.feedbackSessions.add(r.sessionId, draft);
    const revision: RevisionInfo = { sessionId: r.sessionId, versionId, parentId: baseV.id, n: v.n, kind: r.kind, feedback, ...(r.targetBeats ? { targetBeats: r.targetBeats } : {}), ...out };
    v.run = { ...run, revision };
    this.log(`revise ${r.sessionId} v${baseV.n}->v${v.n}: ${out.route.path} via ${out.route.via} (${out.route.aspect}) ${Math.round(out.route.latencyMs.total)} ms "${feedback.slice(0, 60)}"`);
    return { ...run, revision };
  }

  // ---------------- visual self-correct (docs/selfcorrect.md; logic in ../humanoid/direct/selfcorrect.ts) ----------------

  get scDir() {
    return `${REPO_ROOT}out/humanoid/selfcorrect`;
  }
  scFramePath(name: string): string | undefined {
    if (!/^[\w-]+$/.test(name)) return undefined;
    const p = `${this.scDir}/${name}.png`;
    return existsSync(p) ? p : undefined;
  }

  /** Frames of a clip in the shared capturer (serialized with the contact sheets). */
  async captureFrames(clip: HumanoidClip, times: number[], view: RenderView, size?: { width: number; height: number }): Promise<Buffer[]> {
    const job = this.captureQueue.then(async () => {
      const cap = await this.getCapturer();
      if (!cap) throw new Error('no capturer (headless Chrome unavailable)');
      return cap.frames(clip, times, { view, ...(size ?? {}) });
    });
    this.captureQueue = job.catch(() => undefined);
    return job;
  }

  private landmarkerP?: Promise<import('../humanoid/imagekeys/mediapipe.js').PoseLandmarker | null>;
  /** Reference level: image model redraws our mannequin in the described pose; hybrid extraction (bins fallback). Cached by text. */
  private async referencePose(description: string, base: Buffer): Promise<{ png: Buffer; joints: Record<JointName, Euler>; costUsd: number; url?: string; cached?: boolean }> {
    const key = createHash('sha1').update(description).digest('hex').slice(0, 16);
    const dir = `${this.scDir}`;
    mkdirSync(dir, { recursive: true });
    const jsonP = `${dir}/ref_${key}.json`, pngP = `${dir}/ref_${key}.png`;
    const url = `/api/humanoid/scframe/ref_${key}.png`;
    if (existsSync(jsonP) && existsSync(pngP)) {
      const j = JSON.parse(readFileSync(jsonP, 'utf8')) as { joints: Record<JointName, Euler> };
      return { png: readFileSync(pngP), joints: j.joints, costUsd: 0, url, cached: true };
    }
    const { generateImage, editPrompt } = await import('../humanoid/imagekeys/images.js');
    const img = await generateImage({ model: process.env.IMAGE_MODEL ?? 'gpt-image-2.5-flare', prompt: editPrompt(description), images: [base], quality: 'low', size: '1024x1536' });
    const ex = await import('../humanoid/imagekeys/extract.js');
    this.landmarkerP ??= import('../humanoid/imagekeys/mediapipe.js').then((m) => m.createPoseLandmarker()).catch((e) => { this.log(`mediapipe unavailable (${(e as Error).message.split('\n')[0]}); bins only`); return null; });
    const mp = await this.landmarkerP;
    const got = mp ? await ex.extractPose('hybrid', img.png, { mp }) : await ex.extractBins(img.png);
    writeFileSync(pngP, img.png);
    writeFileSync(jsonP, JSON.stringify({ description, joints: got.joints, method: got.method, costUsd: img.costUsd + got.costUsd }));
    return { png: img.png, joints: got.joints, costUsd: img.costUsd + got.costUsd, url };
  }

  /** Reference image of a move-card key pose (docs/anchor.md), cached in data/anchor/refs by card + key. */
  async cardReference(card: MoveCard, key: string, base: Buffer): Promise<{ joints: Record<JointName, Euler>; costUsd: number; url?: string; cached?: boolean } | undefined> {
    this.landmarkerP ??= import('../humanoid/imagekeys/mediapipe.js').then((m) => m.createPoseLandmarker()).catch((e) => { this.log(`mediapipe unavailable (${(e as Error).message.split('\n')[0]}); bins only`); return null; });
    const r = await this.cardRefs.get(card, key, async () => base, { landmarker: () => this.landmarkerP! });
    if (!r) return undefined;
    const name = r.pngPath.split('/').pop()!.replace(/\.png$/, '');
    // served via the self-correct frame route (copied next to the frames)
    try { mkdirSync(this.scDir, { recursive: true }); if (!existsSync(`${this.scDir}/${name}.png`)) writeFileSync(`${this.scDir}/${name}.png`, readFileSync(r.pngPath)); } catch { /* no url */ }
    return { joints: r.joints, costUsd: r.costUsd, cached: r.cached, url: `/api/humanoid/scframe/${name}.png` };
  }

  /** Run the verify -> correct loop on a decision (frames from the shared capturer). */
  /** Feedback on a layered-timeline version (docs/timeline.md): one track action (clicked, or named) is edited. */
  private async reviseTimeline(base: SequenceDecision, feedback: string, targetAction: unknown, targetBeats: number[] | undefined, history: string[], mode: ScriptMode, forcePath?: 'fast' | 'llm'): Promise<ReviseOutput> {
    const t0 = performance.now();
    const target = typeof targetAction === 'string' && /^[a-z]{2}\d{1,2}$/.test(targetAction) ? targetAction : undefined;
    const o = await new TimelineReviser({ poses: POSES, ...(this.opts.feedbackCallFn ? { callFn: this.opts.feedbackCallFn } : {}), log: (m) => this.log(m) })
      .revise({ decision: base, feedback, ...(target ? { targetAction: target } : {}), ...(targetBeats ? { targetBeats } : {}), history, mode, ...(forcePath ? { forcePath } : {}) });
    const ms = performance.now() - t0;
    const beatsOf = (ids: string[]) => [...new Set(ids.map((id) => o.decision.timeline!.actions.find((a) => a.id === id)?.beat).filter((b): b is number => b !== undefined))].sort((a, b) => a - b);
    const targets = beatsOf(o.changed.length ? o.changed : o.targets);
    const same = o.decision.beats.length === base.beats.length;
    const untouched = o.decision.beats.map((b) => b.beatIndex).filter((i) => !targets.includes(i));
    return {
      decision: o.decision,
      route: { path: o.path, via: o.path === 'fast' ? 'keywords' : 'decisions', aspect: 'other', knobs: {}, targetBeats: targets, targetSource: target ? 'user' : 'decisions', reasons: [`timeline ${o.path}: ${o.targets.length ? o.targets.join(', ') : 'whole clip'}${o.applied.length ? ` (${o.applied.join('; ')})` : ''}${o.path === 'llm' ? `; re-decided ${o.changed.join(', ') || 'nothing'}` : ''}`], latencyMs: { route: 0, restage: ms, total: ms }, costUsd: o.costUsd },
      changes: diffRevision(base, o.decision, same ? o.decision.beats.map((b) => b.beatIndex) : undefined, same ? untouched : []),
      ...(o.applied.length ? { applied: o.applied } : {}),
    };
  }

  async selfCorrect(decision: SequenceDecision, opts: SelfCorrectOptions, scriptMode: ScriptMode = 'fast'): Promise<{ decision: SequenceDecision; report: SelfCorrectReport }> {
    mkdirSync(this.scDir, { recursive: true });
    if (decision.timeline) {
      // layered timeline: verify each track action at its key time, re-pick failing ones (docs/timeline.md)
      return new TimelineSelfCorrector({
        frames: (clip, times, view) => this.captureFrames(clip, times, view),
        saveFrame: (name, png) => { try { writeFileSync(`${this.scDir}/${name}.png`, png); return `/api/humanoid/scframe/${name}.png`; } catch { return undefined; } },
        ...(this.opts.feedbackCallFn ? { callFn: this.opts.feedbackCallFn } : {}),
        log: (m) => this.log(m),
      }).run(decision, { ...(opts.feedback ? { feedback: opts.feedback } : {}) });
    }
    const sc = new SelfCorrector({
      poses: POSES,
      frames: (clip, times, view) => this.captureFrames(clip, times, view),
      sheet: (clip) => this.contactSheet(clip),
      reviser: this.opts.scriptRevisers?.[scriptMode] ?? new ScriptReviser({ mode: scriptMode }),
      restage: (plan) => new HumanoidRouter({ primary: this.decisions, escalation: this.llm, fallback: this.rules, tau: this.learners.tau.tau(HUMANOID_TAU_CONTEXT), contextKey: (b) => beatContext(b) }).decide(plan, POSES),
      reference: (desc, base) => this.referencePose(desc, base),
      cardReference: (card, key, base) => this.cardReference(card, key, base),
      saveFrame: (name, png) => {
        try { writeFileSync(`${this.scDir}/${name}.png`, png); return `/api/humanoid/scframe/${name}.png`; } catch { return undefined; }
      },
      ...(this.opts.feedbackCallFn ? { callFn: this.opts.feedbackCallFn } : {}),
      log: (m) => this.log(m),
    });
    const t0 = performance.now();
    const r = await sc.run(decision, opts);
    this.log(`self-correct "${decision.prompt.slice(0, 40)}": ${r.report.initialScore.toFixed(2)} -> ${r.report.finalScore.toFixed(2)} in ${r.report.rounds.length - 1} rounds (${r.report.stopReason}), ${Math.round(performance.now() - t0)} ms, $${r.report.costUsd.toFixed(4)}`);
    return { decision: r.decision, report: r.report };
  }

  /** The prompt critic on a decision (docs/gen-bench.md "Prompt critic"): frames from the shared capturer. */
  async promptCritic(decision: SequenceDecision, opts: PromptCriticOptions, scriptMode: ScriptMode = 'fast'): Promise<{ decision: SequenceDecision; report: PromptCriticReport }> {
    const pc = new PromptCritic(this.promptCriticDeps(scriptMode));
    const r = await pc.run(decision, opts);
    const last = r.report.rounds[r.report.rounds.length - 1];
    this.log(`prompt critic "${decision.prompt.slice(0, 40)}": ${r.report.rounds.map((x) => x.outcome).join(', ')}${last?.check ? ` (check ${last.check.orders.join('/')})` : ''}, ${Math.round(r.report.latencyMs)} ms, $${r.report.costUsd.toFixed(4)}`);
    return { decision: r.decision, report: r.report };
  }

  /** The prompt critic's dependencies (the shared capturer, the run's script director and reviser). */
  promptCriticDeps(scriptMode: ScriptMode = 'fast'): PromptCriticDeps {
    return {
      sheet: (clip) => this.contactSheet(clip),
      frames: (clip, times, view) => this.captureFrames(clip, times, view),
      reviser: this.opts.scriptRevisers?.[scriptMode] ?? new ScriptReviser({ mode: scriptMode }),
      // the generation's own director for script plans (no real-motion segments on the re-decided beats)
      restage: (plan) => new HumanoidRouter({ primary: this.scriptDirectors[scriptMode], escalation: this.llm, fallback: this.rules, tau: this.learners.tau.tau(HUMANOID_TAU_CONTEXT), contextKey: (b) => beatContext(b) }).decide(plan, POSES),
      compile: (d) => compileWithEdits(d),
      log: (m) => this.log(m),
    };
  }

  /** POST /api/humanoid/selfcorrect: verify -> correct a version (optionally with feedback) -> a new version. */
  async selfCorrectVersion(body: { sessionId?: string; baseVersionId?: string; base?: unknown; feedback?: string; history?: string[]; rounds?: number; allowReference?: boolean; scriptMode?: ScriptMode }): Promise<HRunResponse & { revision: RevisionInfo }> {
    let r: ReturnType<typeof parseReviseRequest>;
    try { r = parseReviseRequest({ ...body, feedback: body?.feedback || 'self-correct' }); } catch (e) { throw new HttpError(400, (e as Error).message); }
    if (!this.hasKey()) throw new HttpError(503, 'OPENAI_API_KEY is not set on the server, so self-correct is unavailable.');
    this.feedbackSessions.ensure(r.sessionId, r.baseVersionId, r.base);
    const baseV = this.feedbackSessions.version(r.sessionId, r.baseVersionId);
    if (!baseV) throw new HttpError(404, `unknown version ${r.baseVersionId} in session ${r.sessionId} (send base)`);
    const base = baseV.run.decision;
    if (!base.plan.script) throw new HttpError(400, 'self-correct needs a director\'s script (planner "script")');
    const userFb = typeof body.feedback === 'string' && body.feedback.trim() ? body.feedback.trim().slice(0, 400) : undefined;
    const known = this.feedbackSessions.history(r.sessionId, r.baseVersionId);
    const t0 = performance.now();
    const sc = await this.selfCorrect(base, { ...(parseSelfCorrect({ rounds: body.rounds, allowReference: body.allowReference }) ?? {}), feedback: userFb, history: known.length ? known : r.history }, r.scriptMode);
    const decision = sc.decision;
    const clip = compileWithEdits(decision);
    const ms = performance.now() - t0;
    const p = this.judgeAndLearn({ mode: 'decisions', system2: true, plan: decision.plan, decision, clip, plannerCost: 0 }).catch((e) => this.log(`humanoid judge failed for ${clip.id}: ${(e as Error).stack ?? e}`));
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
    const run: HRunResponse = { prompt: decision.prompt, decision, clip, ts: Date.now() };
    const versionId = `v_${clip.id}`.slice(0, 80);
    const feedback = userFb ? `⟳ ${userFb}` : '⟳ self-correct';
    const changed = sc.decision.beats.map((b) => b.beatIndex).filter((i) => (base.beats.find((x) => x.beatIndex === i) ? JSON.stringify(base.beats.find((x) => x.beatIndex === i)) !== JSON.stringify(sc.decision.beats.find((x) => x.beatIndex === i)) : true));
    const untouched = decision.beats.map((b) => b.beatIndex).filter((i) => !changed.includes(i));
    const changes = diffRevision(base, decision, decision.beats.length === base.beats.length ? decision.beats.map((b) => b.beatIndex) : undefined, untouched);
    const route = { path: 'selfcorrect' as const, via: 'decisions' as const, aspect: 'other' as const, knobs: {}, targetBeats: changed, targetSource: 'decisions' as const, reasons: [`self-correct: ${sc.report.initialScore.toFixed(2)} -> ${sc.report.finalScore.toFixed(2)} (${sc.report.stopReason})`], latencyMs: { route: 0, restage: ms, total: ms }, costUsd: sc.report.costUsd };
    const v = this.feedbackSessions.add(r.sessionId, { id: versionId, parentId: baseV.id, kind: 'feedback', feedback, ts: run.ts, run });
    const revision: RevisionInfo = { sessionId: r.sessionId, versionId, parentId: baseV.id, n: v.n, kind: 'feedback', feedback, route, changes, selfCorrect: sc.report };
    v.run = { ...run, revision };
    return { ...run, revision };
  }

  // ---------------- actor-critic (docs/critic.md; logic in ../humanoid/critic/) ----------------

  readonly criticStore = new CriticStore();
  /** Apply the stored refinement of an anchored move (learned by earlier actor-critic runs). CRITIC_REFINE=0 = off. */
  refine(decision: SequenceDecision): SequenceDecision {
    if (process.env.CRITIC_REFINE === '0') return decision;
    const a = planAnchor(decision.plan);
    if (!a) return decision;
    const r = applyRefinement(decision, this.criticStore.refinement(a.card.id));
    if (r.applied.length) this.log(`critic refinement ${a.card.id}: ${r.applied.join(', ')}`);
    return r.decision;
  }

  /** Run the actor-critic loop on a decision (frames from the shared capturer). */
  async actorCritic(decision: SequenceDecision, req: ActorCriticRequest): Promise<{ decision: SequenceDecision; clip: HumanoidClip; report: ActorCriticReport }> {
    mkdirSync(this.scDir, { recursive: true });
    const ac = new ActorCritic({
      frames: (clip, times, view, size) => this.captureFrames(clip, times, view, size),
      library: this.opts.motionLibrary !== undefined ? this.opts.motionLibrary : loadMotionLibrary(),
      store: this.criticStore,
      saveFrame: (name, png) => { try { writeFileSync(`${this.scDir}/${name}.png`, png); return `/api/humanoid/scframe/${name}.png`; } catch { return undefined; } },
      log: (m) => this.log(m),
    });
    const r = await ac.run(decision, { mode: req.mode ?? 'fast', ...(req.rounds ? { rounds: req.rounds } : {}), ...(req.budgetMs ? { budgetMs: req.budgetMs } : {}), learn: req.learn !== false, ...(req.feedback ? { feedback: req.feedback } : {}) });
    this.log(`actor-critic (${r.report.mode}) "${decision.prompt.slice(0, 40)}": ${r.report.initial.ensemble.toFixed(3)} -> ${r.report.final.ensemble.toFixed(3)}, ${r.report.accepted.length} accepted, ${Math.round(r.report.latencyMs)} ms, $${r.report.costUsd.toFixed(4)} (${r.report.stopReason})`);
    return r;
  }

  /** POST /api/humanoid/critic: the actor-critic loop on a version (feedback text = the user critic) -> a new version. */
  async criticVersion(body: { sessionId?: string; baseVersionId?: string; base?: unknown; feedback?: string; history?: string[]; mode?: 'fast' | 'quality'; rounds?: number; scriptMode?: ScriptMode }): Promise<HRunResponse & { revision: RevisionInfo }> {
    let r: ReturnType<typeof parseReviseRequest>;
    try { r = parseReviseRequest({ ...body, feedback: body?.feedback || 'actor-critic' }); } catch (e) { throw new HttpError(400, (e as Error).message); }
    if (!this.hasKey()) throw new HttpError(503, 'OPENAI_API_KEY is not set on the server, so the actor-critic loop is unavailable.');
    this.feedbackSessions.ensure(r.sessionId, r.baseVersionId, r.base);
    const baseV = this.feedbackSessions.version(r.sessionId, r.baseVersionId);
    if (!baseV) throw new HttpError(404, `unknown version ${r.baseVersionId} in session ${r.sessionId} (send base)`);
    const base = baseV.run.decision;
    if (base.timeline) throw new HttpError(400, 'the actor-critic loop works on beat scripts (not layered timelines)');
    const userFb = typeof body.feedback === 'string' && body.feedback.trim() ? body.feedback.trim().slice(0, 400) : undefined;
    const t0 = performance.now();
    const ac = await this.actorCritic(base, { mode: body.mode === 'quality' ? 'quality' : 'fast', ...(body.rounds ? { rounds: Math.max(1, Math.min(5, Math.round(body.rounds))) } : {}), ...(userFb ? { feedback: userFb } : {}) });
    const decision = ac.decision, clip = ac.clip;
    const ms = performance.now() - t0;
    const p = this.judgeAndLearn({ mode: 'decisions', system2: true, plan: decision.plan, decision, clip, plannerCost: 0 }).catch((e) => this.log(`humanoid judge failed for ${clip.id}: ${(e as Error).stack ?? e}`));
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
    const run: HRunResponse = { prompt: decision.prompt, decision, clip, ts: Date.now(), actorCritic: ac.report };
    const versionId = `v_${clip.id}`.slice(0, 80);
    const feedback = userFb ? `◎ ${userFb}` : `◎ actor-critic (${ac.report.mode})`;
    const changed = decision.beats.map((b) => b.beatIndex).filter((i) => JSON.stringify(base.beats.find((x) => x.beatIndex === i)) !== JSON.stringify(decision.beats.find((x) => x.beatIndex === i)));
    const untouched = decision.beats.map((b) => b.beatIndex).filter((i) => !changed.includes(i));
    const changes = diffRevision(base, decision, decision.beats.length === base.beats.length ? decision.beats.map((b) => b.beatIndex) : undefined, untouched);
    const route = { path: 'selfcorrect' as const, via: 'decisions' as const, aspect: 'other' as const, knobs: {}, targetBeats: changed, targetSource: 'decisions' as const, reasons: [`actor-critic ${ac.report.mode}: ${ac.report.initial.ensemble.toFixed(2)} -> ${ac.report.final.ensemble.toFixed(2)}, ${ac.report.accepted.length} edits (${ac.report.stopReason})`], latencyMs: { route: 0, restage: ms, total: ms }, costUsd: ac.report.costUsd };
    const v = this.feedbackSessions.add(r.sessionId, { id: versionId, parentId: baseV.id, kind: 'feedback', feedback, ts: run.ts, run });
    const revision: RevisionInfo = { sessionId: r.sessionId, versionId, parentId: baseV.id, n: v.n, kind: 'feedback', feedback, route, changes };
    v.run = { ...run, revision };
    return { ...run, revision };
  }

  /** GET /api/humanoid/session/<id>: the server's version history. */
  session(id: string): { sessionId: string; versions: FeedbackVersion[] } {
    const s = this.feedbackSessions.get(id);
    if (!s) throw new HttpError(404, `no session ${id}`);
    return { sessionId: s.id, versions: s.versions };
  }

  /**
   * POST /api/humanoid/accept: the user keeps a revised version -> the pose picks it changed vs its parent get a
   * reward-1 bandit update (the same contexts the judge updates). Only changed poses: a kept beat is no new evidence.
   */
  accept(body: { sessionId?: string; versionId?: string }): { updated: number } {
    const v = typeof body?.sessionId === 'string' && typeof body.versionId === 'string' ? this.feedbackSessions.version(body.sessionId, body.versionId) : undefined;
    if (!v) throw new HttpError(404, 'unknown session/version');
    const parent = v.parentId ? this.feedbackSessions.version(body.sessionId!, v.parentId) : undefined;
    if (!parent || v.accepted) return { updated: 0 };
    const rev = (v.run as { revision?: RevisionInfo }).revision;
    const picks = changedPosePicks(parent.run.decision, v.run.decision, rev?.changes.beatMap);
    for (const p of picks) {
      const beat = v.run.decision.plan.beats.find((b) => b.index === p.beat);
      if (beat) this.learners.bandit.update(beatPartContext(beat, p.part), p.pose, 1);
    }
    v.accepted = true;
    if (picks.length) this.scheduleSave();
    return { updated: picks.length };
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

  /** Move card + one key-moment frame per anchored beat for the judge's reference-aware check (docs/anchor.md). */
  private async anchorJudgeInputs(decision: SequenceDecision, clip: HumanoidClip, online: boolean): Promise<{ moveCard?: MoveCard; keyFrames?: { key: string; png: Buffer }[] }> {
    const anchor = planAnchor(decision.plan);
    if (!anchor || !online) return {};
    const beats = decision.beats.filter((b) => anchor.beats[b.beatIndex]?.key).slice(0, 6);
    if (!beats.length) return { moveCard: anchor.card };
    try {
      const m = keyMoments(clip, beats);
      const pngs = await this.captureFrames(clip, beats.map((b) => m.get(b.beatIndex)![0]), 'front34', { width: 360, height: 432 });
      return { moveCard: anchor.card, keyFrames: beats.map((b, k) => ({ key: anchor.beats[b.beatIndex].key!, png: pngs[k] })).filter((f) => f.png) };
    } catch {
      return { moveCard: anchor.card };
    }
  }

  private async judgeAndLearn(r: { mode: RunMode; system2: boolean; plan: BeatPlan; decision: SequenceDecision; clip: HumanoidClip; tau?: number; plannerCost: number; staged?: boolean }): Promise<HumanoidJudgeDetail> {
    const { mode, system2, decision, clip } = r;
    const trace = sampleTrace(clip, recommendedSampleCount(clip));
    const online = this.hasKey() && !this.opts.offlineJudge;
    const sheetPng = online ? await this.contactSheet(clip) : undefined;
    // Tier 3 (HUMANOID_TIER3 full | luna | off; not part of the combined reward): per-beat credit + the UI's critique
    const t3 = tier3Mode();
    const t3opts = tier3ModeOptions(t3);
    const result = await judgeHumanoid(
      { clip, trace, decision, sheetPng, poseLibrary: POSE_LIBRARY, ...(await this.anchorJudgeInputs(decision, clip, online)) },
      { tier2: online, tier3: online && system2 && t3 !== 'off', tier3Credit: tier3ModeCredit(t3), ...(t3opts ? { tier3Options: t3opts } : {}) },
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
    // HUMAN_REWARD=1 + a reward model fit on >= 30 ratings: blend the human-aligned reward in (docs/ratings.md); else a no-op
    // (a staged fast-path clip: no beat's pose picks were rendered, the module staged every beat, so neither the
    // bandit nor tau learns from it; the judge still runs, scores and reports it)
    if (!r.staged) updateBanditFromJudge(this.learners.bandit, decision, humanRewardPerBeat(result, clip, trace, process.env, (c, t) => judgeRealism(c, t)) ?? result.perBeat);
    const raw = toClientRaw(decision);
    if (mode === 'decisions' && r.tau !== undefined && !r.staged) {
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

    this.broadcast('hjudge', { clipId: clip.id, judge: { ...toClientJudge(result, sheetUrl), ...(result.moveReference ? { moveReference: result.moveReference } : {}) } });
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
