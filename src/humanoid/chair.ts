// Sitting on a chair (docs/sit.md): a prompt that sits down (on a chair, a bench, a seat, "take a seat", "sit at a
// desk", "lean back in the chair") plays a staged sit on an implied seat ~44 cm high, and the beats while seated
// (crossing the legs, leaning back, typing, waiting) and the stand-up are staged on it too.
//
// Why: the library's only sitting legs pose is 'sit' = "sitting on the floor, legs stretched out in front" (hipsDrop
// 0.8), so the script writer wrote "sits down on the floor" for "sit down" / "take a seat", and for a chair the
// router picked squat / crouch / kneel legs (audit 2026-12-23: s2801 a deep unsupported squat, s2802 squats then
// stands back up, s2803 kneels; legs never crossed). Grounding puts the lowest contact on the floor, so no pick can
// hold the pelvis at seat height with the thighs level and the shins vertical.
//
// The staged sit works on a parameter model of the body (both feet's flat contacts, the pelvis position and height,
// the trunk pitch, the crossing leg's progress, the arm and gaze targets), solved per frame: the planted legs by
// two-bone IK onto the feet (gait.solveLeg), the crossing leg by aiming the thigh and shin at knee / ankle targets
// (kept off the other leg), the arms onto hand points (floorreach.solveArm: palms on the thighs, the top knee, the
// keyboard), the head on a gaze point. The sit-down: a glance back at the seat, the hips go back and down on the
// planted feet while the trunk leans forward (solved per frame so the centre of mass stays over the feet until the
// last part of the descent), the hands come onto the thighs, a controlled landing on the seat, the trunk comes back
// upright. The stand-up: the feet draw back, the trunk leans forward over them, the hips lift off and extend.
// Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName, Tempo } from './types.js';
import { DEG, JOINT_LIMITS, OFFSETS, fkFull, groundOffset, quatToEuler, type JointPose } from './skeleton.js';
import { ankleFrom, solveLeg } from './gait.js';
import { lookAt, solveArm, type HandTarget } from './floorreach.js';
import { slerpEuler } from './motionlib/adapt.js';
import { COM_WEIGHTS } from './judge/beats.js';
import { Matrix4, Quaternion } from 'three';
import { JOINTS } from './types.js';
import { DESK, SEAT_DEPTH_OFFSET } from './props.js';

/** false = the old behaviour (the beat's picks: squat / floor sit / kneel; env HUMANOID_CHAIR=0). */
export const CHAIR_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_CHAIR !== '0' };

/** Seat top above the floor (m): a dining / office chair 42-48 cm. */
export const SEAT_H = 0.44;
/** Pelvis (hips joint) above the seat when sitting upright: the mannequin's pelvis reaches 13.5 cm below the joint. */
const PELVIS_ON_SEAT = 0.135;

export type SeatKind = 'chair' | 'bench' | 'stool' | 'sofa' | 'desk';
export interface ChairBeat {
  beatIndex: number;
  /** sit: stands -> seated; seated: stays seated (other flags say what it does); rise: seated -> standing. */
  role: 'sit' | 'seated' | 'rise';
  cross?: { top: 'l' | 'r'; kind: 'knee' | 'ankle' };
  uncross?: boolean;
  lean?: boolean;
  type?: boolean;
  /** Beat time (ms) the script gives (move + hold), or undefined. */
  budgetMs?: number;
  tempo?: Tempo | string;
}
export interface ChairRun { beats: ChairBeat[]; seat: SeatKind }

// ---------- words ----------
const SIT_V = /\bsit(?:s|ting)?\b|\bsat\b|\bseat(?:s|ed|ing)?\b|\btakes? a seat\b|\bhave a seat\b|\bplops?\b|\bperch(?:es|ed|ing)?\b/;
const SEAT_N = /\b(?:chair|armchair|bench|stool|seat|sofa|couch|desk|throne|recliner)\b/;
/** Sitting on the floor (the library's 'sit'), or not a sit at all. */
const FLOOR_SIT = /\b(?:on|onto|to|down on|down onto) (?:the |a )?(?:floor|ground|grass|sand|beach|mat|rug|carpet|lawn|steps?|stairs?)\b|\bcross[- ]legged\b|\bindian[- ]style\b|\blotus\b|\bcriss[- ]cross\b|\bmeditat\w*|\bon (?:his|her|their|your|my) (?:heels|knees)\b/;
const NOT_SIT = /\bsit[- ]?ups?\b|\bbaby[- ]?sit\w*|\bsits? (?:up|down) (?:and|then) (?:does|do) (?:a )?sit[- ]?ups?/g;
/** A beat that goes down onto the seat. */
const SIT_BEAT = /\bsit(?:s|ting)? (?:back )?down\b|\bsit(?:s|ting)? (?:on|onto|in|into|at|back)\b|\bsits?\b|\bsat\b|\bseat(?:s|ed|ing)? (?:him|her|them|your|my)sel(?:f|ves)\b|\btakes? a seat\b|\bhave a seat\b|\b(?:lowers?|lowering|settles?|settling|sinks?|sinking|drops?|dropping|eases?|easing|plops?|descends?|descending)\b[^.;]{0,40}\b(?:chair|seat|bench|stool|sofa|couch|seated|sitting)\b|\bseated\b/;
/** Getting up (not a breath / eyebrows rising). */
const RISE_BEAT = /\bstands? (?:back |straight )?up\b|\bstanding up\b|\bgets? (?:back )?up\b|\bgetting up\b|(?<!(?:chest|shoulders?|breath|eyebrows?|hands?|arms?|head|voice|gaze) )\brises?\b|\brising\b|\bpushes? (?:\w+ ){0,3}up (?:from|out of|to)\b|\bto (?:his|her|their|your|my) feet\b|\bback to (?:a )?stand\w*|\bstands?\b(?! still)|\bleaves? the (?:chair|seat|bench)\b/;
const CROSS_RE = /\bcross(?:es|ed|ing)? (?:(?:his|her|their|your|my|the|one|a) )?(?:(?:left|right|other) )?(?:legs?|knees?|ankles?|thighs?)\b|\b(?:leg|knee|ankle|thigh) (?:crossed |draped )?over (?:the )?(?:other|left|right)\b|\bcrossed legs\b|\blegs crossed\b|\bfigure[- ]?(?:4|four)\b/;
const UNCROSS_RE = /\buncross\w*/;
const LEAN_RE = /\blean(?:s|ed|ing)? (?:way |all the way |comfortably |casually |slowly |back )?back\b|\breclin\w*|\bslouch\w*|\blounge\w*|\bsprawl\w*|\bkicks? back\b|\brelax\w* (?:back|into)\b|\bsinks? back\b/;
const TYPE_RE = /\btyp(?:e|es|ed|ing)\b|\bkeyboard\b|\blaptop\b|\bcomputer\b/;

