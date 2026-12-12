// System 0 side of the personality pass: deterministic, clamped pose and timing styling used by compile.ts when a
// SequenceDecision carries a PersonalityProfile. Browser-safe, pure.
//
//   stylePose     posture offset layered under every pose (rest included); head/spine deltas from rest scaled by
//                 exaggeration, arm deltas by gesture size; the wave's height follows gesture size (small: hand at
//                 the shoulder, medium: a little above, large: today's high wave); asymmetry: in a twinned beat the
//                 secondary arm does a smaller version; per-character variation (seeded): a head-cock bias, wrist
//                 breaks and soft elbows on gesture arms.
//   walkSwing     arm counter-swing cycles while the legs march (size x energy), instead of frozen swing poses.
//   addArcs       per key segment, an Euler offset on the shoulders (outward/forward bow of the wrist path) and a
//                 small neck dip on big head turns, sampled as offset * sin(pi * eased progress): 0 at both keys,
//                 so key poses (and their checks) are unchanged; dropped per arm if the bowed mid pose intrudes.
//   scheduleEvents  flourish events at each beat's arrival (the decision model's per-beat accent, amplitude =
//                 its probability) and idle mannerisms in quiet windows (seeded times), see events.ts.
import { Quaternion } from 'three';
import { BODY_PARTS, JOINTS, type BodyPart, type Euler, type Flourish, type JointName } from '../types.js';
import { clampEuler, eulerToQuat, fk, quatToEuler, type JointPose } from '../skeleton.js';
import { getPose, leftArm, mirrorJoints, PART_JOINTS, type PoseCycle } from '../poses.js';
import type { StyleParams } from './profile.js';
import type { StyleEvent, StyleEventKind } from './events.js';

/**
 * Personality layers System 0 applies (all on). Exposed for ablations (scripts/quality-scorecard.ts --layers-off);
 * not a product setting.
 */
export const PERSONALITY_LAYERS = {
  pose: true, posture: true, amplitude: true, wave: true, variation: true, cock: true, tempo: true, overshoot: true, anticipation: true, swing: true, arcs: true, lag: true, idle: true, events: true, tail: true,
};
export type PersonalityLayer = keyof typeof PERSONALITY_LAYERS;

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r1 = (x: number) => Math.round(x * 10) / 10 + 0;
const qa = new Quaternion();
const qb = new Quaternion();

/** Slerp from `a` toward `b` by t (t > 1 extrapolates). */
function slerpE(a: Euler, b: Euler, t: number): Euler {
  eulerToQuat(a, qa);
  eulerToQuat(b, qb);
  if (qa.dot(qb) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w);
  if (t >= 0 && t <= 1) return quatToEuler(qa.clone().slerp(qb, t));
  // extrapolate: a * (a^-1 b)^t
  const d = qa.clone().invert().multiply(qb).normalize();
  const ang = 2 * Math.acos(Math.min(1, Math.abs(d.w)));
  if (ang < 1e-6) return [...b] as Euler;
  const s = Math.sin(ang / 2);
  const axis = [d.x / s, d.y / s, d.z / s];
  const h = (ang * t) / 2;
  const p = new Quaternion(axis[0] * Math.sin(h), axis[1] * Math.sin(h), axis[2] * Math.sin(h), Math.cos(h));
  return quatToEuler(qa.clone().multiply(p));
}

// ---------- wave height variants (left arm; right mirrored) ----------
/** small: hand at about shoulder height, upper arm down and out (shy, tired, reserved waves; real waves span -0.10..+0.48 m). */
const WAVE_SMALL = leftArm([0.45, -0.75, 0.35], [0.05, 1, 0.15]);
const WAVE_LARGE = getPose('left_arm', 'wave')!.joints;
const WAVE_VARIANTS: Record<'l' | 'r', Partial<Record<JointName, Euler>>[]> = {
  // small = the shoulder-height wave; medium and large = the library's raised wave (large adds arm amplitude). A lowered
  // medium wave read as less decisive to the pairwise judge (docs/personality.md); a 50/50 small/medium lands between.
  l: [WAVE_SMALL, WAVE_LARGE, WAVE_LARGE],
  r: [mirrorJoints(WAVE_SMALL), mirrorJoints(WAVE_LARGE), mirrorJoints(WAVE_LARGE)],
};

/** Wave arm joints for gesture size s in [0, 2]. */
export function waveForSize(side: 'l' | 'r', s: number): Partial<Record<JointName, Euler>> {
  const v = WAVE_VARIANTS[side];
  const k = Math.max(0, Math.min(2, s));
  const [a, b, t] = k <= 1 ? [v[0], v[1], k] : [v[1], v[2], k - 1];
  const out: Partial<Record<JointName, Euler>> = {};
  for (const j of Object.keys(a) as JointName[]) out[j] = slerpE(a[j]!, b[j]!, t);
  return out;
}

