// Fixed benchmark set: N (scene, event) pairs covering every template x event kind.
import type { MotionEvent, Scene } from '../types';
import { EVENT_KINDS, TEMPLATES, generateEvent, generateScene, type TemplateName } from './generate';
import { int, mulberry32 } from './prng';

export interface BenchCase {
  id: string;
  template: TemplateName;
  scene: Scene;
  event: MotionEvent;
}

/** Templates cycle every case; event kinds cycle every block of 6, so all 42 combos appear 2-3 times in 100. */
export function buildBench(seed = 42, n = 100): BenchCase[] {
  const rng = mulberry32(seed);
  const out: BenchCase[] = [];
  for (let i = 0; i < n; i++) {
    const template = TEMPLATES[i % TEMPLATES.length];
    const kind = EVENT_KINDS[Math.floor(i / TEMPLATES.length) % EVENT_KINDS.length];
    const sceneSeed = int(rng, 1, 1_000_000);
    const scene = generateScene(sceneSeed, { template });
    const event = generateEvent(scene, kind, seed, i);
    out.push({ id: `bench-${String(i).padStart(3, '0')}`, template, scene, event });
  }
  return out;
}
