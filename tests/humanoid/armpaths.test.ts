// Arm paths and dance holds (docs/gen-bench.md "Arm paths"): an upper-arm swing goes round the shoulder's cone instead
// of along its edge, a long arm slerp takes the direct path, plain moves on a generic clip keep the hands under the
// speed budget, a decision dance phase carries its move on the counts, and a foot on its ball stands.
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { compileClipDetailed, danceCarry, ARM_SPEED } from '../../src/humanoid/compile.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { sampleClip, type LaggedClip } from '../../src/humanoid/sample.js';
import { fk, groundOffset, restJoints, type JointPose } from '../../src/humanoid/skeleton.js';
import { anatomicalBlend, jointViolations, shoulderDetour } from '../../src/humanoid/anatomy/feasible.js';
import { decomposeJoint } from '../../src/humanoid/anatomy/swing.js';
import { finalizeKeys } from '../../src/humanoid/anatomy/apply.js';
import { planDance } from '../../src/humanoid/dance/plan.js';
import { runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { denseTrace } from '../../src/humanoid/realism/augment.js';
import type { HumanoidClip, PoseKey, SequenceDecision } from '../../src/humanoid/types.js';

const LIVELY = { seed: 9101, stance: 'hip_out_right', intensity: 'subtle', headTilt: 'slight' };
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };

/** celebrate_win's left arm (bench quality3g-r2 @9102): an anticipation low in front, the overshoot overhead. */
function celebratePair(): [JointPose, JointPose] {
  const r = restJoints();
  return [{ ...r, l_shoulder: [17.862, -11.668, -11.121] }, { ...r, l_shoulder: [41.595, -68.272, -129.35] }];
}

/** Largest hand speed (m/s) of a clip, 60 Hz. */
function peakHand(clip: HumanoidClip, t0 = 0, t1 = clip.durationMs): number {
  let prev: ReturnType<typeof fk> | undefined, peak = 0;
  for (let t = t0; t <= t1; t += 1000 / 60) {
    const s = sampleClip(clip, t);
    const w = fk(s.joints, s.root);
    if (prev) for (const j of ['l_wrist', 'r_wrist'] as const) peak = Math.max(peak, 60 * Math.hypot(w[j][0] - prev[j][0], w[j][1] - prev[j][1], w[j][2] - prev[j][2]));
    prev = w;
  }
  return peak;
}

function raise(): SequenceDecision {
  const d = makeDecision('celebrate winning the game', [
    { phrase: 'realizes the game is won', tempo: 'snappy', hold: 'short' },
    { phrase: 'throws both arms overhead in victory', left_arm: 'raise_overhead', right_arm: 'raise_overhead', spine: 'proud_chest', tempo: 'snappy', easing: 'anticipate_overshoot', hold: 'short' },
    { phrase: 'pumps the right fist', left_arm: 'arm_out_side', right_arm: 'fist_pump', tempo: 'snappy', easing: 'anticipate_overshoot', hold: 'long' },
  ]);
  (d as { lively?: unknown }).lively = LIVELY;
  return d;
}

afterEach(() => {
  for (const k of ['HUMANOID_ARM_PATH', 'HUMANOID_ARM_SPEED', 'HUMANOID_DANCE_GRID', 'HUMANOID_TOE_GROUND', 'HUMANOID_HOP_ARMS', 'HUMANOID_PLAY_SPEED']) delete process.env[k];
});

