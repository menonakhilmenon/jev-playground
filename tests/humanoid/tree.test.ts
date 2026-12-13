// Decision tree mode (docs/tree.md): tree construction, parent conditioning, the association filter, sibling and
// conflict passes, the timeline adapter, and flat mode byte-identical to before the tree existed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HumanoidDecisionsProvider } from '../../src/humanoid/direct/index.js';
import { buildOptionSets, questionName } from '../../src/humanoid/direct/options.js';
import { applyTreePicks, beatTreeItems, choose, combine, filterByAssociation, runTree, timelineTreeItems, type TreeItem } from '../../src/humanoid/direct/tree.js';
import { assocLift, mineAssociations, ruleLift, TREE_LEVELS, TREE_PARENT, treeNeighbours, type AssocTable } from '../../src/humanoid/direct/tree-assoc.js';
import type { DecisionAnswer, DecisionQuestion, DecisionsResult } from '../../src/decide/client.js';
import type { BeatPlan, SequenceDecision } from '../../src/humanoid/types.js';
import { fakeFetch, flatHashes, GOLDEN_IDS } from './tree-flat-golden.js';
import { FAKE_POSES } from './direct-fixtures.js';

const GOLDEN = 'tests/humanoid/tree-flat-golden.json';
const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const SETS = buildOptionSets(FAKE_POSES);
const NO_ASSOC: AssocTable | null = null; // rules only: deterministic tests

describe('tree mode: flat mode unchanged', () => {
  it('flat mode sends byte-identical requests and returns identical decisions (golden recorded before the tree existed)', async () => {
    const got = await flatHashes();
    if (process.env.UPDATE_TREE_GOLDEN === '1' || !existsSync(GOLDEN)) writeFileSync(GOLDEN, JSON.stringify(got, null, 1) + '\n');
    expect(got).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
  });

  it('tree: false overrides a plan that asks for the tree (still the flat golden)', async () => {
    const entries = SCRIPT;
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
    const id = GOLDEN_IDS[0];
    const bodies: string[] = [];
    const plan: BeatPlan = { ...entries[id].decision.plan, seed: 12345, decisionTree: 'tree' };
    await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fakeFetch(bodies) }, cacheSize: 0, tree: false }).decide(plan, FAKE_POSES);
    expect(bodies).toHaveLength(1);
    // the request is the flat one (the plan flag itself is not sent)
    const { createHash } = await import('node:crypto');
    expect(createHash('sha1').update(bodies[0]).digest('hex').slice(0, 16)).toBe(golden[id].requests[0]);
  });
});

describe('tree construction', () => {
  it('follows the kinematic chain: root -> legs -> spine -> head / arms, levels top-down', () => {
    expect(TREE_PARENT).toEqual({ legs: 'root', spine: 'legs', head: 'spine', left_arm: 'spine', right_arm: 'spine' });
    expect(TREE_LEVELS.map((l) => [...l])).toEqual([['legs'], ['spine'], ['head', 'left_arm', 'right_arm']]);
    expect(treeNeighbours('left_arm')).toEqual(expect.arrayContaining(['spine', 'right_arm', 'legs', 'root', 'head']));
  });

  it('beat items: one node per part + the root per beat, parents in the same beat, held parts inactive', () => {
    const plan = SCRIPT.cmu_143_18_sit_getup.decision.plan;
    const items = beatTreeItems(plan, SETS, {}, (_i, p) => (p === 'root' ? 'stay' : SETS[p][0].value));
    expect(items).toHaveLength(plan.beats.length * 6);
    const by = new Map(items.map((x) => [x.key, x]));
    expect(by.get('b0__legs')!.parent).toBe('b0__root');
    expect(by.get('b0__spine')!.parent).toBe('b0__legs');
    expect(by.get('b1__head')!.parent).toBe('b1__spine');
    expect(by.get('b1__right_arm')!.neighbours).toEqual(expect.arrayContaining(['b1__left_arm', 'b1__legs', 'b1__spine', 'b1__root']));
    // the script holds the head and arms in this take: they are neighbours, not re-decided
    expect(by.get('b0__head')!.active).toBe(false);
    expect(by.get('b0__legs')!.active).toBe(true);
    expect(by.get('b0__root')!.active).toBe(false);
    expect(by.get('b0__spine')!.context).toContain('lean forward');
  });

  it('timeline items: parent = the most-overlapping action on the parent track, skipping up an idle track', () => {
    const acts = [
      { id: 'lg1', track: 'legs' as const, start: 0, end: 4, action: 'walk forward' },
      { id: 'ra1', track: 'right_arm' as const, start: 1, end: 3, action: 'wave' },
      { id: 'sp1', track: 'spine' as const, start: 3.5, end: 4, action: 'lean' },
      { id: 'hd1', track: 'head' as const, start: 3.4, end: 4, action: 'nod' },
    ];
    const byName: Record<string, DecisionAnswer> = { lg1__root: { type: 'choice', name: 'lg1__root', choice: 'step_forward', confidence: 0.9, probabilities: [] } };
    const items = timelineTreeItems(acts, SETS, byName, (t) => t);
    const by = new Map(items.map((x) => [x.key, x]));
    expect(by.get('lg1__pose')!.parent).toBe('lg1__root');
    expect(by.get('lg1__root')!.pick).toBe('step_forward');
    expect(by.get('ra1__pose')!.parent).toBe('lg1__pose'); // spine idle during the wave -> legs
    expect(by.get('hd1__pose')!.parent).toBe('sp1__pose');
  });
});

