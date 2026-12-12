// Recipe catalog (System 0). Each recipe is a pure function of (element, intensity, scene)
// that returns keyframes relative to the element's resting box. Decisions only ever picks
// recipe *names*; every number lives here.

import type { ElementSpec, Intensity, Keyframe, RecipeCategory, RecipeMeta, Scene } from '../types.js';

export interface CompiledRecipe {
  durationMs: number;
  keyframes: Keyframe[];
}

export interface Recipe extends RecipeMeta {
  compile(el: ElementSpec, intensity: Intensity, scene: Scene): CompiledRecipe;
}

// ---------- Lookup tables ----------

/** Hard per-track ceiling (ms). */
export const MAX_TRACK_MS = 700;

/** Standard easing curves (Material 3 / common motion-design conventions). */
export const EASE = {
  standard: 'cubic-bezier(0.2, 0, 0, 1)',
  decelerate: 'cubic-bezier(0, 0, 0.2, 1)', // entrances: fast start, soft landing
  accelerate: 'cubic-bezier(0.4, 0, 1, 1)', // exits: gentle start, quick leave
  overshoot: 'cubic-bezier(0.34, 1.56, 0.64, 1)', // springy, goes past target
  inOut: 'ease-in-out',
  out: 'ease-out',
  in: 'ease-in',
  linear: 'linear',
} as const;

/** Base durations (ms) per timing class at moderate intensity. */
export const TIMING = {
  micro: 180, // press / hover micro-interactions (150-200)
  feedback: 320, // success / error confirmations (250-400)
  entrance: 380, // standard entrances (250-500)
  entranceSpring: 460, // entrances with overshoot / settle
  emphasis: 450, // attention seekers
  exit: 240, // exits are faster than entrances
  idle: 640, // ambient loops (single cycle, capped by MAX_TRACK_MS)
} as const;
export type TimingClass = keyof typeof TIMING;

/** Intensity multiplies amplitude (distance, scale delta, angle) and slightly the duration. */
export const AMPLITUDE: Record<Intensity, number> = { subtle: 0.6, moderate: 1, bold: 1.5 };
export const DURATION_SCALE: Record<Intensity, number> = { subtle: 0.9, moderate: 1, bold: 1.1 };

/** Base amplitudes at moderate intensity. */
const DIST = { small: 12, slide: 40, hop: 10, shake: 8 } as const;

// ---------- Helpers ----------

export const REST: Required<Omit<Keyframe, 'offset' | 'easing'>> = {
  opacity: 1,
  translateX: 0,
  translateY: 0,
  scale: 1,
  rotate: 0,
};

type Props = Partial<Omit<Keyframe, 'offset' | 'easing'>>;

/** Fully-specified keyframe: unspecified properties are at rest. */
function k(offset: number, props: Props = {}, easing?: string): Keyframe {
  const kf: Keyframe = { offset, ...REST, ...props };
  for (const key of ['opacity', 'translateX', 'translateY', 'scale', 'rotate'] as const) {
    kf[key] = round(kf[key] as number);
  }
  if (easing) kf.easing = easing;
  return kf;
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000 || 0; // avoid -0
}

function dur(cls: TimingClass, intensity: Intensity): number {
  return Math.min(MAX_TRACK_MS, Math.round(TIMING[cls] * DURATION_SCALE[intensity]));
}

interface Def {
  name: string;
  category: RecipeCategory;
  description: string;
  timing: TimingClass | null;
  frames: (a: number, el: ElementSpec, scene: Scene) => Keyframe[];
}

function make(def: Def): Recipe {
  return {
    name: def.name,
    category: def.category,
    description: def.description,
    compile(el, intensity, scene) {
      if (!def.timing) return { durationMs: 0, keyframes: [] };
      return { durationMs: dur(def.timing, intensity), keyframes: def.frames(AMPLITUDE[intensity], el, scene) };
    },
  };
}

// ---------- Catalog ----------

