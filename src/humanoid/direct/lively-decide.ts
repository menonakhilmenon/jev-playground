// System 1 side of the liveliness pass (script planner only): the Decisions API picks the discrete intent behind the
// stance, gaze and wave layers; System 0 (../lively/) turns it into real-calibrated motion.
//
// In the same single sequence request as the script and personality questions (no extra call):
//   clip level   l__stance      square | hip_out_left | hip_out_right | staggered | wide
//                l__head_tilt   level | slight | marked
//                l__intensity   subtle | clear | strong     (how far a sad/tired/old slump and look_down go)
//                l__wave_height chest | shoulder | head | overhead   } only when a beat waves (WAVE_RE on the
//                l__wave_style  shoulder | elbow | wrist              } script's action and arm directions)
//                l__wave_elbow  open | bent | sharp                   }
//   per beat     b{i}__gaze     viewer | active_hand | action_direction | down | away_left | away_right | up
//                               (instruction quotes the script's free-text gaze)
//                b{i}__weight   none | left | right | forward | back (quotes the script's weightShift)
// 3 (+3 when waving) + 2 per beat questions, ~110-150 input tokens each.
//
// Per-run variation: the NON-critical clip picks (stance, head tilt, wave style and elbow; wave height sharper, at
// temperature 0.5) are sampled from the returned probabilities (temperature 0.7) with a per-run seed; the semantic
// ones (per-beat gaze and weight, emotion intensity) take the most probable option. Deterministic given (answers, seed); the seed is kept on the profile and
// shown in the dashboard. A missing answer falls back to the rules baseline (rulesLively, from the script's text).
import type { ChoiceOption, DecisionAnswer, DecisionQuestion } from '../../decide/client.js';
import type { OptionProb } from '../../types.js';
import {
  EMOTION_INTENSITIES, GAZE_TARGETS, HEAD_TILTS, STANCES, WAVE_DRIVERS, WAVE_ELBOWS, WAVE_HEIGHTS, WEIGHT_SHIFTS,
  type AnimationScript, type Beat, type BeatDecision, type BeatScript, type GazeTarget, type LivelyProfile, type WeightShift,
} from '../types.js';
import { mulberry32 } from '../personality/apply.js';
import { beatLabel } from './questions.js';
import { characterLine } from './personality-decide.js';
import { gazeTargetOf, weightOf } from './script.js';

/** Gaze options asked per beat ('object' stays a script-schema value; it maps to active_hand / action_direction). */
export const GAZE_CHOICES = GAZE_TARGETS.filter((g) => g !== 'object') as Exclude<GazeTarget, 'object'>[];

export const LIVELY_CLIP_QUESTIONS = {
  stance: { name: 'l__stance', values: STANCES },
  head_tilt: { name: 'l__head_tilt', values: HEAD_TILTS },
  intensity: { name: 'l__intensity', values: EMOTION_INTENSITIES },
  wave_height: { name: 'l__wave_height', values: WAVE_HEIGHTS },
  wave_style: { name: 'l__wave_style', values: WAVE_DRIVERS },
  wave_elbow: { name: 'l__wave_elbow', values: WAVE_ELBOWS },
} as const;
type ClipQ = keyof typeof LIVELY_CLIP_QUESTIONS;
/** Clip picks that are sampled per run (style, not meaning). */
export const SAMPLED_CLIP_QUESTIONS: readonly ClipQ[] = ['stance', 'head_tilt', 'wave_height', 'wave_style', 'wave_elbow'];
export const SAMPLE_TEMPERATURE = 0.7;
/** Wave height carries more meaning (excited = high, shy = low): sampled sharper. */
const TEMPERATURE: Partial<Record<ClipQ, number>> = { wave_height: 0.5 };

export const gazeQuestionName = (i: number) => `b${i}__gaze`;
export const weightQuestionName = (i: number) => `b${i}__weight`;

