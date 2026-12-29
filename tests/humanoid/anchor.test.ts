// Signature-move anchoring (docs/anchor.md): move detection, cards, script validation, anchored schema, revise
// anchors + the re-anchor route, card staging (fake Decisions API), the reference-aware judge and the reward gate.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DecisionAnswer, DecisionQuestion, DecisionsRequest, DecisionsResult } from '../../src/decide/client.js';
import { CATALOG_IDS, catalogMove, keywordDetect, MOVE_CATALOG, slugify } from '../../src/humanoid/anchor/catalog.js';
import { CARD_MAX_KEYS, formatCard, normalizeCard } from '../../src/humanoid/anchor/card.js';
import { ANCHOR_MATCH, clearDetectCache, detectMove, detectQuestions, mapDetection, matchGuard, promptNamesMove, Q_CLASS, Q_MOVE, Q_NAMED } from '../../src/humanoid/anchor/detect.js';
import { cardOrder, mapValidation, MoveAnchor, RETRY_MIN_SCORE, retryWorthIt, validationQuestions } from '../../src/humanoid/anchor/anchor.js';
import { cardCycleFor, cardStagedParts, cycleParts, isMirrorText, isNeutralPart, keyParts, stageCard } from '../../src/humanoid/anchor/stage.js';
import { CardStore } from '../../src/humanoid/anchor/store.js';
import { planAnchor, type MoveCard, type PlanAnchor } from '../../src/humanoid/anchor/types.js';
import { ALT_MAX_BOUNCE, ALT_PERIOD_MS } from '../../src/humanoid/cycles.js';
import { normalizeScript, scriptToPlan } from '../../src/humanoid/direct/index.js';
import { HumanoidRulesProvider } from '../../src/humanoid/direct/rules.js';
import { buildRouteQuestions, mapRoute, namesMove, NOT_LIKE_REAL_RE, notLikeRealQuestionName, revisedAnchors, revisionSchema } from '../../src/humanoid/direct/revise.js';
import { activateHeldDirection, activateKeyParts, anchoredScriptSchema, ordinaryStance, SCRIPT_MODES } from '../../src/humanoid/direct/script.js';
import { cardStagedPartsOf, findRepairs, withCardConfidence } from '../../src/humanoid/direct/script-decide.js';
import { combineHumanoidReward, MOVE_GATE_CAP } from '../../src/humanoid/judge/reward.js';
import { mapMoveReference, moveReferenceQuestions } from '../../src/humanoid/judge/reference.js';
import { compileClip } from '../../src/humanoid/index.js';
import { mirrorJoints, poseMeta } from '../../src/humanoid/poses.js';
const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
import type { BeatPlan, BeatScript, SequenceDecision } from '../../src/humanoid/types.js';

const store = new CardStore();
const GANGNAM = store.get('gangnam_style')!;
const YMCA = store.get('ymca')!;

const pred = (name: string, probability: number): DecisionAnswer => ({ type: 'predicate', name, probability } as DecisionAnswer);
const choice = (name: string, value: string, p = 0.9): DecisionAnswer => ({ type: 'choice', name, choice: value, confidence: p, probabilities: [{ value, probability: p }] } as DecisionAnswer);
const by = (...a: DecisionAnswer[]) => Object.fromEntries(a.map((x) => [x.name, x]));

describe('catalog + keyword detection', () => {
  it('recognises the named moves and leaves ordinary prompts alone', () => {
    const cases: [string, string | undefined][] = [
      ['do the gangnam style', 'gangnam_style'], ['Gangnam-style dance please', 'gangnam_style'], ['do the YMCA', 'ymca'], ['dance the Y.M.C.A.', 'ymca'],
      ['do the macarena', 'macarena'], ['floss like a kid', 'floss'], ['hit a dab', 'dab'], ['moonwalk backwards', 'moonwalk'],
      ['strike the Thinker pose', 'thinker'], ['facepalm', 'facepalm'], ['give a military salute', 'salute'], ['superhero landing', 'superhero_landing'],
      ['Waves goodbye', undefined], ['Walks forward sadly', undefined], ['Bows', undefined], ['Sits down then gets up', undefined],
    ];
    for (const [p, id] of cases) expect(keywordDetect(p)?.id, p).toBe(id);
    expect(new Set(CATALOG_IDS).size).toBe(MOVE_CATALOG.length);
    expect(slugify('The Worm!')).toBe('the_worm');
  });

  it('every catalog move has a reviewed seed card that normalizes to itself', () => {
    for (const id of CATALOG_IDS) {
      const c = store.get(id);
      expect(c, id).toBeTruthy();
      expect(c!.source, id).toBe('seed');
      expect(c!.keyPoses.length).toBeGreaterThan(0);
      expect(c!.keyPoses.length).toBeLessThanOrEqual(CARD_MAX_KEYS);
      const ids = new Set(c!.keyPoses.map((k) => k.id));
      for (const s of c!.sequence) expect(ids.has(s), `${id} sequence ${s}`).toBe(true);
      for (const y of c!.cycles) {
        expect(ids.has(y.a) && ids.has(y.b), `${id} cycle`).toBe(true);
        expect(y.periodMs).toBeGreaterThanOrEqual(ALT_PERIOD_MS[0]);
        expect(y.periodMs).toBeLessThanOrEqual(ALT_PERIOD_MS[1]);
        expect(y.bounce).toBeLessThanOrEqual(ALT_MAX_BOUNCE);
      }
      expect(normalizeCard(c, { id, source: 'seed' })).toEqual(c);
    }
  });

  it('seed cards describe the real moves (the reviewed facts)', () => {
    const g = formatCard(GANGNAM).toLowerCase();
    expect(g).toMatch(/cross/);
    expect(g).toMatch(/lasso|overhead/);
    expect(g).toMatch(/rein/);
    const y = YMCA.keyPoses.map((k) => `${k.name} ${k.summary}`).join(' | ').toLowerCase();
    expect(y).toMatch(/\by\b/);
    expect(y).toMatch(/head/);
    expect(YMCA.sequence.length).toBe(4);
  });
});

