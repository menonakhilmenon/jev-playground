// System 0 confidence router: act on System 1 when confident, escalate to System 2 when not.
import type { Decision, DecisionProvider, MotionEvent, RecipeMeta, Scene } from '../types.js';

export type ContextKeyFn = (scene: Scene, event: MotionEvent) => string;
export type OverrideFn = (ctx: string, decision: Decision, scene: Scene, event: MotionEvent) => Decision | undefined;

export interface RouterEvent {
  ctx: string;
  tau: number;
  primary?: Decision; // undefined when the primary threw
  decision: Decision; // what the router returned
  escalated: boolean;
  overridden: boolean;
  error?: string;
}

export interface RouterOptions {
  primary: DecisionProvider;
  escalation?: DecisionProvider;
  /** Used when the primary throws (e.g. RulesProvider). Without it, primary errors propagate. */
  fallback?: DecisionProvider;
  tau?: number; // default 0.6
  tauByContext?: Map<string, number>;
  contextKey?: ContextKeyFn;
  override?: OverrideFn; // bandit hook
  disableEscalation?: boolean;
  onDecision?: (e: RouterEvent) => void;
}

export const defaultContextKey: ContextKeyFn = (scene, event) => {
  const first = scene.elements.find((e) => e.id === event.targetIds[0]);
  return `${scene.tone}|${event.kind}|${first?.role ?? 'none'}`;
};

export interface EscalationRaw {
  primary: Pick<Decision, 'source' | 'recipeByElement' | 'intensity' | 'stagger' | 'confidence' | 'probabilities' | 'latencyMs' | 'costUsd' | 'raw'>;
  escalation: unknown;
  tau: number;
  ctx: string;
}

export class Router implements DecisionProvider {
  name = 'router';
  primary: DecisionProvider;
  escalation?: DecisionProvider;
  fallback?: DecisionProvider;
  tau: number;
  tauByContext: Map<string, number>;
  contextKey: ContextKeyFn;
  override?: OverrideFn;
  disableEscalation: boolean;
  onDecision?: (e: RouterEvent) => void;

  constructor(o: RouterOptions) {
    this.primary = o.primary;
    this.escalation = o.escalation;
    this.fallback = o.fallback;
    this.tau = o.tau ?? 0.6;
    this.tauByContext = o.tauByContext ?? new Map();
    this.contextKey = o.contextKey ?? defaultContextKey;
    this.override = o.override;
    this.disableEscalation = o.disableEscalation ?? false;
    this.onDecision = o.onDecision;
  }

  tauFor(ctx: string): number {
    return this.tauByContext.get(ctx) ?? this.tau;
  }

  async decide(scene: Scene, event: MotionEvent, catalog: RecipeMeta[]): Promise<Decision> {
    const ctx = this.contextKey(scene, event);
    const tau = this.tauFor(ctx);
    let primary: Decision | undefined;
    let decision: Decision;
    let escalated = false;
    let error: string | undefined;

    try {
      primary = await this.primary.decide(scene, event, catalog);
    } catch (e) {
      error = `primary: ${(e as Error).message}`;
      if (!this.fallback) throw e;
    }

    if (!primary) {
      decision = await this.fallback!.decide(scene, event, catalog);
    } else if (primary.confidence < tau && this.escalation && !this.disableEscalation) {
      try {
        const esc = await this.escalation.decide(scene, event, catalog);
        const raw: EscalationRaw = {
          primary: {
            source: primary.source,
            recipeByElement: primary.recipeByElement,
            intensity: primary.intensity,
            stagger: primary.stagger,
            confidence: primary.confidence,
            probabilities: primary.probabilities,
            latencyMs: primary.latencyMs,
            costUsd: primary.costUsd,
            raw: primary.raw,
          },
          escalation: esc.raw,
          tau,
          ctx,
        };
        decision = {
          ...esc,
          escalated: true,
          // Total wall time / spend for this event = System 1 + System 2.
          latencyMs: primary.latencyMs + esc.latencyMs,
          costUsd: (primary.costUsd ?? 0) + (esc.costUsd ?? 0),
          inputTokens: (primary.inputTokens ?? 0) + (esc.inputTokens ?? 0),
          raw,
        };
        escalated = true;
      } catch (e) {
        error = `escalation: ${(e as Error).message}`;
        decision = primary;
      }
    } else {
      decision = primary;
    }

    let overridden = false;
    if (this.override) {
      const o = this.override(ctx, decision, scene, event);
      if (o) {
        decision = o;
        overridden = true;
      }
    }

    this.onDecision?.({ ctx, tau, primary, decision, escalated, overridden, error });
    return decision;
  }
}
