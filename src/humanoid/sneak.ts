// Sneaking (docs/sneak.md): a prompt (or a beat) that sneaks, creeps, tiptoes or prowls keeps a sneak posture on every
// beat of the sneak, and its steps are a sneak walk.
//
// Why: there is no sneak in the library, and the 100STYLE styled walk (which crouches a sneak ~3 cm) is opt-in. The
// router composed lean_forward / slump with whatever arms it liked (cross_chest, swing_forward, a shrug, point_side),
// stand / march / tiptoe legs, and the beats around the walk (a set-up "listens and checks ahead", a "holds still")
// stood upright. The walk was the plain gait (heel strike, 0.5 m slow steps, arms swinging when at rest), and a
// tiptoe pick on a stepping beat glided the root on the toes with no steps at all (tiptoe legs are not gait legs).
//
// The sneak: knees bent (pelvis ~11 cm low; on tiptoe ~4 cm, the heels up), the trunk ~14 deg forward, the head
// forward with the eyes level, the elbows bent with the hands up near the chest (wrists soft, palms down) on every beat
// of the sneak (a beat that straightens up / relaxes / walks normally ends it); its steps are slow and short (~0.4 m,
// ~1 s each), the ball of the foot touches down first and the heel lowers slowly (tiptoe: stays up), the swing foot
// lifts high and comes down gently, the arms do not swing; the lively gaze scans. Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, FOOT_TOE, clampEuler, fkFull, groundOffset, type JointPose } from './skeleton.js';
import { solveLeg, type SneakGait } from './gait.js';
import { feetOf, liftFeet, solveArm, type Feet } from './floorreach.js';

/** false = the old staging (env HUMANOID_SNEAK=0). */
export const SNEAK_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SNEAK !== '0' };

export type SneakKind = 'sneak' | 'tiptoe';

const SNEAK_RE = /\b(?:sneak\w*|snuck|creep\w*|crept|stealth\w*|prowl\w*|tiptoe\w*|tip-toe\w*|on (?:his |her |their |your |my )?tip-?toes|pussyfoot\w*|stalk(?:s|ing|ed)? (?:up|toward|towards|across|past|through))\b/;
const NOT_SNEAK_RE = /\bsneak(?:s|ing)? (?:a |an )?(?:peek|look|glance|snack|bite|cookie)\b|\bcreep(?:s|ing)? (?:me |him |her |them )?out\b|\bcreepy\b|\bsmile creep/;
const TIPTOE_RE = /\btip-?toe\w*|\bon (?:his |her |their |your |my )?(?:tip-?)?toes\b/;
/** A beat that ends the sneak (straightens up, relaxes, walks on normally, turns to face / greets someone). */
const END_RE = /\b(?:straighten\w*|stands? (?:up|tall)|eases? (?:back )?upright|rises? (?:up|to (?:full|stand))|relax\w*|exhal\w*|sighs?|breath\w* (?:out|a sigh)|walks? (?:normally|on|away normally)|pops? up|jumps? out|leaps? out|springs? out|shouts?|yells?|says? boo|boo\b|surprises?|startles?|scares?|tags?|taps? (?:them|him|her|someone|the)|grabs?|hugs?|waves?|laughs?|celebrat\w*|cheers?)\b/;
/** Words that name what a hand does (the sneak's hands-up pose does not replace it). */
const HAND_RE = /\b(?:finger|fingers|lips|shh+|hush|point\w*|reach\w*|wave\w*|grab\w*|open\w*|push\w*|pull\w*|knock\w*|hand(?:s)? on|holds? (?:up )?(?:a|the|his|her|their)|carr\w*|cups?|cupping|covers?|touch\w*|taps?|feels? (?:the|along)|wall|door|handle|knob)\b/;

export function sneakKindOf(text: string): SneakKind | undefined {
  const s = text.toLowerCase().replace(NOT_SNEAK_RE, ' ');
  if (!SNEAK_RE.test(s)) return undefined;
  return TIPTOE_RE.test(s) && !/\bsneak|\bcreep|\bcrept|\bprowl|\bstealth/.test(s) ? 'tiptoe' : 'sneak';
}

interface BeatLike { beatIndex: number }
interface PlanLike { prompt: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string }[] } }
export interface SneakBeat { kind: SneakKind; /** the beat's words name a hand action: its arm picks are kept */ hands: boolean }

