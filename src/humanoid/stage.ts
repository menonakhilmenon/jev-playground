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
import { boardPoseAt, hasTerrain, poolOf, terrainAt, type SeatLike } from './props.js';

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

export interface ClipBounds {
  minX: number; maxX: number; minZ: number; maxZ: number; top: number;
  /** A swim (a pool in the seats, swim.ts): the body's lowest point (the frame spans bottom..top, not the floor up) and its length (the frame's width: a body lying in the water). */
  bottom?: number; width?: number;
  /** A car (mount.ts): the framed point's height (the driver's chest), instead of the middle of floor..top. */
  focusY?: number;
}

/** Bounding box of the figure over the clip (sampled), floor to head / raised-hand top. */
export function clipBounds(clip: HumanoidClip | null, samples = 48): ClipBounds {
  const b: ClipBounds = { minX: 0, maxX: 0, minZ: 0, maxZ: 0, top: 1.72 };
  if (!clip) return b;
  let first = true;
  // on a staircase (stairs.ts) the figure's height is measured from the ground under it (the camera follows the rise)
  const seats = (clip as { seats?: SeatLike[] }).seats;
  const terrain = hasTerrain(seats);
  for (let i = 0; i <= samples; i++) {
    const s = sampleClip(clip, (clip.durationMs * i) / samples);
    const p = fk(s.joints, s.root);
    const top = Math.max(p.head[1] + HEAD_TOP, p.l_wrist[1] + HAND_TIP, p.r_wrist[1] + HAND_TIP) - (terrain ? groundUnder(seats, p) : 0);
    if (first) { b.minX = b.maxX = s.root.x; b.minZ = b.maxZ = s.root.z; b.top = top; first = false; }
    b.minX = Math.min(b.minX, s.root.x); b.maxX = Math.max(b.maxX, s.root.x);
    b.minZ = Math.min(b.minZ, s.root.z); b.maxZ = Math.max(b.maxZ, s.root.z);
    b.top = Math.max(b.top, top);
  }
  // fishing (fishbow.ts): the rod stands ~1 m above the hands; frame the lower part of it too (its tip stays out)
  if ((clip as { fishbow?: readonly { kind: string }[] }).fishbow?.some((w) => w.kind === 'fish')) b.top = Math.max(b.top, 2.4);
  // an umbrella held overhead / a kite on its line (outdoor.ts, docs/outdoor.md): the canopy's top, the kite and its
  // distance out from the walker framed too (the frame widens for it)
  for (const h of (clip as { held?: readonly { kind: string; stroll?: { kind: string; path: readonly (readonly number[])[] } }[] }).held ?? []) {
    const S = h.kind === 'stroll' ? h.stroll : undefined;
    if (!S || (S.kind !== 'umbrella' && S.kind !== 'kite')) continue;
    const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
    let y = 0, d = 0;
    for (let i = 0; i < S.path.length; i += 5) {
      const r = S.path[i], q = S.kind === 'umbrella' ? 4 : 10;
      y = Math.max(y, r[q + 1]); d = Math.max(d, Math.hypot(r[q] - cx, r[q + 2] - cz));
    }
    b.top = Math.max(b.top, y + (S.kind === 'umbrella' ? 0.1 : 0.5));
    if (S.kind === 'kite') b.width = Math.max(b.width ?? 0.9, 2 * d + 0.6);
  }
  // a mount (mount.ts, docs/mount.md): the car's body / the horse framed round the rider, the lasso's dummy and the loop's flight to it
  const mount = seats?.find((s) => s.board && (s.board.kind === 'car' || s.board.kind === 'horse' || s.board.kind === 'lasso'))?.board;
  // (the car: framed round the driver, not the whole car: the camera turns with the car and looks at the chest, so the
  // driver's upper body and the wheel stay in view through the bend; mountViewYaw)
  if (mount) b.width = Math.max(b.width ?? 0.9, mount.kind === 'car' ? (CAR_VIEW.on ? CAR_VIEW.width : 1.9) : mount.kind === 'horse' ? 2.5 : 3.0);
  if (mount?.kind === 'car' && CAR_VIEW.on) {
    let y = 0;
    for (let i = 0; i <= samples; i++) { const sm = sampleClip(clip, (clip.durationMs * i) / samples); y += fk(sm.joints, sm.root).chest[1]; }
    b.focusY = y / (samples + 1) + CAR_VIEW.lift;
  }
  // a trampoline (workout.ts, docs/workout.md): its frame ring (1.96 m across) framed round the jumper
  if (seats?.some((s) => s.kind === 'trampoline')) b.width = Math.max(b.width ?? 0.9, 2.4);
  if (poolOf(seats)) {
    // in the water: frame the body (lying at the surface, or upright treading water), not the floor up to it
    let lo = Infinity, hi = -Infinity, len = 0;
    for (let i = 0; i <= samples; i++) {
      const sm = sampleClip(clip, (clip.durationMs * i) / samples);
      const p = fk(sm.joints, sm.root);
      const pts = Object.values(p);
      for (const q of pts) { lo = Math.min(lo, q[1]); hi = Math.max(hi, q[1]); }
      for (const a of pts) for (const c of pts) len = Math.max(len, Math.hypot(a[0] - c[0], a[2] - c[2]));
    }
    b.bottom = Math.max(0, lo - 0.12);
    b.top = hi + 0.2;
    b.width = len + 0.3;
  }
  return b;
}

