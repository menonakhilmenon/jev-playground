// System 2 (once per prompt), planner 'script': an LLM "ScriptWriter" turns a prompt into an animator's acting script
// (AnimationScript, ../types.ts): a character note plus, per beat, the action and its subtext, timing in seconds, a
// concrete natural-language direction per body part ("hold" = not involved), which part leads, anticipation/accent,
// gaze, weight shift, follow-through notes and whether the gesture returns to rest.
//
// The script is the contract between the layers:
//   - System 1 (script-decide.ts) reads each part's direction when it picks that part's pose, the lead part, the cycle
//     count, and validates the beat (stageable / matches_prompt); bad beats are repaired here (ScriptWriter.repair).
//   - System 0 (compile.ts) takes the seconds (clamped to the timing-study ranges), returnToRest and the lead.
// It is plain JSON with no pose names, so other consumers (e.g. image keyframes) can read it too.
//
// normalizeScript validates and clamps whatever the model returns: enums fall back to defaults, times are re-laid
// sequentially with move/hold seconds clamped to physical ranges, and the whole clip is capped at SCRIPT_MAX_S.
import type { AnimationScript, Beat, BeatPlan, BeatScript, BodyPart } from '../types.js';
import { ACCENTS, ANTICIPATIONS, BODY_PARTS, GAZE_TARGETS, LEAD_PARTS, WEIGHT_SHIFTS, type GazeTarget, type WeightShift } from '../types.js';
import { lieOn, poseMeta, poseVocabOn } from '../poses.js';
import type { Planner } from './director.js';
import { formatCard } from '../anchor/card.js';
import { planAnchor, type BeatAnchor, type MoveCard } from '../anchor/types.js';
import { callResponsesJson, type ReasoningEffort, type ResponsesOptions } from './responses.js';
import { PREP_STAGING, sawVerbOf } from '../prep.js';

// ---------------- format: limits ----------------
/** Same as questions.ts MAX_BEATS (not imported: questions.ts imports this module; tested equal). */
export const SCRIPT_MAX_BEATS = 6;
/** Per-beat move time (endS - startS) the normalizer accepts, seconds. Tempo-specific clamps live in compile.ts. */
export const SCRIPT_MOVE_S: [number, number] = [0.3, 3];
/** Per-beat hold, seconds. */
export const SCRIPT_HOLD_S: [number, number] = [0, 4];
/** Largest gap allowed between one beat's hold end and the next beat's start, seconds. */
export const SCRIPT_MAX_GAP_S = 1;
/** Whole-script cap (seconds): Tier 1 fails clips over 15 s, and real clips of these actions run 2-8 s. */
export const SCRIPT_MAX_S = 12;
export const SCRIPT_TEXT_MAX = 160;
export const HOLD_WORD = 'hold';

const HANDS = ['left', 'right', 'both', 'none'] as const;

/**
 * A direction that leaves the part as it was ("hold", "stays relaxed", "unchanged"...). The engine holds such a part at
 * its previous pose (a stance) or relaxes it to rest (after a gesture), see poses.ts resolvePoses.
 */
export const HOLD_RE = /^\s*(?:-|n\/a|none|hold\b|holds\b|holding\b|stays?\b|keeps?\b|remains?\b|unchanged\b|no change\b|not involved\b|still\b|at rest\b|relaxed\b|as before\b)/i;
export function isHoldDirection(text: string | undefined): boolean {
  return !text || !text.trim() || HOLD_RE.test(text);
}
/**
 * A direction that asks for only a slight change ("slight", "subtle", "a little"): our pose vocabulary is coarse, so
 * whether it is worth a pose change is a judgement call (hybrid mask mode asks the decision model).
 */
export const SUBTLE_RE = /\b(slight\w*|subtle\w*|a little|a bit|barely|faint\w*|small\b|gentl[ey]\b|softly|minor|tiny)\b/i;
export function isAmbiguousDirection(text: string | undefined): boolean {
  return !isHoldDirection(text) && SUBTLE_RE.test(text ?? '');
}

// ---------------- schema ----------------
const str = (description: string) => ({ type: 'string', description });

export const BEAT_SCRIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: str('Short present-tense action without the subject, e.g. "waves goodbye with the right hand".'),
    intent: str('Subtext: why the character does it / what they feel, one short clause.'),
    emotion: { type: ['string', 'null'], description: 'One lowercase word if this beat has its own emotion, else null.' },
    startS: { type: 'number', description: 'Seconds from clip start when this beat\'s movement begins.' },
    endS: { type: 'number', description: 'Seconds when the movement arrives at its key pose (endS - startS = move time).' },
    holdS: { type: 'number', description: 'Seconds the key pose is held, or the gesture repeats, after endS.' },
    body: {
      type: 'object',
      additionalProperties: false,
      description: 'One concrete direction per body part, or exactly "hold" if the part is not involved.',
      properties: Object.fromEntries(BODY_PARTS.map((p) => [p, { type: 'string' }])),
      required: [...BODY_PARTS],
    },
    lead: { type: 'string', enum: [...LEAD_PARTS], description: 'Which part initiates the movement; the rest follows.' },
    dominantHand: { type: 'string', enum: [...HANDS], description: 'Which hand performs the manual gesture (none if no hand gesture).' },
    anticipation: { type: 'string', enum: [...ANTICIPATIONS], description: 'Wind-up before the main move.' },
    accent: { type: 'string', enum: [...ACCENTS], description: 'snappy = sharp arrival; soft = gentle settle.' },
    gaze: str('Where the head/eyes aim, e.g. "at the viewer", "down at the floor".'),
    weightShift: str('Weight shift, e.g. "onto the left foot", or "none".'),
    secondary: str('Follow-through / secondary motion notes, or "none".'),
    returnToRest: { type: 'boolean', description: 'true = the gesture parts relax back to rest at the end of this beat.' },
  },
  required: ['action', 'intent', 'emotion', 'startS', 'endS', 'holdS', 'body', 'lead', 'dominantHand', 'anticipation', 'accent', 'gaze', 'weightShift', 'secondary', 'returnToRest'],
} as const;

/** Parts a beat's intensity covers (legs are staged exactly: stance, steps, sitting). */
export const INTENSITY_KEYS = ['head', 'spine', 'left_arm', 'right_arm'] as const;

/** Schema v2: + intensity per part (System 0 scales the pose's distance from rest, compile.ts applyIntensity). */
export const BEAT_SCRIPT_SCHEMA_V2 = {
  ...BEAT_SCRIPT_SCHEMA,
  properties: {
    ...BEAT_SCRIPT_SCHEMA.properties,
    intensity: {
      type: 'object',
      additionalProperties: false,
      description: 'How big each part\'s movement is in this beat, 0-1: 0.25 = a hint (slight tilt, small lean), 0.5 = moderate, 0.75 = clear, 1 = full and emphatic. Use 0 for a part that holds.',
      properties: Object.fromEntries(INTENSITY_KEYS.map((p) => [p, { type: 'number' }])),
      required: [...INTENSITY_KEYS],
    },
  },
  required: [...BEAT_SCRIPT_SCHEMA.required, 'intensity'],
} as const;

/** Schema v3: v1 + structured gaze target and weight shift (handoff for the gaze / stance engine pass; no intensity: round 4 reverted it). */
export const BEAT_SCRIPT_SCHEMA_V3 = {
  ...BEAT_SCRIPT_SCHEMA,
  properties: {
    ...BEAT_SCRIPT_SCHEMA.properties,
    gazeTarget: {
      type: 'string', enum: [...GAZE_TARGETS],
      description: 'Where the eyes aim during this beat: viewer; active_hand (the gesturing hand); action_direction (where the action goes: the pointed-at spot, the walk direction); down; away_left / away_right (character\'s sides); up; object (an imagined thing or person in the scene).',
    },
    weight: { type: 'string', enum: [...WEIGHT_SHIFTS], description: 'Where the weight shifts during this beat (character\'s own left/right), none if it stays centred.' },
  },
  required: [...BEAT_SCRIPT_SCHEMA.required, 'gazeTarget', 'weight'],
} as const;

export const SCRIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    character: {
      type: 'object',
      additionalProperties: false,
      properties: {
        emotion: str('Overall emotion, one lowercase word (neutral if none).'),
        energy: { type: 'number', description: '0 = exhausted/very slow, 0.5 = everyday, 1 = explosive.' },
        style: str('Age / movement style note, e.g. "adult, relaxed and friendly".'),
        archetype: str('Who this specific character is, a short noun phrase with attitude, e.g. "cocky teenage athlete", "shy kid", "grumpy old man", "cheerful office worker".'),
        adjectives: { type: 'array', items: { type: 'string' }, description: '2-4 single-word movement/attitude adjectives, e.g. ["swaggering", "loose", "showy"].' },
      },
      required: ['emotion', 'energy', 'style', 'archetype', 'adjectives'],
    },
    beats: { type: 'array', minItems: 1, maxItems: SCRIPT_MAX_BEATS, items: BEAT_SCRIPT_SCHEMA },
  },
  required: ['character', 'beats'],
} as const;

export const SCRIPT_SCHEMA_V2 = {
  ...SCRIPT_SCHEMA,
  properties: { ...SCRIPT_SCHEMA.properties, beats: { ...SCRIPT_SCHEMA.properties.beats, items: BEAT_SCRIPT_SCHEMA_V2 } },
} as const;
export const SCRIPT_SCHEMA_V3 = {
  ...SCRIPT_SCHEMA,
  properties: { ...SCRIPT_SCHEMA.properties, beats: { ...SCRIPT_SCHEMA.properties.beats, items: BEAT_SCRIPT_SCHEMA_V3 } },
} as const;

/** Gaze target of a beat: the structured field (schema v3), else derived from the free-text gaze. Pure. */
export function gazeTargetOf(bs: Pick<BeatScript, 'gaze' | 'gazeTarget'>): GazeTarget {
  if (bs.gazeTarget) return bs.gazeTarget;
  const g = (bs.gaze ?? '').toLowerCase();
  if (/\b(viewer|camera|audience|you)\b/.test(g)) return 'viewer';
  if (/\b(hand|fingers?|palm|wrist)\b/.test(g)) return 'active_hand';
  if (/\b(down|floor|ground|feet)\b/.test(g)) return 'down';
  if (/\b(up|ceiling|sky|above)\b/.test(g)) return 'up';
  if (/\bleft\b/.test(g)) return 'away_left';
  if (/\bright\b/.test(g)) return 'away_right';
  if (/\b(ahead|forward|toward|along|where|direction|path)\b/.test(g)) return 'action_direction';
  return /\b(at|on)\b/.test(g) ? 'object' : 'viewer';
}

