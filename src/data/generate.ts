// Seeded scene + event generator. Pure, deterministic for a given seed.
import type { Box, ElementRole, ElementSpec, EventKind, MotionEvent, Scene, Tone } from '../types';
import { chance, hashSeed, int, mulberry32, pick, range, weightedPick, type Rng } from './prng';

export const CANVAS = { width: 960, height: 600 } as const;

export const TEMPLATES = [
  'landing_hero',
  'checkout_form',
  'dashboard_cards',
  'notification_list',
  'settings_panel',
  'pricing_tiers',
] as const;
export type TemplateName = (typeof TEMPLATES)[number];

export const TONES: Tone[] = ['playful', 'professional', 'calm', 'energetic'];
export const EVENT_KINDS: EventKind[] = ['enter', 'click', 'hover', 'success', 'error', 'notify', 'exit'];

export interface SceneOptions {
  template?: TemplateName;
  tone?: Tone;
  /** Target busyness 0..1; drives how many optional elements appear. */
  density?: number;
}

// ---------- palettes & copy ----------

interface Palette {
  bg: string; surface: string; surface2: string; ink: string; muted: string;
  accent: string; accent2: string; neutral: string; toast: string; danger: string;
}

const PALETTES: Record<Tone, Palette> = {
  playful: {
    bg: '#fff7fb', surface: '#ffffff', surface2: '#fdf0ff', ink: '#2d1b4e', muted: '#f5c2e7',
    accent: '#ff4fa3', accent2: '#8b5cf6', neutral: '#ede9fe', toast: '#3b0764', danger: '#ef4444',
  },
  professional: {
    bg: '#f8fafc', surface: '#ffffff', surface2: '#f1f5f9', ink: '#0f172a', muted: '#cbd5e1',
    accent: '#2563eb', accent2: '#0ea5e9', neutral: '#e2e8f0', toast: '#1e293b', danger: '#dc2626',
  },
  calm: {
    bg: '#f4f8f6', surface: '#ffffff', surface2: '#eef5f1', ink: '#1f3a33', muted: '#c7ddd3',
    accent: '#3f8f7a', accent2: '#7fb3a3', neutral: '#dfeae5', toast: '#264d43', danger: '#c2410c',
  },
  energetic: {
    bg: '#fffbeb', surface: '#ffffff', surface2: '#fff1e0', ink: '#1c1917', muted: '#fed7aa',
    accent: '#f97316', accent2: '#facc15', neutral: '#ffe4c4', toast: '#7c2d12', danger: '#dc2626',
  },
};

const HERO_HEADINGS: Record<Tone, string[]> = {
  playful: ['Make something delightful', 'Say hi to your new sidekick', 'Fun, fast, and yours'],
  professional: ['Close your books in hours', 'Security that scales with you', 'Analytics for modern teams'],
  calm: ['Breathe. Plan. Rest.', 'A quieter inbox', 'Focus on what matters'],
  energetic: ['Go from zero to launch', 'Train harder, recover faster', 'Ship at full speed'],
};
const HERO_SUB = [
  'Everything you need in one place, set up in minutes.',
  'Trusted by 12,000 teams around the world.',
  'No credit card needed. Cancel any time.',
];
const PRIMARY_CTA: Record<Tone, string[]> = {
  playful: ['Let’s go!', 'Start playing'],
  professional: ['Start free trial', 'Book a demo'],
  calm: ['Get started', 'Try it free'],
  energetic: ['Start now', 'Join the race'],
};
const DASH_CARDS = ['Revenue', 'Active users', 'Churn', 'Signups', 'Latency', 'Open tickets'];
const NOTIFS = ['Maya commented on your post', 'Build #482 passed', 'Invoice #1043 is due', 'New login from Lisbon', 'Weekly report ready', 'Alex shared a file'];
const SETTINGS = ['Email notifications', 'Dark mode', 'Two-factor auth', 'Auto-save drafts', 'Usage analytics', 'Beta features'];
const TIERS = ['Starter', 'Pro', 'Business'];
const TOASTS = ['Saved to library', 'Message sent', 'Connection restored', 'Export finished'];

