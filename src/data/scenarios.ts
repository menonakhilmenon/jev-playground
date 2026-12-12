// Hand-curated gold scenarios. Scenes come from the seeded generator (so they stay realistic),
// events and expectations are written by hand. `scripts/gen-data.ts` serializes these to data/scenarios.json.
import type { EventKind, Intensity, MotionEvent, RecipeCategory, Scene, Tone } from '../types';
import { generateScene, type TemplateName } from './generate';

export interface ScenarioExpect {
  /** Acceptable recipe categories for the event's target elements. */
  categories: RecipeCategory[];
  /** Strongest acceptable intensity. */
  maxIntensity: Intensity;
  /** Elements that should stay still (recipe category `none`). */
  mustNotAnimate?: string[];
  notes: string;
}

export interface ScenarioCase {
  id: string;
  scene: Scene;
  event: MotionEvent;
  expect: ScenarioExpect;
}

export const INTENSITY_RANK: Record<Intensity, number> = { subtle: 0, moderate: 1, bold: 2 };

interface Spec {
  template: TemplateName;
  tone: Tone;
  density: number;
  /** Scene must satisfy this (we scan seeds until it does). */
  need?: (s: Scene) => boolean;
  kind: EventKind;
  targets: (s: Scene) => string[];
  reducedMotion?: boolean;
  note: string;
  expect: (s: Scene) => ScenarioExpect;
}

const has = (id: string) => (s: Scene) => s.elements.some((e) => e.id === id);
const all = (...ps: Array<(s: Scene) => boolean>) => (s: Scene) => ps.every((p) => p(s));
const idsWhere = (s: Scene, pred: (id: string, important: boolean) => boolean) =>
  s.elements.filter((e) => pred(e.id, !!e.important)).map((e) => e.id);
const firstNonImportant = (s: Scene, prefix: string) =>
  s.elements.find((e) => e.id.startsWith(prefix) && !e.important)!.id;
const importantId = (s: Scene) => s.elements.find((e) => e.important)!.id;
const lastToast = (s: Scene) => s.elements.filter((e) => e.role === 'toast').at(-1)!.id;
const cardIds = (s: Scene) => idsWhere(s, (id) => /^card_\d+$/.test(id));

