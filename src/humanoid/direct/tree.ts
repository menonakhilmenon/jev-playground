// Decision tree mode (docs/tree.md): after the flat request, the Decisions API walks the kinematic tree of the body
// (tree-assoc.ts) in up to three more passes, so each body part's pose is chosen knowing the related parts' choices.
//
//   pass 1, top-down     one request per depth level (legs | spine | head + both arms, siblings in the same request,
//                        every beat / timeline action in it). Each question names the ancestors' choices, and its
//                        options are filtered by association with the parent's choice (lift < FILTER_BELOW dropped).
//   pass 2, siblings     one request: every active part again, now seeing its parent, children, sibling and
//                        cross-chain partners (L/R arms, arm swing vs stride, hands vs gaze; leaf constraints such as
//                        planted feet or two-handed contacts push back on the trunk).
//   pass 3, conflicts    one request, only if needed: parts whose choice still sits in a rare combination with a
//                        neighbour (lift < CONFLICT_BELOW) are re-decided with the conflict named.
// Every answer is combined with the association model: score(o) = log p_api(o) + beta * sum_n log lift(n, o). A pick
// only changes when the new option beats the current one by HYSTERESIS (a coin-flip answer does not churn the pose).
// The tree re-decides pose choices only: the flat answers' confidence (router escalation), mask, tempo, root and
// every other question are left as they were.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OptionProb } from '../../types.js';
import { stableHash } from '../../decide/cache.js';
import type { ChoiceAnswer, ChoiceOption, DecisionAnswer, DecisionQuestion, DecisionsResult } from '../../decide/client.js';
import { BODY_PARTS, type BeatPlan, type BodyPart } from '../types.js';
import { PART_LABEL, questionName, type OptionSets } from './options.js';
import { beatLabel } from './questions.js';
import { movesQuestionName } from './mask.js';
import { isHoldDirection } from './script.js';
import { assocLift, TREE_DEPTH, TREE_LEVELS, TREE_PARENT, treeNeighbours, type AssocTable, type TreePart } from './tree-assoc.js';

export const FILTER_BELOW = 0.25;
export const CONFLICT_BELOW = 0.3;
export const MIN_OPTIONS = 4;
export const HYSTERESIS = 0.15;
export const DEFAULT_BETA = 1;

export interface TreeOptions {
  /** 1 = top-down only, 2 = + siblings, 3 = + conflict re-decide (default 3). */
  passes?: 1 | 2 | 3;
  /** Weight of the association model in the combined score (default 1; 0 = API answers only). */
  beta?: number;
  /** Association table (default: data/tree/associations.json; rules only when missing). */
  assoc?: AssocTable | null;
}

/** One decision node instance: a body part's pose for one beat (or one timeline action). */
export interface TreeItem {
  /** The flat question name this item re-decides (b0__spine, la1__pose, ...). Root items: their root question. */
  key: string;
  part: TreePart;
  /** Beat label + the director's note for this part. */
  context: string;
  options: ChoiceOption[];
  pick: string;
  dist?: OptionProb[];
  /** Re-decidable. Held parts and the root are neighbours only. */
  active: boolean;
  /** Key of the parent node's item. */
  parent?: string;
  /** Keys of every coupled item (parent, children, siblings, cross-chain). */
  neighbours: string[];
}

export interface TreeChange { key: string; pass: number; from: string; to: string }
export interface TreePassReport { pass: number; requests: number; questions: number; latencyMs: number; changed: number }
export interface TreeReport {
  items: number;
  active: number;
  passes: TreePassReport[];
  changes: TreeChange[];
  /** Conflicts left after the last pass (key: neighbour pair, lift). */
  conflicts: { key: string; with: string; lift: number }[];
  calls: number;
  latencyMs: number;
  costUsd: number;
  inputTokens: number;
}

export type TreeCall = (note: string, questions: DecisionQuestion[]) => Promise<DecisionsResult>;

