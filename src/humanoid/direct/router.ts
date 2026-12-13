// Per-beat confidence router: System 1 (Decisions) decides the whole sequence; beats whose confidence < tau are
// re-decided by System 2 (LLM) in ONE call, merged back, and marked in raw. Optional bandit override per beat.
import type { DecisionSource } from '../../types.js';
import type { Beat, BeatDecision, BeatPlan, SequenceDecision } from '../types.js';
import type { BeatContext, BeatEscalator, HumanoidDirector } from './director.js';
import { minConfidence } from './decisions.js';
import type { PoseOption } from './options.js';
import { applyScript } from './script-decide.js';

export type BeatContextKeyFn = (beat: Beat, plan: BeatPlan) => string;
export type BeatOverrideFn = (ctx: BeatContext, decision: BeatDecision) => BeatDecision | undefined;

/** Default per-beat context key: emotion + whether the beat is part of a multi-beat sequence. */
export const defaultBeatContextKey: BeatContextKeyFn = (beat, plan) =>
  `${beat.emotion ?? 'none'}|${plan.beats.length > 1 ? 'multi' : 'single'}`;

export interface HumanoidRouterOptions {
  primary: HumanoidDirector;
  escalation?: BeatEscalator;
  /** Used when the primary throws (e.g. HumanoidRulesProvider). Without it, primary errors propagate. */
  fallback?: HumanoidDirector;
  tau?: number; // per-beat threshold, default 0.5
  tauByContext?: Map<string, number>;
  contextKey?: BeatContextKeyFn;
  /** Bandit hook: return a replacement BeatDecision to override, or undefined to keep. */
  override?: BeatOverrideFn;
  /** "Kill System 2": never escalate. */
  disableEscalation?: boolean;
  onDecision?: (e: HumanoidRouterEvent) => void;
}

export interface HumanoidRouterRaw {
  primary?: Omit<SequenceDecision, 'plan' | 'prompt'>;
  escalation?: unknown;
  escalatedBeats: number[];
  overriddenBeats: number[];
  /** final source per beat, aligned with beats[] */
  beatSources: DecisionSource[];
  taus: number[];
  ctxKeys: string[];
  error?: string;
}

export interface HumanoidRouterEvent {
  decision: SequenceDecision;
  primary?: SequenceDecision;
  escalatedBeats: number[];
  overriddenBeats: number[];
  error?: string;
}

function stripPlan(d: SequenceDecision): Omit<SequenceDecision, 'plan' | 'prompt'> {
  const { plan: _plan, prompt: _prompt, ...rest } = d;
  return rest;
}

export class HumanoidRouter implements HumanoidDirector {
  name = 'router';
  primary: HumanoidDirector;
  escalation?: BeatEscalator;
  fallback?: HumanoidDirector;
  tau: number;
  tauByContext: Map<string, number>;
  contextKey: BeatContextKeyFn;
  override?: BeatOverrideFn;
  disableEscalation: boolean;
  onDecision?: (e: HumanoidRouterEvent) => void;

  constructor(o: HumanoidRouterOptions) {
    this.primary = o.primary;
    this.escalation = o.escalation;
    this.fallback = o.fallback;
    this.tau = o.tau ?? 0.5;
    this.tauByContext = o.tauByContext ?? new Map();
    this.contextKey = o.contextKey ?? defaultBeatContextKey;
    this.override = o.override;
    this.disableEscalation = o.disableEscalation ?? false;
    this.onDecision = o.onDecision;
  }

  tauFor(ctx: string): number {
    return this.tauByContext.get(ctx) ?? this.tau;
  }

