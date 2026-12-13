// Structural edits (docs/structural.md): the reach-preserving arm solver, the loop-radius feasibility of the overhead
// circle, the four structural edit ops (keypose, reach, cycle, gallop), their director mapping, the rule proposer's
// structural candidates, and the refinement round trip.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import type { DecisionAnswer, DecisionQuestion, DecisionsRequest, DecisionsResult } from '../../src/decide/client.js';
import { stageCard } from '../../src/humanoid/anchor/stage.js';
import { CardStore } from '../../src/humanoid/anchor/store.js';
import { planAnchor, type MoveCard, type PlanAnchor } from '../../src/humanoid/anchor/types.js';
import { armIntrusion, type CompiledClip } from '../../src/humanoid/compile.js';
import { normalizeScript, scriptToPlan } from '../../src/humanoid/direct/index.js';
import { HumanoidRulesProvider } from '../../src/humanoid/direct/rules.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { poseMeta, registerCustomPose } from '../../src/humanoid/poses.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import { fk, restJoints, type JointPose } from '../../src/humanoid/skeleton.js';
import type { BeatPlan, BeatScript, SequenceDecision } from '../../src/humanoid/types.js';
import { armIK, handPlacementOf, leftWristOf, placeHand, reachLeftArm } from '../../src/humanoid/anatomy/reach.js';
import { jointViolations, maxViolation, projectFeasible } from '../../src/humanoid/anatomy/feasible.js';
import { decomposeJoint } from '../../src/humanoid/anatomy/swing.js';
import { footworkAt } from '../../src/humanoid/anatomy/footwork.js';
import { circleGeometry, overheadCircleArm } from '../../src/humanoid/cycles.js';
import { applyDecisionOps, applyProposal, clampOp, describeOp, keyPoseJoints } from '../../src/humanoid/critic/edits.js';
import { editType, fromFlat, HOLD_FOLLOW, HOLD_LOW, mergeStructural, structuralProposals, structureState } from '../../src/humanoid/critic/director.js';
import { applyRefinement, refinementFrom } from '../../src/humanoid/critic/learn.js';
import { structureOf } from '../../src/humanoid/critic/structure.js';
import type { Critique, EditOp } from '../../src/humanoid/critic/types.js';

const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const GANGNAM = new CardStore().get('gangnam_style')!;
const HOLD = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };
const raw = (o: Omit<Partial<BeatScript>, 'body'> & { body: Partial<BeatScript['body']> }) => ({
  action: 'x', intent: '', emotion: null, startS: 0, endS: 1, holdS: 1, lead: 'hips', dominantHand: 'both', anticipation: 'small', accent: 'snappy',
  gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: false, ...o, body: { ...HOLD, ...o.body },
});
const fakeCall = (size = 'small') => (async (req: DecisionsRequest): Promise<DecisionsResult> => {
  const answers = (req.questions as DecisionQuestion[]).map((q) => {
    const values = q.type === 'choice' ? q.choices.map((c) => c.value) : [];
    const v = q.name === 'circle_size' ? size : q.name === 'dance_energy' ? 'medium' : values[0];
    return q.type === 'predicate' ? ({ type: 'predicate', name: q.name, probability: 0.9 } as DecisionAnswer) : ({ type: 'choice', name: q.name, choice: v, confidence: 0.9, probabilities: values.map((x) => ({ value: x, probability: x === v ? 0.9 : 0.05 })) } as DecisionAnswer);
  });
  return { model: 'fake', answers, byName: Object.fromEntries(answers.map((a) => [a.name, a])), usage: { input_tokens: 10 }, latencyMs: 1, costUsd: 0, attempts: 1, raw: {} } as DecisionsResult;
}) as never;
let staged: Promise<SequenceDecision> | undefined;
const gangnam = () => (staged ??= (async () => {
  const card: MoveCard = JSON.parse(JSON.stringify(GANGNAM));
  const script = normalizeScript({
    character: { emotion: 'joyful', energy: 0.9, style: 'adult', archetype: 'dancer', adjectives: ['bouncy'] },
    beats: [
      raw({ action: 'gallops with crossed reins', startS: 0, endS: 0.9, holdS: 3.6, body: { left_arm: 'cross the wrists', right_arm: 'cross the wrists', legs: 'wide riding squat' } }),
      raw({ action: 'twirls a lasso overhead', startS: 4.5, endS: 5.1, holdS: 3.6, body: { left_arm: 'rein', right_arm: 'circle overhead', legs: 'gallop' } }),
    ],
  }, 'do the gangnam style');
  const plan = scriptToPlan(script, 'do the gangnam style', { latencyMs: 0 });
  const anchor: PlanAnchor = { card, detection: { pNamed: 1, moveClass: card.class, moveId: card.id, detected: true, via: 'keyword', latencyMs: 0, costUsd: 0 }, beats: [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }], latencyMs: { detect: 0, card: 0, validate: 0, total: 0 }, cardCached: true, costUsd: 0 };
  const p = { ...plan, anchor } as BeatPlan;
  const r = await stageCard({ ...new HumanoidRulesProvider().decideSync(p, POSES), plan: p }, { callFn: fakeCall() });
  for (const b of r.decision.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  return r.decision;
})());
const hardFails = (clip: CompiledClip, d: SequenceDecision) => runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
const crit = (o: Partial<Critique>): Critique => ({ critic: 'decision', t0: 0, t1: 20000, part: 'whole', issue: '', direction: '', severity: 0.8, confidence: 0.8, ...o });

