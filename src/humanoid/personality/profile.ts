// Personality profile -> numeric style parameters (System 0 side of the personality pass). Browser-safe, pure.
//
// The Decisions API answers one choice question per knob (PERSONALITY_KNOBS in ../types.ts, fixed option order) and
// returns a probability per option. System 0 never just takes the argmax of an ordinal knob: each option has a
// numeric value and the applied value is the probability-weighted mean (expected value), so an unsure "natural vs
// broad" lands in between and a confident pick lands on the option. Categorical knobs whose options are additive
// offsets (posture) are blended the same way; truly categorical ones (mannerism) use the top pick(s).
import { PERSONALITY_KNOBS, type Euler, type JointName, type PersonalityKnob, type PersonalityProfile } from '../types.js';
import type { OptionProb } from '../../types.js';

/** Option descriptions shown to the decision model (same order as PERSONALITY_KNOBS). */
export const KNOB_DESCRIPTIONS: { [K in PersonalityKnob]: Record<(typeof PERSONALITY_KNOBS)[K][number], string> } = {
  energy: {
    low: 'Low energy: only when the prompt or character is tired, shy, old, sad or very calm; small idle motion.',
    medium: 'Everyday energy (the default for an ordinary character or a prompt with no mood).',
    high: 'High energy: excited, cocky, hyper, eager; lively idle motion and more fidgets.',
  },
  exaggeration: {
    subtle: 'Subtle, understated acting: small pose changes from rest, little wind-up (reserved, stoic, shy).',
    natural: 'Natural, readable acting, like an ordinary person (the default).',
    broad: 'Broad, theatrical acting: bigger poses, clear wind-ups (still physically plausible).',
  },
  tempo: {
    slower: 'Moves a little slower than average (deliberate, tired, shy, elderly, cautious).',
    neutral: 'Average speed (the default).',
    quicker: 'Moves a little quicker than average (snappy, eager, impatient, young).',
  },
  posture: {
    neutral: 'Ordinary upright posture.',
    slumped: 'Slumped: chest caved, head a little down, shoulders forward (sad, tired, bored, shy).',
    hunched: 'Hunched: rounded upper back with the head pushed forward (elderly, sneaky, cold, grumpy).',
    proud: 'Proud: chest up, chin up, shoulders back (confident, cocky, regal, military).',
    loose: 'Loose: relaxed hip-shot stance, head slightly cocked (casual, cool, laid-back).',
  },
  symmetry: {
    twinned: 'Symmetric, both sides doing the same at the same time (formal, robotic, drilled).',
    asymmetric: 'Natural asymmetry: one side leads, the other follows a little later and smaller.',
  },
  arcs: {
    straight: 'Direct, mechanical paths (robotic, precise, stiff).',
    arced: 'Hands and head travel in natural curved arcs.',
  },
  settle: {
    soft: 'Soft arrivals: eases gently into each pose, no overshoot (tired, shy, graceful, sad).',
    crisp: 'Crisp arrivals with a tiny settle (ordinary, precise).',
    springy: 'Springy arrivals that overshoot a little and settle (bouncy, excited, cartoony, cocky).',
  },
  gesture_size: {
    small: 'Small gestures kept close to the body; a low wave near the shoulder (only for shy, tired, sad or reserved characters).',
    medium: 'Ordinary, clearly readable gestures; a normal raised wave (the default).',
    large: 'Large gestures; extra-big, reaching poses (enthusiastic, showy, signalling from far away).',
  },
  mannerism: {
    none: 'No particular habit.',
    fidget: 'Fidgets with the hands while waiting (nervous, impatient, hyper kids).',
    head_tilt: 'Tilts the head now and then (curious, friendly, quizzical, shy).',
    weight_shift: 'Shifts weight from foot to foot (restless, bored, casual).',
    hand_on_hip: 'Rests a free hand on the hip while waiting (sassy, confident, impatient).',
    shrug: 'Little shoulder shrugs (unsure, casual, nonchalant).',
  },
};