// ---------------- association table ----------------
let ASSOC: AssocTable | null | undefined;
/** data/tree/associations.json (scripts/tree-assoc.ts; env TREE_ASSOC = another file), cached; null when absent (rules only). */
export function loadAssociations(path = process.env.TREE_ASSOC ?? join(process.cwd(), 'data/tree/associations.json')): AssocTable | null {
  if (ASSOC !== undefined) return ASSOC;
  try {
    ASSOC = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as AssocTable) : null;
  } catch {
    ASSOC = null;
  }
  return ASSOC;
}

// ---------------- scoring ----------------
const EPS = 1e-3;
/** API probability of an option (the answer's distribution; else 1 for its choice). */
function apiP(dist: OptionProb[] | undefined, choice: string | undefined, o: string): number {
  if (dist?.length) return dist.find((d) => d.value === o)?.probability ?? 0;
  return choice === o ? 1 : 0;
}

/** Sum of log lifts of `value` for `part` against the given neighbour items' picks. */
export function assocLog(table: AssocTable | null | undefined, part: TreePart, value: string, neighbours: TreeItem[]): number {
  let s = 0;
  for (const n of neighbours) s += Math.log(assocLift(table ?? undefined, n.part, part, n.pick, value));
  return s;
}

/**
 * Association filter: options whose lift with the parent's choice is below FILTER_BELOW are dropped, keeping at least
 * MIN_OPTIONS (the best by lift come back). Canonical order kept. Pure.
 */
export function filterByAssociation(options: ChoiceOption[], part: TreePart, against: TreeItem[], table: AssocTable | null | undefined, below = FILTER_BELOW, min = MIN_OPTIONS): ChoiceOption[] {
  if (!against.length) return options;
  const lifts = options.map((o) => Math.exp(assocLog(table, part, o.value, against)));
  const keep = new Set(options.filter((_, i) => lifts[i] >= below).map((o) => o.value));
  if (keep.size < Math.min(min, options.length)) {
    const ranked = options.map((o, i) => ({ v: o.value, l: lifts[i] })).sort((a, b) => b.l - a.l);
    for (const r of ranked) { if (keep.size >= Math.min(min, options.length)) break; keep.add(r.v); }
  }
  return options.filter((o) => keep.has(o.value));
}

/** Combined distribution over the asked options: p_api x prod lift^beta, renormalised. Pure. */
export function combine(options: ChoiceOption[], answer: ChoiceAnswer | undefined, part: TreePart, neighbours: TreeItem[], table: AssocTable | null | undefined, beta = DEFAULT_BETA): OptionProb[] {
  const raw = options.map((o) => ({ value: o.value, s: Math.log(apiP(answer?.probabilities, answer?.choice, o.value) + EPS) + beta * assocLog(table, part, o.value, neighbours) }));
  const mx = Math.max(...raw.map((r) => r.s));
  const ex = raw.map((r) => ({ value: r.value, e: Math.exp(r.s - mx) }));
  const z = ex.reduce((a, b) => a + b.e, 0) || 1;
  return ex.map((r) => ({ value: r.value, probability: r.e / z }));
}

/** Keep the current pick unless the best option beats it by HYSTERESIS (log), or it was filtered out. Pure. */
export function choose(dist: OptionProb[], current: string, hysteresis = HYSTERESIS): string {
  const best = dist.reduce((a, b) => (b.probability > a.probability ? b : a));
  const cur = dist.find((d) => d.value === current);
  if (!cur || cur.probability <= 0) return best.value;
  return Math.log(best.probability + EPS) - Math.log(cur.probability + EPS) > hysteresis ? best.value : current;
}

/**
 * The distribution with `v` on top: when the hysteresis keeps a pick that is not the argmax, its probability is swapped
 * with the best one (downstream re-picks, e.g. the bandit override, read the argmax). Pure.
 */
export function withTop(d: OptionProb[], v: string): OptionProb[] {
  const best = d.reduce((a, b) => (b.probability > a.probability ? b : a));
  if (best.value === v) return d;
  const pv = d.find((x) => x.value === v)?.probability ?? 0;
  return d.map((x) => (x.value === v ? { ...x, probability: best.probability } : x.value === best.value ? { ...x, probability: pv } : x));
}

