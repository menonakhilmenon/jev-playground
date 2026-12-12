// The Motion Arbiter service: decide -> plan (sync, returned to the client), then judge -> learn -> stream (async).
//
// Metrics separation: the live MetricsTracker only sees *decisions-mode* runs (the System 1 + learner loop the
// dashboard charts are about). Rules / LLM-only runs feed the /api/compare table, the latency KPIs ("rules",
// "llm_only") and the cumulative cost. Fast-forward runs an offline simulation with its own bandit/tau; while it runs
// the stream carries the simulation's metrics (with `fastForward` progress), and the live learners and live metrics are
// never touched. The next live judge event switches the stream back to live metrics.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Decision, DecisionProvider, RecipeMeta, RunRecord, Scene } from '../types.js';
import type { JudgeMessage, MetricsSnapshot as ApiMetrics, RunMode, RunRequest, RunResponse, CompareResponse } from '../app/api.js';
import { CATALOG, catalogMeta, compilePlan, getRecipe, renderContactSheet, sampleTrace } from '../engine/index.js';
import { DecisionsApiProvider, LlmProvider, Router, RulesProvider, type RouterEvent } from '../decide/index.js';
import { judge, type JudgeResultDetail } from '../judge/index.js';
import { MetricsTracker } from '../learn/metrics.js';
import { createSimulation } from '../learn/simulate.js';
import { banditOverrideFn, updateBanditFromRun } from './override.js';
import { buildRunEvent, demoScenes } from './targets.js';
import { compareRows, ModeStats, simToApiMetrics, toApiMetrics, type BenchFile } from './metrics.js';
import { loadLearners, saveLearners, type Learners } from './state.js';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface ServiceOptions {
  statePath?: string;          // default out/state.json
  benchPath?: string;          // default out/bench-results.json
  hasApiKey?: () => boolean;   // default: !!process.env.OPENAI_API_KEY
  /** Override providers (tests). */
  decisions?: DecisionProvider;
  llm?: DecisionProvider;
  /** Disable live judge tiers 2/3 regardless of key (tests). */
  offlineJudge?: boolean;
  ffDelayMs?: number;          // delay between fast-forward batches, default 120
  ffBatch?: number;            // steps per streamed update, default 10
  log?: (msg: string) => void;
}

export type Broadcast = (event: 'judge' | 'metrics', data: unknown) => void;

const categoryOf = (r: string) => getRecipe(r)?.category;

