// Feedback + revise loop (src/humanoid/direct/revise.ts, docs/feedback.md): routing questions and mapping, the fast
// path touching only targeted decisions, the script reviser keeping untouched beats verbatim (mocked fetch), the
// re-stage merge, the diff, and the server's additive payload / sessions / accept signal.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DecisionAnswer, DecisionQuestion, DecisionsResult } from '../../src/decide/client.js';
import { HumanoidDecisionsProvider, normalizeScript, scriptToPlan } from '../../src/humanoid/direct/index.js';
import {
  applyFastPath, buildFastPathRequest, buildRouteQuestions, buildRouteState, chipRoute, decisionFingerprint, diffRevision, expectedIndex,
  FEEDBACK_ASPECTS, FEEDBACK_CHIPS, FEEDBACK_KNOBS, FeedbackReviser, guardedKnobDist, guardedOrdinal, keywordRoute, mapRoute, matchChip,
  mergeRestaged, mergeRevision, remapBeat, revisionSchema, ScriptReviser, shiftDist, swapBeatHands, swapScriptHands, knobQuestion,
  aspectQuestionName, knobsOnlyQuestionName, targetQuestionName, wholeClipQuestionName, type FeedbackRoute,
} from '../../src/humanoid/direct/revise.js';
import { SCRIPT_MODES } from '../../src/humanoid/direct/script.js';
import { compileClip } from '../../src/humanoid/index.js';
import type { BeatScript, SequenceDecision } from '../../src/humanoid/types.js';
import { HumanoidService } from '../../src/server/humanoid.js';
import { changedPosePicks, FeedbackSessions, parseReviseRequest } from '../../src/server/humanoid-logic.js';
import { decisionsResponse, FAKE_POSES, mockFetch, responsesBody } from './direct-fixtures.js';

const HOLD = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };
const beatRaw = (o: Omit<Partial<BeatScript>, 'body'> & { body?: Partial<BeatScript['body']> }) => ({
  action: 'stands', intent: '', emotion: null, startS: 0, endS: 1, holdS: 0.6, lead: 'head', dominantHand: 'none', anticipation: 'none', accent: 'soft',
  gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: false, ...o, body: { ...HOLD, ...(o.body ?? {}) },
});
const SCRIPT = normalizeScript({
  character: { emotion: 'happy', energy: 0.6, style: 'adult', archetype: 'friendly neighbour', adjectives: ['warm', 'easy'] },
  beats: [
    beatRaw({ action: 'looks to the left', startS: 0, endS: 0.8, holdS: 0.4, body: { head: 'turn the head to look left' } }),
    beatRaw({ action: 'waves with the right hand', startS: 1.2, endS: 2.1, holdS: 1.8, lead: 'right_arm', dominantHand: 'right', returnToRest: false, body: { right_arm: 'raise the right hand and wave 3 times' } }),
    beatRaw({ action: 'walks forward about four steps', startS: 3.9, endS: 6.3, holdS: 0.3, lead: 'hips', body: { legs: 'walk about four steps forward' } }),
  ],
}, 'Looks left, waves, walks forward');
const PROMPT = 'Looks left, waves, walks forward';

/** A Decisions transport answering from a pick table: every question answered, choices one-hot at p. */
function fakeCall(pick: (name: string, values: string[]) => string, p = 0.85, pred: (name: string) => number = () => 0.9) {
  const calls: { questions: DecisionQuestion[]; state: string }[] = [];
  const fn = async (req: { input: unknown; questions: DecisionQuestion[] }): Promise<DecisionsResult> => {
    calls.push({ questions: req.questions, state: JSON.stringify(req.input) });
    const body = decisionsResponse(req.questions as never, (name, values) => ({ choice: pick(name, values), confidence: p }), pred);
    const byName: Record<string, DecisionAnswer> = Object.fromEntries((body.answers as DecisionAnswer[]).map((a) => [a.name, a]));
    return { model: body.model, answers: body.answers as DecisionAnswer[], byName, usage: body.usage, latencyMs: 5, costUsd: 0.0001, attempts: 1, raw: body };
  };
  return { fn: fn as never, calls };
}

