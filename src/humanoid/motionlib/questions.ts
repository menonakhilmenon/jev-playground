// System 1 real-motion questions (docs/motionlib.md). Per script beat with a non-empty shortlist, in the one sequence
// request (decisions.ts):
//   b{i}__segment     choice: none | m1..mK  (fixed order: 'none' first, then the shortlist in rank order)
//   b{i}__seg_speed   choice: 0.75 | 1 | 1.25 (playback rate)
//   b{i}__seg_parts   choice: whole_body | upper_body | one_arm
//   b{i}__seg_mirror  choice: no | yes
//   b{i}__seg_amp     choice: 0.8 | 1 | 1.2
// Mapping applies consistency rules on top of the model's picks (recorded in SegmentChoice.notes):
//   - an in-place beat never plays a travelling segment whole (it is dropped); a stepping/turning beat over a
//     non-travelling segment takes only its upper body (walk while waving);
//   - a take with dead leg channels is never played whole;
//   - one_arm needs a one-handed segment (else upper_body); the mirror follows the beat's hand when the segment is
//     one-handed and the beat names a hand.
import type { ChoiceOption, DecisionAnswer, DecisionQuestion } from '../../decide/client.js';
import type { OptionProb } from '../../types.js';
import type { BeatDecision, BeatPlan } from '../types.js';
import { SEG_AMPS, SEG_MIRRORS, SEG_PARTS, SEG_SPEEDS, type SegParts, type SegmentChoice, type SegmentMeta } from './types.js';
import { travels, type ScoredSegment } from './retrieve.js';
import type { SegmentSource } from './library.js';

export const segQuestionName = (i: number) => `b${i}__segment`;
export const segSpeedName = (i: number) => `b${i}__seg_speed`;
export const segPartsName = (i: number) => `b${i}__seg_parts`;
export const segMirrorName = (i: number) => `b${i}__seg_mirror`;
export const segAmpName = (i: number) => `b${i}__seg_amp`;
export const SEG_NONE = 'none';
export const candidateValue = (k: number) => `m${k + 1}`;

const SPEED_DESC: Record<string, string> = { '0.75': 'slower than recorded (heavier, more tired, more careful)', '1': 'as recorded', '1.25': 'faster than recorded (snappier, more energetic)' };
const PARTS_DESC: Record<SegParts, string> = {
  whole_body: "the whole recorded performance: the person's own weight shifts, knee bends and small foot adjustments come with it (best for most in-place beats: a real body moves as one)",
  upper_body: "only the head, torso and arms over the beat's own legs (use when the beat walks or steps but the recording stands, or when the legs must do something different from the recording, e.g. sitting, kneeling, a wide stance)",
  one_arm: "only the gesturing arm; head, torso and legs follow the beat's pose directions (mainly while walking or when the body is busy with something else; for a gesture while standing the whole recording reads more natural)",
};
const MIRROR_DESC: Record<string, string> = { no: 'keep the recorded side', yes: 'mirror left-right (the other hand does it)' };
const AMP_DESC: Record<string, string> = { '0.8': 'smaller than recorded (only for a clearly subdued, shy or exhausted character)', '1': 'as recorded (the performer already acted it)', '1.2': 'bigger than recorded (exuberant, emphatic, or so the gesture reads clearly at a distance)' };

const HAND_WORD: Record<string, string> = { left: 'left hand', right: 'right hand', both: 'both hands', none: 'no hand' };
/** Option text for a candidate (what the decision model sees). */
export function candidateDescription(s: SegmentMeta): string {
  const style = s.style && s.style !== 'normal' ? `, ${s.style} style` : '';
  const travel = travels(s) ? `, travels ${s.travelM.toFixed(1)} m${Math.abs(s.turnDeg) > 45 ? ` and turns ${Math.abs(s.turnDeg)} deg` : ''}` : '';
  return `Real recording (${s.label.replace(/[-_]/g, ' ')}${style}): ${s.description}. Uses ${HAND_WORD[s.hand]}; moves ${s.parts.join(', ') || 'little'}${travel}.`;
}

export interface SegmentAsk { beatIndex: number; candidates: ScoredSegment[] }

