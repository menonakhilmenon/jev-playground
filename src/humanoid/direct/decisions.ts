// System 1: Decisions API director. Default mode sends ONE request for the whole sequence
// (9 choice questions per beat + 6 body-part mask questions, see mask.ts); 'sequential' mode sends one request per
// beat with earlier picks in the state.
import type { OptionProb } from '../../types.js';
import { LruCache, stableHash } from '../../decide/cache.js';
import { callDecisions, type CallOptions, type DecisionAnswer, type DecisionsResult, type MessageItem } from '../../decide/client.js';
import type { Beat, BeatDecision, BeatEasing, BeatPlan, BodyPart, Hold, RootMove, SequenceDecision, Tempo } from '../types.js';
import { BODY_PARTS, TEMPOS } from '../types.js';
import type { HumanoidDirector } from './director.js';
import { BEAT_SLOTS, buildOptionSets, defaultPose, questionName, TEMPO_DESCRIPTIONS, type BeatSlot, type OptionSets, type PoseOption } from './options.js';
import { beatQuestions, buildSequenceQuestions, buildSequentialState, HUMANOID_PREAMBLE } from './questions.js';
import { rulesBeatDecision } from './rules.js';
import { HANDS, handQuestionName, movesQuestionName, predicateDist, resolveMask, type Hand, type MaskInput } from './mask.js';
import { buildScriptSequenceQuestions, mapScriptExtras, scriptBeatQuestions, type ScriptMaskMode, type ScriptValidation } from './script-decide.js';
import { mapLocomotion } from './locomotion.js';
import { danceQuestions, danceTempoName, mapDance } from './dance-decide.js';
import { characterLine, flourishQuestion, flourishQuestionName, mapFlourish, mapPersonality, personalityQuestions } from './personality-decide.js';
import type { LivelyProfile, PersonalityProfile } from '../types.js';
import { livelyBeatQuestions, livelyClipQuestions, livelyQuestions, mapLively, mapLivelyBeat, newSeed, reseedLively } from './lively-decide.js';
import type { SegmentSource } from '../motionlib/library.js';
import type { MotionKind } from '../motionlib/types.js';
import { mapSegments, segmentQuestions, type SegmentMapResult } from '../motionlib/questions.js';
import { guardSegments, type GuardResult } from '../motionlib/guard.js';
import { applyTreePicks, beatTreeItems, runTree, treeCacheKey, type TreeOptions, type TreeReport } from './tree.js';

export type DecisionsMode = 'single' | 'sequential';

export interface HumanoidDecisionsOptions {
  mode?: DecisionsMode; // default 'single'
  call?: CallOptions;
  /** Swap the transport (tests / probes). Defaults to callDecisions. */
  callFn?: typeof callDecisions;
  /** Send prompt_cache_key = hash(state, questions). Default true. */
  promptCacheKey?: boolean;
  cacheSize?: number; // in-process LRU of whole SequenceDecisions, default 200; 0 disables
  /**
   * Which slots count toward BeatDecision.confidence (min over them). Default: all 9. Use POSE_SLOTS to ignore the
   * style slots (tempo/easing/hold), which are often close calls and would otherwise dominate escalation.
   */
  confidenceSlots?: readonly BeatSlot[];
  /** Ask the body-part mask questions (b{i}__moves_{part} predicates + b{i}__hand). Default true. */
  mask?: boolean;
  /**
   * Plans with a director's script (planner 'script'): ask the script-aware question set (script-decide.ts). Default
   * true; false treats a script plan like a phrase plan.
   */
  useScript?: boolean;
  /** Body-part mask on the script path (script-decide.ts). Default 'derive'. */
  scriptMask?: ScriptMaskMode;
  /**
   * Script path: also decide a personality profile (p__{knob} choices) and a per-beat flourish (b{i}__flourish), see
   * personality-decide.ts. Default true; false reproduces the pre-personality question set. Phrase plans never ask.
   */
  personality?: boolean;
  /**
   * Script path: also decide the liveliness picks (l__stance, l__head_tilt, l__intensity, l__wave_* and per beat
   * b{i}__gaze / b{i}__weight, see lively-decide.ts) and stamp a per-run seed (plan.seed, else a fresh one). Default
   * true; false reproduces the pre-liveliness question set. Phrase plans never ask.
   */
  lively?: boolean;
  /**
   * Script path, 'single' mode: a motion library (motionlib/library.ts). Each script beat with retrieved candidates
   * gets the real-motion questions (b{i}__segment + speed / parts / mirror / amplitude, motionlib/questions.ts); the
   * picked segment is attached to the BeatDecision and checked by the Tier 1 guard. Absent = no real motion.
   */
  motionlib?: SegmentSource;
  /**
   * Real-motion auto mode (docs/defaults.md): the motion kinds allowed to play segments. Set = shortlists keep only
   * those kinds' segment categories and each asked beat also gets b{i}__motion_kind; absent = every beat may play one.
   */
  motionGate?: readonly MotionKind[];
  /** Run the Tier 1 hard-fail guard on picked segments (default true). */
  segmentGuard?: boolean;
  /**
   * Decision tree mode (docs/tree.md), 'single' mode only: true / options = always; absent = when the plan asks for it
   * (plan.decisionTree === 'tree'); false = never. Off by default: flat requests are byte-identical to before.
   */
  tree?: boolean | TreeOptions;
}

