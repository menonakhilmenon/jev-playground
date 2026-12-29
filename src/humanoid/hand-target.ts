// Hand targets from the script (docs/gen-bench.md "Script fidelity"; HUMANOID_HAND_TARGET). Pure; browser-safe.
//
// The decision model picks each arm's pose from a fixed library (elbow_bent, guard, reach_forward, ...), so where the
// script puts the hand ("place the hand at lower chest height", "the fist beside the ear", "the palm on the belly")
// is only as close as the nearest library pose: on the tune set the picked pose had the hand outside the named height
// band on 38% of those instructions (and short of "forward" on 52%). Here an arm line that names where the hand goes
// (a body landmark the hand is at / by / beside / to / ahead of / above, or "at <landmark> height") moves the picked
// pose's hand to that height when it is more than TOL off: the same torso-relative placement (anatomy/reach.ts
// placeHand: two-bone IK with a feasible elbow swivel, clear of the torso), the hand's distance forward and to its side
// kept (or brought forward for an arm the words extend forward). A solve that cannot reach, leaves the ranges or comes
// near the body keeps the pose. Opt-in (HUMANOID_HAND_TARGET=1): it moves few arms and the final-stage fidelity gain
// is +0.001.
import { Vector3 } from 'three';
import { fkFull, type JointPose } from './skeleton.js';
import { handPlacementOf, placeHand } from './anatomy/reach.js';
import type { JointName } from './types.js';

const envOf = (k: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k];
export const handTargetOn = (): boolean => envOf('HUMANOID_HAND_TARGET') === '1';

export const HAND_TARGET = { tol: 0.08, fwdMin: 0.32, errMax: 0.04, nearM: 0.0 };
/** Picks whose hand touches the body or meets the other hand (a contact the move would break), and the custom poses
 *  (self-correct's and the cards', already solved from the words): kept as they are. */
export const HAND_KEEP = /^(?:c_.*|cover_face|cross_chest|hand_on_hip|clap|hand_to_ear|salute|hand_to_mouth|hand_on_chin|hand_to_forehead|scratch_head|hand_on_heart|shrug|rest)$/;

type P = Record<JointName, Vector3>;
/** Landmarks the words name: the world height of the spot on the posed body. */
const LANDMARKS: [RegExp, (p: P) => number][] = [
  [/\b(?:overhead|above (?:the |his |her |their )?head|over (?:the |his |her |their )?head|high above)\b/, (p) => p.head.y + 0.38],
  [/\b(?:top of (?:the |his |her |their )?head|forehead|temple|brow)\b/, (p) => p.head.y + 0.17],
  [/\b(?:ears?|eyes?|eye (?:level|height)|face|nose|cheeks?|head height)\b/, (p) => p.head.y + 0.1],
  [/\b(?:chin|mouth|lips|jaw)\b/, (p) => p.head.y + 0.02],
  [/\b(?:neck|throat|collarbones?)\b/, (p) => p.neck.y - 0.03],
  [/\bshoulder (?:height|level)\b/, (p) => (p.l_shoulder.y + p.r_shoulder.y) / 2],
  [/\b(?:lower chest|solar plexus)\b/, (p) => p.chest.y + 0.01],
  [/\b(?:chest|sternum|heart|breastbone)\b/, (p) => (p.chest.y + p.neck.y) / 2 - 0.02],
  [/\b(?:belly|stomach|navel|abdomen|tummy)\b/, (p) => p.spine.y + 0.03],
  [/\b(?:waist|belt)\b/, (p) => p.hips.y + 0.08],
  [/\b(?:hips?|pocket)\b/, (p) => p.hips.y],
  [/\bthighs?\b/, (p) => p.hips.y - 0.22],
];
/** The hand is the subject (not the upper arm, the elbow or the forearm). */
const HAND_RE = /\b(?:hands?|fists?|palms?|fingers?|fingertips|wrists?|knuckles?|knife[- ]hand)\b/;
const NOT_HAND_RE = /\b(?:upper arm|elbows?|forearms?)\b/;
/** Joining the hand to the spot: at / by / beside / to / near / in front of / ahead of / above / level with ... */
const AT_RE = /\b(?:at|by|beside|near|next to|to|toward|towards|in front of|ahead of|before|above|over|level with|against|on|onto|up to|around|under|below|beneath|across)\b/;
const EXTEND_RE = /\b(?:extend\w*|reach\w*|point\w*|driv\w*|thrust\w*|push\w*|punch\w*|stretch\w*|straighten\w*|jab\w*|ahead of|out front|in front of)\b[^.;,]{0,30}\b(?:forward|ahead|out front|in front)\b|\b(?:forward|ahead)\b[^.;,]{0,20}\b(?:extend\w*|reach\w*|straight\w*)\b/;
/** Arm lines that move the hand through a path, not to a spot (a wave, a circle, a swing, a shake). */
export const PATH_RE = /\b(?:wav\w*|circl\w*|swing\w*|swung|shak\w*|wiggl\w*|flap\w*|pump\w*|sweep\w*|stir\w*|rub\w*|scratch\w*|tap\w*|drum\w*|clap\w*|snap\w*|flick\w*|twirl\w*|roll\w*|bounc\w*|wobbl\w*|jiggl\w*|loop\w*|alternat\w*)\b/;