// ---------------- question text ----------------
const desc = (it: TreeItem, v = it.pick) => it.options.find((o) => o.value === v)?.description;
const show = (it: TreeItem) => `${it.part === 'root' ? 'travel' : PART_LABEL[it.part as BodyPart]} = ${it.pick}${desc(it) ? ` (${desc(it)})` : ''}`;

function ancestors(it: TreeItem, by: Map<string, TreeItem>): TreeItem[] {
  const out: TreeItem[] = [];
  let p = it.parent ? by.get(it.parent) : undefined;
  while (p) { out.push(p); p = p.parent ? by.get(p.parent) : undefined; }
  return out;
}

/** Options that real motion pairs most with the given neighbours (for the instruction). */
function oftenWith(it: TreeItem, options: ChoiceOption[], against: TreeItem[], table: AssocTable | null | undefined): string {
  const r = options.map((o) => ({ v: o.value, l: Math.exp(assocLog(table, it.part, o.value, against)) })).filter((x) => x.l >= 1.3).sort((a, b) => b.l - a.l).slice(0, 3);
  return r.length ? ` In real motion it most often goes with: ${r.map((x) => x.v).join(', ')}.` : '';
}

const COORD_HINT: Record<BodyPart, string> = {
  legs: 'The feet carry the trunk: a deep lean or bow keeps both feet planted, travelling keeps them under the body, a hop bends the knees.',
  spine: 'Its children push back on it: arms reaching forward bring the chest forward, two-handed contacts (clap, cover face, cross chest) keep it square, a bowed head follows a bowed trunk.',
  head: 'The head finishes the trunk\'s line and often follows an active hand or the gesture\'s direction; a bow or slump looks down.',
  left_arm: 'In a walk or a step the arms swing in opposition to the legs; a two-handed gesture (clap, cover face, cross chest) uses both arms; a one-handed gesture leaves the other arm relaxed.',
  right_arm: 'In a walk or a step the arms swing in opposition to the legs; a two-handed gesture (clap, cover face, cross chest) uses both arms; a one-handed gesture leaves the other arm relaxed.',
};

export const TREE_NOTE =
  'Coordination pass: the body is decided as a connected kinematic chain (travel -> legs/pelvis -> spine/chest -> head and both arms). ' +
  'Each question names choices already made for the related body parts. Keep the director\'s note for the part, and pick the option that ' +
  'also fits those related parts the way a real body moves.';

// ---------------- passes ----------------
const tq = (pass: number, key: string) => `t${pass}__${key}`;

