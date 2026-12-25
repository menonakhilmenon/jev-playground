// Visual self-correct loop (src/humanoid/direct/selfcorrect.ts, custom-pose.ts, cycles.ts; docs/selfcorrect.md):
// mismatch aggregation, the best-version guard, angle bins -> clamped / collision-guarded custom poses, pose-pair cycle
// keys, the engine hooks being inactive without the new fields, and the whole loop on a fake Decisions transport.
import { describe, expect, it } from 'vitest';
import type { DecisionAnswer, DecisionQuestion, DecisionsRequest, DecisionsResult } from '../../src/decide/client.js';
import { compileClip } from '../../src/humanoid/index.js';
import { composePose, armIntrusion, type CompiledClip } from '../../src/humanoid/compile.js';
import { getPose, registerCustomPose, DEFAULT_POSE } from '../../src/humanoid/poses.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { fk, fkFull, JOINT_LIMITS, withinLimits, type JointPose } from '../../src/humanoid/skeleton.js';
import { jointViolations, pathFeasible } from '../../src/humanoid/anatomy/feasible.js';
import { decomposeJoint } from '../../src/humanoid/anatomy/swing.js';
import { ALT_MAX_TOTAL_MS, alternateBTimes, alternateFrames, alternateKeysToB, CIRCLE_STEPS, circleFrames, normalizeAlternate, overheadCircleArm, withBounce } from '../../src/humanoid/cycles.js';
import {
  INTRUSION_LIMIT, STANCE_MAX_OUT, angleScore, guardArm, makeCustomPose, measureParams, partAngleError, partTargetFromAnswers, solvePart, textParamQuestions, PART_PARAMS,
} from '../../src/humanoid/custom-pose.js';
import { paramQuestions } from '../../src/humanoid/imagekeys/bins.js';
import {
  CHECK_WEIGHT, PASS, SelfCorrector, acceptClip, aggregateMismatches, allChecksPass, availableLevels, clipScore, guardBeats, keyMoments, mergeAccepted, partVerdicts,
  type SCBeatVerify, type SCCheck,
} from '../../src/humanoid/direct/selfcorrect.js';
import { normalizeScript, scriptToPlan } from '../../src/humanoid/direct/index.js';
import { poseMeta } from '../../src/humanoid/index.js';
import { JOINTS, type BeatDecision, type BeatScript, type BodyPart, type JointName, type SequenceDecision } from '../../src/humanoid/types.js';
import { engineBinding } from '../../src/humanoid/engine-bound.js';

const chk = (id: string, kind: SCCheck['kind'], p: number, part?: BodyPart): SCCheck => ({ id, kind, p, pass: p >= PASS, weight: CHECK_WEIGHT[kind], label: id, ...(part ? { part } : {}) });
const beatV = (beat: number, checks: SCCheck[]): SCBeatVerify => ({ beat, times: [0], checks, score: 0, fingerprint: '' });

describe('mismatch aggregation', () => {
  it('combines part, feature and angle checks per part; a part passing overall is not a mismatch', () => {
    const b = beatV(0, [chk('part_right_arm', 'part', 0.2, 'right_arm'), chk('feat_right_arm', 'feature', 0.1, 'right_arm'), chk('part_left_arm', 'part', 0.4, 'left_arm'), chk('angle_left_arm', 'angle', 1, 'left_arm')]);
    const v = partVerdicts(b);
    expect(v.find((x) => x.part === 'right_arm')!.p).toBeCloseTo((0.2 * 1 + 0.1 * 0.7) / 1.7, 5);
    const m = aggregateMismatches([b]);
    expect(m.map((x) => x.part)).toEqual(['right_arm']); // left arm: 0.4 part check outweighed by a perfect angle check
    expect(m[0].severity).toBeGreaterThan(0.8);
    expect(m[0].evidence).toContain('part_right_arm');
  });
  it('beat-level checks: naturalness only below 0.3, ending below 0.4, feedback / intent below PASS; sorted by severity', () => {
    const m = aggregateMismatches([
      beatV(0, [chk('natural', 'natural', 0.35), chk('ending', 'ending', 0.38), chk('feedback', 'feedback', 0.45)]),
      beatV(1, [chk('natural', 'natural', 0.1), chk('intent', 'intent', 0.2), chk('cycle', 'cycle', 0.05)]),
    ]);
    expect(m.map((x) => `${x.beat}:${x.kind}`)).toEqual(['1:cycle', '1:natural', '1:intent', '0:ending', '0:feedback']);
    expect(m.find((x) => x.kind === 'cycle')!.evidence).toMatch(/BIGGER/);
  });
  it('scores: weighted beat score, clip score blends global checks, allChecksPass', () => {
    const beats = [{ score: 0.8, checks: [chk('a', 'part', 0.8)] }, { score: 0.4, checks: [chk('b', 'part', 0.4)] }];
    expect(clipScore(beats)).toBeCloseTo(0.6);
    expect(clipScore(beats, [{ p: 1, weight: 1 }])).toBeCloseTo(0.75 * 0.6 + 0.25);
    expect(allChecksPass(beats)).toBe(false);
    expect(allChecksPass([beats[0]])).toBe(true);
  });
});

