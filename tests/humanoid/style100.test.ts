// 100STYLE style-conditioned gait and idle (docs/gait-style.md): style words -> measured ratios -> the engine's own gait
// and idle parameters. The idle part is the default (gaitStyle unset); gait is opt-in; off / no style word =
// byte-identical clips.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileClipDetailed, styledGait } from '../../src/humanoid/compile.js';
import { GAIT_STEP_MS, GAIT_STRIDE_M } from '../../src/humanoid/gait.js';
import { postureFillDeg } from '../../src/humanoid/idle.js';
import { IDLE_LIVELY } from '../../src/humanoid/idle.js';
import type { LaggedClip } from '../../src/humanoid/sample.js';
import { runHumanoidChecks, HUMANOID_HARD_CHECKS } from '../../src/humanoid/judge/index.js';
import { sampleTrace } from '../../src/humanoid/index.js';
import { STYLE100 } from '../../src/humanoid/style100/data.js';
import { STYLE100_CLAMP, STYLE100_DEFAULT, STYLE100_GAIT, parseGaitStyleRequest, styledIdleStrength, resolveStyle100, style100ParamsOf, styleWeights } from '../../src/humanoid/style100/style.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const get = (id: string, steps?: number) => {
  const d = structuredClone(SCRIPT[id].decision);
  if (steps) for (const b of d.beats) if (b.root === 'step_forward') b.steps = steps;
  return d;
};

