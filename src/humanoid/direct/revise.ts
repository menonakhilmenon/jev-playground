// Feedback + revise loop (docs/feedback.md): the user watches a version, types feedback ("make the wave bigger and
// slower", "she should look at the door first"), and gets a new VERSION that changes only what the feedback is about.
//
//   1. Route (System 1, one Decisions request, ~0.3-0.6 s; chips skip it): fixed-order choice/predicate questions
//        fb__aspect      timing | amplitude | body_part | emotion | root_motion | structure | gaze | other
//        fb__knobs_only  predicate: can the feedback be met by only adjusting existing beats' knobs?
//        fb__{knob}      tempo | holds | size | energy | hand | rest | steps, each 'unchanged' + its directions
//        fb__whole_clip  predicate, fb__beat_{i} predicates (which beats it is about; skipped when the user clicked one)
//   2a. FAST PATH (no LLM; knobs_only >= 0.5 and some knob moves): re-ask ONLY the affected decision questions
//       (b{i}__tempo / __hold / __easing / __steps for the target beats, p__{energy,tempo,exaggeration,gesture_size})
//       with the feedback in their instructions, in one small Decisions request; then a monotonic guard makes sure each
//       requested direction actually moves (one ordinal step / probability notch / timing scale). Hand swap and
//       return-to-rest are deterministic (no call). Every other decision is copied verbatim.
//   2b. LLM PATH (structural / creative feedback): ScriptReviser rewrites the director's script MINIMALLY (keep / edit
//       / new per beat; kept beats are copied verbatim by code, not by the model), then the decision model re-stages
//       the plan and only edited/new beats take the fresh decisions: kept beats keep their old decisions exactly.
//   3. diffRevision: per-beat script diff + changed decision cells + changed style knobs (what the UI highlights).
// Pure pieces are exported for tests; FeedbackReviser wires them (the server owns sessions, judge and learner).
import { callDecisions, type CallOptions, type ChoiceOption, type DecisionAnswer, type DecisionQuestion, type DecisionsResult } from '../../decide/client.js';
import type { OptionProb } from '../../types.js';
import {
  BODY_PARTS, HOLDS, PERSONALITY_KNOBS, STEP_COUNTS, TEMPOS, WAVE_HEIGHTS,
  type AnimationScript, type BeatDecision, type BeatPlan, type BeatScript, type BodyPart, type PersonalityKnob, type SequenceDecision,
} from '../types.js';
import { scriptHoldMs, scriptMoveMs } from '../compile.js';
import { buildOptionSets, questionName, type PoseOption } from './options.js';
import { beatQuestions, buildSequenceState, formatPicks, HUMANOID_PREAMBLE } from './questions.js';
import { scriptBeatQuestions } from './script-decide.js';
import { knobQuestionName, personalityQuestions } from './personality-decide.js';
import { stepsQuestionName } from './locomotion.js';
import {
  BEAT_SCRIPT_SCHEMA, BEAT_SCRIPT_SCHEMA_V2, BEAT_SCRIPT_SCHEMA_V3, formatScript, normalizeScript, SCRIPT_MAX_BEATS, SCRIPT_MAX_S, SCRIPT_MODES,
  SCRIPT_SCHEMA, scriptInstructions, scriptToPlan, type ScriptCallStats, type ScriptMode, type ScriptVariant,
} from './script.js';
import { callResponsesJson, type ResponsesOptions } from './responses.js';
import { anchorNote, anchoredScriptSchema, type ScriptWriter } from './script.js';
import { formatCard } from '../anchor/card.js';
import { keywordDetect } from '../anchor/catalog.js';
import { planAnchor, type BeatAnchor, type MoveCard, type PlanAnchor } from '../anchor/types.js';
import type { MoveAnchor } from '../anchor/anchor.js';
import { stageCard } from '../anchor/stage.js';

// ---------------- routing vocabulary (fixed option order) ----------------
export const FEEDBACK_ASPECTS = ['timing', 'amplitude', 'body_part', 'emotion', 'root_motion', 'structure', 'gaze', 'other'] as const;
export type FeedbackAspect = (typeof FEEDBACK_ASPECTS)[number];
export const ASPECT_DESCRIPTIONS: Record<FeedbackAspect, string> = {
  timing: 'Speed, tempo, rhythm, pauses or how long poses are held ("slower", "hold the bow longer", "too rushed").',
  amplitude: 'How big or small a movement or pose is ("bigger wave", "a smaller bow", "more subtle").',
  body_part: 'Which body part or hand performs something ("use the other hand", "with the left arm", "keep the arms still").',
  emotion: 'Emotion, energy, attitude or personality ("less sad, more annoyed", "more energetic", "calmer", "more confident").',
  root_motion: 'Travel across the floor: walking, the number of steps, turning, direction or path ("take more steps", "walk to the left").',
  structure: 'Adding, removing or reordering actions/beats ("add a reaction", "end by walking away", "skip the bow", "return to rest at the end").',
  gaze: 'Where the character looks or what it pays attention to ("look at the door first", "look at the viewer while waving").',
  other: 'Anything else.',
};

/** Knob directions the fast path can apply without the LLM ('unchanged' first). */
export const FEEDBACK_KNOBS = {
  tempo: ['unchanged', 'slower', 'faster'],
  holds: ['unchanged', 'shorter', 'longer'],
  size: ['unchanged', 'smaller', 'bigger'],
  energy: ['unchanged', 'calmer', 'more_energetic'],
  hand: ['unchanged', 'other_hand'],
  rest: ['unchanged', 'return_to_rest', 'hold_final_pose'],
  steps: ['unchanged', 'fewer', 'more'],
} as const;
export type FeedbackKnob = keyof typeof FEEDBACK_KNOBS;
export const FEEDBACK_KNOB_NAMES = Object.keys(FEEDBACK_KNOBS) as FeedbackKnob[];
export type KnobMoves = Partial<{ [K in FeedbackKnob]: Exclude<(typeof FEEDBACK_KNOBS)[K][number], 'unchanged'> }>;

const KNOB_DESCRIPTIONS: Record<FeedbackKnob, Record<string, string>> = {
  tempo: { unchanged: 'Speed is not part of the feedback.', slower: 'Move more slowly / less rushed.', faster: 'Move more quickly / snappier.' },
  holds: { unchanged: 'Pauses/holds are not part of the feedback.', shorter: 'Hold poses for less time, fewer pauses.', longer: 'Hold poses longer, let them read, more pause.' },
  size: { unchanged: 'Movement size is not part of the feedback.', smaller: 'Smaller, more subtle, less extended.', bigger: 'Bigger, broader, more extended or higher.' },
  energy: { unchanged: 'Energy is not part of the feedback.', calmer: 'Calmer, more relaxed, lower energy.', more_energetic: 'More energetic, livelier, more excited.' },
  hand: { unchanged: 'Which hand acts is not part of the feedback.', other_hand: 'The gesture should be done with the other hand (left instead of right or vice versa).' },
  rest: { unchanged: 'The ending is not part of the feedback.', return_to_rest: 'The gesture should relax back to a neutral rest at the end.', hold_final_pose: 'The character should stay in its final pose instead of relaxing.' },
  steps: { unchanged: 'The number of steps is not part of the feedback.', fewer: 'Take fewer walking steps / travel less far.', more: 'Take more walking steps / travel further.' },
};
const KNOB_QUESTION: Record<FeedbackKnob, string> = {
  tempo: 'Does the feedback ask to change how fast the movement is?',
  holds: 'Does the feedback ask to change how long poses are held / pauses?',
  size: 'Does the feedback ask to change how big the movement or pose is?',
  energy: 'Does the feedback ask to change the energy level (calmer vs more energetic), without changing the emotion itself?',
  hand: 'Does the feedback ask for the gesture to be done with the other hand?',
  rest: 'Does the feedback ask to change whether the character relaxes back to rest at the end of a gesture?',
  steps: 'Does the feedback ask to change how many walking steps the character takes (how far it travels)?',
};

export const aspectQuestionName = 'fb__aspect';
export const knobsOnlyQuestionName = 'fb__knobs_only';
export const wholeClipQuestionName = 'fb__whole_clip';
export const knobQuestion = (k: FeedbackKnob) => `fb__${k}`;
export const targetQuestionName = (i: number) => `fb__beat_${i}`;

export const ROUTE_PREAMBLE =
  'You route a user\'s feedback on a short humanoid character animation to the cheapest change that satisfies it. ' +
  'The animation was staged from a director\'s script and per-beat decisions shown in the state. Read the feedback literally: ' +
  'only what it asks for should change. Left and right mean the character\'s own left and right.';

export type RevisePath = 'fast' | 'llm' | 'reprompt' | 'selfcorrect' | 'anchor';
export interface FeedbackRoute {
  path: RevisePath;
  /** How the route was found: a chip (no call), the Decisions API, or the keyword fallback (API failure / tests). */
  via: 'chip' | 'decisions' | 'keywords' | 'prompt';
  aspect: FeedbackAspect;
  aspectProbs?: OptionProb[];
  /** P(fb__knobs_only). */
  knobsOnly?: number;
  /** Knob moves the feedback asks for (only the non-'unchanged' ones). */
  knobs: KnobMoves;
  knobProbs?: Partial<Record<FeedbackKnob, OptionProb[]>>;
  /** 0-based beats the feedback applies to (all beats when it is about the whole clip). */
  targetBeats: number[];
  targetSource: 'user' | 'decisions' | 'all' | 'default';
  /** Why the path was chosen (shown in the UI). */
  reasons: string[];
  /** Decision questions re-asked on the fast path. */
  reasked?: string[];
  /** P(the feedback says it does not look like the real / original move): routes to re-anchoring (docs/anchor.md). */
  notLikeReal?: number;
  latencyMs: { route: number; restage: number; total: number };
  costUsd: number;
}

// ---------------- route questions ----------------
export interface RouteContext {
  plan: BeatPlan;
  decision: SequenceDecision;
  feedback: string;
  /** Beats the user attached the feedback to (0-based); undefined = let the decision model decide. */
  userTargets?: number[];
  /** Earlier feedback in this session (oldest first), for context. */
  history?: string[];
}

const quoted = (s: string) => JSON.stringify(s);

export function buildRouteState(ctx: RouteContext): string {
  const { plan, decision } = ctx;
  const lines = [
    `Original prompt: ${quoted(plan.prompt)}`,
    ...(plan.userPersonality ? [`Character asked for: ${quoted(plan.userPersonality)}`] : []),
    'Current version (what the user just watched):',
    ...(plan.script ? [formatScript(plan.script)] : plan.beats.map((b) => `Beat ${b.index + 1}: ${b.phrase}${b.emotion ? ` [${b.emotion}]` : ''}`)),
    'Current decisions per beat:',
    ...decision.beats.map((b) => `- beat ${b.beatIndex + 1}: ${formatPicks(b)}${b.hand ? `, hand=${b.hand}` : ''}`),
    ...(ctx.history?.length ? ['Earlier feedback in this session (already applied):', ...ctx.history.map((h) => `- ${quoted(h)}`)] : []),
    '',
    `User feedback on this version: ${quoted(ctx.feedback)}`,
    ...(ctx.userTargets?.length ? [`The user attached the feedback to beat(s) ${ctx.userTargets.map((i) => `${i + 1} (${quoted(plan.beats[i]?.phrase ?? '')})`).join(', ')}.`] : []),
  ];
  return lines.join('\n');
}

