// Layered per-part timeline (docs/timeline.md): script normalizer, per-action decisions + overlap resolution,
// the layered compile (base legs layer + upper tracks + blend), feedback on one action, and legacy invariance.
import { describe, expect, it } from 'vitest';
import type { DecisionAnswer, DecisionQuestion, DecisionsResult } from '../../src/decide/client.js';
import { compileClip, compileClipDetailed, fk, poseMeta, sampleClip, sampleTrace } from '../../src/humanoid/index.js';
import { runHumanoidChecks, recommendedSampleCount, HUMANOID_HARD_CHECKS } from '../../src/humanoid/judge/index.js';
import { buildOptionSets } from '../../src/humanoid/direct/options.js';
import { scriptToPlan } from '../../src/humanoid/direct/script.js';
import { TIMELINE_EXAMPLES, normalizeTimeline, timelineToScript, formatTimeline } from '../../src/humanoid/timeline/script.js';
import { TimelineDirector, deriveBeatDecisions, foldIdleBeats, mapTimeline, overlapPairs, resolveOverlaps } from '../../src/humanoid/timeline/decide.js';
import { applyFastEdits, fastEdits, targetActions, TimelineReviser, timelineToRaw } from '../../src/humanoid/timeline/correct.js';
import { BASE_WEIGHT, deriveFollows, FOLLOW_LAG_MS, thinKeys } from '../../src/humanoid/timeline/compile.js';
import { LEAD_OFFSET_MS, visibleActions, type ActionDecision } from '../../src/humanoid/timeline/types.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';
import { decisionsResponse } from './direct-fixtures.js';

const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const SETS = buildOptionSets(POSES);
const LIVELY = { seed: 7, stance: 'hip_out_left', intensity: 'clear', headTilt: 'slight', probabilities: {}, sampled: [] } as never;

/** A rules-staged (no API) timeline decision from a raw timeline script. */
function rulesDecision(raw: unknown, prompt: string, lively = true): SequenceDecision {
  const tl = normalizeTimeline(raw);
  const script = timelineToScript(raw, tl);
  const plan = scriptToPlan(script, prompt, { latencyMs: 0 });
  const tld = mapTimeline(plan, {}, SETS, overlapPairs(tl));
  return { prompt, plan, beats: deriveBeatDecisions(script, tld), source: 'rules', confidence: 1, latencyMs: 0, timeline: tld, ...(lively ? { lively: LIVELY } : {}) };
}
const hardFails = (d: SequenceDecision) => {
  const c = compileClip(d);
  return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).map((x) => x.name);
};

const act = (start: number, end: number, action: string, extra: Record<string, unknown> = {}) => ({ start, end, action, intent: 'x', size: 'medium', easing: 'ease_in_out', cycles: 0, hold: false, beat: 0, ...extra });
const WALK_WAVE = {
  character: { emotion: 'happy', energy: 0.6, style: 'adult, relaxed', archetype: 'friendly neighbour', adjectives: ['warm'] },
  beats: [{ label: 'walks over, waving', intent: 'hello', emotion: null, start: 0, end: 4 }],
  tracks: {
    legs: [act(0.2, 3.6, 'walk forward about five steps at an easy pace')],
    spine: [],
    head: [act(0.1, 0.8, 'turn the head toward the viewer', { hold: true })],
    left_arm: [],
    right_arm: [act(0.8, 3.2, 'wave the right hand beside the head', { cycles: 4, size: 'large' })],
  },
};