describe('best-version guard', () => {
  it('accepts a changed beat only if its score rises by more than eps; clip guard never accepts a lower score', () => {
    const before = new Map([[0, 0.5], [1, 0.6], [2, 0.7]]);
    const after = new Map([[0, 0.8], [1, 0.61], [2, 0.5]]);
    expect(guardBeats(before, after, [0, 1, 2])).toEqual({ accepted: [0], rejected: [1, 2] });
    expect(acceptClip(0.6, 0.59)).toBe(false);
    expect(acceptClip(0.6, 0.6)).toBe(false);
    expect(acceptClip(0.6, 0.7)).toBe(true);
  });
  it('mergeAccepted keeps unaffected beats identical (same objects) and takes accepted beats from the candidate', () => {
    const mk = (i: number, arm: string): BeatDecision => ({ beatIndex: i, poses: { ...DEFAULT_POSE, right_arm: arm }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 0.9, probabilities: {} });
    const best = { beats: [mk(0, 'rest'), mk(1, 'rest'), mk(2, 'rest')], confidence: 0.9 } as unknown as SequenceDecision;
    const cand = { beats: [mk(0, 'wave'), mk(1, 'point_forward'), mk(2, 'salute')], confidence: 0.9 } as unknown as SequenceDecision;
    const m = mergeAccepted(best, cand, [1]);
    expect(m.beats[0]).toBe(best.beats[0]);
    expect(m.beats[2]).toBe(best.beats[2]);
    expect(m.beats[1].poses.right_arm).toBe('point_forward');
    expect(best.beats[1].poses.right_arm).toBe('rest');
  });
  it('excludes failed levels: repick twice, custom / reference once, cycle only for rhythmic beats', () => {
    const o = { allowReference: true, allowScript: true, allowCycle: true, libraryLeft: 5 };
    expect(availableLevels({ part: 'right_arm', kind: 'part' }, {}, undefined, o)).toEqual(['repick', 'custom', 'reference', 'cycle', 'script', 'keep']);
    expect(availableLevels({ part: 'right_arm', kind: 'part' }, {}, { levels: ['repick', 'repick', 'custom'], tried: [] }, { ...o, rhythmic: 0.2 })).toEqual(['reference', 'script', 'keep']);
    expect(availableLevels({ kind: 'natural' }, {}, undefined, { ...o, allowScript: false, rhythmic: 0.9 })).toEqual(['cycle', 'keep']);
    expect(availableLevels({ kind: 'intent' }, { alternate: { poses: {}, count: 2, periodMs: 900 } }, undefined, o)).toEqual(['reference', 'script', 'keep']);
    expect(availableLevels({ kind: 'cycle' }, { alternate: { poses: {}, count: 2, periodMs: 900 } }, { levels: ['cycle'], tried: [] }, o)).toContain('cycle');
  });
  it('a part the move card staged is not re-posed from the script, and the card cycle is not rebuilt', () => {
    const o = { allowReference: true, allowScript: true, allowCycle: true, libraryLeft: 5 };
    expect(availableLevels({ part: 'legs', kind: 'part' }, {}, undefined, { ...o, cardStaged: true })).toEqual(['script', 'keep']);
    const circ = { alternate: { poses: {}, count: 2, periodMs: 900, circle: { arm: 'right_arm' as const }, fromCard: true } };
    expect(availableLevels({ part: 'right_arm', kind: 'part' }, circ, undefined, o)).toEqual(['script', 'keep']);
    expect(availableLevels({ kind: 'cycle' }, circ, undefined, o)).not.toContain('cycle');
    expect(availableLevels({ part: 'left_arm', kind: 'part' }, circ, undefined, o)).toContain('repick');
  });
});

/** One-hot answers for the angle-bin questions of some parts. */
function oneHot(values: Record<string, string>, prefix = ''): Record<string, { value: string; probability: number }[]> {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [`${prefix}${k}`, [{ value: v, probability: 1 }]]));
}

describe('angle bins -> custom pose', () => {
  const rest = composePose(DEFAULT_POSE).joints;
  it('text questions cover exactly the part parameters, namespaced by phase prefix', () => {
    const qs = textParamQuestions([{ part: 'right_arm', direction: 'raise the right arm straight overhead' }, { part: 'legs', direction: 'stand wide' }], { action: 'cheers', prefix: 'A__' });
    expect(qs.map((q) => q.name)).toEqual([...PART_PARAMS.right_arm, ...PART_PARAMS.legs].map((n) => `A__${n}`));
    expect(qs[0].type === 'choice' && qs[0].instructions).toContain('raise the right arm straight overhead');
    const all = new Set(paramQuestions().map((q) => q.name));
    for (const names of Object.values(PART_PARAMS)) for (const n of names) expect(all.has(n)).toBe(true);
  });
  it('probability-weighted target: "straight overhead" -> the solved arm really points up; joints within limits', () => {
    const t = partTargetFromAnswers('right_arm', oneHot({ right_upper_arm_elevation: 'up_180', right_upper_arm_direction: 'out', right_forearm_elevation: 'up_180', right_forearm_direction: 'out' }));
    expect(t.meanConfidence).toBe(1);
    const j = solvePart('right_arm', t.params, rest);
    for (const [n, e] of Object.entries(j) as [JointName, [number, number, number]][]) expect(withinLimits(n, e, 1e-6)).toBe(true);
    const err = partAngleError(t, measureParams({ ...rest, ...j } as JointPose));
    expect(err.errorDeg).toBeLessThan(8);
    expect(err.score).toBe(1);
    const w = fk({ ...rest, ...j }, { x: 0, y: 0, z: 0, yaw: 0 });
    expect(w.r_wrist[1]).toBeGreaterThan(w.head[1] + 0.3);
  });
  it('mixed distributions blend to a continuous angle; low confidence items are not used by the angle check', () => {
    const t = partTargetFromAnswers('legs', { left_knee_flexion: [{ value: 'straight_0', probability: 0.5 }, { value: 'bent_90', probability: 0.5 }] });
    expect(t.params.leftLeg.kneeFlex).toBeCloseTo(45);
    expect(t.confidence.left_knee_flexion).toBeLessThan(0.6);
    const err = partAngleError(t, measureParams(rest));
    expect(err.items.find((x) => x.name === 'left_knee_flexion')!.confidence).toBeLessThan(1);
    expect(angleScore(10)).toBe(1);
    expect(angleScore(65)).toBe(0);
  });
  it('clamps by JOINT_LIMITS and caps a standing "spread wide" stance (no split)', () => {
    const t = partTargetFromAnswers('legs', oneHot({ left_thigh_outward: 'wide_45', right_thigh_outward: 'wide_45', left_knee_flexion: 'straight_0', right_knee_flexion: 'straight_0' }));
    const j = solvePart('legs', t.params, rest);
    expect(Math.abs(j.l_hip![2])).toBeLessThanOrEqual(STANCE_MAX_OUT + 1e-9);
    for (const [n, e] of Object.entries(j) as [JointName, [number, number, number]][]) {
      const lim = JOINT_LIMITS[n];
      e.forEach((v, k) => { expect(v).toBeGreaterThanOrEqual(lim[k][0]); expect(v).toBeLessThanOrEqual(lim[k][1]); });
    }
  });
  it('self-collision guard: a forearm aimed through the chest is moved out of the body', () => {
    const t = partTargetFromAnswers('left_arm', oneHot({ left_upper_arm_elevation: 'down_0', left_upper_arm_direction: 'forward', left_forearm_elevation: 'level_90', left_forearm_direction: 'in' }));
    const raw = solvePart('left_arm', t.params, rest);
    const guarded = guardArm('left_arm', raw, rest);
    expect(armIntrusion({ ...rest, ...guarded } as JointPose, 'l')).toBeLessThanOrEqual(Math.max(INTRUSION_LIMIT, armIntrusion({ ...rest, ...raw } as JointPose, 'l')));
  });
  it('custom pose names are content hashes (same joints, same name) and stay on their part', () => {
    const a = makeCustomPose('right_arm', { r_shoulder: [10, 20, 30], r_elbow: [-40, 0, 0], l_hip: [1, 2, 3] }, 'Raise it!');
    const b = makeCustomPose('right_arm', { r_shoulder: [10, 20, 30], r_elbow: [-40, 0, 0] }, 'Raise it!');
    expect(a.name).toBe(b.name);
    expect(a.name).toMatch(/^c_raise_it_[0-9a-f]{8}$/);
    expect(Object.keys(a.joints)).toEqual(['r_shoulder', 'r_elbow']);
  });
});

