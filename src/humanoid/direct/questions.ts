// State + question construction for the humanoid Decisions API request.
import type { DecisionQuestion } from '../../decide/client.js';
import { MAX_QUESTIONS } from '../../decide/questions.js';
import type { Beat, BeatDecision, BeatPlan, BodyPart } from '../types.js';
import { BODY_PARTS } from '../types.js';
import { BEAT_SLOTS, PART_LABEL, questionName, type BeatSlot, type OptionSets } from './options.js';
import { HAND_DESCRIPTIONS, HANDS, handQuestionName, movesQuestionName } from './mask.js';
import { formatScript } from './script.js';
import { locomotionAsks, locomotionQuestions, WALK_TEMPO_NOTE } from './locomotion.js';

export const HUMANOID_PREAMBLE =
  'You direct keyframe animation for a single humanoid character standing on a flat floor, facing the viewer. ' +
  'For each beat of the sequence, choose one named pose per body part plus how the body moves, its tempo, easing and hold. ' +
  "Left and right always mean the character's own left and right.";

export const CONTINUITY_NOTE =
  'Continuity: the beats play in order as one continuous performance. Prefer poses that flow from the previous beat. ' +
  "Body parts a beat does not mention stay at their resting pose (head neutral, spine upright, arms rest) unless the emotion calls for something else. " +
  "Legs stay 'stand' unless the beat needs the legs. Root stays 'stay' unless the character walks, steps, turns or jumps. " +
  'Root moves are relative to where the character faces at that moment: after it turns around, walking away from the viewer is step_forward. ' +
  'Respect explicit constraints such as which hand, "without moving feet" or "slowly".';

export const MAX_BEATS = 6;

export function beatLabel(beat: Beat, total: number): string {
  return `Beat ${beat.index + 1} of ${total}: '${beat.phrase}'${beat.emotion ? ` (feeling ${beat.emotion})` : ''}`;
}

export function slotInstruction(beat: Beat, total: number, slot: BeatSlot): string {
  const b = beatLabel(beat, total);
  switch (slot) {
    case 'head':
    case 'spine':
    case 'left_arm':
    case 'right_arm':
      return `${b}. Which ${PART_LABEL[slot]} pose?`;
    case 'legs':
      return `${b}. Which legs pose? Use 'stand' unless this beat needs the legs.`;
    case 'root':
      return `${b}. How does the whole body move across the floor during this beat?`;
    case 'tempo':
      return locomotionAsks(`${beat.phrase}`).steps ? `${b}. ${WALK_TEMPO_NOTE}.` : `${b}. How fast should this beat's movement be?`;
    case 'easing':
      return `${b}. Which easing curve fits this beat's movement?`;
    case 'hold':
      return `${b}. How long is the beat's final pose held before the next beat starts?`;
  }
}

const MOVES_LABEL: Record<BodyPart, string> = {
  head: 'head',
  spine: 'spine/torso',
  left_arm: "left arm (the character's own left)",
  right_arm: "right arm (the character's own right)",
  legs: 'legs',
};

export function movesInstruction(beat: Beat, total: number, part: BodyPart): string {
  return (
    `In ${beatLabel(beat, total)}, must the ${MOVES_LABEL[part]} visibly change pose to perform this beat's action ` +
    '(or to show a strong bodily emotion such as slumping when tired)? Answer no if it can stay as it was.'
  );
}

export function handInstruction(beat: Beat, total: number): string {
  return `${beatLabel(beat, total)}. Which hand(s) perform this beat's hand or arm gesture? A one-handed gesture uses one hand unless both are asked for.`;
}

/** Mask questions for one beat: a moves predicate per body part (BODY_PARTS order), then the hand choice. */
export function maskQuestions(beat: Beat, total: number): DecisionQuestion[] {
  return [
    ...BODY_PARTS.map((part) => ({ type: 'predicate' as const, name: movesQuestionName(beat.index, part), instructions: movesInstruction(beat, total, part) })),
    { type: 'choice' as const, name: handQuestionName(beat.index), instructions: handInstruction(beat, total), choices: HANDS.map((h) => ({ value: h, description: HAND_DESCRIPTIONS[h] })) },
  ];
}

