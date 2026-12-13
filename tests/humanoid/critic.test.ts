// Actor-critic generation (docs/critic.md): edit space (bounded, composable, feasible), reference critic, proposers,
// acceptance rule, learning round trip, decision-critic predicates (fake Decisions API), dashboard helpers.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DecisionAnswer, DecisionQuestion, DecisionsRequest, DecisionsResult } from '../../src/decide/client.js';
import { stageCard } from '../../src/humanoid/anchor/stage.js';
import { CardStore } from '../../src/humanoid/anchor/store.js';
import { planAnchor, type MoveCard, type PlanAnchor } from '../../src/humanoid/anchor/types.js';
import { normalizeScript, scriptToPlan } from '../../src/humanoid/direct/index.js';
import { HumanoidRulesProvider } from '../../src/humanoid/direct/rules.js';
import { poseMeta, registerCustomPose } from '../../src/humanoid/poses.js';
import type { BeatPlan, BeatScript, SequenceDecision } from '../../src/humanoid/types.js';
import { applyClipOps, applyProposal, clampOp, compileWithEdits, describeOp, EDIT_LIMITS, validateClip } from '../../src/humanoid/critic/edits.js';
import { clipSkel, danceFeatures, robustZ } from '../../src/humanoid/critic/dancefeat.js';
import { loadDanceStats, motionCritic } from '../../src/humanoid/critic/motion.js';
import { clipMoments } from '../../src/humanoid/critic/context.js';
import { editType, fromFlat, ruleProposals, scaleOp } from '../../src/humanoid/critic/director.js';
import { criticsAccept, ensembleOf } from '../../src/humanoid/critic/loop.js';
import { applyRefinement, CriticStore, promptClass, refinementFrom } from '../../src/humanoid/critic/learn.js';
import { buildPredicates, decisionCritic, partOfText } from '../../src/humanoid/critic/decision.js';
import { readPickleArrays } from '../../src/humanoid/critic/pklarrays.js';
import { parseActorCritic } from '../../src/server/humanoid.js';
import { criticHeadline, loadActorCritic, triedLine } from '../../src/app/humanoid/critic.js';
import type { ActorCriticReport, Critique } from '../../src/humanoid/critic/types.js';

const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const GANGNAM = new CardStore().get('gangnam_style')!;
const HOLD = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };
const raw = (o: Omit<Partial<BeatScript>, 'body'> & { body: Partial<BeatScript['body']> }) => ({
  action: 'x', intent: '', emotion: null, startS: 0, endS: 1, holdS: 1, lead: 'hips', dominantHand: 'both', anticipation: 'small', accent: 'snappy',
  gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: false, ...o, body: { ...HOLD, ...o.body },
});
const fakeCall = (p = 0.9) => (async (req: DecisionsRequest): Promise<DecisionsResult> => {
  const answers = (req.questions as DecisionQuestion[]).map((q) => {
    const values = q.type === 'choice' ? q.choices.map((c) => c.value) : [];
    const v = q.name === 'dance_energy' ? 'high' : values[0];
    return q.type === 'predicate' ? ({ type: 'predicate', name: q.name, probability: q.name.startsWith('mist_') ? 1 - p : p } as DecisionAnswer) : ({ type: 'choice', name: q.name, choice: v, confidence: 0.9, probabilities: values.map((x) => ({ value: x, probability: x === v ? 0.9 : 0.05 })) } as DecisionAnswer);
  });
  return { model: 'fake', answers, byName: Object.fromEntries(answers.map((a) => [a.name, a])), usage: { input_tokens: 10 }, latencyMs: 1, costUsd: 0, attempts: 1, raw: {} } as DecisionsResult;
}) as never;

