// Joint-angle coupling (docs/coupling.md): golden identity when off, settings, the learned model's shape, pinned DOFs
// untouched, gates, determinism and Tier 1.
import { describe, expect, it } from 'vitest';
import { compileClipDetailed, type CompiledClip } from '../../src/humanoid/compile.js';
import { HumanoidRulesProvider } from '../../src/humanoid/direct/rules.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { poseMeta } from '../../src/humanoid/poses.js';
import { sampleClip, sampleTrace, OVERLAP_CHAIN, type LaggedClip } from '../../src/humanoid/sample.js';
import type { BeatPlan, SequenceDecision } from '../../src/humanoid/types.js';
import { COUPLING_DEFAULT, parseCouplingEnv, resolveCoupling } from '../../src/humanoid/coupling/params.js';
import { couplingModel, couplingTable } from '../../src/humanoid/coupling/layer.js';
import { mocapOverlapDelays, pinnedDofs } from '../../src/humanoid/coupling/spec.js';
import { highPass, ridge, emptyNormal, accumulate } from '../../src/humanoid/coupling/model.js';

const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const decide = (prompt: string, phrases: string[]): SequenceDecision => {
  const plan: BeatPlan = { prompt, beats: phrases.map((phrase, index) => ({ index, phrase })), source: 'rules', latencyMs: 0 };
  return new HumanoidRulesProvider().decideSync(plan, POSES);
};
const walk = () => decide('walks forward', ['walks forward four steps']);
const wave = () => decide('waves hello then points to the left', ['waves hello', 'points to the left']);
const A = { groups: { trunk: 'mocap', arms: 'mocap', forearms: 'mocap' } } as const;

describe('coupling settings', () => {
  it('defaults to off and resolves presets, levels and the env syntax', () => {
    expect(COUPLING_DEFAULT).toBe('off');
    expect(resolveCoupling(undefined)).toBeUndefined();
    expect(resolveCoupling('on', null)).toBeUndefined();
    expect(resolveCoupling(undefined, { groups: { trunk: 'low' } })!.gains.trunk).toBe(0.5);
    expect(resolveCoupling(undefined, { timing: true })!.timing).toBe(true);
    expect(parseCouplingEnv('a=high,b,mode=nudge')).toEqual({ groups: { trunk: 'high', head: 'high', arms: 'high', forearms: 'high' }, timing: true, mode: 'nudge' });
  });
});

describe('coupling off is the engine as before', () => {
  for (const [name, d] of [['walk', walk], ['wave', wave]] as const) {
    it(`${name}: absent, 'off' and null compile byte-identically`, () => {
      const base = compileClipDetailed(d()).clip;
      expect((base as LaggedClip).coupling).toBeUndefined();
      expect(JSON.stringify(compileClipDetailed({ ...d(), coupling: 'off' }).clip)).toBe(JSON.stringify(base));
      expect(JSON.stringify(compileClipDetailed(d(), { coupling: null }).clip)).toBe(JSON.stringify(base));
    });
  }
});

describe('the learned model', () => {
  it('has the counter-rotation: trunk yaw against the pelvis yaw, strongly explained', () => {
    const m = couplingModel();
    for (const ctx of ['gait', 'still'] as const) {
      const g = m.groups.find((x) => x.name === 'trunk' && x.context === ctx && x.targets.some((t) => t.dof === 'spine.1'))!;
      const t = g.targets.find((x) => x.dof === 'spine.1')!;
      expect(t.r2cv).toBeGreaterThan(0.6);
      const L = m.lagsMs.length, i = g.predictors.indexOf('hips.1');
      expect(t.coef.slice(i * L, i * L + L).reduce((a, b) => a + b, 0)).toBeLessThan(-0.3);
    }
  });
  it('mocap timing gives short delays (tens of ms) and the lead part still moves first', () => {
    const d = mocapOverlapDelays(500, 'hips');
    for (const v of Object.values(d)) expect(v).toBeLessThan(80);
    expect(Object.keys(d).every((j) => j in OVERLAP_CHAIN)).toBe(true);
    expect(mocapOverlapDelays(500, 'right_arm').r_shoulder ?? 0).toBe(0);
    expect(mocapOverlapDelays(0, 'hips')).toEqual({});
  });
  it('ridge recovers a linear relation; the high-pass removes a constant posture', () => {
    const nm = emptyNormal(2);
    for (let i = 0; i < 200; i++) { const x = [Math.sin(i / 7), Math.cos(i / 5)]; accumulate(nm, x, 2 * x[0] - x[1]); }
    const b = ridge(nm, 1e-6);
    expect(b[0]).toBeCloseTo(2, 3);
    expect(b[1]).toBeCloseTo(-1, 3);
    expect(Math.max(...highPass(new Array(90).fill(30), 30).map(Math.abs))).toBeLessThan(1e-9);
  });
});

