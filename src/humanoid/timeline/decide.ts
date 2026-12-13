// System 1 on the layered timeline (docs/timeline.md): the Decisions API picks PER ACTION (not per beat) and checks
// the overlaps, all in ONE request together with the personality / liveliness clip questions.
//
// Per action (question names use the action id, e.g. "ra1__pose"):
//   {id}__pose    the track's part pose for the action's key pose (legs: legs pose)       always
//   {id}__root    how the whole body travels (ROOT_MOVES order)                           legs track
//   {id}__steps / {id}__turn   locomotion amount, when the text mentions travel / turning  legs track
//   {id}__weight  where the weight goes (WEIGHT_SHIFTS order)                              legs track
//   {id}__size    small / medium / large (amplitude)                                       head, spine, arms
//   {id}__easing  EASINGS order                                                            always
//   {id}__cycles  repeat count of a repeating gesture                                      only when the text repeats
//   {id}__gaze    where the eyes aim (GAZE_CHOICES order)                                  head track
// Per overlapping pair (up to MAX_OVERLAP_PAIRS, the pairs most likely to conflict; a = the one that starts first):
//   o{n}__together  predicate  "can these two happen at the same time?"
//   o{n}__lead      choice     a | b | together   "which part leads?"
//   o{n}__order     choice     free | a_first | b_first   "does one need to finish before the other starts?"
// The answers move start times (resolveOverlaps): a leader starts LEAD_OFFSET_MS before its follower, an action that
// must wait starts when the other is about to end (FINISH_OVERLAP_MS of follow-through overlap). Tempo per action is
// derived (character energy + the action's speed words), not asked, to keep the question count down.
import type { OptionProb } from '../../types.js';
import { callDecisions, type CallOptions, type ChoiceOption, type DecisionAnswer, type DecisionQuestion, type DecisionsResult, type MessageItem } from '../../decide/client.js';
import { stableHash } from '../../decide/cache.js';
import {
  BODY_PARTS, EASINGS, GAZE_TARGETS, ROOT_MOVES, STEP_COUNTS, TURN_ANGLES, WEIGHT_SHIFTS,
  type AnimationScript, type BeatDecision, type BeatEasing, type BeatPlan, type BodyPart, type GazeTarget, type LeadPart, type LivelyProfile,
  type PersonalityProfile, type RootMove, type SequenceDecision, type Tempo, type WeightShift,
} from '../types.js';
import type { HumanoidDirector } from '../direct/director.js';
import { buildOptionSets, PART_LABEL, type OptionSets, type PoseOption } from '../direct/options.js';
import { HUMANOID_PREAMBLE } from '../direct/questions.js';
import { rulesBeatDecision } from '../direct/rules.js';
import { CYCLE_CHOICES, CYCLE_OPTIONS } from '../direct/script-decide.js';
import { locomotionAsks, STEPS_OPTIONS, TURN_OPTIONS, rulesSteps, rulesTurnDeg, stepsInstruction, turnInstruction } from '../direct/locomotion.js';
import { flourishQuestion, flourishQuestionName, mapFlourish, mapPersonality, personalityQuestions } from '../direct/personality-decide.js';
import { GAZE_CHOICES, GAZE_DESCRIPTIONS, WEIGHT_DESCRIPTIONS, livelyClipQuestions, mapLively, newSeed } from '../direct/lively-decide.js';
import { gazeTargetOf, scriptToPlan, weightOf } from '../direct/script.js';
import { formatTimeline, timelineToScript } from './script.js';
import { applyTreePicks, runTree, timelineTreeItems, treeCacheKey, type TreeReport } from '../direct/tree.js';
import {
  ACTION_SIZES, FINISH_OVERLAP_MS, HEAD_MIN_SIZE, LEAD_OFFSET_MS, MAX_OVERLAP_PAIRS, SIZE_FACTOR, TOGETHER_WINDOW_MS, TRACKS, TRACK_LABEL,
  visibleActions, type ActionDecision, type ActionSize, type OverlapDecision, type TimelineAction, type TimelineDecision, type TimelineScript, type TrackName,
} from './types.js';

// ---------------- names ----------------
export const actionQ = (id: string, slot: 'pose' | 'root' | 'steps' | 'turn' | 'weight' | 'size' | 'easing' | 'cycles' | 'gaze') => `${id}__${slot}`;
export const overlapQ = (n: number, slot: 'together' | 'lead' | 'order') => `o${n}__${slot}`;

