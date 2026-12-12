// Thompson-sampling bandit that re-ranks the Decisions API's recipe distribution using judge rewards.
//
//   score(r) = w(n) * log(max(p_prior(r), floor)) + sample ~ Beta(alpha_r, beta_r)
//   w(n)     = priorWeight * halfLife / (halfLife + n)     (n = observations in this context)
//
// Early on the log-prior dominates (the decision model is trusted); as the judge produces rewards
// for a context, w shrinks and the Beta posteriors take over.
import type { ElementSpec, MotionEvent, OptionProb, Scene } from '../types';
import { beta as sampleBeta, mulberry32, type Rng } from '../data/prng';

export interface BanditOptions {
  seed?: number;
  /** Weight of the log-prior at n = 0. Default 1. */
  priorWeight?: number;
  /** Context observations at which the prior weight halves. Default 8. */
  halfLife?: number;
  /** Floor for prior probabilities before log. Default 1e-3. */
  priorFloor?: number;
  /** Beta prior pseudo-counts. Default 1, 1. */
  alpha0?: number;
  beta0?: number;
}

export interface ChooseOptions {
  /** Use posterior means instead of samples (no exploration). For demos/eval. */
  greedy?: boolean;
}

export interface CandidateScore {
  value: string;
  prior: number;
  logPrior: number;
  posteriorMean: number;
  sample: number;
  n: number;
  score: number;
}

export interface ChooseResult {
  value: string;
  overridden: boolean;
  priorArgmax: string;
  weight: number;
  scores: CandidateScore[];
}

interface Arm { a: number; b: number; n: number }

export interface BanditState {
  options: Required<Omit<BanditOptions, 'seed'>> & { seed: number };
  arms: Record<string, Record<string, Arm>>;
  contextN: Record<string, number>;
}

/** Default context key: `${tone}|${eventKind}|${role}`. */
export function contextKey(scene: Pick<Scene, 'tone'>, event: Pick<MotionEvent, 'kind'>, element: Pick<ElementSpec, 'role'>): string {
  return `${scene.tone}|${event.kind}|${element.role}`;
}

export function argmax(candidates: OptionProb[]): string {
  let best = candidates[0];
  for (const c of candidates) if (c.probability > best.probability) best = c;
  return best.value;
}

export class RecipeBandit {
  private readonly opts: BanditState['options'];
  private rng: Rng;
  private arms = new Map<string, Map<string, Arm>>();
  private contextN = new Map<string, number>();

  constructor(opts: BanditOptions = {}) {
    this.opts = {
      seed: opts.seed ?? 1,
      priorWeight: opts.priorWeight ?? 1,
      halfLife: opts.halfLife ?? 8,
      priorFloor: opts.priorFloor ?? 1e-3,
      alpha0: opts.alpha0 ?? 1,
      beta0: opts.beta0 ?? 1,
    };
    this.rng = mulberry32(this.opts.seed);
  }

  /** Current weight on the decision model's log-prior for a context. */
  priorWeight(ctx: string): number {
    const n = this.contextN.get(ctx) ?? 0;
    return (this.opts.priorWeight * this.opts.halfLife) / (this.opts.halfLife + n);
  }

  observations(ctx: string): number {
    return this.contextN.get(ctx) ?? 0;
  }

  posterior(ctx: string, recipe: string): { alpha: number; beta: number; mean: number; n: number } {
    const arm = this.arm(ctx, recipe, false);
    const alpha = arm?.a ?? this.opts.alpha0;
    const b = arm?.b ?? this.opts.beta0;
    return { alpha, beta: b, mean: alpha / (alpha + b), n: arm?.n ?? 0 };
  }

  choose(ctx: string, candidates: OptionProb[], opts: ChooseOptions = {}): ChooseResult {
    if (candidates.length === 0) throw new Error('RecipeBandit.choose: no candidates');
    const w = this.priorWeight(ctx);
    const priorArgmax = argmax(candidates);
    const scores: CandidateScore[] = candidates.map((c) => {
      const post = this.posterior(ctx, c.value);
      const sample = opts.greedy ? post.mean : sampleBeta(this.rng, post.alpha, post.beta);
      const logPrior = Math.log(Math.max(c.probability, this.opts.priorFloor));
      return { value: c.value, prior: c.probability, logPrior, posteriorMean: post.mean, sample, n: post.n, score: w * logPrior + sample };
    });
    let best = scores[0];
    for (const s of scores) if (s.score > best.score) best = s;
    return { value: best.value, overridden: best.value !== priorArgmax, priorArgmax, weight: w, scores };
  }

  /** Fractional Beta update: alpha += r, beta += 1 - r. */
  update(ctx: string, recipe: string, reward: number): void {
    const r = Math.max(0, Math.min(1, Number.isFinite(reward) ? reward : 0));
    const arm = this.arm(ctx, recipe, true)!;
    arm.a += r;
    arm.b += 1 - r;
    arm.n += 1;
    this.contextN.set(ctx, (this.contextN.get(ctx) ?? 0) + 1);
  }

  contexts(): string[] {
    return [...this.arms.keys()];
  }

  toJSON(): BanditState {
    const arms: BanditState['arms'] = {};
    for (const [ctx, m] of this.arms) arms[ctx] = Object.fromEntries([...m].map(([k, v]) => [k, { ...v }]));
    return { options: { ...this.opts }, arms, contextN: Object.fromEntries(this.contextN) };
  }

  static fromJSON(state: BanditState): RecipeBandit {
    const b = new RecipeBandit(state.options);
    for (const [ctx, m] of Object.entries(state.arms)) {
      b.arms.set(ctx, new Map(Object.entries(m).map(([k, v]) => [k, { ...v }])));
    }
    for (const [ctx, n] of Object.entries(state.contextN)) b.contextN.set(ctx, n);
    return b;
  }

  private arm(ctx: string, recipe: string, create: boolean): Arm | undefined {
    let m = this.arms.get(ctx);
    if (!m) {
      if (!create) return undefined;
      m = new Map();
      this.arms.set(ctx, m);
    }
    let a = m.get(recipe);
    if (!a && create) {
      a = { a: this.opts.alpha0, b: this.opts.beta0, n: 0 };
      m.set(recipe, a);
    }
    return a;
  }
}
