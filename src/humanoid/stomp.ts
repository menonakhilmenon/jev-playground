// Stomps (docs/stomp.md): a beat whose words stomp / stamp a foot plays emphatic stomps on the spot, and a beat that
// stomps off / away (or a stepping beat under a prompt that does) walks with stomping steps.
//
// Before (audit 2026-12-23): "angry stomp and point" / "stomp your foot" were scripted as "stomps the right foot down
// hard" on a step_forward root with step_right_forward legs (or step legs on the spot): an ordinary walking step (no
// lift, no strike, heel first, 0.8 m/s at contact). The in-place leg cycle took a stomp only on 'march' / stand legs
// with a 'stay' root, and played it as a mild march (thigh ~52 deg, no hang, no impact, arms at rest), alternating feet
// for >= 2 s whatever the words asked ("stomps the right foot three times": 5-6 alternating lifts). "stomps off
// angrily" was the plain walk.
//
// A stomp (one per `periodMs`): the knee comes up fast (thigh ~70 deg from vertical, the foot flat under the knee),
// a brief hang, then the foot drives straight down flat (accelerating: fastest at the contact) onto the spot it left;
// on impact both knees give (~16 deg over a braced stance) so the pelvis drops ~3 cm, the trunk and head jolt forward
// a few degrees, the tense arms (fists low, elbows bent ~65 deg) jerk down; then the body recovers. The stomp count /
// feet come from the words ("three times", "once", "right, then left, then right", "the right foot", "both feet").
// A toddler / tantrum stomps faster, smaller, with the fists pumping down.
//
// Pure; browser-safe.
import type { Euler, JointName, Tempo } from './types.js';
import { leftArm, mirrorJoints } from './poses.js';
import { clampEuler, type JointPose } from './skeleton.js';

/** false = the old staging (env HUMANOID_STOMP=0): the leg cycle's mild 'stomp' march, a stomping step as a walk. */
export const STOMP_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_STOMP !== '0' };

const STOMP_RE = /\b(?:stomp(?:s|ed|ing|y)?|stamp(?:s|ed|ing)?)\b/;
/** Not a foot stomp: postage / rubber / time stamps, a stamp collection. */
const NOT_STOMP_RE = /\bstamp(?:s|ed|ing)? (?:a |the |an |his |her |their )?(?:letter|envelope|passport|document|form|paper|card|ticket|seal|ink)\w*|\b(?:rubber|time|postage|date)[- ]stamp\w*|\bstamp collect\w*|\bstomping ground/;
/** A stomp that travels: "stomps off / away / out / across the room", "a stomping walk", "storms off stomping". */
const WALK_RE = /\b(?:stomp|stamp)(?:s|ed|ing)?\s+(?:\w+ly\s+)?(?:off|away|out|around|about|across|over|along|forward|ahead|toward|towards|to|into|through|up to|back to|down the|past|upstairs|downstairs|home)\b|\b(?:stomp|stamp)(?:s|ed|ing)?\s+(?:\w+ )?(?:walk|steps?|strides?|gait|march)\b|\b(?:stomping|stamping|heavy|forceful|pounding) (?:\w+ )?(?:steps?|strides?|footfalls?|walk)\b|\b(?:walks?|strides?|storms?|marches|steps?)\b[^.;]{0,30}\b(?:stomp|stamp)\w*/;
/** A foot named as the stomp's own ("stomps the right foot", "stamps the left foot down"): a stomp on the spot. */
const FOOT_STOMP_RE = /\b(?:stomp|stamp)(?:s|ed|ing)?\s+(?:(?:his|her|their|your|my|the|a|one|both)\s+)?(?:(?:left|right|heavy|bare|little|tiny)\s+)?(?:foot|feet|heel)\b/;
const TODDLER_RE = /\btoddler\w*|\btantrum\w*|\b(?:little|small|young) (?:kid|child|boy|girl)\b|\b(?:kid|child|baby|brat)\b|\bspoil\w* (?:kid|child|brat)/;
const CONTINUE_RE = /\balternat\w*|\bboth feet\b|\bfeet\b|\beach foot\b|\bin turn\b|\brepeated\w*|\bover and over\b|\bagain and again\b|\bkeeps? (?:stomp|stamp)\w*|\bcontinu\w*|\bstomping\b|\bstamping\b|\bup and down\b|\ba (?:few|couple of)\b|\bseveral\b|\btimes\b/;
const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, couple: 2, few: 3, several: 4 };

/** The words name a foot stomp (not a postage stamp). */
export function namesStomp(text: string): boolean {
  const t = text.toLowerCase().replace(NOT_STOMP_RE, ' ');
  return STOMP_RE.test(t);
}