export const SIZE_DESCRIPTIONS: Record<ActionSize, string> = {
  small: 'A hint of the pose, about 60% of the way (slight, subtle, small, shy, tired).',
  medium: 'A clear but relaxed version, about 80% of the way (everyday).',
  large: 'The full, emphatic pose (big, enthusiastic, showy, explicit).',
};
const opts = (values: readonly string[], d: Record<string, string>): ChoiceOption[] => values.map((v) => ({ value: v, description: d[v] }));
/** Repeating-gesture words: ask the cycles question. */
export const REPEAT_RE = /\b(wav\w*|nod\w*|shak\w*|beckon\w*|bounc\w*|tap\w*|clap\w*|pump\w*|march\w*|fidget\w*|drum\w*|repeat\w*|times|twice|again|back and forth|side to side|swing\w*|bob\w*|wiggl\w*|jiggl\w*)\b|\bx\s?\d\b|\d\s?x\b/i;

export const TIMELINE_NOTE =
  "The director wrote a LAYERED TIMELINE: each body part has its own track of actions with their own start/end seconds, so parts overlap " +
  '(the legs can keep walking while an arm waves; the head can glance in the middle of a gesture). For each action choose how that ONE part ' +
  "stages it; the other tracks are staged by their own actions. A part's pose is held through its action and relaxes afterwards unless the " +
  'action holds. Left and right are the character\'s own.';

// ---------------- state ----------------
export function buildTimelineState(plan: BeatPlan): string {
  return [`Prompt: ${JSON.stringify(plan.prompt)}`, '', TIMELINE_NOTE, '', formatTimeline(plan.script!)].join('\n');
}

/** Concurrent actions on other tracks (for the instruction's context). */
function concurrent(tl: TimelineScript, a: TimelineAction): string {
  const o = tl.actions.filter((x) => x.track !== a.track && x.start < a.end - 0.05 && x.end > a.start + 0.05);
  return o.length ? `Meanwhile: ${o.map((x) => `${TRACK_LABEL[x.track]} "${x.action}" (${x.start.toFixed(1)}-${x.end.toFixed(1)} s)`).join('; ')}.` : 'No other part acts at the same time.';
}

function label(tl: TimelineScript, a: TimelineAction): string {
  const b = tl.beats[a.beat];
  return `Action ${a.id} on the ${TRACK_LABEL[a.track]} track, ${a.start.toFixed(1)}-${a.end.toFixed(1)} s${b ? ` (beat ${a.beat + 1} "${b.label}")` : ''}: "${a.action}"${a.intent ? ` (${a.intent})` : ''}`;
}

/** Derived move tempo of an action: speed words, then the character's energy. */
export function actionTempo(a: Pick<TimelineAction, 'action' | 'easing'>, energy: number): Tempo {
  const t = a.action.toLowerCase();
  if (/\b(snap\w*|quick\w*|sharp\w*|sudden\w*|fast|jerk\w*|flinch\w*|startl\w*|brisk\w*|whip\w*)\b/.test(t)) return 'snappy';
  if (/\b(slow\w*|heav\w*|gentl\w*|careful\w*|weary|tired\w*|drag\w*|lazy|lazily|reluctant\w*|sink\w*|sag\w*)\b/.test(t)) return 'slow';
  return energy >= 0.72 ? 'snappy' : energy <= 0.3 ? 'slow' : 'normal';
}

// ---------------- overlap pairs ----------------
const PAIR_WEIGHT: Record<string, number> = {
  'legs|left_arm': 3, 'legs|right_arm': 3, 'legs|spine': 2.5, 'legs|head': 1,
  'spine|left_arm': 2, 'spine|right_arm': 2, 'spine|head': 1, 'head|left_arm': 1.2, 'head|right_arm': 1.2, 'left_arm|right_arm': 1.5,
};
const pairKey = (x: TrackName, y: TrackName) => (TRACKS.indexOf(x) <= TRACKS.indexOf(y) ? `${x}|${y}` : `${y}|${x}`);
/** a starts first (start, then track order). */
export const firstOf = (x: TimelineAction, y: TimelineAction) => (x.start < y.start || (x.start === y.start && TRACKS.indexOf(x.track) <= TRACKS.indexOf(y.track)) ? [x, y] : [y, x]) as [TimelineAction, TimelineAction];

/** The overlapping pairs worth asking about: different tracks, >= 0.2 s overlap, ranked by how likely they conflict. Pure. */
export function overlapPairs(tl: TimelineScript, max = MAX_OVERLAP_PAIRS): [TimelineAction, TimelineAction][] {
  const out: { p: [TimelineAction, TimelineAction]; w: number }[] = [];
  const acts = tl.actions;
  for (let i = 0; i < acts.length; i++) for (let j = i + 1; j < acts.length; j++) {
    const x = acts[i], y = acts[j];
    if (x.track === y.track) continue;
    const ov = Math.min(x.end, y.end) - Math.max(x.start, y.start);
    if (ov < 0.2) continue;
    const w = (PAIR_WEIGHT[pairKey(x.track, y.track)] ?? 1) + (Math.abs(x.start - y.start) <= TOGETHER_WINDOW_MS / 1000 ? 1 : 0) + Math.min(1, ov / 2);
    out.push({ p: firstOf(x, y), w });
  }
  return out.sort((a, b) => b.w - a.w || a.p[0].start - b.p[0].start).slice(0, max).map((x) => x.p);
}