/** Weight shift of a beat: the structured field (schema v3), else derived from the free-text weightShift. Pure. */
export function weightOf(bs: Pick<BeatScript, 'weightShift' | 'weight'>): WeightShift {
  if (bs.weight) return bs.weight;
  const w = (bs.weightShift ?? '').toLowerCase();
  if (!w.trim() || /^\s*(none|n\/a|-|centred|centered|even\w*)\b/.test(w)) return 'none';
  if (/\bleft\b/.test(w)) return 'left';
  if (/\bright\b/.test(w)) return 'right';
  if (/\b(back|heels?|backward)\b/.test(w)) return 'back';
  if (/\b(forward|front|toes?|in)\b/.test(w)) return 'forward';
  return 'none';
}

// ---------------- instructions ----------------
/** Pose vocabulary as reference text: per part, name: description (arms listed once for both sides). */
export function poseVocabulary(): string {
  const meta = poseMeta();
  const line = (part: BodyPart, label: string, strip?: RegExp) =>
    `- ${label}: ${meta.filter((p) => p.part === part).map((p) => `${p.name} (${strip ? p.description.replace(strip, '') : p.description}${p.cyclic ? ', repeats' : ''})`).join('; ')}`;
  return [
    line('head', 'head'),
    line('spine', 'spine/torso'),
    line('left_arm', 'each arm (left or right)', /^left\s+/),
    line('legs', 'legs'),
    '- whole body: stay in place; walk forward 1-8 steps in one beat (the engine plays a real walk cycle: say how many steps in the legs direction, ' +
      'e.g. "walk about four steps forward"); step back or side-step left/right; turn on the spot 45, 90 or 180 degrees left/right (turning around = 180); small hop. ' +
      'Moves are relative to where the character faces at that moment: to walk away from the viewer, turn around (180) in one beat, then walk forward in the next.' +
      (poseVocabOn() ? ' On all fours (legs all_fours), walking forward crawls on the hands and knees (say how many steps).' : '') +
      (poseVocabOn() && lieOn() ? ' Lying on the floor (legs lie_back / lie_front): the beat that lies down gets down to the floor by itself (through a kneel), the beats lying keep the legs, and the first beat with other legs gets back up.' : ''),
  ].join('\n');
}

export const SCRIPT_TIMING_GUIDE = [
  'Real-motion timing (motion-capture study; stay inside these ranges):',
  '- A discrete move (raise, reach, point, bow, gesture) takes 0.9-1.25 s at a normal pace, 0.5-0.7 s when quick/excited/angry, 1.1-2.5 s when tired, sad or old. Bigger moves are faster, not longer.',
  '- Holds between moves: 0.3-1.1 s (median 0.6 s). Final poses can hold about 1 s.',
  '- A wave/nod/beckon repeats with a period of about 0.6 s (0.45-0.75 s quick, 0.9-1.5 s tired); people wave 3-7 times. Its holdS = repeats x period.',
  '- Sitting down or getting up: 1-2 s. A walking step: about 0.55 s (1.0-1.2 s per pair of steps; sad/old about 1.7 s), so four steps take about 2.5 s; a quarter turn on the spot about 1 s. A bow: about 1-1.6 s down, 0.3-0.8 s held, then back up.',
  '- A whole performance usually lasts 2-8 s; never more than 12 s.',
].join('\n');

export const SCRIPT_INSTRUCTIONS = [
  "You are an animation director writing an acting script for ONE humanoid character (a plain mannequin, no face or fingers) " +
    'performing the user\'s prompt on a flat floor, facing the viewer; it can step, walk (steps forward), turn, hop, sit or kneel' +
    (poseVocabOn() ? (lieOn() ? ', get down on all fours (hands and knees) and crawl, and lie down on its back or front. ' : ', and get down on all fours (hands and knees) and crawl. ') : '. ') +
    'Left and right always mean the character\'s own left and right.',
  'Split the prompt into 1-6 beats in the order they happen; each beat is one clearly readable action (split "jumps and cheers" into two beats, ' +
    'but keep simultaneous details of one action together). Use the fewest beats that perform the prompt and do not add actions it does not ask for ' +
    '(no extra greetings, pointing or flourishes). Do not add a separate beat just to come back up or relax after a gesture or bow: set returnToRest instead ' +
    '(only stage getting up as its own beat when the prompt asks for it). Keep explicit details from the prompt: which hand, speed words, counts, constraints like "without moving feet".',
  'For every beat give a concrete, physically stageable direction for each body part (head, spine, left_arm, right_arm, legs), written as an animator would ' +
    '("raise the right hand beside the head and wave from the elbow 3-4 times", "bend forward from the waist about 40 degrees"). ' +
    'Write directions as movement in plain words, never as pose names or snake_case. Write exactly "hold" for every part that is not involved in the beat, ' +
    'including parts that would merely stay neutral, upright, relaxed or standing, and parts that would only change slightly: direct a part only when the change is ' +
    'clearly visible and serves the action or emotion (no decorative head tilts or leans). Economy reads better than busy motion; a held part keeps its previous pose. ' +
    'A one-handed gesture uses one hand unless the prompt asks for both; the free arm holds. Express emotion through posture (slumped spine and lowered head when ' +
    'tired/sad, chest up when proud) and through timing. Keep every text field short (at most 15 words).',
  'Apply animation principles: anticipation before big or energetic moves, a clear lead part that initiates the move while the rest follows (overlapping action), ' +
    'follow-through, readable silhouettes, natural asymmetry. Gestures (waves, points, raised arms, bows, salutes) return to rest at the end of their beat ' +
    '(returnToRest true) unless the next beat continues them or the prompt ends on a held pose (sits, crosses arms, poses).',
  'The engine can only stage these body poses, so direct within them (describe the movement in your own words, do not just name poses):',
  poseVocabulary(),
  SCRIPT_TIMING_GUIDE,
  'Times are seconds from the clip start: each beat starts when the previous beat\'s hold ends (allow a short pause only if the action calls for it).',
  'Cast ONE specific character with attitude (character.archetype + 2-4 adjectives): use the personality the user gives; otherwise infer it from the prompt ' +
    '(manner words, emotion, who would do this); with no cue, cast an ordinary adult with a mild, specific attitude (e.g. "relaxed, friendly office worker"), ' +
    'never a theatrical one. The engine turns the character into posture, gesture size, timing and small mannerisms; keep the directions physically natural.',
].join('\n\n');

/**
 * v2 (docs/script-iterations.md round 1): the writer directs a small PERFORMANCE, not just the action: a beat arc
 * (look / anticipation -> action -> reaction / settle), gaze that leads, purposeful business for supporting parts
 * instead of a wall of "hold", subtext that shows in the body, timing contrast. Same schema and pose vocabulary.
 */
export const SCRIPT_INSTRUCTIONS_V2 = [
  "You are a feature-animation director writing the acting script for ONE humanoid character (a plain wooden mannequin: no face, no fingers, " +
    'no props) performing the user\'s prompt on a flat floor, starting in a relaxed stance facing the viewer. Left and right always mean the ' +
    "character's own left and right. Your script is staged by an engine that picks one body pose per part per beat, so every direction you write " +
    'must be something a body pose or whole-body move can show.',
  'PERFORMANCE, NOT JUST ACTION. Direct the prompt as a tiny scene with a readable thought process. Typical shape (2-5 beats):\n' +
    '- setup or look (optional): the character notices, decides or prepares; the eyes/head lead before the body acts ("looks toward the door", ' +
    '"glances down at the floor");\n' +
    '- the action beat(s): the prompt\'s action(s), in order, staged clearly, with an anticipation when the move is big or energetic;\n' +
    '- reaction or settle: how the character feels about what it just did (a satisfied nod, a slump of relief, a self-conscious glance away, ' +
    'a proud chest-out hold). Fold the simple return to rest into the last beat (returnToRest) unless the settle itself is acting.\n' +
    'Add a setup or reaction beat only when it reveals thought, emotion or character; never add unrelated actions (no extra greetings, pointing ' +
    'or flourishes the prompt does not imply), and keep every explicit detail of the prompt: which hand, counts, speed words, order, constraints. ' +
    'A plain prompt ("Waves with the right hand", "Bows") may need only 1-2 beats; a prompt with subtext or several actions needs more.',
  'SUBTEXT. When the prompt names a feeling, a pretence or a situation ("pretends not to be hurt", "nervously waits", "tired", "sadly"), make ' +
    'it visible in posture, gaze and tempo: e.g. a pretence shows the real feeling first (a flinch, a slump, a look down) and then the cover-up ' +
    '(chest up, a casual shrug, looking away). Nervousness shows as repeated small looks, weight shifts and arms that cannot settle; tiredness ' +
    'as a slumped spine, low head and slow, heavy moves.',
  'DIRECT THE WHOLE BODY. For each beat write a concrete, visualisable direction for every part that should be visibly doing something: ' +
    'say where (height, side, direction), how big and how ("raise the right hand to head height and wave from the elbow 3 times, loose wrist", ' +
    '"round the upper back and let the shoulders drop", "turn the head to look over the left shoulder"). Supporting parts get purposeful ' +
    'business that reveals the character instead of hanging dead: the free hand on the hip, an arm folded across the chest, a lean toward ' +
    'what the character cares about, a weight shift onto one leg, a head tilt of curiosity. Write exactly "hold" only for a part that truly ' +
    'keeps its previous pose. Do not twitch parts for no reason: every direction must serve the action, the emotion or the character. ' +
    'Write directions as movement in plain words (at most 18 words each), never as pose names or snake_case.',
  'GAZE. Every beat says where the character looks (gaze), and the head direction stages it: look at the thing before acting on it, look ' +
    'at the viewer to connect, look away or down to avoid or to think. Change the gaze when the character\'s attention changes.',
  'ANIMATION PRINCIPLES. Anticipation (small/big) before big or energetic moves; a clear lead part that initiates while the rest follows ' +
    '(overlapping action); follow-through and settle in the secondary notes; readable silhouettes (arms clear of the body); natural asymmetry ' +
    '(two hands rarely do exactly the same thing); TIMING CONTRAST: quick reactions and accents against slower settles, holds on the poses ' +
    'that matter and short ones between (do not give every beat the same move and hold time).',
  'Gestures (waves, points, raised arms, bows, salutes) return to rest at the end of their beat (returnToRest true) unless the next beat ' +
    'continues them or the prompt ends on a held pose (sits, crosses arms, poses).',
  'The engine can only stage these body poses, so direct within them (describe the movement in your own words, do not just name poses):',
  poseVocabulary(),
  SCRIPT_TIMING_GUIDE,
  'Times are seconds from the clip start: each beat starts when the previous beat\'s hold ends (allow a short pause only if the action calls for it).',
  'Cast ONE specific character with attitude (character.archetype + 2-4 adjectives): use the personality the user gives; otherwise infer it from the prompt ' +
    '(manner words, emotion, who would do this); with no cue, cast an ordinary adult with a mild, specific attitude (e.g. "relaxed, friendly office worker"), ' +
    'never a theatrical one. Let the character shape every beat: posture, tempo, gesture size and the business of the free parts stay consistent with who they are.',
].join('\n\n');

