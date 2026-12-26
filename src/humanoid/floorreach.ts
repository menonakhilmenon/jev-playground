// Floor reach (docs/floorreach.md): a beat whose words reach down to the floor or near it (pick something up, a coin,
// touch your toes, tie a shoe, pet a small dog, put a box down) gets the hand(s) there.
//
// Why: the library has no low reach. The router picked lean_forward / bow + reach_forward (an arm forward of the
// chest) + crouch / stand, so the trunk bent 25-55 deg, the knees half bent and the hands stopped at the knees
// (fingertips 41-79 cm above the floor in 36/36 runs; audit 2026-12-23 and docs/floorreach.md).
//
// The staged reach: the body is solved for the target point (fingertips on the floor in front of the feet, on the
// toes, on the laces, on a small dog's back, both hands on the sides of a box), the least-effort mix of hip hinge
// (pelvis tilt + spine / chest flexion) and knee bend that reaches it with the centre of mass over the planted feet:
//   for each trunk pitch and pelvis drop on a grid, the pelvis slides back until the CoM is over mid-foot, both legs
//   are solved onto the planted feet (two-bone IK, feet flat), the arm(s) solved onto the target (two-bone IK + the
//   wrist turned to the hand's grip orientation, elbow swivel searched), the head pitched to look at the target;
//   cost = trunk and knee effort (weighted per kind: touching the toes keeps the legs nearly straight, a box is set
//   down with the back flatter and the knees bent) + a straight-arm / cramped-arm penalty + arm-through-leg and
//   chest-into-thigh penalties; infeasible (legs or arm cannot reach, a foot would lift) candidates are dropped.
// The move is played as dense frames with the feet IK-planted (no foot slide): descent (hand leads into the target),
// the grasp hold (a stroke for a dog, laces for a shoe), and the rise: the pelvis comes back over the feet, the hand
// brings the object up to the waist / chest in front (a pick-up) and the head follows it. Pure; browser-safe.
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, FOOT_HEEL, FOOT_TOE, clampEuler, eulerToQuat, fkFull, groundOffset, type JointPose } from './skeleton.js';
import { mirrorEuler, mirrorJoints } from './poses.js';
import { solveLeg } from './gait.js';
import { armIK, MAX_REACH } from './anatomy/reach.js';
import { blendPath, maxViolation, projectFeasible } from './anatomy/feasible.js';
import { wristToward } from './face-reach.js';
import { FINGERTIP, PALM } from './face.js';
import { slerpEuler } from './motionlib/adapt.js';
import { COM_WEIGHTS } from './judge/beats.js';
import { JOINTS } from './types.js';
import { namesThrow } from './throw.js';
import { carryBeatsOf, carryHoldPose, carryRootDecision, type CarrySpec } from './carry.js';

/** false = the old staging (the beat's picks moved into and held; env HUMANOID_FLOOR=0). */
export const FLOOR_REACH = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_FLOOR !== '0' };

export type FloorKind = 'floor' | 'coin' | 'toes' | 'shoe' | 'dog' | 'box' | 'handle';
export interface FloorBeat {
  /** reach: the beat goes down to the target (and holds there); rise: the beat after a reach comes back up. */
  role: 'reach' | 'rise';
  kind: FloorKind;
  /** Reaching hands. */
  hands: ('l' | 'r')[];
  /** The hand brings the object up on the rise (a pick-up; not touching toes, a shoe, a dog, setting a box down). */
  carry: boolean;
  /** Shoe: which foot. */
  foot: 'l' | 'r';
  /** Effort weights: trunk flexion, knee bend (higher = avoided). */
  wT: number; wK: number;
  /** A carry's pick-up / put-down (carry.ts): the rise ends in (the put-down starts from) the carry's hold. */
  hold?: CarrySpec;
}

// ---------- words ----------
const NOT_RE = /\b(?:puts?|putting|sets?|setting|lowers?|lowering|places?|placing)\s+(?:(?:the|his|her|their|your|both|one|a)\s+)?(?:\w+\s+)?(?:hands?|arms?|head|chin|foot|feet|legs?|heels?|weight|eyes|gaze)\b|\bfrom the (?:table|desk|shelf|counter|bench|chair)|\b(?:table|desk|shelf|counter)\b|\bsits? down|\blies? down|\blays? down|\bkneels? down|\bsettles? down|\bcalms? down|\bslows? down|\bshuts? down|\blooks? down\b(?![^.;]{0,20}\band\b)/g;
const PICK_RE = /\bpick\w*\s+(?:\w+\s+){0,3}?up\b|\bpick\w* up\b|\bgrab\w*|\bgrasp\w*|\bscoop\w*|\bretriev\w*|\bcollect\w*|\bpicks? (?:it|the \w+)\b|\blifts? (?:the |a |an )?(?:coin|item|object|ball|box|toy|something|it)\b(?=[^.;]{0,30}\b(?:floor|ground))/;
const LOW_RE = /\b(?:floor|ground|coin|penny|dropped|fallen|toy|ball|box|crate|package|litter|trash|item|something|object|thing|keys?|pebble|stone|shell|marble|ring)\b|\bbend\w*|\bcrouch\w*|\bsquat\w*|\bstoop\w*|\bkneel\w*/;
const REACH_RE = /\breach\w*\s+(?:for\s+)?(?:the |your |his |her |their |a )(?:\w+ )?(?:shoe|laces?|toes|feet|floor|ground|coin|dog|puppy|cat|box)\b|\breach\w*\s+(?:\w+\s+){0,4}?(?:down|low|toward the (?:floor|ground|toes|feet|shoe|dog|coin)|to the (?:floor|ground|toes|feet))|\bbend\w*\s+(?:\w+\s+){0,3}?(?:to|and)\s+(?:\w+\s+){0,2}?(?:pick|grab|lift|touch|reach|tie|pet|pat|strok|lower|set|place|put|retriev|collect|scoop)|\btouch\w* (?:the |your |his |her |their |my )?toes|\b(?:tie|ties|tying|lace|laces|lacing)\s+(?:up\s+)?(?:the |a |your |his |her |their |my |one )?(?:\w+ )?(?:shoe|lace|boot|sneaker)|\b(?:pets?|petting|pats?|patting|strok\w*|scratch\w*)\s+(?:the |a |his |her |their |your )?(?:\w+ ){0,2}?(?:dog|puppy|cat|kitten|pet|pup)\b|\blowers? (?:\w+ ){0,2}?toward the (?:shoe|foot|feet|toes|dog|floor|ground)/;
const PUT_RE = /\b(?:sets?|setting|puts?|putting|places?|placing|lowers?|lowering|rests?|resting)\b[^.;]{0,40}?\b(?:down|on(?:to)? the (?:floor|ground)|to the (?:floor|ground)|toward the (?:floor|ground))/;
const RISE_RE = /\bris\w*|\brose\b|\bstraighten\w*|\bstands?\b|\bstanding\b|\bstood\b|\bcomes? (?:back )?up|\bgets? (?:back )?up|\bback up\b|\blifts?\b|\bpush\w* up|\bupright\b|\bcheck\w*|\blets? go|\breleas\w*|\bsettl\w*/;

export function floorKindOf(text: string): FloorKind {
  const s = text.toLowerCase();
  if (/\btoes?\b/.test(s)) return 'toes';
  if (/\bshoe|\blaces?\b|\blacing|\bboot|\bsneaker/.test(s)) return 'shoe';
  if (/\bdog|\bpupp|\bpup\b|\bcat\b|\bkitten|\bpet\b|\bpets\b|\bpetting/.test(s)) return 'dog';
  if (/\bbox|\bcrate|\bpackage|\bbasket|\bsuitcase|\bcarton|\bparcel/.test(s)) return 'box';
  if (/\bcoin|\bpenny|\bdime|\bquarter\b|\bkeys?\b|\bring\b|\bpebble|\bmarble|\bbutton|\bearring|\bpin\b|\bneedle/.test(s)) return 'coin';
  return 'floor';
}