describe('normalizeCard', () => {
  it('clamps cycles, drops dangling references, caps key poses', () => {
    const body = { head: 'neutral', spine: 'upright', left_arm: 'raise', right_arm: 'raise', legs: 'stand' };
    const raw = {
      name: 'Test Move', aliases: [], class: 'dance', summary: 's', rhythm: { bpm: 120, counts: '1-2', repeats: 2 }, footwork: 'none', defining: ['d'], mistakes: ['m'],
      keyPoses: Array.from({ length: 9 }, (_, i) => ({ id: `k${i}`, name: `K${i}`, summary: 'x', body })),
      sequence: ['k0', 'k1', 'nope'],
      cycles: [{ a: 'k0', b: 'k1', count: 50, periodMs: 50, bounce: 90, note: '' }, { a: 'k0', b: 'ghost', count: 2, periodMs: 600, bounce: 0, note: '' }],
    };
    const c = normalizeCard(raw, { id: 'test_move', source: 'llm' });
    expect(c.keyPoses.length).toBe(CARD_MAX_KEYS);
    expect(c.sequence).toEqual(['k0', 'k1']);
    expect(c.cycles.length).toBe(1);
    expect(c.cycles[0].periodMs).toBe(ALT_PERIOD_MS[0]);
    expect(c.cycles[0].bounce).toBe(ALT_MAX_BOUNCE);
    expect(c.cycles[0].count).toBeLessThanOrEqual(8);
  });
});

describe('detection mapping', () => {
  it('asks predicate, class and move questions', () => {
    const names = detectQuestions().map((q) => q.name);
    expect(names).toEqual([Q_NAMED, Q_CLASS, Q_MOVE]);
    const q = detectQuestions().find((x) => x.name === Q_MOVE) as Extract<DecisionQuestion, { type: 'choice' }>;
    expect(q.choices.map((c) => c.value)).toEqual(expect.arrayContaining(['gangnam_style', 'ymca', 'other', 'none']));
  });
  it('maps answers; a keyword hit wins over "other" when the predicate fires; below threshold is not detected', () => {
    expect(mapDetection(by(pred(Q_NAMED, 0.95), choice(Q_CLASS, 'dance'), choice(Q_MOVE, 'ymca')))).toMatchObject({ detected: true, moveId: 'ymca', moveClass: 'dance' });
    expect(mapDetection(by(pred(Q_NAMED, 0.9), choice(Q_CLASS, 'dance'), choice(Q_MOVE, 'other')), 'gangnam_style')).toMatchObject({ detected: true, moveId: 'gangnam_style' });
    expect(mapDetection(by(pred(Q_NAMED, 0.2), choice(Q_CLASS, 'gesture'), choice(Q_MOVE, 'none')))).toMatchObject({ detected: false });
  });
});

const HOLD = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };
const raw = (o: Omit<Partial<BeatScript>, 'body'> & { body: Partial<BeatScript['body']> }, extra: Record<string, unknown> = {}) => ({
  action: 'x', intent: '', emotion: null, startS: 0, endS: 1, holdS: 1, lead: 'hips', dominantHand: 'both', anticipation: 'none', accent: 'soft',
  gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: false, ...o, body: { ...HOLD, ...o.body }, ...extra,
});
const gangnamScript = (holdLegs = false) => normalizeScript({
  character: { emotion: 'joyful', energy: 0.9, style: 'adult', archetype: 'dancer', adjectives: ['bouncy'] },
  beats: [
    raw({ action: 'rides the horse', startS: 0, endS: 0.6, holdS: 3.6, body: { spine: 'lean forward ten degrees', left_arm: 'cross the wrists in front of the chest', right_arm: 'cross the wrists under the left', legs: holdLegs ? 'hold' : 'sink into a wide riding squat' } }),
    raw({ action: 'lassos', startS: 4.2, endS: 4.8, holdS: 3.6, body: { spine: 'lean back slightly', left_arm: 'bend the elbow, hand forward as a rein', right_arm: 'raise the arm overhead and circle', legs: 'sink into a wide stance' } }),
  ],
}, 'do the gangnam style');

describe('script validation vs the card', () => {
  it('scores answers and flags structural gaps (unstaged key poses, no cycle, held parts)', () => {
    const qs = validationQuestions(GANGNAM);
    expect(qs.filter((q) => q.name.startsWith('feat_')).length).toBe(GANGNAM.defining.length);
    const answers = by(...GANGNAM.defining.map((_, k) => pred(`feat_${k}`, 0.9)), ...GANGNAM.mistakes.map((_, k) => pred(`mistake_${k}`, 0.05)), pred('order', 0.9));
    const good = mapValidation(GANGNAM, answers, [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }], gangnamScript());
    expect(good.pass).toBe(true);
    expect(good.score).toBeGreaterThan(0.85);
    const noCycle = mapValidation(GANGNAM, answers, [{ key: 'reins_left', cycle: null }, { key: 'lasso_left', cycle: null }], gangnamScript());
    expect(noCycle.pass).toBe(false);
    expect(noCycle.problems.join(' ')).toMatch(/not staged by any beat|cycle beat/);
    const held = mapValidation(GANGNAM, answers, [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }], gangnamScript(true));
    expect(held.problems.join(' ')).toMatch(/beat 1 .*legs/);
    const bad = mapValidation(GANGNAM, by(...GANGNAM.defining.map((_, k) => pred(`feat_${k}`, 0.1)), pred('mistake_0', 0.9), pred('order', 0.2)), [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }], gangnamScript());
    expect(bad.score).toBeLessThan(good.score - 0.4);
    expect(bad.pass).toBe(false);
  });
});

