// Subtree critique -> re-decide loop (docs/pipeline.md): critique parsing and merging, which subtrees are re-decided,
// request parsing, the gate, top-down ordering, the structural (custom pose) candidate and the full-intensity candidate.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DecisionAnswer, DecisionQuestion, DecisionsRequest, DecisionsResult } from '../../src/decide/client.js';
import { poseMeta } from '../../src/humanoid/index.js';
import * as SUBTREE_COMPILE from '../../src/humanoid/critic/edits.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';
import {
  applyChanges, flaggedSubtrees, loopApplies, measuredEvidence, mergeCritiques, parseCritique, parseSubtreeLoop, SubtreeLoop, SUBTREE_PARTS, subtreeOf, type SubtreeCritique,
} from '../../src/humanoid/direct/subtree.js';

const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const kick = () => structuredClone(SCRIPT.bandai_kick_normal.decision);

function result(byName: Record<string, DecisionAnswer>): DecisionsResult {
  return { model: 'fake', answers: Object.values(byName), byName, latencyMs: 1, costUsd: 0, attempts: 1 } as unknown as DecisionsResult;
}
/** Decisions transport that answers every choice with `pick(question)` (p 0.9) and records the questions. */
function fakeCall(pick: (q: DecisionQuestion & { type: 'choice' }) => string, log: DecisionQuestion[][]) {
  return (async (req: DecisionsRequest) => {
    log.push(req.questions);
    const by: Record<string, DecisionAnswer> = {};
    for (const q of req.questions) if (q.type === 'choice') { const v = pick(q); by[q.name] = { type: 'choice', name: q.name, choice: v, confidence: 0.9, probabilities: [{ value: v, probability: 0.9 }, ...q.choices.filter((c) => c.value !== v).slice(0, 1).map((c) => ({ value: c.value, probability: 0.1 }))] }; }
    return result(by);
  }) as never;
}
const critic = (rows: Record<string, unknown>[]) => async () => ({ json: { looks_like: 'x', subtrees: rows }, costUsd: 0, latencyMs: 1 });

describe('subtree loop: pure parts', () => {
  it('parses one critique per subtree (1-based beats, unknown rows ignored, missing = ok)', () => {
    const cs = parseCritique({ subtrees: [
      { subtree: 'right_arm', verdict: 'fix', beats: [1, 2, 9], issue: 'too low', direction: 'raise it', severity: 'major' },
      { subtree: 'nose', verdict: 'fix', beats: [1], issue: '', direction: '', severity: 'critical' },
      { subtree: 'legs', verdict: 'ok', beats: [], issue: 'fine', direction: '', severity: 'minor' },
    ] }, 'llm', 2);
    expect(cs.map((c) => c.subtree)).toEqual(['legs', 'torso', 'left_arm', 'right_arm']);
    const ra = cs.find((c) => c.subtree === 'right_arm')!;
    expect(ra).toMatchObject({ ok: false, beats: [0, 1], severity: 0.65, source: 'llm' });
    expect(cs.find((c) => c.subtree === 'legs')!).toMatchObject({ ok: true, severity: 0 });
    expect(cs.find((c) => c.subtree === 'torso')!.ok).toBe(true);
    expect(parseCritique(undefined, 'vision', 1).every((c) => c.ok)).toBe(true);
  });

  it('merges two critics: flagged when either flags, beats unioned, max severity', () => {
    const a = parseCritique({ subtrees: [{ subtree: 'torso', verdict: 'fix', beats: [1], issue: 'upright', direction: 'bow', severity: 'major' }] }, 'llm', 2);
    const b = parseCritique({ subtrees: [{ subtree: 'torso', verdict: 'fix', beats: [2], issue: 'stiff', direction: 'deeper', severity: 'critical' }, { subtree: 'legs', verdict: 'fix', beats: [1], issue: 'slides', direction: 'plant', severity: 'minor' }] }, 'vision', 2);
    const m = mergeCritiques(a, b);
    expect(m.find((c) => c.subtree === 'torso')).toMatchObject({ ok: false, beats: [0, 1], severity: 0.95, source: 'both', issue: 'upright / stiff' });
    expect(m.find((c) => c.subtree === 'legs')).toMatchObject({ ok: false, source: 'vision', severity: 0.3 });
    // minor critiques do not trigger a re-decision at the default threshold; order is top-down
    expect(flaggedSubtrees(m)).toEqual(['torso']);
    expect(flaggedSubtrees(m, 0.2)).toEqual(['legs', 'torso']);
  });

  it('maps parts to subtrees and parses the request field', () => {
    expect(SUBTREE_PARTS.torso).toEqual(['spine', 'head']);
    expect(subtreeOf('head')).toBe('torso');
    expect(subtreeOf('legs')).toBe('legs');
    expect(parseSubtreeLoop(undefined)).toBeUndefined();
    expect(parseSubtreeLoop(true)).toMatchObject({ passes: 1, critic: 'llm', order: 'critique', placement: 'pre_sc' });
    expect(parseSubtreeLoop({ passes: 9, critic: 'both', order: 'topdown', placement: 'post_sc', structural: true, tolerance: 1 })).toMatchObject({ passes: 3, critic: 'both', order: 'topdown', placement: 'post_sc', structural: true, tolerance: 0.1 });
  });

  it('applies only to beat scripts (not timelines, anchored moves or script-less plans)', () => {
    const d = kick();
    expect(loopApplies(d)).toBeUndefined();
    expect(loopApplies({ ...d, timeline: {} as never })).toMatch(/timeline/);
    expect(loopApplies({ ...d, plan: { ...d.plan, script: undefined } })).toMatch(/script/);
  });

  it('evidence names every subtree per beat with the note, the pose and the measured shape', () => {
    const d = kick();
    const { compileWithEdits } = SUBTREE_COMPILE;
    const txt = measuredEvidence(d, compileWithEdits(d), POSES);
    expect(txt).toContain('Beat 1');
    expect(txt).toContain('Beat 2');
    for (const s of ['[legs]', '[torso]', '[left_arm]', '[right_arm]']) expect(txt).toContain(s);
    expect(txt).toContain('measured');
  });
});