/**
 * Worked examples (few-shot, round 2): three scripts for prompts that are NOT in the evaluation sets, showing the beat
 * arc, gaze that leads, business for the free parts, subtext and timing contrast in the exact output format.
 */
export const SCRIPT_EXAMPLES: { prompt: string; script: unknown }[] = [
  {
    prompt: 'Reluctantly agrees',
    script: {
      character: { emotion: 'reluctant', energy: 0.35, style: 'teen, slouchy and slow', archetype: 'sulky teenager asked to do chores', adjectives: ['slouchy', 'grudging', 'heavy'] },
      beats: [
        {
          action: 'looks away and sighs', intent: 'really does not want to', emotion: 'annoyed', startS: 0, endS: 1.0, holdS: 0.5,
          body: { head: 'turn the head away to the left, chin dropping', spine: 'sink the chest and round the shoulders in a long sigh', left_arm: 'hold', right_arm: 'hold', legs: 'hold' },
          lead: 'chest', dominantHand: 'none', anticipation: 'none', accent: 'soft', gaze: 'away to the left, at the floor', weightShift: 'onto the left leg', secondary: 'the head drops a beat after the shoulders', returnToRest: false,
        },
        {
          action: 'nods slowly twice', intent: 'gives in, grudgingly', emotion: null, startS: 1.5, endS: 2.4, holdS: 1.2,
          body: { head: 'turn back to the viewer and nod slowly twice, chin low', spine: 'hold', left_arm: 'fold the forearm across the chest', right_arm: 'hold', legs: 'hold' },
          lead: 'head', dominantHand: 'left', anticipation: 'none', accent: 'soft', gaze: 'at the viewer, from under the brow', weightShift: 'none', secondary: 'the folded arm settles late after the nods', returnToRest: false,
        },
        {
          action: 'rolls the eyes up and lets the arms drop', intent: 'makes the protest clear', emotion: null, startS: 3.6, endS: 4.2, holdS: 0.8,
          body: { head: 'tip the head back to look up at the ceiling', spine: 'hold', left_arm: 'let the arm fall heavily to the side', right_arm: 'hold', legs: 'hold' },
          lead: 'head', dominantHand: 'none', anticipation: 'none', accent: 'snappy', gaze: 'up at the ceiling', weightShift: 'none', secondary: 'the dropped arm swings once and settles', returnToRest: true,
        },
      ],
    },
  },
  {
    prompt: 'Calls a dog over',
    script: {
      character: { emotion: 'warm', energy: 0.6, style: 'adult, easy and friendly', archetype: 'friendly dog owner in the park', adjectives: ['warm', 'easygoing', 'playful'] },
      beats: [
        {
          action: 'spots the dog off to the right', intent: 'there it is', emotion: null, startS: 0, endS: 0.6, holdS: 0.4,
          body: { head: 'snap the head to look to the right', spine: 'twist the upper body a little toward the right', left_arm: 'hold', right_arm: 'hold', legs: 'hold' },
          lead: 'head', dominantHand: 'none', anticipation: 'none', accent: 'snappy', gaze: 'off to the right, at the dog', weightShift: 'none', secondary: 'the chest follows the head a moment later', returnToRest: false,
        },
        {
          action: 'crouches and beckons with the right hand', intent: 'come here, buddy', emotion: 'playful', startS: 1.0, endS: 2.1, holdS: 1.8,
          body: { head: 'tilt the head toward the right shoulder, inviting', spine: 'lean forward from the hips toward the dog', left_arm: 'rest the left hand on the hip', right_arm: 'reach the right forearm forward, palm up, and curl it in 3 times', legs: 'bend the knees into a half crouch' },
          lead: 'hips', dominantHand: 'right', anticipation: 'small', accent: 'soft', gaze: 'down at the dog', weightShift: 'forward onto both feet', secondary: 'the beckoning hand bobs loosely at the wrist', returnToRest: false,
        },
        {
          action: 'stands up and claps once, pleased', intent: 'good dog', emotion: 'happy', startS: 3.9, endS: 4.6, holdS: 0.9,
          body: { head: 'bring the head level, looking down at the arriving dog', spine: 'straighten up, chest open', left_arm: 'bring the hand in front of the chest to clap', right_arm: 'bring the hand in front of the chest to clap', legs: 'straighten to standing' },
          lead: 'hips', dominantHand: 'both', anticipation: 'small', accent: 'snappy', gaze: 'down at the dog', weightShift: 'back onto both heels', secondary: 'the hands bounce apart after the clap', returnToRest: true,
        },
      ],
    },
  },
  {
    prompt: 'Walks to the window and looks outside',
    script: {
      character: { emotion: 'curious', energy: 0.45, style: 'adult, calm and attentive', archetype: 'curious neighbour who heard a car', adjectives: ['curious', 'unhurried', 'attentive'] },
      beats: [
        {
          action: 'looks to the left, toward the window', intent: 'was that a car?', emotion: null, startS: 0, endS: 0.7, holdS: 0.3,
          body: { head: 'turn the head to look left', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' },
          lead: 'head', dominantHand: 'none', anticipation: 'none', accent: 'soft', gaze: 'to the left, at the window', weightShift: 'none', secondary: 'none', returnToRest: false,
        },
        {
          action: 'turns a quarter to the left', intent: 'decides to check', emotion: null, startS: 1.0, endS: 2.0, holdS: 0.2,
          body: { head: 'bring the head forward again as the body catches up', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'step around on the spot to turn 90 degrees to the left' },
          lead: 'head', dominantHand: 'none', anticipation: 'none', accent: 'soft', gaze: 'ahead, at the window', weightShift: 'onto the left foot as it turns', secondary: 'none', returnToRest: false,
        },
        {
          action: 'walks about four steps to the window', intent: 'unhurried curiosity', emotion: null, startS: 2.2, endS: 4.6, holdS: 0.2,
          body: { head: 'hold', spine: 'hold', left_arm: 'swing loosely with the walk', right_arm: 'swing loosely with the walk', legs: 'walk about four steps forward at an easy pace' },
          lead: 'hips', dominantHand: 'none', anticipation: 'none', accent: 'soft', gaze: 'ahead, at the window', weightShift: 'none', secondary: 'arms swing opposite the legs', returnToRest: false,
        },
        {
          action: 'leans in and shades the eyes to look out', intent: 'trying to see who it is', emotion: 'curious', startS: 4.8, endS: 5.7, holdS: 1.4,
          body: { head: 'tilt the head, peering', spine: 'lean forward from the waist toward the glass', left_arm: 'hold', right_arm: 'raise the right hand flat to the brow to shade the eyes', legs: 'rise onto the toes' },
          lead: 'chest', dominantHand: 'right', anticipation: 'none', accent: 'soft', gaze: 'out of the window, into the distance', weightShift: 'forward onto the toes', secondary: 'the head settles a moment after the lean', returnToRest: true,
        },
      ],
    },
  },
];

/** Per-part intensities of the worked examples (schema v2), by example then beat. */
const EXAMPLE_INTENSITY: Record<string, number>[][] = [
  [{ head: 0.6, spine: 0.7, left_arm: 0, right_arm: 0 }, { head: 0.5, spine: 0, left_arm: 0.8, right_arm: 0 }, { head: 0.6, spine: 0, left_arm: 1, right_arm: 0 }],
  [{ head: 1, spine: 0.4, left_arm: 0, right_arm: 0 }, { head: 0.5, spine: 0.6, left_arm: 0.8, right_arm: 1 }, { head: 0.3, spine: 0.5, left_arm: 1, right_arm: 1 }],
  [{ head: 0.8, spine: 0, left_arm: 0, right_arm: 0 }, { head: 0.3, spine: 0, left_arm: 0, right_arm: 0 }, { head: 0, spine: 0, left_arm: 0.6, right_arm: 0.6 }, { head: 0.4, spine: 0.6, left_arm: 0, right_arm: 1 }],
];

/** gazeTarget / weight of the worked examples (schema v3), by example then beat. */
const EXAMPLE_HANDOFF: [GazeTarget, WeightShift][][] = [
  [['down', 'left'], ['viewer', 'none'], ['up', 'none']],
  [['object', 'none'], ['object', 'forward'], ['object', 'back']],
  [['away_left', 'none'], ['action_direction', 'left'], ['action_direction', 'none'], ['object', 'forward']],
];

export function scriptExamplesText(withIntensity = false, withHandoff = false): string {
  const shown = (e: (typeof SCRIPT_EXAMPLES)[number], k: number) => {
    if (!withIntensity && !withHandoff) return e.script;
    const sc = e.script as { character: unknown; beats: Record<string, unknown>[] };
    return {
      ...sc,
      beats: sc.beats.map((b, i) => ({
        ...b,
        ...(withIntensity ? { intensity: EXAMPLE_INTENSITY[k][i] } : {}),
        ...(withHandoff ? { gazeTarget: EXAMPLE_HANDOFF[k][i][0], weight: EXAMPLE_HANDOFF[k][i][1] } : {}),
      })),
    };
  };
  return [
    'Worked examples (the level of detail and acting to aim for; they are for other prompts, so do not copy their actions):',
    ...SCRIPT_EXAMPLES.map((e, k) => `Prompt: ${JSON.stringify(e.prompt)}\n${JSON.stringify(shown(e, k))}`),
  ].join('\n\n');
}

/**
 * v3 (round 3): v2 + staging rules learned from R1's Tier 1 failures: leg-pose changes for mere weight shifts made the
 * feet slide or float (stand -> stand_wide / step / tiptoe), and pure "thinking" beats with every part holding were
 * dead on screen. Plain prompts stay short.
 */
export const SCRIPT_STAGING_RULES =
  'STAGING RULES (the engine is literal):\n' +
  '- Legs: write "hold" for the legs unless the action itself needs them (walking, stepping, turning, crouching, kneeling, sitting, jumping, ' +
  'kicking, a wide fighting stance, rising onto the toes to reach or see). A weight shift goes in weightShift (the engine sways the hips over ' +
  'planted feet by itself); changing the leg pose just to shift weight makes the feet slide.\n' +
  '- Every beat must visibly move at least one part to a new pose. A pause, a wait or a "freeze" is the previous beat\'s holdS, not its own beat; ' +
  'a look is a beat only if the head actually turns, drops or tilts.\n' +
  '- Plain, single-action prompts ("Waves with the right hand", "Raises both hands", "Bows", "Walks forward") get 1-2 beats: the action, ' +
  'plus at most one short setup or reaction that changes the head or spine. Keep the action itself the clear star of the clip.\n' +
  '- Whole performance 2-8 s; the prompt\'s main action should take most of it.';

export const SCRIPT_INSTRUCTIONS_V3 = `${SCRIPT_INSTRUCTIONS_V2}\n\n${SCRIPT_STAGING_RULES}`;

// ---------------- normalization ----------------
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
const text = (x: unknown, dflt: string) => {
  const s = typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : '';
  return (s || dflt).slice(0, SCRIPT_TEXT_MAX);
};
const pickEnum = <T extends string>(x: unknown, allowed: readonly T[], dflt: T): T => ((allowed as readonly string[]).includes(String(x)) ? (x as T) : dflt);
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Default move time (s) for a beat with no usable timing: everyday 1.0 s, quicker with energy. */
export function defaultMoveS(energy: number): number {
  return r2(clamp(1.35 - 0.7 * energy, 0.6, 1.6));
}

type RawBeat = Partial<Record<keyof BeatScript, unknown>>;

/** Validate + clamp one raw beat (timing is laid out later by normalizeScript). */
function normalizeBeat(raw: RawBeat, notes: string[], i: number): BeatScript {
  const bodyRaw = (raw.body && typeof raw.body === 'object' ? raw.body : {}) as Record<string, unknown>;
  const body = {} as Record<BodyPart, string>;
  for (const p of BODY_PARTS) {
    const d = text(bodyRaw[p], HOLD_WORD);
    body[p] = isHoldDirection(d) && /^\s*hold\s*\.?\s*$/i.test(d) ? HOLD_WORD : d;
  }
  let dominantHand = pickEnum(raw.dominantHand, HANDS, 'none');
  // The named hand must actually be directed; otherwise use the arm that is.
  const armActive = (side: 'left' | 'right') => !isHoldDirection(body[`${side}_arm`]);
  if ((dominantHand === 'left' || dominantHand === 'right') && !armActive(dominantHand)) {
    const other = dominantHand === 'left' ? 'right' : 'left';
    const fixed = armActive(other) ? other : 'none';
    notes.push(`beat ${i + 1}: dominantHand ${dominantHand} but that arm holds -> ${fixed}`);
    dominantHand = fixed;
  }
  const emotion = typeof raw.emotion === 'string' && raw.emotion.trim() ? raw.emotion.trim().toLowerCase().split(/\s+/)[0] : null;
  // intensity (schema v2): kept for directed parts only, each clamped to [0, 1]
  let intensity: BeatScript['intensity'];
  if (raw.intensity && typeof raw.intensity === 'object') {
    const ri = raw.intensity as Record<string, unknown>;
    for (const p of INTENSITY_KEYS) {
      const v = num(ri[p]);
      if (v === undefined || isHoldDirection(body[p])) continue;
      (intensity ??= {})[p] = r2(clamp(v, 0, 1));
    }
  }
  return {
    action: text(raw.action, 'stands still'),
    intent: text(raw.intent, ''),
    emotion,
    startS: num(raw.startS) ?? NaN,
    endS: num(raw.endS) ?? NaN,
    holdS: num(raw.holdS) ?? NaN,
    body,
    lead: pickEnum(raw.lead, LEAD_PARTS, 'hips'),
    dominantHand,
    anticipation: pickEnum(raw.anticipation, ANTICIPATIONS, 'none'),
    accent: pickEnum(raw.accent, ACCENTS, 'soft'),
    gaze: text(raw.gaze, 'at the viewer'),
    weightShift: text(raw.weightShift, 'none'),
    secondary: text(raw.secondary, 'none'),
    returnToRest: raw.returnToRest === true,
    ...(intensity ? { intensity } : {}),
    ...((GAZE_TARGETS as readonly string[]).includes(String(raw.gazeTarget)) ? { gazeTarget: raw.gazeTarget as GazeTarget } : {}),
    ...((WEIGHT_SHIFTS as readonly string[]).includes(String(raw.weight)) ? { weight: raw.weight as WeightShift } : {}),
  };
}

/**
 * Validate and clamp a raw script: drop empty beats, cap at MAX_BEATS (extras dropped, noted), enums -> defaults,
 * directions trimmed ("" -> "hold"), and timing re-laid out sequentially: move = endS - startS clamped to
 * SCRIPT_MOVE_S (default from energy when missing), hold clamped to SCRIPT_HOLD_S, gaps clamped to SCRIPT_MAX_GAP_S,
 * whole script scaled into SCRIPT_MAX_S. Every change is recorded in notes. Pure.
 */
export function normalizeScript(raw: unknown, prompt = ''): AnimationScript {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { character?: Record<string, unknown>; beats?: unknown };
  const notes: string[] = [];
  const character = normalizeCharacter(r.character ?? {}, notes);
  return normalizeScriptBeats(r, character, clamp(num((r.character ?? {}).energy) ?? 0.5, 0, 1), notes, prompt);
}

/** The script's character, validated and clamped (normalizeScript; ScriptWriter.cast). Pure. */
export function normalizeCharacter(c: Record<string, unknown>, notes: string[] = []): AnimationScript['character'] {
  const energy = clamp(num(c.energy) ?? 0.5, 0, 1);
  if (num(c.energy) !== undefined && num(c.energy) !== energy) notes.push(`energy ${c.energy} -> ${energy}`);
  const character: AnimationScript['character'] = {
    emotion: typeof c.emotion === 'string' && c.emotion.trim() ? c.emotion.trim().toLowerCase().split(/\s+/)[0] : 'neutral',
    energy: r2(energy),
    style: text(c.style, 'adult, natural'),
  };
  // personality pass: kept only when the writer gave them (older scripts normalize exactly as before)
  if (typeof c.archetype === 'string' && c.archetype.trim()) character.archetype = text(c.archetype, '').slice(0, 60);
  if (Array.isArray(c.adjectives)) {
    const adj = c.adjectives.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().toLowerCase().slice(0, 24)).slice(0, 4);
    if (adj.length) character.adjectives = adj;
  }
  return character;
}