const DEFS: Def[] = [
  // ----- entrance: start offset, end at rest -----
  {
    name: 'fade_in', category: 'entrance', timing: 'entrance',
    description: 'Fades from invisible to visible in place; no movement at all.',
    frames: () => [k(0, { opacity: 0 }, EASE.out), k(1)],
  },
  {
    name: 'fade_rise', category: 'entrance', timing: 'entrance',
    description: 'Fades in while rising ~12px into place; calm, default entrance.',
    frames: (a) => [k(0, { opacity: 0, translateY: DIST.small * a }, EASE.decelerate), k(1)],
  },
  {
    name: 'spring_pop', category: 'entrance', timing: 'entranceSpring',
    description: 'Grows from small, overshoots past full size, then settles; playful and energetic.',
    frames: (a) => [
      k(0, { opacity: 0, scale: Math.max(0.2, 1 - 0.4 * a) }, EASE.out),
      k(0.6, { opacity: 1, scale: 1 + 0.08 * a }, EASE.inOut),
      k(1),
    ],
  },
  {
    name: 'scale_in', category: 'entrance', timing: 'entrance',
    description: 'Fades in while scaling up from ~85% with no overshoot; crisp and professional.',
    frames: (a) => [k(0, { opacity: 0, scale: 1 - 0.15 * a }, EASE.decelerate), k(1)],
  },
  {
    name: 'slide_in_left', category: 'entrance', timing: 'entrance',
    description: 'Slides in from the left (~40px) while fading in; moves rightward into place.',
    frames: (a) => [k(0, { opacity: 0, translateX: -DIST.slide * a }, EASE.decelerate), k(1)],
  },
  {
    name: 'slide_in_right', category: 'entrance', timing: 'entrance',
    description: 'Slides in from the right (~40px) while fading in; moves leftward into place.',
    frames: (a) => [k(0, { opacity: 0, translateX: DIST.slide * a }, EASE.decelerate), k(1)],
  },
  {
    name: 'slide_in_up', category: 'entrance', timing: 'entrance',
    description: 'Slides upward into place from ~40px below; suits toasts, sheets and bottom bars.',
    frames: (a) => [k(0, { opacity: 0, translateY: DIST.slide * a }, EASE.decelerate), k(1)],
  },
  {
    name: 'slide_in_down', category: 'entrance', timing: 'entrance',
    description: 'Slides downward into place from ~40px above; suits headers and banners.',
    frames: (a) => [k(0, { opacity: 0, translateY: -DIST.slide * a }, EASE.decelerate), k(1)],
  },
  {
    name: 'drop_in', category: 'entrance', timing: 'entranceSpring',
    description: 'Falls in from above and lands with a small bounce; bouncy, playful.',
    frames: (a) => [
      k(0, { opacity: 0, translateY: -24 * a }, EASE.in),
      k(0.65, { opacity: 1, translateY: 4 * a }, EASE.out),
      k(1),
    ],
  },
  {
    name: 'swing_in', category: 'entrance', timing: 'entranceSpring',
    description: 'Fades in while rotating from a slight tilt to upright, overshooting a little.',
    frames: (a) => [
      k(0, { opacity: 0, rotate: -8 * a, translateY: 6 * a }, EASE.out),
      k(0.7, { opacity: 1, rotate: 2 * a }, EASE.inOut),
      k(1),
    ],
  },

  // ----- emphasis: start and end at rest -----
  {
    name: 'pulse', category: 'emphasis', timing: 'emphasis',
    description: 'One gentle scale-up-and-back (~6%) to draw the eye without moving.',
    frames: (a) => [k(0, {}, EASE.inOut), k(0.5, { scale: 1 + 0.06 * a }, EASE.inOut), k(1)],
  },
  {
    name: 'heartbeat', category: 'emphasis', timing: 'emphasis',
    description: 'Two quick scale beats in a row; urgent attention, stronger than pulse.',
    frames: (a) => [
      k(0, {}, EASE.out),
      k(0.2, { scale: 1 + 0.08 * a }, EASE.inOut),
      k(0.4, {}, EASE.out),
      k(0.6, { scale: 1 + 0.05 * a }, EASE.inOut),
      k(1),
    ],
  },
  {
    name: 'wiggle', category: 'emphasis', timing: 'emphasis',
    description: 'Small rotational rock left-right a few times; playful "look at me".',
    frames: (a) => [
      k(0, {}, EASE.inOut),
      k(0.2, { rotate: -4 * a }, EASE.inOut),
      k(0.45, { rotate: 4 * a }, EASE.inOut),
      k(0.7, { rotate: -2 * a }, EASE.inOut),
      k(1),
    ],
  },
  {
    name: 'glow_pulse', category: 'emphasis', timing: 'emphasis',
    description: 'Soft throb: dims slightly then swells ~3% and brightens back; calm highlight.',
    frames: (a) => [
      k(0, {}, EASE.inOut),
      k(0.4, { opacity: 1 - 0.25 * Math.min(a, 1.2), scale: 1 + 0.03 * a }, EASE.inOut),
      k(1),
    ],
  },
  {
    name: 'nudge', category: 'emphasis', timing: 'emphasis',
    description: 'Short push ~6px to the right and back twice; hints "go here / next".',
    frames: (a) => [
      k(0, {}, EASE.out),
      k(0.25, { translateX: 6 * a }, EASE.inOut),
      k(0.5, {}, EASE.out),
      k(0.75, { translateX: 4 * a }, EASE.inOut),
      k(1),
    ],
  },
  {
    name: 'bounce', category: 'emphasis', timing: 'emphasis',
    description: 'Hops up ~10px and lands, then a smaller second hop; lively, energetic.',
    frames: (a) => [
      k(0, {}, EASE.out),
      k(0.3, { translateY: -DIST.hop * a }, EASE.in),
      k(0.55, {}, EASE.out),
      k(0.75, { translateY: -0.4 * DIST.hop * a }, EASE.in),
      k(1),
    ],
  },

  // ----- feedback: start and end at rest -----
  {
    name: 'success_pop', category: 'feedback', timing: 'feedback',
    description: 'Quick dip then confident pop past full size and settle; confirms success.',
    frames: (a) => [
      k(0, {}, EASE.out),
      k(0.25, { scale: 1 - 0.05 * a }, EASE.out),
      k(0.6, { scale: 1 + 0.1 * a }, EASE.inOut),
      k(1),
    ],
  },
  {
    name: 'error_shake', category: 'feedback', timing: 'feedback',
    description: 'Rapid horizontal shake left-right that decays; signals error or rejection.',
    frames: (a) => [
      k(0, {}, EASE.inOut),
      k(0.15, { translateX: -DIST.shake * a }, EASE.inOut),
      k(0.35, { translateX: DIST.shake * a }, EASE.inOut),
      k(0.55, { translateX: -0.6 * DIST.shake * a }, EASE.inOut),
      k(0.75, { translateX: 0.3 * DIST.shake * a }, EASE.inOut),
      k(1),
    ],
  },
  {
    name: 'press_squash', category: 'feedback', timing: 'micro',
    description: 'Brief press-in to ~94% and spring back; tactile click/tap acknowledgement.',
    frames: (a) => [k(0, {}, EASE.out), k(0.4, { scale: 1 - 0.06 * a }, EASE.standard), k(1)],
  },
  {
    name: 'hover_lift', category: 'feedback', timing: 'micro',
    description: 'Rises ~4px and grows ~2% then settles back; light hover affordance.',
    frames: (a) => [
      k(0, {}, EASE.out),
      k(0.5, { translateY: -4 * a, scale: 1 + 0.02 * a }, EASE.inOut),
      k(1),
    ],
  },
  {
    name: 'attention_flash', category: 'feedback', timing: 'feedback',
    description: 'Blinks opacity down and up twice with no movement; notification without motion.',
    frames: (a) => {
      const lo = 1 - 0.5 * Math.min(a, 1.2);
      return [k(0, {}, EASE.inOut), k(0.25, { opacity: lo }, EASE.inOut), k(0.5, {}, EASE.inOut), k(0.75, { opacity: lo }, EASE.inOut), k(1)];
    },
  },

  // ----- exit: start at rest, end at opacity 0 -----
  {
    name: 'fade_out', category: 'exit', timing: 'exit',
    description: 'Fades to invisible in place; no movement.',
    frames: () => [k(0, {}, EASE.accelerate), k(1, { opacity: 0 })],
  },
  {
    name: 'fade_sink', category: 'exit', timing: 'exit',
    description: 'Fades out while sinking ~12px; calm dismissal.',
    frames: (a) => [k(0, {}, EASE.accelerate), k(1, { opacity: 0, translateY: DIST.small * a })],
  },
  {
    name: 'slide_out_left', category: 'exit', timing: 'exit',
    description: 'Slides ~40px to the left while fading out; "go back / dismiss" direction.',
    frames: (a) => [k(0, {}, EASE.accelerate), k(1, { opacity: 0, translateX: -DIST.slide * a })],
  },
  {
    name: 'slide_out_right', category: 'exit', timing: 'exit',
    description: 'Slides ~40px to the right while fading out; "forward / swipe away" direction.',
    frames: (a) => [k(0, {}, EASE.accelerate), k(1, { opacity: 0, translateX: DIST.slide * a })],
  },
  {
    name: 'slide_out_down', category: 'exit', timing: 'exit',
    description: 'Slides ~40px down while fading out; suits toasts and sheets leaving.',
    frames: (a) => [k(0, {}, EASE.accelerate), k(1, { opacity: 0, translateY: DIST.slide * a })],
  },
  {
    name: 'scale_out', category: 'exit', timing: 'exit',
    description: 'Shrinks to ~85% while fading out; crisp close of a card or dialog.',
    frames: (a) => [k(0, {}, EASE.accelerate), k(1, { opacity: 0, scale: 1 - 0.15 * a })],
  },

  // ----- idle: one ambient cycle, start and end at rest -----
  {
    name: 'float', category: 'idle', timing: 'idle',
    description: 'Slow drift up ~6px and back down; ambient, calm, for decorative items.',
    frames: (a) => [k(0, {}, EASE.inOut), k(0.5, { translateY: -6 * a }, EASE.inOut), k(1)],
  },
  {
    name: 'breathe', category: 'idle', timing: 'idle',
    description: 'Very slow ~2% scale swell and return; subtle sign of life while waiting.',
    frames: (a) => [k(0, {}, EASE.inOut), k(0.5, { scale: 1 + 0.02 * a }, EASE.inOut), k(1)],
  },

  // ----- none -----
  {
    name: 'none', category: 'none', timing: null,
    description: 'No animation; element stays still at its resting position.',
    frames: () => [],
  },
];

export const CATALOG: Recipe[] = DEFS.map(make);

export const NONE_RECIPE: Recipe = CATALOG.find((r) => r.name === 'none')!;

export function getRecipe(name: string, catalog: Recipe[] = CATALOG): Recipe | undefined {
  return catalog.find((r) => r.name === name);
}

/** Metadata only (what the decision model sees). */
export function catalogMeta(catalog: Recipe[] = CATALOG): RecipeMeta[] {
  return catalog.map(({ name, category, description }) => ({ name, category, description }));
}