/** Repo root (paths default relative to it, not the cwd). */
export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export class ArbiterService {
  readonly scenes: Scene[];
  readonly catalog: RecipeMeta[] = catalogMeta(CATALOG);
  readonly learners: Learners;
  readonly live = new MetricsTracker({ categoryOf });
  readonly modeStats: Record<RunMode, ModeStats> = { decisions: new ModeStats(), rules: new ModeStats(), llm: new ModeStats() };
  cumulativeCostUsd = 0;
  private seq = 0;
  private ff = { running: false, done: 0, total: 0, seed: 7 };
  private saveTimer?: NodeJS.Timeout;
  private readonly decisions: DecisionProvider;
  private readonly llm: DecisionProvider;
  private readonly rules = new RulesProvider();
  private readonly pending = new Set<Promise<unknown>>();
  private broadcast: Broadcast = () => {};

  constructor(readonly opts: ServiceOptions = {}) {
    this.scenes = demoScenes();
    this.learners = loadLearners(this.statePath, this.log);
    if (this.learners.loadedFrom) this.log(`loaded learner state from ${this.learners.loadedFrom} (${this.learners.bandit.contexts().length} bandit contexts)`);
    const cacheSize = process.env.DECISIONS_CACHE === '1' ? 500 : 0; // off by default so latency numbers are honest
    this.decisions = opts.decisions ?? new DecisionsApiProvider({ cacheSize });
    this.llm = opts.llm ?? new LlmProvider();
  }

  get statePath() {
    return this.opts.statePath ?? `${REPO_ROOT}out/state.json`;
  }
  private get log() {
    return this.opts.log ?? ((m: string) => console.log(`[server] ${m}`));
  }
  private hasKey() {
    return this.opts.hasApiKey ? this.opts.hasApiKey() : !!process.env.OPENAI_API_KEY;
  }

  onBroadcast(fn: Broadcast) {
    this.broadcast = fn;
  }

  // ---------------- run ----------------

  async run(req: RunRequest): Promise<RunResponse> {
    const mode = req?.mode;
    if (mode !== 'decisions' && mode !== 'rules' && mode !== 'llm') throw new HttpError(400, `mode must be decisions|rules|llm (got ${JSON.stringify(mode)})`);
    const scene = this.scenes.find((s) => s.id === req.sceneId);
    if (!scene) throw new HttpError(404, `unknown sceneId ${JSON.stringify(req.sceneId)}; GET /api/scenes for valid ids`);
    if (mode !== 'rules' && !this.hasKey()) {
      throw new HttpError(503, `OPENAI_API_KEY is not set on the server, so mode "${mode}" is unavailable. Set it and restart, or use mode "rules".`);
    }
    const system2 = req.system2 !== false;
    const event = buildRunEvent(scene, req, this.seq++);

    let routerEvent: RouterEvent | undefined;
    let tau: number | undefined;
    let decision: Decision;
    try {
      if (mode === 'rules') decision = await this.rules.decide(scene, event, this.catalog);
      else if (mode === 'llm') decision = await this.llm.decide(scene, event, this.catalog);
      else {
        tau = this.learners.tau.tau(event.kind);
        const router = new Router({
          primary: this.decisions,
          escalation: this.llm,
          fallback: this.rules,
          tau,
          contextKey: (_s, e) => e.kind, // tau context = event kind (bandit contexts are per element)
          override: banditOverrideFn(this.learners.bandit),
          disableEscalation: !system2,
          onDecision: (e) => (routerEvent = e),
        });
        decision = await router.decide(scene, event, this.catalog);
        if (routerEvent?.error) this.log(`router: ${routerEvent.error}`);
      }
    } catch (e) {
      throw new HttpError(502, `${mode} provider failed: ${(e as Error).message}`);
    }

    const plan = compilePlan(scene, event, decision);
    const record: RunRecord = { scene, event, decision, plan, ts: Date.now() };
    this.modeStats[mode].addDecision(decision.latencyMs, decision.costUsd);
    this.cumulativeCostUsd += decision.costUsd ?? 0;

    const primaryConfidence = routerEvent?.primary?.confidence ?? decision.confidence;
    const p = this.judgeAndLearn(record, mode, system2, { tau, primaryConfidence })
      .catch((e) => this.log(`judge failed for ${plan.id}: ${(e as Error).stack ?? e}`));
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));

    return { ...record, decision: { ...decision, raw: slimRaw(decision.raw) }, ...(tau !== undefined ? { tau } : {}) };
  }

  /** Wait for background judging (tests / shutdown). */
  async drain(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  private async judgeAndLearn(
    record: RunRecord,
    mode: RunMode,
    system2: boolean,
    ctx: { tau?: number; primaryConfidence: number },
  ): Promise<JudgeResultDetail> {
    const { scene, event, decision, plan } = record;
    const trace = sampleTrace(scene, plan, 9);
    const online = this.hasKey() && !this.opts.offlineJudge;
    let sheet: Buffer | undefined;
    if (online) {
      try {
        sheet = await renderContactSheet(scene, plan);
      } catch (e) {
        this.log(`contact sheet failed: ${(e as Error).message}`);
      }
    }
    const result = await judge(scene, event, plan, trace, sheet, { tier2: online && !!sheet, tier3: online && system2 });
    for (const err of result.errors) this.log(`judge ${err.tier}: ${err.message}`);

    // learn
    updateBanditFromRun(this.learners.bandit, scene, event, decision, result.reward);
    if (mode === 'decisions' && ctx.tau !== undefined) {
      this.learners.tau.record({
        contextKey: event.kind,
        confidence: ctx.primaryConfidence,
        escalated: !!decision.escalated,
        reward: result.reward,
      });
      this.learners.tauSeries.push(ctx.tau);
      if (this.learners.tauSeries.length > 300) this.learners.tauSeries.shift();
    }
    this.scheduleSave();

    // metrics
    this.cumulativeCostUsd += result.costUsd;
    this.modeStats[mode].addReward(result.reward);
    const judged: RunRecord = { ...record, judge: result };
    if (mode === 'decisions') this.live.add(judged);

    const msg: JudgeMessage = { planId: plan.id, judge: slimJudge(result) };
    this.broadcast('judge', msg);
    this.broadcast('metrics', this.metrics());
    return result;
  }

  // ---------------- metrics / compare ----------------

  metrics(): ApiMetrics {
    const latency: Record<string, { p50: number; p95: number }> = {};
    const r = this.modeStats.rules.latencyStat();
    if (r) latency.rules = r;
    const l = this.modeStats.llm.latencyStat();
    if (l) latency.llm_only = l;
    return toApiMetrics(this.live.snapshot(), this.live.series(), {
      tauSeries: this.learners.tauSeries.length ? this.learners.tauSeries : [this.learners.tau.opts.initialTau],
      cumulativeCostUsd: this.cumulativeCostUsd,
      latency,
    });
  }

  compare(): CompareResponse {
    return { rows: compareRows(this.modeStats, this.readBench()) };
  }

  private readBench(): BenchFile | undefined {
    const p = this.opts.benchPath ?? `${REPO_ROOT}out/bench-results.json`;
    if (!existsSync(p)) return undefined;
    try {
      return JSON.parse(readFileSync(p, 'utf8')) as BenchFile;
    } catch {
      return undefined;
    }
  }

  // ---------------- fast-forward (offline simulation, no API calls) ----------------

  fastForward(steps: number): { started: boolean; running: boolean; total: number } {
    const n = Math.max(1, Math.min(5000, Math.floor(Number(steps) || 200)));
    if (this.ff.running) return { started: false, running: true, total: this.ff.total };
    this.ff = { running: true, done: 0, total: n, seed: this.ff.seed + 1 };
    const p = this.runSimulation(n, this.ff.seed).catch((e) => {
      this.ff.running = false;
      this.log(`fast-forward failed: ${(e as Error).message}`);
    });
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
    return { started: true, running: true, total: n };
  }

  private async runSimulation(total: number, seed: number) {
    const sim = createSimulation({ steps: total, seed });
    const batch = this.opts.ffBatch ?? 10;
    const delay = this.opts.ffDelayMs ?? 120;
    const tauSeries: number[] = [];
    const initTau = sim.tau.opts.initialTau;
    const meanTau = () => {
      const t = Object.values(sim.tau.taus());
      return t.length ? t.reduce((a, b) => a + b, 0) / t.length : initTau;
    };
    this.broadcast('metrics', simToApiMetrics([], [initTau], { done: 0, total, running: true }));
    while (!sim.done()) {
      for (let i = 0; i < batch && !sim.done(); i++) {
        sim.step();
        tauSeries.push(meanTau());
      }
      this.ff.done = sim.steps.length;
      const running = !sim.done();
      this.broadcast('metrics', simToApiMetrics(sim.steps, tauSeries, { done: sim.steps.length, total, running }));
      if (running) await sleep(delay);
    }
    this.ff.running = false;
    const s = sim.summary();
    this.log(
      `fast-forward done: ${s.steps} steps, reward ${s.first50Reward.toFixed(2)} -> ${s.last50Reward.toFixed(2)} ` +
        `(prior-only ${s.first50Baseline.toFixed(2)} -> ${s.last50Baseline.toFixed(2)}), escalation ${s.escalationRateFirst50.toFixed(2)} -> ${s.escalationRateLast50.toFixed(2)}`,
    );
  }

  // ---------------- persistence ----------------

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
      this.log(`could not save state: ${(e as Error).message}`);
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Drop bulky raw API payloads from what we send to the browser (keep small diagnostic fields). */
export function slimRaw(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const { response: _r, escalation: _e, ...rest } = raw as Record<string, unknown>;
  if (rest.primary && typeof rest.primary === 'object') {
    const { raw: _pr, ...p } = rest.primary as Record<string, unknown>;
    rest.primary = p;
  }
  return rest;
}

/** JudgeResult for the stream: drop the tier 2 raw run but keep everything the dashboard renders. */
export function slimJudge(j: JudgeResultDetail): JudgeResultDetail {
  const { tier2Run: _t, ...rest } = j;
  return rest as JudgeResultDetail;
}

