// Decision -> AnimationPlan compiler (System 0). Pure and deterministic; browser-safe.

import type { AnimationPlan, Decision, ElementSpec, ElementTrack, Keyframe, MotionEvent, RecipeCategory, Scene, Stagger } from '../types.js';
import { CATALOG, MAX_TRACK_MS, NONE_RECIPE, type Recipe } from './recipes.js';

export const MAX_PLAN_MS = 1200;
export const REDUCED_MOTION_MAX_MS = 200;
export const SEQUENTIAL_STEP_MS = 60;
export const CENTER_OUT_STEP_MS = 60; // within the 40-80ms bucket guideline
export const CENTER_OUT_BUCKETS = 4;

export interface CompileResult {
  plan: AnimationPlan;
  warnings: string[];
}

/** Compile a decision into a plan. Never throws on unknown ids/recipes. */
export function compilePlan(scene: Scene, event: MotionEvent, decision: Decision, catalog: Recipe[] = CATALOG): AnimationPlan {
  return compilePlanDetailed(scene, event, decision, catalog).plan;
}

/** Same as compilePlan, plus human-readable warnings (skipped elements, recipe fallbacks). */
export function compilePlanDetailed(scene: Scene, event: MotionEvent, decision: Decision, catalog: Recipe[] = CATALOG): CompileResult {
  const warnings: string[] = [];
  const byId = new Map(scene.elements.map((e) => [e.id, e]));
  const byName = new Map(catalog.map((r) => [r.name, r]));
  const noneRecipe = byName.get('none') ?? NONE_RECIPE;

  interface Pending { el: ElementSpec; category: RecipeCategory; durationMs: number; keyframes: Keyframe[] }
  const pending: Pending[] = [];

  for (const [elementId, recipeName] of Object.entries(decision.recipeByElement ?? {})) {
    const el = byId.get(elementId);
    if (!el) {
      warnings.push(`unknown element "${elementId}" skipped`);
      continue;
    }
    let recipe = byName.get(recipeName);
    if (!recipe) {
      warnings.push(`unknown recipe "${recipeName}" for "${elementId}", using none`);
      recipe = noneRecipe;
    }
    let compiled: { durationMs: number; keyframes: Keyframe[] };
    try {
      compiled = recipe.compile(el, decision.intensity, scene);
    } catch (err) {
      warnings.push(`recipe "${recipe.name}" threw for "${elementId}" (${String(err)}), using none`);
      recipe = noneRecipe;
      compiled = { durationMs: 0, keyframes: [] };
    }
    let durationMs = clamp(Math.round(compiled.durationMs || 0), 0, MAX_TRACK_MS);
    let keyframes = compiled.keyframes ?? [];
    if (event.reducedMotion) {
      const rm = reducedMotionKeyframes(recipe.category, durationMs);
      durationMs = rm.durationMs;
      keyframes = rm.keyframes;
    }
    if (keyframes.length === 0) durationMs = 0;
    pending.push({ el, category: recipe.category, durationMs, keyframes });
  }

  // Stagger only applies to tracks that actually animate.
  const animated = pending.filter((p) => p.keyframes.length > 0).map((p) => p.el);
  const delays = staggerDelays(scene, event, animated, decision.stagger);

  let tracks: ElementTrack[] = pending.map((p) => ({
    elementId: p.el.id,
    delayMs: p.keyframes.length > 0 ? delays.get(p.el.id) ?? 0 : 0,
    durationMs: p.durationMs,
    keyframes: p.keyframes,
  }));

  // Clamp plan length: compress delays proportionally (keeps ordering) so total <= MAX_PLAN_MS.
  let factor = 1;
  for (const t of tracks) {
    if (t.delayMs + t.durationMs > MAX_PLAN_MS && t.delayMs > 0) {
      factor = Math.min(factor, Math.max(0, MAX_PLAN_MS - t.durationMs) / t.delayMs);
    }
  }
  if (factor < 1) {
    warnings.push(`stagger compressed by ${factor.toFixed(2)} to fit ${MAX_PLAN_MS}ms`);
    tracks = tracks.map((t) => ({ ...t, delayMs: Math.floor(t.delayMs * factor) }));
  }

  const totalMs = Math.min(MAX_PLAN_MS, tracks.reduce((m, t) => Math.max(m, t.delayMs + t.durationMs), 0));
  const id = `${event.id}-${fnv1a(JSON.stringify({ s: scene.id, r: event.reducedMotion ?? false, tracks }))}`;
  return { plan: { id, eventId: event.id, sceneId: scene.id, tracks, totalMs }, warnings };
}

/** Opacity-only replacement used when the user prefers reduced motion. */
export function reducedMotionKeyframes(category: RecipeCategory, originalMs: number): { durationMs: number; keyframes: Keyframe[] } {
  const ms = Math.min(REDUCED_MOTION_MAX_MS, Math.max(150, originalMs));
  switch (category) {
    case 'entrance':
      return { durationMs: ms, keyframes: [{ offset: 0, opacity: 0, easing: 'ease-out' }, { offset: 1, opacity: 1 }] };
    case 'exit':
      return { durationMs: ms, keyframes: [{ offset: 0, opacity: 1, easing: 'ease-in' }, { offset: 1, opacity: 0 }] };
    case 'emphasis':
    case 'feedback':
      return {
        durationMs: ms,
        keyframes: [
          { offset: 0, opacity: 1, easing: 'ease-in-out' },
          { offset: 0.5, opacity: 0.6, easing: 'ease-in-out' },
          { offset: 1, opacity: 1 },
        ],
      };
    default:
      return { durationMs: 0, keyframes: [] };
  }
}

/** Per-element start delays for a stagger mode. */
export function staggerDelays(scene: Scene, event: MotionEvent, elements: ElementSpec[], stagger: Stagger): Map<string, number> {
  const out = new Map<string, number>();
  if (stagger === 'sequential') {
    const ids = new Set(elements.map((e) => e.id));
    const order: string[] = [];
    for (const id of event.targetIds ?? []) if (ids.has(id) && !order.includes(id)) order.push(id);
    // Non-target animated elements follow in scene order.
    for (const el of scene.elements) if (ids.has(el.id) && !order.includes(el.id)) order.push(el.id);
    order.forEach((id, i) => out.set(id, i * SEQUENTIAL_STEP_MS));
  } else if (stagger === 'center_out') {
    const cx = scene.width / 2;
    const cy = scene.height / 2;
    const dist = elements.map((e) => Math.hypot(e.box.x + e.box.w / 2 - cx, e.box.y + e.box.h / 2 - cy));
    const maxD = Math.max(0, ...dist);
    elements.forEach((e, i) => {
      const bucket = maxD > 0 ? Math.min(CENTER_OUT_BUCKETS - 1, Math.floor((dist[i] / maxD) * CENTER_OUT_BUCKETS)) : 0;
      out.set(e.id, bucket * CENTER_OUT_STEP_MS);
    });
  } else {
    for (const e of elements) out.set(e.id, 0);
  }
  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** 32-bit FNV-1a, hex. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
