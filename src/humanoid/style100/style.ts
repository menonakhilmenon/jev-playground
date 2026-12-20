// Style-conditioned gait and idle from 100STYLE (docs/gait-style.md). The idle part is the default (STYLE100_DEFAULT,
// when `gaitStyle` is unset); gait and posture are opt-in (CompileOptions.style100 / request `gaitStyle`): style words in the prompt (and, in 'script' mode, the script's character and beat emotions) pick the
// nearest 100STYLE style(s); their measured walk and idle statistics, as ratios to the 100STYLE Neutral style, scale
// the engine's own gait (step time, step length, pelvis bounce, arm swing, trunk lean, head pitch) and idle layer
// (strength, weight-shift amplitude, sway rate). Nothing from 100STYLE is played back.
//
// "The 100STYLE Dataset - Ian Mason", CC BY 4.0. Browser-safe, deterministic.
import { STYLE100, type Style100Stats } from './data.js';
import type { SequenceDecision } from '../types.js';

export type Style100Mode = 'prompt' | 'script';
export interface Style100Options {
  /** Where style words are read: the prompt only (default) or also the script's character and beat emotions. */
  mode?: Style100Mode;
  /** Which layers it drives (default gait and idle; posture off: the personality posture already bends the trunk). */
  gait?: boolean;
  idle?: boolean;
  posture?: boolean;
}

/** Style words (whole-word stems) -> 100STYLE styles with weights (the rest of the weight stays Neutral). */
export const STYLE_WORDS: { re: RegExp; styles: Record<string, number> }[] = [
  { re: /\b(sad|sadly|unhappy|unhappily|depressed|devastated|dejected(ly)?|gloomy|gloomily|miserabl[ey]|sorrow\w*|griev\w*|grief|mournful(ly)?|heartbroken|downcast|glum(ly)?|defeated|forlorn(ly)?|despondent(ly)?|crestfallen|despair\w*)\b/, styles: { Depressed: 1 } },
  { re: /\b(tired(ly)?|exhausted|weary|wearily|sleepy|sleepily|drained|fatigued|worn[- ]out|sluggish(ly)?|lethargic(ally)?|drowsy|drowsily)\b/, styles: { Depressed: 0.7, Old: 0.3 } },
  { re: /\b(old|elderly|aged|frail|ancient|grandpa|grandma|grandfather|grandmother|senior|hunched)\b/, styles: { Old: 1 } },
  { re: /\b(ecstatic(ally)?|elated|overjoyed|thrilled|jubilant(ly)?|euphoric)\b/, styles: { Elated: 1 } },
  { re: /\b(excite(d|dly|ment)|exuberant(ly)?|giddy|giddily|bouncy|bouncily)\b/, styles: { Elated: 0.7 } },
  { re: /\b(happy|happily|cheerful(ly)?|joyful(ly)?|joyous(ly)?|glad(ly)?|delighted|gleeful(ly)?|merry|merrily|upbeat)\b/, styles: { Elated: 0.5 } },
  { re: /\b(proud|proudly|confident(ly)?|dignified|regal(ly)?|majestic(ally)?|triumphant(ly)?|noble|nobly)\b/, styles: { Proud: 1 } },
  { re: /\b(swagger\w*|strut\w*|cocky|sassy|sassily|showy|arrogant(ly)?|smug(ly)?)\b/, styles: { Strutting: 1 } },
  { re: /\b(angry|angrily|furious(ly)?|mad|enraged|irritated|annoyed|stomp\w*|storm(s|ing|ed)? off|aggressive(ly)?|frustrated|livid|irate)\b/, styles: { Angry: 1 } },
  { re: /\b(hurr(y|ies|ied|iedly|ying)|rush(es|ed|ing)?|hast(y|ily|e)|frantic(ally)?|brisk(ly)?|late)\b/, styles: { Rushed: 1 } },
  { re: /\b(sneak\w*|stealth\w*|tiptoe\w*|creep\w*|crept|furtive(ly)?|sly|slyly|prowl\w*)\b/, styles: { Tiptoe: 0.6, OnToesCrouched: 0.4 } },
  { re: /\b(nervous(ly)?|anxious(ly)?|scared|afraid|fearful(ly)?|frightened|paranoid|jumpy|wary|warily|uneasy|uneasily)\b/, styles: { Followed: 1 } },
  { re: /\b(cautious(ly)?|careful(ly)?|tentative(ly)?|hesitant(ly)?|timid(ly)?|shy|shyly)\b/, styles: { InTheDark: 0.6 } },
  { re: /\b(drunk(en(ly)?)?|tipsy|stagger\w*|stumbl\w*|wobbl\w*|dizzy|dizzily)\b/, styles: { Drunk: 1 } },
  { re: /\b(calm(ly)?|serene(ly)?|peaceful(ly)?|solemn(ly)?|reverent(ly)?|meditative(ly)?|monk)\b/, styles: { Monk: 1 } },
  { re: /\b(stiff(ly)?|rigid(ly)?|robot\w*|mechanical(ly)?)\b/, styles: { Robot: 0.5, Stiff: 0.5 } },
  { re: /\b(zombie\w*|undead)\b/, styles: { Zombie: 1 } },
  { re: /\b(march(es|ed|ing)?|soldier\w*|military)\b/, styles: { March: 1 } },
  { re: /\b(skip(s|ped|ping)?|playful(ly)?|childlike|carefree)\b/, styles: { Skip: 1 } },
  { re: /\b(casual(ly)?|nonchalant(ly)?|laid[- ]back|bored|lazy|lazily)\b/, styles: { HandsInPockets: 0.5 } },
  { re: /\b(heav(y|ily)|tough|macho|muscular|burly|bodybuilder)\b/, styles: { Heavyset: 1 } },
];