/** Feedback that says the clip does not look like the real move (keyword fallback for the fb__not_like_real predicate). */
export const NOT_LIKE_REAL_RE = /\b(nothing like|not like the (real|original|actual)|(does ?n.?t|does not|doesn.t) look like (the|a|it|that)|looks? wrong|not (the|how the) (real|actual|original)|that.?s not (the|how)|isn.?t (the|what) (real|actual|it|gangnam|ymca)|not what .{0,20} looks like|like the (original|real (one|thing|dance|move)))/i;
export const notLikeRealQuestionName = 'fb__not_like_real';
/** The prompt names a known move: it is anchored, or the catalog keywords match it. */
export const namesMove = (plan: BeatPlan) => !!planAnchor(plan) || !!keywordDetect(plan.prompt);

export function buildRouteQuestions(ctx: RouteContext): DecisionQuestion[] {
  const fb = quoted(ctx.feedback);
  const qs: DecisionQuestion[] = [
    {
      type: 'choice', name: aspectQuestionName,
      instructions: `User feedback: ${fb}. Which aspect of the animation does this feedback mainly target?`,
      choices: FEEDBACK_ASPECTS.map((a) => ({ value: a, description: ASPECT_DESCRIPTIONS[a] })),
    },
    {
      type: 'predicate', name: knobsOnlyQuestionName,
      instructions: `User feedback: ${fb}. Can this feedback be fully satisfied by ONLY adjusting the existing beats' speed, holds, movement size, ` +
        'energy level, which hand performs a gesture, whether a gesture returns to rest, or the number of walking steps, WITHOUT rewriting ' +
        'any action, adding/removing/reordering beats, changing the emotion or attitude, changing where the character looks, or changing the path?',
    },
    ...FEEDBACK_KNOB_NAMES.map((k): DecisionQuestion => ({
      type: 'choice', name: knobQuestion(k),
      instructions: `User feedback: ${fb}. ${KNOB_QUESTION[k]} Answer 'unchanged' unless the feedback asks for it.`,
      choices: (FEEDBACK_KNOBS[k] as readonly string[]).map((v) => ({ value: v, description: KNOB_DESCRIPTIONS[k][v] })),
    })),
  ];
  if (namesMove(ctx.plan)) {
    qs.push({ type: 'predicate', name: notLikeRealQuestionName, instructions: `The prompt names a well-known move. User feedback: ${fb}. Does the feedback say the animation does not look like the real / original / well-known move (it is wrong as a whole, or a signature part of the real move is missing), rather than asking for a specific change to timing, size or one gesture?` });
  }
  if (!ctx.userTargets?.length && ctx.plan.beats.length > 1) {
    qs.push({ type: 'predicate', name: wholeClipQuestionName, instructions: `User feedback: ${fb}. Is this feedback about the whole performance (every beat) rather than one or two specific beats?` });
    for (const b of ctx.plan.beats) {
      qs.push({ type: 'predicate', name: targetQuestionName(b.index), instructions: `User feedback: ${fb}. Is this feedback about beat ${b.index + 1} (${quoted(ctx.plan.script?.beats[b.index]?.action ?? b.phrase)}), i.e. should this beat change?` });
    }
  }
  return qs;
}

const pred = (byName: Record<string, DecisionAnswer>, n: string) => {
  const a = byName[n];
  return a?.type === 'predicate' && Number.isFinite(a.probability) ? a.probability : undefined;
};
const choiceOf = (byName: Record<string, DecisionAnswer>, n: string, values: readonly string[]) => {
  const a = byName[n];
  return a?.type === 'choice' && values.includes(a.choice) ? a : undefined;
};
const pOf = (dist: OptionProb[] | undefined, v: string) => dist?.find((o) => o.value === v)?.probability ?? 0;

/** Which knob moves are feasible on this decision (steps need a walking beat, hand needs an arm gesture). */
export function knobFeasible(k: FeedbackKnob, d: SequenceDecision, targets: number[]): boolean {
  const beats = d.beats.filter((b) => targets.includes(b.beatIndex));
  if (k === 'steps') return beats.some((b) => b.root.startsWith('step_'));
  if (k === 'hand') return beats.some((b) => gestureArms(b).length > 0);
  return beats.length > 0;
}

/** Arms that perform a gesture in a beat (active and not at rest). */
export function gestureArms(b: BeatDecision): BodyPart[] {
  return (['left_arm', 'right_arm'] as const).filter((p) => b.active?.[p] !== false && b.poses[p] !== 'rest');
}

/** Turn the routing answers into a route (pure). */
export function mapRoute(byName: Record<string, DecisionAnswer>, ctx: RouteContext): Omit<FeedbackRoute, 'latencyMs' | 'costUsd'> {
  const all = ctx.decision.beats.map((b) => b.beatIndex);
  const a = choiceOf(byName, aspectQuestionName, FEEDBACK_ASPECTS);
  const aspect = (a?.choice ?? 'other') as FeedbackAspect;
  const knobsOnly = pred(byName, knobsOnlyQuestionName);
  const knobs: KnobMoves = {};
  const knobProbs: Partial<Record<FeedbackKnob, OptionProb[]>> = {};
  for (const k of FEEDBACK_KNOB_NAMES) {
    const c = choiceOf(byName, knobQuestion(k), FEEDBACK_KNOBS[k]);
    if (!c) continue;
    knobProbs[k] = c.probabilities;
    // a move needs to beat 'unchanged' clearly: P(unchanged) < 0.5
    if (c.choice !== 'unchanged' && pOf(c.probabilities, 'unchanged') < 0.5) (knobs as Record<string, string>)[k] = c.choice;
  }
  // targets
  let targetBeats = all;
  let targetSource: FeedbackRoute['targetSource'] = 'all';
  if (ctx.userTargets?.length) {
    targetBeats = ctx.userTargets.filter((i) => all.includes(i));
    targetSource = 'user';
  } else if (all.length > 1) {
    const whole = pred(byName, wholeClipQuestionName) ?? 1;
    const picked = all.filter((i) => (pred(byName, targetQuestionName(i)) ?? 0) >= 0.5);
    if (whole < 0.5 && picked.length) { targetBeats = picked; targetSource = 'decisions'; }
  }
  if (!targetBeats.length) targetBeats = all;
  const notLikeReal = pred(byName, notLikeRealQuestionName);
  if (notLikeReal !== undefined && notLikeReal >= 0.5) {
    return { path: 'anchor', reasons: [`not like the real move: P ${notLikeReal.toFixed(2)} -> re-anchor on the move card`], via: 'decisions', aspect, aspectProbs: a?.probabilities, knobsOnly, knobs, knobProbs, targetBeats: all, targetSource: 'all', notLikeReal };
  }
  return { ...decidePath({ aspect, knobsOnly, knobs, targetBeats, decision: ctx.decision }), via: 'decisions', aspect, aspectProbs: a?.probabilities, knobsOnly, knobs, knobProbs, targetBeats, targetSource, ...(notLikeReal !== undefined ? { notLikeReal } : {}) };
}

/** Fast path iff the knobs alone can do it: P(knobs_only) >= 0.5, at least one knob moves, and every move is feasible. */
export function decidePath(r: { aspect: FeedbackAspect; knobsOnly?: number; knobs: KnobMoves; targetBeats: number[]; decision: SequenceDecision }): { path: RevisePath; reasons: string[] } {
  const moves = Object.keys(r.knobs) as FeedbackKnob[];
  const reasons: string[] = [];
  if ((r.knobsOnly ?? 0) < 0.5) reasons.push(`needs the script: P(knobs only) ${(r.knobsOnly ?? 0).toFixed(2)}`);
  if (!moves.length) reasons.push('no knob to turn');
  const infeasible = moves.filter((k) => !knobFeasible(k, r.decision, r.targetBeats));
  if (infeasible.length) reasons.push(`not possible with knobs: ${infeasible.join(', ')}`);
  if (reasons.length) return { path: 'llm', reasons };
  return { path: 'fast', reasons: [`knobs: ${moves.map((k) => `${k} ${r.knobs[k]!.replace(/_/g, ' ')}`).join(', ')}`] };
}

// ---------------- chips (no routing call) ----------------
export interface FeedbackChip { id: string; label: string; aspect: FeedbackAspect; knobs?: KnobMoves; path?: RevisePath }
export const FEEDBACK_CHIPS: FeedbackChip[] = [
  { id: 'bigger', label: 'bigger', aspect: 'amplitude', knobs: { size: 'bigger' } },
  { id: 'smaller', label: 'smaller', aspect: 'amplitude', knobs: { size: 'smaller' } },
  { id: 'faster', label: 'faster', aspect: 'timing', knobs: { tempo: 'faster' } },
  { id: 'slower', label: 'slower', aspect: 'timing', knobs: { tempo: 'slower' } },
  { id: 'more_energetic', label: 'more energetic', aspect: 'emotion', knobs: { energy: 'more_energetic' } },
  { id: 'calmer', label: 'calmer', aspect: 'emotion', knobs: { energy: 'calmer' } },
  { id: 'add_reaction', label: 'add a reaction', aspect: 'structure', path: 'llm' },
  { id: 'other_hand', label: 'other hand', aspect: 'body_part', knobs: { hand: 'other_hand' } },
  { id: 'return_to_rest', label: 'return to rest', aspect: 'structure', knobs: { rest: 'return_to_rest' } },
];
const norm = (s: string) => s.toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The chip whose label is exactly the feedback text (so typing "slower" also takes the chip route). */
export function matchChip(feedback: string): FeedbackChip | undefined {
  const f = norm(feedback);
  return FEEDBACK_CHIPS.find((c) => norm(c.label) === f || c.id.replace(/_/g, ' ') === f);
}

/** Default targets when the user did not pick beats: gesture beats for the hand, the last beat for rest, else all. */
export function defaultTargets(knobs: KnobMoves, d: SequenceDecision): number[] {
  const all = d.beats.map((b) => b.beatIndex);
  if (knobs.hand) { const g = d.beats.filter((b) => gestureArms(b).length).map((b) => b.beatIndex); return g.length ? g : all; }
  if (knobs.rest) return all.length ? [all[all.length - 1]] : all;
  if (knobs.steps) { const w = d.beats.filter((b) => b.root.startsWith('step_')).map((b) => b.beatIndex); return w.length ? w : all; }
  return all;
}

export function chipRoute(chip: FeedbackChip, d: SequenceDecision, userTargets?: number[]): Omit<FeedbackRoute, 'latencyMs' | 'costUsd'> {
  const knobs = chip.knobs ?? {};
  const targetBeats = userTargets?.length ? userTargets : defaultTargets(knobs, d);
  const base = { via: 'chip' as const, aspect: chip.aspect, knobs, targetBeats, targetSource: (userTargets?.length ? 'user' : 'default') as FeedbackRoute['targetSource'] };
  if (chip.path === 'llm') return { ...base, path: 'llm', reasons: [`chip "${chip.label}" needs the script`] };
  return { ...base, ...decidePath({ aspect: chip.aspect, knobsOnly: 1, knobs, targetBeats, decision: d }) };
}

