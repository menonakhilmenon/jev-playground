// Body-part mask: which parts a beat actually animates (System 1 predicts, System 0 makes it consistent).
//
// Per beat System 1 answers `b{i}__moves_{part}` predicates ("must this part visibly change pose?") and a
// `b{i}__hand` choice (which hand performs a manual gesture). resolveMask turns those into BeatDecision.active/hand:
//   1. active = P(moves) >= ACTIVE_THRESHOLD; a missing/refused predicate counts as active (today's behaviour).
//   2. hand = left|right: the other arm is inactive unless its own predicate is very sure (>= HAND_OVERRIDE);
//      the named arm is active. hand = both: both arms active. none: predicates alone.
//   3. A part the beat phrase names explicitly ("left hand", "head", "sits", "bows") is always active.
//   4. A root move other than 'stay' keeps the legs active (steps and hops are leg actions).
//   5. A posture emotion (tired, sad, nervous, proud, angry, surprised...) keeps head + spine active: those emotions
//      are carried by the whole upper body. Upbeat emotions (happy, excited) are not: they show in arms and tempo,
//      and a gratuitous proud chest on every happy gesture is exactly what the mask is for.
//   6. Locomotion (a step root move, or walking/marching) keeps both arms active: arm swing is part of the gait.
// Rules 5-6 exist because the live predicates are near 0 for head/spine whenever the beat is a gesture, even with
// "tiredly" in the phrase, and near 0 for arms while walking (measured on the quality eval set).
// The engine (poses.ts resolvePoses) then holds an inactive part at its previous beat's pose if that is a stance
// (crossed arms, seated...), else relaxes it to rest (first beat: rest).
// The mask does NOT feed BeatDecision.confidence / escalation: a predicate's probability is the answer itself, not a
// confidence in a pick, and a wrong "inactive" only degrades to holding the previous pose (conservative), while a wrong
// "active" is exactly today's behaviour. Escalating on near-0.5 predicates would add LLM calls for little gain.
import type { OptionProb } from '../../types.js';
import type { BodyPart, RootMove } from '../types.js';
import { BODY_PARTS } from '../types.js';

export type Hand = 'none' | 'right' | 'left' | 'both';
/** Fixed option order for the hand question ("none" first, like the rest-first pose lists). */
export const HANDS: readonly Hand[] = ['none', 'right', 'left', 'both'];
export const HAND_DESCRIPTIONS: Record<Hand, string> = {
  none: 'No hand gesture in this beat (arms only follow the body, or stay as they are).',
  right: "Only the character's right hand/arm gestures; the left arm stays as it is.",
  left: "Only the character's left hand/arm gestures; the right arm stays as it is.",
  both: 'Both hands/arms gesture together (e.g. clap, shrug, both hands up, cross arms).',
};

/** P(moves) at or above this = part active. */
export const ACTIVE_THRESHOLD = 0.5;
/** With hand = left/right, the other arm stays active only if its own predicate is at least this sure. */
export const HAND_OVERRIDE = 0.9;

export function movesQuestionName(beatIndex: number, part: BodyPart): string {
  return `b${beatIndex}__moves_${part}`;
}
export function handQuestionName(beatIndex: number): string {
  return `b${beatIndex}__hand`;
}

/** Keyword check: does the beat text name this body part (or an action that is unambiguously that part's)? */
export const PART_KEYWORDS: Record<BodyPart, RegExp> = {
  head: /\b(head|nod\w*|look\w*|glanc\w*|gaz\w*|star(?:e|es|ing)|peer\w*|tilt\w*|face|eyes)\b/,
  spine: /\b(bow\w*|lean\w*|bend\w*|bent|slump\w*|slouch\w*|twist\w*|torso|chest|hunch\w*|curts(?:e|y|ies)\w*|stretch\w*)\b/,
  left_arm: /\bleft (?:hand|arm)\b|\bboth (?:hands|arms)\b|\b(?:hands|arms)\b/,
  right_arm: /\bright (?:hand|arm)\b|\bboth (?:hands|arms)\b|\b(?:hands|arms)\b/,
  legs: /\b(sit\w*|sat|kneel\w*|knelt|squat\w*|crouch\w*|duck\w*|dodg\w*|jump\w*|leap\w*|hop\w*|walk\w*|step\w*|march\w*|kick\w*|lung\w*|tiptoe\w*|stand\w* up|gets? up|rises?|legs?|feet|foot|knees?|stance|curts(?:e|y|ies)\w*)\b/,
};

/** Emotions carried by head + spine posture (rule 5). */
export const POSTURE_EMOTION =
  /\b(tired\w*|exhaust\w*|sleepy|weary|wearily|drained|sad\w*|upset|depress\w*|defeat\w*|disappoint\w*|gloom\w*|deject\w*|nervous\w*|anxious\w*|scared|afraid|worried|shy\w*|timid\w*|proud\w*|confident\w*|heroic\w*|triumphant\w*|angr\w*|mad|furious\w*|surprised|startled|shocked)\b/;
/** Locomotion in the beat text (rule 6); step root moves count too. */
export const LOCOMOTION = /\b(walk\w*|march\w*|jog\w*|run|runs|running|stroll\w*|strid\w*)\b/;

export function phraseNamesPart(text: string, part: BodyPart): boolean {
  return PART_KEYWORDS[part].test(text.toLowerCase());
}

export interface MaskInput {
  /** P(part must visibly change pose); undefined = unknown (treated as active). */
  pMoves: Partial<Record<BodyPart, number>>;
  hand?: Hand;
}

export interface MaskResult {
  active: Record<BodyPart, boolean>;
  hand: Hand;
  /** Human-readable reasons for parts whose final flag differs from the bare threshold. */
  notes: string[];
}

/** System 0 consistency rules over System 1's mask answers. Pure. `text` = beat phrase (+ emotion). */
export function resolveMask(text: string, root: RootMove, input: MaskInput): MaskResult {
  const hand = input.hand ?? 'none';
  const t = text.toLowerCase();
  const notes: string[] = [];
  const active = {} as Record<BodyPart, boolean>;
  for (const part of BODY_PARTS) {
    const p = input.pMoves[part];
    let a = p === undefined || p >= ACTIVE_THRESHOLD;
    const set = (v: boolean, why: string) => {
      if (v !== a) notes.push(`${part} ${v ? 'active' : 'inactive'}: ${why}`);
      a = v;
    };
    if (part === 'left_arm' || part === 'right_arm') {
      const own = part === 'left_arm' ? 'left' : 'right';
      if (hand === own || hand === 'both') set(true, `hand=${hand}`);
      else if (hand === (own === 'left' ? 'right' : 'left') && (p === undefined || p < HAND_OVERRIDE)) set(false, `hand=${hand}`);
    }
    if (part === 'legs' && root !== 'stay') set(true, `root=${root}`);
    if ((part === 'head' || part === 'spine') && POSTURE_EMOTION.test(t)) set(true, 'posture emotion');
    if ((part === 'left_arm' || part === 'right_arm') && (root.startsWith('step_') || LOCOMOTION.test(t))) set(true, 'locomotion');
    if (phraseNamesPart(t, part)) set(true, 'named in the beat');
    active[part] = a;
  }
  return { active, hand, notes };
}

/** Two-option distribution for a predicate, stored in BeatDecision.probabilities under its question name. */
export function predicateDist(p: number): OptionProb[] {
  return [{ value: 'yes', probability: p }, { value: 'no', probability: 1 - p }];
}