/** The real-motion questions for every script beat with candidates, plus what was asked (for mapping). */
export function segmentQuestions(plan: BeatPlan, source: SegmentSource): { questions: DecisionQuestion[]; asks: SegmentAsk[] } {
  const questions: DecisionQuestion[] = [];
  const asks: SegmentAsk[] = [];
  const script = plan.script;
  if (!script) return { questions, asks };
  for (const beat of plan.beats) {
    const bs = script.beats[beat.index];
    if (!bs) continue;
    const cands = source.candidates(plan, beat.index);
    if (!cands.length) continue;
    asks.push({ beatIndex: beat.index, candidates: cands });
    const i = beat.index;
    const label = `Beat ${i + 1} of ${plan.beats.length}: '${bs.action}'`;
    const scriptS = Math.max(0.2, bs.endS - bs.startS) + Math.max(0, bs.holdS);
    const choices: ChoiceOption[] = [
      { value: SEG_NONE, description: 'None of these recordings fits this beat as directed: stage it from poses.' },
      ...cands.map((c, k) => ({ value: candidateValue(k), description: candidateDescription(c.seg) })),
    ];
    const durs = cands.slice(0, 3).map((c) => (c.seg.durationMs / 1000).toFixed(1)).join(', ');
    questions.push(
      {
        type: 'choice', name: segQuestionName(i), choices,
        instructions: `${label}. Pieces of real motion-capture recordings of people are available for this beat. Each recording's name (in parentheses) is ` +
          `what the performer was asked to do and is reliable; the motion notes after it are measured automatically and only approximate. ` +
          `Playing a real recording makes the character move like a real person, so prefer one that performs this beat's action ` +
          `(the right action and body parts; ideally the feeling "${bs.emotion ?? script.character.emotion}"). ` +
          "Choose 'none' only when no recording shows this beat's action (a different action, or travel the beat does not ask for).",
      },
      { type: 'choice', name: segSpeedName(i), choices: SEG_SPEEDS.map((v) => ({ value: v, description: SPEED_DESC[v] })), instructions: `${label}. If this beat plays a recording (the best ones last ${durs} s; the script gives the beat about ${scriptS.toFixed(1)} s, character energy ${script.character.energy.toFixed(2)}), how fast should it play?` },
      { type: 'choice', name: segPartsName(i), choices: SEG_PARTS.map((v) => ({ value: v, description: PARTS_DESC[v] })), instructions: `${label}. Legs direction: "${bs.body.legs}" ('hold' only means the legs are not the focus; a standing person still shifts weight). If this beat plays a recording, which body parts take it?` },
      { type: 'choice', name: segMirrorName(i), choices: SEG_MIRRORS.map((v) => ({ value: v, description: MIRROR_DESC[v] })), instructions: `${label}. The script's hand: ${bs.dominantHand}. If the chosen recording uses the other hand than the script wants, mirror it; otherwise keep it.` },
      { type: 'choice', name: segAmpName(i), choices: SEG_AMPS.map((v) => ({ value: v, description: AMP_DESC[v] })), instructions: `${label}. Character: ${script.character.archetype ?? script.character.style} (energy ${script.character.energy.toFixed(2)}). If this beat plays a recording, how big should its movements be?` },
    );
  }
  return { questions, asks };
}

function choiceOf(byName: Record<string, DecisionAnswer>, name: string, allowed: readonly string[]): { choice: string; p: number; dist: OptionProb[] } | undefined {
  const a = byName[name];
  if (a?.type !== 'choice' || !allowed.includes(a.choice)) return undefined;
  const p = a.probabilities.find((x) => x.value === a.choice)?.probability ?? a.confidence;
  return { choice: a.choice, p, dist: a.probabilities };
}

export interface SegmentMapResult { refusals: string[]; picked: Record<number, { value: string; p: number; id?: string }> }

/**
 * Attach the picked segment (with its raw frames and adaptations) to each beat decision. Mutates `beats`. Beats whose
 * pick is 'none' (or refused, or dropped by a rule) keep the pose path.
 */
