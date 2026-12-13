// System 2, layered timeline (script format v4, docs/timeline.md): the TimelineWriter turns a prompt into acting beats
// plus per-part tracks of actions with their own timing, so parts can overlap (walk while waving, a glance in the
// middle of a gesture, the arm finishing while the spine starts the next action).
//
// The timeline is the contract with System 1 (timeline/decide.ts picks a pose / size / easing / cycles per ACTION and
// checks the overlaps) and System 0 (timeline/compile.ts compiles per-track keyframes and blends the layers).
// `script.beats` are derived from it (deriveBeatScripts), so every consumer of beat scripts (dashboard panel, judges,
// personality / liveliness questions) keeps working.
import type { AnimationScript, BeatPlan, BeatScript, BodyPart, LeadPart } from '../types.js';
import { EASINGS, type BeatEasing } from '../types.js';
import {
  SCRIPT_MODES, SCRIPT_TIMING_GUIDE, isHoldDirection, poseVocabulary, scriptToPlan,
  type ScriptCallStats, type ScriptMode,
} from '../direct/script.js';
import { callResponsesJson, type ResponsesOptions } from '../direct/responses.js';
import {
  ACTION_SIZES, TL_MAX_ACTIONS, TL_MAX_ACTIONS_PER_TRACK, TL_MAX_BEATS, TL_MAX_S, TL_MIN_ACTION_S, TRACKS, TRACK_LABEL, TRACK_PREFIX,
  type ActionSize, type TimelineAction, type TimelineBeat, type TimelineScript, type TrackName,
} from './types.js';

// ---------------- schema (v4) ----------------
const str = (description: string) => ({ type: 'string', description });

export const TIMELINE_ACTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    start: { type: 'number', description: 'Seconds from the clip start (0.1 s steps) when this part starts moving.' },
    end: { type: 'number', description: 'Seconds when this action is over: the pose is released (or handed to this track\'s next action).' },
    action: str('What this body part does, as an animator\'s direction in plain words (at most 15 words).'),
    intent: str('Why, one short clause.'),
    size: { type: 'string', enum: [...ACTION_SIZES], description: 'How big the movement is.' },
    easing: { type: 'string', enum: [...EASINGS], description: 'ease_in_out = natural; ease_out = quick start, gentle settle; anticipate_overshoot = wind-up and overshoot (emphatic); linear = mechanical.' },
    cycles: { type: 'integer', description: 'Repeats of a repeating gesture (wave, nod, head shake, beckon, tap, pump); 0 if it does not repeat.' },
    hold: { type: 'boolean', description: 'true = the pose stays after end (arms folded, seated, hand on hip) until a later action on this track; false = it relaxes back at end.' },
    beat: { type: 'integer', description: '0-based index of the beat (acting moment) this action belongs to.' },
  },
  required: ['start', 'end', 'action', 'intent', 'size', 'easing', 'cycles', 'hold', 'beat'],
} as const;

const trackSchema = (label: string) => ({ type: 'array', maxItems: TL_MAX_ACTIONS_PER_TRACK, description: `Actions of the ${label} track in time order (no overlaps within the track). Empty if the part only relaxes.`, items: TIMELINE_ACTION_SCHEMA });

export const TIMELINE_SCHEMA = {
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
        archetype: str('Who this specific character is, a short noun phrase with attitude, e.g. "cocky teenage athlete", "shy kid".'),
        adjectives: { type: 'array', items: { type: 'string' }, description: '2-4 single-word movement/attitude adjectives.' },
      },
      required: ['emotion', 'energy', 'style', 'archetype', 'adjectives'],
    },
    beats: {
      type: 'array', minItems: 1, maxItems: TL_MAX_BEATS,
      description: 'The acting moments in order (labels for the viewer); actions link to them. Beats may overlap in time.',
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          label: str('Short present-tense label of the moment, e.g. "walks over, waving".'),
          intent: str('Subtext of the moment.'),
          emotion: { type: ['string', 'null'], description: 'One lowercase word if this moment has its own emotion, else null.' },
          start: { type: 'number', description: 'Seconds: the moment starts.' },
          end: { type: 'number', description: 'Seconds: the moment ends.' },
        },
        required: ['label', 'intent', 'emotion', 'start', 'end'],
      },
    },
    tracks: {
      type: 'object', additionalProperties: false,
      properties: Object.fromEntries(TRACKS.map((t) => [t, trackSchema(TRACK_LABEL[t])])),
      required: [...TRACKS],
    },
  },
  required: ['character', 'beats', 'tracks'],
} as const;