/** The beat's words reach down to the floor (cleaned of non-reach uses first). */
export function namesFloorReach(words: string, prompt = ''): boolean {
  const s = words.toLowerCase().replace(NOT_RE, ' ; ');
  const ctx = `${s} ${prompt.toLowerCase().replace(NOT_RE, ' ; ')}`;
  if (REACH_RE.test(s)) return true;
  // tying / working at a shoe the prompt names ("works at the shoe as if tying it")
  if (/\b(?:ti(?:e|es|ed|ing)|lac(?:e|es|ing)|knot\w*|work\w* (?:at|on))\b/.test(s) && /\bshoe|\blace|\bboot|\bsneaker/.test(ctx) && !/\bris\w*|\bstand\w*|\bstraighten\w*|\bcheck\w*/.test(s)) return true;
  if (PICK_RE.test(s) && LOW_RE.test(ctx) && !/\bfrom (?:a|the) (?:table|desk|shelf)/.test(ctx)) return true;
  // lowering oneself to sit / lie / kneel on the floor is not a reach
  if (PUT_RE.test(s) && /\b(?:floor|ground)\b/.test(ctx) && !/\bsit\w*|\bsat\b|\blie\b|\blies\b|\blying\b|\blay\b|\bkneel\w*|\b(?:him|her|them|your|my|one)sel(?:f|ves)\b/.test(s)) return true;
  return false;
}

interface BeatLike { beatIndex: number; hand?: string; root?: string }
interface PlanLike { prompt: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string; body?: Partial<Record<string, string>> }[] } }

function handsOf(kind: FloorKind, words: string, hand: string | undefined): ('l' | 'r')[] {
  const s = words.toLowerCase();
  if (kind === 'toes' || kind === 'shoe' || kind === 'box' || /\bboth hands\b|\btwo hands\b|\bwith both\b/.test(s)) return ['l', 'r'];
  if (/\bleft hand\b|\bleft arm\b|\bwith the left\b/.test(s)) return ['l'];
  if (/\bright hand\b|\bright arm\b|\bwith the right\b/.test(s)) return ['r'];
  return [hand === 'left' ? 'l' : 'r'];
}

const WEIGHTS: Record<FloorKind, [number, number]> = { floor: [1, 0.5], coin: [1, 0.5], toes: [0.6, 14], shoe: [1, 0.6], dog: [1, 0.8], box: [2.2, 0.4], handle: [1.6, 0.45] };

/** A carry's floor reach (carry.ts): a handle beside the foot (one hand; both: one each side), or a box's sides. */
function carryReach(spec: CarrySpec, carry: boolean): Pick<FloorBeat, 'kind' | 'hands' | 'carry' | 'wT' | 'wK' | 'hold'> {
  const kind: FloorKind = spec.kind === 'side' || spec.kind === 'both' ? 'handle' : 'box';
  const hands: ('l' | 'r')[] = spec.kind === 'side' ? [spec.side] : ['l', 'r'];
  return { kind, hands, carry, wT: WEIGHTS[kind][0], wK: WEIGHTS[kind][1], hold: spec };
}

/**
 * The floor-reach beats of a decision: reach beats (words naming a reach down to the floor / toes / a shoe / a dog /
 * setting something down) and the beat right after the last of a run of them (rise). Pure.
 */
