// Tier 1: deterministic code checks over the plan and the sampled trace.
// These own correctness; VLM tiers only judge taste.
import type { AnimationPlan, CheckResult, ElementSample, ElementTrack, MotionEvent, Scene, Trace } from '../types.js';
import { displacement, fractionOutside, isVisible, overlapArea, restBoxes, visualBox } from './geometry.js';

export const LIMITS = {
  restTolPx: 2,
  restOpacityTol: 0.05,
  restScaleTol: 0.02,
  outOfBoundsFrac: 0.05,
  textOverlapTolPx2: 4,
  maxTrackMs: 700,
  maxTotalMs: 1200,
  largeMotionPx: 12,
  largeMotionScale: 0.08,
  maxScale: 1.3,
  maxDisplacementPx: 40,
  /** Movement below this is treated as "no transform" for reduced_motion. */
  reducedMotionEpsPx: 0.5,
} as const;

/** Check names that cap the combined reward when they fail. */
export const HARD_CHECKS = ['end_at_rest', 'reduced_motion'] as const;

type Offender = { elementId: string; tRange: [number, number]; msg: string; severity: number };

const r1 = (n: number) => Math.round(n * 10) / 10;

function result(name: string, okDetail: string, offenders: Offender[]): CheckResult {
  if (offenders.length === 0) return { name, pass: true, detail: okDetail };
  const worst = [...offenders].sort((a, b) => b.severity - a.severity)[0];
  const more = offenders.length > 1 ? ` (+${offenders.length - 1} more: ${offenders.filter((o) => o !== worst).map((o) => o.msg).join('; ')})` : '';
  return { name, pass: false, detail: worst.msg + more, elementId: worst.elementId, tRange: worst.tRange };
}

/** Collects, per element, the time range (min..max t) of samples matching a predicate plus the worst value. */
function scan(trace: Trace, fn: (id: string, s: ElementSample, t: number) => number | null): Map<string, { t0: number; t1: number; worst: number }> {
  const out = new Map<string, { t0: number; t1: number; worst: number }>();
  for (const sample of trace.samples) {
    for (const [id, s] of Object.entries(sample.elements)) {
      const v = fn(id, s, sample.t);
      if (v === null) continue;
      const cur = out.get(id);
      if (!cur) out.set(id, { t0: sample.t, t1: sample.t, worst: v });
      else {
        cur.t0 = Math.min(cur.t0, sample.t);
        cur.t1 = Math.max(cur.t1, sample.t);
        cur.worst = Math.max(cur.worst, v);
      }
    }
  }
  return out;
}

export function checkEndAtRest(scene: Scene, event: MotionEvent, trace: Trace): CheckResult {
  const last = trace.samples[trace.samples.length - 1];
  if (!last) return { name: 'end_at_rest', pass: false, detail: 'trace has no samples' };
  const rest = restBoxes(scene);
  const offenders: Offender[] = [];
  for (const [id, s] of Object.entries(last.elements)) {
    const box = rest.get(id);
    if (!box) continue;
    const t: [number, number] = [last.t, last.t];
    if (event.kind === 'exit' && event.targetIds.includes(id)) {
      if (s.opacity > LIMITS.restOpacityTol) offenders.push({ elementId: id, tRange: t, msg: `${id} should be hidden after exit but ends at opacity ${r1(s.opacity * 100) / 100} at t=${last.t}ms`, severity: s.opacity });
      continue;
    }
    const err = Math.max(Math.abs(s.x - box.x), Math.abs(s.y - box.y), Math.abs(s.w - box.w), Math.abs(s.h - box.h));
    const scaleErr = Math.abs((s.scale ?? 1) - 1);
    const opErr = Math.abs((s.opacity ?? 1) - 1);
    const probs: string[] = [];
    if (err > LIMITS.restTolPx) probs.push(`box off rest by ${r1(err)}px`);
    if (scaleErr > LIMITS.restScaleTol) probs.push(`scale ${r1(s.scale * 100) / 100}`);
    if (opErr > LIMITS.restOpacityTol) probs.push(`opacity ${r1(s.opacity * 100) / 100}`);
    if (probs.length) offenders.push({ elementId: id, tRange: t, msg: `${id} does not end at rest at t=${last.t}ms: ${probs.join(', ')}`, severity: err + scaleErr * 100 + opErr * 100 });
  }
  return result('end_at_rest', `all elements end at their resting layout at t=${last.t}ms`, offenders);
}

export function checkInBounds(scene: Scene, trace: Trace): CheckResult {
  const hits = scan(trace, (_id, s) => {
    if (!isVisible(s)) return null;
    const f = fractionOutside(visualBox(s), scene.width, scene.height);
    return f > LIMITS.outOfBoundsFrac ? f : null;
  });
  const offenders: Offender[] = [...hits].map(([id, h]) => ({
    elementId: id,
    tRange: [h.t0, h.t1],
    severity: h.worst,
    msg: `${id} is up to ${Math.round(h.worst * 100)}% outside the viewport during ${h.t0}-${h.t1}ms (position/scale)`,
  }));
  return result('in_bounds', 'no visible element goes more than 5% outside the viewport', offenders);
}