// ---------------- instructions ----------------
export const TIMELINE_INSTRUCTIONS = [
  "You are a feature-animation director writing a LAYERED TIMELINE (an animator's dope sheet) for ONE humanoid character (a plain " +
    "wooden mannequin: no face, no fingers, no props) performing the user's prompt on a flat floor, starting in a relaxed stance facing the " +
    "viewer. Left and right always mean the character's own left and right.",
  'FORMAT. Two layers:\n' +
    '- beats: 1-6 acting moments in order (setup/look, the action(s), reaction/settle), each a short label, its subtext and its time span. ' +
    'They are what a viewer would name; beats may overlap.\n' +
    '- tracks: one lane per body part, each a list of actions with their OWN start and end seconds (0.1 s steps): legs (the whole body\'s ' +
    'travel and stance: walking N steps, turning, stepping, sitting, kneeling, crouching, rising onto the toes, shifting the weight), spine ' +
    '(lean, bow, twist, slump, chest up), head (turns, tilts, nods; also WHERE THE EYES LOOK), left_arm, right_arm. Every action links ' +
    'to one beat. A track with nothing to do is an empty list: that part stays relaxed and the engine keeps it breathing and alive.',
  'OVERLAP IS THE POINT. Real people do several things at once and their parts almost never start or stop together:\n' +
    '- keep walking while the arm waves or points (the legs action spans the walk; the arm action sits inside it);\n' +
    '- the eyes and head lead: the head turns toward the target 0.1-0.4 s before the arm or body acts on it, and a glance can happen in ' +
    'the middle of a gesture;\n' +
    '- follow-through: an arm can still be finishing (dropping, settling) while the spine or head already starts the next moment, and a ' +
    'reaction can start before the previous action is over;\n' +
    '- stagger starts and ends across parts by 0.1-0.4 s (who leads: usually eyes/head, then the trunk, then the arms); never start every ' +
    'part on the same tenth of a second.\n' +
    'Within ONE track, actions are sequential: the next starts at or after the previous one\'s end.\n' +
    'Imagined objects (a phone, a box, a cup) are mimed: the hand that holds one gets an action that holds it where it would be ' +
    '("bring the right hand up in front of the chest as if holding a phone", hold true) and the head looks at it.',
  'ACTIONS. Each action is one movement of that part with implicit sub-moments: rise into its key pose (from start) -> sustain (hold it, ' +
    'or repeat it `cycles` times: a wave, nod, beckon, tap) -> release at end (back to relaxed, unless hold is true). A wave is ONE arm action ' +
    '(lift, wave x cycles, drop). Use hold true when the pose stays (arms folded, seated, hand on hip) until a later action on that track ' +
    'changes it. Write the action as an animator\'s concrete direction for that part only ("raise the right hand to head height and wave ' +
    'from the elbow", "lean forward from the hips toward the box", "turn the head to look over the left shoulder"), never pose names or ' +
    'snake_case, never "hold" actions. Size small/medium/large says how big; easing how it moves.',
  'PERFORMANCE. Direct the prompt as a tiny scene with a readable thought process, visible subtext (nervousness = repeated small looks, ' +
    'weight shifts and arms that cannot settle; tiredness = slumped spine, low head, slow moves; a pretence shows the real feeling first) ' +
    'and timing contrast. Keep every explicit detail of the prompt (which hand, counts, order, speed words, constraints) and never add ' +
    'unrelated actions. A plain single-action prompt is its main action plus 1-3 small supporting actions on other tracks (a look, a ' +
    'weight shift, the trunk following the arm), not extra gestures.',
  'STAGING RULES (the engine is literal):\n' +
    '- legs: only when the action needs them (walk, step, turn, sit, kneel, crouch, rise onto the toes, a wide stance) or to shift the ' +
    'weight ("shift the weight onto the left foot": the engine sways the hips over planted feet). A walk lasts as long as its steps ' +
    '(about 0.55 s per step). Moves are relative to where the character faces: to walk away, turn around (180) first, then walk forward.\n' +
    '- arms: a one-handed gesture uses one hand unless the prompt asks for both; the free arm usually has no action (it relaxes and swings ' +
    'with a walk) or small purposeful business (hand on the hip, an arm folded across the chest).\n' +
    '- Whole performance 2-8 s (never more than 12 s); the prompt\'s main action should take most of it.',
  'The engine can only stage these body poses, so direct within them (describe the movement in your own words):',
  poseVocabulary(),
  SCRIPT_TIMING_GUIDE,
  'Cast ONE specific character with attitude (character.archetype + 2-4 adjectives): use the personality the user gives; otherwise infer ' +
    'it from the prompt; with no cue, cast an ordinary adult with a mild, specific attitude. Keep posture, tempo and gesture size consistent with who they are.',
].join('\n\n');