describe('association model and filter', () => {
  it('rules: travel keeps the feet under the body, a clap needs both hands, a bow looks down', () => {
    expect(ruleLift('root', 'legs', 'step_forward', 'kneel_left')).toBeLessThan(0.2);
    expect(ruleLift('left_arm', 'right_arm', 'clap', 'clap')).toBeGreaterThan(3);
    expect(ruleLift('left_arm', 'right_arm', 'clap', 'rest')).toBeLessThan(0.3);
    expect(assocLift(undefined, 'spine', 'head', 'bow', 'look_down')).toBeGreaterThan(2);
    // symmetric lookup: the reverse direction of an edge reads the same lift
    expect(assocLift(undefined, 'head', 'spine', 'look_down', 'bow')).toBe(assocLift(undefined, 'spine', 'head', 'bow', 'look_down'));
    expect(assocLift(undefined, 'head', 'legs', 'nod', 'sit')).toBe(1); // not an edge
  });

  it('mined lifts: co-occurring labels rise above 1, take-weighted, shrunk without support', () => {
    const take = (n: number, l: Record<string, string>) => Array.from({ length: n }, () => ({ ...l }));
    const t = mineAssociations([
      take(10, { spine: 'bow', head: 'look_down' }), take(10, { spine: 'bow', head: 'look_down' }),
      take(10, { spine: 'upright', head: 'neutral' }), take(10, { spine: 'upright', head: 'neutral' }), take(1000, { spine: 'upright', head: 'neutral' }),
    ], 'test');
    expect(t.takes).toBe(5);
    expect(t.lift['spine>head'].bow.look_down).toBeGreaterThan(1.5);
    expect(t.lift['spine>head'].bow.neutral ?? 1).toBeLessThan(1);
    expect(t.marginals.spine!.upright).toBeCloseTo(0.6, 5); // the 1000-frame take weighs one take
  });

  it('filter: options incompatible with the parent choice are dropped, keeping at least MIN_OPTIONS', () => {
    const root: TreeItem = { key: 'b0__root', part: 'root', context: '', options: SETS.root, pick: 'step_forward', active: false, neighbours: [] };
    const kept = filterByAssociation(SETS.legs, 'legs', [root], NO_ASSOC).map((o) => o.value);
    for (const bad of ['kneel_left', 'kneel_right', 'sit', 'squat', 'jump_tuck']) expect(kept).not.toContain(bad);
    expect(kept).toContain('stand');
    expect(kept.length).toBeGreaterThanOrEqual(4);
    // canonical order kept
    expect(kept).toEqual(SETS.legs.map((o) => o.value).filter((v) => kept.includes(v)));
    // no parent: nothing filtered
    expect(filterByAssociation(SETS.legs, 'legs', [], NO_ASSOC)).toEqual(SETS.legs);
  });

  it('combine + choose: the association reweights a close call; hysteresis keeps a near-tie', () => {
    const spine: TreeItem = { key: 'b0__spine', part: 'spine', context: '', options: SETS.spine, pick: 'bow', active: true, neighbours: [] };
    const ans = { type: 'choice' as const, name: 'x', choice: 'look_up', confidence: 0.5, probabilities: [{ value: 'look_up', probability: 0.5 }, { value: 'look_down', probability: 0.45 }, { value: 'neutral', probability: 0.05 }] };
    const d = combine(SETS.head, ans, 'head', [spine], NO_ASSOC);
    expect(d.reduce((a, b) => a + b.probability, 0)).toBeCloseTo(1, 6);
    expect(choose(d, 'look_up')).toBe('look_down');
    // no association: a 0.50 vs 0.45 split is within the hysteresis -> keep the current pick
    expect(choose(combine(SETS.head, ans, 'head', [], NO_ASSOC), 'look_down')).toBe('look_down');
  });
});

