// System 1 side of the personality pass (script planner only): the Decisions API decides the character's style.
//
// In the same single sequence request as the script questions (no extra call), we add
//   - p__{knob} for each PERSONALITY_KNOBS knob: a choice question with a fixed option order (../types.ts), whose
//     instructions quote the script's character (archetype, adjectives, emotion, energy, style) and any personality the
//     user typed. The full probability distribution is kept: System 0 applies probability-weighted values
//     (personality/profile.ts resolveStyle), so a 55/45 call lands in between.
//   - b{i}__flourish per beat: none | head_tilt | shrug | hand_flick | bounce | lean_in, read from the beat's action,
//     intent, secondary notes and the character. System 0 plays it at the beat's arrival with amplitude = its probability.
// 9 + 1/beat questions (6 beats: 15 more on top of 78). Missing answers fall back to the neutral option (profile
// source stays 'decisions_api'; the refusal is listed in raw.refusals).
import type { ChoiceOption, DecisionAnswer, DecisionQuestion } from '../../decide/client.js';
import type { OptionProb } from '../../types.js';
import { FLOURISHES, PERSONALITY_KNOBS, type AnimationScript, type Beat, type BeatScript, type Flourish, type PersonalityKnob, type PersonalityProfile } from '../types.js';
import { KNOB_DESCRIPTIONS, NEUTRAL_KNOBS } from '../personality/profile.js';
import { beatLabel } from './questions.js';

export const knobQuestionName = (k: PersonalityKnob) => `p__${k}`;
export const flourishQuestionName = (i: number) => `b${i}__flourish`;
export const PERSONALITY_KNOB_NAMES = Object.keys(PERSONALITY_KNOBS) as PersonalityKnob[];

export const FLOURISH_DESCRIPTIONS: Record<Flourish, string> = {
  none: 'No accent: the action alone (default; most beats).',
  head_tilt: 'A small head tilt on arrival (curious, friendly, coy, quizzical).',
  shrug: 'A little shoulder shrug (unsure, casual, dismissive, "meh").',
  hand_flick: 'A flick of the gesturing hand\'s wrist at the end (sassy, showy, dismissive).',
  bounce: 'A little knee bounce (excited, happy, playful, eager).',
  lean_in: 'Leans in toward the viewer a little (engaged, warm, conspiratorial, insistent).',
};
export const FLOURISH_OPTIONS: ChoiceOption[] = FLOURISHES.map((f) => ({ value: f, description: FLOURISH_DESCRIPTIONS[f] }));

const KNOB_QUESTION: Record<PersonalityKnob, string> = {
  energy: 'How much energy does this character carry, in general (not just in this one action)?',
  exaggeration: 'How broadly should this character act: how far do their poses go from a neutral rest?',
  tempo: 'Compared with an average person, how fast does this character move?',
  posture: "What is this character's baseline posture, held underneath every pose?",
  symmetry: 'When both sides of the body act, are they twinned (mirror-symmetric, in sync) or naturally asymmetric?',
  arcs: 'Do hands and head travel in curved arcs or in direct, mechanical lines?',
  settle: 'How does this character arrive in a pose?',
  gesture_size: 'How big are this character\'s gestures (and how high is a wave)?',
  mannerism: 'Which idle habit, if any, shows this character\'s attitude while they wait between actions?',
};

/** One line describing the character for the decision model. */
/**
 * The character line when no script was written (the staged fast path): the model casts the character the prompt
 * implies itself. A neutral stand-in character ("emotion neutral, energy 0.50") pulled every knob to its ordinary
 * option (68/68 runs medium energy, against 42/68 on the script path).
 */
export function castLine(prompt: string, userPersonality?: string): string {
  return `Character: no script was written; cast the specific person this prompt implies, as a film director would (who does ${JSON.stringify(prompt)}, with what attitude and energy, e.g. an exuberant party dancer, a focused athlete, a careful cook, a nervous first-timer), and answer for that character.${userPersonality ? ` The user asked for this personality: ${JSON.stringify(userPersonality)}.` : ''}`;
}

