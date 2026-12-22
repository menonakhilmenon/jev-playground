// Engine-bound poses (docs/custompose.md): library poses that carry more than joint angles. A custom part pose
// (custom-pose.ts: angle bins from the text, a reference image) or a text-solved pose-pair cycle (cycles.ts) is joint
// angles only, so putting one in place of these loses the behaviour the engine attaches to the library pose:
//
//   oscillation  the pose's own cycle (wave, nod, head shake, march): the repetition at a real period
//   airborne     jump legs: the root lifts off and lands
//   grounded     hipsDrop legs (sit, squat, kneel, crouch, lunge): the hips go down to the pose's height
//   contact      touch poses (clap, cover_face, hand_on_hip, ...): a hand meets the body / the other hand
//   aimed        point poses (point_forward / point_side / point_back, aim.ts): the arm keeps its world elevation
//                through a lean, a side / back point is anchored to the body, and the gaze looks along the arm
//                (docs/point.md)
//   locomotion   a beat whose root moves (steps, turns, hop): the gait / jump owns the legs; on steps the arm swing
//                is coupled to the gait
//
// The self-correct verifier judges still frames, so it cannot see an oscillation, a gait or a jump and flags these
// parts as mismatches; the angle-bin custom that replaced them then "wins" its noisy still-frame check and breaks the
// clip (crouched shuffle instead of a walk, an arm across the face instead of a wave). Measured on 80 UI-path runs
// (docs/custompose.md): every broken run was one of these replacements. Such parts may still be re-picked from the
// library (another library pose keeps its own engine behaviour), rewritten by the script level, or kept.
//
// Pure; browser-safe.
import type { BeatDecision, BodyPart } from './types.js';
import { getPose } from './poses.js';
import { TOUCH_POSES } from './judge/checks.js';
import { AIMED_ARM_POSES } from './aim.js';

export type EngineBinding = 'oscillation' | 'airborne' | 'grounded' | 'contact' | 'aimed' | 'locomotion';

const TOUCH = new Set<string>(TOUCH_POSES);

/** Why `part`'s current pick on this beat must not be replaced by a custom pose / cycle (undefined = free). */
export function engineBinding(beat: Pick<BeatDecision, 'poses' | 'root'>, part: BodyPart): EngineBinding | undefined {
  // any root move (steps, turns, a hop) is driven through the legs; the arm swing is coupled to the steps only
  if (beat.root && beat.root !== 'stay' && part === 'legs') return 'locomotion';
  if (beat.root?.startsWith('step_') && (part === 'left_arm' || part === 'right_arm')) return 'locomotion';
  const name = beat.poses[part];
  if (!name || name.startsWith('c_')) return undefined; // a custom pose carries nothing extra
  const lib = getPose(part, name);
  if (!lib) return undefined;
  if (lib.cycle?.length) return 'oscillation';
  if (part === 'legs' && lib.airborne) return 'airborne';
  if (part === 'legs' && (lib.hipsDrop ?? 0) > 0) return 'grounded';
  if ((part === 'left_arm' || part === 'right_arm') && TOUCH.has(name)) return 'contact';
  if ((part === 'left_arm' || part === 'right_arm') && AIMED_ARM_POSES.has(name)) return 'aimed';
  return undefined;
}

/** Parts of a beat whose picks are engine-bound (in BodyPart order). */
export function engineBoundParts(beat: Pick<BeatDecision, 'poses' | 'root'>, parts: readonly BodyPart[]): BodyPart[] {
  return parts.filter((p) => engineBinding(beat, p) !== undefined);
}

/**
 * May a text-solved pose-pair cycle re-pose this beat? Not when the root travels or hops (the gait / jump is the
 * rhythm), and not when a part already plays an oscillating or contact library pose (the repetition / contact is
 * already staged; a cycle solved from the text replaces it with two static angle-bin poses).
 */
export function cycleAllowed(beat: Pick<BeatDecision, 'poses' | 'root'>, parts: readonly BodyPart[]): boolean {
  if (beat.root && beat.root !== 'stay') return false;
  return !parts.some((p) => { const b = engineBinding(beat, p); return b === 'oscillation' || b === 'contact'; });
}
