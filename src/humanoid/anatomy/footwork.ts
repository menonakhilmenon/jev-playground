// Footwork cycles on a beat grid (docs/dance.md): legs and pelvis described in LEG SPACE (ankle positions, foot yaw /
// pitch, knee direction, pelvis position) and solved with the two-bone IK of legs.ts, so a planted foot stays exactly
// where it is while the pelvis bounces and shifts over it, and a free foot lifts, moves out and lands where it took off.
//
// A footwork pattern is a string of tokens on a grid of `unit` counts, e.g. Gangnam's "L l R r" on half counts:
//   L / R  weight on that foot (upper case = accented: a deeper knee dip on the event); the other foot is free and
//          lifts a little to the side between its own events
//   B / b  both feet planted, pelvis centred (a knee pulse)
//   -      no event (the pelvis keeps rising)
// The legs never stop between events: the pelvis dips into each event (the landing), rises between events, and
// shifts over the weight foot just before a switch. Pure, browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from '../types.js';
import { ANKLE_HEIGHT, FOOT_TOE, HIPS_HEIGHT, OFFSETS, eulerToQuat, groundOffset, quatToEuler, type JointPose } from '../skeleton.js';
import { legFromDirs, legIK, legState } from './legs.js';
import { GROOVES, type GrooveTemplate } from './groove-data.js';

const D2R = Math.PI / 180;
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const HIP_OFF: Record<'l' | 'r', Vector3> = { l: new Vector3(...OFFSETS.l_hip), r: new Vector3(...OFFSETS.r_hip) };
export const LEG_JOINTS = ['hips', 'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'] as const satisfies readonly JointName[];

// ---------- leg space ----------
/** One foot in the body frame (origin on the floor under the base, +X = character left, +Y up, +Z forward). */
export interface FootState {
  /** Ankle joint position (m). A flat planted foot has y = ANKLE_HEIGHT. */
  pos: Vector3;
  /** Turn-out of the foot (deg, + = toes out). */
  yaw: number;
  /** Foot pitch (deg, + = toes down / heel raised). */
  pitch: number;
  /** Where the knee points (unit vector, body frame). */
  knee: Vector3;
}
export interface LegFrame {
  /** Hips joint position in the body frame (m). */
  hips: Vector3;
  /** Pelvis (hips joint) rotation. */
  pelvis: Quaternion;
  l: FootState;
  r: FootState;
}

/** Leg space of a pose: grounded (the lowest contact on the floor), pelvis at x = z = 0. */
export function legFrameOf(p: JointPose): LegFrame {
  const hips = new Vector3(0, HIPS_HEIGHT + groundOffset(p, ZERO), 0);
  const foot = (side: 'l' | 'r'): FootState => {
    const s = legState(p, side);
    return { pos: s.ankle.clone().applyQuaternion(s.pelvis).add(hips), yaw: s.footYaw, pitch: s.footPitch, knee: s.kneeDir.clone().applyQuaternion(s.pelvis).normalize() };
  };
  return { hips, pelvis: eulerToQuat(p.hips), l: foot('l'), r: foot('r') };
}

/** Leg joints for a leg frame (two-bone IK per leg) and the pelvis offset the root must carry (body frame x, z). */
export function solveLegs(f: LegFrame): { joints: Pick<JointPose, (typeof LEG_JOINTS)[number]>; offset: { x: number; z: number } } {
  const inv = f.pelvis.clone().invert();
  const out = { hips: quatToEuler(f.pelvis) } as Record<string, Euler>;
  for (const side of ['l', 'r'] as const) {
    const ft = f[side];
    const ankle = ft.pos.clone().sub(f.hips).applyQuaternion(inv);
    const knee = ft.knee.clone().applyQuaternion(inv);
    const { thigh, shin } = legIK(HIP_OFF[side].clone(), ankle, knee);
    Object.assign(out, legFromDirs(side, thigh, shin, ft.yaw, f.pelvis, ft.pitch));
  }
  return { joints: out as Pick<JointPose, (typeof LEG_JOINTS)[number]>, offset: { x: f.hips.x, z: f.hips.z } };
}

const footQ = (side: 'l' | 'r', yaw: number, pitch: number) =>
  new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (side === 'l' ? 1 : -1) * yaw * D2R).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch * D2R));

