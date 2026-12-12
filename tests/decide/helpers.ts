import type { MotionEvent, RecipeMeta, Scene } from '../../src/types.js';

export const FAKE_CATALOG: RecipeMeta[] = [
  { name: 'spring_pop', category: 'entrance', description: 'Quick scale up with overshoot' },
  { name: 'fade_rise', category: 'entrance', description: 'Opacity + 4px rise' },
  { name: 'slide_in', category: 'entrance', description: 'Slide in from the side' },
  { name: 'pulse', category: 'emphasis', description: 'Gentle scale pulse' },
  { name: 'wiggle', category: 'emphasis', description: 'Small rotational shake' },
  { name: 'press', category: 'feedback', description: 'Brief scale-down press' },
  { name: 'shake', category: 'feedback', description: 'Horizontal error shake' },
  { name: 'fade_out', category: 'exit', description: 'Fade to transparent' },
  { name: 'breathe', category: 'idle', description: 'Slow idle breathing' },
  { name: 'none', category: 'none', description: 'No animation' },
];

export const SCENE: Scene = {
  id: 's1',
  width: 1280,
  height: 800,
  tone: 'playful',
  density: 0.2,
  elements: [
    { id: 'cta', role: 'button', box: { x: 540, y: 600, w: 200, h: 48 }, label: 'Pay now', important: true },
    { id: 'card-1', role: 'card', box: { x: 100, y: 100, w: 300, h: 200 } },
    { id: 'title', role: 'heading', box: { x: 100, y: 20, w: 600, h: 40 }, label: 'Checkout' },
  ],
};

export const CLICK: MotionEvent = { id: 'e1', sceneId: 's1', kind: 'click', targetIds: ['cta'] };
export const ENTER_MANY: MotionEvent = { id: 'e2', sceneId: 's1', kind: 'enter', targetIds: ['title', 'card-1', 'cta'] };

/** A fetch mock that returns queued JSON responses and records request bodies. */
export function mockFetch(responses: { status?: number; body: unknown }[]) {
  const calls: any[] = [];
  const fn = (async (_url: any, init: any) => {
    calls.push(JSON.parse(init.body));
    const r = responses.length > 1 ? responses.shift()! : responses[0];
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fn, calls };
}