const ROBOT = store.get('robot_dance')!;
const robotScript = (beats: { action: string; body?: Partial<BeatScript['body']> }[]) => normalizeScript({
  character: { emotion: 'focused', energy: 0.6, style: 'adult', archetype: 'robot', adjectives: ['rigid'] },
  beats: beats.map((b, i) => raw({ action: b.action, startS: i * 1.5, endS: i * 1.5 + 0.6, holdS: 0.6, body: { head: 'face straight ahead', spine: 'set the torso upright and rigid', left_arm: 'bend the elbow 90 degrees, forearm forward', right_arm: 'bend the elbow 90 degrees, forearm forward', legs: 'stand with the feet hip-width apart', ...(b.body ?? {}) } })),
}, 'pretend to be a robot then bow');
const robotOk = () => by(...ROBOT.defining.map((_, k) => pred(`feat_${k}`, 0.9)), ...ROBOT.mistakes.map((_, k) => pred(`mistake_${k}`, 0.05)));
const withEnv = <T>(k: string, v: string, f: () => T): T => { const o = process.env[k]; process.env[k] = v; try { return f(); } finally { if (o === undefined) delete process.env[k]; else process.env[k] = o; } };

describe('compound prompts (the move + other actions): validation V2', () => {
  const BOW = { action: 'bows from the waist', body: { spine: 'bend forward from the waist into a bow', left_arm: 'hang beside the body', right_arm: 'hang beside the body' } };
  const card = (a: string) => ({ action: a });
  const robotBeats = [{ key: 'ready', cycle: null }, { key: 'left', cycle: 'right' }, { key: 'center', cycle: null }, { key: 'freeze', cycle: null }];

  it('the card move then another action passes; no order question is asked of the model', () => {
    expect(validationQuestions(ROBOT).map((q) => q.name)).not.toContain('order');
    const s = robotScript([card('ready'), card('left-right locks'), card('piston'), card('freeze'), BOW]);
    const v = mapValidation(ROBOT, robotOk(), [...robotBeats, { key: null, cycle: null }], s);
    expect(v.problems).toEqual([]);
    expect(v.pass).toBe(true);
    expect(v.order).toBe(1);
    // another action before the move, too
    const v2 = mapValidation(ROBOT, robotOk(), [{ key: null, cycle: null }, ...robotBeats], robotScript([{ action: 'waves hello' }, card('ready'), card('locks'), card('piston'), card('freeze')]));
    expect(v2.pass).toBe(true);
  });

  it('a draft that misses the card still fails (no key pose, missing poses, wrong order, an action inside the move)', () => {
    const none = mapValidation(ROBOT, by(...ROBOT.defining.map((_, k) => pred(`feat_${k}`, 0.1))), [{ key: null, cycle: null }, { key: null, cycle: null }], robotScript([{ action: 'beeps' }, BOW]));
    expect(none.pass).toBe(false);
    expect(none.problems.join(' ')).toMatch(/key pose\(s\) not staged/);
    expect(none.problems.join(' ')).toMatch(/defining feature/);
    const partial = mapValidation(ROBOT, robotOk(), [{ key: 'ready', cycle: null }, { key: null, cycle: null }], robotScript([card('ready'), BOW]));
    expect(partial.pass).toBe(false);
    expect(partial.problems.join(' ')).toMatch(/not staged by any beat: left .*right .*center .*freeze|not staged by any beat/);
    const reversed = [{ key: 'freeze', cycle: null }, { key: 'center', cycle: null }, { key: 'left', cycle: 'right' }, { key: 'ready', cycle: null }];
    const rv = mapValidation(ROBOT, robotOk(), reversed, robotScript([card('freeze'), card('piston'), card('locks'), card('ready')]));
    expect(rv.pass).toBe(false);
    expect(rv.problems.join(' ')).toMatch(/card's order/);
    expect(rv.order!).toBeLessThan(0.5);
    const inside = [robotBeats[0], robotBeats[1], { key: null, cycle: null }, robotBeats[2], robotBeats[3]];
    const iv = mapValidation(ROBOT, robotOk(), inside, robotScript([card('ready'), card('locks'), BOW, card('piston'), card('freeze')]));
    expect(iv.pass).toBe(false);
    expect(iv.problems.join(' ')).toMatch(/inside the move/);
  });

  it('cardOrder: first appearances in sequence order; repeats later are free; a cycle beat covers both phases', () => {
    expect(cardOrder(ROBOT, [...robotBeats, { key: 'left', cycle: 'right' }, { key: 'freeze', cycle: null }]).problems).toEqual([]);
    expect(cardOrder(ROBOT, [{ key: 'ready', cycle: null }, { key: 'right', cycle: 'left' }, { key: 'center', cycle: null }, { key: 'freeze', cycle: null }]).score).toBe(1);
    expect(cardOrder(ROBOT, [{ key: 'ready', cycle: null }, { key: 'center', cycle: null }, { key: 'left', cycle: 'right' }, { key: 'freeze', cycle: null }]).problems.join(' ')).toMatch(/card's order/);
  });

  it('the rhythm: a cycle beat, or the alternation staged as consecutive key beats; neither fails', () => {
    const sep = [{ key: 'ready', cycle: null }, { key: 'left', cycle: null }, { key: 'right', cycle: null }, { key: 'center', cycle: null }, { key: 'freeze', cycle: null }];
    const s = robotScript([card('ready'), card('left'), card('right'), card('piston'), card('freeze')]);
    expect(mapValidation(ROBOT, robotOk(), sep, s).problems.join(' ')).not.toMatch(/rhythm/);
    const apart = [{ key: 'ready', cycle: null }, { key: 'left', cycle: null }, { key: 'center', cycle: null }, { key: 'right', cycle: null }, { key: 'freeze', cycle: null }];
    expect(mapValidation(ROBOT, robotOk(), apart, s).problems.join(' ')).toMatch(/rhythm/);
  });

  it('HUMANOID_ANCHOR_WRITE=0 restores the model order question and its "main part of the clip" failure', () => {
    withEnv('HUMANOID_ANCHOR_WRITE', '0', () => {
      expect(validationQuestions(ROBOT).map((q) => q.name)).toContain('order');
      const s = robotScript([card('ready'), card('left-right locks'), card('piston'), card('freeze'), BOW]);
      const v = mapValidation(ROBOT, { ...robotOk(), order: pred('order', 0.2) }, [...robotBeats, { key: null, cycle: null }], s);
      expect(v.problems.join(' ')).toMatch(/not the main part of the clip/);
      expect(retryWorthIt({ score: 0.95, problems: ['a defining feature is not staged: "x" (0.10)'] })).toBe(true);
    });
  });
});

describe('held directions on key-pose parts (V2)', () => {
  it('rewrites a leading hold verb that describes a shape, keeps bare holds and other text', () => {
    expect(activateHeldDirection('spine', 'keep the torso rigid and upright, rotating the shoulders 20 degrees')).toBe('set the torso rigid and upright, rotating the shoulders 20 degrees');
    expect(activateHeldDirection('spine', 'stay upright and centered, leaning forward')).toBe('stand upright and centered, leaning forward');
    expect(activateHeldDirection('legs', 'hold a wide low turned-out straddle')).toBe('set a wide low turned-out straddle');
    expect(activateHeldDirection('head', 'stays facing the viewer')).toBe('set facing the viewer');
    expect(activateHeldDirection('spine', 'hold')).toBeUndefined();
    expect(activateHeldDirection('spine', 'keep still')).toBeUndefined();
    expect(activateHeldDirection('spine', 'lean forward')).toBeUndefined();
  });
  it('only on parts the beat\'s key pose uses; the validation then has no "hold" problem', () => {
    const s = robotScript([{ action: 'ready', body: { spine: 'keep the torso upright and rigid, shoulders squared' } }, { action: 'bow', body: { spine: 'keep bending forward from the waist' } }]);
    const beats = [{ key: 'ready', cycle: null }, { key: null, cycle: null }];
    expect(mapValidation(ROBOT, robotOk(), beats, s).problems.join(' ')).toMatch(/reads as "hold"/);
    const a = activateKeyParts(ROBOT, s, beats);
    expect(a.fixed).toEqual([{ beat: 0, part: 'spine' }]);
    expect(a.script.beats[0].body.spine).toBe('set the torso upright and rigid, shoulders squared');
    expect(a.script.beats[1].body.spine).toBe('keep bending forward from the waist');
    expect(mapValidation(ROBOT, robotOk(), beats, a.script).problems.join(' ')).not.toMatch(/reads as "hold"/);
  });
});

describe('held legs on an ordinary stance (V2)', () => {
  it('ordinaryStance: planted / apart / soft knees under 30 degrees, not squats, straddles, steps or lifted feet', () => {
    for (const t of ['Feet planted hip-width apart, knees bent approximately 15 degrees, weight centered.', 'Feet shoulder-width apart, knees softly bent.', 'Feet about hip-width apart (the standing stance, no step), knees soft, weight evenly distributed.', 'Heels together, toes turned slightly outward, knees straight.']) expect(ordinaryStance(t), t).toBe(true);
    for (const t of ['Symmetric wide low straddle, feet about twice shoulder width, knees bent ~75 degrees.', 'Feet together, knees bent approximately 50 degrees, hips lowered.', 'Step right foot slightly forward, knees soft.', 'Left heel raised high onto the ball of the foot; right knee lifted.', 'Feet hip-width apart, both knees bending into a squat.']) expect(ordinaryStance(t), t).toBe(false);
  });
  it('"hold" legs on the Robot\'s planted stance pass; held legs on a straddle still fail', () => {
    const s = robotScript([{ action: 'ready', body: { legs: 'hold' } }]);
    expect(mapValidation(ROBOT, robotOk(), [{ key: 'ready', cycle: null }], s).problems.join(' ')).not.toMatch(/legs/);
    const held = mapValidation(GANGNAM, by(...GANGNAM.defining.map((_, k) => pred(`feat_${k}`, 0.9))), [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }], gangnamScript(true));
    expect(held.problems.join(' ')).toMatch(/beat 1 .*legs/);
  });
});

describe('the anchored retry and the director on card beats (V2)', () => {
  it('a failed draft is rewritten (ANCHOR_RETRY_SKIP=1: unless it only fails the model\'s feature / mistake questions at a high score)', () => {
    expect(retryWorthIt({ score: 0.99, problems: ['a defining feature is not staged: "x" (0.00)'] })).toBe(true);
    withEnv('ANCHOR_RETRY_SKIP', '1', () => {
    expect(retryWorthIt({ score: RETRY_MIN_SCORE, problems: ['a defining feature is not staged: "Head turns independently" (0.00)'] })).toBe(false);
    expect(retryWorthIt({ score: RETRY_MIN_SCORE - 0.01, problems: ['a defining feature is not staged: "x" (0.00)'] })).toBe(true);
    expect(retryWorthIt({ score: 0.95, problems: ['key pose(s) not staged by any beat: freeze "Power-down freeze"'] })).toBe(true);
    expect(retryWorthIt({ score: 0.95, problems: ['the key poses are not performed in the card\'s order (a -> b): the beats stage b -> a'] })).toBe(true);
    });
  });

  it('card-staged parts leave the beat confidence and the repair reasons; other parts still count', () => {
    const s = robotScript([{ action: 'ready' }, { action: 'bows', body: { spine: 'bend forward into a bow' } }]);
    const anchor = { card: ROBOT, beats: [{ key: 'ready', cycle: null }, { key: null, cycle: null }] } as unknown as PlanAnchor;
    const plan = { ...scriptToPlan(s, 'pretend to be a robot then bow', { latencyMs: 0, costUsd: 0 }), anchor } as BeatPlan;
    expect([...cardStagedPartsOf(plan).get(0)!].sort()).toEqual(['head', 'left_arm', 'legs', 'right_arm', 'spine']);
    const dist = (v: string, p: number) => [{ value: v, probability: p }, { value: 'y', probability: (1 - p) / 2 }, { value: 'z', probability: (1 - p) / 2 }];
    const conf: Record<string, number> = {};
    const beat = (i: number, low: string[]) => {
      const probabilities: Record<string, { value: string; probability: number }[]> = {};
      for (const slot of ['head', 'spine', 'left_arm', 'right_arm', 'legs', 'root']) { const p = low.includes(slot) ? 0.33 : 0.9; conf[`b${i}__${slot}`] = p; probabilities[`b${i}__${slot}`] = dist('x', p); }
      return { beatIndex: i, poses: {}, confidence: low.length ? 0.33 : 0.9, probabilities } as unknown as SequenceDecision['beats'][number];
    };
    const d = { plan, beats: [beat(0, ['left_arm']), beat(1, ['spine'])], confidence: 0.33, raw: { confidences: conf } } as unknown as SequenceDecision;
    const slots = ['head', 'spine', 'left_arm', 'right_arm', 'legs', 'root'] as const;
    const d2 = withCardConfidence(d, plan, slots);
    expect(d2.beats[0].confidence).toBe(0.9);
    expect(d2.beats[1].confidence).toBe(0.33);
    expect(findRepairs(d, plan).map((r) => r.beatIndex)).toEqual([1]);
    withEnv('HUMANOID_ANCHOR_WRITE', '0', () => {
      expect(withCardConfidence(d, plan, slots)).toBe(d);
      expect(findRepairs(d, plan).map((r) => r.beatIndex)).toEqual([0, 1]);
    });
  });
});

describe('anchored script schema', () => {
  it('adds cardKey / cardCycle enums of the card key ids (+ none) to every beat', () => {
    for (const variant of Object.values(SCRIPT_MODES)) {
      const s = anchoredScriptSchema(variant, YMCA) as { properties: { beats: { items: { properties: Record<string, { enum?: string[] }>; required: string[] } } } };
      const item = s.properties.beats.items;
      expect(item.properties.cardKey.enum).toEqual([...YMCA.keyPoses.map((k) => k.id), 'none']);
      expect(item.properties.cardCycle.enum).toEqual([...YMCA.keyPoses.map((k) => k.id), 'none']);
      expect(item.required).toEqual(expect.arrayContaining(['cardKey', 'cardCycle']));
    }
    const r = revisionSchema(SCRIPT_MODES.fast, YMCA) as { properties: { beats: { items: { properties: { beat: { anyOf: { properties?: Record<string, unknown> }[] } } } } } };
    expect(r.properties.beats.items.properties.beat.anyOf[0].properties?.cardKey).toBeTruthy();
  });
});

describe('revise: anchors of a revised script + the re-anchor route', () => {
  it('kept beats keep their key; edits take the reviser key; "none" clears; unknown keeps', () => {
    const old = [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }];
    const out = revisedAnchors(old, {
      beatMap: [0, 1, null],
      ops: [{ op: 'keep' }, { op: 'edit' }, { op: 'new' }] as never,
      rawBeats: [{ cardKey: 'lasso_left' }, { cardKey: 'bogus', cardCycle: 'none' }, { cardKey: 'reins_left', cardCycle: 'reins_right' }] as never,
    }, GANGNAM);
    expect(out).toEqual([{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: null }, { key: 'reins_left', cycle: 'reins_right' }]);
  });

  it('asks the not-like-the-real-move predicate only when the prompt names a move, and routes to the anchor path', () => {
    const script = gangnamScript();
    const plan = scriptToPlan(script, 'do the gangnam style', { latencyMs: 0 });
    const decision = new HumanoidRulesProvider().decideSync(plan, POSES);
    const ctx = { plan, decision, feedback: 'that looks nothing like the real gangnam style' };
    expect(namesMove(plan)).toBe(true);
    expect(buildRouteQuestions(ctx).map((q) => q.name)).toContain(notLikeRealQuestionName);
    const other = scriptToPlan(script, 'waves goodbye', { latencyMs: 0 });
    expect(buildRouteQuestions({ ...ctx, plan: other }).map((q) => q.name)).not.toContain(notLikeRealQuestionName);
    const answers = Object.fromEntries(buildRouteQuestions(ctx).map((q) => [q.name, q.type === 'predicate' ? pred(q.name, q.name === notLikeRealQuestionName ? 0.92 : 0.1) : choice(q.name, (q as Extract<DecisionQuestion, { type: 'choice' }>).choices[0].value)]));
    const r = mapRoute(answers, ctx);
    expect(r.path).toBe('anchor');
    expect(r.notLikeReal).toBeGreaterThan(0.9);
    expect(NOT_LIKE_REAL_RE.test('this is not like the real thing')).toBe(true);
    expect(NOT_LIKE_REAL_RE.test('make the wave bigger')).toBe(false);
  });
});

