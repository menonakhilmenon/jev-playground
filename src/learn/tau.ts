// Per-context escalation threshold (tau). Escalate to System 2 when decision confidence < tau.
//
// Update rule (evaluated after each record, on evidence gathered since the last change in that context):
//   RAISE  tau by `step` if the "marginal" acts -- non-escalated cases with confidence in [tau, tau + band) --
//          have >= minSamples and mean reward < target. (We are acting on shaky cases and they look bad.)
//   LOWER  tau by `step` if escalations have >= minSamples and their mean gain over the decision model is
//          < minGain. (Escalating isn't buying anything.) Gain = reward - baselineReward when the caller knows
//          what the decision model's pick would have scored; otherwise reward - mean(non-escalated rewards).
//   tau is clamped to [minTau, maxTau]. After a change the evidence for that context is cleared.

export interface TauOptions {
  initialTau?: number;   // default 0.6
  minTau?: number;       // default 0.3
  maxTau?: number;       // default 0.9
  target?: number;       // default 0.7
  step?: number;         // default 0.05
  band?: number;         // default 0.15
  minSamples?: number;   // default 4
  minGain?: number;      // default 0.05
}

export interface TauRecord {
  contextKey: string;
  confidence: number;
  escalated: boolean;
  reward: number;
  /** Reward the decision model's own pick got/would get, if known (e.g. judged both). */
  baselineReward?: number;
}

export interface TauHistoryPoint {
  step: number;           // global record index
  contextKey: string;
  tau: number;
  change: 'raise' | 'lower' | 'none';
  reason: string;
}

interface Ctx {
  tau: number;
  marginal: number[];       // rewards of non-escalated cases in [tau, tau+band)
  acted: number[];          // rewards of all non-escalated cases (rolling, for baseline)
  gains: number[];          // escalation gains
  n: number;
}

export class TauTuner {
  readonly opts: Required<TauOptions>;
  private ctx = new Map<string, Ctx>();
  private hist: TauHistoryPoint[] = [];
  private steps = 0;

  constructor(opts: TauOptions = {}) {
    this.opts = {
      initialTau: opts.initialTau ?? 0.6,
      minTau: opts.minTau ?? 0.3,
      maxTau: opts.maxTau ?? 0.9,
      target: opts.target ?? 0.7,
      step: opts.step ?? 0.05,
      band: opts.band ?? 0.15,
      minSamples: opts.minSamples ?? 4,
      minGain: opts.minGain ?? 0.05,
    };
  }

  tau(contextKey: string): number {
    return this.ctx.get(contextKey)?.tau ?? this.clamp(this.opts.initialTau);
  }

  shouldEscalate(contextKey: string, confidence: number): boolean {
    return confidence < this.tau(contextKey);
  }

  /** Record an outcome; returns the (possibly updated) tau for the context. */
  record(r: TauRecord): number {
    const c = this.get(r.contextKey);
    const reward = clamp01(r.reward);
    c.n++;
    this.steps++;
    let change: TauHistoryPoint['change'] = 'none';
    let reason = '';
    if (!r.escalated) {
      c.acted.push(reward);
      if (c.acted.length > 30) c.acted.shift();
      if (r.confidence >= c.tau && r.confidence < c.tau + this.opts.band) c.marginal.push(reward);
    } else {
      const base = r.baselineReward ?? (c.acted.length ? mean(c.acted) : this.opts.target);
      c.gains.push(reward - clamp01(base));
    }

    if (c.marginal.length >= this.opts.minSamples && mean(c.marginal) < this.opts.target) {
      change = 'raise';
      reason = `marginal acts (conf ${c.tau.toFixed(2)}-${(c.tau + this.opts.band).toFixed(2)}) mean reward ${mean(c.marginal).toFixed(2)} < target ${this.opts.target}`;
      c.tau = this.clamp(c.tau + this.opts.step);
    } else if (c.gains.length >= this.opts.minSamples && mean(c.gains) < this.opts.minGain) {
      change = 'lower';
      reason = `escalations gained ${mean(c.gains).toFixed(2)} over decision model (< ${this.opts.minGain})`;
      c.tau = this.clamp(c.tau - this.opts.step);
    } else if (c.marginal.length >= this.opts.minSamples * 2) {
      // Marginal acts are fine; let old evidence age out so we keep reacting to drift.
      c.marginal.shift();
    }
    if (c.gains.length > this.opts.minSamples * 2) c.gains.shift();
    if (change !== 'none') {
      c.marginal = [];
      c.gains = [];
    }
    this.hist.push({ step: this.steps, contextKey: r.contextKey, tau: c.tau, change, reason });
    return c.tau;
  }

  /** Current taus per context. */
  taus(): Record<string, number> {
    return Object.fromEntries([...this.ctx].map(([k, v]) => [k, v.tau]));
  }

  /** Every record's resulting tau (for charting); `changesOnly` filters to raise/lower points. */
  history(changesOnly = false): TauHistoryPoint[] {
    return changesOnly ? this.hist.filter((h) => h.change !== 'none') : this.hist.slice();
  }

  toJSON() {
    return { opts: this.opts, taus: this.taus() };
  }

  static fromJSON(state: { opts: TauOptions; taus: Record<string, number> }): TauTuner {
    const t = new TauTuner(state.opts);
    for (const [k, tau] of Object.entries(state.taus)) t.get(k).tau = t.clamp(tau);
    return t;
  }

  private get(k: string): Ctx {
    let c = this.ctx.get(k);
    if (!c) {
      c = { tau: this.clamp(this.opts.initialTau), marginal: [], acted: [], gains: [], n: 0 };
      this.ctx.set(k, c);
    }
    return c;
  }

  private clamp(t: number): number {
    return Math.round(Math.max(this.opts.minTau, Math.min(this.opts.maxTau, t)) * 1000) / 1000;
  }
}

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}
function clamp01(x: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0));
}
