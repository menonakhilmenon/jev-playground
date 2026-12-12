import { describe, expect, it } from 'vitest';
import type { Decision, Keyframe, MotionEvent, Scene } from '../../src/types.js';
import {
  CATALOG,
  MAX_PLAN_MS,
  MAX_TRACK_MS,
  DEMO_DECISION,
  DEMO_EVENT,
  DEMO_SCENE,
  compilePlan,
  compilePlanDetailed,
  contactSheetLayout,
  cubicBezier,
  evalTrack,
  isValidEasing,
  parseEasing,
  renderContactSheet,
  renderFrameSvg,
  sampleTrace,
  toWaapiKeyframes,
} from '../../src/engine/index.js';
import { INTENSITIES } from '../../src/types.js';

const scene: Scene = DEMO_SCENE;
const decision = (over: Partial<Decision> = {}): Decision => ({ ...DEMO_DECISION, ...over });
const event = (over: Partial<MotionEvent> = {}): MotionEvent => ({ ...DEMO_EVENT, ...over });

const atRest = (kf: Keyframe) =>
  (kf.opacity ?? 1) === 1 && (kf.translateX ?? 0) === 0 && (kf.translateY ?? 0) === 0 && (kf.scale ?? 1) === 1 && (kf.rotate ?? 0) === 0;

describe('catalog', () => {
  const el = scene.elements.find((e) => e.id === 'cta')!;

  it('has >= 25 uniquely named snake_case recipes covering every category', () => {
    expect(CATALOG.length).toBeGreaterThanOrEqual(25);
    const names = CATALOG.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[a-z][a-z0-9_]*$/);
    for (const cat of ['entrance', 'emphasis', 'feedback', 'exit', 'idle', 'none']) {
      expect(CATALOG.some((r) => r.category === cat)).toBe(true);
    }
    const descs = CATALOG.map((r) => r.description);
    expect(new Set(descs).size).toBe(descs.length);
    for (const d of descs) expect(d.length).toBeLessThan(120);
  });

  for (const recipe of CATALOG) {
    it(`${recipe.name} is valid at every intensity`, () => {
      for (const intensity of INTENSITIES) {
        const { durationMs, keyframes } = recipe.compile(el, intensity, scene);
        if (recipe.category === 'none') {
          expect(keyframes).toEqual([]);
          continue;
        }
        expect(durationMs).toBeGreaterThanOrEqual(150);
        expect(durationMs).toBeLessThanOrEqual(MAX_TRACK_MS);
        expect(keyframes.length).toBeGreaterThanOrEqual(2);
        expect(keyframes[0].offset).toBe(0);
        expect(keyframes.at(-1)!.offset).toBe(1);
        for (let i = 1; i < keyframes.length; i++) expect(keyframes[i].offset).toBeGreaterThanOrEqual(keyframes[i - 1].offset);
        for (const kf of keyframes) {
          if (kf.easing !== undefined) expect(isValidEasing(kf.easing)).toBe(true);
          expect(kf.opacity ?? 1).toBeGreaterThanOrEqual(0);
          expect(kf.opacity ?? 1).toBeLessThanOrEqual(1);
          expect(kf.scale ?? 1).toBeGreaterThan(0);
        }
        const first = keyframes[0];
        const last = keyframes.at(-1)!;
        if (recipe.category === 'exit') {
          expect(atRest(first)).toBe(true);
          expect(last.opacity).toBe(0);
        } else if (recipe.category === 'entrance') {
          expect(atRest(first)).toBe(false);
          expect(atRest(last)).toBe(true);
        } else {
          expect(atRest(first)).toBe(true);
          expect(atRest(last)).toBe(true);
        }
      }
    });
  }

  it('intensity scales amplitude', () => {
    const r = CATALOG.find((x) => x.name === 'slide_in_left')!;
    const sub = r.compile(el, 'subtle', scene).keyframes[0].translateX!;
    const bold = r.compile(el, 'bold', scene).keyframes[0].translateX!;
    expect(Math.abs(bold)).toBeGreaterThan(Math.abs(sub));
  });
});

