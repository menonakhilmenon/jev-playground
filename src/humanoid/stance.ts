// Stances the script asks for (docs/gen-bench.md "Script fidelity"). Pure; browser-safe.
//
// STANCE_STEP (HUMANOID_STANCE_STEP): a beat whose legs line steps one foot into a stance ("step the left foot half a
// step forward into a staggered stance", "step back with the right foot", "step the right foot forward and shift weight
// onto it") was played as a walking step: both feet moved and the walk ended with the feet side by side (gait.ts homes
// from 'stand'), so the stance, and every beat after it that held it, was gone (karate@9101: 0 cm of stagger asked for
// half a step). Here only the named foot steps, to a stagger the words size, the other stays planted and the root ends
// between them; beats that hold the legs keep that stance.
//
// GROUND_STANCE (HUMANOID_GROUND_STANCE): inside a stance a stance step landed in, a new legs pose with one foot a few cm
// off the floor (a card's "front knee bent 25 deg, weight forward": 6.5 cm), on a beat whose words do not lift a foot,
// was played with that foot hovering: the foot lock frees a foot the pose lifts (footlock.ts LIFT_M), so the bent knee
// carried no weight and read as a raised leg. Here the pelvis comes down onto the bent leg and the straighter leg
// reaches further out along the line away from it (its length kept), so both feet stand: a lunge's bent front knee and
// long back leg. Only a short move from where the foot stood (the foot lock steps it there); from feet side by side,
// or outside a stance step's stance, the foot lock stepped both feet with a deep pelvis dip, so those keep the pose.
import { Quaternion, Vector3 } from 'three';
import { FOOT_HEEL, FOOT_TOE, OFFSETS, fkFull, groundOffset, type JointPose } from './skeleton.js';
import { solveLeg } from './gait.js';
import type { JointName } from './types.js';

const envOf = (k: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k];
export const stanceStepOn = (): boolean => envOf('HUMANOID_STANCE_STEP') !== '0';
export const groundStanceOn = (): boolean => envOf('HUMANOID_GROUND_STANCE') !== '0';

/** Legs picks a stance step lands on. */
export const STANCE_LEGS = new Set(['step_left_forward', 'step_right_forward']);
/** Words of a walk (several steps, a pace): not a stance step. */
const WALK_RE = /\b(?:walk\w*|run\w*|jog\w*|march\w*|strid\w*|pac(?:e|es|ing)|paces|steps\b|stepping (?:forward|back|away) (?:and|then)|(?:two|three|four|five|six|several|a few|\d) (?:\w+ )?steps?|shuffl\w*|wander\w*|stroll\w*|approach\w*|advanc\w* (?:toward|towards|on))\b/i;
/** A legs line that steps one foot: the foot and the direction ("step the left foot forward", "step back with the right foot"). */
const FOOT_STEP_RE = /\b(?:step|steps|slide|slides|plant|plants|place|places|put|puts|bring|brings|move|moves|set|sets)\b[^.;,]{0,12}?\b(?:the )?(left|right) (?:foot|leg)\b[^.;,]{0,40}?\b(forward|ahead|in front|back|backward|behind)\b|\b(?:step|steps|slide|slides)\b[^.;,]{0,10}?\b(forward|ahead|back|backward)\b[^.;,]{0,12}?\b(?:with|on) the (left|right)(?: foot| leg)?\b|\b(left|right) foot\b[^.;,]{0,20}?\b(forward|ahead|in front|back|behind)\b/i;
/** Stance words: the step lands in a stance (held), not a walk's pass. */
const STANCE_RE = /\b(?:stance|stagger\w*|lunge\w*|split|fighting|ready|guard|braced?|half[- ]a[- ]step|half[- ]step)\b/i;
/** A beat whose action carries the body (a stumble's catch, a lurch, a hurried step) or dances (a dance step steps and
 * comes back): a walking step, not a stance. */
