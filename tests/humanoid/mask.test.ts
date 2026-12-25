// Body-part mask: question mapping, System 0 consistency rules, LLM/rules directors, engine hold semantics, gold.
import { describe, expect, it } from 'vitest';
import {
  ACTIVE_THRESHOLD,
  buildOptionSets,
  buildSequenceQuestions,
  HAND_OVERRIDE,
  HumanoidDecisionsProvider,
  HumanoidLlmProvider,
  HumanoidRulesProvider,
  mapBeatAnswers,
  phraseNamesPart,
  resolveMask,
  scoreGold,
} from '../../src/humanoid/direct/index.js';
import { compileClip } from '../../src/humanoid/compile.js';
import { resolvePoses } from '../../src/humanoid/poses.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { BODY_PARTS, type BeatPlan, type BodyPart, type SequenceDecision } from '../../src/humanoid/types.js';
import { decisionsResponse, FAKE_POSES, mockFetch, responsesBody } from './direct-fixtures.js';

const sets = buildOptionSets(FAKE_POSES);
const PLAN: BeatPlan = {
  prompt: 'waves goodbye happily, then nods',
  beats: [
    { index: 0, phrase: 'waves goodbye', emotion: 'happy' },
    { index: 1, phrase: 'nods' },
  ],
  source: 'rules',
  latencyMs: 0,
};
const allActive = Object.fromEntries(BODY_PARTS.map((p) => [p, true])) as Record<BodyPart, boolean>;

describe('resolveMask (System 0 consistency rules)', () => {
  it('threshold; missing predicates count as active', () => {
    const m = resolveMask('nods', 'stay', { pMoves: { head: 0.95, spine: ACTIVE_THRESHOLD - 0.01, left_arm: 0.1, legs: 0.02 } });
    expect(m.active).toEqual({ head: true, spine: false, left_arm: false, right_arm: true, legs: false });
    expect(m.hand).toBe('none');
  });

  it('hand=right: left arm inactive unless its predicate is very high; right arm forced active', () => {
    expect(resolveMask('waves goodbye', 'stay', { pMoves: { left_arm: 0.8, right_arm: 0.3 }, hand: 'right' }).active).toMatchObject({ left_arm: false, right_arm: true });
    expect(resolveMask('waves goodbye', 'stay', { pMoves: { left_arm: HAND_OVERRIDE, right_arm: 0.9 }, hand: 'right' }).active.left_arm).toBe(true);
    expect(resolveMask('waves', 'stay', { pMoves: { left_arm: 0.3, right_arm: 0.85 }, hand: 'left' }).active).toMatchObject({ left_arm: true, right_arm: false });
    expect(resolveMask('claps', 'stay', { pMoves: { left_arm: 0.2, right_arm: 0.2 }, hand: 'both' }).active).toMatchObject({ left_arm: true, right_arm: true });
  });

  it('a part the phrase names stays active; a root move keeps the legs active', () => {
    const m = resolveMask('waves with left hand while looking up', 'stay', { pMoves: { head: 0.1, left_arm: 0.1 }, hand: 'right' });
    expect(m.active.head).toBe(true);
    expect(m.active.left_arm).toBe(true);
    expect(m.notes.join(' ')).toMatch(/named in the beat/);
    expect(resolveMask('walks forward', 'step_forward', { pMoves: { legs: 0.1 } }).active.legs).toBe(true);
    expect(resolveMask('turns around', 'turn_left', { pMoves: { legs: 0.1 } }).active.legs).toBe(true);
  });

  it('posture emotions keep head + spine; upbeat ones do not; locomotion keeps the arms', () => {
    const z = { head: 0, spine: 0, left_arm: 0, right_arm: 0, legs: 0 };
    expect(resolveMask('waves goodbye tiredly tired', 'stay', { pMoves: z, hand: 'right' }).active).toEqual({ head: true, spine: true, left_arm: false, right_arm: true, legs: false });
    expect(resolveMask('waves goodbye happy', 'stay', { pMoves: z, hand: 'right' }).active).toMatchObject({ head: false, spine: false });
    expect(resolveMask('walks forward sad', 'step_forward', { pMoves: { ...z, legs: 1 } }).active).toEqual({ head: true, spine: true, left_arm: true, right_arm: true, legs: true });
  });

  it('keyword check', () => {
    expect(phraseNamesPart('Sits down', 'legs')).toBe(true);
    expect(phraseNamesPart('bows deeply', 'spine')).toBe(true);
    expect(phraseNamesPart('raises the right hand', 'right_arm')).toBe(true);
    expect(phraseNamesPart('raises the right hand', 'left_arm')).toBe(false);
    expect(phraseNamesPart('waves goodbye', 'spine')).toBe(false);
    expect(phraseNamesPart('waves goodbye', 'head')).toBe(false);
  });
});

