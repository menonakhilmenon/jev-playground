import { describe, expect, it } from 'vitest';
import { buildQuestions, buildState, candidateRecipes, isValidQuestionName, recipeQuestionName } from '../../src/decide/questions.js';
import type { RecipeMeta } from '../../src/types.js';
import { CLICK, ENTER_MANY, FAKE_CATALOG, SCENE } from './helpers.js';

const shuffle = <T,>(a: T[], seed: number) => {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    seed = (seed * 9301 + 49297) % 233280;
    const j = Math.floor((seed / 233280) * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
};

describe('question construction', () => {
  it('filters candidates by event kind and always ends with none', () => {
    expect(candidateRecipes('click', FAKE_CATALOG).map((c) => c.value)).toEqual(['press', 'pulse', 'shake', 'wiggle', 'none']);
    expect(candidateRecipes('enter', FAKE_CATALOG).map((c) => c.value)).toEqual(['fade_rise', 'slide_in', 'spring_pop', 'none']);
    expect(candidateRecipes('exit', FAKE_CATALOG).map((c) => c.value)).toEqual(['fade_out', 'none']);
    expect(candidateRecipes('notify', FAKE_CATALOG).map((c) => c.value)).toContain('pulse');
    expect(candidateRecipes('exit', []).map((c) => c.value)).toEqual(['none']);
  });

  it('keeps a fixed canonical option order regardless of catalog order', () => {
    const base = JSON.stringify(buildQuestions(SCENE, ENTER_MANY, FAKE_CATALOG).questions);
    for (let s = 1; s < 6; s++) expect(JSON.stringify(buildQuestions(SCENE, ENTER_MANY, shuffle(FAKE_CATALOG, s)).questions)).toBe(base);
  });

  it('caps choices at 255 with unique values', () => {
    const big: RecipeMeta[] = Array.from({ length: 400 }, (_, i) => ({ name: `r_${String(i).padStart(3, '0')}`, category: 'entrance', description: 'x' }));
    const c = candidateRecipes('enter', big);
    expect(c).toHaveLength(255);
    expect(c.at(-1)!.value).toBe('none');
    expect(new Set(c.map((x) => x.value)).size).toBe(255);
  });

  it('produces valid, unique question names and stagger only for >1 target', () => {
    const one = buildQuestions(SCENE, CLICK, FAKE_CATALOG);
    expect(one.questions.map((q) => q.name)).toEqual(['recipe__cta', 'intensity', 'too_busy']);
    const many = buildQuestions(SCENE, { ...ENTER_MANY, targetIds: ['card-1', 'card.1', 'title'] }, FAKE_CATALOG);
    const names = many.questions.map((q) => q.name);
    expect(names).toContain('stagger');
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(isValidQuestionName(n)).toBe(true);
    expect([...many.recipeQuestions.values()]).toEqual(['card-1', 'card.1', 'title']);
    expect(recipeQuestionName('a'.repeat(100)).length).toBeLessThanOrEqual(64);
  });

  it('builds a compact state string', () => {
    const s = buildState(SCENE, { ...CLICK, note: 'user just paid', reducedMotion: true });
    expect(s).toContain('tone=playful');
    expect(s).toContain('kind=click');
    expect(s).toContain('"user just paid"');
    expect(s).toContain('role=button');
    expect(s).toContain('important=true');
    expect(s).toContain('bottom-center');
    expect(s).toContain('reducedMotion=true');
  });
});
