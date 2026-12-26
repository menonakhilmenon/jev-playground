// Pure pieces of the humanoid server (no I/O): bandit context keys and per-beat override, the decision.raw shape the
// page reads, judge slimming for SSE, live metrics and the compare table. Contract: src/app/humanoid/api.ts.
import type { OptionProb } from '../types.js';
import type { HCompareRow, HJudge, HMetrics, LatencyStat, PerBeatScore, RunMode } from '../app/humanoid/api.js';
import { BODY_PARTS, type Beat, type BeatDecision, type BodyPart, type SequenceDecision } from '../humanoid/types.js';
import type { BeatOverrideFn, HumanoidRouterRaw } from '../humanoid/direct/router.js';
import type { RepairLog } from '../humanoid/direct/script-decide.js';
import { questionName } from '../humanoid/direct/options.js';
import { promptCriticOn } from '../humanoid/direct/prompt-critic-switch.js';
import type { GoldScore } from '../humanoid/direct/gold.js';
import type { HumanoidJudgeDetail } from '../humanoid/judge/index.js';
import type { RecipeBandit } from '../learn/bandit.js';
import { percentile } from '../learn/metrics.js';

// ---------------- bandit contexts ----------------

/** Words skipped when looking for a beat's verb (adverbs, fillers, articles). */
const SKIP = new Set(['a', 'an', 'the', 'and', 'then', 'to', 'up', 'down', 'just', 'very', 'really', 'still', 'also', 'again', 'both', 'take', 'takes', 'do', 'does', 'make', 'makes', 'give', 'gives', 'get', 'gets', 'start', 'starts', 'begin', 'begins', 'try', 'tries']);

/**
 * The beat's action verb, crudely stemmed: first word of the phrase that is not an -ly adverb or filler, with a
 * trailing third-person "s"/"es" dropped ("waves hello" -> "wave", "slowly bows" -> "bow", "crouches" -> "crouch").
 */