describe('pose-pair cycles', () => {
  const A = composePose(DEFAULT_POSE).joints;
  const B = composePose({ ...DEFAULT_POSE, legs: 'step_left_forward', right_arm: 'point_forward' }).joints;
  it('count x (pass, B, pass, A) keys, increasing, ending exactly on A at count x period', () => {
    const f = alternateFrames(A, B, { poses: { legs: 'x' }, count: 3, periodMs: 900, bounce: 8 });
    expect(f).toHaveLength(12);
    expect(f.map((x) => x.phase)).toEqual(Array(3).fill(['pass', 'B', 'pass', 'A']).flat());
    for (let i = 1; i < f.length; i++) expect(f[i].tMs).toBeGreaterThan(f[i - 1].tMs);
    expect(f[f.length - 1].tMs).toBe(2700);
    expect(f[f.length - 1].joints).toBe(A);
    expect(f[1].joints).toBe(B);
    expect(alternateBTimes({ poses: {}, count: 3, periodMs: 900 })).toEqual([450, 1350, 2250]);
  });
  it('the bounce bends both knees on the pass and keeps the feet flat and planted', () => {
    const j = withBounce(A, 12);
    // leg IK: the pelvis drops until the knees bend ~12 deg more, the ankles stay where they were, the feet stay flat
    expect(j.l_knee[0]).toBeGreaterThan(A.l_knee[0] + 9);
    expect(j.r_knee[0]).toBeGreaterThan(A.r_knee[0] + 9);
    const a = fkFull(A, { x: 0, y: 0, z: 0, yaw: 0 }), b = fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 });
    for (const s of ['l', 'r'] as const) {
      const pa = a.pos[`${s}_ankle`], pb = b.pos[`${s}_ankle`];
      // relative to the pelvis drop, the ankles keep their place (the root re-grounds the whole body)
      expect(Math.abs(pb.x - pa.x)).toBeLessThan(0.01);
      expect(Math.abs(pb.z - pa.z)).toBeLessThan(0.01);
    }
    expect(jointViolations(j, 0.5)).toEqual([]);
  });
  it('normalizes count / period / bounce and caps the total time', () => {
    const s = normalizeAlternate({ poses: {}, count: 50, periodMs: 100, bounce: 99 });
    expect(s.periodMs).toBe(300);
    expect(s.count).toBe(8);
    expect(s.bounce).toBe(25);
    const long = normalizeAlternate({ poses: {}, count: 8, periodMs: 2400 });
    expect(long.count * long.periodMs).toBeLessThanOrEqual(ALT_MAX_TOTAL_MS);
  });
});