const DESC: Record<ClipQ, Record<string, string>> = {
  stance: {
    square: 'Weight evenly on both feet, feet side by side (formal, military, alert, robotic, stiff).',
    hip_out_left: 'Relaxed contrapposto: weight on the LEFT foot, left hip out, the right knee soft (the everyday resting stance).',
    hip_out_right: 'Relaxed contrapposto: weight on the RIGHT foot, right hip out, the left knee soft (the everyday resting stance).',
    staggered: 'One foot a little ahead of the other, ready to move (eager, engaged, about to step, guarded).',
    wide: 'Feet planted wider than the hips, grounded (confident, defiant, sturdy, a fighter or a boss).',
  },
  head_tilt: {
    level: 'Head carried level (formal, serious, stern, neutral).',
    slight: 'A slight head tilt to one side (most people: relaxed, friendly).',
    marked: 'A clear head tilt (curious, coy, quizzical, sympathetic, playful).',
  },
  intensity: {
    subtle: 'The emotion shows lightly in the posture: at most a small droop of the chest and head (the default; real sad or tired people stay mostly upright).',
    clear: 'Clearly visible: a moderate slump and a lowered head.',
    strong: 'Strong: a deep slump and a dropped head (grief, exhaustion, despair).',
  },
  wave_height: {
    chest: 'Hand at chest height, close to the body (shy, sad, tired, discreet).',
    shoulder: 'Hand at about shoulder height (casual, friendly, ordinary).',
    head: 'Hand beside the head (a clear, cheerful wave).',
    overhead: 'Arm raised high above the head (big, excited, signalling from far away).',
  },
  wave_style: {
    shoulder: 'The whole arm sweeps from the shoulder (big, happy, open waves).',
    elbow: 'The forearm wipes side to side from the elbow (an ordinary wave).',
    wrist: 'Only the hand flaps at the wrist (small, cute, shy, lazy or tired waves).',
  },
  wave_elbow: {
    open: 'Arm nearly straight (big, reaching, from far away).',
    bent: 'Elbow bent at about a right angle (ordinary).',
    sharp: 'Elbow sharply bent, the hand close to the shoulder (bye-bye, cute, casual, discreet).',
  },
};
const QUESTION: Record<ClipQ, string> = {
  stance: 'How does this character stand between and during actions (their resting stance)?',
  head_tilt: 'How does this character carry the head?',
  intensity: 'If the character is sad, tired, old, shy or ashamed, how strongly does that show in a slumped chest and a lowered head? (Choose subtle when the emotion is mild or absent.)',
  wave_height: 'This performance includes a wave. How high is the waving hand?',
  wave_style: 'This performance includes a wave. What drives the waving motion?',
  wave_elbow: 'This performance includes a wave. How bent is the waving arm\'s elbow?',
};

export const GAZE_DESCRIPTIONS: Record<Exclude<GazeTarget, 'object'>, string> = {
  viewer: 'At the viewer / the person addressed (the default for greetings and talking).',
  active_hand: 'At the moving or gesturing hand, or at what the hand holds or touches.',
  action_direction: 'Where the action goes: along a walk, into a turn, toward where the hand points or reaches.',
  down: 'Down at the floor or at the feet (sad, ashamed, thinking, bowing, picking something up).',
  away_left: "Away to the character's own left (distracted, avoiding, noticing something there).",
  away_right: "Away to the character's own right (distracted, avoiding, noticing something there).",
  up: 'Up at the sky or the ceiling (stretching, praying, wondering, eye-rolling).',
};
export const WEIGHT_DESCRIPTIONS: Record<WeightShift, string> = {
  none: 'No particular weight shift in this beat (keeps the resting stance).',
  left: "The weight moves onto the character's own left foot.",
  right: "The weight moves onto the character's own right foot.",
  forward: 'The weight comes forward over the toes (leaning in, reaching, eager, about to step).',
  back: 'The weight goes back onto the heels (recoiling, surprised, wary, relaxed lean back).',
};

