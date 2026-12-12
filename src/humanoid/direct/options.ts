// Option sets shared by every humanoid director (Decisions, LLM, rules, router).
// Order matters for the Decisions API (option order shifts probabilities), so every option list here is built in a
// FIXED canonical order that does not depend on the order of the pose library passed in.
import type { ChoiceOption } from '../../decide/client.js';
import type { BeatEasing, BodyPart, Hold, PartPose, RootMove, Tempo } from '../types.js';
import { BODY_PARTS, EASINGS, HOLDS, ROOT_MOVES, TEMPOS } from '../types.js';

/** Minimal pose info a director needs (PartPose without joints). */
export type PoseOption = Pick<PartPose, 'name' | 'part' | 'description'>;

/** Per-beat question kinds, in the order questions are emitted for each beat. */
export const BEAT_SLOTS = [...BODY_PARTS, 'root', 'tempo', 'easing', 'hold'] as const;
export type BeatSlot = (typeof BEAT_SLOTS)[number];

/** Resting pose per part. Used for parts a beat doesn't involve and as the fallback for refusals. */
export const DEFAULT_POSE: Record<BodyPart, string> = {
  head: 'neutral',
  spine: 'upright',
  left_arm: 'rest',
  right_arm: 'rest',
  legs: 'stand',
};

export const PART_LABEL: Record<BodyPart, string> = {
  head: 'head',
  spine: 'spine/torso',
  left_arm: "left-arm (the character's own left)",
  right_arm: "right-arm (the character's own right)",
  legs: 'legs',
};

export const ROOT_DESCRIPTIONS: Record<RootMove, string> = {
  stay: 'Feet stay where they are; the body does not travel or turn.',
  step_forward: 'Step or walk forward, the way the character currently faces (toward the viewer unless an earlier beat turned it).',
  step_back: 'Step or walk backward without turning (away from where the character faces).',
  step_left: "Side-step to the character's own left without turning.",
  step_right: "Side-step to the character's own right without turning.",
  turn_left: "Turn the whole body on the spot toward the character's own left (about 90 degrees; turning around is a bigger turn).",
  turn_right: "Turn the whole body on the spot toward the character's own right (about 90 degrees; turning around is a bigger turn).",
  hop: 'Whole body leaves the ground briefly (jump or hop) and lands in place.',
};

export const TEMPO_DESCRIPTIONS: Record<Tempo, string> = {
  snappy: 'Fast and energetic (about 0.3 s): excited, startled, angry, athletic.',
  normal: 'Everyday natural speed (about 0.6 s).',
  slow: 'Slow and deliberate (about 1.2 s): tired, sad, careful, solemn, or asked to be slow.',
};

export const EASING_DESCRIPTIONS: Record<BeatEasing, string> = {
  linear: 'Constant speed, mechanical or robotic.',
  ease_in_out: 'Smooth natural start and stop; the default for most human motion.',
  ease_out: 'Starts fast and settles gently into the pose; reactive or relaxed.',
  anticipate_overshoot: 'Small wind-up, then overshoots and settles; cartoony, energetic, emphatic.',
};

export const HOLD_DESCRIPTIONS: Record<Hold, string> = {
  none: 'Flow straight into the next beat.',
  short: 'Hold the pose briefly (about 0.3 s).',
  long: 'Hold the pose for a while (about 1 s): emphasis, waiting, posing, or a final pose.',
};

const byName = (a: ChoiceOption, b: ChoiceOption) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0);

/**
 * Pose options for one part: the default (rest) pose first, then the rest alphabetically. Duplicates dropped,
 * capped at 255. Independent of library order.
 */
export function partOptions(poses: PoseOption[], part: BodyPart): ChoiceOption[] {
  const seen = new Set<string>();
  const opts: ChoiceOption[] = [];
  for (const p of poses) {
    if (p.part !== part || seen.has(p.name)) continue;
    seen.add(p.name);
    opts.push({ value: p.name, description: p.description });
  }
  opts.sort(byName);
  const i = opts.findIndex((o) => o.value === DEFAULT_POSE[part]);
  if (i > 0) opts.unshift(...opts.splice(i, 1));
  return opts.slice(0, 255);
}

export type OptionSets = Record<BeatSlot, ChoiceOption[]>;

/** All option lists for a beat, in canonical order. Root/tempo/easing/hold keep the order of the types.ts constants. */
export function buildOptionSets(poses: PoseOption[]): OptionSets {
  const sets = {} as OptionSets;
  for (const part of BODY_PARTS) {
    sets[part] = partOptions(poses, part);
    if (!sets[part].length) throw new Error(`Pose library has no poses for part "${part}"`);
  }
  sets.root = ROOT_MOVES.map((v) => ({ value: v, description: ROOT_DESCRIPTIONS[v] }));
  sets.tempo = TEMPOS.map((v) => ({ value: v, description: TEMPO_DESCRIPTIONS[v] }));
  sets.easing = EASINGS.map((v) => ({ value: v, description: EASING_DESCRIPTIONS[v] }));
  sets.hold = HOLDS.map((v) => ({ value: v, description: HOLD_DESCRIPTIONS[v] }));
  return sets;
}

/** The pose to use for a part when nothing else is known: DEFAULT_POSE if the library has it, else the first option. */
export function defaultPose(sets: OptionSets, part: BodyPart): string {
  const d = DEFAULT_POSE[part];
  return sets[part].some((o) => o.value === d) ? d : sets[part][0].value;
}

export const SLOT_DEFAULTS: { root: RootMove; tempo: Tempo; easing: BeatEasing; hold: Hold } = {
  root: 'stay',
  tempo: 'normal',
  easing: 'ease_in_out',
  hold: 'short',
};

/** Question name for a beat slot, e.g. b0__right_arm. Beat indices are 0-based (Beat.index). */
export function questionName(beatIndex: number, slot: BeatSlot): string {
  return `b${beatIndex}__${slot}`;
}

export function parseQuestionName(name: string): { beatIndex: number; slot: BeatSlot } | undefined {
  const m = /^b(\d+)__([a-z_]+)$/.exec(name);
  if (!m || !(BEAT_SLOTS as readonly string[]).includes(m[2])) return undefined;
  return { beatIndex: Number(m[1]), slot: m[2] as BeatSlot };
}