// ---------------- keyword baseline (API failure fallback; eval baseline) ----------------
const KW: [RegExp, FeedbackAspect, KnobMoves?][] = [
  [/\b(look|looks|looking|glance|gaze|eyes|stare|watch)\b/, 'gaze'],
  [/\b(add|insert|then|first|before|after|end(?:s)? (?:by|with)|finish|skip|remove|drop|instead|also)\b/, 'structure'],
  [/\b(sad|happy|angry|annoyed|nervous|proud|confident|shy|scared|emotion|mood|attitude|grumpy|excited)\b/, 'emotion'],
  [/\bother (?:hand|arm)\b|\bleft (?:hand|arm)\b|\bright (?:hand|arm)\b/, 'body_part', { hand: 'other_hand' }],
  [/\bmore steps\b|\bfurther\b|\bfarther\b/, 'root_motion', { steps: 'more' }],
  [/\bfewer steps\b|\bless far\b/, 'root_motion', { steps: 'fewer' }],
  [/\b(walk|turn|step|path|direction|across)\w*\b/, 'root_motion'],
  [/\bslow(?:er)?\b|\brushed\b/, 'timing', { tempo: 'slower' }],
  [/\bfast(?:er)?\b|\bquick(?:er)?\b|\bsnappier\b/, 'timing', { tempo: 'faster' }],
  [/\bhold\w* (?:it |the pose )?longer\b|\blonger pause\b/, 'timing', { holds: 'longer' }],
  [/\bbigger\b|\blarger\b|\bhigher\b|\bbroader\b/, 'amplitude', { size: 'bigger' }],
  [/\bsmaller\b|\bsubtler\b|\bmore subtle\b|\blower\b/, 'amplitude', { size: 'smaller' }],
  [/\bcalm(?:er)?\b|\brelaxed\b/, 'emotion', { energy: 'calmer' }],
  [/\benerget\w*\b|\blivelier\b/, 'emotion', { energy: 'more_energetic' }],
  [/\breturn\w* to rest\b|\brelax\w* at the end\b/, 'structure', { rest: 'return_to_rest' }],
];
/** Keyword router: knob words take the fast path unless a structural/emotion/gaze word is also present. */
export function keywordRoute(feedback: string, d: SequenceDecision, userTargets?: number[]): Omit<FeedbackRoute, 'latencyMs' | 'costUsd'> {
  const f = feedback.toLowerCase();
  const knobs: KnobMoves = {};
  let aspect: FeedbackAspect | undefined;
  let creative = false;
  for (const [re, a, k] of KW) {
    if (!re.test(f)) continue;
    aspect ??= a;
    if (k) Object.assign(knobs, k);
    else creative = true;
  }
  const targetBeats = userTargets?.length ? userTargets : defaultTargets(knobs, d);
  const base = { via: 'keywords' as const, aspect: aspect ?? 'other', knobs, targetBeats, targetSource: (userTargets?.length ? 'user' : 'default') as FeedbackRoute['targetSource'] };
  if (creative || !Object.keys(knobs).length) return { ...base, path: 'llm', reasons: ['keyword route: creative or unknown feedback'] };
  return { ...base, ...decidePath({ aspect: base.aspect, knobsOnly: 1, knobs, targetBeats, decision: d }) };
}

// ---------------- fast path ----------------
/** Ordinal knobs: requested direction -> +1 (toward the end of the option list) or -1. */
const TEMPO_DIR: Record<string, 1 | -1> = { slower: 1, faster: -1, calmer: 1, more_energetic: -1 }; // TEMPOS: snappy, normal, slow
const HOLD_DIR: Record<string, 1 | -1> = { longer: 1, shorter: -1 }; // HOLDS: none, short, long
const STEP_DIR: Record<string, 1 | -1> = { more: 1, fewer: -1 };
/** Personality knob direction per feedback knob move. */
export const PERSONA_MOVES: Record<string, Partial<Record<PersonalityKnob, 1 | -1>>> = {
  'size:bigger': { exaggeration: 1, gesture_size: 1 },
  'size:smaller': { exaggeration: -1, gesture_size: -1 },
  'energy:more_energetic': { energy: 1, tempo: 1 },
  'energy:calmer': { energy: -1, tempo: -1 },
  'tempo:faster': { tempo: 1 },
  'tempo:slower': { tempo: -1 },
};
/** Move-time / hold-time factors for timing moves. */
export const TIMING_FACTOR = { slower: 1.35, faster: 0.72, calmer: 1.2, more_energetic: 0.8 } as const;
export const HOLD_FACTOR = { longer: 1.6, shorter: 0.5 } as const;
/** Intensity used for "smaller" (fraction toward rest, compile.ts intensityFactor) and the step back up for "bigger". */
export const SMALLER_INTENSITY = 0.45;

/** Personality knobs that the knob moves touch, with their direction. Clip-level: only when the feedback is about the whole clip. */
export function personaMoves(knobs: KnobMoves, wholeClip: boolean): Partial<Record<PersonalityKnob, 1 | -1>> {
  const out: Partial<Record<PersonalityKnob, 1 | -1>> = {};
  for (const [k, v] of Object.entries(knobs)) {
    // size and energy are character-level knobs even for one beat (the profile is per clip); tempo only when whole-clip
    if (k === 'tempo' && !wholeClip) continue;
    Object.assign(out, PERSONA_MOVES[`${k}:${v}`] ?? {});
  }
  return out;
}

/** Decision questions to re-ask for a fast-path route (names only). Pure. */
export function fastPathQuestionNames(route: Pick<FeedbackRoute, 'knobs' | 'targetBeats'>, d: SequenceDecision): string[] {
  const names: string[] = [];
  const k = route.knobs;
  for (const i of route.targetBeats) {
    const b = d.beats.find((x) => x.beatIndex === i);
    if (!b) continue;
    if (k.tempo || k.energy) names.push(questionName(i, 'tempo'));
    if (k.holds) names.push(questionName(i, 'hold'));
    if (k.energy) names.push(questionName(i, 'easing'));
    if (k.steps && b.root.startsWith('step_')) names.push(stepsQuestionName(i));
  }
  if (d.personality && d.plan.script) {
    const whole = route.targetBeats.length >= d.beats.length;
    for (const knob of Object.keys(personaMoves(k, whole)) as PersonalityKnob[]) names.push(knobQuestionName(knob));
  }
  return names;
}

const MOVE_WORD: Record<string, string> = { slower: 'slower', faster: 'faster', longer: 'longer holds', shorter: 'shorter holds', bigger: 'bigger', smaller: 'smaller', calmer: 'calmer', more_energetic: 'more energetic', more: 'more steps', fewer: 'fewer steps' };

/** The re-ask request: the original questions (same builders as the run) with the feedback appended. Pure. */
export function buildFastPathRequest(route: Pick<FeedbackRoute, 'knobs' | 'targetBeats'>, d: SequenceDecision, feedback: string, poses: PoseOption[]): { state: string; questions: DecisionQuestion[] } {
  const want = new Set(fastPathQuestionNames(route, d));
  if (!want.size) return { state: '', questions: [] };
  const plan = d.plan;
  const sets = buildOptionSets(poses);
  const pool: DecisionQuestion[] = [];
  for (const beat of plan.beats) {
    if (!route.targetBeats.includes(beat.index)) continue;
    const bs = plan.script?.beats[beat.index];
    pool.push(...(bs ? scriptBeatQuestions(beat, plan.beats.length, sets, bs, plan.script!, plan.prompt) : beatQuestions(beat, plan.beats.length, sets, false)));
  }
  if (plan.script && d.personality) pool.push(...personalityQuestions(plan.script, plan.prompt, plan.userPersonality));
  const moves = Object.values(route.knobs).map((v) => MOVE_WORD[v as string] ?? String(v)).join(', ');
  const questions = pool.filter((q) => want.has(q.name)).map((q) => ({
    ...q,
    instructions: `${q.instructions} USER FEEDBACK on the previous version: ${quoted(feedback)} (requested: ${moves}). Previous pick: ${previousPick(d, q.name) ?? 'n/a'}. ` +
      'Pick the option that satisfies the feedback while staying natural; keep the previous pick only if it already satisfies it.',
  }));
  const state = `${buildSequenceState(plan)}\n\nThe user watched this version and gave feedback: ${quoted(feedback)}. Re-decide only the questions asked; everything else stays as it is.`;
  return { state, questions };
}

function previousPick(d: SequenceDecision, name: string): string | undefined {
  const m = /^b(\d+)__(\w+)$/.exec(name);
  if (m) {
    const b = d.beats.find((x) => x.beatIndex === Number(m[1]));
    if (!b) return undefined;
    const slot = m[2];
    if (slot === 'tempo') return b.tempo;
    if (slot === 'hold') return b.hold;
    if (slot === 'easing') return b.easing;
    if (slot === 'steps') return b.steps !== undefined ? String(b.steps) : undefined;
    return undefined;
  }
  const p = /^p__(\w+)$/.exec(name);
  if (p && d.personality) return d.personality.knobs[p[1] as PersonalityKnob];
  return undefined;
}

const clone = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Step `v` one place in `values` toward `dir` (clamped). */
export function stepOrdinal<T extends string>(values: readonly T[], v: T, dir: 1 | -1): T {
  const i = values.indexOf(v);
  if (i < 0) return v;
  return values[Math.max(0, Math.min(values.length - 1, i + dir))];
}

/** Final ordinal pick: the re-asked answer if it moved in the requested direction, else one step from the previous pick. */
export function guardedOrdinal<T extends string>(values: readonly T[], prev: T, answer: string | undefined, dir: 1 | -1): T {
  const ip = values.indexOf(prev);
  const ia = answer !== undefined ? values.indexOf(answer as T) : -1;
  if (ia >= 0 && (ia - ip) * dir > 0) return values[ia];
  return stepOrdinal(values, prev, dir);
}

/** Expected option index of a distribution over `values`. */
export function expectedIndex(dist: OptionProb[], values: readonly string[]): number {
  const tot = dist.reduce((a, o) => a + o.probability, 0) || 1;
  return dist.reduce((a, o) => a + Math.max(0, values.indexOf(o.value)) * o.probability, 0) / tot;
}

/** Move every option's probability one notch toward `dir` (the end option keeps its mass). Fixed option order. */
export function shiftDist(dist: OptionProb[], values: readonly string[], dir: 1 | -1): OptionProb[] {
  const p = values.map((v) => pOf(dist, v));
  const out = values.map(() => 0);
  p.forEach((x, i) => { out[Math.max(0, Math.min(values.length - 1, i + dir))] += x; });
  return values.map((v, i) => ({ value: v, probability: Math.round(out[i] * 1000) / 1000 }));
}

