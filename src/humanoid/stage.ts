// Shared stage look + framing for the deterministic render page (src/app/render.ts, used by the judge's sheets) and
// the dashboard viewport (src/app/humanoid/viewport.ts), so both show the figure the same way.
//
// Contrast: the wooden figure (#d9b38c, lit relative luminance ~0.45-0.55) against a mid slate backdrop gives >= 3:1
// (WCAG relative-luminance ratio, measured on rendered pixels by out/lively/scripts/contrast.ts); the old warm-grey
// backdrop (#e8e4dd) was ~1.5:1 against the same figure.
// Framing: the clip's bounding height (sampled over the clip, raised arms included) fills FILL of the frame height.
import type { HumanoidClip } from './types.js';
import { sampleClip } from './sample.js';
import { fk } from './skeleton.js';

export const STAGE = {
  backdrop: '#434d58',
  floor: '#4a5460',
  gridMajor: 0x6f7a87,
  gridMinor: 0x5b6571,
  fog: [10, 22] as [number, number],
} as const;

/** Fraction of the frame height the figure's bounding height fills. */
export const FILL = 0.78;
/** Head top above the head joint (head ellipsoid centre 0.1 + radius 0.112). */
const HEAD_TOP = 0.215;
/** Hand tip beyond the wrist joint. */
const HAND_TIP = 0.12;

export interface ClipBounds { minX: number; maxX: number; minZ: number; maxZ: number; top: number }

/** Bounding box of the figure over the clip (sampled), floor to head / raised-hand top. */
export function clipBounds(clip: HumanoidClip | null, samples = 48): ClipBounds {
  const b: ClipBounds = { minX: 0, maxX: 0, minZ: 0, maxZ: 0, top: 1.72 };
  if (!clip) return b;
  let first = true;
  for (let i = 0; i <= samples; i++) {
    const s = sampleClip(clip, (clip.durationMs * i) / samples);
    const p = fk(s.joints, s.root);
    const top = Math.max(p.head[1] + HEAD_TOP, p.l_wrist[1] + HAND_TIP, p.r_wrist[1] + HAND_TIP);
    if (first) { b.minX = b.maxX = s.root.x; b.minZ = b.maxZ = s.root.z; b.top = top; first = false; }
    b.minX = Math.min(b.minX, s.root.x); b.maxX = Math.max(b.maxX, s.root.x);
    b.minZ = Math.min(b.minZ, s.root.z); b.maxZ = Math.max(b.maxZ, s.root.z);
    b.top = Math.max(b.top, top);
  }
  return b;
}

/**
 * Camera distance (perspective, vertical fov deg) so a figure of height `top` fills FILL of the frame height, and
 * a figure `width` wide (plus travel spread) still fits the frame width.
 */
export function frameDistance(top: number, fovDeg: number, aspect: number, spread = 0, width = 0.9): number {
  const vFov = (fovDeg * Math.PI) / 180;
  const distH = top / FILL / (2 * Math.tan(vFov / 2));
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
  const distW = (spread + width) / 0.9 / (2 * Math.tan(hFov / 2));
  return Math.max(distH, distW);
}
