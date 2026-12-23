// Social greetings with an implied partner (docs/greet.md): "shake hands with someone" / "shake someone's hand" /
// "give someone a firm handshake" (a two-handed shake, "bow and shake hands"), "high five", "fist bump" and "hug
// someone" are staged for the whole clip, solved per frame, with an invisible partner ~0.95 m in front.
//
// Why: the library has no partner and no greeting cycle (audit 1223e, out/greet/before, seeds 4501-4506). "shake hands
// with someone" extended one arm (point_forward / reach_forward) and held it, low or at shoulder height, with no pump
// and a forward trunk lean; "high five" raised an arm and swung it down to point forward; "fist bump" held a fist up
// at the chest; "hug someone" spread the arms wide (a T) and then crossed them over the own chest (a self-hug).
//
// The partner is not drawn: it is a point ahead (their face at eye height 1.6 m, their hand / torso where the greeting
// meets it). The eyes are on their face (clip.gaze with a world point, handlook.ts applyHandLookGaze) and the head is
// aimed at it (handlook.aimHead). The body is solved per frame on the fall pass's body model (ball.ts solveFrame:
// the stance through fall.solveBody, the palms on goals through floorreach.solveArm inside the joints' ranges):
//   - shake: a step in with the right foot (the left closing), the right hand out to waist-to-belly height (~1.0 m)
//     with the palm vertical (thumb up, fingers forward), a clasp, 2-4 pumps at ~2.5 Hz of ~5 cm (a firm shake: 6.5 cm,
//     the trunk joining in, a squeeze in), a nod on the first pump, the release and a step back; a two-handed shake
//     puts the left palm over the clasped hands; "bow and shake hands" bows first (~28 deg, eyes down);
//   - high five: a step in, the open palm up beside the head (palm forward, fingers up), a fast strike forward and up
//     to the partner's palm at ~1.8 m, a rebound off it, then a celebration (the hand pulled down into a fist pump with
//     a knee bounce and a nod), the arm down and a step back;
//   - fist bump: a step in, the fist forward at chest height (knuckles forward, thumb up), a tap and a recoil, on most
//     seeds an "explode" (the hand flies back and up and opens, palm out, with a shake), then down;
//   - hug: two steps in, the arms open and wrap around a torso-sized volume (0.34 x 0.24 m, one arm high round the
//     upper back, one low round the waist), the head turned to the side over the partner's shoulder, a squeeze with the
//     trunk rocking side to side, pats on the back with the high hand, the release and a step back.
// The rig has no face expression (face.ts is hand-to-face contact; the mouth is fixed): there is no smile.
// Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, clampEuler, eulerToQuat, quatToEuler, type JointPose } from './skeleton.js';
import { blendGoal, ctxOf, plantAt, restGoal, solveFrame, stepFoot, type Arm, type Ctx, type Frame, type Goal } from './ball.js';

/** false = the old behaviour (the beats' picks; env HUMANOID_GREET=0). */
export const GREET_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_GREET !== '0' };

export type GreetKind = 'shake' | 'high_five' | 'fist_bump' | 'hug';
export interface GreetSpec {
  kind: GreetKind;
  /** The greeting hand (shake / high five / fist bump: the right, unless the words name the left). */
  side: 'l' | 'r';
  /** A firm handshake (harder pumps). */
  firm?: boolean;
  /** A two-handed handshake (the left hand over the clasp). */
  twoHand?: boolean;
  /** A bow before the handshake ("bow and shake hands"). */
  bow?: boolean;
  /** A fist bump's "explode" (named, else by seed). */
  explode?: boolean;
}

/** The implied partner (run frame, m): the distance ahead of the start, their eye height. */
export const PARTNER = { dist: 0.95, eye: 1.6 } as const;
/** The hug's elbow swivels (deg: + raises the elbow) and the hands' x on the partner's back (own side + , m). */
export const HUG_SW = { hi: 20, lo: 0, xh: 0.02, xl: 0.06 } as const;
/** The hug's partner torso (an elliptic cylinder: half width, half depth, m). */
export const HUG_TORSO = { a: 0.16, b: 0.11 } as const;

