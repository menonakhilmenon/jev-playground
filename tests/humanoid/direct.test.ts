import { describe, expect, it } from 'vitest';
import {
  BEAT_SLOTS,
  buildOptionSets,
  buildSequenceQuestions,
  HumanoidDecisionsProvider,
  HumanoidLlmProvider,
  HumanoidRouter,
  HumanoidRulesProvider,
  LlmPlanner,
  mapBeatAnswers,
  partOptions,
  POSE_SLOTS,
  RulesPlanner,
  scoreGold,
  splitPrompt,
  type BeatEscalator,
  type HumanoidRouterRaw,
} from '../../src/humanoid/direct/index.js';
import { MAX_QUESTIONS } from '../../src/decide/questions.js';
import type { BeatPlan } from '../../src/humanoid/types.js';
import { CANONICAL, decisionsResponse, FAKE_POSES, mockFetch, responsesBody } from './direct-fixtures.js';

const PLAN: BeatPlan = {
  prompt: 'wave hello with your right hand, then sit down, then shrug',
  beats: [
    { index: 0, phrase: 'waves hello with right hand', emotion: 'happy' },
    { index: 1, phrase: 'sits down' },
    { index: 2, phrase: 'shrugs' },
  ],
  source: 'rules',
  latencyMs: 0,
};

/** fetch mock that answers whatever Decisions questions it receives via pickFn. */
function decisionsFetch(pickFn: Parameters<typeof decisionsResponse>[1]) {
  const calls: any[] = [];
  const fn = (async (_u: any, init: any) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return new Response(JSON.stringify(decisionsResponse(body.questions, pickFn)), { status: 200 });
  }) as typeof fetch;
  return { fn, calls };
}

const GOOD: Record<string, string> = {
  b0__right_arm: 'wave', b1__legs: 'sit', b2__left_arm: 'shrug', b2__right_arm: 'shrug',
};
const pickGood = (conf: (name: string) => number) => (name: string, values: string[]) => ({ choice: GOOD[name] ?? values[0], confidence: conf(name) });

describe('option sets', () => {
  it('canonical order is independent of library order, rest pose first', () => {
    const shuffled = [...FAKE_POSES].reverse();
    const a = buildOptionSets(FAKE_POSES);
    const b = buildOptionSets(shuffled);
    expect(a).toEqual(b);
    expect(a.head[0].value).toBe('neutral');
    expect(a.legs[0].value).toBe('stand');
    expect(a.right_arm[0].value).toBe('rest');
    const rest = a.right_arm.slice(1).map((o) => o.value);
    expect(rest).toEqual([...rest].sort());
    expect(a.right_arm).toHaveLength(CANONICAL.right_arm.length);
    expect(a.root.map((o) => o.value)).toEqual(['stay', 'step_forward', 'step_back', 'step_left', 'step_right', 'turn_left', 'turn_right', 'hop']);
    expect(a.tempo.map((o) => o.value)).toEqual(['snappy', 'normal', 'slow']);
  });

  it('dedupes and filters by part', () => {
    const opts = partOptions([...FAKE_POSES, { name: 'wave', part: 'right_arm', description: 'dup' }], 'right_arm');
    expect(opts.filter((o) => o.value === 'wave')).toHaveLength(1);
  });

  it('throws when a part has no poses', () => {
    expect(() => buildOptionSets(FAKE_POSES.filter((p) => p.part !== 'legs'))).toThrow(/legs/);
  });
});