/**
 * The car's framing (mount.ts, docs/mount.md): on, the frame is CAR_VIEW.width wide round the driver (1.9 m before:
 * the car's body filled the frame and the driver was small), the camera aims at the driver's chest (+ lift) and turns
 * with the car's heading (mountViewYaw: the bend to the right turned the car's grille to the fixed front-3/4 camera,
 * the driver hidden behind the windscreen frame); the front-3/4 view is raised (elev, x the distance) to look into the
 * cabin over the door. false (env HUMANOID_CAR_VIEW=0) = the old framing.
 */
export const CAR_VIEW = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_CAR_VIEW !== '0', width: 1.3, lift: 0.05, elev: 0.3 };

/**
 * The camera's turn with a car at time t (deg, the heading's mean over +-windowMs; undefined = not a car clip): the
 * render page adds it to the view's azimuth, so front-3/4 and side stay that relative to the car.
 */
export function mountViewYaw(clip: HumanoidClip | null, tMs: number, windowMs = 400, steps = 8): number | undefined {
  if (!clip || !CAR_VIEW.on) return undefined;
  const car = (clip as { seats?: SeatLike[] }).seats?.find((s) => s.board?.kind === 'car')?.board;
  const path = car?.paths?.[0];
  if (!path?.length) return undefined;
  let y = 0;
  const y0 = boardPoseAt(path, Math.max(0, tMs - windowMs)).yaw;
  for (let i = 0; i <= steps; i++) {
    const t = Math.min(clip.durationMs, Math.max(0, tMs - windowMs + (2 * windowMs * i) / steps));
    let d = (boardPoseAt(path, t).yaw - y0) % 360;
    if (d > 180) d -= 360; if (d < -180) d += 360;
    y += y0 + d;
  }
  return y / (steps + 1);
}

/**
 * The easel's view turn (craft.ts, docs/craft.md; deg, undefined = no easel): the canvas stands between the painter
 * and the fixed front-3/4 camera, so the views turn to the painting arm's side: front-3/4 looks at the painter from
 * the brush side past the canvas's edge (70 deg off the face), side from behind that shoulder onto the canvas's face.
 * env HUMANOID_CANVAS_VIEW=0 = the fixed views.
 */
export function craftViewYaw(clip: HumanoidClip | null): number | undefined {
  if (!clip || (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_CANVAS_VIEW === '0') return undefined;
  const e = (clip as { seats?: SeatLike[] }).seats?.find((s) => s.craft?.kind === 'canvas');
  if (!e) return undefined;
  return (e.yaw ?? 0) + (e.craft!.m < 0 ? -35 : 105);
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

/** Horizontal root travel (m) above which the render page follows the character instead of framing the whole path. */
export const FOLLOW_SPREAD_M = 0.6;

/** Largest horizontal extent of the root over the clip (m). */
export function rootSpreadOf(b: ClipBounds): number {
  return Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
}

/**
 * Follow-camera target at time t (render page, docs/defaults.md): the mean root x/z over a +-windowMs window, so the
 * camera tracks a walk smoothly (no step bob) and deterministically (the same frame always renders the same image).
 */
export function followFocus(clip: HumanoidClip, tMs: number, windowMs = 400, steps = 8): { x: number; z: number; y?: number } {
  let x = 0, z = 0, y = 0;
  const seats = (clip as { seats?: SeatLike[] }).seats;
  const terrain = hasTerrain(seats);
  for (let i = 0; i <= steps; i++) {
    const t = Math.min(clip.durationMs, Math.max(0, tMs - windowMs + (2 * windowMs * i) / steps));
    const s = sampleClip(clip, t);
    const r = s.root;
    x += r.x; z += r.z;
    if (terrain) y += groundUnder(seats, fk(s.joints, s.root));
  }
  // (on a staircase: the mean ground height under the feet, so the camera rises with the climb)
  return terrain ? { x: x / (steps + 1), z: z / (steps + 1), y: y / (steps + 1) } : { x: x / (steps + 1), z: z / (steps + 1) };
}

/** Ground height under a posed figure on a staircase: the mean of the treads under its ankles. */
export function groundUnder(seats: readonly SeatLike[] | undefined, p: Record<string, readonly number[]>): number {
  // (the sole's height picks a ladder's rung under the foot)
  return (terrainAt(seats, p.l_ankle[0], p.l_ankle[2], p.l_ankle[1] - 0.06) + terrainAt(seats, p.r_ankle[0], p.r_ankle[2], p.r_ankle[1] - 0.06)) / 2;
}