type A = { start: number; end: number; action: string; intent: string; size: ActionSize; easing: BeatEasing; cycles: number; hold: boolean; beat: number };
const act = (start: number, end: number, action: string, intent: string, beat: number, o: Partial<A> = {}): A =>
  ({ start, end, action, intent, size: 'medium', easing: 'ease_in_out', cycles: 0, hold: false, beat, ...o });

/**
 * Worked examples (few-shot): one per overlap pattern the format exists for. None of them is in an evaluation set.
 * 1 travel + gesture (walk while beckoning), 2 a glance in the middle of a gesture, 3 a reaction overlapping the end of
 * an action, 4 a gesture during a sit.
 */
export const TIMELINE_EXAMPLES: { prompt: string; pattern: string; script: unknown }[] = [
  {
    prompt: 'Walks forward while beckoning someone to follow',
    pattern: 'keep walking while gesturing',
    script: {
      character: { emotion: 'eager', energy: 0.6, style: 'adult, brisk and friendly', archetype: 'tour guide leading a group', adjectives: ['brisk', 'encouraging', 'warm'] },
      beats: [
        { label: 'glances back at the group', intent: 'are you coming?', emotion: null, start: 0, end: 0.9 },
        { label: 'walks on, beckoning', intent: 'this way, keep up', emotion: null, start: 0.5, end: 3.9 },
        { label: 'slows down, pleased', intent: 'they are following', emotion: 'pleased', start: 3.6, end: 4.8 },
      ],
      tracks: {
        legs: [act(0.6, 3.8, 'walk about five steps forward at a brisk, easy pace', 'leading the way', 1)],
        spine: [act(0.1, 0.9, 'twist the upper body a little to the right, toward the group', 'checks on them', 0, { size: 'small' }), act(3.6, 4.5, 'settle upright, chest open', 'satisfied', 2, { size: 'small', easing: 'ease_out' })],
        head: [
          act(0.0, 0.8, 'turn the head to look back over the right shoulder', 'are they there?', 0, { easing: 'ease_out' }),
          act(1.0, 3.4, 'face ahead, looking where the walk goes', 'watching the path', 1, { size: 'small', hold: true }),
          act(3.7, 4.6, 'tilt the head and look at the viewer, pleased', 'good, they came', 2, { size: 'small' }),
        ],
        left_arm: [],
        right_arm: [act(0.9, 3.3, 'raise the right forearm forward, palm up, and curl it in toward the chest', 'come on, follow me', 1, { cycles: 4 })],
      },
    },
  },
  {
    prompt: 'Explains a plan with one hand, glancing at the clock mid-sentence',
    pattern: 'a glance in the middle of a gesture',
    script: {
      character: { emotion: 'focused', energy: 0.5, style: 'adult, articulate and busy', archetype: 'project manager running late', adjectives: ['brisk', 'animated', 'distracted'] },
      beats: [
        { label: 'explains, hand out', intent: 'here is the plan', emotion: null, start: 0, end: 3.2 },
        { label: 'glances at the clock', intent: 'we are running out of time', emotion: 'worried', start: 1.4, end: 2.3 },
        { label: 'back to the listener', intent: 'anyway, as I said', emotion: null, start: 2.3, end: 3.8 },
      ],
      tracks: {
        legs: [act(0.2, 1.0, 'shift the weight onto the left foot', 'settles in to talk', 0, { size: 'small', hold: true })],
        spine: [act(0.1, 2.9, 'lean slightly forward toward the listener', 'engaged', 0, { size: 'small' })],
        head: [
          act(1.4, 2.1, 'snap the head to glance up and to the left at the clock', 'how late is it?', 1, { easing: 'ease_out' }),
          act(2.3, 3.4, 'turn back to the viewer and nod once', 'right, where was I', 2, { size: 'small', cycles: 1 }),
        ],
        left_arm: [act(0.6, 3.8, 'rest the left hand on the hip', 'casual authority', 0, { hold: true })],
        right_arm: [act(0.3, 3.0, 'reach the right hand forward, palm up, and pump it gently with the words', 'making the point', 0, { cycles: 3 })],
      },
    },
  },
  {
    prompt: 'Points at something far away, then shrugs, unsure',
    pattern: 'a reaction overlapping the end of an action',
    script: {
      character: { emotion: 'puzzled', energy: 0.45, style: 'adult, easygoing', archetype: 'hiker who lost the trail', adjectives: ['easygoing', 'uncertain', 'loose'] },
      beats: [
        { label: 'points into the distance', intent: 'is it over there?', emotion: null, start: 0, end: 1.9 },
        { label: 'shrugs, unsure', intent: 'no idea, honestly', emotion: 'unsure', start: 1.4, end: 3.4 },
      ],
      tracks: {
        legs: [],
        spine: [act(0.2, 1.6, 'lean forward slightly toward the pointed direction', 'peering', 0, { size: 'small' }), act(1.8, 3.2, 'lean back a little as the shoulders lift', 'giving up', 1, { size: 'small' })],
        head: [act(0.0, 1.5, 'turn the head to look far off to the right', 'searching the horizon', 0, { hold: true }), act(1.4, 3.3, 'tilt the head to the side, back toward the viewer', 'who knows', 1, { size: 'small' })],
        left_arm: [act(1.6, 3.2, 'lift the forearm out to the side, palm up, in a shrug', 'no idea', 1, { easing: 'ease_out' })],
        right_arm: [act(0.2, 1.7, 'point the right arm straight out toward the far right', 'there?', 0, { easing: 'ease_out' }), act(1.8, 3.4, 'drop the pointing arm into a palm-up shrug', 'no idea', 1, { easing: 'ease_out' })],
      },
    },
  },
  {
    prompt: 'Sits down and raises a hand to ask a question',
    pattern: 'a gesture during a sit',
    script: {
      character: { emotion: 'curious', energy: 0.45, style: 'young adult, polite and eager', archetype: 'student at a lecture', adjectives: ['eager', 'polite', 'upright'] },
      beats: [
        { label: 'sits down', intent: 'takes a seat', emotion: null, start: 0, end: 1.9 },
        { label: 'raises a hand', intent: 'I have a question!', emotion: 'eager', start: 1.4, end: 3.8 },
      ],
      tracks: {
        legs: [act(0.2, 1.9, 'sit down on the chair behind', 'settles in', 0, { hold: true })],
        spine: [act(0.2, 1.3, 'lean forward a little as the body lowers', 'counterbalance', 0, { size: 'small' }), act(1.5, 3.6, 'straighten up, chest lifted', 'pay attention to me', 1, { size: 'small', hold: true })],
        head: [act(1.2, 1.9, 'look up toward the lecturer at the front', 'catches their eye', 1, { hold: true })],
        left_arm: [],
        right_arm: [act(1.6, 3.6, 'raise the right hand straight up above the head', 'question!', 1, { easing: 'ease_out', hold: true })],
      },
    },
  },
];