/** Numeric value per ordinal option (the probability-weighted mean of these is applied). */
export const KNOB_VALUES = {
  /** Mannerism rate and anticipation scale (no longer the idle strength: that cost realism, docs/personality.md). */
  energy: { low: 0.9, medium: 1, high: 1.12 },
  /** Scale of head/spine pose deltas from rest, and of anticipation. */
  exaggeration: { subtle: 0.85, natural: 1, broad: 1.15 },
  /**
   * Transition-time multiplier (and hold multiplier when the hold is not given in script seconds). Mild on purpose: the
   * script's seconds and the tempo choice already carry most of the speed (measured: 1.15/0.88 slowed tired/sad
   * clips twice, mean speed ratio 0.72 -> 0.64).
   */
  tempo: { slower: 1.08, neutral: 1, quicker: 0.92 },
  /** Amount of asymmetry (0..1). */
  symmetry: { twinned: 0, asymmetric: 1 },
  /** Arc strength (0..1). */
  arcs: { straight: 0, arced: 1 },
  /** Overshoot past the target as a fraction of the move (applied to plain moves). */
  settle: { soft: 0, crisp: 0.03, springy: 0.08 },
  /** Gesture size on 0..2 (small 0, medium 1, large 2): arm delta scale and the wave height variant. */
  gesture_size: { small: 0, medium: 1, large: 2 },
} as const;

/**
 * Posture offsets (degrees, added to the composed pose of every key, rest included), per posture option. Small on
 * purpose: they read as attitude, not as a different pose, and keep balance (the CoM moves < 2 cm).
 */
export const POSTURE_OFFSETS: Record<(typeof PERSONALITY_KNOBS)['posture'][number], Partial<Record<JointName, Euler>>> = {
  neutral: {},
  slumped: { spine: [4, 0, 0], chest: [9, 0, 0], neck: [5, 0, 0], head: [6, 0, 0], l_shoulder: [-4, 0, -3], r_shoulder: [-4, 0, 3] },
  hunched: { spine: [6, 0, 0], chest: [12, 0, 0], neck: [-4, 0, 0], head: [-6, 0, 0], l_shoulder: [-6, 0, -2], r_shoulder: [-6, 0, 2], l_elbow: [-8, 0, 0], r_elbow: [-8, 0, 0] },
  proud: { spine: [-2, 0, 0], chest: [-6, 0, 0], neck: [-1, 0, 0], head: [-3, 0, 0], l_shoulder: [5, 0, 3], r_shoulder: [5, 0, -3] },
  loose: { hips: [0, 0, 3], spine: [0, 0, -3], chest: [0, 4, -2], head: [0, 0, 5], l_elbow: [-6, 0, 0], r_elbow: [-6, 0, 0] },
};