const STAGE: Record<string, string> = {
  b0__head: 'look_left', b1__right_arm: 'wave', b2__root: 'step_forward', b2__legs: 'stand', b2__steps: '4',
};
function stagePick(name: string, values: string[]): string {
  if (STAGE[name] && values.includes(STAGE[name])) return STAGE[name];
  if (/__tempo$/.test(name)) return 'normal';
  if (/__hold$/.test(name)) return 'short';
  if (/__easing$/.test(name)) return 'ease_in_out';
  if (/__root$/.test(name)) return 'stay';
  if (name.startsWith('p__')) return values[Math.min(1, values.length - 1)];
  return values[0];
}

async function baseDecision(): Promise<SequenceDecision> {
  const plan = { ...scriptToPlan(SCRIPT, PROMPT, { latencyMs: 100 }), seed: 1234 };
  const provider = new HumanoidDecisionsProvider({ callFn: fakeCall(stagePick).fn, cacheSize: 0 });
  return provider.decide(plan, FAKE_POSES);
}

const answers = (o: Record<string, { choice?: string; probs?: Record<string, number>; p?: number }>): Record<string, DecisionAnswer> =>
  Object.fromEntries(Object.entries(o).map(([name, v]) => [name, v.p !== undefined && v.choice === undefined
    ? { type: 'predicate', name, probability: v.p }
    : { type: 'choice', name, choice: v.choice!, confidence: 0.8, probabilities: Object.entries(v.probs ?? { [v.choice!]: 0.8 }).map(([value, probability]) => ({ value, probability })) }]));

describe('routing: questions', () => {
  it('fixed option order, knob questions, and beat-target predicates only without a user target', async () => {
    const d = await baseDecision();
    const qs = buildRouteQuestions({ plan: d.plan, decision: d, feedback: 'make the wave bigger' });
    const aspect = qs.find((q) => q.name === aspectQuestionName)!;
    expect(aspect.type === 'choice' && aspect.choices.map((c) => c.value)).toEqual([...FEEDBACK_ASPECTS]);
    expect(FEEDBACK_ASPECTS).toEqual(['timing', 'amplitude', 'body_part', 'emotion', 'root_motion', 'structure', 'gaze', 'other']);
    for (const [k, vals] of Object.entries(FEEDBACK_KNOBS)) {
      const q = qs.find((x) => x.name === `fb__${k}`)!;
      expect(q.type === 'choice' && q.choices.map((c) => c.value)).toEqual([...vals]);
      expect(vals[0]).toBe('unchanged');
    }
    expect(qs.some((q) => q.name === knobsOnlyQuestionName && q.type === 'predicate')).toBe(true);
    expect(qs.filter((q) => /^fb__beat_\d$/.test(q.name)).map((q) => q.name)).toEqual(['fb__beat_0', 'fb__beat_1', 'fb__beat_2']);
    expect(qs.every((q) => q.instructions.includes('make the wave bigger'))).toBe(true);
    const targeted = buildRouteQuestions({ plan: d.plan, decision: d, feedback: 'bigger', userTargets: [1] });
    expect(targeted.some((q) => q.name.startsWith('fb__beat_') || q.name === wholeClipQuestionName)).toBe(false);
    const state = buildRouteState({ plan: d.plan, decision: d, feedback: 'bigger', userTargets: [1], history: ['slower'] });
    expect(state).toContain('beat(s) 2');
    expect(state).toContain('"slower"');
    expect(state).toContain('Beat 2 "waves with the right hand"');
  });
});