export function timelineExamplesText(): string {
  return [
    'Worked examples (one per overlap pattern; they are for other prompts, so do not copy their actions):',
    ...TIMELINE_EXAMPLES.map((e) => `Prompt: ${JSON.stringify(e.prompt)} (${e.pattern})\n${JSON.stringify(e.script)}`),
  ].join('\n\n');
}

export function timelineInstructions(examples = true): string {
  return examples ? `${TIMELINE_INSTRUCTIONS}\n\n${timelineExamplesText()}` : TIMELINE_INSTRUCTIONS;
}

// ---------------- normalization ----------------
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
const r1 = (x: number) => Math.round(x * 10) / 10 + 0;
const text = (x: unknown, dflt: string, max = 160) => {
  const s = typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : '';
  return (s || dflt).slice(0, max);
};
const pick = <T extends string>(x: unknown, allowed: readonly T[], dflt: T): T => ((allowed as readonly string[]).includes(String(x)) ? (x as T) : dflt);

/**
 * Validate and clamp a raw timeline (any JSON): enums -> defaults, times rounded to 0.1 s and clamped to [0, 12],
 * actions shorter than 0.3 s lengthened, "hold"-only actions dropped, each track made sequential (a later action
 * that starts before the previous one ends is moved after it), at most 6 actions per track and 16 in all, beats
 * re-spanned around their actions and the whole clip scaled into 12 s. Ids are (re)assigned per track. Pure.
 */