/** A flat foot raised onto the ball of the foot by `pitch` deg: the toe stays where it is, the ankle rises. */
export function onBall(side: 'l' | 'r', flat: FootState, pitch: number): FootState {
  if (!pitch) return flat;
  const toeOff = new Vector3(...FOOT_TOE);
  const toe = flat.pos.clone().add(toeOff.clone().applyQuaternion(footQ(side, flat.yaw, 0)));
  return { ...flat, pitch, pos: toe.sub(toeOff.applyQuaternion(footQ(side, flat.yaw, pitch))) };
}

/**
 * A symmetric, flat-footed stance from a pose's legs (the average of the pose and its mirror): both soles on the floor,
 * the same turn-out and knee direction on both sides, pelvis centred at the pose's height. The dance base the footwork
 * moves on (a card key pose with one heel raised becomes the neutral straddle it was taken from).
 */
export function symmetricStance(p: JointPose): LegFrame {
  const f = legFrameOf(p);
  const mir = (v: Vector3) => new Vector3(-v.x, v.y, v.z);
  const lPos = f.l.pos.clone().add(mir(f.r.pos)).multiplyScalar(0.5);
  const lKnee = f.l.knee.clone().add(mir(f.r.knee)).normalize();
  const yaw = (f.l.yaw + f.r.yaw) / 2;
  const l: FootState = { pos: new Vector3(lPos.x, ANKLE_HEIGHT, lPos.z), yaw, pitch: 0, knee: lKnee };
  const r: FootState = { pos: mir(l.pos), yaw, pitch: 0, knee: mir(lKnee) };
  return { hips: new Vector3(0, f.hips.y, 0), pelvis: new Quaternion(), l, r };
}

const LEG_REACH = Math.abs(OFFSETS.l_knee[1]) + Math.abs(OFFSETS.l_ankle[1]) - 0.004;
/**
 * Lower the pelvis (if needed) until both ankles are within the legs' reach: no foot hovers off its target. `soft` (m):
 * instead of a hard clamp, the lowering eases in over need in [-soft, soft] (a quadratic blend, always at least the hard
 * amount), so the pelvis height stays C1 when a leg runs into its reach: the hard clamp's kink jerked both legs at the
 * top of each rise under the measured weight shift (docs/dance.md "Heel pop on the measured shift").
 */
export function reachable(f: LegFrame, soft = 0): LegFrame {
  const hipJ = (s: 'l' | 'r') => HIP_OFF[s].clone().applyQuaternion(f.pelvis).add(f.hips);
  let need = soft > 0 ? -Infinity : 0;
  for (const s of ['l', 'r'] as const) {
    const h = hipJ(s), a = f[s].pos;
    const dxz = Math.hypot(h.x - a.x, h.z - a.z);
    if (dxz >= LEG_REACH) continue;
    const maxY = a.y + Math.sqrt(LEG_REACH ** 2 - dxz ** 2);
    need = Math.max(need, h.y - maxY);
  }
  if (soft > 0) need = need >= soft ? need : need <= -soft ? 0 : (need + soft) ** 2 / (4 * soft);
  if (need <= 0) return f;
  const g = cloneFrame(f);
  g.hips.y -= need;
  return g;
}

const cloneFoot = (f: FootState): FootState => ({ pos: f.pos.clone(), yaw: f.yaw, pitch: f.pitch, knee: f.knee.clone() });
export const cloneFrame = (f: LegFrame): LegFrame => ({ hips: f.hips.clone(), pelvis: f.pelvis.clone(), l: cloneFoot(f.l), r: cloneFoot(f.r) });

/** Linear blend of two leg frames (positions, angles, knee directions; pelvis slerp). */
export function lerpFrame(a: LegFrame, b: LegFrame, u: number): LegFrame {
  const ft = (x: FootState, y: FootState): FootState => ({
    pos: x.pos.clone().lerp(y.pos, u), yaw: x.yaw + (y.yaw - x.yaw) * u, pitch: x.pitch + (y.pitch - x.pitch) * u, knee: x.knee.clone().lerp(y.knee, u).normalize(),
  });
  return { hips: a.hips.clone().lerp(b.hips, u), pelvis: a.pelvis.clone().slerp(b.pelvis, u), l: ft(a.l, b.l), r: ft(a.r, b.r) };
}

