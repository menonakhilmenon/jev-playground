// System 1 on the script path: the Decisions API reads the director's script (script.ts) instead of guessing details
// from a beat phrase.
//
// Per beat (all in the one sequence request, see decisions.ts):
//   - the 9 BEAT_SLOTS choices, each with that part's script direction in its instructions (tempo/hold see the
//     script's seconds, easing sees anticipation/accent, root sees the legs direction and weight shift);
//   - b{i}__lead (choice hips|chest|head|right_arm|left_arm) -> BeatDecision.lead -> System 0 overlap chain driver;
//   - b{i}__cycles (choice default|1|2|3|4|6|8) -> BeatDecision.cycles, the repeat count of a cyclic pose;
//   - script validation predicates b{i}__stageable and b{i}__matches_prompt (ScriptDirector repairs failing beats);
//   - the body-part mask, by ScriptMaskMode:
//       'derive' (default): active = the direction is not "hold"; hand = the script's dominantHand; no questions.
//       'hybrid': like derive, but a "subtle" direction ("tilts slightly") is asked as b{i}__moves_{part}.
//       'ask':    the 5 moves predicates (with the direction in the instruction) + the hand choice, like the phrase path.
//     System 0's resolveMask consistency rules run on top in every mode.
// Beat confidence (router escalation) = min over the confidence slots of the ACTIVE parts (+ root): a held part's
// pick is not rendered, so its confidence does not matter.
// Script timing/returnToRest are copied onto the BeatDecision (withScript), with seconds clamped to the timing-study
// ranges for the chosen tempo (compile.ts clamps again).
import type { ChoiceOption, DecisionAnswer, DecisionQuestion } from '../../decide/client.js';
import { MAX_QUESTIONS } from '../../decide/questions.js';
import type { AnimationScript, Beat, BeatDecision, BeatPlan, BeatScript, BodyPart, LeadPart, SequenceDecision } from '../types.js';
import { BODY_PARTS, LEAD_PARTS } from '../types.js';
import { scriptHoldMs, scriptMoveMs } from '../compile.js';
import type { HumanoidDirector } from './director.js';
import { BEAT_SLOTS, PART_LABEL, questionName, type BeatSlot, type OptionSets, type PoseOption } from './options.js';
import { beatLabel } from './questions.js';
import { HAND_DESCRIPTIONS, HANDS, handQuestionName, movesQuestionName, predicateDist, resolveMask, type Hand, type MaskInput } from './mask.js';
import { locomotionAsks, locomotionQuestions, WALK_TEMPO_NOTE } from './locomotion.js';
import { anchorWriteOn, beatSeconds, isAmbiguousDirection, isHoldDirection, type RepairRequest, type ScriptCallStats, type ScriptWriter } from './script.js';
import { planAnchor } from '../anchor/types.js';
import { keyPose } from '../anchor/card.js';
import { cycleParts, keyParts, reviewedParts } from '../anchor/stage.js';

export type ScriptMaskMode = 'derive' | 'hybrid' | 'ask';

// ---------------- question names / options ----------------
export const leadQuestionName = (i: number) => `b${i}__lead`;
export const cyclesQuestionName = (i: number) => `b${i}__cycles`;
export const stageableQuestionName = (i: number) => `b${i}__stageable`;
export const matchesQuestionName = (i: number) => `b${i}__matches_prompt`;

export const LEAD_DESCRIPTIONS: Record<LeadPart, string> = {
  hips: 'The pelvis and weight initiate (bows, sitting, standing up, steps, jumps); torso, head and arms follow.',
  chest: 'The chest/torso initiates (shrugs, leans, sighs, startles, stretches); head and arms follow.',
  head: 'The head and gaze initiate (looking, nodding, reacting to something seen); the body follows.',
  right_arm: "The character's right arm initiates (waves, points, reaches with the right hand); the body follows.",
  left_arm: "The character's left arm initiates (waves, points, reaches with the left hand); the body follows.",
};
export const LEAD_OPTIONS: ChoiceOption[] = LEAD_PARTS.map((v) => ({ value: v, description: LEAD_DESCRIPTIONS[v] }));

/** Repeat-count choices for a cyclic pose ('default' = no explicit count: timing from the script's hold). */
export const CYCLE_CHOICES = ['default', '1', '2', '3', '4', '6', '8'] as const;
export const CYCLE_OPTIONS: ChoiceOption[] = CYCLE_CHOICES.map((v) => ({
  value: v,
  description: v === 'default' ? 'No explicit count in the direction (or no repeating gesture).' : `Repeat the gesture about ${v} time${v === '1' ? '' : 's'}.`,
}));