describe('overhead circle (lasso)', () => {
  const A = composePose(DEFAULT_POSE).joints;
  const B = composePose({ ...DEFAULT_POSE, legs: 'step_left_forward' }).joints;
  const head = (j: JointPose) => fk(j, { x: 0, y: 0, z: 0, yaw: 0 }).head;
  it('is a visible loop over the head carried by shoulder + elbow + forearm (hand-path radius 15-23 cm), all feasible', () => {
    const span: Record<string, number> = {};
    for (const size of ['small', 'medium', 'big'] as const) {
      const wrists: [number, number][] = [];
      const twist: number[] = [], elbow: number[] = [];
      for (let k = 0; k < 16; k++) {
        const j = { ...A, ...overheadCircleArm('right_arm', k / 16, size) } as JointPose;
        const w = fk(j, { x: 0, y: 0, z: 0, yaw: 0 });
        expect(w.r_wrist[1] - head(j)[1], `${size} ${k}`).toBeGreaterThan(0.25); // over the head top (0.2 above the head joint)
        // the forearm never hangs below horizontal, the elbow bends 30-75 deg
        const fa = [w.r_wrist[0] - w.r_elbow[0], w.r_wrist[1] - w.r_elbow[1], w.r_wrist[2] - w.r_elbow[2]];
        expect(Math.acos(fa[1] / Math.hypot(...fa)) * 180 / Math.PI, `${size} ${k}`).toBeLessThan(60);
        elbow.push(-j.r_elbow[0]);
        twist.push(decomposeJoint('r_shoulder', j.r_shoulder)!.twist);
        expect(armIntrusion(j, 'r')).toBeLessThanOrEqual(0);
        expect(jointViolations(j, 0.5), `${size} ${k}`).toEqual([]);
        if (k) expect(pathFeasible({ ...A, ...overheadCircleArm('right_arm', (k - 1) / 16, size) } as JointPose, j).ok).toBe(true);
        wrists.push([w.r_wrist[0], w.r_wrist[2]]);
      }
      // several joints carry it: the elbow flexes and extends round the loop, the upper arm twists only within range
      // (never the 360-deg humeral twist of the first lasso)
      expect(Math.max(...elbow) - Math.min(...elbow)).toBeGreaterThan(10);
      expect(Math.min(...elbow)).toBeGreaterThan(30);
      expect(Math.max(...elbow)).toBeLessThan(75);
      expect(Math.max(...twist) - Math.min(...twist)).toBeLessThan(100);
      // a loop: the hand goes round (both axes), 0.3-0.5 m across
      const xs = wrists.map((p) => p[0]), zs = wrists.map((p) => p[1]);
      span[size] = Math.max(...xs) - Math.min(...xs);
      expect(span[size]).toBeGreaterThan(0.28);
      expect(span[size]).toBeLessThan(0.5);
      expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(0.28);
    }
    expect(span.small).toBeLessThan(span.medium);
    expect(span.medium).toBeLessThan(span.big);
    // the left arm is the mirror
    const l = overheadCircleArm('left_arm', 0.3), r = overheadCircleArm('right_arm', 0.3);
    expect(l.l_elbow).toEqual(r.r_elbow);
  });
  it('circleFrames: CIRCLE_STEPS keys per loop, the body alternates A -> B -> A, the arm circles, ends exactly on A at phase 0', () => {
    const spec = normalizeAlternate({ poses: { legs: 'x', right_arm: 'y' }, count: 2, periodMs: 900, bounce: 10, circle: { arm: 'right_arm' } });
    expect(spec.poses).toEqual({ legs: 'x' }); // the circling arm does not also alternate
    expect(spec.circle).toEqual({ arm: 'right_arm', size: 'medium' });
    const f = circleFrames(A, B, spec);
    expect(f).toHaveLength(2 * CIRCLE_STEPS);
    expect(f[f.length - 1].tMs).toBe(1800);
    expect(f.filter((x) => x.phase === 'B').map((x) => x.tMs)).toEqual([450, 1350]);
    expect(alternateKeysToB(spec)).toBe(CIRCLE_STEPS / 2);
    const last = f[f.length - 1].joints;
    expect(last.l_hip).toEqual(A.l_hip);
    expect(last.r_shoulder).toEqual(overheadCircleArm('right_arm', 0).r_shoulder);
    expect(f[CIRCLE_STEPS / 2 - 1].joints.l_hip[0]).toBeCloseTo(B.l_hip[0], 0);
    // the arm keeps moving: consecutive keys differ
    for (let i = 1; i < f.length; i++) expect(f[i].joints.r_shoulder).not.toEqual(f[i - 1].joints.r_shoulder);
  });
  it('compiles: a beat with a circle holds the arm overhead through the alternation', () => {
    const d = decision([{ ...beatD(0, { right_arm: 'raise_overhead', legs: 'stand_wide' }), alternate: { poses: { legs: 'stand' }, count: 3, periodMs: 900, bounce: 8, circle: { arm: 'right_arm' } } }]);
    const clip = compileClip(d);
    const cyc = (clip.keys as CompiledClip['keys']).filter((k) => k.role === 'cycle');
    expect(cyc.length).toBe(3 * CIRCLE_STEPS);
    for (const k of cyc) {
      const w = fk(k.joints as JointPose, { x: 0, y: 0, z: 0, yaw: 0 });
      expect(w.r_wrist[1]).toBeGreaterThan(w.head[1]);
    }
  });
});

// ---------------- engine hooks ----------------
const HOLD = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };
const beatRaw = (o: Omit<Partial<BeatScript>, 'body'> & { body?: Partial<BeatScript['body']> }) => ({
  action: 'stands', intent: 'test', emotion: null, startS: 0, endS: 1, holdS: 0.6, lead: 'head', dominantHand: 'none', anticipation: 'none', accent: 'soft',
  gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: false, ...o, body: { ...HOLD, ...(o.body ?? {}) },
});
const PROMPT = 'wave, then raise the right arm overhead';
const SCRIPT = normalizeScript({
  character: { emotion: 'happy', energy: 0.6, style: 'adult' },
  beats: [
    beatRaw({ action: 'puts the left hand on the hip', startS: 0, endS: 0.8, holdS: 0.5, body: { left_arm: 'put the left hand on the hip' } }),
    beatRaw({ action: 'raises the right arm overhead', startS: 1.3, endS: 2.2, holdS: 0.8, body: { right_arm: 'raise the right arm straight overhead' } }),
  ],
}, PROMPT);
const beatD = (i: number, poses: Partial<Record<BodyPart, string>>): BeatDecision => ({ beatIndex: i, poses: { ...DEFAULT_POSE, ...poses }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 0.9, probabilities: {} });
function decision(beats: BeatDecision[]): SequenceDecision {
  const plan = scriptToPlan(SCRIPT, PROMPT, { latencyMs: 0, costUsd: 0 });
  return { prompt: PROMPT, plan, beats, source: 'decisions_api', confidence: 0.9, latencyMs: 0 };
}