// ---------- words ----------
const SOMEONE = '(?:someone|somebody|a friend|a stranger|a colleague|a coworker|a co-worker|a partner|a person|a guest|a client|an? \\w+|the \\w+|him|her|them|me|you|each other|one another|everyone|everybody|people|\\w+\'s)';
const SHAKE_W = /\bshak(?:e|es|ing)\s+(?:(?:his|her|their|its|someone's|somebody's|a|the|an? \w+'s|\w+'s)\s+)?hands?\b(?!\s+(?:out|dry|off)\b)|\bshook\s+(?:(?:his|her|their|someone's|\w+'s)\s+)?hands?\b|\bhand[- ]?shak(?:e|es|ing)\b/;
/** The own hands shaken out / dry ("shake your hands out"): not a greeting. */
const NOT_SHAKE = /\bshak\w*\s+(?:out\s+)?(?:your|my|our)\s+(?:own\s+)?hands?\b(?!\s+with)/;
const HIGH5_W = /\bhigh[- ]?(?:fives?|fiv(?:ed|ing))\b|\bgive me (?:a )?high/;
const FIST_W = /\bfist[- ]?bump(?:s|ed|ing)?\b|\bbump(?:s|ed|ing)? fists\b|\bknuckle[- ]?bump\w*|\bpound it\b|\bbro[- ]?fist\b/;
const HUG_W = new RegExp(`\\bhug(?:s|ged|ging)?\\s+${SOMEONE}\\b|\\b(?:give|gives|gave|giving)\\s+(?:${SOMEONE}\\s+)?(?:a\\s+)?(?:big |warm |tight |long |quick |friendly |gentle |huge |bear )?hug\\b|\\bbear[- ]hug\\w*|\\bembrac(?:e|es|ed|ing)\\s+${SOMEONE}\\b|\\b(?:a|the)\\s+(?:big |warm |tight |long |quick |friendly |gentle |huge )?hug\\b|^\\s*hug\\s*$`);
/** Hugging a thing / the own body (left alone): "hug the wall", "hug the coast", "hug yourself", "hug your knees". */
const NOT_HUG = /\bhug(?:s|ged|ging)?\s+(?:the\s+)?(?:wall|walls|coast|coastline|shore|curb|kerb|road|corner|curve|line|ground|floor|edge|rail|railing|tree|pillow|teddy|cushion|knees?|legs?)\b|\bhug(?:s|ged|ging)?\s+(?:yourself|myself|himself|herself|themselves|your (?:knees|legs|own))\b|\bself[- ]hug\b/;
const FIRM_W = /\bfirm\w*\b|\bstrong\b|\bvigorous\w*\b|\bhearty\b|\bpowerful\b|\benergetic\w*\b|\benthusiastic\w*\b/;
const TWO_W = /\btwo[- ]hand(?:ed)?\b|\bboth (?:of (?:your|his|her|their) )?hands\b|\bwith two hands\b|\bdouble[- ]hand(?:ed)?\b/;
const BOW_W = /\bbow(?:s|ed|ing)?\b(?!\s+(?:tie|and arrow|string))/;
const EXPLODE_W = /\bexplo(?:de|des|ded|ding|sion)\b|\bblow(?:s|n)? it up\b|\bblow up\b/;

/** The greeting a prompt names, or undefined. */
export function greetOf(text: string): GreetSpec | undefined {
  const s = (text ?? '').toLowerCase();
  const named = /\bleft hand\b|\bleft[- ]handed\b/.test(s) ? 'l' : 'r';
  const at = (re: RegExp) => { const m = re.exec(s); return m ? m.index : Infinity; };
  const cands: [GreetKind, number][] = [
    ['shake', NOT_SHAKE.test(s) ? Infinity : at(SHAKE_W)],
    ['high_five', at(HIGH5_W)],
    ['fist_bump', at(FIST_W)],
    ['hug', NOT_HUG.test(s) ? Infinity : at(HUG_W)],
  ];
  const best = cands.filter((c) => Number.isFinite(c[1])).sort((a, b) => a[1] - b[1])[0];
  if (!best) return undefined;
  const kind = best[0];
  const spec: GreetSpec = { kind, side: kind === 'hug' ? 'r' : named };
  if (kind === 'shake') {
    if (FIRM_W.test(s)) spec.firm = true;
    if (TWO_W.test(s)) spec.twoHand = true;
    if (BOW_W.test(s)) spec.bow = true;
  }
  if (kind === 'fist_bump' && EXPLODE_W.test(s)) spec.explode = true;
  return spec;
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }
export interface GreetBeat { beatIndex: number; budgetMs?: number }
export interface GreetRun { spec: GreetSpec; beats: GreetBeat[] }

