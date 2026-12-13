// Secondary-motion layer (docs/secondary.md): parameters, golden identity when off, determinism, planted feet,
// feasibility, and the effects it is meant to have (lag, overshoot, counter-rotation, head stabilisation).
import { describe, expect, it } from 'vitest';
import type { DecisionAnswer, DecisionQuestion, DecisionsRequest, DecisionsResult } from '../../src/decide/client.js';
import { stageCard } from '../../src/humanoid/anchor/stage.js';
import { CardStore } from '../../src/humanoid/anchor/store.js';
import type { MoveCard, PlanAnchor } from '../../src/humanoid/anchor/types.js';
import { compileClipDetailed, type CompiledClip } from '../../src/humanoid/compile.js';
import { normalizeScript, scriptToPlan } from '../../src/humanoid/direct/index.js';
import { HumanoidRulesProvider } from '../../src/humanoid/direct/rules.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { poseMeta, registerCustomPose } from '../../src/humanoid/poses.js';
import { sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { eulerToQuat, fk, fkFull } from '../../src/humanoid/skeleton.js';
import type { BeatPlan, BeatScript, SequenceDecision } from '../../src/humanoid/types.js';
import { PRESET_PARAMS, SECONDARY_DEFAULTS, SECONDARY_PRESETS, isIdentity, resolveSecondary } from '../../src/humanoid/secondary/params.js';
import { paramsAt, simulateSecondary } from '../../src/humanoid/secondary/simulate.js';
import { puppetStats } from '../../src/humanoid/secondary/puppet.js';
import { lassoWobble } from '../../src/humanoid/quality/lasso.js';

const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const GANGNAM = new CardStore().get('gangnam_style')!;
const HOLD = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };
const raw = (o: Omit<Partial<BeatScript>, 'body'> & { body: Partial<BeatScript['body']> }) => ({
  action: 'x', intent: '', emotion: null, startS: 0, endS: 1, holdS: 1, lead: 'hips', dominantHand: 'both', anticipation: 'small', accent: 'snappy',
  gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: false, ...o, body: { ...HOLD, ...o.body },
});
const gangnamScript = () => normalizeScript({
  character: { emotion: 'joyful', energy: 0.9, style: 'adult', archetype: 'dancer', adjectives: ['bouncy'] },
  beats: [
    raw({ action: 'drops into the riding stance and gallops with crossed reins', startS: 0, endS: 0.9, holdS: 3.6, body: { spine: 'lean forward', left_arm: 'cross the wrists in front of the belly', right_arm: 'cross the wrists under the left', legs: 'wide riding squat, gallop side to side' } }),
    raw({ action: 'keeps galloping and twirls a lasso overhead', startS: 4.5, endS: 5.1, holdS: 3.6, returnToRest: true, body: { left_arm: 'hand forward as a rein', right_arm: 'raise the arm overhead and circle', legs: 'keep the gallop' } }),
  ],
}, 'do the gangnam style');
const fakeCall = () => (async (req: DecisionsRequest): Promise<DecisionsResult> => {
  const answers = (req.questions as DecisionQuestion[]).map((q) => {
    const values = q.type === 'choice' ? q.choices.map((c) => c.value) : [];
    const v = q.name === 'dance_energy' ? 'high' : values[0];
    return q.type === 'predicate' ? ({ type: 'predicate', name: q.name, probability: 0.9 } as DecisionAnswer) : ({ type: 'choice', name: q.name, choice: v, confidence: 0.9, probabilities: values.map((x) => ({ value: x, probability: x === v ? 0.9 : 0.05 })) } as DecisionAnswer);
  });
  return { model: 'fake', answers, byName: Object.fromEntries(answers.map((a) => [a.name, a])), usage: { input_tokens: 10 }, latencyMs: 1, costUsd: 0, attempts: 1, raw: {} } as DecisionsResult;
}) as never;
let staged: Promise<SequenceDecision> | undefined;
/** The staged Gangnam decision (staged once per file: the tests share it). */
const gangnam = () => (staged ??= stageGangnam());
async function stageGangnam(): Promise<SequenceDecision> {
  const card: MoveCard = GANGNAM;
  const plan = scriptToPlan(gangnamScript(), 'do the gangnam style', { latencyMs: 0 });
  const anchor: PlanAnchor = { card, detection: { pNamed: 1, moveClass: card.class, moveId: card.id, detected: true, via: 'keyword', latencyMs: 0, costUsd: 0 }, beats: [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }], latencyMs: { detect: 0, card: 0, validate: 0, total: 0 }, cardCached: true, costUsd: 0 };
  const p = { ...plan, anchor } as BeatPlan;
  const r = await stageCard({ ...new HumanoidRulesProvider().decideSync(p, POSES), plan: p }, { callFn: fakeCall() });
  for (const b of r.decision.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  return r.decision;
}
const acting = (prompt = 'waves hello then points to the left'): SequenceDecision => {
  const plan: BeatPlan = { prompt, beats: [{ index: 0, phrase: 'waves hello' }, { index: 1, phrase: 'points to the left' }], source: 'rules', latencyMs: 0 };
  return new HumanoidRulesProvider().decideSync(plan, POSES);
};
const compiled = new Map<string, CompiledClip>();
/** Compile once per (decision, options): the layer's table is then also simulated once per clip. */
const compile = (d: SequenceDecision, o = {}) => {
  const k = JSON.stringify([d.prompt, d.secondary ?? null, d.beats.length, o]);
  let c = compiled.get(k);
  if (!c) compiled.set(k, (c = compileClipDetailed(d, o).clip as CompiledClip));
  return c;
};
const angle = (a: [number, number, number], b: [number, number, number]) => { const qa = eulerToQuat(a), qb = eulerToQuat(b); return (2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb)))) * 180) / Math.PI; };