/** Mask questions per beat (5 predicates + hand). */
export const MASK_QUESTIONS_PER_BEAT = BODY_PARTS.length + 1;

/**
 * Questions for one beat: the BEAT_SLOTS choices (tempo is a choice question, see README in this folder's index.ts),
 * then, with mask on, the body-part mask questions.
 */
export function beatQuestions(beat: Beat, total: number, sets: OptionSets, mask = true): DecisionQuestion[] {
  const qs: DecisionQuestion[] = BEAT_SLOTS.map((slot) => ({
    type: 'choice' as const,
    name: questionName(beat.index, slot),
    instructions: slotInstruction(beat, total, slot),
    choices: sets[slot],
  }));
  // root motion amount (steps / turn angle), only for beats that mention travel or turning (locomotion.ts)
  qs.push(...locomotionQuestions(beat.index, beatLabel(beat, total), `${beat.phrase} ${beat.emotion ?? ''}`));
  return mask ? [...qs, ...maskQuestions(beat, total)] : qs;
}

export function formatBeatLine(beat: Beat): string {
  return `${beat.index + 1}. ${beat.phrase}${beat.emotion ? ` [emotion: ${beat.emotion}]` : ''}`;
}

export function formatPicks(d: Pick<BeatDecision, 'poses' | 'root' | 'tempo' | 'easing' | 'hold' | 'steps' | 'turnDeg'>): string {
  const amount = d.steps !== undefined ? `, steps=${d.steps}` : d.turnDeg !== undefined ? `, turn=${d.turnDeg}` : '';
  return `${BODY_PARTS.map((p) => `${p}=${d.poses[p]}`).join(', ')}, root=${d.root}${amount}, tempo=${d.tempo}, easing=${d.easing}, hold=${d.hold}`;
}

/** Context for script plans: how to read the director's script. */
export const SCRIPT_NOTE =
  "Director's script: an animator wrote these acting notes for the beats above. Stage each part's direction with the closest pose; " +
  "a part whose direction is 'hold' is not involved and keeps its previous pose. Times are seconds from the clip start.";

/** State for the whole sequence: prompt + numbered beats (+ the director's script) + continuity note. */
export function buildSequenceState(plan: BeatPlan): string {
  return [
    `Prompt: ${JSON.stringify(plan.prompt)}`,
    `Beats (${plan.beats.length}, in order):`,
    ...plan.beats.map(formatBeatLine),
    ...(plan.script ? ['', SCRIPT_NOTE, formatScript(plan.script)] : []),
    ...(plan.staging ? ['', `Staging plan (blocking: timing, weight, lead part per beat): ${plan.staging}`] : []),
    '',
    CONTINUITY_NOTE,
  ].join('\n');
}

/** State for one beat in sequential mode: the same, plus what was already picked for earlier beats. */
export function buildSequentialState(plan: BeatPlan, beat: Beat, previous: BeatDecision[]): string {
  const lines = [buildSequenceState(plan), '', `Now deciding beat ${beat.index + 1} only.`];
  if (previous.length) {
    lines.push('Already decided:');
    for (const d of previous) lines.push(`- beat ${d.beatIndex + 1}: ${formatPicks(d)}`);
  }
  return lines.join('\n');
}

export interface SequenceQuestionSet {
  state: string;
  questions: DecisionQuestion[];
}

export function buildSequenceQuestions(plan: BeatPlan, sets: OptionSets, mask = true): SequenceQuestionSet {
  const perBeat = BEAT_SLOTS.length + 2 + (mask ? MASK_QUESTIONS_PER_BEAT : 0); // + up to 2 locomotion questions
  const beats = plan.beats.slice(0, Math.floor(MAX_QUESTIONS / perBeat));
  const questions = beats.flatMap((b) => beatQuestions(b, plan.beats.length, sets, mask));
  return { state: buildSequenceState(plan), questions };
}