/** Questions per beat on the script path (mask 'derive'): 9 slots + lead + cycles + 2 validation predicates (+ 0-2 locomotion questions). */
export const SCRIPT_QUESTIONS_PER_BEAT = BEAT_SLOTS.length + 4;

// ---------------- instructions ----------------
const quote = (s: string) => `"${s.replace(/"/g, "'")}"`;
function direction(bs: BeatScript, part: BodyPart): string {
  const d = bs.body[part];
  return isHoldDirection(d) ? 'hold (not involved: it keeps its previous pose)' : quote(d);
}
function activeDirections(bs: BeatScript): string {
  const parts = BODY_PARTS.filter((p) => !isHoldDirection(bs.body[p]));
  return parts.length ? parts.map((p) => `${PART_LABEL[p]}: ${quote(bs.body[p])}`).join('; ') : 'every part holds';
}

export function scriptSlotInstruction(beat: Beat, total: number, slot: BeatSlot, bs: BeatScript, script: AnimationScript): string {
  const b = beatLabel(beat, total);
  const { moveS, holdS } = beatSeconds(bs);
  switch (slot) {
    case 'head':
    case 'spine':
    case 'left_arm':
    case 'right_arm':
      return `${b}. Director's note for the ${PART_LABEL[slot]}: ${direction(bs, slot)}. Which ${PART_LABEL[slot]} pose stages this direction best?`;
    case 'legs':
      return `${b}. Director's note for the legs: ${direction(bs, 'legs')}. Which legs pose? Use 'stand' unless the direction needs the legs.`;
    case 'root':
      return `${b}. Director's notes: legs ${direction(bs, 'legs')}, weight shift ${quote(bs.weightShift)}. How does the whole body move across the floor during this beat?`;
    case 'tempo':
      // a walk's total time grows with its step count: judge its pace per step (locomotion.ts WALK_TEMPO_NOTE)
      if (locomotionAsks(`${beat.phrase} ${bs.action} ${bs.body.legs}`).steps) {
        return `${b}. ${WALK_TEMPO_NOTE} (character energy ${script.character.energy.toFixed(2)}, accent ${bs.accent}, legs ${direction(bs, 'legs')}).`;
      }
      return `${b}. The script times the move at ${moveS} s (character energy ${script.character.energy.toFixed(2)}, accent ${bs.accent}). ` +
        'How fast should this beat\'s movement be? (snappy ~0.4-0.9 s, normal ~0.6-1.6 s, slow ~0.9-2.5 s)';
    case 'easing':
      // A "small" anticipation is a subtle preparatory shift any natural easing allows; only a big wind-up or a
      // snappy accent asks for anticipate_overshoot (measured: framing "small" as a wind-up doubled overshoot picks
      // and the smoothness pops that come with them).
      return `${b}. Script: ${bs.anticipation === 'big' ? 'a big wind-up before the move' : bs.anticipation === 'small' ? 'a small preparatory shift (not a wind-up)' : 'no anticipation'}, ${bs.accent} accent. ` +
        "Which easing curve fits this beat's movement? Use anticipate_overshoot only for a big wind-up or a cartoony, emphatic action.";
    case 'hold':
      return `${b}. The script holds the arrived pose for ${holdS} s. How long is the beat's final pose held before the next beat starts?`;
  }
}