/** The prompt sits on a chair / seat (not the floor). */
export function namesChairSit(prompt: string): boolean {
  const s = prompt.toLowerCase().replace(NOT_SIT, ' ');
  if (FLOOR_SIT.test(s)) return false;
  if (SIT_V.test(s)) return true;
  // "lean back in the chair", "relax on the sofa": a seat and a seated verb
  return SEAT_N.test(s) && /\b(?:lean\w*|reclin\w*|relax\w*|lounge\w*|slouch\w*|rest\w*|wait\w*|typ\w*|work\w*|cross\w*)\b/.test(s) && !/\b(?:push|pull|lift|carr|drag|mov|stand\w* on|climb|jump)\w*/.test(s);
}

export function seatKindOf(prompt: string): SeatKind {
  const s = prompt.toLowerCase();
  if (/\bdesk\b|\btyp\w*|\bkeyboard|\blaptop|\bcomputer/.test(s)) return 'desk';
  if (/\bbench\b/.test(s)) return 'bench';
  if (/\bstool\b/.test(s)) return 'stool';
  if (/\bsofa\b|\bcouch\b/.test(s)) return 'sofa';
  return 'chair';
}

function crossOf(w: string): ChairBeat['cross'] | undefined {
  if (!CROSS_RE.test(w) || UNCROSS_RE.test(w)) return undefined;
  const m = w.match(/\b(left|right) (?:leg|knee|ankle|thigh|foot)\b/);
  const top: 'l' | 'r' = m ? (m[1] === 'left' ? 'l' : 'r') : /\bover (?:the )?right\b/.test(w) ? 'l' : 'r';
  return { top, kind: /\bankle (?:on|over|across) (?:the |his |her |their |your )?(?:other |opposite )?(?:knee|thigh)\b|\bfigure[- ]?(?:4|four)\b/.test(w) ? 'ankle' : 'knee' };
}

interface BeatLike { beatIndex: number; root?: string; poses?: Partial<Record<string, string>>; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; body?: Partial<Record<string, string>> }[] } }
const LOW_LEGS = new Set(['sit', 'squat', 'crouch', 'kneel_left', 'kneel_right']);

/**
 * The chair run of a decision: from the beat that sits down (its words, else the first low legs pick, else the first
 * beat) to the beat that gets up (included), or the clip's end. Undefined when the prompt does not sit on a seat.
 */
export function chairRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): ChairRun | undefined {
  if (!CHAIR_STAGING.on) return undefined;
  const prompt = (d.prompt ?? '').toLowerCase();
  if (!namesChairSit(prompt)) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  if (!beats.length) return undefined;
  const words = (b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ; ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase().replace(NOT_SIT, ' ');
  const legsW = (b: BeatLike) => (d.plan.script?.beats[b.beatIndex]?.body?.legs ?? '').toLowerCase();
  // the sit: the first beat whose words sit (a stepping / turning beat walks to the chair first)
  let k0 = beats.findIndex((b) => (b.root ?? 'stay') === 'stay' && (SIT_BEAT.test(words(b)) || SIT_BEAT.test(legsW(b))) && !RISE_BEAT.test(words(b).replace(SIT_BEAT, ' ')));
  if (k0 < 0) k0 = beats.findIndex((b) => (b.root ?? 'stay') === 'stay' && LOW_LEGS.has(b.poses?.legs ?? ''));
  if (k0 < 0) k0 = beats.findIndex((b) => (b.root ?? 'stay') === 'stay');
  if (k0 < 0) return undefined;
  const out: ChairBeat[] = [];
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  for (let i = k0; i < beats.length; i++) {
    const b = beats[i];
    const w = words(b), lw = legsW(b);
    const base = { beatIndex: b.beatIndex, budgetMs: budget(b), tempo: b.tempo };
    if (i > k0 && (b.root ?? 'stay') !== 'stay' && !/^turn_/.test(b.root ?? '')) {
      // a beat that walks off: it has to get up first
      out.push({ ...base, role: 'rise' });
      break;
    }
    const rise = i > k0 && RISE_BEAT.test(w.replace(SIT_BEAT, ' ')) && !/\b(?:stays?|remains?|still) (?:seated|sitting)\b/.test(w);
    if (rise) { out.push({ ...base, role: 'rise' }); break; }
    const cross = crossOf(w) ?? crossOf(lw);
    out.push({
      ...base, role: i === k0 ? 'sit' : 'seated',
      ...(cross ? { cross } : {}), ...(UNCROSS_RE.test(w) ? { uncross: true } : {}),
      ...(LEAN_RE.test(w) ? { lean: true } : {}), ...(TYPE_RE.test(w) ? { type: true } : {}),
    });
  }
  // the prompt's own seated business that no beat staged: the last seated beat does it
  const seated = out.filter((b) => b.role !== 'rise');
  const lastSeated = seated[seated.length - 1];
  const pCross = crossOf(prompt);
  if (pCross && !seated.some((b) => b.cross) && lastSeated) lastSeated.cross = pCross;
  if (LEAN_RE.test(prompt) && !seated.some((b) => b.lean) && lastSeated) lastSeated.lean = true;
  if (TYPE_RE.test(prompt) && !seated.some((b) => b.type) && lastSeated) lastSeated.type = true;
  return { beats: out, seat: seatKindOf(prompt) };
}

/** Parts the chair staging drives on a beat of its run (self-correct keeps them). */
export function chairParts(b: ChairBeat): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  if (b.role === 'seated' && !b.cross && !b.uncross && !b.type) return ['spine', 'legs'];
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- the body model ----------
const innerClamp = (n: JointName, e: Euler): Euler => {
  const lim = JOINT_LIMITS[n];
  return [0, 1, 2].map((i) => (lim[i][1] - lim[i][0] < 1.5 ? Math.min(lim[i][1], Math.max(lim[i][0], e[i])) : Math.min(lim[i][1] - 0.5, Math.max(lim[i][0] + 0.5, e[i])))) as Euler;
};
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const FRAME_MS = 1000 / 30;
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const ARMS: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const THIGH = Math.abs(OFFSETS.l_knee[1]);
const SHIN = Math.abs(OFFSETS.l_ankle[1]);
/** Leg radii (rig.ts capsules): thigh 6.6 cm, shin 5 cm, knee ball 5.5 cm. */
const THIGH_GAP = 0.125, SHIN_GAP = 0.1;
/** Elbow swivel (deg) of the arm solves. */
const ARM_SWIVEL = 15;
/** Fastest trunk pitch change (deg/s): sit-to-stand trunk flexion peaks ~60-90 deg/s. */
const PITCH_RATE = 80;
/** The centre of mass is kept at least this far ahead of the ankles on the way down / up (m; the heel is 5 cm behind). */
const COM_AHEAD = 0.0;

/** Where a hand goes. */
export type ArmSpec = 'hang' | 'thigh' | 'knee' | 'lap' | 'type' | 'push' | { joints: Partial<JointPose> };
export type LookSpec = 'ahead' | 'down' | 'knee' | 'screen' | 'back' | { joints: Partial<JointPose> };
export interface FootP { x: number; z: number; heel: number; lift: number }
/** The seated body's parameters (character frame of the run: x = left, z = forward). */
export interface ChairP {
  feet: { l: FootP; r: FootP };
  /** Pelvis (hips joint) position. */
  px: number; pz: number; hy: number;
  /** Trunk pitch (deg, + = forward) and chest yaw (deg, + = to the left). */
  /** Pelvis yaw (deg, + = to the left; the chest turns back to face ahead): a crossed knee brings its hip forward. */
  pitch: number; twist: number;
  /** Crossing leg progress 0..1 and its side / kind. */
  cross: number; top: 'l' | 'r'; kind: 'knee' | 'ankle';
  arms: { l: ArmSpec; r: ArmSpec };
  look: LookSpec;
  /** Typing (finger taps on the hands' points), 0..1. */
  typing: number;
  /** The keyboard's z on the desk (character frame), when there is one. */
  deskZ?: number;
}
const cloneP = (p: ChairP): ChairP => ({ ...p, feet: { l: { ...p.feet.l }, r: { ...p.feet.r } }, arms: { ...p.arms } });

const rootOf = (P: ChairP) => ({ x: P.px, y: P.hy - OFFSETS.hips[1], z: P.pz, yaw: 0 });

/** Trunk joints of a pitch (deg forward) and a pelvis yaw: the pelvis tips, the spine and chest follow the pitch and turn back from the yaw. */
function trunk(j: JointPose, pitch: number, twist: number): void {
  j.hips = [0.55 * pitch, twist, 0];
  j.spine = [0.28 * pitch, -0.55 * twist, 0];
  j.chest = [0.17 * pitch, -0.45 * twist, 0];
}

/** Segment-segment closest distance. */
function segDist(a0: Vector3, a1: Vector3, b0: Vector3, b1: Vector3): number {
  let best = Infinity;
  for (let i = 0; i <= 12; i++) {
    const p = a0.clone().lerp(a1, i / 12);
    const ab = b1.clone().sub(b0);
    const t = clamp01(p.clone().sub(b0).dot(ab) / Math.max(1e-9, ab.lengthSq()));
    best = Math.min(best, p.distanceTo(b0.clone().addScaledVector(ab, t)));
  }
  return best;
}

/**
 * A leg aimed (not planted): the thigh points at `kneeT`, the shin at `ankleT` from where the knee lands, the foot
 * relaxed (plantar-flexed `point` deg). Sets the side's hip / knee / ankle in `j` (mutated); chairPose clamps.
 */
export function aimLeg(j: JointPose, root: typeof ZERO, s: 'l' | 'r', kneeT: Vector3, ankleT: Vector3, point = 18): { knee: Vector3; ankle: Vector3 } {
  const f = fkFull(j, root);
  const hip = f.pos[`${s}_hip`];
  const t = kneeT.clone().sub(hip).normalize();
  const knee = hip.clone().addScaledVector(t, THIGH);
  let sh = ankleT.clone().sub(knee).normalize();
  // the knee is a hinge that only flexes: the shin goes behind the thigh line (its angle to the thigh 5..150 deg)
  let beta = Math.acos(Math.max(-1, Math.min(1, sh.dot(t))));
  if (beta < 5 * DEG) beta = 5 * DEG;
  if (beta > 150 * DEG) beta = 150 * DEG;
  // hinge frame: Y_l = -t, Z_l = (cos b t - s) / sin b (the shin = cos b (-Y_l) - sin b Z_l)
  let zl = t.clone().multiplyScalar(Math.cos(beta)).sub(sh);
  if (zl.lengthSq() < 1e-8) zl = V(0, 1, 0).addScaledVector(t, -t.y);
  zl.normalize();
  const yl = t.clone().negate();
  // re-orthogonalise Z against Y
  zl.addScaledVector(yl, -zl.dot(yl)).normalize();
  const xl = yl.clone().cross(zl).normalize();
  const qW = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(xl, yl, zl));
  const qHip = f.rot.hips.clone().invert().multiply(qW);
  j[`${s}_hip`] = quatToEuler(qHip);
  j[`${s}_knee`] = [beta / DEG, 0, 0];
  j[`${s}_ankle`] = [point, 0, 0];
  sh = V(0, -Math.cos(beta), -Math.sin(beta)).applyQuaternion(qW);
  return { knee, ankle: knee.clone().addScaledVector(sh, SHIN) };
}

