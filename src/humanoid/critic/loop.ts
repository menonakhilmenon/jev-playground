// Actor-critic loop (docs/critic.md):
//   generate -> render -> critics -> proposer (director / rules) -> actor applies K edits -> re-render -> critics
//   re-score -> accept the best only if the ensemble improves (no critic drops by more than a margin) AND the held-out
//   judge (not used inside the loop) does not get worse -> repeat for N rounds or a time budget.
// fast mode: decision + motion critics, rule proposer ranked by the decision model; held-out = evidence-board
//   Decisions judge (stick board). quality mode: + vision critic and LLM director; held-out = astra pairwise.
import type { HumanoidClip, SequenceDecision } from '../types.js';
import type { MotionLibrary } from '../motionlib/library.js';
import { motionTrailsPng, speedPlotPng } from '../videojudge/evidence.js';
import { sampleTrace } from '../sample.js';
import { applyProposal, compileWithEdits, validateClip, describeOp } from './edits.js';
import { clipMoments, labelledStrip, type FrameFn, type Moment } from './context.js';
import { motionCritic, type MotionCriticResult } from './motion.js';
import { compareBeforeAfter, decisionCritic, rankEdits, type DecisionCriticResult } from './decision.js';
import { visionCompare, visionCritic } from './vision.js';
import { editType, llmDirector, ruleProposals } from './director.js';
import { heldOutAstra, heldOutVideoAbs, renderedBoard } from './heldout.js';
import { CriticStore, promptClass, refinementFrom } from './learn.js';
import { STRUCTURAL_OPS, type EditOp, type ActorCriticReport, CriticMode, CriticRound, CriticScores, Critique, EditProposal, HeldOutResult, TriedEdit } from './types.js';

export interface ActorCriticDeps {
  frames: FrameFn;
  library?: MotionLibrary | null;
  store?: CriticStore;
  /** Persist a PNG, return its URL (dashboard). */
  saveFrame?: (name: string, png: Buffer) => string | undefined;
  log?: (m: string) => void;
}

export interface ActorCriticOptions {
  mode?: CriticMode;
  rounds?: number;
  budgetMs?: number;
  /** Candidates evaluated per round. */
  k?: number;
  learn?: boolean;
  feedback?: string;
  /** Refinements applied before round 1 (labels, for the report). */
  applied?: string[];
}

interface Eval {
  decision: SequenceDecision;
  clip: HumanoidClip;
  moments: Moment[];
  front: Buffer[];
  motion: MotionCriticResult;
  dec: DecisionCriticResult;
  scores: CriticScores;
  hardFails: string[];
}

const W_DECISION = 0.5, W_MOTION = 0.5;
const isStructural = (op: EditOp) => (STRUCTURAL_OPS as readonly string[]).includes(op.op);
/** Decision-critic looks per version (averaged). */
export const DECISION_LOOKS = Number(process.env.CRITIC_DECISION_LOOKS ?? 2);

function averageLooks(xs: DecisionCriticResult[]): DecisionCriticResult {
  if (xs.length === 1) return xs[0];
  const mean = (f: (x: DecisionCriticResult) => Record<string, number>) => Object.fromEntries(Object.keys(f(xs[0])).map((k) => [k, xs.reduce((a, x) => a + (f(x)[k] ?? 0), 0) / xs.length]));
  return { ...xs[0], score: xs.reduce((a, x) => a + x.score, 0) / xs.length, parts: mean((x) => x.parts), probs: mean((x) => x.probs), latencyMs: Math.max(...xs.map((x) => x.latencyMs)), costUsd: xs.reduce((a, x) => a + x.costUsd, 0) };
}
/** An accepted edit must raise the ensemble by this much, and may not drop either critic by more than DROP_MAX. */
export const MIN_GAIN = 0.01;
export const DROP_MAX = 0.04;

export function ensembleOf(dec: number, motion: number): number { return W_DECISION * dec + W_MOTION * motion; }