function normalizeScriptBeats(r: { beats?: unknown }, character: AnimationScript['character'], energy: number, notes: string[], prompt: string): AnimationScript {
  let rawBeats = (Array.isArray(r.beats) ? r.beats : []).filter((b): b is RawBeat => !!b && typeof b === 'object' && typeof (b as RawBeat).action === 'string' && !!String((b as RawBeat).action).trim());
  if (rawBeats.length > SCRIPT_MAX_BEATS) {
    notes.push(`${rawBeats.length} beats -> ${SCRIPT_MAX_BEATS} (dropped: ${rawBeats.slice(SCRIPT_MAX_BEATS).map((b) => String(b.action)).join('; ')})`);
    rawBeats = rawBeats.slice(0, SCRIPT_MAX_BEATS);
  }
  if (!rawBeats.length) {
    notes.push('no beats: using the prompt as one beat');
    rawBeats = [{ action: prompt.trim() || 'stands still' }];
  }
  const beats = rawBeats.map((b, i) => normalizeBeat(b, notes, i));

  // timing: sequential layout
  let t = 0;
  let prevStart = -Infinity;
  beats.forEach((b, i) => {
    const s0 = b.startS, e0 = b.endS, h0 = b.holdS;
    let move = e0 - s0;
    if (!Number.isFinite(move) || move <= 0) {
      move = defaultMoveS(energy);
      notes.push(`beat ${i + 1}: no usable move time (startS ${s0}, endS ${e0}) -> ${move} s`);
    } else if (move < SCRIPT_MOVE_S[0] || move > SCRIPT_MOVE_S[1]) {
      const m = clamp(move, ...SCRIPT_MOVE_S);
      notes.push(`beat ${i + 1}: move ${r2(move)} s -> ${m} s`);
      move = m;
    }
    let hold = Number.isFinite(h0) ? h0 : 0.6;
    if (hold < SCRIPT_HOLD_S[0] || hold > SCRIPT_HOLD_S[1] || !Number.isFinite(h0)) {
      const h = clamp(hold, ...SCRIPT_HOLD_S);
      notes.push(`beat ${i + 1}: hold ${Number.isFinite(h0) ? r2(h0) : 'missing'} s -> ${h} s`);
      hold = h;
    }
    const gap = Number.isFinite(s0) && s0 > prevStart ? clamp(s0 - t, 0, SCRIPT_MAX_GAP_S) : 0;
    if (Number.isFinite(s0) && Math.abs(s0 - (t + gap)) > 0.05) notes.push(`beat ${i + 1}: startS ${r2(s0)} -> ${r2(t + gap)}`);
    prevStart = Number.isFinite(s0) ? s0 : prevStart;
    b.startS = r2(t + gap);
    b.endS = r2(b.startS + move);
    b.holdS = r2(hold);
    t = b.endS + b.holdS;
  });
  if (t > SCRIPT_MAX_S) {
    const k = SCRIPT_MAX_S / t;
    notes.push(`total ${r2(t)} s -> ${SCRIPT_MAX_S} s (x${r2(k)})`);
    let u = 0; // new timeline
    let old = 0; // old timeline: end of the previous beat's hold
    for (const b of beats) {
      const gap = (b.startS - old) * k, move = Math.max(SCRIPT_MOVE_S[0], (b.endS - b.startS) * k), hold = b.holdS * k;
      old = b.endS + b.holdS;
      b.startS = r2(u + gap);
      b.endS = r2(b.startS + move);
      b.holdS = r2(hold);
      u = b.endS + b.holdS;
    }
  }
  return { character, beats, ...(notes.length ? { notes } : {}) };
}

/** Move and hold seconds of a script beat. */
export function beatSeconds(b: Pick<BeatScript, 'startS' | 'endS' | 'holdS'>): { moveS: number; holdS: number } {
  return { moveS: r2(Math.max(0, b.endS - b.startS)), holdS: r2(Math.max(0, b.holdS)) };
}

/** Beat-level emotion for the Beat (phrase path field): the beat's own, else the character's unless neutral/calm-ish. */
export function beatEmotion(script: AnimationScript, b: BeatScript): string | undefined {
  if (b.emotion) return b.emotion;
  const e = script.character.emotion;
  return e && !/^(neutral|none|calm|normal)$/.test(e) ? e : undefined;
}

/** AnimationScript -> BeatPlan (beats[i] = script.beats[i]; phrase = action). */
export function scriptToPlan(script: AnimationScript, prompt: string, meta: { latencyMs: number; costUsd?: number }): BeatPlan {
  const beats: Beat[] = script.beats.map((b, index) => {
    const emotion = beatEmotion(script, b);
    return emotion ? { index, phrase: b.action, emotion } : { index, phrase: b.action };
  });
  return { prompt, beats, source: 'llm', latencyMs: meta.latencyMs, ...(meta.costUsd !== undefined ? { costUsd: meta.costUsd } : {}), script };
}

