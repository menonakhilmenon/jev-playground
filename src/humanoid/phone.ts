// Phone calls and selfies (docs/phone.md): "talk on the phone", "answer the phone", "make a phone call", "call someone"
// and "take a selfie" are staged for the whole clip, solved per frame, with the phone drawn in the hand (props.ts
// PHONE_HAND: clip.held object 'phone', kind 'call' / 'selfie').
//
// Why (audit 1223g, out/audit-1223g, out/phone/before seeds 5401-5406): nothing put a phone in the hand or a hand on
// the ear with something in it. "talk on the phone" got hand_to_ear / scratch-like picks, and the face-contact settle
// put the palm flat on the side of the head over the ear's top (it reads as scratching the head); there was no phone,
// no talking hand and the body stood still. "take a selfie" got point_forward / reach_forward for about a second, no
// phone, and the head never turned to the hand. "look at your phone" (handlook.ts) deliberately leaves both alone.
//
// The body is solved per frame on the fall pass's body model (door.ts solveDoorFrame: fall.solveBody with the feet
// planted, or stepping round in a small turn, the pelvis shifting its weight from foot to foot), the head aimed first
// (the phone at the ear is set in THAT head's frame, so it stays on the ear through the nods and the tilt), then the
// hands through table.ts's grip solve (solveGoal / bestGrip, the swivel searched per hold so the elbow never flips):
//   - call: the phone hand to the front trouser pocket, the phone out; for a ring a startle and a look down at the
//     pocket first, then a glance at the screen and a tap to answer; for "make a call" / "call someone" a glance and
//     the free hand dialling (taps), then the wait for the answer; the phone up to the ear, the screen flat on the
//     cheek, the speaker on the ear, the elbow up and out, the head tilted toward it; while talking the free hand
//     gestures (open-palm beats in front), rests on the hip or across the belly, the weight shifts, the head nods, and
//     there is a small turn on the spot (two steps); then the phone down in front, a glance at the screen, a tap to hang
//     up, back into the pocket;
//   - selfie: out of the pocket, a glance and a tap (the camera), the arm up high in front (~45 deg up, out to the phone
//     side), the screen facing the face; the head turns up to it with a tilt, the free hand up by the cheek in a peace
//     sign (or on the hip), a hold and a tap (the shutter); a retake from another angle (higher, more central, the head
//     tilted the other way); then the phone down to look at the photo, and back into the pocket.
// No mocap; ordinary timings. Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir } from './fall.js';
import { addHead, feetOf, footSpot, pelvisOf, solveDoorFrame, type DFrame, type Step } from './door.js';
import { HandLine, Track, bestGrip, byDir, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { PALM_PT, TIPS_PT, handInHead, type HandPt } from './groom.js';
import { aimHead, eyeOf } from './handlook.js';
import { headNormal } from './face.js';
import { PHONE_HAND, phoneNormalOf, phoneScreenOf } from './props.js';
import { slerpEuler } from './motionlib/adapt.js';

/** false = the old behaviour (the beats' picks; env HUMANOID_PHONE=0). */
export const PHONE_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_PHONE !== '0' };

export type PhoneKind = 'call' | 'selfie';
export interface PhoneSpec {
  kind: PhoneKind;
  /** The phone hand. */
  side: 'l' | 'r';
  /** A call: the phone rings first (answer / pick up); the free hand dials first (make a call / call someone). */
  ring: boolean; dial: boolean;
}

// ---------- words ----------
const PH = '(?:cell ?|mobile |smart|ringing )?phone';
const POSS = '(?:the|a|his|her|their|your|my|our)';
const CALL_W = new RegExp([
  `\\btalk(?:s|ing|ed)? (?:on|into) ${POSS} ${PH}\\b`,
  `\\b(?:chat|chats|chatting|chatted|speak|speaks|speaking|spoke|argu\\w*|gossip\\w*|talk(?:s|ing|ed)?) (?:\\w+ )?on the phone\\b`,
  `\\b(?:is |be |being |while )?on the phone\\b`,
  `\\b(?:answer|answers|answering|answered) ${POSS} ${PH}\\b`,
  `\\b(?:answer|answers|answering|answered) (?:a|the|an) (?:phone |incoming )?call\\b`,
  `\\bpick(?:s|ing|ed)? up ${POSS} ${PH}\\b`,
  `\\b(?:make|makes|making|made|place|places|placing|placed|take|takes|taking|took) (?:a|an|the) (?:quick |short |long |important |urgent |business )?(?:phone )?call\\b`,
  `\\bphone call\\b`,
  `\\bcall(?:s|ing|ed)? (?:someone|somebody|a friend|home|mom|dad|(?:your|his|her|their|my) (?:mom|mother|dad|father|friend|boss|wife|husband|partner|girlfriend|boyfriend|sister|brother|grandma|grandmother|grandpa|parents|family|doctor|office))\\b`,
  `\\bphone(?:s|d)? (?:someone|somebody|a friend|home|(?:your|his|her|their|my) \\w+)\\b`,
  `\\bdial(?:s|ing|ed|led|ling)? (?:a|the) (?:phone )?number\\b`,
].join('|'));
const SELFIE_W = /\bselfies?\b/;
/** Look-alikes and other prompts: idioms, a dog called, someone in person, a selfie stick, a phone that is not held to talk. */
const NOT_PHONE = /\bphone(?:s|d)? it in\b|\bcall(?:s|ed|ing)? it (?:a day|a night|quits)\b|\bcall(?:s|ed|ing)? (?:out|off|back to)\b|\bclose call\b|\bcall(?:s|ed|ing)? (?:for |to )?(?:a|the|your|his|her|their|my) (?:dog|cat|puppy|horse|pet|kids?|children)\b|\bin person\b|\bface to face\b|\bselfie[- ]sticks?\b|\bcurtain call\b|\broll call\b|\bcall(?:s|ed|ing)? the shots?\b|\bwake[- ]up call\b|\bcall(?:s|ed|ing)? (?:a )?(?:taxi|cab)\b|\bthrow\w*|\btoss\w*|\bdrop\w*|\bsmash\w*/;
/** Moving / seated prompts: left to the router. */
const NOT_STAGE = /\bwalk\w*|\brun(?:s|ning)?\b|\bjog\w*|\bjump\w*|\bdanc\w*|\bsit(?:s|ting)?\b|\bseated\b|\blie down\b|\blying\b|\bdriv\w*|\bcycl\w*|\bbik\w*/;
const RING_W = /\banswer\w*|\bpick\w* up\b|\bring\w*|\bincoming\b/;
const DIAL_W = /\bmak\w* (?:a|an|the) (?:\w+ )?(?:phone )?call\b|\bplac\w* (?:a|an|the) (?:\w+ )?call\b|\bcall(?:s|ing|ed)? (?!it\b)\w+|\bphone(?:s|d)? (?:someone|somebody|a friend|home|(?:your|his|her|their|my) \w+)\b|\bdial\w*/;