describe('easing', () => {
  it('ease-in-out at 0.5 is 0.5 and is symmetric', () => {
    const f = parseEasing('ease-in-out')!;
    expect(f(0.5)).toBeCloseTo(0.5, 5);
    expect(f(0.25) + f(0.75)).toBeCloseTo(1, 5);
  });

  it('matches known reference values', () => {
    // Reference values for CSS 'ease' (cubic-bezier(.25,.1,.25,1)).
    expect(parseEasing('ease')!(0.5)).toBeCloseTo(0.8024, 3);
    expect(parseEasing('linear')!(0.37)).toBeCloseTo(0.37, 10);
    // ease-in at 0.5 ~= 0.3153, ease-out at 0.5 ~= 0.6847
    expect(parseEasing('ease-in')!(0.5)).toBeCloseTo(0.3153, 3);
    expect(parseEasing('ease-out')!(0.5)).toBeCloseTo(0.6847, 3);
  });

  it('solver inverts x(t) accurately', () => {
    // cubic-bezier(0,0,1,1) is linear in y vs x regardless of parameterisation
    const f = cubicBezier(0.3, 0.3, 0.7, 0.7);
    for (let x = 0; x <= 1; x += 0.05) expect(f(x)).toBeCloseTo(x, 5);
  });

  it('is monotonic for standard curves and endpoints are exact', () => {
    for (const e of ['ease', 'ease-in', 'ease-out', 'ease-in-out', 'cubic-bezier(0.2, 0, 0, 1)', 'cubic-bezier(0.4,0,1,1)']) {
      const f = parseEasing(e)!;
      expect(f(0)).toBe(0);
      expect(f(1)).toBe(1);
      let prev = -Infinity;
      for (let i = 0; i <= 200; i++) {
        const v = f(i / 200);
        expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
        prev = v;
      }
    }
  });

  it('supports overshoot curves and rejects invalid ones', () => {
    const f = parseEasing('cubic-bezier(0.34, 1.56, 0.64, 1)')!;
    let max = 0;
    for (let i = 0; i <= 100; i++) max = Math.max(max, f(i / 100));
    expect(max).toBeGreaterThan(1);
    expect(isValidEasing('cubic-bezier(1.2, 0, 0, 1)')).toBe(false);
    expect(isValidEasing('bouncy')).toBe(false);
    expect(isValidEasing('cubic-bezier(0,0)')).toBe(false);
  });
});