export function floorBeatsOf(d0: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): Map<number, FloorBeat> {
  const out = new Map<number, FloorBeat>();
  // (a carry's roots follow its words: carry.ts carryRootDecision, as compile.ts applies it)
  const d = carryRootDecision(d0 as Parameters<typeof carryRootDecision>[0]) as typeof d0;
  const prompt = d.prompt ?? '';
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const sb = (b: BeatLike) => d.plan.script?.beats[b.beatIndex];
  const words = (b: BeatLike) => `${sb(b)?.action ?? ''} ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();
  const body = (b: BeatLike) => Object.values(sb(b)?.body ?? {}).join(' ; ').toLowerCase();
  // a carry (carry.ts): its pick-up beat reaches for the load (a handle / the box's sides), its put-down sets it down
  const carryInfo = carryBeatsOf(d);
  let prev: FloorBeat | undefined;
  for (const b of beats) {
    const w = words(b);
    const cb = carryInfo.get(b.beatIndex);
    if (cb && (cb.role === 'pick' || cb.role === 'put') && (b.root ?? 'stay') === 'stay') {
      const fb: FloorBeat = { role: 'reach', foot: 'l', ...carryReach(cb.spec, cb.role === 'pick') };
      out.set(b.beatIndex, fb);
      prev = fb;
      continue;
    }
    if (cb && prev && prev.role === 'reach') {
      // the beat after the pick-up rises with the load (into the carry's hold)
      out.set(b.beatIndex, { ...prev, role: 'rise' });
      prev = undefined;
      continue;
    }
    if (cb) { prev = undefined; continue; }
    // a throw prompt's "scoops up the ball" gathers it for the throw (not off the floor unless the words say so)
    const throwGather = namesThrow(prompt) && !/\b(?:floor|ground)\b/.test(w);
    const isReach = !throwGather && namesFloorReach(w, prompt) && !(prev && RISE_RE.test(w) && !REACH_RE.test(w.replace(/\bstraighten\w*|\brises?\b/g, ' ')));
    if (isReach && (b.root ?? 'stay') === 'stay') {
      const kind = floorKindOf(`${w} ${floorKindOf(w) === 'floor' ? prompt : ''}`);
      const ctx = `${w} ${body(b)}`;
      let [wT, wK] = WEIGHTS[kind];
      if (/\bdeep (?:crouch|squat)|\bsquat\w*|\bbend\w* (?:both |the )?knees|\bcrouch\w*/.test(ctx)) wK *= 0.6;
      if (/\b(?:from|at) the (?:hips|waist)|\bhinge\w*|\bfold\w* forward|\bbend\w* forward|\bbends? over\b/.test(ctx)) wT *= 0.7;
      if (/\bknees? straight|\bstraight legs?|\blegs? straight|\bwithout bending/.test(ctx)) wK *= 4;
      const lift = PICK_RE.test(w) || PICK_RE.test(prompt.toLowerCase());
      const carry = (kind === 'floor' || kind === 'coin' || (kind === 'box' && lift)) && !PUT_RE.test(w) && lift;
      const foot: 'l' | 'r' = /\bleft (?:shoe|foot|boot|sneaker)/.test(`${w} ${prompt}`) ? 'l' : /\bright (?:shoe|foot|boot|sneaker)/.test(`${w} ${prompt}`) ? 'r' : 'l';
      // a pick-up whose words name no lift still brings the object up when the prompt is a pick-up
      const fb: FloorBeat = { role: 'reach', kind, hands: handsOf(kind, w, b.hand ?? sb(b)?.dominantHand), carry: carry || (prev?.carry ?? false), foot, wT, wK };
      // a reach run keeps its kind and hands (the second beat "mimes tying" names no shoe)
      if (prev && prev.role === 'reach' && kind === 'floor' && prev.kind !== 'floor') Object.assign(fb, { kind: prev.kind, hands: prev.hands, foot: prev.foot, wT: prev.wT, wK: prev.wK });
      out.set(b.beatIndex, fb);
      prev = fb;
      continue;
    }
    if (prev && prev.role === 'reach') {
      // the beat after a reach: comes back up (carrying what was picked up)
      const fb: FloorBeat = { ...prev, role: 'rise', carry: prev.carry && !/\blets? go|\breleas\w*|\bdrops?\b|\bputs? (?:it|the \w+) down/.test(w) };
      out.set(b.beatIndex, fb);
    }
    prev = undefined;
  }
  return out;
}

/** Parts a floor reach drives (self-correct keeps them: the solve, not a re-pick, puts the hand on the floor). */
export function floorParts(f: FloorBeat): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return f.role === 'reach' ? ['head', 'spine', 'left_arm', 'right_arm', 'legs'] : f.carry ? [f.hands[0] === 'l' ? 'left_arm' : 'right_arm', 'legs'] : ['legs'];
}

// ---------- geometry ----------
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const mirrorPose = (p: JointPose): JointPose => ({ ...p, ...mirrorJoints(p) }) as JointPose;
const mirrorQ = (q: Quaternion) => new Quaternion(q.x, -q.y, -q.z, q.w);
const mirrorV = (v: Vector3) => V(-v.x, v.y, v.z);
/** Deepest pelvis tilt over the thighs (deg): a toe touch tips the pelvis ~60-70 deg, the lumbar / thoracic spine the rest. */
const PELVIS_TILT_MAX = 100;

/** Planted feet in the character frame (x = left, z = forward): ankle position and world rotation. */
export interface Feet { l: { pos: Vector3; q: Quaternion }; r: { pos: Vector3; q: Quaternion } }

/** The feet of a pose standing on the zero root (grounded). */
export function feetOf(j: JointPose): Feet {
  const g = groundOffset(j, ZERO);
  const f = fkFull(j, { ...ZERO, y: g });
  return { l: { pos: f.pos.l_ankle.clone(), q: f.rot.l_ankle.clone() }, r: { pos: f.pos.r_ankle.clone(), q: f.rot.r_ankle.clone() } };
}

/** Both feet flat on the floor (the reach plants them; a kneel / sit / raised foot is not staged). */
export function feetPlanted(j: JointPose): boolean {
  const g = groundOffset(j, ZERO);
  const f = fkFull(j, { ...ZERO, y: g });
  for (const s of ['l', 'r'] as const) {
    const a = `${s}_ankle` as const;
    for (const c of [FOOT_HEEL, FOOT_TOE]) if (new Vector3(...c).applyQuaternion(f.rot[a]).add(f.pos[a]).y > 0.03) return false;
    if (f.pos[`${s}_knee`].y < 0.25) return false;
  }
  return true;
}

function toeOf(feet: Feet, s: 'l' | 'r'): Vector3 { return new Vector3(...FOOT_TOE).applyQuaternion(feet[s].q).add(feet[s].pos); }

/** Hand targets (character frame): the touching hand point, which hand point it is, and the grip's finger / palm directions (left-hand convention: palm normal = the hand's -X). */
export interface HandTarget { side: 'l' | 'r'; point: Vector3; at: 'tips' | 'palm'; fingers: Vector3; palm: Vector3; /** The wrist's start for its turn toward the grip (the side's own convention; default 0): a per-frame solve passes the previous frame's so the wrist stays on one branch. */ wrist0?: Euler }

export function handTargets(f: FloorBeat, feet: Feet, near = 0, wide = 0): HandTarget[] {
  // near: the floor / coin / box spot this much closer to the feet (a squat reaches just past the toes); wide: this
  // much further out to the hand's side (a one-handed pick-up beside the foot)
  const zToe = Math.max(toeOf(feet, 'l').z, toeOf(feet, 'r').z);
  const xl = feet.l.pos.x, xr = feet.r.pos.x;
  const sx = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
  return f.hands.map((s): HandTarget => {
    const k = sx(s);
    switch (f.kind) {
      case 'toes': return { side: s, point: V(s === 'l' ? xl : xr, 0.09, toeOf(feet, s).z - 0.03), at: 'tips', fingers: V(0, -0.75, 0.66), palm: V(0, -0.66, -0.75) };
      case 'shoe': {
        const a = feet[f.foot].pos;
        return { side: s, point: V(a.x + k * 0.035, 0.1, a.z + 0.07), at: 'tips', fingers: V(-k * 0.25, -1, 0.25), palm: V(k * 0.9, 0, -0.4) };
      }
      case 'dog': return { side: s, point: V(k * 0.14, 0.36, zToe + 0.26), at: 'palm', fingers: V(0, -0.2, 1), palm: V(0, -1, 0.2) };
      case 'box': return { side: s, point: V(k * 0.19, 0.12, zToe + 0.18 - near), at: 'tips', fingers: V(0, -1, 0.15), palm: V(-k, 0, 0) };
      // a carry's handle (suitcase / bucket / bag) beside the foot, gripped from above
      case 'handle': return { side: s, point: V((s === 'l' ? xl : xr) + k * (0.17 + wide), 0.36, zToe - 0.06 - near), at: 'palm', fingers: V(0, -1, 0.15), palm: V(-k, 0, 0) };
      case 'coin': return { side: s, point: V(k * (0.1 + 0.5 * near + wide), 0.012, zToe + 0.13 - near), at: 'tips', fingers: V(-k * 0.1, -1, 0.35), palm: V(-k * 0.6, -0.2, -0.8) };
      default: return { side: s, point: V(k * (0.11 + 0.5 * near + wide), 0.025, zToe + 0.15 - near), at: 'tips', fingers: V(-k * 0.1, -1, 0.35), palm: V(-k * 0.6, -0.2, -0.8) };
    }
  });
}

/** World hand rotation (left-hand convention) with the fingers along `fingers` (local -Y) and the palm facing `palm` (local -X). */
function gripQ(fingers: Vector3, palm: Vector3): Quaternion {
  const Y = fingers.clone().normalize().negate();
  let Xn = palm.clone().negate();
  Xn.addScaledVector(Y, -Xn.dot(Y));
  if (Xn.lengthSq() < 1e-6) Xn = V(1, 0, 0).addScaledVector(Y, -Y.x);
  Xn.normalize();
  const Z = new Vector3().crossVectors(Xn, Y).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(Xn, Y, Z));
}

const ARM_SWIVELS = [-40, -20, 0, 20, 40, 60];
const POLE = V(1, 0.1, -0.5).normalize();

function segDist(p: Vector3, a: Vector3, b: Vector3): number {
  const ab = b.clone().sub(a);
  const u = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / (ab.lengthSq() || 1)));
  return p.distanceTo(a.clone().add(ab.multiplyScalar(u)));
}

/** Penetration (m, > 0 = inside) of an arm's elbow / forearm / hand points into the legs and torso of the posed body. */
function armClash(f: ReturnType<typeof fkFull>, side: 'l' | 'r', tip: Vector3): number {
  const e = f.pos[`${side}_elbow`], w = f.pos[`${side}_wrist`];
  let worst = -Infinity;
  const pts = [e, e.clone().lerp(w, 0.5), w, w.clone().lerp(tip, 0.5)];
  for (const p of pts) {
    for (const s of ['l', 'r'] as const) {
      worst = Math.max(worst, 0.075 - segDist(p, f.pos[`${s}_hip`], f.pos[`${s}_knee`]), 0.06 - segDist(p, f.pos[`${s}_knee`], f.pos[`${s}_ankle`]));
    }
    worst = Math.max(worst, 0.12 - segDist(p, f.pos.hips, f.pos.chest.clone().lerp(f.pos.neck, 0.5)));
  }
  return worst;
}

/** Left arm (of pose p on root) onto the hand target (left convention, character frame). */
function solveLeftArm(p: JointPose, root: typeof ZERO, t: HandTarget, swivels = ARM_SWIVELS): { arm: Partial<Record<JointName, Euler>>; err: number; clash: number; strain: number; cost: number } {
  const f = fkFull(p, root);
  const chestInv = f.rot.chest.clone().invert();
  const desired = gripQ(t.fingers, t.palm);
  const handPt = V(...(t.at === 'palm' ? PALM : FINGERTIP));
  let best: { arm: Partial<Record<JointName, Euler>>; err: number; clash: number; strain: number; cost: number } | undefined;
  for (const s of swivels) {
    let wrist: Euler = t.wrist0 ? [...t.wrist0] as Euler : [0, 0, 0];
    let wT = t.point.clone().sub(handPt.clone().applyQuaternion(desired));
    let arm: Partial<Record<JointName, Euler>> = {};
    for (let it = 0; it < 3; it++) {
      const local = wT.clone().sub(f.pos.l_shoulder).applyQuaternion(chestInv);
      arm = armIK(local, POLE, s, wrist);
      const g = fkFull({ ...p, ...arm } as JointPose, root);
      wrist = wristToward(g.rot.l_elbow, desired, wrist);
      const handQ = g.rot.l_elbow.clone().multiply(eulerToQuat(wrist));
      wT = t.point.clone().sub(handPt.clone().applyQuaternion(handQ));
      arm = { ...arm, l_wrist: wrist };
    }
    const dist = wT.distanceTo(f.pos.l_shoulder);
    arm = { ...armIK(wT.clone().sub(f.pos.l_shoulder).applyQuaternion(chestInv), POLE, s, wrist), l_wrist: wrist };
    const viol = maxViolation({ l_shoulder: arm.l_shoulder, l_elbow: arm.l_elbow, l_wrist: arm.l_wrist });
    const g = fkFull({ ...p, ...arm } as JointPose, root);
    const tip = new Vector3(...FINGERTIP).applyQuaternion(g.rot.l_wrist).add(g.pos.l_wrist);
    const hp = handPt.clone().applyQuaternion(g.rot.l_wrist).add(g.pos.l_wrist);
    const err = hp.distanceTo(t.point);
    const clash = armClash(g, 'l', tip);
    const strain = dist / MAX_REACH;
    const cost = viol * 0.5 + err * 200 + Math.max(0, clash) * 300 + Math.abs(s) / 60;
    if (!best || cost < best.cost) best = { arm, err, clash, strain, cost };
  }
  return best!;
}

/** Either arm (the right arm solves the mirror image and is mirrored back). */
export function solveArm(p: JointPose, root: typeof ZERO, t: HandTarget, swivels?: number[]): ReturnType<typeof solveLeftArm> {
  if (t.side === 'l') return solveLeftArm(p, root, t, swivels);
  const r = solveLeftArm(mirrorPose(p), { ...root, x: -root.x }, { ...t, point: mirrorV(t.point), fingers: mirrorV(t.fingers), palm: mirrorV(t.palm), ...(t.wrist0 ? { wrist0: mirrorEuler(t.wrist0) } : {}) }, swivels);
  return { ...r, arm: mirrorJoints(r.arm) };
}

/** Neck + head pitched (and turned a little) so the eyes look at `target`. */
export function lookAt(p: JointPose, root: typeof ZERO, target: Vector3): Pick<JointPose, 'neck' | 'head'> {
  const j = { ...p, neck: [0, 0, 0], head: [0, 0, 0] } as JointPose;
  const f = fkFull(j, root);
  const eye = new Vector3(0, 0.1, 0.06).applyQuaternion(f.rot.head).add(f.pos.head);
  const d = target.clone().sub(eye).applyQuaternion(f.rot.neck.clone().invert()).normalize();
  const pitch = Math.atan2(-d.y, Math.max(0.05, d.z)) / DEG;
  const yaw = Math.atan2(d.x, Math.max(0.05, d.z)) / DEG;
  // the eyes do part of it (a full head pitch to the target reads as craning)
  const pp = 0.8 * pitch, yy = 0.6 * Math.max(-40, Math.min(40, yaw));
  return { neck: clampEuler('neck', [0.45 * pp, 0.4 * yy, 0]), head: clampEuler('head', [0.55 * pp, 0.6 * yy, 0]) };
}

/** Free (not reaching) arm: hangs toward the floor, or rests on the thigh above the knee in a deep bend. */
function freeArm(p: JointPose, root: typeof ZERO, side: 'l' | 'r'): Partial<Record<JointName, Euler>> {
  const f = fkFull(p, root);
  const k = side === 'l' ? 1 : -1;
  const sh = f.pos[`${side}_shoulder`];
  const knee = f.pos[`${side}_knee`], hip = f.pos[`${side}_hip`];
  const kneeBent = p[`${side}_knee`][0];
  // resting on the thigh just above the knee when the knee is bent and the thigh is within reach; else hanging
  // in a deep squat the knee is up by the shoulder: the forearm rests over the knee, the hand hanging inside it
  const deep = kneeBent > 115;
  const onThigh = deep ? knee.clone().add(V(-k * 0.07, -0.14, 0.1)) : hip.clone().lerp(knee, 0.8).add(V(k * 0.04, 0.06, 0.02));
  const point = kneeBent > 45 && onThigh.distanceTo(sh) < MAX_REACH + 0.08 ? onThigh : sh.clone().add(V(k * 0.06, -0.5, 0.06));
  const t: HandTarget = { side, point, at: 'palm', fingers: deep ? V(-k * 0.1, -1, 0.3) : kneeBent > 45 ? V(-k * 0.2, -0.6, 0.8) : V(0, -1, 0.1), palm: deep ? V(-k * 0.3, 0.3, -1) : kneeBent > 45 ? V(0, -1, 0) : V(-k, 0, 0) };
  return solveArm(p, root, t, [0, 20, 40]).arm;
}

/** CoM (character frame) of a pose on a root. */
function comOf(j: JointPose, root: typeof ZERO): Vector3 {
  const f = fkFull(j, root);
  const c = new Vector3();
  let w = 0;
  for (const n of JOINTS) { c.addScaledVector(f.pos[n], COM_WEIGHTS[n]); w += COM_WEIGHTS[n]; }
  return c.multiplyScalar(1 / w);
}

export interface LowPose {
  joints: JointPose;
  /** Root (character frame; y = the grounded height). */
  root: { x: number; y: number; z: number; yaw: number };
  cost: number;
  /** Hand point to target (m), per reaching hand. */
  err: number;
  trunk: number; knee: number; drop: number;
  /** Heel lift (deg, the feet pivot on the toes; 0 = flat). */
  heel: number;
  /** Knee-out angle (deg) of the legs' IK. */
  kneeOut: number;
  /** The legs' stance at the low pose. */
  stance: Stance;
  targets: HandTarget[];
}

/**
 * The legs at a low pose: both feet planted, the heels lifted `heel` deg onto the balls of the feet, the knees `ko` deg
 * out; the trunk side-bent `lean` deg (+ = to the right) toward a one-handed reach beside the foot. A half-kneel: the
 * `kneel` foot stepped back onto its tucked toes, that knee on the floor, the other foot planted.
 */
export interface Stance { feet: Feet; heel: number; ko: number; lean?: number; kneel?: 'l' | 'r' }

const THETA_MAX = 155;
/** Upper body of a candidate: pelvis tilt, spine and chest flexion for a total trunk pitch (deg). */
function trunkOf(theta: number, share = 0.7): { hips: number; spine: number; chest: number } {
  // a hinge is mostly the pelvis tipping over the thighs (the anatomy layer does not limit the pelvis: balance and the
  // hip's flexion range do); in a deep squat the thighs already take the hip's range, so the lumbar spine bends instead
  const hips = Math.min(PELVIS_TILT_MAX, share * theta);
  const r = theta - hips;
  const spine = Math.min(50, 0.62 * r);
  const chest = Math.min(35, r - spine);
  return { hips, spine, chest };
}

/** Body pose with the trunk pitch, the pelvis at `drop` below standing, slid back for balance, legs on the feet. */
/** The feet with the heels lifted `pitch` deg, pivoting on the toes (a deep squat comes up onto the balls of the feet). */
export function liftFeet(feet: Feet, pitch: number): Feet {
  if (pitch <= 0) return feet;
  const one = (f: Feet['l']) => {
    const toe = new Vector3(...FOOT_TOE).applyQuaternion(f.q).add(f.pos);
    const q = f.q.clone().multiply(new Quaternion().setFromAxisAngle(V(1, 0, 0), pitch * DEG));
    return { pos: toe.sub(new Vector3(...FOOT_TOE).applyQuaternion(q)), q };
  };
  return { l: one(feet.l), r: one(feet.r) };
}

function bodyAt(base: JointPose, feet: Feet, theta: number, drop: number, mid: number, u0 = 0, share = 0.7, ko = 0, lean = 0): { j: JointPose; root: typeof ZERO; ok: boolean; u: number } {
  const t = trunkOf(theta, share);
  const j = { ...base } as JointPose;
  j.hips = [t.hips, 0, 0]; j.spine = [t.spine, 0, 0.6 * lean]; j.chest = [t.chest, 0, 0.4 * lean];
  let u = u0;
  let root = { x: (feet.l.pos.x + feet.r.pos.x) / 2, y: -drop, z: u, yaw: 0 };
  let ok = true;
  for (let it = 0; it < 4; it++) {
    root = { ...root, z: u };
    solveLeg(j, root, 'l', feet.l.pos, feet.l.q, ko);
    solveLeg(j, root, 'r', feet.r.pos, feet.r.q, ko);
    const c = comOf(j, root);
    const du = mid - c.z;
    if (Math.abs(du) < 0.003) break;
    u += du / 0.78;
  }
  root = { ...root, z: u };
  solveLeg(j, root, 'l', feet.l.pos, feet.l.q, ko);
  solveLeg(j, root, 'r', feet.r.pos, feet.r.q, ko);
  // the legs must reach the feet with the feet flat
  const f = fkFull(j, root);
  for (const s of ['l', 'r'] as const) {
    if (f.pos[`${s}_ankle`].distanceTo(feet[s].pos) > 0.012) ok = false;
    if (Math.abs(f.rot[`${s}_ankle`].dot(feet[s].q)) < 0.999) ok = false;
  }
  // nothing through the floor (a heel / toe dipping in would lift the whole pose when it is grounded)
  if (ok && groundOffset(j, root) > 0.004) ok = false;
  return { j, root, ok, u };
}

/**
 * The least-effort low pose for a floor reach from the standing pose `from` (its feet planted): trunk pitch and pelvis
 * drop searched on a grid (coarse, then fine around the best), the pelvis slid back for balance, legs on the feet,
 * arm(s) on the target, the free arm hanging / on the thigh, the head looking at the target. Pure.
 */
export function solveLowPose(from: JointPose, f0: FloorBeat, rest: JointPose, feet0: Feet = feetOf(from), kneel?: 'l' | 'r'): LowPose | undefined {
  // a half-kneel works at the front foot's shoe
  const f = kneel && f0.kind === 'shoe' ? { ...f0, foot: kneel === 'l' ? 'r' as const : 'l' as const } : f0;
  const reaching = new Set(f.hands);
  const base = { ...from } as JointPose;
  for (const n of ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'] as JointName[]) base[n] = [...rest[n]] as Euler;
  const toeZ = Math.max(...(['l', 'r'] as const).map((s) => toeOf(feet0, s).z));
  const heelZ = Math.min(...(['l', 'r'] as const).map((s) => new Vector3(...FOOT_HEEL).applyQuaternion(feet0[s].q).add(feet0[s].pos).z));
  // the trunk's comfortable limit: a pick-up / a box / a dog keeps the back fairly upright (a squat, not a jackknife);
  // touching the toes is the hinge itself
  const cap = f.kind === 'toes' ? THETA_MAX : f.kind === 'dog' ? 75 : 65;
  const one = f.hands.length === 1 && (f.kind === 'floor' || f.kind === 'coin');
  const nears: [number, number][] = f.kind === 'handle' ? [[0, 0], [-0.06, 0], [0, 0.05]] : f.kind === 'box' ? [[0, 0], [0.06, 0], [0.12, 0]] : f.kind === 'floor' || f.kind === 'coin' ? [[0, 0], [0.06, 0], [0.12, 0], ...(one ? [[0.1, 0.1], [0.16, 0.14]] as [number, number][] : [])] : [[0, 0]];
  // stances: both feet planted, flat or with the heels up onto the balls of the feet, the knees straight ahead or out
  const stances: { st: Stance; mid: number; cost: number }[] = [];
  const leans = one ? LEANS.map((l) => (f.hands[0] === 'r' ? l : -l)) : [0];
  if (!kneel) for (const heel of HEELS) for (const ko of KNEE_OUT) for (const lean of leans) stances.push({ st: { feet: liftFeet(feet0, heel), heel, ko, lean }, mid: heel > 0 ? toeZ - 0.075 : (heelZ + toeZ) / 2 - 0.01, cost: 0.25 * (heel / 30) + 0.3 * (lean / 20) ** 2 });
  if (kneel) {
    for (const back of KNEEL_BACK) {
      const toe = toeOf(feet0, kneel).clone();
      toe.z -= back;
      const ank = toe.clone().sub(new Vector3(...FOOT_TOE).applyQuaternion(feet0[kneel].q));
      const tucked = liftFeet({ l: { pos: ank, q: feet0[kneel].q }, r: { pos: ank, q: feet0[kneel].q } }, KNEEL_TOE_PITCH).l;
      const feet = { ...feet0, [kneel]: tucked } as Feet;
      for (const mid of KNEEL_MID) for (const ko of KNEE_OUT) stances.push({ st: { feet, heel: 0, ko, kneel }, mid: heelZ + mid, cost: 0 });
    }
  }
  const evalC = (theta: number, drop: number, si: number, share: number, full: boolean) => {
    const { st, mid, cost: stCost } = stances[si];
    const b = bodyAt(base, st.feet, theta, drop, mid, 0, share, st.ko, st.lean ?? 0);
    if (!b.ok) return undefined;
    const fk0 = fkFull(b.j, b.root);
    let kneeY = 0;
    if (st.kneel) {
      // the back knee rests on the floor (not through it: grounding would lift the front foot off)
      kneeY = fkFull(b.j, b.root).pos[`${st.kneel}_knee`].y;
      if (kneeY < 0.05 || kneeY > 0.11) return undefined;
    }
    const knee = st.kneel ? b.j[st.kneel === 'l' ? 'r_knee' : 'l_knee'][0] : (b.j.l_knee[0] + b.j.r_knee[0]) / 2;
    if (knee > 145) return undefined;
    // the hips within their range (with straight knees the hamstrings stop the pelvis tipping further)
    if (maxViolation({ l_hip: b.j.l_hip, l_knee: b.j.l_knee, r_hip: b.j.r_hip, r_knee: b.j.r_knee }) > 2) return undefined;
    // chest / belly into the thighs
    let fold = -Infinity;
    for (const s of ['l', 'r'] as const) for (const p of [fk0.pos.chest, fk0.pos.spine.clone().lerp(fk0.pos.chest, 0.5), fk0.pos.neck]) fold = Math.max(fold, 0.11 - segDist(p, fk0.pos[`${s}_hip`].clone().lerp(fk0.pos[`${s}_knee`], 0.15), fk0.pos[`${s}_knee`]));
    const flex = b.j.spine[0] + b.j.chest[0];
    // the head below the hips reads as folded in half (only a toe touch goes there)
    const headLow = Math.max(0, fk0.pos.hips.y + 0.1 - fk0.pos.head.y);
    let cost = f.wT * (theta / 90) ** 2 + 0.012 * Math.max(0, theta - cap) ** 2 + 0.5 * (flex / 40) ** 2
      + f.wK * (knee / 140) ** 2 + stCost + kneeOutCost(st.ko, knee) + 20 * Math.max(0, kneeY - 0.07) + Math.max(0, fold) * 60 + (f.kind === 'toes' ? 0 : headLow * 25);
    let err = 0;
    let j = { ...b.j } as JointPose;
    let tg: HandTarget[] = [];
    let armCost = Infinity;
    for (const [near, wide] of nears) {
      const targets = handTargets(f, feet0, near, wide);
      let c = 0.3 * near / 0.12 + wide;
      let e = 0;
      const jj = { ...b.j } as JointPose;
      for (const t of targets) {
        const sh = fk0.pos[`${t.side}_shoulder`];
        const d = t.point.distanceTo(sh) - (t.at === 'palm' ? 0.06 : 0.11);
        if (!full) { c += Math.max(0, d / MAX_REACH - 0.97) * 300 + Math.max(0, d / MAX_REACH - 0.93) * 60 + Math.max(0, 0.5 - d / MAX_REACH) * 4; continue; }
        const r = solveArm(jj, b.root, t);
        Object.assign(jj, r.arm);
        e = Math.max(e, r.err);
        c += r.err * 150 + Math.max(0, r.err - 0.02) * 2000 + Math.max(0, r.strain - 0.96) * 60 + Math.max(0, 0.5 - r.strain) * 4 + Math.max(0, r.clash) * 200;
      }
      if (c < armCost) { armCost = c; err = e; j = jj; tg = targets; }
    }
    cost += armCost;
    if (full) {
      for (const s of ['l', 'r'] as const) if (!reaching.has(s)) Object.assign(j, freeArm(j, b.root, s));
      const centre = tg.reduce((a, t) => a.add(t.point), new Vector3()).multiplyScalar(1 / tg.length);
      Object.assign(j, lookAt(j, b.root, centre));
    }
    return { j, root: b.root, cost, err, knee, targets: tg };
  };
  type C = { theta: number; drop: number; si: number; share: number; cost: number };
  const coarse: C[] = [];
  for (let si = 0; si < stances.length; si++) for (const share of SHARES) for (let theta = 10; theta <= (f.kind === 'toes' ? THETA_MAX : 110); theta += 10) for (let drop = 0; drop <= 0.7; drop += 0.05) {
    const r = evalC(theta, drop, si, share, false);
    if (r) coarse.push({ theta, drop, si, share, cost: r.cost });
  }
  if (!coarse.length) return undefined;
  coarse.sort((a, b) => a.cost - b.cost);
  // fine: around the 4 best coarse cells, with the arm solved
  let best: (LowPose & { cost: number }) | undefined;
  const seen = new Set<string>();
  for (const c of coarse.slice(0, 4)) {
    for (const dt of [-5, 0, 5]) for (const dd of [-0.025, 0, 0.025]) {
      const theta = Math.max(0, Math.min(THETA_MAX, c.theta + dt)), drop = Math.max(0, c.drop + dd);
      const key = `${theta}|${drop.toFixed(3)}|${c.si}|${c.share}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const r = evalC(theta, drop, c.si, c.share, true);
      if (!r) continue;
      const st = stances[c.si].st;
      if (!best || r.cost < best.cost) best = { joints: r.j, root: r.root, cost: r.cost, err: r.err, trunk: theta, knee: r.knee, drop, heel: st.heel, kneeOut: st.ko, stance: st, targets: r.targets };
    }
  }
  if (!best) return undefined;
  const joints = projectFeasible(best.joints);
  return { ...best, joints, root: { ...best.root, y: groundOffset(joints, ZERO) } };
}

