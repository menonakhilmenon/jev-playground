import { describe, expect, it } from 'vitest';
import { createSimulation, simulate } from '../../src/learn/simulate';

describe('simulate', () => {
  it('is deterministic for a seed', () => {
    expect(simulate({ seed: 3 }).summary).toEqual(simulate({ seed: 3 }).summary);
  });

  it('bandit learns to beat the prior-only baseline', () => {
    for (const seed of [7, 1, 2]) {
      const { summary: s } = simulate({ seed, useTau: false });
      expect(s.steps).toBe(300);
      expect(s.last50Reward).toBeGreaterThan(s.first50Reward);
      expect(s.last50Reward).toBeGreaterThan(s.last50Baseline + 0.03);
      expect(s.lastAgreement).toBeGreaterThan(s.priorAgreement);
      expect(s.overrideRate).toBeGreaterThan(0);
    }
  });

  it('bandit + tau keeps reward high while escalations fall', () => {
    for (const seed of [7, 1, 2]) {
      const { summary: s, steps } = simulate({ seed });
      expect(s.meanReward).toBeGreaterThan(s.meanBaseline + 0.03);
      expect(s.escalationRateLast50).toBeLessThan(s.escalationRateFirst50);
      for (const tau of Object.values(s.finalTaus)) {
        expect(tau).toBeGreaterThanOrEqual(0.3);
        expect(tau).toBeLessThanOrEqual(0.9);
      }
      for (const st of steps) expect(st.tau).toBeGreaterThanOrEqual(0.3);
    }
  });

  it('prior-only run matches the baseline', () => {
    const { summary: s } = simulate({ seed: 7, useTau: false, useBandit: false });
    expect(s.meanReward).toBeCloseTo(s.meanBaseline, 10);
    expect(s.overrideRate).toBe(0);
  });

  it('supports stepwise fast-forward', () => {
    const sim = createSimulation({ steps: 10 });
    while (!sim.done()) sim.step();
    expect(sim.steps).toHaveLength(10);
    expect(sim.summary().steps).toBe(10);
  });
});
