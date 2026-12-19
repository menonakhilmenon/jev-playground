// Dance mode on a beat grid (docs/dance.md).
import { describe, expect, it } from 'vitest';
import type { DecisionAnswer, DecisionQuestion, DecisionsRequest, DecisionsResult } from '../../src/decide/client.js';
import { normalizeDance } from '../../src/humanoid/anchor/card.js';
import { stageCard } from '../../src/humanoid/anchor/stage.js';
import { CardStore } from '../../src/humanoid/anchor/store.js';
import { planAnchor, type MoveCard, type PlanAnchor } from '../../src/humanoid/anchor/types.js';
import { applyFootwork, footworkAt, legFrameOf, parseFootwork, reachable, solveLegs, symmetricStance } from '../../src/humanoid/anatomy/footwork.js';
import { jointViolations } from '../../src/humanoid/anatomy/feasible.js';
import { compileClipDetailed, type CompiledClip } from '../../src/humanoid/compile.js';
import { STEPS } from '../../src/humanoid/dance/run.js';
import { DANCE_MAX_MS, isSettleBeat, planDance } from '../../src/humanoid/dance/plan.js';
import { hit } from '../../src/humanoid/dance/run.js';
import { danceQuestions, danceTempoName, mapDance } from '../../src/humanoid/direct/dance-decide.js';
import { normalizeScript, scriptToPlan } from '../../src/humanoid/direct/index.js';
import { HumanoidRulesProvider } from '../../src/humanoid/direct/rules.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { poseMeta, registerCustomPose } from '../../src/humanoid/poses.js';
import { sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { fk, fkFull, restJoints, type JointPose } from '../../src/humanoid/skeleton.js';
import { clapShape, letterFaults, letterShape, type LetterId } from '../../src/humanoid/dance/letters.js';
import type { BeatPlan, BeatScript, SequenceDecision } from '../../src/humanoid/types.js';

const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const store = new CardStore();
const GANGNAM = store.get('gangnam_style')!;
const YMCA = store.get('ymca')!;
const HOLD = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };
const raw = (o: Omit<Partial<BeatScript>, 'body'> & { body: Partial<BeatScript['body']> }) => ({
  action: 'x', intent: '', emotion: null, startS: 0, endS: 1, holdS: 1, lead: 'hips', dominantHand: 'both', anticipation: 'small', accent: 'snappy',
  gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: false, ...o, body: { ...HOLD, ...o.body },
});
const gangnamScript = (returnToRest = true) => normalizeScript({
  character: { emotion: 'joyful', energy: 0.9, style: 'adult', archetype: 'dancer', adjectives: ['bouncy'] },
  beats: [
    raw({ action: 'drops into the riding stance and gallops with crossed reins', startS: 0, endS: 0.9, holdS: 3.6, body: { spine: 'lean forward', left_arm: 'cross the wrists in front of the belly', right_arm: 'cross the wrists under the left', legs: 'wide riding squat, gallop side to side' } }),
    raw({ action: 'keeps galloping and twirls a lasso overhead', startS: 4.5, endS: 5.1, holdS: 3.6, returnToRest, body: { left_arm: 'hand forward as a rein', right_arm: 'raise the arm overhead and circle', legs: 'keep the gallop' } }),
  ],
}, 'do the gangnam style');

function fakeCall() {
  const requests: DecisionsRequest[] = [];
  const fn = async (req: DecisionsRequest): Promise<DecisionsResult> => {
    requests.push(req);
    const answers = (req.questions as DecisionQuestion[]).map((q) => {
      const values = q.type === 'choice' ? q.choices.map((c) => c.value) : [];
      const v = q.name === 'dance_energy' ? 'high' : values[0];
      return q.type === 'predicate' ? ({ type: 'predicate', name: q.name, probability: 0.9 } as DecisionAnswer) : ({ type: 'choice', name: q.name, choice: v, confidence: 0.9, probabilities: values.map((x) => ({ value: x, probability: x === v ? 0.9 : 0.05 })) } as DecisionAnswer);
    });
    return { model: 'fake', answers, byName: Object.fromEntries(answers.map((a) => [a.name, a])), usage: { input_tokens: 10 }, latencyMs: 1, costUsd: 0, attempts: 1, raw: {} } as DecisionsResult;
  };
  return { fn: fn as never, requests };
}

