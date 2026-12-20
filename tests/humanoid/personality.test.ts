// Personality pass: off-by-default (absent profile -> byte-identical clips), probability-weighted knobs, System 0
// safety (limits, grounding, hard checks), wave height by gesture size, distinctness, style events, and the System 1
// questions/mapping (mocked Decisions API).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileClip, compileClipDetailed, sampleClip, sampleTrace, withinLimits, fk, groundOffset } from '../../src/humanoid/index.js';
import { HumanoidDecisionsProvider, normalizeScript, scriptToPlan, formatScript } from '../../src/humanoid/direct/index.js';
import { flourishQuestionName, knobQuestionName, mapPersonality, personalityQuestions, PERSONALITY_KNOB_NAMES } from '../../src/humanoid/direct/personality-decide.js';
import { KNOB_VALUES, NEUTRAL_KNOBS, PERSONALITY_PRESETS, profileFrom, resolveStyle } from '../../src/humanoid/personality/profile.js';
import { waveForSize } from '../../src/humanoid/personality/apply.js';
import { applyStyleEvents, type StyleEvent } from '../../src/humanoid/personality/events.js';
import { styleDistance, styleFeatures } from '../../src/humanoid/personality/features.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/index.js';
import { JOINTS, PERSONALITY_KNOBS, type SequenceDecision } from '../../src/humanoid/types.js';
import { restJoints } from '../../src/humanoid/skeleton.js';
import { decisionsResponse, FAKE_POSES, mockFetch } from './direct-fixtures.js';
import { styleWeights } from '../../src/humanoid/style100/style.js';