/** The words name a stomping walk ("stomps off angrily", "stomps away with four heavy steps"). */
export function namesStompWalk(text: string): boolean {
  const t = text.toLowerCase().replace(NOT_STOMP_RE, ' ');
  return WALK_RE.test(t) && !FOOT_STOMP_RE.test(t);
}

/** Legs a stomp on the spot replaces (kneel / sit / crouch / jump picks keep the pose path). */
const SPOT_LEGS = new Set(['stand', 'stand_wide', 'march', 'step_left_forward', 'step_right_forward', 'step_left_back', 'step_right_back', 'tiptoe', 'lunge_left', 'lunge_right', 'stomp']);
/** Roots a stomp on the spot replaces (the words do not travel). */
const SPOT_ROOTS = new Set(['stay', 'step_forward', 'step_back', 'step_left', 'step_right']);

/**
 * A beat that stomps on the spot: its own words name a stomp that does not travel, on standing / stepping legs (or a
 * custom legs pose), with a root that stays or takes a step ("stomps the right foot down hard" on step_forward).
 */
export function stompOnSpot(text: string, legs: string, root: string): boolean {
  if (!STOMP_STAGING.on || !namesStomp(text)) return false;
  if (!SPOT_ROOTS.has(root) || !(SPOT_LEGS.has(legs) || legs.startsWith('c_'))) return false;
  // a beat that stomps off / away walks (a stepping root), on the spot it still stomps
  return !(namesStompWalk(text) && root !== 'stay');
}

/** A stepping beat that walks with stomping steps: its words stomp off, or the prompt does and the beat walks forward. */
export function stompWalkOf(text: string, root: string, prompt?: string): boolean {
  if (!STOMP_STAGING.on || !root.startsWith('step_')) return false;
  if (namesStompWalk(text)) return true;
  return !!prompt && namesStompWalk(prompt) && root === 'step_forward' && !namesStomp(text) && /\bsteps?\b|\bwalk\w*|\bstrides?\b|\bheads? (?:off|away|out)\b|\bleav\w*|\bgoes\b|\bmarch\w*/.test(text.toLowerCase());
}

export interface StompSpec {
  /** Stomps the words name (undefined = not named: the script's count, else the default). */
  reps?: number;
  /** The feet in order (cycled when the count is longer). */
  sides: ('l' | 'r')[];
  /** Nothing repeats (no count, no feet / stomping / repeated words; not a tantrum), or a final stomp: one stomp unless the script counts. */
  single: boolean;
  toddler: boolean;
}

/** Stomp count / feet / style from a beat's words (`prompt` for the style). */
export function stompSpec(text: string, prompt?: string): StompSpec {
  const t = text.toLowerCase();
  const toddler = TODDLER_RE.test(t) || (!!prompt && TODDLER_RE.test(prompt.toLowerCase()));
  // a count: "three times", "4 heavy stomps", "twice", "once"
  let reps: number | undefined;
  const m = t.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|a couple of|a few|several)\s+(?:(?:more|quick|hard|heavy|loud|sharp|angry|forceful|firm|big|little|small|stomping|stamping|alternating)\s+){0,2}(?:times|stomps?|stamps?|beats|impacts|hits)\b/);
  if (m) {
    const w = m[1].replace(/^a (couple|few) ?(?:of)?$/, '$1');
    reps = /^\d+$/.test(w) ? Number(w) : NUM[w];
  } else if (/\btwice\b/.test(t)) reps = 2;
  else if (/\bonce\b|\ba single\b|\bone (?:hard |heavy |big |loud |angry |sharp )?(?:stomp|stamp)\b/.test(t)) reps = 1;
  // the feet in order ("the right foot, then the left, then the right again")
  const order = [...t.matchAll(/\b(left|right)\b/g)].map((x) => (x[1] === 'left' ? 'l' as const : 'r' as const));
  const seq = order.length >= 2 && order.some((s, i) => i > 0 && s !== order[i - 1]) ? order : undefined;
  const cont = CONTINUE_RE.test(t);
  const one = order.length === 1 ? order[0] : undefined;
  const sides: ('l' | 'r')[] = seq ?? (one && !/\balternat\w*|\bboth feet\b|\beach foot\b|\bin turn\b/.test(t) ? [one] : one === 'l' ? ['l', 'r'] : ['r', 'l']);
  // (a sequence: its feet once each, or repeated "twice" / "N times"; "N stomps" counts the stomps)
  if (seq) reps = m && !/times$/.test(m[0]) ? reps : (reps && reps > 1 ? reps : 1) * seq.length;
  const single = !seq && reps === undefined && (/\b(?:a|one|the) (?:\w+ ){0,2}(?:final|last|single|closing) (?:stomp|stamp)\b/.test(t) || (!cont && !toddler));
  return { ...(reps ? { reps: Math.max(1, Math.min(12, reps)) } : {}), sides, single, toddler };
}