/** The sneak beats of a decision: every beat of a sneaking prompt up to one that ends the sneak; else beats whose words sneak. */
export function sneakBeatsOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): Map<number, SneakBeat> {
  const out = new Map<number, SneakBeat>();
  const prompt = d.prompt ?? '';
  const pk = sneakKindOf(prompt);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const words = (b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();
  let on = !!pk;
  let kind: SneakKind | undefined = pk;
  for (const b of beats) {
    const w = words(b);
    const bk = sneakKindOf(w);
    if (bk) { on = true; kind = pk ?? bk; }
    if (on && END_RE.test(w) && !bk) { on = false; continue; }
    if (on && kind) out.set(b.beatIndex, { kind, hands: HAND_RE.test(w) });
  }
  return out;
}

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
/** Posture numbers per kind. */
export const SNEAK = {
  sneak: { drop: 0.11, lean: 14, heel: 0, stride: 0.4, stepMs: 1000, strike: 14, rollIn: 0.45, liftM: 0.14 },
  tiptoe: { drop: 0.04, lean: 8, heel: 24, stride: 0.34, stepMs: 760, strike: 30, rollIn: 0.3, liftM: 0.12 },
} as const;

/** The gait options of a sneak's steps. */
export function sneakGait(kind: SneakKind): SneakGait {
  const k = SNEAK[kind];
  return { crouchM: k.drop, strike: k.strike, rollIn: k.rollIn, stanceHeel: k.heel, liftM: k.liftM };
}

/**
 * The sneak posture on a beat's target: the trunk forward, the head forward with the eyes level (its yaw kept: a look
 * to the side stays), the knees bent over the pose's own feet (tiptoe: the heels up), and unless `keepArms` the hands
 * up near the chest. Pure.
 */
export function sneakPose(target: JointPose, kind: SneakKind, keepArms: boolean, legs = true): JointPose {
  const k = SNEAK[kind];
  const j = { ...target } as JointPose;
  // trunk: a forward lean of the pose's own (a twist / side bend kept), at least the sneak's
  const pitch = j.hips[0] + j.spine[0] + j.chest[0];
  const add = Math.max(0, k.lean - Math.max(0, pitch));
  if (pitch > k.lean + 12) {
    // a deep bow / slump picked for "sneaks": the sneak's lean, not a fold
    const s = (k.lean + 12) / pitch;
    j.hips = [j.hips[0] * s, j.hips[1], j.hips[2]]; j.spine = [j.spine[0] * s, j.spine[1], j.spine[2]]; j.chest = [j.chest[0] * s, j.chest[1], j.chest[2]];
  }
  j.hips = [j.hips[0] + 0.4 * add, j.hips[1], j.hips[2]];
  j.spine = [j.spine[0] + 0.35 * add, j.spine[1], j.spine[2]];
  j.chest = [j.chest[0] + 0.25 * add, j.chest[1], j.chest[2]];
  // head forward, eyes level: the neck forward, the head back up by the trunk's lean (a look down picked for "sneaks"
  // is not kept: the eyes are ahead)
  const lean = j.hips[0] + j.spine[0] + j.chest[0];
  j.neck = clampEuler('neck', [10, j.neck[1], j.neck[2]]);
  j.head = clampEuler('head', [-Math.min(20, lean + 10 - 6), j.head[1], j.head[2]]);
  // legs: the pelvis lowered over the pose's own feet (heels up on tiptoe)
  if (legs) {
    const feet0 = feetOf(target);
    const feet = k.heel > 0 ? liftFeet(feet0, k.heel) : feet0;
    const g = groundOffset(target, ZERO);
    const root = { ...ZERO, y: g - k.drop + (k.heel > 0 ? 0.035 : 0) };
    solveLeg(j, root, 'l', feet.l.pos, feet.l.q, 8);
    solveLeg(j, root, 'r', feet.r.pos, feet.r.q, 8);
  }
  if (!keepArms) {
    // the hands up in front of the chest: elbows bent and tucked in (down by the ribs), wrists soft, palms down
    const f = fkFull(j, ZERO);
    const fw = V(0, 0, 1).applyQuaternion(f.rot.chest);
    for (const s of ['l', 'r'] as const) {
      const kx = s === 'l' ? 1 : -1;
      const p = f.pos.chest.clone().addScaledVector(fw, 0.24).add(V(kx * 0.12, -0.02, 0));
      const r = solveArm(j, ZERO, { side: s, point: p, at: 'palm', fingers: V(-kx * 0.15, -0.75, 0.65), palm: V(-kx * 0.1, -0.9, -0.3) }, [-60, -50]);
      for (const n of ['shoulder', 'elbow', 'wrist'] as const) j[`${s}_${n}` as JointName] = r.arm[`${s}_${n}` as JointName] as Euler;
    }
  }
  return j;
}

/** The flat feet under feet lifted `heel` deg onto their toes (liftFeet's inverse: the toes stay). */
export function flatFeet(feet: Feet, heel: number): Feet {
  if (heel <= 0) return feet;
  const one = (f: Feet['l']) => {
    const toe = new Vector3(...FOOT_TOE).applyQuaternion(f.q).add(f.pos);
    const q = f.q.clone().multiply(new Quaternion().setFromAxisAngle(V(1, 0, 0), -heel * DEG));
    return { pos: toe.sub(new Vector3(...FOOT_TOE).applyQuaternion(q)), q };
  };
  return { l: one(feet.l), r: one(feet.r) };
}
