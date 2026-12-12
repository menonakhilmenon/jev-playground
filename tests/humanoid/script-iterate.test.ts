// Improvement 6 (docs/script-iterations.md): writer variants/modes, schema v2 (per-part intensity), the revise pass,
// the intensity handoff (withScript) and System 0's intensity hook (applyIntensity), plus old decisions unchanged.
import { describe, expect, it } from 'vitest';
import {
  BEAT_SCRIPT_SCHEMA_V2, BEAT_SCRIPT_SCHEMA_V3, gazeTargetOf, normalizeScript, SCRIPT_SCHEMA_V3, weightOf, SCRIPT_EXAMPLES, SCRIPT_INSTRUCTIONS, SCRIPT_MODES, SCRIPT_SCHEMA_V2, scriptInstructions,
  ScriptWriter, withScript,
} from '../../src/humanoid/direct/index.js';
import { applyIntensity, compileClip, composePose, INTENSITY_MIN_FACTOR, intensityFactor } from '../../src/humanoid/index.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { DEFAULT_POSE } from '../../src/humanoid/poses.js';
import type { BeatDecision, BeatScript } from '../../src/humanoid/types.js';
import { mockFetch, responsesBody } from './direct-fixtures.js';

const HOLD_BODY = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };
const rawBeat = (o: Record<string, unknown> = {}) => ({
  action: 'waves', intent: 'hello', emotion: null, startS: 0, endS: 0.9, holdS: 1.2, lead: 'right_arm', dominantHand: 'right', anticipation: 'small',
  accent: 'soft', gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: true,
  ...o,
  body: { ...HOLD_BODY, right_arm: 'raise the hand and wave', head: 'tilt the head slightly to the right', ...((o.body as object) ?? {}) },
});
const character = { emotion: 'happy', energy: 0.6, style: 'adult' };

describe('schema v2 + normalisation', () => {
  it('strict: every object closed and fully required (intensity included)', () => {
    const walk = (o: any) => {
      if (o?.type === 'object') {
        expect(o.additionalProperties).toBe(false);
        expect([...o.required].sort()).toEqual(Object.keys(o.properties).sort());
        Object.values(o.properties).forEach(walk);
      }
      if (o?.type === 'array') walk(o.items);
    };
    walk(SCRIPT_SCHEMA_V2);
    walk(SCRIPT_SCHEMA_V3);
    expect(BEAT_SCRIPT_SCHEMA_V3.required).toEqual(expect.arrayContaining(['gazeTarget', 'weight']));
    expect(BEAT_SCRIPT_SCHEMA_V3.required).not.toContain('intensity');
    expect(BEAT_SCRIPT_SCHEMA_V2.required).toContain('intensity');
    expect(SCRIPT_SCHEMA_V2.properties.beats.items).toBe(BEAT_SCRIPT_SCHEMA_V2);
  });

  it('intensity is clamped to [0,1], rounded, kept only for directed parts; absent stays absent', () => {
    const s = normalizeScript({ character, beats: [rawBeat({ intensity: { head: 1.7, spine: 0.5, left_arm: -2, right_arm: 0.333 } })] });
    // spine and left arm hold -> dropped
    expect(s.beats[0].intensity).toEqual({ head: 1, right_arm: 0.33 });
    const old = normalizeScript({ character, beats: [rawBeat()] });
    expect('intensity' in old.beats[0]).toBe(false);
    expect(old.notes).toBeUndefined();
  });

  it('worked examples normalise cleanly; instructions per variant', () => {
    for (const e of SCRIPT_EXAMPLES) expect(normalizeScript(e.script, e.prompt).notes).toBeUndefined();
    expect(scriptInstructions({ instructions: 'v1', examples: false })).toBe(SCRIPT_INSTRUCTIONS);
    const v = scriptInstructions({ instructions: 'v2', examples: true, schema: 'v2' });
    expect(v).toContain('PERFORMANCE, NOT JUST ACTION');
    expect(v).toContain('INTENSITY');
    expect(v).toContain('"intensity"');
    expect(Object.keys(SCRIPT_MODES).sort()).toEqual(['fast', 'quality']);
  });
});