export function characterLine(script: AnimationScript, userPersonality?: string): string {
  const c = script.character;
  const parts = [
    c.archetype ? `the character is ${c.archetype}` : undefined,
    c.adjectives?.length ? `(${c.adjectives.join(', ')})` : undefined,
    `emotion ${c.emotion}, energy ${c.energy.toFixed(2)} (0 exhausted .. 1 explosive), style "${c.style}"`,
  ].filter(Boolean);
  return `Character: ${parts.join(' ')}.${userPersonality ? ` The user asked for this personality: ${JSON.stringify(userPersonality)}.` : ''}`;
}

/** `who`: the character line to use instead of the script's (the staged fast path, which writes no script). */
export function personalityQuestions(script: AnimationScript, prompt: string, userPersonality?: string, who = characterLine(script, userPersonality)): DecisionQuestion[] {
  return PERSONALITY_KNOB_NAMES.map((k) => ({
    type: 'choice' as const,
    name: knobQuestionName(k),
    instructions: `${who} Prompt: ${JSON.stringify(prompt)}. ${KNOB_QUESTION[k]} Pick what makes this specific character read clearly while staying physically natural; with no strong cue, pick the ordinary option.`,
    choices: (PERSONALITY_KNOBS[k] as readonly string[]).map((v) => ({ value: v, description: (KNOB_DESCRIPTIONS[k] as Record<string, string>)[v] })),
  }));
}

export function flourishQuestion(beat: Beat, total: number, bs: BeatScript, script: AnimationScript, userPersonality?: string): DecisionQuestion {
  return {
    type: 'choice',
    name: flourishQuestionName(beat.index),
    instructions: `${beatLabel(beat, total)}: "${bs.action}" (${bs.intent || 'no subtext'}; secondary: ${bs.secondary}). ${characterLine(script, userPersonality)} ` +
      'Should this beat end with a small accent that shows the character\'s attitude? Only pick one if it fits both the action and the character; otherwise none.',
    choices: FLOURISH_OPTIONS,
  };
}

/** Map the knob answers to a profile. Missing/invalid answers -> the neutral option with a one-hot distribution. */
export function mapPersonality(byName: Record<string, DecisionAnswer>, script: AnimationScript): { profile: PersonalityProfile; refusals: string[]; confidences: Record<string, number> } {
  const knobs = {} as Record<PersonalityKnob, string>;
  const probabilities = {} as Record<PersonalityKnob, OptionProb[]>;
  const refusals: string[] = [];
  const confidences: Record<string, number> = {};
  for (const k of PERSONALITY_KNOB_NAMES) {
    const name = knobQuestionName(k);
    const a = byName[name];
    const opts = PERSONALITY_KNOBS[k] as readonly string[];
    if (a?.type === 'choice' && opts.includes(a.choice)) {
      knobs[k] = a.choice;
      // keep the fixed option order
      probabilities[k] = opts.map((o) => ({ value: o, probability: Math.round((a.probabilities.find((p) => p.value === o)?.probability ?? 0) * 1000) / 1000 }));
      confidences[name] = a.confidence;
    } else {
      refusals.push(name);
      knobs[k] = NEUTRAL_KNOBS[k];
      probabilities[k] = opts.map((o) => ({ value: o, probability: o === knobs[k] ? 1 : 0 }));
    }
  }
  const c = script.character;
  return {
    profile: { archetype: c.archetype || c.style, adjectives: c.adjectives ?? [], knobs, probabilities, source: 'decisions_api' },
    refusals,
    confidences,
  };
}

/** Map one beat's flourish answer. */
export function mapFlourish(byName: Record<string, DecisionAnswer>, i: number): { flourish?: { kind: Flourish; p: number }; dist?: OptionProb[]; refused: boolean } {
  const a = byName[flourishQuestionName(i)];
  if (a?.type === 'choice' && (FLOURISHES as readonly string[]).includes(a.choice)) {
    const p = a.probabilities.find((x) => x.value === a.choice)?.probability ?? a.confidence;
    return { flourish: { kind: a.choice as Flourish, p: Math.round(p * 1000) / 1000 }, dist: a.probabilities, refused: false };
  }
  return { refused: true };
}
