// Root motion amount (System 1): how far a step beat walks and how far a turn beat turns.
//
// Two per-beat choice questions, fixed option order (types.ts STEP_COUNTS / TURN_ANGLES):
//   b{i}__steps  1 | 2 | 4 | 6 | 8   -> BeatDecision.steps   (used only when the beat's root is step_*)
//   b{i}__turn   45 | 90 | 180       -> BeatDecision.turnDeg (used only when the beat's root is turn_*)
// All of a sequence's questions are answered in ONE request, so they cannot be conditioned on the root answer. They
// are asked only for beats whose text (phrase; on the script path also the action, legs direction and weight shift)
// mentions locomotion / turning (LOCO_RE / TURN_RE): ~110 input tokens per question, zero for the typical
// gesture-only beat. A step/turn root without its question keeps the legacy amount (one 0.35 m step, 90 degrees).
import type { ChoiceOption, DecisionAnswer, DecisionQuestion } from '../../decide/client.js';
import type { OptionProb } from '../../types.js';
import { STEP_COUNTS, TURN_ANGLES, type BeatDecision, type RootMove } from '../types.js';

export const stepsQuestionName = (i: number) => `b${i}__steps`;
export const turnQuestionName = (i: number) => `b${i}__turn`;

export const STEPS_DESCRIPTIONS: Record<(typeof STEP_COUNTS)[number], string> = {
  '1': 'One step ("takes a step", "steps forward/back/aside"), or the body does not travel.',
  '2': 'Two steps: a couple of steps, a short approach.',
  '4': 'About four steps: walks forward a little, a few paces.',
  '6': 'About six steps: walks over to something, walks a few meters.',
  '8': 'Eight steps: walks across the room, a long walk.',
};
export const TURN_DESCRIPTIONS: Record<(typeof TURN_ANGLES)[number], string> = {
  '45': 'A slight turn: angles the body partly toward a side.',
  '90': 'A quarter turn: turns to face its left or right side.',
  '180': 'Turns around to face the opposite way (turns its back, about-face).',
};
export const STEPS_OPTIONS: ChoiceOption[] = STEP_COUNTS.map((v) => ({ value: v, description: STEPS_DESCRIPTIONS[v] }));
export const TURN_OPTIONS: ChoiceOption[] = TURN_ANGLES.map((v) => ({ value: v, description: TURN_DESCRIPTIONS[v] }));

/** Travel words: ask the steps question. */
export const LOCO_RE = /\b(walk\w*|step\w*|strid\w*|stroll\w*|march\w*|pac(?:e|es|ing)|approach\w*|across|toward\w*|away|forward\w*|backward\w*|back(?:s|ing)? (?:up|away|off)|retreat\w*|sidestep\w*|shuffl\w*|wander\w*|jog\w*|runs?|running|cross(?:es|ing)?|leav(?:e|es|ing)|enter\w*|goes|go(?:ing)? (?:to|over|off|back)|heads? (?:to|over|off|toward)|mov(?:e|es|ing) (?:to|over|forward|back|away|closer|toward))\b/;
/** Turn words: ask the turn question. */
export const TURN_RE = /\b(turn\w*|spin\w*|pivot\w*|rotat\w*|around|about[- ]face|fac(?:e|es|ing) (?:the |its |his |her )?(?:left|right|away|back|other|wall|side)|away)\b/;

/** Tempo question for a beat that walks: the pace per step, not the walk's total time (real gait, timing-study.md). */
export const WALK_TEMPO_NOTE =
  'If this beat walks, judge the pace of each step, not the total time of the walk: snappy = brisk/happy/hurried (about 0.5 s per step), ' +
  'normal = an everyday walk (about 0.55-0.6 s per step), slow = sad, tired, old or careful (about 0.85 s per step). How fast should this beat\'s movement be?';

export function locomotionAsks(text: string): { steps: boolean; turn: boolean } {
  const t = text.toLowerCase();
  return { steps: LOCO_RE.test(t), turn: TURN_RE.test(t) };
}

export function stepsInstruction(label: string, notes?: string): string {
  return `${label}.${notes ? ` ${notes}.` : ''} If the whole body walks or steps across the floor in this beat, how many steps does it take? ` +
    "Count the steps the action implies ('takes a step' = 1, 'walks forward' = about 4, 'walks across the room' = 8). Choose 1 if it does not travel.";
}
export function turnInstruction(label: string, notes?: string): string {
  return `${label}.${notes ? ` ${notes}.` : ''} If the whole body turns on the spot in this beat, by how much does it turn? ` +
    "Turning around / turning its back / facing the other way = 180; turning to the left or right = 90; a slight turn = 45. Choose 90 if it does not turn.";
}