/** Knees out: an effort when the knees are a little bent, natural in a deep squat (the trunk drops between the thighs). */
function kneeOutCost(ko: number, knee: number): number {
  return 0.15 * (ko / 30) * (1 - 2.5 * Math.min(1, Math.max(0, (knee - 100) / 40)));
}

/** Heel lifts searched (deg). */
const HEELS = [0, 25];
/** Side bends searched for a one-handed pick-up (deg). */
const LEANS = [0, 15, 30];
/** Half-kneel: how far the kneeling foot steps back (toe to toe, m), its toes tucked (foot pitch, deg), the CoM aimed this far behind the front heel (m: inside the diagonal
 * support of the front foot, the back knee and toes). */
const KNEEL_BACK = [0.75, 0.9];
const KNEEL_TOE_PITCH = 90;
/** A plain kneel's stepping toe: lift (m). */
const KNEEL_TOE_LIFT = 0.07;
const KNEEL_MID = [-0.17, -0.22];
/** Knee-out angles searched (deg; the knees open so the trunk fits between the thighs). */
const KNEE_OUT = [0, 15, 30];
/** Pelvis shares of the trunk pitch searched (the rest is lumbar / thoracic flexion). */
const SHARES = [0.25, 0.45, 0.7, 0.85];

/** Standing pose `to` with the carrying hand in front of the body: waist height (a pick-up), chest (a coin: looked at). */
export function carryPose(to: JointPose, f: FloorBeat): JointPose {
  if (f.hold) return projectFeasible(carryHoldPose(to, f.hold));
  const j = { ...to } as JointPose;
  const fk0 = fkFull(j, ZERO);
  const two = f.hands.length > 1;
  for (const s of f.hands) {
    const k = s === 'l' ? 1 : -1;
    const hips = fk0.pos.hips;
    const point = V(two ? k * 0.15 : k * 0.07, hips.y + (f.kind === 'coin' ? 0.3 : f.kind === 'box' ? 0.12 : 0.17), hips.z + (f.kind === 'coin' ? 0.3 : 0.3));
    const t: HandTarget = { side: s, point, at: 'palm', fingers: two ? V(0, -0.3, 1) : V(-k * 0.5, 0, 1), palm: two ? V(-k, 0, 0) : V(0, -1, 0) };
    Object.assign(j, solveArm(j, ZERO, t, [0, 20, 40]).arm);
  }
  if (f.kind === 'coin') {
    const tip = fkFull(j, ZERO).pos[`${f.hands[0]}_wrist`];
    Object.assign(j, lookAt(j, ZERO, tip));
  }
  return projectFeasible(j);
}