/** The crossing leg's knee / ankle targets at progress c (0 = planted, 1 = crossed), around the planted leg. */
function crossTargets(P: ChairP, j: JointPose, root: typeof ZERO, c: number, k0: Vector3, a0: Vector3): { knee: Vector3; ankle: Vector3 } {
  const top = P.top, bot = top === 'l' ? 'r' : 'l';
  const kb = top === 'l' ? -1 : 1; // the bottom leg's side (+x = left)
  const f = fkFull(j, root);
  const KB = f.pos[`${bot}_knee`], HB = f.pos[`${bot}_hip`];
  let K1: Vector3, A1: Vector3;
  if (P.kind === 'ankle') {
    // figure four: the ankle on the bottom thigh above the knee, the knee out to the side
    A1 = HB.clone().lerp(KB, 0.82).add(V(0, 0.115, 0));
    const HT = f.pos[`${top}_hip`];
    K1 = HT.clone().add(V(-kb * 0.3, 0.1, 0.3));
  } else {
    // knee over knee: the top knee rests on the bottom knee, the shin hangs in front of the bottom shin
    K1 = KB.clone().add(V(kb * 0.015, 0.115, 0.05));
    A1 = V(KB.x + kb * 0.03, 0.24, KB.z + 0.15);
  }
  // up and over: the knee lifts first, the foot swings forward off the floor
  const Km = k0.clone().lerp(K1, 0.5).add(V(0, 0.1, 0.04));
  const Am = a0.clone().lerp(A1, 0.5).add(V(0, 0.14, 0.1));
  const bez = (p0: Vector3, p1: Vector3, p2: Vector3, u: number) => p0.clone().multiplyScalar((1 - u) * (1 - u)).addScaledVector(p1, 2 * u * (1 - u)).addScaledVector(p2, u * u);
  return { knee: bez(k0, Km, K1, c), ankle: bez(a0, Am, A1, c) };
}

const COM_SUM = JOINTS.reduce((a, n) => a + COM_WEIGHTS[n], 0);
function comZ(j: JointPose, root: typeof ZERO): number {
  const f = fkFull(j, root);
  let z = 0;
  for (const n of JOINTS) z += f.pos[n].z * COM_WEIGHTS[n];
  return z / COM_SUM;
}