export function scriptBeatQuestions(beat: Beat, total: number, sets: OptionSets, bs: BeatScript, script: AnimationScript, prompt: string, maskMode: ScriptMaskMode = 'derive'): DecisionQuestion[] {
  const i = beat.index;
  const label = beatLabel(beat, total);
  const qs: DecisionQuestion[] = BEAT_SLOTS.map((slot) => ({
    type: 'choice' as const,
    name: questionName(i, slot),
    instructions: scriptSlotInstruction(beat, total, slot, bs, script),
    choices: sets[slot],
  }));
  qs.push(
    { type: 'choice', name: leadQuestionName(i), instructions: `${label}. Directions: ${activeDirections(bs)}. The script says the ${bs.lead.replace('_', ' ')} leads. Which body part initiates this beat's movement (the rest follows)?`, choices: LEAD_OPTIONS },
    { type: 'choice', name: cyclesQuestionName(i), instructions: `${label}. Directions: ${activeDirections(bs)}; hold ${beatSeconds(bs).holdS} s. If a direction states or clearly implies how many times a repeating gesture (wave, nod, head shake, beckon, march) repeats, choose that count; otherwise 'default'.`, choices: CYCLE_OPTIONS },
    { type: 'predicate', name: stageableQuestionName(i), instructions: `${label}. Directions: ${activeDirections(bs)}. Can one humanoid character physically perform this beat as directed on a flat floor (standing, stepping, walking or turning), using the available body poses (the options of the pose questions)?` },
    { type: 'predicate', name: matchesQuestionName(i), instructions: `${label}. Directions: ${activeDirections(bs)}. Does this beat, as directed, faithfully perform its part of the user's prompt ${quote(prompt)} (right action, right hand or side, right emotion, right place in the order)?` },
  );
  // root motion amount (steps / turn angle), only when the beat's action or legs direction mentions travel/turning
  qs.push(...locomotionQuestions(i, label, `${beat.phrase} ${bs.action} ${bs.body.legs} ${bs.weightShift}`, `Director's notes: action ${quote(bs.action)}, legs ${direction(bs, 'legs')}`));
  if (maskMode === 'ask') {
    for (const part of BODY_PARTS) {
      qs.push({ type: 'predicate', name: movesQuestionName(i, part), instructions: `${label}. Director's note for the ${PART_LABEL[part]}: ${direction(bs, part)}. Must the ${PART_LABEL[part]} visibly change pose to perform this beat? Answer no if it can stay as it was.` });
    }
    qs.push({ type: 'choice', name: handQuestionName(i), instructions: `${label}. Directions: ${activeDirections(bs)}; the script's dominant hand is ${bs.dominantHand}. Which hand(s) perform this beat's hand or arm gesture?`, choices: HANDS.map((h) => ({ value: h, description: HAND_DESCRIPTIONS[h] })) });
  } else if (maskMode === 'hybrid') {
    for (const part of BODY_PARTS) {
      if (!isAmbiguousDirection(bs.body[part])) continue;
      qs.push({ type: 'predicate', name: movesQuestionName(i, part), instructions: `${label}. Director's note for the ${PART_LABEL[part]}: ${direction(bs, part)}. Is this change big enough that the ${PART_LABEL[part]} should visibly change to a different pose? Answer no if a subtle adjustment of its current pose is enough.` });
    }
  }
  return qs;
}

export function buildScriptSequenceQuestions(plan: BeatPlan, sets: OptionSets, maskMode: ScriptMaskMode = 'derive'): DecisionQuestion[] {
  const script = plan.script!;
  const out: DecisionQuestion[] = [];
  for (const beat of plan.beats) {
    const bs = script.beats[beat.index];
    if (!bs) continue;
    const qs = scriptBeatQuestions(beat, plan.beats.length, sets, bs, script, plan.prompt, maskMode);
    if (out.length + qs.length > MAX_QUESTIONS) break;
    out.push(...qs);
  }
  return out;
}

// ---------------- mapping ----------------
export interface ScriptValidation { stageable?: number; matchesPrompt?: number }

/** Script seconds -> clamped ms for the chosen tempo. */
export function scriptTiming(bs: BeatScript, tempo: string): { moveMs: number; holdMs: number } {
  const { moveS, holdS } = beatSeconds(bs);
  return { moveMs: scriptMoveMs(tempo, moveS * 1000), holdMs: scriptHoldMs(holdS * 1000) };
}

/** Copy the script's timing / returnToRest (and lead, when the decision has none) onto a decision. Pure. */
export function withScript(d: BeatDecision, bs: BeatScript | undefined): BeatDecision {
  if (!bs) return d;
  return {
    ...d,
    lead: d.lead ?? bs.lead,
    timing: d.timing ?? scriptTiming(bs, d.tempo),
    returnToRest: d.returnToRest ?? bs.returnToRest,
    // script intensity (schema v2) -> pose amplitude in System 0; absent on older scripts (no key added)
    ...(bs.intensity && !d.intensity ? { intensity: { ...bs.intensity } } : {}),
  };
}

/** Apply withScript to every beat of a decision whose plan has a script (router: escalated/LLM beats). */
export function applyScript(plan: BeatPlan, beats: BeatDecision[]): BeatDecision[] {
  if (!plan.script) return beats;
  return beats.map((b) => withScript(b, plan.script!.beats[b.beatIndex]));
}

/** Probability of a predicate answer, or undefined. */
function predicate(byName: Record<string, DecisionAnswer>, name: string): number | undefined {
  const a = byName[name];
  return a?.type === 'predicate' && Number.isFinite(a.probability) ? a.probability : undefined;
}