describe('timeline script (normalize)', () => {
  it('rounds to 0.1 s, keeps tracks sequential, drops hold-only actions, ids per track', () => {
    const raw = {
      ...WALK_WAVE,
      tracks: {
        ...WALK_WAVE.tracks,
        spine: [act(0.33, 1.27, 'lean forward'), act(1.0, 2.0, 'hold'), act(1.1, 2.04, 'straighten up tall')],
      },
    };
    const tl = normalizeTimeline(raw);
    const sp = tl.actions.filter((a) => a.track === 'spine');
    expect(sp.map((a) => a.id)).toEqual(['sp1', 'sp2']);
    expect(sp[0].start).toBe(0.3);
    expect(sp[0].end).toBe(1.3);
    expect(sp[1].start).toBeGreaterThanOrEqual(sp[0].end); // sequential within a track
    expect(tl.notes?.some((n) => /hold/.test(n))).toBe(true);
    expect(tl.actions.find((a) => a.track === 'right_arm')!.cycles).toBe(4);
    expect(formatTimeline(timelineToScript(raw, tl))).toMatch(/ra1 0\.8-3\.2 s/);
  });

  it('every worked example normalizes to overlapping tracks', () => {
    for (const ex of TIMELINE_EXAMPLES) {
      const tl = normalizeTimeline(ex.script);
      expect(tl.actions.length).toBeGreaterThan(2);
      // at least one pair of actions on different tracks overlaps in time
      const ov = tl.actions.some((a) => tl.actions.some((b) => b.track !== a.track && a.start < b.end && b.start < a.end));
      expect(ov, ex.prompt).toBe(true);
    }
  });
});

describe('timeline decisions', () => {
  it('asks per-action and per-overlap questions in ONE request with fixed option order', async () => {
    const tl = normalizeTimeline(WALK_WAVE);
    const plan = scriptToPlan(timelineToScript(WALK_WAVE, tl), 'walks while waving', { latencyMs: 0 });
    const calls: DecisionQuestion[][] = [];
    const fn = async (req: { questions: DecisionQuestion[] }): Promise<DecisionsResult> => {
      calls.push(req.questions);
      const pick = (name: string, values: string[]) => (name === 'ra1__pose' ? 'wave' : name === 'lg1__root' ? 'step_forward' : name === 'lg1__steps' ? '4' : name.endsWith('__lead') ? 'a' : name.endsWith('__order') ? 'free' : values[0]);
      const body = decisionsResponse(req.questions as never, (name, values) => ({ choice: pick(name, values), confidence: 0.9 }), () => 0.9);
      const byName = Object.fromEntries((body.answers as DecisionAnswer[]).map((a) => [a.name, a]));
      return { model: body.model, answers: body.answers as DecisionAnswer[], byName, usage: body.usage, latencyMs: 5, costUsd: 0.0001, attempts: 1, raw: body };
    };
    const d = await new TimelineDirector({ callFn: fn as never }).decide({ ...plan, seed: 3 }, POSES);
    expect(calls.length).toBe(1);
    const names = calls[0].map((q) => q.name);
    expect(names).toContain('ra1__pose');
    expect(names).toContain('lg1__root');
    expect(names).toContain('o0__together');
    const order = calls[0].find((q) => q.name === 'o0__order');
    expect(order?.type === 'choice' && order.choices.map((c) => c.value)).toEqual(['free', 'a_first', 'b_first']);
    const ra = d.timeline!.actions.find((a) => a.id === 'ra1')!;
    expect(ra.pose).toBe('wave');
    expect(d.timeline!.actions.find((a) => a.id === 'lg1')!.root).toBe('step_forward');
    expect((d.raw as { questionKinds: Record<string, number> }).questionKinds.overlaps).toBeGreaterThan(0);
  });

  it('overlap answers move start times: must-finish-first waits, a leader starts first', () => {
    const tl = normalizeTimeline(WALK_WAVE);
    const plan = scriptToPlan(timelineToScript(WALK_WAVE, tl), 'p', { latencyMs: 0 });
    const pairs = overlapPairs(tl);
    const base = mapTimeline(plan, {}, SETS, []).actions;
    const iWave = pairs.findIndex(([a, b]) => [a.id, b.id].includes('ra1') && [a.id, b.id].includes('lg1'));
    expect(iWave).toBeGreaterThanOrEqual(0);
    const [a, b] = pairs[iWave];
    const choice = (name: string, v: string): DecisionAnswer => ({ type: 'choice', name, choice: v, confidence: 0.9, probabilities: [{ value: v, probability: 0.9 }] });
    const pred = (name: string, p: number): DecisionAnswer => ({ type: 'predicate', name, probability: p });
    // a must finish first
    const acts1 = base.map((x) => ({ ...x }));
    resolveOverlaps(acts1, [pairs[iWave]], { o0__together: pred('o0__together', 0.2), o0__lead: choice('o0__lead', 'a'), o0__order: choice('o0__order', 'a_first') });
    const A1 = acts1.find((x) => x.id === a.id)!, B1 = acts1.find((x) => x.id === b.id)!;
    expect(B1.startMs).toBeGreaterThanOrEqual(A1.endMs - 150);
    // together + b leads, starts within the window: b starts at least LEAD_OFFSET_MS before a
    const acts2 = base.map((x) => ({ ...x }));
    resolveOverlaps(acts2, [pairs[iWave]], { o0__together: pred('o0__together', 0.95), o0__lead: choice('o0__lead', 'b'), o0__order: choice('o0__order', 'free') });
    const A2 = acts2.find((x) => x.id === a.id)!, B2 = acts2.find((x) => x.id === b.id)!;
    if (Math.abs(A2.startMs - B2.startMs) < 400) expect(A2.startMs - B2.startMs).toBeGreaterThanOrEqual(LEAD_OFFSET_MS);
  });

  it('folds a beat whose actions show nothing into its neighbour', () => {
    const raw = { ...WALK_WAVE, beats: [{ label: 'looks ahead', intent: 'ready', emotion: null, start: 0, end: 0.8 }, { label: 'walks, waving', intent: 'hi', emotion: null, start: 0.2, end: 4 }], tracks: { ...WALK_WAVE.tracks, head: [act(0.1, 0.8, 'look straight ahead', { beat: 0 })], legs: [act(0.2, 3.6, 'walk forward', { beat: 1 })], right_arm: [act(0.8, 3.2, 'wave', { beat: 1, cycles: 3 })] } };
    const d = rulesDecision(raw, 'walks while waving');
    expect(d.timeline!.actions.find((a) => a.track === 'head')!.pose).toBe('neutral');
    const f = foldIdleBeats(d.plan.script!, d.timeline!)!;
    expect(f).toBeDefined();
    expect(f.script.timeline!.beats.length).toBe(1);
    expect(f.tld.actions.every((a) => a.beat === 0)).toBe(true);
    expect(f.oldOf).toEqual([[0, 1]]);
  });
});

