// Offline learning simulation: no API calls. A hidden "true" reward per (context, recipe), a fake decision
// prior that peaks on the right recipe ~70% of the time, and a fake LLM escalation. Runs bandit + tau and,
// on the same noise stream, a prior-only baseline, so the learning curve can be shown side by side.
import type { DecisionSource, EventKind, OptionProb, Tone } from '../types';
import { gaussian, hashSeed, mulberry32, pick, range, shuffle, type Rng } from '../data/prng';
import { RecipeBandit, argmax, type BanditOptions } from './bandit';
import { TauTuner, type TauOptions } from './tau';

export interface SimOptions {
  steps?: number;             // default 300
  seed?: number;              // default 7
  contexts?: number;          // default 10
  candidatesPerContext?: number; // default 6
  priorAccuracy?: number;     // P(prior argmax == true best), default 0.7
  escalationAccuracy?: number; // P(LLM picks true best), default 0.85
  noise?: number;             // reward noise sd, default 0.1
  useBandit?: boolean;        // default true
  useTau?: boolean;           // default true (false = never escalate)
  window?: number;            // rolling window, default 20
  bandit?: BanditOptions;
  tau?: TauOptions;
  costs?: { decisionUsd: number; escalationUsd: number }; // default 0.00002 / 0.003
}

export interface SimContext {
  key: string;                // bandit context `${tone}|${kind}|${role}`
  tauKey: string;             // tau context: event kind
  candidates: string[];
  trueMean: Record<string, number>;
  best: string;
  confusion: string;          // the recipe the prior wrongly favours when it is wrong
}

export interface SimStep {
  step: number;
  contextKey: string;
  prior: OptionProb[];
  priorArgmax: string;
  best: string;
  banditChoice: string;
  choice: string;              // what was actually played
  source: DecisionSource;
  confidence: number;
  tau: number;
  escalated: boolean;
  overridden: boolean;
  reward: number;
  baselineReward: number;      // prior-only policy on the same noise draw
  correct: boolean;            // choice == true best (proxy for "judge agrees")
  priorCorrect: boolean;
  rollingReward: number;
  rollingBaseline: number;
  rollingCorrect: number;
  rollingPriorCorrect: number;
  rollingEscalation: number;
  cumulativeCostUsd: number;
}

export interface SimSummary {
  steps: number;
  meanReward: number;
  meanBaseline: number;
  first50Reward: number;
  last50Reward: number;
  first50Baseline: number;     // prior-only policy, same noise draws
  last50Baseline: number;
  firstAgreement: number;      // correct rate first 50
  lastAgreement: number;       // correct rate last 50
  priorAgreement: number;      // prior-only correct rate overall
  escalationRateFirst50: number;
  escalationRateLast50: number;
  overrideRate: number;
  costUsd: number;
  finalTaus: Record<string, number>;
}

export interface SimResult {
  steps: SimStep[];
  summary: SimSummary;
  contexts: SimContext[];
  bandit: RecipeBandit;
  tau: TauTuner;
}

const TONES: Tone[] = ['playful', 'professional', 'calm', 'energetic'];
const KIND_ROLES: Array<[EventKind, string]> = [
  ['enter', 'card'], ['enter', 'heading'], ['click', 'button'], ['hover', 'card'],
  ['success', 'button'], ['error', 'input'], ['notify', 'toast'], ['exit', 'toast'],
];
const RECIPES = ['fade_rise', 'spring_pop', 'slide_in', 'scale_in', 'pulse', 'wiggle', 'glow', 'shake', 'check_pop', 'press', 'fade_out', 'slide_out', 'none'];

function buildWorld(rng: Rng, nContexts: number, k: number): SimContext[] {
  const combos = shuffle(rng, TONES.flatMap((t) => KIND_ROLES.map(([kind, role]) => ({ t, kind, role }))));
  return combos.slice(0, nContexts).map(({ t, kind, role }) => {
    const candidates = shuffle(rng, RECIPES).slice(0, k);
    const best = candidates[0];
    const confusion = candidates[1];
    const trueMean: Record<string, number> = {};
    for (const c of candidates) trueMean[c] = range(rng, 0.2, 0.55);
    trueMean[best] = range(rng, 0.82, 0.9);
    trueMean[confusion] = range(rng, 0.45, 0.6);
    return { key: `${t}|${kind}|${role}`, tauKey: kind, candidates, trueMean, best, confusion };
  });
}