/**
 * Map one beat's answers on the script path. `base` = mapBeatAnswers' result for the 9 slots (mask questions
 * excluded); this adds the mask (from the script and/or predicates), lead, cycles, timing, returnToRest and validation.
 */
export function mapScriptExtras(
  beat: Beat,
  bs: BeatScript,
  byName: Record<string, DecisionAnswer>,
  base: { decision: BeatDecision; refusals: string[]; confidences: Record<string, number> },
  confidenceSlots: readonly BeatSlot[],
): { decision: BeatDecision; refusals: string[]; confidences: Record<string, number>; maskNotes?: string[]; validation: ScriptValidation } {
  const i = beat.index;
  const d: BeatDecision = { ...base.decision, probabilities: { ...base.decision.probabilities } };
  const refusals = [...base.refusals];
  const confidences = { ...base.confidences };

  // mask
  const input: MaskInput = { pMoves: {} };
  for (const part of BODY_PARTS) {
    const name = movesQuestionName(i, part);
    const p = predicate(byName, name);
    if (p !== undefined) input.pMoves[part] = p;
    else {
      if (name in byName) refusals.push(name);
      input.pMoves[part] = isHoldDirection(bs.body[part]) ? 0 : 1;
    }
    d.probabilities[name] = predicateDist(input.pMoves[part]!);
  }
  const h = byName[handQuestionName(i)];
  if (h?.type === 'choice' && (HANDS as readonly string[]).includes(h.choice)) {
    input.hand = h.choice as Hand;
    d.probabilities[handQuestionName(i)] = h.probabilities;
    confidences[handQuestionName(i)] = h.confidence;
  } else input.hand = bs.dominantHand;
  const m = resolveMask(`${beat.phrase} ${beat.emotion ?? ''}`, d.root, input);
  d.active = m.active;
  d.hand = m.hand;

  // confidence over the active parts only (+ root and any non-part slots counted)
  const confs = confidenceSlots
    .filter((s) => !(BODY_PARTS as readonly string[]).includes(s) || m.active[s as BodyPart])
    .map((s) => confidences[questionName(i, s)] ?? 0);
  d.confidence = confs.length ? Math.min(...confs) : 1;

  // lead
  const la = byName[leadQuestionName(i)];
  if (la?.type === 'choice' && (LEAD_PARTS as readonly string[]).includes(la.choice)) {
    d.lead = la.choice as LeadPart;
    d.probabilities[leadQuestionName(i)] = la.probabilities;
    confidences[leadQuestionName(i)] = la.confidence;
  } else {
    if (leadQuestionName(i) in byName) refusals.push(leadQuestionName(i));
    d.lead = bs.lead;
  }
  // cycles
  const ca = byName[cyclesQuestionName(i)];
  if (ca?.type === 'choice' && (CYCLE_CHOICES as readonly string[]).includes(ca.choice)) {
    d.probabilities[cyclesQuestionName(i)] = ca.probabilities;
    confidences[cyclesQuestionName(i)] = ca.confidence;
    if (ca.choice !== 'default') d.cycles = Number(ca.choice);
  } else if (cyclesQuestionName(i) in byName) refusals.push(cyclesQuestionName(i));

  // validation
  const validation: ScriptValidation = {};
  for (const [key, name] of [['stageable', stageableQuestionName(i)], ['matchesPrompt', matchesQuestionName(i)]] as const) {
    const p = predicate(byName, name);
    if (p !== undefined) {
      validation[key] = p;
      d.probabilities[name] = predicateDist(p);
    } else if (name in byName) refusals.push(name);
  }

  const out = withScript(d, bs);
  return { decision: out, refusals, confidences, ...(m.notes.length ? { maskNotes: m.notes } : {}), validation };
}

// ---------------- repair loop ----------------
export interface ScriptDirectorOptions {
  /** Script-aware Decisions provider (HumanoidDecisionsProvider; it reads plan.script). */
  decisions: HumanoidDirector;
  /** Writer used to repair flagged beats; without it validation is only logged. */
  writer?: ScriptWriter;
  /** The slots the decision provider's beat confidence counts (its confidenceSlots; default all). */
  confidenceSlots?: readonly BeatSlot[];
  /** A beat is repaired when P(stageable) or P(matches_prompt) is below this. Default 0.5. */
  validationThreshold?: number;
  /** ...or when its active-part pose confidence is below this. Default 0.5 (= the router's tau: repair before escalating). */
  repairConfidence?: number;
  log?: (msg: string) => void;
}