// ---------------- questions ----------------
export interface TimelineAsk { questions: DecisionQuestion[]; pairs: [TimelineAction, TimelineAction][] }

export function actionQuestions(tl: TimelineScript, a: TimelineAction, sets: OptionSets): DecisionQuestion[] {
  const l = label(tl, a);
  const ctx = concurrent(tl, a);
  const qs: DecisionQuestion[] = [];
  const part = PART_LABEL[a.track];
  if (a.track === 'legs') {
    qs.push({ type: 'choice', name: actionQ(a.id, 'pose'), instructions: `${l}. ${ctx} Which legs pose does this action end in (or move through)? Use 'stand' for walking, turning and weight shifts with planted feet. If the action bends the knees (a curtsey, a dip, a knee bend, lowering the body), pick the knee-bend pose ('crouch' or deeper), not 'stand'.`, choices: sets.legs });
    qs.push({ type: 'choice', name: actionQ(a.id, 'root'), instructions: `${l}. How does the whole body move across the floor during this action?`, choices: sets.root });
    const asks = locomotionAsks(a.action);
    if (asks.steps) qs.push({ type: 'choice', name: actionQ(a.id, 'steps'), instructions: stepsInstruction(l), choices: STEPS_OPTIONS });
    if (asks.turn) qs.push({ type: 'choice', name: actionQ(a.id, 'turn'), instructions: turnInstruction(l), choices: TURN_OPTIONS });
    qs.push({ type: 'choice', name: actionQ(a.id, 'weight'), instructions: `${l}. Where does the body's weight go during this action (the hips lead, the feet stay planted unless it steps)?`, choices: opts(WEIGHT_SHIFTS, WEIGHT_DESCRIPTIONS) });
  } else {
    qs.push({ type: 'choice', name: actionQ(a.id, 'pose'), instructions: `${l}. ${ctx} Which ${part} pose stages this action's key pose?`, choices: sets[a.track] });
    qs.push({ type: 'choice', name: actionQ(a.id, 'size'), instructions: `${l}. The director marked it ${a.size}. How big is this movement, given the character and the words?`, choices: opts(ACTION_SIZES, SIZE_DESCRIPTIONS) });
  }
  qs.push({ type: 'choice', name: actionQ(a.id, 'easing'), instructions: `${l}. Which easing curve fits this movement? (director: ${a.easing})`, choices: sets.easing });
  if (a.cycles > 0 || REPEAT_RE.test(a.action)) {
    qs.push({ type: 'choice', name: actionQ(a.id, 'cycles'), instructions: `${l}. The director wrote ${a.cycles || 'no explicit'} repeat(s). If this part repeats a gesture (wave, nod, head shake, beckon, tap), how many times? Otherwise 'default'.`, choices: CYCLE_OPTIONS });
  }
  if (a.track === 'head') {
    qs.push({ type: 'choice', name: actionQ(a.id, 'gaze'), instructions: `${l}. ${ctx} Where do the eyes aim during this action?`, choices: opts(GAZE_CHOICES, GAZE_DESCRIPTIONS) });
  }
  return qs;
}

export function overlapQuestions(pairs: [TimelineAction, TimelineAction][]): DecisionQuestion[] {
  const qs: DecisionQuestion[] = [];
  pairs.forEach(([a, b], n) => {
    const da = `${a.id} (${TRACK_LABEL[a.track]}: "${a.action}", ${a.start.toFixed(1)}-${a.end.toFixed(1)} s)`;
    const db = `${b.id} (${TRACK_LABEL[b.track]}: "${b.action}", ${b.start.toFixed(1)}-${b.end.toFixed(1)} s)`;
    qs.push(
      { type: 'predicate', name: overlapQ(n, 'together'), instructions: `Actions ${da} and ${db} overlap in time. Can one person naturally do both at the same time, as written (no body part needed for both, balance kept)?` },
      {
        type: 'choice', name: overlapQ(n, 'lead'), instructions: `Actions ${da} and ${db}. Where they start close together, which part leads (moves first) and which follows a moment later?`,
        choices: [
          { value: 'a', description: `${a.id} leads: the ${TRACK_LABEL[a.track]} moves first, the ${TRACK_LABEL[b.track]} follows.` },
          { value: 'b', description: `${b.id} leads: the ${TRACK_LABEL[b.track]} moves first, the ${TRACK_LABEL[a.track]} follows.` },
          { value: 'together', description: 'They start at the same moment.' },
        ],
      },
      {
        type: 'choice', name: overlapQ(n, 'order'), instructions: `Actions ${da} and ${db}. Does one of them need to finish before the other can start?`,
        choices: [
          { value: 'free', description: 'No: they can overlap as written.' },
          { value: 'a_first', description: `${a.id} must finish before ${b.id} starts.` },
          { value: 'b_first', description: `${b.id} must finish before ${a.id} starts.` },
        ],
      },
    );
  });
  return qs;
}