describe('reach-preserving arm solver (anatomy/reach.ts)', () => {
  it('keeps the hand on a target the plain projection would move: the swivel redistributes the motion', () => {
    // a hand high over the head and across: with the elbow pointing in across the body the shoulder is out of range,
    // and projecting it moves the hand ~17 cm; the reach solver swivels the elbow out instead
    const target = new Vector3(-0.2, 0.42, 0.06);
    const naive = armIK(target, new Vector3(-1, 0, 0), 0);
    expect(maxViolation(naive)).toBeGreaterThan(5);
    const projected = projectFeasible(naive as JointPose);
    const naiveErr = leftWristOf({ l_shoulder: projected.l_shoulder, l_elbow: projected.l_elbow, l_wrist: projected.l_wrist }).distanceTo(target);
    const r = reachLeftArm(target, { pole: new Vector3(-1, 0, 0) });
    expect(r.violation).toBeLessThan(0.5);
    expect(r.err).toBeLessThan(0.01);
    expect(naiveErr).toBeGreaterThan(r.err + 0.03);
  });
  it('places a hand at a torso-relative target and measures it back (placeHand / handPlacementOf)', () => {
    const body = restJoints();
    for (const h of [{ fwd: 0.36, height: 0.2, side: -0.04 }, { fwd: 0.3, height: 0.3, side: 0.1 }, { fwd: 0.25, height: 0.1, side: 0.2 }]) {
      for (const arm of ['left_arm', 'right_arm'] as const) {
        const r = placeHand(body, arm, h);
        const got = handPlacementOf({ ...body, ...r.joints } as JointPose, arm);
        expect(Math.abs(got.fwd - h.fwd), `${arm} ${JSON.stringify(h)}`).toBeLessThan(0.01);
        expect(Math.abs(got.height - h.height)).toBeLessThan(0.01);
        expect(Math.abs(got.side - h.side)).toBeLessThan(0.01);
        expect(jointViolations({ ...body, ...r.joints } as JointPose)).toEqual([]);
      }
    }
  });
});