export async function runTree(items: TreeItem[], call: TreeCall, opts: TreeOptions = {}): Promise<{ items: TreeItem[]; dists: Record<string, OptionProb[]>; report: TreeReport }> {
  const table = opts.assoc === undefined ? loadAssociations() : opts.assoc;
  // env TREE_BETA / TREE_PASSES: experiment knobs (scripts/tree-eval.ts ablations)
  const envN = (k: string) => (process.env[k] !== undefined && Number.isFinite(Number(process.env[k])) ? Number(process.env[k]) : undefined);
  const beta = opts.beta ?? envN('TREE_BETA') ?? DEFAULT_BETA;
  const passes = opts.passes ?? (envN('TREE_PASSES') as TreeOptions['passes']) ?? 3;
  const by = new Map(items.map((it) => [it.key, { ...it }]));
  const all = [...by.values()];
  const dists: Record<string, OptionProb[]> = {};
  const report: TreeReport = { items: all.length, active: all.filter((i) => i.active).length, passes: [], changes: [], conflicts: [], calls: 0, latencyMs: 0, costUsd: 0, inputTokens: 0 };
  const nb = (it: TreeItem) => it.neighbours.map((k) => by.get(k)).filter((x): x is TreeItem => !!x);

  const ask = async (pass: number, note: string, qs: { it: TreeItem; q: DecisionQuestion; options: ChoiceOption[]; against: TreeItem[] }[]) => {
    const pr: TreePassReport = { pass, requests: 0, questions: qs.length, latencyMs: 0, changed: 0 };
    if (!qs.length) return pr;
    const r = await call(note, qs.map((x) => x.q));
    pr.requests = 1; pr.latencyMs = r.latencyMs;
    report.calls++; report.latencyMs += r.latencyMs; report.costUsd += r.costUsd; report.inputTokens += r.usage?.input_tokens ?? 0;
    // resolve top-down in tree order, each answer scored against its neighbours' CURRENT picks (Gauss-Seidel), so two
    // coupled parts asked in one request cannot swap their choices
    const ordered = [...qs].sort((a, b) => treeDepth(a.it.part) - treeDepth(b.it.part) || a.it.key.localeCompare(b.it.key));
    for (const x of ordered) {
      const a = r.byName[x.q.name] as DecisionAnswer | undefined;
      const ans = a?.type === 'choice' && x.options.some((o) => o.value === a.choice) ? a : undefined;
      if (!ans) continue; // refusal: keep the current pick
      const d = combine(x.options, ans, x.it.part, x.against, table, beta);
      const v = choose(d, x.it.pick);
      dists[x.it.key] = withTop(d, v);
      if (v !== x.it.pick) { report.changes.push({ key: x.it.key, pass, from: x.it.pick, to: v }); x.it.pick = v; pr.changed++; }
    }
    return pr;
  };
  const question = (pass: number, it: TreeItem, options: ChoiceOption[], text: string): DecisionQuestion => ({ type: 'choice', name: tq(pass, it.key), instructions: text, choices: options });

  // pass 1: top-down, one request per depth level
  for (const level of TREE_LEVELS) {
    const qs = all.filter((it) => it.active && (level as readonly string[]).includes(it.part)).map((it) => {
      const parent = it.parent ? by.get(it.parent) : undefined;
      const against = parent ? [parent] : [];
      const options = filterByAssociation(it.options, it.part, against, table);
      const chain = ancestors(it, by).map(show).join('; ');
      const text = `${it.context}. Decided further up the body (parent first): ${chain || 'nothing'}.${oftenWith(it, options, against, table)} Which ${PART_LABEL[it.part as BodyPart]} pose stages the direction AND fits the body above it in the chain?`;
      return { it, q: question(1, it, options, text), options, against };
    });
    report.passes.push(await ask(1, `${TREE_NOTE}\nPass 1 (top-down): deciding the ${level.map((p) => PART_LABEL[p]).join(', ')}.`, qs));
  }
  const merge = (p: TreePassReport) => {
    const prev = report.passes.find((x) => x.pass === p.pass);
    if (!prev) { report.passes.push(p); return; }
    prev.requests += p.requests; prev.questions += p.questions; prev.latencyMs += p.latencyMs; prev.changed += p.changed;
  };
  // fold pass-1 levels into one row
  const p1 = report.passes.splice(0).reduce<TreePassReport>((a, b) => ({ pass: 1, requests: a.requests + b.requests, questions: a.questions + b.questions, latencyMs: a.latencyMs + b.latencyMs, changed: a.changed + b.changed }), { pass: 1, requests: 0, questions: 0, latencyMs: 0, changed: 0 });
  report.passes.push(p1);

  // pass 2: siblings and bottom-up, one request
  if (passes >= 2) {
    const qs = all.filter((it) => it.active && it.part !== 'root').map((it) => {
      const against = nb(it);
      const rel = against.map((n) => `${n.key === it.parent ? 'parent ' : n.parent === it.key ? 'child ' : ''}${show(n)}`).join('; ');
      const text = `${it.context}. The related body parts are now: ${rel || 'none'}. ${COORD_HINT[it.part as BodyPart]}${oftenWith(it, it.options, against, table)} Current choice: ${it.pick}. Which ${PART_LABEL[it.part as BodyPart]} pose stages the direction and coordinates best with these parts?`;
      return { it, q: question(2, it, it.options, text), options: it.options, against };
    });
    merge(await ask(2, `${TREE_NOTE}\nPass 2 (siblings and bottom-up): every part sees its parent, children and partners.`, qs));
  }

  // pass 3: conflicts left under the association model
  const conflicts = () => {
    const out: { it: TreeItem; with: TreeItem; lift: number }[] = [];
    for (const it of all) {
      if (!it.active || it.part === 'root') continue;
      for (const n of nb(it)) {
        const l = assocLift(table ?? undefined, n.part, it.part, n.pick, it.pick);
        if (l < CONFLICT_BELOW) out.push({ it, with: n, lift: l });
      }
    }
    return out;
  };
  if (passes >= 3) {
    const found = conflicts();
    // of a conflicting pair of re-decidable parts, re-decide only the weaker one (lower probability of its current pick
    // in its latest distribution; a tie re-decides the later key): re-deciding both could swap them
    const support = (it: TreeItem) => apiP(dists[it.key] ?? it.dist, it.pick, it.pick);
    const keys = [...new Set(found.map((c) => {
      if (!c.with.active || c.with.part === 'root') return c.it.key;
      const a = support(c.it), b = support(c.with);
      return a < b ? c.it.key : b < a ? c.with.key : c.it.key > c.with.key ? c.it.key : c.with.key;
    }))];
    const qs = keys.map((k) => {
      const it = by.get(k)!;
      const against = nb(it);
      const options = filterByAssociation(it.options, it.part, against, table);
      const why = found.filter((c) => c.it.key === k || c.with.key === k).map((c) => (c.it.key === k ? `${it.pick} with ${show(c.with)}` : `${it.pick} with ${show(c.it)}`)).join('; ');
      const text = `${it.context}. Conflict: real bodies rarely combine ${why}. The related parts: ${against.map(show).join('; ')}.${oftenWith(it, options, against, table)} Re-decide the ${PART_LABEL[it.part as BodyPart]} pose so it stages the direction without the conflict.`;
      return { it, q: question(3, it, options, text), options, against };
    });
    merge(await ask(3, `${TREE_NOTE}\nPass 3 (refinement): re-deciding the parts in a rare combination.`, qs));
  }
  report.conflicts = conflicts().map((c) => ({ key: c.it.key, with: c.with.key, lift: Math.round(c.lift * 1000) / 1000 }));
  return { items: all, dists, report };
}