/** Fake Decisions API distribution: peaks on best w.p. accuracy (confident), else on the confusion recipe (less confident). */
function fakePrior(rng: Rng, ctx: SimContext, accuracy: number): OptionProb[] {
  const right = rng() < accuracy;
  const top = right ? ctx.best : ctx.confusion;
  const runnerUp = right ? ctx.confusion : ctx.best;
  const pTop = right ? range(rng, 0.5, 0.88) : range(rng, 0.38, 0.62);
  const pRunner = (1 - pTop) * range(rng, 0.4, 0.7);
  const rest = ctx.candidates.filter((c) => c !== top && c !== runnerUp);
  const weights = rest.map(() => range(rng, 0.1, 1));
  const wsum = weights.reduce((a, b) => a + b, 0);
  const restMass = 1 - pTop - pRunner;
  const probs: Record<string, number> = { [top]: pTop, [runnerUp]: pRunner };
  rest.forEach((c, i) => (probs[c] = (restMass * weights[i]) / wsum));
  return ctx.candidates.map((c) => ({ value: c, probability: probs[c] }));
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Stepwise simulation, for animating a "fast-forward" in the dashboard. */
export function createSimulation(opts: SimOptions = {}) {
  const o = {
    steps: opts.steps ?? 300,
    seed: opts.seed ?? 7,
    contexts: opts.contexts ?? 10,
    candidatesPerContext: opts.candidatesPerContext ?? 6,
    priorAccuracy: opts.priorAccuracy ?? 0.7,
    escalationAccuracy: opts.escalationAccuracy ?? 0.85,
    noise: opts.noise ?? 0.1,
    useBandit: opts.useBandit ?? true,
    useTau: opts.useTau ?? true,
    window: opts.window ?? 20,
    costs: opts.costs ?? { decisionUsd: 0.00002, escalationUsd: 0.003 },
  };
  const worldRng = mulberry32(hashSeed('sim-world', o.seed));
  const rng = mulberry32(hashSeed('sim-steps', o.seed));
  const contexts = buildWorld(worldRng, o.contexts, o.candidatesPerContext);
  const bandit = new RecipeBandit({ seed: hashSeed('sim-bandit', o.seed), ...opts.bandit });
  const tau = new TauTuner(opts.tau);
  const steps: SimStep[] = [];
  let cost = 0;

  function step(): SimStep {
    const i = steps.length;
    const ctx = pick(rng, contexts);
    const prior = fakePrior(rng, ctx, o.priorAccuracy);
    const priorArgmax = argmax(prior);
    const confidence = Math.max(...prior.map((p) => p.probability));
    const z = gaussian(rng, 0, o.noise);
    const llmRoll = rng();
    const rewardOf = (r: string) => clamp01(ctx.trueMean[r] + z);

    const banditChoice = o.useBandit ? bandit.choose(ctx.key, prior).value : priorArgmax;
    const currentTau = tau.tau(ctx.tauKey);
    const escalated = o.useTau && confidence < currentTau;
    let choice = banditChoice;
    let source: DecisionSource = banditChoice !== priorArgmax ? 'bandit_override' : 'decisions_api';
    if (escalated) {
      choice = llmRoll < o.escalationAccuracy ? ctx.best : ctx.confusion;
      source = 'llm_escalation';
    }
    const reward = rewardOf(choice);
    const baselineReward = rewardOf(priorArgmax);
    if (o.useBandit) bandit.update(ctx.key, choice, reward);
    if (o.useTau) tau.record({ contextKey: ctx.tauKey, confidence, escalated, reward, baselineReward: escalated ? rewardOf(banditChoice) : undefined });
    cost += o.costs.decisionUsd + (escalated ? o.costs.escalationUsd : 0);

    const recent = steps.slice(Math.max(0, i - o.window + 1));
    const s: SimStep = {
      step: i,
      contextKey: ctx.key,
      prior,
      priorArgmax,
      best: ctx.best,
      banditChoice,
      choice,
      source,
      confidence,
      tau: currentTau,
      escalated,
      overridden: !escalated && banditChoice !== priorArgmax,
      reward,
      baselineReward,
      correct: choice === ctx.best,
      priorCorrect: priorArgmax === ctx.best,
      rollingReward: 0,
      rollingBaseline: 0,
      rollingCorrect: 0,
      rollingPriorCorrect: 0,
      rollingEscalation: 0,
      cumulativeCostUsd: cost,
    };
    const win = [...recent, s];
    s.rollingReward = avg(win.map((x) => x.reward));
    s.rollingBaseline = avg(win.map((x) => x.baselineReward));
    s.rollingCorrect = avg(win.map((x) => (x.correct ? 1 : 0)));
    s.rollingPriorCorrect = avg(win.map((x) => (x.priorCorrect ? 1 : 0)));
    s.rollingEscalation = avg(win.map((x) => (x.escalated ? 1 : 0)));
    steps.push(s);
    return s;
  }

  return {
    options: o,
    contexts,
    bandit,
    tau,
    steps,
    step,
    done: () => steps.length >= o.steps,
    summary: () => summarize(steps, tau, cost),
  };
}

function summarize(steps: SimStep[], tau: TauTuner, cost: number): SimSummary {
  const first = steps.slice(0, 50);
  const last = steps.slice(-50);
  return {
    steps: steps.length,
    meanReward: avg(steps.map((s) => s.reward)),
    meanBaseline: avg(steps.map((s) => s.baselineReward)),
    first50Reward: avg(first.map((s) => s.reward)),
    last50Reward: avg(last.map((s) => s.reward)),
    first50Baseline: avg(first.map((s) => s.baselineReward)),
    last50Baseline: avg(last.map((s) => s.baselineReward)),
    firstAgreement: avg(first.map((s) => (s.correct ? 1 : 0))),
    lastAgreement: avg(last.map((s) => (s.correct ? 1 : 0))),
    priorAgreement: avg(steps.map((s) => (s.priorCorrect ? 1 : 0))),
    escalationRateFirst50: avg(first.map((s) => (s.escalated ? 1 : 0))),
    escalationRateLast50: avg(last.map((s) => (s.escalated ? 1 : 0))),
    overrideRate: avg(steps.map((s) => (s.overridden ? 1 : 0))),
    costUsd: cost,
    finalTaus: tau.taus(),
  };
}

/** Run the whole simulation at once. */
export function simulate(opts: SimOptions = {}): SimResult {
  const sim = createSimulation(opts);
  while (!sim.done()) sim.step();
  return { steps: sim.steps, summary: sim.summary(), contexts: sim.contexts, bandit: sim.bandit, tau: sim.tau };
}