/** Acceptance rule on the critics (the held-out judge is checked separately). Pure. */
export function criticsAccept(before: CriticScores, after: CriticScores): { ok: boolean; reason: string } {
  const g = after.ensemble - before.ensemble;
  if (g <= MIN_GAIN) return { ok: false, reason: `ensemble ${before.ensemble.toFixed(3)} -> ${after.ensemble.toFixed(3)}` };
  for (const k of ['decision', 'motion'] as const) {
    if (before[k] !== undefined && after[k] !== undefined && after[k]! < before[k]! - DROP_MAX) return { ok: false, reason: `${k} critic drops ${before[k]!.toFixed(3)} -> ${after[k]!.toFixed(3)}` };
  }
  return { ok: true, reason: `ensemble +${g.toFixed(3)}` };
}

export class ActorCritic {
  readonly store: CriticStore;
  constructor(readonly deps: ActorCriticDeps) { this.store = deps.store ?? new CriticStore(); }
  private log(m: string) { this.deps.log?.(m); }

  /** Render one version (serialized through the capturer) and run the motion critic. */
  async prepare(decision: SequenceDecision, clip: HumanoidClip, momentsIn?: Moment[]) {
    const moments = (momentsIn ?? clipMoments(decision, clip)).slice(0, 8);
    const sideM = moments.filter((m, i) => i % Math.max(1, Math.ceil(moments.length / 3)) === 0).slice(0, 3);
    const front = await this.deps.frames(clip, moments.map((m) => m.t), 'front34', { width: 280, height: 336 });
    // a second, jittered look (+1.5 frames): the decision model's answers flip on small picture changes, so each
    // version is scored twice and averaged (DECISION_LOOKS)
    const front2 = DECISION_LOOKS > 1 ? await this.deps.frames(clip, moments.map((m) => Math.min(clip.durationMs, m.t + 50)), 'front34', { width: 280, height: 336 }) : undefined;
    const side = await this.deps.frames(clip, sideM.map((m) => m.t), 'side', { width: 240, height: 288 });
    const trace = sampleTrace(clip, Math.max(48, Math.round(clip.durationMs / 50)));
    const trails = await labelledStrip([await motionTrailsPng(trace, { width: 1000, height: 380 }), await speedPlotPng(trace, { width: 1000, height: 260 })], ['', ''], { cols: 1, tile: [1000, 380] });
    const motion = motionCritic(decision, clip, { moments, library: this.deps.library ?? null });
    const hardFails = validateClip(clip, decision);
    return { decision, clip, moments, sideM, front, front2, side, trails, motion, hardFails };
  }

  /** The decision critic on a prepared version (Decisions API; runs concurrently across candidates). */
  async score(p: Awaited<ReturnType<ActorCritic['prepare']>>, feedback?: string): Promise<Eval> {
    const looks = await Promise.all([p.front, ...(p.front2 ? [p.front2] : [])].map((front) => decisionCritic({ decision: p.decision, clip: p.clip, moments: p.moments, front, side: p.side, sideMoments: p.sideM, trails: p.trails, ...(feedback ? { feedback } : {}) })));
    const dec = averageLooks(looks);
    const scores: CriticScores = { decision: dec.score, motion: p.motion.score, ensemble: ensembleOf(dec.score, p.motion.score), parts: { ...Object.fromEntries(Object.entries(dec.parts).map(([k, v]) => [`decision.${k}`, v])), ...Object.fromEntries(Object.entries(p.motion.parts).map(([k, v]) => [`motion.${k}`, v])) } };
    return { decision: p.decision, clip: p.clip, moments: p.moments, front: p.front, motion: p.motion, dec, scores, hardFails: p.hardFails };
  }

  /** Render + score one version with the in-loop critics (decision + motion). */
  async evaluate(decision: SequenceDecision, clip: HumanoidClip, feedback?: string, momentsIn?: Moment[]): Promise<Eval> {
    return this.score(await this.prepare(decision, clip, momentsIn), feedback);
  }

