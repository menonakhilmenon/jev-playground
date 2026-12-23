// Director's script (planner 'script'): format validation/clamping, script-aware questions and mapping, System 0
// timing / returnToRest / lead -> overlap driver, the repair loop (mocked fetch), and the phrase path left unchanged.
import { describe, expect, it } from 'vitest';
import {
  buildOptionSets, buildScriptSequenceQuestions, buildSequenceQuestions, buildSequenceState, CYCLE_CHOICES, findRepairs,
  HumanoidDecisionsProvider, HumanoidRouter, HumanoidRulesProvider, isHoldDirection, MAX_BEATS, normalizeScript, SCRIPT_MAX_BEATS,
  SCRIPT_MAX_S, SCRIPT_SCHEMA, ScriptDirector, scriptSlotInstruction, scriptTiming, ScriptWriter, scriptToPlan, withScript,
  type HumanoidDirector,
} from '../../src/humanoid/direct/index.js';
import { compileClipDetailed, getPose, OVERLAP_CHAIN, overlapChain, overlapDelays, resolvePoses, SCRIPT_MOVE_MS } from '../../src/humanoid/index.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { BODY_PARTS, type AnimationScript, type BeatScript, type SequenceDecision } from '../../src/humanoid/types.js';
import { decisionsResponse, FAKE_POSES, mockFetch, responsesBody } from './direct-fixtures.js';

const sets = buildOptionSets(FAKE_POSES);
const HOLD_BODY = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };

function rawBeat(o: Omit<Partial<BeatScript>, 'body'> & { body?: Partial<BeatScript['body']> } = {}): Record<string, unknown> {
  return {
    action: 'waves goodbye', intent: 'friendly farewell', emotion: null, startS: 0, endS: 0.9, holdS: 2.4,
    lead: 'right_arm', dominantHand: 'right', anticipation: 'small', accent: 'soft', gaze: 'at the viewer',
    weightShift: 'none', secondary: 'none', returnToRest: true,
    ...o,
    body: { ...HOLD_BODY, right_arm: 'raise beside the head and wave from the elbow 3 times', ...(o.body ?? {}) },
  };
}
const rawScript = (beats: Record<string, unknown>[], character = { emotion: 'happy', energy: 0.6, style: 'adult' }) => ({ character, beats });