describe('question construction', () => {
  it('names, counts, instructions and fixed order', () => {
    const sets = buildOptionSets(FAKE_POSES);
    const qs = buildSequenceQuestions(PLAN, sets);
    expect(qs.questions).toHaveLength(3 * 15);
    expect(qs.questions.length).toBeLessThanOrEqual(MAX_QUESTIONS);
    expect(qs.questions.slice(0, 9).map((q) => q.name)).toEqual(BEAT_SLOTS.map((s) => `b0__${s}`));
    expect(qs.questions.slice(9, 15).map((q) => q.name)).toEqual([
      'b0__moves_head', 'b0__moves_spine', 'b0__moves_left_arm', 'b0__moves_right_arm', 'b0__moves_legs', 'b0__hand',
    ]);
    expect(qs.questions.map((q) => q.name)).toContain('b2__hold');
    for (const q of qs.questions) {
      expect(q.type).toBe(/__moves_/.test(q.name) ? 'predicate' : 'choice');
      expect(q.name).toMatch(/^[A-Za-z0-9_]{1,64}$/);
    }
    const mv = qs.questions.find((q) => q.name === 'b0__moves_left_arm')!;
    expect(mv.instructions).toContain("Beat 1 of 3: 'waves hello with right hand'");
    expect(mv.instructions).toMatch(/left arm .*visibly change pose.*Answer no if it can stay as it was/);
    const hand = qs.questions.find((q) => q.name === 'b1__hand')! as any;
    expect(hand.choices.map((c: any) => c.value)).toEqual(['none', 'right', 'left', 'both']);
    expect(buildSequenceQuestions(PLAN, sets, false).questions).toHaveLength(27);
    const ra = qs.questions.find((q) => q.name === 'b0__right_arm')!;
    expect(ra.instructions).toContain("Beat 1 of 3: 'waves hello with right hand'");
    expect(ra.instructions).toMatch(/right-arm/);
    expect(qs.state).toContain('1. waves hello with right hand [emotion: happy]');
    expect(qs.state).toMatch(/Legs stay 'stand'/);
    // Same options object for the same slot across beats
    const legs0 = qs.questions.find((q) => q.name === 'b0__legs')! as any;
    const legs2 = qs.questions.find((q) => q.name === 'b2__legs')! as any;
    expect(legs0.choices).toEqual(legs2.choices);
  });

  it('six beats stay well under 400 questions', () => {
    const plan: BeatPlan = { ...PLAN, beats: Array.from({ length: 6 }, (_, i) => ({ index: i, phrase: `beat ${i}` })) };
    expect(buildSequenceQuestions(plan, buildOptionSets(FAKE_POSES)).questions).toHaveLength(90);
    expect(buildSequenceQuestions(plan, buildOptionSets(FAKE_POSES), false).questions).toHaveLength(54);
  });
});

describe('answer mapping', () => {
  const sets = buildOptionSets(FAKE_POSES);
  it('maps choices and takes min confidence', () => {
    const qs = buildSequenceQuestions(PLAN, sets);
    const res = decisionsResponse(qs.questions as any, pickGood((n) => (n === 'b0__tempo' ? 0.4 : 0.9)));
    const byName = Object.fromEntries(res.answers.map((a) => [a.name, a as any]));
    const { decision, refusals } = mapBeatAnswers(PLAN.beats[0], byName, sets);
    expect(refusals).toEqual([]);
    expect(decision.poses.right_arm).toBe('wave');
    expect(decision.poses.head).toBe('neutral');
    expect(decision.tempo).toBe('snappy');
    expect(decision.confidence).toBe(0.4);
    expect(Object.keys(decision.probabilities)).toHaveLength(15); // 9 slots + 5 moves + hand
  });

  it('confidenceSlots restricts which slots count; per-question confidences returned', () => {
    const qs = buildSequenceQuestions(PLAN, sets);
    const res = decisionsResponse(qs.questions as any, pickGood((n) => (n === 'b0__tempo' ? 0.2 : n === 'b0__legs' ? 0.7 : 0.9)));
    const byName = Object.fromEntries(res.answers.map((a) => [a.name, a as any]));
    const r = mapBeatAnswers(PLAN.beats[0], byName, sets, POSE_SLOTS);
    expect(r.decision.confidence).toBe(0.7);
    expect(r.confidences.b0__tempo).toBe(0.2);
    expect(Object.keys(r.confidences)).toHaveLength(10); // 9 slots + hand
  });

  it('invalid / missing answers fall back to rules with confidence 0', () => {
    const byName: any = { b1__legs: { type: 'choice', name: 'b1__legs', choice: 'moonwalk', confidence: 0.99, probabilities: [] } };
    const { decision, refusals } = mapBeatAnswers(PLAN.beats[1], byName, sets);
    expect(refusals).toHaveLength(9);
    expect(decision.poses.legs).toBe('sit'); // rules fallback for "sits down"
    expect(decision.confidence).toBe(0);
  });
});