describe('secondary parameters', () => {
  it('presets resolve; off is the identity; overrides are applied and clamped', () => {
    for (const p of SECONDARY_PRESETS) expect(isIdentity(resolveSecondary(p, 'off'))).toBe(p === 'off');
    const r = resolveSecondary({ preset: 'natural', armMomentum: 9, lag: -3, springs: { head: { hz: 1.5 } } }, 'off');
    expect(r.armMomentum).toBe(2.5);
    expect(r.lag).toBe(0);
    expect(r.springs.head).toEqual({ hz: 1.5, zeta: PRESET_PARAMS.natural.springs.head.zeta });
    expect(resolveSecondary(undefined, 'dancer')).toEqual(PRESET_PARAMS.dancer);
    expect(SECONDARY_DEFAULTS.dance).toBe('dancer');
  });
  it('dance windows blend the dance parameters in and out', () => {
    const spec = { acting: PRESET_PARAMS.subtle, dance: PRESET_PARAMS.dancer, windows: [[1000, 3000]] as [number, number][], fade: 150 };
    expect(paramsAt(spec, 500).armMomentum).toBe(PRESET_PARAMS.subtle.armMomentum);
    expect(paramsAt(spec, 2000).armMomentum).toBe(PRESET_PARAMS.dancer.armMomentum);
    const mid = paramsAt(spec, 925).armMomentum;
    expect(mid).toBeGreaterThan(PRESET_PARAMS.subtle.armMomentum);
    expect(mid).toBeLessThan(PRESET_PARAMS.dancer.armMomentum);
  });
});

describe('secondary golden: off = the engine before the layer', () => {
  it('off compiles byte-identically to noSecondary (no clip.secondary, same id and keys)', async () => {
    const d = await gangnam();
    const a = compile(d, { noSecondary: true });
    const b = compile(d, { secondary: { acting: 'off', dance: 'off' } });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect('secondary' in a).toBe(false);
    const e = acting();
    expect(JSON.stringify(compile({ ...e, secondary: { acting: 'off' } }))).toBe(JSON.stringify(compile(e, { noSecondary: true })));
  });
  it('the layer only adds clip.secondary (keys and timing unchanged) and changes the id', async () => {
    const d = await gangnam();
    const a = compile(d, { noSecondary: true });
    const b = compile(d, { secondary: { dance: 'dancer' } });
    expect(b.keys).toEqual(a.keys);
    expect(b.durationMs).toBe(a.durationMs);
    expect(b.id).not.toBe(a.id);
    expect(b.secondary?.dance).toBeDefined();
    expect(b.secondary?.accents?.length).toBeGreaterThan(8);
  });
});