  async run(decision0: SequenceDecision, opts: ActorCriticOptions = {}): Promise<{ decision: SequenceDecision; clip: HumanoidClip; report: ActorCriticReport }> {
    const T0 = performance.now();
    const mode = opts.mode ?? 'fast';
    const rounds = Math.max(1, Math.min(6, opts.rounds ?? (mode === 'fast' ? 2 : 3)));
    const budget = opts.budgetMs ?? (mode === 'fast' ? 45_000 : 240_000);
    const K = opts.k ?? (mode === 'fast' ? 6 : 5);
    const pclass = promptClass(decision0);
    let cost = 0;
    let cur = await this.evaluate(decision0, compileWithEdits(decision0), opts.feedback);
    cost += cur.dec.costUsd;
    const initial = cur.scores;
    const report: ActorCriticReport = { mode, rounds: [], initial, final: initial, accepted: [], stopReason: 'rounds', latencyMs: 0, costUsd: 0, ...(opts.applied?.length ? { applied: opts.applied } : {}) };
    const tried = new Set<string>();
    const rejected: string[] = [];
    const agreement: Array<{ dDec: number; dMot: number; held?: boolean; heldDelta?: number; vote?: number }> = [];
    let stale = 0;
    const tag = `${Date.now().toString(36)}`;
    for (let n = 1; n <= rounds; n++) {
      if (performance.now() - T0 > budget) { report.stopReason = 'time budget'; break; }
      const rt0 = performance.now();
      let rcost = 0;
      // 1. critiques (+ vision in quality mode)
      let critiques: Critique[] = [...cur.motion.critiques, ...cur.dec.critiques];
      let diagnosis = '';
      if (mode === 'quality') {
        try {
          const board = await renderedBoard(cur.clip, (c, t, v, s) => this.deps.frames(c, t, v, s));
          const strip = await labelledStrip(cur.front, cur.moments.map((m) => `${m.label} ${(m.t / 1000).toFixed(2)}s`), { cols: Math.min(8, cur.front.length), tile: [170, 204] });
          const v = await visionCritic({ decision: cur.decision, clip: cur.clip, board, strip, ...(opts.feedback ? { feedback: opts.feedback } : {}) });
          rcost += v.costUsd;
          diagnosis = v.looksLike;
          critiques = [...v.critiques, ...critiques];
        } catch (e) { this.log(`critic: vision failed: ${(e as Error).message}`); }
      }
      critiques.sort((a, b) => b.severity * b.confidence - a.severity * a.confidence);
      // 2. proposals
      let proposals: EditProposal[] = [];
      if (mode === 'quality') {
        try {
          const dr = await llmDirector(cur.decision, cur.clip, critiques.slice(0, 24), rejected);
          rcost += dr.costUsd;
          diagnosis = diagnosis ? `${diagnosis} | director: ${dr.diagnosis}` : dr.diagnosis;
          proposals = dr.proposals;
        } catch (e) { this.log(`critic: director failed: ${(e as Error).message}`); }
      }
      const rules = ruleProposals(cur.decision, cur.clip, critiques, cur.moments, (t) => this.store.prior(pclass, t), tried);
      // quality: the director's best 3, then the measured (rule) candidates; fast: rules only
      proposals = [...proposals.slice(0, 3), ...rules.filter((r) => !proposals.some((p) => p.label === r.label))];
      proposals = proposals.filter((p) => !tried.has(p.label));
      if (!proposals.length) { report.stopReason = 'nothing left to try'; break; }
      // fast mode: the decision model ranks the rule candidates (choice, options in the proposer's order)
      if (mode === 'fast' && proposals.length > K) {
        const top = proposals.slice(0, 8);
        try {
          const rk = await rankEdits(cur.decision.prompt, critiques.slice(0, 8).map((c) => `${c.part}: ${c.issue} -> ${c.direction}`), top.map((p) => ({ id: p.id, label: p.label })), cur.front.slice(0, 6));
          rcost += rk.costUsd;
          for (const p of top) p.prior = 0.5 * p.prior + 0.5 * (rk.probs[p.id] ?? 0);
          proposals = [...top.sort((a, b) => b.prior - a.prior), ...proposals.slice(8)];
        } catch (e) { this.log(`critic: rank failed: ${(e as Error).message}`); }
      }
      const cands = proposals.slice(0, K);
      // 3. actor applies, validate, critics re-score
      const triedR: TriedEdit[] = [];
      const evals: Array<{ p: EditProposal; e: Eval }> = [];
      const prepared: Array<{ p: EditProposal; prep: Awaited<ReturnType<ActorCritic['prepare']>> }> = [];
      for (const p of cands) {
        tried.add(p.label);
        let applied;
        try { applied = applyProposal(cur.decision, p.ops); } catch (e) { triedR.push({ proposal: p, invalid: `apply failed: ${(e as Error).message}`, accepted: false, reason: 'apply failed' }); continue; }
        if (applied.skipped.length === p.ops.length) { triedR.push({ proposal: p, invalid: `not applicable: ${applied.skipped.join('; ')}`, accepted: false, reason: 'not applicable' }); continue; }
        if (applied.clip.id === cur.clip.id) { triedR.push({ proposal: p, invalid: 'no change', accepted: false, reason: 'no change' }); continue; }
        const hf = validateClip(applied.clip, applied.decision);
        if (hf.length > cur.hardFails.length) { triedR.push({ proposal: p, invalid: `Tier 1: ${hf.join(', ')}`, accepted: false, reason: 'hard fail' }); continue; }
        try { prepared.push({ p, prep: await this.prepare(applied.decision, applied.clip, cur.moments) }); } catch (err) { triedR.push({ proposal: p, invalid: `render failed: ${(err as Error).message}`, accepted: false, reason: 'render failed' }); }
      }
      await Promise.all(prepared.map(async ({ p, prep }) => {
        try {
          const e = await this.score(prep, opts.feedback);
          rcost += e.dec.costUsd;
          evals.push({ p, e });
          const ca = criticsAccept(cur.scores, e.scores);
          agreement.push({ dDec: e.scores.decision! - cur.scores.decision!, dMot: e.scores.motion! - cur.scores.motion! });
          triedR.push({ proposal: p, scores: e.scores, accepted: false, reason: ca.reason });
        } catch (err) { triedR.push({ proposal: p, invalid: `evaluate failed: ${(err as Error).message}`, accepted: false, reason: 'evaluate failed' }); }
      }));
      // composition: the two best improving edits together
      const improving = evals.filter((x) => criticsAccept(cur.scores, x.e.scores).ok).sort((a, b) => b.e.scores.ensemble - a.e.scores.ensemble);
      // (never two steps of the same edit kind on the same target: they would stack past the step the critics scored)
      const kind = (op: EditOp) => `${op.op}:${'part' in op ? op.part : ''}:${'target' in op ? JSON.stringify(op.target) : ''}`;
      const clash = improving.length >= 2 && improving[0].p.ops.some((a) => improving[1].p.ops.some((b) => kind(a) === kind(b)));
      if (improving.length >= 2 && !clash && performance.now() - T0 < budget) {
        const ops = [...improving[0].p.ops, ...improving[1].p.ops];
        const p: EditProposal = { id: `${improving[0].p.id}+${improving[1].p.id}`, ops, label: ops.map(describeOp).join('; '), prior: 1, answers: [...improving[0].p.answers, ...improving[1].p.answers], source: improving[0].p.source };
        try {
          const applied = applyProposal(cur.decision, ops);
          if (validateClip(applied.clip, applied.decision).length <= cur.hardFails.length) {
            const e = await this.evaluate(applied.decision, applied.clip, opts.feedback, cur.moments);
            rcost += e.dec.costUsd;
            evals.push({ p, e });
            triedR.push({ proposal: p, scores: e.scores, accepted: false, reason: criticsAccept(cur.scores, e.scores).reason });
            if (criticsAccept(cur.scores, e.scores).ok) improving.unshift({ p, e }), improving.sort((a, b) => b.e.scores.ensemble - a.e.scores.ensemble);
          }
        } catch { /* composition failed: keep singles */ }
      }
      // 4. held-out judge + the decision model's before / after vote on the best candidates
      let winner: { p: EditProposal; e: Eval } | undefined;
      let held: HeldOutResult | undefined;
      for (const cand of improving.slice(0, 2)) {
        try {
          const vote = await compareBeforeAfter(cur.decision.prompt, await labelledStrip(cur.front, cur.moments.map((m) => m.label), { cols: 4 }), await labelledStrip(cand.e.front, cand.e.moments.map((m) => m.label), { cols: 4 }));
          rcost += vote.costUsd;
          held = mode === 'quality'
            ? await heldOutAstra(cur.decision.prompt, await renderedBoard(cur.clip, (c, t, v, s) => this.deps.frames(c, t, v, s)), await renderedBoard(cand.e.clip, (c, t, v, s) => this.deps.frames(c, t, v, s)))
            : await heldOutVideoAbs(cur.decision.prompt, cur.clip, cand.e.clip);
          rcost += held.costUsd;
          const ag = agreement.find((x) => Math.abs(x.dDec - (cand.e.scores.decision! - cur.scores.decision!)) < 1e-9 && x.held === undefined);
          if (ag) { ag.held = held.ok; ag.heldDelta = held.after !== undefined ? held.after - held.before! : held.verdict === 'after' ? 1 : held.verdict === 'before' ? -1 : 0; ag.vote = vote.pAfter; }
          const t = triedR.find((x) => x.proposal.id === cand.p.id)!;
          const voteOk = vote.pAfter >= 0.4;
          // a structural candidate also needs the vision critic not to prefer the version before it (both orders)
          let visionOk = true;
          if (held.ok && voteOk && cand.p.ops.some(isStructural) && process.env.CRITIC_STRUCTURAL_VISION !== '0') {
            try {
              const vc = await visionCompare({ decision: cur.decision, before: await labelledStrip(cur.front, cur.moments.map((m) => m.label), { cols: 4 }), after: await labelledStrip(cand.e.front, cand.e.moments.map((m) => m.label), { cols: 4 }), change: cand.p.label });
              rcost += vc.costUsd;
              visionOk = vc.verdict !== 'before';
              t.reason = `${t.reason}; vision ${vc.verdict}`;
            } catch (e) { this.log(`critic: vision compare failed: ${(e as Error).message}`); visionOk = false; }
          }
          if (held.ok && voteOk && !visionOk) { t.reason = `${t.reason}; rejected by the vision critic (prefers before)`; continue; }
          if (held.ok && voteOk) { winner = cand; t.reason = `${t.reason}; held-out ${held.kind === 'astra_pair' ? held.verdict : `${held.before!.toFixed(3)} -> ${held.after!.toFixed(3)}`}; vote ${vote.pAfter.toFixed(2)}`; break; }
          t.reason = `${t.reason}; rejected by ${!held.ok ? `the held-out judge (${held.kind === 'astra_pair' ? `prefers before` : `${held.before!.toFixed(3)} -> ${held.after!.toFixed(3)}`})` : `the before/after vote (${vote.pAfter.toFixed(2)})`}`;
        } catch (e) { this.log(`critic: held-out failed: ${(e as Error).message}`); }
      }
      // 5. frames for the dashboard: before / after at the edit's moment
      for (const t of triedR) {
        const ev = evals.find((x) => x.p.id === t.proposal.id);
        if (!ev || !this.deps.saveFrame) continue;
        const i = Math.max(0, cur.moments.findIndex((m) => m.t >= (ev.p.ops.map((o) => ('t0' in o && typeof o.t0 === 'number' ? o.t0 : undefined)).find((x) => x !== undefined) ?? 0)));
        const fb = this.deps.saveFrame(`ac_${tag}_r${n}_before_${i}`, cur.front[i]);
        const fa = this.deps.saveFrame(`ac_${tag}_r${n}_${ev.p.id.replace(/\W/g, '_')}_${i}`, ev.e.front[i]);
        t.frames = { ...(fb ? { before: fb } : {}), ...(fa ? { after: fa } : {}), t: cur.moments[i]?.t ?? 0 };
      }
      const before = cur.scores;
      if (winner) {
        const t = triedR.find((x) => x.proposal.id === winner!.p.id)!;
        t.accepted = true;
        report.accepted.push(winner.p);
        for (const op of winner.p.ops) this.store.updatePrior(pclass, editType(op), 1);
        cur = winner.e;
        stale = 0;
      } else stale++;
      for (const x of triedR) if (!x.accepted) { rejected.push(x.proposal.label); for (const op of x.proposal.ops) if (x.scores) this.store.updatePrior(pclass, editType(op), 0); }
      cost += rcost;
      const round: CriticRound = { n, critiques: critiques.slice(0, 20), tried: triedR, scoresBefore: before, scoresAfter: cur.scores, ...(held ? { heldOut: held } : {}), accepted: !!winner, latencyMs: performance.now() - rt0, costUsd: rcost };
      if (diagnosis) (round as CriticRound & { diagnosis?: string }).diagnosis = diagnosis;
      report.rounds.push(round);
      this.log(`critic r${n} (${mode}): ${triedR.length} tried, ${winner ? `accepted "${winner.p.label}" ${before.ensemble.toFixed(3)} -> ${cur.scores.ensemble.toFixed(3)}` : 'none accepted'} (${Math.round(round.latencyMs)} ms, $${rcost.toFixed(4)})`);
      if (stale >= 2) { report.stopReason = 'no improvement in 2 rounds'; break; }
    }
    report.final = cur.scores;
    // learning
    if (opts.learn !== false) {
      try {
        this.store.savePriors();
        const gains = report.rounds.filter((r) => r.accepted).map((r) => ({ label: r.tried.find((t) => t.accepted)!.proposal.label, gain: +(r.scoresAfter.ensemble - r.scoresBefore.ensemble).toFixed(4) }));
        const anchor = (cur.decision.plan as { anchor?: { card: { id: string } } }).anchor;
        let refined = false;
        if (anchor && report.accepted.length) {
          const r = refinementFrom(decision0, cur.decision, this.store.refinement(anchor.card.id), gains);
          if (r) { this.store.saveRefinement(r); refined = true; }
        }
        report.learned = { ...(anchor ? { cardId: anchor.card.id } : {}), promptClass: pclass, refinement: refined, priors: report.rounds.reduce((a, r) => a + r.tried.filter((t) => t.scores).length, 0) };
      } catch (e) { this.log(`critic: learning failed: ${(e as Error).message}`); }
    }
    const withHeld = agreement.filter((a) => a.held !== undefined);
    const sgn = (x: number) => (x > 0.005 ? 1 : x < -0.005 ? -1 : 0);
    report.agreement = {
      n: agreement.length,
      decision_vs_motion: agreement.length ? agreement.filter((a) => sgn(a.dDec) === sgn(a.dMot)).length / agreement.length : NaN,
      heldout_n: withHeld.length,
      heldout_agrees: withHeld.length ? withHeld.filter((a) => a.held).length / withHeld.length : NaN,
      vote_agrees: withHeld.length ? withHeld.filter((a) => (a.vote ?? 0.5) >= 0.5).length / withHeld.length : NaN,
    };
    report.latencyMs = performance.now() - T0;
    report.costUsd = cost;
    return { decision: cur.decision, clip: cur.clip, report };
  }
}