export interface RepairLog {
  requests: RepairRequest[];
  accepted: boolean;
  /** Per repaired beat: min(stageable, matches, confidence) before/after. */
  before: number[];
  after?: number[];
  writer?: ScriptCallStats;
  /** Script of the rejected attempt (accepted: the plan's script is the repaired one). */
  error?: string;
}

interface DecisionsRawLike { validation?: Record<number, ScriptValidation>; [k: string]: unknown }

function validationOf(d: SequenceDecision): Record<number, ScriptValidation> {
  return ((d.raw ?? {}) as DecisionsRawLike).validation ?? {};
}

/** Card-staged parts out of the director's confidence (withCardConfidence): on unless HUMANOID_ANCHOR_WRITE=0 or HUMANOID_ANCHOR_CONF=0. Read at call time. */
export const cardConfidenceOn = (): boolean => anchorWriteOn() && process.env.HUMANOID_ANCHOR_CONF !== '0';

/**
 * Parts of each anchored beat that the card staging (anchor/stage.ts stageCard) poses from the move card, whatever the
 * library pick: every part the beat's key pose directs, and the parts that alternate with its cycle's other phase.
 * Beat index -> parts. Empty without an anchor. Pure.
 */
export function cardStagedPartsOf(plan: BeatPlan): Map<number, Set<BodyPart>> {
  const out = new Map<number, Set<BodyPart>>();
  const anchor = planAnchor(plan);
  if (!anchor) return out;
  anchor.beats.forEach((ba, i) => {
    const A = keyPose(anchor.card, ba?.key);
    if (!A) return;
    const B = ba.cycle ? keyPose(anchor.card, ba.cycle) : undefined;
    out.set(i, new Set([...keyParts(A), ...reviewedParts(A), ...(B ? [...cycleParts(A, B), ...reviewedParts(B)] : [])]));
  });
  return out;
}

/**
 * Anchored plans (HUMANOID_ANCHOR_WRITE on): a key beat's confidence leaves out the pose slots of the parts the card
 * staging poses from the card. The library has no pose for most card geometry (the Robot's 90-degree forearms), so
 * those picks are low-confidence on every run, which made the director rewrite every card beat (3.3-3.7 s on
 * robot_bow) and would make the router escalate them, although stageCard then replaces an off-card pick with a pose
 * solved from the card. Only raises a beat's confidence (the max of the old value and the min over the other slots'
 * confidences in raw.confidences; `slots` = the slots the decision provider counts, its confidenceSlots). Pure.
 */
export function withCardConfidence(d: SequenceDecision, plan: BeatPlan, slots: readonly BeatSlot[] = BEAT_SLOTS): SequenceDecision {
  if (!cardConfidenceOn()) return d;
  const staged = cardStagedPartsOf(plan);
  const conf = (d.raw as { confidences?: Record<string, number> } | undefined)?.confidences;
  if (!staged.size || !conf) return d;
  let changed = false;
  const beats = d.beats.map((b) => {
    const parts = staged.get(b.beatIndex);
    if (!parts) return b;
    const rest = slots.filter((s) => !(parts as Set<string>).has(s)).map((s) => conf[questionName(b.beatIndex, s)]).filter((x): x is number => typeof x === 'number');
    if (!rest.length) return b;
    const c = Math.max(b.confidence, Math.min(...rest));
    if (c === b.confidence) return b;
    changed = true;
    return { ...b, confidence: c };
  });
  return changed ? { ...d, beats, confidence: Math.min(...beats.map((b) => b.confidence)) } : d;
}