export function buildTimelineQuestions(plan: BeatPlan, sets: OptionSets): TimelineAsk {
  const tl = plan.script!.timeline!;
  const questions: DecisionQuestion[] = [];
  for (const a of tl.actions) questions.push(...actionQuestions(tl, a, sets));
  const pairs = overlapPairs(tl);
  questions.push(...overlapQuestions(pairs));
  return { questions, pairs };
}

// ---------------- mapping ----------------
function choice(byName: Record<string, DecisionAnswer>, name: string, values: readonly string[]): { v: string; conf: number; dist: OptionProb[] } | undefined {
  const a = byName[name];
  return a?.type === 'choice' && values.includes(a.choice) ? { v: a.choice, conf: a.confidence, dist: a.probabilities as OptionProb[] } : undefined;
}

const KNEE_BEND_RE = /\b(curts(e)?y|curtsies|curtsying|bend(s|ing)? (both |the |his |her |their )?knees|knees? bend|dip(s|ping)?|bob(s|bing)? down|pli[eé]|genuflect)/i;
const STANDING_LEGS = new Set(['stand', 'stand_wide']);
const DOWN_RE = /\b(down|downward|floor|ground|feet|lower(s|ing)? (the |his |her |their )?(head|gaze|eyes)|bow(s|ing)?)\b/i;

/** Map one action's answers (rules fallback per missing slot). Times are the script's (resolveOverlaps moves them). */
export function mapAction(a: TimelineAction, byName: Record<string, DecisionAnswer>, sets: OptionSets, energy: number, refusals: string[]): ActionDecision {
  const probabilities: Record<string, OptionProb[]> = {};
  const confs: number[] = [];
  const rules = rulesBeatDecision(a.action, 0, sets);
  const get = (slot: Parameters<typeof actionQ>[1], values: readonly string[], dflt: string, conf = true): string => {
    const name = actionQ(a.id, slot);
    const c = choice(byName, name, values);
    if (c) {
      probabilities[name] = c.dist;
      if (conf) confs.push(c.conf);
      return c.v;
    }
    if (name in byName) refusals.push(name);
    return dflt;
  };
  const poseValues = sets[a.track].map((o) => o.value);
  const asked = (slot: Parameters<typeof actionQ>[1]) => actionQ(a.id, slot) in byName;
  const pose = get('pose', poseValues, rules.poses[a.track]);
  if (!asked('pose')) refusals.push(actionQ(a.id, 'pose'));
  const easing = get('easing', EASINGS, a.easing, false) as BeatEasing;
  const d: ActionDecision = {
    id: a.id, track: a.track, beat: a.beat, startMs: Math.round(a.start * 1000), endMs: Math.round(a.end * 1000),
    pose, size: 1, easing, tempo: actionTempo(a, energy), hold: a.hold, confidence: 1, probabilities,
  };
  if (a.track === 'legs') {
    const root = get('root', ROOT_MOVES, rules.root) as RootMove;
    d.root = root;
    if (root.startsWith('step_')) d.steps = Number(get('steps', STEP_COUNTS, String(nearestOf(STEP_COUNTS, rulesSteps(a.action))), false));
    else if (asked('steps')) get('steps', STEP_COUNTS, '1', false);
    if (root.startsWith('turn_')) d.turnDeg = Number(get('turn', TURN_ANGLES, String(rulesTurnDeg(a.action)), false));
    else if (asked('turn')) get('turn', TURN_ANGLES, '90', false);
    d.weight = get('weight', WEIGHT_SHIFTS, weightOf({ weightShift: a.action }), false) as WeightShift;
    // a walk / turn never leaves the legs in a stride pose
    if (root !== 'stay' && root !== 'hop' && !['stand', 'stand_wide', 'march'].includes(pose)) d.pose = 'stand';
    // a written knee bend (curtsey, dip) staged as plain standing reads as nothing: bend the knees (the beat path's pick)
    if ((root === 'stay' || root === 'hop') && STANDING_LEGS.has(d.pose) && KNEE_BEND_RE.test(a.action)) d.pose = 'crouch';
  } else {
    const size = get('size', ACTION_SIZES, a.size, false) as ActionSize;
    // a head action aims the eyes at something: a small one still has to land on its target
    d.size = a.track === 'head' ? Math.max(HEAD_MIN_SIZE, SIZE_FACTOR[size]) : SIZE_FACTOR[size];
    // a bow scaled to 82% reads as a lean: unless the director asked for a small one, it goes all the way
    if (a.track === 'spine' && pose === 'bow' && size !== 'small') d.size = 1;
  }
  if (actionQ(a.id, 'cycles') in byName || a.cycles > 0) {
    const c = get('cycles', CYCLE_CHOICES, a.cycles > 0 ? String(nearestOf(['1', '2', '3', '4', '6', '8'], a.cycles)) : 'default', false);
    if (c !== 'default') d.cycles = Number(c);
  }
  if (a.track === 'head') {
    d.gaze = get('gaze', GAZE_CHOICES, gazeTargetOf({ gaze: a.action }), false) as GazeTarget;
    // a written "look down" with the eyes kept on the viewer gets capped under the dead-beat threshold (the
    // gaze-to-viewer cap in lively/pose.ts capEmotion): when the text itself says down, the eyes go down too
    if (d.pose === 'look_down' && d.gaze !== 'down' && DOWN_RE.test(a.action)) d.gaze = 'down';
  }
  d.confidence = confs.length ? Math.min(...confs) : 0;
  return d;
}

