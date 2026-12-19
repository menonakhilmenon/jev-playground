import { describe, expect, it } from 'vitest';
import { footworkAt, grooveKernel, smoothDipKernel, SMOOTH_DIP_BOTTOM, SMOOTH_DIP_TOP, grooveShape, reachable, symmetricStance, type FootworkSpec } from '../../src/humanoid/anatomy/footwork.js';
import { restJoints } from '../../src/humanoid/skeleton.js';
import { GROOVES } from '../../src/humanoid/anatomy/groove-data.js';
import { normalizeDance } from '../../src/humanoid/anchor/card.js';
import { measureGroove, type GrooveFrame } from '../../src/humanoid/critic/groovefeat.js';

describe('measured groove (AIST++ templates)', () => {
  it('every template is a [0, 1] curve with its top and bottom where it says', () => {
    for (const [k, g] of Object.entries(GROOVES)) {
      const ys = Array.from({ length: 200 }, (_, i) => grooveShape(g, i / 200));
      expect(Math.min(...ys), k).toBeGreaterThanOrEqual(0);
      expect(Math.max(...ys), k).toBeLessThanOrEqual(1);
      expect(grooveShape(g, g.drop.top), k).toBeLessThan(0.01);
      expect(grooveShape(g, g.drop.bottom), k).toBeGreaterThan(0.99);
      expect(g.shiftDur).toBeGreaterThan(0.29);
      expect(g.shiftDur).toBeLessThanOrEqual(1);
    }
  });

  it('the event kernels tile into the periodic curve', () => {
    const g = GROOVES.all;
    for (let x = 0; x < 3; x += 0.037) {
      let sum = 0;
      for (let j = -2; j <= 5; j++) sum += grooveKernel(g, x - j);
      expect(sum).toBeCloseTo(grooveShape(g, x), 6);
    }
  });

  it('groove footwork is continuous, shifts left and right, and ends centred and up', () => {
    const spec: FootworkSpec = { pattern: 'L R', unit: 1, heel: 14, heelPop: true, groove: 'LO' };
    const N = 8;
    let prev = footworkAt(spec, 0, 1, N);
    let maxJump = 0, minShift = 0, maxShift = 0;
    for (let tc = 0.01; tc <= N + 1; tc += 0.01) {
      const st = footworkAt(spec, tc, 1, N);
      maxJump = Math.max(maxJump, Math.abs(st.drop - prev.drop), Math.abs(st.shift - prev.shift));
      minShift = Math.min(minShift, st.shift); maxShift = Math.max(maxShift, st.shift);
      prev = st;
    }
    expect(maxJump).toBeLessThan(0.003);
    expect(maxShift).toBeGreaterThan(0.01);
    expect(minShift).toBeLessThan(-0.01);
    const end = footworkAt(spec, N + 1, 1, N);
    expect(Math.abs(end.shift)).toBeLessThan(1e-6);
    expect(Math.abs(end.drop)).toBeLessThan(1e-6);
    // the measured lock bounce bottoms out just before the beat; the hand profile just after it
    const at = (s: FootworkSpec, x: number) => footworkAt(s, x, 1, N).drop;
    const bottomOf = (s: FootworkSpec) => { let b = 2, v = -1; for (let x = 2; x < 3; x += 0.01) if (at(s, x) > v) { v = at(s, x); b = x; } return b - 2; };
    expect(bottomOf(spec)).toBeGreaterThan(0.9);
    expect(bottomOf({ ...spec, groove: undefined, dip: 0.05 })).toBeLessThan(0.2);
  });

  it('heel pop on the measured shift: up while the pelvis is over the weight foot, down before it crosses back', () => {
    const fw: FootworkSpec = { pattern: 'L R', unit: 1, dip: 0.055, shift: 0.045, heel: 14, heelPop: true, groove: 'all', grooveParts: 'shift' };
    const heelR = (t: number) => footworkAt(fw, t, 1, 20).r.heel; // count 2: weight on L, right foot free
    expect(heelR(2.1)).toBeLessThan(1e-9);
    expect(heelR(2.95)).toBeLessThan(1e-9);
    expect(heelR(2.51)).toBeGreaterThan(13.5);
    expect(footworkAt(fw, 2.51, 1, 20).shift).toBeGreaterThan(0.04); // the pelvis is over the left foot at the peak
    // smooth: no velocity step (deg / count) anywhere in the window; sin^2 itself gives heel'' dt = 0.45 here
    const dt = 1e-3;
    let maxJump = 0;
    for (let t = 2.0; t < 3.0; t += dt) maxJump = Math.max(maxJump, Math.abs(heelR(t + dt) - 2 * heelR(t) + heelR(t - dt)) / dt);
    expect(maxJump).toBeLessThan(1);
  });

  it('soft reach: never higher than the hard clamp, and identical once a leg has slack', () => {
    const f = symmetricStance(restJoints());
    for (const dy of [-0.05, -0.01, 0, 0.005, 0.02, 0.06]) {
      const g = { ...f, hips: f.hips.clone().setY(f.hips.y + dy) };
      const hard = reachable(g).hips.y, soft = reachable(g, 0.03).hips.y;
      expect(soft).toBeLessThanOrEqual(hard + 1e-12);
      expect(hard - soft).toBeLessThanOrEqual(0.03 / 4 + 1e-9);
    }
    const low = { ...f, hips: f.hips.clone().setY(f.hips.y - 0.1) };
    expect(reachable(low, 0.03).hips.y).toBe(low.hips.y);
  });

  it('the dip on the measured shift is one smooth bounce per count: bottom +0.12, top near 0.68, no jumps', () => {
    const spec: FootworkSpec = { pattern: 'L R', unit: 1, dip: 0.05, groove: 'all', grooveParts: 'shift' };
    const drop = (t: number) => footworkAt(spec, t).drop;
    const h = 1 / 240;
    let lo = Infinity, hi = -Infinity, at = 0, maxA = 0, maxJump = 0;
    for (let t = 2; t < 4; t += h) {
      const d = drop(t);
      if (d > hi) { hi = d; at = t % 1; }
      lo = Math.min(lo, d);
      const a = (drop(t + h) - 2 * d + drop(t - h)) / h / h, a1 = (drop(t + 2 * h) - 2 * drop(t + h) + d) / h / h;
      maxA = Math.max(maxA, Math.abs(a));
      maxJump = Math.max(maxJump, Math.abs(a1 - a));
    }
    expect(hi - lo).toBeCloseTo(0.05, 4);
    expect(lo).toBeCloseTo(0, 4);
    expect(Math.abs(at - SMOOTH_DIP_BOTTOM)).toBeLessThan(0.01);
    expect(maxA).toBeLessThan(0.05 * 30); // dipKernel's sum peaked at 34 per count² per metre of dip
    expect(maxJump).toBeLessThan(0.1); // no acceleration step (dipKernel's tops stepped by ~1 per count² at 5 cm)
    expect(SMOOTH_DIP_TOP).toBeGreaterThan(0.6);
    expect(SMOOTH_DIP_TOP).toBeLessThan(0.75);
    expect(smoothDipKernel(SMOOTH_DIP_TOP)).toBe(0);
    expect(smoothDipKernel(SMOOTH_DIP_TOP - 1)).toBeCloseTo(0, 12);
  });

  it('cards keep a known groove and drop an unknown one', () => {
    const ids = new Set<string>();
    expect(normalizeDance({ footwork: { pattern: 'L R', unit: 1, groove: 'LO' } }, ids)?.footwork?.groove).toBe('LO');
    expect(normalizeDance({ footwork: { pattern: 'L R', unit: 1, groove: 'nope' } }, ids)?.footwork?.groove).toBeUndefined();
  });

  it('measureGroove finds a synthetic bounce: depth, bottom phase and shift', () => {
    const fps = 60, bpm = 120, cpf = bpm / 60 / fps;
    const frames: GrooveFrame[] = [];
    for (let i = 0; i < 16 / cpf; i++) {
      const ph = i * cpf;
      const y = 0.9 - 0.02 * (1 + Math.cos(2 * Math.PI * (ph - 0.25))); // lowest 0.25 count after the beat
      const x = 0.03 * Math.sin(Math.PI * ph);
      frames.push({ lhip: [x + 0.1, y, 0], rhip: [x - 0.1, y, 0], lk: [0.1, 0.5, 0.05], rk: [-0.1, 0.5, 0.05], la: [0.1, 0.08, 0], ra: [-0.1, 0.08, 0] });
    }
    const m = measureGroove(frames, fps, (i) => i * cpf, cpf)!;
    expect(m.depth).toBeGreaterThan(0.035);
    expect(m.depth).toBeLessThan(0.045);
    expect(Math.abs(m.bottom - 0.25)).toBeLessThan(0.05);
    expect(m.shift).toBeGreaterThan(0.04);
    expect(m.lockRatio).toBeGreaterThan(2);
  });
});