/** The phone gesture a prompt names, or undefined. */
export function phoneOf(text: string, hand?: string): PhoneSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!s.trim() || NOT_PHONE.test(s) || NOT_STAGE.test(s)) return undefined;
  let kind: PhoneKind | undefined;
  const c = s.search(CALL_W), f = s.search(SELFIE_W);
  if (c >= 0 && (f < 0 || c < f)) kind = 'call';
  else if (f >= 0) kind = 'selfie';
  if (!kind) return undefined;
  const named = /\bleft hand(?:ed)?\b|\bleft-handed\b|\b(?:with|in) (?:the |your |his |her |their |my )?left\b/.test(s) ? 'l' : /\bright hand\b/.test(s) ? 'r' : undefined;
  const side: 'l' | 'r' = named ?? (hand === 'left' ? 'l' : 'r');
  const ring = kind === 'call' && RING_W.test(s);
  return { kind, side, ring, dial: kind === 'call' && !ring && DIAL_W.test(s) };
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface PhoneBeat { beatIndex: number; budgetMs?: number }
export interface PhoneRun { spec: PhoneSpec; beats: PhoneBeat[] }

/** The phone run: every beat of the clip (the prompt names the call / the selfie; it is the whole clip). */
export function phoneRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): PhoneRun | undefined {
  if (!PHONE_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const hand = d.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right');
  const spec = phoneOf(d.prompt, /\bleft\b/.test((d.prompt ?? '').toLowerCase()) ? hand : undefined);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function phoneParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Timing and geometry (ms, m, deg). The ear: the speaker on the ear point of the head ellipsoid (face.ts FACE_POINTS
 * ear), the screen `earOff` off the skin, the phone's long axis ~50 deg forward of vertical (toward the mouth), the head
 * rolled ~8 deg into it. Talking: free-hand beats ~0.45 s, the weight shifting every ~2-2.8 s by ~3.5 cm, nods every
 * ~1.6-3 s. Selfie: the screen ~0.55 m out from the shoulder, ~45 deg up and ~25 deg out to the phone side.
 */
export const PHONE = {
  blendIn: 420,
  ring: { startle: 160, look: 650, hold: 350 },
  pocket: 620, dip: 220, pull: 380,
  glance: { up: 600, hold: 650, tap: 300, taps: 1 },
  dial: { taps: 4, every: 230, wait: 1100 },
  ear: { up: 680, off: 0.007, inward: 8, ang: [44, 56] as const, tilt: [7, 10] as const, down: 620 },
  talk: { min: 4500, max: 7200, beat: 450, shift: 0.035, shiftMs: [2000, 2800] as const, nodEvery: [1600, 3000] as const, nod: 7, turn: [24, 34] as const, step: 480 },
  end: { look: 650, tap: 380, pocket: 650, rest: 520 },
  selfie: { up: 720, dist: 0.56, maxReach: 0.585, el: [22, 26] as const, az: [18, 25] as const, hold: [1600, 2000] as const, shot: 240, retakeEl: [12, 16] as const, retakeAz: [34, 40] as const, retakeHold: [1300, 1600] as const, move: 650, tilt: [9, 13] as const, photo: 1500 },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
type Root = { x: number; y: number; z: number; yaw: number };

// ---------- frames of the posed body ----------
interface Fr { o: Vector3; r: Vector3; u: Vector3; f: Vector3 }
const frameOf = (g: FkResult, j: 'chest' | 'hips' | 'head'): Fr => ({ o: g.pos[j].clone(), r: V(1, 0, 0).applyQuaternion(g.rot[j]), u: V(0, 1, 0).applyQuaternion(g.rot[j]), f: V(0, 0, 1).applyQuaternion(g.rot[j]) });
const at = (F: Fr, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Fr, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();
/** A goal from the fingers `f` and the palm normal `n`. */
function fnGoal(s: 'l' | 'r', pt: Vector3, e: HandPt, f: Vector3, n: Vector3, sw = 20): Goal {
  const F = f.clone().normalize();
  return { side: s, pt, e, fingers: F, palm: ortho(n, F), sw };
}
/** The hand as it is (the arm at rest from the body solve): a goal that keeps it there. */
function asIs(g: FkResult, s: 'l' | 'r'): Goal {
  const q = g.rot[`${s}_wrist`];
  const palm = V(-k_(s), 0, 0).applyQuaternion(q), fingers = V(0, -1, 0).applyQuaternion(q);
  const pt = g.pos[`${s}_wrist`].clone().addScaledVector(fingers, PALM_PT[1]).add(V(0, 0, PALM_PT[2]).applyQuaternion(q));
  return { side: s, pt, e: PALM_PT, fingers, palm, sw: 20 };
}

/** The ear point and its outward normal (head frame) for the phone side. */
export function earOf(s: 'l' | 'r'): { p: Vector3; n: Vector3 } {
  const p: [number, number, number] = [k_(s) * 0.093, 0.1, 0.004];
  return { p: V(...p), n: headNormal(p) };
}

// ---------- the routine ----------
export interface PhoneKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold' }
export interface PhoneHeldRec { object: 'phone' | 'peace'; kind: 'call' | 'selfie' | 'peace'; side: 'l' | 'r'; t0: number; t1: number }
export interface PhoneEvents {
  /** The phone at the ear (call). */
  ear?: [number, number];
  /** Glances at the screen (the gaze on it). */
  screen: [number, number][];
  /** Taps on the screen (the free fingertip) / the shutter (selfie). */
  taps: number[]; shots: number[];
  /** The selfie's poses (the arm up, the screen toward the face). */
  poses: [number, number][];
  /** Free-hand gesture beats while talking; nods; weight shifts; the steps of the turn. */
  gestures: number; nods: number; shifts: number; steps: [number, number][];
  /** The ring's startle. */
  ring?: number;
  /** The phone out of / back in the pocket. */
  out: number; away?: number;
}
export interface PhoneRoutine {
  keys: PhoneKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  held: PhoneHeldRec[];
  events: PhoneEvents;
  /** Per key: the phone hand's effector miss (m) where it holds its target (NaN = moving); the hand's depth in the head (m, > 0 = inside). */
  err: number[]; pen: number[];
}
export interface PhoneInput { run: PhoneRun; from: JointPose; rest: JointPose; seed?: number }

/** The elbow swivel (and the grip's roll about `axis`) that best put a hand on a goal: on target, out of the head and torso, the elbow so. */
function searchGrip(j: JointPose, root: Root, goal: Goal, opts: { rolls?: number[]; axis?: Vector3; shape: (g: FkResult) => number; sws?: number[] }): Grip {
  let best = { roll: 0, sw: goal.sw, v: Infinity };
  const rolls = opts.axis ? opts.rolls ?? [0] : [0];
  for (const roll of rolls) for (const sw of opts.sws ?? [-160, -140, -120, -100, -80, -60, -40, -20, 0, 20, 40, 60, 80, 100, 120, 140]) {
    const gl = rollG({ ...goal, sw }, opts.axis, roll);
    const r = solveGoal(j, root, gl);
    const g = fkFull({ ...j, ...r.arm } as JointPose, root);
    const pen = Math.max(0, handInHead(g, goal.side) + 0.004);
    // the palm's (the screen's) direction matters as much as its place: the wrist's range may not reach it
    const palm = V(-k_(goal.side), 0, 0).applyQuaternion(g.rot[`${goal.side}_wrist`]);
    const pe = 1 - palm.dot(gl.palm.clone().normalize());
    const v = r.err * 80 + pe * 4 + Math.max(0, r.clash + 0.005) * 60 + pen * 150 + opts.shape(g) + Math.abs(roll) / 300 + Math.abs(sw - 20) / 600;
    if (v < best.v) best = { roll, sw, v };
  }
  return { roll: best.roll, sw: best.sw, tilt: 0, az: 0 };
}
function rollG(g: Goal, axis: Vector3 | undefined, deg: number): Goal {
  if (!axis || !deg) return g;
  const q = new Quaternion().setFromAxisAngle(axis.clone().normalize(), deg * DEG);
  return { ...g, fingers: g.fingers.clone().applyQuaternion(q), palm: g.palm.clone().applyQuaternion(q) };
}

export function phoneRoutine(inp: PhoneInput): PhoneRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 6151);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const budget = run.beats.reduce((s, b) => s + (b.budgetMs ?? 1500), 0);
  const s = spec.side, k = k_(s), fs = other(s), kf = -k;
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  // body tracks: trunk lean / roll / twist, the weight shift (m, + = toward the left foot), the heading (deg), a knee dip
  const lean = new Track(0), roll = new Track(0), twist = new Track(0), shift = new Track(0), dip = new Track(0);
  // head tracks (deg, on top of the aim): pitch (+ down), yaw (+ left), roll (+ toward the right); the aim's weight; the
  // screen look's weight (applied after the hands: the eyes on the phone)
  const hp = new Track(0), hy = new Track(0), hr = new Track(0), lw = new Track(0), sl = new Track(0);
  /** A thumb press on the shutter (a small wrist nod). */
  const press = new Track(0);
  /** Points the head is aimed at (when `lw` > 0; in the body's heading frame, from the pelvis). */
  const lookPts: { t: number; p: Vector3 }[] = [];
  const yawK: [number, number][] = [[0, 0]];
  const steps: Step[] = [];
  const held: PhoneHeldRec[] = [];
  const ev: PhoneEvents = { screen: [], taps: [], shots: [], poses: [], gestures: 0, nods: 0, shifts: 0, steps: [], out: 0 };
  const P = PHONE;
  const Ls = lines[s], Lf = lines[fs];
  const rest_: GoalFn = (_t, g) => asIs(g, s);
  const restF: GoalFn = (_t, g) => asIs(g, fs);
  /** Hand-terms screen centre and the phone's long axis for this clip's grip. */
  const PH_ = PHONE_HAND[spec.kind];
  const NH = phoneNormalOf(spec.kind);
  const scr: HandPt = [PH_.c[0] + PHONE_HAND.t * NH[0], PH_.c[1] + PHONE_HAND.t * NH[1], PH_.c[2]];
  /** A goal: the screen's centre on `pt` facing `n`, its long axis near `up` (the grip may roll about `n`). */
  const screenAt = (pt: Vector3, n: Vector3, up: Vector3, sw: number): Goal => {
    if (spec.kind === 'call') return { ...fnGoal(s, pt, scr, ortho(up, n), n, sw), axis: n.clone() };
    // (selfie: the screen's normal is tipped from the palm's; the thumb side, the long axis, near `up`)
    const g0 = byDir(s, pt, scr, NH, n, up, sw);
    // byDir puts the fingers near `up`; the long axis is the thumb side: turn the grip 90 deg about the normal
    return { ...rollG(g0, n, k * 90), axis: n.clone() };
  };

  // ---- goals ----
  /** The phone in the front trouser pocket (the phone side): the fingers down into it, the palm on the thigh. */
  const pocketG = (depth: number): GoalFn => (_t, g) => {
    const H = frameOf(g, 'hips');
    const pt = at(H, k * 0.115, -0.085 - depth, 0.085);
    return fnGoal(s, pt, TIPS_PT, dir(H, k * 0.1, -1, 0.15), dir(H, -k * 0.55, 0, -0.85), 10);
  };
  /** The screen in front of the chest, ~30 cm from the eyes, facing them. */
  const screenG: GoalFn = (_t, g) => {
    const Cf = frameOf(g, 'chest');
    const pt = at(Cf, k * 0.02, 0.07, 0.3);
    const n = eyeOf(g).sub(pt).normalize();
    return screenAt(pt, n, Cf.u.clone().addScaledVector(Cf.f, 0.2), 10);
  };
  /** The screen (world) and its normal from the posed phone hand. */
  const screenNow = (g: FkResult) => phoneScreenOf(g, s, spec.kind);
  /** The free fingertip on the screen (lift = off it along the normal). */
  const tapG = (lift: () => number): GoalFn => (_t, g) => {
    const sc = screenNow(g);
    const Cf = frameOf(g, 'chest');
    const pt = sc.p.clone().addScaledVector(sc.n, 0.006 + lift()).addScaledVector(Cf.r, kf * 0.005);
    const fingers = sc.n.clone().negate().multiplyScalar(0.75).addScaledVector(Cf.r, -kf * 0.5).addScaledVector(Cf.u, -0.25).normalize();
    return fnGoal(fs, pt, TIPS_PT, fingers, Cf.u.clone().negate().addScaledVector(sc.n, -0.3), 20);
  };
  /** The phone flat on the cheek, the speaker on the ear (the head frame of the posed body: it follows the head). */
  const earAng = rr(P.ear.ang);
  const earAt = (out: number): GoalFn => (_t, g) => {
    const hq = g.rot.head, ho = g.pos.head;
    const E = earOf(s);
    const top = V(0, Math.cos(earAng * DEG), -Math.sin(earAng * DEG)).applyQuaternion(hq);
    // the screen's plane turned in about the long axis (its front edge toward the cheek, which curves away ahead of the ear)
    const n = E.n.clone().applyQuaternion(hq).applyQuaternion(new Quaternion().setFromAxisAngle(top, k * P.ear.inward * DEG)).normalize();
    const p = E.p.clone().applyQuaternion(hq).add(ho);
    const spk: HandPt = [scr[0], PH_.c[1] + PHONE_HAND.spk, PH_.c[2]];
    // (`out`: off the ear along its normal and a little forward, the approach)
    return fnGoal(s, p.addScaledVector(n, P.ear.off + out).addScaledVector(V(0, 0, 1).applyQuaternion(hq), out * 0.5), spk, ortho(top, n), n.clone().negate(), 40);
  };
  const earG = earAt(0);
  /** The free hand on the hip (the palm on the waist's side, the fingers forward-down, the elbow out). */
  const hipG: GoalFn = (_t, g) => {
    const H = frameOf(g, 'hips');
    return fnGoal(fs, at(H, kf * 0.165, 0.06, 0.01), PALM_PT, dir(H, kf * 0.1, -0.55, 0.85), dir(H, -kf, 0, 0), 30);
  };
  /** The free forearm across the belly (the palm on it). */
  const acrossG: GoalFn = (_t, g) => {
    const H = frameOf(g, 'hips');
    return fnGoal(fs, at(H, -kf * 0.04, 0.17, 0.14), PALM_PT, dir(H, -kf, 0.1, 0.15), dir(H, 0, 0.05, -1), 20);
  };
  /** A talking hand: open palm up and in, in front at the waist, beating up / out. */
  const gestT0: number[] = [];
  const gestG = (amp: () => number, out: number): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest');
    const a = amp();
    const pt = at(Cf, kf * (0.17 + out + 0.03 * a), -0.24 + 0.05 * a, 0.3 + 0.02 * a);
    return fnGoal(fs, pt, PALM_PT, dir(Cf, kf * 0.35, 0.15, 1), dir(Cf, -kf * 0.5, 0.85 - 0.3 * a, 0.2), 20);
  };
  /** The selfie: the screen ~46 cm from the eyes, `el` deg above their line and `az` deg out to the phone side (pulled in to the arm's reach), facing them. */
  const selfieG = (el: number, az: number): GoalFn => (_t, g) => {
    const H = frameOf(g, 'hips');
    const fw = ortho(H.f, V(0, 1, 0)), lt = new Vector3().crossVectors(V(0, 1, 0), fw).normalize();
    const d = fw.clone().multiplyScalar(Math.cos(az * DEG) * Math.cos(el * DEG)).addScaledVector(lt, k * Math.sin(az * DEG) * Math.cos(el * DEG)).addScaledVector(V(0, 1, 0), Math.sin(el * DEG));
    const eye = eyeOf(g), sh = g.pos[`${s}_shoulder`];
    let pt = eye.clone().addScaledVector(d, P.selfie.dist);
    for (let q = 0; q < 8 && pt.distanceTo(sh) > P.selfie.maxReach; q++) pt = eye.clone().addScaledVector(d, P.selfie.dist * (1 - 0.04 * (q + 1)));
    return screenAt(pt, eye.clone().sub(pt).normalize(), V(0, 1, 0), 20);
  };
  /** The free hand up by the cheek (the peace sign toward the phone). */
  const peaceG: GoalFn = (_t, g) => {
    const Hd = frameOf(g, 'head');
    const pt = at(Hd, kf * 0.17, 0.02, 0.1);
    const toPhone = screenNow(g).p.sub(pt).normalize();
    return fnGoal(fs, pt, PALM_PT, ortho(V(0, 1, 0).addScaledVector(Hd.r, kf * 0.25), toPhone), toPhone, 40);
  };

  // ---- the program ----
  let t = 0;
  Ls.hold('rest', 1, rest_);
  Lf.hold('rest', 1, restF);
  lookPts.push({ t: 0, p: V(0, 1.55, 2.5) });
  lw.to(0, 1, 0.6);
  hp.to(0, 1, 4);
  /** A glance at the screen (the head and the eyes on it) over [a, b]. */
  const glance = (a: number, b: number) => { sl.to(a, a + 260, 1); sl.to(b - 220, b, 0); ev.screen.push([Math.round(a + 120), Math.round(b - 100)]); };
  /** The free hand's current hold (its timeline continues from it under the same name: one grip per name). */
  let fCur: { name: string; fn: GoalFn } = { name: 'rest', fn: restF };
  const fHoldTo = (t1: number) => { if (t1 > Lf.t) Lf.hold(fCur.name, t1 - Lf.t, fCur.fn); };
  const fMove = (name: string, dur: number, fn: GoalFn, holdMs = 0) => { Lf.move(name, dur, fn, holdMs); fCur = { name, fn }; };
  /** Free-hand taps on the screen from t0 (n taps), then the hand back to rest; returns the time it is back. */
  const taps = (t0: number, n: number, every = 260): number => {
    const lift = new Track(0.035);
    fHoldTo(t0);
    fMove('tap', 380, tapG(() => 0.035));
    const ta = Lf.t;
    for (let q = 0; q < n; q++) { const u = ta + q * every; lift.to(u, u + every * 0.45, 0).to(u + every * 0.45, u + every, 0.035); ev.taps.push(Math.round(u + every * 0.45)); }
    Lf.hold('tap', n * every + 40, tapG(() => lift.at(curT)));
    fMove('rest', 420, restF);
    return Lf.t;
  };
  /** The phone out of the pocket (from t): reach, dip in, pull out; the phone is shown from the dip. */
  const outOfPocket = () => {
    Ls.hold('rest', Math.max(1, t - Ls.t), rest_);
    Ls.move('pocket', P.pocket, pocketG(0));
    Ls.move('pocket', P.dip, pocketG(0.03));
    ev.out = Math.round(Ls.t);
    hp.to(t + 200, t + P.pocket, 22); hy.to(t + 200, t + P.pocket, k * 12);
    t = Ls.t;
  };
  let curT = 0;

  if (spec.kind === 'call') {
    if (spec.ring) {
      // the ring: a startle (the shoulders and the head jerk), a look down at the pocket
      ev.ring = 250;
      lean.to(250, 250 + P.ring.startle, -2.5).to(250 + P.ring.startle, 900, 1);
      hy.to(250, 250 + P.ring.startle, k * 6); hp.to(250, 250 + P.ring.startle, -5);
      hp.to(250 + P.ring.startle, 250 + P.ring.startle + P.ring.look, 26); hy.to(250 + P.ring.startle, 250 + P.ring.startle + P.ring.look, k * 16);
      t = 250 + P.ring.startle + P.ring.look + P.ring.hold;
    } else t = 200;
    outOfPocket();
    const pulled = t;
    if (spec.ring || spec.dial) {
      // to the screen: a glance at who is calling / the number, a tap (answer) or dialling
      Ls.move('screen', P.glance.up, screenG);
      hp.to(pulled, pulled + 300, 0); hy.to(pulled, pulled + 300, 0);
      glance(pulled + 150, pulled + P.glance.up + P.glance.hold + (spec.dial ? P.dial.taps * P.dial.every + 700 : P.glance.tap + 600));
      const tapAt = pulled + P.glance.up + 250;
      const back = taps(tapAt, spec.dial ? P.dial.taps : 1, spec.dial ? P.dial.every : 280);
      Ls.hold('screen', Math.max(1, back - 300 - Ls.t), screenG);
      t = Ls.t;
    } else {
      // already talking: straight up to the ear from the pocket
      hp.to(pulled, pulled + 300, 0); hy.to(pulled, pulled + 300, 0);
    }
    // to the ear: the head tilts into the phone
    const tilt = rr(P.ear.tilt);
    // (by way of a point beside the ear: the phone never sweeps through the face)
    Ls.move('earA@ear', P.ear.up * 0.62, earAt(0.07));
    Ls.move('ear', P.ear.up * 0.38, earG);
    hr.to(t, t + P.ear.up, -k * tilt);
    hp.to(t, t + P.ear.up, 3);
    lookPts.push({ t: t + 200, p: V(-k * 0.4, 1.45, 2.4) });
    lw.to(t, t + P.ear.up, 0.85);
    t = Ls.t;
    const earT0 = t;
    if (spec.dial) {
      // waiting for the answer: a look up and away, then "hello" (a nod)
      hy.to(t, t + 400, kf * 14); hp.to(t, t + 400, -3);
      t += P.dial.wait;
      hy.to(t - 250, t + 150, 0); hp.to(t - 250, t, 3);
    }
    // ---- talking ----
    const talk = Math.round(Math.max(P.talk.min, Math.min(P.talk.max, budget * 0.75)));
    const tEnd = t + talk;
    // the free hand: hip / gesture / across / gesture ... (1.3-2.2 s each), starting from where it is
    const states: ('hip' | 'gest' | 'across')[] = [];
    {
      const seq = R() < 0.5 ? ['gest', 'hip', 'gest', 'across', 'gest', 'hip'] : ['hip', 'gest', 'across', 'gest', 'hip', 'gest'];
      for (const x of seq) states.push(x as 'hip' | 'gest' | 'across');
    }
    let u = Math.max(t - 300, Lf.t);
    fHoldTo(u);
    let si = 0;
    while (u < tEnd - 900 && si < states.length) {
      const st = states[si++];
      const dur = Math.min(tEnd - 300 - u, lerp(1350, 2200, R()));
      if (dur < 700) break;
      if (st === 'hip') fMove('hip', 480, hipG, Math.max(1, dur - 480));
      else if (st === 'across') fMove('across', 480, acrossG, Math.max(1, dur - 480));
      else {
        const amp = new Track(0);
        const t0 = Lf.t + 420;
        const n = Math.max(2, Math.floor((dur - 500) / P.talk.beat));
        for (let q = 0; q < n; q++) { const a = t0 + q * P.talk.beat; amp.to(a, a + P.talk.beat * 0.4, 1).to(a + P.talk.beat * 0.4, a + P.talk.beat, 0.1); gestT0.push(a); }
        const out = (R() - 0.5) * 0.06;
        Lf.move(`gest${si}@gest`, 420, gestG(() => 0, out));
        Lf.hold(`gest${si}@gest`, Math.max(1, dur - 420), gestG(() => amp.at(curT), out));
        fCur = { name: `gest${si}@gest`, fn: gestG(() => 0, out) };
        ev.gestures += n;
      }
      u = Lf.t;
    }
    fMove('rest', 520, restF);
    // the weight shifts from foot to foot (the trunk counter-rolling a little), nods, the head turning as it listens
    let w = t + 300, side = R() < 0.5 ? 1 : -1;
    while (w < tEnd - 800) {
      const d = rr(P.talk.shiftMs);
      shift.to(w, w + 650, side * P.talk.shift);
      roll.to(w, w + 650, -side * 2);
      side = -side; ev.shifts++;
      w += d;
    }
    shift.to(tEnd - 700, tEnd, 0); roll.to(tEnd - 700, tEnd, 0);
    let nT = t + 500;
    while (nT < tEnd - 600) {
      const dn = P.talk.nod * (0.7 + 0.5 * R());
      hp.to(nT, nT + 180, 3 + dn).to(nT + 180, nT + 400, 1).to(nT + 400, nT + 580, 3 + dn * 0.7).to(nT + 580, nT + 800, 3);
      hy.to(nT, nT + 600, (R() - 0.5) * 12);
      ev.nods++;
      nT += rr(P.talk.nodEvery);
    }
    // a small turn on the spot (two steps) mid-call, and back near the end in a long call
    const turnTo = (t0: number, yaw: number) => {
      const lead: 'l' | 'r' = yaw > 0 ? 'l' : 'r';
      const tl: 'l' | 'r' = other(lead);
      steps.push({ s: lead, t0, t1: t0 + P.talk.step, to: footSpot(C, lead, { x: 0, z: 0, yaw }), arc: 0.035 });
      steps.push({ s: tl, t0: t0 + P.talk.step - 100, t1: t0 + 2 * P.talk.step - 100, to: footSpot(C, tl, { x: 0, z: 0, yaw }), arc: 0.035 });
      yawK.push([t0, yawK[yawK.length - 1][1]], [t0 + 2 * P.talk.step, yaw]);
      ev.steps.push([Math.round(t0), Math.round(t0 + 2 * P.talk.step - 100)]);
    };
    const turn = (R() < 0.5 ? 1 : -1) * rr(P.talk.turn);
    const tTurn = t + talk * (0.3 + 0.1 * R());
    turnTo(tTurn, turn);
    if (talk > 5600) turnTo(tTurn + talk * 0.4, 0);
    t = tEnd;
    // ---- the end: the phone down in front, a glance and a tap (hang up), back into the pocket ----
    Ls.hold('ear', Math.max(1, t - Ls.t), earG);
    hr.to(t, t + P.ear.down, 0);
    Ls.move('earA@ear', P.ear.down * 0.38, earAt(0.07));
    Ls.move('screen', P.ear.down * 0.62, screenG);
    lw.to(t, t + P.ear.down, 0.6);
    const tS = Ls.t;
    ev.ear = [Math.round(earT0), Math.round(t)];
    glance(tS - 200, tS + P.end.look + P.end.tap + 380);
    hp.to(t, tS, 0); hy.to(t, tS, 0);
    taps(tS + 150, 1, 300);
    Ls.hold('screen', P.end.look + P.end.tap, screenG);
    t = Ls.t;
    Ls.move('pocket', P.end.pocket, pocketG(0.03));
    hp.to(t, t + P.end.pocket, 16); hy.to(t, t + P.end.pocket, k * 8);
    ev.away = Math.round(Ls.t);
    Ls.move('rest', P.end.rest, rest_);
    hp.to(Ls.t - 200, Ls.t + 200, 4); hy.to(Ls.t - 200, Ls.t + 200, 0);
    t = Ls.t + 450;
  } else {
    // ---- selfie ----
    t = 200;
    outOfPocket();
    const pulled = t;
    Ls.move('screen', P.glance.up, screenG);
    hp.to(pulled, pulled + 300, 0); hy.to(pulled, pulled + 300, 0);
    glance(pulled + 150, pulled + P.glance.up + 1050);
    const back = taps(pulled + P.glance.up + 200, 1, 280);
    Ls.hold('screen', Math.max(1, back - 350 - Ls.t), screenG);
    t = Ls.t;
    const shots: { el: number; az: number; tilt: number; peace: boolean; hold: number }[] = [
      { el: rr(P.selfie.el), az: rr(P.selfie.az), tilt: rr(P.selfie.tilt), peace: R() < 0.75, hold: rr(P.selfie.hold) },
    ];
    const retake = budget > 4200 || R() < 0.6;
    if (retake) shots.push({ el: rr(P.selfie.retakeEl), az: rr(P.selfie.retakeAz), tilt: -rr(P.selfie.tilt) * 0.8, peace: !shots[0].peace || R() < 0.4, hold: rr(P.selfie.retakeHold) });
    shots.forEach((sh, i) => {
      const nm = `selfie${i}`;
      const g = selfieG(sh.el, sh.az);
      Ls.move(nm, i === 0 ? P.selfie.up : P.selfie.move, g);
      const tA = Ls.t;
      // the head up to the screen, tilted (a pose); the trunk leans a little toward it
      sl.to(t, tA - 120, 1);
      hr.to(t, tA, -k * sh.tilt);
      hp.to(t, tA, -3);
      lean.to(t, tA, -2); twist.to(t, tA, k * 6);
      const hold = sh.hold;
      // the free hand: a peace sign by the cheek, else on the hip
      const fg = sh.peace ? peaceG : hipG;
      const fnm = sh.peace ? 'peace' : 'hip';
      fHoldTo(t);
      if (fCur.name !== fnm) fMove(fnm, Math.max(400, tA - t - 50), fg);
      fHoldTo(tA + hold);
      if (sh.peace) held.push({ object: 'peace', kind: 'peace', side: fs, t0: Math.round(tA - 150), t1: Math.round(tA + hold) });
      // hold, the shutter tapped in the middle of it
      const shot = tA + hold * 0.6;
      press.to(shot - P.selfie.shot / 2, shot, 1).to(shot, shot + P.selfie.shot / 2, 0);
      ev.shots.push(Math.round(shot));
      Ls.hold(nm, hold, g);
      ev.poses.push([Math.round(tA), Math.round(tA + hold)]);
      t = Ls.t;
    });
    // down to look at the photo
    fMove('rest', 520, restF);
    Ls.move('screen', P.selfie.move, screenG);
    hr.to(t, t + P.selfie.move, k * 3); hp.to(t, t + P.selfie.move, 0); lean.to(t, t + P.selfie.move, 1); twist.to(t, t + P.selfie.move, 0);
    sl.to(t, t + P.selfie.move, 1);
    Ls.hold('screen', P.selfie.photo, screenG);
    ev.screen.push([Math.round(t + P.selfie.move - 150), Math.round(Ls.t - 100)]);
    t = Ls.t;
    sl.to(t - 200, t + 100, 0);
    hr.to(t, t + 300, 0);
    Ls.move('pocket', P.end.pocket, pocketG(0.03));
    hp.to(t, t + P.end.pocket, 16); hy.to(t, t + P.end.pocket, k * 8);
    ev.away = Math.round(Ls.t);
    Ls.move('rest', P.end.rest, rest_);
    hp.to(Ls.t - 200, Ls.t + 200, 4); hy.to(Ls.t - 200, Ls.t + 200, 0);
    t = Ls.t + 450;
  }
  held.unshift({ object: 'phone', kind: spec.kind, side: s, t0: ev.out, t1: ev.away ?? -1 });

  // ---------- frames ----------
  const total = Math.round(Math.max(t, 1500));
  Ls.hold('rest', Math.max(1, total - Ls.t + 50), rest_);
  fHoldTo(total + 50);
  const keys: PhoneKey[] = [];
  const errs: number[] = [], pens: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  lookPts.sort((a, b) => a.t - b.t);
  const lookAtT = (tt: number): Vector3 => {
    let i = 0;
    for (let q = 0; q < lookPts.length; q++) if (lookPts[q].t <= tt) i = q;
    const a = lookPts[i], b = lookPts[i + 1];
    if (b && tt > b.t - 400) return a.p.clone().lerp(b.p, ss((tt - (b.t - 400)) / 400));
    return a.p.clone();
  };
  // the heading's track (piecewise smooth between the keys)
  yawK.sort((a, b) => a[0] - b[0]);
  const yawAt = (tt: number) => { let v = yawK[0][1]; for (let i = 1; i < yawK.length; i++) { const [ta, va] = yawK[i - 1], [tb, vb] = yawK[i]; if (tt <= ta) break; v = tt >= tb ? vb : va + (vb - va) * ss((tt - ta) / Math.max(1, tb - ta)); } return v; };
  const feet = feetOf(C, steps), pel = pelvisOf(C, feet);
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const toLocal = (root: Root, p: Vector3) => yawV(-root.yaw, V(p.x - root.x, 0, p.z - root.z)).setY(p.y - root.y);
  /** The grip search per hold (the phone at the ear: the elbow up and out; the selfie: the arm reaching up in front). */
  const gripFor = (sd: 'l' | 'r', name: string, j: JointPose, root: Root, goal: Goal): Grip => {
    if (sd === s && name.startsWith('ear')) {
      return searchGrip(j, root, goal, { shape: (g) => {
        const e = g.pos[`${s}_elbow`], sh = g.pos[`${s}_shoulder`];
        const Cf = frameOf(g, 'chest');
        const out = e.clone().sub(sh).dot(Cf.r) * k;
        const fwd = e.clone().sub(sh).dot(Cf.f);
        // the elbow out to the side and up near the shoulder's height (not tucked down on the chest, not over the head)
        return Math.abs(e.y - (sh.y - 0.05)) * 3 + Math.max(0, 0.1 - out) * 6 + Math.max(0, fwd - 0.3) * 4;
      } });
    }
    if (sd === s && name.startsWith('selfie')) {
      return searchGrip(j, root, goal, { axis: goal.axis, rolls: [-60, -30, 0, 30, 60, 90, 120, 150, 180], sws: [-100, -80, -60, -40, -20, 0, 20, 40, 60], shape: (g) => {
        const e = g.pos[`${s}_elbow`], sh = g.pos[`${s}_shoulder`], w = g.pos[`${s}_wrist`];
        // the elbow a little under / out of the shoulder-wrist line (never swung up over it); the phone upright
        // (portrait: its long axis, the thumb side, near the vertical in the screen's plane)
        const line = w.clone().sub(sh).normalize();
        const off = e.clone().sub(sh).addScaledVector(line, -e.clone().sub(sh).dot(line));
        const sc = phoneScreenOf(g, s, 'selfie');
        const upr = ortho(V(0, 1, 0), sc.n);
        return Math.max(0, off.y) * 6 + off.length() * 1.5 + (1 - sc.up.dot(upr)) * 0.6;
      } });
    }
    return bestGrip(j, root, goal);
  };
  for (let i = 0; i <= nF; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    curT = tt;
    const yaw = yawAt(tt);
    const lat = yawV(yaw, V(shift.at(tt), 0, 0));
    const F: DFrame = { px: pel.x(tt) + lat.x, pz: pel.z(tt) + lat.z, hy: C.hyStand - dip.at(tt), yaw, lean: lean.at(tt), roll: roll.at(tt), twist: twist.at(tt), legs: feet.at(tt), arms: { l: REST, r: REST } };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    // the head before the hands (the ear goal is in its frame): aimed at the look point, the offsets on top
    const lwt = lw.at(tt);
    if (lwt > 0.001) {
      // (the look points are in the body's heading frame: they turn with it)
      const lp = lookAtT(tt), lpw = yawV(yaw, V(lp.x, 0, lp.z));
      const a = aimHead(j, toLocal(root, V(F.px + lpw.x, lp.y, F.pz + lpw.z)));
      j.neck = slerpEuler(j.neck, a.neck, lwt);
      j.head = slerpEuler(j.head, a.head, lwt);
    }
    const offs = { pitch: hp.at(tt), yaw: hy.at(tt), roll: hr.at(tt) };
    addHead(j, offs);
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    // the arms are solved in the root's own frame (no heading: floorreach's mirrored right-arm solve keeps the yaw
    // unmirrored), the goals turned into it
    const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm), ...(gl.axis ? { axis: yawV(-root.yaw, gl.axis) } : {}) });
    for (const sd of [s, fs] as const) {
      if (sd === fs) g = fkFull(j, root);
      const fix = (name: string, goal: Goal): Goal => {
        const key = `${sd}:${name.includes('@') ? name.split('@')[1] : name}`;
        let c = grips.get(key);
        if (!c) { c = gripFor(sd, key.split(':')[1], j, rootL, loc(goal)); grips.set(key, c); }
        if (sd === s && key.includes('selfie')) return { ...rollG(goal, goal.axis, c.roll), sw: c.sw };
        return gripped(goal, c);
      };
      const at0 = lines[sd].at(tt, g, fix);
      const goal = loc(at0.goal), moving = at0.moving;
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      for (const nm of ARM_J[sd]) j[nm] = r.arm[nm] as Euler;
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (sd === s && !moving) e = Math.round(r.err * 10000) / 10000;
    }
    // the shutter's thumb press: a small wrist nod
    const pr = press.at(tt);
    if (pr > 0.001) { const wr = `${s}_wrist` as JointName; j[wr] = [j[wr][0] + 4 * pr, j[wr][1], j[wr][2]]; }
    // the eyes on the screen (after the hands): the head aimed at it, the pose's tilt kept
    const sw = sl.at(tt);
    if (sw > 0.001) {
      g = fkFull(j, root);
      const jb = { ...j, neck: [0, 0, 0], head: [0, 0, 0] } as JointPose;
      const a = aimHead(jb, toLocal(root, screenNow(g).p));
      const tgt = { ...jb, neck: a.neck, head: a.head } as JointPose;
      addHead(tgt, { roll: offs.roll });
      j.neck = slerpEuler(j.neck, tgt.neck, sw);
      j.head = slerpEuler(j.head, tgt.head, sw);
    }
    let out = j;
    if (tt < PHONE.blendIn) {
      out = { ...j } as JointPose;
      const w = ss(tt / PHONE.blendIn);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    keys.push({ tMs: Math.round(tt), joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === nF ? 'pose' : 'hold' });
    errs.push(e);
    pens.push(Math.round(handInHead(fkFull(out, root), s) * 10000) / 10000);
  }
  return { keys, durationMs: total, beatMs, held, events: ev, err: errs, pen: pens };
}

/** A staged phone call / selfie of the clip (clip.phone, compile.ts; absolute ms): its window, kind and phone hand, its events; dyn = it steps (the judge's moving support). */
export interface ClipPhone {
  kind: PhoneKind; side: 'l' | 'r'; t0: number; t1: number; air: [number, number][]; dyn: boolean;
  ear?: [number, number]; screen?: [number, number][]; taps?: number[]; shots?: number[]; poses?: [number, number][]; gestures?: number; nods?: number; steps?: [number, number][]; ring?: number;
}