/** Fake transport for runTree: answers every question with `pick(name, values)`, records the requests. */
function fakeTreeCall(pick: (name: string, values: string[]) => string, log: { note: string; qs: DecisionQuestion[] }[]) {
  return async (note: string, qs: DecisionQuestion[]): Promise<DecisionsResult> => {
    log.push({ note, qs });
    const byName: Record<string, DecisionAnswer> = {};
    for (const q of qs) {
      if (q.type !== 'choice') continue;
      const vals = q.choices.map((c) => c.value);
      const v = pick(q.name, vals);
      byName[q.name] = { type: 'choice', name: q.name, choice: v, confidence: 0.8, probabilities: vals.map((x) => ({ value: x, probability: x === v ? 0.8 : 0.2 / (vals.length - 1) })) };
    }
    return { model: 'fake', answers: Object.values(byName), byName, usage: { input_tokens: 100 }, latencyMs: 10, costUsd: 0.00001, attempts: 1, raw: {} };
  };
}

describe('passes', () => {
  const plan = (body: Record<string, string>): BeatPlan => {
    const base = SCRIPT.bandai_walk_sad.decision.plan;
    return { ...base, script: { ...base.script!, beats: [{ ...base.script!.beats[0], body: body as never }] }, beats: base.beats.slice(0, 1) };
  };
  const flatPick = (picks: Record<string, string>): Record<string, DecisionAnswer> => Object.fromEntries(Object.entries(picks).map(([k, v]) => [k, { type: 'choice', name: k, choice: v, confidence: 0.6, probabilities: [{ value: v, probability: 0.6 }] }]));

  it('pass 1 is top-down: one request per level, each question names the parent choice made in the request before', async () => {
    const p = plan({ head: 'look at the floor', spine: 'bow deeply', left_arm: 'hang', right_arm: 'hang', legs: 'bend the knees' });
    const byName = flatPick({ b0__root: 'stay', b0__legs: 'stand', b0__spine: 'upright', b0__head: 'look_up', b0__left_arm: 'rest', b0__right_arm: 'rest' });
    const items = beatTreeItems(p, SETS, byName, () => 'stay');
    const log: { note: string; qs: DecisionQuestion[] }[] = [];
    const t = await runTree(items, fakeTreeCall((n, vals) => (n === 't1__b0__legs' ? 'crouch' : n === 't1__b0__spine' ? 'bow' : n.endsWith('head') ? 'look_down' : vals[0]), log), { assoc: NO_ASSOC, passes: 1 });
    expect(log.map((l) => l.qs.map((q) => q.name))).toEqual([['t1__b0__legs'], ['t1__b0__spine'], ['t1__b0__head', 't1__b0__left_arm', 't1__b0__right_arm']]);
    // the spine question sees the legs answer of the previous request; the head question sees spine + legs
    expect(log[1].qs[0].instructions).toContain('legs = crouch');
    expect(log[2].qs[0].instructions).toMatch(/spine\/torso = bow.*legs = crouch.*travel = stay/);
    // a bowing parent filters look_up out of the head's options
    const headQ = log[2].qs[0];
    expect(headQ.type === 'choice' && headQ.choices.map((c) => c.value)).not.toContain('look_up');
    expect(t.report.calls).toBe(3);
    expect(t.items.find((x) => x.key === 'b0__head')!.pick).toBe('look_down');
    // applyTreePicks: the new pick, the flat confidence (routing unchanged), the tree's distribution (the bandit
    // override re-picks from it)
    const out = applyTreePicks(byName, t.items, t.dists);
    expect(out.b0__spine).toMatchObject({ choice: 'bow', confidence: 0.6 });
    const sp = out.b0__spine as { probabilities: { value: string; probability: number }[] };
    expect(sp.probabilities.reduce((a, b) => (b.probability > a.probability ? b : a)).value).toBe('bow');
    expect(out.b0__root).toBe(byName.b0__root);
  });

  it('pass 2 reconciles siblings (clap needs both hands); pass 3 re-decides what still conflicts', async () => {
    const p = plan({ head: 'hold', spine: 'hold', left_arm: 'clap', right_arm: 'clap', legs: 'hold' });
    const byName = flatPick({ b0__root: 'stay', b0__legs: 'stand', b0__spine: 'upright', b0__head: 'neutral', b0__left_arm: 'clap', b0__right_arm: 'rest' });
    const items = beatTreeItems(p, SETS, byName, () => 'stay');
    const log: { note: string; qs: DecisionQuestion[] }[] = [];
    // the model keeps its flat answers in passes 1-2; told about the conflict in pass 3, it follows the director's note
    const t = await runTree(items, fakeTreeCall((n, vals) => {
      const k = n.replace(/^t\d__/, '');
      if (n.startsWith('t3__') && vals.includes('clap')) return 'clap';
      const v = (byName[k] as { choice: string } | undefined)?.choice;
      return v && vals.includes(v) ? v : vals[0];
    }, log), { assoc: NO_ASSOC });
    const pass2 = log.find((l) => l.note.includes('Pass 2'))!;
    expect(pass2.qs.map((q) => q.name).sort()).toEqual(['t2__b0__left_arm', 't2__b0__right_arm']);
    expect(pass2.qs.find((q) => q.name === 't2__b0__right_arm')!.instructions).toContain('left-arm');
    // clap + rest is a rare pair (rules: 0.2): pass 3 names the conflict and re-decides ONE side of it (the weaker),
    // so the two arms cannot swap
    const pass3 = log.find((l) => l.note.includes('Pass 3'))!;
    expect(pass3.qs).toHaveLength(1);
    expect(pass3.qs[0].instructions).toContain('Conflict');
    const la = t.items.find((x) => x.key === 'b0__left_arm')!.pick, ra = t.items.find((x) => x.key === 'b0__right_arm')!.pick;
    expect(ruleLift('left_arm', 'right_arm', la, ra)).toBeGreaterThanOrEqual(0.3);
    expect(t.report.conflicts).toEqual([]);
    expect(t.report.passes.map((x) => x.pass)).toEqual([1, 2, 3]);
  });

  it('the provider runs the tree when the plan asks for it, records the calls and keeps flat-only fields', async () => {
    const id = 'bandai_walk_sad';
    const bodies: string[] = [];
    const planT: BeatPlan = { ...SCRIPT[id].decision.plan, seed: 12345, decisionTree: 'tree' };
    const d = await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fakeFetch(bodies) }, cacheSize: 0 }).decide(planT, FAKE_POSES);
    const reqs = bodies.map((b) => JSON.parse(b));
    expect(reqs.length).toBeGreaterThanOrEqual(4); // flat + 3 top-down levels (+ siblings, + conflicts)
    // tree passes reuse the flat state as a shared prefix, with their own note after it
    expect(reqs[1].input[1]).toEqual(reqs[0].input[1]);
    expect(reqs[1].input[2].content).toContain('Pass 1');
    expect(reqs.slice(1).every((r) => r.questions.every((q: { name: string }) => /^t[123]__/.test(q.name)))).toBe(true);
    const raw = d.raw as { tree?: { calls: number }; calls: unknown[] };
    expect(raw.tree?.calls).toBe(reqs.length - 1);
    expect(raw.calls).toHaveLength(reqs.length);
    // flat-only answers (tempo, root) are the flat request's
    const flat = await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fakeFetch([]) }, cacheSize: 0 }).decide({ ...planT, decisionTree: undefined }, FAKE_POSES);
    expect(d.beats.map((b) => [b.root, b.tempo, b.easing, b.confidence])).toEqual(flat.beats.map((b) => [b.root, b.tempo, b.easing, b.confidence]));
    expect(d.beats[0].poses).toBeDefined();
    expect(questionName(0, 'legs')).toBe('b0__legs');
  });
});
