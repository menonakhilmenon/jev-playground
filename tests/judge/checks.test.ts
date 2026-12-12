import { describe, expect, it } from 'vitest';
import { runChecks } from '../../src/judge/checks.js';
import type { AnimationPlan, ElementSample, MotionEvent, Scene, Trace } from '../../src/types.js';
import { badTrace, event, goodTrace, planFor, scene } from './fixtures/sheet.js';

const byName = (rs: ReturnType<typeof runChecks>) => Object.fromEntries(rs.map((r) => [r.name, r]));

const mini: Scene = {
  id: 's', width: 200, height: 100, tone: 'calm', density: 0.2,
  elements: [
    { id: 'txt', role: 'text', box: { x: 10, y: 10, w: 80, h: 20 } },
    { id: 'btn', role: 'button', box: { x: 10, y: 60, w: 50, h: 20 } },
    { id: 'card', role: 'card', box: { x: 120, y: 40, w: 60, h: 40 } },
  ],
};
const ev = (over: Partial<MotionEvent> = {}): MotionEvent => ({ id: 'e', sceneId: 's', kind: 'click', targetIds: ['btn'], ...over });
const at = (id: string, d: Partial<ElementSample> = {}): ElementSample => ({ ...mini.elements.find((e) => e.id === id)!.box, opacity: 1, scale: 1, rotate: 0, ...d });
function trace(frames: Array<Record<string, Partial<ElementSample>>>): Trace {
  return {
    planId: 'p',
    samples: frames.map((f, i) => ({ t: i * 100, elements: Object.fromEntries(mini.elements.map((e) => [e.id, at(e.id, f[e.id])])) })),
  };
}
const plan = (tracks: AnimationPlan['tracks'] = [], totalMs = 300): AnimationPlan => ({ id: 'p', eventId: 'e', sceneId: 's', tracks, totalMs });
const btnTrack = (keyframes: AnimationPlan['tracks'][number]['keyframes'], durationMs = 300) => ({ elementId: 'btn', delayMs: 0, durationMs, keyframes });

describe('runChecks on fixture scene', () => {
  it('passes everything for the good trace', () => {
    const rs = runChecks(scene, event, planFor(goodTrace(), ['toast']), goodTrace());
    expect(rs.filter((r) => !r.pass)).toEqual([]);
    expect(rs.map((r) => r.name)).toEqual(['end_at_rest', 'in_bounds', 'no_text_overlap', 'duration_guardrail', 'single_focus', 'overshoot_limit', 'reduced_motion', 'no_motion_when_needed']);
  });

  it('flags the bad trace with element ids and time ranges', () => {
    const r = byName(runChecks(scene, event, planFor(badTrace(), ['toast', 'pay']), badTrace()));
    expect(r.end_at_rest.pass).toBe(true);
    expect(r.in_bounds).toMatchObject({ pass: false, elementId: 'toast' });
    expect(r.no_text_overlap).toMatchObject({ pass: false, elementId: 'toast' });
    expect(r.no_text_overlap.detail).toContain('body');
    expect(r.single_focus.pass).toBe(false);
    expect(r.overshoot_limit).toMatchObject({ pass: false, elementId: 'toast' });
    for (const c of Object.values(r).filter((c) => !c.pass)) {
      expect(c.tRange).toHaveLength(2);
      expect(c.tRange![0]).toBeLessThanOrEqual(c.tRange![1]);
      expect(c.detail.length).toBeGreaterThan(10);
    }
  });
});