describe('script format: schema, validation and clamping', () => {
  it('strict schema: every object closed and fully required; beat cap matches MAX_BEATS', () => {
    expect(SCRIPT_MAX_BEATS).toBe(MAX_BEATS);
    const walk = (o: any) => {
      if (o?.type === 'object') {
        expect(o.additionalProperties).toBe(false);
        expect([...o.required].sort()).toEqual(Object.keys(o.properties).sort());
        Object.values(o.properties).forEach(walk);
      }
      if (o?.type === 'array') walk(o.items);
    };
    walk(SCRIPT_SCHEMA);
    expect(SCRIPT_SCHEMA.properties.beats.maxItems).toBe(6);
  });

  it('passes a sane script through unchanged (no notes)', () => {
    const s = normalizeScript(rawScript([rawBeat(), rawBeat({ action: 'bows', startS: 3.3, endS: 4.5, holdS: 0.7, lead: 'hips', dominantHand: 'none', body: { right_arm: 'hold', spine: 'bend forward from the waist' } })]));
    expect(s.notes).toBeUndefined();
    expect(s.beats.map((b) => [b.startS, b.endS, b.holdS])).toEqual([[0, 0.9, 2.4], [3.3, 4.5, 0.7]]);
    expect(s.beats[1].body.right_arm).toBe('hold');
  });

  it('clamps absurd timing, lays beats out sequentially and caps the total', () => {
    const s = normalizeScript(rawScript([
      rawBeat({ startS: 0, endS: 0.05, holdS: 30 }), // 50 ms move, 30 s hold
      rawBeat({ startS: 99, endS: 90, holdS: -1 }), // backwards, negative
      rawBeat({ startS: Number.NaN as unknown as number, endS: 'x' as unknown as number }),
    ]));
    const [a, b, c] = s.beats;
    expect(a.endS - a.startS).toBeCloseTo(0.3);
    expect(a.holdS).toBe(4);
    expect(b.startS).toBeGreaterThanOrEqual(a.endS + a.holdS - 1e-9);
    expect(b.startS - (a.endS + a.holdS)).toBeLessThanOrEqual(1 + 1e-9); // gap clamped
    expect(b.endS - b.startS).toBeGreaterThan(0.5); // default from energy
    expect(b.holdS).toBe(0);
    expect(c.startS).toBeGreaterThanOrEqual(b.endS);
    expect(s.notes!.length).toBeGreaterThanOrEqual(4);
    const long = normalizeScript(rawScript(Array.from({ length: 6 }, (_, i) => rawBeat({ startS: i * 4, endS: i * 4 + 2.5, holdS: 1.5 }))));
    const last = long.beats[long.beats.length - 1];
    expect(last.endS + last.holdS).toBeLessThanOrEqual(SCRIPT_MAX_S + 0.05);
    expect(long.notes!.some((n) => n.startsWith('total'))).toBe(true);
  });

  it('enums fall back, empty directions become hold, hand follows the directed arm, extra beats dropped', () => {
    const s = normalizeScript(rawScript([
      rawBeat({ lead: 'feet' as never, accent: 'loud' as never, anticipation: 'huge' as never, dominantHand: 'left', body: { head: '', left_arm: '  ', right_arm: 'point forward' } }),
      ...Array.from({ length: 7 }, (_, i) => rawBeat({ action: `extra ${i}` })),
    ], { emotion: 'Very Happy', energy: 7 } as never));
    const b = s.beats[0];
    expect([b.lead, b.accent, b.anticipation]).toEqual(['hips', 'soft', 'none']);
    expect(b.body.head).toBe('hold');
    expect(b.body.left_arm).toBe('hold');
    expect(b.dominantHand).toBe('right'); // left arm holds, right arm is directed
    expect(s.beats).toHaveLength(SCRIPT_MAX_BEATS);
    expect(s.character).toMatchObject({ emotion: 'very', energy: 1 });
    expect(normalizeScript({}, 'jumps').beats[0].action).toBe('jumps');
  });

  it('hold detection and the plan mapping', () => {
    for (const t of ['hold', 'Hold.', 'stays relaxed', 'unchanged', '', 'keeps its pose']) expect(isHoldDirection(t)).toBe(true);
    for (const t of ['raise the hand', 'bend forward', 'turn the head left']) expect(isHoldDirection(t)).toBe(false);
    const script = normalizeScript(rawScript([rawBeat(), rawBeat({ action: 'bows', emotion: 'Polite' })], { emotion: 'neutral', energy: 0.5, style: 'x' }));
    const plan = scriptToPlan(script, 'wave then bow', { latencyMs: 2000, costUsd: 0.005 });
    expect(plan.beats).toEqual([{ index: 0, phrase: 'waves goodbye' }, { index: 1, phrase: 'bows', emotion: 'polite' }]);
    expect(plan.script).toBe(script);
    expect(buildSequenceState(plan)).toContain("Director's script");
  });
});

function sixBeatPlan() {
  const script = normalizeScript(rawScript(Array.from({ length: 6 }, (_, i) => rawBeat({ action: `beat ${i}`, startS: i * 1.5, endS: i * 1.5 + 0.8, holdS: 0.5, body: { head: i % 2 ? 'tilt slightly toward the hand' : 'hold' } }))));
  return scriptToPlan(script, 'six things', { latencyMs: 0 });
}

