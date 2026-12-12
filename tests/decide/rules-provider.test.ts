import { describe, expect, it } from 'vitest';
import { RulesProvider } from '../../src/decide/rules-provider.js';
import type { EventKind, Tone } from '../../src/types.js';
import { CLICK, ENTER_MANY, FAKE_CATALOG, SCENE } from './helpers.js';

describe('RulesProvider', () => {
  const r = new RulesProvider();
  it('is deterministic and confident', async () => {
    const a = await r.decide(SCENE, ENTER_MANY, FAKE_CATALOG);
    const b = await r.decide(SCENE, ENTER_MANY, [...FAKE_CATALOG].reverse());
    expect(a.recipeByElement).toEqual(b.recipeByElement);
    expect(a).toMatchObject({ confidence: 1, source: 'rules', stagger: 'sequential', intensity: 'moderate', costUsd: 0 });
    expect(a.latencyMs).toBeLessThan(50);
  });

  it('only picks candidate recipes for every kind x tone', () => {
    const kinds: EventKind[] = ['enter', 'click', 'hover', 'success', 'error', 'notify', 'exit'];
    const tones: Tone[] = ['playful', 'professional', 'calm', 'energetic'];
    const names = new Set(FAKE_CATALOG.map((x) => x.name));
    for (const kind of kinds) for (const tone of tones) {
      const d = r.decideSync({ ...SCENE, tone }, { ...ENTER_MANY, kind }, FAKE_CATALOG);
      for (const v of Object.values(d.recipeByElement)) expect(names.has(v)).toBe(true);
    }
  });

  it('maps tone to intensity and single target to no stagger', () => {
    expect(r.decideSync({ ...SCENE, tone: 'energetic' }, CLICK, FAKE_CATALOG)).toMatchObject({ intensity: 'bold', stagger: 'none' });
    expect(r.decideSync({ ...SCENE, tone: 'calm' }, CLICK, FAKE_CATALOG).intensity).toBe('subtle');
    expect(r.decideSync(SCENE, CLICK, FAKE_CATALOG).recipeByElement.cta).toBe('press'); // playful click: spring_pop not a feedback candidate
    expect(r.decideSync(SCENE, { ...CLICK, kind: 'error' }, FAKE_CATALOG).recipeByElement.cta).toBe('shake');
  });
});
