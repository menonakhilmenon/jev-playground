// System 2 (once per prompt): split a text prompt into 1-6 stageable beats. LlmPlanner uses the Responses API with a
// strict JSON schema; RulesPlanner is a deterministic keyword splitter (no network).
import type { Beat, BeatPlan } from '../types.js';
import type { Planner } from './director.js';
import { MAX_BEATS } from './questions.js';
import { callResponsesJson, type ResponsesOptions } from './responses.js';

export const PLANNER_INSTRUCTIONS =
  'You split an animation prompt for ONE humanoid character into beats. ' +
  'Each beat is one physically stageable action that a single standing character can do in place or with a step ' +
  '(e.g. "waves hello with right hand", "sits down", "looks left"). ' +
  'Split compound actions into separate beats ("jumps and cheers" -> "jumps", "pumps fist"), but keep simultaneous ' +
  'body-part details of one action together ("waves with left hand while smiling" is one beat). ' +
  "Keep the user's order of events (if they say \"X after Y\", Y comes first). Use 1 to 6 beats; merge or drop minor details if there would be more. " +
  "Keep each phrase short, concrete and in the present tense, without the subject, and keep explicit details: which hand (the character's own left/right), " +
  'speed words like "slowly", and constraints like "without moving feet". ' +
  'Set emotion to a single lowercase word (tired, excited, happy, sad, angry, nervous, proud, surprised, calm, confused) when the prompt implies one for that beat, else null.';

export const PLANNER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    beats: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_BEATS,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { phrase: { type: 'string' }, emotion: { type: ['string', 'null'] } },
        required: ['phrase', 'emotion'],
      },
    },
  },
  required: ['beats'],
} as const;

/** Normalize raw beats: trim, drop empties, cap at MAX_BEATS (extras merged into the last beat), 0-based indices. */
export function normalizeBeats(raw: { phrase?: unknown; emotion?: unknown }[], prompt: string): Beat[] {
  let items = raw
    .map((b) => ({ phrase: String(b.phrase ?? '').trim(), emotion: typeof b.emotion === 'string' && b.emotion.trim() ? b.emotion.trim().toLowerCase() : undefined }))
    .filter((b) => b.phrase.length > 0);
  if (items.length > MAX_BEATS) {
    const extra = items.slice(MAX_BEATS - 1);
    items = [...items.slice(0, MAX_BEATS - 1), { phrase: extra.map((b) => b.phrase).join(', then '), emotion: extra.find((b) => b.emotion)?.emotion }];
  }
  if (!items.length) items = [{ phrase: prompt.trim() || 'stands still', emotion: undefined }];
  return items.map((b, index) => (b.emotion ? { index, phrase: b.phrase, emotion: b.emotion } : { index, phrase: b.phrase }));
}

export class LlmPlanner implements Planner {
  name = 'llm';
  constructor(readonly opts: ResponsesOptions = {}) {}

  async plan(prompt: string): Promise<BeatPlan> {
    const r = await callResponsesJson<{ beats: { phrase: string; emotion: string | null }[] }>(
      {
        developer: PLANNER_INSTRUCTIONS,
        user: prompt,
        schemaName: 'beat_plan',
        schema: PLANNER_SCHEMA as unknown as Record<string, unknown>,
      },
      this.opts,
      'PLANNER_MODEL',
    );
    return {
      prompt,
      beats: normalizeBeats(Array.isArray(r.parsed?.beats) ? r.parsed.beats : [], prompt),
      source: 'llm',
      latencyMs: r.latencyMs,
      costUsd: r.costUsd,
    };
  }
}

// ---------- Rules planner ----------
export const EMOTION_KEYWORDS: [string, RegExp][] = [
  ['tired', /\b(tired|exhausted|sleepy|weary|drained|yawn\w*)\b/i],
  ['excited', /\b(excited|thrilled|ecstatic|overjoyed|joy|joyful|joyfully|elated|ecstatic|celebrat\w*)\b/i],
  ['happy', /\b(happy|happily|cheerful\w*|glad|delighted)\b/i],
  ['sad', /\b(sad|sadly|upset|depressed|dejected|gloomy|cr(?:y|ies|ying)|sobs?|heartbroken|disappointed)\b/i],
  ['angry', /\b(angry|angrily|mad|furious|annoyed|frustrated)\b/i],
  ['nervous', /\b(nervous\w*|anxious\w*|scared|afraid|worried|shy|timid\w*)\b/i],
  ['proud', /\b(proud\w*|confident\w*|triumphant\w*)\b/i],
  ['surprised', /\b(surprised|startled|shocked)\b/i],
  ['calm', /\b(calm\w*|relaxed|peaceful\w*)\b/i],
  ['confused', /\b(confused|puzzled)\b/i],
];

export function detectEmotion(text: string): string | undefined {
  for (const [e, re] of EMOTION_KEYWORDS) if (re.test(text)) return e;
  return undefined;
}

const LEAD_WORDS = /^(?:(?:and|then|first|finally|next|afterwards|afterward|lastly|also|so)\b[\s,]*)+/i;

function clean(s: string): string {
  return s.replace(LEAD_WORDS, '').replace(/[.!?;,\s]+$/g, '').trim();
}

/**
 * Split a prompt into ordered beat phrases. Separators: sentence ends, ",", ";", "then", "and then".
 * "X before Y" -> X, Y. "X after Y" -> Y, X. Leading "Before Y, X" -> X, Y; leading "After Y, X" -> Y, X.
 */
export function splitPrompt(prompt: string): string[] {
  const segs = prompt
    .split(/(?:[.!?;]+\s+|[.!?;]+$|\s*,\s*(?:and\s+)?then\s+|\s*,\s*|\s+and\s+then\s+|\s+then\s+)/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const lead = /^(before|after)\s+(.+)$/i.exec(seg);
    if (lead) {
      const clause = clean(lead[2]);
      if (lead[1].toLowerCase() === 'after') {
        out.push(clause); // already in time order: Y, then whatever follows
      } else if (i + 1 < segs.length) {
        out.push(...splitInner(segs[i + 1]), clause); // "Before Y, X" -> X, Y
        i++;
      } else out.push(clause);
      continue;
    }
    out.push(...splitInner(seg));
  }
  return out.map(clean).filter(Boolean);
}

function splitInner(seg: string): string[] {
  const m = /^(.+?)\s+(before|after)\s+(.+)$/i.exec(seg);
  if (!m) return [seg];
  const [, x, word, y] = m;
  return word.toLowerCase() === 'before' ? [...splitInner(x), ...splitInner(y)] : [...splitInner(y), ...splitInner(x)];
}

export class RulesPlanner implements Planner {
  name = 'rules';

  planSync(prompt: string): BeatPlan {
    const t0 = performance.now();
    const phrases = splitPrompt(prompt);
    const promptEmotion = detectEmotion(prompt);
    const beats = normalizeBeats(
      phrases.map((phrase) => ({ phrase, emotion: detectEmotion(phrase) ?? promptEmotion })),
      prompt,
    );
    if (beats.length === 1 && !beats[0].emotion && promptEmotion) beats[0].emotion = promptEmotion;
    return { prompt, beats, source: 'rules', latencyMs: performance.now() - t0, costUsd: 0 };
  }

  async plan(prompt: string): Promise<BeatPlan> {
    return this.planSync(prompt);
  }
}
