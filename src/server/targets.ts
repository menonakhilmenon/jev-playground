// Demo scenes and target picking for POST /api/run. Pure; no I/O.
import type { EventKind, MotionEvent, Scene, Tone } from '../types.js';
import { EVENT_KINDS, generateEvent, generateScene, type TemplateName } from '../data/generate.js';

/** One fixed scene per template (fixed seeds + tones so the demo is reproducible). */
export const DEMO_SCENE_SPECS: Array<{ template: TemplateName; seed: number; tone: Tone }> = [
  { template: 'landing_hero', seed: 101, tone: 'playful' },
  { template: 'checkout_form', seed: 202, tone: 'professional' },
  { template: 'dashboard_cards', seed: 303, tone: 'calm' },
  { template: 'notification_list', seed: 404, tone: 'energetic' },
  { template: 'settings_panel', seed: 505, tone: 'professional' },
  { template: 'pricing_tiers', seed: 606, tone: 'playful' },
];

export function demoScenes(): Scene[] {
  return DEMO_SCENE_SPECS.map((s) => generateScene(s.seed, { template: s.template, tone: s.tone }));
}

/** Event kind when the client omits one: cycle through all kinds, starting with `enter`. */
export function pickKind(seq: number): EventKind {
  return EVENT_KINDS[((seq % EVENT_KINDS.length) + EVENT_KINDS.length) % EVENT_KINDS.length];
}

export const TARGET_SEED = 4242;

/**
 * Sensible targets for an event kind, using the generator's role mapping
 * (enter -> main content group, click -> a button, hover -> a card, notify -> toast/badge, ...).
 * Falls back to the important element, then the first element, if the generator cannot pick.
 */
export function pickTargets(scene: Scene, kind: EventKind, seq = 0): { targetIds: string[]; note?: string } {
  try {
    const ev = generateEvent(scene, kind, TARGET_SEED, seq);
    const ids = ev.targetIds.filter((id) => scene.elements.some((e) => e.id === id));
    if (ids.length) return { targetIds: ids, note: ev.note };
  } catch {
    /* fall through */
  }
  const el = scene.elements.find((e) => e.important) ?? scene.elements[0];
  return { targetIds: el ? [el.id] : [] };
}

/** Keep only ids that exist in the scene, deduplicated, order preserved. */
export function sanitizeTargets(scene: Scene, ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const known = new Set(scene.elements.map((e) => e.id));
  const out: string[] = [];
  for (const id of ids) if (typeof id === 'string' && known.has(id) && !out.includes(id)) out.push(id);
  return out;
}

export interface BuildEventInput {
  eventKind?: EventKind;
  targetIds?: unknown;
  reducedMotion?: boolean;
}

/** Build the MotionEvent for a run: client-chosen kind/targets when valid, server-picked otherwise. */
export function buildRunEvent(scene: Scene, req: BuildEventInput, seq: number, now = Date.now()): MotionEvent {
  const kind: EventKind = req.eventKind && (EVENT_KINDS as string[]).includes(req.eventKind) ? req.eventKind : pickKind(seq);
  let targetIds = sanitizeTargets(scene, req.targetIds);
  let note: string | undefined;
  if (targetIds.length === 0) ({ targetIds, note } = pickTargets(scene, kind, seq));
  else {
    const labels = targetIds.slice(0, 3).map((id) => scene.elements.find((e) => e.id === id)?.label ?? id);
    note = `user-triggered ${kind} on ${labels.map((l) => `"${l}"`).join(', ')}${targetIds.length > 3 ? ` (+${targetIds.length - 3} more)` : ''}`;
  }
  const event: MotionEvent = { id: `${scene.id}-live${seq}-${now.toString(36)}`, sceneId: scene.id, kind, targetIds };
  if (note) event.note = note;
  if (req.reducedMotion) event.reducedMotion = true;
  return event;
}