describe('routing: mapping', () => {
  it('knob-only feedback -> fast path on the beats the model names', async () => {
    const d = await baseDecision();
    const r = mapRoute(answers({
      [aspectQuestionName]: { choice: 'amplitude' }, [knobsOnlyQuestionName]: { p: 0.85 },
      [knobQuestion('size')]: { choice: 'bigger', probs: { unchanged: 0.1, smaller: 0.02, bigger: 0.88 } },
      [knobQuestion('tempo')]: { choice: 'slower', probs: { unchanged: 0.2, slower: 0.75, faster: 0.05 } },
      [knobQuestion('holds')]: { choice: 'unchanged', probs: { unchanged: 0.9, shorter: 0.05, longer: 0.05 } },
      [wholeClipQuestionName]: { p: 0.1 }, [targetQuestionName(0)]: { p: 0.1 }, [targetQuestionName(1)]: { p: 0.95 }, [targetQuestionName(2)]: { p: 0.2 },
    }), { plan: d.plan, decision: d, feedback: 'make the wave bigger and slower' });
    expect(r.path).toBe('fast');
    expect(r.aspect).toBe('amplitude');
    expect(r.knobs).toEqual({ size: 'bigger', tempo: 'slower' });
    expect(r.targetBeats).toEqual([1]);
    expect(r.targetSource).toBe('decisions');
  });

  it('structural feedback, a weak knob, or an infeasible knob -> LLM path; user targets win; whole clip -> all beats', async () => {
    const d = await baseDecision();
    const ctx = { plan: d.plan, decision: d, feedback: 'she should look at the door first' };
    const llm = mapRoute(answers({ [aspectQuestionName]: { choice: 'gaze' }, [knobsOnlyQuestionName]: { p: 0.1 }, [wholeClipQuestionName]: { p: 0.8 } }), ctx);
    expect(llm.path).toBe('llm');
    expect(llm.targetBeats).toEqual([0, 1, 2]);
    // P(unchanged) 0.5 is not a move
    const weak = mapRoute(answers({ [knobsOnlyQuestionName]: { p: 0.9 }, [knobQuestion('size')]: { choice: 'bigger', probs: { unchanged: 0.5, bigger: 0.5 } } }), ctx);
    expect(weak.knobs).toEqual({});
    expect(weak.path).toBe('llm');
    // more steps on a beat that does not walk is not possible with knobs
    const steps = mapRoute(answers({ [knobsOnlyQuestionName]: { p: 0.9 }, [knobQuestion('steps')]: { choice: 'more', probs: { unchanged: 0.1, more: 0.9 } } }), { ...ctx, userTargets: [1] });
    expect(steps.targetBeats).toEqual([1]);
    expect(steps.targetSource).toBe('user');
    expect(steps.path).toBe('llm');
    expect(steps.reasons.join(' ')).toContain('steps');
  });

  it('chips route without a call; typing a chip label matches it; the keyword baseline', async () => {
    const d = await baseDecision();
    expect(matchChip('Slower')?.id).toBe('slower');
    expect(matchChip('other hand')?.id).toBe('other_hand');
    expect(matchChip('make it slower')).toBeUndefined();
    expect(FEEDBACK_CHIPS.map((c) => c.id)).toEqual(['bigger', 'smaller', 'faster', 'slower', 'more_energetic', 'calmer', 'add_reaction', 'other_hand', 'return_to_rest']);
    const hand = chipRoute(matchChip('other hand')!, d);
    expect(hand.path).toBe('fast');
    expect(hand.targetBeats).toEqual([1]); // the gesture beat
    const rest = chipRoute(matchChip('return to rest')!, d);
    expect(rest.targetBeats).toEqual([2]); // the last beat
    expect(chipRoute(matchChip('add a reaction')!, d).path).toBe('llm');
    expect(keywordRoute('make the wave bigger and slower', d).knobs).toEqual({ size: 'bigger', tempo: 'slower' });
    expect(keywordRoute('make the wave bigger and slower', d).path).toBe('fast');
    expect(keywordRoute('she should look at the door first', d).path).toBe('llm');
  });
});