/** A beat waves when its action or an arm direction mentions waving. */
export const WAVE_RE = /\bwav(?:e|es|ed|ing)\b/i;
export function scriptWaves(script: AnimationScript): boolean {
  return script.beats.some((b) => WAVE_RE.test(`${b.action} ${b.body.left_arm} ${b.body.right_arm}`));
}

const opts = (values: readonly string[], d: Record<string, string>): ChoiceOption[] => values.map((v) => ({ value: v, description: d[v] }));

/** The clip-level liveliness questions. */
export function livelyClipQuestions(script: AnimationScript, prompt: string, userPersonality?: string): DecisionQuestion[] {
  const who = characterLine(script, userPersonality);
  const keys: ClipQ[] = ['stance', 'head_tilt', 'intensity', ...(scriptWaves(script) ? (['wave_height', 'wave_style', 'wave_elbow'] as const) : [])];
  return keys.map((k) => ({
    type: 'choice' as const,
    name: LIVELY_CLIP_QUESTIONS[k].name,
    instructions: `${who} Prompt: ${JSON.stringify(prompt)}. ${QUESTION[k]} Pick what makes this specific character read clearly and naturally.`,
    choices: opts(LIVELY_CLIP_QUESTIONS[k].values, DESC[k]),
  }));
}

/** The per-beat gaze and weight questions. */
export function livelyBeatQuestions(beat: Beat, total: number, bs: BeatScript): DecisionQuestion[] {
  const label = `${beatLabel(beat, total)}: "${bs.action}"`;
  return [
    {
      type: 'choice', name: gazeQuestionName(beat.index),
      instructions: `${label}. The director's gaze note: ${JSON.stringify(bs.gaze)}. Where do the eyes and head aim during this beat?`,
      choices: opts(GAZE_CHOICES, GAZE_DESCRIPTIONS),
    },
    {
      type: 'choice', name: weightQuestionName(beat.index),
      instructions: `${label}. The director's weight note: ${JSON.stringify(bs.weightShift)}. Where does the body's weight go in this beat (the hips lead)?`,
      choices: opts(WEIGHT_SHIFTS, WEIGHT_DESCRIPTIONS),
    },
  ];
}

/** Every liveliness question for a script (clip + per beat). */
export function livelyQuestions(script: AnimationScript, beats: Beat[], prompt: string, userPersonality?: string): DecisionQuestion[] {
  const qs = livelyClipQuestions(script, prompt, userPersonality);
  for (const b of beats) if (script.beats[b.index]) qs.push(...livelyBeatQuestions(b, beats.length, script.beats[b.index]));
  return qs;
}

// ---------------- mapping ----------------
/** Most probable option, or a temperature sample from the distribution (seeded). */
export function pickFrom(dist: OptionProb[], values: readonly string[], rnd?: () => number, temperature = SAMPLE_TEMPERATURE): string {
  const ps = values.map((v) => Math.max(0, dist.find((o) => o.value === v)?.probability ?? 0));
  if (!ps.some((p) => p > 0)) return values[0];
  if (!rnd) return values[ps.indexOf(Math.max(...ps))];
  const w = ps.map((p) => (p > 0 ? Math.pow(p, 1 / temperature) : 0));
  const sum = w.reduce((a, b) => a + b, 0);
  let x = rnd() * sum;
  for (let i = 0; i < w.length; i++) { x -= w[i]; if (x <= 0 && w[i] > 0) return values[i]; }
  return values[ps.indexOf(Math.max(...ps))];
}

/**
 * Seeded pick of a sampled clip question. The stance's hip-out side is not a character choice (which foot carries
 * the weight is arbitrary, and the model strongly prefers the first-listed side): the two hip-out options are
 * sampled as one, then the side is a seeded coin flip.
 */
