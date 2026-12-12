// Deterministic System 0 baseline: lookup table (event kind x tone x role) -> recipe.
import type {
  Decision,
  DecisionProvider,
  ElementRole,
  EventKind,
  Intensity,
  MotionEvent,
  OptionProb,
  RecipeMeta,
  Scene,
  Tone,
} from '../types.js';
import { candidateRecipes, recipeQuestionName } from './questions.js';

type Prefs = string[];
const ENERGETIC: Tone[] = ['playful', 'energetic'];

/**
 * Preference lists of recipe names (or name fragments). The first entry that matches a
 * candidate recipe (exact name first, then substring) wins. Catalog-agnostic on purpose.
 */
function preferences(kind: EventKind, tone: Tone, role: ElementRole | undefined): Prefs {
  // Exact names from src/engine/recipes.ts come first; fragments after them keep this catalog-agnostic.
  const lively = ENERGETIC.includes(tone);
  switch (kind) {
    case 'enter':
      if (role === 'toast') return ['slide_in_down', 'drop_in', 'fade_rise', 'slide_in', 'fade_in'];
      if (role === 'heading' || role === 'text') return lively ? ['fade_rise', 'slide_in_up', 'slide_in'] : ['fade_in', 'fade_rise'];
      if (role === 'badge' || role === 'icon') return lively ? ['spring_pop', 'scale_in', 'pop'] : ['scale_in', 'fade_in'];
      return lively ? ['spring_pop', 'scale_in', 'fade_rise'] : ['fade_rise', 'fade_in', 'scale_in'];
    case 'click':
      if (role === 'button' || role === 'icon') return lively ? ['press_squash', 'spring_pop', 'press', 'pulse'] : ['press_squash', 'press', 'pulse'];
      return lively ? ['press_squash', 'pulse', 'press'] : ['press_squash', 'glow_pulse', 'press', 'glow'];
    case 'hover':
      if (role === 'card' || role === 'image' || role === 'button') return ['hover_lift', 'lift', 'glow_pulse', 'glow'];
      return tone === 'playful' ? ['nudge', 'hover_lift', 'glow_pulse'] : ['glow_pulse', 'hover_lift', 'glow'];
    case 'success':
      return lively ? ['success_pop', 'check_pop', 'spring_pop', 'bounce', 'pop'] : ['success_pop', 'glow_pulse', 'check_pop', 'glow'];
    case 'error':
      return tone === 'calm' ? ['attention_flash', 'error_shake', 'flash', 'shake'] : ['error_shake', 'shake', 'attention_flash', 'flash'];
    case 'notify':
      if (role === 'badge' || role === 'icon') return lively ? ['heartbeat', 'pulse', 'spring_pop', 'pop'] : ['pulse', 'glow_pulse', 'pop'];
      if (role === 'toast') return ['slide_in_down', 'drop_in', 'slide_in', 'fade_rise'];
      return lively ? ['spring_pop', 'pulse', 'slide_in'] : ['fade_rise', 'glow_pulse', 'slide_in', 'pulse'];
    case 'exit':
      if (role === 'toast') return ['slide_out_right', 'fade_out', 'slide_out'];
      return lively ? ['scale_out', 'fade_out', 'slide_out'] : ['fade_out', 'fade_sink', 'slide_out'];
  }
}

const INTENSITY_BY_TONE: Record<Tone, Intensity> = {
  playful: 'moderate',
  energetic: 'bold',
  professional: 'subtle',
  calm: 'subtle',
};

export function pickRecipe(prefs: Prefs, candidates: string[]): string {
  const real = candidates.filter((c) => c !== 'none');
  for (const p of prefs) if (real.includes(p)) return p;
  for (const p of prefs) {
    const hit = real.find((c) => c.includes(p));
    if (hit) return hit;
  }
  return real[0] ?? 'none';
}

export class RulesProvider implements DecisionProvider {
  name = 'rules';

  async decide(scene: Scene, event: MotionEvent, catalog: RecipeMeta[]): Promise<Decision> {
    return this.decideSync(scene, event, catalog);
  }

  decideSync(scene: Scene, event: MotionEvent, catalog: RecipeMeta[]): Decision {
    const t0 = performance.now();
    const candidates = candidateRecipes(event.kind, catalog).map((c) => c.value);
    const recipeByElement: Record<string, string> = {};
    const probabilities: Record<string, OptionProb[]> = {};
    const targets = [...new Set(event.targetIds)];
    for (const id of targets) {
      const el = scene.elements.find((e) => e.id === id);
      let recipe: string;
      if (event.reducedMotion) {
        // Reduced motion: only opacity-style recipes on important elements, else nothing.
        recipe = el?.important ? pickRecipe(['fade_in', 'fade_out', 'fade', 'glow'], candidates.filter((c) => /fade|glow/.test(c))) : 'none';
      } else {
        recipe = pickRecipe(preferences(event.kind, scene.tone, el?.role), candidates);
      }
      recipeByElement[id] = recipe;
      probabilities[recipeQuestionName(id)] = [{ value: recipe, probability: 1 }];
    }
    const intensity: Intensity = event.reducedMotion ? 'subtle' : INTENSITY_BY_TONE[scene.tone];
    probabilities.intensity = [{ value: intensity, probability: 1 }];
    const stagger = targets.length > 1 ? 'sequential' : 'none';
    if (targets.length > 1) probabilities.stagger = [{ value: stagger, probability: 1 }];
    return {
      eventId: event.id,
      recipeByElement,
      intensity,
      stagger,
      tooBusy: scene.density,
      confidence: 1,
      probabilities,
      source: 'rules',
      latencyMs: performance.now() - t0,
      inputTokens: 0,
      costUsd: 0,
    };
  }
}