// ---------- builder ----------

class Builder {
  els: ElementSpec[] = [];
  constructor(readonly palette: Palette) {}
  add(id: string, role: ElementRole, box: Box, label?: string, extra: Partial<ElementSpec> = {}): ElementSpec {
    const color = extra.color ?? defaultColor(role, this.palette);
    const el: ElementSpec = { id, role, box: roundBox(box), color };
    if (label !== undefined) el.label = label;
    if (extra.important) el.important = true;
    this.els.push(el);
    return el;
  }
}

function roundBox(b: Box): Box {
  return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) };
}

function defaultColor(role: ElementRole, p: Palette): string {
  switch (role) {
    case 'button': return p.accent;
    case 'card': return p.surface;
    case 'text': return p.ink;
    case 'heading': return p.ink;
    case 'icon': return p.accent2;
    case 'image': return p.muted;
    case 'badge': return p.accent2;
    case 'toast': return p.toast;
    case 'input': return p.surface2;
  }
}

type TemplateFn = (b: Builder, rng: Rng, tone: Tone, d: number) => void;

const landingHero: TemplateFn = (b, rng, tone, d) => {
  const p = b.palette;
  if (chance(rng, d)) {
    b.add('logo', 'icon', { x: 40, y: 24, w: 32, h: 32 }, 'Logo');
    b.add('nav_text', 'text', { x: 600, y: 28, w: 320, h: 24 }, 'Product · Pricing · Docs');
  }
  if (chance(rng, 0.3 + d * 0.5)) b.add('new_badge', 'badge', { x: 80, y: 110, w: 72, h: 24 }, 'New');
  const ri = (lo: number, hi: number) => int(rng, lo, hi);
  const w = ri(440, 520);
  b.add('hero_heading', 'heading', { x: 80, y: 150, w, h: ri(56, 80) }, pick(rng, HERO_HEADINGS[tone]));
  b.add('hero_subtext', 'text', { x: 80, y: 250, w, h: ri(44, 60) }, pick(rng, HERO_SUB));
  const pw = ri(140, 170);
  b.add('cta_primary', 'button', { x: 80, y: 340, w: pw, h: 48 }, pick(rng, PRIMARY_CTA[tone]), { important: true });
  b.add('cta_secondary', 'button', { x: 80 + pw + 16, y: 340, w: ri(120, 150), h: 48 }, 'Learn more', { color: p.neutral });
  b.add('hero_image', 'image', { x: 620, y: 120, w: ri(280, 300), h: ri(260, 320) }, 'Product screenshot');
  const features = d > 0.66 ? 3 : d > 0.4 ? 2 : chance(rng, d) ? 1 : 0;
  const featureText = ['Fast setup', 'Works offline', 'Team sharing'];
  for (let i = 0; i < features; i++) {
    b.add(`feature_icon_${i + 1}`, 'icon', { x: 80 + i * 280, y: 480, w: 40, h: 40 }, featureText[i]);
    b.add(`feature_text_${i + 1}`, 'text', { x: 132 + i * 280, y: 484, w: 200, h: 36 }, featureText[i]);
  }
};