describe('loop-radius feasibility of the overhead circle', () => {
  const A = restJoints();
  for (const radius of [0.12, 0.15, 0.19, 0.23, 0.25]) {
    for (const carrier of ['shoulder', 'mixed', 'forearm'] as const) {
      it(`radius ${radius} carried by ${carrier}: the hand path keeps its radius, every phase feasible and clear of the head`, () => {
        const shape = { radius, carrier };
        const g = circleGeometry(shape);
        expect(g.radius).toBe(radius); // never shrunk
        const pts: number[][] = [];
        const tw: number[] = [];
        for (let k = 0; k < 32; k++) {
          const j = { ...A, ...overheadCircleArm('right_arm', k / 32, shape) } as JointPose;
          expect(jointViolations(j, 0.5), `${k}`).toEqual([]);
          expect(armIntrusion(j, 'r'), `${k}`).toBeLessThanOrEqual(0);
          const w = fk(j, { x: 0, y: 0, z: 0, yaw: 0 });
          expect(w.r_wrist[1] - w.head[1] - 0.2, 'above the head top').toBeGreaterThan(0);
          pts.push([w.r_wrist[0], w.r_wrist[2]]);
          tw.push(decomposeJoint('r_shoulder', j.r_shoulder)!.twist);
        }
        const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cz = pts.reduce((a, p) => a + p[1], 0) / pts.length;
        const rs = pts.map((p) => Math.hypot(p[0] - cx, p[1] - cz));
        // the horizontal projection of a loop tilted <= 8 deg: within 1.5 cm of the radius everywhere
        for (const r of rs) expect(Math.abs(r - radius * Math.cos((g.tilt * Math.PI) / 180) ** 0.5)).toBeLessThan(0.015);
        // no 360-deg humeral twist
        expect(Math.max(...tw) - Math.min(...tw)).toBeLessThan(110);
      });
    }
  }
});