describe('HumanoidDecisionsProvider', () => {
  it('single mode: one request for the whole sequence', async () => {
    const m = decisionsFetch(pickGood(() => 0.8));
    const p = new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: m.fn }, cacheSize: 0 });
    const d = await p.decide(PLAN, FAKE_POSES);
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0].questions).toHaveLength(45);
    expect(m.calls[0].input[1].content).toContain('Prompt:');
    expect(d.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    expect(d.beats[0].poses.right_arm).toBe('wave');
    expect(d.beats[1].poses.legs).toBe('sit');
    expect(d.beats[2].poses.left_arm).toBe('shrug');
    expect(d.confidence).toBe(0.8);
    expect(d.source).toBe('decisions_api');
    expect(d.inputTokens).toBe(1000);
    expect(d.costUsd).toBeCloseTo(1000 * 0.1 / 1e6);
  });

  it('sequential mode: one request per beat, earlier picks in the state', async () => {
    const m = decisionsFetch(pickGood(() => 0.7));
    const p = new HumanoidDecisionsProvider({ mode: 'sequential', call: { apiKey: 'k', fetch: m.fn }, cacheSize: 0 });
    const d = await p.decide(PLAN, FAKE_POSES);
    expect(m.calls).toHaveLength(3);
    expect(m.calls.map((c) => c.questions.length)).toEqual([15, 15, 15]);
    expect(m.calls[1].questions[0].name).toBe('b1__head');
    expect(m.calls[2].input[1].content).toContain('beat 1: head=neutral');
    expect(m.calls[2].input[1].content).toContain('beat 2:');
    expect(d.inputTokens).toBe(3000);
    expect(d.beats[1].poses.legs).toBe('sit');
  });

  it('caches identical plans', async () => {
    const m = decisionsFetch(pickGood(() => 0.8));
    const p = new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: m.fn } });
    await p.decide(PLAN, FAKE_POSES);
    const d2 = await p.decide(PLAN, FAKE_POSES);
    expect(m.calls).toHaveLength(1);
    expect((d2.raw as any).cacheHit).toBe(true);
  });
});