describe('fast path', () => {
  it('re-asks only the affected questions, with the feedback in their instructions', async () => {
    const d = await baseDecision();
    const req = buildFastPathRequest({ knobs: { tempo: 'slower', size: 'bigger' }, targetBeats: [1] }, d, 'make the wave bigger and slower', FAKE_POSES);
    // beat 2's tempo; size is a character-level knob (exaggeration, gesture size); tempo is beat-level here (not the whole clip)
    expect(req.questions.map((q) => q.name).sort()).toEqual(['b1__tempo', 'p__exaggeration', 'p__gesture_size']);
    expect(req.questions.every((q) => q.instructions.includes('USER FEEDBACK') && q.instructions.includes('make the wave bigger and slower'))).toBe(true);
    expect(req.questions.find((q) => q.name === 'b1__tempo')!.instructions).toContain('Previous pick: normal');
    expect(buildFastPathRequest({ knobs: { hand: 'other_hand' }, targetBeats: [1] }, d, 'other hand', FAKE_POSES).questions).toEqual([]);
  });

  it('changes only the targeted beats; guards force the requested direction', async () => {
    const d = await baseDecision();
    // the model kept 'normal' (no move) -> the guard steps one notch; timing scales
    const { decision: n, applied } = applyFastPath(d, { knobs: { tempo: 'slower' }, targetBeats: [1] }, answers({ b1__tempo: { choice: 'normal' } }));
    expect(n.beats[1].tempo).toBe('slow');
    expect(n.beats[1].timing!.moveMs!).toBeGreaterThan(d.beats[1].timing!.moveMs!);
    expect(applied.join(' ')).toContain('beat 2: tempo normal → slow');
    for (const i of [0, 2]) expect(decisionFingerprint(n.beats[i])).toBe(decisionFingerprint(d.beats[i]));
    expect(n.personality).toEqual(d.personality);
    // the base is not mutated
    expect(d.beats[1].tempo).toBe('normal');
    // the script follows the new seconds (diff shows it), later beats shift, untouched content identical
    const ch = diffRevision(d, n, undefined, [0, 2]);
    expect(ch.beats.map((b) => b.status)).toEqual(['kept', 'edited', 'kept']);
    expect(ch.beats[1].cells.map((c) => c.field)).toEqual(expect.arrayContaining(['tempo', 'move']));
    expect(ch.beats[1].script.map((c) => c.field)).toContain('move');
    expect(ch.identicalUntouched).toBe(2);
    expect(n.plan.script!.beats[2].startS).toBeGreaterThan(d.plan.script!.beats[2].startS);
    // a re-asked answer that moves further is kept
    const faster = applyFastPath(d, { knobs: { tempo: 'faster' }, targetBeats: [0] }, answers({ b0__tempo: { choice: 'snappy' } }));
    expect(faster.decision.beats[0].tempo).toBe('snappy');
  });

  it('size moves the style knobs, wave height and per-beat amplitude; holds and steps', async () => {
    const d = await baseDecision();
    expect(d.personality).toBeDefined();
    const big = applyFastPath(d, { knobs: { size: 'bigger' }, targetBeats: [1] }).decision;
    const vals = ['subtle', 'natural', 'broad'];
    expect(expectedIndex(big.personality!.probabilities.exaggeration, vals)).toBeGreaterThan(expectedIndex(d.personality!.probabilities.exaggeration, vals));
    const small = applyFastPath(d, { knobs: { size: 'smaller' }, targetBeats: [1] }).decision;
    expect(small.beats[1].intensity?.right_arm).toBeLessThan(1);
    expect(small.beats[0].intensity).toEqual(d.beats[0].intensity);
    const hold = applyFastPath(d, { knobs: { holds: 'longer' }, targetBeats: [0] }).decision;
    expect(hold.beats[0].timing!.holdMs!).toBeGreaterThan(d.beats[0].timing!.holdMs!);
    const steps = applyFastPath(d, { knobs: { steps: 'more' }, targetBeats: [2] }, answers({ b2__steps: { choice: '4' } })).decision;
    expect(steps.beats[2].steps).toBe(6);
  });

  it('other hand mirrors the arm picks, mask, lead, distributions and the script; return to rest', async () => {
    const d = await baseDecision();
    const b = d.beats[1];
    expect(b.poses.right_arm).toBe('wave');
    const s = swapBeatHands(b);
    expect([s.poses.left_arm, s.poses.right_arm]).toEqual(['wave', b.poses.left_arm]);
    expect(s.probabilities.b1__left_arm).toEqual(b.probabilities.b1__right_arm);
    expect(s.lead).toBe(b.lead === 'right_arm' ? 'left_arm' : b.lead);
    const bs = swapScriptHands(SCRIPT.beats[1]);
    expect(bs.body.left_arm).toBe('raise the left hand and wave 3 times');
    expect(bs.body.right_arm).toBe('hold');
    expect(bs.dominantHand).toBe('left');
    expect(bs.action).toBe('waves with the left hand');
    const n = applyFastPath(d, chipRoute(matchChip('other hand')!, d)).decision;
    expect(n.beats[1].poses.left_arm).toBe('wave');
    expect(n.plan.beats[1].phrase).toBe('waves with the left hand');
    expect(decisionFingerprint(n.beats[0])).toBe(decisionFingerprint(d.beats[0]));
    const r = applyFastPath(d, { knobs: { rest: 'return_to_rest' }, targetBeats: [1] }).decision;
    expect(r.beats[1].returnToRest).toBe(true);
    expect(r.plan.script!.beats[1].returnToRest).toBe(true);
    expect(() => compileClip(n)).not.toThrow();
  });

  it('ordinal / distribution guards', () => {
    expect(guardedOrdinal(['snappy', 'normal', 'slow'], 'normal', 'snappy', 1)).toBe('slow'); // wrong way -> one step
    expect(guardedOrdinal(['snappy', 'normal', 'slow'], 'snappy', 'slow', 1)).toBe('slow');
    expect(guardedOrdinal(['snappy', 'normal', 'slow'], 'slow', undefined, 1)).toBe('slow'); // clamped
    const vals = ['small', 'medium', 'large'];
    const prev = [{ value: 'small', probability: 0.1 }, { value: 'medium', probability: 0.8 }, { value: 'large', probability: 0.1 }];
    expect(shiftDist(prev, vals, 1).map((o) => o.probability)).toEqual([0, 0.1, 0.9]);
    const weak = [{ value: 'medium', probability: 0.7 }, { value: 'large', probability: 0.3 }];
    expect(guardedKnobDist(prev, weak, vals, 1)).toEqual(shiftDist(prev, vals, 1));
    const strong = [{ value: 'large', probability: 0.9 }, { value: 'medium', probability: 0.1 }];
    expect(guardedKnobDist(prev, strong, vals, 1).find((o) => o.value === 'large')!.probability).toBe(0.9);
  });
});