describe('compilePlan', () => {
  it('creates one track per known element and is deterministic', () => {
    const p1 = compilePlan(scene, event(), decision());
    const p2 = compilePlan(scene, event(), decision());
    expect(p1.tracks.map((t) => t.elementId).sort()).toEqual(Object.keys(DEMO_DECISION.recipeByElement).sort());
    expect(p1.id).toBe(p2.id);
    expect(p1.id.startsWith(DEMO_EVENT.id)).toBe(true);
    expect(p1.eventId).toBe(DEMO_EVENT.id);
    expect(p1.sceneId).toBe(scene.id);
    const p3 = compilePlan(scene, event(), decision({ intensity: 'bold' }));
    expect(p3.id).not.toBe(p1.id);
  });

  it('skips unknown elements and falls back to none for unknown recipes', () => {
    const { plan, warnings } = compilePlanDetailed(scene, event(), decision({ recipeByElement: { ghost: 'pulse', cta: 'does_not_exist', card: 'pulse' } }));
    expect(plan.tracks.map((t) => t.elementId).sort()).toEqual(['card', 'cta']);
    const cta = plan.tracks.find((t) => t.elementId === 'cta')!;
    expect(cta.keyframes).toEqual([]);
    expect(cta.durationMs).toBe(0);
    expect(warnings.length).toBe(2);
  });

  it('stagger none: all delays 0', () => {
    const plan = compilePlan(scene, event(), decision({ stagger: 'none' }));
    for (const t of plan.tracks) expect(t.delayMs).toBe(0);
  });

  it('stagger sequential: 60ms steps in targetIds order', () => {
    const plan = compilePlan(scene, event(), decision({ stagger: 'sequential' }));
    const delay = (id: string) => plan.tracks.find((t) => t.elementId === id)!.delayMs;
    DEMO_EVENT.targetIds.forEach((id, i) => expect(delay(id)).toBe(i * 60));
    expect(delay('avatar')).toBe(0); // none track does not take a stagger slot
  });

  it('stagger center_out: closer to center starts earlier', () => {
    const s: Scene = {
      ...scene,
      elements: [
        { id: 'c', role: 'card', box: { x: 350, y: 250, w: 100, h: 60 } },
        { id: 'mid', role: 'card', box: { x: 150, y: 250, w: 100, h: 60 } },
        { id: 'far', role: 'card', box: { x: 0, y: 0, w: 60, h: 40 } },
      ],
    };
    const plan = compilePlan(s, event({ targetIds: ['far', 'mid', 'c'] }), decision({ stagger: 'center_out', recipeByElement: { c: 'fade_in', mid: 'fade_in', far: 'fade_in' } }));
    const d = Object.fromEntries(plan.tracks.map((t) => [t.elementId, t.delayMs]));
    expect(d.c).toBe(0);
    expect(d.mid).toBeGreaterThan(d.c);
    expect(d.far).toBeGreaterThan(d.mid);
    for (const v of Object.values(d)) expect(v % 60).toBe(0);
  });

  it('reduced motion: opacity-only tracks <= 200ms', () => {
    const plan = compilePlan(scene, event({ reducedMotion: true }), decision());
    for (const t of plan.tracks) {
      expect(t.durationMs).toBeLessThanOrEqual(200);
      for (const kf of t.keyframes) {
        expect(kf.translateX ?? 0).toBe(0);
        expect(kf.translateY ?? 0).toBe(0);
        expect(kf.scale ?? 1).toBe(1);
        expect(kf.rotate ?? 0).toBe(0);
      }
    }
    const cta = plan.tracks.find((t) => t.elementId === 'cta')!;
    expect(cta.keyframes[0].opacity).toBe(0);
    expect(cta.keyframes.at(-1)!.opacity).toBe(1);
    expect(plan.id).not.toBe(compilePlan(scene, event(), decision()).id);
  });

  it('clamps per-track duration and total plan length', () => {
    const many: Scene = {
      ...scene,
      elements: Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, role: 'card' as const, box: { x: (i % 6) * 120, y: Math.floor(i / 6) * 100, w: 100, h: 80 } })),
    };
    const rbe = Object.fromEntries(many.elements.map((e) => [e.id, 'breathe']));
    const plan = compilePlan(many, event({ targetIds: many.elements.map((e) => e.id) }), decision({ stagger: 'sequential', intensity: 'bold', recipeByElement: rbe }));
    expect(plan.totalMs).toBeLessThanOrEqual(MAX_PLAN_MS);
    for (const t of plan.tracks) {
      expect(t.durationMs).toBeLessThanOrEqual(MAX_TRACK_MS);
      expect(t.delayMs + t.durationMs).toBeLessThanOrEqual(MAX_PLAN_MS);
    }
    // ordering preserved after compression
    const delays = many.elements.map((e) => plan.tracks.find((t) => t.elementId === e.id)!.delayMs);
    for (let i = 1; i < delays.length; i++) expect(delays[i]).toBeGreaterThanOrEqual(delays[i - 1]);
  });

  it('produces WAAPI keyframes with transform strings', () => {
    const plan = compilePlan(scene, event(), decision());
    const kfs = toWaapiKeyframes(plan.tracks.find((t) => t.elementId === 'cta')!);
    expect(kfs[0].transform).toMatch(/^translate\(.*\) rotate\(.*deg\) scale\(.*\)$/);
  });
});