/** Fake Decisions transport: every predicate p, every choice its first value (or a pick). */
function fakeCall(p = 0.9, pick?: (name: string, values: string[]) => string | undefined) {
  const requests: DecisionsRequest[] = [];
  const fn = async (req: DecisionsRequest): Promise<DecisionsResult> => {
    requests.push(req);
    const answers: DecisionAnswer[] = (req.questions as DecisionQuestion[]).map((q) => {
      if (q.type === 'predicate') return pred(q.name, p);
      const values = q.type === 'choice' ? q.choices.map((c) => c.value) : [];
      const v = pick?.(q.name, values) ?? values[0];
      return { type: 'choice', name: q.name, choice: v, confidence: 0.9, probabilities: values.map((x) => ({ value: x, probability: x === v ? 0.9 : 0.1 / Math.max(1, values.length - 1) })) } as DecisionAnswer;
    });
    return { model: 'fake', answers, byName: Object.fromEntries(answers.map((a) => [a.name, a])), usage: { input_tokens: 10 }, latencyMs: 1, costUsd: 0.0001, attempts: 1, raw: {} } as DecisionsResult;
  };
  return { fn: fn as never, requests };
}

function anchoredDecision(card: MoveCard, beats: PlanAnchor['beats']): SequenceDecision {
  const plan = scriptToPlan(gangnamScript(), 'do the gangnam style', { latencyMs: 0 });
  const anchor: PlanAnchor = { card, detection: { pNamed: 1, moveClass: card.class, moveId: card.id, detected: true, via: 'keyword', latencyMs: 0, costUsd: 0 }, beats, latencyMs: { detect: 0, card: 0, validate: 0, total: 0 }, cardCached: true, costUsd: 0 };
  const p = { ...plan, anchor } as BeatPlan;
  return { ...new HumanoidRulesProvider().decideSync(p, POSES), plan: p };
}