let cached: SequenceDecision | undefined;
async function gangnam(): Promise<SequenceDecision> {
  if (cached) return cached;
  const script = normalizeScript({
    character: { emotion: 'joyful', energy: 0.9, style: 'adult', archetype: 'dancer', adjectives: ['bouncy'] },
    beats: [
      raw({ action: 'drops into the riding stance and gallops with crossed reins', startS: 0, endS: 0.9, holdS: 3.6, body: { spine: 'lean forward', left_arm: 'cross the wrists in front of the belly', right_arm: 'cross the wrists under the left', legs: 'wide riding squat, gallop side to side' } }),
      raw({ action: 'keeps galloping and twirls a lasso overhead', startS: 4.5, endS: 5.1, holdS: 3.6, returnToRest: true, body: { left_arm: 'hand forward as a rein', right_arm: 'raise the arm overhead and circle', legs: 'keep the gallop' } }),
    ],
  }, 'do the gangnam style');
  const card: MoveCard = GANGNAM;
  const plan = scriptToPlan(script, 'do the gangnam style', { latencyMs: 0 });
  const anchor: PlanAnchor = { card, detection: { pNamed: 1, moveClass: card.class, moveId: card.id, detected: true, via: 'keyword', latencyMs: 0, costUsd: 0 }, beats: [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }], latencyMs: { detect: 0, card: 0, validate: 0, total: 0 }, cardCached: true, costUsd: 0 };
  const p = { ...plan, anchor } as BeatPlan;
  const r = await stageCard({ ...new HumanoidRulesProvider().decideSync(p, POSES), plan: p }, { callFn: fakeCall() });
  for (const b of r.decision.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  cached = r.decision;
  return r.decision;
}
const acting = (): SequenceDecision => {
  const plan: BeatPlan = { prompt: 'waves hello then points to the left', beats: [{ index: 0, phrase: 'waves hello' }, { index: 1, phrase: 'points to the left' }], source: 'rules', latencyMs: 0 };
  return new HumanoidRulesProvider().decideSync(plan, POSES);
};
const feat = (d: SequenceDecision) => { const c = compileWithEdits(d); return danceFeatures(clipSkel(c, 30, 1000, c.durationMs - 500)); };

describe('edit space', () => {
  it('clamps every op to its limits and describes it', () => {
    expect(clampOp({ op: 'pose', target: { key: '*' }, part: 'left_arm', param: 'upper_raise', delta: 90 })).toMatchObject({ delta: EDIT_LIMITS.poseDeg });
    expect(clampOp({ op: 'legs', target: { key: '*' }, width: 3, depth: -1 })).toMatchObject({ width: EDIT_LIMITS.legWidth[1], depth: -EDIT_LIMITS.legDepth });
    expect(clampOp({ op: 'lag', part: 'head', ms: 999 })).toMatchObject({ ms: EDIT_LIMITS.lagMs });
    expect(clampOp({ op: 'amplitude', part: 'spine', scale: 9 })).toMatchObject({ scale: EDIT_LIMITS.amplitude[1] });
    expect(describeOp({ op: 'footwork', dip: 1.4 })).toMatch(/bounce \+40%/);
  });

  it('card edits recompile through the engine: narrower / taller legs, deeper bounce; feasible, no new hard fails', async () => {
    const d = await gangnam();
    const base = compileWithEdits(d);
    const f0 = feat(d);
    expect(validateClip(base, d)).toEqual([]);
    const legs = applyProposal(d, [{ op: 'legs', target: { key: '*' }, width: 0.75, depth: -0.08 }]);
    expect(legs.skipped).toEqual([]);
    expect(legs.clip.id).not.toBe(base.id);
    expect(validateClip(legs.clip, legs.decision)).toEqual([]);
    const f1 = feat(legs.decision);
    expect(f1.stance_width).toBeLessThan(f0.stance_width - 0.1);
    expect(f1.knee_flex_mean).toBeLessThan(f0.knee_flex_mean - 4);
    const dip = applyProposal(d, [{ op: 'footwork', dip: 1.8 }]);
    expect(feat(dip.decision).bounce_amp).toBeGreaterThan(f0.bounce_amp * 1.2);
    // the card on the edited decision carries the new key-pose joints (what learning persists)
    expect(JSON.stringify(planAnchor(legs.decision.plan)!.card.keyPoses)).not.toBe(JSON.stringify(planAnchor(d.plan)!.card.keyPoses));
    // the input decision is not mutated
    expect(compileWithEdits(d).id).toBe(base.id);
  }, 20000); // compiles dance runs (24 keys per count since docs/jitter.md): over 5 s under a loaded full run

  it('clip ops replay on the baked clip deterministically and are stored on the decision', async () => {
    const d = await gangnam();
    const ops = [{ op: 'lag' as const, part: 'head' as const, ms: 80 }, { op: 'amplitude' as const, part: 'spine' as const, scale: 1.5 }];
    const a = applyProposal(d, ops), b = applyProposal(d, ops);
    expect(a.clip.id).toBe(b.clip.id);
    expect(a.clip.id).toContain('~c');
    expect(compileWithEdits(a.decision).id).toBe(a.clip.id);
    expect(feat(a.decision).trunk_lean_std).toBeGreaterThan(feat(d).trunk_lean_std);
    expect(validateClip(a.clip, a.decision)).toEqual([]);
    // no ops: identity
    const c = compileWithEdits(d);
    expect(applyClipOps(c, []).id).toBe(c.id);
  });

  it('acting decisions: beat pose targets and timing', () => {
    const d = acting();
    const r = applyProposal(d, [{ op: 'pose', target: { beat: 0 }, part: 'right_arm', param: 'upper_raise', delta: 15 }]);
    expect(r.skipped).toEqual([]);
    expect(r.clip.id).not.toBe(compileWithEdits(d).id);
    expect(validateClip(r.clip, r.decision)).toEqual([]);
    // dance-only ops are skipped on acting clips
    expect(applyProposal(d, [{ op: 'footwork', dip: 1.5 }]).skipped.length).toBe(1);
  });
});

