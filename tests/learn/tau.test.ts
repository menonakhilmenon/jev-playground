import { describe, expect, it } from 'vitest';
import { TauTuner } from '../../src/learn/tau';
import { mulberry32 } from '../../src/data/prng';

describe('TauTuner', () => {
  it('starts at the initial tau and escalates below it', () => {
    const t = new TauTuner();
    expect(t.tau('x')).toBe(0.6);
    expect(t.shouldEscalate('x', 0.5)).toBe(true);
    expect(t.shouldEscalate('x', 0.7)).toBe(false);
  });

  it('raises tau when marginal non-escalated acts score poorly', () => {
    const t = new TauTuner({ minSamples: 3 });
    for (let i = 0; i < 3; i++) t.record({ contextKey: 'x', confidence: 0.65, escalated: false, reward: 0.3 });
    expect(t.tau('x')).toBeCloseTo(0.65);
    expect(t.history(true)[0].change).toBe('raise');
  });

  it('lowers tau when escalations do not beat the decision model', () => {
    const t = new TauTuner({ minSamples: 3 });
    for (let i = 0; i < 3; i++) t.record({ contextKey: 'x', confidence: 0.4, escalated: true, reward: 0.8, baselineReward: 0.8 });
    expect(t.tau('x')).toBeCloseTo(0.55);
  });

  it('keeps tau when escalations clearly help and acts are fine', () => {
    const t = new TauTuner({ minSamples: 3 });
    for (let i = 0; i < 12; i++) {
      t.record({ contextKey: 'x', confidence: 0.4, escalated: true, reward: 0.9, baselineReward: 0.4 });
      t.record({ contextKey: 'x', confidence: 0.65, escalated: false, reward: 0.9 });
    }
    expect(t.tau('x')).toBe(0.6);
  });

  it('stays within [0.3, 0.9] under adversarial streams', () => {
    const t = new TauTuner({ minSamples: 1 });
    for (let i = 0; i < 500; i++) t.record({ contextKey: 'up', confidence: t.tau('up') + 0.01, escalated: false, reward: 0 });
    expect(t.tau('up')).toBe(0.9);
    for (let i = 0; i < 500; i++) t.record({ contextKey: 'down', confidence: 0.1, escalated: true, reward: 0, baselineReward: 1 });
    expect(t.tau('down')).toBe(0.3);
    const rng = mulberry32(4);
    for (let i = 0; i < 2000; i++) {
      const conf = rng();
      t.record({ contextKey: 'rand', confidence: conf, escalated: rng() < 0.5, reward: rng(), baselineReward: rng() < 0.5 ? rng() : undefined });
    }
    for (const h of t.history()) {
      expect(h.tau).toBeGreaterThanOrEqual(0.3);
      expect(h.tau).toBeLessThanOrEqual(0.9);
    }
    expect(Object.keys(t.taus()).sort()).toEqual(['down', 'rand', 'up']);
    const r = TauTuner.fromJSON(JSON.parse(JSON.stringify(t.toJSON())));
    expect(r.taus()).toEqual(t.taus());
  });
});