describe('engine hooks (inactive without the new fields)', () => {
  it('library lookups and compiled clips are unchanged by registered custom poses', () => {
    const d = decision([beatD(0, { left_arm: 'hand_on_hip' }), beatD(1, { right_arm: 'point_forward' })]);
    const before = JSON.stringify(compileClip(d));
    expect(getPose('right_arm', 'c_never_registered_00000000')).toBeUndefined();
    registerCustomPose(makeCustomPose('right_arm', { r_shoulder: [0, 0, -170], r_elbow: [0, 0, 0] }, 'unrelated'));
    expect(JSON.stringify(compileClip(d))).toBe(before);
    expect(getPose('right_arm', 'point_forward')).toBe(getPose('right_arm', 'point_forward'));
  });
  it('customPoses: the beat key uses the custom joints; the other arm gets them mirrored', () => {
    const cp = makeCustomPose('right_arm', { r_shoulder: [-20, 10, -150], r_elbow: [-30, 0, 0], r_wrist: [0, 0, 0] }, 'overhead');
    const d = decision([beatD(0, {}), { ...beatD(1, { right_arm: cp.name }), customPoses: [cp] }]);
    const clip = compileClip(d) as CompiledClip;
    const k = clip.keys.find((x) => x.beatIndex === 1 && x.kind === 'pose' && !x.role)!;
    expect(k.joints.r_shoulder).toEqual([-20, 10, -150]);
    expect(k.joints.r_elbow).toEqual([-30, 0, 0]);
    expect(getPose('left_arm', cp.name)!.joints.l_shoulder).toEqual([-20, -10, 150]);
  });
  it('alternate: 4 cycle keys per cycle during the hold, alternating to pose B and back', () => {
    const d = decision([beatD(0, {}), { ...beatD(1, { right_arm: 'raise_overhead' }), alternate: { poses: { right_arm: 'arm_out_side', legs: 'step_left_forward' }, count: 3, periodMs: 800, bounce: 8 } }]);
    const clip = compileClip(d) as CompiledClip;
    const cyc = clip.keys.filter((x) => x.beatIndex === 1 && x.role === 'cycle');
    expect(cyc).toHaveLength(12);
    const B = composePose({ ...DEFAULT_POSE, right_arm: 'arm_out_side', legs: 'step_left_forward' }).joints;
    expect(cyc[1].joints.r_shoulder).toEqual(B.r_shoulder);
    expect(cyc[3].joints.r_shoulder).toEqual(composePose({ ...DEFAULT_POSE, right_arm: 'raise_overhead' }).joints.r_shoulder);
    // key moments: the key pose, then the first B phase
    const m = keyMoments(clip, d.beats).get(1)!;
    expect(m).toHaveLength(2);
    expect(m[1]).toBe(cyc[1].tMs);
  });
});

// ---------------- the loop on a fake transport ----------------
/** Frames encode the right wrist height vs the head (the "image" the fake verifier reads). */
async function fakeFrames(clip: { durationMs: number } & Parameters<typeof sampleClip>[0], times: number[]): Promise<Buffer[]> {
  return times.map((t) => {
    const s = sampleClip(clip, t);
    const w = fk(s.joints, s.root);
    return Buffer.from(JSON.stringify({ up: w.r_wrist[1] > w.head[1] + 0.1 }));
  });
}
function fakeDecisions(o: { fix?: 'repick' } = {}) {
  const log: string[] = [];
  let fixCalls = 0;
  const fn = async (req: DecisionsRequest): Promise<DecisionsResult> => {
    const img = req.images?.[0]?.data;
    const up = img ? (JSON.parse(Buffer.from(img as Buffer).toString()) as { up: boolean }).up : false;
    const answers: DecisionAnswer[] = (req.questions as DecisionQuestion[]).map((q) => {
      if (q.type === 'predicate') {
        const p = /right_arm|intent/.test(q.name) && /raise|overhead|right/.test(q.instructions) ? (up ? 0.92 : 0.08) : q.name === 'rhythmic' ? 0.1 : 0.85;
        return { type: 'predicate', name: q.name, probability: p };
      }
      const values = q.type === 'choice' ? q.choices.map((c) => c.value) : [];
      let v = values[0];
      if (/^fix_/.test(q.name)) { v = o.fix && values.includes(o.fix) ? o.fix : fixCalls++ === 0 ? 'repick' : values.includes('custom') ? 'custom' : values[0]; log.push(`fix:${v}`); }
      else if (/__right_arm$/.test(q.name)) { v = values.includes('arm_out_side') ? 'arm_out_side' : values[0]; log.push(`repick:${v}`); }
      else if (/^right_(upper_arm|forearm)_elevation$/.test(q.name)) v = 'up_180';
      else if (/_direction$/.test(q.name)) v = 'out';
      else v = values.find((x) => /_0$|^none|^level|^center|^upright|^straight/.test(x)) ?? values[0];
      return { type: 'choice', name: q.name, choice: v, confidence: 0.9, probabilities: values.map((x) => ({ value: x, probability: x === v ? 0.9 : 0.1 / Math.max(1, values.length - 1) })) };
    });
    return { model: 'fake', answers, byName: Object.fromEntries(answers.map((a) => [a.name, a])), usage: { input_tokens: 100 }, latencyMs: 1, costUsd: 0.00001, attempts: 1, raw: {} };
  };
  return { fn: fn as never, log };
}