/** Beats to repair and why: failed validation predicates or low active-part pose confidence. Pure. */
export function findRepairs(d: SequenceDecision, plan: BeatPlan, vt = 0.5, confT = 0.5): RepairRequest[] {
  const cardParts = cardConfidenceOn() ? cardStagedPartsOf(plan) : new Map<number, Set<BodyPart>>();
  const val = validationOf(d);
  const out: RepairRequest[] = [];
  for (const b of d.beats) {
    const bs = plan.script?.beats[b.beatIndex];
    if (!bs) continue;
    const v = val[b.beatIndex] ?? {};
    const reasons: string[] = [];
    if (v.stageable !== undefined && v.stageable < vt) reasons.push(`the decision model doubts one character can stage it with the available poses (P=${v.stageable.toFixed(2)})`);
    if (v.matchesPrompt !== undefined && v.matchesPrompt < vt) reasons.push(`the decision model doubts it performs this part of the prompt (P=${v.matchesPrompt.toFixed(2)})`);
    if (b.confidence < confT) {
      for (const part of BODY_PARTS) {
        if (b.active?.[part] === false) continue;
        if (cardParts.get(b.beatIndex)?.has(part)) continue;
        const dist = b.probabilities[questionName(b.beatIndex, part)];
        const top = dist ? [...dist].sort((x, y) => y.probability - x.probability).slice(0, 2) : [];
        if (top.length && top[0].probability < confT) {
          reasons.push(`the ${PART_LABEL[part]} direction ${quote(bs.body[part])} maps to no clear pose (${top.map((o) => `${o.value} ${o.probability.toFixed(2)}`).join(' vs ')})`);
        }
      }
    }
    if (reasons.length) out.push({ beatIndex: b.beatIndex, reasons });
  }
  return out;
}

function beatScore(d: SequenceDecision, beatIndex: number): number {
  const v = validationOf(d)[beatIndex] ?? {};
  const b = d.beats.find((x) => x.beatIndex === beatIndex);
  return Math.min(v.stageable ?? 1, v.matchesPrompt ?? 1, b?.confidence ?? 0);
}

/**
 * Primary director for the script path: decide with the script; beats failing validation (or with low active-part
 * confidence) are rewritten by the ScriptWriter in ONE call and the sequence is re-decided once. The repaired result
 * is kept only if the flagged beats score better (min of stageable, matches_prompt, confidence); either way the
 * attempt is logged in raw.repair and its latency/cost are counted.
 */
export class ScriptDirector implements HumanoidDirector {
  name = 'script';
  constructor(readonly opts: ScriptDirectorOptions) {}

  async decide(plan: BeatPlan, poses: PoseOption[]): Promise<SequenceDecision> {
    const d0 = withCardConfidence(await this.opts.decisions.decide(plan, poses), plan, this.opts.confidenceSlots);
    if (!plan.script) return d0;
    const requests = findRepairs(d0, plan, this.opts.validationThreshold ?? 0.5, this.opts.repairConfidence ?? 0.5);
    if (!requests.length || !this.opts.writer) {
      return requests.length ? { ...d0, raw: { ...(d0.raw as object), repair: { requests, accepted: false, before: requests.map((r) => beatScore(d0, r.beatIndex)), error: 'no writer' } } } : d0;
    }
    const before = requests.map((r) => beatScore(d0, r.beatIndex));
    let log: RepairLog = { requests, accepted: false, before };
    let out = d0;
    let extraLatency = 0;
    let extraCost = 0;
    let extraTokens = 0;
    try {
      const rep = await this.opts.writer.repair(plan, requests);
      extraLatency += rep.stats.latencyMs;
      extraCost += rep.stats.costUsd;
      // the repaired plan keeps the run's seed (liveliness picks stay those of this run) and decision structure (docs/tree.md)
      const d1 = withCardConfidence(await this.opts.decisions.decide(plan.seed !== undefined || plan.decisionTree ? { ...rep.plan, ...(plan.seed !== undefined ? { seed: plan.seed } : {}), ...(plan.decisionTree ? { decisionTree: plan.decisionTree } : {}) } : rep.plan, poses), rep.plan, this.opts.confidenceSlots);
      extraLatency += d1.latencyMs;
      extraCost += d1.costUsd ?? 0;
      extraTokens += d1.inputTokens ?? 0;
      const after = requests.map((r) => beatScore(d1, r.beatIndex));
      const accepted = after.reduce((a, b) => a + b, 0) > before.reduce((a, b) => a + b, 0);
      log = { requests, accepted, before, after, writer: rep.stats };
      if (accepted) out = d1;
      this.opts.log?.(`script repair beats [${requests.map((r) => r.beatIndex + 1).join(',')}] ${accepted ? 'accepted' : 'rejected'}: ${before.map((x) => x.toFixed(2)).join(',')} -> ${after.map((x) => x.toFixed(2)).join(',')}`);
    } catch (e) {
      log.error = (e as Error).message;
      this.opts.log?.(`script repair failed: ${log.error}`);
    }
    const base = out === d0 ? d0 : out;
    return {
      ...base,
      latencyMs: d0.latencyMs + extraLatency,
      costUsd: (d0.costUsd ?? 0) + extraCost,
      inputTokens: (d0.inputTokens ?? 0) + extraTokens,
      raw: { ...(base.raw as object), repair: log },
    };
  }
}