export interface HandGoal { y: (p: P) => number; above?: boolean; below?: boolean; forward: boolean; text: string }

/** Where an arm line puts the hand, or undefined. */
export function handGoalOf(armLine: string): HandGoal | undefined {
  const t = armLine.toLowerCase();
  if (!t || PATH_RE.test(t)) return undefined;
  const forward = EXTEND_RE.test(t);
  for (const c of t.split(/[,;.]|\band\b|\bthen\b|\bwhile\b/).map((x) => x.trim()).filter(Boolean)) {
    if (NOT_HAND_RE.test(c) && !HAND_RE.test(c)) continue;
    for (const [re, y] of LANDMARKS) {
      const m = c.match(re);
      if (!m) continue;
      // "at <x> height" / "<x> level", or the hand joined to the spot by a preposition before it
      const before = c.slice(0, m.index);
      const joined = /\b(?:height|level|high)\b/.test(c.slice((m.index ?? 0), (m.index ?? 0) + m[0].length + 8)) || AT_RE.test(before.split(/\s+/).slice(-4).join(' ')) || /\boverhead\b/.test(m[0]);
      if (!joined) continue;
      // (the hand named, or the arm at a height / overhead: "thrust the arm forward at shoulder height")
      const level = /\b(?:height|level)\b/.test(c.slice(m.index ?? 0, (m.index ?? 0) + m[0].length + 8));
      if (!HAND_RE.test(c) && !(/\b(?:arm|arms)\b/.test(c) && level) && !/\boverhead\b/.test(m[0])) continue;
      const pre = before.split(/\s+/).slice(-3).join(' ');
      return { y, above: /\b(?:above|over)\b/.test(pre) && !/\boverhead\b/.test(m[0]), below: /\b(?:under|below|beneath)\b/.test(pre), forward, text: c };
    }
  }
  return undefined;
}

/**
 * The arm of `pose` (a full standing body, root at zero) with its hand moved to the goal's height (and forward), or
 * undefined when it is within TOL already or no clean solve exists. Pure.
 */
export function placeHandAtGoal(pose: JointPose, arm: 'left_arm' | 'right_arm', g: HandGoal): Partial<JointPose> | undefined {
  const f = fkFull(pose, { x: 0, y: 0, z: 0, yaw: 0 });
  const s = arm === 'left_arm' ? 'l' : 'r';
  const wy = f.pos[`${s}_wrist` as JointName].y;
  const y = g.y(f.pos as P);
  const lo = g.above ? y + 0.03 : g.below ? -Infinity : y - HAND_TARGET.tol;
  const hi = g.below ? y - 0.03 : g.above ? Infinity : y + HAND_TARGET.tol;
  const cur = handPlacementOf(pose, arm);
  const shortFwd = g.forward && cur.fwd < HAND_TARGET.fwdMin - 0.1;
  if (wy >= lo && wy <= hi && !shortFwd) return undefined;
  const ty = wy < lo ? (g.above ? lo + 0.02 : y - HAND_TARGET.tol * 0.4) : wy > hi ? (g.below ? hi - 0.02 : y + HAND_TARGET.tol * 0.4) : wy;
  const height = ty - f.pos.hips.y;
  // (a hand coming up in front of the trunk stays in front of it: at least a forearm's clearance ahead)
  const fwd = Math.max(cur.fwd, g.forward ? HAND_TARGET.fwdMin : height > 0.05 && cur.side < 0.3 ? 0.2 : cur.fwd);
  const r = placeHand(pose, arm, { fwd, height, side: cur.side });
  if (r.err > HAND_TARGET.errMax || r.violation > 5 || r.intrusion > HAND_TARGET.nearM) return undefined;
  const out: Partial<JointPose> = {};
  for (const j of [`${s}_shoulder`, `${s}_elbow`, `${s}_wrist`] as JointName[]) out[j] = r.joints[j] as JointPose[JointName];
  // keep the pose's own wrist (the hand's shape)
  out[`${s}_wrist` as JointName] = pose[`${s}_wrist` as JointName];
  return out;
}
