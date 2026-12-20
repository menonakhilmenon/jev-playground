import { describe, expect, it } from 'vitest';
import { composePose } from '../../src/humanoid/compile.js';
import { JOINTS, type Euler, type JointName } from '../../src/humanoid/types.js';
import { clampEuler, clampEulerFrom, groundOffset } from '../../src/humanoid/skeleton.js';
import { jointViolations } from '../../src/humanoid/anatomy/feasible.js';
import { applyIdle } from '../../src/humanoid/idle.js';
import { poseError } from '../../src/humanoid/imagekeys/accuracy.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { keysToClip, selectKeys } from '../../src/humanoid/videoguide/keys.js';
import type { MotionFrame, VideoMotion } from '../../src/humanoid/videoguide/motion.js';
import { FLIGHT_MAX_MS, VIDEO_LAYERS_DEFAULT, groundMotion, layerClip, layerMotion, parseLayers, passThroughKeys, projectMotion, videoLivelySpec } from '../../src/humanoid/videoguide/layers.js';
import { variantA, variantAL } from '../../src/humanoid/videoguide/pipeline.js';
import { BODY_PARTS } from '../../src/humanoid/types.js';

const Z = { x: 0, y: 0, z: 0, yaw: 0 };
const REST = composePose({}).joints;
const UP = composePose({ right_arm: 'raise_overhead' }).joints;
const conf = Object.fromEntries(BODY_PARTS.map((p) => [p, 1])) as MotionFrame['conf'];
const lerpJ = (a: Record<JointName, Euler>, b: Record<JointName, Euler>, u: number) => Object.fromEntries(JOINTS.map((j) => [j, a[j].map((x, i) => x + (b[j][i] - x) * u) as Euler])) as Record<JointName, Euler>;

/** 30 fps motion from a pose function and a lift function (m). */
function motionOf(n: number, pose: (i: number) => Record<JointName, Euler>, lift: (i: number) => number = () => 0): VideoMotion {
  const frames: MotionFrame[] = Array.from({ length: n }, (_, i) => {
    const joints = pose(i);
    return { tMs: Math.round((i * 1000) / 30), joints, root: { x: 0, y: groundOffset(joints, Z) + lift(i), z: 0, yaw: 0 }, contact: { l: lift(i) === 0, r: lift(i) === 0 }, conf };
  });
  return { frames, fps: 30 };
}
const ease = (u: number) => u * u * (3 - 2 * u);
/** rest -> arm up -> rest -> arm up (no stop between the two raises' halves: a pass-through key in the middle). */
const raise = () => motionOf(91, (i) => { const t = i / 30; const u = t < 0.5 ? 0 : t < 1.5 ? ease(t - 0.5) : t < 2 ? 1 : ease(Math.max(0, 1 - (t - 2))); return lerpJ(REST, UP, u); });

describe('videoguide layers: options', () => {
  it('parses layer lists (default set, removals, all, none) and rejects unknown names', () => {
    expect(parseLayers('none')).toEqual([]);
    expect(parseLayers(undefined)).toEqual([]);
    expect(parseLayers('default')).toEqual([...VIDEO_LAYERS_DEFAULT]);
    expect(parseLayers('default,-idle')).toEqual(VIDEO_LAYERS_DEFAULT.filter((l) => l !== 'idle'));
    expect(parseLayers('c1,anatomy')).toEqual(['anatomy', 'c1']);
    expect(parseLayers('all')).toContain('coupling');
    expect(() => parseLayers('wobble')).toThrow();
  });
  it('no layers = variant A exactly (opt-in: A is unchanged)', () => {
    const m = raise();
    const v = { move: 'raise', dets: [], files: [], aspect: 1 };
    const a = variantA(v, m).clip;
    const l = variantAL(v, m, []).clip;
    expect(l.keys).toEqual(a.keys);
    expect((l as { idle?: unknown }).idle).toBeUndefined();
    expect((l as { lively?: unknown }).lively).toBeUndefined();
  });
});