describe('script-aware questions', () => {
  it('question counts per mask mode stay far below 400 for 6 beats', () => {
    const plan = sixBeatPlan();
    expect(buildScriptSequenceQuestions(plan, sets, 'derive')).toHaveLength(6 * 13);
    expect(buildScriptSequenceQuestions(plan, sets, 'hybrid')).toHaveLength(6 * 13 + 3); // 3 subtle head directions
    expect(buildScriptSequenceQuestions(plan, sets, 'ask')).toHaveLength(6 * 19);
    const names = buildScriptSequenceQuestions(plan, sets, 'derive').map((q) => q.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('b5__lead');
    expect(names).toContain('b5__cycles');
    expect(names).toContain('b0__stageable');
    expect(names).toContain('b0__matches_prompt');
  });

  it("each part's question carries that part's direction; tempo/hold carry the seconds", () => {
    const plan = sixBeatPlan();
    const bs = plan.script!.beats[0];
    const ra = scriptSlotInstruction(plan.beats[0], 6, 'right_arm', bs, plan.script!);
    expect(ra).toContain('raise beside the head and wave from the elbow 3 times');
    expect(scriptSlotInstruction(plan.beats[0], 6, 'head', bs, plan.script!)).toContain('hold (not involved');
    expect(scriptSlotInstruction(plan.beats[0], 6, 'tempo', bs, plan.script!)).toContain('0.8 s');
    expect(scriptSlotInstruction(plan.beats[0], 6, 'hold', bs, plan.script!)).toContain('0.5 s');
  });
});

/** Decisions fetch mock: picks via pickFn, predicates via predFn; records request bodies. */
function decisionsFetch(pickFn: (name: string, values: string[]) => { choice: string; confidence: number } | undefined, predFn: (name: string, call: number) => number | undefined = () => 0.95) {
  const calls: any[] = [];
  const fn = (async (_u: unknown, init: any) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const n = calls.length;
    return new Response(JSON.stringify(decisionsResponse(body.questions, pickFn, (q) => predFn(q, n))), { status: 200 });
  }) as typeof fetch;
  return { fn, calls };
}
const PICKS: Record<string, string> = { b0__right_arm: 'wave', b0__lead: 'right_arm', b0__cycles: '3', b0__tempo: 'snappy', b1__spine: 'bow', b1__head: 'look_down', b1__lead: 'hips' };
const pick = (name: string, values: string[]) => ({ choice: PICKS[name] && values.includes(PICKS[name]) ? PICKS[name] : values[0], confidence: name === 'b1__left_arm' ? 0.2 : 0.9 });

function waveBowPlan() {
  const script = normalizeScript(rawScript([
    rawBeat(),
    rawBeat({ action: 'bows', startS: 3.3, endS: 4.5, holdS: 0.7, lead: 'hips', dominantHand: 'none', body: { right_arm: 'hold', spine: 'bend forward from the waist', head: 'look down at the floor' } }),
  ]));
  return scriptToPlan(script, 'Wave goodbye, then bow', { latencyMs: 2500, costUsd: 0.005 });
}

describe('script mapping (System 1)', () => {
  it('derives the mask from hold directions, reads lead/cycles/validation, copies clamped timing', async () => {
    const { fn, calls } = decisionsFetch(pick, (q) => (q === 'b1__matches_prompt' ? 0.4 : 0.97));
    const d = await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fn }, cacheSize: 0 }).decide(waveBowPlan(), FAKE_POSES);
    // 13 per beat + 9 personality knobs + 1 flourish per beat + liveliness (3 clip, 3 wave, gaze + weight per beat)
    expect(calls[0].questions).toHaveLength(26 + 9 + 2 + 3 + 3 + 4);
    const [w, b] = d.beats;
    expect(w.active).toEqual({ head: false, spine: false, left_arm: false, right_arm: true, legs: false });
    expect(w.hand).toBe('right');
    expect([w.lead, w.cycles, w.returnToRest]).toEqual(['right_arm', 3, true]);
    expect(w.timing).toEqual({ moveMs: 900, holdMs: 2400 }); // 0.9 s fits snappy [400, 900]
    expect(b.active).toMatchObject({ head: true, spine: true, right_arm: false });
    expect(b.cycles).toBeUndefined(); // 'default'
    // confidence counts only active parts: the held left arm's 0.2 does not pull beat 2 down
    expect(b.confidence).toBeCloseTo(0.9);
    expect((d.raw as any).validation).toEqual({ 0: { stageable: 0.97, matchesPrompt: 0.97 }, 1: { stageable: 0.97, matchesPrompt: 0.4 } });
    expect(findRepairs(d, d.plan).map((r) => r.beatIndex)).toEqual([1]);
    expect(CYCLE_CHOICES[0]).toBe('default');
  });

  it('timing is clamped to the chosen tempo range (System 0 clamps again)', () => {
    const bs = waveBowPlan().script!.beats[0];
    expect(scriptTiming({ ...bs, startS: 0, endS: 5 }, 'normal').moveMs).toBe(SCRIPT_MOVE_MS.normal[1]);
    expect(scriptTiming({ ...bs, startS: 0, endS: 0.1 }, 'slow').moveMs).toBe(SCRIPT_MOVE_MS.slow[0]);
    expect(scriptTiming({ ...bs, holdS: 99 }, 'normal').holdMs).toBe(3000);
    const llmBeat = { ...makeDecision('x', [{ phrase: 'x', right_arm: 'wave' }]).beats[0] };
    expect(withScript(llmBeat, bs)).toMatchObject({ lead: 'right_arm', returnToRest: true, timing: { moveMs: 900, holdMs: 2400 } });
  });
});