describe('Decisions mask mapping', () => {
  const wavePick = (name: string, values: string[]) => {
    const picks: Record<string, string> = { b0__right_arm: 'wave', b0__left_arm: 'raise_overhead', b0__spine: 'proud_chest', b0__hand: 'right', b1__head: 'nod' };
    return { choice: picks[name] ?? values[0], confidence: 0.8 };
  };
  const preds: Record<string, number> = {
    b0__moves_head: 0.2, b0__moves_spine: 0.3, b0__moves_left_arm: 0.6, b0__moves_right_arm: 0.97, b0__moves_legs: 0.01,
    b1__moves_head: 0.95, b1__moves_spine: 0.1, b1__moves_left_arm: 0.05, b1__moves_right_arm: 0.2, b1__moves_legs: 0.01,
  };
  const byName = () => {
    const qs = buildSequenceQuestions(PLAN, sets);
    const res = decisionsResponse(qs.questions as any, wavePick, (n) => preds[n]);
    return Object.fromEntries(res.answers.map((a) => [a.name, a as any]));
  };

  it('maps predicates + hand to active/hand; gratuitous left-arm pose masked; confidence unaffected', () => {
    const { decision, refusals, maskNotes } = mapBeatAnswers(PLAN.beats[0], byName(), sets);
    expect(refusals).toEqual([]);
    expect(decision.poses.left_arm).toBe('raise_overhead'); // pick kept
    expect(decision.active).toEqual({ head: false, spine: false, left_arm: false, right_arm: true, legs: false });
    expect(decision.hand).toBe('right');
    expect(maskNotes?.[0]).toMatch(/left_arm inactive: hand=right/);
    expect(decision.probabilities.b0__moves_right_arm).toEqual([{ value: 'yes', probability: 0.97 }, { value: 'no', probability: expect.closeTo(0.03) }]);
    expect(decision.confidence).toBe(0.8); // min over choice slots only
  });

  it('missing mask answers: part active, hand none, listed as refusals; no mask questions -> no active field', () => {
    const b = byName();
    delete b.b1__moves_head;
    delete b.b1__hand;
    const r = mapBeatAnswers(PLAN.beats[1], b, sets);
    expect(r.decision.active?.head).toBe(true);
    expect(r.decision.hand).toBe('none');
    expect(r.refusals).toEqual(['b1__moves_head', 'b1__hand']);
    const noMask: Record<string, any> = Object.fromEntries(Object.entries(byName()).filter(([k]) => !/__(moves_|hand)/.test(k)));
    const r2 = mapBeatAnswers(PLAN.beats[0], noMask, sets);
    expect(r2.decision.active).toBeUndefined();
    expect(r2.decision.hand).toBeUndefined();
  });

  it('provider: mask=false sends the 9-question set and yields no mask', async () => {
    const calls: any[] = [];
    const fn = (async (_u: any, init: any) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      return new Response(JSON.stringify(decisionsResponse(body.questions, wavePick, (n) => preds[n])), { status: 200 });
    }) as typeof fetch;
    const off = await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fn }, cacheSize: 0, mask: false }).decide(PLAN, FAKE_POSES);
    expect(calls[0].questions).toHaveLength(18);
    expect(off.beats[0].active).toBeUndefined();
    const on = await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fn }, cacheSize: 0 }).decide(PLAN, FAKE_POSES);
    expect(calls[1].questions).toHaveLength(30);
    expect(on.beats[0].active?.left_arm).toBe(false);
    expect((on.raw as any).maskNotes[0]).toBeDefined();
  });
});

describe('LLM director mask', () => {
  it('asks for moves + hand in the schema and applies the same rules', async () => {
    const beat = (o: object) => ({
      head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand',
      root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 0.8,
      moves: { head: false, spine: false, left_arm: false, right_arm: true, legs: false }, hand: 'right', ...o,
    });
    const m = mockFetch([{ body: responsesBody({ beat_1: beat({ right_arm: 'wave', left_arm: 'raise_overhead' }), beat_2: beat({ head: 'nod', moves: { head: true, spine: false, left_arm: false, right_arm: false, legs: false }, hand: 'none' }) }) }]);
    const d = await new HumanoidLlmProvider({ apiKey: 'k', fetch: m.fn }).decide(PLAN, FAKE_POSES);
    const props = m.calls[0].text.format.schema.properties.beat_1; // keys numbered like the beat list
    expect(props.required).toEqual(expect.arrayContaining(['moves', 'hand']));
    expect(props.properties.hand.enum).toEqual(['none', 'right', 'left', 'both']);
    expect(props.properties.moves.required).toEqual([...BODY_PARTS]);
    expect(d.beats[0].active).toMatchObject({ left_arm: false, right_arm: true });
    expect(d.beats[0].hand).toBe('right');
    expect(d.beats[1].active).toMatchObject({ head: true, right_arm: false });
  });
});

describe('rules director mask', () => {
  const rules = new HumanoidRulesProvider();
  const one = (phrase: string, emotion?: string) =>
    rules.decideSync({ prompt: phrase, beats: [{ index: 0, phrase, emotion }], source: 'rules', latencyMs: 0 }, FAKE_POSES).beats[0];

  it.each([
    ['waves goodbye', 'right'],
    ['waves goodbye happily', 'right'],
    ['waves with the right hand', 'right'],
    ['waves with left hand', 'left'],
    ['waves with both hands', 'both'],
    ['claps', 'both'],
    ['points at the door', 'right'],
    ['raises the left hand', 'left'],
    ['nods', 'none'],
    ['sits down', 'none'],
  ])('%s -> hand %s', (phrase, hand) => {
    expect(one(phrase).hand).toBe(hand);
  });

  it('one-hand wave leaves the other arm, spine and legs inactive', () => {
    const b = one('waves goodbye happily');
    expect(b.active).toMatchObject({ left_arm: false, right_arm: true, legs: false, spine: false });
    expect(one('sits down').active?.legs).toBe(true);
  });
});