describe('stageCard (fake Decisions API)', () => {
  it('derives parts from the key pose and builds the card cycle as an alternate', () => {
    const reins = GANGNAM.keyPoses.find((k) => k.id === 'reins_left')!;
    const reinsR = GANGNAM.keyPoses.find((k) => k.id === 'reins_right')!;
    expect(keyParts(reins)).toContain('left_arm');
    expect(cycleParts(reins, reinsR).length).toBeGreaterThan(0);
    expect(cardCycleFor(GANGNAM, 'reins_right', 'reins_left')?.count).toBeGreaterThan(1);
    expect(isNeutralPart('neutral, facing forward')).toBe(true);
    expect(isNeutralPart('cross the wrists')).toBe(false);
  });

  it('stages key poses (custom poses where the library pick is off) + cycles, compiles, keeps unanchored decisions untouched', async () => {
    const d = anchoredDecision(GANGNAM, [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }]);
    const fake = fakeCall(0.9, (name, values) => (/elevation$/.test(name) ? values.find((v) => /up_(90|135)/.test(v)) : /bend$/.test(name) ? values.find((v) => /90/.test(v)) : undefined));
    const r = await stageCard(d, { callFn: fake.fn });
    // the reviewed Gangnam key poses carry exact joints: the reins beat asks nothing, the lasso beat only the loop size
    // (and, in the same call, the dance energy: docs/dance.md)
    expect(fake.requests.length).toBe(1);
    expect(fake.requests[0].questions.map((q) => q.name)).toEqual(['circle_size', 'dance_energy']);
    expect(r.decision.beats.every((b) => !!b.dance?.energy)).toBe(true);
    expect(r.report.length).toBe(2);
    const b0 = r.decision.beats.find((b) => b.beatIndex === 0)!;
    const staged = r.report.find((x) => x.beat === 0)!;
    if (!staged.reverted) {
      expect(b0.alternate?.count).toBe(cardCycleFor(GANGNAM, 'reins_left', 'reins_right')!.count);
      expect(b0.alternate?.periodMs).toBe(cardCycleFor(GANGNAM, 'reins_left', 'reins_right')!.periodMs);
    }
    expect(planAnchor(r.decision.plan)?.staged?.length).toBe(2);
    expect(() => compileClip(r.decision)).not.toThrow();
    // beats filter: only beat 1 staged, beat 0 keeps its previous staging note
    const again = await stageCard(r.decision, { callFn: fakeCall().fn, beats: [1] });
    expect(again.report.map((x) => x.beat)).toEqual([1]);
    expect(planAnchor(again.decision.plan)?.staged?.map((x) => x.beat)).toEqual([0, 1]);
    // no anchor: no calls
    const plain = new HumanoidRulesProvider().decideSync(scriptToPlan(gangnamScript(), 'x', { latencyMs: 0 }), POSES);
    const f2 = fakeCall();
    const out = await stageCard(plain, { callFn: f2.fn });
    expect(out.decision).toBe(plain);
    expect(f2.requests.length).toBe(0);
  }, 20000); // compiles dance runs (24 keys per count since docs/jitter.md): over 5 s under a loaded full run
});