// ---------------- the beat path ----------------

/** Tree items for a beat plan from the flat request's answers (script directions decide which parts are active). */
export function beatTreeItems(plan: BeatPlan, sets: OptionSets, byName: Record<string, DecisionAnswer>, fallback: (beatIndex: number, part: BodyPart | 'root') => string): TreeItem[] {
  const out: TreeItem[] = [];
  for (const beat of plan.beats) {
    const i = beat.index;
    const bs = plan.script?.beats[i];
    const label = beatLabel(beat, plan.beats.length);
    const key = (p: TreePart) => questionName(i, p);
    const flat = (p: TreePart) => {
      const a = byName[key(p)];
      const opts = sets[p];
      return a?.type === 'choice' && opts.some((o) => o.value === a.choice) ? { pick: a.choice, dist: a.probabilities } : { pick: fallback(i, p), dist: undefined };
    };
    const r = flat('root');
    out.push({ key: key('root'), part: 'root', context: label, options: sets.root, pick: r.pick, active: false, neighbours: [] });
    for (const part of BODY_PARTS) {
      const f = flat(part);
      const dir = bs?.body[part];
      const moves = byName[movesQuestionName(i, part)];
      const active = bs ? !isHoldDirection(dir) : moves?.type === 'predicate' ? moves.probability >= 0.5 : true;
      const context = bs ? `${label}. Director's note for the ${PART_LABEL[part]}: ${isHoldDirection(dir) ? 'hold' : `"${(dir ?? '').replace(/"/g, "'")}"`}` : label;
      out.push({ key: key(part), part, context, options: sets[part], pick: f.pick, ...(f.dist ? { dist: f.dist } : {}), active, parent: key(TREE_PARENT[part]), neighbours: treeNeighbours(part).map(key) });
    }
  }
  return out;
}

/**
 * The flat answers with the tree's picks and distributions. Confidence stays the flat request's (router escalation
 * is unchanged). The distribution must be the tree's: the server's bandit override re-picks each part from it, so
 * keeping the flat distribution would silently undo the tree. Script repair also reads it ("maps to no clear pose"),
 * so a tree run can repair a different beat than the flat run. Pure.
 */