describe('reference critic (motion)', () => {
  it('dance statistics from AIST++ are present and robust z behaves', () => {
    const s = loadDanceStats();
    expect(s).not.toBeNull();
    const st = s!.sets.aist_basic.knee_flex_mean;
    expect(st.n).toBeGreaterThan(500);
    expect(Math.abs(robustZ(st.median, st))).toBeLessThan(1e-9);
    expect(robustZ(st.p90 * 2, st)).toBeGreaterThan(2);
  });

  it('flags the over-deep, over-wide gangnam squat with leg suggestions; deterministic', async () => {
    const d = await gangnam();
    const c = compileWithEdits(d);
    const m = motionCritic(d, c, { moments: clipMoments(d, c), library: null });
    expect(m.score).toBeGreaterThan(0);
    expect(m.score).toBeLessThan(1);
    const legs = m.critiques.filter((x) => x.part === 'legs');
    expect(legs.some((x) => /knee|stance/i.test(x.issue))).toBe(true);
    expect(legs.some((x) => x.suggest?.some((o) => o.op === 'legs'))).toBe(true);
    expect(motionCritic(d, c, { moments: clipMoments(d, c), library: null }).score).toBe(m.score);
    // the narrower, taller stance is closer to real dancers
    const e = applyProposal(d, [{ op: 'legs', target: { key: '*' }, width: 0.75, depth: -0.08 }]);
    expect(motionCritic(e.decision, e.clip, { moments: clipMoments(d, c), library: null }).parts.dance_stats).toBeGreaterThan(m.parts.dance_stats);
  });
});