function nearestOf(values: readonly string[], x: number): number {
  return values.map(Number).reduce((best, v) => (Math.abs(v - x) < Math.abs(best - x) ? v : best), Number(values[0]));
}

/** Shift one action later by dMs (keeping its duration) and push the later actions on its track so they stay sequential. */
function shiftAction(acts: ActionDecision[], id: string, dMs: number): void {
  const a = acts.find((x) => x.id === id);
  if (!a || dMs <= 0) return;
  a.startMs += dMs;
  a.endMs += dMs;
  let prev = a;
  for (const n of acts.filter((x) => x.track === a.track && x.startMs >= a.startMs - dMs && x !== a).sort((x, y) => x.startMs - y.startMs)) {
    if (n.startMs < prev.endMs) {
      const d = prev.endMs - n.startMs;
      n.startMs += d;
      n.endMs += d;
    }
    prev = n;
  }
}

/**
 * Apply the overlap answers to the actions' times (mutates `acts`; returns the per-pair decisions). Rules, per pair in
 * rank order:
 *  - order a_first (or P(together) < 0.35 with order free): b starts when a is FINISH_OVERLAP_MS from its end;
 *  - order b_first: a waits for b the same way;
 *  - otherwise, when the two start within TOGETHER_WINDOW_MS: the leader keeps its start and the follower starts at
 *    least LEAD_OFFSET_MS after it ('together' leaves both).
 * Pure apart from the mutation.
 */
export function resolveOverlaps(acts: ActionDecision[], pairs: [TimelineAction, TimelineAction][], byName: Record<string, DecisionAnswer>, refusals: string[] = []): OverlapDecision[] {
  const out: OverlapDecision[] = [];
  pairs.forEach(([pa, pb], n) => {
    const tq = byName[overlapQ(n, 'together')];
    const together = tq?.type === 'predicate' && Number.isFinite(tq.probability) ? tq.probability : 1;
    if (!(tq?.type === 'predicate') && overlapQ(n, 'together') in byName) refusals.push(overlapQ(n, 'together'));
    const lead = (choice(byName, overlapQ(n, 'lead'), ['a', 'b', 'together'])?.v ?? 'together') as OverlapDecision['lead'];
    const order = (choice(byName, overlapQ(n, 'order'), ['free', 'a_first', 'b_first'])?.v ?? 'free') as OverlapDecision['order'];
    const a = acts.find((x) => x.id === pa.id), b = acts.find((x) => x.id === pb.id);
    let shiftMs = 0;
    if (a && b) {
      const seq = order === 'a_first' || (order === 'free' && together < 0.35) ? 'a' : order === 'b_first' ? 'b' : null;
      if (seq === 'a') {
        const want = a.endMs - FINISH_OVERLAP_MS;
        if (b.startMs < want) { shiftMs = want - b.startMs; shiftAction(acts, b.id, shiftMs); }
      } else if (seq === 'b') {
        const want = b.endMs - FINISH_OVERLAP_MS;
        if (a.startMs < want) { shiftMs = want - a.startMs; shiftAction(acts, a.id, shiftMs); }
      } else if (Math.abs(a.startMs - b.startMs) <= TOGETHER_WINDOW_MS && lead !== 'together') {
        const [l, f] = lead === 'a' ? [a, b] : [b, a];
        const want = l.startMs + LEAD_OFFSET_MS;
        if (f.startMs < want) { shiftMs = want - f.startMs; shiftAction(acts, f.id, shiftMs); }
      }
    }
    out.push({ a: pa.id, b: pb.id, together: Math.round(together * 1000) / 1000, lead, order, shiftMs });
  });
  return out;
}

