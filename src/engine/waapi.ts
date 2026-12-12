// Helpers for playing compiled tracks with the Web Animations API (element.animate).

import type { ElementTrack } from '../types.js';
import { normalizeKeyframes } from './sample.js';

/** CSS transform for a state. Applied right-to-left: scale + rotate about the center, then translate. */
export function transformOf(s: { translateX: number; translateY: number; scale: number; rotate: number }): string {
  return `translate(${s.translateX}px, ${s.translateY}px) rotate(${s.rotate}deg) scale(${s.scale})`;
}

/** WAAPI keyframes (set transform-origin: center on the element). Empty for no-op tracks. */
export function toWaapiKeyframes(track: ElementTrack): Keyframe[] {
  return normalizeKeyframes(track.keyframes).map((k) => ({
    offset: k.offset,
    opacity: k.opacity,
    transform: transformOf(k),
    easing: k.easing ?? 'linear',
  }));
}

/** WAAPI timing options for a track. */
export function toWaapiTiming(track: ElementTrack): KeyframeAnimationOptions {
  return { delay: track.delayMs, duration: track.durationMs, fill: 'both', easing: 'linear' };
}