describe('proposers', () => {
  it('rule proposer turns critiques into bounded, de-duplicated candidates ranked by severity x prior', async () => {
    const d = await gangnam();
    const c = compileWithEdits(d);
    const m = motionCritic(d, c, { moments: clipMoments(d, c), library: null });
    const crit: Critique[] = [...m.critiques, { critic: 'user', t0: 0, t1: 4000, part: 'spine', issue: 'too stiff', direction: 'more torso bounce', severity: 0.6, confidence: 1 }];
    const ps = ruleProposals(d, c, crit, clipMoments(d, c), () => 0.5, new Set());
    expect(ps.length).toBeGreaterThan(2);
    expect(new Set(ps.map((p) => p.label)).size).toBe(ps.length);
    for (let i = 1; i < ps.length; i++) expect(ps[i - 1].prior).toBeGreaterThanOrEqual(ps[i].prior);
    for (const p of ps) for (const op of p.ops) expect(clampOp(op)).toEqual(op);
    // a learned prior of 0 for an edit type sinks it
    const t = editType(ps[0].ops[0]);
    const ps2 = ruleProposals(d, c, crit, clipMoments(d, c), (x) => (x === t ? 0.01 : 0.5), new Set());
    expect(ps2[0].label).not.toBe(ps[0].label);
  });

  it('director flat edits map to typed ops; scaleOp doubles the step', () => {
    const z = { key: '', beat: -1, part: '', param: '', value: 0, value2: 0, value3: 0, t0_s: -1, t1_s: -1 };
    expect(fromFlat({ ...z, op: 'legs', key: '*', value: 0.85, value2: -0.04 }, { dance: true })).toEqual({ op: 'legs', target: { key: '*' }, width: 0.85, depth: -0.04 });
    expect(fromFlat({ ...z, op: 'pose', key: 'reins_left', part: 'left_arm', param: 'fore_raise', value: 10 }, { dance: true })).toMatchObject({ op: 'pose', param: 'fore_raise', delta: 10 });
    expect(fromFlat({ ...z, op: 'pose', key: 'x', part: 'left_arm', param: 'lean', value: 10 }, { dance: true })).toBeUndefined();
    expect(fromFlat({ ...z, op: 'footwork', param: 'dip', value: 1.4 }, { dance: false })).toBeUndefined();
    expect(fromFlat({ ...z, op: 'lag', part: 'head', value: 60, t0_s: 1, t1_s: 2 }, { dance: true })).toEqual({ op: 'lag', part: 'head', ms: 60, t0: 1000, t1: 2000 });
    expect(scaleOp({ op: 'legs', target: { key: '*' }, width: 0.85 }, 2)).toMatchObject({ width: 0.7 });
    expect((scaleOp({ op: 'footwork', dip: 1.4 }, 2) as { dip: number }).dip).toBeCloseTo(1.8);
  });
});

describe('acceptance rule', () => {
  const S = (dec: number, mot: number) => ({ decision: dec, motion: mot, ensemble: ensembleOf(dec, mot), parts: {} });
  it('needs an ensemble gain above the margin and no critic collapsing', () => {
    expect(criticsAccept(S(0.5, 0.6), S(0.56, 0.6)).ok).toBe(true);
    expect(criticsAccept(S(0.5, 0.6), S(0.505, 0.6)).ok).toBe(false);
    // the motion critic likes it a lot but the decision critic drops: rejected (no gaming one critic)
    expect(criticsAccept(S(0.5, 0.6), S(0.44, 0.75)).ok).toBe(false);
  });
});

describe('learning', () => {
  it('refinement round trip: accepted card edits persist and re-apply to a fresh staging', async () => {
    const d = await gangnam();
    const e = applyProposal(d, [{ op: 'legs', target: { key: '*' }, width: 0.8 }, { op: 'footwork', dip: 1.4 }, { op: 'lag', part: 'head', ms: 60, t0: 1000, t1: 5000 }]);
    const r = refinementFrom(d, e.decision, undefined, [{ label: 'x', gain: 0.03 }])!;
    expect(r.cardId).toBe('gangnam_style');
    expect(Object.keys(r.keyPoses).length).toBeGreaterThan(0);
    expect(r.dance?.footwork).toBeDefined();
    expect(r.clipOps).toEqual([{ op: 'lag', part: 'head', ms: 60 }]);
    const store = new CriticStore(mkdtempSync(join(tmpdir(), 'critic-store-')));
    store.saveRefinement(r);
    const back = applyRefinement(d, store.refinement('gangnam_style'));
    expect(back.applied.length).toBeGreaterThan(0);
    const f = feat(back.decision), f0 = feat(d), fe = feat(e.decision);
    expect(f.stance_width).toBeLessThan(f0.stance_width - 0.05);
    expect(Math.abs(f.stance_width - fe.stance_width)).toBeLessThan(0.05);
    expect(validateClip(compileWithEdits(back.decision), back.decision)).toEqual([]);
    // other cards / unanchored decisions are untouched
    expect(applyRefinement(acting(), r).applied).toEqual([]);
  });

  it('edit-type priors: bandit posterior moves with accept / reject and persists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'critic-priors-'));
    const s = new CriticStore(dir);
    expect(s.prior('move:dance', 'legs:narrower')).toBe(0.5);
    for (let i = 0; i < 4; i++) s.updatePrior('move:dance', 'legs:narrower', 1);
    s.updatePrior('move:dance', 'energy:low', 0);
    s.savePriors();
    const s2 = new CriticStore(dir);
    expect(s2.prior('move:dance', 'legs:narrower')).toBeGreaterThan(0.6);
    expect(s2.prior('move:dance', 'energy:low')).toBeLessThan(0.5);
  });

  it('prompt classes', async () => {
    expect(promptClass(await gangnam())).toMatch(/^move:/);
    expect(promptClass(acting())).toBe('act:gesture');
  });
});