describe('LLM path: ScriptReviser + merge', () => {
  it('strict revision schema (closed objects, all required, nullable beat/from/character)', () => {
    const s = revisionSchema(SCRIPT_MODES.fast) as any;
    expect(s.required.sort()).toEqual(['beats', 'character', 'explanation']);
    const item = s.properties.beats.items;
    expect(item.required).toEqual(['op', 'from', 'beat']);
    expect(item.properties.op.enum).toEqual(['keep', 'edit', 'new']);
    expect(item.properties.beat.anyOf[1]).toEqual({ type: 'null' });
    expect(s.properties.character.anyOf[1]).toEqual({ type: 'null' });
  });

  it('keeps untouched beats verbatim (mocked fetch), inserts a new beat, re-lays timing', async () => {
    const d = await baseDecision();
    const newBeat = beatRaw({ action: 'looks at the door', startS: 0, endS: 0.6, holdS: 0.5, body: { head: 'turn the head to look right at the door' } });
    const edited = { ...SCRIPT.beats[1], body: { ...SCRIPT.beats[1].body, right_arm: 'raise the right hand high and wave slowly 3 times' } };
    const mock = mockFetch([{ body: responsesBody({
      explanation: 'Added a look at the door first and made the wave higher.',
      character: null,
      beats: [{ op: 'new', from: null, beat: newBeat }, { op: 'keep', from: 1, beat: null }, { op: 'edit', from: 2, beat: edited }, { op: 'keep', from: 3, beat: null }],
    }) }]);
    const reviser = new ScriptReviser({ fetch: mock.fn, apiKey: 'test' });
    const r = await reviser.revise({ plan: d.plan, feedback: 'she should look at the door first, and wave higher' });
    const body = mock.calls[0];
    expect(body.text.format.name).toBe('script_revision');
    expect(body.input[1].content).toContain('she should look at the door first');
    expect(body.input[0].content).toContain('SMALLEST change');
    expect(r.beatMap).toEqual([null, 0, 1, 2]);
    expect(r.kept).toEqual([1, 3]);
    expect(r.changedCharacter).toBe(false);
    const content = (b: BeatScript) => { const { startS: _s, endS: _e, ...rest } = b; return { ...rest, move: +(b.endS - b.startS).toFixed(2) }; };
    expect(content(r.script.beats[1])).toEqual(content(SCRIPT.beats[0]));
    expect(content(r.script.beats[3])).toEqual(content(SCRIPT.beats[2]));
    expect(r.script.beats[2].body.right_arm).toContain('high');
    expect(r.script.character).toEqual(SCRIPT.character);
    for (let i = 1; i < r.script.beats.length; i++) expect(r.script.beats[i].startS).toBeGreaterThanOrEqual(r.script.beats[i - 1].endS + r.script.beats[i - 1].holdS - 1e-9);
    expect(r.plan.seed).toBe(1234);
    expect(r.explanation).toContain('door');
  });

  it('merge edge cases: an edit equal to the old beat counts as kept; garbage keeps the old script', () => {
    const m = mergeRevision(SCRIPT, { beats: [{ op: 'edit', from: 1, beat: SCRIPT.beats[0] }, { op: 'keep', from: 2, beat: null }] }, PROMPT);
    expect(m.kept).toEqual([0, 1]);
    expect(m.ops.map((o) => o.op)).toEqual(['keep', 'keep']);
    expect(m.beatMap).toEqual([0, 1]); // beat 3 removed
    const g = mergeRevision(SCRIPT, { beats: [{ op: 'keep', from: 9 }, 'x'] }, PROMPT);
    expect(g.script.beats.length).toBe(3);
    expect(g.kept).toEqual([0, 1, 2]);
    const c = mergeRevision(SCRIPT, { character: { ...SCRIPT.character, emotion: 'annoyed' }, beats: [{ op: 'keep', from: 1 }] }, PROMPT);
    expect(c.changedCharacter).toBe(true);
    expect(c.script.character.emotion).toBe('annoyed');
  });

  it('re-stage merge: kept beats keep their old decisions exactly (remapped), new beats take the fresh ones', async () => {
    const d = await baseDecision();
    const merged = mergeRevision(SCRIPT, { beats: [{ op: 'new', from: null, beat: beatRaw({ action: 'shrugs', body: { spine: 'raise the shoulders' } }) }, { op: 'keep', from: 1 }, { op: 'keep', from: 2 }, { op: 'keep', from: 3 }] }, PROMPT);
    const plan = { ...scriptToPlan(merged.script, PROMPT, { latencyMs: 0 }), seed: 1234 };
    const fresh = await new HumanoidDecisionsProvider({ callFn: fakeCall((n, v) => (n.endsWith('__tempo') ? 'snappy' : stagePick(n, v))).fn, cacheSize: 0 }).decide(plan, FAKE_POSES);
    const out = mergeRestaged(d, fresh, merged);
    expect(out.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2, 3]);
    for (const j of [1, 2, 3]) {
      const old = d.beats[j - 1];
      expect(decisionFingerprint(out.beats[j])).toBe(decisionFingerprint(old));
      expect(out.beats[j].probabilities[`b${j}__head`]).toEqual(old.probabilities[`b${j - 1}__head`]);
    }
    expect(out.beats[0].tempo).toBe('snappy'); // the new beat is freshly decided
    expect(out.personality).toEqual(d.personality);
    expect(out.lively?.seed).toBe(d.lively?.seed);
    expect(remapBeat(d.beats[0], 0)).toEqual(d.beats[0]);
    const ch = diffRevision(d, { ...out, plan }, merged.beatMap, merged.kept);
    expect(ch.beats.map((b) => b.status)).toEqual(['new', 'kept', 'kept', 'kept']);
    expect(ch.identicalUntouched).toBe(3);
  });
});

