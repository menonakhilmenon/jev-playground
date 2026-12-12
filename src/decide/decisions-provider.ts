// System 1: OpenAI Decisions API provider. One request per event, all independent questions together.
import type { Decision, DecisionProvider, Intensity, MotionEvent, OptionProb, RecipeMeta, Scene, Stagger } from '../types.js';
import { INTENSITIES, STAGGERS } from '../types.js';
import { LruCache, stableHash } from './cache.js';
import { callDecisions, type CallOptions, type DecisionAnswer, type DecisionsResult, type MessageItem } from './client.js';
import { buildQuestions, type QuestionSet } from './questions.js';
import { RulesProvider } from './rules-provider.js';

export const DECISIONS_PREAMBLE =
  'You direct UI motion design. Given a UI scene and an event, answer each question about how the target elements should animate. ' +
  'Prefer restraint in busy or calm scenes; match the brand tone; important elements may get stronger emphasis.';

export interface DecisionsProviderOptions {
  call?: CallOptions;
  cacheSize?: number; // default 500; 0 disables
  /** Send prompt_cache_key = hash(state, questions). Default true. */
  promptCacheKey?: boolean;
  /** Swap the transport (tests / probes). Defaults to callDecisions. */
  callFn?: typeof callDecisions;
}

export interface DecisionsRaw {
  cacheHit: boolean;
  cacheKey: string;
  state: string;
  model?: string;
  attempts?: number;
  usage?: unknown;
  refusals: string[];
  response?: unknown;
}

export function argmaxLabel(probs: { label?: string; value: string | number; probability: number }[]): string | undefined {
  let best: (typeof probs)[number] | undefined;
  for (const p of probs) if (!best || p.probability > best.probability) best = p;
  return best ? String(best.label ?? best.value) : undefined;
}

/** Map a Decisions API result to the shared Decision shape. Pure; exported for tests. */
export function mapAnswers(
  qs: QuestionSet,
  result: Pick<DecisionsResult, 'byName'>,
  scene: Scene,
  event: MotionEvent,
  catalog: RecipeMeta[],
): { decision: Omit<Decision, 'latencyMs' | 'source' | 'raw'>; refusals: string[] } {
  const fallback = new RulesProvider().decideSync(scene, event, catalog);
  const refusals: string[] = [];
  const probabilities: Record<string, OptionProb[]> = {};
  const recipeByElement: Record<string, string> = {};
  const choiceConfs: number[] = [];
  const candidateValues = new Set(qs.candidates.map((c) => c.value));
  const get = (name: string): DecisionAnswer | undefined => result.byName[name];

  for (const [qname, elementId] of qs.recipeQuestions) {
    const a = get(qname);
    if (a?.type === 'choice' && candidateValues.has(a.choice)) {
      recipeByElement[elementId] = a.choice;
      probabilities[qname] = a.probabilities;
      choiceConfs.push(a.confidence);
    } else {
      refusals.push(qname);
      recipeByElement[elementId] = fallback.recipeByElement[elementId] ?? 'none';
      choiceConfs.push(0);
    }
  }

  let intensity: Intensity = fallback.intensity;
  const ia = get('intensity');
  if (ia?.type === 'score' && ia.probabilities.length) {
    const lbl = argmaxLabel(ia.probabilities);
    if (lbl && (INTENSITIES as string[]).includes(lbl)) intensity = lbl as Intensity;
    probabilities.intensity = ia.probabilities.map((p) => ({ value: p.label, probability: p.probability }));
  } else refusals.push('intensity');

  let stagger: Stagger = 'none';
  if (qs.hasStagger) {
    const sa = get('stagger');
    if (sa?.type === 'choice' && (STAGGERS as string[]).includes(sa.choice)) {
      stagger = sa.choice as Stagger;
      probabilities.stagger = sa.probabilities;
      choiceConfs.push(sa.confidence);
    } else {
      refusals.push('stagger');
      stagger = 'sequential';
      choiceConfs.push(0);
    }
  }

  let tooBusy = scene.density;
  const ta = get('too_busy');
  if (ta?.type === 'predicate') {
    tooBusy = ta.probability;
    probabilities.too_busy = [{ value: 'true', probability: ta.probability }];
  } else refusals.push('too_busy');

  return {
    decision: {
      eventId: event.id,
      recipeByElement,
      intensity,
      stagger,
      tooBusy,
      confidence: choiceConfs.length ? Math.min(...choiceConfs) : 1,
      probabilities,
    },
    refusals,
  };
}

export class DecisionsApiProvider implements DecisionProvider {
  name = 'decisions_api';
  readonly cache: LruCache<Decision>;
  constructor(readonly opts: DecisionsProviderOptions = {}) {
    this.cache = new LruCache<Decision>(opts.cacheSize ?? 500);
  }

  buildRequest(scene: Scene, event: MotionEvent, catalog: RecipeMeta[]) {
    const qs = buildQuestions(scene, event, catalog);
    const cacheKey = stableHash(qs.state, qs.questions);
    const input: MessageItem[] = [
      { role: 'developer', content: DECISIONS_PREAMBLE },
      { role: 'user', content: qs.state },
    ];
    return { qs, cacheKey, input };
  }

  async decide(scene: Scene, event: MotionEvent, catalog: RecipeMeta[]): Promise<Decision> {
    const t0 = performance.now();
    const { qs, cacheKey, input } = this.buildRequest(scene, event, catalog);

    if (this.cache.max > 0) {
      const hit = this.cache.get(cacheKey);
      if (hit) {
        return {
          ...hit,
          eventId: event.id,
          latencyMs: performance.now() - t0,
          inputTokens: 0,
          costUsd: 0,
          raw: { ...(hit.raw as DecisionsRaw), cacheHit: true },
        };
      }
    }

    const call = this.opts.callFn ?? callDecisions;
    const result = await call(
      {
        input,
        questions: qs.questions,
        ...(this.opts.promptCacheKey === false ? {} : { prompt_cache_key: `ma1-${cacheKey.slice(0, 40)}` }),
      },
      this.opts.call,
    );
    const { decision, refusals } = mapAnswers(qs, result, scene, event, catalog);
    const raw: DecisionsRaw = {
      cacheHit: false,
      cacheKey,
      state: qs.state,
      model: result.model,
      attempts: result.attempts,
      usage: result.usage,
      refusals,
      response: result.raw,
    };
    const out: Decision = {
      ...decision,
      source: 'decisions_api',
      latencyMs: result.latencyMs,
      inputTokens: result.usage?.input_tokens,
      costUsd: result.costUsd,
      raw,
    };
    // Don't cache decisions containing refusals; they may succeed next time.
    if (this.cache.max > 0 && refusals.length === 0) this.cache.set(cacheKey, out);
    return out;
  }
}