function anchored(card: MoveCard, beats: PlanAnchor['beats'], script = gangnamScript()): SequenceDecision {
  const plan = scriptToPlan(script, `do the ${card.name}`, { latencyMs: 0 });
  const anchor: PlanAnchor = { card, detection: { pNamed: 1, moveClass: card.class, moveId: card.id, detected: true, via: 'keyword', latencyMs: 0, costUsd: 0 }, beats, latencyMs: { detect: 0, card: 0, validate: 0, total: 0 }, cardCached: true, costUsd: 0 };
  const p = { ...plan, anchor } as BeatPlan;
  return { ...new HumanoidRulesProvider().decideSync(p, POSES), plan: p };
}

async function stagedGangnam(returnToRest = true): Promise<SequenceDecision> {
  const d = anchored(GANGNAM, [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }], gangnamScript(returnToRest));
  const r = await stageCard(d, { callFn: fakeCall().fn });
  for (const b of r.decision.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  return r.decision;
}
const compile = (d: SequenceDecision, o = {}) => compileClipDetailed(d, o).clip as CompiledClip;
const hard = (clip: CompiledClip, d: SequenceDecision) => runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => `${c.name}: ${c.detail}`);

describe('card dance blocks', () => {
  it('seed dance cards carry a dance block; normalizeDance validates it', () => {
    expect(GANGNAM.dance?.footwork?.pattern).toBe('L l R r');
    expect(GANGNAM.dance?.phaseCounts).toEqual({ reins_left: 8, lasso_left: 8 });
    expect(YMCA.dance?.keyCounts).toBe(2);
    const ids = new Set(['a', 'b']);
    expect(normalizeDance({ footwork: { pattern: 'L x R', unit: 0.5 } }, ids)).toBeUndefined();
    expect(normalizeDance({ footwork: { pattern: 'L l R r', unit: 9, dip: 1 }, phaseCounts: { a: 8, zz: 4 } }, ids)).toEqual({ footwork: { pattern: 'L l R r', unit: 4, dip: 0.08 }, phaseCounts: { a: 8 } });
  });
});

describe('footwork (anatomy/footwork.ts)', () => {
  it('parses patterns (case = accent)', () => {
    expect(parseFootwork('L l R r')).toEqual([{ side: 'l', accent: true }, { side: 'l', accent: false }, { side: 'r', accent: true }, { side: 'r', accent: false }]);
    expect(parseFootwork('B - b')[1]).toEqual({ side: null, accent: false });
  });
  it('the hop-step keeps the weight foot planted, lifts the free foot between its events and lands on the count', async () => {
    const d = await stagedGangnam();
    const A = compile(d).keys.find((k) => k.role === 'dance' && k.kind === 'pose')!.joints as JointPose;
    const stance = symmetricStance(A);
    const fw = GANGNAM.dance!.footwork!;
    const at = (tc: number) => reachable(applyFootwork(stance, footworkAt(fw, tc, 1, 16)));
    // counts 0..1: weight on the left, the right foot free (in the air around the 'and'), back down on count 1
    expect(at(0.5).r.pos.y).toBeGreaterThan(stance.r.pos.y + 0.03);
    expect(at(1).r.pos.y).toBeCloseTo(stance.r.pos.y, 3);
    for (let tc = 0; tc <= 1; tc += 0.1) expect(at(tc).l.pos.distanceTo(stance.l.pos)).toBeLessThan(1e-9);
    // the pelvis sits over the weight foot and dips into each event
    expect(at(0.25).hips.x).toBeGreaterThan(0);
    expect(at(1.25).hips.x).toBeLessThan(0);
    expect(footworkAt(fw, 0.04, 1, 16).drop).toBeGreaterThan(footworkAt(fw, 0.3, 1, 16).drop);
    // solved legs are feasible and keep the planted ankle where it is (world)
    for (const tc of [0, 0.25, 0.5, 0.75, 1, 1.5]) {
      const f = at(tc);
      const sol = solveLegs(f);
      const j = { ...A, ...sol.joints } as JointPose;
      expect(jointViolations(j, 2).filter((v) => /hip|knee|ankle/.test(v.joint))).toEqual([]);
      const back = legFrameOf(j);
      // legFrameOf re-centres the pelvis: compare the ankle relative to the hips
      expect(back.l.pos.clone().sub(back.hips).distanceTo(f.l.pos.clone().sub(f.hips))).toBeLessThan(0.01);
    }
  });
});

