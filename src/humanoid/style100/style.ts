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
  /** true = walking and standing posture; 'walk' = while walking only (the standing pose keeps the writer's posture). */
  posture?: boolean | 'walk';
  /** Gait parts (default all on): step time, step length, pelvis bounce, arm swing (ablations, docs/gait-style.md). */
  parts?: { time?: boolean; stride?: boolean; bounce?: boolean; arm?: boolean };
  /**
   * Arm swing: 'ratio' (style / 100STYLE Neutral, clamped [0.3, 2.2]: the 2026-12-19 setting), 'sqrt' (that ratio
   * square-rooted, clamped to ARM_SQRT_CLAMP) or 'abs' (the style's measured amplitude against the engine's own
   * swing, ENGINE_ARM_DEG; it shrinks every mapped style but Elated), or 'over' (that absolute ratio floored at x1: the
   * swing grows only for styles that swing more than the engine already does).
   */
  armMode?: 'ratio' | 'sqrt' | 'abs' | 'over';
  /**
   * Exponent on the gait ratios (step time, step length, bounce, and arm swing in 'ratio' mode) before clamping:
   * 1 = as measured (default), 0.5 = half their log size (one performer's extremes read as exaggerated on our rig).
   */
  gaitExp?: number;
  /** Gait ratios only enlarge: step length, bounce and arm swing are floored at x1 (the shrinking ones lose naturalness). */
  gaitUpOnly?: boolean;
  /** Gait ratios within this of x1 (after gaitExp) are dropped to x1: too small to read as a style (default 0). */
  gaitDeadband?: number;
  /**
   * A styled walk is never faster than the engine's own snappy tempo (or the unstyled walk, if that is faster): quick,
   * long styled steps on a snappy tempo swing the feet past the smoothness check's 5 m/s. The step-length ratio shrinks
   * and the step-time ratio grows by the same factor.
   */
  speedCap?: boolean;
  /** Step time only lengthens (floored at x1): styled walks may slow their cadence, never quicken it. */
  slowOnly?: boolean;
  /** Bounce: 'keep' scales the pelvis oscillation about the engine's mean drop; 'scale' (default) the whole drop. */
  bobMean?: 'keep' | 'scale';
  /**
   * With posture on: 'add' (default) adds half the measured lean / head-pitch deltas on top of the pose; 'fill' takes
   * the full deltas as a target and adds only what the pose (hips + spine + chest, neck + head pitch) lacks, so a
   * character the writer already slumped is not bent further.
   */
  postureMode?: 'add' | 'fill';
  /** With posture on: lower the pelvis for crouched styles (default on; false = lean and head pitch only). */
  crouch?: boolean;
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
  /** Walk crouch (m of extra pelvis drop, posture layer): the style's pelvis height below what its step length predicts, against Neutral. */
  crouchM?: number;
  /** Posture deltas are targets (fill up to them) rather than offsets. */
  postureFill?: true;
  /** Cap the styled walking speed (compile.ts, styledGait). */
  speedCap?: true;
  /** How the bounce multiplier applies (gait.ts GaitInput.bobMean); absent = 'scale'. */
  bobMean?: 'keep';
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
/** The engine's walk_normal arm swing measured like the 100STYLE takes (upper-arm sagittal p2p, data/style100/stats.json). */
export const ENGINE_ARM_DEG = 35;
/** Bounds of the walk crouch (m). */
export const CROUCH_CLAMP = [0, 0.06] as const;
/**
 * Walk pelvis height against walking speed over the 100STYLE walks (least squares; faster walks lower the pelvis, which
 * the engine's gait already does from its own stride and timing): crouch = the part of a style's pelvis drop the fit
 * does not explain. Against speed, not step length: on step length the fast styles (Rushed) read as crouched.
 */
