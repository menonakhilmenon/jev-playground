// Shrug posture (docs/shrug.md): a shrug lifts the shoulders with the trunk upright. The router read the shrug card's
// old "upper back slightly rounded" (copied by the script writer as "round the upper back slightly and lift both
// shoulders") as spine `slump` ("shoulders rounded and back hunched") in 10 of 12 "shrug" runs, and the 20 deg chest
// flexion collapsed the trunk forward instead of showing the lift. The card now says upright; this guard keeps a
// shrug upright whichever path picks the spine (router, rules, self-correct), unless the beat's words ask for the
// hunch: a sad / tired / nervous shrug, or one whose phrase or spine note names a slump / slouch / bow / lean.
import type { BeatDecision, SequenceDecision } from './types.js';

/** Spine picks that fold the trunk forward. */
const HUNCHED = new Set(['slump', 'lean_forward', 'bow']);
/**
 * Words that want the hunch: the emotion is the slump's own (rules.ts sad / tired / nervous), or the beat or its spine
 * note names a trunk bend ("round the shoulders and lean forward a little"). The card's old "round the upper back
 * slightly and lift both shoulders" names none of them.
 */
const WANTS_HUNCH = /\b(sad\w*|tired|nervous\w*|anxious\w*|uneas\w*|worried|scared|afraid|shy|timid|exhaust\w*|weary|sleepy|defeat\w*|dejected|resign\w*|hopeless\w*|gloomy|depress\w*|disappoint\w*|deflat\w*|slump\w*|slouch\w*|hunch\w*|bow(?:s|ed|ing)?|lean\w* (?:\w+ ){0,2}(?:forward|in|over)|(?:bend\w*|bent) (?:\w+ ){0,2}(?:forward|over))\b/i;

/** A shrug's lean back is a small give of the trunk ("leans back a little"); words that ask for a big one keep it. */
const BIG_LEAN = /\b(far|way|deep\w*|big|strong\w*|dramatic\w*)\b/i;
/** Script intensity for a shrug's lean_back: intensityFactor 0.52, ~11 deg of trunk extension instead of ~22. */
export const SHRUG_LEAN_BACK_INTENSITY = 0.2;

const isShrug = (b: BeatDecision) => {
  const l = b.poses.left_arm, r = b.poses.right_arm;
  return (l === 'shrug' && (r === 'shrug' || r === 'rest')) || (r === 'shrug' && l === 'rest');
};

/**
 * A beat whose arms play the shrug (both, or one with the other resting) on a hunched spine gets spine `upright`,
 * unless its phrase / emotion / script action asks for the hunch; a lean_back under a shrug plays small
 * (SHRUG_LEAN_BACK_INTENSITY) unless the words ask for a big lean. Returns the decision itself when nothing changes.
 */
export function uprightShrugDecision(d: SequenceDecision): SequenceDecision {
  let changed = false;
  const beats = d.beats.map((b) => {
    const spine = b.poses.spine;
    if (!(HUNCHED.has(spine) || spine === 'lean_back') || !isShrug(b)) return b;
    const pb = d.plan?.beats?.find((x) => x.index === b.beatIndex);
    const sb = d.plan?.script?.beats?.[b.beatIndex];
    const words = [pb?.phrase, pb?.emotion, sb?.action, sb?.emotion, sb?.intent, sb?.body?.spine].filter(Boolean).join(' ');
    if (spine === 'lean_back') {
      // "I don't know" scripts write "lift the shoulders and lean back a little": the full lean_back (plus the
      // personality's loose posture) tipped the trunk back 20-27 deg at the shrug's peak
      if (BIG_LEAN.test(words) || (b.intensity?.spine ?? 1) <= SHRUG_LEAN_BACK_INTENSITY) return b;
      changed = true;
      return { ...b, intensity: { ...(b.intensity ?? {}), spine: SHRUG_LEAN_BACK_INTENSITY } };
    }
    if (WANTS_HUNCH.test(words)) return b;
    changed = true;
    const out: BeatDecision = { ...b, poses: { ...b.poses, spine: 'upright' } };
    if (b.intensity?.spine !== undefined) { const { spine: _s, ...rest } = b.intensity; out.intensity = rest; }
    return out;
  });
  return changed ? { ...d, beats } : d;
}