/** Compact one-line-per-beat text of a script (decision-model state, logs). */
export function formatScript(script: AnimationScript): string {
  const c = script.character;
  const lines = [`Character: ${c.archetype ? `${c.archetype}${c.adjectives?.length ? ` (${c.adjectives.join(', ')})` : ''}; ` : ''}${c.emotion}, energy ${c.energy.toFixed(2)}, ${c.style}.`];
  script.beats.forEach((b, i) => {
    const { moveS, holdS } = beatSeconds(b);
    lines.push(
      `Beat ${i + 1} "${b.action}" (${b.intent || 'no subtext'}${b.emotion ? `; ${b.emotion}` : ''}) ${b.startS.toFixed(2)}-${b.endS.toFixed(2)} s, move ${moveS} s, hold ${holdS} s; ` +
        `lead ${b.lead}; hand ${b.dominantHand}; anticipation ${b.anticipation}; accent ${b.accent}; return to rest ${b.returnToRest ? 'yes' : 'no'}.`,
      `  head: ${b.body.head} | spine: ${b.body.spine} | left arm: ${b.body.left_arm} | right arm: ${b.body.right_arm} | legs: ${b.body.legs}`,
      `  gaze: ${b.gaze}; weight: ${b.weightShift}; secondary: ${b.secondary}`,
      ...(b.gazeTarget || b.weight ? [`  gaze target: ${b.gazeTarget ?? '-'}; weight: ${b.weight ?? '-'}`] : []),
      ...(b.intensity && Object.keys(b.intensity).length ? [`  intensity (0-1): ${Object.entries(b.intensity).map(([p, v]) => `${p.replace('_', ' ')} ${v}`).join(', ')}`] : []),
    );
  });
  return lines.join('\n');
}

// ---------------- writer ----------------
/**
 * Writer configuration (docs/script-iterations.md). The modes are presets; the harness (scripts/script-iterate.ts)
 * varies one field at a time.
 */
export interface ScriptVariant {
  /** Developer prompt version: 'v1' = the original terse writer, 'v2' = performance-directing writer (round 1). */
  instructions: 'v1' | 'v2' | 'v3';
  /** Append worked example scripts (few-shot). */
  examples: boolean;
  /** Output schema: 'v1' = original, 'v2' = + per-part intensity (pose amplitude; round 4, reverted), 'v3' = v1 + gazeTarget / weight enums. */
  schema: 'v1' | 'v2' | 'v3';
  /** Draft -> self-critique -> revised script (a second writer call). */
  revise: boolean;
  /** Reasoning effort of the writer call(s). */
  reasoningEffort: ReasoningEffort;
  /** Writer model; undefined = env SCRIPT_MODEL, else the default LLM (gpt-5.5). An explicit ScriptWriterOptions.model wins. */
  model?: string;
  /** Beat-count guidance appended to the instructions (docs/pipeline.md sweep; absent = the writer's own judgement). */
  beats?: 'fewer' | 'more';
}
export type ScriptMode = 'fast' | 'quality';
/**
 * Measured presets (docs/script-iterations.md). Both use the round-3 prompt (v3: performance directing + staging
 * rules) with the worked examples. 'fast' (live default) writes with gpt-6-luna at reasoning 'low' (writer P50 2.1 s,
 * end to end 3.3 s sequential); vs the original writer its clips won the pairwise "more expressive and appealing while
 * natural" vote 16-4 (15 ties). 'quality' writes with gpt-6.3-astra at reasoning 'low' (writer P50 7.3 s, end to end
 * 10.8 s): 24-3 (8 ties) vs the original, 25-3 vs gpt-5.5 with the same prompt, at a small cost in the rubric judges
 * and realism. The revise pass, the intensity schema and reasoning 'low' on gpt-5.5 were measured and not kept.
 */
export const SCRIPT_MODES: Record<ScriptMode, ScriptVariant> = {
  fast: { instructions: 'v3', examples: true, schema: 'v1', revise: false, reasoningEffort: 'low', model: 'gpt-6-luna' },
  quality: { instructions: 'v3', examples: true, schema: 'v1', revise: false, reasoningEffort: 'low', model: 'gpt-6.3-astra' },
};
/** The original writer (round 0), for A/B runs: --variant instructions=v1,examples=false,model=gpt-5.5. */
export const SCRIPT_VARIANT_V1: ScriptVariant = { instructions: 'v1', examples: false, schema: 'v1', revise: false, reasoningEffort: 'none', model: 'gpt-5.5' };
export const SCRIPT_MODE_NAMES = Object.keys(SCRIPT_MODES) as ScriptMode[];

/** The developer prompt for a variant. */
/** Extra instructions for schema v3 (structured gaze / weight + varied holds). */
export const SCRIPT_HANDOFF_NOTE =
  'GAZE TARGET AND WEIGHT. For every beat also pick gazeTarget (where the eyes aim: viewer, active_hand, action_direction, down, away_left, ' +
  'away_right, up, object) and weight (none, left, right, forward, back), consistent with gaze, weightShift and the head direction. Change ' +
  'the gaze target when attention changes; the eyes lead the action (look at the target in the beat before or at the start of the move). ' +
  'HOLDS: vary holdS with meaning: a quick 0.2-0.4 s beat between linked moves, 0.6-1.2 s to let a pose read, 1.5 s or more only for a ' +
  'reaction or the final pose that the moment is about. Never give every beat the same hold.';

/** Extra instructions for schema v2 (per-part intensity). */
export const SCRIPT_INTENSITY_NOTE =
  'INTENSITY. For every beat also give intensity per part (head, spine, left_arm, right_arm), 0-1: how far that part goes toward the ' +
  'pose you describe. The engine plays exactly that fraction of the pose, so a "slight" tilt or a "small" lean is 0.25-0.4, a clear but ' +
  'relaxed gesture 0.6-0.8, a full emphatic one 1. Match the words of the direction and the character (a shy or tired character stays ' +
  'smaller, a showy one goes full). Repeating gestures (wave, nod, head shake, beckon) are always played in full. Use 0 for parts that hold. ' +
  'Legs are always staged in full.';

/**
 * The writer is told the repeating vocabulary poses repeat (env HUMANOID_WRITE_REPEAT=0: the old line, which said a
 * foot tap, a bounce and a sway have no repeating pose and must alternate two poses over beats, written before the
 * vocabulary pass added them: the held-out tap scripts alternated tap / plant-the-foot beats). docs/gen-bench.md "Held poses".
 */
export const writeRepeatOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_WRITE_REPEAT !== '0';
/**
 * Two-legged animals stay on their feet: OFF by default (env HUMANOID_WRITE_BIPED=1 says it). After "a four-legged animal
 * goes down on all fours" the writer put dinosaurs and ducks on the hands and knees; the line fixed those (triage sets)
 * but kept the elephant upright too (heldout4: all fours in 0 of 6 runs with it, 5 of 6 without), so it stays opt-in.
 * docs/gen-bench.md "Held poses".
 */
export const writeBipedOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_WRITE_BIPED === '1';
/**
 * Motion coverage (docs/gen-bench.md "Motion coverage"): generic clips were one pose held for seconds (a "dance" that
 * is one side bend held 3 s, a story told with one static gesture, foot taps staged as a still tiptoe), ended on a rest
 * or a sit that is half the clip, or acted "like a cat" for one beat and then as a person. The engine holds a
 * non-repeating pose perfectly still, so the writer is told to keep the prompt's action moving through the clip.
 * Appended to the generic writer's instructions (ScriptWriter.write) when scriptMotionOn(); anchored writes, the
 * repair and the reviser are unchanged. HUMANOID_SCRIPT_MOTION=0 restores the old instructions (read at call time).
 */
export function scriptMotionNote(): string {
  return 'MOTION COVERAGE (the viewer must see the prompt acted out from start to end; the engine freezes a held pose completely):\n' +
  '- An ongoing or repeated activity (dancing, celebrating, telling a story, tapping, fidgeting, looking around, searching, stalking, shivering, ' +
  'acting like / pretending to be someone or something) is never one pose held. Stage it as 3-5 short beats that each change to a clearly different pose ' +
  '(alternate sides, up and down, open and closed, left hand then right hand), holdS 0.2-0.6 s each, or with a repeating move ' +
  '(wave, nod, head shake, beckon, scratch, march in place) given a count. ' +
  (writeRepeatOn() && poseVocabOn()
    ? 'A foot tap, a knee bounce, a sway, shaking the hands out and flapping are repeating poses: the beat that does one keeps it going through its hold, and the next beat changes something else (do not follow it with a beat that only stands still or plants the foot). A repeated move with no repeating pose (a stomp) is staged as consecutive beats that alternate its two poses. '
    : 'A repeated move the vocabulary has no repeating pose for (a foot tap, a bounce, a sway, a stomp) is staged as consecutive beats that alternate its two poses. ') +
  'This overrides the 1-2 beat rule: such prompts get 4-6 beats and last about 4-7 s.\n' +
  '- holdS: at most 1 s for a pose that does not repeat, except one final pose (at most 1.2 s) or a freeze the prompt itself asks for. ' +
  'Fill longer moments with the next change instead of a longer hold.\n' +
  '- The prompt\'s action fills the clip: a setup or look beat is short (under 1 s), and there is no separate beat that only relaxes, settles, sits ' +
  'down or stands back to neutral at the end (use returnToRest on the last beat instead) unless the prompt asks for it.\n' +
  '- "Act like / pretend to be / move like" someone or something: give the character that body\'s posture and way of moving in EVERY beat ' +
  '(how low, how the spine, arms and head are carried) and act out two or three of its typical behaviours in that posture; do not drop back to a ' +
  'plain human stance part-way.' + (poseVocabOn() ? ' A four-legged animal (cat, dog, horse grazing) goes down on all fours: on the hands and knees, crawling to move.' : '') +
  (poseVocabOn() && writeBipedOn() ? ' A two-legged animal (a bird such as a chicken, duck or penguin, a dinosaur, a kangaroo, an ape walking upright) stays on its feet, crouched or upright, its arms as the wings or small forelimbs: never on all fours.' : '') + '\n' +
  '- Travel ("run away", "leave", "go to", "chase", "cross the room"): the travel is the main action, with enough steps to read (4-8). One beat can turn OR travel, never both: to go away from ' +
  'the viewer, one beat turns around (180) and the NEXT beat walks or runs forward ("turns and runs off" as one beat stages only one of them); end facing the direction travelled, still on the way, and do not turn back to ' +
  'the viewer unless the prompt asks. In a walking or running beat write "hold" for an arm that only swings with the steps (the engine swings it); ' +
  'direct an arm only for a gesture made while moving.';
}
/** The motion-coverage note as the module loaded it (the switches as they were then). */
export const SCRIPT_MOTION_NOTE = scriptMotionNote();

/**
 * Recognition plan (docs/gen-bench.md "Prompt critic"): before the generic script is written, one short call lists the
 * body cues a viewer needs to see to name the prompt (the iconic way people act it out); the writer is then asked to
 * stage each at a readable size. HUMANOID_SCRIPT_CUES=1 turns it on (read at call time; default off).
 */