describe('SelfCorrector loop (fake Decisions API + fake frames)', () => {
  it('rejects a failed re-pick, escalates to a custom pose, keeps the untouched beat identical, never lowers the score', async () => {
    const fake = fakeDecisions();
    const sc = new SelfCorrector({ callFn: fake.fn, frames: (clip, times) => fakeFrames(clip, times), poses: poseMeta().map(({ name, part, description }) => ({ name, part, description })) });
    const input = decision([beatD(0, { left_arm: 'hand_on_hip' }), beatD(1, { right_arm: 'reach_forward' })]);
    const r = await sc.run(input, { rounds: 3, sideView: false, allowScript: false, allowReference: false, realismGuard: false });
    const rep = r.report;
    expect(fake.log[0]).toBe('fix:repick');
    expect(fake.log).toContain('repick:arm_out_side');
    const c1 = rep.rounds[1].corrections.find((c) => c.level === 'repick')!;
    expect(c1.to).toBe('arm_out_side');
    expect(c1.accepted).toBe(false);
    const custom = rep.rounds.flatMap((x) => x.corrections).find((c) => c.level === 'custom')!;
    expect(custom.accepted).toBe(true);
    expect(r.decision.beats[1].poses.right_arm).toMatch(/^c_/);
    expect(r.decision.beats[1].customPoses?.[0].source).toBe('custom');
    expect(JSON.stringify(r.decision.beats[0])).toBe(JSON.stringify(input.beats[0]));
    expect(rep.finalScore).toBeGreaterThan(rep.initialScore);
    for (let i = 1; i < rep.rounds.length; i++) if (rep.rounds[i].accepted === 'none') expect(rep.rounds[i].score).toBeLessThanOrEqual(rep.rounds[i - 1].score + 0.02);
    expect(rep.acceptedLevels.custom).toBe(1);
    // the returned clip renders the arm overhead
    const [frame] = await fakeFrames(r.clip as never, [keyMoments(r.clip, r.decision.beats).get(1)![0]]);
    expect(JSON.parse(frame.toString()).up).toBe(true);
    // unchanged beats are not re-verified (fingerprints reused)
    expect(rep.rounds.slice(1).some((x) => x.beats.find((b) => b.beat === 0)?.reused)).toBe(true);
    expect(JOINTS.length).toBe(17);
  });
  it('engine-bound guard: a contact library pick (hand_on_hip) is never replaced by a custom pose; protectEngine: false restores it', async () => {
    const poses = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
    const input = decision([beatD(0, { left_arm: 'hand_on_hip' }), beatD(1, { right_arm: 'hand_on_hip' })]);
    const opts = { rounds: 3, sideView: false, allowScript: false, allowReference: false, realismGuard: false as const };
    const on = await new SelfCorrector({ callFn: fakeDecisions().fn, frames: (clip, times) => fakeFrames(clip, times), poses }).run(input, opts);
    const onCorr = on.report.rounds.flatMap((x) => x.corrections);
    expect(onCorr.some((c) => c.level === 'custom' && c.beat === 1)).toBe(false);
    expect(on.decision.beats[1].poses.right_arm).not.toMatch(/^c_/);
    const off = await new SelfCorrector({ callFn: fakeDecisions().fn, frames: (clip, times) => fakeFrames(clip, times), poses }).run(input, { ...opts, protectEngine: false });
    expect(off.report.rounds.flatMap((x) => x.corrections).some((c) => c.level === 'custom' && c.beat === 1)).toBe(true);
  });
  it('engine-bound guard: a re-pick of a bound pick offers only poses of the same kind (a contact stays a contact)', async () => {
    const poses = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
    const input = decision([beatD(0, { left_arm: 'hand_on_hip' }), beatD(1, { right_arm: 'hand_on_hip' })]);
    const opts = { rounds: 3, sideView: false, allowScript: false, allowReference: false, realismGuard: false as const };
    const offered = (fn: ReturnType<typeof fakeDecisions>['fn']) => {
      const seen: string[][] = [];
      const wrapped = async (req: DecisionsRequest) => {
        for (const q of req.questions as DecisionQuestion[]) if (q.type === 'choice' && /^b1__right_arm$/.test(q.name)) seen.push(q.choices.map((c) => c.value));
        return (fn as unknown as (r: DecisionsRequest) => Promise<DecisionsResult>)(req);
      };
      return { seen, fn: wrapped as never };
    };
    const on = offered(fakeDecisions().fn);
    await new SelfCorrector({ callFn: on.fn, frames: (clip, times) => fakeFrames(clip, times), poses }).run(input, opts);
    expect(on.seen.length).toBeGreaterThan(0);
    for (const choices of on.seen) for (const v of choices) expect(engineBinding({ poses: { right_arm: v } } as never, 'right_arm')).toBe('contact');
    const off = offered(fakeDecisions().fn);
    await new SelfCorrector({ callFn: off.fn, frames: (clip, times) => fakeFrames(clip, times), poses }).run(input, { ...opts, protectEngine: false });
    expect(off.seen.flat().some((v) => engineBinding({ poses: { right_arm: v } } as never, 'right_arm') !== 'contact')).toBe(true);
  });
  it('a touch the beat names outright ("blows a kiss" -> hand_to_mouth) is not re-picked to another contact', async () => {
    const poses = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
    const opts = { rounds: 3, sideView: false, allowScript: false, allowReference: false, realismGuard: false as const };
    const named = decision([beatD(0, { left_arm: 'hand_on_hip' }), beatD(1, { right_arm: 'hand_to_mouth' })]);
    named.plan = { ...named.plan, beats: named.plan.beats.map((b) => (b.index === 1 ? { ...b, phrase: 'blows a kiss toward the viewer' } : b)) };
    if (named.plan.script) named.plan.script = { ...named.plan.script, beats: named.plan.script.beats.map((b, i) => (i === 1 ? { ...b, action: 'blows a kiss toward the viewer' } : b)) };
    const r = await new SelfCorrector({ callFn: fakeDecisions().fn, frames: (clip, times) => fakeFrames(clip, times), poses }).run(named, opts);
    expect(r.report.rounds.flatMap((x) => x.corrections).filter((c) => c.level === 'repick' && c.beat === 1 && c.to !== 'failed')).toEqual([]);
    expect(r.decision.beats[1].poses.right_arm).toBe('hand_to_mouth');
    // the same pick under an unrelated beat is still re-picked
    const plain = await new SelfCorrector({ callFn: fakeDecisions().fn, frames: (clip, times) => fakeFrames(clip, times), poses }).run(decision([beatD(0, { left_arm: 'hand_on_hip' }), beatD(1, { right_arm: 'hand_to_mouth' })]), opts);
    expect(plain.report.rounds.flatMap((x) => x.corrections).some((c) => c.level === 'repick' && c.beat === 1 && c.to !== 'failed')).toBe(true);
  });
  it('a re-pick never asks the Decisions API a one-choice question (the API rejects choices.length < 2)', async () => {
    const poses = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
    // an aimed pick re-picks within its kind (point_forward / point_side / point_back): once a re-pick has failed,
    // a single candidate is left, which must be taken without a question
    const input = decision([beatD(0, { left_arm: 'hand_on_hip' }), beatD(1, { right_arm: 'point_forward' })]);
    const base = fakeDecisions().fn as unknown as (r: DecisionsRequest) => Promise<DecisionsResult>;
    const short: string[] = [];
    const fn = async (req: DecisionsRequest) => {
      for (const q of req.questions as DecisionQuestion[]) if (q.type === 'choice' && q.choices.length < 2) short.push(q.name);
      return base(req);
    };
    const r = await new SelfCorrector({ callFn: fn as never, frames: (clip, times) => fakeFrames(clip, times), poses }).run(input, { rounds: 3, sideView: false, allowScript: false, allowReference: false, realismGuard: false });
    expect(short).toEqual([]);
    expect(r.report.rounds.flatMap((x) => x.corrections).filter((c) => c.level === 'repick').length).toBeGreaterThan(1);
  });
});