export interface StyleContext {
  /** Effective pose name per part for this key (DEFAULT_POSE names for rest). */
  poses: Record<BodyPart, string>;
  /** Library rest joints (unstyled), the reference for amplitude scaling. */
  rest: JointPose;
  /** The arm that leads (dominant) in this beat, used for asymmetry; null = no hand gesture. */
  dominant: 'l' | 'r' | null;
}

const HEAD_SPINE: JointName[] = ['neck', 'head', 'spine', 'chest'];
const ARM: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };

/** Per-character constant variation (seeded): head-cock side/amount and a wrist-break pattern. */
export function characterTraits(style: StyleParams): { headSide: 1 | -1; headCock: number; wrist: Record<'l' | 'r', Euler>; secondary: 'l' | 'r' } {
  const rnd = mulberry32(style.seed);
  const headSide = rnd() < 0.5 ? 1 : -1;
  const headCock = r1((2.5 + 3 * rnd()) * style.asym);
  const w = () => [r1((rnd() - 0.3) * 14 * style.bodyAmp), 0, r1((rnd() - 0.5) * 10 * style.bodyAmp)] as Euler;
  return { headSide, headCock, wrist: { l: w(), r: w() }, secondary: rnd() < 0.5 ? 'l' : 'r' };
}

/**
 * Style one composed pose. Order: wave variant -> amplitude scaling from rest -> asymmetry -> variation -> posture;
 * every joint clamped. Legs are never scaled (grounding/balance); only the posture's small trunk offsets touch the
 * trunk of a seated/kneeling pose too.
 */
export function stylePose(joints: JointPose, style: StyleParams, ctx: StyleContext): JointPose {
  const out = { ...joints };
  const tr = characterTraits(style);
  const armName = (s: 'l' | 'r') => ctx.poses[s === 'l' ? 'left_arm' : 'right_arm'];
  const L = PERSONALITY_LAYERS;
  if (L.wave) for (const s of ['l', 'r'] as const) if (armName(s) === 'wave') Object.assign(out, waveForSize(s, style.size));
  // amplitude
  if (L.amplitude) for (const j of HEAD_SPINE) out[j] = slerpE(ctx.rest[j], out[j], style.bodyAmp);
  const twinned = armName('l') !== 'rest' && armName('l') === armName('r');
  const secondary = ctx.dominant === 'l' ? 'r' : ctx.dominant === 'r' ? 'l' : tr.secondary;
  for (const s of ['l', 'r'] as const) {
    if (armName(s) === 'rest') continue;
    const amp = (L.amplitude ? style.armAmp : 1) * (twinned && s === secondary ? 1 - 0.15 * style.asym : 1);
    for (const j of ARM[s]) out[j] = slerpE(ctx.rest[j], out[j], amp);
    // variation: wrist break + soft elbow on gesture arms
    if (!L.variation) continue;
    const w = tr.wrist[s];
    out[`${s}_wrist`] = [out[`${s}_wrist`][0] + w[0], out[`${s}_wrist`][1], out[`${s}_wrist`][2] + w[2]];
    const el = out[`${s}_elbow`];
    if (el[0] > -12) out[`${s}_elbow`] = [el[0] - 6 * style.bodyAmp, el[1], el[2]];
  }
  // head cock (character trait), then posture
  if (L.cock) {
    out.neck = [out.neck[0], out.neck[1], out.neck[2] - 0.4 * tr.headSide * tr.headCock];
    out.head = [out.head[0], out.head[1], out.head[2] - 0.6 * tr.headSide * tr.headCock];
  }
  if (L.posture) for (const [j, d] of Object.entries(style.posture) as [JointName, Euler][]) {
    // do not stack: a head/neck pitch offset fades out when the pose already pitches that joint the same way
    // (look_down + a slumped posture would otherwise put the chin on the chest)
    const k = (j === 'neck' || j === 'head') && Math.sign(d[0]) === Math.sign(out[j][0]) ? Math.max(0, 1 - Math.abs(out[j][0]) / 20) : 1;
    out[j] = [out[j][0] + d[0] * k, out[j][1] + d[1], out[j][2] + d[2]];
  }
  for (const j of JOINTS) out[j] = clampEuler(j, out[j]);
  return out;
}

// ---------- walk arm swing ----------
/** Arm poses replaced by a counter-swing while the legs march. */
export const SWING_ARM_POSES = new Set(['rest', 'swing_forward', 'swing_back']);