const checkoutForm: TemplateFn = (b, rng, _tone, d) => {
  const p = b.palette;
  b.add('heading', 'heading', { x: 40, y: 32, w: 300, h: 44 }, 'Checkout');
  const rows: Array<Array<[string, string]>> = [[['input_email', 'Email']]];
  if (chance(rng, d)) rows.push([['input_name', 'Name on card']]);
  rows.push([['input_card', 'Card number']]);
  rows.push([['input_expiry', 'MM / YY'], ['input_cvc', 'CVC']]);
  if (chance(rng, d)) rows.push([['input_zip', 'ZIP code']]);
  let y = 110;
  for (const row of rows) {
    const w = row.length === 1 ? 480 : (480 - 16) / 2;
    row.forEach(([id, label], i) => b.add(id, 'input', { x: 40 + i * (w + 16), y, w, h: 44 }, label));
    y += 64;
  }
  const total = `$${int(rng, 9, 480)}.${String(int(rng, 0, 99)).padStart(2, '0')}`;
  b.add('pay_button', 'button', { x: 40, y: y + 4, w: 480, h: 52 }, `Pay ${total}`, { important: true });
  b.add('summary_card', 'card', { x: 580, y: 110, w: 340, h: int(rng, 180, 220) }, 'Order summary');
  b.add('total_text', 'text', { x: 580, y: 350, w: 340, h: 36 }, `Total ${total}`);
  if (chance(rng, d)) {
    b.add('lock_icon', 'icon', { x: 40, y: 524, w: 24, h: 24 }, 'Secure');
    b.add('secure_text', 'text', { x: 72, y: 524, w: 220, h: 24 }, 'Payments are encrypted');
  }
  if (chance(rng, d * 0.8)) b.add('discount_badge', 'badge', { x: 580, y: 410, w: 110, h: 28 }, 'Save 10%');
  if (chance(rng, 0.35)) b.add('toast_1', 'toast', { x: 640, y: 520, w: 280, h: 56 }, 'Promo code applied', { color: p.toast });
};

const dashboardCards: TemplateFn = (b, rng, _tone, d) => {
  b.add('heading', 'heading', { x: 40, y: 28, w: 360, h: 40 }, 'Overview');
  b.add('export_button', 'button', { x: 800, y: 28, w: 120, h: 40 }, 'Export', { color: b.palette.neutral });
  const count = Math.max(3, Math.min(6, Math.round(3 + d * 3 + range(rng, -0.6, 0.6))));
  const hasToast = chance(rng, 0.3 + d * 0.3);
  const cols = count === 4 ? 2 : 3;
  const rowsN = Math.ceil(count / cols);
  const top = 100;
  const bottom = hasToast ? 488 : 568;
  const gap = 24;
  const cw = (880 - (cols - 1) * gap) / cols;
  const ch = (bottom - top - (rowsN - 1) * gap) / rowsN;
  const importantIdx = int(rng, 0, count - 1);
  const names = DASH_CARDS.slice(0, count);
  for (let i = 0; i < count; i++) {
    const cx = 40 + (i % cols) * (cw + gap);
    const cy = top + Math.floor(i / cols) * (ch + gap);
    const imp = i === importantIdx;
    b.add(`card_${i + 1}`, 'card', { x: cx, y: cy, w: cw, h: ch - 32 }, names[i], imp ? { important: true } : {});
    const badgeLabel = imp ? 'Alert' : pick(rng, ['+4%', '-2%', 'Live', 'New', 'OK']);
    b.add(`badge_${i + 1}`, 'badge', { x: cx, y: cy + ch - 24, w: int(rng, 64, 96), h: 24 }, badgeLabel,
      imp ? { color: b.palette.danger } : {});
  }
  if (hasToast) b.add('toast_1', 'toast', { x: 620, y: 512, w: 300, h: 60 }, pick(rng, TOASTS));
};

const notificationList: TemplateFn = (b, rng, _tone, d) => {
  b.add('heading', 'heading', { x: 40, y: 28, w: 400, h: 40 }, 'Notifications');
  const n = int(rng, 3, 3 + Math.round(d * 3));
  if (chance(rng, 0.5 + d * 0.4)) b.add('unread_badge', 'badge', { x: 460, y: 36, w: 80, h: 24 }, `${n} new`);
  b.add('mark_read_button', 'button', { x: 760, y: 28, w: 160, h: 40 }, 'Mark all read', { color: b.palette.neutral });
  for (let i = 0; i < n; i++) {
    const y = 100 + i * 76;
    b.add(`item_icon_${i + 1}`, 'icon', { x: 40, y: y + 12, w: 40, h: 40 }, 'Avatar');
    b.add(`item_${i + 1}`, 'card', { x: 96, y, w: 500, h: 64 }, NOTIFS[i]);
  }
  const toasts = chance(rng, 0.4 + d * 0.4) ? 2 : 1;
  for (let i = 0; i < toasts; i++) {
    b.add(`toast_${i + 1}`, 'toast', { x: 640, y: 100 + i * 80, w: 280, h: 64 }, pick(rng, TOASTS), i === 0 ? { important: true } : {});
  }
};

