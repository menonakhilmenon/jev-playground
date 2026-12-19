// 100STYLE style-conditioned gait and idle (docs/gait-style.md): style words -> measured ratios -> the engine's own gait
// and idle parameters. Opt-in: absent = byte-identical clips.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileClipDetailed } from '../../src/humanoid/compile.js';
import type { LaggedClip } from '../../src/humanoid/sample.js';
import { runHumanoidChecks, HUMANOID_HARD_CHECKS } from '../../src/humanoid/judge/index.js';
import { sampleTrace } from '../../src/humanoid/index.js';
import { STYLE100 } from '../../src/humanoid/style100/data.js';
import { STYLE100_CLAMP, parseGaitStyleRequest, resolveStyle100, style100ParamsOf, styleWeights } from '../../src/humanoid/style100/style.js';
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

  it('is off by default and identical when no style word matches', () => {
    const d = get('bandai_walk_normal', 4);
    const a = JSON.stringify(compileClipDetailed(d).clip);
    expect(JSON.stringify(compileClipDetailed(d, { style100: false }).clip)).toBe(a);
    expect(JSON.stringify(compileClipDetailed(d, { style100: {} }).clip)).toBe(a); // "Walks forward": no style word
  });

  it('a styled walk gets the measured gait, the same idle seed and no hard fails', () => {
    const d = get('bandai_walk_sad', 4);
    const off = compileClipDetailed(d).clip as LaggedClip;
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
  });
});