  async decide(inputPlan: BeatPlan, poses: PoseOption[]): Promise<SequenceDecision> {
    let plan = inputPlan;
    let primary: SequenceDecision | undefined;
    let error: string | undefined;
    try {
      primary = await this.primary.decide(plan, poses);
    } catch (e) {
      error = `primary: ${(e as Error).message}`;
      if (!this.fallback) throw e;
    }
    const base = primary ?? (await this.fallback!.decide(plan, poses));
    // A script primary may repair the plan's script (ScriptDirector): continue with the plan it decided on.
    plan = base.plan ?? plan;

    const ctxs: BeatContext[] = plan.beats.map((beat) => ({ key: this.contextKey(beat, plan), beat, plan }));
    const taus = ctxs.map((c) => this.tauFor(c.key));
    const beats = base.beats.map((b) => ({ ...b }));
    const beatSources: DecisionSource[] = beats.map(() => base.source);
    let latencyMs = base.latencyMs;
    let costUsd = base.costUsd ?? 0;
    let inputTokens = base.inputTokens ?? 0;
    let escalation: unknown;
    let escalatedBeats: number[] = [];

    // a layered timeline decides per action (its beats are summaries the compiler does not read): no beat escalation
    const low = primary && !base.timeline ? beats.filter((b, i) => b.confidence < taus[i]).map((b) => b.beatIndex) : [];
    if (low.length && this.escalation && !this.disableEscalation) {
      try {
        const esc = await this.escalation.decideBeats(plan, poses, low, beats);
        for (const d of esc.beats) {
          const i = beats.findIndex((b) => b.beatIndex === d.beatIndex);
          if (i < 0) continue;
          // the escalated beat keeps the primary's liveliness picks (gaze / weight)
          beats[i] = keepLively(beats[i], d);
          beatSources[i] = 'llm_escalation';
        }
        escalatedBeats = esc.beats.map((d) => d.beatIndex);
        latencyMs += esc.latencyMs;
        costUsd += esc.costUsd ?? 0;
        inputTokens += esc.inputTokens ?? 0;
        escalation = esc.raw;
      } catch (e) {
        error = `${error ? error + '; ' : ''}escalation: ${(e as Error).message}`;
      }
    }

    // Script plans: escalated (LLM) and fallback beats get the script's timing / returnToRest / lead too.
    if (plan.script && !base.timeline) beats.splice(0, beats.length, ...applyScript(plan, beats));

    const overriddenBeats: number[] = [];
    if (this.override) {
      beats.forEach((b, i) => {
        const o = this.override!(ctxs[i] ?? { key: '', beat: plan.beats[i], plan }, b);
        if (o) {
          beats[i] = keepLively(b, o);
          beatSources[i] = 'bandit_override';
          overriddenBeats.push(b.beatIndex);
        }
      });
    }

    const raw: HumanoidRouterRaw = {
      primary: primary ? stripPlan(primary) : undefined,
      escalation,
      escalatedBeats,
      overriddenBeats,
      beatSources,
      taus,
      ctxKeys: ctxs.map((c) => c.key),
      ...(error ? { error } : {}),
    };
    // Sequence source: the primary's, unless every beat came from one other source.
    const uniq = [...new Set(beatSources)];
    const decision: SequenceDecision = {
      prompt: plan.prompt,
      plan,
      beats,
      source: uniq.length === 1 ? uniq[0] : base.source,
      confidence: minConfidence(beats),
      latencyMs,
      costUsd,
      inputTokens,
      escalated: escalatedBeats.length > 0,
      raw,
      ...(base.personality ? { personality: base.personality } : {}),
      ...(base.lively ? { lively: base.lively } : {}),
      ...(base.timeline ? { timeline: base.timeline } : {}),
    };
    this.onDecision?.({ decision, primary, escalatedBeats, overriddenBeats, error });
    return decision;
  }
}

/** A replacement beat decision keeps the replaced one's liveliness fields (gaze / weight) and real-motion segment when it has none. */
function keepLively(prev: BeatDecision, next: BeatDecision): BeatDecision {
  // real motion (docs/motionlib.md): the replacement also keeps the primary's segment pick
  if (prev.segment && !next.segment) next = { ...next, segment: prev.segment };
  if ((prev.gaze === undefined || next.gaze !== undefined) && (prev.weight === undefined || next.weight !== undefined)) return next;
  return { ...next, ...(next.gaze === undefined && prev.gaze !== undefined ? { gaze: prev.gaze } : {}), ...(next.weight === undefined && prev.weight !== undefined ? { weight: prev.weight } : {}) };
}