describe('fast loop (SelfCorrectOptions.fast, HUMANOID_SC_FAST)', () => {
  const poses = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
  const opts = { rounds: 3, sideView: false, allowScript: false, allowReference: false };
  // both beats direct the right arm overhead (a right-arm mismatch on each beat)
  const P2 = 'raise the right arm overhead twice';
  const S2 = normalizeScript({
    character: { emotion: 'happy', energy: 0.6, style: 'adult' },
    beats: [
      beatRaw({ action: 'raises the right arm overhead', startS: 0, endS: 0.8, holdS: 0.6, body: { right_arm: 'raise the right arm straight overhead' } }),
      beatRaw({ action: 'raises the right arm overhead again', startS: 1.6, endS: 2.4, holdS: 0.8, body: { right_arm: 'raise the right arm straight overhead' } }),
    ],
  }, P2);
  const twice = (beats: BeatDecision[]): SequenceDecision => ({ prompt: P2, plan: scriptToPlan(S2, P2, { latencyMs: 0, costUsd: 0 }), beats, source: 'decisions_api', confidence: 0.9, latencyMs: 0 });
  const norm = (r: Awaited<ReturnType<SelfCorrector['run']>>) => ({
    decision: JSON.stringify(r.decision.beats),
    rounds: r.report.rounds.map((x) => ({ n: x.n, score: x.score.toFixed(4), accepted: x.accepted, corrections: x.corrections.map((c) => `${c.beat}:${c.part}:${c.level}:${c.to}:${c.accepted}`).sort() })),
    final: r.report.finalScore.toFixed(4), stop: r.report.stopReason,
  });
  it('gives the same rounds, corrections and decision as the serial loop (with the realism guard on and off)', async () => {
    for (const realismGuard of [false as const, undefined]) {
      for (const input of [decision([beatD(0, { left_arm: 'hand_on_hip' }), beatD(1, { right_arm: 'reach_forward' })]), twice([beatD(0, { right_arm: 'reach_forward' }), beatD(1, { right_arm: 'arm_out_side' })])]) {
        const serial = await new SelfCorrector({ callFn: fakeDecisions().fn, frames: (clip, times) => fakeFrames(clip, times), poses }).run(input, { ...opts, realismGuard, fast: false });
        const fast = await new SelfCorrector({ callFn: fakeDecisions().fn, frames: (clip, times) => fakeFrames(clip, times), poses }).run(input, { ...opts, realismGuard, fast: true, stopAfterKept: false });
        expect(norm(fast)).toEqual(norm(serial));
      }
    }
  });
  it('without feedback a round whose corrections were kept is the last one; with feedback (or fast: false) the rounds go on', async () => {
    const input = twice([beatD(0, { right_arm: 'reach_forward' }), beatD(1, { right_arm: 'arm_out_side' })]);
    const go = (o: Record<string, unknown>) => new SelfCorrector({ callFn: fakeDecisions().fn, frames: (clip, times) => fakeFrames(clip, times), poses }).run(input, { ...opts, realismGuard: false, ...o });
    const full = await go({ fast: false });
    const kept = full.report.rounds.findIndex((x) => x.n > 0 && (x.accepted === 'all' || x.accepted === 'partial'));
    expect(kept).toBeGreaterThan(0);
    expect(full.report.rounds.length - 1).toBeGreaterThan(kept);
    const fast = await go({ fast: true });
    expect(fast.report.rounds.length - 1).toBe(kept);
    expect(fast.report.stopReason).toBe(`round ${kept} kept corrections (fast loop: no further round)`);
    expect((await go({ fast: true, stopAfterKept: false })).report.rounds.length).toBe(full.report.rounds.length);
  });
  it('runs the corrections of different beats at the same time, and captures the frames while the target angles are asked', async () => {
    const run = async (fast: boolean) => {
      const base = fakeDecisions({ fix: 'repick' }).fn as unknown as (r: DecisionsRequest) => Promise<DecisionsResult>;
      let inFlight = 0, maxRepick = 0, targetsPending = 0, framesDuringTargets = 0;
      const fn = async (req: DecisionsRequest) => {
        const qs = req.questions as DecisionQuestion[];
        const repick = qs.some((q) => /^b\d+__right_arm$/.test(q.name));
        const target = !req.images?.length && qs.some((q) => /_elevation$/.test(q.name)) && !qs.some((q) => /^A__/.test(q.name));
        if (repick) { inFlight++; maxRepick = Math.max(maxRepick, inFlight); }
        if (target) targetsPending++;
        await new Promise((res) => setTimeout(res, 20));
        if (repick) inFlight--;
        if (target) targetsPending--;
        return base(req);
      };
      const frames = (clip: Parameters<typeof fakeFrames>[0], times: number[]) => { if (targetsPending) framesDuringTargets++; return fakeFrames(clip, times); };
      const input = twice([beatD(0, { right_arm: 'reach_forward' }), beatD(1, { right_arm: 'reach_forward' })]);
      const r = await new SelfCorrector({ callFn: fn as never, frames: frames as never, poses }).run(input, { ...opts, realismGuard: false, fast });
      return { maxRepick, framesDuringTargets, repicks: r.report.rounds.flatMap((x) => x.corrections).filter((c) => c.level === 'repick').length };
    };
    const serial = await run(false), fast = await run(true);
    expect(serial.repicks).toBeGreaterThanOrEqual(2);
    expect(fast.repicks).toBe(serial.repicks);
    expect(serial.maxRepick).toBe(1);
    expect(fast.maxRepick).toBe(2);
    expect(serial.framesDuringTargets).toBe(0);
    expect(fast.framesDuringTargets).toBeGreaterThan(0);
  });
  it('checks the merged candidate once: the best version\'s hard fails are computed once per version', async () => {
    const count = async (fast: boolean) => {
      const sc = new SelfCorrector({ callFn: fakeDecisions().fn, frames: (clip, times) => fakeFrames(clip, times), poses });
      let n = 0;
      const orig = sc.hardFails.bind(sc);
      // (a cached call that misses runs the check through an uncached call: only those are counted)
      sc.hardFails = (clip, d, cache) => { if (!cache) n++; return orig(clip, d, cache); };
      await sc.run(twice([beatD(0, { right_arm: 'reach_forward' }), beatD(1, { right_arm: 'reach_forward' })]), { ...opts, realismGuard: false, fast });
      return n;
    };
    const serial = await count(false), fast = await count(true);
    expect(fast).toBeLessThan(serial);
  });
});

