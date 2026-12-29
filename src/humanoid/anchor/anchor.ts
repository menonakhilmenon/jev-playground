// Signature-move anchoring, the pipeline step before staging (docs/anchor.md):
//
//   prompt -> DETECT (Decisions API: named move? class? which?) -> CARD (cache: seeded / earlier LLM card; miss: the
//   card writer) -> ANCHORED SCRIPT (the ScriptWriter stages the card: key poses in order, cardKey / cardCycle per
//   beat) -> VALIDATE (Decisions API reads the script against the card's defining features, mistakes and order)
//   -> REPAIR once if it fails (the writer gets the problems; the better-validating script is kept).
//
// The anchor rides on the plan (plan.anchor, see types.ts planAnchor) so staging (stage.ts), self-correct, revise and
// the judge can all check against the CARD instead of the script.
import { callDecisions, type CallOptions, type DecisionAnswer, type DecisionQuestion } from '../../decide/client.js';
import type { AnimationScript, BeatPlan } from '../types.js';
import { BODY_PARTS } from '../types.js';
import { anchorWriteOn, CARD_IDLE_PART_RE, formatScript, ordinaryStance, isHoldDirection, scriptToPlan, type ScriptWriter } from '../direct/script.js';
import { catalogMove } from './catalog.js';
import { formatCard, keyPose, staleCard, writeCard, type CardWriterOptions } from './card.js';
import { detectMove } from './detect.js';
import { CardStore } from './store.js';
import type { AnchorValidation, BeatAnchor, MoveCard, MoveDetection, PlanAnchor } from './types.js';

export const VALIDATE_PASS = 0.5;

export interface MoveAnchorOptions {
  store?: CardStore;
  callFn?: typeof callDecisions;
  call?: CallOptions;
  /** Card writer (tests inject a fake). */
  writeCard?: typeof writeCard;
  cardOptions?: CardWriterOptions;
  log?: (msg: string) => void;
}

export interface ResolvedMove { card: MoveCard; detection: MoveDetection; cardCached: boolean; latencyMs: { detect: number; card: number }; costUsd: number }

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z]+/g)?.filter((w) => w.length > 2) ?? []);
/** Word overlap (Jaccard) >= 0.5: two key-pose descriptions of a part describe about the same shape. */
const similar = (a: string, b: string) => { const A = words(a), B = words(b); const inter = [...A].filter((w) => B.has(w)).length; return inter / Math.max(1, A.size + B.size - inter) >= 0.5; };

/**
 * Validation questions: the script text vs the card. Pure; exported for tests.
 * V1 (HUMANOID_ANCHOR_WRITE=0): the model also judges the order and that "the move takes most of the performance",
 * which failed every compound prompt ("pretend to be a robot then bow"). V2: the order is checked on the beats' key
 * poses (cardOrder, no model); beats with no key pose are the prompt's other actions (the director's matches_prompt
 * validation reads every beat against the prompt), and the feature / mistake questions judge the move's beats.
 */
export function validationQuestions(card: MoveCard): DecisionQuestion[] {
  const v2 = anchorWriteOn();
  return [
    ...card.defining.map((f, k): DecisionQuestion => ({ type: 'predicate', name: `feat_${k}`, instructions: `If an animator staged this script exactly as written, would the animation clearly show this defining feature of ${card.name}: "${f}"?${v2 ? ' Judge the beats that stage the move\'s key poses.' : ''}` })),
    ...card.mistakes.map((m, k): DecisionQuestion => ({ type: 'predicate', name: `mistake_${k}`, instructions: `Does the script make this mistake (as written, the animation would show it): "${m}"?${v2 ? ' Judge the beats that stage the move\'s key poses; the prompt\'s other actions are not the move.' : ''}` })),
    ...(!v2
      ? [{ type: 'predicate' as const, name: 'order', instructions: `Do the script's beats perform the card's key poses in the card's sequence (${card.sequence.join(' -> ')}), with the move itself taking most of the performance?` }]
      : []),
  ];
}

/** Ranks in the card's sequence: the first position of each key pose id. */
const seqRank = (card: MoveCard) => { const r = new Map<string, number>(); card.sequence.forEach((id, i) => { if (!r.has(id)) r.set(id, i); }); return r; };

/**
 * The card order on the beats' key poses (no model). The beats that stage key poses form one block (other beats come
 * before or after it), and the key poses appear for the first time in the order they first appear in the card's
 * sequence (a cycle beat A <-> B counts as both, in sequence order; repeats later in the clip are free). Missing key
 * poses are a separate problem (mapValidation). score = in-order fraction (longest in-order run of first appearances).
 * Pure; exported for tests.
 */
