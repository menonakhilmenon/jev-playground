// Hand paths (docs/gen-bench.md "Hand paths", hand-path.ts): an arm stroke's hand travels a nearly straight path in the
// body's root frame with the arm solved along it (HUMANOID_HAND_PATH), and the hand path metrics (judge/handpath.ts).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { compileWithEdits } from '../../src/humanoid/critic/edits.js';
import { handPathPlanOf, sampleClip } from '../../src/humanoid/sample.js';
import { fkFull } from '../../src/humanoid/skeleton.js';
import { armDepth } from '../../src/humanoid/idle.js';
import { clipHandStrokes } from '../../src/humanoid/judge/handpath.js';
import type { HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

// do a karate chop (a generated decision): ready stance, chamber the right hand by the ear, chop, recover
const KARATE = JSON.parse(readFileSync('tests/humanoid/strike-fixture.json', 'utf8')) as SequenceDecision;
// (the adjustable poses, pose-fit.ts, held off: these measure the planner on the karate fixture's own poses, and
// HUMANOID_STROKE_DIR would plan the chop's stroke by default)
const FIT = ['HUMANOID_POSE_FIT', 'HUMANOID_TWIST_FIT', 'HUMANOID_STROKE_DIR'];
beforeEach(() => { for (const k of FIT) process.env[k] = '0'; });
afterEach(() => { delete process.env.HUMANOID_HAND_PATH; for (const k of FIT) delete process.env[k]; });
const compile = (on: boolean): HumanoidClip => { process.env.HUMANOID_HAND_PATH = on ? '1' : '0'; const c = compileWithEdits(KARATE) as HumanoidClip; delete process.env.HUMANOID_HAND_PATH; return c; };
/** The right wrist relative to the root on the floor, in the root's heading frame. */
function wristAt(clip: HumanoidClip, t: number): Vector3 {
  const s = sampleClip(clip, t);
  const w = fkFull(s.joints, s.root).pos.r_wrist, y = (-s.root.yaw * Math.PI) / 180, dx = w.x - s.root.x, dz = w.z - s.root.z;
  return new Vector3(dx * Math.cos(y) + dz * Math.sin(y), w.y, -dx * Math.sin(y) + dz * Math.cos(y));
}

describe('hand path', () => {
  it('is absent by default and with HUMANOID_HAND_PATH=0, and leaves the keys, the timing and the idle seed alone', () => {
    const a = compile(false), b = compile(true);
    expect((a as { handPath?: unknown }).handPath).toBeUndefined();
    expect((compileWithEdits(KARATE) as { handPath?: unknown }).handPath).toBeUndefined();
    expect((b as { handPath?: unknown }).handPath).toBeDefined();
    expect(b.keys).toEqual(a.keys);
    expect(b.durationMs).toBe(a.durationMs);
    expect((b as { idle?: unknown }).idle).toEqual((a as { idle?: unknown }).idle);
    expect(b.id).not.toBe(a.id);
  });

  it('straightens the chop: the hand goes down while it goes across, ends where the keys do', () => {
    const a = compile(false), b = compile(true);
    const st = handPathPlanOf(b)!.strokes.filter((s) => s.side === 'r').sort((x, y) => (y.t1 - y.t0) * y.dev - (x.t1 - x.t0) * x.dev)[0];
    expect(st).toBeDefined();
    const pathOf = (c: HumanoidClip) => { const ps: Vector3[] = []; for (let t = st.t0; t <= st.t1; t += 10) ps.push(wristAt(c, t)); return ps; };
    const dev = (ps: Vector3[]) => { const A = ps[0], C = ps[ps.length - 1].clone().sub(A), u = C.clone().normalize(); return Math.max(...ps.map((p) => { const d = p.clone().sub(A); return d.sub(u.clone().multiplyScalar(d.dot(u))).length(); })) / C.length(); };
    const pa = pathOf(a), pb = pathOf(b);
    expect(dev(pb)).toBeLessThan(dev(pa) * 0.8);
    // the ends: the keys (the layers on top are the same)
    expect(pb[0].distanceTo(pa[0])).toBeLessThan(0.01);
    expect(pb[pb.length - 1].distanceTo(pa[pa.length - 1])).toBeLessThan(0.01);
    // no deeper into the torso than the keyed arm
    for (let t = st.t0; t <= st.t1; t += 20) {
      const sa = sampleClip(a, t), sb = sampleClip(b, t);
      expect(armDepth(sb.joints, sb.root, 'r')).toBeLessThan(Math.max(0.02, armDepth(sa.joints, sa.root, 'r') + 0.01));
    }
  });

  it('is continuous: no frame-to-frame jump in the arm', () => {
    const b = compile(true);
    let worst = 0;
    for (let t = 0; t + 5 <= b.durationMs; t += 5) worst = Math.max(worst, wristAt(b, t).distanceTo(wristAt(b, t + 5)));
    expect(worst).toBeLessThan(0.06); // 12 m/s over 5 ms: a step would be a jump
  });

  it('measures strokes in both frames', () => {
    const ss = clipHandStrokes(compile(true));
    expect(ss.body.length).toBeGreaterThan(0);
    expect(ss.world.length).toBeGreaterThan(0);
    for (const s of [...ss.body, ...ss.world]) { expect(s.ratio).toBeGreaterThanOrEqual(1 - 1e-9); expect(s.chord).toBeGreaterThanOrEqual(0.15); }
  });
});
