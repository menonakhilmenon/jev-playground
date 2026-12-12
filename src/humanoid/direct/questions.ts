// State + question construction for the humanoid Decisions API request.
import type { DecisionQuestion } from '../../decide/client.js';
import { MAX_QUESTIONS } from '../../decide/questions.js';
import type { Beat, BeatDecision, BeatPlan } from '../types.js';
import { BODY_PARTS } from '../types.js';
import { BEAT_SLOTS, PART_LABEL, questionName, type BeatSlot, type OptionSets } from './options.js';

export const HUMANOID_PREAMBLE =
  'You direct keyframe animation for a single humanoid character standing on a flat floor, facing the viewer. ' +
  'For each beat of the sequence, choose one named pose per body part plus how the body moves, its tempo, easing and hold. ' +
  "Left and right always mean the character's own left and right.";

export const CONTINUITY_NOTE =
  'Continuity: the beats play in order as one continuous performance. Prefer poses that flow from the previous beat. ' +
  "Body parts a beat does not mention stay at their resting pose (head neutral, spine upright, arms rest) unless the emotion calls for something else. " +
  "Legs stay 'stand' unless the beat needs the legs. Root stays 'stay' unless the character walks, steps, turns or jumps. " +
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
      return `${b}. How fast should this beat's movement be?`;
    case 'easing':
      return `${b}. Which easing curve fits this beat's movement?`;
    case 'hold':
      return `${b}. How long is the beat's final pose held before the next beat starts?`;
  }
}

/** Questions for one beat, in BEAT_SLOTS order. Tempo is a choice question (see README in this folder's index.ts). */
export function beatQuestions(beat: Beat, total: number, sets: OptionSets): DecisionQuestion[] {
  return BEAT_SLOTS.map((slot) => ({
    type: 'choice' as const,
    name: questionName(beat.index, slot),
    instructions: slotInstruction(beat, total, slot),
    choices: sets[slot],
  }));
}

export function formatBeatLine(beat: Beat): string {
  return `${beat.index + 1}. ${beat.phrase}${beat.emotion ? ` [emotion: ${beat.emotion}]` : ''}`;
}

export function formatPicks(d: Pick<BeatDecision, 'poses' | 'root' | 'tempo' | 'easing' | 'hold'>): string {
  return `${BODY_PARTS.map((p) => `${p}=${d.poses[p]}`).join(', ')}, root=${d.root}, tempo=${d.tempo}, easing=${d.easing}, hold=${d.hold}`;
}

/** State for the whole sequence: prompt + numbered beats + continuity note. */
export function buildSequenceState(plan: BeatPlan): string {
  return [
    `Prompt: ${JSON.stringify(plan.prompt)}`,
    `Beats (${plan.beats.length}, in order):`,
    ...plan.beats.map(formatBeatLine),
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

export function buildSequenceQuestions(plan: BeatPlan, sets: OptionSets): SequenceQuestionSet {
  const beats = plan.beats.slice(0, Math.floor(MAX_QUESTIONS / BEAT_SLOTS.length));
  const questions = beats.flatMap((b) => beatQuestions(b, plan.beats.length, sets));
  return { state: buildSequenceState(plan), questions };
}