describe('System 0: lead -> overlap driver', () => {
  it('hips reproduces OVERLAP_CHAIN; an arm lead starts at its shoulder and everything else trails', () => {
    expect(overlapChain('hips')).toEqual(OVERLAP_CHAIN);
    const r = overlapChain('right_arm');
    expect(r.r_shoulder).toBeUndefined();
    expect(r.r_wrist!).toBeLessThan(OVERLAP_CHAIN.r_wrist!);
    expect(r.l_wrist!).toBeGreaterThan(r.r_wrist!);
    expect(r.head!).toBeGreaterThan(0);
    for (const d of ['chest', 'head', 'left_arm'] as const) for (const v of Object.values(overlapChain(d))) expect(v).toBeLessThanOrEqual(1);
    expect(overlapDelays(500, 0.4, 'right_arm').r_wrist).toBe(Math.round(0.4 * 0.75 * 500));
  });

  it('the clip uses the main beat lead; CompileOptions.overlapDriver overrides', () => {
    const base = makeDecision('wave', [{ phrase: 'waves', right_arm: 'wave' }]);
    const led: SequenceDecision = { ...base, beats: [{ ...base.beats[0], lead: 'right_arm' }] };
    const plain = compileClipDetailed(base, { idle: 0 }).clip;
    const arm = compileClipDetailed(led, { idle: 0 }).clip;
    expect(plain.lagMs?.r_shoulder).toBeGreaterThan(0);
    expect(arm.lagMs?.r_shoulder).toBeUndefined();
    expect(arm.lagMs?.l_wrist).toBeGreaterThan(arm.lagMs?.r_wrist ?? Infinity);
    expect(compileClipDetailed(led, { idle: 0, overlapDriver: 'hips' }).clip.lagMs).toEqual(plain.lagMs);
  });
});