export const scriptCuesOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SCRIPT_CUES === '1';
export const CUES_INSTRUCTIONS = [
  'You plan a short character animation of a faceless wooden mannequin (no face, fingers or props; only posture, gestures, steps and timing).',
  'For the prompt, list the 2-4 body cues a viewer must SEE to name the prompt without being told: the iconic, widely recognised way people act it out, in the order they would happen.',
  'Each cue names the body part(s), the shape and how big (e.g. "both arms thrown straight overhead", "hunched forward, hands up by the chest like paws"). Also name one thing to avoid that would read as something else.',
].join('\n');
const CUES_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { cues: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'string' } }, avoid: { type: 'string' } },
  required: ['cues', 'avoid'],
};
/** The writer's user-message line for the planned cues. Pure. */
export function cuesNote(c: { cues: string[]; avoid?: string }): string {
  return c.cues.length ? `\nA viewer must see these cues to recognise the prompt; stage each one clearly, at a readable size, in some beat: ${c.cues.map((x, i) => `(${i + 1}) ${x}`).join('; ')}.${c.avoid ? ` Avoid: ${c.avoid}.` : ''}` : '';
}

export const scriptMotionOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SCRIPT_MOTION !== '0';

/** Beat-count guidance (ScriptVariant.beats), an eval knob (docs/pipeline.md). */
export const SCRIPT_BEATS_NOTE: Record<'fewer' | 'more', string> = {
  fewer: 'BEAT COUNT. Use as few beats as the prompt allows (one beat per distinct action; merge setup and settle into the action beats). Give each beat time to read.',
  more: 'BEAT COUNT. Break the performance into more, shorter beats: a setup or anticipation beat, the action itself in its phases, and a reaction or settle beat (up to 6).',
};

/**
 * Iconic reading (docs/gen-bench.md "Iconic actions"): the writer staged the technically specific variant of an action
 * (a karate chop as a diagonal knife-hand strike from the ear to the opposite hip, faithful to its card) where a viewer
 * pictures the everyday one (the hand straight down in front of the body). The writer is told to stage the version a
 * typical viewer pictures and to give a stroke's path in viewer-frame directions with its end height. Appended to the
 * v2 / v3 instructions (so the generic and anchored writes, the repair and the reviser all get it) when iconicScriptOn()
 * (HUMANOID_ICONIC_SCRIPT=0 turns it off, =full sends both bullets; read at call time).
 */
export const iconicScriptOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_ICONIC_SCRIPT !== '0';
export const ICONIC_SCRIPT_NOTE =
  'ICONIC READING (what the viewer pictures):\n' +
  '- Stage the version of the action a typical viewer pictures when they hear the prompt: the everyday way people act it out or mime it, ' +
  'as in films and cartoons. Do not swap in a specialist\'s technical variant (a martial-arts form, a sport or dance technique, a drill) unless ' +
  'the prompt asks for technique or names a style. The character, emotion and manner still shape HOW it is done (size, tempo, posture, attitude), not WHICH movement it is.\n' +
  '- A stroke (a strike, chop, punch, swing, swat, throw, slam, stomp, push): say where the hand or foot starts, the path in plain directions ' +
  'as the viewer sees them (straight down in front of the body, straight forward toward the viewer, out to the side, up overhead) and where it ' +
  'stops, with the end height (head, chest, waist, hip, knee, floor). A downward hand stroke starts high, at or above the head, and comes straight down ' +
  'in front of the body unless the prompt says otherwise. Do not route a stroke across the body or on a diagonal, and do not twist the trunk far into it, unless that is how the action ' +
  'is commonly pictured.';
/**
 * The note sent: by default the stroke bullet alone ("STROKES"); HUMANOID_ICONIC_SCRIPT=full adds the general "stage what
 * the viewer pictures" bullet in front of it (fresh generations: the full note cost quality on the confirm set, the stroke
 * bullet alone did not, and it still brought every karate chop straight down in front; docs/gen-bench.md "Iconic actions").
 */
export const iconicScriptNote = (): string => {
  const v = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_ICONIC_SCRIPT;
  return v === 'full' ? ICONIC_SCRIPT_NOTE : 'STROKES (what the viewer pictures):\n' + ICONIC_SCRIPT_NOTE.slice(ICONIC_SCRIPT_NOTE.indexOf('- A stroke'));
};

export function scriptInstructions(v: Pick<ScriptVariant, 'instructions' | 'examples'> & Partial<Pick<ScriptVariant, 'schema' | 'beats'>>): string {
  const base = v.instructions === 'v3' ? SCRIPT_INSTRUCTIONS_V3 : v.instructions === 'v2' ? SCRIPT_INSTRUCTIONS_V2 : SCRIPT_INSTRUCTIONS;
  const intensity = v.schema === 'v2';
  return [base, ...(intensity ? [SCRIPT_INTENSITY_NOTE] : []), ...(v.schema === 'v3' ? [SCRIPT_HANDOFF_NOTE] : []), ...(v.examples ? [scriptExamplesText(intensity, v.schema === 'v3')] : []), ...(v.beats ? [SCRIPT_BEATS_NOTE[v.beats]] : []), ...(v.instructions !== 'v1' && iconicScriptOn() ? [iconicScriptNote()] : [])].join('\n\n');
}

export interface ScriptWriterOptions extends ResponsesOptions {
  /** Preset; default 'fast' (the live demo default). */
  mode?: ScriptMode;
  /** Field overrides on top of the mode's preset (experiments). */
  variant?: Partial<ScriptVariant>;
  /** Reasoning effort; overrides the variant's (see docs/quality/history.md "script": low adds latency for no gold gain). */
  reasoningEffort?: ReasoningEffort;
}

export interface ScriptCallStats { latencyMs: number; costUsd: number; inputTokens?: number; outputTokens?: number; reasoningTokens?: number; model?: string }

/** One beat to repair and why (System 1 validation / confidence). */
export interface RepairRequest { beatIndex: number; reasons: string[] }

/** Revise pass (variant.revise): the writer reviews its own draft and rewrites it. */
export const REVISE_NOTE = [
  'You are now REVISING a draft script you wrote for this prompt. First list its most important problems (critique), then return the full improved script.',
  'Check, in order: (1) fidelity: the prompt\'s actions in order with every explicit detail (hand, count, manner), and nothing unrelated added; ' +
    '(2) a readable thought process: does the head/gaze lead, is there a setup or reaction where it reveals feeling, does every beat earn its place; ' +
    '(3) subtext and character visible in posture, tempo and the business of the free parts in EVERY beat; ' +
    '(4) concrete directions (where, how big, how) for every part that moves, and no twitching parts for no reason; ' +
    '(5) animation principles: anticipation before big moves, lead part and overlap, follow-through, timing contrast between beats; ' +
    '(6) stageability: each direction maps to one available body pose or whole-body move (no fingers, face, props or contact).',
  'Keep what already works; change only what improves the performance.',
].join('\n');

const REPAIR_NOTE =
  'You are revising an existing acting script. The decision model that maps directions onto the pose vocabulary flagged some beats. ' +
  'Rewrite ONLY the listed beats so they are physically stageable by one character with the available poses and faithful to the prompt; ' +
  'keep their place in the sequence and keep the other beats in mind for continuity. Keep the timing fields consistent with the neighbouring beats.';

function usageStats(r: { latencyMs: number; costUsd: number; inputTokens?: number; model?: string; usage?: unknown }): ScriptCallStats {
  const u = (r.usage ?? {}) as { output_tokens?: number; output_tokens_details?: { reasoning_tokens?: number } };
  return {
    latencyMs: r.latencyMs,
    costUsd: r.costUsd,
    ...(r.inputTokens !== undefined ? { inputTokens: r.inputTokens } : {}),
    ...(u.output_tokens !== undefined ? { outputTokens: u.output_tokens } : {}),
    ...(u.output_tokens_details?.reasoning_tokens !== undefined ? { reasoningTokens: u.output_tokens_details.reasoning_tokens } : {}),
    ...(r.model ? { model: r.model } : {}),
  };
}

/**
 * Signature-move anchoring (docs/anchor.md): appended to the writer's instructions when the prompt names a known move.
 * The failure it targets: the writer misdescribed the move (Gangnam's horse-riding step, YMCA letters as crossed
 * arms) and every later check verified against that wrong script.
 */
export const ANCHOR_NOTE_V1 = [
  'SIGNATURE MOVE. The prompt names a well-known move, and a MOVE CARD for it is given with the prompt: it is the ground truth for what the real ' +
    'move looks like. Viewers will compare your animation with the real thing, so stage the card faithfully instead of inventing your own version.',
  '- Beats follow the card\'s key poses in its sequence order. Each beat that stages a key pose sets cardKey to that pose id. At most one short ' +
    'setup or settle beat (cardKey "none"), only if it helps; the move itself takes most of the clip. Repeat a key pose as another beat when the ' +
    'sequence repeats it and there is room (at most 6 beats).',
  '- Directions: for every part the key pose uses, translate the card\'s per-part geometry into your direction for that part and KEEP its precise ' +
    'shape (which arm, how high, which direction, elbow bend, crossing, where the hands are relative to the head, chest or hips). Never write ' +
    '"hold" for a part the key pose uses, and never soften the shape ("slightly", "a little"). The engine reads a direction that starts with ' +
    '"stay", "keep", "remain" or "hold" as "not involved", so start every used part\'s direction with an action verb (lean, bend, cross, raise, sink).',
  '- Rhythm: a back-and-forth alternation listed under Cycles is ONE beat: its directions describe phase A, cardKey = A, cardCycle = B, and ' +
    'holdS = count x period in seconds (the engine repeats A <-> B by itself). Every other beat has cardCycle "none".',
  '- Footwork goes in the legs direction (hops, steps, knee bend, stance). Keep every defining feature visible and avoid the common mistakes.',
  '- The character, gaze and timing notes still apply, but never at the cost of the move\'s shape.',
].join('\n');

/**
 * HUMANOID_ANCHOR_WRITE=0 restores the anchored write and validation as they were before 2026-12-25 (docs/gen-bench.md
 * "Anchored write"): ANCHOR_NOTE_V1, the prompt before the card, no held-part fix, the model's order question.
 * Read at call time.
 */
export const anchorWriteOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_ANCHOR_WRITE !== '0';

/**
 * The anchored writer's note, saying what the card validation (anchor.ts mapValidation) checks: compound prompts (the
 * move plus other actions), the card order over the beats that stage key poses, a cycle beat per alternation, and the
 * direction verbs the engine reads as "hold". Static, so it stays in the cached prefix after the writer's instructions.
 */