describe('secondary at sample time', () => {
  it('is deterministic: the same pose for any query order and on a fresh copy of the clip', async () => {
    const d = await gangnam();
    const clip = compile(d, { secondary: { dance: 'dancer' } });
    const ts = [3000, 120, 5555, 3000, clip.durationMs, 1234];
    const a = ts.map((t) => sampleClip(clip, t));
    const copy = JSON.parse(JSON.stringify(clip)) as CompiledClip;
    const b = [...ts].reverse().map((t) => sampleClip(copy, t)).reverse();
    expect(b).toEqual(a);
  });
  it('keeps the feet planted (ankles identical to the layer off) and the root unchanged', async () => {
    const d = await gangnam();
    const off = compile(d, { noSecondary: true });
    const on = compile(d, { secondary: { dance: 'dancer' } });
    let feet = 0, root = 0, upper = 0;
    for (let t = 0; t <= on.durationMs; t += 20) {
      const a = sampleClip(off, t), b = sampleClip(on, t);
      const fa = fk(a.joints, a.root), fb = fk(b.joints, b.root);
      for (const j of ['l_ankle', 'r_ankle'] as const) feet = Math.max(feet, Math.hypot(fa[j][0] - fb[j][0], fa[j][1] - fb[j][1], fa[j][2] - fb[j][2]));
      root = Math.max(root, Math.abs(a.root.x - b.root.x), Math.abs(a.root.z - b.root.z), Math.abs(a.root.y - b.root.y));
      upper = Math.max(upper, angle(a.joints.chest, b.joints.chest));
    }
    expect(feet).toBeLessThan(1e-3);
    expect(root).toBeLessThan(1e-3);
    expect(upper).toBeGreaterThan(2); // and it does something
  });
  it('stays feasible: no Tier 1 hard fail added, anatomically_impossible passes', async () => {
    const d = await gangnam();
    for (const p of ['natural', 'dancer'] as const) {
      const clip = compile(d, { secondary: { acting: p, dance: p } });
      const fails = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name));
      expect(fails.map((f) => `${f.name}: ${f.detail}`)).toEqual([]);
    }
  });
  it('makes the dance less lockstep (puppet linkCorr drops toward real mocap ~0.7)', async () => {
    const d = await gangnam();
    const off = compile(d, { noSecondary: true }), on = compile(d, { secondary: { dance: 'dancer' } });
    const g = off.dance![0];
    const [t0, t1] = [g.t0Ms, g.t0Ms + g.counts * g.countMs];
    const a = puppetStats(off, t0, t1), b = puppetStats(on, t0, t1);
    expect(b.linkCorr).toBeLessThan(a.linkCorr - 0.05);
    expect(b.vertCorr).toBeLessThan(a.vertCorr);
  });
});