const load = (f: string) => JSON.parse(readFileSync(`data/quality/${f}`, 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const SCRIPT = load('decisions-script.json');
const PRESET = {
  shy: profileFrom('shy kid', { energy: 'low', exaggeration: 'subtle', tempo: 'slower', posture: 'slumped', settle: 'soft', gesture_size: 'small', mannerism: 'fidget' }),
  grumpy: profileFrom('grumpy old man', { energy: 'low', exaggeration: 'subtle', tempo: 'slower', posture: 'hunched', arcs: 'straight', settle: 'soft', gesture_size: 'small', mannerism: 'shrug' }),
  cocky: profileFrom('cocky athlete', { energy: 'high', exaggeration: 'broad', tempo: 'quicker', posture: 'proud', settle: 'springy', gesture_size: 'large', mannerism: 'hand_on_hip' }),
  bubbly: profileFrom('bubbly performer', { energy: 'high', exaggeration: 'broad', tempo: 'quicker', posture: 'loose', settle: 'springy', gesture_size: 'large', mannerism: 'head_tilt' }),
};
const withP = (id: string, p: keyof typeof PRESET): SequenceDecision => ({ ...SCRIPT[id].decision, personality: PRESET[p] });

describe('personality: off by default', () => {
  it('absent profile -> byte-identical clips and samples to the pre-personality engine (golden hashes)', () => {
    const golden = JSON.parse(readFileSync('tests/humanoid/personality-golden.json', 'utf8')) as Record<string, string>;
    for (const f of ['decisions.json', 'decisions-script.json']) {
      for (const [id, e] of Object.entries(load(f))) {
        // golden = the engine before style100 idle became the default (gaitStyle false); prompts with no style word are unchanged by it
        const c = compileClip({ ...e.decision, gaitStyle: false });
        if (!Object.keys(styleWeights(e.decision.prompt)).length) expect(compileClip(e.decision), id).toEqual(c);
        const samples = [0, 0.13, 0.5, 0.77, 1].map((u) => sampleClip(c, c.durationMs * u));
        const h = createHash('sha1').update(JSON.stringify(c) + JSON.stringify(samples)).digest('hex').slice(0, 16);
        expect(h, `${f}:${id}`).toBe(golden[`${f}:${id}`]);
      }
    }
  });

  it('noPersonality / stripped profile compile identically; a profile changes the clip', () => {
    const d = withP('bandai_bye_normal', 'cocky');
    const off = compileClipDetailed(d, { noPersonality: true }).clip;
    expect(off).toEqual(compileClip({ ...d, personality: undefined }));
    expect(compileClip(d).id).not.toBe(off.id);
    expect(compileClip(d)).toEqual(compileClip(d)); // deterministic
  });
});

describe('personality: probability-weighted knobs', () => {
  it('ordinal knobs use the expected value; one-hot picks land on the option', () => {
    const half = profileFrom('x', {});
    half.probabilities.exaggeration = [{ value: 'subtle', probability: 0 }, { value: 'natural', probability: 0.5 }, { value: 'broad', probability: 0.5 }];
    expect(resolveStyle(half).bodyAmp).toBeCloseTo((KNOB_VALUES.exaggeration.natural + KNOB_VALUES.exaggeration.broad) / 2, 3);
    expect(resolveStyle(PRESET.shy).bodyAmp).toBe(KNOB_VALUES.exaggeration.subtle);
    // posture offsets blend: 50% slumped = half the slump
    const p = profileFrom('x', {});
    p.probabilities.posture = PERSONALITY_KNOBS.posture.map((v) => ({ value: v, probability: v === 'slumped' ? 0.5 : v === 'neutral' ? 0.5 : 0 }));
    expect(resolveStyle(p).posture.chest![0]).toBeCloseTo(resolveStyle(profileFrom('x', { posture: 'slumped' })).posture.chest![0] / 2, 3);
  });

  it('mannerism: top pick when confident, none below 0.3', () => {
    expect(resolveStyle(PRESET.cocky).mannerisms).toEqual(['hand_on_hip']);
    const p = profileFrom('x', {});
    p.probabilities.mannerism = PERSONALITY_KNOBS.mannerism.map((v) => ({ value: v, probability: v === 'none' ? 0.6 : v === 'fidget' ? 0.25 : 0.03 }));
    expect(resolveStyle(p).mannerisms).toEqual([]);
  });
});

describe('personality: System 0 safety and effect', () => {
  const ids = ['bandai_bye_happy', 'bandai_bow_normal', 'bandai_walk_normal', 'cmu_113_23_stretch_yawn', 'cmu_143_18_sit_getup', 'bandai_wave-both-hands_normal'];
  it('joint limits hold and no new Tier 1 hard fails for every preset', () => {
    for (const id of ids) for (const p of Object.keys(PRESET) as (keyof typeof PRESET)[]) {
      const d = withP(id, p);
      const clip = compileClip(d);
      for (let t = 0; t <= clip.durationMs; t += 97) {
        const s = sampleClip(clip, t);
        for (const j of JOINTS) expect(withinLimits(j, s.joints[j], 1e-3), `${id}/${p} ${j} @${t}`).toBe(true);
      }
      const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d);
      const hard = res.filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name));
      expect(hard.map((c) => c.detail), `${id}/${p}`).toEqual([]);
    }
  }, 60_000);

  it('wave height follows gesture size (small: about shoulder height; large: today\'s high wave)', () => {
    const wristAbove = (s: number) => {
      const w = fk({ ...restJoints(), ...waveForSize('r', s) }, { x: 0, y: 0, z: 0, yaw: 0 });
      return w.r_wrist[1] - w.r_shoulder[1];
    };
    expect(wristAbove(0)).toBeLessThan(0.08);
    expect(wristAbove(0)).toBeGreaterThan(-0.12);
    expect(wristAbove(1)).toBeGreaterThan(wristAbove(0) + 0.2);
    expect(wristAbove(2)).toBeGreaterThan(0.25);
    const small = styleFeatures(compileClip(withP('bandai_bye_normal', 'shy'))).wristAboveShoulder;
    const large = styleFeatures(compileClip(withP('bandai_bye_normal', 'cocky'))).wristAboveShoulder;
    expect(small).toBeLessThan(0.13);
    expect(large - small).toBeGreaterThan(0.15);
  });

  it('presets produce measurably different motion for the same decisions', () => {
    const f = Object.fromEntries(Object.keys(PRESET).map((p) => [p, styleFeatures(compileClip(withP('bandai_bye_happy', p as keyof typeof PRESET)))]));
    const base = styleFeatures(compileClip(SCRIPT.bandai_bye_happy.decision));
    expect(styleDistance(f.shy, f.cocky)).toBeGreaterThan(0.5);
    expect(styleDistance(f.grumpy, f.bubbly)).toBeGreaterThan(0.5);
    expect(f.grumpy.chestPitch).toBeGreaterThan(base.chestPitch + 5); // hunched
    expect(f.cocky.chestPitch).toBeLessThan(base.chestPitch); // proud
  });

  it('style events: grounded after offsets; hand_on_hip only plays on a free arm', () => {
    const j = restJoints();
    const root = { x: 0, y: groundOffset(j, { x: 0, y: 0, z: 0, yaw: 0 }), z: 0, yaw: 0 };
    const bounce: StyleEvent = { kind: 'bounce', tMs: 0, durMs: 600, amp: 1, side: 1, source: 'flourish' };
    const r = applyStyleEvents(j, root, { events: [bounce] }, 200);
    expect(r.joints.l_knee[0]).toBeGreaterThan(3);
    expect(r.root.y).toBeCloseTo(groundOffset(r.joints, { x: 0, y: 0, z: 0, yaw: 0 }), 6);
    const hip: StyleEvent = { kind: 'hand_on_hip', tMs: 0, durMs: 2000, amp: 1, side: 1, source: 'mannerism' };
    expect(applyStyleEvents(j, root, { events: [hip] }, 1000).joints.l_elbow[0]).toBeLessThan(-40);
    const busy = { ...j, l_shoulder: [0, 0, 100] as [number, number, number] }; // arm raised: not free
    expect(applyStyleEvents(busy, root, { events: [hip] }, 1000).joints.l_shoulder).toEqual(busy.l_shoulder);
  });
});