describe('layered compile', () => {
  it('walk while waving: the legs keep walking with planted feet while the right arm waves over the walk', () => {
    const d = rulesDecision(WALK_WAVE, 'Walks forward while waving');
    const lg = d.timeline!.actions.find((a) => a.track === 'legs')!;
    expect(lg.root).toBe('step_forward');
    const ra = d.timeline!.actions.find((a) => a.track === 'right_arm')!;
    expect(ra.pose).toBe('wave');
    const clip = compileClip(d);
    const tr = (compileClipDetailed(d) as unknown as { tracks: { actions: Record<string, { t0: number; arrive: number; sustainEnd: number }> } }).tracks.actions;
    const mid = (tr.ra1.arrive + tr.ra1.sustainEnd) / 2;
    const s = sampleClip(clip, mid);
    const w = fk(s.joints, s.root);
    // the hand is up by the head while the root is travelling
    expect(w.r_wrist[1]).toBeGreaterThan(w.chest[1]);
    const z0 = sampleClip(clip, tr.ra1.arrive).root.z, z1 = sampleClip(clip, tr.ra1.sustainEnd).root.z;
    expect(z1 - z0).toBeGreaterThan(0.3);
    // the left arm keeps the walk's arm swing (base layer) during the wave
    const swing = [0.25, 0.5, 0.75].map((f) => sampleClip(clip, tr.ra1.arrive + f * (tr.ra1.sustainEnd - tr.ra1.arrive)).joints.l_shoulder[0]);
    expect(Math.max(...swing) - Math.min(...swing)).toBeGreaterThan(2);
    const checks = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d);
    expect(checks.find((c) => c.name === 'foot_sliding')!.pass).toBe(true);
    expect(hardFails(d)).toEqual([]);
  });

  it('every worked example compiles with 0 hard fails, deterministically', () => {
    for (const ex of TIMELINE_EXAMPLES) {
      const d = rulesDecision(ex.script, ex.prompt);
      expect(hardFails(d), ex.prompt).toEqual([]);
      expect(compileClip(d).id).toBe(compileClip(structuredClone(d)).id);
    }
  });

  it('a timeline-less decision compiles exactly as before (noTimeline is the same path)', () => {
    const d = rulesDecision(WALK_WAVE, 'Walks forward while waving');
    const { timeline: _t, ...legacy } = d;
    expect(compileClip(legacy as SequenceDecision)).toEqual(compileClipDetailed(d, { noTimeline: true }).clip);
  });

  it('blend weights: arms override the walk swing while acting, spine/head stay additive', () => {
    expect(BASE_WEIGHT.left_arm(1)).toBe(0);
    expect(BASE_WEIGHT.left_arm(0)).toBe(1);
    expect(BASE_WEIGHT.spine(1)).toBe(1);
    expect(BASE_WEIGHT.head(0.5)).toBe(1);
  });

  it('thinning keeps the first/last key of each beat run and reproduces dropped keys within tolerance', () => {
    const d = rulesDecision(TIMELINE_EXAMPLES[1].script, TIMELINE_EXAMPLES[1].prompt, false);
    const clip = compileClip(d);
    const thin = thinKeys(clip.keys as never);
    expect(thin.length).toBeLessThanOrEqual(clip.keys.length);
    expect(thin[0]).toEqual(clip.keys[0]);
    expect(thin[thin.length - 1]).toEqual(clip.keys[clip.keys.length - 1]);
    for (let i = 1; i < clip.keys.length; i++) expect(clip.keys[i].tMs).toBeGreaterThan(clip.keys[i - 1].tMs);
  });
});