/** A hand target for an arm spec on the current body. */
function handTarget(spec: ArmSpec, s: 'l' | 'r', f: ReturnType<typeof fkFull>, P: ChairP, tMs: number): HandTarget | undefined {
  const k = s === 'l' ? 1 : -1;
  const hip = f.pos[`${s}_hip`], knee = f.pos[`${s}_knee`];
  switch (spec) {
    case 'thigh': case 'push': {
      // palm on the front of the thigh (toward the knee while lowering / pushing up)
      const p = hip.clone().lerp(knee, spec === 'push' ? 0.78 : 0.7).add(V(k * 0.012, 0.085, 0.0));
      return { side: s, point: p, at: 'palm', fingers: V(-k * 0.15, -0.35, 0.92).normalize(), palm: V(0, -1, 0.05) };
    }
    case 'lap': {
      const p = hip.clone().lerp(knee, 0.5).add(V(-k * 0.02, 0.085, 0));
      return { side: s, point: p, at: 'palm', fingers: V(-k * 0.35, -0.3, 0.88).normalize(), palm: V(0, -1, 0) };
    }
    case 'knee': {
      // both hands rest on the top leg near its knee (one over the other)
      const top = P.top;
      const th = f.pos[`${top}_hip`], tk = f.pos[`${top}_knee`];
      const p = th.clone().lerp(tk, s === top ? 0.86 : 0.7).add(V(0, 0.085 + (s === top ? 0.0 : 0.012), 0));
      return { side: s, point: p, at: 'palm', fingers: V(-k * 0.45, -0.25, 0.85).normalize(), palm: V(0, -1, 0) };
    }
    case 'type': {
      const sh = f.pos[`${s}_shoulder`];
      const tap = P.typing * 0.012 * Math.max(0, Math.sin((2 * Math.PI * tMs) / 260 + (s === 'l' ? 0 : 1.9)));
      const p = P.deskZ !== undefined ? V(k * 0.15, DESK.top + 0.025 - tap, P.deskZ) : V(k * 0.15, sh.y - 0.31 - tap, sh.z + 0.36);
      return { side: s, point: p, at: 'palm', fingers: V(-k * 0.1, -0.35, 0.93).normalize(), palm: V(0, -1, 0.15) };
    }
    default: return undefined;
  }
}

function armJoints(spec: ArmSpec, s: 'l' | 'r', j: JointPose, root: typeof ZERO, rest: JointPose, P: ChairP, tMs: number): Partial<JointPose> {
  if (typeof spec === 'object') return Object.fromEntries(ARMS.filter((n) => n.startsWith(s)).map((n) => [n, spec.joints[n] ?? rest[n]]));
  if (spec === 'hang') return Object.fromEntries(ARMS.filter((n) => n.startsWith(s)).map((n) => [n, rest[n]]));
  const t = handTarget(spec, s, fkFull(j, root), P, tMs)!;
  // one swivel: the solve stays on one branch frame to frame (a best-of-three pick flipped the wrist ~25 deg between frames)
  return solveArm(j, root, t, [ARM_SWIVEL]).arm as Partial<JointPose>;
}

function lookJoints(spec: LookSpec, j: JointPose, root: typeof ZERO, P: ChairP, rest: JointPose, glance: 'l' | 'r'): Pick<JointPose, 'neck' | 'head'> {
  if (typeof spec === 'object') return { neck: spec.joints.neck ?? rest.neck, head: spec.joints.head ?? rest.head };
  if (spec === 'back') {
    // a glance back over the shoulder at the seat
    const k = glance === 'l' ? 1 : -1;
    return { neck: [16, k * 32, 0], head: [14, k * 26, 0] };
  }
  const f = fkFull(j, root);
  const eye = f.pos.head;
  let target: Vector3;
  if (spec === 'down') target = V(0, 0.5, P.pz + 0.6);
  else if (spec === 'knee') { const kn = f.pos[`${P.top}_knee`]; target = kn.clone().add(V(0, 0, 0.1)); }
  else if (spec === 'screen') target = V(0, eye.y - 0.2, eye.z + 0.75);
  else target = V(0, eye.y - 0.05, eye.z + 3);
  return lookAt(j, root, target);
}

export interface PoseCtx { rest: JointPose; glance: 'l' | 'r'; tMs: number; breath: number }

/** The pose of the parameters at the arms' / gaze's blend from (A specs) to (B specs) by `w`. */
export function chairPose(P: ChairP, ctx: PoseCtx, from?: { arms: ChairP['arms']; look: LookSpec; w: number; wl?: number }): JointPose {
  const { rest } = ctx;
  const j = { ...rest } as JointPose;
  trunk(j, P.pitch, P.twist);
  // breathing while still (chest rises ~1 deg)
  if (ctx.breath) j.chest = [j.chest[0] - ctx.breath * 0.9 * Math.sin((2 * Math.PI * ctx.tMs) / 3800), j.chest[1], j.chest[2]];
  const root = rootOf(P);
  const top = P.top;
  for (const s of ['l', 'r'] as const) {
    const ft = P.feet[s];
    const a = ankleFrom({ x: ft.x, z: ft.z, yaw: 0 }, ft.heel);
    const pos = a.pos.clone();
    pos.y += ft.lift;
    solveLeg(j, root, s, pos, a.q);
  }
  if (P.cross > 0.001) {
    // the planted pose of the top leg is the path's start
    const f0 = fkFull(j, root);
    const k0 = f0.pos[`${top}_knee`].clone(), a0 = f0.pos[`${top}_ankle`].clone();
    const planted = { hip: [...j[`${top}_hip`]] as Euler, knee: [...j[`${top}_knee`]] as Euler, ankle: [...j[`${top}_ankle`]] as Euler };
    const { knee: K, ankle: A } = crossTargets(P, j, root, ss(P.cross), k0, a0);
    // keep the top leg off the bottom one: raise the knee / bring the foot forward until the capsules clear
    const bot = top === 'l' ? 'r' : 'l';
    let Kt = K.clone(), At = A.clone();
    for (let it = 0; it < 6; it++) {
      const r = aimLeg(j, root, top, Kt, At, lerp(planted.ankle[0], 18, ss(P.cross)));
      const f = fkFull(j, root);
      const HB = f.pos[`${bot}_hip`], KB = f.pos[`${bot}_knee`], AB = f.pos[`${bot}_ankle`], HT = f.pos[`${top}_hip`];
      const dT = segDist(HT, r.knee, HB, KB), dS = segDist(r.knee, r.ankle, KB, AB);
      if (dT >= THIGH_GAP - 0.004 && dS >= SHIN_GAP - 0.004) break;
      if (dT < THIGH_GAP) Kt.y += (THIGH_GAP - dT) * 1.4 + 0.004;
      if (dS < SHIN_GAP) At.z += (SHIN_GAP - dS) * 1.4 + 0.004;
    }
    // near the planted end the aimed solve fades into the planted one (no pop as the foot leaves the floor)
    const w = ss(clamp01(P.cross / 0.12));
    if (w < 1) {
      j[`${top}_hip`] = slerpEuler(planted.hip, j[`${top}_hip`], w);
      j[`${top}_knee`] = slerpEuler(planted.knee, j[`${top}_knee`], w);
      j[`${top}_ankle`] = slerpEuler(planted.ankle, j[`${top}_ankle`], w);
    }
  }
  // arms
  for (const s of ['l', 'r'] as const) {
    const b = armJoints(P.arms[s], s, j, root, rest, P, ctx.tMs);
    if (from && from.w < 0.999 && JSON.stringify(from.arms[s]) !== JSON.stringify(P.arms[s])) {
      const a = armJoints(from.arms[s], s, j, root, rest, P, ctx.tMs);
      for (const n of ARMS) if (n.startsWith(s)) j[n] = slerpEuler(a[n] as Euler, b[n] as Euler, from.w);
    } else for (const n of ARMS) if (n.startsWith(s)) j[n] = b[n] as Euler;
  }
  // gaze
  const lb = lookJoints(P.look, j, root, P, rest, ctx.glance);
  if (from && (from.wl ?? from.w) < 0.999 && JSON.stringify(from.look) !== JSON.stringify(P.look)) {
    const la = lookJoints(from.look, j, root, P, rest, ctx.glance);
    const wl = from.wl ?? from.w;
    j.neck = slerpEuler(la.neck, lb.neck, wl); j.head = slerpEuler(la.head, lb.head, wl);
  } else { j.neck = lb.neck; j.head = lb.head; }
  // every joint inside its Euler box, half a degree in (the sampler's smooth interpolation between the dense keys
  // must not overshoot a limit; the crossed hip stays inside it too: the pelvis turn does the adduction)
  for (const n of JOINTS) j[n] = innerClamp(n, j[n]);
  return j;
}