/** All of a timeline's answers -> TimelineDecision. */
export function mapTimeline(plan: BeatPlan, byName: Record<string, DecisionAnswer>, sets: OptionSets, pairs: [TimelineAction, TimelineAction][], refusals: string[] = []): TimelineDecision {
  const script = plan.script!;
  const tl = script.timeline!;
  const acts = tl.actions.map((a) => mapAction(a, byName, sets, script.character.energy, refusals));
  const overlaps = resolveOverlaps(acts, pairs, byName, refusals);
  return { version: 4, actions: acts, overlaps };
}

// ---------------- derived beats (UI, judges, router) ----------------
const LEAD_OF: Record<TrackName, LeadPart> = { legs: 'hips', spine: 'chest', head: 'head', left_arm: 'left_arm', right_arm: 'right_arm' };

/**
 * Per-beat summary of a timeline decision: each part's pose is the pose of its action in that beat (else the pose it
 * holds at the beat's middle, else rest); root / steps / gaze / weight from the beat's legs and head actions. System 0
 * does not compile these when the decision has a timeline; the dashboard, the judges and the router read them. Pure.
 */
export function deriveBeatDecisions(script: AnimationScript, tld: TimelineDecision): BeatDecision[] {
  const tl = script.timeline!;
  return tl.beats.map((b, i) => {
    const mine = tld.actions.filter((a) => a.beat === i).sort((x, y) => x.startMs - y.startMs);
    const mid = ((b.start + b.end) / 2) * 1000;
    const poses = {} as Record<BodyPart, string>;
    const active: Partial<Record<BodyPart, boolean>> = {};
    for (const t of TRACKS) {
      const own = mine.filter((a) => a.track === t);
      const at = own.length ? own[own.length - 1] : tld.actions.find((a) => a.track === t && a.startMs <= mid && (a.endMs >= mid || a.hold));
      poses[t] = at?.pose ?? (t === 'legs' ? 'stand' : t === 'head' ? 'neutral' : t === 'spine' ? 'upright' : 'rest');
      active[t] = own.length > 0;
    }
    const legs = mine.find((a) => a.track === 'legs' && a.root && a.root !== 'stay') ?? mine.find((a) => a.track === 'legs');
    const head = mine.find((a) => a.track === 'head');
    const main = mine[0];
    const bs = script.beats[i];
    const probabilities: Record<string, OptionProb[]> = {};
    for (const a of mine) Object.assign(probabilities, a.probabilities);
    const la = mine.some((a) => a.track === 'left_arm'), ra = mine.some((a) => a.track === 'right_arm');
    const cyc = mine.find((a) => a.cycles !== undefined)?.cycles;
    const d: BeatDecision = {
      beatIndex: i, poses, root: legs?.root ?? 'stay', tempo: main?.tempo ?? 'normal', easing: main?.easing ?? 'ease_in_out', hold: 'short',
      confidence: mine.length ? Math.min(...mine.map((a) => a.confidence)) : 1, probabilities, active,
      hand: la && ra ? 'both' : ra ? 'right' : la ? 'left' : 'none', lead: main ? LEAD_OF[main.track] : 'hips',
      timing: { moveMs: Math.round(((bs?.endS ?? b.start + 1) - (bs?.startS ?? b.start)) * 1000), holdMs: Math.round((bs?.holdS ?? 0) * 1000) },
      returnToRest: mine.length > 0 && mine.every((a) => !a.hold),
      ...(legs?.steps !== undefined ? { steps: legs.steps } : {}), ...(legs?.turnDeg !== undefined ? { turnDeg: legs.turnDeg } : {}),
      ...(head?.gaze ? { gaze: head.gaze } : {}), ...(legs?.weight ? { weight: legs.weight } : {}),
      ...(cyc !== undefined ? { cycles: cyc } : {}),
    };
    const customs = mine.flatMap((a) => a.customPoses ?? []);
    if (customs.length) d.customPoses = customs;
    return d;
  });
}

// ---------------- director ----------------
export interface TimelineDirectorOptions {
  call?: CallOptions;
  callFn?: typeof callDecisions;
  /** Also ask the personality knobs + a flourish per beat (default true). */
  personality?: boolean;
  /** Also ask the clip-level liveliness questions (default true). */
  lively?: boolean;
  /** On a failed request, stage the timeline with the keyword rules instead of throwing (default true). */
  rulesOnError?: boolean;
  log?: (m: string) => void;
  /** Decision tree mode (docs/tree.md): true = always, false = never, absent = when plan.decisionTree === 'tree'. */
  tree?: boolean;
}

