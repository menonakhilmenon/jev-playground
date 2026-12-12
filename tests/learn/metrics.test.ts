import { describe, expect, it } from 'vitest';
import type { Decision, RunRecord } from '../../src/types';
import { MetricsTracker, guessCategory, percentile } from '../../src/learn/metrics';

function rec(i: number, over: Partial<Decision> = {}, reward?: number, tier3Cost?: number): RunRecord {
  const decision: Decision = {
    eventId: `e${i}`,
    recipeByElement: { a: 'spring_pop' },
    intensity: 'moderate',
    stagger: 'none',
    tooBusy: 0.1,
    confidence: 0.8,
    probabilities: { recipe__a: [{ value: 'spring_pop', probability: 0.7 }, { value: 'fade_rise', probability: 0.3 }] },
    source: 'decisions_api',
    latencyMs: 100 + i,
    costUsd: 0.001,
    ...over,
  };
  return {
    scene: { id: 's', width: 960, height: 600, tone: 'calm', density: 0.5, elements: [] },
    event: { id: `e${i}`, sceneId: 's', kind: 'click', targetIds: ['a'] },
    decision,
    plan: { id: `p${i}`, eventId: `e${i}`, sceneId: 's', tracks: [], totalMs: 300 },
    judge: reward === undefined ? undefined : {
      planId: `p${i}`, tier1: [], reward,
      tier3: tier3Cost === undefined ? undefined : { scores: {}, critique: '', model: 'm', latencyMs: 2000, costUsd: tier3Cost },
    },
    ts: i,
  };
}

describe('MetricsTracker', () => {
  it('percentile uses nearest rank', () => {
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(xs, 50)).toBe(50);
    expect(percentile(xs, 95)).toBe(95);
    expect(percentile([], 50)).toBe(0);
  });

  it('computes rolling reward over the window', () => {
    const m = new MetricsTracker({ window: 3 });
    [0.1, 0.2, 0.3, 0.4].forEach((r, i) => m.add(rec(i, {}, r)));
    m.add(rec(4)); // unjudged
    const s = m.series();
    expect(s[2].rollingReward).toBeCloseTo(0.2);
    expect(s[3].rollingReward).toBeCloseTo(0.3);
    expect(s[4].rollingReward).toBeCloseTo(0.35); // last 3 points: 0.3, 0.4, null
    const snap = m.snapshot();
    expect(snap.meanReward).toBeCloseTo(0.25);
    expect(snap.judged).toBe(4);
    expect(snap.count).toBe(5);
  });

  it('tracks escalation, override, agreement, cost, latency', () => {
    const m = new MetricsTracker();
    m.add(rec(0, {}, 0.8, 0.01));
    m.add(rec(1, { source: 'bandit_override', recipeByElement: { a: 'fade_rise' } }, 0.9));
    m.add(rec(2, { source: 'llm_escalation', escalated: true, recipeByElement: { a: 'fade_rise' }, latencyMs: 3000, costUsd: 0.004 }, 0.7, 0.02));
    m.add(rec(3));
    const s = m.snapshot();
    expect(s.escalationRate).toBeCloseTo(0.25);
    expect(s.overrideRate).toBeCloseTo(0.25);
    expect(s.agreementRate).toBeCloseTo(2 / 3); // escalated record excluded
    expect(s.cost.decisionUsd).toBeCloseTo(0.007);
    expect(s.cost.judgeUsd).toBeCloseTo(0.03);
    expect(s.cost.totalUsd).toBeCloseTo(0.037);
    expect(s.latency.decisions_api.n).toBe(2);
    expect(s.latency.decisions_api.p50).toBe(100);
    expect(s.latency.llm_escalation.p95).toBe(3000);
    expect(s.latency.judge_tier3.n).toBe(2);
    expect(m.series()[3].cumulativeCostUsd).toBeCloseTo(0.037);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });

  it('scores gold agreement for decision argmax and final choice', () => {
    const cat = (r: string) => (({ spring_pop: 'entrance', fade_rise: 'entrance', shake: 'feedback', none: 'none' }) as const)[r as 'none'];
    const m = new MetricsTracker({ categoryOf: cat });
    const expectFeedback = { categories: ['feedback' as const], maxIntensity: 'moderate' as const, notes: '' };
    m.add(rec(0), { expect: expectFeedback }); // argmax spring_pop = entrance -> disagree
    m.add(rec(1, {
      source: 'bandit_override', recipeByElement: { a: 'shake' },
    }), { expect: expectFeedback }); // final shake -> agree
    m.add(rec(2, {
      recipeByElement: { a: 'shake', b: 'spring_pop' },
      probabilities: {
        recipe__a: [{ value: 'shake', probability: 0.9 }],
        recipe__b: [{ value: 'spring_pop', probability: 0.9 }],
      },
    }), { expect: { ...expectFeedback, mustNotAnimate: ['b'] } }); // b animates -> disagree
    m.add(rec(3, { recipeByElement: { a: 'shake' }, probabilities: { recipe__a: [{ value: 'shake', probability: 1 }] }, intensity: 'bold' }),
      { expect: expectFeedback }); // too intense
    const s = m.snapshot();
    expect(s.goldCases).toBe(4);
    expect(s.goldAgreementRate).toBe(0);
    expect(s.goldAgreementFinalRate).toBeCloseTo(0.25);
  });

  it('guesses categories from names', () => {
    expect(guessCategory('none')).toBe('none');
    expect(guessCategory('fade_out')).toBe('exit');
    expect(guessCategory('shake')).toBe('feedback');
    expect(guessCategory('pulse')).toBe('emphasis');
    expect(guessCategory('fade_rise')).toBe('entrance');
  });
});