describe('structural edit ops', () => {
  it('clamps, describes and types every structural op', () => {
    const ops: EditOp[] = [
      { op: 'keypose', target: { key: 'reins_left' }, part: 'left_arm', params: { upper_raise: 400, fore_out: 20 } },
      { op: 'reach', target: { key: '*' }, arm: 'both', fwd: 0.9, height: 0.2, side: -0.04 },
      { op: 'cycle', radius: 0.5, carrier: 'mixed', tilt: 90, lead: 1.25 },
      { op: 'gallop', hop: 0.2, dip: 0.05, lift: 0.1, pump: 0.02, pattern: 'L l R r' },
    ];
    const c = ops.map(clampOp);
    expect((c[0] as { params: Record<string, number> }).params.upper_raise).toBe(180);
    expect((c[1] as { fwd: number }).fwd).toBe(0.5);
    expect(c[2]).toEqual({ op: 'cycle', radius: 0.26, tilt: 30, carrier: 'mixed', lead: 0.25 });
    expect((c[3] as { hop: number }).hop).toBe(0.06);
    for (const op of c) { expect(describeOp(op).length).toBeGreaterThan(8); expect(editType(op)).toMatch(/^(keypose|reach|cycle|gallop):/); }
  });
  it('reach puts the reins hands where it says, on both phases of the cycle, and compiles without hard fails', async () => {
    const d = await gangnam();
    const r = applyProposal(d, [{ op: 'reach', target: { key: 'reins_left' }, arm: 'both', fwd: 0.3, height: 0.25 }, { op: 'reach', target: { key: 'reins_right' }, arm: 'both', fwd: 0.3, height: 0.25 }]);
    expect(r.skipped).toEqual([]);
    for (const key of ['reins_left', 'reins_right']) {
      const j = keyPoseJoints(r.decision, key)!;
      const h = handPlacementOf(j, 'right_arm');
      expect(Math.abs(h.fwd - 0.3)).toBeLessThan(0.015);
      expect(Math.abs(h.height - 0.25)).toBeLessThan(0.015);
    }
    expect(hardFails(r.clip as CompiledClip, r.decision)).toEqual([]);
    // the card copy in the decision carries the new joints (learned as a refinement)
    expect(planAnchor(r.decision.plan)!.card.keyPoses.find((k) => k.id === 'reins_left')!.joints!.right_arm).toBeTruthy();
  });
  it('cycle widens the lasso loop the clip actually plays (measured), still feasible', async () => {
    const d = await gangnam();
    const base = applyProposal(d, []).clip as CompiledClip;
    const s0 = structureOf(base, d, 20);
    const r = applyProposal(d, [{ op: 'cycle', radius: 0.24 }]);
    const s1 = structureOf(r.clip as CompiledClip, r.decision, 20);
    expect(s1.lasso!.radius).toBeGreaterThan(s0.lasso!.radius + 0.04);
    expect(s1.lasso!.turns).toBeGreaterThan(0.8);
    expect(hardFails(r.clip as CompiledClip, r.decision)).toEqual([]);
  });
  it('gallop raises the pelvis bounce and the foot lift (absolute metres), without hard fails', async () => {
    const d = await gangnam();
    const s0 = structureOf(applyProposal(d, []).clip as CompiledClip, d, 20);
    const r = applyProposal(d, [{ op: 'gallop', hop: 0.06, dip: 0.06, lift: 0.12 }]);
    expect(planAnchor(r.decision.plan)!.card.dance!.footwork).toMatchObject({ hop: 0.06, dip: 0.06, lift: 0.12, pattern: 'L l R r' });
    const s1 = structureOf(r.clip as CompiledClip, r.decision, 20);
    expect(s1.gallop.pelvisAmp).toBeGreaterThan(s0.gallop.pelvisAmp + 0.01);
    expect(s1.gallop.alternating).toBeGreaterThan(0.9);
    expect(hardFails(r.clip as CompiledClip, r.decision)).toEqual([]);
  });
  it('the hop springs the pelvis above the stance between steps (footworkAt)', () => {
    const fw = { pattern: 'L l R r', unit: 0.5, dip: 0.04, hop: 0.03 };
    const drops = Array.from({ length: 41 }, (_, i) => footworkAt(fw, i / 20).drop);
    expect(Math.min(...drops)).toBeLessThan(-0.012);
    expect(Math.max(...drops)).toBeGreaterThan(0.03);
    expect(Math.min(...Array.from({ length: 41 }, (_, i) => footworkAt({ ...fw, hop: 0 }, i / 20).drop))).toBeGreaterThanOrEqual(0);
  });
  it('keypose rewrites a part to absolute targets; inapplicable ops are reported', async () => {
    const d = await gangnam();
    const r = applyDecisionOps(d, [{ op: 'keypose', target: { key: 'reins_left' }, part: 'spine', params: { lean: 12 } }, { op: 'cycle', radius: 0.2 }]);
    expect(r.skipped).toEqual([]);
    const j = keyPoseJoints(r.decision, 'reins_left')!;
    expect(j.spine[0] + j.chest[0]).toBeGreaterThan(8);
    const acting = JSON.parse(JSON.stringify(d)) as SequenceDecision;
    for (const b of acting.beats) delete b.alternate;
    expect(applyDecisionOps(acting, [{ op: 'cycle', radius: 0.2 }]).skipped.length).toBe(1);
  });
});