describe('writer modes and the revise pass (mocked fetch)', () => {
  it('fast mode: one call; quality (revise) mode: draft + revision, stats summed, revised script used', async () => {
    const draft = { character, beats: [rawBeat()] };
    const revised = { character, beats: [rawBeat({ action: 'glances at the viewer' }), rawBeat({ action: 'waves', startS: 2.1, endS: 3, holdS: 1 })] };
    const f = mockFetch([{ body: responsesBody(draft) }, { body: responsesBody({ critique: ['no setup beat'], script: revised }) }]);
    const w = new ScriptWriter({ apiKey: 'k', fetch: f.fn, variant: { revise: true } });
    const { script } = await w.write('Waves');
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1].text.format.name).toBe('script_revision');
    expect(f.calls[1].input[1].content).toContain('Draft script');
    expect(script.beats.map((b) => b.action)).toEqual(['glances at the viewer', 'waves']);
    expect(w.lastCalls).toBe(2);
    expect(w.lastCritique).toEqual(['no setup beat']);

    const f1 = mockFetch([{ body: responsesBody(draft) }]);
    const w1 = new ScriptWriter({ apiKey: 'k', fetch: f1.fn });
    await w1.write('Waves');
    expect(f1.calls).toHaveLength(1);
    expect(w1.lastCalls).toBe(1);
  });

  it('schema v2 is sent when the variant asks for it', async () => {
    const f = mockFetch([{ body: responsesBody({ character, beats: [rawBeat({ intensity: { head: 0.3, spine: 0, left_arm: 0, right_arm: 0.8 } })] }) }]);
    const w = new ScriptWriter({ apiKey: 'k', fetch: f.fn, variant: { schema: 'v2' } });
    const { script } = await w.write('Waves');
    expect(f.calls[0].text.format.schema.properties.beats.items.required).toContain('intensity');
    expect(script.beats[0].intensity).toEqual({ head: 0.3, right_arm: 0.8 });
  });
});

describe('intensity handoff and System 0 hook', () => {
  const base = (): BeatDecision => makeDecision('x', [{ phrase: 'x', head: 'tilt_right', right_arm: 'point_forward', spine: 'lean_forward' }]).beats[0];

  it('withScript copies intensity only when the script has it', () => {
    const bs = normalizeScript({ character, beats: [rawBeat({ intensity: { head: 0.3, spine: 0, left_arm: 0, right_arm: 1 } })] }).beats[0];
    expect(withScript(base(), bs).intensity).toEqual({ head: 0.3, right_arm: 1 });
    const old = normalizeScript({ character, beats: [rawBeat()] }).beats[0] as BeatScript;
    expect('intensity' in withScript(base(), old)).toBe(false);
  });

  it('intensityFactor is clamped to [min, 1]', () => {
    expect(intensityFactor(0)).toBe(INTENSITY_MIN_FACTOR);
    expect(intensityFactor(1)).toBe(1);
    expect(intensityFactor(5)).toBe(1);
    expect(intensityFactor(-1)).toBe(INTENSITY_MIN_FACTOR);
    expect(intensityFactor(NaN)).toBe(1);
  });

  it('applyIntensity scales a part toward rest; full/absent/cyclic/rest parts unchanged', () => {
    const poses = { ...DEFAULT_POSE, head: 'tilt_right', right_arm: 'wave', spine: 'lean_forward' };
    const target = composePose(poses).joints;
    const rest = composePose(DEFAULT_POSE).joints;
    expect(applyIntensity(target, rest, poses, {})).toBe(target);
    expect(applyIntensity(target, rest, poses, { head: 1 })).toBe(target);
    const out = applyIntensity(target, rest, poses, { head: 0, right_arm: 0.1, left_arm: 0.1 });
    // head halfway-ish toward rest (factor 0.4), wave (cyclic) and the resting left arm untouched, spine untouched
    expect(Math.abs(out.head[2])).toBeLessThan(Math.abs(target.head[2]));
    expect(Math.abs(out.head[2])).toBeGreaterThan(0);
    expect(out.r_shoulder).toEqual(target.r_shoulder);
    expect(out.l_shoulder).toEqual(target.l_shoulder);
    expect(out.chest).toEqual(target.chest);
  });

  it('a decision with intensity compiles deterministically and smaller; without it, byte-identical to before', () => {
    const d = makeDecision('lean and point', [{ phrase: 'lean and point', spine: 'lean_forward', right_arm: 'point_forward', head: 'look_down' }]);
    const plain = JSON.stringify(compileClip(d));
    expect(JSON.stringify(compileClip({ ...d, beats: d.beats.map((b) => ({ ...b })) }))).toBe(plain);
    const scaled = { ...d, beats: d.beats.map((b) => ({ ...b, intensity: { spine: 0.2, right_arm: 0.5, head: 0.3 } })) };
    const a = JSON.stringify(compileClip(scaled));
    expect(a).toBe(JSON.stringify(compileClip(scaled)));
    expect(a).not.toBe(plain);
    const peak = (c: ReturnType<typeof compileClip>) => Math.max(...c.keys.map((k) => Math.abs(k.joints.spine[0]) + Math.abs(k.joints.chest[0])));
    expect(peak(compileClip(scaled))).toBeLessThan(peak(compileClip(d)));
  });
});