const TRAVEL_RE = /\b(?:danc\w*|jig\w*|groov\w*|jaunt\w*|lively|skip\w*|hop\w*|bounc\w*|rhythm\w*|sway\w*|shimm\w*|stumbl\w*|trip\w*|lurch\w*|totter\w*|tumbl\w*|falls?|falling|stagger(?:s|ing)? (?:forward|back\w*|away)|hurr\w*|rush\w*|dash\w*|scurr\w*|sneak\w*|tiptoe\w*|creep\w*)\b/i;
const SMALL_RE = /\b(?:half[- ]a[- ]step|half[- ]step|small|short|little|slight\w*|a bit)\b/i;
const BIG_RE = /\b(?:lunge\w*|long|big|wide|deep|large|far)\b/i;

export interface StanceStep { foot: 'l' | 'r'; stagger: number; legs: 'step_left_forward' | 'step_right_forward'; move: 'step_forward' | 'step_back' }

/**
 * A beat's stance step, or undefined: a step_forward / step_back root of one step (or a stay beat whose legs line steps a
 * foot into a stance from standing), on stance legs, whose legs line steps one foot (named, or the pick's) and does not
 * walk, on a beat whose action does not carry the body (a stumble, a lurch, a hurried step) or dance. The foot and direction
 * the words name win over the pick's.
 */
export function stanceStepOf(root: string, steps: number | undefined, legsPick: string, legsText: string, fromStanding: boolean, actionText = ''): StanceStep | undefined {
  if (!STANCE_LEGS.has(legsPick)) return undefined;
  if ((steps ?? 1) > 1 || WALK_RE.test(legsText) || TRAVEL_RE.test(`${actionText} ${legsText}`)) return undefined;
  const m = legsText.match(FOOT_STEP_RE);
  const named = m ? (m[1] ?? m[4] ?? m[5]) as string | undefined : undefined;
  const dirW = m ? (m[2] ?? m[3] ?? m[6]) as string | undefined : undefined;
  const stance = STANCE_RE.test(legsText);
  if (root === 'stay') {
    // a stay beat steps only when its words step a foot into a stance from feet side by side
    if (!fromStanding || !m || !stance) return undefined;
  } else if (root !== 'step_forward' && root !== 'step_back') return undefined;
  else if (!m && !stance) return undefined;
  const back = dirW ? /back|behind/i.test(dirW) : root === 'step_back';
  const move = back ? 'step_back' as const : 'step_forward' as const;
  // the front foot: the pick's, unless the words name the stepping foot
  let front: 'l' | 'r' = legsPick === 'step_right_forward' ? 'r' : 'l';
  let foot: 'l' | 'r';
  if (named) { foot = named === 'left' ? 'l' : 'r'; front = back ? (foot === 'l' ? 'r' : 'l') : foot; } else foot = back ? (front === 'l' ? 'r' : 'l') : front;
  const stagger = SMALL_RE.test(legsText) ? 0.3 : BIG_RE.test(legsText) ? 0.48 : 0.38;
  return { foot, stagger, legs: front === 'l' ? 'step_left_forward' : 'step_right_forward', move };
}

// ---------- ground stance ----------
/** A foot this far (m) above the other's lowest point counts as hovering (below: on the floor), up to GROUND_MAX_M (above: lifted). */
export const GROUND = { minM: 0.015, maxM: 0.12, reachMaxM: 0.32, moveMaxM: 0.1, moveStaggeredM: 0.24, staggeredM: 0.14 };

/** The ankles' stagger of a pose (left ahead = +, m), along the pelvis' facing. */
export function staggerOf(j: JointPose): number {
  const f = fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 });
  return f.pos.l_ankle.z - f.pos.r_ankle.z;
}
const LIFT_WORDS = /\b(?:lift\w*|rais\w*|kick\w*|knee up|knees? up|tap\w*|hop\w*|one (?:leg|foot)|tiptoe\w*|toes?|tip-?toe|heel\w*|point\w* the (?:foot|toe)|stomp\w*|march\w*|jump\w*|swing\w* the (?:left|right) leg|cross\w*|hook\w*|flamingo|balanc\w*|stand\w* on the (?:left|right)|pick\w* up the|off the (?:floor|ground)|in the air|mid-?air|hover\w*|dangl\w*|flick\w*|shake\w* the (?:left|right) (?:leg|foot))\b/i;
const SOLE = (j: JointPose, side: 'l' | 'r') => {
  const f = fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 });
  const a = f.pos[`${side}_ankle` as JointName], q = f.rot[`${side}_ankle` as JointName];
  return Math.min(new Vector3(...FOOT_HEEL).applyQuaternion(q).add(a).y, new Vector3(...FOOT_TOE).applyQuaternion(q).add(a).y);
};