/** The steps/turn questions for one beat, gated by the beat text (see header). */
export function locomotionQuestions(i: number, label: string, text: string, notes?: string): DecisionQuestion[] {
  const asks = locomotionAsks(text);
  const qs: DecisionQuestion[] = [];
  if (asks.steps) qs.push({ type: 'choice', name: stepsQuestionName(i), instructions: stepsInstruction(label, notes), choices: STEPS_OPTIONS });
  if (asks.turn) qs.push({ type: 'choice', name: turnQuestionName(i), instructions: turnInstruction(label, notes), choices: TURN_OPTIONS });
  return qs;
}

/**
 * Copies the steps/turn answers onto a beat decision (mutates `d`): steps only for a step_* root, turnDeg only for a
 * turn_* root; distributions are always recorded. Returns refused question names (asked but invalid).
 */
export function mapLocomotion(d: BeatDecision, byName: Record<string, DecisionAnswer>, confidences?: Record<string, number>): string[] {
  const refusals: string[] = [];
  const i = d.beatIndex;
  const one = (name: string, values: readonly string[], apply: (v: number) => void) => {
    const a = byName[name];
    if (!a) return;
    if (a.type !== 'choice' || !values.includes(a.choice)) { refusals.push(name); return; }
    d.probabilities[name] = a.probabilities as OptionProb[];
    if (confidences) confidences[name] = a.confidence;
    apply(Number(a.choice));
  };
  one(stepsQuestionName(i), STEP_COUNTS, (v) => { if (d.root.startsWith('step_')) d.steps = v; });
  one(turnQuestionName(i), TURN_ANGLES, (v) => { if (d.root.startsWith('turn_')) d.turnDeg = v; });
  return refusals;
}

/** LLM director values ("steps" / "turn_deg" strings) -> decision fields for the chosen root. Pure. */
export function applyLocomotionValues(root: RootMove, steps: unknown, turnDeg: unknown): Pick<BeatDecision, 'steps' | 'turnDeg'> {
  const out: Pick<BeatDecision, 'steps' | 'turnDeg'> = {};
  if (root.startsWith('step_') && (STEP_COUNTS as readonly string[]).includes(String(steps))) out.steps = Number(steps);
  if (root.startsWith('turn_') && (TURN_ANGLES as readonly string[]).includes(String(turnDeg))) out.turnDeg = Number(turnDeg);
  return out;
}

// ---------------- rules baseline ----------------
const NUM: Record<string, number> = { one: 1, a: 1, single: 1, two: 2, couple: 2, three: 4, four: 4, few: 4, five: 6, six: 6, several: 6, seven: 8, eight: 8, many: 8 };
/** Keyword step count for a step beat ("takes a step" -> 1, "walks forward" -> 4, "walks across the room" -> 8). */
export function rulesSteps(text: string): number {
  const t = text.toLowerCase();
  // the quantity word right before "steps" (skipping "of" and one adjective): "a few steps", "two quick steps", "a step"
  const m = /\b([\w-]+) (?:of )?(?:([\w-]+) (?:of )?)?(?:steps?|paces?|strides?)\b/.exec(t);
  if (m) {
    const val = (w?: string) => (w === undefined ? undefined : /^\d+$/.test(w) ? Number(w) : NUM[w]);
    const near = m[2] !== undefined ? val(m[2]) : val(m[1]);
    const far = m[2] !== undefined ? val(m[1]) : undefined;
    const n = near !== undefined && !(near === 1 && m[2] === undefined && far !== undefined) ? near : far;
    if (n !== undefined) return n <= 1 ? 1 : n <= 2 ? 2 : n <= 4 ? 4 : n <= 6 ? 6 : 8;
  }
  if (/\bacross\b|\broom\b|\blong\b|\bfar\b|\bdown the\b|\bthe length\b/.test(t)) return 8;
  if (/\bwalk\w*|\bstroll\w*|\bmarch\w*|\bpac(?:e|es|ing)\b|\bwander\w*/.test(t)) return 4;
  if (/\bapproach\w*|\bcloser\b|\bover to\b/.test(t)) return 2;
  return 1;
}
/** Keyword turn angle for a turn beat ("turns around" -> 180, "turns slightly" -> 45, else 90). */
export function rulesTurnDeg(text: string): number {
  const t = text.toLowerCase();
  if (/\baround\b|\babout[- ]face\b|\bback to\b|\bits back\b|\bhis back\b|\bher back\b|\b180\b|\bhalf[- ]turn\b|\bspin\w*\b|\bother way\b|\baway\b/.test(t)) return 180;
  if (/\bslight\w*\b|\ba little\b|\bpartly\b|\bhalfway\b|\b45\b|\bquarter[- ]face\b|\bangl\w*\b/.test(t)) return 45;
  return 90;
}