export function normalizeTimeline(raw: unknown): TimelineScript {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { beats?: unknown; tracks?: unknown; actions?: unknown };
  const notes: string[] = [];
  // beats
  let beats: TimelineBeat[] = (Array.isArray(r.beats) ? r.beats : []).filter((b) => b && typeof b === 'object').slice(0, TL_MAX_BEATS).map((b) => {
    const o = b as Record<string, unknown>;
    return {
      label: text(o.label, 'acts'), intent: text(o.intent, ''),
      emotion: typeof o.emotion === 'string' && o.emotion.trim() ? o.emotion.trim().toLowerCase().split(/\s+/)[0] : null,
      start: r1(clamp(num(o.start) ?? 0, 0, TL_MAX_S)), end: r1(clamp(num(o.end) ?? 0, 0, TL_MAX_S)),
    };
  });
  if (!beats.length) { beats = [{ label: 'acts', intent: '', emotion: null, start: 0, end: 0 }]; notes.push('no beats: one beat'); }
  // actions: from per-track arrays (writer output) or a flat list with a track field
  const rawActs: { track: TrackName; o: Record<string, unknown> }[] = [];
  const tr = (r.tracks && typeof r.tracks === 'object' ? r.tracks : {}) as Record<string, unknown>;
  for (const t of TRACKS) for (const o of Array.isArray(tr[t]) ? (tr[t] as unknown[]) : []) if (o && typeof o === 'object') rawActs.push({ track: t, o: o as Record<string, unknown> });
  for (const o of Array.isArray(r.actions) ? (r.actions as unknown[]) : []) {
    const a = o as Record<string, unknown>;
    if (a && typeof a === 'object' && (TRACKS as readonly string[]).includes(String(a.track))) rawActs.push({ track: a.track as TrackName, o: a });
  }
  const byTrack = new Map<TrackName, TimelineAction[]>(TRACKS.map((t) => [t, []]));
  for (const { track, o } of rawActs) {
    const action = text(o.action, '');
    if (!action || isHoldDirection(action)) { if (action) notes.push(`${track}: dropped hold action "${action}"`); continue; }
    let start = num(o.start), end = num(o.end);
    if (start === undefined) { notes.push(`${track}: "${action}" has no start`); continue; }
    start = r1(clamp(start, 0, TL_MAX_S - TL_MIN_ACTION_S));
    end = r1(clamp(end ?? start + 1, 0, TL_MAX_S));
    if (end - start < TL_MIN_ACTION_S) { notes.push(`${track}: "${action}" ${start}-${end} s -> ${r1(start + Math.max(TL_MIN_ACTION_S, 0.8))} s`); end = r1(start + Math.max(TL_MIN_ACTION_S, 0.8)); }
    const cycles = Math.round(clamp(num(o.cycles) ?? 0, 0, 8));
    byTrack.get(track)!.push({
      id: '', track, start, end, action, intent: text(o.intent, ''),
      size: pick(o.size, ACTION_SIZES, 'medium'), easing: pick(o.easing, EASINGS, 'ease_in_out'), cycles, hold: o.hold === true,
      beat: Math.round(clamp(num(o.beat) ?? 0, 0, beats.length - 1)),
    });
  }
  let actions: TimelineAction[] = [];
  for (const t of TRACKS) {
    const list = byTrack.get(t)!.sort((a, b) => a.start - b.start);
    if (list.length > TL_MAX_ACTIONS_PER_TRACK) { notes.push(`${t}: ${list.length} actions -> ${TL_MAX_ACTIONS_PER_TRACK}`); list.length = TL_MAX_ACTIONS_PER_TRACK; }
    // sequential within the track
    for (let i = 1; i < list.length; i++) {
      const p = list[i - 1], a = list[i];
      if (a.start < p.end - 1e-9) {
        const dur = a.end - a.start;
        notes.push(`${t}: "${a.action}" starts ${a.start} s inside the previous action -> ${p.end} s`);
        a.start = p.end;
        a.end = r1(Math.max(a.end, a.start + Math.max(TL_MIN_ACTION_S, Math.min(dur, 1.5))));
      }
    }
    actions.push(...list);
  }
  if (actions.length > TL_MAX_ACTIONS) {
    // keep the earliest actions of the busiest tracks last to go: drop the latest-starting actions
    const keep = new Set([...actions].sort((a, b) => a.start - b.start).slice(0, TL_MAX_ACTIONS));
    notes.push(`${actions.length} actions -> ${TL_MAX_ACTIONS}`);
    actions = actions.filter((a) => keep.has(a));
  }
  // a prompt that only holds still (every action was a hold): one quiet legs action over the first beat, so the
  // clip still has a timeline (stance and weight come from the legs track)
  if (!actions.length && (rawActs.length || (Array.isArray(r.beats) && r.beats.length > 0))) {
    const b0 = beats[0];
    actions.push({ id: '', track: 'legs', start: 0, end: r1(Math.max(2.5, b0.end)), action: 'stand still, quietly settled, weight easing between the feet', intent: b0.intent || 'stillness', size: 'small', easing: 'ease_in_out', cycles: 0, hold: true, beat: 0 });
    notes.push('only hold actions: one still-stance legs action');
  }
  // whole clip into TL_MAX_S
  const last = Math.max(0, ...actions.map((a) => a.end), ...beats.map((b) => b.end));
  if (last > TL_MAX_S) {
    const k = TL_MAX_S / last;
    notes.push(`total ${last} s -> ${TL_MAX_S} s (x${r1(k)})`);
    for (const a of actions) { a.start = r1(a.start * k); a.end = r1(Math.max(a.start + TL_MIN_ACTION_S, a.end * k)); }
    for (const b of beats) { b.start = r1(b.start * k); b.end = r1(b.end * k); }
  }
  // beats: drop empty ones, re-span around their actions, order by start
  const used = beats.map((_, i) => actions.filter((a) => a.beat === i));
  const keepBeats = beats.map((_, i) => i).filter((i) => used[i].length || !actions.length);
  if (keepBeats.length < beats.length) notes.push(`dropped ${beats.length - keepBeats.length} beat(s) without actions`);
  const spans = keepBeats.map((i) => {
    const as = used[i];
    const b = beats[i];
    const s = as.length ? Math.min(...as.map((a) => a.start)) : b.start;
    const e = as.length ? Math.max(...as.map((a) => a.end)) : Math.max(b.end, b.start + 0.5);
    return { old: i, beat: { ...b, start: r1(s), end: r1(e) } };
  }).sort((x, y) => x.beat.start - y.beat.start || x.old - y.old);
  const remap = new Map(spans.map((s, k) => [s.old, k]));
  for (const a of actions) a.beat = remap.get(a.beat) ?? 0;
  beats = spans.map((s) => s.beat);
  if (!beats.length) beats = [{ label: 'acts', intent: '', emotion: null, start: 0, end: 1 }];
  // ids
  for (const t of TRACKS) actions.filter((a) => a.track === t).forEach((a, k) => { a.id = `${TRACK_PREFIX[t]}${k + 1}`; });
  actions.sort((a, b) => a.start - b.start || TRACKS.indexOf(a.track) - TRACKS.indexOf(b.track));
  return { version: 4, beats, actions, ...(notes.length ? { notes } : {}) };
}