// ---------- footwork patterns ----------
export type WeightSide = 'l' | 'r' | 'both';
export interface FootToken { side: WeightSide | null; accent: boolean }
export interface FootworkSpec {
  /** Tokens (see the header), e.g. "L l R r". */
  pattern: string;
  /** Counts per token (0.5 = half counts). */
  unit: number;
  /** Pelvis dip on an accented event (m); soft events dip SOFT_DIP of it. */
  dip?: number;
  /** Pelvis shift over the weight foot (m). */
  shift?: number;
  /** Free-foot lift at its highest (m); 0 = the free foot stays down (a weight shift). */
  lift?: number;
  /** Free foot moves out to the side by this much at its highest (m). */
  out?: number;
  /** Free foot heel raise while it is off the weight (deg). */
  heel?: number;
  /**
   * Heel pop: the free heel rises and falls smoothly over the first HEEL_POP of its free window (sin², highest 30 %
   * in, down before the pelvis heads over to it): a step-touch weight shift with the toes on the floor, instead of
   * peeling in the first 20 % and holding (a step). With the measured shift (`groove`) the pop is timed off the transfer
   * instead (HEEL_POP_GROOVE): up after the pelvis crosses the midline to the weight foot, down before it crosses back.
   */
  heelPop?: boolean;
  /**
   * Hop (m): between events the pelvis springs ABOVE the stance by this much (accented events; soft ones SOFT_DIP of it),
   * so the vertical bounce is dip + hop (a bouncy gallop instead of a knee pulse). The weight foot stays planted.
   */
  hop?: number;
  /** Arm pump (m): non-circling hands bob this much extra with the dip / hop (the reins bounce with the gallop). */
  pump?: number;
  /**
   * Measured groove (docs/groove.md): an AIST++ genre template key of anatomy/groove-data.ts ('all', 'LO' lock,
   * 'PO' pop, 'BR' break, 'JS' street jazz, 'JB' ballet jazz). The pelvis bounce takes the real dancers' curve over the
   * count (where it bottoms, how fast it falls and rises) instead of dipKernel, and the weight shift the measured
   * transfer timing (centred near the beat, a continuous sway) instead of arriving on the event. `dip` / `shift`, when
   * set, still give the amplitudes; unset, they come from the template (scaled to our leg length). Unset = the
   * hand-shaped profile (A/B).
   */
  groove?: string;
  /** With `groove`: which parts are measured (default both); 'bounce' keeps the hand-timed shift, 'shift' the hand dip. */
  grooveParts?: 'both' | 'bounce' | 'shift';
}
export const SOFT_DIP = 0.6;
/**
 * Share of the free window a heel pop takes (heelPop): up and back down before the pelvis starts over to that foot
 * (the shift leaves SHIFT_LEAD before the next event), so the weight never moves onto a raised heel.
 */
export const HEEL_POP = 0.6;
/**
 * Heel pop under the measured weight shift (token units): it starts this long after the pelvis crosses the midline onto
 * the weight foot (shiftCenter after the event) and is down this long before it crosses back (shiftCenter after the
 * free foot's own event). The measured transfer leaves no hold (it arrives over the weight foot 0.57 count after the
 * event and leaves at once), so the HEEL_POP window (down by 0.6) landed the heel while the pelvis was still at full
 * speed; for YMCA's "L R" this is 0.12 -> 0.90 of the count, its peak (0.51) when the pelvis is over the weight foot.
 */
export const HEEL_POP_GROOVE = { after: 0.05, before: 0.17 };
/** Whether a footwork spec takes the measured weight-shift timing. */
export const grooveShifts = (spec: FootworkSpec) => !!spec.groove && !!GROOVES[spec.groove] && spec.grooveParts !== 'bounce';
/** Reach softening (m, see reachable) for footwork on the measured shift. */
export const GROOVE_REACH_SOFT = 0.03;
/** A soft event's share of the hop: the spring is on the accented step (the gallop's 'DUM' of 'da-DUM'). */
export const SOFT_HOP = 0.3;
/** Default footwork: a knee pulse on every count. */
export const PULSE: FootworkSpec = { pattern: 'B', unit: 1, dip: 0.02 };

export function parseFootwork(pattern: string): FootToken[] {
  const toks = pattern.trim().split(/[\s,|]+/).filter(Boolean);
  const out = toks.map((t): FootToken => {
    const c = t[0];
    if (c === 'L' || c === 'l') return { side: 'l', accent: c === 'L' };
    if (c === 'R' || c === 'r') return { side: 'r', accent: c === 'R' };
    if (c === 'B' || c === 'b') return { side: 'both', accent: c === 'B' };
    return { side: null, accent: false };
  });
  return out.length ? out : [{ side: 'both', accent: true }];
}