export function mapSegments(beats: BeatDecision[], asks: SegmentAsk[], byName: Record<string, DecisionAnswer>, source: SegmentSource): SegmentMapResult {
  const refusals: string[] = [];
  const picked: SegmentMapResult['picked'] = {};
  for (const ask of asks) {
    const d = beats.find((b) => b.beatIndex === ask.beatIndex);
    if (!d) continue;
    const i = ask.beatIndex;
    const values = [SEG_NONE, ...ask.candidates.map((_, k) => candidateValue(k))];
    const c = choiceOf(byName, segQuestionName(i), values);
    if (!c) { refusals.push(segQuestionName(i)); continue; }
    d.probabilities[segQuestionName(i)] = c.dist;
    picked[i] = { value: c.choice, p: c.p };
    if (c.choice === SEG_NONE) continue;
    const cand = ask.candidates[values.indexOf(c.choice) - 1];
    const seg = cand.seg;
    picked[i].id = seg.id;
    const notes: string[] = [];
    const pick = (name: string, allowed: readonly string[], dflt: string) => {
      const x = choiceOf(byName, name, allowed);
      if (!x) { refusals.push(name); return dflt; }
      d.probabilities[name] = x.dist;
      return x.choice;
    };
    const speed = Number(pick(segSpeedName(i), SEG_SPEEDS, '1'));
    let parts = pick(segPartsName(i), SEG_PARTS, 'whole_body') as SegParts;
    let mirror = pick(segMirrorName(i), SEG_MIRRORS, 'no') === 'yes';
    const amplitude = Number(pick(segAmpName(i), SEG_AMPS, '1'));
    const moving = d.root !== 'stay' && d.root !== 'hop';
    if (travels(seg) && !moving) { notes.push('dropped: the segment travels but the beat stays in place'); picked[i].id = undefined; picked[i].value = `${c.choice} (dropped)`; continue; }
    if (moving && !travels(seg) && parts === 'whole_body') { parts = 'upper_body'; notes.push('upper_body: the beat walks/turns, the segment does not'); }
    if (moving && travels(seg) && parts !== 'whole_body' && !seg.upperOnly) { parts = 'whole_body'; notes.push('whole_body: a walking segment carries the walk'); }
    if (seg.upperOnly && parts === 'whole_body') { parts = 'upper_body'; notes.push('upper_body: the take has no usable legs'); }
    const beatHand = d.hand ?? 'none';
    // a one-handed beat playing a recording that raises both hands takes only the matching arm (no mirror needed)
    const otherUp = beatHand === 'left' ? seg.tags.includes('raise_right_hand') : beatHand === 'right' ? seg.tags.includes('raise_left_hand') : false;
    if (otherUp && seg.hand === 'both' && !travels(seg) && parts !== 'one_arm') {
      parts = 'one_arm'; mirror = false; notes.push(`one_arm: the beat uses only the ${beatHand} hand`);
    }
    const oneHanded = seg.hand === 'left' || seg.hand === 'right';
    const armBeat = beatHand === 'left' || beatHand === 'right';
    if (parts === 'one_arm' && !oneHanded && !(armBeat && seg.hand === 'both')) { parts = 'upper_body'; notes.push('upper_body: one_arm needs a one-handed segment'); }
    if (oneHanded && (beatHand === 'left' || beatHand === 'right')) {
      const need = seg.hand !== beatHand;
      if (need !== mirror) notes.push(`mirror ${need ? 'on' : 'off'}: the beat uses the ${beatHand} hand`);
      mirror = need;
    }
    const playedHand = oneHanded ? (mirror ? (seg.hand === 'left' ? 'right' : 'left') : seg.hand) as 'left' | 'right' : armBeat && seg.hand === 'both' ? beatHand as 'left' | 'right' : undefined;
    const choice: SegmentChoice = {
      id: seg.id, clip: seg.clip, label: seg.label, style: seg.style, description: seg.description, source: seg.source, license: seg.license,
      p: Math.round(c.p * 1000) / 1000, speed, mirror, parts, amplitude,
      ...(parts === 'one_arm' && playedHand ? { arm: playedHand } : {}),
      fps: source.fps, frames: source.frames(seg),
      ...(notes.length ? { notes } : {}),
    };
    d.segment = choice;
  }
  return { refusals, picked };
}
