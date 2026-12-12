// Compact text summaries of scene / event / plan / trace for LLM prompts.
import type { AnimationPlan, MotionEvent, Scene, Trace } from '../types.js';
import { displacement } from './geometry.js';

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

export function sceneEventSummary(scene: Scene, event: MotionEvent): string {
  const els = scene.elements
    .map((e) => `${e.id} (${e.role}${e.important ? ', primary' : ''}${e.label ? `, "${e.label}"` : ''}) at x=${e.box.x} y=${e.box.y} w=${e.box.w} h=${e.box.h}`)
    .join('; ');
  return [
    `Scene "${scene.id}": viewport ${scene.width}x${scene.height}px, tone ${scene.tone}, density ${r2(scene.density)}.`,
    `Elements: ${els}.`,
    `Event: ${event.kind} on [${event.targetIds.join(', ')}]${event.note ? ` — intent: "${event.note}"` : ''}${event.reducedMotion ? ' (user prefers reduced motion)' : ''}.`,
  ].join('\n');
}

/** Plan JSON with rounded numbers, no whitespace. */
export function compactPlan(plan: AnimationPlan): string {
  return JSON.stringify(
    { totalMs: plan.totalMs, tracks: plan.tracks.map((t) => ({ id: t.elementId, delay: t.delayMs, dur: t.durationMs, kf: t.keyframes })) },
    (_k, v) => (typeof v === 'number' ? r2(v) : v),
  );
}

/**
 * Per element per sample: dx, dy (center offset from rest, px), scale, opacity.
 * Elements that never move or change are listed once as static.
 */
export function traceSummary(scene: Scene, trace: Trace): string {
  const lines: string[] = [];
  const statics: string[] = [];
  for (const el of scene.elements) {
    const rows = trace.samples
      .filter((s) => s.elements[el.id])
      .map((s) => {
        const e = s.elements[el.id];
        const d = displacement(e, el.box);
        return { t: s.t, dx: r1(d.dx), dy: r1(d.dy), sc: r2(e.scale ?? 1), op: r2(e.opacity ?? 1) };
      });
    if (rows.length === 0) continue;
    if (rows.every((r) => r.dx === 0 && r.dy === 0 && r.sc === 1 && r.op === 1)) {
      statics.push(el.id);
      continue;
    }
    lines.push(`${el.id}: ` + rows.map((r) => `t${r.t}(dx${r.dx},dy${r.dy},s${r.sc},o${r.op})`).join(' '));
  }
  if (statics.length) lines.push(`static (no change): ${statics.join(', ')}`);
  return lines.join('\n');
}