describe('FeedbackReviser (orchestration, fake transports)', () => {
  it('fast route -> fast path in two Decisions calls, no LLM; route + timings logged', async () => {
    const d = await baseDecision();
    const t = fakeCall((name, values) => {
      if (name === aspectQuestionName) return 'timing';
      if (name === knobQuestion('tempo')) return 'slower';
      if (name.startsWith('fb__')) return 'unchanged';
      if (name === 'b1__tempo') return 'slow';
      return stagePick(name, values);
    }, 0.9, (n) => (n === knobsOnlyQuestionName ? 0.9 : n === targetQuestionName(1) ? 0.9 : n === wholeClipQuestionName ? 0.1 : 0.1));
    let restaged = 0;
    const rv = new FeedbackReviser({ poses: FAKE_POSES, callFn: t.fn, revisers: {}, restage: async () => { restaged++; throw new Error('no'); } });
    const out = await rv.revise({ base: d, feedback: 'the wave is too rushed' });
    expect(out.route.path).toBe('fast');
    expect(out.route.via).toBe('decisions');
    expect(out.route.targetBeats).toEqual([1]);
    expect(out.route.reasked).toEqual(['b1__tempo']);
    expect(t.calls.length).toBe(2);
    expect(restaged).toBe(0);
    expect(out.decision.beats[1].tempo).toBe('slow');
    expect(out.changes.identicalUntouched).toBe(2);
    expect(out.route.latencyMs.total).toBeGreaterThanOrEqual(out.route.latencyMs.route);
  });

  it('structural route -> reviser + re-stage; Decisions failure -> keyword fallback', async () => {
    const d = await baseDecision();
    const t = fakeCall((name, values) => (name === aspectQuestionName ? 'structure' : name.startsWith('fb__') ? 'unchanged' : stagePick(name, values)), 0.9, (n) => (n === knobsOnlyQuestionName ? 0.05 : 0.9));
    const mock = mockFetch([{ body: responsesBody({ explanation: 'Added a reaction.', character: null, beats: [{ op: 'keep', from: 1, beat: null }, { op: 'keep', from: 2, beat: null }, { op: 'keep', from: 3, beat: null }, { op: 'new', from: null, beat: beatRaw({ action: 'nods, pleased', body: { head: 'nod twice' } }) }] }) }]);
    const restage = async (plan: SequenceDecision['plan']) => new HumanoidDecisionsProvider({ callFn: fakeCall(stagePick).fn, cacheSize: 0 }).decide(plan, FAKE_POSES);
    const rv = new FeedbackReviser({ poses: FAKE_POSES, callFn: t.fn, revisers: { fast: new ScriptReviser({ fetch: mock.fn, apiKey: 'x' }) }, restage });
    const out = await rv.revise({ base: d, feedback: 'add a little reaction at the end' });
    expect(out.route.path).toBe('llm');
    expect(out.decision.beats.length).toBe(4);
    expect(out.changes.beats.map((b) => b.status)).toEqual(['kept', 'kept', 'kept', 'new']);
    expect(out.changes.identicalUntouched).toBe(3);
    expect(out.explanation).toBe('Added a reaction.');
    const failing = new FeedbackReviser({ poses: FAKE_POSES, callFn: (async () => { throw new Error('down'); }) as never, revisers: {}, restage: async () => d });
    const fb = await failing.route({ base: d, feedback: 'make it slower please' });
    expect(fb.via).toBe('keywords');
    expect(fb.path).toBe('fast');
  });
});