describe('stageCard: same text -> same pose, mirrored gallop, overhead circle (Gangnam lasso)', () => {
  it('mirror texts swap left and right only', () => {
    expect(isMirrorText('weight on left foot, right foot lifted', 'Weight on right foot, left foot lifted.')).toBe(true);
    expect(isMirrorText('weight on left foot', 'weight on left foot')).toBe(false);
    expect(isMirrorText('arms up', 'arms down')).toBe(false);
  });
  it('the lasso reuses the reins legs, the B legs mirror A, the right arm circles overhead, and the card parts are protected', async () => {
    const cc = cardCycleFor(GANGNAM, 'lasso_left', 'lasso_right')!;
    expect(cc.circle?.arm).toBe('right_arm');
    const d = anchoredDecision(GANGNAM, [{ key: 'reins_left', cycle: 'reins_right' }, { key: 'lasso_left', cycle: 'lasso_right' }]);
    const fake = fakeCall(0.9, (name, values) => (name === 'circle_size' ? 'big' : undefined));
    const r = await stageCard(d, { callFn: fake.fn });
    const [b0, b1] = [0, 1].map((i) => r.decision.beats.find((b) => b.beatIndex === i)!);
    expect(r.report.every((x) => !x.reverted)).toBe(true);
    expect(fake.requests[0].questions.some((q) => q.name === 'circle_size')).toBe(true);
    expect(b1.alternate?.circle).toEqual({ arm: 'right_arm', size: 'big', carrier: 'mixed' });
    expect(b1.alternate?.fromCard).toBe(true);
    expect(b1.alternate?.poses.right_arm).toBeUndefined();
    // the same leg text: the same leg poses, A and B
    const cp = (n: string | undefined) => [...(b0.customPoses ?? []), ...(b1.customPoses ?? [])].find((c) => c.name === n)!;
    expect(cp(b1.poses.legs).joints).toEqual(cp(b0.poses.legs).joints);
    expect(cp(b1.alternate?.poses.legs).joints).toEqual(cp(b0.alternate?.poses.legs).joints);
    // reins_right's legs are reins_left's with left / right swapped: the mirrored pose
    const mB = cp(b0.alternate?.poses.legs).joints.r_hip!, mA = mirrorJoints(cp(b0.poses.legs).joints).r_hip!;
    mB.forEach((x, i) => expect(x).toBeCloseTo(mA[i], 0));
    // the reviewed joints are staged as is (they are feasible: projection leaves them)
    const reinsL = GANGNAM.keyPoses.find((k) => k.id === 'reins_left')!;
    expect(cp(b0.poses.legs).joints.l_knee).toEqual(reinsL.joints!.legs!.l_knee);
    expect(cp(b0.poses.left_arm).joints.l_elbow).toEqual(reinsL.joints!.left_arm!.l_elbow);
    expect(cardStagedParts(r.decision, 1)).toEqual(expect.arrayContaining(['legs', 'right_arm']));
    expect(() => compileClip(r.decision)).not.toThrow();
    // re-staging only the lasso beat keeps the same poses (revise does not re-roll them)
    const again = await stageCard(r.decision, { callFn: fakeCall(0.9, (name, values) => values[values.length - 1]).fn, beats: [1] });
    const a1 = again.decision.beats.find((b) => b.beatIndex === 1)!;
    expect(a1.poses.legs).toBe(b1.poses.legs);
  }, 20_000); // ~2.3 s alone; over the 5 s default when the whole suite runs in parallel
  it('normalizeCard reads a cycle circle (seed { arm, size } or writer overheadCircle)', () => {
    const raw = { ...GANGNAM, cycles: [{ a: 'reins_left', b: 'reins_right', count: 4, periodMs: 900, bounce: 8, note: 'x', overheadCircle: 'left_arm' }, { a: 'lasso_left', b: 'lasso_right', count: 4, periodMs: 900, bounce: 8, note: 'y', overheadCircle: null }] };
    const c = normalizeCard(raw);
    expect(c.cycles[0].circle).toEqual({ arm: 'left_arm' });
    expect(c.cycles[1].circle).toBeUndefined();
    expect(formatCard(GANGNAM)).toMatch(/right arm twirls an overhead circle/);
  });
});