export interface TimelineDecisionsRaw {
  mode: 'timeline';
  calls: { model?: string; usage?: unknown; latencyMs: number }[];
  refusals: string[];
  questionCount: number;
  /** Question counts by kind (actions / overlaps / personality / lively). */
  questionKinds: Record<string, number>;
  error?: string;
  /** Decision tree passes (docs/tree.md), when the tree mode ran. */
  tree?: TreeReport;
}

/** Plan (with script.timeline) -> SequenceDecision with `timeline` + derived beats, in ONE Decisions request. */
export class TimelineDirector implements HumanoidDirector {
  name = 'timeline';
  constructor(readonly opts: TimelineDirectorOptions = {}) {}

  questionsFor(plan: BeatPlan, poses: PoseOption[]): { state: string; questions: DecisionQuestion[]; pairs: [TimelineAction, TimelineAction][]; kinds: Record<string, number> } {
    const sets = buildOptionSets(poses);
    const script = plan.script!;
    const ask = buildTimelineQuestions(plan, sets);
    const kinds: Record<string, number> = { actions: ask.questions.length - ask.pairs.length * 3, overlaps: ask.pairs.length * 3 };
    const questions = [...ask.questions];
    if (this.opts.personality !== false) {
      const pq = personalityQuestions(script, plan.prompt, plan.userPersonality);
      const fq = plan.beats.filter((b) => script.beats[b.index]).map((b) => flourishQuestion(b, plan.beats.length, script.beats[b.index], script, plan.userPersonality));
      questions.push(...pq, ...fq);
      kinds.personality = pq.length + fq.length;
    }
    if (this.opts.lively !== false) {
      const lq = livelyClipQuestions(script, plan.prompt, plan.userPersonality);
      questions.push(...lq);
      kinds.lively = lq.length;
    }
    return { state: buildTimelineState(plan), questions, pairs: ask.pairs, kinds };
  }

  async decide(inputPlan: BeatPlan, poses: PoseOption[]): Promise<SequenceDecision> {
    let plan = inputPlan;
    const t0 = performance.now();
    if (!plan.script?.timeline) throw new Error('TimelineDirector needs plan.script.timeline');
    const script = plan.script;
    const sets = buildOptionSets(poses);
    const { state, questions, pairs, kinds } = this.questionsFor(plan, poses);
    const raw: TimelineDecisionsRaw = { mode: 'timeline', calls: [], refusals: [], questionCount: questions.length, questionKinds: kinds };
    let byName: Record<string, DecisionAnswer> = {};
    let r: DecisionsResult | undefined;
    const input: MessageItem[] = [{ role: 'developer', content: HUMANOID_PREAMBLE }, { role: 'user', content: state }];
    try {
      r = await (this.opts.callFn ?? callDecisions)({ input, questions, prompt_cache_key: `tl1-${stableHash(state, questions).slice(0, 40)}` }, { timeoutMs: 30_000, ...(this.opts.call ?? {}) });
      byName = r.byName;
      raw.calls.push({ model: r.model, usage: r.usage, latencyMs: r.latencyMs });
    } catch (e) {
      if (this.opts.rulesOnError === false) throw e;
      raw.error = (e as Error).message;
      this.opts.log?.(`timeline decisions failed (${raw.error}); staging with rules`);
    }
    if (r && (this.opts.tree === true || (this.opts.tree !== false && plan.decisionTree === 'tree'))) {
      // decision tree mode (docs/tree.md): re-decide each action's pose knowing the concurrent actions up and across the body
      try {
        const items = timelineTreeItems(script.timeline!.actions, sets, byName, (t) => TRACK_LABEL[t as TrackName]);
        const t = await runTree(items, async (note, tqs) => {
          const tr = await (this.opts.callFn ?? callDecisions)({ input: [...input, { role: 'user', content: note }], questions: tqs, prompt_cache_key: treeCacheKey(state) }, { timeoutMs: 30_000, ...(this.opts.call ?? {}) });
          raw.calls.push({ model: tr.model, usage: tr.usage, latencyMs: tr.latencyMs });
          return tr;
        });
        raw.tree = t.report;
        byName = applyTreePicks(byName, t.items, t.dists);
      } catch (e) {
        this.opts.log?.(`timeline tree failed (${(e as Error).message}); keeping the flat picks`);
      }
    }
    const tld0 = mapTimeline(plan, byName, sets, pairs, raw.refusals);
    // beats whose actions all stage as no-ops fold into a neighbour (a beat must show on the body)
    const fold = foldIdleBeats(script, tld0);
    const tld = fold?.tld ?? tld0;
    if (fold) plan = { ...plan, ...scriptToPlan(fold.script, plan.prompt, { latencyMs: plan.latencyMs, ...(plan.costUsd !== undefined ? { costUsd: plan.costUsd } : {}) }), ...(plan.scriptWriter ? { scriptWriter: plan.scriptWriter } : {}) };
    const beats = deriveBeatDecisions(plan.script!, tld);
    let personality: PersonalityProfile | undefined;
    let lively: LivelyProfile | undefined;
    if (this.opts.personality !== false && r) {
      const m = mapPersonality(byName, plan.script!);
      raw.refusals.push(...m.refusals);
      personality = m.profile;
      for (const b of beats) {
        const old = fold ? fold.oldOf[b.beatIndex].find((o) => mapFlourish(byName, o).flourish) ?? fold.oldOf[b.beatIndex][0] : b.beatIndex;
        const f = mapFlourish(byName, old);
        if (f.flourish) { b.flourish = f.flourish; b.probabilities[flourishQuestionName(b.beatIndex)] = f.dist!; }
      }
    }
    if (this.opts.lively !== false) {
      const seed = (plan.seed ?? newSeed()) >>> 0;
      const m = mapLively(byName, plan.script!, seed);
      if (r) raw.refusals.push(...m.refusals);
      lively = m.profile;
    }
    const latencyMs = r ? raw.calls.reduce((s, c) => s + c.latencyMs, 0) : performance.now() - t0;
    return {
      prompt: plan.prompt, plan, beats, source: r ? 'decisions_api' : 'rules',
      confidence: beats.length ? Math.min(...beats.map((b) => b.confidence)) : 1,
      latencyMs, costUsd: r ? (r.costUsd ?? 0) + (raw.tree?.costUsd ?? 0) : 0, inputTokens: r ? (r.usage?.input_tokens ?? 0) + (raw.tree?.inputTokens ?? 0) : 0,
      raw, timeline: tld,
      ...(personality ? { personality } : {}), ...(lively ? { lively } : {}),
    };
  }
}