/**
 * The crossed configuration that reads: the top knee over / just past the bottom one and its shin hanging. The thigh
 * cannot reach past the bottom knee from a square pelvis, so the pelvis turns (the top hip comes forward) and the
 * bottom foot draws back a little; the smallest of these that gets there.
 */
export function crossFit(N: ChairP, rest: JointPose): { twist: number; back: number } {
  const top = N.top, bot = top === 'l' ? 'r' : 'l';
  const sgn = top === 'r' ? 1 : -1;
  let best = { twist: 0, back: 0, cost: Infinity };
  for (const tw of [0, 8, 16, 24]) for (const back of [0, 0.05, 0.1]) {
    const Q = cloneP(N);
    Q.cross = 1; Q.twist = sgn * tw; Q.feet[bot] = { ...Q.feet[bot], z: N.feet[bot].z - back };
    Q.arms = { l: 'hang', r: 'hang' }; Q.look = 'ahead';
    const j = chairPose(Q, { rest, glance: 'r', tMs: 0, breath: 0 });
    const f = fkFull(j, rootOf(Q));
    const fwd = f.pos[`${top}_knee`].z - f.pos[`${bot}_knee`].z;
    const ank = f.pos[`${top}_ankle`].y;
    const cost = Math.max(0, 0.03 - fwd) * 20 + Math.max(0, ank - 0.3) * 6 + tw * 0.004 + back * 1.5;
    if (cost < best.cost) best = { twist: sgn * tw, back, cost };
  }
  return { twist: best.twist, back: best.back };
}

// ---------- the plan ----------
const TEMPO_K: Record<string, number> = { snappy: 0.85, normal: 1, slow: 1.2 };
/** Sit-down: descent to the seat (ms at a normal tempo), the landing and the trunk back upright; stand-up; cross. */
export const CHAIR_MS = { descent: 1350, land: 550, prep: 550, rise: 1150, cross: 1150, uncross: 950, change: 800, seatedMin: 900 } as const;
/**
 * The legs' path between standing and the seat: the shins' peak forward tip on the way down / up (deg: the knees
 * travel forward over the feet so the pelvis goes down before it goes back), the trunk's lean cap (deg, its pitch
 * parameter: ~38 deg hips -> neck), the feet's draw-back before getting up (m). Measured (docs/sit.md): the centre of
 * mass leaves the heels ~12 cm above the seat on the way down, and is back over them ~5 cm after the seat-off.
 */
export const CHAIR_PATH = { thExp: 1, phExp: 1.6, shinDown: 32, shinUp: 22, maxLean: 52, feetBack: 0.1 };
/** Peak trunk lean on the way down / up (deg), and the seated trunk (slightly back of upright, leaning back). */
export const CHAIR_TRUNK = { minDescent: 18, seated: -3, back: -20, type: 14, crossed: -4 } as const;

interface Seg {
  dur: number;
  beatIndex: number;
  /** The parameters at u in [0, 1] (u = time share of the segment). */
  at: (u: number) => ChairP;
  /** Arm / gaze blend (from the previous segment's end specs) by u. */
  armW?: (u: number) => number;
  lookW?: (u: number) => number;
  breath?: boolean;
  kind: 'pose' | 'hold';
}