describe('MoveAnchor.resolve (fake transport, temp store)', () => {
  it('a catalog move comes from the store (cache hit, no writer); an unknown named move is written once and remembered', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'anchor-test-'));
    const tmp = new CardStore(dir);
    tmp.put(GANGNAM, true);
    let writes = 0;
    const fake = fakeCall(0.95, (name) => (name === Q_MOVE ? 'other' : name === Q_CLASS ? 'dance' : undefined));
    const a = new MoveAnchor({
      store: tmp, callFn: fake.fn,
      writeCard: async (name, _p, _o, extra) => { writes++; return { card: normalizeCard({ ...GANGNAM, name, iconic: true }, { id: extra?.id ?? slugify(name), name, source: 'llm' }), costUsd: 0.01, latencyMs: 5 }; },
    });
    const g = await a.resolve('do the gangnam style');
    expect(g?.card.id).toBe('gangnam_style');
    expect(g?.cardCached).toBe(true);
    expect(writes).toBe(0);
    const w1 = await a.resolve('do the worm dance');
    expect(w1?.cardCached).toBe(false);
    expect(writes).toBe(1);
    const w2 = await a.resolve('do the worm dance');
    expect(w2?.card.id).toBe(w1?.card.id);
    expect(writes).toBe(1);
  });
});