describe('HumanoidRouter', () => {
  const lowBeat1 = (n: string) => (n.startsWith('b1__') ? (n === 'b1__legs' ? 0.3 : 0.9) : 0.9);

  it('escalates only low-confidence beats and merges', async () => {
    const m = decisionsFetch(pickGood(lowBeat1));
    const seen: number[][] = [];
    const escalation: BeatEscalator = {
      name: 'fake_llm',
      async decideBeats(plan, _poses, idx, context) {
        seen.push(idx);
        expect(context).toHaveLength(3);
        return {
          beats: idx.map((i) => ({
            beatIndex: i,
            poses: { head: 'look_down', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'kneel_left' },
            root: 'stay', tempo: 'slow', easing: 'ease_in_out', hold: 'long', confidence: 0.95, probabilities: {},
          })),
          latencyMs: 1000,
          costUsd: 0.01,
          inputTokens: 700,
        };
      },
    };
    const router = new HumanoidRouter({
      primary: new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: m.fn }, cacheSize: 0 }),
      escalation,
    });
    const d = await router.decide(PLAN, FAKE_POSES);
    expect(seen).toEqual([[1]]);
    expect(d.beats[1].poses.legs).toBe('kneel_left');
    expect(d.beats[0].poses.right_arm).toBe('wave');
    expect(d.escalated).toBe(true);
    const raw = d.raw as HumanoidRouterRaw;
    expect(raw.escalatedBeats).toEqual([1]);
    expect(raw.beatSources).toEqual(['decisions_api', 'llm_escalation', 'decisions_api']);
    expect(d.source).toBe('decisions_api');
    expect(d.latencyMs).toBeGreaterThanOrEqual(1000);
    expect(d.costUsd).toBeCloseTo(0.01 + 1000 * 0.1 / 1e6);
    expect(d.inputTokens).toBe(1700);
    expect(d.confidence).toBe(0.9);
  });

  it('kill System 2: no escalation; per-context tau; override hook', async () => {
    const m = decisionsFetch(pickGood(lowBeat1));
    let called = 0;
    const escalation: BeatEscalator = { name: 'x', async decideBeats() { called++; throw new Error('nope'); } };
    const primary = new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: m.fn }, cacheSize: 0 });
    const killed = await new HumanoidRouter({ primary, escalation, disableEscalation: true }).decide(PLAN, FAKE_POSES);
    expect(called).toBe(0);
    expect(killed.escalated).toBe(false);
    expect(killed.confidence).toBe(0.3);

    // tau lowered for beat 1's context -> no escalation
    const r2 = new HumanoidRouter({ primary, escalation, tauByContext: new Map([['none|multi', 0.2]]) });
    await r2.decide(PLAN, FAKE_POSES);
    expect(called).toBe(0);

    // escalation failure keeps the primary, records the error
    const r3 = new HumanoidRouter({
      primary,
      escalation,
      override: (ctx, b) => (ctx.beat.index === 2 ? { ...b, poses: { ...b.poses, head: 'nod' } } : undefined),
    });
    const d3 = await r3.decide(PLAN, FAKE_POSES);
    expect(called).toBe(1);
    const raw = d3.raw as HumanoidRouterRaw;
    expect(raw.error).toMatch(/escalation: nope/);
    expect(raw.overriddenBeats).toEqual([2]);
    expect(raw.beatSources[2]).toBe('bandit_override');
    expect(d3.beats[2].poses.head).toBe('nod');
  });

  it('falls back when the primary throws', async () => {
    const primary = { name: 'boom', async decide(): Promise<never> { throw new Error('down'); } };
    const d = await new HumanoidRouter({ primary, fallback: new HumanoidRulesProvider() }).decide(PLAN, FAKE_POSES);
    expect(d.source).toBe('rules');
    expect((d.raw as HumanoidRouterRaw).error).toMatch(/primary: down/);
    await expect(new HumanoidRouter({ primary }).decide(PLAN, FAKE_POSES)).rejects.toThrow('down');
  });
});

describe('HumanoidLlmProvider', () => {
  it('builds enum schema per beat and maps output', async () => {
    const beat = (o: object) => ({
      head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand',
      root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 0.8, ...o,
    });
    const m = mockFetch([{ body: responsesBody({ beat_1: beat({ right_arm: 'wave' }), beat_2: beat({ legs: 'sit' }), beat_3: beat({ legs: 'flying', confidence: 0.6 }) }) }]);
    const p = new HumanoidLlmProvider({ apiKey: 'k', fetch: m.fn });
    const d = await p.decide(PLAN, FAKE_POSES);
    const schema = m.calls[0].text.format.schema;
    expect(schema.required).toEqual(['beat_1', 'beat_2', 'beat_3']); // keys numbered like the beat list (1-based)
    expect(schema.properties.beat_1.properties.legs.enum).toContain('kneel_left');
    expect(schema.properties.beat_1.properties.root.enum[0]).toBe('stay');
    expect(m.calls[0].text.format.strict).toBe(true);
    expect(d.beats[0].poses.right_arm).toBe('wave');
    expect(d.beats[1].poses.legs).toBe('sit');
    expect(d.beats[2].poses.legs).toBe('stand'); // invalid -> default
    expect(d.source).toBe('llm_escalation');
    expect(d.confidence).toBe(0.6);
    expect(d.costUsd).toBeGreaterThan(0);
  });

  it('decideBeats only asks for the requested beats and includes context', async () => {
    const m = mockFetch([{ body: responsesBody({ beat_2: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'sit', root: 'stay', tempo: 'slow', easing: 'ease_out', hold: 'long', confidence: 0.9 } }) }]);
    const ctx = new HumanoidRulesProvider().decideSync(PLAN, FAKE_POSES).beats;
    const r = await new HumanoidLlmProvider({ apiKey: 'k', fetch: m.fn }).decideBeats(PLAN, FAKE_POSES, [1], ctx);
    expect(Object.keys(m.calls[0].text.format.schema.properties)).toEqual(['beat_2']); // the second beat, "Decide beats: 2"
    expect(m.calls[0].input[1].content).toContain('Decide beats: 2.');
    expect(m.calls[0].input[1].content).toContain('Already decided');
    expect(r.beats).toHaveLength(1);
    expect(r.beats[0].easing).toBe('ease_out');
  });

  it('HUMANOID_ESC_KEYS=0 restores the 0-based escalation keys', async () => {
    const prev = process.env.HUMANOID_ESC_KEYS;
    process.env.HUMANOID_ESC_KEYS = '0';
    try {
      const m = mockFetch([{ body: responsesBody({ beat_1: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'sit', root: 'stay', tempo: 'slow', easing: 'ease_out', hold: 'long', confidence: 0.9 } }) }]);
      const r = await new HumanoidLlmProvider({ apiKey: 'k', fetch: m.fn }).decideBeats(PLAN, FAKE_POSES, [1]);
      expect(Object.keys(m.calls[0].text.format.schema.properties)).toEqual(['beat_1']);
      expect(r.beats[0].poses.legs).toBe('sit');
    } finally {
      if (prev === undefined) delete process.env.HUMANOID_ESC_KEYS; else process.env.HUMANOID_ESC_KEYS = prev;
    }
  });
});