/** Real-motion record of one decision (raw.motionlib), for the dashboard and evaluation. */
export interface MotionLibRaw {
  /** Per asked beat: the shortlist (rank order = option order m1..mK). */
  asked: Array<{ beatIndex: number; candidates: Array<{ value: string; id: string; label: string; clip: string; score: number }> }>;
  picked: SegmentMapResult['picked'];
  rejected: GuardResult['rejected'];
  /** Auto mode: the allowed motion kinds (absent = real motion on for every beat). */
  gate?: readonly MotionKind[];
  /** Retrieval and guard time (ms). */
  retrievalMs: number;
  guardMs: number;
}

export interface HumanoidDecisionsRaw {
  mode: DecisionsMode;
  cacheHit: boolean;
  calls: { state: string; model?: string; attempts?: number; usage?: unknown; latencyMs: number }[];
  /**
   * question names whose answer was missing/invalid. Choice slots: rules fallback used, confidence 0. Mask questions:
   * the part counts as active / hand as none (today's behaviour); confidence unaffected.
   */
  refusals: string[];
  /** API confidence per question name (all slots, regardless of confidenceSlots). */
  confidences: Record<string, number>;
  /** System 0 mask adjustments per beat (resolveMask notes), only beats with notes. */
  maskNotes?: Record<number, string[]>;
  /** Script path: per beat P(stageable) / P(matches_prompt). */
  validation?: Record<number, ScriptValidation>;
  /** Script path: questions in the request(s). */
  questionCount?: number;
  /** Real-motion pass (motionlib option): shortlists, picks, guard rejections. */
  motionlib?: MotionLibRaw;
  /** Decision tree passes (docs/tree.md), when the tree mode ran. */
  tree?: TreeReport;
}

/** Body-part poses + root: the slots that change what the character does, as opposed to how. */
export const POSE_SLOTS: readonly BeatSlot[] = [...BODY_PARTS, 'root'];

/**
 * Map Decisions API answers for one beat to a BeatDecision. Missing/invalid answers fall back to the rules
 * baseline for that slot and count as confidence 0 (so the router escalates the beat). Pure; exported for tests.
 */