describe('System 0: returnToRest, script timing, explicit cycles', () => {
  const restR = getPose('right_arm', 'rest')!.joints.r_shoulder!;
  it('a returnToRest gesture ends with the arm back at rest; legs never return', () => {
    // (a floor sit: a chair sit is staged by chair.ts, docs/sit.md)
    const d = makeDecision('wave and sit on the floor', [{ phrase: 'waves', right_arm: 'wave', legs: 'sit' }]);
    d.beats[0].returnToRest = true;
    const keys = compileClipDetailed(d, { idle: 0, overlap: 0 }).clip.keys;
    const ret = keys.find((k) => k.role === 'return')!;
    expect(ret).toBeDefined();
    expect(ret.joints.r_shoulder.map((x) => Math.round(x))).toEqual(restR.map((x) => Math.round(x)));
    expect(ret.joints.l_hip).toEqual(keys[keys.length - 2].joints.l_hip); // still seated
    expect(keys[keys.length - 1].joints.r_shoulder).toEqual(ret.joints.r_shoulder);
    const off = makeDecision('wave', [{ phrase: 'waves', right_arm: 'wave' }]);
    expect(compileClipDetailed(off, { idle: 0 }).clip.keys.some((k) => k.role === 'return')).toBe(false);
  });

  it('a bow comes back up; a pose the next beat keeps is not returned; resolvePoses agrees', () => {
    const d = makeDecision('bow then wave', [
      { phrase: 'bows', spine: 'bow', right_arm: 'cross_chest' },
      { phrase: 'waves', right_arm: 'cross_chest', left_arm: 'wave' },
    ]);
    d.beats[0].returnToRest = true;
    // sequential (no phrase overlap): the return lands as its own key (transitions.test.ts covers the overlap)
    const keys = compileClipDetailed(d, { idle: 0, overlap: 0, phraseOverlap: 0 }).clip.keys;
    const ret = keys.find((k) => k.role === 'return' && k.beatIndex === 0)!;
    expect(ret.joints.spine).toEqual(getPose('spine', 'upright')!.joints.spine);
    expect(ret.joints.r_elbow).toEqual(keys.find((k) => k.beatIndex === 0 && k.kind === 'pose')!.joints.r_elbow); // kept: next beat picks it too
    // inactive part after a returnToRest beat starts from rest, not from the held stance
    d.beats[1].active = { right_arm: false };
    expect(resolvePoses(d.beats)[1].right_arm).toBe('rest');
    d.beats[0].returnToRest = false;
    expect(resolvePoses(d.beats)[1].right_arm).toBe('cross_chest');
  });

  it('script move/hold ms drive the transition and hold; explicit cycles set the repeat count', () => {
    const d = makeDecision('raise', [{ phrase: 'raises hand', right_arm: 'raise_overhead', hold: 'none' }]);
    d.beats[0].timing = { moveMs: 1500, holdMs: 1200 };
    const keys = compileClipDetailed(d, { idle: 0, overlap: 0 }).clip.keys;
    const pose = keys.find((k) => k.kind === 'pose')!;
    expect(pose.tMs - keys[1].tMs).toBe(1500);
    expect(keys.find((k) => k.kind === 'hold')!.tMs - pose.tMs).toBe(1200);
    d.beats[0].timing = { moveMs: 99999, holdMs: 99999 };
    const k2 = compileClipDetailed(d, { idle: 0, overlap: 0 }).clip.keys;
    const p2 = k2.find((k) => k.kind === 'pose')!;
    expect(p2.tMs - k2[1].tMs).toBe(SCRIPT_MOVE_MS.normal[1]);
    expect(k2.find((k) => k.kind === 'hold')!.tMs - p2.tMs).toBe(3000);

    const w = makeDecision('wave', [{ phrase: 'waves', right_arm: 'wave', hold: 'long' }]);
    w.beats[0].cycles = 3;
    const ck = compileClipDetailed(w, { idle: 0, overlap: 0 }).clip.keys;
    const cyc = ck.filter((k) => k.role === 'cycle');
    const period = getPose('right_arm', 'wave')!.cycle![0].periodMs;
    expect(cyc[cyc.length - 1].tMs - ck.find((k) => k.kind === 'pose')!.tMs).toBe(3 * period);
  });
});