export function beatVerb(phrase: string): string {
  const words = phrase.toLowerCase().match(/[a-z]+/g) ?? [];
  const w = words.find((x) => !SKIP.has(x) && !(x.length > 4 && x.endsWith('ly'))) ?? words[0] ?? 'none';
  if (/(ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/**
 * Bandit context for one body part of one beat: `${emotion ?? 'neutral'}|${part}|${verb}`.
 * Emotion and verb carry most of what decides a pose (a "tired" "slump" vs an "excited" "jump"); the part keeps arms
 * independent. Coarse on purpose so contexts recur across prompts and the bandit gets enough observations.
 */
export function beatPartContext(beat: Pick<Beat, 'phrase' | 'emotion'>, part: BodyPart): string {
  return `${beat.emotion ?? 'neutral'}|${part}|${beatVerb(beat.phrase)}`;
}

/** Router context key per beat (logged in raw.ctxKeys): `${emotion ?? 'neutral'}|${verb}`. */
export function beatContext(beat: Pick<Beat, 'phrase' | 'emotion'>): string {
  return `${beat.emotion ?? 'neutral'}|${beatVerb(beat.phrase)}`;
}

/** Tau context: one global threshold for humanoid beats (per-verb contexts would rarely reach TauTuner.minSamples). */
export const HUMANOID_TAU_CONTEXT = 'humanoid_beat';

export interface BeatOverrideNote { beat: number; part: BodyPart; ctx: string; from: string; to: string }

/**
 * Router override hook: for each body part of a beat, the System 1 distribution `b{i}__{part}` is the prior and the
 * bandit re-ranks it. Beats without a real distribution (rules, LLM picks have one option at p=1) are left alone.
 * Returns a new BeatDecision when any part changed; notes are appended to `notes`.
 */
export function banditBeatOverride(bandit: RecipeBandit, notes: BeatOverrideNote[] = [], opts: { greedy?: boolean } = {}): BeatOverrideFn {
  return (ctx, decision) => {
    let out: BeatDecision | undefined;
    for (const part of BODY_PARTS) {
      if (decision.active?.[part] === false) continue; // masked out: the pick is not rendered
      const prior: OptionProb[] | undefined = decision.probabilities[questionName(decision.beatIndex, part)];
      if (!prior || prior.length < 2) continue;
      const key = beatPartContext(ctx.beat, part);
      const res = bandit.choose(key, prior, { greedy: opts.greedy });
      if (res.value !== decision.poses[part]) {
        out ??= { ...decision, poses: { ...decision.poses } };
        notes.push({ beat: decision.beatIndex, part, ctx: key, from: decision.poses[part], to: res.value });
        out.poses[part] = res.value;
      }
    }
    return out;
  };
}

/** Judge -> bandit: one update per (beat, part) with that beat's per-beat score. Returns the number of updates. */
export function updateBanditFromJudge(bandit: RecipeBandit, decision: SequenceDecision, perBeat: { beat: number; score: number }[]): number {
  let n = 0;
  for (const b of decision.beats) {
    const score = perBeat.find((p) => p.beat === b.beatIndex)?.score;
    const beat = decision.plan.beats.find((x) => x.index === b.beatIndex);
    if (score === undefined || !beat) continue;
    for (const part of BODY_PARTS) {
      if (b.active?.[part] === false) continue; // masked-out picks were not rendered, so the judge did not see them
      bandit.update(beatPartContext(beat, part), b.poses[part], score);
      n++;
    }
  }
  return n;
}

// ---------------- decision.raw for the page ----------------

export interface PrimaryBeatView {
  beatIndex: number;
  confidence: number;
  poses: Record<string, string>;
  probabilities: Record<string, OptionProb[]>;
  active?: BeatDecision['active'];
  hand?: BeatDecision['hand'];
}

/** What the page reads from decision.raw (src/app/humanoid/main.ts s1View): primary.beats[] and escalatedBeats. */
export interface ClientRaw {
  primary?: { source: string; confidence: number; latencyMs: number; costUsd?: number; beats: PrimaryBeatView[] };
  escalatedBeats: number[];
  overriddenBeats: number[];
  beatSources?: string[];
  taus?: number[];
  ctxKeys?: string[];
  banditOverrides?: BeatOverrideNote[];
  refusals?: string[];
  /** kind 'script' when the plan carries a director's script (absent on the phrase path). */
  planner?: { source: string; kind?: 'script'; error?: string };
  /** Script path: System 1's validation per beat and the repair attempt, if any. */
  script?: {
    validation?: Record<number, { stageable?: number; matchesPrompt?: number }>;
    repair?: { beats: number[]; reasons: string[][]; accepted: boolean; error?: string; latencyMs?: number };
  };
  /** Decision tree passes (docs/tree.md), when the run used the tree mode. */
  tree?: import('../humanoid/direct/tree.js').TreeReport;
  /** The staged fast path (docs/staged-fast.md): the module that stages the whole clip, and why the LLM steps were skipped. */
  staged?: { module: string; kind?: string; beats: number[]; reason: string };
  error?: string;
}

function isRouterRaw(raw: unknown): raw is HumanoidRouterRaw {
  return !!raw && typeof raw === 'object' && Array.isArray((raw as HumanoidRouterRaw).escalatedBeats) && Array.isArray((raw as HumanoidRouterRaw).beatSources);
}

/**
 * Router/provider raw -> the small object sent to the browser. Drops API payloads (request state, usage, LLM output),
 * keeps System 1's per-beat picks and distributions so the page can show what was escalated or overridden.
 */
export function toClientRaw(d: SequenceDecision, extra: { banditOverrides?: BeatOverrideNote[]; plannerError?: string } = {}): ClientRaw {
  const planner = { source: d.plan.source, ...(d.plan.script ? { kind: 'script' as const } : {}), ...(extra.plannerError ? { error: extra.plannerError } : {}) };
  if (!isRouterRaw(d.raw)) return { escalatedBeats: [], overriddenBeats: [], planner };
  const r = d.raw;
  const pr = r.primary;
  const prRaw = pr?.raw as { tree?: ClientRaw['tree']; refusals?: string[]; validation?: Record<number, { stageable?: number; matchesPrompt?: number }>; repair?: RepairLog } | undefined;
  const refusals = prRaw?.refusals;
  const script = prRaw?.validation || prRaw?.repair
    ? {
        ...(prRaw.validation ? { validation: prRaw.validation } : {}),
        ...(prRaw.repair
          ? { repair: { beats: prRaw.repair.requests.map((q) => q.beatIndex), reasons: prRaw.repair.requests.map((q) => q.reasons), accepted: prRaw.repair.accepted, ...(prRaw.repair.error ? { error: prRaw.repair.error } : {}), ...(prRaw.repair.writer ? { latencyMs: prRaw.repair.writer.latencyMs } : {}) } }
          : {}),
      }
    : undefined;
  return {
    ...(pr
      ? {
          primary: {
            source: pr.source,
            confidence: pr.confidence,
            latencyMs: pr.latencyMs,
            ...(pr.costUsd !== undefined ? { costUsd: pr.costUsd } : {}),
            beats: pr.beats.map((b) => ({
              beatIndex: b.beatIndex,
              confidence: b.confidence,
              poses: { ...b.poses, root: b.root, tempo: b.tempo, easing: b.easing, hold: b.hold },
              probabilities: b.probabilities,
              ...(b.active ? { active: b.active } : {}),
              ...(b.hand ? { hand: b.hand } : {}),
            })),
          },
        }
      : {}),
    escalatedBeats: r.escalatedBeats,
    overriddenBeats: r.overriddenBeats,
    beatSources: r.beatSources,
    taus: r.taus,
    ctxKeys: r.ctxKeys,
    ...(extra.banditOverrides?.length ? { banditOverrides: extra.banditOverrides } : {}),
    ...(refusals?.length ? { refusals } : {}),
    planner,
    ...(script ? { script } : {}),
    ...(prRaw?.tree ? { tree: prRaw.tree } : {}),
    ...((r as { staged?: ClientRaw['staged'] }).staged ? { staged: (r as { staged?: ClientRaw['staged'] }).staged } : {}),
    ...(r.error ? { error: r.error } : {}),
  };
}

// ---------------- judge for SSE ----------------

export type ClientJudge = HJudge & { sheetSource?: string; sheetUrl?: string; costUsd?: number; errors?: { tier: string; message: string }[] };

/** HumanoidJudgeDetail -> the page's HJudge: perBeat {beat, score, issue}, critique string; no PNG buffer / raw runs. */
export function toClientJudge(j: HumanoidJudgeDetail, sheetUrl?: string): ClientJudge {
  const perBeat: PerBeatScore[] = j.perBeat.map((b) => ({ beat: b.beat, score: b.score, ...(b.issues.length ? { issue: b.issues.join('; ') } : {}) }));
  const tier3 = j.tier3 ? { scores: j.tier3.scores, critique: j.tier3.critique, model: j.tier3.model, latencyMs: j.tier3.latencyMs, costUsd: j.tier3.costUsd } : undefined;
  return {
    clipId: j.clipId,
    tier1: j.tier1.map(({ beats: _b, ...c }) => c),
    ...(j.tier2 ? { tier2: j.tier2 } : {}),
    ...(tier3 ? { tier3 } : {}),
    reward: j.reward,
    perBeat,
    ...(j.tier3?.critique ? { critique: j.tier3.critique } : {}),
    ...(j.sheetSource ? { sheetSource: j.sheetSource } : {}),
    ...(sheetUrl ? { sheetUrl } : {}),
    costUsd: j.costUsd,
    ...(j.errors.length ? { errors: j.errors } : {}),
    ...(j.combined ? { breakdown: {
      mode: j.rewardMode ?? 'combined', ...(j.combined.intent !== undefined ? { intent: j.combined.intent } : {}), ...(j.combined.motion !== undefined ? { motion: j.combined.motion } : {}),
      gated: j.combined.gated, capped: j.combined.capped, parts: j.combined.parts, ...(j.rewardLegacy !== undefined ? { legacy: j.rewardLegacy } : {}),
      ...(j.video?.scores ? { videoScores: j.video.scores } : {}),
    } } : {}),
  };
}

// ---------------- live metrics ----------------

export interface HumanoidRunStat {
  mode: RunMode;
  /** planner + director latency, ms */
  latencyMs: number;
  plannerLatencyMs: number;
  directorLatencyMs: number;
  /** planner + director cost (judge excluded), USD */
  decisionCostUsd: number;
  judgeCostUsd: number;
  reward: number;
  beats: number;
  escalatedBeats: number;
  /** Non-escalated pose slots where the final pick equals System 1's argmax / how many were compared. */
  agree: number;
  compared: number;
  gold?: GoldScore;
}

/** Final pose picks vs System 1 argmax on the beats System 1 kept (not escalated). */
export function agreementCounts(d: SequenceDecision): { agree: number; compared: number } {
  const raw = isRouterRaw(d.raw) ? d.raw : undefined;
  const esc = new Set(raw?.escalatedBeats ?? []);
  let agree = 0;
  let compared = 0;
  for (const b of d.beats) {
    if (esc.has(b.beatIndex)) continue;
    for (const part of BODY_PARTS) {
      const dist = (raw?.primary?.beats.find((p) => p.beatIndex === b.beatIndex) ?? b).probabilities[questionName(b.beatIndex, part)];
      if (!dist || dist.length < 2) continue;
      const top = dist.reduce((a, c) => (c.probability > a.probability ? c : a)).value;
      compared++;
      if (top === b.poses[part]) agree++;
    }
  }
  return { agree, compared };
}

export const WINDOW = 20;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const rolling = (xs: number[], w = WINDOW) => xs.map((_, i) => mean(xs.slice(Math.max(0, i - w + 1), i + 1)));
const clamp01 = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);

/** Latency KPI key per mode (DecisionSource names where one fits, so the page labels them). */
export const LATENCY_KEY: Record<RunMode, string> = { decisions: 'decisions_api', rules: 'rules', llm: 'llm_only' };

/**
 * Live runs -> HMetrics. Reward / escalation / agreement charts follow decisions-mode runs only (the System 1 +
 * learner loop); every mode feeds latency and cumulative cost.
 */
export class HumanoidMetrics {
  runs: HumanoidRunStat[] = [];
  extraCostUsd = 0;

  add(s: HumanoidRunStat) {
    this.runs.push(s);
    if (this.runs.length > 2000) this.runs.shift();
  }

  snapshot(maxSeries = 300): HMetrics {
    const dec = this.runs.filter((r) => r.mode === 'decisions');
    const rewards = dec.map((r) => clamp01(r.reward));
    const esc = dec.map((r) => (r.beats ? r.escalatedBeats / r.beats : 0));
    const lastN = dec.slice(-WINDOW);
    const agree = lastN.reduce((a, r) => a + r.agree, 0);
    const compared = lastN.reduce((a, r) => a + r.compared, 0);
    const latency: Record<string, LatencyStat> = {};
    for (const mode of ['decisions', 'rules', 'llm'] as RunMode[]) {
      const l = this.runs.filter((r) => r.mode === mode).map((r) => r.latencyMs);
      if (l.length) latency[LATENCY_KEY[mode]] = { p50: percentile(l, 50), p95: percentile(l, 95) };
    }
    const pl = this.runs.filter((r) => r.plannerLatencyMs > 1).map((r) => r.plannerLatencyMs);
    if (pl.length) latency.planner_llm = { p50: percentile(pl, 50), p95: percentile(pl, 95) };
    const tail = (xs: number[]) => xs.slice(-maxSeries);
    return {
      rollingReward: clamp01(mean(rewards.slice(-WINDOW))),
      escalationRate: clamp01(mean(esc.slice(-WINDOW))),
      agreementRate: compared ? agree / compared : 1,
      cumulativeCostUsd: this.runs.reduce((a, r) => a + r.decisionCostUsd + r.judgeCostUsd, 0) + this.extraCostUsd,
      latency,
      series: { reward: tail(rolling(rewards)), escalation: tail(rolling(esc)) },
    };
  }

  /** Per-mode compare rows from live runs (modes with no runs omitted). */
  rows(): HCompareRow[] {
    const rows: HCompareRow[] = [];
    for (const mode of ['decisions', 'llm', 'rules'] as RunMode[]) {
      const rs = this.runs.filter((r) => r.mode === mode);
      if (!rs.length) continue;
      const golds = rs.map((r) => r.gold).filter((g): g is GoldScore => !!g);
      rows.push({
        mode,
        p50LatencyMs: percentile(rs.map((r) => r.latencyMs), 50),
        costPer1kUsd: mean(rs.map((r) => r.decisionCostUsd)) * 1000,
        meanReward: mean(rs.map((r) => r.reward)),
        ...(golds.length ? { goldAgreement: goldAgreement(golds) } : {}),
      });
    }
    return rows;
  }
}

/** Gold agreement = (mustInclude hits + mustNotInclude avoided) / (all gold picks). */
export function goldAgreement(scores: GoldScore[]): number {
  let ok = 0;
  let total = 0;
  for (const s of scores) {
    ok += s.mustHits + (s.notTotal - s.violations);
    total += s.mustTotal + s.notTotal;
  }
  return total ? ok / total : 0;
}

// ---------------- compare fallback (out/humanoid-bench.json) ----------------

export interface HumanoidBenchModeRow { mode: string; p50LatencyMs: number; costPer1kUsd: number; meanReward: number; goldAgreement?: number }
export interface HumanoidBenchFile { modes: HumanoidBenchModeRow[] }
/** Which bench mode stands in for each live page mode. */
export const HUMANOID_BENCH_MODE_FOR: Record<RunMode, string> = { decisions: 'decisions+escalation', rules: 'rules', llm: 'llm' };

/** Live rows where a mode has runs, else the bench row for that mode, else omitted. */
export function humanoidCompareRows(live: HCompareRow[], bench?: HumanoidBenchFile): HCompareRow[] {
  const out: HCompareRow[] = [];
  for (const mode of ['decisions', 'llm', 'rules'] as RunMode[]) {
    const l = live.find((r) => r.mode === mode);
    if (l) {
      out.push(l);
      continue;
    }
    const b = bench?.modes?.find((m) => m.mode === HUMANOID_BENCH_MODE_FOR[mode]);
    if (b) out.push({ mode, p50LatencyMs: b.p50LatencyMs, costPer1kUsd: b.costPer1kUsd, meanReward: b.meanReward, ...(b.goldAgreement !== undefined ? { goldAgreement: b.goldAgreement } : {}) });
  }
  return out;
}

// ---------------- presets ----------------

/** Demo prompts (from data/humanoid-prompts.json): multi-beat, emotional and level changes read best. */
export const HUMANOID_PRESET_IDS = [
  'greet-wave-bow', 'multi-sit-stand-wave', 'multi-surprise-celebrate', 'multi-tired-day', 'multi-search',
  'multi-proposal', 'multi-five', 'sport-cheer', 'emo-angry', 'everyday-pickup', 'tricky-sneak', 'emo-excited',
];

// ---------------- feedback sessions (docs/feedback.md) ----------------

/** One version of a feedback session: the run as the client got it, plus how it was made. */
export interface FeedbackVersion {
  id: string;
  n: number;
  parentId?: string;
  kind: 'run' | 'feedback' | 'reprompt';
  feedback?: string;
  ts: number;
  /** HRunResponse (& { revision }) exactly as sent to the client. */
  run: { prompt: string; decision: SequenceDecision; clip: { id: string }; ts: number; revision?: unknown };
  accepted?: boolean;
}
export interface FeedbackSession { id: string; versions: FeedbackVersion[]; touched: number }

/**
 * In-memory version history per client session (LRU over sessions; the client mirrors it in localStorage and can
 * re-seed a session the server lost, e.g. after a restart). Pure apart from Date.now.
 */
export class FeedbackSessions {
  private readonly m = new Map<string, FeedbackSession>();
  constructor(readonly maxSessions = 50, readonly maxVersions = 40) {}

  get(id: string): FeedbackSession | undefined {
    const s = this.m.get(id);
    if (s) { s.touched = Date.now(); this.m.delete(id); this.m.set(id, s); }
    return s;
  }

  /** The session, creating it (and registering `base` as its first version under `baseId`) when unknown. */
  ensure(id: string, baseId: string, base?: FeedbackVersion['run'], meta: Partial<Pick<FeedbackVersion, 'n' | 'parentId' | 'kind' | 'feedback'>> = {}): FeedbackSession {
    let s = this.get(id);
    if (!s) {
      s = { id, versions: [], touched: Date.now() };
      this.m.set(id, s);
      while (this.m.size > this.maxSessions) this.m.delete(this.m.keys().next().value!);
    }
    if (base && !s.versions.some((v) => v.id === baseId)) {
      s.versions.push({ id: baseId, n: meta.n ?? s.versions.length + 1, kind: meta.kind ?? 'run', ts: base.ts ?? Date.now(), run: base, ...(meta.parentId ? { parentId: meta.parentId } : {}), ...(meta.feedback ? { feedback: meta.feedback } : {}) });
    }
    return s;
  }

  version(sessionId: string, versionId: string): FeedbackVersion | undefined {
    return this.get(sessionId)?.versions.find((v) => v.id === versionId);
  }

  add(sessionId: string, v: Omit<FeedbackVersion, 'n'>): FeedbackVersion {
    const s = this.ensure(sessionId, v.id);
    const full: FeedbackVersion = { ...v, n: s.versions.reduce((a, x) => Math.max(a, x.n), 0) + 1 };
    s.versions.push(full);
    if (s.versions.length > this.maxVersions) s.versions.splice(1, s.versions.length - this.maxVersions); // keep v1
    return full;
  }

  /** Feedback texts along a version's lineage (root first), excluding the version itself's parent-less root. */
  history(sessionId: string, versionId: string): string[] {
    const s = this.get(sessionId);
    if (!s) return [];
    const out: string[] = [];
    let v = s.versions.find((x) => x.id === versionId);
    const seen = new Set<string>();
    while (v && !seen.has(v.id)) {
      seen.add(v.id);
      if (v.feedback) out.unshift(v.feedback);
      v = v.parentId ? s.versions.find((x) => x.id === v!.parentId) : undefined;
    }
    return out;
  }
}

/** Pose picks of `next` that differ from its parent (per beat and part), for the learner's accept signal. Pure. */
export function changedPosePicks(parent: SequenceDecision, next: SequenceDecision, beatMap?: (number | null)[]): { beat: number; part: BodyPart; pose: string }[] {
  const out: { beat: number; part: BodyPart; pose: string }[] = [];
  for (const nb of next.beats) {
    const k = beatMap ? beatMap[nb.beatIndex] : nb.beatIndex;
    const ob = k !== null && k !== undefined ? parent.beats.find((b) => b.beatIndex === k) : undefined;
    for (const part of BODY_PARTS) {
      if (nb.active?.[part] === false) continue;
      if (!ob || ob.poses[part] !== nb.poses[part]) out.push({ beat: nb.beatIndex, part, pose: nb.poses[part] });
    }
  }
  return out;
}

export interface ParsedRevise {
  sessionId: string;
  baseVersionId: string;
  base?: FeedbackVersion['run'];
  feedback: string;
  targetBeats?: number[];
  kind: 'feedback' | 'reprompt';
  prompt?: string;
  carryFeedback: boolean;
  scriptMode: 'fast' | 'quality';
  history?: string[];
  forcePath?: 'fast' | 'llm';
  /** Run the visual self-correct loop on the revised version (docs/selfcorrect.md). */
  selfCorrect?: { rounds: number; allowReference: boolean };
}

/** Self-correct options from a request field: true / {rounds, allowReference}; undefined when off. Pure. */
export function parseSelfCorrect(x: unknown): { rounds: number; allowReference: boolean; allowScript?: boolean; protectEngine?: boolean } | undefined {
  if (x === true) return { rounds: 3, allowReference: false };
  if (!x || typeof x !== 'object') return undefined;
  const o = x as Record<string, unknown>;
  const rounds = Number.isInteger(o.rounds) ? Math.min(5, Math.max(1, o.rounds as number)) : 3;
  // protectEngine: false = custom poses / cycles may replace engine-bound library poses (docs/custompose.md; default on)
  return { rounds, allowReference: o.allowReference === true, ...(o.allowScript === false ? { allowScript: false } : {}), ...(o.protectEngine === false ? { protectEngine: false } : {}) };
}

/**
 * The run request's promptCritic field (docs/gen-bench.md "Prompt critic"): absent = HUMANOID_PROMPT_CRITIC (env, read
 * at call time); false = off; true = on with the defaults; an object = on with rounds (1-2) / model / checkModel. Pure
 * apart from the env read.
 */
export function parsePromptCritic(x: unknown, env: Record<string, string | undefined> = process.env): { rounds: number; model?: string; checkModel?: string } | undefined {
  if (x === false) return undefined;
  if (x === undefined || x === null) return promptCriticOn(env) ? { rounds: 1 } : undefined;
  if (x === true) return { rounds: 1 };
  if (typeof x !== 'object') return undefined;
  const o = x as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && /^[\w.-]{1,64}$/.test(v) ? v : undefined);
  const model = str(o.model), checkModel = str(o.checkModel);
  return { rounds: Number.isInteger(o.rounds) ? Math.min(2, Math.max(1, o.rounds as number)) : 1, ...(model ? { model } : {}), ...(checkModel ? { checkModel } : {}) };
}

/** Validate a POST /api/humanoid/revise body (throws Error with a 400 message). Pure. */
export function parseReviseRequest(body: unknown): ParsedRevise {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const id = (x: unknown, what: string) => {
    if (typeof x !== 'string' || !/^[\w-]{1,80}$/.test(x)) throw new Error(`${what} must be an id string (got ${JSON.stringify(x)})`);
    return x;
  };
  const sessionId = id(b.sessionId, 'sessionId');
  const baseVersionId = id(b.baseVersionId, 'baseVersionId');
  const kind = b.kind === 'reprompt' ? 'reprompt' : 'feedback';
  const feedback = typeof b.feedback === 'string' ? b.feedback.trim().slice(0, 400) : '';
  const prompt = typeof b.prompt === 'string' ? b.prompt.trim().slice(0, 400) : undefined;
  if (kind === 'feedback' && !feedback) throw new Error('feedback is required');
  if (kind === 'reprompt' && !prompt) throw new Error('prompt is required for kind "reprompt"');
  const targetBeats = Array.isArray(b.targetBeats) ? [...new Set(b.targetBeats.filter((x): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 6))].sort((x, y) => x - y) : undefined;
  let base: FeedbackVersion['run'] | undefined;
  if (b.base !== undefined) {
    const r = b.base as FeedbackVersion['run'];
    if (!r || typeof r !== 'object' || !r.decision || !Array.isArray(r.decision.beats) || !r.decision.plan || !r.clip) throw new Error('base must be the run payload (prompt, decision, clip)');
    base = r;
  }
  const scriptMode = b.scriptMode === 'quality' ? 'quality' : 'fast';
  const history = Array.isArray(b.history) ? b.history.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 400)).slice(-12) : undefined;
  const forcePath = b.forcePath === 'fast' || b.forcePath === 'llm' ? b.forcePath : undefined;
  return {
    sessionId, baseVersionId, ...(base ? { base } : {}), feedback, ...(targetBeats?.length ? { targetBeats } : {}), kind, ...(prompt ? { prompt } : {}),
    carryFeedback: b.carryFeedback !== false, scriptMode, ...(history ? { history } : {}), ...(forcePath ? { forcePath } : {}),
    ...(parseSelfCorrect(b.selfCorrect) ? { selfCorrect: parseSelfCorrect(b.selfCorrect) } : {}),
  };
}