export function mapBeatAnswers(
  beat: Beat,
  byName: Record<string, DecisionAnswer>,
  sets: OptionSets,
  confidenceSlots: readonly BeatSlot[] = BEAT_SLOTS,
): { decision: BeatDecision; refusals: string[]; confidences: Record<string, number>; maskNotes?: string[] } {
  const fallback = rulesBeatDecision(`${beat.phrase} ${beat.emotion ?? ''}`, beat.index, sets);
  const refusals: string[] = [];
  const probabilities: Record<string, OptionProb[]> = {};
  const confidences: Record<string, number> = {};
  const confs: number[] = [];
  const pick = (slot: BeatSlot, dflt: string): string => {
    const name = questionName(beat.index, slot);
    const a = byName[name];
    const ok = a?.type === 'choice' && sets[slot].some((o) => o.value === a.choice);
    confidences[name] = ok ? a.confidence : 0;
    if (confidenceSlots.includes(slot)) confs.push(confidences[name]);
    if (ok) {
      probabilities[name] = a.probabilities;
      return a.choice;
    }
    refusals.push(name);
    return dflt;
  };
  const poses = {} as Record<BodyPart, string>;
  for (const part of BODY_PARTS) poses[part] = pick(part, fallback.poses[part]);
  const decision: BeatDecision = {
    beatIndex: beat.index,
    poses,
    root: pick('root', fallback.root) as RootMove,
    tempo: pick('tempo', fallback.tempo) as Tempo,
    easing: pick('easing', fallback.easing) as BeatEasing,
    hold: pick('hold', fallback.hold) as Hold,
    confidence: confs.length ? Math.min(...confs) : 0,
    probabilities,
  };
  // Body-part mask (only when the request asked for it). Not part of `confidence`: see mask.ts.
  let maskNotes: string[] | undefined;
  const handName = handQuestionName(beat.index);
  const asked = BODY_PARTS.some((p) => movesQuestionName(beat.index, p) in byName) || handName in byName;
  if (asked) {
    const input: MaskInput = { pMoves: {} };
    for (const part of BODY_PARTS) {
      const name = movesQuestionName(beat.index, part);
      const a = byName[name];
      if (a?.type === 'predicate' && Number.isFinite(a.probability)) {
        input.pMoves[part] = a.probability;
        probabilities[name] = predicateDist(a.probability);
      } else refusals.push(name);
    }
    const h = byName[handName];
    if (h?.type === 'choice' && (HANDS as readonly string[]).includes(h.choice)) {
      input.hand = h.choice as Hand;
      probabilities[handName] = h.probabilities;
      confidences[handName] = h.confidence;
    } else refusals.push(handName);
    const m = resolveMask(`${beat.phrase} ${beat.emotion ?? ''}`, decision.root, input);
    decision.active = m.active;
    decision.hand = m.hand;
    if (m.notes.length) maskNotes = m.notes;
  }
  return { decision, refusals, confidences, ...(maskNotes ? { maskNotes } : {}) };
}

export function minConfidence(beats: Pick<BeatDecision, 'confidence'>[]): number {
  return beats.length ? Math.min(...beats.map((b) => b.confidence)) : 1;
}

/** The staged fast path's clip-level pace question (decideCharacter). */
export const CHARACTER_TEMPO_QUESTION = 'c__tempo';

export class HumanoidDecisionsProvider implements HumanoidDirector {
  name: string;
  readonly mode: DecisionsMode;
  readonly cache: LruCache<SequenceDecision>;

  constructor(readonly opts: HumanoidDecisionsOptions = {}) {
    this.mode = opts.mode ?? 'single';
    this.name = this.mode === 'single' ? 'decisions' : 'decisions_sequential';
    this.cache = new LruCache<SequenceDecision>(opts.cacheSize ?? 200);
  }

  private async call(state: string, questions: ReturnType<typeof beatQuestions>): Promise<DecisionsResult> {
    const input: MessageItem[] = [
      { role: 'developer', content: HUMANOID_PREAMBLE },
      { role: 'user', content: state },
    ];
    const call = this.opts.callFn ?? callDecisions;
    return call(
      {
        input,
        questions,
        ...(this.opts.promptCacheKey === false ? {} : { prompt_cache_key: `hd1-${stableHash(state, questions).slice(0, 40)}` }),
      },
      this.opts.call,
    );
  }

  /** A tree pass: the flat state (shared, cacheable prefix) + the pass note. */
  private async callTree(state: string, note: string, questions: ReturnType<typeof beatQuestions>): Promise<DecisionsResult> {
    const input: MessageItem[] = [
      { role: 'developer', content: HUMANOID_PREAMBLE },
      { role: 'user', content: state },
      { role: 'user', content: note },
    ];
    const call = this.opts.callFn ?? callDecisions;
    return call({ input, questions, ...(this.opts.promptCacheKey === false ? {} : { prompt_cache_key: treeCacheKey(state) }) }, this.opts.call);
  }

  private profileFrom(byName: Record<string, DecisionAnswer>, script: NonNullable<BeatPlan['script']>, raw: HumanoidDecisionsRaw): PersonalityProfile {
    const m = mapPersonality(byName, script);
    raw.refusals.push(...m.refusals);
    Object.assign(raw.confidences, m.confidences);
    return m.profile;
  }