const settingsPanel: TemplateFn = (b, rng, _tone, d) => {
  const p = b.palette;
  b.add('heading', 'heading', { x: 40, y: 28, w: 300, h: 40 }, 'Settings');
  const n = int(rng, 3, 3 + Math.round(d * 3));
  for (let i = 0; i < n; i++) {
    const y = 100 + i * 56;
    b.add(`setting_label_${i + 1}`, 'text', { x: 40, y, w: 420, h: 36 }, SETTINGS[i]);
    const on = chance(rng, 0.5);
    b.add(`toggle_${i + 1}`, 'button', { x: 480, y, w: 64, h: 36 }, on ? 'On' : 'Off', { color: on ? p.accent : p.neutral });
  }
  if (chance(rng, 0.4 + d * 0.5)) b.add('input_display_name', 'input', { x: 600, y: 100, w: 320, h: 44 }, 'Display name');
  if (chance(rng, d)) b.add('avatar', 'image', { x: 600, y: 170, w: 96, h: 96 }, 'Avatar');
  b.add('save_button', 'button', { x: 40, y: 460, w: 140, h: 44 }, 'Save changes', { important: true });
  b.add('cancel_button', 'button', { x: 196, y: 460, w: 120, h: 44 }, 'Cancel', { color: p.neutral });
  if (chance(rng, 0.3)) b.add('toast_1', 'toast', { x: 620, y: 520, w: 300, h: 56 }, 'Changes saved');
};

const pricingTiers: TemplateFn = (b, rng, _tone, d) => {
  const p = b.palette;
  b.add('heading', 'heading', { x: 180, y: 24, w: 600, h: 48 }, 'Simple, honest pricing');
  b.add('subtext', 'text', { x: 230, y: 80, w: 500, h: 28 }, 'Upgrade, downgrade or cancel anytime.');
  const featured = weightedPick(rng, [[1, 0.8], [2, 0.15], [0, 0.05]] as const);
  const prices = [0, int(rng, 12, 29), int(rng, 49, 99)];
  for (let i = 0; i < 3; i++) {
    const x = 40 + i * 304;
    const imp = i === featured;
    b.add(`tier_card_${i + 1}`, 'card', { x, y: 150, w: 272, h: 300 }, `${TIERS[i]} $${prices[i]}/mo`, imp ? { important: true } : {});
    b.add(`tier_button_${i + 1}`, 'button', { x: x + 24, y: 470, w: 224, h: 44 }, i === 0 ? 'Start free' : `Choose ${TIERS[i]}`,
      { color: imp ? p.accent : p.neutral });
    if (imp) b.add('popular_badge', 'badge', { x: x + 96, y: 120, w: 80, h: 24 }, 'Popular');
  }
  if (chance(rng, d)) b.add('footer_text', 'text', { x: 40, y: 540, w: 880, h: 24 }, 'All plans include SSO and 24/7 support.');
};

const TEMPLATE_FNS: Record<TemplateName, TemplateFn> = {
  landing_hero: landingHero,
  checkout_form: checkoutForm,
  dashboard_cards: dashboardCards,
  notification_list: notificationList,
  settings_panel: settingsPanel,
  pricing_tiers: pricingTiers,
};

// ---------- geometry helpers ----------

export function boxesOverlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function findOverlaps(scene: Scene): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const els = scene.elements;
  for (let i = 0; i < els.length; i++)
    for (let j = i + 1; j < els.length; j++)
      if (boxesOverlap(els[i].box, els[j].box)) out.push([els[i].id, els[j].id]);
  return out;
}

