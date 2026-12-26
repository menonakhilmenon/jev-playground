import { describe, expect, it } from 'vitest';
import { compileClip, compileClipDetailed as compileDetailed, DEMO_DECISIONS, keyLifts, sampleClip, sampleTrace, viaPath, SEAT_TUCK, armIntrusion } from '../../src/humanoid';
import { makeDecision } from '../../src/humanoid/demo';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge';
import { JOINTS } from '../../src/humanoid/types';

const failed = (d: ReturnType<typeof makeDecision>) => {
  const clip = compileClip(d);
  return runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((c) => !c.pass).map((c) => c.name);
};

describe('grounding during level changes', () => {
  it('no joint goes below the floor while sitting down and standing up (dense trace)', () => {
    for (const d of [DEMO_DECISIONS['wave-then-sit'], makeDecision('sit then stand', [{ phrase: 'sits', legs: 'sit' }, { phrase: 'stands', legs: 'stand' }, { phrase: 'kneels', legs: 'kneel_right' }, { phrase: 'stands', legs: 'stand' }])]) {
      const clip = compileClip(d);
      const trace = sampleTrace(clip, recommendedSampleCount(clip));
      const minY = Math.min(...trace.samples.flatMap((s) => JOINTS.map((j) => s.world[j][1])));
      expect(minY).toBeGreaterThan(-0.005);
      // lowest ankle never sinks below its standing height
      const stand = Math.min(trace.samples[0].world.l_ankle[1], trace.samples[0].world.r_ankle[1]);
      for (const s of trace.samples) expect(Math.min(s.world.l_ankle[1], s.world.r_ankle[1])).toBeGreaterThan(stand - 0.03);
    }
  });

  it('sampling reproduces key heights exactly and keeps airborne lift', () => {
    const d = DEMO_DECISIONS['jump-for-joy'];
    const clip = compileDetailed(d, { idle: 0 }).clip; // key heights: without the idle layer's weight shift
    for (const k of clip.keys) expect(sampleClip(clip, k.tMs).root.y).toBeCloseTo(k.root.y, 3);
    const i = clip.keys.findIndex((k) => (k as { role?: string }).role === 'apex');
    expect(keyLifts(clip.keys)[i]).toBeGreaterThan(0.3); // airborne: well above its grounded height
    // only the flight is off the floor (the apex and the physical jump's 'air' frames between take-off and touch-down)
    const flying = (j: number) => ['apex', 'air'].includes((clip.keys[j] as { role?: string }).role ?? '');
    expect(Math.max(...keyLifts(clip.keys).filter((_, j) => !flying(j)).map(Math.abs))).toBeLessThan(1e-3);
  });

  it('going down to sit passes squat then a seated tuck; getting up reverses it', () => {
    // (HUMANOID_SIT_PATH: seat steps follow the tuck, docs/gen-bench.md "Low transitions"; tests/humanoid/low-transitions.test.ts)
    expect(viaPath('stand', 'sit').slice(0, 2)).toEqual(['squat', SEAT_TUCK]);
    expect(viaPath('sit', 'stand').slice(-2)).toEqual([SEAT_TUCK, 'squat']);
    process.env.HUMANOID_SIT_PATH = '0';
    try {
      expect(viaPath('stand', 'sit')).toEqual(['squat', SEAT_TUCK]);
      expect(viaPath('sit', 'stand')).toEqual([SEAT_TUCK, 'squat']);
      expect(viaPath('sit', 'kneel_left')).toEqual([]);
    } finally { delete process.env.HUMANOID_SIT_PATH; }
    expect(viaPath('stand', 'kneel_left')).toEqual(['crouch']);
    expect(failed(DEMO_DECISIONS['wave-then-sit'])).not.toContain('floor_penetration');
  });

  it('overshoot keys never push an arm into the head or torso', () => {
    const d = makeDecision('surprised jump', [
      { phrase: 'shrugs', left_arm: 'shrug', right_arm: 'shrug', head: 'look_up' },
      { phrase: 'raises arms', left_arm: 'raise_overhead', right_arm: 'raise_overhead', head: 'look_up', easing: 'anticipate_overshoot' },
      { phrase: 'drops arms', left_arm: 'rest', right_arm: 'rest', easing: 'anticipate_overshoot' },
    ]);
    expect(failed(d)).not.toContain('limb_through_body');
    for (const k of compileClip(d).keys) {
      expect(armIntrusion(k.joints, 'l')).toBeLessThan(0.04);
      expect(armIntrusion(k.joints, 'r')).toBeLessThan(0.04);
    }
  });
});
