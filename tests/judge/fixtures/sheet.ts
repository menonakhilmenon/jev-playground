// Test/probe helper: builds hand-made Scenes, Traces and 3x3 contact-sheet PNGs
// (via sharp from SVG) so the judge can be exercised without the engine.
import sharp from 'sharp';
import type { AnimationPlan, ElementSample, MotionEvent, Scene, Trace } from '../../../src/types.js';

export const scene: Scene = {
  id: 'fx-checkout',
  width: 400,
  height: 300,
  tone: 'professional',
  density: 0.4,
  elements: [
    { id: 'title', role: 'heading', box: { x: 24, y: 20, w: 352, h: 36 }, label: 'Checkout', color: '#1f2937' },
    { id: 'body', role: 'text', box: { x: 24, y: 70, w: 352, h: 60 }, label: 'Review your order and pay.', color: '#4b5563' },
    { id: 'pay', role: 'button', box: { x: 24, y: 220, w: 140, h: 44 }, label: 'Pay $42', important: true, color: '#2563eb' },
    { id: 'toast', role: 'toast', box: { x: 220, y: 150, w: 156, h: 48 }, label: 'Payment received', color: '#16a34a' },
  ],
};

export const event: MotionEvent = {
  id: 'fx-ev-success',
  sceneId: scene.id,
  kind: 'success',
  targetIds: ['toast'],
  note: 'user just paid',
};

export const TIMES = [0, 50, 100, 150, 200, 250, 300, 350, 400];

function rest(id: string): ElementSample {
  const b = scene.elements.find((e) => e.id === id)!.box;
  return { ...b, opacity: 1, scale: 1, rotate: 0 };
}

const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);

/** Good: toast rises 16px and fades in, everything else static. */
export function goodTrace(): Trace {
  return {
    planId: 'fx-plan-good',
    samples: TIMES.map((t) => {
      const p = easeOut(t / 400);
      const toast = rest('toast');
      return {
        t,
        elements: {
          title: rest('title'),
          body: rest('body'),
          pay: rest('pay'),
          toast: { ...toast, y: toast.y + 16 * (1 - p), opacity: p },
        },
      };
    }),
  };
}

/** Bad: toast flies in from off-screen right, across the body text, scaled up; the pay button also lurches. */
export function badTrace(): Trace {
  return {
    planId: 'fx-plan-bad',
    samples: TIMES.map((t) => {
      const p = t / 400;
      const toast = rest('toast');
      const pay = rest('pay');
      const arc = Math.sin(p * Math.PI);
      return {
        t,
        elements: {
          title: rest('title'),
          body: rest('body'),
          pay: { ...pay, x: pay.x - 60 * arc, y: pay.y + 50 * arc, scale: 1 + 0.4 * arc },
          toast: {
            ...toast,
            x: toast.x + 260 * (1 - p) - 80 * arc,
            y: toast.y - 90 * arc,
            scale: 1 + 0.6 * arc,
            opacity: 1,
          },
        },
      };
    }),
  };
}

export function planFor(trace: Trace, ids: string[], durationMs = 400): AnimationPlan {
  return {
    id: trace.planId,
    eventId: event.id,
    sceneId: scene.id,
    totalMs: durationMs,
    tracks: ids.map((id) => ({
      elementId: id,
      delayMs: 0,
      durationMs,
      keyframes: [
        { offset: 0, opacity: 0, translateY: 16 },
        { offset: 1, opacity: 1, translateY: 0, easing: 'ease-out' },
      ],
    })),
  };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** Renders a trace into a 3x3 contact sheet PNG (each tile = viewport, label "t=…ms"). */
export async function renderSheet(trace: Trace): Promise<Buffer> {
  const W = scene.width, H = scene.height, LBL = 22, GAP = 6;
  const tileW = W, tileH = H + LBL;
  const sheetW = 3 * tileW + 4 * GAP, sheetH = 3 * tileH + 4 * GAP;
  const parts: string[] = [];
  trace.samples.slice(0, 9).forEach((s, i) => {
    const ox = GAP + (i % 3) * (tileW + GAP);
    const oy = GAP + Math.floor(i / 3) * (tileH + GAP);
    parts.push(`<g transform="translate(${ox},${oy})">`);
    parts.push(`<rect x="0" y="0" width="${W}" height="${LBL}" fill="#111827"/>`);
    parts.push(`<text x="6" y="16" font-family="Helvetica, Arial, sans-serif" font-size="14" fill="#fff">t=${s.t}ms</text>`);
    parts.push(`<svg x="0" y="${LBL}" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" overflow="hidden">`);
    parts.push(`<rect width="${W}" height="${H}" fill="#f9fafb" stroke="#d1d5db"/>`);
    for (const el of scene.elements) {
      const e = s.elements[el.id];
      if (!e) continue;
      const cx = e.x + e.w / 2, cy = e.y + e.h / 2;
      const isText = el.role === 'text' || el.role === 'heading';
      parts.push(`<g opacity="${e.opacity.toFixed(3)}" transform="translate(${cx},${cy}) scale(${e.scale}) rotate(${e.rotate}) translate(${-e.w / 2},${-e.h / 2})">`);
      if (isText) {
        const fs = el.role === 'heading' ? 26 : 16;
        parts.push(`<text x="0" y="${fs}" font-family="Helvetica, Arial, sans-serif" font-size="${fs}" font-weight="${el.role === 'heading' ? 700 : 400}" fill="${el.color}">${esc(el.label ?? '')}</text>`);
        if (el.role === 'text') parts.push(`<text x="0" y="${fs * 2.4}" font-family="Helvetica, Arial, sans-serif" font-size="${fs}" fill="${el.color}">Total due today: $42.00</text>`);
      } else {
        parts.push(`<rect width="${e.w}" height="${e.h}" rx="8" fill="${el.color}"/>`);
        parts.push(`<text x="${e.w / 2}" y="${e.h / 2 + 5}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#fff">${esc(el.label ?? '')}</text>`);
      }
      parts.push(`</g>`);
    }
    parts.push(`</svg></g>`);
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${sheetH}"><rect width="100%" height="100%" fill="#e5e7eb"/>${parts.join('')}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