/** Per-stomp period (ms) before the tempo factor: adult / toddler. */
export const STOMP_PERIOD = { adult: 800, toddler: 500 } as const;
const TEMPO_K: Record<string, number> = { snappy: 0.92, normal: 1, slow: 1.2 };
export const stompPeriod = (toddler: boolean, tempo: Tempo | string) => Math.round((toddler ? STOMP_PERIOD.toddler : STOMP_PERIOD.adult) * (TEMPO_K[tempo] ?? 1));
/** Stomps without a count: continuous stomping (both feet / "stomping"), and the most a beat plays. */
export const STOMP_DEFAULT = { adult: 4, toddler: 6 } as const;
export const STOMP_MAX = 12;

/** The stomps a beat plays: the words' count, else the script's cycles, else one (a single foot named), else the default. */
export function stompReps(s: StompSpec, cycles?: number): number {
  const n = s.reps ?? (cycles !== undefined && cycles > 0 && !s.single ? Math.round(cycles) : s.single ? 1 : s.toddler ? STOMP_DEFAULT.toddler : STOMP_DEFAULT.adult);
  return Math.max(1, Math.min(STOMP_MAX, n));
}

// ---------- shape ----------
interface Shape { hip: number; knee: number; brace: number; dip: number; trunk: number; neck: number }
/** Peak hip flexion / knee flexion, the braced stance's knee bend, the impact knee give, trunk and neck jolts (deg). */
export const STOMP_SHAPE: Record<'adult' | 'toddler', Shape> = {
  adult: { hip: 62, knee: 92, brace: 18, dip: 17, trunk: 5, neck: 6 },
  toddler: { hip: 52, knee: 80, brace: 14, dip: 15, trunk: 4, neck: 6 },
};
/** Phase marks (share of a stomp's period): the knee is up, the hang ends, the foot strikes. */
export const STOMP_PHASE = { up: 0.28, hang: 0.38, strike: 0.52 } as const;
/** Impact: the give reaches its depth this long after contact (ms), and is gone by the period's end. */
const DIP_IN_MS = 55;
/** Hip share of a knee bend that keeps the ankle under the hip (legcycle ABSORB_HIP). */
const ABSORB_HIP = 0.488;