export const ANCHOR_NOTE_V2 = [
  'SIGNATURE MOVE. The prompt names a well-known move, and a MOVE CARD for it is given with the prompt: it is the ground truth for what the real ' +
    'move looks like. Viewers will compare your animation with the real thing, so stage the card faithfully instead of inventing your own version.',
  '- The move is a block of consecutive beats, each staging a key pose (cardKey = its id), in the card\'s sequence order. EVERY key pose of the ' +
    'sequence is staged by some beat (as its cardKey, or as the cardCycle of a cycle beat). Repeat a key pose or an alternation as another beat ' +
    'when the sequence repeats it and there is room (at most 6 beats in all); when the beats run short, drop repeats, never a key pose.',
  '- Beats that stage no key pose have cardKey "none". If the prompt asks for something besides the move ("do the robot then bow", "wave, then ' +
    'do the YMCA"), each of those actions is its own "none" beat BEFORE or AFTER the move block, in the prompt\'s order, never between the move\'s ' +
    'beats. When the prompt asks only for the move, every beat stages a key pose: no setup, preparation or settle beats. Never add actions ' +
    'the prompt does not ask for.',
  '- Rhythm: every back-and-forth alternation listed under Cycles is ONE beat: its directions describe phase A, cardKey = A, cardCycle = B, and ' +
    'holdS = count x period in seconds (the engine repeats A <-> B by itself). Such a beat covers both A and B of the sequence. Every other beat ' +
    'has cardCycle "none".',
  '- Directions: for every part the key pose uses, translate the card\'s per-part geometry into your direction for that part and KEEP its precise ' +
    'shape (which arm, how high, which direction, elbow bend, crossing, where the hands are relative to the head, chest or hips). Never soften ' +
    'the shape ("slightly", "a little"). The engine reads a direction that starts with "hold", "keep", "stay", "remain", "still", "relaxed" or ' +
    '"unchanged" as "this part is not involved", so start every used part\'s direction with an action verb, even when the shape is a steady ' +
    'upright one: "set the torso upright and rigid", never "keep the torso upright" or "hold a wide squat".',
  '- Legs: when the key pose\'s legs are an ordinary stance (feet planted or hip-width apart, knees straight, soft or bent less than about 30 ' +
    'degrees, weight centered or shifted), write exactly "hold" for the legs: the engine keeps the character standing. Never write a small knee ' +
    'bend ("bend the knees 15 degrees", "knees slightly bent"): the engine stages it as a crouch. Describe the legs only when they clearly act ' +
    '(a deep squat or straddle, a lunge, a hop, a step, a lifted foot, a kick).',
  '- Footwork goes in the legs direction (hops, steps, knee bend, stance). Avoid the common mistakes. Before you answer, read your move beats ' +
    'against each defining feature: an animator reading only your words must see it. Where a feature is not a shape (joints moving in ' +
    'isolation, sudden stops, the head turning on its own while the shoulders stay put), say it in that part\'s direction.',
  '- The character, gaze and timing notes still apply, but never at the cost of the move\'s shape.',
].join('\n');
/** The anchored writer's note in use (V2; V1 with HUMANOID_ANCHOR_WRITE=0). */
export const anchorNote = (): string => (anchorWriteOn() ? ANCHOR_NOTE_V2 : ANCHOR_NOTE_V1);
/** @deprecated name kept for imports: the V1 note. Use anchorNote(). */
export const ANCHOR_NOTE = ANCHOR_NOTE_V1;

/**
 * A card legs text that is an ordinary stance (feet planted / apart, knees straight, soft or bent under 30 degrees,
 * weight centered or shifted): the writer is told to write "hold" for it (a small written knee bend is staged as a
 * crouch), so the card validation accepts a held direction there. Pure.
 */
export function ordinaryStance(text: string | undefined): boolean {
  if (!text) return true;
  const t = text.replace(/\(([^)]*\bno step\b[^)]*)\)/gi, '');
  if (/\b(squat\w*|straddl\w*|lung\w*|hop\w*|jump\w*|steps?\b|stepp\w*|lift\w*|raised?|kick\w*|kneel\w*|cross\w*|deep\w*|low\b|lower\w*|tiptoe\w*|heels? (high|raised|lifted|up)|behind\b|extend\w*|pivot\w*|swivel\w*|slid\w*|bounc\w*|gallop\w*|march\w*|stomp\w*|split\w*|airborne|seated|sit\w*|one foot|off the (floor|ground))/i.test(t)) return false;
  const deg = [...t.matchAll(/(\d+)\s*(?:°|deg)/gi)].map((m) => Number(m[1]));
  return deg.every((d) => d < 30);
}

/** A card part text that leaves the part as it is (the validator does not ask a direction for it). */
export const CARD_IDLE_PART_RE = /^(neutral|standing|relaxed\b|feet planted|fac(ing|es?) forward)/i;
const LEAD_HOLD_RE = /^(\s*)(keeps?|keeping|holds?|holding|stays?|staying|remains?|remaining)\s+(?=\S+\s+\S)/i;
/**
 * A used part's direction that starts with a hold verb but describes a shape ("keep the torso rigid and upright,
 * rotating the shoulders", "hold a wide low straddle"): the engine reads it as "not involved", the card validation
 * flags it and the writer used to be called a second time for it. The verb is replaced (keep / hold -> set; stay /
 * remain -> stand for the torso and legs, set otherwise), the shape words are kept. Undefined = no change. Pure.
 */
export function activateHeldDirection(part: BodyPart, text: string | undefined): string | undefined {
  if (!text) return undefined;
  const m = LEAD_HOLD_RE.exec(text);
  if (!m) return undefined;
  const v = m[2].toLowerCase();
  const verb = /^(keep|hold)/.test(v) ? 'set' : part === 'spine' || part === 'legs' ? 'stand' : 'set';
  const out = m[1] + verb + ' ' + text.slice(m[0].length);
  return isHoldDirection(out) ? undefined : out;
}

/**
 * Anchored beats: a direction for a part the beat's key pose (or its cycle's other phase) uses that starts with a hold
 * verb is rewritten by activateHeldDirection. Returns the script (a copy when changed) and the edits. Pure.
 */
export function activateKeyParts(card: MoveCard, script: AnimationScript, beats: BeatAnchor[]): { script: AnimationScript; fixed: { beat: number; part: BodyPart }[] } {
  const fixed: { beat: number; part: BodyPart }[] = [];
  const out = script.beats.map((b, i) => {
    const ba = beats[i];
    const keys = [ba?.key, ba?.cycle].map((id) => card.keyPoses.find((k) => k.id === id)).filter((k): k is NonNullable<typeof k> => !!k);
    if (!keys.length) return b;
    let body = b.body;
    for (const part of BODY_PARTS) {
      if (!keys.some((k) => !CARD_IDLE_PART_RE.test(k.body[part] ?? '') && !(part === 'legs' && ordinaryStance(k.body.legs)))) continue;
      const t = activateHeldDirection(part, body[part]);
      if (t === undefined) continue;
      body = { ...body, [part]: t };
      fixed.push({ beat: i, part });
    }
    return body === b.body ? b : { ...b, body };
  });
  return { script: fixed.length ? { ...script, beats: out } : script, fixed };
}

/** Script schema with per-beat cardKey / cardCycle enums over the card's key poses. Pure. */
export function anchoredScriptSchema(variant: Pick<ScriptVariant, 'schema'>, card: MoveCard): Record<string, unknown> {
  const base = (variant.schema === 'v3' ? SCRIPT_SCHEMA_V3 : variant.schema === 'v2' ? SCRIPT_SCHEMA_V2 : SCRIPT_SCHEMA) as unknown as { properties: { character: unknown; beats: { items: { properties: Record<string, unknown>; required: readonly string[] } } & Record<string, unknown> } } & Record<string, unknown>;
  const keys = [...card.keyPoses.map((k) => k.id), 'none'];
  const items = base.properties.beats.items;
  return {
    ...base,
    properties: {
      ...base.properties,
      beats: {
        ...base.properties.beats,
        items: {
          ...items,
          properties: {
            ...items.properties,
            cardKey: { type: 'string', enum: keys, description: 'The move card key pose this beat stages ("none" for a setup / settle beat).' },
            cardCycle: { type: 'string', enum: keys, description: 'Rhythmic beat: the key pose it alternates with (phase B); else "none".' },
          },
          required: [...items.required, 'cardKey', 'cardCycle'],
        },
      },
    },
  };
}

/**
 * A note after the prompt for words the writer misreads. A bare "saw a piece of wood" has no subject, and the writer
 * read "saw" as the past tense of "see" ("notices a piece of wood on the floor", audit 1224): when the words are the
 * imperative cutting verb (prep.ts sawVerbOf: "saw" at the start before wood / a plank / a board / a log / "in half",
 * "sawing ...", a handsaw named), the writer is told so. Empty otherwise (and with HUMANOID_SAW=0), so other prompts'
 * calls are unchanged.
 */
export function promptNote(prompt: string): string {
  return PREP_STAGING.saw && sawVerbOf(prompt) ? '\nNote: "saw" here is the verb: cutting wood with a handsaw (push-pull strokes), not the past tense of "see".' : '';
}

/** ScriptWriter.cast's instructions: the writer's casting rule, for the character alone. */
export const CAST_INSTRUCTIONS = [
  'You cast the character of a short 3D character animation of the user\'s prompt; a fixed routine performs the action. Return the character only.',
  'Cast ONE specific character with attitude (character.archetype + 2-4 adjectives): use the personality the user gives; otherwise infer it from the prompt ' +
    '(manner words, emotion, who would do this); with no cue, cast an ordinary adult with a mild, specific attitude (e.g. "relaxed, friendly office worker"), ' +
    'never a theatrical one. The engine turns the character into posture, gesture size, timing and small mannerisms.',
  'energy: 0 = exhausted / very slow, 0.5 = everyday, 1 = explosive; match how this person would perform this action.',
].join('\n\n');

export class ScriptWriter implements Planner {
  name = 'script';
  /** Stats of the last write()/repair() call (for logs and the scorecard). */
  last?: ScriptCallStats;
  /** Writer calls made by the last write() (2 with the revise pass). */
  lastCalls?: number;
  /** The revise pass's critique of its draft (revise variant only). */
  lastCritique?: string[];
  readonly variant: ScriptVariant;
  constructor(readonly opts: ScriptWriterOptions = {}) {
    this.variant = { ...SCRIPT_MODES[opts.mode ?? 'fast'], ...(opts.variant ?? {}) };
    if (opts.reasoningEffort) this.variant.reasoningEffort = opts.reasoningEffort;
  }

  get mode(): ScriptMode { return this.opts.mode ?? 'fast'; }

  private callOpts(): ResponsesOptions {
    const { mode: _m, variant: _v, ...rest } = this.opts;
    const model = rest.model ?? this.variant.model;
    return { ...rest, ...(model ? { model } : {}), reasoningEffort: this.variant.reasoningEffort, timeoutMs: this.opts.timeoutMs ?? 90_000 };
  }

  private instructions(): string { return scriptInstructions(this.variant); }
  /** The generic writer's instructions: + the motion-coverage note (scriptMotionOn), after the static text (cached prefix). */
  private writeInstructions(): string { return scriptMotionOn() ? `${this.instructions()}\n\n${scriptMotionNote()}` : this.instructions(); }

  /**
   * The character only (the staged fast path, docs/staged-fast.md): one small call with the script's character schema
   * and the writer's casting rule, for a clip a staged module performs (no beats to write).
   */
  async cast(prompt: string, personality?: string): Promise<{ character: AnimationScript['character']; stats: ScriptCallStats }> {
    const user = `Prompt: ${JSON.stringify(prompt)}${personality ? `\nPersonality (from the user): ${JSON.stringify(personality)}` : ''}`;
    const schema = { type: 'object', additionalProperties: false, properties: { character: SCRIPT_SCHEMA.properties.character }, required: ['character'] };
    const r = await callResponsesJson<{ character?: Record<string, unknown> }>({ developer: CAST_INSTRUCTIONS, user, schemaName: 'animation_character', schema }, this.callOpts(), 'SCRIPT_MODEL');
    return { character: normalizeCharacter(r.parsed?.character ?? {}), stats: usageStats(r) };
  }