describe('subtree loop: run', () => {
  const flagRightArmBeat2 = critic([{ subtree: 'right_arm', verdict: 'fix', beats: [2], issue: 'the right arm hangs during the kick', direction: 'swing it forward for balance', severity: 'major' }]);

  it('re-decides only the flagged subtree on the flagged beat, and keeps the change when the gate passes', async () => {
    const d = kick();
    const log: DecisionQuestion[][] = [];
    // beat 2's right arm is 'hold' in this script: flag beat 1 instead (directed)
    const flag = critic([{ subtree: 'right_arm', verdict: 'fix', beats: [1], issue: 'too stiff', direction: 'swing it', severity: 'major' }]);
    const cur = d.beats[0].poses.right_arm;
    const to = POSES.find((p) => p.part === 'right_arm' && p.name !== cur && p.name === 'reach_forward')?.name ?? POSES.find((p) => p.part === 'right_arm' && p.name !== cur)!.name;
    const loop = new SubtreeLoop({ poses: POSES, critic: flag, callFn: fakeCall(() => to, log), score: async (_p, clip) => ({ s: clip.id === loopBase.id ? 0.5 : 0.6, costUsd: 0 }) });
    const loopBase = SUBTREE_COMPILE.compileWithEdits(d);
    const r = await loop.run(d, { passes: 1 });
    expect(log).toHaveLength(1);
    expect(log[0].map((q) => q.name)).toEqual(['s1__b0__right_arm']);
    expect(r.report.accepted).toBe(1);
    expect(r.decision.beats[0].poses.right_arm).toBe(to);
    // nothing else changed
    for (const p of ['head', 'spine', 'left_arm', 'legs'] as const) expect(r.decision.beats[0].poses[p]).toBe(d.beats[0].poses[p]);
    expect(r.decision.beats[1].poses).toEqual(d.beats[1].poses);
  });

  it('rejects a candidate the held-out judge scores lower, and skips held parts', async () => {
    const d = kick();
    const log: DecisionQuestion[][] = [];
    const loop = new SubtreeLoop({ poses: POSES, critic: flagRightArmBeat2, callFn: fakeCall((q) => q.choices[0].value, log), score: async () => ({ s: 0.5, costUsd: 0 }) });
    const r = await loop.run(d, { passes: 1 });
    // beat 2's right arm is held: no question at all
    expect(log).toHaveLength(0);
    expect(r.report.accepted).toBe(0);

    const flag = critic([{ subtree: 'legs', verdict: 'fix', beats: [], issue: 'x', direction: 'y', severity: 'critical' }]);
    let n = 0;
    const base = SUBTREE_COMPILE.compileWithEdits(d);
    const lower = new SubtreeLoop({ poses: POSES, critic: flag, callFn: fakeCall((q) => q.choices.find((c) => !Object.values(d.beats[0].poses).includes(c.value))!.value, log), score: async (_p, clip) => ({ s: clip.id === base.id ? 0.5 : 0.4 - 0.01 * n++, costUsd: 0 }) });
    const r2 = await lower.run(d, { passes: 2 });
    expect(r2.report.accepted).toBe(0);
    expect(r2.decision.beats.map((b) => b.poses)).toEqual(d.beats.map((b) => b.poses));
    expect(r2.report.passes[0].candidates.every((c) => c.gate && !c.gate.ok)).toBe(true);

    // gate off (ablation): the same lower-scoring change is kept; force: the current pick is not offered
    const forced: DecisionQuestion[][] = [];
    const free = new SubtreeLoop({ poses: POSES, critic: flag, callFn: fakeCall((q) => q.choices[0].value, forced), score: async (_p, clip) => ({ s: clip.id === base.id ? 0.5 : 0.4, costUsd: 0 }) });
    const r3 = await free.run(d, { passes: 1, gate: false, force: true });
    expect(r3.report.accepted).toBe(1);
    const legs = forced[0].filter((q) => q.type === 'choice' && q.name.endsWith('__legs'));
    expect(legs.length).toBeGreaterThan(0);
    for (const q of legs) {
      const bi = Number(q.name.split('__')[1].slice(1));
      if (q.type === 'choice') expect(q.choices.map((c) => c.value)).not.toContain(d.beats[bi].poses.legs);
    }
    expect(parseSubtreeLoop({ force: true, gate: false })).toMatchObject({ force: true, gate: false });
  });

  it('top-down order asks one request per flagged subtree, legs first', async () => {
    const d = kick();
    const log: DecisionQuestion[][] = [];
    const flag = critic([
      { subtree: 'right_arm', verdict: 'fix', beats: [1], issue: 'a', direction: 'b', severity: 'major' },
      { subtree: 'legs', verdict: 'fix', beats: [1], issue: 'c', direction: 'd', severity: 'major' },
    ]);
    const loop = new SubtreeLoop({ poses: POSES, critic: flag, callFn: fakeCall((q) => q.choices[0].value, log), score: async () => ({ s: 0.5, costUsd: 0 }) });
    await loop.run(d, { passes: 1, order: 'topdown' });
    expect(log.map((qs) => qs.map((q) => q.name.split('__')[2]))).toEqual([['legs'], ['right_arm']]);
    log.length = 0;
    await loop.run(d, { passes: 1, order: 'critique' });
    expect(log).toHaveLength(1);
  });

  it('structural: also builds a custom pose from the angle bins as a second candidate', async () => {
    const d = kick();
    // beat 1 of the kick steps forward with the arms crossed (engine-bound: locomotion + contact, docs/custompose.md);
    // stage it standing with a plain arm so the custom candidate is allowed
    d.beats[0].root = 'stay';
    d.beats[0].poses.right_arm = 'arm_out_side';
    const log: DecisionQuestion[][] = [];
    const flag = critic([{ subtree: 'right_arm', verdict: 'fix', beats: [1], issue: 'a', direction: 'raise it high', severity: 'major' }]);
    const cur = d.beats[0].poses.right_arm;
    const loop = new SubtreeLoop({ poses: POSES, critic: flag, callFn: fakeCall((q) => (q.name.startsWith('s1__') ? cur : q.choices[q.choices.length - 1].value), log), score: async (_p, clip) => ({ s: clip.id.length % 2 ? 0.5 : 0.5, costUsd: 0 }) });
    const r = await loop.run(d, { passes: 1, structural: true });
    expect(log[0].some((q) => q.name.startsWith('x1_0_right_arm__'))).toBe(true);
    const c = r.report.passes[0].candidates.find((x) => x.label === 'custom');
    expect(c).toBeDefined();
    expect(c!.changes[0].to).toMatch(/^c_/);
  });

  it('structural: an engine-bound pick (crossed arms on a stepping beat) gets no custom candidate, only the re-pick', async () => {
    const d = kick();
    const log: DecisionQuestion[][] = [];
    const flag = critic([{ subtree: 'right_arm', verdict: 'fix', beats: [1], issue: 'a', direction: 'raise it high', severity: 'major' }]);
    const loop = new SubtreeLoop({ poses: POSES, critic: flag, callFn: fakeCall((q) => q.choices[q.choices.length - 1].value, log), score: async () => ({ s: 0.5, costUsd: 0 }) });
    const r = await loop.run(d, { passes: 1, structural: true });
    expect(log[0].some((q) => q.name.startsWith('x1_0_right_arm__'))).toBe(false);
    expect(r.report.passes[0].candidates.find((x) => x.label === 'custom')).toBeUndefined();
  });

  it('a kept pose that the script shrank is offered at full size', async () => {
    const d = kick();
    d.beats[0].intensity = { ...(d.beats[0].intensity ?? {}), right_arm: 0.5 };
    const cur = d.beats[0].poses.right_arm;
    const flag = critic([{ subtree: 'right_arm', verdict: 'fix', beats: [1], issue: 'too small', direction: 'bigger', severity: 'major' }]);
    const loop = new SubtreeLoop({ poses: POSES, critic: flag, callFn: fakeCall(() => cur, []), score: async (_p, clip) => ({ s: clip.id.length, costUsd: 0 }) });
    const r = await loop.run(d, { passes: 1 });
    expect(r.report.passes[0].candidates[0].changes).toEqual([{ beat: 0, part: 'right_arm', from: cur, to: cur, kind: 'repick' }]);
    expect(applyChanges(d, r.report.passes[0].candidates[0].changes).beats[0].intensity?.right_arm).toBeUndefined();
  });

  it('stops when no subtree is flagged (no re-decision request)', async () => {
    const log: DecisionQuestion[][] = [];
    const loop = new SubtreeLoop({ poses: POSES, critic: critic([]), callFn: fakeCall((q) => q.choices[0].value, log), score: async () => ({ s: 0.5, costUsd: 0 }) });
    const r = await loop.run(kick(), { passes: 3 });
    expect(log).toHaveLength(0);
    expect(r.report.passes).toHaveLength(1);
    expect(r.report.passes[0].flagged).toEqual([] as SubtreeCritique['subtree'][]);
  });
});