describe('dance mode compile', () => {
  it('plans 8 + 8 counts at 132 bpm for the Gangnam card, a 2-count loop locked to the grid', async () => {
    const d = await stagedGangnam();
    const plan = planDance(d, [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex))!;
    expect(plan.bpm).toBe(132);
    expect(plan.runs).toHaveLength(1);
    expect(plan.runs[0].map((p) => p.counts)).toEqual([8, 8]);
    expect(plan.runs[0][1].circle?.counts).toBe(2);
    expect(plan.scale).toBeGreaterThan(1); // the decision model said 'high'
    // no anchor: no dance
    const plain = { ...d, plan: { ...d.plan, anchor: undefined } } as SequenceDecision;
    expect(planDance(plain, plain.beats)).toBeUndefined();
  });

  it('keys sit on the grid, no anticipation/overshoot inside the dance, the legs never stop, Tier 1 hard checks pass', async () => {
    const d = await stagedGangnam();
    const clip = compile(d);
    const g = clip.dance![0];
    expect(g.counts).toBe(16);
    expect(g.entryCounts).toBeLessThanOrEqual(2);
    const sub = g.countMs / STEPS;
    const dk = clip.keys.filter((k) => k.role === 'dance');
    expect(dk.length).toBeGreaterThan(16 * STEPS);
    for (const k of dk) {
      const q = (k.tMs - (g.t0Ms - g.entryCounts * g.countMs)) / sub;
      expect(Math.abs(q - Math.round(q)) * sub).toBeLessThan(1.01);
    }
    expect(clip.keys.some((k) => k.beatIndex >= 0 && (k.kind === 'anticipation' || k.kind === 'overshoot'))).toBe(false);
    // the hips keep moving from the first downbeat to the last count (no pause of 150 ms or more)
    let still = 0, longest = 0, prev: number[] | undefined;
    for (let t = g.t0Ms; t <= g.t0Ms + g.counts * g.countMs; t += 10) {
      const s = sampleClip(clip, t);
      const w = fk(s.joints, s.root);
      const p = [...w.hips, ...w.l_ankle, ...w.r_ankle];
      const v = prev ? Math.max(...p.map((x, i) => Math.abs(x - prev![i]))) / 0.01 : 1;
      prev = p;
      still = v < 0.05 ? still + 10 : 0;
      longest = Math.max(longest, still);
    }
    expect(longest).toBeLessThan(150);
    expect(hard(clip, d)).toEqual([]);
    // the clip ends within two counts (+ a short hold) of the last count: no long return / settle
    expect(clip.durationMs - (g.t0Ms + g.counts * g.countMs)).toBeLessThan(2 * g.countMs + 200);
    expect(clip.durationMs).toBeLessThan(DANCE_MAX_MS + 3000);
  });

  it('the lasso hand loops over the head, phase-locked to the counts (one loop per 2 counts)', async () => {
    const d = await stagedGangnam(false);
    const clip = compile(d);
    const g = clip.dance![0];
    const hand = (c: number) => { const s = sampleClip(clip, g.t0Ms + c * g.countMs); return fk(s.joints, s.root); };
    for (const c of [10, 11.5, 13]) {
      const w = hand(c);
      expect(w.r_wrist[1]).toBeGreaterThan(w.head[1] + 0.1);
      // two counts later the hand is at the same point of the loop (relative to the head)
      const w2 = hand(c + 2);
      const rel = (x: typeof w) => [0, 1, 2].map((i) => x.r_wrist[i] - x.head[i]);
      const [a, b] = [rel(w), rel(w2)];
      expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThan(0.03);
    }
  });

  it('self-correct / revise timing edits re-snap: tempo, easing, timing and holds of dance beats do not move a key', async () => {
    const d = await stagedGangnam();
    const a = compile(d);
    const edited: SequenceDecision = { ...d, beats: d.beats.map((b) => ({ ...b, tempo: 'slow', easing: 'anticipate_overshoot', hold: 'long', timing: { moveMs: 1700, holdMs: 400 }, cycles: 3, ...(b.alternate ? { alternate: { ...b.alternate, periodMs: 1300, count: 2 } } : {}) })) };
    const b = compile(edited);
    expect(b.keys.map((k) => k.tMs)).toEqual(a.keys.map((k) => k.tMs));
    expect(b.dance).toEqual(a.dance);
  });

  it('noDance compiles the acting version; a clip without a dance is unchanged by the dance layer', async () => {
    const d = await stagedGangnam();
    const off = compile(d, { noDance: true });
    expect(off.dance).toBeUndefined();
    expect(off.keys.some((k) => k.role === 'dance')).toBe(false);
    const plain = new HumanoidRulesProvider().decideSync(scriptToPlan(gangnamScript(), 'x', { latencyMs: 0 }), POSES);
    expect(compile(plain)).toEqual(compile(plain, { noDance: true }));
  });

  it('a trailing settle-to-rest beat is absorbed into a 2-count closing (feet back under the hips, no acting hold)', async () => {
    const d = await stagedGangnam(false);
    const settle = { ...d.beats[1], beatIndex: 2, poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' }, returnToRest: true, alternate: undefined, customPoses: undefined, root: 'stay' as const, timing: { moveMs: 1000, holdMs: 800 } };
    expect(isSettleBeat(settle)).toBe(true);
    const plan = { ...d.plan, beats: [...d.plan.beats, { ...d.plan.beats[1], index: 2 }], anchor: { ...planAnchor(d.plan)!, beats: [...planAnchor(d.plan)!.beats, { key: null, cycle: null }] } } as BeatPlan;
    const withSettle: SequenceDecision = { ...d, plan, beats: [...d.beats, settle] };
    const clip = compile(withSettle);
    const g = clip.dance![0];
    expect(g.closer).toBe(2);
    expect(g.endCounts).toBe(2);
    const end = g.t0Ms + (g.counts + 2) * g.countMs;
    expect(clip.durationMs - end).toBeLessThan(400); // the final hold (+ follow-through), not a 1.8 s acting move + hold
    // standing at the end, feet under the hips
    const s = sampleClip(clip, clip.durationMs);
    const w = fk(s.joints, s.root);
    expect(Math.abs(w.l_ankle[0] - w.r_ankle[0])).toBeLessThan(0.3);
    expect(w.hips[1]).toBeGreaterThan(0.85);
    expect(hard(clip, withSettle)).toEqual([]);
  });

  it('YMCA: one letter per 2 counts on the count, spelled twice with four claps between, then back to rest', () => {
    const script = normalizeScript({ character: { emotion: 'happy', energy: 0.8, style: 'adult' }, beats: ['y', 'm', 'c', 'a'].map((l, i) => raw({ action: `forms the ${l}`, startS: i, endS: i + 0.4, holdS: 0.5, body: { left_arm: 'raise up', right_arm: 'raise up' } })) }, 'do the YMCA');
    const d = anchored(YMCA, ['y', 'm', 'c', 'a'].map((k) => ({ key: k, cycle: null })), script);
    const clip = compile(d);
    const g = clip.dance![0];
    expect(g.phaseStarts).toEqual([0, 2, 4, 6, 8, 12, 14, 16, 18]);
    expect(g.phaseKeys).toEqual(['y', 'm', 'c', 'a', 'clap', 'y', 'm', 'c', 'a']);
    // the second pass plays beats 0-3's poses again, labelled with the last beat (each beat one span in time)
    expect(g.phaseBeats).toEqual([0, 1, 2, 3, 3, 3, 3, 3, 3]);
    expect(runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((c) => !c.pass).map((c) => c.name)).toEqual([]);
    expect(g.endCounts).toBe(2);
    expect(g.bpm).toBe(127);
    expect(hard(clip, d)).toEqual([]);
    // weight and bounce: the pelvis drops 4-8 cm on every count and rocks side to side over the feet, which stay put
    const at = (c: number) => fk(sampleClip(clip, g.t0Ms + c * g.countMs).joints, sampleClip(clip, g.t0Ms + c * g.countMs).root);
    const ys = Array.from({ length: 25 }, (_, i) => at(3 + i / 24).hips[1]);
    const drop = Math.max(...ys) - Math.min(...ys);
    expect(drop).toBeGreaterThan(0.04);
    expect(drop).toBeLessThan(0.08);
    const lat = Array.from({ length: 49 }, (_, i) => at(10 + i / 24)).map((w) => w.hips[0] - (w.l_ankle[0] + w.r_ankle[0]) / 2);
    expect(Math.max(...lat) - Math.min(...lat)).toBeGreaterThan(0.06);
    // claps on the count: palm to palm on 8, 9, 10, 11, open 20-35 cm on each 'and', forearms not crossed, the hands
    // above the chest
    const clapAt = (c: number) => { const s = sampleClip(clip, g.t0Ms + c * g.countMs); return clapShape(fkFull(s.joints, s.root)); };
    for (const c of [8, 9, 10, 11]) {
      const k = clapAt(c);
      expect([c, k.palmGap < 0.02, k.facing > 0.8, k.crossed, k.aboveChest > 0, k.foreRise > 25]).toEqual([c, true, true, false, true, true]);
    }
    for (const c of [8.5, 9.5, 10.5]) {
      const k = clapAt(c);
      expect([c, k.palmGap > 0.2 && k.palmGap < 0.35, k.crossed]).toEqual([c, true, false]);
    }
    const a0 = at(0), a1 = at(19);
    for (const j of ['l_ankle', 'r_ankle'] as const) expect(Math.hypot(a1[j][0] - a0[j][0], a1[j][2] - a0[j][2])).toBeLessThan(0.01);
    // the script's own beats are used in order: two passes written out keep their beats (the clap goes between);
    // "Y M C A clap Y" is completed with the first pass's M, C, A
    const withKeys = (keys: string[]) => {
      const bs = keys.map((_, i) => ({ ...d.beats[0], beatIndex: i }));
      return planDance({ ...d, beats: bs, plan: { ...d.plan, anchor: { ...planAnchor(d.plan)!, beats: keys.map((key) => ({ key, cycle: null })) } } as BeatPlan }, bs)!.runs[0];
    };
    const twice = withKeys(['y', 'm', 'c', 'a', 'y', 'm', 'c', 'a']);
    expect(twice.map((p) => p.key)).toEqual(['y', 'm', 'c', 'a', 'clap', 'y', 'm', 'c', 'a']);
    expect(twice[4].counts).toBe(4);
    expect(twice[4].open).toBeDefined();
    expect(twice.map((p) => p.label ?? p.beatIndex)).toEqual([0, 1, 2, 3, 3, 4, 5, 6, 7]);
    const partial = withKeys(['y', 'm', 'c', 'a', 'clap', 'y']);
    expect(partial.map((p) => p.key)).toEqual(['y', 'm', 'c', 'a', 'clap', 'y', 'm', 'c', 'a']);
    expect(partial.map((p) => p.beatIndex)).toEqual([0, 1, 2, 3, 4, 5, 1, 2, 3]);
    expect(partial.map((p) => p.label ?? p.beatIndex)).toEqual([0, 1, 2, 3, 4, 5, 5, 5, 5]);
    expect(partial[4].pose).toBeUndefined(); // the script's clap beat is staged like any key
    expect([partial[4].counts, partial[4].cycleCounts, !!partial[4].open]).toEqual([4, 1, true]); // and claps on every count
    // two clap beats in a row ("clap", "clap") are one 4-count clap interlude, not a second one after the last pass
    const claps = withKeys(['y', 'm', 'c', 'a', 'clap', 'clap']);
    expect(claps.map((p) => p.key)).toEqual(['y', 'm', 'c', 'a', 'clap', 'y', 'm', 'c', 'a']);
    expect([claps[4].beats, claps[4].counts]).toEqual([[4, 5], 4]);
    // not the sequence: left as it is, but its clap still claps on the count
    expect(withKeys(['m', 'y']).map((p) => p.key)).toEqual(['m', 'y']);
    const odd = withKeys(['m', 'y', 'clap']);
    expect([odd.map((p) => p.key), odd[2].counts, !!odd[2].open]).toEqual([['m', 'y', 'clap'], 4, true]);
  });

  it('YMCA letter shapes: the reviewed key poses and the staged, compiled clip read as Y, M, C, A', async () => {
    // the card's own key poses
    for (const id of ['y', 'm', 'c', 'a'] as LetterId[]) {
      const k = YMCA.keyPoses.find((x) => x.id === id)!;
      const j = { ...restJoints(), ...Object.assign({}, ...Object.values(k.joints!)) } as JointPose;
      expect(jointViolations(j)).toEqual([]);
      expect(letterFaults(id, letterShape(fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 })))).toEqual([]);
    }
    const s0 = letterShape(fkFull({ ...restJoints(), ...Object.assign({}, ...Object.values(YMCA.keyPoses.find((x) => x.id === 'a')!.joints!)) } as JointPose, { x: 0, y: 0, z: 0, yaw: 0 }));
    expect(s0.tipGap).toBeLessThan(0.05);
    // staged on a script (every part from the reviewed joints, no angle questions) and compiled: each letter's hold, as
    // sampled through every layer, reads; the entry never passes an arm through a T; the clip ends standing at rest
    const script = normalizeScript({ character: { emotion: 'happy', energy: 0.8, style: 'adult' }, beats: ['y', 'm', 'c', 'a'].map((l, i) => raw({ action: `forms the ${l}`, startS: i, endS: i + 0.4, holdS: 0.5, body: { left_arm: 'raise up', right_arm: 'raise up' } })) }, 'do the YMCA');
    const call = fakeCall();
    const st = await stageCard(anchored(YMCA, ['y', 'm', 'c', 'a'].map((k) => ({ key: k, cycle: null })), script), { callFn: call.fn });
    expect(call.requests.length).toBe(0);
    for (const b of st.decision.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
    const clip = compile(st.decision);
    const g = clip.dance![0];
    g.phaseStarts.forEach((c0, i) => {
      const key = g.phaseKeys![i] as LetterId;
      if (key === ('clap' as string)) return;
      const s = sampleClip(clip, g.t0Ms + (c0 + 1) * g.countMs);
      expect([key, letterFaults(key, letterShape(fkFull(s.joints, s.root)))]).toEqual([key, []]);
    });
    // coming down from the A into the first clap (through the clap's open pose), the hands do not pass each other
    const ci = g.phaseKeys!.indexOf('clap');
    for (let c = g.phaseStarts[ci] - 1; c < g.phaseStarts[ci] + 1e-9; c += 0.05) {
      const s = sampleClip(clip, g.t0Ms + c * g.countMs);
      expect([c, clapShape(fkFull(s.joints, s.root)).crossed]).toEqual([c, false]);
    }
    for (let t = 0; t < g.t0Ms; t += 20) {
      const s = sampleClip(clip, t);
      const w = fk(s.joints, s.root);
      for (const sd of ['l', 'r'] as const) {
        const tee = Math.abs(w[`${sd}_wrist`][0] - w.chest[0]) > 0.42 && Math.abs(w[`${sd}_wrist`][1] - w[`${sd}_shoulder`][1]) < 0.18 && w[`${sd}_wrist`][2] - w.chest[2] < 0.25;
        expect([t, sd, tee]).toEqual([t, sd, false]);
      }
    }
    const end = fk(sampleClip(clip, clip.durationMs).joints, sampleClip(clip, clip.durationMs).root);
    expect(end.l_wrist[1]).toBeLessThan(end.hips[1] + 0.1);
    expect(end.r_wrist[1]).toBeLessThan(end.hips[1] + 0.1);
    expect(hard(clip, st.decision)).toEqual([]);
  });

  it('a script beat that dances without a card dances at the decision model tempo', () => {
    const script = normalizeScript({ character: { emotion: 'happy', energy: 0.8, style: 'adult' }, beats: [raw({ action: 'dances happily to the music', startS: 0, endS: 0.6, holdS: 3, body: { left_arm: 'raise up', right_arm: 'raise up', legs: 'bounce' } })] }, 'dance happily');
    const plan = scriptToPlan(script, 'dance happily', { latencyMs: 0 });
    const qs = danceQuestions(plan);
    expect(qs.map((q) => q.name)).toEqual([danceTempoName(0)]);
    const d = new HumanoidRulesProvider().decideSync(plan, POSES);
    const b = d.beats[0];
    const ans = { [danceTempoName(0)]: { type: 'choice', name: danceTempoName(0), choice: 'medium', confidence: 0.8, probabilities: [{ value: 'medium', probability: 0.8 }] } as DecisionAnswer };
    expect(mapDance(b, ans)).toEqual([]);
    expect(b.dance?.bpm).toBe(112);
    const clip = compile(d);
    expect(clip.dance?.[0].bpm).toBe(112);
    expect(hard(clip, d)).toEqual([]);
    // not a dance: no question
    const calm = scriptToPlan(normalizeScript({ character: { emotion: 'calm', energy: 0.3, style: 'adult' }, beats: [raw({ action: 'waves hello', body: { right_arm: 'wave' } })] }, 'wave'), 'wave', { latencyMs: 0 });
    expect(danceQuestions(calm)).toEqual([]);
  });

  it('hits decelerate into the count', () => {
    expect(hit(0)).toBe(0);
    expect(hit(1)).toBe(1);
    // most of the move happens late, and it arrives at rest
    expect(hit(0.5)).toBeLessThan(0.3);
    expect(1 - hit(0.98)).toBeLessThan(0.01);
  });
});