describe('planners', () => {
  const rp = new RulesPlanner();
  it('splits on then / , / and then / before / after', () => {
    expect(splitPrompt('wave hello, then sit down and then shrug')).toEqual(['wave hello', 'sit down', 'shrug']);
    expect(splitPrompt('jump then clap')).toEqual(['jump', 'clap']);
    expect(splitPrompt('bow before leaving')).toEqual(['bow', 'leaving']);
    expect(splitPrompt('wave after sitting down')).toEqual(['sitting down', 'wave']);
    expect(splitPrompt('After sitting down, wave')).toEqual(['sitting down', 'wave']);
    expect(splitPrompt('Before sitting down, look around')).toEqual(['look around', 'sitting down']);
    expect(splitPrompt('Wave. Then bow!')).toEqual(['Wave', 'bow']);
  });

  it('detects emotion and propagates prompt-level emotion', () => {
    const p = rp.planSync('a tired man yawns, then sits down');
    expect(p.beats.map((b) => b.emotion)).toEqual(['tired', 'tired']);
    expect(p.beats.map((b) => b.index)).toEqual([0, 1]);
    expect(p.source).toBe('rules');
    expect(rp.planSync('jumps for joy').beats[0].emotion).toBe('excited');
    expect(rp.planSync('stands still').beats[0].emotion).toBeUndefined();
  });

  it('caps at 6 beats', () => {
    const p = rp.planSync('a, b, c, d, e, f, g, h');
    expect(p.beats).toHaveLength(6);
    expect(p.beats[5].phrase).toBe('f, then g, then h');
  });

  it('LlmPlanner parses strict-schema output', async () => {
    const m = mockFetch([{ body: responsesBody({ beats: [{ phrase: 'waves', emotion: 'happy' }, { phrase: 'sits down', emotion: null }, { phrase: ' ', emotion: null }] }) }]);
    const p = await new LlmPlanner({ apiKey: 'k', fetch: m.fn }).plan('wave then sit');
    expect(p.beats).toEqual([{ index: 0, phrase: 'waves', emotion: 'happy' }, { index: 1, phrase: 'sits down' }]);
    expect(p.source).toBe('llm');
    expect(m.calls[0].text.format.schema.properties.beats.maxItems).toBe(6);
    expect(m.calls[0].input[0].content).toMatch(/Split compound actions/);
  });
});