/** Actions of one track, in time order. */
export const trackActions = (tl: Pick<TimelineScript, 'actions'>, t: TrackName) => tl.actions.filter((a) => a.track === t).sort((a, b) => a.start - b.start);

const LEAD_OF: Record<TrackName, LeadPart> = { legs: 'hips', spine: 'chest', head: 'head', left_arm: 'left_arm', right_arm: 'right_arm' };
const WEIGHT_RE = /\b(weight|lean(?:s|ing)? (?:on|onto)|shift)\b/i;

/**
 * Beat scripts derived from a timeline (one per timeline beat): its span, each part's directions in that beat (or
 * "hold"), the lead (the part that starts first), the hand(s), gaze / weight notes. Consumers of beat scripts (UI
 * panel, judges, personality and liveliness questions) read these. Pure.
 */
export function deriveBeatScripts(tl: TimelineScript): BeatScript[] {
  return tl.beats.map((b, i) => {
    const as = tl.actions.filter((a) => a.beat === i).sort((x, y) => x.start - y.start);
    const body = {} as Record<BodyPart, string>;
    for (const t of TRACKS) {
      const mine = as.filter((a) => a.track === t);
      body[t] = mine.length ? mine.map((a) => a.action).join('; then ').slice(0, 160) : 'hold';
    }
    const first = as[0];
    const la = as.some((a) => a.track === 'left_arm'), ra = as.some((a) => a.track === 'right_arm');
    const move = Math.max(0.3, Math.min(1.2, (b.end - b.start) * 0.5));
    const head = as.find((a) => a.track === 'head');
    const legsW = as.find((a) => a.track === 'legs' && WEIGHT_RE.test(a.action));
    return {
      action: b.label, intent: b.intent, emotion: b.emotion,
      startS: b.start, endS: r1(b.start + move), holdS: r1(Math.max(0, b.end - b.start - move)),
      body, lead: first ? LEAD_OF[first.track] : 'hips',
      dominantHand: la && ra ? 'both' : ra ? 'right' : la ? 'left' : 'none',
      anticipation: as.some((a) => a.easing === 'anticipate_overshoot') ? 'small' : 'none',
      accent: as.some((a) => a.easing === 'ease_out' || a.easing === 'anticipate_overshoot') ? 'snappy' : 'soft',
      gaze: head ? head.action : 'at the viewer',
      weightShift: legsW ? legsW.action : 'none',
      secondary: 'layered timeline',
      returnToRest: as.length > 0 && as.every((a) => !a.hold),
    };
  });
}

