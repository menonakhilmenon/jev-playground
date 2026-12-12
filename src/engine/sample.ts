// Deterministic evaluation of plans (no wall clock). Browser-safe.

import type { AnimationPlan, ElementSample, ElementSpec, ElementTrack, Keyframe, Scene, Trace } from '../types.js';
import { easingFn } from './easing.js';
import { REST } from './recipes.js';

export type AnimState = { opacity: number; translateX: number; translateY: number; scale: number; rotate: number };
const PROPS = ['opacity', 'translateX', 'translateY', 'scale', 'rotate'] as const;

/** Fill unspecified properties forward from the previous keyframe (first keyframe falls back to rest). */
export function normalizeKeyframes(keyframes: Keyframe[]): Array<AnimState & { offset: number; easing?: string }> {
  const sorted = [...keyframes].sort((a, b) => a.offset - b.offset);
  let prev: AnimState = { ...REST };
  return sorted.map((kf) => {
    const state = { ...prev };
    for (const p of PROPS) if (typeof kf[p] === 'number') state[p] = kf[p] as number;
    prev = state;
    return { offset: kf.offset, easing: kf.easing, ...state };
  });
}

/** State of a track at absolute plan time tMs (fill: both). */
export function evalTrack(track: ElementTrack | undefined, tMs: number): AnimState {
  if (!track || track.keyframes.length === 0) return { ...REST };
  const kfs = normalizeKeyframes(track.keyframes);
  const first = kfs[0];
  const last = kfs[kfs.length - 1];
  const pick = (s: AnimState): AnimState => ({ opacity: s.opacity, translateX: s.translateX, translateY: s.translateY, scale: s.scale, rotate: s.rotate });

  if (tMs < track.delayMs) return pick(first);
  if (track.durationMs <= 0 || tMs >= track.delayMs + track.durationMs) return pick(last);
  const p = (tMs - track.delayMs) / track.durationMs;
  if (p <= first.offset) return pick(first);
  if (p >= last.offset) return pick(last);

  let i = 0;
  while (i < kfs.length - 2 && p > kfs[i + 1].offset) i++;
  const a = kfs[i];
  const b = kfs[i + 1];
  const span = b.offset - a.offset;
  const local = span > 0 ? (p - a.offset) / span : 1;
  const e = easingFn(a.easing)(local);
  const out = {} as AnimState;
  for (const prop of PROPS) out[prop] = a[prop] + (b[prop] - a[prop]) * e;
  return out;
}

/** Visual box of an element: scale about its center, then translate. Rotation reported separately. */
export function sampleElement(el: ElementSpec, state: AnimState): ElementSample {
  const { x, y, w, h } = el.box;
  const nw = w * state.scale;
  const nh = h * state.scale;
  return {
    x: x + w / 2 + state.translateX - nw / 2,
    y: y + h / 2 + state.translateY - nh / 2,
    w: nw,
    h: nh,
    opacity: Math.min(1, Math.max(0, state.opacity)),
    scale: state.scale,
    rotate: state.rotate,
  };
}

/** All elements of the scene at time tMs. Elements without tracks are static at rest. */
export function sampleAt(scene: Scene, plan: AnimationPlan, tMs: number): Record<string, ElementSample> {
  const tracks = new Map(plan.tracks.map((t) => [t.elementId, t]));
  const out: Record<string, ElementSample> = {};
  for (const el of scene.elements) out[el.id] = sampleElement(el, evalTrack(tracks.get(el.id), tMs));
  return out;
}

/** Evenly spaced sample times from 0 to totalMs inclusive. */
export function sampleTimes(totalMs: number, n: number): number[] {
  const count = Math.max(1, Math.floor(n));
  if (count === 1) return [0];
  return Array.from({ length: count }, (_, i) => Math.round((i * totalMs) / (count - 1) * 1000) / 1000);
}

export function sampleTrace(scene: Scene, plan: AnimationPlan, n = 9): Trace {
  return {
    planId: plan.id,
    samples: sampleTimes(plan.totalMs, n).map((t) => ({ t, elements: sampleAt(scene, plan, t) })),
  };
}