function samplePick(k: ClipQ, dist: OptionProb[], values: readonly string[], r: number, r2: number): string {
  if (k !== 'stance') return pickFrom(dist, values, () => r, TEMPERATURE[k] ?? SAMPLE_TEMPERATURE);
  const pr = (v: string) => dist.find((o) => o.value === v)?.probability ?? 0;
  const merged = values.filter((v) => v !== 'hip_out_right').map((v) => ({ value: v === 'hip_out_left' ? 'hip_out' : v, probability: v === 'hip_out_left' ? pr('hip_out_left') + pr('hip_out_right') : pr(v) }));
  const pick = pickFrom(merged, merged.map((o) => o.value), () => r);
  return pick === 'hip_out' ? (r2 < 0.5 ? 'hip_out_left' : 'hip_out_right') : pick;
}

const oneHot = (values: readonly string[], v: string): OptionProb[] => values.map((o) => ({ value: o, probability: o === v ? 1 : 0 }));
const round3 = (p: OptionProb[]) => p.map((o) => ({ value: o.value, probability: Math.round(o.probability * 1000) / 1000 }));

/** Rules baseline for the clip picks from the script text (no API): used per refused/missing question. */
export function rulesClip(script: AnimationScript, k: ClipQ, seed: number): string {
  const c = script.character;
  const mood = `${c.emotion} ${c.style} ${c.archetype ?? ''} ${(c.adjectives ?? []).join(' ')}`.toLowerCase();
  switch (k) {
    case 'stance': return /formal|military|soldier|robot|stiff|guard/.test(mood) ? 'square' : /confident|defiant|fighter|boss|tough/.test(mood) ? 'wide' : seed % 2 ? 'hip_out_left' : 'hip_out_right';
    case 'head_tilt': return /curious|coy|playful|shy|quizzical/.test(mood) ? 'marked' : /formal|stern|serious|military/.test(mood) ? 'level' : 'slight';
    case 'intensity': return /grief|despair|exhaust|devastat/.test(mood) ? 'clear' : 'subtle';
    case 'wave_height': return /shy|sad|tired|exhaust|old|discreet/.test(mood) ? 'chest' : /excit|ecstatic|thrill/.test(mood) ? 'overhead' : 'head';
    case 'wave_style': return /tired|lazy|shy|cute/.test(mood) ? 'wrist' : /happy|excit|cheer|joy/.test(mood) ? 'shoulder' : 'elbow';
    case 'wave_elbow': return /excit|far/.test(mood) ? 'open' : /cute|shy|child/.test(mood) ? 'sharp' : 'bent';
  }
}

/**
 * Map the clip-level answers to a profile (seeded sampling of the non-critical picks). Missing/invalid answers fall
 * back to the rules baseline with a one-hot distribution and are listed in `refusals`.
 */
export function mapLively(byName: Record<string, DecisionAnswer>, script: AnimationScript, seed: number): { profile: LivelyProfile; refusals: string[]; confidences: Record<string, number> } {
  const rnd = mulberry32(seed ^ 0x5bd1e995);
  const probabilities: Record<string, OptionProb[]> = {};
  const refusals: string[] = [];
  const confidences: Record<string, number> = {};
  const picks: Partial<Record<ClipQ, string>> = {};
  const sampled: string[] = [];
  const waves = scriptWaves(script);
  for (const k of Object.keys(LIVELY_CLIP_QUESTIONS) as ClipQ[]) {
    if (k.startsWith('wave_') && !waves) continue;
    const { name, values } = LIVELY_CLIP_QUESTIONS[k];
    const a = byName[name];
    const r = rnd(), r2 = rnd(); // fixed draws per question, so a refusal does not reshuffle the others
    if (a?.type === 'choice' && (values as readonly string[]).includes(a.choice)) {
      probabilities[name] = round3(values.map((v) => ({ value: v, probability: a.probabilities.find((p) => p.value === v)?.probability ?? 0 })));
      confidences[name] = a.confidence;
      const sample = SAMPLED_CLIP_QUESTIONS.includes(k);
      picks[k] = sample ? samplePick(k, probabilities[name], values, r, r2) : a.choice;
      if (sample) sampled.push(name);
    } else {
      refusals.push(name);
      picks[k] = rulesClip(script, k, seed);
      probabilities[name] = oneHot(values, picks[k]!);
    }
  }
  return { profile: profileOf(picks, probabilities, sampled, seed, waves), refusals, confidences };
}