describe('ScriptDirector repair loop (mocked fetch)', () => {
  const repairedBeat = rawBeat({ action: 'bows politely', startS: 3.3, endS: 4.5, holdS: 0.7, lead: 'hips', dominantHand: 'none', body: { right_arm: 'hold', spine: 'bend forward from the waist about 40 degrees' } });

  async function run(afterP: number) {
    const writerFetch = mockFetch([
      { body: responsesBody(rawScript([rawBeat(), rawBeat({ action: 'bows into a handstand', startS: 3.3, endS: 4.5, holdS: 0.7, dominantHand: 'none', body: { right_arm: 'hold', spine: 'flip upside down' } })])) },
      { body: responsesBody({ beat_1: repairedBeat }) },
    ]);
    const writer = new ScriptWriter({ apiKey: 'k', fetch: writerFetch.fn });
    const plan = await writer.plan('Wave goodbye, then bow');
    const dec = decisionsFetch(pick, (q, call) => (q === 'b1__stageable' ? (call === 1 ? 0.1 : afterP) : 0.95));
    const logs: string[] = [];
    const director = new ScriptDirector({ decisions: new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: dec.fn }, cacheSize: 0 }), writer, log: (m) => logs.push(m) });
    const d = await director.decide(plan, FAKE_POSES);
    return { d, writerFetch, dec, logs, plan };
  }

  it('repairs a beat that fails validation, re-decides once and keeps the better result', async () => {
    const { d, writerFetch, dec, logs } = await run(0.95);
    expect(writerFetch.calls).toHaveLength(2);
    expect(writerFetch.calls[1].text.format.schema.required).toEqual(['beat_1']);
    expect(writerFetch.calls[1].input[1].content).toContain('doubts one character can stage it');
    expect(dec.calls).toHaveLength(2);
    const rep = (d.raw as any).repair;
    expect(rep).toMatchObject({ accepted: true, requests: [{ beatIndex: 1 }] });
    expect(rep.before[0]).toBeCloseTo(0.1);
    expect(rep.after[0]).toBeCloseTo(0.9);
    expect(d.plan.script!.beats[1].action).toBe('bows politely');
    expect(d.plan.script!.beats[0].action).toBe('waves goodbye');
    expect(d.costUsd!).toBeGreaterThan(0);
    expect(logs[0]).toMatch(/accepted/);
  });

  it('rejects a repair that does not help and keeps the original plan', async () => {
    const { d, plan } = await run(0.05);
    expect((d.raw as any).repair.accepted).toBe(false);
    expect(d.plan).toBe(plan);
  });

  it('the router continues with the repaired plan and gives escalated beats the script timing', async () => {
    const { d: repaired } = await run(0.95);
    const primary: HumanoidDirector = { name: 'p', decide: async () => ({ ...repaired, beats: repaired.beats.map((b) => ({ ...b, confidence: b.beatIndex === 0 ? 0.1 : 0.9 })) }) };
    const esc = { name: 'llm', decideBeats: async (p: any, _poses: any, idx: number[]) => ({ beats: new HumanoidRulesProvider().decideSync(p, FAKE_POSES).beats.filter((b) => idx.includes(b.beatIndex)), latencyMs: 5 }) };
    const r = await new HumanoidRouter({ primary, escalation: esc, tau: 0.5 }).decide(waveBowPlan(), FAKE_POSES);
    expect(r.plan.script!.beats[1].action).toBe('bows politely');
    expect((r.raw as any).escalatedBeats).toEqual([0]);
    expect(r.beats[0]).toMatchObject({ lead: 'right_arm', returnToRest: true, timing: { moveMs: 900, holdMs: 2400 } });
  });
});

describe('phrase path unchanged', () => {
  const phrasePlan = { prompt: 'waves goodbye happily, then nods', beats: [{ index: 0, phrase: 'waves goodbye', emotion: 'happy' }, { index: 1, phrase: 'nods' }], source: 'rules' as const, latencyMs: 0 };
  it('same questions and state as before; no script fields on the decision', async () => {
    expect(buildSequenceQuestions(phrasePlan, sets).questions).toHaveLength(30);
    expect(buildSequenceState(phrasePlan)).not.toContain("Director's script");
    const { fn } = decisionsFetch(pick);
    const d = await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fn }, cacheSize: 0 }).decide(phrasePlan, FAKE_POSES);
    for (const b of d.beats) for (const k of ['lead', 'cycles', 'timing', 'returnToRest']) expect(b).not.toHaveProperty(k);
    // useScript: false treats a script plan like a phrase plan
    const { fn: fn2, calls } = decisionsFetch(pick);
    await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fn2 }, cacheSize: 0, useScript: false }).decide({ ...waveBowPlan() }, FAKE_POSES);
    expect(calls[0].questions).toHaveLength(30);
  });

  it('a decision without script fields compiles exactly as with the default (hips) driver', () => {
    const d = makeDecision('wave then bow', [{ phrase: 'waves', right_arm: 'wave' }, { phrase: 'bows', spine: 'bow' }]);
    expect(compileClipDetailed(d).clip).toEqual(compileClipDetailed(d, { overlapDriver: 'hips' }).clip);
    expect(BODY_PARTS.every((p) => !(d.beats[0] as any)[p])).toBe(true);
  });
});

export type { AnimationScript };