describe('individual checks', () => {
  it('end_at_rest fails when an element does not settle', () => {
    const r = byName(runChecks(mini, ev(), plan(), trace([{}, { btn: { x: 13 } }])));
    expect(r.end_at_rest).toMatchObject({ pass: false, elementId: 'btn', tRange: [100, 100] });
    expect(byName(runChecks(mini, ev(), plan(), trace([{}, { btn: { x: 11.5 } }]))).end_at_rest.pass).toBe(true);
    expect(byName(runChecks(mini, ev(), plan(), trace([{}, { btn: { opacity: 0.5 } }]))).end_at_rest.pass).toBe(false);
  });

  it('end_at_rest requires opacity≈0 for exit targets', () => {
    const e = ev({ kind: 'exit', targetIds: ['card'] });
    expect(byName(runChecks(mini, e, plan(), trace([{}, { card: { opacity: 0, y: 50 } }]))).end_at_rest.pass).toBe(true);
    expect(byName(runChecks(mini, e, plan(), trace([{}, { card: { opacity: 1 } }]))).end_at_rest).toMatchObject({ pass: false, elementId: 'card' });
  });

  it('in_bounds allows ≤5% overflow and ignores invisible elements', () => {
    // card w=60 → 2px past right edge = 3.3% outside
    expect(byName(runChecks(mini, ev(), plan(), trace([{ card: { x: 142 } }, {}]))).in_bounds.pass).toBe(true);
    expect(byName(runChecks(mini, ev(), plan(), trace([{ card: { x: 170 } }, {}]))).in_bounds).toMatchObject({ pass: false, elementId: 'card', tRange: [0, 0] });
    expect(byName(runChecks(mini, ev(), plan(), trace([{ card: { x: 170, opacity: 0 } }, {}]))).in_bounds.pass).toBe(true);
  });

  it('no_text_overlap tolerates 4px² and flags more', () => {
    // btn moving up into txt (txt bottom at y=30). btn y=28 → 2px overlap × 50 = 100px²
    expect(byName(runChecks(mini, ev(), plan(), trace([{ btn: { y: 28 } }, {}]))).no_text_overlap).toMatchObject({ pass: false, elementId: 'btn', tRange: [0, 0] });
    // corner overlap of 2x2 = 4px² → ok
    expect(byName(runChecks(mini, ev(), plan(), trace([{ btn: { x: 88, y: 28 } }, {}]))).no_text_overlap.pass).toBe(true);
  });

  it('duration_guardrail checks per-track and total', () => {
    const kf = [{ offset: 0, opacity: 0 }, { offset: 1, opacity: 1 }];
    expect(byName(runChecks(mini, ev(), plan([btnTrack(kf, 800)], 800), trace([{}]))).duration_guardrail).toMatchObject({ pass: false, elementId: 'btn' });
    const tracks = [btnTrack(kf, 600), { elementId: 'card', delayMs: 700, durationMs: 600, keyframes: kf }];
    const r = byName(runChecks(mini, ev(), plan(tracks, 1300), trace([{}]))).duration_guardrail;
    expect(r.pass).toBe(false);
    expect(r.detail).toContain('1300');
    expect(byName(runChecks(mini, ev(), plan([btnTrack(kf, 700)], 700), trace([{}]))).duration_guardrail.pass).toBe(true);
  });

  it('single_focus fails when two elements move a lot at once', () => {
    expect(byName(runChecks(mini, ev(), plan(), trace([{ btn: { y: 75 }, card: { scale: 1.1 } }, {}]))).single_focus).toMatchObject({ pass: false, tRange: [0, 0] });
    expect(byName(runChecks(mini, ev(), plan(), trace([{ btn: { y: 75 }, card: { scale: 1.05 } }, {}]))).single_focus.pass).toBe(true);
  });

  it('overshoot_limit caps scale and displacement', () => {
    expect(byName(runChecks(mini, ev(), plan(), trace([{ btn: { scale: 1.35 } }, {}]))).overshoot_limit).toMatchObject({ pass: false, elementId: 'btn' });
    expect(byName(runChecks(mini, ev(), plan(), trace([{ btn: { x: 55 } }, {}]))).overshoot_limit.pass).toBe(false);
    expect(byName(runChecks(mini, ev(), plan(), trace([{ btn: { x: 45, scale: 1.3 } }, {}]))).overshoot_limit.pass).toBe(true);
  });

  it('reduced_motion forbids transforms in plan and trace', () => {
    const e = ev({ reducedMotion: true });
    const fade = [btnTrack([{ offset: 0, opacity: 0 }, { offset: 1, opacity: 1 }])];
    expect(byName(runChecks(mini, e, plan(fade), trace([{ btn: { opacity: 0 } }, {}]))).reduced_motion.pass).toBe(true);
    const slide = [btnTrack([{ offset: 0, translateY: 8 }, { offset: 1, translateY: 0 }])];
    expect(byName(runChecks(mini, e, plan(slide), trace([{}, {}]))).reduced_motion).toMatchObject({ pass: false, elementId: 'btn' });
    expect(byName(runChecks(mini, e, plan(fade), trace([{ card: { scale: 1.05 } }, {}]))).reduced_motion).toMatchObject({ pass: false, elementId: 'card' });
    expect(byName(runChecks(mini, ev(), plan(slide), trace([{}]))).reduced_motion.pass).toBe(true);
  });

  it('no_motion_when_needed requires feedback for success/error', () => {
    const e = ev({ kind: 'error' });
    expect(byName(runChecks(mini, e, plan(), trace([{}]))).no_motion_when_needed).toMatchObject({ pass: false, elementId: 'btn' });
    const still = [btnTrack([{ offset: 0, opacity: 1 }, { offset: 1, opacity: 1 }])];
    expect(byName(runChecks(mini, e, plan(still), trace([{}]))).no_motion_when_needed.pass).toBe(false);
    const shake = [btnTrack([{ offset: 0, translateX: 0 }, { offset: 0.5, translateX: 4 }, { offset: 1, translateX: 0 }])];
    expect(byName(runChecks(mini, e, plan(shake), trace([{}]))).no_motion_when_needed.pass).toBe(true);
    expect(byName(runChecks(mini, ev({ kind: 'hover' }), plan(), trace([{}]))).no_motion_when_needed.pass).toBe(true);
  });
});