/** AnimationScript (character + derived beats + timeline) from a normalized timeline and the raw character. */
export function timelineToScript(raw: unknown, tl: TimelineScript): AnimationScript {
  const c = ((raw && typeof raw === 'object' ? (raw as { character?: unknown }).character : undefined) ?? {}) as Record<string, unknown>;
  const energy = clamp(num(c.energy) ?? 0.5, 0, 1);
  const character: AnimationScript['character'] = {
    emotion: typeof c.emotion === 'string' && c.emotion.trim() ? c.emotion.trim().toLowerCase().split(/\s+/)[0] : 'neutral',
    energy: Math.round(energy * 100) / 100,
    style: text(c.style, 'adult, natural'),
  };
  if (typeof c.archetype === 'string' && c.archetype.trim()) character.archetype = text(c.archetype, '', 60);
  if (Array.isArray(c.adjectives)) {
    const adj = c.adjectives.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().toLowerCase().slice(0, 24)).slice(0, 4);
    if (adj.length) character.adjectives = adj;
  }
  return { character, beats: deriveBeatScripts(tl), timeline: tl, ...(tl.notes?.length ? { notes: tl.notes } : {}) };
}

/** Compact text of a timeline (decision-model state, logs): beats, then one line per action grouped by track. */
export function formatTimeline(script: AnimationScript): string {
  const tl = script.timeline;
  if (!tl) return '';
  const c = script.character;
  const lines = [
    `Character: ${c.archetype ? `${c.archetype}${c.adjectives?.length ? ` (${c.adjectives.join(', ')})` : ''}; ` : ''}${c.emotion}, energy ${c.energy.toFixed(2)}, ${c.style}.`,
    'Beats (acting moments):',
    ...tl.beats.map((b, i) => `  B${i + 1} ${b.start.toFixed(1)}-${b.end.toFixed(1)} s "${b.label}"${b.intent ? ` (${b.intent})` : ''}${b.emotion ? ` [${b.emotion}]` : ''}`),
    'Tracks (each part has its own timeline; parts overlap):',
  ];
  for (const t of TRACKS) {
    const as = trackActions(tl, t);
    lines.push(`  ${TRACK_LABEL[t]}: ${as.length ? as.map((a) => `[${a.id} ${a.start.toFixed(1)}-${a.end.toFixed(1)} s, B${a.beat + 1}] "${a.action}"${a.cycles ? ` x${a.cycles}` : ''}${a.hold ? ' (holds)' : ''}`).join('  ') : '(relaxed, no action)'}`);
  }
  return lines.join('\n');
}