/** Shoulder counter-swing cycles in phase with the march (period = the march's), amplitude from size and energy. */
export function walkSwing(style: StyleParams, march: PoseCycle[], arms: ('l' | 'r')[]): PoseCycle[] {
  const p = march.find((c) => c.joint === 'l_hip');
  if (!p || !arms.length) return [];
  const amp = r1(14 * style.armAmp * Math.min(1.2, style.energy) * style.bodyAmp);
  const out: PoseCycle[] = [];
  // left knee up at the march's phase 0.25 peak: the right arm swings forward (shoulder flexion = -x), left back
  for (const s of arms) {
    out.push({ joint: `${s}_shoulder`, axis: 0, amplitude: s === 'l' ? amp : -amp, periodMs: p.periodMs, phase: 0.25 });
    out.push({ joint: `${s}_elbow`, axis: 0, amplitude: -r1(amp * 0.5), periodMs: p.periodMs, phase: 0.25, shape: 'half' });
  }
  return out;
}

// ---------- arcs ----------
export interface ArcKey { tMs: number; joints: JointPose; kind: string; role?: string; arc?: Partial<Record<JointName, Euler>> }

const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };

/**
 * Add arc offsets to key segments that move an arm by more than 15 cm (wrist, body frame) or turn the head by more
 * than 12 degrees. `intrusion(joints, side)` is compile.ts armIntrusion: an arm's arc is dropped when the bowed mid
 * pose would intrude deeper than the straight one. Mutates keys.
 */
export function addArcs(keys: ArcKey[], style: StyleParams, intrusion: (j: JointPose, side: 'l' | 'r') => number, blend: (a: JointPose, b: JointPose, t: number) => JointPose): void {
  if (!(style.arcs > 0)) return;
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i], b = keys[i + 1];
    if (b.tMs - a.tMs < 150 || b.role === 'cycle' || a.role === 'cycle' || b.role === 'gait' || b.role === 'clear' || a.role === 'clear') continue;
    const wa = fk(a.joints, ZERO), wb = fk(b.joints, ZERO);
    const arc: Partial<Record<JointName, Euler>> = {};
    const mid = blend(a.joints, b.joints, 0.5);
    for (const s of ['l', 'r'] as const) {
      const w = `${s}_wrist` as const;
      const d = Math.hypot(wa[w][0] - wb[w][0], wa[w][1] - wb[w][1], wa[w][2] - wb[w][2]);
      if (d < 0.15) continue;
      const k = style.arcs * Math.min(1, d / 0.5);
      const sh = `${s}_shoulder` as const;
      // bow the path further the way it already curves (or outward/up when it is straight): of the candidate
      // shoulder offsets, keep the one that moves the mid wrist farthest from the chord's midpoint without intruding
      const cm = [0, 1, 2].map((i) => (wa[w][i] + wb[w][i]) / 2);
      const bowOf = (j: JointPose) => { const p = fk(j, ZERO)[w]; return Math.hypot(p[0] - cm[0], p[1] - cm[1], p[2] - cm[2]); };
      const base = bowOf(mid);
      const lim = Math.max(0.01, intrusion(mid, s) + 0.005);
      let best: { off: Euler; bow: number } | undefined;
      for (const [x, z] of [[-6, 10], [6, 10], [-8, 0], [8, 0], [-6, -6]]) {
        const off: Euler = [r1(x * k), 0, r1((s === 'l' ? z : -z) * k)];
        const bowed = { ...mid, [sh]: clampEuler(sh, [mid[sh][0] + off[0], mid[sh][1], mid[sh][2] + off[2]]) };
        if (intrusion(bowed, s) > lim) continue;
        const bw = bowOf(bowed);
        if (bw > base + 0.01 && (!best || bw > best.bow)) best = { off, bow: bw };
      }
      if (best) arc[sh] = best.off;
    }
    eulerToQuat(a.joints.head, qa);
    eulerToQuat(b.joints.head, qb);
    const turn = (2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb)))) * 180) / Math.PI;
    if (turn > 12) arc.neck = [r1(3 * style.arcs * Math.min(1, turn / 30)), 0, 0];
    if (Object.keys(arc).length) a.arc = arc;
  }
}

// ---------- events ----------
export interface BeatTiming { beatIndex: number; arriveMs: number; holdMs: number; flourish?: { kind: Flourish; p: number }; hand: 'l' | 'r' | null }

const FLOURISH_DUR: Record<Exclude<Flourish, 'none'>, [number, number]> = {
  head_tilt: [700, 1400], shrug: [550, 750], hand_flick: [380, 450], bounce: [520, 650], lean_in: [700, 1400],
};
const MANNERISM_DUR: Record<string, number> = { fidget: 1100, head_tilt: 1500, weight_shift: 1900, hand_on_hip: 2300, shrug: 700 };

/**
 * Flourishes at each beat's arrival (amplitude = the decision model's probability for that flourish, x exaggeration;
 * picks under 0.35 are skipped) and idle mannerisms in quiet windows (spans >= 900 ms where the keys do not change),
 * seeded by the profile. At most 3 mannerism events per clip.
 */
