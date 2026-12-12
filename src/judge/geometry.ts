// Geometry helpers over trace samples.
// Convention (engine contract, src/engine/sample.ts): ElementSample.{x,y,w,h} is the
// element's VISUAL box, already scaled about its center and then translated.
// `scale` and `rotate` are reported separately for reference only.
import type { Box, ElementSample, Scene } from '../types.js';

export const VISIBLE_OPACITY = 0.05;

export function visualBox(s: ElementSample): Box {
  return { x: s.x, y: s.y, w: s.w, h: s.h };
}

export function overlapArea(a: Box, b: Box): number {
  const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ix > 0 && iy > 0 ? ix * iy : 0;
}

/** Fraction of the box's area outside the viewport, 0..1. */
export function fractionOutside(b: Box, width: number, height: number): number {
  const area = b.w * b.h;
  if (area <= 0) return 0;
  return 1 - overlapArea(b, { x: 0, y: 0, w: width, h: height }) / area;
}

/** Center displacement from the resting box, px. */
export function displacement(s: ElementSample, rest: Box): { dx: number; dy: number; dist: number } {
  const dx = s.x + s.w / 2 - (rest.x + rest.w / 2);
  const dy = s.y + s.h / 2 - (rest.y + rest.h / 2);
  return { dx, dy, dist: Math.hypot(dx, dy) };
}

export function restBoxes(scene: Scene): Map<string, Box> {
  return new Map(scene.elements.map((e) => [e.id, e.box]));
}

export const isVisible = (s: ElementSample) => (s.opacity ?? 1) > VISIBLE_OPACITY;
