import { describe, expect, it } from 'vitest';
import { EASE_CLASSES, MEASURED_EASING, easeClassOf, moveEasing } from '../../src/humanoid/ease.js';
import { compileClipDetailed } from '../../src/humanoid/compile.js';
import { keyEasing } from '../../src/humanoid/sample.js';
import { DEMO_DECISIONS, makeDecision } from '../../src/humanoid/demo.js';

describe('measured easing (ease.ts)', () => {
  it('classes a move from the poses', () => {
    expect(easeClassOf({ right_arm: 'rest' }, { right_arm: 'wave' })).toBe('wave');
    expect(easeClassOf({}, { left_arm: 'raise_overhead', right_arm: 'raise_overhead' })).toBe('raise');
    expect(easeClassOf({}, { right_arm: 'point_forward' })).toBe('point');
    expect(easeClassOf({ right_arm: 'wave' }, { right_arm: 'rest' })).toBe('lower');
    expect(easeClassOf({ spine: 'upright' }, { spine: 'bow' })).toBe('bow');
    expect(easeClassOf({ right_arm: 'wave' }, { right_arm: 'wave', head: 'nod' })).toBeNull();
    expect(easeClassOf({ right_arm: 'rest' }, { right_arm: 'hand_on_hip' })).toBeNull();
  });

  it('keeps the generic easing unless asked, or when the class is unknown', () => {
    expect(moveEasing(undefined, 'wave', 'ease_in_out')).toBe('ease_in_out');
    expect(moveEasing('generic', 'raise', 'ease_in_out')).toBe('ease_in_out');
    expect(moveEasing('measured', null, 'ease_out')).toBe('ease_out');
    expect(moveEasing('measured', 'raise', 'ease_in_out')).toBe(MEASURED_EASING.raise);
  });

  it('every measured easing is a valid bell-shaped bezier (starts and ends at rest, monotone)', () => {
    for (const c of EASE_CLASSES) {
      const e = MEASURED_EASING[c];
      if (!e) continue;
      const f = keyEasing(e);
      expect(f(0)).toBeCloseTo(0, 5);
      expect(f(1)).toBeCloseTo(1, 5);
      for (let u = 0.05; u <= 1; u += 0.05) expect(f(u) + 1e-6).toBeGreaterThanOrEqual(f(u - 0.05));
      // starts and ends slowly (x1 > 0 and x2 < 1 with y1 small / y2 = 1)
      expect(f(0.05)).toBeLessThan(0.1);
      expect(f(0.95)).toBeGreaterThan(0.9);
    }
  });

  it('generic (default) compiles identically to no option; measured changes only classed moves', () => {
    for (const d of Object.values(DEMO_DECISIONS)) {
      expect(compileClipDetailed(d, { ease: 'generic' }).clip.id).toBe(compileClipDetailed(d).clip.id);
    }
    const wave = makeDecision('waves', [{ phrase: 'waves hello', right_arm: 'wave', easing: 'ease_in_out', hold: 'long' }]);
    const g = compileClipDetailed(wave).clip, m = compileClipDetailed(wave, { ease: 'measured' }).clip;
    expect(m.id).not.toBe(g.id);
    expect(m.keys.some((k) => k.easing === MEASURED_EASING.wave)).toBe(true);
    const hip = makeDecision('hand on hip', [{ phrase: 'stands with a hand on the hip', right_arm: 'hand_on_hip', easing: 'ease_in_out' }]);
    expect(compileClipDetailed(hip, { ease: 'measured' }).clip.id).toBe(compileClipDetailed(hip).clip.id);
  });
});