/** Pattern length in counts. */
export const footworkCounts = (s: FootworkSpec) => parseFootwork(s.pattern).length * s.unit;

const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * Pelvis dip profile around one event (s = time from the event, in units of the token spacing): a quick descent that
 * peaks in speed on the event and bottoms out just after it (the landing), then a slower rise.
 */
/** Hop profile after an event (s in token units): the pelvis springs up after the landing, peaking just past the 'and'. */
export function hopKernel(s: number): number {
  const A = 0.18, B = 0.86;
  if (s <= A || s >= B) return 0;
  return Math.sin(((s - A) / (B - A)) * Math.PI) ** 2;
}

/** Our leg length (hip joint to ankle, m): the templates are stored per AIST++ leg length. */
const LEG_LEN = Math.abs(OFFSETS.l_knee[1]) + Math.abs(OFFSETS.l_ankle[1]);
export const grooveOf = (spec: FootworkSpec): GrooveTemplate | undefined => (spec.groove ? GROOVES[spec.groove] : undefined);
/** The groove's bounce over one count (x = counts after the beat, periodic): 0 at its top, 1 at its bottom. */
export function grooveShape(g: GrooveTemplate, x: number): number {
  const d = g.drop;
  let y = d.c0;
  for (let k = 0; k < d.a.length; k++) y += d.a[k] * Math.cos(2 * Math.PI * (k + 1) * x) + d.b[k] * Math.sin(2 * Math.PI * (k + 1) * x);
  return Math.min(1, Math.max(0, y));
}
/**
 * One event's share of a measured bounce (s = time from the event in token units): the count's curve from the top
 * before the event to the top after it. The windows tile, so equal events give exactly the periodic curve, and each
 * window starts and ends at the top (0, zero slope): accents and the final dip change one window without a seam.
 */
export function grooveKernel(g: GrooveTemplate, s: number): number {
  const top = g.drop.top > 0 ? g.drop.top : 1;
  if (s < top - 1 || s >= top) return 0;
  return grooveShape(g, s);
}
/** Template amplitudes in metres for our legs: dip depth, and the shift as a half-range (pelvis offset per side). */
export const grooveDip = (g: GrooveTemplate) => g.dipOverLeg * LEG_LEN;
export const grooveShift = (g: GrooveTemplate) => (g.shiftOverLeg * LEG_LEN) / 2;

/** Where the smooth dip bottoms out (token units after the event): dipKernel's bottom. */
export const SMOOTH_DIP_BOTTOM = 0.12;
/**
 * Phase warp of the smooth dip (0 = a plain raised cosine, top half a token after the bottom). 0.2 moves the top to
 * 0.68 (dipKernel's ran 0.72), a quicker descent and a slower rise, so the body's speed peaks stay on the count and
 * the 'and' (dance-metrics beat alignment 0.57 as before; the plain cosine put them 60 ms early: 0.28).
 */
export const SMOOTH_DIP_WARP = 0.2;
const smoothDipPhase = (u: number) => 2 * Math.PI * u - SMOOTH_DIP_WARP * (1 - Math.cos(2 * Math.PI * u));
/** The smooth dip's top, token units after the event (where the warped phase reaches pi). */
export const SMOOTH_DIP_TOP = (() => {
  let lo = 0, hi = 1;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (smoothDipPhase(m) < Math.PI) lo = m; else hi = m; }
  return SMOOTH_DIP_BOTTOM + lo;
})();
/**
 * Pelvis dip on the measured weight shift (`groove` with `grooveParts: "shift"`): one smooth bounce per token, a raised
 * cosine of a smoothly warped phase (C-infinity, periodic), at the bottom SMOOTH_DIP_BOTTOM after the event and at the
 * top at SMOOTH_DIP_TOP. Each event owns the window from the top before it to the top after it, so equal events tile
 * into one smooth curve (accents or the final dip change one window, still C1 at the seam). dipKernel's down and up
 * halves overlapped around 0.7 of the count and its acceleration jumped twice there: with the pelvis still travelling
 * sideways, a pop in both legs at the top of every rise (docs/dance.md "Smooth top of the bounce").
 */
