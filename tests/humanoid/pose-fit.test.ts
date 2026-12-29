// Adjustable poses (docs/gen-bench.md "Adjustable poses"): a picked pose is checked against its beat's body lines and
// minimally adjusted until it meets them (pose-fit.ts: HUMANOID_TWIST_FIT spine amounts, HUMANOID_POSE_FIT arms and
// head), and a strike the words send down comes down along its stroke (HUMANOID_STROKE_DIR).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileWithEdits } from '../../src/humanoid/critic/edits.js';
import { clipFidelity, poseMeasures, scriptTargets } from '../../src/humanoid/judge/fidelity.js';
import { fitPose } from '../../src/humanoid/pose-fit.js';
import { composePose } from '../../src/humanoid/compile.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import type { BeatScript, SequenceDecision } from '../../src/humanoid/types.js';
import type { JointPose } from '../../src/humanoid/skeleton.js';

const KARATE = JSON.parse(readFileSync('tests/humanoid/strike-fixture.json', 'utf8')) as SequenceDecision;
const ENV = ['HUMANOID_POSE_FIT', 'HUMANOID_TWIST_FIT', 'HUMANOID_STROKE_DIR'];
const set = (v: '0' | '1') => { for (const k of ENV) process.env[k] = v; };
afterEach(() => { for (const k of ENV) delete process.env[k]; });
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const beat = (body: Record<string, string>): BeatScript => ({ action: '', intent: '', emotion: null, startS: 0, endS: 1, holdS: 0, body } as unknown as BeatScript);
const pose = (p: Record<string, string>) => composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...p } as never).joints as JointPose;
const all = { spine: true, arms: true };

describe('pose fit', () => {
  it('reads "rotate left until square" as square, a hand ahead of the sternum as centred, a chop down as a stroke', () => {
    const tg = scriptTargets(KARATE.plan.script!.beats);
    expect(tg[2].targets.map((t) => `${t.part}/${t.kind}`)).toEqual(expect.arrayContaining(['spine/square', 'right_arm/centre', 'right_arm/strokeDown']));
    expect(tg[2].targets.some((t) => t.kind === 'twist')).toBe(false);
    for (const t of tg.flatMap((b) => b.targets)) if (t.part !== 'legs' && t.part !== 'weight' && !/^stroke/.test(t.kind)) expect(t.miss).toBeTypeOf('function');
  });

  it('turns a library twist to the named amount and a square trunk to square, the head keeping its heading', () => {
    const p = pose({ spine: 'twist_right' });
    const m0 = poseMeasures(p, ZERO);
    expect(m0.twist).toBeLessThan(-30);
    const t25 = scriptTargets([beat({ spine: 'twist the upright torso 25 degrees right' })])[0].targets;
    const r = fitPose(p, t25, {}, all);
    const m1 = poseMeasures(r.joints, ZERO);
    expect(r.changed).toContain('spine');
    expect(Math.abs(m1.twist + 25)).toBeLessThanOrEqual(5.5);
    expect(Math.abs(m1.headYaw - m0.headYaw)).toBeLessThan(3);
    const sq = scriptTargets([beat({ spine: 'rotate left until the shoulders are nearly square' })])[0].targets;
    expect(Math.abs(poseMeasures(fitPose(pose({ spine: 'twist_left' }), sq, {}, all).joints, ZERO).twist)).toBeLessThanOrEqual(8.5);
  });

  it('moves a hand to the named height and straightens an elbow, and leaves a met pose alone', () => {
    const p = pose({ right_arm: 'rest' });
    const tg = scriptTargets([beat({ right_arm: 'extend the arm forward at shoulder height, elbow nearly straight' })])[0].targets;
    expect(tg.filter((t) => t.check(poseMeasures(p, ZERO))).length).toBeLessThan(tg.length);
    const r = fitPose(p, tg, {}, all);
    const m = poseMeasures(r.joints, ZERO);
    for (const t of tg) expect(t.check(m)).toBe(true);
    expect(fitPose(r.joints, tg, {}, all).changed).toEqual([]);
    // skipped parts and a two-hand contact are kept
    expect(fitPose(p, tg, { right_arm: true }, all).changed).toEqual([]);
  });

  it('is on by default: the karate clip compiles the same with the switches unset and =1, and differently with =0', () => {
    const a = JSON.stringify(compileWithEdits(KARATE));
    set('1');
    expect(JSON.stringify(compileWithEdits(KARATE))).toBe(a);
    set('0');
    expect(JSON.stringify(compileWithEdits(KARATE))).not.toBe(a);
  });

  it('karate: the chest turns by the named amounts and the chop comes down along its stroke', () => {
    const twistRange = (on: boolean) => {
      set(on ? '1' : '0');
      const c = compileWithEdits(KARATE);
      let lo = Infinity, hi = -Infinity;
      for (let t = 1500; t <= 3000; t += 20) { const s = sampleClip(c, t); const m = poseMeasures(s.joints, s.root); lo = Math.min(lo, m.twist); hi = Math.max(hi, m.twist); }
      const fid = clipFidelity(KARATE, c).find((b) => b.beat === 2)!;
      const i = fid.targets.findIndex((t) => t.kind === 'strokeDown');
      return { swing: hi - lo, stroke: fid.ok.final[i] };
    };
    const a = twistRange(false), b = twistRange(true);
    expect(a.swing).toBeGreaterThan(80);
    expect(b.swing).toBeLessThan(55);
    expect(a.stroke).toBe(false);
    expect(b.stroke).toBe(true);
  });
});