/** Style weights for a text (sum <= 1; the remainder is Neutral). Several words average. */
export function styleWeights(text: string): Record<string, number> {
  const t = text.toLowerCase();
  const hits = STYLE_WORDS.filter((w) => w.re.test(t));
  const out: Record<string, number> = {};
  for (const h of hits) for (const [s, w] of Object.entries(h.styles)) out[s] = (out[s] ?? 0) + w / hits.length;
  return out;
}

export interface Style100Params {
  /** The matched styles (weights) and where they were read. */
  styles: Record<string, number>;
  source: 'prompt' | 'script';
  layers: { gait: boolean; idle: boolean; posture: boolean };
  /** Gait: step time, step length, pelvis bounce and arm swing multipliers; trunk lean and head pitch deltas (deg). */
  stepTime: number; stride: number; bounce: number; arm: number; leanDeg: number; headDeg: number;
  /** Idle layer: strength, weight-shift amplitude and period multipliers; standing posture deltas (deg). */
  idle: number; shift: number; period: number; idleLeanDeg: number; idleHeadDeg: number;
}

/** Bounds of the multipliers (one performer, one take per style: keep the engine in its tested range). */
export const STYLE100_CLAMP = { stepTime: [0.7, 1.4], stride: [0.45, 1.5], bounce: [0.3, 2], arm: [0.3, 2.2], lean: [-10, 12], head: [-10, 15], idle: [0.8, 1.6], shift: [0.7, 2], period: [0.6, 1.6] } as const;
/**
 * Idle ratios are compressed (ratio^0.5): the Neutral idle take is the stillest of the 100 (median joint speed
 * 0.4-0.9 cm/s), so raw ratios are large (Depressed ~5x); a square root keeps their order and halves their log size.
 */
export const IDLE_EXPONENT = 0.5;
/** Posture deltas enter at half size (the personality posture already bends the trunk for proud / slumped characters). */
export const POSTURE_GAIN = 0.5;

const clamp = (x: number, [a, b]: readonly [number, number]) => Math.min(b, Math.max(a, x));
const geo = (xs: number[]) => Math.exp(xs.reduce((s, x) => s + Math.log(Math.max(1e-6, x)), 0) / xs.length);

/** Blend of the matched styles' statistics with Neutral (weights sum to 1). */
function blend(styles: Record<string, number>): Style100Stats {
  const N = STYLE100.Neutral;
  const total = Object.values(styles).reduce((a, b) => a + b, 0);
  const parts: [Style100Stats, number][] = [[N, Math.max(0, 1 - total)], ...Object.entries(styles).filter(([s]) => STYLE100[s]).map(([s, w]) => [STYLE100[s], w] as [Style100Stats, number])];
  const W = parts.reduce((a, [, w]) => a + w, 0) || 1;
  const lin = (f: (x: Style100Stats) => number) => parts.reduce((a, [x, w]) => a + (f(x) * w) / W, 0);
  // ratios blend in log space (a 50/50 of x2 and x0.5 is x1)
  const logm = (f: (x: Style100Stats) => number) => Math.exp(parts.reduce((a, [x, w]) => a + (Math.log(Math.max(1e-6, f(x))) * w) / W, 0));
  return {
    cycle_s: logm((x) => x.cycle_s), step_m: logm((x) => x.step_m), bounce_m: logm((x) => x.bounce_m), arm_deg: logm((x) => x.arm_deg),
    lean_deg: lin((x) => x.lean_deg), head_deg: lin((x) => x.head_deg),
    idle_mps: N.idle_mps.map((_, k) => logm((x) => x.idle_mps[k])), sway_m: logm((x) => x.sway_m), sway_hz: logm((x) => x.sway_hz),
    idle_lean_deg: lin((x) => x.idle_lean_deg), idle_head_deg: lin((x) => x.idle_head_deg),
  };
}