export function smoothDipKernel(s: number): number {
  if (s < SMOOTH_DIP_TOP - 1 || s >= SMOOTH_DIP_TOP) return 0;
  const u = s - SMOOTH_DIP_BOTTOM;
  return 0.5 + 0.5 * Math.cos(smoothDipPhase(u - Math.floor(u)));
}
export function dipKernel(s: number): number {
  const DOWN = 0.32, BOTTOM = 0.12, UP = 0.7;
  if (s <= -DOWN || s >= BOTTOM + UP) return 0;
  if (s < BOTTOM) return Math.sin(((s + DOWN) / (DOWN + BOTTOM)) * Math.PI / 2) ** 2;
  return 0.5 + 0.5 * Math.cos(((s - BOTTOM) / UP) * Math.PI);
}

/** What the footwork asks for at time `tc` (counts from the pattern's start), as offsets on a stance. */
export interface FootworkState {
  /** Pelvis drop (m, > 0 = lower). */
  drop: number;
  /** Pelvis shift toward character left (m). */
  shift: number;
  /** Per foot: lift (m), out (m, away from the centre), heel raise (deg). */
  l: { lift: number; out: number; heel: number };
  r: { lift: number; out: number; heel: number };
  /** Weight side at this time. */
  weight: WeightSide;
}

/**
 * Footwork state at `tc` counts (continuous and periodic). `scale` scales every amplitude (energy). `endAt` (counts):
 * the last event; after it the pattern stops (feet planted, pelvis centred, one final settle).
 */
export function footworkAt(spec: FootworkSpec, tc: number, scale = 1, endAt = Infinity): FootworkState {
  const toks = parseFootwork(spec.pattern);
  const n = toks.length, U = spec.unit;
  const hopA = (spec.hop ?? 0) * scale;
  const groove = grooveOf(spec);
  const dip = (spec.dip ?? (groove ? grooveDip(groove) : 0.02)) * scale, shiftA = (spec.shift ?? (groove ? grooveShift(groove) : 0)) * scale, liftA = (spec.lift ?? 0) * scale, outA = (spec.out ?? 0) * scale, heelA = spec.heel ?? 0;
  const tok = (j: number) => toks[((j % n) + n) % n];
  const evIdx = Math.floor(tc / U + 1e-9);
  // pelvis dip: the events around tc (a kernel spans about 1.2 units)
  let drop = 0;
  for (let j = evIdx - 1; j <= evIdx + 1; j++) {
    const tj = j * U;
    if (tj > endAt + 1e-9) continue;
    const t = tok(j);
    if (!t.side) continue;
    const amp = tj >= endAt - 1e-9 ? dip * 1.15 : t.accent ? dip : dip * SOFT_DIP;
    const sj = (tc - tj) / U;
    drop += amp * (groove ? (spec.grooveParts !== 'shift' ? grooveKernel(groove, sj) : smoothDipKernel(sj)) : dipKernel(sj));
    if (hopA && tj < endAt - 1e-9) drop -= (t.accent ? hopA : hopA * SOFT_HOP) * hopKernel((tc - tj) / U);
  }
  // weight side: the side of the latest weighted event; a 'both' event centres
  const sideAt = (j: number): WeightSide => {
    for (let k = j; k > j - n - 1; k--) { const s = tok(k).side; if (s) return s; }
    return 'both';
  };
  const ended = tc >= endAt - 1e-9;
  const wNow: WeightSide = ended ? 'both' : sideAt(evIdx);
  // pelvis shift: moves to the next weight side over the last SHIFT_LEAD units before that event
  const shiftOf = (w: WeightSide) => (w === 'l' ? shiftA : w === 'r' ? -shiftA : 0);
  const nextJ = evIdx + 1;
  const wNext: WeightSide = nextJ * U >= endAt - 1e-9 ? 'both' : sideAt(nextJ);
  // the shift arrives ON the event (it ran 0.1 unit past it, so the hand-over to the next window stepped the pelvis
  // by 6 % of the shift and stopped it dead in one frame)
  const SHIFT_LEAD = 0.6;
  const into = ss((tc / U - (nextJ - SHIFT_LEAD)) / SHIFT_LEAD);
  const shift = groove && spec.grooveParts !== 'bounce' ? grooveShiftAt(groove, tc / U, U, endAt / U, (j) => shiftOf(j * U >= endAt - 1e-9 ? 'both' : sideAt(j))) : ended ? 0 : lerpN(shiftOf(wNow), shiftOf(wNext), into);
  // free foot: lifts after the other foot takes the weight, lands on its own next weighted event
  const foot = (side: 'l' | 'r') => {
    if (!liftA && !heelA) return { lift: 0, out: 0, heel: 0 };
    // the window in which this foot is free: from the last event that put the weight on the other foot to the next
    // event that puts it on this foot (or both)
    let a = evIdx; // last event index <= tc
    while (a > evIdx - n && sideAt(a) !== (side === 'l' ? 'r' : 'l')) a--;
    if (sideAt(a) !== (side === 'l' ? 'r' : 'l') || ended) return { lift: 0, out: 0, heel: 0 };
    // first event in the run of other-foot events
    let a0 = a;
    while (a0 > a - n && tok(a0 - 1).side === tok(a).side) a0--;
    let b = a + 1;
    while (b < a + n + 1 && tok(b).side === tok(a).side) b++;
    const tA = a0 * U, tB = Math.min(b * U, endAt);
    if (tc < tA || tc > tB || tB <= tA) return { lift: 0, out: 0, heel: 0 };
    const u = (tc - tA) / (tB - tA);
    // the heel peels off in the first 20 %, the foot is off the floor from 30 % (the 'and' between the double
    // accent) and lands on the event at tB, the heel coming down in the last 15 %
    const air = clamp01((u - 0.3) / 0.7);
    // sin^2 (was sin^1.5, whose curvature is infinite at lift-off: a knee/ankle kick every step); same peak height
    const lift = liftA * Math.sin(Math.PI * air) ** 2;
    // sin^2: leaves and lands with zero sideways speed (sin started at full speed: a kink at every lift-off)
    const out = outA * Math.sin(Math.PI * air) ** 2;
    if (spec.heelPop && groove && grooveShifts(spec)) {
      const c = Math.max(-0.5, Math.min(0.5, groove.shiftCenter / U));
      const s0 = c + HEEL_POP_GROOVE.after, s1 = (tB - tA) / U + c - HEEL_POP_GROOVE.before;
      const w = s1 > s0 ? clamp01(((tc - tA) / U - s0) / (s1 - s0)) : 0;
      return { lift, out, heel: heelA * Math.sin(Math.PI * w) ** 2 };
    }
    const heel = spec.heelPop ? heelA * Math.sin(Math.PI * Math.min(1, u / HEEL_POP)) ** 2 : heelA * (u < 0.2 ? ss(u / 0.2) : u > 0.85 ? ss((1 - u) / 0.15) : 1);
    return { lift, out, heel };
  };
  return { drop, shift, l: foot('l'), r: foot('r'), weight: wNow };
}
const lerpN = (a: number, b: number, u: number) => a + (b - a) * u;

