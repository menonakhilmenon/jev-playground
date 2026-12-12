import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ROOT_MOVES } from '../../src/humanoid/types.js';
import { HumanoidRulesProvider, RulesPlanner, scoreGold, type HumanoidPromptCase } from '../../src/humanoid/direct/index.js';
import { CANONICAL, FAKE_POSES } from './direct-fixtures.js';

const data = JSON.parse(readFileSync(new URL('../../data/humanoid-prompts.json', import.meta.url), 'utf8')) as { prompts: HumanoidPromptCase[] };

describe('data/humanoid-prompts.json', () => {
  it('has ~40 cases with unique ids and only canonical names', () => {
    expect(data.prompts.length).toBeGreaterThanOrEqual(35);
    expect(new Set(data.prompts.map((p) => p.id)).size).toBe(data.prompts.length);
    for (const c of data.prompts) {
      const [lo, hi] = c.gold.beatsRange;
      expect(lo).toBeGreaterThanOrEqual(1);
      expect(hi).toBeLessThanOrEqual(6);
      expect(lo).toBeLessThanOrEqual(hi);
      for (const g of [...c.gold.mustInclude, ...(c.gold.mustNotInclude ?? [])]) {
        const allowed: readonly string[] = g.part === 'root' ? ROOT_MOVES : CANONICAL[g.part];
        expect(allowed, `${c.id}: part ${g.part}`).toBeDefined();
        for (const n of g.anyOf) expect(allowed, `${c.id}: ${g.part}=${n}`).toContain(n);
        if (typeof g.beat === 'number') expect(g.beat, c.id).toBeLessThan(hi);
      }
    }
  });

  it('rules baseline runs on every case (smoke, prints nothing)', () => {
    const planner = new RulesPlanner();
    const rules = new HumanoidRulesProvider();
    let hits = 0;
    let total = 0;
    for (const c of data.prompts) {
      const s = scoreGold(rules.decideSync(planner.planSync(c.prompt), FAKE_POSES), c.gold);
      hits += s.mustHits;
      total += s.mustTotal;
    }
    expect(hits / total).toBeGreaterThan(0.5);
  });
});
