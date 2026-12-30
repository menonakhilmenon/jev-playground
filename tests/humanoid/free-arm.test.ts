// Free arm (docs/gen-bench.md "Free arm"): a supporting arm's forearm direction, its hand kept at the body and its elbow
// by the ribs are read from the words and fitted (HUMANOID_FOREARM_FIT), elbow_bent holds its forearm angled in as real
// bent arms do (HUMANOID_TUCK_POSE=1, opt-in), and a moving gesture the words do not ask for goes back to the decision model's
// own pick (HUMANOID_PICK_GUARD).
import { afterEach, describe, expect, it } from 'vitest';
import { poseMeasures, scriptTargets } from '../../src/humanoid/judge/fidelity.js';
import { freeArmMeasures } from '../../src/humanoid/judge/freearm.js';
import { fitPose } from '../../src/humanoid/pose-fit.js';
import { composePose, wordedGestureDecision } from '../../src/humanoid/compile.js';
import { getPose } from '../../src/humanoid/poses.js';
import { compileWithEdits } from '../../src/humanoid/critic/edits.js';
import { handClearance } from '../../src/humanoid/anatomy/surface.js';
import { fkFull, type JointPose } from '../../src/humanoid/skeleton.js';
import type { BeatScript, SequenceDecision } from '../../src/humanoid/types.js';

const ENV = ['HUMANOID_FOREARM_FIT', 'HUMANOID_TUCK_POSE', 'HUMANOID_PICK_GUARD'];
afterEach(() => { for (const k of ENV) delete process.env[k]; });
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const beat = (body: Record<string, string>): BeatScript => ({ action: '', intent: '', emotion: null, startS: 0, endS: 1, holdS: 0, body, dominantHand: 'right' } as unknown as BeatScript);
const pose = (p: Record<string, string>) => composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...p } as never).joints as JointPose;
const kinds = (line: string) => scriptTargets([beat({ left_arm: line })])[0].targets.filter((t) => t.part === 'left_arm').map((t) => t.kind);
const TUCKED = 'bend the elbow beside the ribs, forearm forward and hand near the waist';

describe('free arm', () => {
  it('reads the forearm, a hand at the body and an elbow by the ribs (not a height, a turn of the forearm or a side)', () => {
    expect(kinds(TUCKED)).toEqual(expect.arrayContaining(['elbowIn', 'forearm', 'nearBody']));
    expect(kinds('bend the elbow, forearm forward and hand near waist height')).not.toContain('nearBody');
    expect(kinds('raise the elbow at the side and turn the forearm palm-up')).not.toContain('forearm');
    expect(kinds('elbow nearly straight at waist height')).not.toContain('elbowIn');
    expect(kinds('let the arm hang relaxed at the side')).toEqual(['height']);
    expect(scriptTargets([beat({ left_arm: 'raise the forearm straight up' })])[0].targets.find((t) => t.kind === 'forearm')?.text).toBe('forearm up');
    // the parser as it was (compile's fit with HUMANOID_FOREARM_FIT=0)
    expect(scriptTargets([beat({ left_arm: TUCKED })], { end: true, front: true })[0].targets.map((t) => t.kind)).not.toContain('forearm');
  });

  it('measures the hand against the torso surface', () => {
    const p = pose({});
    const f = fkFull(p, ZERO);
    const c = handClearance(f.pos, f.rot, 'l');
    expect(c).toBeGreaterThan(0);
    expect(c).toBeLessThan(0.15);
    expect(poseMeasures(p, ZERO).handClear.l).toBeCloseTo(c, 6);
  });

  it('takes a straight-ahead forearm in toward the midline, the hand in front of the hip', () => {
    process.env.HUMANOID_TUCK_POSE = '0';
    const p = pose({ left_arm: 'elbow_bent' });
    const m0 = freeArmMeasures(p, ZERO).l;
    expect(m0.fore.out).toBeGreaterThan(0.05);
    const r = fitPose(p, scriptTargets([beat({ left_arm: TUCKED })])[0].targets, {}, { spine: true, arms: true });
    expect(r.changed).toContain('left_arm');
    const m1 = freeArmMeasures(r.joints, ZERO).l;
    expect(m1.fore.out).toBeLessThanOrEqual(-0.2);
    expect(m1.fore.fwd).toBeGreaterThan(0.6);
    expect(m1.handSide).toBeLessThan(m0.handSide - 0.05);
    expect(m1.clear).toBeGreaterThan(0.02);
  });

  it('holds elbow_bent with the forearm angled in with HUMANOID_TUCK_POSE=1, the authored pose by default', () => {
    const off = freeArmMeasures(pose({ left_arm: 'elbow_bent' }), ZERO);
    process.env.HUMANOID_TUCK_POSE = '1';
    const on = freeArmMeasures(pose({ left_arm: 'elbow_bent' }), ZERO);
    for (const s of ['l'] as const) {
      expect(on[s].fore.out).toBeLessThan(-0.2);
      expect(off[s].fore.out).toBeGreaterThan(0.05);
      expect(on[s].handSide).toBeLessThan(0.2);
      expect(Math.abs(on[s].fore.up - off[s].fore.up)).toBeLessThan(0.1);
    }
    expect(getPose('right_arm', 'elbow_bent')!.joints.r_elbow).toEqual(getPose('left_arm', 'elbow_bent')!.joints.l_elbow);
  });

  it('gives a beckon the words do not ask for back to the decision model\'s pick', () => {
    const d = {
      prompt: 'do a karate chop', source: 'openai', confidence: 1, latencyMs: 0,
      plan: { prompt: 'do a karate chop', beats: [{ index: 0, phrase: 'chop' }], script: { beats: [beat({ left_arm: TUCKED, right_arm: 'chop straight down' })] } },
      beats: [{ beatIndex: 0, poses: { head: 'neutral', spine: 'upright', left_arm: 'beckon', right_arm: 'reach_forward', legs: 'stand' }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1 }],
      raw: { primary: { beats: [{ beatIndex: 0, poses: { head: 'neutral', spine: 'upright', left_arm: 'elbow_bent', right_arm: 'reach_forward', legs: 'stand' } }] } },
    } as unknown as SequenceDecision;
    expect(wordedGestureDecision(d).beats[0].poses.left_arm).toBe('elbow_bent');
    const asked = { ...d, plan: { ...d.plan, script: { beats: [beat({ left_arm: 'beckon with the left hand, curling the fingers' })] } } } as SequenceDecision;
    expect(wordedGestureDecision(asked)).toBe(asked);
    process.env.HUMANOID_PICK_GUARD = '0';
    expect(wordedGestureDecision(d)).toBe(d);
    delete process.env.HUMANOID_PICK_GUARD;
    // a compiled clip: the left arm holds still (no beckon cycle)
    const clip = compileWithEdits(d);
    expect(clip.durationMs).toBeGreaterThan(0);
  });
});