export function inBounds(scene: Scene): boolean {
  return scene.elements.every(
    (e) => e.box.x >= 0 && e.box.y >= 0 && e.box.x + e.box.w <= scene.width && e.box.y + e.box.h <= scene.height,
  );
}

/** Scene ids are `${template}-${seed}`; recover the template. */
export function sceneTemplate(scene: Scene | string): TemplateName | undefined {
  const id = typeof scene === 'string' ? scene : scene.id;
  return TEMPLATES.find((t) => id.startsWith(`${t}-`));
}

// ---------- scenes ----------

export function generateScene(seed: number, opts: SceneOptions = {}): Scene {
  const rng = mulberry32(hashSeed('scene', seed));
  const template = opts.template ?? pick(rng, TEMPLATES);
  const tone = opts.tone ?? pick(rng, TONES);
  const target = clamp01(opts.density ?? range(rng, 0.1, 0.95));
  const b = new Builder(PALETTES[tone]);
  TEMPLATE_FNS[template](b, rng, tone, target);
  const area = b.els.reduce((s, e) => s + e.box.w * e.box.h, 0) / (CANVAS.width * CANVAS.height);
  const busy = Math.min(1, b.els.length / 18) * 0.6 + Math.min(1, area) * 0.4;
  const density = Math.round(((target + busy) / 2) * 100) / 100;
  const optKey = [opts.template ?? '', opts.tone ?? '', opts.density ?? ''].join(',');
  const suffix = optKey === ',,' ? '' : `-${hashSeed(optKey).toString(36).slice(0, 4)}`;
  return {
    id: `${template}-${seed}${suffix}`,
    width: CANVAS.width,
    height: CANVAS.height,
    tone,
    density,
    elements: b.els,
  };
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

// ---------- events ----------

const KIND_WEIGHTS: Record<TemplateName, Partial<Record<EventKind, number>>> = {
  landing_hero: { enter: 4, click: 3, hover: 3, success: 1, error: 0.5, notify: 1, exit: 1 },
  checkout_form: { enter: 2, click: 2, hover: 1, success: 3, error: 3, notify: 1, exit: 1 },
  dashboard_cards: { enter: 3, click: 2, hover: 3, success: 1, error: 1, notify: 2, exit: 1 },
  notification_list: { enter: 2, click: 2, hover: 1, success: 1, error: 1, notify: 4, exit: 3 },
  settings_panel: { enter: 2, click: 4, hover: 1, success: 3, error: 2, notify: 1, exit: 1 },
  pricing_tiers: { enter: 3, click: 3, hover: 4, success: 1, error: 0.5, notify: 0.5, exit: 0.5 },
};

const byRole = (s: Scene, ...roles: ElementRole[]) => s.elements.filter((e) => roles.includes(e.role));
const ids = (els: ElementSpec[]) => els.map((e) => e.id);

function enterGroup(scene: Scene, template: TemplateName | undefined): string[] {
  const pickIds = (pred: (e: ElementSpec) => boolean) => ids(scene.elements.filter(pred));
  switch (template) {
    case 'landing_hero':
      return pickIds((e) => e.id.startsWith('hero_') || e.id.startsWith('cta_'));
    case 'checkout_form':
      return pickIds((e) => e.role === 'input' || e.id === 'pay_button');
    case 'dashboard_cards':
      return pickIds((e) => e.id.startsWith('card_'));
    case 'notification_list':
      return pickIds((e) => e.id.startsWith('item_') && !e.id.startsWith('item_icon'));
    case 'settings_panel':
      return pickIds((e) => e.id.startsWith('setting_label_') || e.id.startsWith('toggle_'));
    case 'pricing_tiers':
      return pickIds((e) => e.id.startsWith('tier_card_'));
    default:
      return ids(scene.elements.filter((e) => e.role !== 'toast'));
  }
}

/** Build one event of a given kind for a scene. Falls back to sensible targets when the ideal one is absent. */
export function generateEvent(scene: Scene, kind: EventKind, seed: number, index = 0): MotionEvent {
  const rng = mulberry32(hashSeed('event', scene.id, seed, index, kind));
  const template = sceneTemplate(scene);
  const buttons = byRole(scene, 'button');
  const important = scene.elements.find((e) => e.important);
  const label = (e: ElementSpec) => e.label ?? e.id;
  let targetIds: string[] = [];
  let note = '';

  switch (kind) {
    case 'enter': {
      const group = enterGroup(scene, template);
      if (chance(rng, 0.75) || group.length < 2) {
        targetIds = group;
        note = 'page load: main content appears';
      } else {
        targetIds = group.slice(0, Math.max(1, Math.ceil(group.length / 2)));
        note = 'section scrolls into view';
      }
      break;
    }
    case 'click': {
      const b = pick(rng, buttons);
      targetIds = [b.id];
      note = `user clicks "${label(b)}"`;
      break;
    }
    case 'hover': {
      const cards = byRole(scene, 'card');
      const pool = cards.length ? cards : buttons;
      const t = pick(rng, pool);
      targetIds = [t.id];
      note = `pointer hovers over ${t.important ? 'the featured ' : ''}${t.role} "${label(t)}"`;
      break;
    }
    case 'success': {
      const t = scene.elements.find((e) => e.id === 'pay_button' || e.id === 'save_button')
        ?? (important?.role === 'button' ? important : undefined) ?? pick(rng, buttons);
      targetIds = [t.id];
      note = t.id === 'pay_button' ? 'user just paid; payment succeeded'
        : t.id === 'save_button' ? 'settings saved successfully'
        : `"${label(t)}" completed successfully`;
      break;
    }
    case 'error': {
      const inputs = byRole(scene, 'input');
      if (inputs.length) {
        const t = pick(rng, inputs);
        targetIds = [t.id];
        note = `validation error: ${label(t)} is invalid`;
      } else {
        const t = important?.role === 'button' ? important : pick(rng, buttons);
        targetIds = [t.id];
        note = `action "${label(t)}" failed; network error`;
      }
      break;
    }
    case 'notify': {
      const toasts = byRole(scene, 'toast');
      const fallback = byRole(scene, 'badge', 'icon');
      const t = toasts.length ? toasts[0] : fallback.length ? pick(rng, fallback) : pick(rng, scene.elements);
      targetIds = [t.id];
      note = t.role === 'toast' ? `toast appears: "${label(t)}"` : `new activity flagged on ${t.role} "${label(t)}"`;
      break;
    }
    case 'exit': {
      const toasts = byRole(scene, 'toast');
      const t = toasts.length ? toasts[toasts.length - 1]
        : byRole(scene, 'badge')[0] ?? byRole(scene, 'card')[0] ?? pick(rng, scene.elements);
      targetIds = [t.id];
      note = t.role === 'toast' ? 'toast auto-dismisses after 4s' : `${t.role} "${label(t)}" is dismissed`;
      break;
    }
  }

  const event: MotionEvent = {
    id: `${scene.id}-e${index}`,
    sceneId: scene.id,
    kind,
    targetIds,
    note,
  };
  if (chance(rng, 0.1)) event.reducedMotion = true;
  return event;
}

/** Plausible event stream for a scene. Starts with a page-load `enter`, then template-weighted kinds. */
export function generateEvents(scene: Scene, seed: number, n: number): MotionEvent[] {
  const rng = mulberry32(hashSeed('events', scene.id, seed));
  const template = sceneTemplate(scene);
  const weights = template ? KIND_WEIGHTS[template] : Object.fromEntries(EVENT_KINDS.map((k) => [k, 1]));
  const entries = EVENT_KINDS.map((k) => [k, weights[k] ?? 0] as const);
  const out: MotionEvent[] = [];
  for (let i = 0; i < n; i++) {
    const kind: EventKind = i === 0 ? 'enter' : weightedPick(rng, entries);
    out.push(generateEvent(scene, kind, seed, i));
  }
  return out;
}
