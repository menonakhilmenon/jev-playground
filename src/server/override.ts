// Bandit override wiring: re-rank the Decisions API's per-element recipe distribution with judge history.
import type { Decision, MotionEvent, Scene } from '../types.js';
import { recipeQuestionName } from '../decide/questions.js';
import type { OverrideFn } from '../decide/router.js';
import { contextKey, type RecipeBandit } from '../learn/bandit.js';

export interface OverrideNote { elementId: string; ctx: string; from: string; to: string }

export interface OverrideResult {
  decision?: Decision;   // undefined = no change
  notes: OverrideNote[];
}

/**
 * For each target element take decision.probabilities[recipeQuestionName(id)] as the prior and let the bandit choose.
 * If any element's pick changes, return a copy with recipeByElement updated and source 'bandit_override';
 * probabilities are kept intact (same object) so the dashboard still shows what System 1 said.
 * Escalated / LLM / rules decisions are left alone (no distribution to re-rank).
 */
export function applyBanditOverride(
  bandit: RecipeBandit,
  scene: Scene,
  event: MotionEvent,
  decision: Decision,
  opts: { greedy?: boolean } = {},
): OverrideResult {
  const notes: OverrideNote[] = [];
  if (decision.escalated || decision.source !== 'decisions_api') return { notes };
  const recipeByElement = { ...decision.recipeByElement };
  for (const id of Object.keys(decision.recipeByElement)) {
    const prior = decision.probabilities[recipeQuestionName(id)];
    if (!prior || prior.length < 2) continue;
    const el = scene.elements.find((e) => e.id === id);
    if (!el) continue;
    const ctx = contextKey(scene, event, el);
    const res = bandit.choose(ctx, prior, { greedy: opts.greedy });
    if (res.value !== recipeByElement[id]) {
      notes.push({ elementId: id, ctx, from: recipeByElement[id], to: res.value });
      recipeByElement[id] = res.value;
    }
  }
  if (!notes.length) return { notes };
  const raw = decision.raw && typeof decision.raw === 'object' ? { ...(decision.raw as object), banditOverride: notes } : { banditOverride: notes };
  return { decision: { ...decision, recipeByElement, source: 'bandit_override', raw }, notes };
}

/** Router `override` hook backed by a bandit. */
export function banditOverrideFn(bandit: RecipeBandit, opts: { greedy?: boolean } = {}): OverrideFn {
  return (_ctx, decision, scene, event) => applyBanditOverride(bandit, scene, event, decision, opts).decision;
}

/** Judge reward -> bandit update, one observation per target element with its final recipe. */
export function updateBanditFromRun(bandit: RecipeBandit, scene: Scene, event: MotionEvent, decision: Decision, reward: number): number {
  let n = 0;
  for (const [id, recipe] of Object.entries(decision.recipeByElement)) {
    const el = scene.elements.find((e) => e.id === id);
    if (!el) continue;
    bandit.update(contextKey(scene, event, el), recipe, reward);
    n++;
  }
  return n;
}
