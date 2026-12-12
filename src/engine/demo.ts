// A small sample scene/event/decision used by tests, fixtures and scripts/render-demo.ts.

import type { Decision, MotionEvent, Scene } from '../types.js';

export const DEMO_SCENE: Scene = {
  id: 'demo_checkout',
  width: 800,
  height: 560,
  tone: 'playful',
  density: 0.4,
  elements: [
    { id: 'title', role: 'heading', box: { x: 60, y: 40, w: 420, h: 52 }, label: 'Order summary' },
    { id: 'avatar', role: 'icon', box: { x: 690, y: 40, w: 52, h: 52 }, label: 'AK' },
    { id: 'card', role: 'card', box: { x: 60, y: 120, w: 440, h: 260 }, label: 'Cart: 3 items' },
    { id: 'promo', role: 'image', box: { x: 530, y: 120, w: 210, h: 160 }, label: 'Promo' },
    { id: 'badge', role: 'badge', box: { x: 530, y: 300, w: 110, h: 32 }, label: 'Saved 20%' },
    { id: 'coupon', role: 'input', box: { x: 60, y: 400, w: 300, h: 44 }, label: 'Coupon code' },
    { id: 'cta', role: 'button', box: { x: 380, y: 400, w: 200, h: 48 }, label: 'Pay now', important: true },
    { id: 'toast', role: 'toast', box: { x: 470, y: 480, w: 280, h: 48 }, label: 'Payment received' },
  ],
};

export const DEMO_EVENT: MotionEvent = {
  id: 'evt_demo_enter',
  sceneId: 'demo_checkout',
  kind: 'enter',
  targetIds: ['title', 'card', 'promo', 'badge', 'cta', 'toast'],
  note: 'checkout page first paint',
};

export const DEMO_DECISION: Decision = {
  eventId: 'evt_demo_enter',
  recipeByElement: {
    title: 'fade_rise',
    card: 'scale_in',
    promo: 'slide_in_right',
    badge: 'spring_pop',
    cta: 'spring_pop',
    toast: 'slide_in_up',
    avatar: 'none',
  },
  intensity: 'moderate',
  stagger: 'sequential',
  tooBusy: 0.1,
  confidence: 0.9,
  probabilities: {},
  source: 'rules',
  latencyMs: 0,
};