describe('director mapping and structural proposals', () => {
  it('maps flat structural edits to typed ops and merges one-field edits', () => {
    const base = { key: '', beat: -1, part: '', param: '', text: '', value: 0, value2: 0, value3: 0, t0_s: -1, t1_s: -1 };
    expect(fromFlat({ ...base, op: 'reach', key: 'reins_left', part: 'both', value: 0.36, value2: 0.2, value3: -0.04 }, { dance: true })).toEqual({ op: 'reach', target: { key: 'reins_left' }, arm: 'both', fwd: 0.36, height: 0.2, side: -0.04 });
    expect(fromFlat({ ...base, op: 'cycle', param: 'mixed', value: 0.2 }, { dance: true })).toEqual({ op: 'cycle', radius: 0.2, carrier: 'mixed' });
    expect(fromFlat({ ...base, op: 'gallop', param: 'pattern', text: 'L L R R' }, { dance: true })).toEqual({ op: 'gallop', pattern: 'L L R R' });
    expect(fromFlat({ ...base, op: 'gallop', param: 'hop', value: 0.03 }, { dance: false })).toBeUndefined();
    const ops = [
      fromFlat({ ...base, op: 'keypose', key: 'k', part: 'left_arm', param: 'upper_raise', value: 60 }, { dance: true })!,
      fromFlat({ ...base, op: 'keypose', key: 'k', part: 'left_arm', param: 'fore_raise', value: 20 }, { dance: true })!,
      fromFlat({ ...base, op: 'gallop', param: 'hop', value: 0.03 }, { dance: true })!,
      fromFlat({ ...base, op: 'gallop', param: 'lift', value: 0.1 }, { dance: true })!,
    ];
    expect(mergeStructural(ops)).toEqual([{ op: 'keypose', target: { key: 'k' }, part: 'left_arm', params: { upper_raise: 60, fore_raise: 20 } }, { op: 'gallop', hop: 0.03, lift: 0.1 }]);
  });
  it('proposes reach / cycle / gallop from critiques only when the clip measures the problem', async () => {
    const d0 = await gangnam();
    // the old card's tucked reins and fist-pump loop, a knee pulse: every structural problem present
    const d = applyDecisionOps(d0, [
      { op: 'reach', target: { key: 'reins_left' }, arm: 'both', fwd: 0.2 }, { op: 'reach', target: { key: 'reins_right' }, arm: 'both', fwd: 0.2 },
      { op: 'cycle', radius: 0.07 }, { op: 'gallop', hop: 0, dip: 0.03 },
    ]).decision;
    const clip = applyProposal(d, []).clip;
    const moments = [{ t: 2000, key: 'reins_left', beat: 0 }, { t: 6500, key: 'lasso_left', beat: 1 }];
    const cs = [
      crit({ issue: 'Folding the arms against the chest instead of projecting crossed wrists forward.', direction: 'push the crossed wrists forward' }),
      crit({ part: 'right_arm', issue: 'the raised arm is a fist pump, no visible lasso circle', direction: 'trace a continuous circle overhead' }),
      crit({ part: 'legs', issue: 'the gallop has no bounce', direction: 'hop on every step' }),
    ];
    const ps = structuralProposals(d, clip, cs, moments, () => 0.5, new Set());
    const kinds = new Set(ps.flatMap((p) => p.ops.map((o) => o.op)));
    expect(kinds).toEqual(new Set(['reach', 'cycle', 'gallop']));
    expect(structureState(d, clip)).toMatch(/lasso \(right_arm\): radius 0\.07/);
    // the fixed card: hands forward, a wide loop, a bouncy gallop -> nothing structural to propose
    const fixed = applyProposal(d0, []).clip;
    const st = structureOf(fixed as CompiledClip, d0, 20);
    expect(structuralProposals(d0, fixed, cs, moments, () => 0.5, new Set()).map((p) => p.label)).toEqual([]);
  });
});