export interface ChairKey { tMs: number; joints: JointPose; offset: { x: number; z: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface ChairRoutine {
  keys: ChairKey[];
  durationMs: number;
  /** Seat (character frame of the run): centre x/z, top height, and whether the run ends seated. */
  seat: { x: number; z: number; h: number; kind: SeatKind };
  endsSeated: boolean;
  /** Seated windows (ms from the run's start). */
  seatedMs: [number, number][];
  /** Each beat's time window (ms from the run's start). */
  beatMs: Map<number, [number, number]>;
}

export interface ChairInput {
  run: ChairRun;
  /** The pose the run starts from (standing on its feet). */
  from: JointPose;
  rest: JointPose;
  /** Per seated beat without its own staged business: the beat's composed head / arm joints (rest = undefined). */
  beatUpper?: Map<number, { left_arm?: Partial<JointPose>; right_arm?: Partial<JointPose>; head?: Partial<JointPose>; spine?: string }>;
  seed?: number;
}

/**
 * Seated on the implied seat of a standing pose's feet, as the chair run's landing leaves it (table.ts: a desk / table
 * task that starts seated): the parameters (the pelvis on the seat, the thighs ~level, the shins vertical, the trunk
 * slightly back, the hands in the lap) and the seat's centre (character frame of the pose).
 */
export function seatedParams(from: JointPose): { P: ChairP; seat: { x: number; z: number; h: number } } {
  const g = groundOffset(from, ZERO);
  const f0 = fkFull(from, { ...ZERO, y: g });
  const feet = { l: { x: f0.pos.l_ankle.x, z: f0.pos.l_ankle.z, heel: 0, lift: 0 }, r: { x: f0.pos.r_ankle.x, z: f0.pos.r_ankle.z, heel: 0, lift: 0 } };
  const hySeat = SEAT_H + PELVIS_ON_SEAT;
  const pz = (feet.l.z + feet.r.z) / 2 - Math.sqrt(THIGH * THIGH - (hySeat - 0.05 - (0.08 + SHIN)) ** 2);
  const P: ChairP = {
    feet, px: f0.pos.hips.x, pz, hy: hySeat, pitch: CHAIR_TRUNK.seated, twist: 0,
    cross: 0, top: 'r', kind: 'knee', arms: { l: 'lap', r: 'lap' }, look: 'ahead', typing: 0,
  };
  return { P, seat: { x: (feet.l.x + feet.r.x) / 2, z: pz + SEAT_DEPTH_OFFSET, h: SEAT_H } };
}
/** The root of a seated body's parameters (the pelvis placed; fkFull's root). */
export const chairRoot = (P: ChairP) => rootOf(P);

/** Plans the chair run's frames. Pure. */
export function chairRoutine(inp: ChairInput): ChairRoutine {
  const { run, rest } = inp;
  const glance: 'l' | 'r' = (inp.seed ?? 0) % 2 ? 'l' : 'r';
  const g = groundOffset(inp.from, ZERO);
  const f0 = fkFull(inp.from, { ...ZERO, y: g });
  const feet0 = { l: { x: f0.pos.l_ankle.x, z: f0.pos.l_ankle.z, heel: 0, lift: 0 }, r: { x: f0.pos.r_ankle.x, z: f0.pos.r_ankle.z, heel: 0, lift: 0 } };
  const hyStand = g + OFFSETS.hips[1];
  const restG = groundOffset(rest, ZERO);
  const rf = fkFull(rest, { ...ZERO, y: restG });
  const restFoot = { l: { x: rf.pos.l_ankle.x, z: rf.pos.l_ankle.z }, r: { x: rf.pos.r_ankle.x, z: rf.pos.r_ankle.z } };
  const footMidZ = (P: ChairP) => (P.feet.l.z + P.feet.r.z) / 2;
  const hySeat = SEAT_H + PELVIS_ON_SEAT;
  /** Seated pelvis z: the shins vertical under the knees, the thighs ~level (the hip joints 5 cm under the pelvis). */
  const seatZ = (P: ChairP) => footMidZ(P) - Math.sqrt(THIGH * THIGH - (hySeat - 0.05 - (0.08 + SHIN)) ** 2);
  const start: ChairP = {
    feet: feet0, px: f0.pos.hips.x, pz: f0.pos.hips.z, hy: f0.pos.hips.y, pitch: 0, twist: 0,
    cross: 0, top: 'r', kind: 'knee', arms: { l: 'hang', r: 'hang' }, look: 'ahead', typing: 0,
  };
  // the seat's centre (and a desk's keyboard) from the seated pelvis of the start's feet
  const seatC = { x: (feet0.l.x + feet0.r.x) / 2, z: seatZ(start) + SEAT_DEPTH_OFFSET };
  if (run.seat === 'desk') start.deskZ = seatC.z + DESK.nearEdge + 0.05;
  const segs: Seg[] = [];
  let cur = cloneP(start);
  const seatedMs: [number, number][] = [];
  const beatMs = new Map<number, [number, number]>();
  let tAcc = 0;
  const add = (s: Seg) => { segs.push(s); tAcc += s.dur; cur = s.at(1); };
  /** A plain move from the current parameters to `to` (smoothstep), arms / gaze blended over [a0, a1] of it. */
  const move = (beatIndex: number, dur: number, to: ChairP, opts: { a?: [number, number]; l?: [number, number]; breath?: boolean; kind?: 'pose' | 'hold' } = {}) => {
    const A = cloneP(cur);
    const B = to;
    const a = opts.a ?? [0, 1], l = opts.l ?? [0, 1];
    add({
      dur: Math.max(1, Math.round(dur)), beatIndex, kind: opts.kind ?? 'pose', breath: opts.breath,
      at: (u) => {
        const e = ss(u);
        const Q = cloneP(B);
        // a moving foot lifts a little (one at a time: both up would drop the grounded body onto them)
        const moving = (['l', 'r'] as const).filter((s) => Math.hypot(B.feet[s].x - A.feet[s].x, B.feet[s].z - A.feet[s].z) > 0.01);
        for (const s of ['l', 'r'] as const) {
          const win: [number, number] = moving.length === 2 ? (s === 'l' ? [0, 0.55] : [0.45, 1]) : [0, 1];
          const fu = clamp01((u - win[0]) / (win[1] - win[0]));
          const fe = moving.includes(s) ? ss(fu) : e;
          Q.feet[s] = { x: lerp(A.feet[s].x, B.feet[s].x, fe), z: lerp(A.feet[s].z, B.feet[s].z, fe), heel: lerp(A.feet[s].heel, B.feet[s].heel, e), lift: lerp(A.feet[s].lift, B.feet[s].lift, e) + (moving.includes(s) ? 0.025 * Math.sin(Math.PI * fu) : 0) };
        }
        Q.px = lerp(A.px, B.px, e); Q.pz = lerp(A.pz, B.pz, e); Q.hy = lerp(A.hy, B.hy, e);
        Q.pitch = lerp(A.pitch, B.pitch, e); Q.twist = lerp(A.twist, B.twist, e);
        Q.typing = lerp(A.typing, B.typing, e);
        // the crossing leg: one leg crosses / uncrosses (a change of the top leg goes through planted)
        Q.cross = A.top === B.top ? lerp(A.cross, B.cross, e) : u < 0.5 ? lerp(A.cross, 0, ss(u * 2)) : lerp(0, B.cross, ss(u * 2 - 1));
        Q.top = A.top === B.top || u >= 0.5 ? B.top : A.top;
        Q.kind = A.top === B.top || u >= 0.5 ? B.kind : A.kind;
        return Q;
      },
      armW: (u) => ss(clamp01((u - a[0]) / (a[1] - a[0]))),
      lookW: (u) => ss(clamp01((u - l[0]) / (l[1] - l[0]))),
    });
    // the specs of the segment's start are the previous segment's end
    (segs[segs.length - 1] as Seg & { fromSpecs?: { arms: ChairP['arms']; look: LookSpec } }).fromSpecs = { arms: { ...A.arms }, look: A.look };
  };
  const hold = (beatIndex: number, dur: number) => {
    if (dur < 40) return;
    const A = cloneP(cur);
    add({ dur: Math.round(dur), beatIndex, kind: 'hold', breath: true, at: () => cloneP(A) });
  };
  /**
   * Between standing (s = 0: the pelvis at zStand over the feet) and seated (s = 1: on the seat at zSeat): going down
   * the pelvis goes back first and then down, getting up it comes forward first and then up; the trunk leans so the
   * centre of mass stays over the feet (up to the lean cap). `phase` (0..1) gives the lean up to the seated trunk.
   */
  const transfer = (P: ChairP, s: number, phase: number, e: { zStand: number; zSeat: number; down: boolean }): ChairP => {
    const Q = cloneP(P);
    // the legs' path: the thighs swing from vertical to level while the shins tip forward over the planted feet and
    // come back to vertical on the seat (the knees go forward first, the hips back last), pelvis = ankle + shin + thigh
    const az = footMidZ(P);
    const th1 = Math.acos(Math.min(1, (hySeat - 0.05 - (0.08 + SHIN)) / THIGH));
    const ph1 = Math.asin(Math.max(-0.9, Math.min(0.9, (e.zSeat + Math.sin(th1) * THIGH - az) / SHIN)));
    const path = (x: number) => {
      const th = th1 * Math.pow(x, CHAIR_PATH.thExp), ph = ph1 * x + (e.down ? CHAIR_PATH.shinDown : CHAIR_PATH.shinUp) * DEG * Math.sin(Math.PI * Math.pow(x, CHAIR_PATH.phExp));
      return { z: az + SHIN * Math.sin(ph) - THIGH * Math.sin(th), y: 0.08 + SHIN * Math.cos(ph) + THIGH * Math.cos(th) + 0.05 };
    };
    const p0 = path(0), p1 = path(1), p = path(s);
    Q.pz = p.z + (1 - s) * (e.zStand - p0.z) + s * (e.zSeat - p1.z);
    Q.hy = p.y + (1 - s) * (hyStand - p0.y) + s * (hySeat - p1.y);
    // the pelvis cannot be further from an ankle than the leg reaches
    for (const side of ['l', 'r'] as const) {
      const hx = Q.px + (side === 'l' ? 1 : -1) * 0.095;
      const dh = Math.hypot(hx - P.feet[side].x, Q.pz - P.feet[side].z);
      const maxY = 0.08 + Math.sqrt(Math.max(0, (THIGH + SHIN) * (THIGH + SHIN) * 0.985 - dh * dh)) + 0.05;
      Q.hy = Math.min(Q.hy, maxY);
    }
    // the least lean that keeps the centre of mass from falling behind the heels' front (capped), at least a visible
    // minimum: the weight stays over the feet until the last part of the descent (then the seat takes it)
    const minLean = CHAIR_TRUNK.minDescent * Math.sin(Math.PI * Math.min(1, s * 1.15));
    const target = footMidZ(P) + COM_AHEAD;
    let lo = 0, hi: number = CHAIR_PATH.maxLean;
    const probe = (pitch: number) => { const j = { ...rest } as JointPose; trunk(j, pitch, 0); return comZ(j, rootOf({ ...Q, pitch })); };
    if (probe(0) >= target) Q.pitch = 0;
    else if (probe(hi) < target) Q.pitch = hi;
    else {
      for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2; if (probe(m) < target) lo = m; else hi = m; }
      Q.pitch = (lo + hi) / 2;
    }
    Q.pitch = lerp(Math.max(minLean, Q.pitch), CHAIR_TRUNK.seated, phase);
    return Q;
  };

