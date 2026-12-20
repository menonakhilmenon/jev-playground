// Root motion: the steps / turn-angle decision questions (construction, mapping on the Decisions / LLM / rules paths),
// the gait compiler (distance, planted feet, no penetration, turns about the character's own position), the
// dashboard's in-place helper, backward compatibility (old decisions), and the rotation regressions found while
// reproducing "it does not do root motion ... rotation".
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import {
  buildLlmDirectorRequest, buildOptionSets, buildScriptSequenceQuestions, buildSequenceQuestions, HumanoidDecisionsProvider, mapLlmBeat,
  normalizeScript, rulesBeatDecision, scriptToPlan,
} from '../../src/humanoid/direct/index.js';
import { CONTINUITY_NOTE } from '../../src/humanoid/direct/questions.js';
import { ROOT_DESCRIPTIONS } from '../../src/humanoid/direct/options.js';
import {
  applyLocomotionValues, locomotionAsks, mapLocomotion, rulesSteps, rulesTurnDeg, stepsQuestionName, turnQuestionName,
} from '../../src/humanoid/direct/locomotion.js';
import { compileClip, compileClipDetailed, composePose, DEFAULT_POSE, sampleClip, sampleTrace } from '../../src/humanoid/index.js';
import { GAIT_KEY_MS, GAIT_STRIDE_M, LEGACY_STEP_M } from '../../src/humanoid/gait.js';
import { FOOT_HEEL, FOOT_TOE, fk, fkFull } from '../../src/humanoid/skeleton.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/index.js';
import { STEP_COUNTS, TURN_ANGLES, type BeatDecision, type BeatPlan, type HumanoidClip, type RootMove, type SequenceDecision } from '../../src/humanoid/types.js';
import { displayPose, followStep, loadRootMotion, loopSeamJumps, saveRootMotion, stripRootTranslation } from '../../src/app/humanoid/root-motion.js';
import { decisionsResponse, FAKE_POSES, mockFetch } from './direct-fixtures.js';
import { styleWeights } from '../../src/humanoid/style100/style.js';

const sets = buildOptionSets(FAKE_POSES);
const plan = (...phrases: string[]): BeatPlan => ({ prompt: phrases.join(', then '), beats: phrases.map((phrase, index) => ({ index, phrase })), source: 'rules', latencyMs: 0 });

function beat(root: RootMove, extra: Partial<BeatDecision> = {}, legs = 'stand', i = 0): BeatDecision {
  return {
    beatIndex: i, poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs }, root, tempo: 'normal',
    easing: 'ease_in_out', hold: 'short', confidence: 1, probabilities: {}, ...extra,
  };
}
const seq = (...beats: BeatDecision[]): SequenceDecision => ({
  prompt: `test ${JSON.stringify(beats.map((b) => [b.root, b.steps, b.turnDeg, b.poses.legs, b.tempo]))}`,
  plan: plan(...beats.map((_, i) => `beat ${i}`)), beats, source: 'rules', confidence: 1, latencyMs: 0,
});
const trace = (c: HumanoidClip) => sampleTrace(c, recommendedSampleCount(c));

/** World heel/toe contact points of a foot in a sample. */
function contacts(clip: HumanoidClip, t: number, side: 'l' | 'r') {
  const s = sampleClip(clip, t);
  const f = fkFull(s.joints, s.root);
  const a = `${side}_ankle` as const;
  const heel = new Vector3(...FOOT_HEEL).applyQuaternion(f.rot[a]).add(f.pos[a]);
  const toe = new Vector3(...FOOT_TOE).applyQuaternion(f.rot[a]).add(f.pos[a]);
  return { heel, toe, ankle: f.pos[a] };
}

