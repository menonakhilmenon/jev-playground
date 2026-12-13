// Dance mode questions (docs/dance.md) for the decision model, fixed option order:
//   b{i}__dance_tempo (none | slow | medium | fast)  a script beat that dances without a move card: the tempo of its
//                                                   beat grid (DANCE_TEMPOS bpm); 'none' = acting timing. Asked only
//                                                   when the beat's text mentions dancing and the plan has no card.
//   dance_energy (low | medium | high)              an anchored dance card: the size of the accents (anchor/stage.ts).
import type { ChoiceOption, DecisionAnswer, DecisionQuestion } from '../../decide/client.js';
import { DANCE_ENERGIES, DANCE_TEMPOS, type BeatDecision, type BeatPlan, type DanceEnergy } from '../types.js';
import { planAnchor } from '../anchor/types.js';
import { beatLabel } from './questions.js';

/** A beat whose action / directions mention dancing. */
export const DANCE_RE = /\b(danc\w*|groov\w*|boogie\w*|disco|twerk\w*|jive\w*|jig|salsa|tango|cha[- ]?cha|breakdanc\w*|two[- ]step|line danc\w*|shuffle dance|bust(s|ing)? a move)\b/i;
export const danceTempoName = (i: number) => `b${i}__dance_tempo`;
export const DANCE_ENERGY_NAME = 'dance_energy';

const TEMPO_DESC: Record<keyof typeof DANCE_TEMPOS, string> = {
  none: 'Not a dance on a musical beat (acting, a single gesture, or a free-form wiggle).',
  slow: `A slow groove, about ${DANCE_TEMPOS.slow} beats per minute (swaying, slow jam).`,
  medium: `A medium dance tempo, about ${DANCE_TEMPOS.medium} beats per minute (most pop / party dancing).`,
  fast: `A fast dance tempo, about ${DANCE_TEMPOS.fast} beats per minute (energetic club / hype dancing).`,
};
export const DANCE_TEMPO_OPTIONS: ChoiceOption[] = (Object.keys(DANCE_TEMPOS) as (keyof typeof DANCE_TEMPOS)[]).map((v) => ({ value: v, description: TEMPO_DESC[v] }));
export const DANCE_ENERGY_OPTIONS: ChoiceOption[] = DANCE_ENERGIES.map((v) => ({
  value: v,
  description: v === 'low' ? 'Small, relaxed accents: a light knee pulse, little bounce.' : v === 'medium' ? 'Clear accents on the counts: a visible knee dip and chest pop.' : 'Big, punchy accents: deep knee dips, bouncy and energetic.',
}));

/** Tempo questions for the plan's dancing script beats (none when the plan is anchored to a move card). */
export function danceQuestions(plan: BeatPlan): DecisionQuestion[] {
  const script = plan.script;
  if (!script || planAnchor(plan)) return [];
  const out: DecisionQuestion[] = [];
  for (const beat of plan.beats) {
    const bs = script.beats[beat.index];
    if (!bs) continue;
    const text = `${beat.phrase} ${bs.action} ${bs.body.legs} ${bs.body.spine}`;
    if (!DANCE_RE.test(text)) continue;
    out.push({
      type: 'choice', name: danceTempoName(beat.index), choices: DANCE_TEMPO_OPTIONS,
      instructions: `${beatLabel(beat, plan.beats.length)}. Action: "${bs.action}" (character energy ${script.character.energy.toFixed(2)}, ${script.character.emotion}). If the character dances to a musical beat here, at what tempo? Choose 'none' if this beat is not rhythmic dancing.`,
    });
  }
  return out;
}

/** Apply a beat's tempo answer (BeatDecision.dance.bpm). Returns refused question names. */
export function mapDance(d: BeatDecision, byName: Record<string, DecisionAnswer>): string[] {
  const name = danceTempoName(d.beatIndex);
  const a = byName[name];
  if (!a) return [];
  if (a.type !== 'choice' || !(a.choice in DANCE_TEMPOS)) return [name];
  d.probabilities[name] = a.probabilities;
  const bpm = DANCE_TEMPOS[a.choice as keyof typeof DANCE_TEMPOS];
  if (bpm > 0) d.dance = { ...(d.dance ?? {}), bpm };
  return [];
}

/** The energy question asked with an anchored dance card's staging call. */
export function danceEnergyQuestion(cardName: string, plan: BeatPlan): DecisionQuestion {
  const ch = plan.script?.character;
  return {
    type: 'choice', name: DANCE_ENERGY_NAME, choices: DANCE_ENERGY_OPTIONS,
    instructions: `The character dances ${cardName} on the beat${ch ? ` (character energy ${ch.energy.toFixed(2)}, ${ch.emotion}${ch.archetype ? `, ${ch.archetype}` : ''})` : ''}${plan.userPersonality ? `; the user asked for ${plan.userPersonality}` : ''}. How big are the accents on the counts?`,
  };
}

export function energyOf(byName: Record<string, DecisionAnswer>): DanceEnergy | undefined {
  const a = byName[DANCE_ENERGY_NAME];
  return a?.type === 'choice' && (DANCE_ENERGIES as readonly string[]).includes(a.choice) ? (a.choice as DanceEnergy) : undefined;
}