type Dir = [number, number, number];
const rot = (v: Dir, a: number): Dir => {
  const r = (a * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [v[0], v[1] * c + v[2] * s, -v[1] * s + v[2] * c];
};
/** Tense arm (left; chest-frame directions): fists low by the hips, the elbow bent ~65 deg; `a` raises (+) / drives down (-) the forearm (deg). */
function tenseArm(side: 'l' | 'r', toddler: boolean, a: number, up: number): Partial<Record<JointName, Euler>> {
  const upper: Dir = toddler ? [0.24, -1, 0.06] : [0.2, -1, -0.12];
  const fore: Dir = toddler ? [0.14, -1, 0.34] : [0.1, -0.55, 0.85];
  const j = leftArm(rot(upper, up), rot(fore, a + up));
  return side === 'l' ? j : mirrorJoints(j);
}

const ss = (x: number) => { const u = Math.max(0, Math.min(1, x)); return u * u * (3 - 2 * u); };

export interface StompCycle { periodMs: number; reps: number; sides: ('l' | 'r')[]; toddler: boolean; arms: ('l' | 'r')[] }
const sideOf = (c: StompCycle, k: number) => c.sides[k % c.sides.length];

/** The stomps' resting state: the driven arms tense. (The legs are the beat's standing legs.) */
export function stompBase(c: StompCycle, joints: JointPose): JointPose {
  const out = { ...joints };
  for (const s of c.arms) Object.assign(out, tenseArm(s, c.toddler, 0, 0));
  return out;
}

/** Lift amount (0..1) of a stomp at phase u: fast rise (ease out), hang, accelerating strike. */
export function stompLift(u: number): number {
  const P = STOMP_PHASE;
  if (u <= 0 || u >= P.strike) return 0;
  if (u < P.up) { const v = u / P.up; return 1 - (1 - v) * (1 - v); }
  if (u < P.hang) return 1 + 0.04 * Math.sin((Math.PI * (u - P.up)) / (P.hang - P.up));
  const v = (u - P.hang) / (P.strike - P.hang);
  return 1 - Math.pow(v, 1.7);
}

/** Impact give (0..1) `dt` ms after a contact, over `restMs` (fast in, smooth out). */
function impact(dt: number, restMs: number): number {
  if (dt <= 0 || dt >= restMs) return 0;
  if (dt < DIP_IN_MS) return Math.sin((Math.PI / 2) * (dt / DIP_IN_MS));
  return 1 - ss((dt - DIP_IN_MS) / (restMs - DIP_IN_MS));
}

/** The stomps at `tMs` into the hold (a hold of reps * periodMs): joints = `base` with the stomp applied. */
export function stompAt(c: StompCycle, base: JointPose, tMs: number): JointPose {
  const out = { ...base };
  const S = STOMP_SHAPE[c.toddler ? 'toddler' : 'adult'];
  const P = c.periodMs, D = c.reps * P;
  const k = Math.max(0, Math.min(c.reps - 1, Math.floor(tMs / P)));
  const u = (tMs - k * P) / P;
  const sd = sideOf(c, k);
  const x = stompLift(u);
  // impact of this stomp (and the tail of the previous one's)
  const restMs = (1 - STOMP_PHASE.strike) * P * 0.95;
  const d = Math.max(impact(tMs - (k * P + STOMP_PHASE.strike * P), restMs), k > 0 ? impact(tMs - ((k - 1) * P + STOMP_PHASE.strike * P), restMs) : 0);
  // the braced stance: in over the first lift, out after the last impact
  const brace = ss(tMs / (0.3 * P)) * ss((D - tMs) / (0.35 * P));
  for (const s of ['l', 'r'] as const) {
    const hip = base[`${s}_hip`], knee = base[`${s}_knee`], ankle = base[`${s}_ankle`];
    // stance / landing give: knee bend with the hip share that keeps the ankle under the hip, the foot flat
    const g = brace * S.brace + d * S.dip;
    let hipF = g * ABSORB_HIP, kneeF = g;
    if (s === sd && x > 0) {
      // the stomping leg: the knee leads the hip off the floor (the foot rises straight up), the foot flat under the knee
      const ratio = 2 - (2 - S.knee / S.hip) * x;
      hipF += S.hip * x;
      kneeF += Math.min(S.knee + 10, S.hip * x * ratio);
    }
    out[`${s}_hip`] = clampEuler(`${s}_hip`, [hip[0] - hipF, hip[1], hip[2]]);
    out[`${s}_knee`] = clampEuler(`${s}_knee`, [knee[0] + kneeF, knee[1], knee[2]]);
    out[`${s}_ankle`] = clampEuler(`${s}_ankle`, [ankle[0] + hipF - kneeF, ankle[1], ankle[2]]);
  }
  // the trunk and head jolt forward / down on impact; the trunk sets a little forward over the stance
  const tr = d * S.trunk + brace * 2;
  out.spine = clampEuler('spine', [base.spine[0] + 0.55 * tr, base.spine[1], base.spine[2]]);
  out.chest = clampEuler('chest', [base.chest[0] + 0.45 * tr, base.chest[1], base.chest[2]]);
  out.neck = clampEuler('neck', [base.neck[0] + d * S.neck, base.neck[1], base.neck[2]]);
  // tense arms: the fists come up a little with the knee and drive down on the strike
  if (c.arms.length) {
    const a = (c.toddler ? 22 : 12) * x - (c.toddler ? 18 : 14) * d;
    const up = c.toddler ? 10 * x - 6 * d : 0;
    for (const s of c.arms) Object.assign(out, tenseArm(s, c.toddler, a, up));
  }
  return out;
}

/** Lift windows (ms from the hold start) of the stomping feet, for the lively stance's foot hand-off. */
export function stompSwings(c: StompCycle): { foot: 'l' | 'r'; t0: number; t1: number }[] {
  return Array.from({ length: c.reps }, (_, k) => ({ foot: sideOf(c, k), t0: k * c.periodMs, t1: k * c.periodMs + STOMP_PHASE.strike * c.periodMs }));
}

// ---------- stomping walk ----------
/** A stomping walk's step time (ms, before the tempo factor), stride (m) and gait options (gait.ts StompGait). */
export const STOMP_WALK = { stepMs: 660, stride: 0.56, gait: { liftM: 0.2, dipM: 0.03, joltDeg: 4, recoverMs: 300 }, armScale: 0.5 } as const;
export const stompWalkStepMs = (tempo: Tempo | string) => Math.round(STOMP_WALK.stepMs * (TEMPO_K[tempo] ?? 1));

/** Tense arms (fists low, elbows bent) on the given sides: a stomping walk's resting arms. */
export function tenseArms(joints: JointPose, sides: ('l' | 'r')[], toddler = false): JointPose {
  const out = { ...joints };
  for (const s of sides) Object.assign(out, tenseArm(s, toddler, 0, 0));
  return out;
}