/** Numeric style parameters System 0 applies (see apply.ts). */
export interface StyleParams {
  /** Idle strength multiplier. */
  energy: number;
  /** Head/spine delta scale from rest. */
  bodyAmp: number;
  /** Arm delta scale from rest (gesture size). */
  armAmp: number;
  /** Gesture size on 0..2 (wave variant). */
  size: number;
  /** Anticipation amount multiplier. */
  anticipation: number;
  /** Time multiplier for moves and holds. */
  tempo: number;
  /** Posture offset (blended). */
  posture: Partial<Record<JointName, Euler>>;
  /** Posture name with the highest probability (for the idle weight shift of 'loose'). */
  postureTop: string;
  asym: number;
  arcs: number;
  overshoot: number;
  /** Mannerisms to schedule in quiet windows (top pick, plus the runner-up when it is close). */
  mannerisms: string[];
  /** Events per second of quiet time. */
  mannerismRate: number;
  /** Idle weight-shift multiplier. */
  shift: number;
  /** Seed for the character's deterministic variation (head bias side, wrist breaks, event times). */
  seed: number;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Distribution for a knob, normalised over its options (missing options = 0; empty -> one-hot on the middle/first option). */
export function knobDist(profile: Pick<PersonalityProfile, 'probabilities' | 'knobs'>, k: PersonalityKnob): Record<string, number> {
  const opts = PERSONALITY_KNOBS[k] as readonly string[];
  const out: Record<string, number> = Object.fromEntries(opts.map((o) => [o, 0]));
  for (const p of profile.probabilities?.[k] ?? []) if (p.value in out && Number.isFinite(p.probability)) out[p.value] += Math.max(0, p.probability);
  const sum = Object.values(out).reduce((a, b) => a + b, 0);
  if (!(sum > 0)) {
    const pick = opts.includes(profile.knobs?.[k]) ? profile.knobs[k] : opts[Math.floor((opts.length - 1) / 2)];
    out[pick] = 1;
    return out;
  }
  for (const o of opts) out[o] /= sum;
  return out;
}

function expect<K extends keyof typeof KNOB_VALUES>(profile: PersonalityProfile, k: K): number {
  const d = knobDist(profile, k);
  const vals = KNOB_VALUES[k] as Record<string, number>;
  return Object.entries(d).reduce((s, [o, p]) => s + p * (vals[o] ?? 0), 0);
}

/** FNV-1a 32-bit. */
export function seedOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Profile -> numeric parameters (probability-weighted). Pure. */
export function resolveStyle(profile: PersonalityProfile, salt = ''): StyleParams {
  const energy = expect(profile, 'energy');
  const exag = expect(profile, 'exaggeration');
  const size = expect(profile, 'gesture_size');
  const pd = knobDist(profile, 'posture');
  const posture: Partial<Record<JointName, Euler>> = {};
  for (const [name, p] of Object.entries(pd)) {
    for (const [j, e] of Object.entries(POSTURE_OFFSETS[name as keyof typeof POSTURE_OFFSETS]) as [JointName, Euler][]) {
      const cur = posture[j] ?? [0, 0, 0];
      posture[j] = [r3(cur[0] + p * e[0]), r3(cur[1] + p * e[1]), r3(cur[2] + p * e[2])];
    }
  }
  const postureTop = Object.entries(pd).sort((a, b) => b[1] - a[1])[0][0];
  const md = Object.entries(knobDist(profile, 'mannerism')).sort((a, b) => b[1] - a[1]);
  const mannerisms = md.filter(([m, p], i) => m !== 'none' && (i === 0 ? p >= 0.3 : p >= 0.3 && p >= md[0][1] * 0.6)).slice(0, 2).map(([m]) => m);
  const ws = mannerisms.includes('weight_shift') ? 1 : 0;
  return {
    energy: r3(energy),
    bodyAmp: r3(exag),
    // gesture size: small 0.92, medium 1, large 1.08 (arms only; legs never scale; small cost readability, pairwise)
    armAmp: r3(size <= 1 ? 0.92 + 0.08 * size : 1 + 0.08 * (size - 1)),
    size: r3(size),
    anticipation: r3(exag * (0.6 + 0.4 * energy)),
    tempo: r3(expect(profile, 'tempo')),
    posture,
    postureTop,
    asym: r3(expect(profile, 'symmetry')),
    arcs: r3(expect(profile, 'arcs')),
    overshoot: r3(expect(profile, 'settle')),
    mannerisms,
    mannerismRate: r3(0.28 * energy),
    shift: r3(1 + 0.8 * ws + (pd.loose ?? 0) * 0.5),
    seed: seedOf(`${salt}|${profile.archetype}|${Object.values(profile.knobs).join(',')}`),
  };
}

/** One-hot distribution for a value of a knob (presets, tests). */
export function oneHot(k: PersonalityKnob, v: string): OptionProb[] {
  return (PERSONALITY_KNOBS[k] as readonly string[]).map((o) => ({ value: o, probability: o === v ? 1 : 0 }));
}

/** Build a profile from chosen knob values (presets, tests); unspecified knobs take their neutral option. */
export function profileFrom(archetype: string, knobs: Partial<Record<PersonalityKnob, string>>, adjectives: string[] = [], source: PersonalityProfile['source'] = 'preset'): PersonalityProfile {
  const full = { ...NEUTRAL_KNOBS, ...knobs } as Record<PersonalityKnob, string>;
  const probabilities = Object.fromEntries((Object.keys(PERSONALITY_KNOBS) as PersonalityKnob[]).map((k) => [k, oneHot(k, full[k])])) as Record<PersonalityKnob, OptionProb[]>;
  return { archetype, adjectives, knobs: full, probabilities, source };
}

export const NEUTRAL_KNOBS: Record<PersonalityKnob, string> = {
  energy: 'medium', exaggeration: 'natural', tempo: 'neutral', posture: 'neutral', symmetry: 'asymmetric',
  arcs: 'arced', settle: 'crisp', gesture_size: 'medium', mannerism: 'none',
};

/** Dashboard preset chips: the text is what the user's personality field gets (the writer + Decisions API do the rest). */
export const PERSONALITY_PRESETS: { id: string; label: string; text: string }[] = [
  { id: 'shy_kid', label: 'Shy kid', text: 'a shy kid' },
  { id: 'grumpy_old_man', label: 'Grumpy old man', text: 'a grumpy old man' },
  { id: 'cocky_athlete', label: 'Cocky athlete', text: 'a cocky athlete' },
  { id: 'bubbly_performer', label: 'Bubbly performer', text: 'a bubbly, theatrical performer' },
];