/** Does this legs line lift a foot (a kick, a tap, a knee up, standing on one leg)? */
export const liftsFoot = (legsText: string): boolean => LIFT_WORDS.test(legsText);

/**
 * Both feet of a standing pose on the floor: the hovering foot's leg kept as posed, the other leg reaching further out
 * along the floor away from it (its hip-ankle length kept) until it stands as low under the hips. Returns undefined when
 * neither foot hovers in (GROUND.minM, GROUND.maxM] or the reach would pass GROUND.reachMaxM. Pure.
 */
export function groundStance(j: JointPose, from?: JointPose): JointPose | undefined {
  const lo = { l: SOLE(j, 'l'), r: SOLE(j, 'r') };
  const h = lo.l - lo.r;
  if (Math.abs(h) <= GROUND.minM || Math.abs(h) > GROUND.maxM) return undefined;
  const up: 'l' | 'r' = h > 0 ? 'l' : 'r', dn: 'l' | 'r' = up === 'l' ? 'r' : 'l';
  const root = { x: 0, y: groundOffset(j, { x: 0, y: 0, z: 0, yaw: 0 }), z: 0, yaw: 0 };
  const f = fkFull(j, root);
  const hip = f.pos[`${dn}_hip` as JointName], ank = f.pos[`${dn}_ankle` as JointName];
  const upA = f.pos[`${up}_ankle` as JointName];
  const d = ank.clone().sub(hip);
  const L = d.length();
  const v1 = -d.y - Math.abs(h);
  if (v1 <= 0.3) return undefined;
  const r0 = Math.hypot(d.x, d.z);
  const r1 = Math.sqrt(Math.max(0, L * L - v1 * v1));
  if (r1 - r0 > GROUND.reachMaxM) return undefined;
  // direction on the floor: away from the hovering foot (the stance's line), else the leg's own
  // (a foot ahead of the other: straight back along the facing, the stance's line; else apart sideways)
  const away = Math.abs(ank.z - upA.z) >= 0.06 ? new Vector3(0, 0, Math.sign(ank.z - upA.z)) : new Vector3(ank.x - upA.x, 0, ank.z - upA.z);
  if (away.lengthSq() < 1e-4) away.set(d.x, 0, d.z);
  if (away.lengthSq() < 1e-6) away.set(0, 0, -1);
  away.normalize();
  // the ankle's new spot: the old horizontal offset plus the extra reach along `away`, at the hovering foot's sole height
  const cur = new Vector3(d.x, 0, d.z);
  // solve |cur + away * s| = r1 for s >= 0
  const b = cur.dot(away), c = cur.lengthSq() - r1 * r1;
  const s = -b + Math.sqrt(Math.max(0, b * b - c));
  const target = hip.clone().add(cur.addScaledVector(away, s)).setY(ank.y + Math.abs(h));
  // the foot lands at most a short way from where it stood before (the foot lock steps it there), further only when
  // the body before already stood staggered the same way (from feet side by side that is a shuffle of both feet)
  if (from) {
    const st = staggerOf(from);
    const lim = Math.abs(st) >= GROUND.staggeredM && st * staggerOf(j) > 0 ? GROUND.moveStaggeredM : GROUND.moveMaxM;
    const fa = fkFull(from, root).pos[`${dn}_ankle` as JointName];
    const mv = Math.hypot(target.x - fa.x, target.z - fa.z);
    if (mv > lim) return undefined;
  }
  const out = { ...j } as JointPose;
  // the foot keeps its world rotation (flat if it was)
  const footQ = (f.rot[`${dn}_ankle` as JointName] as Quaternion).clone();
  solveLeg(out, root, dn, target, footQ);
  // accept only when the solve reached (|ankle - target| < 1.5 cm) and both soles are now within GROUND.minM
  const f2 = fkFull(out, root);
  if (f2.pos[`${dn}_ankle` as JointName].distanceTo(target) > 0.015) return undefined;
  const l2 = SOLE(out, 'l'), r2 = SOLE(out, 'r');
  if (Math.abs(l2 - r2) > GROUND.minM) return undefined;
  void OFFSETS;
  return out;
}