describe('coupling on', () => {
  const on = (d: SequenceDecision): CompiledClip => compileClipDetailed({ ...d, coupling: A }).clip;
  it('changes a walk a little, deterministically, and keeps the idle seed of the uncoupled clip', () => {
    const d = walk();
    const off = compileClipDetailed(d).clip, a = on(d), b = on(d);
    expect((a as LaggedClip).coupling).toBeDefined();
    expect(a.idle?.seed).toBe(off.idle?.seed);
    let maxDiff = 0, legs = 0;
    for (let t = 0; t <= a.durationMs; t += 50) {
      const x = sampleClip(a, t), y = sampleClip(b, t), z = sampleClip(off, t);
      expect(x).toEqual(y);
      for (const j of ['spine', 'chest', 'l_shoulder', 'r_shoulder'] as const) for (let k = 0; k < 3; k++) maxDiff = Math.max(maxDiff, Math.abs(x.joints[j][k] - z.joints[j][k]));
      for (const j of ['hips', 'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'] as const) for (let k = 0; k < 3; k++) legs = Math.max(legs, Math.abs(x.joints[j][k] - z.joints[j][k]));
      expect(x.root).toEqual(z.root);
    }
    expect(maxDiff).toBeGreaterThan(0.05);
    expect(maxDiff).toBeLessThan(12);
    expect(legs).toBe(0); // the legs and pelvis carry the feet: never moved
  });
  it('never moves a DOF the beat pose pins (the waving arm)', () => {
    const d = wave();
    const a = on(d), off = compileClipDetailed(d).clip;
    const spec = (a as LaggedClip).coupling!;
    sampleClip(a, 0);
    const tab = couplingTable(a as LaggedClip, () => { throw new Error('cached'); })!;
    for (const [b, dofs] of Object.entries(spec.pinned)) {
      for (const dof of dofs) {
        const k = tab.dofs.indexOf(dof);
        if (k < 0) continue;
        for (let i = 0; i < tab.n; i++) {
          const t = i * tab.dt;
          if (String(sampleClip(off, t).beatIndex) === b) expect(Math.abs(tab.delta[i * tab.dofs.length + k])).toBe(0);
        }
      }
    }
    expect(pinnedDofs({ right_arm: d.beats[0].poses.right_arm }, compileClipDetailed(d).clip.keys[0].joints).size).toBeGreaterThan(0);
  });
  it('is gated off inside dance runs (whole-clip gate = no change at all)', () => {
    const d = walk();
    const a = compileClipDetailed({ ...d, coupling: A }).clip as LaggedClip;
    const gated = { ...a, coupling: { ...a.coupling!, gates: [[-1000, a.durationMs + 1000]] as [number, number][] } } as LaggedClip;
    const off = compileClipDetailed(d).clip;
    for (let t = 0; t <= a.durationMs; t += 100) expect(sampleClip(gated, t).joints).toEqual(sampleClip(off, t).joints);
  });
  it('keeps Tier 1 hard checks passing', () => {
    for (const d of [walk(), wave()]) {
      const a = on(d);
      const t1 = runHumanoidChecks(a, sampleTrace(a, recommendedSampleCount(a)), d);
      expect(t1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name))).toEqual([]);
    }
  });
});