export function scheduleEvents(style: StyleParams, beats: BeatTiming[], quiet: [number, number][]): StyleEvent[] {
  const rnd = mulberry32(style.seed ^ 0x9e3779b9);
  const tr = characterTraits(style);
  const out: StyleEvent[] = [];
  for (const b of beats) {
    const f = b.flourish;
    if (!f || f.kind === 'none' || f.p < 0.35) continue;
    const [lo, hi] = FLOURISH_DUR[f.kind];
    const dur = Math.round(Math.max(lo, Math.min(hi, b.holdMs + 250)));
    const side: 1 | -1 = f.kind === 'hand_flick' ? (b.hand === 'l' ? 1 : b.hand === 'r' ? -1 : tr.secondary === 'l' ? -1 : 1) : tr.headSide;
    const start = Math.round(b.arriveMs - (f.kind === 'hand_flick' || f.kind === 'bounce' ? 60 : 120));
    out.push({ kind: f.kind as StyleEventKind, tMs: start, durMs: dur, amp: Math.round(Math.min(1, f.p) * style.bodyAmp * 100) / 100, side, source: 'flourish' });
  }
  if (style.mannerisms.length) {
    let n = 0;
    let which = Math.floor(rnd() * style.mannerisms.length);
    for (const [s, e] of quiet) {
      let t = s + 150;
      while (n < 3) {
        const kind = style.mannerisms[which % style.mannerisms.length];
        const nominal = MANNERISM_DUR[kind] ?? 1200;
        const dur = kind === 'shrug' ? nominal : Math.min(nominal, Math.round(e - 100 - t));
        if (dur < (kind === 'shrug' ? nominal : 650) || t + dur > e - 100) break;
        // expected one event per 1 / rate seconds of quiet time; the first in a window comes early
        if (rnd() < Math.min(1, style.mannerismRate * ((e - t) / 1000))) {
          const side: 1 | -1 = kind === 'head_tilt' || kind === 'shrug' ? tr.headSide : tr.secondary === 'l' ? 1 : -1;
          out.push({ kind: kind as StyleEventKind, tMs: Math.round(t), durMs: dur, amp: Math.round(Math.min(1.1, 0.8 * style.energy * style.bodyAmp + 0.1) * 100) / 100, side, source: 'mannerism' });
          n++;
          which++;
          t += dur + 400 + rnd() * 600;
        } else t += 500;
      }
    }
  }
  return out.sort((x, y) => x.tMs - y.tMs);
}

/** Spans (ms) where consecutive keys have identical joints for at least minMs, merged. */
export function quietWindows(keys: { tMs: number; joints: JointPose }[], minMs = 900): [number, number][] {
  const same = (a: JointPose, b: JointPose) => JOINTS.every((j) => a[j][0] === b[j][0] && a[j][1] === b[j][1] && a[j][2] === b[j][2]);
  const spans: [number, number][] = [];
  for (let i = 0; i + 1 < keys.length; i++) {
    if (!same(keys[i].joints, keys[i + 1].joints)) continue;
    const last = spans[spans.length - 1];
    if (last && last[1] === keys[i].tMs) last[1] = keys[i + 1].tMs;
    else spans.push([keys[i].tMs, keys[i + 1].tMs]);
  }
  return spans.filter(([s, e]) => e - s >= minMs);
}

/**
 * Spans (ms) where the character holds or idles: consecutive hold/rest keys with still legs (cycle holds included: a
 * head tilt or a fidget of the free hand can play while the other hand waves; arm events are gated to free arms),
 * merged, >= minMs.
 */
export function holdWindows(keys: { tMs: number; kind: string; joints: JointPose }[], minMs = 800): [number, number][] {
  const LEGS: JointName[] = ['hips', 'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'];
  const spans: [number, number][] = [];
  for (let i = 0; i + 1 < keys.length; i++) {
    const k = keys[i + 1].kind;
    if (k !== 'hold' && k !== 'rest') continue;
    // never while the legs move (a march/walk hold): habits play while the character stands, sits or kneels still
    if (!LEGS.every((j) => keys[i].joints[j].every((v, a) => Math.abs(v - keys[i + 1].joints[j][a]) < 1e-6))) continue;
    const last = spans[spans.length - 1];
    if (last && last[1] === keys[i].tMs) last[1] = keys[i + 1].tMs;
    else spans.push([keys[i].tMs, keys[i + 1].tMs]);
  }
  return spans.filter(([s, e]) => e - s >= minMs);
}

/** Dominant arm of a beat from its hand field. */
export function dominantOf(hand: string | undefined): 'l' | 'r' | null {
  return hand === 'left' ? 'l' : hand === 'right' ? 'r' : null;
}

export { BODY_PARTS, PART_JOINTS };