describe('reference-aware judge + reward gate', () => {
  it('asks overall, per-feature and per-key-frame questions and maps the score', () => {
    const qs = moveReferenceQuestions({ card: YMCA, keyFrames: [{ key: YMCA.keyPoses[0].id, png: Buffer.alloc(1) }] });
    expect(qs.map((q) => q.name)).toEqual(['move_overall', ...YMCA.defining.map((_, k) => `move_feat_${k}`), 'move_key_0']);
    const hi = mapMoveReference(YMCA, Object.fromEntries(qs.map((q) => [q.name, { type: 'predicate', probability: 0.9 }])), 1);
    expect(hi.pass).toBe(true);
    expect(hi.score).toBeCloseTo(0.9);
    const lo = mapMoveReference(YMCA, Object.fromEntries(qs.map((q) => [q.name, { type: 'predicate', probability: 0.1 }])), 1);
    expect(lo.pass).toBe(false);
  });
  it('a failed move check caps the reward; absent = unchanged', () => {
    const tier1 = [{ name: 'a', pass: true }, { name: 'b', pass: true }] as never;
    const base = combineHumanoidReward(tier1);
    expect(combineHumanoidReward(tier1, undefined, undefined, {})).toBe(base);
    expect(combineHumanoidReward(tier1, undefined, undefined, { moveReference: 0.1 })).toBeLessThanOrEqual(MOVE_GATE_CAP);
    expect(combineHumanoidReward(tier1, undefined, undefined, { moveReference: 0.95 })).toBeGreaterThan(MOVE_GATE_CAP);
  });
});

describe('detection: keyword hits need less model confidence', () => {
  it('a catalog keyword match is detected at P >= 0.2; without a keyword 0.5 is needed', () => {
    expect(mapDetection(by(pred(Q_NAMED, 0.3), choice(Q_CLASS, 'gesture'), choice(Q_MOVE, 'none')), 'bow_flourish')).toMatchObject({ detected: true, moveId: 'bow_flourish' });
    expect(mapDetection(by(pred(Q_NAMED, 0.3), choice(Q_CLASS, 'gesture'), choice(Q_MOVE, 'none')))).toMatchObject({ detected: false });
    expect(mapDetection(by(pred(Q_NAMED, 0.1), choice(Q_CLASS, 'gesture'), choice(Q_MOVE, 'none')), 'bow_flourish')).toMatchObject({ detected: false });
  });
});

describe('stageCard keeps contact poses', () => {
  it('a library contact pose matching the card direction is kept', async () => {
    const { keepsContact } = await import('../../src/humanoid/anchor/stage.js');
    expect(keepsContact('Right palm pressed flat over the forehead and eyes', 'cover_face')).toBe(true);
    expect(keepsContact('Hand on the hip, elbow out', 'hand_on_hip')).toBe(true);
    expect(keepsContact('Both hands touching the top of the head', 'hand_to_ear')).toBe(false);
    expect(keepsContact('Right palm over the face', 'raise_overhead')).toBe(false);
  });
});

describe('stageCard keeps a library pose made for the move', () => {
  it('shrug / salute library poses are the move', async () => {
    const { libraryIsTheMove } = await import('../../src/humanoid/anchor/stage.js');
    expect(libraryIsTheMove({ id: 'shrug', name: 'Shrug' }, 'shrug', 'shrug')).toBe(true);
    expect(libraryIsTheMove({ id: 'salute', name: 'Military salute' }, 'hand_to_brow', 'salute')).toBe(true);
    expect(libraryIsTheMove({ id: 'ymca', name: 'YMCA' }, 'm', 'hand_to_ear')).toBe(false);
  });
});

describe('anchor match: a catalog pick the prompt shares no word with is "other" (detect.ts ANCHOR_MATCH)', () => {
  const answer = (moveId: string) => async () => ({ byName: by(pred(Q_NAMED, 0.95), choice(Q_CLASS, 'dance'), choice(Q_MOVE, moveId)), costUsd: 0 }) as unknown as DecisionsResult;
  const det = async (prompt: string, moveId: string) => { clearDetectCache(); return detectMove(prompt, { callFn: answer(moveId) }); };
  it('the thriller is not Gangnam Style: no keyword, no shared word -> other (a card of its own)', async () => {
    expect(keywordDetect('do the thriller dance')).toBeUndefined();
    expect(await det('do the thriller dance', 'gangnam_style')).toMatchObject({ detected: true, moveId: 'other' });
    expect(await det('dance like a zombie in thriller', 'gangnam_style')).toMatchObject({ moveId: 'other' });
    expect(matchGuard('gangnam_style', 'do the carlton')).toBe('other');
    expect(matchGuard('floss', 'do the sprinkler dance')).toBe('other');
  });
  it('a model pick the prompt names in other words stays (the name, the hint, the patterns\' words)', async () => {
    expect(await det('celebrate a touchdown', 'victory_v')).toMatchObject({ detected: true, moveId: 'victory_v' });
    expect(await det('spell out the Village People song with your arms', 'ymca')).toMatchObject({ moveId: 'ymca' });
    expect(await det('do the Michael Jackson slide backwards', 'moonwalk')).toMatchObject({ moveId: 'moonwalk' });
    expect(await det('strike the Usain Bolt pose', 'lightning_bolt')).toMatchObject({ moveId: 'lightning_bolt' });
    expect(await det('cover your face with your palm', 'facepalm')).toMatchObject({ moveId: 'facepalm' });
    expect(promptNamesMove('do the horse riding dance', catalogMove('gangnam_style')!)).toBe(true);
  });
  it('a keyword hit, other and none are untouched; off (HUMANOID_ANCHOR_MATCH=0) is the old pick', async () => {
    expect(await det('do the gangnam style', 'gangnam_style')).toMatchObject({ moveId: 'gangnam_style' });
    expect(matchGuard('other', 'do the thriller dance')).toBe('other');
    expect(matchGuard('none', 'wave hello')).toBe('none');
    expect(matchGuard('gangnam_style', 'do the thriller dance', 'gangnam_style')).toBe('gangnam_style');
    ANCHOR_MATCH.on = false;
    try { expect(await det('do the thriller dance', 'gangnam_style')).toMatchObject({ moveId: 'gangnam_style' }); } finally { ANCHOR_MATCH.on = true; clearDetectCache(); }
  });
});