/** New distribution for a personality knob: the re-asked one if its expectation moved >= 0.5 option in `dir`, else a one-notch shift. */
export function guardedKnobDist(prev: OptionProb[], answer: OptionProb[] | undefined, values: readonly string[], dir: 1 | -1): OptionProb[] {
  if (answer && (expectedIndex(answer, values) - expectedIndex(prev, values)) * dir >= 0.5) {
    return values.map((v) => ({ value: v, probability: Math.round(pOf(answer, v) * 1000) / 1000 }));
  }
  return shiftDist(prev, values, dir);
}

const argmax = (dist: OptionProb[]) => dist.reduce((a, c) => (c.probability > a.probability ? c : a)).value;

const SWAP_WORDS = (s: string) => s.replace(/\b(left|right|Left|Right|LEFT|RIGHT)\b/g, (w) => ({ left: 'right', right: 'left', Left: 'Right', Right: 'Left', LEFT: 'RIGHT', RIGHT: 'LEFT' })[w]!);
const swapSide = <T extends string>(v: T): T => (v === 'left' ? 'right' : v === 'right' ? 'left' : v === 'left_arm' ? 'right_arm' : v === 'right_arm' ? 'left_arm' : v) as T;

/** Mirror which arm acts in a beat decision: arm poses, mask, hand, lead, intensity and the arm distributions swap. Pure. */
export function swapBeatHands(b: BeatDecision): BeatDecision {
  const out = clone(b);
  out.poses.left_arm = b.poses.right_arm;
  out.poses.right_arm = b.poses.left_arm;
  if (b.active) out.active = { ...b.active, left_arm: b.active.right_arm, right_arm: b.active.left_arm };
  if (b.intensity) out.intensity = { ...b.intensity, left_arm: b.intensity.right_arm, right_arm: b.intensity.left_arm };
  for (const k of ['left_arm', 'right_arm'] as const) if (out.intensity && out.intensity[k] === undefined) delete out.intensity[k];
  if (out.active) for (const k of ['left_arm', 'right_arm'] as const) if (out.active[k] === undefined) delete out.active[k];
  if (b.hand) out.hand = swapSide(b.hand);
  if (b.lead) out.lead = swapSide(b.lead);
  const probs: Record<string, OptionProb[]> = {};
  for (const [k, v] of Object.entries(b.probabilities)) probs[k.replace(/(left|right)_arm$/, (m) => (m === 'left_arm' ? 'right_arm' : 'left_arm'))] = v;
  out.probabilities = probs;
  return out;
}

/** Mirror the script beat's arms (directions swap places and their left/right words flip). Pure. */
export function swapScriptHands(bs: BeatScript): BeatScript {
  const out = clone(bs);
  out.body.left_arm = SWAP_WORDS(bs.body.right_arm);
  out.body.right_arm = SWAP_WORDS(bs.body.left_arm);
  out.action = SWAP_WORDS(bs.action);
  out.dominantHand = swapSide(bs.dominantHand);
  out.lead = swapSide(bs.lead);
  if (bs.intensity) {
    out.intensity = { ...bs.intensity, left_arm: bs.intensity.right_arm, right_arm: bs.intensity.left_arm };
    for (const k of ['left_arm', 'right_arm'] as const) if (out.intensity[k] === undefined) delete out.intensity[k];
  }
  return out;
}

/** Re-lay the script's timeline sequentially, keeping each beat's gap before it, move time and hold. Pure (mutates the copy). */
export function relayoutScript(script: AnimationScript, moves: (number | undefined)[], holds: (number | undefined)[]): AnimationScript {
  const out = clone(script);
  let t = 0;
  let prevEnd = 0;
  out.beats.forEach((b, i) => {
    const old = script.beats[i];
    const gap = Math.max(0, old.startS - prevEnd);
    prevEnd = old.endS + old.holdS;
    const move = moves[i] ?? old.endS - old.startS;
    const hold = holds[i] ?? old.holdS;
    b.startS = r2(t + gap);
    b.endS = r2(b.startS + move);
    b.holdS = r2(hold);
    t = b.endS + b.holdS;
  });
  return out;
}

export interface FastPathResult {
  decision: SequenceDecision;
  /** Human-readable list of what was applied (the UI shows it; also the "did anything change" signal). */
  applied: string[];
}

/**
 * Apply a fast-path route: the re-asked answers (byName, may be empty) plus the monotonic guards and the
 * deterministic moves, on a deep copy. Beats outside route.targetBeats are untouched. Pure.
 */
export function applyFastPath(base: SequenceDecision, route: Pick<FeedbackRoute, 'knobs' | 'targetBeats'>, byName: Record<string, DecisionAnswer> = {}): FastPathResult {
  const d = clone({ ...base, raw: undefined }) as SequenceDecision;
  d.raw = base.raw;
  const k = route.knobs;
  const applied: string[] = [];
  const script = d.plan.script;
  const moves: (number | undefined)[] = script ? script.beats.map(() => undefined) : [];
  const holds: (number | undefined)[] = script ? script.beats.map(() => undefined) : [];
  const swapped = new Set<number>();

  for (const b of d.beats) {
    const i = b.beatIndex;
    if (!route.targetBeats.includes(i)) continue;
    const tag = `beat ${i + 1}`;
    // tempo (tempo knob, or energy -> tempo)
    const tdir = k.tempo ? TEMPO_DIR[k.tempo] : k.energy ? TEMPO_DIR[k.energy] : undefined;
    if (tdir) {
      const a = choiceOf(byName, questionName(i, 'tempo'), TEMPOS);
      const prev = b.tempo;
      b.tempo = guardedOrdinal(TEMPOS, b.tempo, a?.choice, tdir);
      if (a) b.probabilities[questionName(i, 'tempo')] = a.probabilities;
      const f = k.tempo ? TIMING_FACTOR[k.tempo] : TIMING_FACTOR[k.energy!];
      if (b.timing?.moveMs !== undefined) {
        const m0 = b.timing.moveMs;
        b.timing = { ...b.timing, moveMs: scriptMoveMs(b.tempo, m0 * f) };
        moves[i] = b.timing.moveMs! / 1000;
        applied.push(`${tag}: ${prev !== b.tempo ? `tempo ${prev} → ${b.tempo}, ` : ''}move ${(m0 / 1000).toFixed(2)} → ${(b.timing.moveMs! / 1000).toFixed(2)} s`);
      } else if (prev !== b.tempo) applied.push(`${tag}: tempo ${prev} → ${b.tempo}`);
    }
    if (k.energy) {
      const a = choiceOf(byName, questionName(i, 'easing'), ['linear', 'ease_in_out', 'ease_out', 'anticipate_overshoot']);
      if (a && a.choice !== b.easing) {
        applied.push(`${tag}: easing ${b.easing} → ${a.choice}`);
        b.easing = a.choice as BeatDecision['easing'];
        b.probabilities[questionName(i, 'easing')] = a.probabilities;
      }
    }
    if (k.holds) {
      const dir = HOLD_DIR[k.holds];
      const a = choiceOf(byName, questionName(i, 'hold'), HOLDS);
      const prev = b.hold;
      b.hold = guardedOrdinal(HOLDS, b.hold, a?.choice, dir);
      if (a) b.probabilities[questionName(i, 'hold')] = a.probabilities;
      if (b.timing?.holdMs !== undefined) {
        const h0 = b.timing.holdMs;
        const h1 = scriptHoldMs(k.holds === 'longer' ? Math.max(h0 * HOLD_FACTOR.longer, h0 + 300) : h0 * HOLD_FACTOR.shorter);
        b.timing = { ...b.timing, holdMs: h1 };
        holds[i] = h1 / 1000;
        if (h1 !== h0 || prev !== b.hold) applied.push(`${tag}: hold ${(h0 / 1000).toFixed(2)} → ${(h1 / 1000).toFixed(2)} s`);
      } else if (prev !== b.hold) applied.push(`${tag}: hold ${prev} → ${b.hold}`);
    }
    if (k.steps && b.root.startsWith('step_')) {
      const a = choiceOf(byName, stepsQuestionName(i), STEP_COUNTS);
      const prev = String(b.steps ?? 1) as (typeof STEP_COUNTS)[number];
      const next = guardedOrdinal(STEP_COUNTS, (STEP_COUNTS as readonly string[]).includes(prev) ? prev : '1', a?.choice, STEP_DIR[k.steps]);
      if (a) b.probabilities[stepsQuestionName(i)] = a.probabilities;
      if (next !== prev) { b.steps = Number(next); applied.push(`${tag}: steps ${prev} → ${next}`); }
    }
    if (k.size) {
      // per-beat amplitude (compile.ts applyIntensity: a fraction of the pose's distance from rest, never above full)
      const parts = (['head', 'spine', 'left_arm', 'right_arm'] as const).filter((p) => b.active?.[p] !== false);
      if (k.size === 'smaller') {
        b.intensity = { ...(b.intensity ?? {}) };
        for (const p of parts) b.intensity[p] = r2(Math.min(b.intensity[p] ?? 1, 1) * SMALLER_INTENSITY);
        applied.push(`${tag}: amplitude ×${SMALLER_INTENSITY} (${parts.map((p) => p.replace('_', ' ')).join(', ')})`);
      } else if (b.intensity) {
        const before = JSON.stringify(b.intensity);
        for (const p of parts) if (b.intensity[p] !== undefined) b.intensity[p] = r2(Math.min(1, b.intensity[p]! / SMALLER_INTENSITY));
        if (JSON.stringify(b.intensity) !== before) applied.push(`${tag}: amplitude raised toward full`);
      }
    }
    if (k.hand && gestureArms(b).length) {
      const nb = swapBeatHands(b);
      Object.assign(b, nb);
      for (const key of Object.keys(b) as (keyof BeatDecision)[]) if (!(key in nb)) delete b[key];
      swapped.add(i);
      applied.push(`${tag}: gesture moves to the ${nb.hand && nb.hand !== 'none' ? `${nb.hand} hand` : 'other hand'}`);
    }
    if (k.rest) {
      const want = k.rest === 'return_to_rest';
      if ((b.returnToRest ?? false) !== want) { b.returnToRest = want; applied.push(`${tag}: ${want ? 'returns to rest' : 'holds its final pose'}`); }
    }
  }

  // clip-level style knobs (personality profile) and the wave height
  const whole = route.targetBeats.length >= d.beats.length;
  if (d.personality) {
    for (const [knob, dir] of Object.entries(personaMoves(k, whole)) as [PersonalityKnob, 1 | -1][]) {
      const values = PERSONALITY_KNOBS[knob] as readonly string[];
      const a = choiceOf(byName, knobQuestionName(knob), values);
      const prev = d.personality.probabilities[knob];
      if (!prev) continue;
      const next = guardedKnobDist(prev, a?.probabilities, values, dir);
      const before = expectedIndex(prev, values), after = expectedIndex(next, values);
      if (Math.abs(after - before) < 1e-6) continue;
      d.personality.probabilities[knob] = next;
      d.personality.knobs[knob] = argmax(next);
      applied.push(`style ${knob.replace('_', ' ')}: ${d.personality.knobs[knob] === base.personality!.knobs[knob] ? '' : `${base.personality!.knobs[knob]} → `}${d.personality.knobs[knob]} (${before.toFixed(2)} → ${after.toFixed(2)})`);
    }
  }
  if (k.size && d.lively?.wave) {
    const h = stepOrdinal(WAVE_HEIGHTS, d.lively.wave.height, k.size === 'bigger' ? 1 : -1);
    if (h !== d.lively.wave.height) { applied.push(`wave height ${d.lively.wave.height} → ${h}`); d.lively.wave = { ...d.lively.wave, height: h }; }
  }

  // keep the director's script in step (the panel and the diff read it): seconds, hands, return to rest, energy
  if (script) {
    let s = relayoutScript(script, moves, holds);
    for (const i of swapped) if (s.beats[i]) s.beats[i] = swapScriptHands(s.beats[i]);
    if (k.rest) for (const i of route.targetBeats) if (s.beats[i]) s.beats[i].returnToRest = k.rest === 'return_to_rest';
    if (k.energy) s.character.energy = r2(Math.max(0, Math.min(1, s.character.energy + (k.energy === 'more_energetic' ? 0.2 : -0.2))));
    d.plan = { ...d.plan, script: s, beats: s.beats.map((bs, index) => ({ ...d.plan.beats[index], index, phrase: bs.action })) };
    s = d.plan.script!;
  }
  d.prompt = d.plan.prompt;
  return { decision: d, applied };
}