describe('cycle-driven limbs (docs/jitter.md)', () => {
  it('the lasso arm is marked cycle-driven over its loop, and clips without a circle carry no such span', async () => {
    const d = await gangnam();
    const on = compile(d, { secondary: { dance: 'dancer' } });
    const spans = on.secondary?.cycleLimbs ?? [];
    expect(spans.length).toBe(1);
    const [side, t0, t1] = spans[0];
    const arm = d.beats.find((b) => b.alternate?.circle)!.alternate!.circle!.arm;
    expect(side).toBe(arm === 'left_arm' ? 'l' : 'r');
    const g = on.dance![0];
    // the loop spans most of the lasso phase (8 counts), inside the dance run
    expect(t1 - t0).toBeGreaterThan(5 * g.countMs);
    expect(t0).toBeGreaterThan(g.t0Ms);
    expect(t1).toBeLessThanOrEqual(g.t0Ms + (g.counts + 1) * g.countMs);
    // without the dance grid the lasso is an acting-time circle (cycles.ts circleFrames): the same rule applies
    const acted = compileClipDetailed(d, { noDance: true, secondary: { acting: 'dancer', dance: 'dancer' } }).clip;
    expect(acted.secondary?.cycleLimbs?.map((x) => x[0])).toEqual([side]);
    // a clip with no circle carries no span (it compiles as before the rule)
    expect(compileClipDetailed(acting(), { secondary: { acting: 'dancer' } }).clip.secondary?.cycleLimbs).toBeUndefined();
  });
  it('the circling hand keeps a steady loop: no wobble at the bounce rate on top of it', async () => {
    const d = await gangnam();
    const on = compile(d, { secondary: { dance: 'dancer' } });
    const off = compile(d, { noSecondary: true });
    // the same clip with the cycle rule removed (the arm springs and the trunk carry the hand as before)
    const free = { ...on, secondary: { ...on.secondary!, cycleLimbs: undefined } } as CompiledClip;
    const a = lassoWobble(on, d)!, b = lassoWobble(free, d)!, c = lassoWobble(off, d)!;
    // hand speed varies little more than with no secondary layer at all, and much less than with a free arm
    expect(a.speedCv).toBeLessThan(c.speedCv + 0.06);
    expect(a.speedCv).toBeLessThan(b.speedCv - 0.1);
    // relative to its shoulder the loop is as clean as the primary's (the springs add no high-frequency motion)
    expect(a.relHfFrac).toBeLessThan(c.relHfFrac + 0.004);
    expect(a.relRevPerS).toBe(0);
    expect(a.pops60).toBeLessThanOrEqual(c.pops60);
    // the rest of the body keeps its secondary motion: still well off lockstep
    const g = on.dance![0];
    const span: [number, number] = [g.t0Ms, g.t0Ms + g.counts * g.countMs];
    expect(puppetStats(on, ...span).linkCorr).toBeLessThan(puppetStats(off, ...span).linkCorr - 0.05);
  });
});

describe('secondary model effects (synthetic primaries)', () => {
  const still = { x: 0, y: 0, z: 0, yaw: 0 };
  const rest = () => Object.fromEntries(Object.keys(fkFull({}, still).pos).map((j) => [j, [0, 0, 0]])) as never;
  it('arm momentum: an elbow that swings and stops overshoots, then settles', () => {
    const spec = { acting: { ...PRESET_PARAMS.off, armMomentum: 1, springs: PRESET_PARAMS.natural.springs } };
    // the elbow flexes 0 -> -90 between 0.2 and 0.45 s, then holds
    const primary = (t: number) => { const j = rest() as Record<string, [number, number, number]>; const u = Math.min(1, Math.max(0, (t - 200) / 250)); j.r_elbow = [-90 * u, 0, 0]; return { joints: j as never, root: still }; };
    const tab = simulateSecondary(spec, 1500, primary);
    const elbowAt = (t: number) => { const k = Math.round(t / tab.dt), o = (k * 11 + 9) * 4; const q = eulerToQuat([0, 0, 0]).set(tab.q[o], tab.q[o + 1], tab.q[o + 2], tab.q[o + 3]); return (2 * Math.asin(Math.min(1, Math.hypot(q.x, q.y, q.z))) * 180) / Math.PI * Math.sign(q.x); };
    const peak = Math.max(...Array.from({ length: 30 }, (_, i) => -elbowAt(460 + i * 10)));
    expect(peak).toBeGreaterThan(1.5); // follow-through past the hit (more flexion)
    expect(Math.abs(elbowAt(1490))).toBeLessThan(0.5); // settled
  });
  it('head stabilisation: the head turns less than a fast chest turn at first', () => {
    const spec = { acting: { ...PRESET_PARAMS.off, headLag: 1, springs: PRESET_PARAMS.natural.springs } };
    const primary = (t: number) => { const j = rest() as Record<string, [number, number, number]>; const u = Math.min(1, Math.max(0, (t - 100) / 150)); j.chest = [0, 20 * u, 0]; return { joints: j as never, root: still }; };
    const tab = simulateSecondary(spec, 1200, primary);
    const k = Math.round(175 / tab.dt), o = (k * 11 + 3) * 4; // neck, mid-turn
    expect(tab.q[o + 1]).toBeLessThan(-0.01); // the neck counter-turns (negative yaw) while the chest turns
  });
});