describe('arm paths', () => {
  it('a swing whose great circle crosses the cone goes round its edge, feasible and continuous', () => {
    const [a, b] = celebratePair();
    const da = decomposeJoint('l_shoulder', a.l_shoulder)!.d, db = decomposeJoint('l_shoulder', b.l_shoulder)!.d;
    expect(shoulderDetour(da, db)).toBeInstanceOf(Vector3);
    let prev: number[] | undefined, worstStep = 0, worstViol = 0;
    for (let u = 0; u <= 1.0001; u += 1 / 64) {
      const p = anatomicalBlend(a, b, u, 0.5, { detour: true });
      worstViol = Math.max(worstViol, ...jointViolations(p, 2).map((v) => v.excess), 0);
      const w = fk(p, ZERO).l_wrist;
      if (prev) worstStep = Math.max(worstStep, Math.hypot(w[0] - prev[0], w[1] - prev[1], w[2] - prev[2]));
      prev = w;
    }
    expect(worstViol).toBe(0);
    // 64 steps over a ~1.6 m hand path: no step more than a few cm (the old path jumped 0.87 m in one eighth)
    expect(worstStep).toBeLessThan(0.06);
    // the plain great circle (no detour) leaves the cone and the projection jumps
    let jump = 0;
    prev = undefined;
    for (let u = 0; u <= 1.0001; u += 1 / 64) {
      const w = fk(anatomicalBlend(a, b, u, 0.5), ZERO).l_wrist;
      if (prev) jump = Math.max(jump, Math.hypot(w[0] - prev[0], w[1] - prev[1], w[2] - prev[2]));
      prev = w;
    }
    expect(jump).toBeGreaterThan(0.3);
    // a feasible great circle needs no detour; the switch turns it off
    expect(shoulderDetour(da, da.clone().applyAxisAngle(new Vector3(1, 0, 0), 0.6))).toBeUndefined();
    process.env.HUMANOID_ARM_PATH = '0';
    expect(shoulderDetour(da, db)).toBeUndefined();
  });

  it('finalizeKeys with arm paths: even via-keys timed on a bell, the hand never jumps', () => {
    const [a, b] = celebratePair();
    const root = { x: 0, y: groundOffset(a, ZERO), z: 0, yaw: 0 };
    const mk = (): PoseKey[] => [
      { tMs: 0, beatIndex: 0, joints: a, root, easing: 'ease_in_out', kind: 'hold' },
      { tMs: 200, beatIndex: 0, joints: a, root, easing: 'ease_in_out', kind: 'anticipation' },
      { tMs: 736, beatIndex: 0, joints: b, root, easing: 'ease_in_out', kind: 'overshoot' },
      { tMs: 1000, beatIndex: 0, joints: b, root, easing: 'linear', kind: 'hold' },
    ];
    const speed = (keys: PoseKey[]) => peakHand({ id: 't', prompt: '', durationMs: 1000, keys } as HumanoidClip);
    const old = mk(); finalizeKeys(old);
    const now = mk(); finalizeKeys(now, { arm: {} });
    expect(now.length).toBeGreaterThan(old.length);
    // the middle via-keys come closer together than the ends (a bell: slow out, fast through the middle, slow in)
    const run = now.filter((k) => k.tMs >= 200 && k.tMs <= 736);
    const dts = run.slice(1).map((k, i) => k.tMs - run[i].tMs);
    expect(dts[0]).toBeGreaterThan(dts[Math.floor(dts.length / 2)]);
    expect(speed(old)).toBeGreaterThan(12);
    // a 536 ms raise through ~1.6 m: a bell peaking near 1.9x the mean (the arm speed budget gives it more time)
    expect(speed(now)).toBeLessThan(7);
  });

  it('a snappy two-arm raise on a generic clip stays under the hand speed budget; HUMANOID_ARM_SPEED=0 is the old time', () => {
    // (the played-speed retime, docs/gen-bench.md "Played speed", would also slow the off arm's raise)
    process.env.HUMANOID_PLAY_SPEED = '0';
    const on = compileClipDetailed(raise()).clip as LaggedClip;
    process.env.HUMANOID_ARM_SPEED = '0';
    process.env.HUMANOID_ARM_PATH = '0';
    const off = compileClipDetailed(raise()).clip as LaggedClip;
    // the keys + lag (what the budget measures) under the budget's slack
    const plain = (c: LaggedClip) => ({ id: c.id, prompt: '', durationMs: c.durationMs, keys: c.keys, ...(c.lagMs ? { lagMs: c.lagMs } : {}) }) as LaggedClip;
    expect(peakHand(plain(on))).toBeLessThan(ARM_SPEED.peak * ARM_SPEED.slack + 0.05);
    expect(peakHand(plain(off))).toBeGreaterThan(peakHand(plain(on)));
    // the moves take at most a little longer (the budget is a floor, not a slow-down of everything)
    expect(on.durationMs).toBeLessThan(off.durationMs * 1.35);
    expect(on.durationMs).toBeGreaterThanOrEqual(off.durationMs);
  });

  it('a snappy hop that swings the arms gets the flight its hands need; HUMANOID_HOP_ARMS=0 is the old hop', () => {
    const hop = (): SequenceDecision => {
      const d = makeDecision('hop over the lava', [
        { phrase: 'recoils from the floor', legs: 'crouch', left_arm: 'arm_out_side', right_arm: 'arm_out_side', tempo: 'snappy', hold: 'short' },
        { phrase: 'hops onto the left foot, reaching forward', legs: 'step_right_forward', left_arm: 'arm_out_side', right_arm: 'reach_forward', root: 'hop', tempo: 'snappy', easing: 'anticipate_overshoot', hold: 'short' },
      ]);
      (d as { lively?: unknown }).lively = LIVELY;
      return d;
    };
    const on = compileClipDetailed(hop()).clip;
    process.env.HUMANOID_HOP_ARMS = '0';
    const off = compileClipDetailed(hop()).clip;
    const apex = (c: HumanoidClip) => c.keys.filter((k) => k.beatIndex === 1);
    const span = (c: HumanoidClip) => { const k = apex(c); return k[k.length - 1].tMs - k[0].tMs; };
    expect(span(on)).toBeGreaterThan(span(off));
    expect(peakHand(on)).toBeLessThan(peakHand(off));
  });

  it('leaves a clip without the lively character (staged / hand-made) as it was', () => {
    const d = raise();
    delete (d as { lively?: unknown }).lively;
    const a = JSON.stringify(compileClipDetailed(d).clip);
    process.env.HUMANOID_ARM_SPEED = '0';
    process.env.HUMANOID_ARM_PATH = '0';
    process.env.HUMANOID_DANCE_GRID = '0';
    expect(JSON.stringify(compileClipDetailed(d).clip)).toBe(a);
  });
});