export function cardOrder(card: MoveCard, beats: BeatAnchor[]): { score: number; problems: string[] } {
  const rank = seqRank(card);
  const idx = beats.map((b, i) => (b.key ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return { score: 0, problems: [] };
  const problems: string[] = [];
  const gaps = beats.map((b, i) => i).filter((i) => i > idx[0] && i < idx[idx.length - 1] && !beats[i].key);
  if (gaps.length) problems.push(`beat(s) ${gaps.map((i) => i + 1).join(', ')} stage no key pose but sit inside the move (beats ${idx[0] + 1}-${idx[idx.length - 1] + 1}): the prompt's other actions go before or after the move`);
  const seen: string[] = [];
  for (const i of idx) {
    const ids = [beats[i].key!, ...(beats[i].cycle ? [beats[i].cycle!] : [])].sort((a, b) => (rank.get(a) ?? 99) - (rank.get(b) ?? 99));
    for (const id of ids) if (!seen.includes(id)) seen.push(id);
  }
  const r = seen.map((id) => rank.get(id) ?? 99);
  // longest non-decreasing subsequence of the first-appearance ranks
  const lis: number[] = [];
  for (const x of r) { let lo = 0, hi = lis.length; while (lo < hi) { const m = (lo + hi) >> 1; if (lis[m] <= x) lo = m + 1; else hi = m; } lis[lo] = x; }
  const score = r.length ? lis.length / r.length : 1;
  if (lis.length < r.length) problems.push(`the key poses are not performed in the card's order (${card.sequence.join(' -> ')}): the beats stage ${seen.join(' -> ')}`);
  return { score: gaps.length ? Math.min(score, 0.5) : score, problems };
}

/** Score + problems from the validation answers. Pure; exported for tests. */
export function mapValidation(card: MoveCard, by: Record<string, DecisionAnswer>, beats: BeatAnchor[], script: AnimationScript): Omit<AnchorValidation, 'repaired' | 'before'> {
  const p = (n: string, d: number) => { const a = by[n]; return a?.type === 'predicate' && Number.isFinite(a.probability) ? a.probability : d; };
  const features = card.defining.map((text, k) => ({ text, p: p(`feat_${k}`, 0.5) }));
  const mistakes = card.mistakes.map((text, k) => ({ text, p: p(`mistake_${k}`, 0.5) }));
  const v2 = anchorWriteOn();
  const structural = v2 ? cardOrder(card, beats) : undefined;
  const order = structural ? structural.score : p('order', 0.5);
  const problems: string[] = [
    ...features.filter((f) => f.p < VALIDATE_PASS).map((f) => `a defining feature is not staged: "${f.text}" (${f.p.toFixed(2)})`),
    ...mistakes.filter((m) => m.p >= VALIDATE_PASS).map((m) => `it makes a common mistake: "${m.text}" (${m.p.toFixed(2)})`),
    ...(structural ? structural.problems : order < VALIDATE_PASS ? [`the key poses are not performed in the card's order (${card.sequence.join(' -> ')}), or the move is not the main part of the clip`] : []),
  ];
  // structural checks (no model): every key pose staged by some beat; a card with cycles has a cycle beat; directed parts
  const staged = new Set(beats.flatMap((b) => [b.key, b.cycle]).filter(Boolean));
  const missing = card.keyPoses.filter((k) => !staged.has(k.id));
  if (missing.length) problems.push(`key pose(s) not staged by any beat: ${missing.map((k) => `${k.id} "${k.name}"`).join(', ')}`);
  // V2: an alternation staged as consecutive A / B beats (the sequence's own steps) is the rhythm too
  const pairBeats = (c: { a: string; b: string }) => beats.some((b, i) => i > 0 && !!b.key && !!beats[i - 1].key && [b.key, beats[i - 1].key].sort().join('|') === [c.a, c.b].sort().join('|'));
  if (card.cycles.length && !beats.some((b) => b.cycle) && !(v2 && card.cycles.some(pairBeats))) problems.push(`the move's rhythm (${card.cycles.map((c) => `${c.a} <-> ${c.b}`).join(', ')}) is not staged as a cycle beat (cardCycle)`);
  beats.forEach((b, i) => {
    const k = keyPose(card, b.key);
    const bs = script.beats[i];
    if (!k || !bs) return;
    // a held part is fine when the part already holds this shape: an earlier beat directed it toward a key pose with
    // (nearly) the same description for that part, or the card says the part does not change
    const carried = (part: (typeof BODY_PARTS)[number]) => {
      if (/\b(same as|as before|unchanged|still|remains?)\b/i.test(k.body[part])) return true;
      for (let j = i - 1; j >= 0; j--) {
        if (!isHoldDirection(script.beats[j]?.body[part])) { const pk = keyPose(card, beats[j]?.key); return !!pk && similar(pk.body[part], k.body[part]); }
      }
      return false;
    };
    // V2: held legs on an ordinary stance are what the writer is told to write (a small written knee bend is staged as a crouch)
    const held = BODY_PARTS.filter((part) => !CARD_IDLE_PART_RE.test(k.body[part]) && !(v2 && part === 'legs' && ordinaryStance(k.body.legs)) && isHoldDirection(bs.body[part]) && !carried(part));
    if (held.length) problems.push(`beat ${i + 1} stages "${k.name}" but the direction for ${held.map((x) => x.replace('_', ' ')).join(', ')} reads as "hold" to the engine ("hold" / "stay ..." / "keep ..."), although the key pose uses it: start it with an action verb`);
  });
  const mf = features.length ? features.reduce((a, f) => a + f.p, 0) / features.length : 1;
  const mm = mistakes.length ? mistakes.reduce((a, m) => a + (1 - m.p), 0) / mistakes.length : 1;
  const coverage = card.keyPoses.length ? 1 - missing.length / card.keyPoses.length : 1;
  const score = 0.45 * mf + 0.2 * mm + 0.15 * order + 0.2 * coverage;
  return { features, mistakes, order, score, pass: problems.length === 0, problems };
}

/** A failed draft at or above this score whose only problems are the model's feature / mistake verdicts keeps the draft. */
export const RETRY_MIN_SCORE = 0.85;
/**
 * Whether a failed anchored draft gets the second write. Default: always (quality first: on the probe of 2026-12-25 the
 * rewrite of a robot_bow draft that failed only "the head turns independently" raised its validation score from
 * 0.84-0.90 to 0.94-0.97 on 5 of 5). ANCHOR_RETRY_SKIP=1 keeps, without the rewrite, a draft that stages every key
 * pose in order with the rhythm and no held part and fails only the model's feature / mistake questions at a score
 * >= RETRY_MIN_SCORE: over 1296 saved failed first drafts such a rewrite raised the kept score by 0.012 on average
 * (0.04-0.17 below), and the card staging poses every key-pose part from the card whatever the words; it saves a
 * 4-6 s write. Structural problems always get the retry. Pure (reads the env at call time).
 */
export function retryWorthIt(v: Pick<AnchorValidation, 'score' | 'problems'>): boolean {
  if (!anchorWriteOn() || process.env.ANCHOR_RETRY_SKIP !== '1') return true;
  const modelOnly = v.problems.every((p) => /^(a defining feature is not staged|it makes a common mistake)/.test(p));
  return !(modelOnly && v.score >= RETRY_MIN_SCORE);
}

export class MoveAnchor {
  readonly store: CardStore;
  constructor(readonly opts: MoveAnchorOptions = {}) {
    this.store = opts.store ?? new CardStore();
  }
  private log(m: string) { this.opts.log?.(m); }

  /** Detect + card. Undefined = the prompt names no known move (onCost then gets the detection's cost, else it is in costUsd). */
  async resolve(prompt: string, onCost?: (usd: number) => void): Promise<ResolvedMove | undefined> {
    const detection = await detectMove(prompt, { callFn: this.opts.callFn, call: this.opts.call });
    if (!detection.detected) {
      onCost?.(detection.costUsd);
      return undefined;
    }
    const t0 = performance.now();
    let cost = 0;
    let card: MoveCard | undefined;
    let cached = true;
    const write = this.opts.writeCard ?? writeCard;
    if (detection.moveId !== 'other') {
      card = this.store.get(detection.moveId);
      if (card && staleCard(card)) card = undefined;
      if (!card) {
        const m = catalogMove(detection.moveId)!;
        const w = await write(m.name, prompt, this.opts.cardOptions, { id: m.id });
        card = this.store.put(w.card);
        cost += w.costUsd;
        cached = false;
      }
    } else {
      const known = this.store.idFor(prompt);
      card = known ? this.store.get(known) : undefined;
      if (card && staleCard(card)) card = undefined;
      if (!card) {
        const w = await write('the move named in the prompt', prompt, this.opts.cardOptions);
        cost += w.costUsd;
        cached = false;
        const had = this.store.get(w.card.id);
        card = had && !staleCard(had) ? had : this.store.put(w.card);
        this.store.remember(prompt, card.id);
        this.store.remember(card.name, card.id);
      }
    }
    const cardMs = performance.now() - t0;
    this.log(`anchor: "${prompt.slice(0, 40)}" -> ${card.id} (${detection.via}, P(named) ${detection.pNamed.toFixed(2)}, card ${cached ? 'cached' : 'written'} ${Math.round(cardMs)} ms)`);
    return { card, detection, cardCached: cached, latencyMs: { detect: detection.latencyMs, card: cardMs }, costUsd: detection.costUsd + cost };
  }

  /** Validate a script against the card (one Decisions call on the script text). */
  async validate(prompt: string, script: AnimationScript, beats: BeatAnchor[], card: MoveCard): Promise<{ v: Omit<AnchorValidation, 'repaired' | 'before'>; costUsd: number }> {
    const user = [
      `Prompt: ${JSON.stringify(prompt)}`,
      '',
      formatCard(card),
      '',
      'The director\'s script to check:',
      formatScript(script),
      `Beat -> key pose: ${beats.map((b, i) => `beat ${i + 1}: ${b.key ?? 'none'}${b.cycle ? ` <-> ${b.cycle} (cycle)` : ''}`).join('; ')}`,
      ...(anchorWriteOn() && beats.some((b) => !b.key) ? ['("none" = the beat stages no key pose: another action the prompt asks for, or a setup / settle.)'] : []),
    ].join('\n');
    try {
      const r = await (this.opts.callFn ?? callDecisions)(
        { input: [{ role: 'developer', content: 'You are a choreographer checking an animation director\'s written script against the canonical move card of the named move it must perform. Judge the script TEXT: what an animator would stage from it.' + (anchorWriteOn() ? ' The prompt may ask for more than the move ("do the robot then bow"): judge the move on the beats that stage its key poses.' : '') }, { role: 'user', content: user }], questions: validationQuestions(card) },
        { timeoutMs: 30_000, ...this.opts.call },
      );
      return { v: mapValidation(card, r.byName, beats, script), costUsd: r.costUsd };
    } catch (e) {
      this.log(`anchor: validation failed (${(e as Error).message}); structural checks only`);
      return { v: mapValidation(card, {}, beats, script), costUsd: 0 };
    }
  }

  /**
   * The anchored plan: anchored script -> validate -> one repair if it fails (keeps the better-validating script).
   * Returns the plan with `anchor` attached.
   */
  async plan(writer: ScriptWriter, prompt: string, personality: string | undefined, move: ResolvedMove): Promise<BeatPlan & { anchor: PlanAnchor }> {
    const T0 = performance.now();
    let cost = move.costUsd;
    let w = await writer.writeAnchored(prompt, personality, move.card);
    let writerMs = w.stats.latencyMs, calls = 1;
    cost += w.stats.costUsd;
    let validateMs = 0;
    const timed = async <T>(f: () => Promise<T>) => { const t = performance.now(); try { return await f(); } finally { validateMs += performance.now() - t; } };
    let val = await timed(() => this.validate(prompt, w.script, w.beats, move.card));
    cost += val.costUsd;
    const retry = !val.v.pass && retryWorthIt(val.v);
    let validation: AnchorValidation = { ...val.v, repaired: false, ...(!val.v.pass && !retry ? { noRetry: true as const } : {}) };
    if (retry) {
      try {
        const w2 = await writer.writeAnchored(prompt, personality, move.card, { draft: w.script, beats: w.beats, problems: val.v.problems });
        writerMs += w2.stats.latencyMs; calls++;
        cost += w2.stats.costUsd;
        const v2 = await timed(() => this.validate(prompt, w2.script, w2.beats, move.card));
        cost += v2.costUsd;
        if (v2.v.score >= val.v.score) {
          validation = { ...v2.v, repaired: true, before: { score: val.v.score, pass: val.v.pass, problems: val.v.problems } };
          w = w2; val = v2;
        } else validation = { ...val.v, repaired: false, before: { score: v2.v.score, pass: v2.v.pass }, problems: [...val.v.problems, `(repair scored lower: ${v2.v.score.toFixed(2)}, kept the draft)`] };
      } catch (e) {
        this.log(`anchor: repair failed (${(e as Error).message}); keeping the draft`);
      }
    }
    const anchor: PlanAnchor = {
      card: move.card, detection: move.detection, beats: w.beats, validation,
      latencyMs: { detect: move.latencyMs.detect, card: move.latencyMs.card, validate: validateMs, total: move.latencyMs.detect + move.latencyMs.card + (performance.now() - T0) },
      cardCached: move.cardCached, costUsd: cost,
    };
    this.log(`anchor: script for ${move.card.id}: validation ${validation.score.toFixed(2)}${validation.repaired ? ` (repaired from ${validation.before!.score.toFixed(2)})` : ''}${validation.pass ? ' pass' : ` FAIL: ${validation.problems.slice(0, 2).join('; ')}`}`);
    const plan = { ...scriptToPlan(w.script, prompt, { latencyMs: writerMs, costUsd: cost }), scriptWriter: { mode: writer.mode, calls }, ...(personality ? { userPersonality: personality } : {}), anchor };
    return plan;
  }
}