/** The greeting run: every beat of the clip (the prompt names the greeting; the partner is there for the whole clip). */
export function greetRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): GreetRun | undefined {
  if (!GREET_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const spec = greetOf(d.prompt);
  if (!spec) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  // the script's words may name a bow or a two-handed shake the prompt does not
  if (spec.kind === 'shake') {
    const words = [...(d.plan.script?.beats.map((b) => b.action) ?? []), ...d.plan.beats.map((b) => b.phrase)].join(' ; ').toLowerCase();
    if (!spec.twoHand && /\bboth hands\b|\btwo[- ]handed\b|\bcups? (?:the|their|his|her) hand\b|\bleft hand (?:over|on top)\b/.test(words)) spec.twoHand = true;
  }
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function greetParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- helpers ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const sx = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
/** Ease from 0 to 1 over [a, b]. */
const ramp = (t: number, a: number, b: number) => ss((t - a) / Math.max(1, b - a));
/** Bump 0 -> 1 -> 0 over [a, b]. */
const bump = (t: number, a: number, b: number) => (t <= a || t >= b ? 0 : Math.sin((Math.PI * (t - a)) / (b - a)) ** 2);
const goal = (pt: Vector3, palm: Vector3, fingers: Vector3, sw: number): Goal => ({ pt, palm: palm.clone().normalize(), fingers: fingers.clone().normalize(), sw });
const shift = (g: Goal, d: Vector3): Goal => ({ ...g, pt: g.pt.clone().add(d) });

/** A greeting frame: the body frame plus head offsets after the aim (deg: nod + down, yaw + left, roll). */
interface GFrame extends Frame { head?: { pitch?: number; yaw?: number; roll?: number } }

// ---------- the routine ----------
export interface GreetKey { tMs: number; joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface GreetRoutine {
  keys: GreetKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** The partner's face (run frame, the eyes' target) and the windows the eyes are on it (ms). */
  face: [number, number, number];
  gazeMs: [number, number][];
  /** Events (ms): the contact (the clasp / the palms / the fists / the arms closed), the release, the pumps' peaks and the pats. */
  events: { contact: number; release: number; pumps: number[]; pats: number[] };
  /** The contact point (run frame): the clasp / the partner's palm / fist; the hug's partner torso centre (x, z) and heights. */
  meet?: [number, number, number];
  torso?: { x: number; z: number; a: number; b: number; y0: number; y1: number };
  /** Per key: the greeting hand's / the other hand's goal miss (m; NaN = no goal). */
  err: [number, number][];
}
export interface GreetInput { run: GreetRun; from: JointPose; rest: JointPose; seed?: number }

interface Prog {
  dur: number;
  frame: (t: number) => GFrame;
  gaze: [number, number][];
  face: Vector3;
  events: GreetRoutine['events'];
  meet?: Vector3;
  torso?: GreetRoutine['torso'];
  inEnd: number; moveEnd: number;
}

/** The face of the partner (run frame). */
const faceAt = (z = PARTNER.dist) => V(0, PARTNER.eye, z);

/** A foot step in and back out: from its rest spot forward by dz over [a, b], back over [c, d]. */
function stepInOut(C: Ctx, s: 'l' | 'r', dz: number, dx: number, a: number, b: number, c: number, d: number, t: number) {
  const f0 = C.foot[s], f1 = { x: f0.x + dx, z: f0.z + dz };
  if (t <= a) return plantAt(f0.x, f0.z);
  if (t < b) return stepFoot(f0, f1, (t - a) / (b - a), 0.06);
  if (t <= c) return plantAt(f1.x, f1.z);
  if (t < d) return stepFoot(f1, f0, (t - c) / (d - c), 0.05);
  return plantAt(f0.x, f0.z);
}

// ---------- shake ----------
function shakeProg(C: Ctx, spec: GreetSpec, seed: number): Prog {
  const R = rng(seed * 37 + 3);
  const s = spec.side, k = sx(s), o = other(s);
  const firm = !!spec.firm;
  const n = firm ? 3 + (R() < 0.5 ? 1 : 0) : 2 + Math.floor(R() * 3);
  const f = firm ? 2.3 : 2.5;
  const P = 1000 / f;
  const A = firm ? 0.065 : 0.045;
  const bowMs = spec.bow ? 1500 : 0;
  // the step in: the greeting side's foot first, the other closing a little behind it
  const st = 250 + bowMs;
  const sIn: [number, number] = [st, st + 430], oIn: [number, number] = [st + 330, st + 760];
  const dz = 0.26;
  const tC = st + 900;
  const tP0 = tC + 120;
  const tPend = tP0 + n * P;
  const tR = tPend + 160;
  const sOut: [number, number] = [tR + 380, tR + 800], oOut: [number, number] = [tR + 180, tR + 600];
  const dur = tR + 800 + 600;
  const pzT = (t: number) => 0.85 * dz * ramp(t, st + 60, oIn[1]) * (1 - ramp(t, oOut[0], sOut[1]));
  // the clasp: a little to the hand's side of the middle, at waist-to-belly height, half-way to the partner
  const H = V(k * 0.08, 1.03 + (R() - 0.5) * 0.03, 0.85 * dz + 0.33);
  const palm = V(-k, 0, -0.05), fingers = V(-k * 0.12, -0.12, 1);
  const pump = (t: number) => {
    if (t <= tP0 || t >= tPend) return 0;
    // down first, the first and last half-cycles a little smaller
    const env = 0.75 + 0.25 * Math.min(1, (t - tP0) / (P * 0.5), (tPend - t) / (P * 0.5));
    return -Math.sin((2 * Math.PI * (t - tP0)) / P) * A * env;
  };
  const pumps = Array.from({ length: n }, (_, i) => Math.round(tP0 + (i + 0.75) * P));
  const face = faceAt();
  const frame = (t: number): GFrame => {
    const pz = pzT(t);
    const hy = C.hyStand - 0.012 * ramp(t, st, tC) * (1 - ramp(t, tR, dur - 300)) - (firm ? 0.006 : 0.003) * Math.abs(Math.sin((2 * Math.PI * Math.max(0, t - tP0)) / P)) * (t > tP0 && t < tPend ? 1 : 0);
    const st0 = { px: 0, pz, hy };
    const legs = { [s]: stepInOut(C, s, dz, k * 0.01, sIn[0], sIn[1], sOut[0], sOut[1], t), [o]: stepInOut(C, o, dz * 0.75, 0, oIn[0], oIn[1], oOut[0], oOut[1], t) } as { l: ReturnType<typeof plantAt>; r: ReturnType<typeof plantAt> };
    // the hand: up from the side to just short of the clasp, in, the pumps (a short arc about the elbow), out and down
    const dy = pump(t);
    const squeeze = (firm ? 0.012 : 0.006) * bump(t, tC - 40, tP0 + 200);
    const clasp = goal(H.clone().add(V(0, dy, 0.18 * dy + squeeze)), palm.clone().add(V(0, 0, 0)), fingers.clone().add(V(0, -2.2 * dy, 0)), -30);
    const pre = shift(clasp, V(k * 0.02, 0.04, -0.12));
    const up = blendGoal(restGoal(s, st0), pre, ramp(t, st + 150, tC - 220));
    let g: Goal;
    if (t < tC - 220) g = up;
    else if (t < tC) g = blendGoal(pre, clasp, ramp(t, tC - 220, tC));
    else if (t <= tR) g = clasp;
    else g = blendGoal(blendGoal(clasp, pre, ramp(t, tR, tR + 220)), restGoal(s, st0), ramp(t, tR + 120, tR + 700));
    const arms = { [s]: g, [o]: restGoal(o, st0) } as { l: Arm; r: Arm };
    if (spec.twoHand) {
      // the other palm over the clasped hands (on the back of the partner's hand: beyond the clasp, palm down-in)
      const cover = goal(H.clone().add(V(-k * 0.0, dy + 0.06, 0.18 * dy + 0.05)), V(0.25 * k, -1, -0.1), V(k * 0.75, -0.1, 0.65), -20);
      const preC = shift(cover, V(-k * 0.06, 0.04, -0.14));
      const r0 = restGoal(o, st0);
      arms[o] = t < tC ? blendGoal(r0, preC, ramp(t, st + 250, tC)) : t < tC + 220 ? blendGoal(preC, cover, ramp(t, tC, tC + 220)) : t <= tR - 40 ? cover : blendGoal(blendGoal(cover, preC, ramp(t, tR - 40, tR + 160)), r0, ramp(t, tR + 60, tR + 640));
    }
    // the bow: the trunk down ~28 deg and up, the eyes down; then the shake's slight lean in
    const bowW = spec.bow ? bump(t, 150, bowMs - 100) ** 0.6 : 0;
    const lean = 28 * bowW + 3 * ramp(t, st, tC) * (1 - ramp(t, tR, tR + 500)) + (firm ? 1.5 : 0.8) * (dy / A);
    const nod = 9 * bump(t, tP0 - 40, tP0 + 380) + 5 * bump(t, tR - 60, tR + 300);
    const look = { pt: face.clone(), w: 1 - bowW };
    return { stance: { px: 0, pz, hy, lean, legs }, arms, look, head: { pitch: nod + 14 * bowW } };
  };
  return { dur, frame, gaze: [[spec.bow ? bowMs - 200 : 0, tR + 700]], face, events: { contact: tC, release: tR, pumps, pats: [] }, meet: H, inEnd: tC, moveEnd: tR };
}

// ---------- high five ----------
function highFiveProg(C: Ctx, spec: GreetSpec, seed: number): Prog {
  const R = rng(seed * 43 + 5);
  const s = spec.side, k = sx(s), o = other(s);
  const st = 250, dz = 0.16;
  const sIn: [number, number] = [st, st + 420];
  const tUp = st + 700, tS0 = tUp + 120, tC = tS0 + 170, tRb = tC + 160;
  const tCel0 = tRb + 60, tCel1 = tCel0 + 750;
  const both = R() < 0.35;
  const tDown = tCel1 + 550;
  const sOut: [number, number] = [tCel1 + 100, tCel1 + 520];
  const dur = tDown + 350;
  const pzT = (t: number) => 0.6 * dz * ramp(t, st + 40, sIn[1] + 80) * (1 - ramp(t, sOut[0], sOut[1] + 80));
  // the partner's palm: ahead and up, a little to the hand's side
  const Cp = V(k * 0.14, 1.8 + 0.03 * (R() - 0.5), 0.5);
  const face = faceAt();
  const open = (p: Vector3, lean = 0.12, sw = -40) => goal(p, V(-k * 0.08, lean, 1), V(-k * 0.05, 1, -lean), sw);
  const cock = open(V(k * 0.24, 1.64, 0.05 + 0.6 * dz), 0.25, -70);
  const hit = open(Cp, 0.08);
  const reb = open(Cp.clone().add(V(k * 0.02, -0.03, -0.07)), 0.18);
  // the celebration: the hand pulled down into a fist pump at the shoulder (elbow bent, palm in)
  const pumpG = (sd: 'l' | 'r', t: number) => goal(V(sx(sd) * 0.24, lerp(1.5, 1.24, ramp(t, tCel0 + 200, tCel0 + 480)), 0.2 + 0.6 * dz), V(-sx(sd), 0, 0.15), V(0, 1, 0.25), -60);
  const frame = (t: number): GFrame => {
    const pz = pzT(t);
    const bounce = bump(t, tCel0, tCel0 + 380) + 0.6 * bump(t, tCel0 + 380, tCel0 + 720);
    const hy = C.hyStand - 0.035 * bounce - 0.01 * ramp(t, st, tUp) * (1 - ramp(t, tCel1, tDown));
    const st0 = { px: 0, pz, hy };
    const legs = { [s]: stepInOut(C, s, dz, 0, sIn[0], sIn[1], sOut[0], sOut[1], t), [o]: plantAt(C.foot[o].x, C.foot[o].z) } as { l: ReturnType<typeof plantAt>; r: ReturnType<typeof plantAt> };
    let g: Goal;
    if (t < tUp) g = blendGoal(restGoal(s, st0), cock, ramp(t, st, tUp));
    else if (t < tS0) g = shift(cock, V(0, 0.01, -0.02 * ramp(t, tUp, tS0)));
    else if (t < tC) { const u = (t - tS0) / (tC - tS0); g = blendGoal(shift(cock, V(0, 0.01, -0.02)), hit, u * u * (1.6 - 0.6 * u)); }
    else if (t < tRb) g = blendGoal(hit, reb, ss((t - tC) / (tRb - tC)));
    else if (t < tCel1) g = blendGoal(reb, shift(pumpG(s, t), V(0, -0.03 * bounce, 0)), ramp(t, tRb, tCel0 + 200));
    else g = blendGoal(pumpG(s, t), restGoal(s, st0), ramp(t, tCel1, tDown));
    const arms = { [s]: g, [o]: restGoal(o, st0) } as { l: Arm; r: Arm };
    // (on some seeds both fists pump)
    if (both) arms[o] = t < tCel0 ? restGoal(o, st0) : t < tCel1 ? blendGoal(restGoal(o, st0), shift(pumpG(o, t), V(0, -0.03 * bounce, 0)), ramp(t, tCel0, tCel0 + 300)) : blendGoal(pumpG(o, t), restGoal(o, st0), ramp(t, tCel1, tDown));
    const lean = 2 * ramp(t, st, tUp) + 3 * bump(t, tS0, tRb + 100) - 4 * bump(t, tCel0, tCel0 + 500);
    // the eyes on the partner; a glance at the hands for the strike
    const lookPt = face.clone().lerp(Cp, 0.45 * bump(t, tS0 - 150, tRb + 80));
    const nod = 8 * bump(t, tCel0 + 100, tCel0 + 450) - 6 * bump(t, tCel0 + 450, tCel1);
    return { stance: { px: 0, pz, hy, lean, legs }, arms, look: { pt: lookPt, w: 1 }, head: { pitch: nod } };
  };
  return { dur, frame, gaze: [[0, tS0 - 150], [tRb + 80, tDown + 200]], face, events: { contact: tC, release: tRb, pumps: [], pats: [] }, meet: Cp, inEnd: tS0, moveEnd: tCel1 };
}

// ---------- fist bump ----------
function fistBumpProg(C: Ctx, spec: GreetSpec, seed: number): Prog {
  const R = rng(seed * 47 + 7);
  const s = spec.side, k = sx(s), o = other(s);
  const explode = spec.explode ?? R() < 0.65;
  const st = 250, dz = 0.12;
  const sIn: [number, number] = [st, st + 400];
  const tReady = st + 650, tC = tReady + 260, tRc = tC + 110;
  const tEx1 = tRc + 420;
  const tDown = tEx1 + (explode ? 650 : 400);
  const sOut: [number, number] = [tEx1, tEx1 + 420];
  const dur = tDown + 350;
  const pzT = (t: number) => 0.6 * dz * ramp(t, st + 40, sIn[1] + 80) * (1 - ramp(t, sOut[0], sOut[1] + 80));
  // the fists meet half-way, at chest height (the knuckles: the palm point + 6 cm along the fingers)
  const Kp = V(k * 0.05, 1.24 + 0.03 * (R() - 0.5), 0.56);
  const face = faceAt();
  const fistAt = (knuck: Vector3, sw = -30) => { const fg = V(-k * 0.08, 0.02, 1).normalize(); return goal(knuck.clone().addScaledVector(fg, -0.06), V(-k, 0, -0.08), fg, sw); };
  const ready = fistAt(V(k * 0.1, 1.2, 0.3), -40);
  const tap = fistAt(Kp);
  const recoil = fistAt(Kp.clone().add(V(0, 0, -0.04)));
  // explode: the hand flies back, up and out, opening (palm out, fingers up and out), with a shake
  const blown = (t: number) => goal(V(k * 0.32, 1.42, 0.22), V(k * 0.55, 0.1, 0.85), V(k * 0.45 + 0.12 * Math.sin((2 * Math.PI * (t - tRc)) / 160) * k, 0.88, 0.1), -60);
  const frame = (t: number): GFrame => {
    const pz = pzT(t);
    const hy = C.hyStand - 0.012 * ramp(t, st, tReady) * (1 - ramp(t, tEx1, tDown));
    const st0 = { px: 0, pz, hy };
    const legs = { [s]: stepInOut(C, s, dz, 0, sIn[0], sIn[1], sOut[0], sOut[1], t), [o]: plantAt(C.foot[o].x, C.foot[o].z) } as { l: ReturnType<typeof plantAt>; r: ReturnType<typeof plantAt> };
    let g: Goal;
    if (t < tReady) g = blendGoal(restGoal(s, st0), ready, ramp(t, st, tReady));
    else if (t < tC) { const u = (t - tReady) / (tC - tReady); g = blendGoal(ready, tap, u * u * (1.5 - 0.5 * u)); }
    else if (t < tRc) g = blendGoal(tap, recoil, ss((t - tC) / (tRc - tC)));
    else if (explode) g = t < tEx1 ? blendGoal(recoil, blown(t), ramp(t, tRc, tRc + 280)) : blendGoal(blown(t), restGoal(s, st0), ramp(t, tEx1 + 150, tDown));
    else g = blendGoal(recoil, restGoal(s, st0), ramp(t, tRc, tDown));
    const arms = { [s]: g, [o]: restGoal(o, st0) } as { l: Arm; r: Arm };
    const lean = 2.5 * ramp(t, st, tReady) * (1 - ramp(t, tRc, tDown)) + 2 * bump(t, tReady, tRc);
    const lookPt = face.clone().lerp(Kp, 0.4 * bump(t, tReady - 100, tRc + 60));
    const nod = 7 * bump(t, tC - 40, tC + 300) - (explode ? 5 * bump(t, tRc + 120, tEx1 + 200) : 0);
    return { stance: { px: 0, pz, hy, lean, legs }, arms, look: { pt: lookPt, w: 1 }, head: { pitch: nod } };
  };
  return { dur, frame, gaze: [[0, tReady - 100], [tRc + 60, tDown + 200]], face, events: { contact: tC, release: tRc, pumps: [], pats: [] }, meet: Kp, inEnd: tReady, moveEnd: tEx1 };
}

// ---------- hug ----------
function hugProg(C: Ctx, spec: GreetSpec, seed: number): Prog {
  const R = rng(seed * 53 + 11);
  // the high arm (round the upper back) and the low one (round the waist); the head goes over the high arm's side
  const hi: 'l' | 'r' = R() < 0.5 ? 'r' : 'l', lo = other(hi);
  const st = 250;
  const aIn: [number, number] = [st, st + 450], bIn: [number, number] = [st + 330, st + 800];
  const dz = 0.3;
  const tOpen = st + 650, tWrap = st + 1150;
  const tSq0 = tWrap + 80, tSq1 = tSq0 + 500;
  const nPat = 3;
  const tPat0 = tSq1 + 250, patP = 330;
  const tRel = tPat0 + nPat * patP + 500;
  const aOut: [number, number] = [tRel + 320, tRel + 760], bOut: [number, number] = [tRel + 520, tRel + 980];
  const dur = bOut[1] + 550;
  const pzT = (t: number) => 0.9 * dz * ramp(t, st + 60, bIn[1]) * (1 - ramp(t, aOut[0], bOut[1]));
  // the partner's torso: their chest against ours (our chest front ~11 cm ahead of the pelvis, their half depth 12 cm);
  // they come in too: ~0.95 m to ~0.55 m
  const zc = 0.9 * dz + 0.12 + HUG_TORSO.b;
  const face0 = faceAt();
  const T = { a: HUG_TORSO.a, b: HUG_TORSO.b };
  // a hand on the partner's back (their back surface at zc + b), the palm on it facing us (-z), the fingers across
  const onBack = (sd: 'l' | 'r', y: number, x: number, lift = 0): Goal => goal(V(x, y, zc + T.b + 0.018 + lift), V(sx(sd) * 0.25, 0, -1), V(-sx(sd), sd === hi ? -0.3 : 0.05, 0.1), sd === hi ? HUG_SW.hi : HUG_SW.lo);
  const yHi = 1.32, yLo = 1.04;
  const backG = (sd: 'l' | 'r', lift = 0) => (sd === hi ? onBack(sd, yHi, sx(sd) * HUG_SW.xh, lift) : onBack(sd, yLo, sx(sd) * HUG_SW.xl, lift));
  // the open arms: wide and forward, at the partner's sides
  const openG = (sd: 'l' | 'r') => goal(V(sx(sd) * (T.a + 0.22), sd === hi ? yHi + 0.06 : yLo + 0.1, zc - 0.04), V(-sx(sd) * 0.7, 0, 0.7), V(-sx(sd) * 0.2, sd === hi ? 0.2 : -0.1, 1), sd === hi ? HUG_SW.hi : HUG_SW.lo);
  const sideG = (sd: 'l' | 'r') => goal(V(sx(sd) * (T.a + 0.08), sd === hi ? yHi : yLo, zc + T.b * 0.8), V(-sx(sd), 0, -0.5), V(-sx(sd) * 0.6, sd === hi ? -0.1 : 0, 0.8), sd === hi ? HUG_SW.hi : HUG_SW.lo);
  const pats = Array.from({ length: nPat }, (_, i) => Math.round(tPat0 + (i + 0.5) * patP));
  const frame = (t: number): GFrame => {
    const pz = pzT(t);
    const w = ramp(t, tOpen, tWrap) * (1 - ramp(t, tRel, tRel + 450));
    const rock = Math.sin((2 * Math.PI * (t - tSq0)) / 1500) * ramp(t, tSq0, tSq0 + 400) * (1 - ramp(t, tRel - 300, tRel));
    const sq = bump(t, tSq0, tSq1);
    const hy = C.hyStand - 0.02 * w - 0.008 * sq;
    const st0 = { px: 0, pz, hy };
    const legs = { [hi]: stepInOut(C, hi, dz, 0, aIn[0], aIn[1], bOut[0], bOut[1], t), [lo]: stepInOut(C, lo, dz * 0.82, 0, bIn[0], bIn[1], aOut[0], aOut[1], t) } as { l: ReturnType<typeof plantAt>; r: ReturnType<typeof plantAt> };
    const arms = {} as { l: Arm; r: Arm };
    for (const sd of ['l', 'r'] as const) {
      const r0 = restGoal(sd, st0);
      const pat = sd === hi ? pats.reduce((a, p) => a + bump(t, p - patP / 2, p + patP / 2), 0) : 0;
      const held = shift(backG(sd, 0.06 * pat), V(0, 0, -0.022 * sq));
      let g: Goal;
      if (t < tOpen) g = blendGoal(r0, openG(sd), ramp(t, st + 100, tOpen));
      else if (t < tWrap) g = blendGoal(blendGoal(openG(sd), sideG(sd), ramp(t, tOpen, tOpen + 280)), held, ramp(t, tOpen + 200, tWrap));
      else if (t < tRel) g = held;
      else g = blendGoal(blendGoal(held, sideG(sd), ramp(t, tRel, tRel + 220)), blendGoal(openG(sd), r0, ramp(t, tRel + 250, tRel + 800)), ramp(t, tRel + 150, tRel + 450));
      arms[sd] = g;
    }
    // the trunk: in a little, the squeeze, rocking side to side; the head turned over the high arm's shoulder, tilted
    const lean = 4 * w + 2.5 * sq;
    const roll = 4 * rock;
    const look = { pt: face0.clone(), w: 1 - w };
    const yaw = sx(hi) * 34 * w;
    return { stance: { px: 0, pz, hy, lean, roll, legs }, arms, look, head: { yaw, roll: -sx(hi) * 9 * w + 3 * rock, pitch: 4 * w } };
  };
  return {
    dur, frame, gaze: [[0, tOpen - 100], [tRel + 500, dur]], face: face0, events: { contact: tWrap, release: tRel, pumps: [], pats },
    torso: { x: 0, z: zc, a: T.a, b: T.b, y0: 0.95, y1: 1.45 }, inEnd: tWrap, moveEnd: tRel,
  };
}

/** Head offsets added after the aim (clamped to the joints' ranges): split between the neck and the head. */
function addHead(j: JointPose, h: GFrame['head']): void {
  if (!h) return;
  const p = h.pitch ?? 0, y = h.yaw ?? 0, r = h.roll ?? 0;
  if (!p && !y && !r) return;
  const on = (n: 'neck' | 'head', share: number) => {
    const q = eulerToQuat(j[n]).multiply(eulerToQuat([p * share, y * share, r * share] as Euler));
    j[n] = clampEuler(n, quatToEuler(q));
  };
  on('neck', 0.45);
  on('head', 0.55);
}

/** Plans and solves the greeting's frames. Pure. */
export function greetRoutine(inp: GreetInput): GreetRoutine {
  const { run, rest } = inp;
  const seed = inp.seed ?? 0;
  const C = ctxOf(rest);
  const sp = run.spec;
  const P = sp.kind === 'shake' ? shakeProg(C, sp, seed) : sp.kind === 'high_five' ? highFiveProg(C, sp, seed) : sp.kind === 'fist_bump' ? fistBumpProg(C, sp, seed) : hugProg(C, sp, seed);
  const n = Math.max(1, Math.round(P.dur / FRAME_MS));
  const beatMs = new Map<number, [number, number]>();
  const bs = run.beats;
  if (bs.length === 1) beatMs.set(bs[0].beatIndex, [0, P.dur]);
  else if (bs.length === 2) { beatMs.set(bs[0].beatIndex, [0, P.inEnd]); beatMs.set(bs[1].beatIndex, [P.inEnd, P.dur]); }
  else {
    beatMs.set(bs[0].beatIndex, [0, P.inEnd]);
    const mid = bs.slice(1, -1);
    mid.forEach((b, i) => beatMs.set(b.beatIndex, [P.inEnd + ((P.moveEnd - P.inEnd) * i) / mid.length, P.inEnd + ((P.moveEnd - P.inEnd) * (i + 1)) / mid.length]));
    beatMs.set(bs[bs.length - 1].beatIndex, [P.moveEnd, P.dur]);
  }
  const beatAt = (t: number) => { for (const [bi, [a, b]] of beatMs) if (t >= a - 1e-6 && t <= b + 1e-6) return bi; return bs[bs.length - 1].beatIndex; };
  const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const keys: GreetKey[] = [];
  const err: [number, number][] = [];
  const wrist0: { l?: Euler; r?: Euler } = {};
  const s = sp.side;
  for (let i = 1; i <= n; i++) {
    const tt = (P.dur * i) / n;
    const F = P.frame(tt);
    const sv = solveFrame(C, F, wrist0);
    for (const sd of ['l', 'r'] as const) if (!Number.isNaN(sv.err[sd])) wrist0[sd] = sv.joints[`${sd}_wrist`]; else delete wrist0[sd];
    let j = { ...sv.joints } as JointPose;
    addHead(j, F.head);
    const wIn = tt < 300 ? ss(tt / 300) : 1;
    if (wIn < 1) {
      const j2 = { ...j } as JointPose;
      for (const nm of UPPER) j2[nm] = slerpE(inp.from[nm], j[nm], wIn);
      j = j2;
    }
    keys.push({ tMs: Math.round(tt), joints: j, root: { ...sv.root }, beatIndex: beatAt(tt), kind: tt >= P.dur - 1e-6 ? 'pose' : 'hold' });
    err.push([sv.err[s], sv.err[other(s)]]);
  }
  for (const [bi, w] of beatMs) beatMs.set(bi, [Math.round(w[0]), Math.round(w[1])]);
  const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
  return {
    keys, durationMs: Math.round(P.dur), beatMs, face: [r3(P.face.x), r3(P.face.y), r3(P.face.z)], gazeMs: P.gaze.map(([a, b]) => [Math.round(a), Math.round(Math.min(b, P.dur))] as [number, number]),
    events: { contact: Math.round(P.events.contact), release: Math.round(P.events.release), pumps: P.events.pumps, pats: P.events.pats },
    ...(P.meet ? { meet: [r3(P.meet.x), r3(P.meet.y), r3(P.meet.z)] as [number, number, number] } : {}), ...(P.torso ? { torso: P.torso } : {}), err,
  };
}

/** A staged greeting (clip.greet, compile.ts; absolute ms, world): its window (the judge's moving support: the steps in and out), the partner. */
export interface ClipGreet {
  kind: GreetKind; side: 'l' | 'r'; t0: number; t1: number; air: [number, number][]; dyn: boolean;
  /** The partner's face (world) and the contact point / torso (world). */
  face: [number, number, number]; meet?: [number, number, number]; torso?: { x: number; z: number; a: number; b: number; y0: number; y1: number; yaw: number };
  events: { contact: number; release: number; pumps: number[]; pats: number[] };
  firm?: boolean; twoHand?: boolean; bow?: boolean;
}