describe('dance holds', () => {
  function dance(): SequenceDecision {
    const d = makeDecision('dance happily', [
      { phrase: 'bounces into the dance with a jaunty sway', spine: 'side_bend_left', left_arm: 'arm_out_side', right_arm: 'hand_on_hip', tempo: 'snappy' },
      { phrase: 'sways across to the other side', spine: 'side_bend_right', right_arm: 'arm_out_side' },
    ]);
    d.beats.forEach((b) => { b.dance = { bpm: 112 }; b.timing = { moveMs: 700, holdMs: 300 }; });
    (d as { lively?: unknown }).lively = LIVELY;
    return d;
  }
  it('a script dance beat lasts its own time on the grid (2 counts), 4 with HUMANOID_DANCE_GRID=0', () => {
    const d = dance();
    expect(planDance(d, d.beats)!.runs[0].map((p) => p.counts)).toEqual([2, 2]);
    process.env.HUMANOID_DANCE_GRID = '0';
    expect(planDance(d, d.beats)!.runs[0].map((p) => p.counts)).toEqual([4, 4]);
  });
  it('the counts after a phase hit carry its move: mirrored sway, or a pump for a symmetric pose', () => {
    const r = restJoints();
    const sway = { ...r, l_shoulder: [0, 0, 45] as [number, number, number], spine: [0, 0, 12] as [number, number, number] };
    const b = danceCarry(sway, r);
    expect(b.r_shoulder[2]).toBeLessThan(-35); // the other arm out
    expect(b.spine[2]).toBeLessThan(-6); // bent the other way
    expect(b.l_hip).toEqual(sway.l_hip); // the legs are the footwork's
    const up = { ...r, l_shoulder: [0, 0, 170] as [number, number, number], r_shoulder: [0, 0, -170] as [number, number, number] };
    const p = danceCarry(up, r);
    expect(p.l_shoulder[2]).toBeLessThan(165); // pumps part way down
    expect(p.l_shoulder[2]).toBeGreaterThan(90);
    // compiled: the upper body moves on the second count of a phase (it held still before)
    const clip = compileClipDetailed(dance()).clip as LaggedClip & { dance?: { t0Ms: number; countMs: number }[] };
    const g = clip.dance![0];
    const wristAt = (t: number) => { const s = sampleClip(clip, t); return fk(s.joints, s.root).l_wrist; };
    const w1 = wristAt(g.t0Ms + 0.05 * g.countMs), w2 = wristAt(g.t0Ms + 1.05 * g.countMs);
    expect(Math.hypot(w1[0] - w2[0], w1[1] - w2[1], w1[2] - w2[2])).toBeGreaterThan(0.08);
  });
});

describe('feet on their toes', () => {
  it('a tiptoe stance is grounded (the toes are on the floor); HUMANOID_TOE_GROUND=0 reads the ankle only', () => {
    const d = makeDecision('stand on tiptoe', [{ phrase: 'rises onto the toes', legs: 'tiptoe', hold: 'long' }]);
    (d as { lively?: unknown }).lively = LIVELY;
    const clip = compileClipDetailed(d).clip;
    const fg = () => (runHumanoidChecks(clip, denseTrace(clip), d) as { name: string; pass: boolean }[]).find((c) => c.name === 'feet_grounded')!.pass;
    process.env.HUMANOID_TOE_GROUND = '0';
    const before = fg();
    delete process.env.HUMANOID_TOE_GROUND;
    expect(before).toBe(false);
    expect(fg()).toBe(true);
  });
});