describe('the holding hand of a circle phase (off hand on the rein)', () => {
  it('the card places it with placeHand at the reins, a little higher, feasible; the clip measures it there, riding the bounce', async () => {
    const d = await gangnam();
    for (const key of ['lasso_left', 'lasso_right']) {
      const j = keyPoseJoints(d, key)!;
      const h = handPlacementOf(j, 'left_arm');
      expect(Math.abs(h.fwd - 0.33)).toBeLessThan(0.015);
      expect(Math.abs(h.height - 0.27)).toBeLessThan(0.015);
      expect(Math.abs(h.side + 0.02)).toBeLessThan(0.015);
      expect(jointViolations(j).filter((v) => v.joint.startsWith('l_'))).toEqual([]);
      expect(armIntrusion(j, 'l')).toBeLessThan(0);
    }
    const clip = applyProposal(d, []).clip as CompiledClip;
    const st = structureOf(clip, d, 20);
    const oh = st.offHand!;
    expect(oh.arm).toBe('left_arm');
    expect(oh.front).toBeGreaterThan(0.2);
    expect(oh.front).toBeLessThan(0.3);
    expect(oh.height).toBeGreaterThan(st.reins!.height);
    expect(oh.height).toBeLessThan(0.32);
    expect(oh.low).toBeGreaterThan(HOLD_LOW);
    expect(oh.follow).toBeGreaterThan(HOLD_FOLLOW);
    expect(Math.abs(oh.fwd - st.reins!.fwd)).toBeLessThan(0.03);
    expect(structureState(d, clip)).toMatch(/holding hand during the lasso \(left_arm\): measured fwd 0\.3/);
  });
  it('a holding hand that hangs at the hip is measured and fixed by a reach on the circle cycle keys (no move names)', async () => {
    const d0 = await gangnam();
    // the rein hand dropped to the hip during the lasso
    const d = applyDecisionOps(d0, ['lasso_left', 'lasso_right'].map((key) => ({ op: 'reach' as const, target: { key }, arm: 'left_arm' as const, fwd: 0.24, height: 0.12, side: 0.05 }))).decision;
    const clip = applyProposal(d, []).clip as CompiledClip;
    const st = structureOf(clip, d, 20);
    expect(st.offHand!.low).toBeLessThan(HOLD_LOW);
    const moments = [{ t: 2000, key: 'reins_left', beat: 0 }, { t: 6500, key: 'lasso_left', beat: 1 }];
    const cs = [crit({ part: 'left_arm', issue: 'during the lasso the left hand hangs down at the hip', direction: 'keep the left hand on the rein in front of the belly' })];
    const ps = structuralProposals(d, clip, cs, moments, () => 0.5, new Set());
    const best = ps.find((p) => p.ops.every((o) => o.op === 'reach' && o.arm === 'left_arm' && o.target.key?.startsWith('lasso')));
    expect(best).toBeTruthy();
    expect(new Set(best!.ops.map((o) => (o as { target: { key?: string } }).target.key))).toEqual(new Set(['lasso_left', 'lasso_right']));
    const r = applyProposal(d, best!.ops);
    expect(r.skipped).toEqual([]);
    const after = structureOf(r.clip as CompiledClip, r.decision, 20).offHand!;
    expect(after.low).toBeGreaterThan(HOLD_LOW);
    expect(after.front).toBeGreaterThan(0.2);
    expect(hardFails(r.clip as CompiledClip, r.decision)).toEqual([]);
    // the card as shipped: nothing to propose for the same critique
    const fixed = applyProposal(d0, []).clip;
    expect(structuralProposals(d0, fixed, cs, moments, () => 0.5, new Set()).map((p) => p.label)).toEqual([]);
  });
});

describe('refinements carry structural edits', () => {
  it('refinementFrom keeps the circle shape and only the footwork fields that changed; applyRefinement restores them', async () => {
    const d = await gangnam();
    const r = applyProposal(d, [{ op: 'cycle', radius: 0.22, carrier: 'shoulder' }, { op: 'gallop', hop: 0.045 }]);
    const ref = refinementFrom(d, r.decision, undefined, [{ label: 'x', gain: 0.02 }])!;
    expect(ref.circle).toEqual({ radius: 0.22, carrier: 'shoulder' });
    expect(ref.dance?.footwork).toEqual({ hop: 0.045 });
    const back = applyRefinement(d, ref);
    expect(back.applied).toEqual(expect.arrayContaining(['dance block', 'circle shape']));
    expect(planAnchor(back.decision.plan)!.card.dance!.footwork).toMatchObject({ pattern: 'L l R r', hop: 0.045, lift: GANGNAM.dance!.footwork!.lift });
    expect(back.decision.beats.find((b) => b.alternate?.circle)!.alternate!.circle).toMatchObject({ radius: 0.22, carrier: 'shoulder' });
  });
});