describe('HumanoidRulesProvider', () => {
  const rules = new HumanoidRulesProvider();
  const one = (phrase: string, emotion?: string) =>
    rules.decideSync({ prompt: phrase, beats: [{ index: 0, phrase, emotion }], source: 'rules', latencyMs: 0 }, FAKE_POSES).beats[0];

  it.each([
    ['waves hello', 'right_arm', 'wave'],
    ['waves with left hand', 'left_arm', 'wave'],
    ['sits down', 'legs', 'sit'],
    ['bows deeply', 'spine', 'bow'],
    ['jumps for joy', 'legs', 'jump_tuck'],
    ['jumps for joy', 'right_arm', 'fist_pump'],
    ['points at the door', 'right_arm', 'point_forward'],
    ['claps', 'left_arm', 'clap'],
    ['claps', 'right_arm', 'clap'],
    ['shrugs', 'left_arm', 'shrug'],
    ['salutes', 'right_arm', 'salute'],
    ['kneels', 'legs', 'kneel_left'],
    ['kneels on right knee', 'legs', 'kneel_right'],
    ['looks around', 'head', 'look_left'],
    ['looks up at the sky', 'head', 'look_up'],
    ['nods', 'head', 'nod'],
    ['shakes head no', 'head', 'shake'],
    ['crosses arms', 'left_arm', 'cross_chest'],
    ['raises both hands overhead', 'left_arm', 'raise_overhead'],
    ['squats', 'legs', 'squat'],
    ['kicks a ball', 'legs', 'kick_right'],
    ['marches', 'legs', 'march'],
    ['picks up a box', 'legs', 'crouch'],
    ['tiptoes', 'legs', 'tiptoe'],
    ['hands on hips', 'right_arm', 'hand_on_hip'],
    ['covers face', 'right_arm', 'cover_face'],
    ['cups hand to ear', 'right_arm', 'hand_to_ear'],
    ['beckons', 'right_arm', 'beckon'],
  ] as const)('%s -> %s=%s', (phrase, part, pose) => {
    expect(one(phrase).poses[part]).toBe(pose);
  });

  it('emotions, root, tempo, constraints', () => {
    const tired = one('stands there', 'tired');
    expect(tired.poses.spine).toBe('slump');
    expect(tired.poses.head).toBe('look_down');
    expect(tired.tempo).toBe('slow');
    const walk = one('walks forward');
    expect(walk.root).toBe('step_forward');
    expect(walk.poses.legs).toMatch(/^step_/);
    expect(one('turns left').root).toBe('turn_left');
    expect(one('steps back').root).toBe('step_back');
    expect(one('jumps').root).toBe('hop');
    expect(one('jumps').easing).toBe('anticipate_overshoot');
    expect(one('slowly waves').tempo).toBe('slow');
    const planted = one('steps forward without moving feet');
    expect(planted.root).toBe('stay');
    expect(planted.poses.legs).toBe('stand');
    const d = rules.decideSync(PLAN, FAKE_POSES);
    expect(d.source).toBe('rules');
    expect(d.confidence).toBe(1);
    expect(d.beats[2].hold).toBe('long');
  });

  it('unknown poses fall back to library defaults', () => {
    const small = FAKE_POSES.filter((p) => p.name !== 'sit');
    const b = rules.decideSync({ prompt: 'sit', beats: [{ index: 0, phrase: 'sits' }], source: 'rules', latencyMs: 0 }, small).beats[0];
    expect(b.poses.legs).toBe('stand');
  });
});

describe('gold scoring', () => {
  it('counts hits and violations', () => {
    const d = new HumanoidRulesProvider().decideSync(PLAN, FAKE_POSES);
    const s = scoreGold(d, {
      beatsRange: [2, 4],
      mustInclude: [{ part: 'right_arm', anyOf: ['wave'] }, { beat: 1, part: 'legs', anyOf: ['sit'] }, { beat: 0, part: 'legs', anyOf: ['sit'] }],
      mustNotInclude: [{ part: 'legs', anyOf: ['jump_tuck'] }],
      tempo: 'slow',
    });
    expect(s.beatsInRange).toBe(true);
    expect(s.mustHits).toBe(2);
    expect(s.violations).toBe(0);
    expect(s.tempoOk).toBe(false);
  });
});
