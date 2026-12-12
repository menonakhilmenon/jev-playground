// Root-motion display helpers for the humanoid dashboard (pure, no DOM / three.js).
//
//   "Root motion" ON  : the mannequin travels in the world; the camera follows the root.
//   "Root motion" OFF : in place, like a game's in-place animation: the horizontal root translation (x/z) is
//                       stripped at display time; the gait, vertical bob (root.y) and facing (yaw) are kept.
import type { RootTransform } from '../../humanoid/types';

export interface PoseLike { root: RootTransform }

/** The pose with its root x/z replaced by `origin` (default 0, 0); y (bob, crouch, airborne lift) and yaw untouched. */
export function stripRootTranslation<P extends PoseLike>(pose: P, origin: { x: number; z: number } = { x: 0, z: 0 }): P {
  return { ...pose, root: { ...pose.root, x: origin.x, z: origin.z } };
}

/** Pose for display: unchanged with root motion on, in place with it off. */
export function displayPose<P extends PoseLike>(pose: P, rootMotion: boolean, origin?: { x: number; z: number }): P {
  return rootMotion ? pose : stripRootTranslation(pose, origin);
}

/**
 * Does restarting the loop jump visibly (end pose -> start pose)? True when the root ends more than 5 cm from where it
 * started (root motion on only) or the facing changed by more than 10 degrees (both modes). The page fades and snaps
 * the camera instead of whipping it across the room.
 */
export function loopSeamJumps(start: RootTransform, end: RootTransform, rootMotion: boolean): boolean {
  let dyaw = Math.abs(end.yaw - start.yaw) % 360;
  if (dyaw > 180) dyaw = 360 - dyaw;
  return dyaw > 10 || (rootMotion && Math.hypot(end.x - start.x, end.z - start.z) > 0.05);
}

/**
 * Exponential camera-follow step: moves `cur` toward `target` with time constant `tauMs` (frame-rate independent),
 * snapping when it is within 1 mm. Pure: returns the new point.
 */
export function followStep(cur: { x: number; z: number }, target: { x: number; z: number }, dtMs: number, tauMs = 350): { x: number; z: number } {
  const k = 1 - Math.exp(-Math.max(0, dtMs) / Math.max(1, tauMs));
  const x = cur.x + (target.x - cur.x) * k, z = cur.z + (target.z - cur.z) * k;
  return Math.hypot(target.x - x, target.z - z) < 1e-3 ? { x: target.x, z: target.z } : { x, z };
}

export const ROOT_MOTION_STORAGE_KEY = 'motion-arbiter.humanoid.rootMotion';

/** Persisted toggle (default ON). Tolerates a missing/blocked localStorage. */
export function loadRootMotion(storage: Pick<Storage, 'getItem'> | undefined): boolean {
  try {
    return storage?.getItem(ROOT_MOTION_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}
export function saveRootMotion(storage: Pick<Storage, 'setItem'> | undefined, on: boolean): void {
  try {
    storage?.setItem(ROOT_MOTION_STORAGE_KEY, on ? '1' : '0');
  } catch { /* private mode etc. */ }
}
