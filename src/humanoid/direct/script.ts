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
import { ACCENTS, ANTICIPATIONS, BODY_PARTS, LEAD_PARTS } from '../types.js';
import { poseMeta } from '../poses.js';
import type { Planner } from './director.js';
import { callResponsesJson, type ReasoningEffort, type ResponsesOptions } from './responses.js';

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
      'Moves are relative to where the character faces at that moment: to walk away from the viewer, turn around (180) in one beat, then walk forward in the next.',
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
    'performing the user\'s prompt on a flat floor, facing the viewer; it can step, walk (steps forward), turn, hop, sit or kneel. ' +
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
  const c = r.character ?? {};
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
    );
  });
  return lines.join('\n');
}

// ---------------- writer ----------------
export interface ScriptWriterOptions extends ResponsesOptions {
  /** Reasoning effort; default 'none' (see docs/quality/history.md "script": low adds latency for no gold gain). */
  reasoningEffort?: ReasoningEffort;
}

export interface ScriptCallStats { latencyMs: number; costUsd: number; inputTokens?: number; outputTokens?: number; reasoningTokens?: number; model?: string }

/** One beat to repair and why (System 1 validation / confidence). */
export interface RepairRequest { beatIndex: number; reasons: string[] }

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

export class ScriptWriter implements Planner {
  name = 'script';
  /** Stats of the last write()/repair() call (for logs and the scorecard). */
  last?: ScriptCallStats;
  constructor(readonly opts: ScriptWriterOptions = {}) {}

  private callOpts(): ResponsesOptions {
    return { ...this.opts, reasoningEffort: this.opts.reasoningEffort ?? 'none', timeoutMs: this.opts.timeoutMs ?? 45_000 };
  }

  async write(prompt: string, personality?: string): Promise<{ script: AnimationScript; stats: ScriptCallStats }> {
    const user = `Prompt: ${JSON.stringify(prompt)}${personality ? `\nPersonality (from the user): ${JSON.stringify(personality)}` : ''}`;
    const r = await callResponsesJson<unknown>(
      { developer: SCRIPT_INSTRUCTIONS, user, schemaName: 'animation_script', schema: SCRIPT_SCHEMA as unknown as Record<string, unknown> },
      this.callOpts(),
      'SCRIPT_MODEL',
    );
    this.last = usageStats(r);
    return { script: normalizeScript(r.parsed, prompt), stats: this.last };
  }

  async plan(prompt: string, personality?: string): Promise<BeatPlan> {
    const { script, stats } = await this.write(prompt, personality);
    const plan = scriptToPlan(script, prompt, { latencyMs: stats.latencyMs, costUsd: stats.costUsd });
    return personality ? { ...plan, userPersonality: personality } : plan;
  }

  /** Rewrite the listed beats (one call), re-normalize the whole script, return the new plan (same beat count). */
  async repair(plan: BeatPlan, requests: RepairRequest[]): Promise<{ plan: BeatPlan; stats: ScriptCallStats }> {
    const script = plan.script;
    if (!script) throw new Error('repair needs a script plan');
    const idx = requests.map((r) => r.beatIndex).filter((i) => i >= 0 && i < script.beats.length);
    const properties = Object.fromEntries(idx.map((i) => [`beat_${i}`, BEAT_SCRIPT_SCHEMA]));
    const user = [
      `Prompt: ${JSON.stringify(plan.prompt)}`,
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
      { developer: `${SCRIPT_INSTRUCTIONS}\n\n${REPAIR_NOTE}`, user, schemaName: 'script_repair', schema: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) } },
      this.callOpts(),
      'SCRIPT_MODEL',
    );
    this.last = usageStats(r);
    const usable = (x: unknown) => !!x && typeof x === 'object' && typeof (x as RawBeat).action === 'string' && !!String((x as RawBeat).action).trim();
    const beats = script.beats.map((b, i) => (idx.includes(i) && usable(r.parsed?.[`beat_${i}`]) ? r.parsed[`beat_${i}`] : b));
    const next = normalizeScript({ character: script.character, beats }, plan.prompt);
    return {
      // the plan keeps the original writer's latency/cost; the repair call is counted by the caller (ScriptDirector)
      plan: { ...scriptToPlan(next, plan.prompt, { latencyMs: plan.latencyMs, costUsd: plan.costUsd }), ...(plan.userPersonality ? { userPersonality: plan.userPersonality } : {}) },
      stats: this.last,
    };
  }
}