describe('wiring: request parsing and the dashboard summary', async () => {
  const { parseSelfCorrect } = await import('../../src/server/humanoid-logic.js');
  const fb = await import('../../src/app/humanoid/feedback.js');
  it('parseSelfCorrect: off unless asked; rounds clamped', () => {
    expect(parseSelfCorrect(undefined)).toBeUndefined();
    expect(parseSelfCorrect(false)).toBeUndefined();
    expect(parseSelfCorrect(true)).toEqual({ rounds: 3, allowReference: false });
    expect(parseSelfCorrect({ rounds: 99, allowReference: true })).toEqual({ rounds: 5, allowReference: true });
  });
  it('toggle persists; headline, progression and level counts summarise a report', () => {
    const store = new Map<string, string>();
    const st = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(fb.loadSelfCorrect(st)).toBe(fb.SELF_CORRECT_DEFAULT_ON);
    fb.saveSelfCorrect(st, false);
    expect(fb.loadSelfCorrect(st)).toBe(false);
    const r = {
      initialScore: 0.5, finalScore: 0.7, converged: false, latencyMs: 12000, costUsd: 0.04, stopReason: '2 rounds',
      checks: { before: { pass: 3, total: 10 }, after: { pass: 7, total: 10 } },
      levels: { repick: 1, custom: 1, reference: 0, cycle: 0, script: 0, keep: 0 }, acceptedLevels: { repick: 0, custom: 1, reference: 0, cycle: 0, script: 0, keep: 0 },
      rounds: [{ n: 0, score: 0.5, accepted: 'initial' }, { n: 1, score: 0.48, accepted: 'none' }, { n: 2, score: 0.7, accepted: 'all' }],
    } as never;
    expect(fb.selfCorrectHeadline(r)).toBe('0.50 → 0.70 · 1 of 2 rounds kept · checks 3/10 → 7/10 · 12.0 s · $0.040');
    expect(fb.scoreProgression(r).map((x) => x.mark)).toEqual(['•', '✗', '✓']);
    expect(fb.levelCounts(r)).toEqual([{ level: 'repick', tried: 1, kept: 0 }, { level: 'custom', tried: 1, kept: 1 }]);
  });
});

describe('real-motion fallback (docs/defaults.md)', () => {
  it('flags segment beats whose verify fails intent or scores low; pose beats never', async () => {
    const { weakSegmentBeats, SEGMENT_FALLBACK_BELOW } = await import('../../src/humanoid/direct/selfcorrect.js');
    const seg = { id: 's', clip: 'c', label: 'kick', style: 'normal', description: '', source: 'cmu', license: '', p: 1, speed: 1, mirror: false, parts: 'whole_body', amplitude: 1, fps: 30, frames: [] };
    const d = { beats: [{ beatIndex: 0, segment: seg }, { beatIndex: 1, segment: seg }, { beatIndex: 2 }, { beatIndex: 3, segment: seg }] } as never;
    const chk = (kind: string, pass: boolean) => ({ id: kind, kind, label: kind, p: pass ? 0.9 : 0.1, pass, weight: 1 });
    const v = (beat: number, score: number, checks: unknown[]) => ({ beat, times: [], checks, score, fingerprint: '' });
    const beats = [v(0, 0.8, [chk('intent', false)]), v(1, SEGMENT_FALLBACK_BELOW - 0.1, [chk('intent', true)]), v(2, 0.1, [chk('intent', false)]), v(3, 0.9, [chk('intent', true)])] as never;
    expect(weakSegmentBeats(d, beats)).toEqual([0, 1]);
  });
});