// ---------- staging ----------
export interface FloorFrame { t: number; joints: JointPose; base: { x: number; z: number; yaw: number } }

const UPPER: JointName[] = ['hips', 'spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const FRAME_MS = 1000 / 30;

/** Character-frame offset -> world on a base. */
export function toWorld(base: { x: number; z: number; yaw: number }, lx: number, lz: number): { x: number; z: number } {
  const r = base.yaw * DEG;
  return { x: base.x + lx * Math.cos(r) + lz * Math.sin(r), z: base.z - lx * Math.sin(r) + lz * Math.cos(r) };
}

/**
 * Dense frames for a move from `a` to `b` (character-frame roots on the planted feet of `feet`), the feet IK-planted on
 * every frame; `prog` maps time share -> progress (the upper body), `lower` the pelvis' own progress. Pure.
 */
/** A plain kneel's pelvis goes down over the front foot before it goes back over the knee (env HUMANOID_KNEEL_BAL=0: both together). */
export const kneelBalOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_KNEEL_BAL !== '0';
export function plantedMove(a: { joints: JointPose; root: { x: number; y: number; z: number } }, b: { joints: JointPose; root: { x: number; y: number; z: number } }, feet: Feet, base: { x: number; z: number; yaw: number }, T: number, opts: { lead?: number; arms?: number; sa?: Stance; sb?: Stance; toeArc?: boolean; weight?: number; armPath?: boolean } = {}): FloorFrame[] {
  const frames: FloorFrame[] = [];
  // (a generic clip, opts.armPath: the arms on the anatomical in-between, anatomy/feasible.ts blendPath; the per-joint
  // slerp's short way from a raised arm to a bent one went through the back of the shoulder, 53 deg past its rotation,
  // and the hand 11 cm through the chest: story_hands@9101)
  const armPath = opts.armPath ? blendPath(a.joints, b.joints, { detour: true }) : undefined;
  const n = Math.max(2, Math.round(T / FRAME_MS));
  const lead = opts.lead ?? 0; // > 0: the pelvis leads the upper body (a rise), < 0: lags (a descent)
  const sa = opts.sa, sb = opts.sb;
  const heelA = sa?.heel ?? 0, heelB = sb?.heel ?? 0, koA = sa?.ko ?? 0, koB = sb?.ko ?? 0;
  // a half-kneel's foot steps (lifted, never slid): back early on the way down, forward late on the way up
  const swing = sb?.kneel ?? sa?.kneel;
  const fromF = sa?.kneel ? sa.feet : feet, toF = sb?.kneel ? sb.feet : feet;
  // (a plain kneel's rise lifts the back foot earlier: the pelvis coming forward over the front foot overstretched
  // the back leg and dragged its toes)
  // (HUMANOID_KNEEL_BAL: the foot lifts once the weight is over the front foot, not at once)
  const [w0, w1] = sb?.kneel && !sa?.kneel ? (opts.toeArc && kneelBalOn() ? [0.24, 0.62] : [0.05, 0.5]) : opts.toeArc ? [0.3, 0.75] : [0.5, 0.95];
  for (let i = 1; i <= n; i++) {
    const s = i / n;
    const pu = ss(Math.min(1, Math.max(0, (s - Math.max(0, -lead)) / (1 - Math.abs(lead)))));
    const pl = ss(Math.min(1, Math.max(0, s / (1 - Math.max(0, lead)))));
    const pa = opts.arms !== undefined ? ss(Math.min(1, Math.max(0, (s - opts.arms) / (1 - opts.arms)))) : pu;
    const j = { ...a.joints } as JointPose;
    const ap = armPath?.(pa);
    for (const nm of UPPER) { const arm = nm.includes('shoulder') || nm.includes('elbow') || nm.includes('wrist'); j[nm] = arm && ap ? [...ap[nm]] as Euler : slerpEuler(a.joints[nm], b.joints[nm], arm ? pa : pu); }
    // a half-kneel step: the pelvis lowers once the stepping foot is down (descent), and is up over the front foot
    // before that foot lifts (rise)
    const pr = !swing || sa?.kneel === sb?.kneel ? pl : sb?.kneel ? ss(Math.min(1, Math.max(0, (s - 0.3) / 0.7))) : ss(Math.min(1, s / 0.55));
    const root = { x: a.root.x + (b.root.x - a.root.x) * pr, y: a.root.y + (b.root.y - a.root.y) * pr, z: a.root.z + (b.root.z - a.root.z) * pr, yaw: 0 };
    // (a plain kneel, HUMANOID_KNEEL_BAL: the pelvis goes down over the front foot first and back over the knee only
    // once that is near the floor: lowered and moved back together, the body was behind the front foot with the back
    // foot on its toes for most of the descent; the rise mirrors it)
    if (opts.toeArc && swing && sa?.kneel !== sb?.kneel && kneelBalOn()) {
      const c = (x: number) => Math.min(1, Math.max(0, x));
      const q = sb?.kneel ? s : 1 - s;
      const down = ss(c((q - 0.3) / 0.45)), back = ss(c((q - 0.55) / 0.45));
      const A = sb?.kneel ? a.root : b.root, B = sb?.kneel ? b.root : a.root;
      root.y = A.y + (B.y - A.y) * (0.7 * down + 0.3 * back);
      root.z = A.z + (B.z - A.z) * back;
    }
    const fe = { ...liftFeet(feet, heelA + (heelB - heelA) * pl) };
    if (swing && sa?.kneel !== sb?.kneel) {
      const u = Math.min(1, Math.max(0, (s - w0) / (w1 - w0)));
      const us = ss(u);
      const A = fromF[swing], B = toF[swing];
      if (opts.toeArc) {
        // the toe lifts before the foot travels and comes down onto its spot from above (a plain kneel's step: the
        // tucking foot skimmed the floor for its last 10 cm)
        const h = ss(Math.min(1, Math.max(0, (u - 0.15) / 0.65)));
        const q = A.q.clone().slerp(B.q, ss(Math.min(1, u / 0.8)));
        const toe = toeOf({ l: A, r: A }, 'l').lerp(toeOf({ l: B, r: B }, 'l'), h).add(V(0, KNEEL_TOE_LIFT * Math.sin(Math.PI * u), 0));
        fe[swing] = { pos: toe.sub(new Vector3(...FOOT_TOE).applyQuaternion(q)), q };
      } else fe[swing] = { pos: A.pos.clone().lerp(B.pos, us).add(V(0, 0.09 * Math.sin(Math.PI * u), 0)), q: A.q.clone().slerp(B.q, us) };
      // the weight over the front foot while the other steps and until the knee is down (descent) / from the knee
      // leaving the floor until the foot is back (rise)
      const st = swing === 'l' ? 'r' : 'l';
      const c = (x: number) => Math.min(1, Math.max(0, x));
      const lat = sb?.kneel ? ss(c((s - w0) / ((w1 - w0) / 2))) * (1 - ss(c((s - 0.75) / 0.25))) : ss(c(s / 0.25)) * (1 - ss(c((s - 0.85) / 0.15)));
      if (opts.toeArc) {
        // a plain kneel: over the front foot while the other is in the air; with both feet down and the knee not
        // yet on the floor, on the diagonal between the front heel and the back toes (the support then)
        const x0 = root.x, Fx = feet[st].pos.x;
        const xAir = x0 + (Fx - x0) * (kneelBalOn() ? 1.05 : opts.weight ?? 0.75);
        const K = sb?.kneel ? toF[swing] : fromF[swing];
        const kt = toeOf({ l: K, r: K }, 'l');
        const fh = new Vector3(...FOOT_HEEL).applyQuaternion(feet[st].q).add(feet[st].pos);
        const xd = Fx + (kt.x - Fx) * c((fh.z - root.z) / Math.max(0.05, fh.z - kt.z));
        if (sb?.kneel) {
          const xa = x0 + (xAir - x0) * ss(c(kneelBalOn() ? (s - 0.03) / (w0 - 0.03) : (s - w0) / ((w1 - w0) / 2)));
          const xk = xd + (x0 - xd) * ss(c((s - 0.85) / 0.15));
          root.x = xa + (xk - xa) * ss(c((s - w1) / 0.1));
        } else {
          const x1 = x0 + (xd - x0) * ss(c(s / 0.12));
          const x2 = x1 + (xAir - x1) * ss(c((s - 0.1) / (w0 - 0.1)));
          root.x = x2 + (x0 - x2) * ss(c((s - w1) / (1 - w1)));
        }
      } else root.x += (feet[st].pos.x - root.x) * (opts.weight ?? 0.75) * lat;
    } else if (swing) fe[swing] = toF[swing];
    const ko = koA + (koB - koA) * pl;
    solveLeg(j, root, 'l', fe.l.pos, fe.l.q, ko);
    solveLeg(j, root, 'r', fe.r.pos, fe.r.q, ko);
    const w = toWorld(base, root.x, root.z);
    frames.push({ t: Math.round((T * i) / n), joints: j, base: { x: w.x, z: w.z, yaw: base.yaw } });
  }
  return frames;
}

/** Hold frames on the low pose: a dog is stroked (the palm slides forward and back), laces are worked (both hands circle). */
export function holdFrames(low: LowPose, f: FloorBeat, feet: Feet, base: { x: number; z: number; yaw: number }, holdMs: number): FloorFrame[] {
  const w = toWorld(base, low.root.x, low.root.z);
  const b = { x: w.x, z: w.z, yaw: base.yaw };
  if (holdMs <= 0) return [];
  if (f.kind !== 'dog' && f.kind !== 'shoe') return [{ t: Math.round(holdMs), joints: low.joints, base: b }];
  const period = f.kind === 'dog' ? 900 : 700;
  const cycles = Math.max(1, Math.round(holdMs / period));
  const dur = cycles * period;
  const frames: FloorFrame[] = [];
  const n = Math.round(dur / FRAME_MS);
  for (let i = 1; i <= n; i++) {
    const tt = (dur * i) / n;
    const ph = (2 * Math.PI * tt) / period;
    const env = Math.min(1, tt / 250, (dur - tt) / 250);
    const j = { ...low.joints } as JointPose;
    for (const t0 of low.targets) {
      const k = t0.side === 'l' ? 1 : -1;
      const off = f.kind === 'dog'
        ? V(0, 0.015 * (1 - Math.cos(ph)), 0.07 * Math.sin(ph))
        : V(0.025 * Math.cos(ph + (k > 0 ? 0 : Math.PI)), 0.025 * Math.sin(ph + (k > 0 ? 0 : Math.PI)), 0);
      const t = { ...t0, point: t0.point.clone().addScaledVector(off, env) };
      Object.assign(j, solveArm(j, low.root, t, [0, 20, 40]).arm);
    }
    frames.push({ t: Math.round(tt), joints: i === n ? low.joints : projectFeasible(j), base: b });
  }
  return frames;
}

/**
 * A kneel (or sit) the words name keeps its legs (a knee goes down: not a planted stance): only the trunk and arms are
 * solved onto the target (a shoe: the front foot's laces), the trunk pitch searched, the head looking at it. Pure.
 */
/** Deepest extra pelvis tilt on a kneel (deg). */
const KNEEL_TILT_MAX = 40;
export function solveKneelUpper(target: JointPose, f: FloorBeat, rest: JointPose): JointPose | undefined {
  const g = groundOffset(target, ZERO);
  const root = { ...ZERO, y: g };
  const feet = feetOf(target);
  const fk0 = fkFull(target, root);
  // the front (planted) foot: the one whose knee is up
  const front: 'l' | 'r' = fk0.pos.l_knee.y >= fk0.pos.r_knee.y ? 'l' : 'r';
  const fb: FloorBeat = { ...f, foot: front };
  const targets = handTargets(fb, feet);
  const centre = targets.reduce((a, t) => a.add(t.point), new Vector3()).multiplyScalar(1 / targets.length);
  let best: { j: JointPose; cost: number } | undefined;
  for (let theta = 0; theta <= 120; theta += 5) {
    const j = { ...target } as JointPose;
    for (const n of ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'] as JointName[]) j[n] = [...rest[n]] as Euler;
    // the pelvis tips forward over the front thigh (legs re-solved onto the kneel's feet), the spine and chest bend
    const hp = Math.min(KNEEL_TILT_MAX, 0.35 * theta);
    const r = theta - hp;
    j.hips = [target.hips[0] + hp, target.hips[1], target.hips[2]];
    j.spine = [Math.min(50, 0.62 * r), 0, 0];
    j.chest = [Math.min(35, r - Math.min(50, 0.62 * r)), 0, 0];
    solveLeg(j, root, 'l', feet.l.pos, feet.l.q);
    solveLeg(j, root, 'r', feet.r.pos, feet.r.q);
    let cost = f.wT * (theta / 90) ** 2;
    for (const ht of targets) {
      const r = solveArm(j, root, ht);
      Object.assign(j, r.arm);
      cost += r.err * 150 + Math.max(0, r.strain - 0.95) * 60 + Math.max(0, 0.5 - r.strain) * 4 + Math.max(0, r.clash) * 200;
    }
    if (!best || cost < best.cost) best = { j, cost };
  }
  if (!best) return undefined;
  const j = best.j;
  for (const s of ['l', 'r'] as const) if (!f.hands.includes(s)) Object.assign(j, freeArm(j, root, s));
  Object.assign(j, lookAt(j, root, centre));
  return projectFeasible(j);
}

/**
 * A plain kneel (docs/turnkneel.md): the half-kneel the pose path used to slide into. From the standing pose `from`
 * (feet planted), the `kneel` foot stepped back onto its tucked toes, that knee on the floor, the other foot where it
 * stood, the pelvis over the support; the upper body is `target`'s (the beat's own picks). Searched on the step length,
 * the CoM aim and the pelvis drop: the back knee resting on the floor, the hips and knees in range, the front shin
 * near vertical. Pure; undefined when no candidate fits.
 */
export function solveKneelStance(from: JointPose, target: JointPose, kneel: 'l' | 'r'): LowPose | undefined {
  const feet0 = feetOf(from);
  const heelZ = Math.min(...(['l', 'r'] as const).map((s) => new Vector3(...FOOT_HEEL).applyQuaternion(feet0[s].q).add(feet0[s].pos).z));
  const front = kneel === 'l' ? 'r' : 'l';
  const base = { ...target, hips: [0, 0, 0] } as JointPose;
  let best: (LowPose & { cost: number }) | undefined;
  for (const back of KNEEL_BACK) {
    const toe = toeOf(feet0, kneel).clone();
    toe.z -= back;
    const ank = toe.clone().sub(new Vector3(...FOOT_TOE).applyQuaternion(feet0[kneel].q));
    const tucked = liftFeet({ l: { pos: ank, q: feet0[kneel].q }, r: { pos: ank, q: feet0[kneel].q } }, KNEEL_TOE_PITCH).l;
    const feet = { ...feet0, [kneel]: tucked } as Feet;
    for (const mid of KNEEL_MID) for (let drop = 0.2; drop <= 0.7 + 1e-9; drop += 0.0125) {
      const b = bodyAt(base, feet, 0, drop, heelZ + mid);
      if (!b.ok) continue;
      const kneeY = fkFull(b.j, b.root).pos[`${kneel}_knee`].y;
      if (kneeY < 0.05 || kneeY > 0.11) continue;
      if (maxViolation({ l_hip: b.j.l_hip, l_knee: b.j.l_knee, r_hip: b.j.r_hip, r_knee: b.j.r_knee }) > 2) continue;
      const fk = b.j[`${front}_knee`][0];
      if (fk > 140) continue;
      // the knee resting on the floor (not pressed into it), the front shin near vertical, a short step
      const cost = 400 * (kneeY - 0.07) ** 2 + ((fk - 90) / 45) ** 2 + 0.5 * ((back - KNEEL_BACK[0]) / 0.15) ** 2;
      if (best && cost >= best.cost) continue;
      const j = { ...b.j } as JointPose;
      for (const n of ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'] as JointName[]) j[n] = [...target[n]] as Euler;
      best = { joints: j, root: b.root, cost, err: 0, trunk: 0, knee: fk, drop, heel: 0, kneeOut: 0, stance: { feet, heel: 0, ko: 0, kneel }, targets: [] };
    }
  }
  if (!best) return undefined;
  const joints = projectFeasible(best.joints);
  return { ...best, joints, root: { ...best.root, y: groundOffset(joints, ZERO) } };
}