describe('videoguide layers: motion level', () => {
  it('anatomy projects every frame into the joint ranges and keeps it on the floor', () => {
    const bad = { ...REST, r_hip: [0, 130, 0] as Euler };
    const m = projectMotion(motionOf(5, () => bad));
    for (const f of m.frames) {
      expect(jointViolations(f.joints, 1).filter((v) => !/_(wrist|ankle)$/.test(v.joint))).toEqual([]);
      expect(Math.abs(f.root.y - groundOffset(f.joints, Z))).toBeLessThan(1e-3);
    }
  });
  it('ground keeps a short jump (capped at a ballistic arc) and drops a long or folded "flight"', () => {
    // 0.4 s jump of 30 cm reported lift: ballistic apex for 0.4 s is g T^2 / 8 = 0.196 m
    const jump = groundMotion(motionOf(30, () => REST, (i) => (i >= 10 && i < 22 ? 0.3 : 0)));
    const lifts = jump.frames.map((f) => f.root.y - groundOffset(f.joints, Z));
    expect(Math.max(...lifts)).toBeGreaterThan(0.1);
    // 12 airborne frames + the two edges = 0.43 s: apex g T^2 / 8 = 0.23 m, below the 0.3 m the floor line reported
    expect(Math.max(...lifts)).toBeLessThan(0.25);
    // a 1.5 s "flight" is a misread floor line
    const long = groundMotion(motionOf(80, () => REST, (i) => (i >= 10 && i < 55 ? 0.3 : 0)));
    expect(Math.max(...long.frames.map((f) => f.root.y - groundOffset(f.joints, Z)))).toBeLessThan(1e-3);
    expect(long.frames[30].contact).toEqual({ l: true, r: true });
    expect(FLIGHT_MAX_MS).toBeLessThan(1500);
    // a short lift while folded over (a plank / crouch) is not a jump
    const crouch = composePose({ legs: 'crouch', spine: 'bow' }).joints;
    const folded = groundMotion(motionOf(30, () => crouch, (i) => (i >= 10 && i < 16 ? 0.3 : 0)));
    expect(Math.max(...folded.frames.map((f) => f.root.y - groundOffset(f.joints, Z)))).toBeLessThan(1e-3);
  });
});

describe('videoguide layers: clip level', () => {
  const m = raise();
  const keys = selectKeys(m);
  const base = keysToClip('raise', m, keys);
  it('c1 passes through keys where the video moves on and stops where it stops', () => {
    const pass = passThroughKeys(m, keys);
    expect(pass[0]).toBe(false);
    expect(pass[pass.length - 1]).toBe(false);
    const c = layerClip(base, ['c1'], { pass });
    const roles = c.keys.map((k) => (k as { role?: string }).role);
    pass.forEach((p, i) => expect(roles[i] === 'clear').toBe(p));
    expect(c.id).not.toBe(base.id);
  });
  // the synthetic raise is mostly a still rest pose, where the idle sway and the relaxed free arm act most (+4.7 deg
  // here; +0.2 deg on the CMU ground truth)
  it('the default layers keep the clip close to the video (within 6 deg of A on the synthetic raise)', () => {
    const v = { move: 'raise', dets: [], files: [], aspect: 1 };
    const c = variantAL(v, m, VIDEO_LAYERS_DEFAULT).clip;
    const err = (clip: typeof c) => { const e = m.frames.map((f) => poseError({ joints: f.joints }, sampleClip(clip, f.tMs)).mean); return e.reduce((a, b) => a + b, 0) / e.length; };
    expect(err(c)).toBeLessThan(err(variantA(v, m).clip) + 6);
    expect((c as { idle?: { keepRange?: boolean } }).idle?.keepRange).toBe(true);
    expect((c as { lively?: { keepRange?: boolean } }).lively?.keepRange).toBe(true);
  });
  it('the video lively layer has its stance and gaze off (the video owns feet and head)', () => {
    const s = videoLivelySpec(7);
    expect(s.stance.gate).toEqual([[0, 0]]);
    expect(s.gaze.segs.every((g) => g.w === 0 && (g.pw ?? 0) === 0)).toBe(true);
  });
  it('secondary / coupling attach only when asked', () => {
    expect((layerClip(base, ['idle']) as { secondary?: unknown }).secondary).toBeUndefined();
    expect((layerClip(base, ['secondary']) as { secondary?: unknown }).secondary).toBeDefined();
  });
  it('layerMotion with no motion layers returns the motion itself', () => {
    expect(layerMotion(m, ['c1', 'idle'])).toBe(m);
  });
});

describe('keepRange: layers do not pull an out-of-range pose back', () => {
  it('clampEulerFrom limits the push but keeps where the base already was', () => {
    const lim = clampEuler('hips', [200, 0, 0])[0];
    expect(clampEulerFrom('hips', [122, 0, 0], [120, 0, 0])[0]).toBe(120);
    expect(clampEulerFrom('hips', [118, 0, 0], [120, 0, 0])[0]).toBe(118);
    expect(clampEulerFrom('hips', [lim - 1, 0, 0], [0, 0, 0])[0]).toBe(lim - 1);
    expect(clampEulerFrom('hips', [lim + 5, 0, 0], [0, 0, 0])[0]).toBe(lim);
  });
  it('idle with keepRange keeps a video bow pitch; without it (the text default) clamps as before', () => {
    const bow = { ...REST, hips: [100, 0, 0] as Euler };
    const root = { x: 0, y: groundOffset(bow, Z), z: 0, yaw: 0 };
    const keep = applyIdle(bow, root, 0, { strength: 1, seed: 3, keepRange: true }, 500);
    const old = applyIdle(bow, root, 0, { strength: 1, seed: 3 }, 500);
    expect(keep.joints.hips[0]).toBeGreaterThan(90);
    expect(old.joints.hips[0]).toBeLessThan(90);
  });
});