export function applyTreePicks(byName: Record<string, DecisionAnswer>, items: TreeItem[], dists: Record<string, OptionProb[]>): Record<string, DecisionAnswer> {
  const out = { ...byName };
  for (const it of items) {
    if (!it.active) continue;
    const a = byName[it.key];
    if (a?.type !== 'choice') continue;
    if (a.choice === it.pick && !dists[it.key]) continue;
    out[it.key] = { ...a, choice: it.pick, ...(dists[it.key] ? { probabilities: dists[it.key] } : {}) };
  }
  return out;
}

/** prompt_cache_key for the tree passes: the flat state is the shared prefix. */
export const treeCacheKey = (state: string) => `hdt-${stableHash(state).slice(0, 40)}`;

// ---------------- the layered timeline ----------------

/** The fields of a timeline action the tree needs (timeline/types.ts TimelineAction). */
export interface TreeAction { id: string; track: BodyPart; start: number; end: number; action: string }

const overlap = (a: TreeAction, b: TreeAction) => Math.min(a.end, b.end) - Math.max(a.start, b.start);

/**
 * Tree items for a layered timeline: one item per action (key `{id}__pose`), and a root item per legs action
 * (`{id}__root`). An action's parent is the parent track's action that overlaps it most (skipping up the chain when
 * that track is idle); its neighbours are the most-overlapping action of each coupled track. Pure.
 */
export function timelineTreeItems(actions: TreeAction[], sets: OptionSets, byName: Record<string, DecisionAnswer>, trackLabel: (t: BodyPart) => string): TreeItem[] {
  const poseKey = (a: TreeAction) => `${a.id}__pose`;
  const rootKey = (a: TreeAction) => `${a.id}__root`;
  const pickOf = (k: string, opts: ChoiceOption[], dflt: string) => {
    const a = byName[k];
    return a?.type === 'choice' && opts.some((o) => o.value === a.choice) ? { pick: a.choice, dist: a.probabilities } : { pick: dflt, dist: undefined };
  };
  const best = (a: TreeAction, track: BodyPart) => {
    let b: TreeAction | undefined, ov = 0.05;
    for (const x of actions) if (x.track === track && x !== a) { const o = overlap(a, x); if (o > ov) { ov = o; b = x; } }
    return b;
  };
  // the item key of part `p` concurrent with action a (root = the root of the concurrent legs action)
  const keyOf = (a: TreeAction, p: TreePart): string | undefined => {
    if (p === 'root') { const l = a.track === 'legs' ? a : best(a, 'legs'); return l ? rootKey(l) : undefined; }
    const x = best(a, p);
    return x ? poseKey(x) : undefined;
  };
  const out: TreeItem[] = [];
  for (const a of actions) {
    const opts = sets[a.track];
    const f = pickOf(poseKey(a), opts, opts[0].value);
    let parent: string | undefined;
    for (let p: TreePart | undefined = TREE_PARENT[a.track]; p && !parent; p = p === 'root' ? undefined : TREE_PARENT[p as BodyPart]) parent = keyOf(a, p);
    const neighbours = [...new Set(treeNeighbours(a.track).map((p) => keyOf(a, p)).filter((k): k is string => !!k))];
    if (parent && !neighbours.includes(parent)) neighbours.push(parent);
    const context = `Action ${a.id} on the ${trackLabel(a.track)} track, ${a.start.toFixed(1)}-${a.end.toFixed(1)} s: "${a.action.replace(/"/g, "'")}"`;
    out.push({ key: poseKey(a), part: a.track, context, options: opts, pick: f.pick, ...(f.dist ? { dist: f.dist } : {}), active: true, ...(parent ? { parent } : {}), neighbours });
    if (a.track === 'legs') {
      const r = pickOf(rootKey(a), sets.root, 'stay');
      out.push({ key: rootKey(a), part: 'root', context, options: sets.root, pick: r.pick, active: false, neighbours: [] });
    }
  }
  return out;
}

/** Depth of a part in the tree (root 0). */
export const treeDepth = (p: TreePart) => (p === 'root' ? 0 : TREE_DEPTH[p]);