const speedOf = (x: Style100Stats) => (2 * x.step_m) / x.cycle_s;
const HIP_FIT = (() => {
  const xs = Object.values(STYLE100).filter((x) => Number.isFinite(x.hip_h_m) && Number.isFinite(speedOf(x)));
  const mx = xs.reduce((a, x) => a + speedOf(x), 0) / xs.length, my = xs.reduce((a, x) => a + x.hip_h_m, 0) / xs.length;
  const b = xs.reduce((a, x) => a + (speedOf(x) - mx) * (x.hip_h_m - my), 0) / xs.reduce((a, x) => a + (speedOf(x) - mx) ** 2, 0);
  return { a: my - b * mx, b };
})();
const hipResidual = (x: Style100Stats) => x.hip_h_m - (HIP_FIT.a + HIP_FIT.b * speedOf(x));
/** Bounds of the square-rooted arm ratio (armMode 'sqrt'). */
export const ARM_SQRT_CLAMP = [0.5, 1.4] as const;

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
    lean_deg: lin((x) => x.lean_deg), head_deg: lin((x) => x.head_deg), hip_h_m: lin(hipResidual), knee_deg: lin((x) => x.knee_deg),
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
  const P = { time: true, stride: true, bounce: true, arm: true, ...opts.parts };
  const fill = !!opts.posture && opts.postureMode === 'fill';
  const idlePosture = opts.posture !== 'walk';
  const pg = fill ? 1 : POSTURE_GAIN;
  const ge = opts.gaitExp ?? 1;
  const db = opts.gaitDeadband ?? 0;
  const g = (x: number) => { const y = ge === 1 ? x : x ** ge; return Math.abs(y - 1) < db ? 1 : y; };
  const up = (x: number) => (opts.gaitUpOnly ? Math.max(1, x) : x);
  const armR = up(g(r(S.arm_deg, N.arm_deg)));
  const arm = opts.armMode === 'over' ? clamp(Math.max(1, S.arm_deg / ENGINE_ARM_DEG), C.arm) : opts.armMode === 'abs' ? clamp(S.arm_deg / ENGINE_ARM_DEG, C.arm) : opts.armMode === 'sqrt' ? clamp(Math.sqrt(armR), ARM_SQRT_CLAMP) : clamp(armR, C.arm);
  const stepTime = P.time ? clamp(opts.slowOnly ? Math.max(1, g(r(S.cycle_s, N.cycle_s))) : g(r(S.cycle_s, N.cycle_s)), C.stepTime) : 1;
  const stride = P.stride ? clamp(up(g(r(S.step_m, N.step_m))), C.stride) : 1;
  return {
    styles, source, layers: { gait: opts.gait ?? true, idle: opts.idle ?? true, posture: !!opts.posture },
    stepTime: k(stepTime),
    stride: k(stride),
    bounce: P.bounce ? k(clamp(up(g(r(S.bounce_m, N.bounce_m))), C.bounce)) : 1,
    arm: P.arm ? k(arm) : 1,
    leanDeg: k(clamp(pg * (S.lean_deg - N.lean_deg), C.lean)),
    headDeg: k(clamp(pg * (S.head_deg - N.head_deg), C.head)),
    ...(opts.bobMean === 'keep' ? { bobMean: 'keep' as const } : {}),
    ...(opts.speedCap ? { speedCap: true as const } : {}),
    ...(fill ? { postureFill: true as const } : {}),
    // (S.hip_h_m is the blended residual; present only with posture on, so other clips keep their ids)
    ...(opts.posture && opts.crouch !== false && hipResidual(N) - S.hip_h_m > 0.0005 ? { crouchM: k(clamp(hipResidual(N) - S.hip_h_m, CROUCH_CLAMP)) } : {}),
    idle: k(clamp(ri(idleR), C.idle)),
    shift: k(clamp(ri(r(S.sway_m, N.sway_m)), C.shift)),
    period: k(clamp(ri(r(N.sway_hz, S.sway_hz)), C.period)),
    idleLeanDeg: idlePosture ? k(clamp(pg * (S.idle_lean_deg - N.idle_lean_deg), C.lean)) : 0,
    idleHeadDeg: idlePosture ? k(clamp(pg * (S.idle_head_deg - N.idle_head_deg), C.head)) : 0,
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
 * The styled walk of 2026-12-20 (docs/gait-style.md, "Styled walk v2"), opt-in: the 2026-12-19 gait lost astra
 * naturalness on every part. Here the gait ratios are square-rooted, those within 5 % of x1 dropped, and only the
 * enlarging ones kept (step length, bounce; step time either way: tired and old walks slow down); the bounce scales about
 * the engine's mean pelvis drop; the arm swing grows only for styles that swing more than the engine already does;
 * the walk is never faster than the snappy tempo; posture while walking only, as a target the writer's pose may already
 * meet, with a crouch for crouched styles (sneaking). Idle as in the default.
 */
export const STYLE100_GAIT: Style100Options = { gaitExp: 0.5, gaitDeadband: 0.05, gaitUpOnly: true, bobMean: 'keep', armMode: 'over', speedCap: true, posture: 'walk', postureMode: 'fill' };

/**
 * Request field gaitStyle: absent / unknown -> undefined (the default, STYLE100_DEFAULT); 'off' / false -> false (no
 * style100 at all); 'idle' -> the default spelled out; 'gait' -> STYLE100_GAIT (the styled walk v2, + idle);
 * 'style100' -> prompt words, the 2026-12-19 gait + idle; 'style100-script' ->
 * also the script's emotions; an options object as is.
 */
export function parseGaitStyleRequest(v: unknown): Style100Options | false | undefined {
  if (v === 'off' || v === false) return false;
  if (v === 'idle') return { ...STYLE100_DEFAULT };
  if (v === 'gait') return { ...STYLE100_GAIT };
  if (v === 'style100') return {};
  if (v === 'style100-script') return { mode: 'script' };
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return { ...(o.mode === 'script' ? { mode: 'script' as const } : {}), ...(typeof o.gait === 'boolean' ? { gait: o.gait } : {}), ...(typeof o.idle === 'boolean' ? { idle: o.idle } : {}), ...(typeof o.posture === 'boolean' || o.posture === 'walk' ? { posture: o.posture } : {}) };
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