// ---------------- LLM path: ScriptReviser ----------------
export type BeatOpKind = 'keep' | 'edit' | 'new';
export interface BeatOp { op: BeatOpKind; from: number | null }

export const REVISION_NOTE = [
  'You are now REVISING an existing acting script after the director (the user) watched it and gave feedback. Make the SMALLEST change that fully satisfies the feedback.',
  '- Return the full beat list in performance order, one item per beat. For every current beat the feedback does not concern, return {"op":"keep","from":<its 1-based number>,"beat":null}: it is copied verbatim. Do not "improve" beats the feedback is not about.',
  '- Edit a beat ({"op":"edit","from":n,"beat":{...full revised beat...}}) only when the feedback concerns it; keep its unaffected fields exactly as they were.',
  '- Add a beat ({"op":"new","from":null,"beat":{...}}) only when the feedback asks for something new (a reaction, a look, an exit, an extra action). Remove a beat by leaving it out only when the feedback asks for that.',
  '- Order words ask for a separate beat at that point: "first" / "before X" = a new beat before it, "then" / "after X" / "end by" / "at the end" = a new beat after it (not a change folded into an existing beat).',
  '- Keep the order of kept beats unless the feedback asks to reorder. At most 6 beats. Times: give edited/new beats sensible startS/endS/holdS; the engine re-lays the timeline in order.',
  '- character: null unless the feedback changes who the character is, its emotion or overall energy; then the full revised character.',
  '- Keep every explicit detail of the original prompt and of earlier feedback unless the new feedback overrides it.',
  '- explanation: one or two short sentences saying what you changed and why, in the user\'s terms.',
].join('\n');

export const REPROMPT_NOTE = [
  'The director CHANGED THE PROMPT (old and new prompt below). Revise the script so it performs the NEW prompt. Use the same keep/edit/new format:',
  'keep beats that still fit the new prompt verbatim, edit or add what the new prompt needs, drop what it no longer asks for. Keep honouring the earlier feedback notes wherever they still apply.',
].join('\n');

function characterSchema() {
  return { anyOf: [(SCRIPT_SCHEMA.properties.character as unknown as Record<string, unknown>), { type: 'null' }] };
}

export function revisionSchema(variant: Pick<ScriptVariant, 'schema'>, card?: MoveCard): Record<string, unknown> {
  const beat = card
    ? (anchoredScriptSchema(variant, card) as { properties: { beats: { items: unknown } } }).properties.beats.items
    : variant.schema === 'v3' ? BEAT_SCRIPT_SCHEMA_V3 : variant.schema === 'v2' ? BEAT_SCRIPT_SCHEMA_V2 : BEAT_SCRIPT_SCHEMA;
  return {
    type: 'object', additionalProperties: false,
    properties: {
      explanation: { type: 'string', description: 'What changed and why, one or two short sentences.' },
      character: characterSchema(),
      beats: {
        type: 'array', minItems: 1, maxItems: SCRIPT_MAX_BEATS,
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            op: { type: 'string', enum: ['keep', 'edit', 'new'] },
            from: { type: ['integer', 'null'], description: '1-based number of the current beat this item keeps or edits; null for a new beat.' },
            beat: { anyOf: [beat as unknown as Record<string, unknown>, { type: 'null' }], description: 'null for keep; the full beat for edit / new.' },
          },
          required: ['op', 'from', 'beat'],
        },
      },
    },
    required: ['explanation', 'character', 'beats'],
  };
}