// ------------------------------------------------------------------------------------------------------------------
describe('root motion: decision questions', () => {
  it('asks b{i}__steps / b{i}__turn only for beats that mention travel / turning, fixed option order', () => {
    const qs = buildSequenceQuestions(plan('waves hello', 'walks across the room', 'turns around'), sets).questions;
    const names = qs.map((q) => q.name);
    expect(names).not.toContain(stepsQuestionName(0));
    expect(names).not.toContain(turnQuestionName(0));
    const steps = qs.find((q) => q.name === stepsQuestionName(1))!;
    expect(steps.type).toBe('choice');
    expect((steps as { choices: { value: string }[] }).choices.map((c) => c.value)).toEqual([...STEP_COUNTS]);
    expect(names).not.toContain(turnQuestionName(1));
    const turn = qs.find((q) => q.name === turnQuestionName(2))!;
    expect((turn as { choices: { value: string }[] }).choices.map((c) => c.value)).toEqual([...TURN_ANGLES]);
    expect(STEP_COUNTS).toEqual(['1', '2', '4', '6', '8']);
    expect(TURN_ANGLES).toEqual(['45', '90', '180']);
  });

  it('script path: the steps question reads the legs direction (not just the phrase), tempo is judged per step', () => {
    const script = normalizeScript({
      character: { emotion: 'neutral', energy: 0.5, style: 'adult' },
      beats: [{
        action: 'heads over to the window', intent: 'curious', emotion: null, startS: 0, endS: 2.5, holdS: 0.5,
        body: { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'walk about six steps forward' },
        lead: 'hips', dominantHand: 'none', anticipation: 'none', accent: 'soft', gaze: 'ahead', weightShift: 'foot to foot', secondary: 'none', returnToRest: false,
      }],
    });
    const p = scriptToPlan(script, 'goes to the window', { latencyMs: 0 });
    const qs = buildScriptSequenceQuestions(p, sets);
    const steps = qs.find((q) => q.name === stepsQuestionName(0))!;
    expect(steps).toBeDefined();
    expect(steps.instructions).toContain('walk about six steps forward');
    expect(qs.find((q) => q.name === 'b0__tempo')!.instructions).toMatch(/per step/);
  });

  it('gating keywords', () => {
    expect(locomotionAsks('takes a step back')).toEqual({ steps: true, turn: false });
    expect(locomotionAsks('turns around')).toEqual({ steps: false, turn: true });
    expect(locomotionAsks('waves with both hands')).toEqual({ steps: false, turn: false });
    expect(locomotionAsks('bows politely')).toEqual({ steps: false, turn: false });
  });

  it('Decisions mapping: steps only for a step root, turnDeg only for a turn root; distributions recorded', () => {
    const d = beat('step_forward');
    const byName = {
      b0__steps: { type: 'choice', name: 'b0__steps', choice: '6', confidence: 0.8, probabilities: [{ value: '6', probability: 0.8 }] },
      b0__turn: { type: 'choice', name: 'b0__turn', choice: '180', confidence: 0.7, probabilities: [{ value: '180', probability: 0.7 }] },
    } as never;
    expect(mapLocomotion(d, byName)).toEqual([]);
    expect(d.steps).toBe(6);
    expect(d.turnDeg).toBeUndefined();
    expect(d.probabilities.b0__steps[0].value).toBe('6');
    const t = beat('turn_right');
    mapLocomotion(t, byName);
    expect(t.turnDeg).toBe(180);
    expect(t.steps).toBeUndefined();
    const s = beat('stay');
    mapLocomotion(s, byName);
    expect(s.steps).toBeUndefined();
    expect(s.turnDeg).toBeUndefined();
    const bad = beat('step_back');
    expect(mapLocomotion(bad, { b0__steps: { type: 'choice', name: 'b0__steps', choice: '3', confidence: 1, probabilities: [] } } as never)).toEqual(['b0__steps']);
    expect(bad.steps).toBeUndefined();
  });

  it('Decisions provider end to end (mocked API): "walks across the room" -> step_forward x 8', async () => {
    const p = plan('walks across the room');
    const qs = buildSequenceQuestions(p, sets).questions;
    const m = mockFetch([{ body: decisionsResponse(qs, (name, values) => ({ choice: name === 'b0__root' ? 'step_forward' : name === 'b0__steps' ? '8' : values[0], confidence: 0.9 })) }]);
    const d = await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: m.fn }, cacheSize: 0 }).decide(p, FAKE_POSES);
    expect(m.calls[0].questions.map((q: { name: string }) => q.name)).toContain('b0__steps');
    expect(d.beats[0].root).toBe('step_forward');
    expect(d.beats[0].steps).toBe(8);
  });

  it('LLM director: schema has steps / turn_deg enums; mapping honours the root', () => {
    const req = buildLlmDirectorRequest(plan('walks forward'), sets, [0]);
    const props = (req.schema.properties.beat_0 as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(props.steps.enum).toEqual([...STEP_COUNTS]);
    expect(props.turn_deg.enum).toEqual([...TURN_ANGLES]);
    expect(req.user).toMatch(/steps \(number of walking steps/);
    const b = mapLlmBeat({ index: 0, phrase: 'walks forward' }, { root: 'step_forward', steps: '4', turn_deg: '90' }, sets);
    expect(b.steps).toBe(4);
    expect(b.turnDeg).toBeUndefined();
    expect(applyLocomotionValues('turn_left', '1', '45')).toEqual({ turnDeg: 45 });
    expect(applyLocomotionValues('stay', '8', '180')).toEqual({});
  });

  it('rules: keywords -> steps / turn angle', () => {
    const r = (t: string) => rulesBeatDecision(t, 0, sets);
    expect(r('walks across the room')).toMatchObject({ root: 'step_forward', steps: 8 });
    expect(r('takes a step forward')).toMatchObject({ root: 'step_forward', steps: 1 });
    expect(r('walks forward')).toMatchObject({ root: 'step_forward', steps: 4 });
    expect(r('takes two steps back')).toMatchObject({ root: 'step_back', steps: 2 });
    expect(r('turns around')).toMatchObject({ root: 'turn_left', turnDeg: 180 });
    expect(r('turns right')).toMatchObject({ root: 'turn_right', turnDeg: 90 });
    expect(r('waves hello').steps).toBeUndefined();
    expect(rulesSteps('a few steps')).toBe(4);
    expect(rulesSteps('a couple of steps')).toBe(2);
    expect(rulesTurnDeg('turns slightly to the left')).toBe(45);
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('root motion: gait compiler', () => {
  it('distance travelled ~= steps x stride (forward, back, side) and the root never moves backwards', () => {
    for (const [root, steps, dir] of [['step_forward', 4, [0, 1]], ['step_forward', 8, [0, 1]], ['step_back', 2, [0, -1]], ['step_left', 2, [1, 0]], ['step_right', 2, [-1, 0]]] as const) {
      const r = compileClipDetailed(seq(beat(root, { steps })));
      const c = r.clip;
      const end = c.keys[c.keys.length - 1].root;
      const kindStride = root === 'step_forward' ? 1 : root === 'step_back' ? 0.7 : 0.55;
      const expected = steps * GAIT_STRIDE_M.normal * kindStride;
      const along = end.x * dir[0] + end.z * dir[1];
      expect(Math.abs(along - expected), `${root} x${steps}`).toBeLessThan(0.03);
      // progress along the path is monotone (keys)
      let prev = -Infinity;
      for (const k of c.keys) {
        const a = k.root.x * dir[0] + k.root.z * dir[1];
        expect(a).toBeGreaterThanOrEqual(prev - 0.03); // sway only, no back-sliding
        prev = Math.max(prev, a);
      }
    }
  });

  it('planted (flat) feet drift < 2 cm per stance phase in world space; no floor penetration; Tier 1 passes', () => {
    for (const [root, extra, tempo] of [['step_forward', { steps: 4 }, 'normal'], ['step_forward', { steps: 6 }, 'snappy'], ['step_forward', { steps: 2 }, 'slow'], ['step_back', { steps: 2 }, 'normal'], ['step_left', { steps: 2 }, 'normal'], ['turn_left', { turnDeg: 180 }, 'normal'], ['turn_right', { turnDeg: 90 }, 'normal']] as const) {
      const d = seq(beat(root, { ...extra, tempo }));
      const c = compileClip(d);
      const t0 = c.keys.find((k) => (k as { role?: string }).role === 'gait')!.tMs - GAIT_KEY_MS;
      // every run of samples where the foot is flat on the floor (heel and toe down) is one stance phase
      for (const side of ['l', 'r'] as const) {
        let anchor: Vector3 | undefined;
        let worst = 0, flatN = 0;
        for (let t = t0; t <= c.durationMs; t += 10) {
          const { heel, toe } = contacts(c, t, side);
          const flat = heel.y < 0.004 && toe.y < 0.004;
          if (!flat) { anchor = undefined; continue; }
          flatN++;
          const mid = heel.clone().add(toe).multiplyScalar(0.5);
          if (!anchor) { anchor = mid; continue; }
          worst = Math.max(worst, Math.hypot(mid.x - anchor.x, mid.z - anchor.z));
        }
        expect(worst, `${root} ${JSON.stringify(extra)} ${tempo} ${side} foot drift`).toBeLessThan(0.02);
        expect(flatN).toBeGreaterThan(50); // not vacuous: the foot is flat on the floor for > 0.5 s
      }
      // nothing below the floor (contacts and joints)
      for (let t = 0; t <= c.durationMs; t += 20) {
        const s = sampleClip(c, t);
        const w = fk(s.joints, s.root);
        for (const j of Object.values(w)) expect(j[1]).toBeGreaterThan(-0.01);
        for (const side of ['l', 'r'] as const) {
          const { heel, toe } = contacts(c, t, side);
          expect(Math.min(heel.y, toe.y)).toBeGreaterThan(-0.01);
        }
      }
      const fails = runHumanoidChecks(c, trace(c), d).filter((x) => !x.pass);
      expect(fails.map((f) => `${f.name}: ${f.detail}`), `${root} ${tempo}`).toEqual([]);
    }
  });

  it('gait timing follows the tempo (slow/sad steps longer than snappy/happy) and stays under the 15 s cap', () => {
    const dur = (tempo: string) => compileClip(seq(beat('step_forward', { steps: 8, tempo: tempo as never }))).durationMs;
    expect(dur('slow')).toBeGreaterThan(dur('normal'));
    expect(dur('normal')).toBeGreaterThan(dur('snappy'));
    expect(dur('slow')).toBeLessThan(15_000);
  });

  it('turns: 45 / 90 / 180 degrees, about the character\'s own position (also after walking), yaw monotone', () => {
    for (const [root, deg, sign] of [['turn_left', 45, 1], ['turn_left', 90, 1], ['turn_right', 180, -1], ['turn_left', undefined, 1]] as const) {
      const c = compileClip(seq(beat(root, deg === undefined ? {} : { turnDeg: deg })));
      const end = sampleClip(c, c.durationMs).root;
      expect(end.yaw).toBeCloseTo(sign * (deg ?? 90), 3);
      let prev = 0;
      for (let t = 0; t <= c.durationMs; t += 20) {
        const y = sampleClip(c, t).root.yaw * sign;
        expect(y).toBeGreaterThanOrEqual(prev - 1e-6);
        expect(y).toBeLessThanOrEqual((deg ?? 90) + 1e-6);
        prev = y;
      }
    }
    // walk 2 steps, then turn 90: the turn pivots where the walk ended (not about the world origin)
    const c = compileClip(seq(beat('step_forward', { steps: 2 }), beat('turn_left', { turnDeg: 90 }, 'stand', 1)));
    const walkEnd = 2 * GAIT_STRIDE_M.normal;
    for (const k of c.keys.filter((k) => k.beatIndex === 1)) {
      expect(Math.hypot(k.root.x, k.root.z - walkEnd)).toBeLessThan(0.1);
    }
    expect(c.keys[c.keys.length - 1].root.yaw).toBeCloseTo(90, 3);
  });

  it('rotation regression: anticipation/overshoot never swing the root yaw past the turn or the wrong way (legacy path)', () => {
    // crouched legs are not a gait stance, so this turn takes the legacy (lerp) path with anticipation + overshoot
    const c = compileClip(seq(beat('turn_left', { easing: 'anticipate_overshoot', tempo: 'snappy' }, 'crouch')));
    for (const k of c.keys) {
      expect(k.root.yaw).toBeGreaterThanOrEqual(0);
      expect(k.root.yaw).toBeLessThanOrEqual(90);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('root motion: backward compatibility', () => {
  it('old decisions without steps/turn: stay beats compile byte-identically (golden hashes); step beats keep one 0.35 m step', () => {
    const golden = JSON.parse(readFileSync('tests/humanoid/personality-golden.json', 'utf8')) as Record<string, string>;
    let stayOnly = 0;
    for (const f of ['decisions.json', 'decisions-script.json']) {
      const entries = JSON.parse(readFileSync(`data/quality/${f}`, 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
      for (const [id, e] of Object.entries(entries)) {
        if (!e.decision.beats.every((b) => b.root === 'stay')) continue;
        stayOnly++;
        // golden = the engine before style100 idle became the default (gaitStyle false); prompts with no style word are unchanged by it
        const c = compileClip({ ...e.decision, gaitStyle: false });
        if (!Object.keys(styleWeights(e.decision.prompt)).length) expect(compileClip(e.decision), id).toEqual(c);
        const samples = [0, 0.13, 0.5, 0.77, 1].map((u) => sampleClip(c, c.durationMs * u));
        const h = createHash('sha1').update(JSON.stringify(c) + JSON.stringify(samples)).digest('hex').slice(0, 16);
        expect(h, `${f}:${id}`).toBe(golden[`${f}:${id}`]);
      }
    }
    expect(stayOnly).toBeGreaterThan(30);
    const legacy = compileClip(seq(beat('step_forward', {}, 'step_left_forward')));
    expect(legacy.keys[legacy.keys.length - 1].root.z).toBeCloseTo(LEGACY_STEP_M, 2);
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('root motion: dashboard toggle helpers', () => {
  const pose = { joints: {}, root: { x: 1.2, y: -0.03, z: 3.4, yaw: 135 } };
  it('in place strips only x/z (keeps bob and yaw); ON is the identity', () => {
    expect(stripRootTranslation(pose).root).toEqual({ x: 0, y: -0.03, z: 0, yaw: 135 });
    expect(stripRootTranslation(pose, { x: 0.5, z: -1 }).root).toEqual({ x: 0.5, y: -0.03, z: -1, yaw: 135 });
    expect(displayPose(pose, true)).toBe(pose);
    expect(displayPose(pose, false).root.x).toBe(0);
    expect(pose.root.x).toBe(1.2); // not mutated
  });
  it('loop seam detection: travel (ON only) or a facing change (both modes)', () => {
    const a = { x: 0, y: 0, z: 0, yaw: 0 };
    expect(loopSeamJumps(a, { ...a, z: 2 }, true)).toBe(true);
    expect(loopSeamJumps(a, { ...a, z: 2 }, false)).toBe(false);
    expect(loopSeamJumps(a, { ...a, yaw: 180 }, false)).toBe(true);
    expect(loopSeamJumps(a, { ...a, yaw: 360 }, true)).toBe(false);
    expect(loopSeamJumps(a, { ...a, x: 0.01 }, true)).toBe(false);
  });
  it('camera follow converges smoothly, frame-rate independent', () => {
    let p = { x: 0, z: 0 };
    const p60: number[] = [];
    for (let i = 0; i < 60; i++) { p = followStep(p, { x: 1, z: 0 }, 1000 / 60); p60.push(p.x); }
    let q = { x: 0, z: 0 };
    for (let i = 0; i < 30; i++) q = followStep(q, { x: 1, z: 0 }, 1000 / 30);
    expect(Math.abs(p.x - q.x)).toBeLessThan(1e-6);
    expect(p60.every((v, i) => i === 0 || v >= p60[i - 1])).toBe(true);
    expect(p.x).toBeGreaterThan(0.9);
  });
  it('toggle persists (default ON)', () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(loadRootMotion(s)).toBe(true);
    saveRootMotion(s, false);
    expect(loadRootMotion(s)).toBe(false);
    expect(loadRootMotion(undefined)).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('root motion: rotation findings (decision side)', () => {
  it('root moves are described relative to the current facing ("walks away" after turning around = step_forward)', () => {
    expect(ROOT_DESCRIPTIONS.step_forward).toMatch(/currently faces/);
    expect(ROOT_DESCRIPTIONS.step_forward).not.toMatch(/^Take one step forward \(toward the viewer\)\.$/);
    expect(CONTINUITY_NOTE).toMatch(/relative to where the character faces/);
  });
  it('Tier 1 foot_sliding now checks walking beats: a foot dragged with the root fails, the gait passes', () => {
    // hand-made glide: rest pose, root slides 0.6 m over 2 s on a step beat (the pre-gait failure mode)
    const j = composePose(DEFAULT_POSE).joints;
    const glide: HumanoidClip = {
      id: 'glide', prompt: 'glide', durationMs: 2000,
      keys: [
        { tMs: 0, beatIndex: 0, joints: j, root: { x: 0, y: 0, z: 0, yaw: 0 }, easing: 'linear', kind: 'pose' },
        { tMs: 2000, beatIndex: 0, joints: j, root: { x: 0, y: 0, z: 0.6, yaw: 0 }, easing: 'linear', kind: 'pose' },
      ],
    };
    const d = seq(beat('step_forward'));
    const r = runHumanoidChecks(glide, trace(glide), d).find((x) => x.name === 'foot_sliding')!;
    expect(r.pass).toBe(false);
    const walk = seq(beat('step_forward', { steps: 4 }));
    const c = compileClip(walk);
    expect(runHumanoidChecks(c, trace(c), walk).find((x) => x.name === 'foot_sliding')!.pass).toBe(true);
  });
});

describe('render page follow camera (docs/defaults.md)', () => {
  it('follows a walk (smoothed root, deterministic) and leaves in-place clips framed whole', async () => {
    const { clipBounds, followFocus, rootSpreadOf, FOLLOW_SPREAD_M } = await import('../../src/humanoid/stage.js');
    const e = JSON.parse(readFileSync('data/quality/decisions-lively.json', 'utf8')).entries;
    const walk = compileClip(e.bandai_walk_normal.decision);
    const bow = compileClip(e.bandai_bow_normal.decision);
    expect(rootSpreadOf(clipBounds(walk))).toBeGreaterThan(FOLLOW_SPREAD_M);
    expect(rootSpreadOf(clipBounds(bow))).toBeLessThan(FOLLOW_SPREAD_M);
    const t = walk.durationMs * 0.6;
    const f = followFocus(walk, t);
    expect(followFocus(walk, t)).toEqual(f);
    const r = sampleClip(walk, t).root;
    expect(Math.hypot(f.x - r.x, f.z - r.z)).toBeLessThan(0.4);
    const start = followFocus(walk, 0), end = followFocus(walk, walk.durationMs);
    expect(Math.hypot(end.x - start.x, end.z - start.z)).toBeGreaterThan(FOLLOW_SPREAD_M);
  });
});