  private livelyFrom(byName: Record<string, DecisionAnswer>, script: NonNullable<BeatPlan['script']>, seed: number, raw: HumanoidDecisionsRaw): LivelyProfile {
    const m = mapLively(byName, script, seed);
    raw.refusals.push(...m.refusals);
    Object.assign(raw.confidences, m.confidences);
    return m.profile;
  }

  /**
   * The clip's character only (the staged fast path, docs/staged-fast.md): the personality knobs and the clip-level
   * liveliness questions (stance, head tilt, intensity; the wave's when the script waves) in one request, mapped the
   * way decide maps them (the same seeded sampling for the same seed), plus the pace (c__tempo). A whole-clip staged
   * module overrides every beat, so the beat questions are not asked; the style, the liveliness and the pace still
   * shape the staged clip. `who`: the character line (default the script's: ScriptWriter.cast's character).
   */
  async decideCharacter(plan: BeatPlan, script: NonNullable<BeatPlan['script']>, state: string, who = characterLine(script, plan.userPersonality)): Promise<{ personality: PersonalityProfile; lively: LivelyProfile; tempo?: Tempo; latencyMs: number; costUsd: number; inputTokens: number; raw: HumanoidDecisionsRaw }> {
    const seed = (plan.seed ?? newSeed()) >>> 0;
    const questions = [...personalityQuestions(script, plan.prompt, plan.userPersonality, who), ...livelyClipQuestions(script, plan.prompt, plan.userPersonality, who)];
    // the pace of the action (the beats' tempo, which several stagings read: a slow push-up set, a snappy swing)
    questions.push({ type: 'choice', name: CHARACTER_TEMPO_QUESTION, instructions: `${who} Prompt: ${JSON.stringify(plan.prompt)}. At what pace does this character perform the action?`, choices: TEMPOS.map((v) => ({ value: v, description: TEMPO_DESCRIPTIONS[v] })) });
    const raw: HumanoidDecisionsRaw = { mode: this.mode, cacheHit: false, calls: [], refusals: [], confidences: {}, questionCount: questions.length };
    const r = await this.call(state, questions);
    raw.calls.push({ state, model: r.model, attempts: r.attempts, usage: r.usage, latencyMs: r.latencyMs });
    const personality = this.profileFrom(r.byName, script, raw);
    const lively = this.livelyFrom(r.byName, script, seed, raw);
    const ta = r.byName[CHARACTER_TEMPO_QUESTION];
    const tempo = ta?.type === 'choice' && (TEMPOS as readonly string[]).includes(ta.choice) ? (ta.choice as Tempo) : undefined;
    if (!tempo) raw.refusals.push(CHARACTER_TEMPO_QUESTION);
    return { personality, lively, ...(tempo ? { tempo } : {}), latencyMs: r.latencyMs, costUsd: r.costUsd, inputTokens: r.usage?.input_tokens ?? 0, raw };
  }