/**
 * Measured weight shift (groove) at x token units: every change of weight side is a smoothstep with the real dancers'
 * 10-90 % transfer time (shiftDur = its length, capped at one count) centred where their transfer is centred
 * (shiftCenter counts after the event it goes to); in counts, so on half-count patterns they are scaled to the token. The last one (back to
 * centre) is done by the end.
 */
function grooveShiftAt(g: GrooveTemplate, x: number, U: number, end: number, target: (j: number) => number): number {
  const dur = Math.min(1, g.shiftDur / U), c = Math.max(-0.5, Math.min(0.5, g.shiftCenter / U));
  const j0 = Math.floor(x);
  // transfers of events <= j0 - 2 have ended and those >= j0 + 2 not started (|c| <= 0.5, dur <= 1)
  let v = target(j0 - 3);
  for (let j = j0 - 2; j <= j0 + 2; j++) {
    const dv = target(j) - target(j - 1);
    if (!dv) continue;
    const mid = Math.min(j + c, end - dur / 2);
    v += dv * ss((x - (mid - dur / 2)) / dur);
  }
  return v;
}

/** Apply a footwork state to a stance (pure): pelvis dropped and shifted, free feet lifted / out / on the ball. */
export function applyFootwork(stance: LegFrame, st: FootworkState): LegFrame {
  const f = cloneFrame(stance);
  f.hips.y -= st.drop;
  f.hips.x += st.shift;
  for (const side of ['l', 'r'] as const) {
    const s = st[side];
    if (!s.lift && !s.out && !s.heel) continue;
    let ft = onBall(side, f[side], s.heel);
    const outDir = side === 'l' ? 1 : -1;
    ft = { ...ft, pos: ft.pos.clone().add(new Vector3(outDir * s.out, s.lift, 0)) };
    f[side] = ft;
  }
  return f;
}

/** Ankle height of a frame's lowest foot above its flat height (m): 0 when a foot is planted flat. */
export const lowestAnkle = (f: LegFrame) => Math.min(f.l.pos.y, f.r.pos.y) - ANKLE_HEIGHT;
