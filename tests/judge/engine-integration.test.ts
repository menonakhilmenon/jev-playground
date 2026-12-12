// Runs the judge's Tier 1 checks on real engine output, so the two modules agree on geometry.
import { describe, expect, it } from 'vitest';
import { CATALOG, compilePlan, sampleTrace, DEMO_SCENE, DEMO_EVENT, DEMO_DECISION } from '../../src/engine/index.js';
import { runChecks } from '../../src/judge/index.js';
import type { Decision } from '../../src/types.js';

describe('judge × engine', () => {
  it('demo plan passes the hard checks', () => {
    const plan = compilePlan(DEMO_SCENE, DEMO_EVENT, DEMO_DECISION);
    const checks = runChecks(DEMO_SCENE, DEMO_EVENT, plan, sampleTrace(DEMO_SCENE, plan, 9));
    for (const name of ['end_at_rest', 'duration_guardrail', 'reduced_motion']) {
      expect(checks.find((c) => c.name === name)?.pass, name).toBe(true);
    }
  });

  it('every non-exit recipe ends at rest on its own', () => {
    const target = DEMO_SCENE.elements.find((e) => e.important) ?? DEMO_SCENE.elements[0];
    for (const r of CATALOG.filter((r) => r.category !== 'exit' && r.category !== 'idle')) {
      const event = { ...DEMO_EVENT, kind: 'click' as const, targetIds: [target.id], reducedMotion: false };
      const decision: Decision = { ...DEMO_DECISION, recipeByElement: { [target.id]: r.name }, intensity: 'moderate', stagger: 'none' };
      const plan = compilePlan(DEMO_SCENE, event, decision);
      const end = runChecks(DEMO_SCENE, event, plan, sampleTrace(DEMO_SCENE, plan, 9)).find((c) => c.name === 'end_at_rest');
      expect(end?.pass, `${r.name}: ${end?.detail}`).toBe(true);
    }
  });
});