  /** The recognition plan (scriptCuesOn): the cues a viewer must see. One short call; undefined on failure. */
  lastCues?: { cues: string[]; avoid: string; stats: ScriptCallStats };
  async cues(prompt: string, personality?: string): Promise<{ cues: string[]; avoid: string; stats: ScriptCallStats } | undefined> {
    try {
      const r = await callResponsesJson<{ cues?: unknown; avoid?: unknown }>({ developer: CUES_INSTRUCTIONS, user: `Prompt: ${JSON.stringify(prompt)}${personality ? ` (as ${JSON.stringify(personality)})` : ''}`, schemaName: 'recognition_cues', schema: CUES_SCHEMA }, this.callOpts(), 'SCRIPT_MODEL');
      const cues = (Array.isArray(r.parsed?.cues) ? r.parsed.cues : []).filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.slice(0, 160)).slice(0, 4);
      return { cues, avoid: typeof r.parsed?.avoid === 'string' ? r.parsed.avoid.slice(0, 160) : '', stats: usageStats(r) };
    } catch { return undefined; }
  }

  async write(prompt: string, personality?: string): Promise<{ script: AnimationScript; stats: ScriptCallStats }> {
    const cues = scriptCuesOn() ? await this.cues(prompt, personality) : undefined;
    this.lastCues = cues;
    const user = `Prompt: ${JSON.stringify(prompt)}${personality ? `\nPersonality (from the user): ${JSON.stringify(personality)}` : ''}${promptNote(prompt)}${cues ? cuesNote(cues) : ''}`;
    const schema = (this.variant.schema === 'v3' ? SCRIPT_SCHEMA_V3 : this.variant.schema === 'v2' ? SCRIPT_SCHEMA_V2 : SCRIPT_SCHEMA) as unknown as Record<string, unknown>;
    const r = await callResponsesJson<unknown>({ developer: this.writeInstructions(), user, schemaName: 'animation_script', schema }, this.callOpts(), 'SCRIPT_MODEL');
    this.last = usageStats(r);
    if (cues) this.last = { ...this.last, latencyMs: this.last.latencyMs + cues.stats.latencyMs, costUsd: this.last.costUsd + cues.stats.costUsd };
    this.lastCalls = cues ? 2 : 1;
    this.lastCritique = undefined;
    if (!this.variant.revise) return { script: normalizeScript(r.parsed, prompt), stats: this.last };
    // revise pass: the writer reviews its own draft against the checklist and returns a revised script (one more call)
    const draft = normalizeScript(r.parsed, prompt);
    const { notes: _n, ...draftJson } = draft;
    const rv = await callResponsesJson<{ critique?: unknown; script?: unknown }>(
      {
        developer: `${this.writeInstructions()}\n\n${REVISE_NOTE}`,
        user: `${user}\n\nDraft script (JSON):\n${JSON.stringify(draftJson)}`,
        schemaName: 'script_revision',
        schema: { type: 'object', additionalProperties: false, properties: { critique: { type: 'array', items: { type: 'string' }, description: '2-6 specific problems found in the draft, most important first.' }, script: schema }, required: ['critique', 'script'] },
      },
      this.callOpts(),
      'SCRIPT_MODEL',
    );
    const s2 = usageStats(rv);
    this.lastCalls = 2;
    this.lastCritique = Array.isArray(rv.parsed?.critique) ? rv.parsed.critique.filter((x): x is string => typeof x === 'string').slice(0, 6) : [];
    this.last = {
      latencyMs: this.last.latencyMs + s2.latencyMs,
      costUsd: this.last.costUsd + s2.costUsd,
      inputTokens: (this.last.inputTokens ?? 0) + (s2.inputTokens ?? 0),
      outputTokens: (this.last.outputTokens ?? 0) + (s2.outputTokens ?? 0),
      ...(this.last.reasoningTokens !== undefined || s2.reasoningTokens !== undefined ? { reasoningTokens: (this.last.reasoningTokens ?? 0) + (s2.reasoningTokens ?? 0) } : {}),
      ...(s2.model ? { model: s2.model } : {}),
    };
    const revised = rv.parsed?.script && typeof rv.parsed.script === 'object' ? normalizeScript(rv.parsed.script, prompt) : draft;
    return { script: revised.beats.length ? revised : draft, stats: this.last };
  }

  async plan(prompt: string, personality?: string): Promise<BeatPlan> {
    const { script, stats } = await this.write(prompt, personality);
    const plan: BeatPlan = { ...scriptToPlan(script, prompt, { latencyMs: stats.latencyMs, costUsd: stats.costUsd }), scriptWriter: { mode: this.mode, calls: this.lastCalls ?? 1 } };
    return personality ? { ...plan, userPersonality: personality } : plan;
  }

  /**
   * Signature-move anchoring (docs/anchor.md): write the script for a prompt that names a known move, with the move
   * card as ground truth. Each beat also says which card key pose it stages (cardKey) and, for a rhythmic beat, the
   * key pose it alternates with (cardCycle). `repair` = a draft that failed validation against the card, rewritten
   * once with the problems listed. One call.
   */
  async writeAnchored(prompt: string, personality: string | undefined, card: MoveCard, repair?: { draft: AnimationScript; beats: BeatAnchor[]; problems: string[] }): Promise<{ script: AnimationScript; beats: BeatAnchor[]; stats: ScriptCallStats; activated?: { beat: number; part: BodyPart }[] }> {
    const schema = anchoredScriptSchema(this.variant, card);
    const v2 = anchorWriteOn();
    const promptLine = `Prompt: ${JSON.stringify(prompt)}${personality ? `\nPersonality (from the user): ${JSON.stringify(personality)}` : ''}${promptNote(prompt)}`;
    // V2: the card (the same for every prompt naming the move) before the prompt, so the cached prefix runs through it
    const user = [
      ...(v2 ? [formatCard(card), '', promptLine] : [promptLine, '', formatCard(card)]),
      ...(repair ? [
        '',
        'Your earlier draft (JSON) was checked against the move card and FAILED:',
        ...repair.problems.map((p) => `- ${p}`),
        JSON.stringify({ character: repair.draft.character, beats: repair.draft.beats.map((b, i) => ({ ...b, cardKey: repair.beats[i]?.key ?? 'none', cardCycle: repair.beats[i]?.cycle ?? 'none' })) }),
        'Rewrite the script so every problem is fixed; keep what was right.',
      ] : []),
    ].join('\n');
    const r = await callResponsesJson<{ character?: unknown; beats?: unknown }>({ developer: `${this.instructions()}\n\n${v2 ? ANCHOR_NOTE_V2 : ANCHOR_NOTE_V1}`, user, schemaName: 'anchored_script', schema }, this.callOpts(), 'SCRIPT_MODEL');
    this.last = usageStats(r);
    this.lastCalls = 1;
    const rawBeats = Array.isArray(r.parsed?.beats) ? (r.parsed.beats as Record<string, unknown>[]) : [];
    const script = normalizeScript(r.parsed, prompt);
    // normalizeScript keeps the beats with an action, in order (and drops extras past SCRIPT_MAX_BEATS)
    const kept = rawBeats.filter((b) => !!b && typeof b === 'object' && typeof b.action === 'string' && !!String(b.action).trim()).slice(0, SCRIPT_MAX_BEATS);
    const ids = new Set(card.keyPoses.map((k) => k.id));
    const beats: BeatAnchor[] = script.beats.map((_, i) => {
      const key = String(kept[i]?.cardKey ?? 'none'), cyc = String(kept[i]?.cardCycle ?? 'none');
      return { key: ids.has(key) ? key : null, cycle: ids.has(cyc) && cyc !== key ? cyc : null };
    });
    if (!v2) return { script, beats, stats: this.last };
    const act = activateKeyParts(card, script, beats);
    return { script: act.script, beats, stats: this.last, ...(act.fixed.length ? { activated: act.fixed } : {}) };
  }

  /** Rewrite the listed beats (one call), re-normalize the whole script, return the new plan (same beat count). */
  async repair(plan: BeatPlan, requests: RepairRequest[]): Promise<{ plan: BeatPlan; stats: ScriptCallStats }> {
    const script = plan.script;
    if (!script) throw new Error('repair needs a script plan');
    const idx = requests.map((r) => r.beatIndex).filter((i) => i >= 0 && i < script.beats.length);
    const properties = Object.fromEntries(idx.map((i) => [`beat_${i}`, this.variant.schema === 'v3' ? BEAT_SCRIPT_SCHEMA_V3 : this.variant.schema === 'v2' ? BEAT_SCRIPT_SCHEMA_V2 : BEAT_SCRIPT_SCHEMA]));
    const user = [
      `Prompt: ${JSON.stringify(plan.prompt)}${promptNote(plan.prompt)}`,
      ...(plan.userPersonality ? [`Personality (from the user): ${JSON.stringify(plan.userPersonality)}`] : []),
      'Current script (JSON):',
      JSON.stringify({ character: script.character, beats: script.beats }),
      '',
      'Problems:',
      ...requests.map((r) => `- beat ${r.beatIndex + 1} ("${script.beats[r.beatIndex]?.action ?? ''}"): ${r.reasons.join('; ')}`),
      '',
      `Rewrite beats: ${idx.map((i) => i + 1).join(', ')} (keys beat_<0-based index>).`,
    ].join('\n');
    const r = await callResponsesJson<Record<string, unknown>>(
      { developer: `${this.instructions()}\n\n${REPAIR_NOTE}`, user, schemaName: 'script_repair', schema: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) } },
      this.callOpts(),
      'SCRIPT_MODEL',
    );
    this.last = usageStats(r);
    const usable = (x: unknown) => !!x && typeof x === 'object' && typeof (x as RawBeat).action === 'string' && !!String((x as RawBeat).action).trim();
    const beats = script.beats.map((b, i) => (idx.includes(i) && usable(r.parsed?.[`beat_${i}`]) ? r.parsed[`beat_${i}`] : b));
    const next = normalizeScript({ character: script.character, beats }, plan.prompt);
    return {
      // the plan keeps the original writer's latency/cost; the repair call is counted by the caller (ScriptDirector)
      plan: { ...scriptToPlan(next, plan.prompt, { latencyMs: plan.latencyMs, costUsd: plan.costUsd }), ...(plan.userPersonality ? { userPersonality: plan.userPersonality } : {}), ...(plan.scriptWriter ? { scriptWriter: plan.scriptWriter } : {}), ...(planAnchor(plan) ? { anchor: planAnchor(plan) } : {}) },
      stats: this.last,
    };
  }
}