const SPECS: Spec[] = [
  // ---- checkout: errors on fields ----
  { template: 'checkout_form', tone: 'professional', density: 0.5, kind: 'error', targets: () => ['input_card'],
    note: 'card number failed Luhn check',
    expect: () => ({ categories: ['feedback'], maxIntensity: 'moderate', mustNotAnimate: ['pay_button', 'summary_card'],
      notes: 'Error on a form field: a short horizontal shake/flash (feedback). Never a celebratory bounce or pop; do not move the pay button.' }) },
  { template: 'checkout_form', tone: 'playful', density: 0.3, kind: 'error', targets: () => ['input_email'],
    note: 'email address is missing an @',
    expect: () => ({ categories: ['feedback'], maxIntensity: 'moderate', mustNotAnimate: ['pay_button'],
      notes: 'Even with a playful tone an error is feedback, not a bounce. Playful does not mean celebrating mistakes.' }) },
  { template: 'checkout_form', tone: 'calm', density: 0.4, kind: 'error', targets: () => ['input_cvc'], reducedMotion: true,
    note: 'CVC too short (user prefers reduced motion)',
    expect: () => ({ categories: ['none', 'feedback'], maxIntensity: 'subtle', mustNotAnimate: ['pay_button'],
      notes: 'Reduced motion: no shake. Static or opacity/color-only feedback at most.' }) },
  // ---- checkout: success ----
  { template: 'checkout_form', tone: 'energetic', density: 0.4, kind: 'success', targets: () => ['pay_button'],
    note: 'user just paid; payment succeeded',
    expect: () => ({ categories: ['feedback', 'emphasis'], maxIntensity: 'bold', mustNotAnimate: ['input_email', 'input_card'],
      notes: 'Success celebration on the pay button: a confident pop/check is welcome for an energetic brand.' }) },
  { template: 'checkout_form', tone: 'professional', density: 0.7, kind: 'success', targets: () => ['pay_button'],
    note: 'payment confirmed',
    expect: () => ({ categories: ['feedback', 'emphasis'], maxIntensity: 'moderate', mustNotAnimate: ['input_email'],
      notes: 'Professional success: clear but restrained confirmation; no confetti-level bounce.' }) },
  { template: 'checkout_form', tone: 'playful', density: 0.3, kind: 'success', targets: () => ['pay_button'], reducedMotion: true,
    note: 'payment succeeded (reduced motion)',
    expect: () => ({ categories: ['none', 'feedback'], maxIntensity: 'subtle',
      notes: 'Reduced motion overrides playful tone: no scale/bounce; a static state change is fine.' }) },
  { template: 'checkout_form', tone: 'calm', density: 0.5, kind: 'hover', targets: () => ['pay_button'],
    note: 'pointer rests on the pay button',
    expect: () => ({ categories: ['emphasis', 'none'], maxIntensity: 'subtle',
      notes: 'Hover on a calm checkout: tiny lift or glow at most.' }) },
  // ---- dashboard ----
  { template: 'dashboard_cards', tone: 'professional', density: 0.95, need: (s) => cardIds(s).length >= 5, kind: 'enter',
    targets: cardIds, note: 'page load: dashboard cards appear',
    expect: () => ({ categories: ['entrance'], maxIntensity: 'subtle',
      notes: 'Dense dashboard: quick, subtle fades with a short stagger. Bold entrances on 5-6 cards is noise.' }) },
  { template: 'dashboard_cards', tone: 'playful', density: 0.1, kind: 'enter', targets: cardIds,
    note: 'page load: three cards appear',
    expect: () => ({ categories: ['entrance'], maxIntensity: 'bold',
      notes: 'Sparse playful dashboard: a springy entrance is acceptable.' }) },
  { template: 'dashboard_cards', tone: 'professional', density: 0.6, kind: 'hover',
    targets: (s) => [firstNonImportant(s, 'card_')], note: 'pointer hovers over a regular metric card',
    expect: (s) => ({ categories: ['emphasis', 'none'], maxIntensity: 'subtle',
      mustNotAnimate: cardIds(s).filter((id) => id !== firstNonImportant(s, 'card_')),
      notes: 'Hover on a non-important card: subtle lift only on that card; other cards (including the alert) stay still.' }) },
  { template: 'dashboard_cards', tone: 'calm', density: 0.9, need: has('toast_1'), kind: 'notify', targets: () => ['toast_1'],
    note: 'toast appears: export finished',
    expect: (s) => ({ categories: ['entrance', 'feedback'], maxIntensity: 'subtle', mustNotAnimate: cardIds(s),
      notes: 'Busy screen: the toast slides/fades in gently; cards must not react.' }) },
  { template: 'dashboard_cards', tone: 'energetic', density: 0.5, need: has('toast_1'), kind: 'exit', targets: () => ['toast_1'],
    note: 'toast auto-dismisses after 4s',
    expect: (s) => ({ categories: ['exit'], maxIntensity: 'moderate', mustNotAnimate: cardIds(s),
      notes: 'Exit of a toast: fade/slide out, faster than its entrance.' }) },
  { template: 'dashboard_cards', tone: 'energetic', density: 0.5, kind: 'notify',
    targets: (s) => [importantId(s).replace('card_', 'badge_')], note: 'metric crossed alert threshold',
    expect: () => ({ categories: ['emphasis', 'feedback'], maxIntensity: 'moderate',
      notes: 'Alert badge on the important card deserves a pulse/glow, not an entrance.' }) },
  { template: 'dashboard_cards', tone: 'professional', density: 0.9, kind: 'click', targets: () => ['export_button'],
    note: 'user clicks "Export"',
    expect: (s) => ({ categories: ['feedback'], maxIntensity: 'subtle', mustNotAnimate: cardIds(s),
      notes: 'Button press feedback (press/ripple) on the button only.' }) },
  // ---- notifications ----
  { template: 'notification_list', tone: 'calm', density: 0.4, kind: 'notify', targets: () => ['toast_1'],
    note: 'toast appears: message sent',
    expect: () => ({ categories: ['entrance'], maxIntensity: 'subtle',
      notes: 'Calm tone: gentle slide/fade in for the toast.' }) },
  { template: 'notification_list', tone: 'professional', density: 0.6, kind: 'exit', targets: (s) => [lastToast(s)],
    note: 'toast auto-dismisses after 4s',
    expect: (s) => ({ categories: ['exit'], maxIntensity: 'moderate',
      mustNotAnimate: idsWhere(s, (id) => /^item_\d+$/.test(id)),
      notes: 'Exit of a toast; list items stay put.' }) },
  { template: 'notification_list', tone: 'playful', density: 0.5, kind: 'enter',
    targets: (s) => idsWhere(s, (id) => /^item_\d+$/.test(id)), note: 'page load: notifications appear',
    expect: () => ({ categories: ['entrance'], maxIntensity: 'moderate',
      notes: 'List entrance with sequential stagger; playful allows a little overshoot.' }) },
  { template: 'notification_list', tone: 'energetic', density: 0.5, kind: 'exit', targets: (s) => [lastToast(s)], reducedMotion: true,
    note: 'toast dismissed (reduced motion)',
    expect: () => ({ categories: ['exit', 'none'], maxIntensity: 'subtle',
      notes: 'Reduced motion: plain fade out or instant removal, no slide.' }) },
  { template: 'notification_list', tone: 'professional', density: 0.8, need: has('unread_badge'), kind: 'notify',
    targets: () => ['unread_badge'], note: 'unread count increased',
    expect: () => ({ categories: ['emphasis', 'idle'], maxIntensity: 'subtle',
      notes: 'Counter badge update: a single soft pulse; not a looping attention-grabber.' }) },
  // ---- landing ----
  { template: 'landing_hero', tone: 'playful', density: 0.3, kind: 'enter',
    targets: (s) => idsWhere(s, (id) => id.startsWith('hero_') || id.startsWith('cta_')), note: 'page load: hero appears',
    expect: () => ({ categories: ['entrance'], maxIntensity: 'bold',
      notes: 'Playful hero on a sparse page: expressive entrance OK, CTA last in the stagger.' }) },
  { template: 'landing_hero', tone: 'professional', density: 0.6, kind: 'enter',
    targets: (s) => idsWhere(s, (id) => id.startsWith('hero_') || id.startsWith('cta_')), note: 'page load: hero appears',
    expect: () => ({ categories: ['entrance'], maxIntensity: 'moderate',
      notes: 'Professional hero: fade-rise, no bounce.' }) },
  { template: 'landing_hero', tone: 'energetic', density: 0.4, kind: 'hover', targets: () => ['cta_primary'],
    note: 'pointer hovers the main CTA',
    expect: () => ({ categories: ['emphasis'], maxIntensity: 'moderate', mustNotAnimate: ['hero_image', 'hero_heading'],
      notes: 'Hover on the important CTA: lift/scale emphasis on the button only.' }) },
  { template: 'landing_hero', tone: 'professional', density: 0.5, kind: 'click', targets: () => ['cta_secondary'],
    note: 'user clicks "Learn more"',
    expect: () => ({ categories: ['feedback'], maxIntensity: 'subtle', mustNotAnimate: ['hero_image', 'cta_primary'],
      notes: 'Secondary action: small press feedback; do not steal focus from the primary CTA.' }) },
  { template: 'landing_hero', tone: 'energetic', density: 0.5, kind: 'enter',
    targets: (s) => idsWhere(s, (id) => id.startsWith('hero_') || id.startsWith('cta_')), reducedMotion: true,
    note: 'page load (reduced motion)',
    expect: () => ({ categories: ['none', 'entrance'], maxIntensity: 'subtle',
      notes: 'Reduced motion: content may fade in but must not travel or scale.' }) },
  { template: 'landing_hero', tone: 'calm', density: 0.9, need: has('new_badge'), kind: 'notify', targets: () => ['new_badge'],
    note: 'announce new feature',
    expect: () => ({ categories: ['emphasis', 'idle'], maxIntensity: 'subtle', mustNotAnimate: ['cta_primary'],
      notes: 'Calm, busy page: a single gentle glow on the badge; it must not compete with the CTA.' }) },
  // ---- settings ----
  { template: 'settings_panel', tone: 'calm', density: 0.5, kind: 'click', targets: () => ['toggle_1'],
    note: 'user flips a toggle',
    expect: () => ({ categories: ['feedback'], maxIntensity: 'subtle', mustNotAnimate: ['save_button'],
      notes: 'Toggle flip: quick state feedback on the toggle only.' }) },
  { template: 'settings_panel', tone: 'playful', density: 0.4, kind: 'success', targets: () => ['save_button'],
    note: 'settings saved successfully',
    expect: () => ({ categories: ['feedback', 'emphasis'], maxIntensity: 'moderate',
      notes: 'Save confirmation: friendly pop/check, but this is routine, not a purchase.' }) },
  { template: 'settings_panel', tone: 'professional', density: 0.9, need: has('input_display_name'), kind: 'error',
    targets: () => ['input_display_name'], note: 'display name already taken',
    expect: () => ({ categories: ['feedback'], maxIntensity: 'moderate', mustNotAnimate: ['save_button'],
      notes: 'Field error: shake/flash on the input, never a bounce.' }) },
  { template: 'settings_panel', tone: 'energetic', density: 0.5, kind: 'click', targets: () => ['toggle_2'], reducedMotion: true,
    note: 'toggle flipped (reduced motion)',
    expect: () => ({ categories: ['none', 'feedback'], maxIntensity: 'subtle',
      notes: 'Reduced motion: instant state change.' }) },
  // ---- pricing ----
  { template: 'pricing_tiers', tone: 'professional', density: 0.5, kind: 'hover',
    targets: (s) => [firstNonImportant(s, 'tier_card_')], note: 'pointer hovers a non-featured plan',
    expect: (s) => ({ categories: ['emphasis', 'none'], maxIntensity: 'subtle', mustNotAnimate: [importantId(s)],
      notes: 'Hover on a non-important card: subtle lift only; the featured plan should not react.' }) },
  { template: 'pricing_tiers', tone: 'energetic', density: 0.5, kind: 'hover', targets: (s) => [importantId(s)],
    note: 'pointer hovers the featured plan',
    expect: () => ({ categories: ['emphasis'], maxIntensity: 'moderate',
      notes: 'Featured plan hover: noticeable lift/glow is fine.' }) },
  { template: 'pricing_tiers', tone: 'calm', density: 0.5, kind: 'enter',
    targets: (s) => idsWhere(s, (id) => id.startsWith('tier_card_')), note: 'pricing section scrolls into view',
    expect: () => ({ categories: ['entrance'], maxIntensity: 'moderate',
      notes: 'Calm entrance; center_out stagger from the featured card reads well.' }) },
  { template: 'pricing_tiers', tone: 'playful', density: 0.5, kind: 'click',
    targets: (s) => [importantId(s).replace('tier_card_', 'tier_button_')], note: 'user chooses the featured plan',
    expect: () => ({ categories: ['feedback', 'emphasis'], maxIntensity: 'moderate',
      notes: 'Playful click on the main plan button: springy press is good.' }) },
];

function sceneFor(spec: Spec, baseSeed: number): Scene {
  for (let k = 0; k < 500; k++) {
    const s = generateScene(baseSeed + k, { template: spec.template, tone: spec.tone, density: spec.density });
    if (!spec.need || spec.need(s)) return s;
  }
  throw new Error(`no scene satisfies scenario ${spec.template}/${spec.kind}`);
}

/** Build the curated scenario set. Deterministic. */
export function buildScenarios(): ScenarioCase[] {
  return SPECS.map((spec, i) => {
    const scene = sceneFor(spec, 1000 + i * 37);
    const targetIds = spec.targets(scene);
    const event: MotionEvent = {
      id: `scn-${String(i + 1).padStart(2, '0')}`,
      sceneId: scene.id,
      kind: spec.kind,
      targetIds,
      note: spec.note,
    };
    if (spec.reducedMotion) event.reducedMotion = true;
    return { id: event.id, scene, event, expect: spec.expect(scene) };
  });
}