describe('schema v3: structured gaze / weight handoff', () => {
  it('valid enums are kept, invalid dropped; older scripts derive them from the free text', () => {
    const s = normalizeScript({ character, beats: [rawBeat({ gazeTarget: 'active_hand', weight: 'left' }), rawBeat({ gazeTarget: 'the moon', weight: 'sideways', startS: 2.1, endS: 3, holdS: 1 })] });
    expect(s.beats[0]).toMatchObject({ gazeTarget: 'active_hand', weight: 'left' });
    expect('gazeTarget' in s.beats[1] || 'weight' in s.beats[1]).toBe(false);
    const g = (gaze: string) => gazeTargetOf({ gaze });
    expect([g('at the viewer'), g('down at the floor'), g('at the waving hand'), g('up at the ceiling'), g('over the left shoulder'), g('ahead, along the path'), g('at the door')])
      .toEqual(['viewer', 'down', 'active_hand', 'up', 'away_left', 'action_direction', 'object']);
    const w = (weightShift: string) => weightOf({ weightShift });
    expect([w('none'), w('onto the left foot'), w('forward onto the toes'), w('back onto the heels'), w('slightly onto the right leg')]).toEqual(['none', 'left', 'forward', 'back', 'right']);
    expect(gazeTargetOf({ gaze: 'down', gazeTarget: 'viewer' })).toBe('viewer');
  });

  it('v3 instructions carry the handoff note; examples carry the fields', () => {
    const v = scriptInstructions({ instructions: 'v3', examples: true, schema: 'v3' });
    expect(v).toContain('GAZE TARGET AND WEIGHT');
    expect(v).toContain('"gazeTarget"');
    expect(v).not.toContain('"intensity"');
  });
});

describe('writer modes (measured presets)', () => {
  it('fast = v3 + examples on gpt-6-luna (low); quality = same prompt on gpt-6.3-astra (low); plan records the mode', async () => {
    expect(SCRIPT_MODES.fast).toMatchObject({ instructions: 'v3', examples: true, revise: false, model: 'gpt-6-luna', reasoningEffort: 'low' });
    expect(SCRIPT_MODES.quality).toMatchObject({ instructions: 'v3', examples: true, revise: false, model: 'gpt-6.3-astra', reasoningEffort: 'low' });
    const f = mockFetch([{ body: responsesBody({ character, beats: [rawBeat()] }) }]);
    const plan = await new ScriptWriter({ apiKey: 'k', fetch: f.fn }).plan('Waves');
    expect(f.calls[0].model).toBe('gpt-6-luna');
    expect(f.calls[0].input[0].content).toContain('STAGING RULES');
    expect(plan.scriptWriter).toEqual({ mode: 'fast', calls: 1 });
    const fq = mockFetch([{ body: responsesBody({ character, beats: [rawBeat()] }) }]);
    const pq = await new ScriptWriter({ apiKey: 'k', fetch: fq.fn, mode: 'quality' }).plan('Waves');
    expect(fq.calls[0].model).toBe('gpt-6.3-astra');
    expect(fq.calls[0].reasoning.effort).toBe('low');
    expect(pq.scriptWriter).toEqual({ mode: 'quality', calls: 1 });
  });
});