/** Script fields that make a beat "the same beat" (timing positions excluded: startS/endS move when earlier beats change). */
export function beatContent(bs: BeatScript): Record<string, unknown> {
  const { startS: _s, endS: _e, ...rest } = bs;
  return { ...rest, moveS: r2(bs.endS - bs.startS) };
}
const sameJson = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);
export function stableJson(x: unknown): string {
  if (x === undefined) return 'null';
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(stableJson).join(',')}]`;
  return `{${Object.keys(x as object).filter((k) => (x as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson((x as Record<string, unknown>)[k])}`).join(',')}}`;
}

export interface MergedRevision {
  script: AnimationScript;
  /** Per new beat: the reviser's raw beat object (edit / new; undefined for keep), e.g. for cardKey / cardCycle. */
  rawBeats?: (Record<string, unknown> | undefined)[];
  /** New beat index -> old beat index (null = new beat). */
  beatMap: (number | null)[];
  ops: BeatOp[];
  /** New indices of beats copied verbatim (op keep, or an edit identical to the old beat). */
  kept: number[];
  changedCharacter: boolean;
}

/**
 * Merge the reviser's ops into the old script: keeps are copied verbatim, edits/new beats normalized, and the
 * timeline re-laid with kept beats' move/hold seconds unchanged. Invalid items are dropped; an empty result keeps the
 * old script. Pure.
 */
export function mergeRevision(old: AnimationScript, out: { character?: unknown; beats?: unknown }, prompt: string): MergedRevision {
  const items = Array.isArray(out.beats) ? out.beats : [];
  const rawBeats: unknown[] = [];
  const raws: (Record<string, unknown> | undefined)[] = [];
  const beatMap: (number | null)[] = [];
  const ops: BeatOp[] = [];
  for (const it of items) {
    if (rawBeats.length >= SCRIPT_MAX_BEATS) break;
    if (!it || typeof it !== 'object') continue;
    const { op, from, beat } = it as { op?: string; from?: number | null; beat?: unknown };
    const k = typeof from === 'number' && Number.isInteger(from) && from >= 1 && from <= old.beats.length ? from - 1 : null;
    const usable = !!beat && typeof beat === 'object' && typeof (beat as { action?: unknown }).action === 'string' && !!String((beat as { action: string }).action).trim();
    if ((op === 'keep' || (op === 'edit' && !usable)) && k !== null) { rawBeats.push(clone(old.beats[k])); raws.push(undefined); beatMap.push(k); ops.push({ op: 'keep', from: k }); }
    else if (op === 'edit' && k !== null && usable) { rawBeats.push(beat); raws.push(beat as Record<string, unknown>); beatMap.push(k); ops.push({ op: 'edit', from: k }); }
    else if ((op === 'new' || op === 'edit') && usable) { rawBeats.push(beat); raws.push(beat as Record<string, unknown>); beatMap.push(null); ops.push({ op: 'new', from: null }); }
  }
  if (!rawBeats.length) {
    return { script: clone(old), beatMap: old.beats.map((_, i) => i), ops: old.beats.map((_, i) => ({ op: 'keep', from: i })), kept: old.beats.map((_, i) => i), changedCharacter: false };
  }
  const charRaw = out.character && typeof out.character === 'object' ? out.character : old.character;
  const normed = normalizeScript({ character: charRaw, beats: rawBeats }, prompt);
  // kept beats: restore the old content exactly; an edit that normalizes to the old beat counts as kept
  const kept: number[] = [];
  const beats = normed.beats.map((b, j) => {
    const k = beatMap[j];
    if (k === null) return b;
    const o = old.beats[k];
    if (ops[j].op === 'keep' || sameJson(beatContent(b), beatContent(o))) {
      ops[j] = { op: 'keep', from: k };
      kept.push(j);
      return clone(o);
    }
    return b;
  });
  // timeline: each beat's gap from the normalized layout, kept beats' move/hold from the old script
  let t = 0;
  let prevEnd = 0;
  const laid = beats.map((b, j) => {
    const n = normed.beats[j];
    const gap = Math.max(0, n.startS - prevEnd);
    prevEnd = n.endS + n.holdS;
    const move = b.endS - b.startS;
    const out2 = { ...b, startS: r2(t + gap) };
    out2.endS = r2(out2.startS + move);
    t = out2.endS + out2.holdS;
    return out2;
  });
  const script: AnimationScript = { character: normed.character, beats: t <= SCRIPT_MAX_S ? laid : normed.beats, ...(normed.notes ? { notes: normed.notes } : {}) };
  const oc = old.character, nc = script.character;
  const changedCharacter = oc.emotion !== nc.emotion || Math.abs(oc.energy - nc.energy) > 0.05 || (oc.archetype ?? '') !== (nc.archetype ?? '') || stableJson(oc.adjectives ?? []) !== stableJson(nc.adjectives ?? []);
  if (!changedCharacter) script.character = clone(oc);
  return { script, beatMap, ops, kept, changedCharacter, rawBeats: raws };
}

/**
 * Card keys of a revised script's beats (docs/anchor.md): kept beats keep their old key; edited / new beats take the
 * reviser's cardKey / cardCycle (an edit without one keeps the old key). Pure.
 */
export function revisedAnchors(old: BeatAnchor[], merged: Pick<MergedRevision, 'beatMap' | 'ops' | 'rawBeats'>, card: MoveCard): BeatAnchor[] {
  const ids = new Set(card.keyPoses.map((k) => k.id));
  return merged.beatMap.map((k, j) => {
    const prev = k !== null ? old[k] ?? { key: null, cycle: null } : { key: null, cycle: null };
    const raw = merged.rawBeats?.[j];
    if (merged.ops[j]?.op === 'keep' || !raw) return { ...prev };
    const key = String(raw.cardKey ?? ''), cyc = String(raw.cardCycle ?? '');
    return { key: ids.has(key) ? key : key === 'none' ? null : prev.key, cycle: ids.has(cyc) && cyc !== key ? cyc : cyc === 'none' ? null : prev.cycle };
  });
}

export interface ScriptReviserOptions extends ResponsesOptions {
  mode?: ScriptMode;
  variant?: Partial<ScriptVariant>;
}
export interface ReviseScriptInput {
  plan: BeatPlan;
  feedback: string;
  targetBeats?: number[];
  aspect?: FeedbackAspect;
  history?: string[];
  /** Reprompt: the new prompt (the script is revised for it, keeping what still fits). */
  newPrompt?: string;
  /** Self-correct script level (selfcorrect.ts): rendered frames (contact sheet + per-beat key frames) and check notes. */
  visual?: { images: Buffer[]; notes: string[] };
  /** Move anchor to revise against (default: the plan's own, plan.anchor); docs/anchor.md. */
  anchor?: PlanAnchor;
}
export interface ReviseScriptResult extends MergedRevision { explanation: string; stats: ScriptCallStats; plan: BeatPlan; anchors?: BeatAnchor[] }

export const ANCHOR_REVISION_NOTE =
  'This prompt names a known move and its MOVE CARD is given: kept beats keep their cardKey; every edited or new beat gives cardKey / cardCycle, and its directions follow the card\'s geometry for that key pose.';

/** System 2 on the LLM path: one writer-model call that revises the script minimally (keep / edit / new per beat). */
export class ScriptReviser {
  readonly variant: ScriptVariant;
  last?: ScriptCallStats;
  constructor(readonly opts: ScriptReviserOptions = {}) {
    this.variant = { ...SCRIPT_MODES[opts.mode ?? 'fast'], ...(opts.variant ?? {}) };
  }

  buildRequest(input: ReviseScriptInput): { developer: string; user: string; schema: Record<string, unknown> } {
    const { plan } = input;
    const script = plan.script!;
    const anchor = input.anchor ?? planAnchor(plan);
    const developer = [scriptInstructions(this.variant), REVISION_NOTE, ...(input.newPrompt ? [REPROMPT_NOTE] : []), ...(anchor ? [anchorNote(), ANCHOR_REVISION_NOTE] : [])].join('\n\n');
    const { notes: _n, ...json } = script;
    const user = [
      `Prompt: ${quoted(plan.prompt)}`,
      ...(input.newPrompt ? [`NEW prompt: ${quoted(input.newPrompt)}`] : []),
      ...(plan.userPersonality ? [`Personality (from the user): ${quoted(plan.userPersonality)}`] : []),
      `Current script (JSON; beats are numbered from 1 in order):`,
      JSON.stringify(json),
      ...(input.history?.length ? ['', 'Earlier feedback in this session (already applied; keep honouring it):', ...input.history.map((h) => `- ${quoted(h)}`)] : []),
      '',
      input.newPrompt ? `Revise for the new prompt.${input.feedback ? ` Also: ${quoted(input.feedback)}` : ''}` : `Feedback on the current version: ${quoted(input.feedback)}`,
      ...(input.targetBeats?.length && input.targetBeats.length < script.beats.length ? [`The feedback is about beat(s) ${input.targetBeats.map((i) => i + 1).join(', ')}.`] : []),
      ...(input.aspect && input.aspect !== 'other' ? [`(The decision model read it as being about: ${input.aspect.replace('_', ' ')}.)`] : []),
      ...(input.visual?.notes.length ? ['', 'What the rendered animation actually shows (automatic visual check of the attached frames):', ...input.visual.notes.slice(0, 40).map((n) => `- ${n}`)] : []),
      ...(anchor ? ['', formatCard(anchor.card), `Current beat -> key pose: ${script.beats.map((_, i) => `beat ${i + 1}: ${anchor.beats[i]?.key ?? 'none'}${anchor.beats[i]?.cycle ? ` <-> ${anchor.beats[i]!.cycle}` : ''}`).join('; ')}`] : []),
    ].join('\n');
    return { developer, user, schema: revisionSchema(this.variant, anchor?.card) };
  }

  async revise(input: ReviseScriptInput): Promise<ReviseScriptResult> {
    const plan = input.plan;
    if (!plan.script) throw new Error('revise needs a script plan');
    const req = this.buildRequest(input);
    const { mode: _m, variant: _v, ...rest } = this.opts;
    const model = rest.model ?? this.variant.model;
    const r = await callResponsesJson<{ explanation?: unknown; character?: unknown; beats?: unknown }>(
      { developer: req.developer, user: req.user, schemaName: 'script_revision', schema: req.schema, ...(input.visual?.images.length ? { images: input.visual.images } : {}) },
      { ...rest, ...(model ? { model } : {}), reasoningEffort: this.variant.reasoningEffort, timeoutMs: this.opts.timeoutMs ?? 90_000 },
      'SCRIPT_MODEL',
    );
    const u = (r.usage ?? {}) as { output_tokens?: number };
    this.last = { latencyMs: r.latencyMs, costUsd: r.costUsd, ...(r.inputTokens !== undefined ? { inputTokens: r.inputTokens } : {}), ...(u.output_tokens !== undefined ? { outputTokens: u.output_tokens } : {}), ...(r.model ? { model: r.model } : {}) };
    const prompt = input.newPrompt ?? plan.prompt;
    const merged = mergeRevision(plan.script, r.parsed ?? {}, prompt);
    const explanation = typeof r.parsed?.explanation === 'string' ? r.parsed.explanation.slice(0, 400) : '';
    const anchor = input.anchor ?? planAnchor(plan);
    const anchors = anchor ? revisedAnchors(anchor.beats, merged, anchor.card) : undefined;
    const next: BeatPlan = {
      ...scriptToPlan(merged.script, prompt, { latencyMs: r.latencyMs, costUsd: r.costUsd }),
      ...(plan.userPersonality ? { userPersonality: plan.userPersonality } : {}),
      ...(plan.scriptWriter ? { scriptWriter: plan.scriptWriter } : {}),
      ...(plan.seed !== undefined ? { seed: plan.seed } : {}),
      ...(plan.decisionTree ? { decisionTree: plan.decisionTree } : {}),
      ...(anchor ? { anchor: { ...anchor, beats: anchors!, staged: undefined } } : {}),
    };
    return { ...merged, explanation, stats: this.last, plan: next, ...(anchors ? { anchors } : {}) };
  }
}

// ---------------- re-stage merge ----------------
/** Rename a beat decision to a new index (probability keys b{old}__x -> b{new}__x). Pure. */
export function remapBeat(b: BeatDecision, to: number): BeatDecision {
  const out = clone(b);
  if (b.beatIndex === to) return out;
  out.beatIndex = to;
  out.probabilities = Object.fromEntries(Object.entries(b.probabilities).map(([k, v]) => [k.replace(/^b\d+__/, `b${to}__`), v]));
  return out;
}

interface ClientRawLike { primary?: { beats?: { beatIndex: number }[] } & Record<string, unknown>; escalatedBeats?: number[]; overriddenBeats?: number[]; beatSources?: string[]; taus?: number[]; ctxKeys?: string[]; [k: string]: unknown }

/**
 * Kept beats take the base decision (remapped), edited/new beats the fresh one; the style profile and the clip-level
 * liveliness picks stay the base's unless the character changed. raw (client shape) is merged the same way. Pure.
 */
export function mergeRestaged(base: SequenceDecision, fresh: SequenceDecision, merged: Pick<MergedRevision, 'beatMap' | 'kept' | 'changedCharacter'>): SequenceDecision {
  const kept = new Set(merged.kept);
  const beats = fresh.beats.map((fb) => {
    const j = fb.beatIndex;
    const k = merged.beatMap[j];
    const old = k !== null && k !== undefined ? base.beats.find((b) => b.beatIndex === k) : undefined;
    return kept.has(j) && old ? remapBeat(old, j) : fb;
  });
  const br = (base.raw ?? {}) as ClientRawLike, fr = (fresh.raw ?? {}) as ClientRawLike;
  const fromOld = (j: number) => (kept.has(j) ? merged.beatMap[j] : null);
  const primaryBeats = beats.map((b) => {
    const k = fromOld(b.beatIndex);
    const src = k !== null && k !== undefined ? br.primary?.beats?.find((p) => p.beatIndex === k) : fr.primary?.beats?.find((p) => p.beatIndex === b.beatIndex);
    return src ? { ...src, beatIndex: b.beatIndex } : undefined;
  }).filter(Boolean);
  const perBeat = <T>(key: 'beatSources' | 'taus' | 'ctxKeys') => beats.map((b) => {
    const k = fromOld(b.beatIndex);
    return (k !== null && k !== undefined ? (br[key] as T[] | undefined)?.[k] : (fr[key] as T[] | undefined)?.[b.beatIndex]) as T;
  });
  const idxList = (key: 'escalatedBeats' | 'overriddenBeats') => beats.filter((b) => {
    const k = fromOld(b.beatIndex);
    return k !== null && k !== undefined ? (br[key] ?? []).includes(k) : (fr[key] ?? []).includes(b.beatIndex);
  }).map((b) => b.beatIndex);
  const escalatedBeats = idxList('escalatedBeats');
  const raw = {
    ...fr,
    ...(fr.primary || br.primary ? { primary: { ...(fr.primary ?? br.primary), beats: primaryBeats } } : {}),
    escalatedBeats,
    overriddenBeats: idxList('overriddenBeats'),
    beatSources: perBeat<string>('beatSources'),
    taus: perBeat<number>('taus'),
    ctxKeys: perBeat<string>('ctxKeys'),
  };
  const personality = merged.changedCharacter ? fresh.personality ?? base.personality : base.personality ?? fresh.personality;
  let lively = fresh.lively;
  if (base.lively) {
    lively = merged.changedCharacter && fresh.lively
      ? { ...fresh.lively, seed: base.lively.seed }
      : { ...base.lively, ...(base.lively.wave || !fresh.lively?.wave ? {} : { wave: fresh.lively.wave, probabilities: { ...base.lively.probabilities, ...fresh.lively.probabilities } }) };
  }
  return {
    ...fresh,
    beats,
    confidence: beats.length ? Math.min(...beats.map((b) => b.confidence)) : 1,
    escalated: escalatedBeats.length > 0,
    raw,
    ...(personality ? { personality } : {}),
    ...(lively ? { lively } : {}),
  };
}

// ---------------- diff (what changed) ----------------
/** The decision fields that define how a beat is staged (identity for the "untouched beats" metric). */
export function decisionFingerprint(b: BeatDecision): string {
  return stableJson({
    poses: b.poses, root: b.root, tempo: b.tempo, easing: b.easing, hold: b.hold, steps: b.steps, turnDeg: b.turnDeg, cycles: b.cycles,
    lead: b.lead, active: b.active, hand: b.hand, timing: b.timing, returnToRest: b.returnToRest, intensity: b.intensity, gaze: b.gaze, weight: b.weight,
    flourish: b.flourish?.kind,
  });
}

/** Table rows the page shows per beat (src/app/humanoid/main.ts ROWS) plus the extra decision fields. */
export const DIFF_ROWS = ['head', 'spine', 'left_arm', 'right_arm', 'legs', 'root', 'tempo', 'easing', 'hold', 'steps', 'turn', 'cycles', 'lead', 'hand', 'move', 'holdS', 'rest', 'amplitude', 'gaze', 'weight', 'flourish'] as const;
export type DiffRow = (typeof DIFF_ROWS)[number];
function rowValues(b: BeatDecision): Record<DiffRow, string> {
  return {
    head: b.poses.head, spine: b.poses.spine, left_arm: b.poses.left_arm, right_arm: b.poses.right_arm, legs: b.poses.legs,
    root: b.root, tempo: b.tempo, easing: b.easing, hold: b.hold,
    steps: b.steps !== undefined ? String(b.steps) : '', turn: b.turnDeg !== undefined ? `${b.turnDeg}°` : '', cycles: b.cycles !== undefined ? String(b.cycles) : '',
    lead: b.lead ?? '', hand: b.hand ?? '',
    move: b.timing?.moveMs !== undefined ? `${(b.timing.moveMs / 1000).toFixed(2)} s` : '', holdS: b.timing?.holdMs !== undefined ? `${(b.timing.holdMs / 1000).toFixed(2)} s` : '',
    rest: b.returnToRest === undefined ? '' : b.returnToRest ? 'yes' : 'no',
    amplitude: b.intensity ? Object.entries(b.intensity).map(([p, v]) => `${p.replace('_', ' ')} ${v}`).join(', ') : '',
    gaze: b.gaze ?? '', weight: b.weight ?? '', flourish: b.flourish?.kind ?? '',
  };
}

export interface FieldChange { field: string; from: string; to: string }
export interface BeatChange { beat: number; from: number | null; status: 'kept' | 'edited' | 'new'; script: FieldChange[]; cells: FieldChange[] }
export interface RevisionChanges {
  beatMap: (number | null)[];
  removedBeats: number[];
  beats: BeatChange[];
  /** Clip-level style changes: personality knobs, liveliness wave, character. */
  style: FieldChange[];
  /** New indices of beats meant to stay untouched, and how many of them have identical decisions. */
  untouched: number[];
  identicalUntouched: number;
}

const SCRIPT_FIELDS: [string, (b: BeatScript) => string][] = [
  ['action', (b) => b.action], ['intent', (b) => b.intent], ['emotion', (b) => b.emotion ?? ''],
  ...BODY_PARTS.map((p): [string, (b: BeatScript) => string] => [p, (b) => b.body[p]]),
  ['move', (b) => `${(b.endS - b.startS).toFixed(2)} s`], ['hold', (b) => `${b.holdS.toFixed(2)} s`], ['start', (b) => `${b.startS.toFixed(2)} s`],
  ['lead', (b) => b.lead], ['hand', (b) => b.dominantHand], ['anticipation', (b) => b.anticipation], ['accent', (b) => b.accent],
  ['gaze', (b) => b.gaze], ['weight', (b) => b.weightShift], ['secondary', (b) => b.secondary], ['rest', (b) => (b.returnToRest ? 'yes' : 'no')],
];

/** Per-beat script + decision diff between two versions. beatMap: new index -> old index (default identity). Pure. */
export function diffRevision(base: SequenceDecision, next: SequenceDecision, beatMap?: (number | null)[], untouched: number[] = []): RevisionChanges {
  const map = beatMap ?? next.beats.map((b) => (base.beats.some((x) => x.beatIndex === b.beatIndex) ? b.beatIndex : null));
  const beats: BeatChange[] = next.beats.map((nb) => {
    const j = nb.beatIndex;
    const k = map[j] ?? null;
    const ob = k !== null ? base.beats.find((b) => b.beatIndex === k) : undefined;
    if (!ob) return { beat: j, from: null, status: 'new', script: [], cells: [] };
    const os = base.plan.script?.beats[k!], ns = next.plan.script?.beats[j];
    const script: FieldChange[] = [];
    if (os && ns) for (const [f, get] of SCRIPT_FIELDS) { if (f === 'start') continue; const a = get(os), b = get(ns); if (a !== b) script.push({ field: f, from: a, to: b }); }
    const ov = rowValues(ob), nv = rowValues(nb);
    const cells: FieldChange[] = DIFF_ROWS.filter((r) => ov[r] !== nv[r]).map((r) => ({ field: r, from: ov[r], to: nv[r] }));
    return { beat: j, from: k, status: script.length || cells.length ? 'edited' : 'kept', script, cells };
  });
  const removedBeats = base.beats.map((b) => b.beatIndex).filter((i) => !map.includes(i));
  const style: FieldChange[] = [];
  const op = base.personality, np = next.personality;
  if (op && np) {
    for (const k of Object.keys(PERSONALITY_KNOBS) as PersonalityKnob[]) {
      const vals = PERSONALITY_KNOBS[k] as readonly string[];
      const a = op.probabilities[k] ? expectedIndex(op.probabilities[k], vals) : NaN, b = np.probabilities[k] ? expectedIndex(np.probabilities[k], vals) : NaN;
      if (op.knobs[k] !== np.knobs[k] || Math.abs(a - b) > 0.05) style.push({ field: `style ${k.replace('_', ' ')}`, from: `${op.knobs[k]} (${a.toFixed(2)})`, to: `${np.knobs[k]} (${b.toFixed(2)})` });
    }
  }
  if (base.lively?.wave?.height !== next.lively?.wave?.height && (base.lively?.wave || next.lively?.wave)) style.push({ field: 'wave height', from: base.lively?.wave?.height ?? '-', to: next.lively?.wave?.height ?? '-' });
  const oc = base.plan.script?.character, nc = next.plan.script?.character;
  if (oc && nc) {
    if (oc.emotion !== nc.emotion) style.push({ field: 'emotion', from: oc.emotion, to: nc.emotion });
    if (Math.abs(oc.energy - nc.energy) > 0.005) style.push({ field: 'energy', from: oc.energy.toFixed(2), to: nc.energy.toFixed(2) });
    if ((oc.archetype ?? '') !== (nc.archetype ?? '')) style.push({ field: 'character', from: oc.archetype ?? '', to: nc.archetype ?? '' });
  }
  let identicalUntouched = 0;
  for (const j of untouched) {
    const k = map[j];
    const ob = k !== null && k !== undefined ? base.beats.find((b) => b.beatIndex === k) : undefined;
    const nb = next.beats.find((b) => b.beatIndex === j);
    if (ob && nb && decisionFingerprint(ob) === decisionFingerprint(nb)) identicalUntouched++;
  }
  return { beatMap: map, removedBeats, beats, style, untouched, identicalUntouched };
}

// ---------------- orchestration ----------------
export interface FeedbackReviserOptions {
  poses: PoseOption[];
  /** Decisions transport (tests inject a fake). */
  callFn?: typeof callDecisions;
  call?: CallOptions;
  /** Script reviser per writer mode. */
  revisers: Partial<Record<ScriptMode, ScriptReviser>>;
  /** Decide a (revised) plan: the server passes its router (Decisions primary, LLM escalation, rules fallback). */
  restage: (plan: BeatPlan) => Promise<SequenceDecision>;
  log?: (msg: string) => void;
  /** Signature-move anchoring (docs/anchor.md): the re-anchor path ("it looks nothing like the original"). */
  anchor?: MoveAnchor;
  /** Script writers per mode for the anchored rewrite (re-anchor path). */
  writers?: Partial<Record<ScriptMode, ScriptWriter>>;
}
export interface ReviseRequestInput {
  base: SequenceDecision;
  feedback: string;
  userTargets?: number[];
  history?: string[];
  scriptMode?: ScriptMode;
  /** Reprompt: revise the script for this new prompt (LLM path). */
  newPrompt?: string;
  /** Force a path (eval / debugging). */
  forcePath?: 'fast' | 'llm';
}
export interface ReviseOutput {
  decision: SequenceDecision;
  route: FeedbackRoute;
  changes: RevisionChanges;
  explanation?: string;
  applied?: string[];
}

export class FeedbackReviser {
  constructor(readonly opts: FeedbackReviserOptions) {}

  private async ask(state: string, preamble: string, questions: DecisionQuestion[]): Promise<DecisionsResult> {
    const call = this.opts.callFn ?? callDecisions;
    return call({ input: [{ role: 'developer', content: preamble }, { role: 'user', content: state }], questions }, this.opts.call);
  }

  /** Route the feedback: chip (no call) -> Decisions API -> keyword fallback on API failure. */
  async route(input: ReviseRequestInput): Promise<FeedbackRoute> {
    const t0 = performance.now();
    const d = input.base;
    const userTargets = input.userTargets?.filter((i) => d.beats.some((b) => b.beatIndex === i));
    let r: Omit<FeedbackRoute, 'latencyMs' | 'costUsd'>;
    let cost = 0;
    const chip = matchChip(input.feedback);
    if (chip) r = chipRoute(chip, d, userTargets);
    else {
      const ctx: RouteContext = { plan: d.plan, decision: d, feedback: input.feedback, userTargets, history: input.history };
      try {
        const res = await this.ask(buildRouteState(ctx), ROUTE_PREAMBLE, buildRouteQuestions(ctx));
        cost = res.costUsd;
        r = mapRoute(res.byName, ctx);
      } catch (e) {
        this.opts.log?.(`feedback route: Decisions API failed (${(e as Error).message}); keyword fallback`);
        r = keywordRoute(input.feedback, d, userTargets);
        r.reasons = [...r.reasons, `Decisions API failed: ${(e as Error).message.slice(0, 80)}`];
      }
    }
    if (input.forcePath && input.forcePath !== r.path) r = { ...r, path: input.forcePath, reasons: [...r.reasons, `forced ${input.forcePath}`] };
    const ms = performance.now() - t0;
    return { ...r, latencyMs: { route: ms, restage: 0, total: ms }, costUsd: cost };
  }

  async fast(input: ReviseRequestInput, route: FeedbackRoute): Promise<{ decision: SequenceDecision; applied: string[]; reasked: string[]; costUsd: number; ms: number }> {
    const t0 = performance.now();
    const req = buildFastPathRequest(route, input.base, input.feedback, this.opts.poses);
    let byName: Record<string, DecisionAnswer> = {};
    let costUsd = 0;
    if (req.questions.length) {
      try {
        const res = await this.ask(req.state, HUMANOID_PREAMBLE, req.questions);
        byName = res.byName;
        costUsd = res.costUsd;
      } catch (e) {
        this.opts.log?.(`fast path re-ask failed (${(e as Error).message}); applying the guards only`);
      }
    }
    const { decision, applied } = applyFastPath(input.base, route, byName);
    return { decision, applied, reasked: req.questions.map((q) => q.name), costUsd, ms: performance.now() - t0 };
  }

  /** Stage the move card on the given beats (anchored plans only); a failure keeps the decision as is. */
  private async stage(d: SequenceDecision, beats?: number[]): Promise<SequenceDecision> {
    if (!planAnchor(d.plan)) return d;
    try {
      return (await stageCard(d, { callFn: this.opts.callFn, call: this.opts.call, beats, log: this.opts.log })).decision;
    } catch (e) {
      this.opts.log?.(`anchor stage after revise failed: ${(e as Error).message}`);
      return d;
    }
  }

  /**
   * Re-anchor (docs/anchor.md): the user says the clip does not look like the real move. Refresh the card (an LLM card
   * is rewritten with the feedback and the old card; a hand-reviewed seed card is kept), check the current script
   * against it, rewrite the script anchored on the card with the user's words and the failed checks as problems,
   * validate the rewrite, re-stage and stage the card (key poses, cycles). Self-correct (server) re-verifies the render
   * against the card when it is on; the judge's move check runs on every version.
   */
  async reanchor(input: ReviseRequestInput): Promise<{ decision: SequenceDecision; explanation: string; costUsd: number; ms: number; notes: string[] }> {
    const t0 = performance.now();
    const anchorer = this.opts.anchor;
    const writer = this.opts.writers?.[input.scriptMode ?? 'fast'] ?? this.opts.writers?.fast;
    const base = input.base;
    if (!anchorer || !writer || !base.plan.script) throw new Error('re-anchoring needs the move anchor, a script writer and a director\'s script');
    const prompt = base.plan.prompt;
    const notes: string[] = [];
    let cost = 0;
    const old = planAnchor(base.plan);
    let card: MoveCard, detection: PlanAnchor['detection'], cardCached = true;
    if (old) { card = old.card; detection = old.detection; }
    else {
      const m = await anchorer.resolve(prompt);
      if (!m) throw new Error('the prompt names no known move');
      card = m.card; detection = m.detection; cardCached = m.cardCached; cost += m.costUsd;
      notes.push(`detected ${card.name} (P ${m.detection.pNamed.toFixed(2)})`);
    }
    const tc = performance.now();
    if (card.source === 'llm') {
      try {
        const { writeCard } = await import('../anchor/card.js');
        const w = await (anchorer.opts.writeCard ?? writeCard)(card.name, prompt, anchorer.opts.cardOptions, { id: card.id, feedback: input.feedback, previous: card });
        card = anchorer.store.put(w.card, true);
        cost += w.costUsd;
        cardCached = false;
        notes.push('card refreshed with the feedback');
      } catch (e) {
        notes.push(`card refresh failed (${(e as Error).message.slice(0, 60)}); kept the card`);
      }
    } else notes.push('hand-reviewed seed card kept');
    const cardMs = performance.now() - tc;
    const script = base.plan.script;
    const beats0: BeatAnchor[] = old?.beats ?? script.beats.map(() => ({ key: null, cycle: null }));
    const v0 = await anchorer.validate(prompt, script, beats0, card);
    cost += v0.costUsd;
    const problems = [
      `the user watched it and said: "${input.feedback}"`,
      ...(input.history?.length ? [`earlier feedback: ${input.history.map((h) => `"${h}"`).join('; ')}`] : []),
      ...v0.v.problems,
    ];
    const w = await writer.writeAnchored(prompt, base.plan.userPersonality, card, { draft: script, beats: beats0, problems });
    cost += w.stats.costUsd;
    const v1 = await anchorer.validate(prompt, w.script, w.beats, card);
    cost += v1.costUsd;
    const anchor: PlanAnchor = {
      card, detection, beats: w.beats, cardCached, costUsd: cost,
      validation: { ...v1.v, repaired: true, before: { score: v0.v.score, pass: v0.v.pass } },
      latencyMs: { detect: 0, card: cardMs, validate: 0, total: performance.now() - t0 },
      reanchored: (old?.reanchored ?? 0) + 1,
    };
    const plan = {
      ...scriptToPlan(w.script, prompt, { latencyMs: w.stats.latencyMs, costUsd: w.stats.costUsd }),
      ...(base.plan.userPersonality ? { userPersonality: base.plan.userPersonality } : {}),
      ...(base.plan.scriptWriter ? { scriptWriter: base.plan.scriptWriter } : {}),
      ...(base.plan.seed !== undefined ? { seed: base.plan.seed } : {}),
      ...(base.plan.decisionTree ? { decisionTree: base.plan.decisionTree } : {}),
      anchor,
    } as BeatPlan;
    const fresh = await this.opts.restage(plan);
    cost += fresh.costUsd ?? 0;
    const staged = await this.stage({ ...fresh, plan: { ...fresh.plan, ...plan } as BeatPlan, prompt });
    notes.push(`script validation vs the card ${v0.v.score.toFixed(2)} -> ${v1.v.score.toFixed(2)}${v1.v.pass ? ' (pass)' : ''}`);
    const explanation = `Re-anchored on the ${card.name} move card (${card.source === 'seed' ? 'reviewed' : 'refreshed'}): key poses ${card.sequence.join(' -> ')}; ${notes.join('; ')}.`;
    return { decision: staged, explanation, costUsd: cost, ms: performance.now() - t0, notes };
  }

  async llm(input: ReviseRequestInput, route: FeedbackRoute): Promise<{ decision: SequenceDecision; merged: MergedRevision; explanation: string; costUsd: number; ms: number }> {
    const t0 = performance.now();
    const base = input.base;
    if (!base.plan.script) throw new Error('the LLM revise path needs a director\'s script (planner "script")');
    const reviser = this.opts.revisers[input.scriptMode ?? 'fast'] ?? this.opts.revisers.fast;
    if (!reviser) throw new Error('no script reviser configured');
    const rev = await reviser.revise({ plan: base.plan, feedback: input.feedback, targetBeats: route.targetBeats, aspect: route.aspect, history: input.history, newPrompt: input.newPrompt });
    const fresh = await this.opts.restage(rev.plan);
    let decision = mergeRestaged(base, fresh, rev);
    // restage repair is not used: a kept beat must stay verbatim, so the plan is the reviser's
    decision.plan = { ...fresh.plan, script: rev.script, beats: rev.plan.beats, ...(planAnchor(rev.plan) ? { anchor: planAnchor(rev.plan) } : {}) } as BeatPlan;
    decision.prompt = rev.plan.prompt;
    // an anchored plan: stage the card on the edited / new beats (kept beats keep theirs)
    if (planAnchor(decision.plan)) decision = await this.stage(decision, decision.beats.map((b) => b.beatIndex).filter((i) => !rev.kept.includes(i)));
    return { decision, merged: rev, explanation: rev.explanation, costUsd: rev.stats.costUsd + (fresh.costUsd ?? 0), ms: performance.now() - t0 };
  }

  async revise(input: ReviseRequestInput): Promise<ReviseOutput> {
    const t0 = performance.now();
    let route: FeedbackRoute;
    if (input.newPrompt) {
      route = { path: 'reprompt', via: 'prompt', aspect: 'other', knobs: {}, targetBeats: input.base.beats.map((b) => b.beatIndex), targetSource: 'all', reasons: ['prompt edited'], latencyMs: { route: 0, restage: 0, total: 0 }, costUsd: 0 };
    } else route = await this.route(input);
    const base = input.base;
    let out: ReviseOutput | undefined;
    // "it looks nothing like the original" on a prompt that names a known move: re-anchor on the move card
    if (!input.newPrompt && route.path !== 'anchor' && this.opts.anchor && namesMove(base.plan) && NOT_LIKE_REAL_RE.test(input.feedback) && input.forcePath === undefined) {
      route.path = 'anchor';
      route.reasons = [...route.reasons, 'feedback says it does not look like the real move (keywords) -> re-anchor'];
    }
    if (route.path === 'anchor') {
      try {
        const a = await this.reanchor(input);
        route.costUsd += a.costUsd;
        route.latencyMs.restage = a.ms;
        route.targetBeats = a.decision.beats.map((b) => b.beatIndex);
        out = { decision: a.decision, route, changes: diffRevision(base, a.decision), explanation: a.explanation, applied: a.notes };
      } catch (e) {
        this.opts.log?.(`re-anchor failed (${(e as Error).message}); script reviser instead`);
        route.path = 'llm';
        route.reasons = [...route.reasons, `re-anchor failed: ${(e as Error).message.slice(0, 80)}`];
      }
    }
    if (!out && route.path === 'fast') {
      const f = await this.fast(input, route);
      route.reasked = f.reasked;
      route.costUsd += f.costUsd;
      route.latencyMs.restage = f.ms;
      const untouched = f.decision.beats.map((b) => b.beatIndex).filter((i) => !route.targetBeats.includes(i));
      const changes = diffRevision(base, f.decision, undefined, untouched);
      const changed = changes.beats.some((b) => b.status !== 'kept') || changes.style.length > 0;
      if (changed) out = { decision: f.decision, route, changes, applied: f.applied };
      else if (base.plan.script) {
        route.path = 'llm';
        route.reasons = [...route.reasons, 'fast path had nothing to change: escalated to the script reviser'];
      } else out = { decision: f.decision, route, changes, applied: [...f.applied, 'nothing to change'] };
    }
    if (!out) {
      if (!base.plan.script) throw new Error('this feedback needs the director\'s script (run with planner "script")');
      const l = await this.llm(input, route);
      route.costUsd += l.costUsd;
      route.latencyMs.restage += l.ms;
      const changes = diffRevision(base, l.decision, l.merged.beatMap, l.merged.kept);
      out = { decision: l.decision, route, changes, explanation: l.explanation };
    }
    out.route.latencyMs.total = performance.now() - t0;
    out.decision.latencyMs = out.route.latencyMs.total;
    out.decision.costUsd = out.route.costUsd;
    return out;
  }
}

// ---------------- request / response contract (src/app/humanoid/feedback.ts) ----------------
/** POST /api/humanoid/revise body. */
export interface HReviseRequest {
  /** Client-side session id (one per original run). */
  sessionId: string;
  /** Version the feedback is about (the server's copy, if it has the session). */
  baseVersionId: string;
  /** The base version's run (HRunResponse) as the client has it: used when the server does not know the session (restart). */
  base?: unknown;
  /** Its parent chain's ids/feedback, sent along with `base` so the server can rebuild the session. */
  feedback: string;
  /** 0-based beats the user attached the feedback to. */
  targetBeats?: number[];
  /** Layered timeline (docs/timeline.md): the track action the user clicked (e.g. "ra1"); the feedback edits that action. */
  targetAction?: string;
  kind?: 'feedback' | 'reprompt';
  /** Reprompt: the edited prompt. */
  prompt?: string;
  /** Reprompt: carry the session's earlier feedback over (LLM reviser) instead of a fresh run. Default true when there is feedback. */
  carryFeedback?: boolean;
  scriptMode?: ScriptMode;
  /** Earlier feedback along the base version's lineage (oldest first); the server's own copy wins. */
  history?: string[];
  forcePath?: 'fast' | 'llm';
  /** Run the visual self-correct loop on the result (true, or {rounds, allowReference}); docs/selfcorrect.md. */
  selfCorrect?: boolean | { rounds?: number; allowReference?: boolean; allowScript?: boolean };
}

/** Additive field on the run payload for a revised version. */
export interface RevisionInfo {
  sessionId: string;
  versionId: string;
  parentId: string;
  n: number;
  kind: 'feedback' | 'reprompt';
  feedback: string;
  targetBeats?: number[];
  route: FeedbackRoute;
  changes: RevisionChanges;
  explanation?: string;
  applied?: string[];
  /** Visual self-correct pass on this version (docs/selfcorrect.md). */
  selfCorrect?: import('./selfcorrect.js').SelfCorrectReport;
}

/** Option list used by the routing question for the aspect (exported for tests and the eval). */
export const ASPECT_OPTIONS: ChoiceOption[] = FEEDBACK_ASPECTS.map((a) => ({ value: a, description: ASPECT_DESCRIPTIONS[a] }));