function profileOf(picks: Partial<Record<ClipQ, string>>, probabilities: Record<string, OptionProb[]>, sampled: string[], seed: number, waves: boolean): LivelyProfile {
  return {
    seed: seed >>> 0,
    stance: picks.stance as LivelyProfile['stance'],
    intensity: picks.intensity as LivelyProfile['intensity'],
    headTilt: picks.head_tilt as LivelyProfile['headTilt'],
    ...(waves ? { wave: { height: picks.wave_height as never, driver: picks.wave_style as never, elbow: picks.wave_elbow as never } } : {}),
    probabilities,
    sampled,
  };
}

/** Map one beat's gaze / weight answers onto its decision (mutates `d`); rules fallback from the script text. */
export function mapLivelyBeat(d: BeatDecision, bs: BeatScript, byName: Record<string, DecisionAnswer>, confidences?: Record<string, number>): string[] {
  const refusals: string[] = [];
  const g = byName[gazeQuestionName(d.beatIndex)];
  if (g?.type === 'choice' && (GAZE_CHOICES as readonly string[]).includes(g.choice)) {
    d.gaze = g.choice as GazeTarget;
    d.probabilities[gazeQuestionName(d.beatIndex)] = g.probabilities;
    if (confidences) confidences[gazeQuestionName(d.beatIndex)] = g.confidence;
  } else {
    refusals.push(gazeQuestionName(d.beatIndex));
    d.gaze = gazeTargetOf(bs);
  }
  const w = byName[weightQuestionName(d.beatIndex)];
  if (w?.type === 'choice' && (WEIGHT_SHIFTS as readonly string[]).includes(w.choice)) {
    d.weight = w.choice as WeightShift;
    d.probabilities[weightQuestionName(d.beatIndex)] = w.probabilities;
    if (confidences) confidences[weightQuestionName(d.beatIndex)] = w.confidence;
  } else {
    refusals.push(weightQuestionName(d.beatIndex));
    d.weight = weightOf(bs);
  }
  return refusals;
}

/**
 * Re-draw the sampled (non-critical) picks of a profile with a new per-run seed, from its stored distributions (no API
 * call): a cache hit or a "same prompt again" run still varies. Deterministic given the seed.
 */
export function reseedLively(p: LivelyProfile, seed: number): LivelyProfile {
  const rnd = mulberry32(seed ^ 0x5bd1e995);
  const picks: Partial<Record<ClipQ, string>> = { stance: p.stance, head_tilt: p.headTilt, intensity: p.intensity, ...(p.wave ? { wave_height: p.wave.height, wave_style: p.wave.driver, wave_elbow: p.wave.elbow } : {}) };
  for (const k of Object.keys(LIVELY_CLIP_QUESTIONS) as ClipQ[]) {
    if (k.startsWith('wave_') && !p.wave) continue;
    const { name, values } = LIVELY_CLIP_QUESTIONS[k];
    const r = rnd(), r2 = rnd();
    if (p.sampled.includes(name) && p.probabilities[name]) picks[k] = samplePick(k, p.probabilities[name], values, r, r2);
  }
  return profileOf(picks, p.probabilities, p.sampled, seed, !!p.wave);
}

/** Rules-only profile and beat fields from a script (no API): tests, offline probes, and the rules director. */
export function rulesLively(script: AnimationScript, seed: number): { profile: LivelyProfile; beats: { gaze: GazeTarget; weight: WeightShift }[] } {
  const m = mapLively({}, script, seed);
  return { profile: { ...m.profile }, beats: script.beats.map((bs) => ({ gaze: gazeTargetOf(bs), weight: weightOf(bs) })) };
}

/** A fresh per-run seed (uint32). */
export function newSeed(): number {
  return (Math.floor(Math.random() * 0x100000000) >>> 0);
}