describe('server: sessions, additive payload, accept', () => {
  it('parseReviseRequest validates', () => {
    expect(() => parseReviseRequest({ sessionId: 's1', baseVersionId: 'v1', feedback: '' })).toThrow(/feedback/);
    expect(() => parseReviseRequest({ sessionId: 'bad id!', baseVersionId: 'v1', feedback: 'x' })).toThrow(/sessionId/);
    const r = parseReviseRequest({ sessionId: 's1', baseVersionId: 'v1', feedback: ' slower ', targetBeats: [2, 2, 9, -1, 1.5, 0] });
    expect(r).toMatchObject({ feedback: 'slower', targetBeats: [0, 2], kind: 'feedback', carryFeedback: true, scriptMode: 'fast' });
    expect(() => parseReviseRequest({ sessionId: 's', baseVersionId: 'v', kind: 'reprompt' })).toThrow(/prompt/);
  });

  it('FeedbackSessions: lineage history, LRU, branch', () => {
    const s = new FeedbackSessions(2, 10);
    const run = (id: string) => ({ prompt: 'p', decision: {} as SequenceDecision, clip: { id }, ts: 1 });
    s.ensure('a', 'v1', run('c1'));
    s.add('a', { id: 'v2', parentId: 'v1', kind: 'feedback', feedback: 'slower', ts: 2, run: run('c2') });
    s.add('a', { id: 'v3', parentId: 'v2', kind: 'feedback', feedback: 'bigger', ts: 3, run: run('c3') });
    const b = s.add('a', { id: 'v4', parentId: 'v2', kind: 'feedback', feedback: 'other hand', ts: 4, run: run('c4') });
    expect(b.n).toBe(4);
    expect(s.history('a', 'v3')).toEqual(['slower', 'bigger']);
    expect(s.history('a', 'v4')).toEqual(['slower', 'other hand']);
    s.ensure('b', 'x'); s.ensure('c', 'y');
    expect(s.get('a')).toBeUndefined(); // evicted (max 2)
  });

  it('revise route: payload is the run payload + revision; versions recorded; accept updates the bandit', async () => {
    const d = await baseDecision();
    const t = fakeCall((name, values) => {
      if (name === aspectQuestionName) return 'body_part';
      if (name === knobQuestion('hand')) return 'other_hand';
      if (name.startsWith('fb__')) return 'unchanged';
      return stagePick(name, values);
    }, 0.9, (n) => (n === knobsOnlyQuestionName ? 0.9 : n === wholeClipQuestionName ? 0.1 : n === targetQuestionName(1) ? 0.9 : 0.1));
    const dir = mkdtempSync(join(tmpdir(), 'fb-'));
    const svc = new HumanoidService({ statePath: join(dir, 'state.json'), hasApiKey: () => true, offlineJudge: true, capturer: null, log: () => {}, feedbackCallFn: t.fn, promptsPath: join(dir, 'none.json') });
    const clip = compileClip(d);
    const base = { prompt: PROMPT, decision: d, clip, ts: 1 };
    const res = await svc.revise({ sessionId: 's1', baseVersionId: 'v_base', base, feedback: 'use the left hand for the wave' });
    // additive: every run field is there, plus revision
    expect(Object.keys(res).sort()).toEqual(['clip', 'decision', 'prompt', 'revision', 'ts']);
    expect(res.clip.id).not.toBe(clip.id);
    expect(res.decision.beats[1].poses.left_arm).toBe('wave');
    expect(res.revision).toMatchObject({ sessionId: 's1', parentId: 'v_base', n: 2, kind: 'feedback', feedback: 'use the left hand for the wave' });
    expect(res.revision.route.path).toBe('fast');
    expect(res.revision.route.aspect).toBe('body_part');
    expect(res.revision.changes.beats[1].cells.map((c) => c.field)).toEqual(expect.arrayContaining(['left_arm', 'right_arm']));
    const sess = svc.session('s1');
    expect(sess.versions.map((v) => [v.n, v.parentId ?? null])).toEqual([[1, null], [2, 'v_base']]);
    // a second revision from the server's copy (no base sent), branching from v1
    const res2 = await svc.revise({ sessionId: 's1', baseVersionId: 'v_base', feedback: 'slower' });
    expect(res2.revision.n).toBe(3);
    expect(res2.revision.route.via).toBe('chip');
    await expect(svc.revise({ sessionId: 'nope', baseVersionId: 'v', feedback: 'x' })).rejects.toMatchObject({ status: 404 });
    // accept: the changed pose picks get a reward-1 update
    const picks = changedPosePicks(d, res.decision);
    expect(picks.map((p) => `${p.beat}:${p.part}`)).toEqual(expect.arrayContaining(['1:left_arm']));
    const before = svc.learners.bandit.contexts().length;
    const acc = svc.accept({ sessionId: 's1', versionId: res.revision.versionId });
    expect(acc.updated).toBe(picks.length);
    expect(svc.learners.bandit.contexts().length).toBeGreaterThanOrEqual(before);
    expect(svc.accept({ sessionId: 's1', versionId: res.revision.versionId }).updated).toBe(0); // once
    await svc.drain();
    svc.saveNow();
  });
});