function isStaticInTrace(trace: Trace, id: string, rest: { x: number; y: number; w: number; h: number }): boolean {
  return trace.samples.every((smp) => {
    const s = smp.elements[id];
    if (!s) return true;
    return Math.abs(s.x - rest.x) < 0.5 && Math.abs(s.y - rest.y) < 0.5 && Math.abs((s.scale ?? 1) - 1) < 0.005 && Math.abs((s.rotate ?? 0)) < 0.5;
  });
}

export function checkNoTextOverlap(scene: Scene, trace: Trace): CheckResult {
  const textEls = scene.elements.filter((e) => (e.role === 'text' || e.role === 'heading') && isStaticInTrace(trace, e.id, e.box));
  const offenders: Offender[] = [];
  for (const mover of scene.elements) {
    if (isStaticInTrace(trace, mover.id, mover.box)) continue;
    for (const text of textEls) {
      if (text.id === mover.id) continue;
      if (overlapArea(mover.box, text.box) > LIMITS.textOverlapTolPx2) continue; // already overlaps at rest: layout's problem, not motion's
      let t0 = Infinity, t1 = -Infinity, worst = 0;
      for (const smp of trace.samples) {
        const s = smp.elements[mover.id];
        if (!s || !isVisible(s)) continue;
        const a = overlapArea(visualBox(s), text.box);
        if (a > LIMITS.textOverlapTolPx2) {
          t0 = Math.min(t0, smp.t);
          t1 = Math.max(t1, smp.t);
          worst = Math.max(worst, a);
        }
      }
      if (worst > 0) offenders.push({ elementId: mover.id, tRange: [t0, t1], severity: worst, msg: `${mover.id} covers text "${text.id}" by up to ${Math.round(worst)}px² during ${t0}-${t1}ms (position/scale)` });
    }
  }
  return result('no_text_overlap', 'no moving element covers static text it does not overlap at rest', offenders);
}

export function checkDuration(plan: AnimationPlan): CheckResult {
  const offenders: Offender[] = [];
  for (const tr of plan.tracks) {
    if (tr.durationMs > LIMITS.maxTrackMs)
      offenders.push({ elementId: tr.elementId, tRange: [tr.delayMs, tr.delayMs + tr.durationMs], severity: tr.durationMs, msg: `${tr.elementId} track lasts ${tr.durationMs}ms (> ${LIMITS.maxTrackMs}ms)` });
  }
  const end = Math.max(plan.totalMs, ...plan.tracks.map((t) => t.delayMs + t.durationMs));
  if (end > LIMITS.maxTotalMs) {
    const last = [...plan.tracks].sort((a, b) => b.delayMs + b.durationMs - (a.delayMs + a.durationMs))[0];
    offenders.push({ elementId: last?.elementId ?? '', tRange: [0, end], severity: end, msg: `plan runs ${end}ms in total (> ${LIMITS.maxTotalMs}ms)` });
  }
  return result('duration_guardrail', `all tracks ≤${LIMITS.maxTrackMs}ms, total ${end}ms ≤${LIMITS.maxTotalMs}ms`, offenders);
}

export function checkSingleFocus(scene: Scene, trace: Trace): CheckResult {
  const rest = restBoxes(scene);
  let t0 = Infinity, t1 = -Infinity, worstCount = 0;
  let worstIds: string[] = [];
  for (const smp of trace.samples) {
    const large = Object.entries(smp.elements)
      .filter(([id, s]) => {
        const box = rest.get(id);
        if (!box || !isVisible(s)) return false;
        return displacement(s, box).dist > LIMITS.largeMotionPx || Math.abs((s.scale ?? 1) - 1) > LIMITS.largeMotionScale;
      })
      .map(([id]) => id);
    if (large.length > 1) {
      t0 = Math.min(t0, smp.t);
      t1 = Math.max(t1, smp.t);
      if (large.length > worstCount) {
        worstCount = large.length;
        worstIds = large;
      }
    }
  }
  if (worstCount === 0) return { name: 'single_focus', pass: true, detail: 'at most one element has large motion at any sample' };
  return {
    name: 'single_focus',
    pass: false,
    elementId: worstIds[0],
    tRange: [t0, t1],
    detail: `${worstCount} elements (${worstIds.join(', ')}) move at once during ${t0}-${t1}ms (displacement >${LIMITS.largeMotionPx}px or |scale-1| >${LIMITS.largeMotionScale})`,
  };
}