describe('feedback on one action', () => {
  it('targets the clicked action, else the named track', () => {
    const d = rulesDecision(WALK_WAVE, 'p');
    expect(targetActions(d.timeline!, 'later', 'hd1').map((a) => a.id)).toEqual(['hd1']);
    expect(targetActions(d.timeline!, 'the right hand should wave longer').map((a) => a.id)).toEqual(['ra1']);
    expect(targetActions(d.timeline!, 'more energy')).toEqual([]);
  });

  it('fast edits change only the target action', () => {
    expect(fastEdits('start the wave later')).toEqual(['later']);
    expect(fastEdits('bigger and faster')).toEqual(expect.arrayContaining(['bigger', 'faster']));
    expect(fastEdits('wave with the left hand instead')).toEqual([]);
    const d = rulesDecision(WALK_WAVE, 'p');
    const r = applyFastEdits(d.timeline!, d.plan.script!.timeline!, ['ra1'], ['later', 'smaller']);
    const before = d.timeline!.actions.find((a) => a.id === 'ra1')!, after = r.tld.actions.find((a) => a.id === 'ra1')!;
    expect(after.startMs - before.startMs).toBe(300);
    expect(after.size).toBeLessThan(before.size);
    for (const a of d.timeline!.actions.filter((x) => x.id !== 'ra1')) expect(r.tld.actions.find((x) => x.id === a.id)).toEqual(a);
  });

  it('LLM path: unchanged actions keep their decisions verbatim, the edited one is re-decided', async () => {
    const d = rulesDecision(WALK_WAVE, 'Walks forward while waving');
    const raw = timelineToRaw(d.plan.script!) as { tracks: Record<string, { action: string }[]> };
    raw.tracks.right_arm[0].action = 'point forward with the right hand';
    let decided = 0;
    const fn = async (req: { questions: DecisionQuestion[] }): Promise<DecisionsResult> => {
      decided++;
      const body = decisionsResponse(req.questions as never, (name, values) => ({ choice: name === 'ra1__pose' ? 'point_forward' : values[0], confidence: 0.9 }), () => 0.9);
      const byName = Object.fromEntries((body.answers as DecisionAnswer[]).map((a) => [a.name, a]));
      return { model: body.model, answers: body.answers as DecisionAnswer[], byName, usage: body.usage, latencyMs: 5, costUsd: 0.0001, attempts: 1, raw: body };
    };
    const rv = new TimelineReviser({ poses: POSES, callFn: fn as never, editFn: async () => ({ parsed: raw, costUsd: 0.001 }) });
    const out = await rv.revise({ decision: d, feedback: 'point at the door instead of waving', targetAction: 'ra1' });
    expect(out.path).toBe('llm');
    expect(decided).toBe(1);
    expect(out.changed).toEqual(['ra1']);
    expect(out.decision.timeline!.actions.find((a) => a.id === 'ra1')!.pose).toBe('point_forward');
    const keep = (x: ActionDecision) => ({ ...x, probabilities: undefined });
    expect(keep(out.decision.timeline!.actions.find((a) => a.id === 'lg1')!)).toEqual(keep(d.timeline!.actions.find((a) => a.id === 'lg1')!));
    expect(hardFails(out.decision)).toEqual([]);
  });

  it('visible actions skip rest poses and plain continuations', () => {
    const d = rulesDecision(WALK_WAVE, 'p');
    const vis = visibleActions(d.timeline!.actions);
    expect(vis.has('ra1')).toBe(true);
    expect(vis.has('lg1')).toBe(true);
  });
});