  let crossed: ChairBeat['cross'] | undefined;
  let typedIn = false;
  for (const b of run.beats) {
    const tk = TEMPO_K[String(b.tempo ?? 'normal')] ?? 1;
    const t0 = tAcc;
    const budget = b.budgetMs;
    const upper = inp.beatUpper?.get(b.beatIndex);
    if (b.role === 'sit') {
      // ---- the sit-down ----
      const A = cloneP(cur);
      const D = Math.round(Math.min(2100, Math.max(1150, (budget ? Math.min(budget, 2600) * 0.55 : CHAIR_MS.descent) * tk)));
      const seatS = cloneP(A);
      seatS.arms = { l: 'thigh', r: 'thigh' };
      add({
        dur: D, beatIndex: b.beatIndex, kind: 'pose',
        at: (u) => {
          // slow start, a controlled finish onto the seat (the last 15% decelerates)
          const s = ss(clamp01((u - 0.08) / 0.92));
          const Q = transfer(A, s, ss(clamp01((s - 0.86) / 0.14)) * 0.35, { zStand: A.pz, zSeat: seatZ(A), down: true });
          Q.arms = { l: 'thigh', r: 'thigh' };
          Q.look = u < 0.42 ? 'back' : 'down';
          return Q;
        },
        armW: (u) => ss(clamp01((u - 0.18) / 0.5)),
        lookW: (u) => (u < 0.42 ? ss(clamp01(u / 0.2)) * ss(clamp01((0.42 - u) / 0.12)) : ss(clamp01((u - 0.42) / 0.58))),
      });
      (segs[segs.length - 1] as Seg & { fromSpecs?: { arms: ChairP['arms']; look: LookSpec } }).fromSpecs = { arms: { ...A.arms }, look: 'ahead' };
      // the landing: the weight settles onto the seat, the trunk comes upright, the gaze ahead
      const L = transfer(A, 1, 1, { zStand: A.pz, zSeat: seatZ(A), down: true });
      L.arms = { l: 'lap', r: 'lap' };
      L.look = 'ahead';
      seatedMs.push([tAcc, -1]);
      const land0 = cloneP(cur);
      const LD = Math.round(CHAIR_MS.land * tk);
      add({
        dur: LD, beatIndex: b.beatIndex, kind: 'pose',
        at: (u) => {
          const Q = cloneP(L);
          const e = ss(u);
          Q.pz = lerp(land0.pz, L.pz, e); Q.hy = lerp(land0.hy, L.hy, e) - 0.012 * Math.sin(Math.PI * clamp01(u / 0.6));
          Q.pitch = lerp(land0.pitch, L.pitch, 1 - Math.pow(1 - u, 2.2));
          return Q;
        },
        armW: (u) => ss(clamp01((u - 0.15) / 0.85)), lookW: (u) => ss(u),
      });
      (segs[segs.length - 1] as Seg & { fromSpecs?: { arms: ChairP['arms']; look: LookSpec } }).fromSpecs = { arms: { l: 'thigh', r: 'thigh' }, look: 'down' };
    } else if (b.role === 'rise') {
      // ---- the stand-up ----
      if (cur.cross > 0) {
        const U = cloneP(cur); U.cross = 0; U.twist = 0; U.arms = { l: 'lap', r: 'lap' }; U.look = 'ahead'; U.pitch = CHAIR_TRUNK.seated;
        move(b.beatIndex, CHAIR_MS.uncross * tk, U);
        crossed = undefined;
      }
      if (cur.typing > 0 || cur.pitch !== CHAIR_TRUNK.seated) {
        const U = cloneP(cur); U.typing = 0; U.pitch = CHAIR_TRUNK.seated; U.arms = { l: 'lap', r: 'lap' }; U.look = 'ahead'; U.twist = 0;
        if (typedIn) { U.pz -= DESK.scoot; for (const s of ['l', 'r'] as const) U.feet[s] = { ...U.feet[s], z: U.feet[s].z - DESK.scoot }; typedIn = false; }
        if (b.lean || cur.pitch === CHAIR_TRUNK.back) U.pz = seatZ(U);
        move(b.beatIndex, 700 * tk, U);
      }
      // the feet draw back under the knees (unloaded: a small slide-lift), the hands onto the thighs
      const F = cloneP(cur);
      for (const s of ['l', 'r'] as const) F.feet[s] = { ...F.feet[s], z: F.feet[s].z - CHAIR_PATH.feetBack };
      F.arms = { l: 'push', r: 'push' };
      move(b.beatIndex, CHAIR_MS.prep * tk, F, { a: [0.2, 1] });
      const A = cloneP(cur);
      // lean forward on the seat (nose over the toes), then the hips lift off and extend; the arms come down at the top
      const R = Math.round((CHAIR_MS.rise + 400) * tk);
      const lean0 = A.pitch, seatLean = CHAIR_PATH.maxLean;
      const zStand = footMidZ(A) - (restFoot.l.z + restFoot.r.z) / 2;
      add({
        dur: R, beatIndex: b.beatIndex, kind: 'pose',
        at: (u) => {
          const lu = ss(clamp01(u / 0.3));
          const ru = ss(clamp01((u - 0.24) / 0.76));
          let Q: ChairP;
          if (ru <= 0) {
            Q = cloneP(A);
            Q.pitch = lerp(lean0, seatLean, lu);
          } else {
            Q = transfer(A, 1 - ru, 0, { zStand, zSeat: A.pz, down: false });
            // from the lean on the seat into the balanced rise, upright at the top
            Q.pitch = lerp(lerp(lean0, seatLean, lu), Q.pitch, ss(clamp01(ru / 0.35)));
            if (ru > 0.7) Q.pitch = lerp(Q.pitch, 0, ss((ru - 0.7) / 0.3));
          }
          Q.arms = u < 0.75 ? { l: 'push', r: 'push' } : { l: 'hang', r: 'hang' };
          Q.look = 'ahead';
          return Q;
        },
        armW: (u) => (u < 0.75 ? 1 : ss(clamp01((u - 0.75) / 0.25))),
        lookW: () => 1,
      });
      (segs[segs.length - 1] as Seg & { fromSpecs?: { arms: ChairP['arms']; look: LookSpec } }).fromSpecs = { arms: { l: 'push', r: 'push' }, look: 'ahead' };
      if (seatedMs.length && seatedMs[seatedMs.length - 1][1] < 0) seatedMs[seatedMs.length - 1][1] = tAcc - R + Math.round(0.3 * R);
      // standing: the feet as they are, the pelvis over them on the rest legs
      const S = cloneP(cur);
      S.pz = footMidZ(S) - (restFoot.l.z + restFoot.r.z) / 2; S.px = (S.feet.l.x + S.feet.r.x) / 2 - (restFoot.l.x + restFoot.r.x) / 2;
      S.hy = hyStand; S.pitch = 0; S.arms = { l: 'hang', r: 'hang' };
      move(b.beatIndex, 300, S, { kind: 'hold' });
    }
    // ---- seated business (on the sit beat after landing, or a seated beat) ----
    if (b.role !== 'rise') {
      const N = cloneP(cur);
      let dur = 0;
      let business = false;
      if (b.uncross && cur.cross > 0) { N.cross = 0; N.twist = 0; N.arms = { l: 'lap', r: 'lap' }; N.look = 'ahead'; N.pitch = CHAIR_TRUNK.seated; dur = CHAIR_MS.uncross; business = true; crossed = undefined; }
      if (b.cross) {
        N.cross = 1; N.top = b.cross.top; N.kind = b.cross.kind; N.arms = { l: 'knee', r: 'knee' }; N.look = 'ahead'; N.pitch = CHAIR_TRUNK.crossed;
        const fit = crossFit(N, rest);
        const bot = b.cross.top === 'l' ? 'r' : 'l';
        N.twist = fit.twist; N.feet[bot] = { ...N.feet[bot], z: N.feet[bot].z - fit.back };
        // the weight shifts a little onto the bottom leg's side
        N.px = (cur.feet.l.x + cur.feet.r.x) / 2 + (b.cross.top === 'l' ? -1 : 1) * 0.012;
        dur = CHAIR_MS.cross; business = true; crossed = b.cross;
      }
      if (b.lean) { N.pitch = CHAIR_TRUNK.back; N.pz = seatZ(N) + 0.05; N.hy = hySeat - 0.015; if (!b.cross && cur.cross === 0) N.arms = { l: 'lap', r: 'lap' }; dur = Math.max(dur, CHAIR_MS.change); business = true; }
      if (b.type) {
        // scoot in to the desk (the pelvis forward on the seat, the feet forward under the desk), lean in, hands on the keys
        N.pitch = CHAIR_TRUNK.type; N.arms = { l: 'type', r: 'type' }; N.look = 'screen'; N.typing = 1;
        if (!typedIn) { N.pz = cur.pz + DESK.scoot; for (const s of ['l', 'r'] as const) N.feet[s] = { ...N.feet[s], z: N.feet[s].z + DESK.scoot }; typedIn = true; }
        dur = Math.max(dur, CHAIR_MS.change + 300); business = true;
      }
      if (!business && b.role === 'seated' && upper) {
        // a seated beat's own gestures (a wave, a look around) over the seated legs
        for (const s of ['l', 'r'] as const) {
          const u = s === 'l' ? upper.left_arm : upper.right_arm;
          N.arms[s] = u ? { joints: u } : cur.cross > 0 ? 'knee' : cur.typing > 0 ? 'type' : 'lap';
        }
        N.look = upper.head ? { joints: upper.head } : 'ahead';
        if (upper.spine === 'lean_back' || upper.spine === 'slump') { N.pitch = upper.spine === 'slump' ? 10 : CHAIR_TRUNK.back; if (upper.spine === 'lean_back') N.pz = seatZ(N) + 0.05; }
        dur = CHAIR_MS.change; business = JSON.stringify(N.arms) !== JSON.stringify(cur.arms) || JSON.stringify(N.look) !== JSON.stringify(cur.look) || N.pitch !== cur.pitch;
      }
      const tk2 = TEMPO_K[String(b.tempo ?? 'normal')] ?? 1;
      if (business) move(b.beatIndex, dur * tk2, N, b.cross ? { a: [0.25, 1], l: [0, 0.6] } : {});
      if (b.cross && business) {
        // a look down at the knee while it crosses would need a mid look; the head settles ahead
      }
      // the rest of the beat's time is a seated hold (at least a short one: the pose reads)
      const used = tAcc - t0;
      const want = Math.max(CHAIR_MS.seatedMin * tk2, (budget ?? 0) - used);
      hold(b.beatIndex, Math.min(3500, want - (business || b.role === 'sit' ? 0 : 0)));
    }
    beatMs.set(b.beatIndex, [t0, tAcc]);
  }
  void crossed;
  const endsSeated = run.beats[run.beats.length - 1].role !== 'rise';
  if (seatedMs.length && seatedMs[seatedMs.length - 1][1] < 0) seatedMs[seatedMs.length - 1][1] = tAcc;
  // ---- frames ----
  const keys: ChairKey[] = [];
  let t = 0;
  let lastPitch: number | undefined;
  segs.forEach((sg, si) => {
    const fromSpecs = (sg as Seg & { fromSpecs?: { arms: ChairP['arms']; look: LookSpec } }).fromSpecs;
    const n = Math.max(1, Math.round(sg.dur / FRAME_MS));
    for (let i = 1; i <= n; i++) {
      const u = i / n;
      const tt = t + (sg.dur * i) / n;
      const P = sg.at(u);
      // the trunk's pitch changes at most PITCH_RATE deg/s (the balance solve meets its cap abruptly)
      if (lastPitch !== undefined) { const mx = (PITCH_RATE * (sg.dur / n)) / 1000; P.pitch = lastPitch + Math.max(-mx, Math.min(mx, P.pitch - lastPitch)); }
      lastPitch = P.pitch;
      const w = sg.armW ? sg.armW(u) : 1;
      const wl = sg.lookW ? sg.lookW(u) : w;
      let j = chairPose(P, { rest, glance, tMs: tt, breath: sg.breath ? 1 : 0 }, fromSpecs ? { arms: fromSpecs.arms, look: fromSpecs.look, w, wl } : undefined);
      if (si === 0) {
        // out of the current pose: the upper body blends from where it was
        const bw = ss(u);
        const j2 = { ...j } as JointPose;
        for (const nm of ['spine', 'chest', 'neck', 'head', ...ARMS] as JointName[]) j2[nm] = slerpEuler(inp.from[nm], j[nm], bw);
        j = j2;
      }
      if (si === segs.length - 1 && !endsSeated && i === n) j = { ...rest };
      keys.push({ tMs: Math.round(tt), joints: j, offset: { x: P.px, z: P.pz }, beatIndex: sg.beatIndex, kind: i === n ? sg.kind : 'hold' });
    }
    t += sg.dur;
  });
  // the seat: under the seated pelvis, its front edge just behind the knees
  return { keys, durationMs: Math.round(t), seat: { x: seatC.x, z: seatC.z, h: SEAT_H, kind: run.seat }, endsSeated, seatedMs, beatMs };
}