export function checkOvershoot(scene: Scene, trace: Trace): CheckResult {
  const rest = restBoxes(scene);
  const hits = scan(trace, (id, s) => {
    const box = rest.get(id);
    if (!box || !isVisible(s)) return null;
    const scaleOver = (s.scale ?? 1) - LIMITS.maxScale;
    const distOver = displacement(s, box).dist - LIMITS.maxDisplacementPx;
    const v = Math.max(scaleOver * 100, distOver);
    return v > 0 ? v : null;
  });
  const offenders: Offender[] = [...hits].map(([id, h]) => {
    let maxScale = 1, maxDist = 0;
    for (const smp of trace.samples) {
      const s = smp.elements[id];
      if (!s || !isVisible(s)) continue;
      maxScale = Math.max(maxScale, s.scale ?? 1);
      maxDist = Math.max(maxDist, displacement(s, rest.get(id)!).dist);
    }
    return {
      elementId: id,
      tRange: [h.t0, h.t1] as [number, number],
      severity: h.worst,
      msg: `${id} exceeds limits during ${h.t0}-${h.t1}ms: max scale ${r1(maxScale * 100) / 100} (≤${LIMITS.maxScale}), max displacement ${r1(maxDist)}px (≤${LIMITS.maxDisplacementPx}px)`,
    };
  });
  return result('overshoot_limit', `scale ≤${LIMITS.maxScale} and displacement ≤${LIMITS.maxDisplacementPx}px throughout`, offenders);
}

export function checkReducedMotion(scene: Scene, event: MotionEvent, plan: AnimationPlan, trace: Trace): CheckResult {
  if (!event.reducedMotion) return { name: 'reduced_motion', pass: true, detail: 'not requested (event.reducedMotion is false)' };
  const offenders: Offender[] = [];
  for (const tr of plan.tracks) {
    const bad = tr.keyframes.filter((k) => (k.translateX ?? 0) !== 0 || (k.translateY ?? 0) !== 0 || (k.scale ?? 1) !== 1 || (k.rotate ?? 0) !== 0);
    if (bad.length)
      offenders.push({ elementId: tr.elementId, tRange: [tr.delayMs, tr.delayMs + tr.durationMs], severity: bad.length, msg: `${tr.elementId} keyframes use transforms (translate/scale/rotate) despite reduced motion` });
  }
  const rest = restBoxes(scene);
  const hits = scan(trace, (id, s) => {
    const box = rest.get(id);
    if (!box) return null;
    const d = displacement(s, box).dist;
    const moved = d > LIMITS.reducedMotionEpsPx || Math.abs((s.scale ?? 1) - 1) > 0.005 || Math.abs(s.rotate ?? 0) > 0.5;
    return moved ? Math.max(d, 1) : null;
  });
  for (const [id, h] of hits) {
    if (offenders.some((o) => o.elementId === id)) continue;
    offenders.push({ elementId: id, tRange: [h.t0, h.t1], severity: h.worst, msg: `${id} moves/scales during ${h.t0}-${h.t1}ms despite reduced motion` });
  }
  return result('reduced_motion', 'reduced motion requested and no transforms used', offenders);
}

function isStaticTrack(tr: ElementTrack): boolean {
  if (tr.durationMs <= 0 || tr.keyframes.length < 2) return true;
  const sig = (k: (typeof tr.keyframes)[number]) => [k.opacity ?? 1, k.translateX ?? 0, k.translateY ?? 0, k.scale ?? 1, k.rotate ?? 0].join(',');
  const first = sig(tr.keyframes[0]);
  return tr.keyframes.every((k) => sig(k) === first);
}

export function checkNoMotionWhenNeeded(event: MotionEvent, plan: AnimationPlan): CheckResult {
  const name = 'no_motion_when_needed';
  if (event.kind !== 'success' && event.kind !== 'error') return { name, pass: true, detail: `not required for ${event.kind} events` };
  // Opacity-only feedback counts as motion, so reduced-motion plans can still pass.
  const targetTracks = plan.tracks.filter((t) => event.targetIds.includes(t.elementId));
  if (targetTracks.length > 0 && targetTracks.some((t) => !isStaticTrack(t))) return { name, pass: true, detail: `${event.kind} feedback is animated on a target` };
  const id = event.targetIds[0];
  return {
    name,
    pass: false,
    elementId: id,
    tRange: [0, plan.totalMs],
    detail: `${event.kind} event on [${event.targetIds.join(', ')}] has no visible feedback: every target track is none/static (opacity/transform)`,
  };
}

export function runChecks(scene: Scene, event: MotionEvent, plan: AnimationPlan, trace: Trace): CheckResult[] {
  return [
    checkEndAtRest(scene, event, trace),
    checkInBounds(scene, trace),
    checkNoTextOverlap(scene, trace),
    checkDuration(plan),
    checkSingleFocus(scene, trace),
    checkOvershoot(scene, trace),
    checkReducedMotion(scene, event, plan, trace),
    checkNoMotionWhenNeeded(event, plan),
  ];
}