  async decide(plan: BeatPlan, poses: PoseOption[]): Promise<SequenceDecision> {
    const t0 = performance.now();
    const sets = buildOptionSets(poses);
    const mask = this.opts.mask ?? true;
    const script = this.opts.useScript !== false ? plan.script : undefined;
    const scriptMask = this.opts.scriptMask ?? 'derive';
    const persona = !!script && this.opts.personality !== false;
    const lively = !!script && this.opts.lively !== false;
    const seed = lively ? (plan.seed ?? newSeed()) >>> 0 : 0;
    const segSource = script && this.mode === 'single' ? this.opts.motionlib : undefined;
    const treeOn = this.mode === 'single' && this.opts.tree !== false && (!!this.opts.tree || plan.decisionTree === 'tree');
    const treeOpts: TreeOptions = typeof this.opts.tree === 'object' ? this.opts.tree : {};
    const cacheKey = stableHash(this.mode, plan.prompt, plan.beats, sets, this.opts.confidenceSlots ?? null, mask, script ?? null, script ? scriptMask : null, ...(persona ? ['personality', plan.userPersonality ?? null] : []), ...(lively ? ['lively'] : []), ...(segSource ? ['motionlib', this.opts.motionGate ?? null] : []), ...(treeOn ? ['tree', treeOpts] : []));
    if (this.cache.max > 0) {
      const hit = this.cache.get(cacheKey);
      if (hit) {
        return {
          ...hit,
          plan,
          latencyMs: performance.now() - t0,
          costUsd: 0,
          inputTokens: 0,
          raw: { ...(hit.raw as HumanoidDecisionsRaw), cacheHit: true },
          // a repeated prompt still varies: re-draw the sampled liveliness picks with this run's seed
          ...(hit.lively ? { lively: reseedLively(hit.lively, seed) } : {}),
        };
      }
    }

    const raw: HumanoidDecisionsRaw = { mode: this.mode, cacheHit: false, calls: [], refusals: [], confidences: {} };
    let personality: PersonalityProfile | undefined;
    let livelyP: LivelyProfile | undefined;
    const beats: BeatDecision[] = [];
    let latencyMs = 0;
    let costUsd = 0;
    let inputTokens = 0;
    const record = (state: string, r: DecisionsResult) => {
      raw.calls.push({ state, model: r.model, attempts: r.attempts, usage: r.usage, latencyMs: r.latencyMs });
      latencyMs += r.latencyMs;
      costUsd += r.costUsd;
      inputTokens += r.usage?.input_tokens ?? 0;
    };
    const addBeat = (beat: Beat, r: DecisionsResult) => {
      const bs = script?.beats[beat.index];
      let m: ReturnType<typeof mapBeatAnswers> & { validation?: ScriptValidation };
      if (bs) {
        // script path: the 9 slots as usual (mask questions excluded), then the script extras + mask
        const own = new Set([...BODY_PARTS.map((p) => movesQuestionName(beat.index, p)), handQuestionName(beat.index)]);
        const slotsOnly = Object.fromEntries(Object.entries(r.byName).filter(([k]) => !own.has(k)));
        m = mapScriptExtras(beat, bs, r.byName, mapBeatAnswers(beat, slotsOnly, sets, this.opts.confidenceSlots), this.opts.confidenceSlots ?? BEAT_SLOTS);
      } else m = mapBeatAnswers(beat, r.byName, sets, this.opts.confidenceSlots);
      m.refusals.push(...mapLocomotion(m.decision, r.byName, m.confidences));
      if (persona && bs) {
        const f = mapFlourish(r.byName, beat.index);
        if (f.flourish) {
          m.decision.flourish = f.flourish;
          m.decision.probabilities[flourishQuestionName(beat.index)] = f.dist!;
        } else m.refusals.push(flourishQuestionName(beat.index));
      }
      if (lively && bs) m.refusals.push(...mapLivelyBeat(m.decision, bs, r.byName, m.confidences));
      if (bs) m.refusals.push(...mapDance(m.decision, r.byName));
      beats.push(m.decision);
      raw.refusals.push(...m.refusals);
      Object.assign(raw.confidences, m.confidences);
      if (m.maskNotes) (raw.maskNotes ??= {})[beat.index] = m.maskNotes;
      if (m.validation) (raw.validation ??= {})[beat.index] = m.validation;
    };

    if (this.mode === 'single') {
      const qs = buildSequenceQuestions(plan, sets, mask);
      const questions = script ? buildScriptSequenceQuestions(plan, sets, scriptMask) : qs.questions;
      if (persona) {
        questions.push(...personalityQuestions(script!, plan.prompt, plan.userPersonality));
        for (const beat of plan.beats) if (script!.beats[beat.index]) questions.push(flourishQuestion(beat, plan.beats.length, script!.beats[beat.index], script!, plan.userPersonality));
      }
      if (lively) questions.push(...livelyQuestions(script!, plan.beats, plan.prompt, plan.userPersonality));
      questions.push(...danceQuestions(plan));
      const tr = performance.now();
      const segQ = segSource ? segmentQuestions(plan, segSource, this.opts.motionGate) : undefined;
      const retrievalMs = performance.now() - tr;
      if (segQ) questions.push(...segQ.questions);
      if (script) raw.questionCount = questions.length;
      let r = await this.call(qs.state, questions);
      record(qs.state, r);
      if (treeOn) {
        // tree mode: re-decide the body-part poses down the kinematic tree, then siblings, then conflicts
        const items = beatTreeItems(plan, sets, r.byName, (i, p) => (p === 'root' ? rulesBeatDecision(`${plan.beats.find((b) => b.index === i)?.phrase ?? ''}`, i, sets).root : defaultPose(sets, p)));
        const t = await runTree(items, async (note, tqs) => {
          const tr = await this.callTree(qs.state, note, tqs);
          record(`${qs.state}\n\n${note}`, tr);
          return tr;
        }, treeOpts);
        raw.tree = t.report;
        r = { ...r, byName: applyTreePicks(r.byName, t.items, t.dists) };
      }
      for (const beat of plan.beats) addBeat(beat, r);
      if (segQ && segSource) {
        const m = mapSegments(beats, segQ.asks, r.byName, segSource, this.opts.motionGate);
        raw.refusals.push(...m.refusals);
        raw.motionlib = {
          asked: segQ.asks.map((a) => ({ beatIndex: a.beatIndex, candidates: a.candidates.map((c, k) => ({ value: `m${k + 1}`, id: c.seg.id, label: c.seg.label, clip: c.seg.clip, score: c.score })) })),
          picked: m.picked, rejected: [], retrievalMs: Math.round(retrievalMs), guardMs: 0, ...(this.opts.motionGate ? { gate: this.opts.motionGate } : {}),
        };
      }
      if (persona) personality = this.profileFrom(r.byName, script!, raw);
      if (lively) livelyP = this.livelyFrom(r.byName, script!, seed, raw);
    } else {
      for (const beat of plan.beats) {
        const state = buildSequentialState(plan, beat, beats);
        const bs = script?.beats[beat.index];
        const qs = bs ? scriptBeatQuestions(beat, plan.beats.length, sets, bs, script!, plan.prompt, scriptMask) : beatQuestions(beat, plan.beats.length, sets, mask);
        if (persona && bs) {
          if (beat.index === plan.beats[0].index) qs.push(...personalityQuestions(script!, plan.prompt, plan.userPersonality));
          qs.push(flourishQuestion(beat, plan.beats.length, bs, script!, plan.userPersonality));
        }
        if (lively && bs) {
          if (beat.index === plan.beats[0].index) qs.push(...livelyClipQuestions(script!, plan.prompt, plan.userPersonality));
          qs.push(...livelyBeatQuestions(beat, plan.beats.length, bs));
        }
        qs.push(...danceQuestions(plan).filter((q) => q.name === danceTempoName(beat.index)));
        const r = await this.call(state, qs);
        record(state, r);
        addBeat(beat, r);
        if (persona && !personality) personality = this.profileFrom(r.byName, script!, raw);
        if (lively && !livelyP) livelyP = this.livelyFrom(r.byName, script!, seed, raw);
      }
    }

    let outBeats = beats;
    if (raw.motionlib && beats.some((b) => b.segment)) {
      // Tier 1 guard: a segment whose adapted version adds a hard fail is dropped (that beat keeps its poses)
      const tg = performance.now();
      if (this.opts.segmentGuard !== false) {
        const g = guardSegments({ prompt: plan.prompt, plan, beats, source: 'decisions_api', confidence: 0, latencyMs: 0, ...(personality ? { personality } : {}), ...(livelyP ? { lively: livelyP } : {}) });
        outBeats = g.decision.beats;
        raw.motionlib.rejected = g.rejected;
      }
      raw.motionlib.guardMs = Math.round(performance.now() - tg);
      latencyMs += raw.motionlib.retrievalMs + raw.motionlib.guardMs;
      // a whole-body segment decides what the beat does: its poses' confidence does not matter (no escalation)
      outBeats = outBeats.map((b) => (b.segment?.parts === 'whole_body' ? { ...b, confidence: Math.max(b.confidence, b.segment.p) } : b));
    }
    const out: SequenceDecision = {
      prompt: plan.prompt,
      plan,
      beats: outBeats,
      source: 'decisions_api',
      confidence: minConfidence(outBeats),
      latencyMs,
      costUsd,
      inputTokens,
      raw,
      ...(personality ? { personality } : {}),
      ...(livelyP ? { lively: livelyP } : {}),
    };
    if (this.cache.max > 0 && raw.refusals.length === 0) this.cache.set(cacheKey, out);
    return out;
  }
}
