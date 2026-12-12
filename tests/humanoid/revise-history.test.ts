// Client-side version history of the feedback loop (src/app/humanoid/feedback.ts): sessions, branching / revert,
// compare, lineage history, persistence (prune / parse / quota), labels and the cells to highlight.
import { describe, expect, it } from 'vitest';
import {
  addVersion, changeLines, CHIP_LABELS, currentVersion, feedbackHistory, findByClip, highlightTargets, isBranchPoint, lineage, newSession,
  parseStore, pruneStore, routeLabel, saveStore, setCompare, setCurrent, STORE_KEY, upsertSession, type ClientSession, type FeedbackStore,
} from '../../src/app/humanoid/feedback.js';
import { FEEDBACK_CHIPS, type FeedbackRoute, type RevisionChanges } from '../../src/humanoid/direct/revise.js';
import type { HRunResponse } from '../../src/app/humanoid/api.js';

const run = (id: string, prompt = 'Waves'): HRunResponse => ({ prompt, ts: 1, clip: { id } as HRunResponse['clip'], decision: { prompt, beats: [], plan: { prompt, beats: [] } } as unknown as HRunResponse['decision'] });
const fb = (s: ClientSession, parentId: string, id: string, feedback: string) => addVersion(s, { id, parentId, kind: 'feedback', feedback, run: run(id), ts: 2 });

describe('version history', () => {
  it('v1 -> v2 -> v3, revert to v1 and branch, lineage and history', () => {
    let s = newSession(run('c1'), 's_test');
    expect(s.versions.map((v) => [v.id, v.n])).toEqual([['v_c1', 1]]);
    s = fb(s, 'v_c1', 'v2', 'slower');
    s = fb(s, 'v2', 'v3', 'bigger');
    expect(currentVersion(s).id).toBe('v3');
    expect(s.compareId).toBe('v2'); // a new version compares with its parent by default
    expect(feedbackHistory(s, 'v3')).toEqual(['slower', 'bigger']);
    // revert: view v1; the next feedback branches from it
    s = setCurrent(s, 'v_c1');
    expect(currentVersion(s).id).toBe('v_c1');
    expect(isBranchPoint(s, 'v_c1')).toBe(true);
    s = fb(s, 'v_c1', 'v4', 'other hand');
    expect(currentVersion(s).n).toBe(4);
    expect(lineage(s, 'v4').map((v) => v.n)).toEqual([1, 4]);
    expect(feedbackHistory(s, 'v4')).toEqual(['other hand']);
    expect(isBranchPoint(s, 'v4')).toBe(false);
    // unknown ids are ignored; compare cannot be the current version
    expect(setCurrent(s, 'nope')).toBe(s);
    expect(setCompare(s, 'v4').compareId).toBeUndefined();
    expect(setCompare(s, 'v2').compareId).toBe('v2');
  });

  it('store: upsert, find by clip, prune keeps v1/current, parse rejects junk, save survives the quota', () => {
    let store: FeedbackStore = { v: 1, sessions: [] };
    let s = newSession(run('a1'), 's_a');
    for (let i = 2; i <= 40; i++) s = fb(s, i === 2 ? 'v_a1' : `v${i - 1}`, `v${i}`, `fb ${i}`);
    s = setCurrent(s, 'v5');
    store = upsertSession(store, s);
    expect(findByClip(store, 'v7')?.version.n).toBe(7);
    const p = pruneStore(store, 8, 10);
    const ids = p.sessions[0].versions.map((v) => v.id);
    expect(ids.length).toBeLessThanOrEqual(10);
    expect(ids).toContain('v_a1');
    expect(ids).toContain('v5');
    expect(ids).toContain('v40');
    for (let k = 0; k < 10; k++) store = upsertSession(store, newSession(run(`x${k}`), `s_${k}`));
    expect(pruneStore(store).sessions.length).toBe(8);
    expect(parseStore('{"v":2}').sessions).toEqual([]);
    expect(parseStore('not json').sessions).toEqual([]);
    expect(parseStore(JSON.stringify({ v: 1, sessions: [{ id: 'x', versions: [{ nope: 1 }] }] })).sessions).toEqual([]);
    const round = parseStore(JSON.stringify(pruneStore(store)));
    expect(round.sessions.length).toBe(8);
    expect(round.currentSession).toBe('s_9');
    // quota: a storage that throws above a size drops the oldest sessions until it fits
    const saved: Record<string, string> = {};
    const tiny = { setItem: (k: string, v: string) => { if (v.length > 1000) throw new Error('QuotaExceeded'); saved[k] = v; } };
    const kept = saveStore(tiny, store);
    expect(saved[STORE_KEY]).toBeDefined();
    expect(kept.sessions.length).toBeLessThan(8);
    expect(kept.sessions[kept.sessions.length - 1].id).toBe('s_9');
  });

  it('chip labels match the server chips', () => {
    expect(CHIP_LABELS).toEqual(FEEDBACK_CHIPS.map((c) => c.label));
  });
});

describe('labels and highlights', () => {
  const route: FeedbackRoute = { path: 'fast', via: 'decisions', aspect: 'timing', knobs: { tempo: 'slower' }, targetBeats: [1], targetSource: 'decisions', reasons: [], latencyMs: { route: 300, restage: 120, total: 420 }, costUsd: 0.0002 };
  it('route label', () => {
    expect(routeLabel(route)).toBe('routed: timing → fast path (no LLM) · 420 ms');
    expect(routeLabel({ ...route, path: 'llm', aspect: 'structure', latencyMs: { route: 400, restage: 3000, total: 3400 } })).toBe('routed: beats → script reviser (LLM) · 3.4 s');
  });
  it('change lines and table highlights', () => {
    const c: RevisionChanges = {
      beatMap: [null, 0, 1], removedBeats: [2], untouched: [1], identicalUntouched: 1, style: [{ field: 'style exaggeration', from: 'natural (1.00)', to: 'broad (1.80)' }],
      beats: [
        { beat: 0, from: null, status: 'new', script: [], cells: [] },
        { beat: 1, from: 0, status: 'kept', script: [], cells: [] },
        { beat: 2, from: 1, status: 'edited', script: [{ field: 'right_arm', from: 'wave', to: 'wave high' }, { field: 'move', from: '0.90 s', to: '1.20 s' }], cells: [{ field: 'tempo', from: 'normal', to: 'slow' }, { field: 'move', from: '0.90 s', to: '1.20 s' }] },
      ],
    };
    const lines = changeLines(c);
    expect(lines.map((l) => l.kind)).toEqual(['new', 'edited', 'removed', 'style', 'kept']);
    expect(lines[1].text).toBe('beat 3 (was 2): tempo normal → slow · move 0.90 s → 1.20 s · right arm: “wave” → “wave high”');
    expect(lines[4].text).toContain('1/1 untouched beats have identical decisions');
    const h = highlightTargets(c);
    expect([...h.cells.entries()]).toEqual([['2:tempo', 'normal']]); // 'move' is not a table row
    expect([...h.heads.entries()]).toEqual([[0, 'new'], [2, 'edited']]);
  });
});
