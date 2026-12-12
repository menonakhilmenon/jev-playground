// Shared state + question construction used by the Decisions and LLM providers.
import type { ElementSpec, EventKind, MotionEvent, RecipeCategory, RecipeMeta, Scene, Stagger } from '../types.js';
import { INTENSITIES, STAGGERS } from '../types.js';
import type { ChoiceOption, DecisionQuestion } from './client.js';

export const MAX_CHOICES = 255;
export const MAX_QUESTIONS = 400;
const NAME_RE = /^[A-Za-z0-9_]{1,64}$/;

/** Which recipe categories are candidates for each event kind. `none` is always added. */
export const CATEGORIES_BY_EVENT: Record<EventKind, RecipeCategory[]> = {
  enter: ['entrance'],
  click: ['feedback', 'emphasis'],
  hover: ['feedback', 'emphasis'],
  success: ['feedback', 'emphasis'],
  error: ['feedback', 'emphasis'],
  notify: ['entrance', 'emphasis'],
  exit: ['exit'],
};

export const NONE_OPTION: ChoiceOption = { value: 'none', description: 'No animation; element stays still.' };

export const INTENSITY_DESCRIPTIONS: Record<string, string> = {
  subtle: 'Barely noticeable, small distances, short and soft.',
  moderate: 'Clearly visible but restrained.',
  bold: 'Large, expressive, attention-grabbing.',
};

export const STAGGER_DESCRIPTIONS: Record<Stagger, string> = {
  none: 'All target elements animate at the same time.',
  sequential: 'Target elements animate one after another in reading order.',
  center_out: 'Elements nearest the screen center go first, then outward.',
};

/**
 * Candidate recipes for an event kind, in a FIXED canonical order
 * (alphabetical by name, `none` last) independent of catalog order. Capped at 255.
 */
export function candidateRecipes(kind: EventKind, catalog: RecipeMeta[]): ChoiceOption[] {
  const cats = new Set(CATEGORIES_BY_EVENT[kind]);
  const seen = new Set<string>();
  const opts: ChoiceOption[] = [];
  for (const r of catalog) {
    if (r.name === 'none' || r.category === 'none' || !cats.has(r.category) || seen.has(r.name)) continue;
    seen.add(r.name);
    opts.push({ value: r.name, description: r.description });
  }
  opts.sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  const noneMeta = catalog.find((r) => r.name === 'none');
  const none = noneMeta ? { value: 'none', description: noneMeta.description } : NONE_OPTION;
  return [...opts.slice(0, MAX_CHOICES - 1), none];
}

/** Question name for an element's recipe. Sanitizes ids to [A-Za-z0-9_]; caller should use the returned map. */
export function recipeQuestionName(elementId: string): string {
  const safe = elementId.replace(/[^A-Za-z0-9_]/g, '_');
  return `recipe__${safe}`.slice(0, 64);
}

export function isValidQuestionName(name: string): boolean {
  return NAME_RE.test(name);
}

function positionSummary(el: ElementSpec, scene: Scene): string {
  const cx = (el.box.x + el.box.w / 2) / scene.width;
  const cy = (el.box.y + el.box.h / 2) / scene.height;
  const h = cx < 1 / 3 ? 'left' : cx > 2 / 3 ? 'right' : 'center';
  const v = cy < 1 / 3 ? 'top' : cy > 2 / 3 ? 'bottom' : 'middle';
  const area = (el.box.w * el.box.h) / (scene.width * scene.height);
  const size = area < 0.02 ? 'small' : area < 0.12 ? 'medium' : 'large';
  return `${v}-${h}, ${size} (${Math.round(el.box.w)}x${Math.round(el.box.h)}px, ${(area * 100).toFixed(1)}% of screen)`;
}

/** Compact, deterministic text description of scene + event + target elements. */
export function buildState(scene: Scene, event: MotionEvent): string {
  const lines = [
    `scene: tone=${scene.tone} density=${scene.density.toFixed(2)} size=${scene.width}x${scene.height} elements=${scene.elements.length}`,
    `event: kind=${event.kind}${event.note ? ` note=${JSON.stringify(event.note)}` : ''} reducedMotion=${!!event.reducedMotion}`,
    `targets (${event.targetIds.length}):`,
  ];
  for (const id of event.targetIds) {
    const el = scene.elements.find((e) => e.id === id);
    if (!el) {
      lines.push(`- ${id}: (not in scene)`);
      continue;
    }
    lines.push(
      `- ${el.id}: role=${el.role}${el.label ? ` label=${JSON.stringify(el.label)}` : ''} important=${!!el.important} pos=${positionSummary(el, scene)}`,
    );
  }
  if (event.reducedMotion) lines.push('note: user prefers reduced motion; favor subtle or no motion.');
  return lines.join('\n');
}

export interface QuestionSet {
  state: string;
  questions: DecisionQuestion[];
  /** question name -> elementId */
  recipeQuestions: Map<string, string>;
  candidates: ChoiceOption[];
  hasStagger: boolean;
}

export function buildQuestions(scene: Scene, event: MotionEvent, catalog: RecipeMeta[]): QuestionSet {
  const candidates = candidateRecipes(event.kind, catalog);
  const questions: DecisionQuestion[] = [];
  const recipeQuestions = new Map<string, string>();
  const targets = [...new Set(event.targetIds)].slice(0, MAX_QUESTIONS - 3);
  for (const id of targets) {
    let name = recipeQuestionName(id);
    for (let i = 2; recipeQuestions.has(name); i++) name = `${recipeQuestionName(id).slice(0, 58)}_${i}`;
    recipeQuestions.set(name, id);
    const el = scene.elements.find((e) => e.id === id);
    questions.push({
      type: 'choice',
      name,
      instructions: `Pick the motion recipe for element "${id}"${el ? ` (${el.role})` : ''} for this ${event.kind} event, matching the scene tone.`,
      choices: candidates,
    });
  }
  questions.push({
    type: 'score',
    name: 'intensity',
    instructions: 'How strong should the motion be, given the tone, screen density and event importance?',
    levels: INTENSITIES.map((l) => ({ label: l, description: INTENSITY_DESCRIPTIONS[l] })),
  });
  const hasStagger = targets.length > 1;
  if (hasStagger) {
    questions.push({
      type: 'choice',
      name: 'stagger',
      instructions: 'How should the target elements be ordered in time?',
      choices: STAGGERS.map((s) => ({ value: s, description: STAGGER_DESCRIPTIONS[s] })),
    });
  }
  questions.push({
    type: 'predicate',
    name: 'too_busy',
    instructions: 'Adding motion here would distract from something more important on screen.',
  });
  return { state: buildState(scene, event), questions, recipeQuestions, candidates, hasStagger };
}