/** Beats shorter than this (s) fold into the next beat. */
export const MIN_BEAT_S = 0.6;

/**
 * Fold beats whose actions are all invisible (e.g. "looks ahead" staged as a neutral head) into the next beat (the
 * previous one for the last beat): their actions join it and its span grows. Returns undefined when nothing folds.
 * oldOf[new beat] = the old beat indices merged into it.
 */
export function foldIdleBeats(script: AnimationScript, tld: TimelineDecision): { script: AnimationScript; tld: TimelineDecision; oldOf: number[][] } | undefined {
  const tl = script.timeline!;
  const n = tl.beats.length;
  if (n < 2) return undefined;
  const vis = visibleActions(tld.actions);
  // a beat folds when nothing in it shows, or when it is a sub-MIN_BEAT_S lead-in (it reads as the start of the next)
  const idle = tl.beats.map((b, i) => !tld.actions.some((a) => a.beat === i && vis.has(a.id)) || (b.end - b.start < MIN_BEAT_S && i + 1 < n));
  if (!idle.some(Boolean) || idle.every(Boolean)) return undefined;
  const target = tl.beats.map((_, i) => i);
  for (let i = 0; i < n; i++) {
    if (!idle[i]) continue;
    let j = i + 1;
    while (j < n && idle[j]) j++;
    if (j >= n) { j = i - 1; while (j >= 0 && idle[j]) j--; }
    target[i] = j;
  }
  const kept = tl.beats.map((_, i) => i).filter((i) => !idle[i]);
  const newIndex = (old: number) => kept.indexOf(target[old]);
  const beats = kept.map((k) => {
    const merged = tl.beats.filter((_, i) => target[i] === k);
    return { ...tl.beats[k], start: Math.min(...merged.map((b) => b.start)), end: Math.max(...merged.map((b) => b.end)) };
  });
  const actions = tl.actions.map((a) => ({ ...a, beat: newIndex(a.beat) }));
  const tl2: TimelineScript = { ...tl, beats, actions, notes: [...(tl.notes ?? []), `folded ${idle.filter(Boolean).length} beat(s) with no visible action into a neighbour`] };
  const script2 = timelineToScript({ character: script.character }, tl2);
  const oldOf = kept.map((k) => tl.beats.map((_, i) => i).filter((i) => target[i] === k));
  return { script: script2, tld: { ...tld, actions: tld.actions.map((a) => ({ ...a, beat: newIndex(a.beat) })) }, oldOf };
}

/** Re-derive the summary beats after editing a timeline decision (feedback, self-correct). */
export function withTimeline(d: SequenceDecision, tld: TimelineDecision, script?: AnimationScript): SequenceDecision {
  const sc = script ?? d.plan.script!;
  const beats = deriveBeatDecisions(sc, tld).map((b) => {
    const old = d.beats.find((x) => x.beatIndex === b.beatIndex);
    return old?.flourish ? { ...b, flourish: old.flourish } : b;
  });
  return { ...d, plan: script ? { ...d.plan, script } : d.plan, beats, timeline: tld };
}