describe('sampleTrace', () => {
  const plan = compilePlan(scene, event(), decision());
  const trace = sampleTrace(scene, plan);

  it('samples every element at n evenly spaced times', () => {
    expect(trace.planId).toBe(plan.id);
    expect(trace.samples).toHaveLength(9);
    expect(trace.samples[0].t).toBe(0);
    expect(trace.samples.at(-1)!.t).toBe(plan.totalMs);
    for (const s of trace.samples) expect(Object.keys(s.elements).sort()).toEqual(scene.elements.map((e) => e.id).sort());
    expect(sampleTrace(scene, plan, 4).samples.map((s) => s.t)).toEqual([0, plan.totalMs / 3, (2 * plan.totalMs) / 3, plan.totalMs].map((t) => Math.round(t * 1000) / 1000));
  });

  it('entrances start hidden (fill backwards) and end exactly at rest', () => {
    const first = trace.samples[0].elements;
    const last = trace.samples.at(-1)!.elements;
    for (const el of scene.elements) {
      const end = last[el.id];
      expect(end.x).toBeCloseTo(el.box.x, 6);
      expect(end.y).toBeCloseTo(el.box.y, 6);
      expect(end.w).toBeCloseTo(el.box.w, 6);
      expect(end.h).toBeCloseTo(el.box.h, 6);
      expect(end.opacity).toBe(1);
    }
    // toast is staggered last, so it holds its first keyframe (opacity 0, 40px down) at t=0
    expect(first.toast.opacity).toBe(0);
    expect(first.toast.y).toBeCloseTo(scene.elements.find((e) => e.id === 'toast')!.box.y + 40, 6);
    // untracked element stays put
    expect(first.coupon).toMatchObject({ ...scene.elements.find((e) => e.id === 'coupon')!.box, opacity: 1, scale: 1, rotate: 0 });
  });

  it('box reflects scale about center then translate', () => {
    const el = scene.elements.find((e) => e.id === 'card')!;
    const track = { elementId: 'card', delayMs: 0, durationMs: 100, keyframes: [{ offset: 0, scale: 0.5, translateX: 10 }, { offset: 1 }] };
    const s = sampleTrace({ ...scene, elements: [el] }, { id: 'p', eventId: 'e', sceneId: scene.id, tracks: [track], totalMs: 100 }, 2).samples[0].elements.card;
    expect(s.w).toBeCloseTo(el.box.w / 2);
    expect(s.x).toBeCloseTo(el.box.x + el.box.w / 4 + 10);
    expect(s.y).toBeCloseTo(el.box.y + el.box.h / 4);
    expect(s.scale).toBe(0.5);
  });

  it('applies per-segment easing', () => {
    const track = { elementId: 'x', delayMs: 100, durationMs: 200, keyframes: [{ offset: 0, opacity: 0, easing: 'ease-in' }, { offset: 1, opacity: 1 }] };
    expect(evalTrack(track, 0).opacity).toBe(0);
    expect(evalTrack(track, 200).opacity).toBeCloseTo(0.3153, 3);
    expect(evalTrack(track, 1000).opacity).toBe(1);
  });
});

describe('render', () => {
  const plan = compilePlan(scene, event(), decision());

  it('renders an SVG frame with every label', () => {
    const svg = renderFrameSvg(scene, plan, plan.totalMs);
    expect(svg.startsWith('<svg')).toBe(true);
    for (const el of scene.elements) expect(svg).toContain(el.label ?? el.id);
  });

  it('renders a PNG contact sheet of the expected size', async () => {
    const png = await renderContactSheet(scene, plan);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const L = contactSheetLayout(scene);
    expect(L.width).toBeLessThanOrEqual(1300);
    const sharp = (await import('sharp')).default;
    const meta = await sharp(png).metadata();
    expect(meta.width).toBe(L.width);
    expect(meta.height).toBe(L.height);
  });

  it('honours cols/rows/tileWidth', async () => {
    const png = await renderContactSheet(scene, plan, { cols: 2, rows: 1, tileWidth: 200 });
    const sharp = (await import('sharp')).default;
    const meta = await sharp(png).metadata();
    expect(meta.width).toBe(2 * 200 + 3 * 8);
  });
});
