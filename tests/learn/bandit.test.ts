import { describe, expect, it } from 'vitest';
import { RecipeBandit, contextKey } from '../../src/learn/bandit';

const prior = [
  { value: 'spring_pop', probability: 0.6 },
  { value: 'fade_rise', probability: 0.3 },
  { value: 'wiggle', probability: 0.1 },
];

describe('RecipeBandit', () => {
  it('builds default context keys', () => {
    expect(contextKey({ tone: 'playful' }, { kind: 'click' }, { role: 'button' })).toBe('playful|click|button');
  });

  it('trusts the decision prior with no observations', () => {
    const b = new RecipeBandit({ seed: 1 });
    let overrides = 0;
    for (let i = 0; i < 200; i++) if (b.choose('ctx', prior).overridden) overrides++;
    expect(overrides).toBeLessThan(10); // log(0.6) - log(0.3) = 0.69 > Beta sample spread most of the time
  });

  it('overrides the prior once the judge consistently prefers another recipe', () => {
    const b = new RecipeBandit({ seed: 2 });
    for (let i = 0; i < 40; i++) {
      b.update('ctx', 'spring_pop', 0.1);
      b.update('ctx', 'fade_rise', 0.95);
    }
    expect(b.priorWeight('ctx')).toBeLessThan(0.2);
    const r = b.choose('ctx', prior, { greedy: true });
    expect(r.value).toBe('fade_rise');
    expect(r.overridden).toBe(true);
    expect(r.priorArgmax).toBe('spring_pop');
    expect(r.scores).toHaveLength(3);
    // Other contexts are unaffected
    expect(b.choose('other', prior, { greedy: true }).value).toBe('spring_pop');
  });

  it('does fractional Beta updates and clamps rewards', () => {
    const b = new RecipeBandit();
    b.update('c', 'x', 0.7);
    b.update('c', 'x', 5);
    const p = b.posterior('c', 'x');
    expect(p.alpha).toBeCloseTo(1 + 0.7 + 1);
    expect(p.beta).toBeCloseTo(1 + 0.3);
    expect(p.n).toBe(2);
    expect(b.observations('c')).toBe(2);
  });

  it('floors tiny prior probabilities', () => {
    const b = new RecipeBandit();
    const r = b.choose('c', [{ value: 'a', probability: 0 }, { value: 'b', probability: 1 }], { greedy: true });
    expect(r.scores[0].logPrior).toBeCloseTo(Math.log(1e-3));
  });

  it('is reproducible with a seed and round-trips through JSON', () => {
    const run = () => {
      const b = new RecipeBandit({ seed: 9, halfLife: 2 });
      b.update('c', 'fade_rise', 0.8);
      return Array.from({ length: 20 }, () => b.choose('c', prior).value);
    };
    expect(run()).toEqual(run());
    const b = new RecipeBandit({ seed: 3 });
    b.update('c', 'fade_rise', 0.9);
    b.update('d', 'wiggle', 0.2);
    const c = RecipeBandit.fromJSON(JSON.parse(JSON.stringify(b.toJSON())));
    expect(c.toJSON()).toEqual(b.toJSON());
    expect(c.posterior('c', 'fade_rise')).toEqual(b.posterior('c', 'fade_rise'));
  });
});