// ---------------- writer ----------------
export interface TimelineWriterOptions extends ResponsesOptions {
  mode?: ScriptMode;
  /** Append the worked examples (default true). */
  examples?: boolean;
}

/**
 * Writes a v4 timeline (one Responses call, strict schema). Modes reuse the script writer presets: 'fast' =
 * gpt-6-luna, 'quality' = gpt-6.3-astra, both at reasoning 'low'.
 */
export class TimelineWriter {
  name = 'timeline';
  last?: ScriptCallStats;
  constructor(readonly opts: TimelineWriterOptions = {}) {}
  get mode(): ScriptMode { return this.opts.mode ?? 'fast'; }

  private callOpts(): ResponsesOptions {
    const { mode: _m, examples: _e, ...rest } = this.opts;
    const v = SCRIPT_MODES[this.mode];
    return { ...rest, model: rest.model ?? v.model, reasoningEffort: rest.reasoningEffort ?? v.reasoningEffort, timeoutMs: this.opts.timeoutMs ?? 90_000 };
  }

  async write(prompt: string, personality?: string): Promise<{ script: AnimationScript; stats: ScriptCallStats; raw: unknown }> {
    const user = `Prompt: ${JSON.stringify(prompt)}${personality ? `\nPersonality (from the user): ${JSON.stringify(personality)}` : ''}`;
    const r = await callResponsesJson<unknown>({ developer: timelineInstructions(this.opts.examples !== false), user, schemaName: 'layered_timeline', schema: TIMELINE_SCHEMA as unknown as Record<string, unknown> }, this.callOpts(), 'SCRIPT_MODEL');
    const u = (r.usage ?? {}) as { output_tokens?: number; output_tokens_details?: { reasoning_tokens?: number } };
    this.last = {
      latencyMs: r.latencyMs, costUsd: r.costUsd,
      ...(r.inputTokens !== undefined ? { inputTokens: r.inputTokens } : {}),
      ...(u.output_tokens !== undefined ? { outputTokens: u.output_tokens } : {}),
      ...(u.output_tokens_details?.reasoning_tokens !== undefined ? { reasoningTokens: u.output_tokens_details.reasoning_tokens } : {}),
      ...(r.model ? { model: r.model } : {}),
    };
    const tl = normalizeTimeline(r.parsed);
    if (!tl.actions.length) throw new Error('timeline writer returned no actions');
    return { script: timelineToScript(r.parsed, tl), stats: this.last, raw: r.parsed };
  }

  async plan(prompt: string, personality?: string): Promise<BeatPlan> {
    const { script, stats } = await this.write(prompt, personality);
    const plan: BeatPlan = { ...scriptToPlan(script, prompt, { latencyMs: stats.latencyMs, costUsd: stats.costUsd }), scriptWriter: { mode: `timeline-${this.mode}`, calls: 1 } };
    return personality ? { ...plan, userPersonality: personality } : plan;
  }
}

/** Seconds of the whole timeline (last action end). */
export const timelineDurationS = (tl: Pick<TimelineScript, 'actions'>) => Math.max(0, ...tl.actions.map((a) => a.end));