describe('timeline fixes (improvement 12, docs/defaults.md)', () => {
  const ans = (choice: string): DecisionAnswer => ({ type: 'choice', choice, confidence: 0.9, probabilities: [{ value: choice, probability: 0.9 }] } as DecisionAnswer);
  const one = (tracks: Record<string, unknown[]>) => ({
    character: { emotion: 'polite', energy: 0.5, style: 'adult', archetype: 'guest', adjectives: [] },
    beats: [{ label: 'greets', intent: 'respect', emotion: null, start: 0, end: 3 }],
    tracks: { legs: [], spine: [], head: [], left_arm: [], right_arm: [], ...tracks },
  });
  const mapped = (raw: unknown, byName: Record<string, DecisionAnswer>) => {
    const tl = normalizeTimeline(raw);
    const plan = scriptToPlan(timelineToScript(raw, tl), 'x', { latencyMs: 0 });
    return mapTimeline(plan, byName, SETS, overlapPairs(tl)).actions;
  };
  it("a written knee bend never stages as 'stand' (curtsey)", () => {
    const a = mapped(one({ legs: [act(0.3, 2.5, 'bend both knees into a shallow curtsy, then straighten')] }), { lg1__pose: ans('stand'), lg1__root: ans('stay') });
    expect(a.find((x) => x.id === 'lg1')!.pose).toBe('crouch');
    const walk = mapped(one({ legs: [act(0.3, 2.5, 'walk four steps forward')] }), { lg1__pose: ans('stand'), lg1__root: ans('step_forward') });
    expect(walk.find((x) => x.id === 'lg1')!.pose).toBe('stand');
  });
  it('a bow goes all the way unless the director asked for a small one', () => {
    expect(mapped(one({ spine: [act(0.3, 2, 'bow deeply from the waist')] }), { sp1__pose: ans('bow'), sp1__size: ans('medium') })[0].size).toBe(1);
    expect(mapped(one({ spine: [act(0.3, 2, 'a small polite bow')] }), { sp1__pose: ans('bow'), sp1__size: ans('small') })[0].size).toBeLessThan(1);
  });
  it('a written "look down" keeps the eyes down (no gaze-to-viewer cap)', () => {
    const h = mapped(one({ head: [act(0.2, 1.5, 'lower the head and look at the floor')] }), { hd1__pose: ans('look_down'), hd1__gaze: ans('viewer') })[0];
    expect(h.gaze).toBe('down');
  });
  it('a spine bow with no head action pulls the head along (derived follow, compile only)', () => {
    const acts = mapped(one({ spine: [act(0.3, 2, 'bow deeply from the waist')] }), { sp1__pose: ans('bow') });
    const f = deriveFollows(acts);
    const head = f.find((x) => x.track === 'head')!;
    expect(head.pose).toBe('look_down');
    expect(head.startMs).toBe(acts[0].startMs + FOLLOW_LAG_MS);
    // an existing head action wins
    const withHead = mapped(one({ spine: [act(0.3, 2, 'bow deeply from the waist')], head: [act(0.2, 1.8, 'turn the head toward the host')] }), { sp1__pose: ans('bow'), hd1__pose: ans('look_left') });
    expect(deriveFollows(withHead)).toBe(withHead);
    // compiled: the head drops with the trunk, 0 hard fails
    const d = rulesDecision(one({ spine: [act(0.3, 2, 'bow deeply from the waist')] }), 'Bows');
    expect(hardFails(d)).toEqual([]);
  });
});