describe('personality: script + System 1', () => {
  const script = normalizeScript({
    character: { emotion: 'happy', energy: 0.8, style: 'teen', archetype: 'cocky teenage athlete', adjectives: ['Swaggering', 'loose'] },
    beats: [{ action: 'waves', intent: 'showing off', startS: 0, endS: 0.7, holdS: 1.5, body: { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'raise and wave', legs: 'hold' }, lead: 'right_arm', dominantHand: 'right', anticipation: 'small', accent: 'snappy', gaze: 'viewer', weightShift: 'none', secondary: 'none', returnToRest: true }],
  });

  it('normalizeScript keeps archetype/adjectives only when given; formatScript shows them', () => {
    expect(script.character).toMatchObject({ archetype: 'cocky teenage athlete', adjectives: ['swaggering', 'loose'] });
    expect(formatScript(script)).toContain('cocky teenage athlete (swaggering, loose)');
    const old = normalizeScript({ character: { emotion: 'calm', energy: 0.5, style: 'adult' }, beats: [{ action: 'nods' }] });
    expect('archetype' in old.character).toBe(false);
  });

  it('questions: one per knob in fixed option order, with the character and user personality', () => {
    const qs = personalityQuestions(script, 'Waves', 'a cocky athlete');
    expect(qs.map((q) => q.name)).toEqual(PERSONALITY_KNOB_NAMES.map(knobQuestionName));
    for (const q of qs) {
      if (q.type !== 'choice') throw new Error('choice expected');
      const k = q.name.slice(3) as keyof typeof PERSONALITY_KNOBS;
      expect(q.choices.map((c) => c.value)).toEqual([...PERSONALITY_KNOBS[k]]);
      expect(q.instructions).toContain('cocky teenage athlete');
      expect(q.instructions).toContain('a cocky athlete');
    }
    // missing answers -> neutral option, listed as refusals
    const m = mapPersonality({}, script);
    expect(m.profile.knobs).toEqual(NEUTRAL_KNOBS);
    expect(m.refusals).toHaveLength(PERSONALITY_KNOB_NAMES.length);
  });

  it('the Decisions provider asks them in the same request and returns profile + flourish; personality:false does not', async () => {
    const plan = { ...scriptToPlan(script, 'Waves', { latencyMs: 0 }), userPersonality: 'a cocky athlete' };
    const pickFn = (name: string, values: string[]) => ({ choice: name === 'p__posture' ? 'proud' : name === flourishQuestionName(0) ? 'hand_flick' : values[0], confidence: 0.8 });
    let questions: { name: string }[] = [];
    const fn = (async (_u: unknown, init: { body: string }) => {
      questions = JSON.parse(init.body).questions;
      return new Response(JSON.stringify(decisionsResponse(questions as never, pickFn)), { status: 200 });
    }) as unknown as typeof fetch;
    const d = await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fn }, cacheSize: 0 }).decide(plan, FAKE_POSES);
    expect(questions.filter((q) => q.name.startsWith('p__'))).toHaveLength(PERSONALITY_KNOB_NAMES.length);
    expect(d.personality?.knobs.posture).toBe('proud');
    expect(d.personality?.archetype).toBe('cocky teenage athlete');
    expect(d.beats[0].flourish).toEqual({ kind: 'hand_flick', p: 0.8 });
    expect(compileClip(d).id).not.toBe(compileClip({ ...d, personality: undefined }).id);
    const { fn: fn2, calls } = mockFetch([{ body: decisionsResponse([], () => undefined) }]);
    const d2 = await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fn2 }, cacheSize: 0, personality: false }).decide(plan, FAKE_POSES);
    expect(calls[0].questions.some((q: { name: string }) => q.name.startsWith('p__') || q.name.endsWith('__flourish'))).toBe(false);
    expect(d2.personality).toBeUndefined();
  });

  it('presets are short texts for the writer', () => {
    expect(PERSONALITY_PRESETS.length).toBeGreaterThanOrEqual(3);
    for (const p of PERSONALITY_PRESETS) expect(p.text.length).toBeLessThan(60);
  });
});