describe('engine honours the mask', () => {
  const base = () =>
    makeDecision('wave then nod', [
      { phrase: 'waves goodbye', right_arm: 'wave', left_arm: 'raise_overhead', spine: 'proud_chest' },
      { phrase: 'crosses arms', left_arm: 'cross_chest', right_arm: 'cross_chest' },
      { phrase: 'nods', head: 'nod', left_arm: 'rest', right_arm: 'point_forward' },
    ]);

  it('absent active (or all true) = exactly the unmasked clip', () => {
    const d = base();
    const masked: SequenceDecision = { ...d, beats: d.beats.map((b) => ({ ...b, active: { ...allActive }, hand: 'none' as const })) };
    expect(compileClip(masked)).toEqual(compileClip(d));
    expect(resolvePoses(d.beats)).toEqual(d.beats.map((b) => b.poses));
  });

  it('inactive parts hold the previous pose (first beat: rest); transient poses relax to rest', () => {
    const d = base();
    d.beats[0].active = { left_arm: false, spine: false };
    d.beats[2].active = { left_arm: false, right_arm: false };
    const eff = resolvePoses(d.beats);
    expect(eff[0]).toMatchObject({ left_arm: 'rest', spine: 'upright', right_arm: 'wave' });
    expect(eff[2]).toMatchObject({ left_arm: 'cross_chest', right_arm: 'cross_chest', head: 'nod' }); // arms stay crossed
    const wave = makeDecision('w', [{ phrase: 'waves', right_arm: 'wave' }, { phrase: 'nods', head: 'nod', right_arm: 'point_forward' }]);
    wave.beats[1].active = { right_arm: false };
    expect(resolvePoses(wave.beats)[1].right_arm).toBe('rest'); // a finished wave is not held mid-cycle
    const stretch = makeDecision('s', [{ phrase: 'stretches', left_arm: 'raise_overhead', right_arm: 'raise_overhead', spine: 'twist_left' }, { phrase: 'yawns', head: 'look_up' }]);
    stretch.beats[1].active = { left_arm: false, right_arm: false, spine: false };
    expect(resolvePoses(stretch.beats)[1]).toMatchObject({ left_arm: 'rest', right_arm: 'rest', spine: 'upright' }); // gestures are not stances
    const jump = makeDecision('j', [{ phrase: 'jumps', legs: 'jump_tuck', root: 'hop' }, { phrase: 'nods', head: 'nod', legs: 'crouch' }]);
    jump.beats[1].active = { legs: false };
    expect(resolvePoses(jump.beats)[1].legs).toBe('stand');
    // a level change re-poses the trunk: getting up does not keep looking at the seat
    const sit = makeDecision('s', [{ phrase: 'sits down', legs: 'sit', head: 'look_down' }, { phrase: 'gets up', legs: 'stand', spine: 'lean_forward', left_arm: 'cross_chest' }]);
    sit.beats[1].active = { head: false, spine: false, left_arm: false };
    expect(resolvePoses(sit.beats)[1]).toMatchObject({ head: 'neutral', spine: 'lean_forward', left_arm: 'rest', legs: 'stand' });
  });

  it('masking changes the compiled clip only on the masked joints', () => {
    const d = base();
    const m: SequenceDecision = { ...d, beats: d.beats.map((b, i) => (i === 0 ? { ...b, active: { left_arm: false } } : b)) };
    const a = compileClip(d);
    const b = compileClip(m);
    expect(b.id).not.toBe(a.id);
    const poseA = a.keys.find((k) => k.beatIndex === 0 && k.kind === 'pose')!;
    const poseB = b.keys.find((k) => k.beatIndex === 0 && k.kind === 'pose')!;
    expect(poseB.joints.r_shoulder).toEqual(poseA.joints.r_shoulder);
    expect(poseB.joints.l_shoulder).not.toEqual(poseA.joints.l_shoulder);
  });
});

describe('gold scoring uses rendered poses', () => {
  it('a masked pose neither hits mustInclude nor violates mustNotInclude', () => {
    const d = makeDecision('wave', [{ phrase: 'waves goodbye', right_arm: 'wave', left_arm: 'raise_overhead' }]);
    const gold = { beatsRange: [1, 2] as [number, number], mustInclude: [{ part: 'right_arm' as const, anyOf: ['wave'] }], mustNotInclude: [{ part: 'left_arm' as const, anyOf: ['raise_overhead'] }] };
    expect(scoreGold(d, gold).violations).toBe(1);
    d.beats[0].active = { left_arm: false };
    expect(scoreGold(d, gold)).toMatchObject({ violations: 0, mustHits: 1 });
  });
});