describe('decision critic', () => {
  it('builds card + generic predicates per moment and scores them (fake Decisions API)', async () => {
    const d = await gangnam();
    const c = compileWithEdits(d);
    const ms = clipMoments(d, c);
    const ps = buildPredicates(d, c, ms, 'more bounce');
    expect(ps.some((p) => p.kind === 'feature')).toBe(true);
    expect(ps.some((p) => p.kind === 'mistake')).toBe(true);
    expect(ps.some((p) => p.kind === 'key')).toBe(true);
    expect(ps.some((p) => p.kind === 'feedback')).toBe(true);
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const good = await decisionCritic({ decision: d, clip: c, moments: ms, front: ms.map(() => png), side: [png], sideMoments: ms.slice(0, 1) }, { callFn: fakeCall(0.9) });
    const bad = await decisionCritic({ decision: d, clip: c, moments: ms, front: ms.map(() => png), side: [png], sideMoments: ms.slice(0, 1) }, { callFn: fakeCall(0.2) });
    expect(good.score).toBeGreaterThan(0.8);
    expect(bad.score).toBeLessThan(0.3);
    expect(bad.critiques.length).toBeGreaterThan(good.critiques.length);
    expect(partOfText('the left wrist crosses')).toBe('left_arm');
  });
});

describe('server + dashboard helpers', () => {
  it('parses the actorCritic request field', () => {
    expect(parseActorCritic(undefined)).toBeUndefined();
    expect(parseActorCritic(true)).toEqual({ mode: 'fast' });
    expect(parseActorCritic({ mode: 'quality', rounds: 99, learn: false })).toEqual({ mode: 'quality', rounds: 5, learn: false });
  });
  it('headline and tried lines', () => {
    const sc = { decision: 0.5, motion: 0.6, ensemble: 0.55, parts: {} };
    const r: ActorCriticReport = { mode: 'fast', rounds: [{ n: 1, critiques: [], tried: [{ proposal: { id: 'a', ops: [], label: 'legs narrower', prior: 1, answers: [], source: 'rules' }, scores: { ...sc, ensemble: 0.6 }, accepted: true, reason: 'ensemble +0.05' }], scoresBefore: sc, scoresAfter: { ...sc, ensemble: 0.6 }, accepted: true, latencyMs: 20000, costUsd: 0.01 }], initial: sc, final: { ...sc, ensemble: 0.6 }, accepted: [], stopReason: 'rounds', latencyMs: 21000, costUsd: 0.01 };
    expect(criticHeadline(r)).toMatch(/fast · 0\.55 → 0\.60 · 0 edits kept of 1 tried/);
    expect(triedLine(r.rounds[0].tried[0]).verdict).toBe('kept');
    expect(loadActorCritic({ getItem: () => 'quality' })).toBe('quality');
    expect(loadActorCritic({ getItem: () => null })).toBe('off');
  });
  it('pickle reader refuses unknown opcodes (never executes)', () => {
    expect(() => readPickleArrays(Buffer.from([0x80, 0x02, 0x63]))).toThrow();
  });
});