/** Parameters for a set of style weights (relative to 100STYLE Neutral). */
export function style100ParamsOf(styles: Record<string, number>, source: 'prompt' | 'script' = 'prompt', opts: Style100Options = {}): Style100Params {
  const N = STYLE100.Neutral, S = blend(styles), C = STYLE100_CLAMP;
  const r = (a: number, b: number) => a / b;
  const idleR = geo(S.idle_mps.map((v, k) => v / N.idle_mps[k]));
  const ri = (x: number) => x ** IDLE_EXPONENT;
  const k = (x: number) => Math.round(x * 1000) / 1000;
  return {
    styles, source, layers: { gait: opts.gait ?? true, idle: opts.idle ?? true, posture: opts.posture ?? false },
    stepTime: k(clamp(r(S.cycle_s, N.cycle_s), C.stepTime)),
    stride: k(clamp(r(S.step_m, N.step_m), C.stride)),
    bounce: k(clamp(r(S.bounce_m, N.bounce_m), C.bounce)),
    arm: k(clamp(r(S.arm_deg, N.arm_deg), C.arm)),
    leanDeg: k(clamp(POSTURE_GAIN * (S.lean_deg - N.lean_deg), C.lean)),
    headDeg: k(clamp(POSTURE_GAIN * (S.head_deg - N.head_deg), C.head)),
    idle: k(clamp(ri(idleR), C.idle)),
    shift: k(clamp(ri(r(S.sway_m, N.sway_m)), C.shift)),
    period: k(clamp(ri(r(N.sway_hz, S.sway_hz)), C.period)),
    idleLeanDeg: k(clamp(POSTURE_GAIN * (S.idle_lean_deg - N.idle_lean_deg), C.lean)),
    idleHeadDeg: k(clamp(POSTURE_GAIN * (S.idle_head_deg - N.idle_head_deg), C.head)),
  };
}

/** The decision's style: prompt words first; in 'script' mode the script's character / beat emotions when the prompt has none. */
export function resolveStyle100(decision: Pick<SequenceDecision, 'prompt' | 'plan'>, opts: Style100Options = {}): Style100Params | undefined {
  const fromPrompt = styleWeights(decision.prompt ?? '');
  if (Object.keys(fromPrompt).length) return style100ParamsOf(fromPrompt, 'prompt', opts);
  if (opts.mode !== 'script') return undefined;
  const sc = decision.plan?.script;
  if (!sc) return undefined;
  const words = [sc.character?.emotion, ...(sc.character?.adjectives ?? []), ...sc.beats.map((b) => b.emotion ?? '')].filter(Boolean).join(' ');
  const fromScript = styleWeights(words);
  return Object.keys(fromScript).length ? style100ParamsOf(fromScript, 'script', opts) : undefined;
}

/**
 * The default when neither CompileOptions.style100 nor the decision's `gaitStyle` is set (2026-12-20,
 * docs/gait-style.md): idle only, prompt words. Styled prompts idle with their measured style's strength, weight shift
 * and sway period; unstyled prompts, dances and anchored moves compile exactly as before.
 */
export const STYLE100_DEFAULT: Style100Options = { gait: false };

/**
 * Request field gaitStyle: absent / unknown -> undefined (the default, STYLE100_DEFAULT); 'off' / false -> false (no
 * style100 at all); 'idle' -> the default spelled out; 'style100' -> prompt words, gait + idle; 'style100-script' ->
 * also the script's emotions; an options object as is.
 */
export function parseGaitStyleRequest(v: unknown): Style100Options | false | undefined {
  if (v === 'off' || v === false) return false;
  if (v === 'idle') return { ...STYLE100_DEFAULT };
  if (v === 'style100') return {};
  if (v === 'style100-script') return { mode: 'script' };
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return { ...(o.mode === 'script' ? { mode: 'script' as const } : {}), ...(typeof o.gait === 'boolean' ? { gait: o.gait } : {}), ...(typeof o.idle === 'boolean' ? { idle: o.idle } : {}), ...(typeof o.posture === 'boolean' ? { posture: o.posture } : {}) };
  }
  return undefined;
}

/**
 * Idle strength with style100 on top of a base strength (the request's idle, e.g. Lively x1.5, or the default 1).
 * The product is capped at the larger of the base and IDLE_STRENGTH x the style100 idle clamp (1.6): Lively + a
 * styled prompt reaches x1.6, not x2.4, and style100 never lowers an explicit strength above that cap.
 */
export function styledIdleStrength(base: number, mult: number, idleDefault = 1): number {
  if (base <= 0) return base;
  const cap = Math.max(base, idleDefault * STYLE100_CLAMP.idle[1]);
  return Math.round(Math.min(base * mult, cap) * 1000) / 1000;
}