describe('style100', () => {
  it('has measured stats for the mapped styles and a Neutral reference', () => {
    for (const s of ['Neutral', 'Proud', 'Old', 'Depressed', 'Elated', 'Angry', 'Rushed', 'Tiptoe', 'OnToesCrouched', 'Followed', 'Strutting', 'Drunk', 'Monk']) {
      expect(STYLE100[s], s).toBeDefined();
      expect(STYLE100[s].cycle_s).toBeGreaterThan(0.6);
      expect(STYLE100[s].idle_mps).toHaveLength(4);
    }
  });

  it('maps style words and adverbs to styles', () => {
    expect(styleWeights('Walks forward')).toEqual({});
    expect(styleWeights('Walks forward sadly')).toEqual({ Depressed: 1 });
    expect(styleWeights('walks tiredly')).toEqual({ Depressed: 0.7, Old: 0.3 });
    expect(Object.keys(styleWeights('sneaks across the room')).sort()).toEqual(['OnToesCrouched', 'Tiptoe']);
    expect(styleWeights('Stands proudly')).toEqual({ Proud: 1 });
    expect(styleWeights('Jumps up in excitement')).toEqual({ Elated: 0.7 });
    // whole words only
    expect(styleWeights('a madrigal')).toEqual({});
  });

  it('measured directions: old walks slower with shorter steps and less bounce; elated bounces more', () => {
    const old = style100ParamsOf({ Old: 1 }), el = style100ParamsOf({ Elated: 1 }), n = style100ParamsOf({});
    expect(n.stepTime).toBe(1); expect(n.stride).toBe(1); expect(n.bounce).toBe(1); expect(n.idle).toBe(1);
    expect(old.stepTime).toBeGreaterThan(1.1);
    expect(old.stride).toBeLessThan(0.6);
    expect(old.bounce).toBeLessThan(0.5);
    expect(el.bounce).toBeGreaterThan(1.5);
    for (const p of [old, el]) {
      expect(p.stepTime).toBeGreaterThanOrEqual(STYLE100_CLAMP.stepTime[0]);
      expect(p.idle).toBeLessThanOrEqual(STYLE100_CLAMP.idle[1]);
    }
  });

  it('is identical when no style word matches (default, off or full)', () => {
    const d = get('bandai_walk_normal', 4);
    const a = JSON.stringify(compileClipDetailed(d).clip);
    expect(JSON.stringify(compileClipDetailed(d, { style100: false }).clip)).toBe(a);
    expect(JSON.stringify(compileClipDetailed({ ...d, gaitStyle: false }).clip)).toBe(a);
    expect(JSON.stringify(compileClipDetailed(d, { style100: {} }).clip)).toBe(a); // "Walks forward": no style word
  });

  it('defaults to idle only: a styled walk gets the measured idle but not the gait', () => {
    const d = get('bandai_walk_sad', 4);
    const off = compileClipDetailed(d, { style100: false }).clip as LaggedClip;
    const def = compileClipDetailed(d).clip as LaggedClip;
    expect(STYLE100_DEFAULT).toEqual({ gait: false });
    expect(JSON.stringify(def)).toBe(JSON.stringify(compileClipDetailed(d, { style100: { gait: false } }).clip));
    expect(JSON.stringify(compileClipDetailed({ ...d, gaitStyle: false }).clip)).toBe(JSON.stringify(off));
    expect(def.id).not.toBe(off.id);
    expect(def.idle!.seed).toBe(off.idle!.seed);
    expect(def.idle!.strength).toBeGreaterThan(off.idle!.strength);
    expect(def.durationMs).toBe(off.durationMs); // no gait change
    expect(JSON.stringify(def.keys)).toBe(JSON.stringify(off.keys));
  });

  it('Lively + style idle stops at the style100 clamp (x1.6), not x2.4', () => {
    expect(styledIdleStrength(1, 1.6)).toBe(1.6);
    expect(styledIdleStrength(IDLE_LIVELY, 1.6)).toBe(1.6);
    expect(styledIdleStrength(IDLE_LIVELY, 1.05)).toBe(1.575);
    expect(styledIdleStrength(IDLE_LIVELY, 0.9)).toBe(1.35);
    expect(styledIdleStrength(2, 1.6)).toBe(2); // an explicit strength above the cap is kept
    expect(styledIdleStrength(0, 1.6)).toBe(0);
    const d = { ...get('bandai_walk_sad', 4), idle: IDLE_LIVELY };
    expect((compileClipDetailed(d).clip as LaggedClip).idle!.strength).toBe(1.6);
  });

  it('a styled walk gets the measured gait, the same idle seed and no hard fails', () => {
    const d = get('bandai_walk_sad', 4);
    const off = compileClipDetailed(d, { style100: false }).clip as LaggedClip;
    const on = compileClipDetailed({ ...d, gaitStyle: {} }).clip as LaggedClip;
    expect(resolveStyle100(d, {})!.styles).toEqual({ Depressed: 1 });
    expect(on.id).not.toBe(off.id);
    expect(on.idle!.seed).toBe(off.idle!.seed); // paired A/B
    expect(on.idle!.strength).toBeGreaterThan(off.idle!.strength);
    expect(on.durationMs).toBeGreaterThan(off.durationMs); // Depressed steps are slower
    const checks = runHumanoidChecks(on, sampleTrace(on, 120));
    expect(checks.filter((c) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name) && !c.pass)).toEqual([]);
  });

  it('script mode reads the character emotion when the prompt has no style word', () => {
    const d = get('cmu_113_21_standing');
    d.plan.script = { ...(d.plan.script ?? { beats: [] }), character: { emotion: 'tired', energy: 0.3, style: 'adult' } } as NonNullable<typeof d.plan.script>;
    expect(resolveStyle100(d, {})).toBeUndefined();
    expect(resolveStyle100(d, { mode: 'script' })!.source).toBe('script');
  });

  it('parses the request field', () => {
    expect(parseGaitStyleRequest('style100')).toEqual({});
    expect(parseGaitStyleRequest('style100-script')).toEqual({ mode: 'script' });
    expect(parseGaitStyleRequest({ posture: true, junk: 1 })).toEqual({ posture: true });
    expect(parseGaitStyleRequest('normal')).toBeUndefined();
    expect(parseGaitStyleRequest(undefined)).toBeUndefined();
    expect(parseGaitStyleRequest('off')).toBe(false);
    expect(parseGaitStyleRequest(false)).toBe(false);
    expect(parseGaitStyleRequest('idle')).toEqual({ gait: false });
    expect(parseGaitStyleRequest('gait')).toEqual(STYLE100_GAIT);
    expect(parseGaitStyleRequest({ posture: 'walk' })).toEqual({ posture: 'walk' });
  });

  describe('styled walk v2 (STYLE100_GAIT)', () => {
    const v2 = (styles: Record<string, number>) => style100ParamsOf(styles, 'prompt', STYLE100_GAIT);
    it('keeps only enlarging step length / bounce, drops small ratios, slows tired and old walks', () => {
      const old = v2({ Old: 1 }), sad = v2({ Depressed: 1 }), happy = v2({ Elated: 0.5 });
      expect(old.stride).toBe(1); expect(old.bounce).toBe(1); expect(old.arm).toBe(1);
      expect(old.stepTime).toBeCloseTo(Math.sqrt(STYLE100.Old.cycle_s / STYLE100.Neutral.cycle_s), 2);
      expect(sad.stepTime).toBe(1); // sqrt(1.064) = 1.03: inside the 5 % deadband
      expect(happy.stride).toBeGreaterThan(1); expect(happy.bounce).toBeGreaterThan(1);
      // the arm swing grows only past the engine's own amplitude (Elated 74 deg against 35), never shrinks
      expect(happy.arm).toBe(1); expect(sad.arm).toBe(1);
      expect(v2({ Elated: 1 }).arm).toBeGreaterThan(1.5);
    });
    it('posture while walking only, as a target; a crouch for crouched styles', () => {
      const sneak = v2({ Tiptoe: 0.6, OnToesCrouched: 0.4 });
      expect(sneak.crouchM).toBeGreaterThan(0.02);
      expect(sneak.postureFill).toBe(true);
      expect(sneak.idleLeanDeg).toBe(0); expect(sneak.idleHeadDeg).toBe(0);
      expect(v2({ Rushed: 1 }).crouchM ?? 0).toBeLessThan(0.015); // fast walks lower the pelvis anyway (fit on speed)
      expect(style100ParamsOf({ Tiptoe: 0.6, OnToesCrouched: 0.4 }).crouchM).toBeUndefined(); // posture off
      expect(postureFillDeg(12, 30)).toBe(0);
      expect(postureFillDeg(12, 5)).toBe(7);
      expect(postureFillDeg(12, -5)).toBe(12);
      expect(postureFillDeg(-4, -1)).toBe(-3);
    });
    it('caps the styled walking speed at the snappy tempo', () => {
      const p = { ...v2({ Angry: 1 }), stepTime: 0.8, stride: 1.2, speedCap: true as const };
      const [t, s] = styledGait(GAIT_STEP_MS.snappy, GAIT_STRIDE_M.snappy, p);
      expect(s / t).toBeCloseTo(GAIT_STRIDE_M.snappy / GAIT_STEP_MS.snappy, 6);
      expect(t / GAIT_STEP_MS.snappy).toBeCloseTo(s / GAIT_STRIDE_M.snappy, 6); // both ratios scaled by the same factor
      const [t2, s2] = styledGait(GAIT_STEP_MS.normal, GAIT_STRIDE_M.normal, { ...p, stepTime: 0.95, stride: 1.05 });
      expect([t2, s2]).toEqual([GAIT_STEP_MS.normal * 0.95, GAIT_STRIDE_M.normal * 1.05]); // under the cap: untouched
    });
    it('a styled walk changes gait, keeps the idle seed and has no hard fails; unstyled walks are identical', () => {
      const plain = get('bandai_walk_normal', 4);
      expect(JSON.stringify(compileClipDetailed(plain, { style100: STYLE100_GAIT }).clip)).toBe(JSON.stringify(compileClipDetailed(plain).clip));
      const d = { ...get('bandai_walk_normal', 4), prompt: 'An old man walks forward' };
      const def = compileClipDetailed(d).clip as LaggedClip;
      const on = compileClipDetailed({ ...d, gaitStyle: STYLE100_GAIT }).clip as LaggedClip;
      expect(on.idle!.seed).toBe(def.idle!.seed);
      expect(on.idle!.strength).toBe(def.idle!.strength);
      expect(on.durationMs).toBeGreaterThan(def.durationMs); // old: slower steps
      const checks = runHumanoidChecks(on, sampleTrace(on, 120));
      expect(checks.filter((c) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name) && !c.pass)).toEqual([]);
    });
  });
});
