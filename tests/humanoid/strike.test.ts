// Action timing (docs/gen-bench.md "Action timing"): graded beat effort (beat-effort.ts), effort-shaped phase timing
// (HUMANOID_EFFORT_TIME), the strike carried through its pose (HUMANOID_STRIKE_PATH), the body's drive behind it
// (HUMANOID_STRIKE_DRIVE) and a staggered stance under a fighting strike (HUMANOID_STRIKE_STANCE); and the stroke
// metrics (judge/timing.ts).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { beatEfforts, beatEffortScore } from '../../src/humanoid/beat-effort.js';
import { compileWithEdits } from '../../src/humanoid/critic/edits.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { contactPoints, fkFull } from '../../src/humanoid/skeleton.js';
import { beatRows } from '../../scripts/action-timing-metrics.js';
import type { BeatDecision, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

// do a karate chop (a generated decision): ready stance, chamber the right hand by the ear, chop, recover
const KARATE = JSON.parse(readFileSync('tests/humanoid/strike-fixture.json', 'utf8')) as SequenceDecision;
const ENV = ['HUMANOID_EFFORT_TIME', 'HUMANOID_STRIKE_PATH', 'HUMANOID_STRIKE_DRIVE', 'HUMANOID_STRIKE_STANCE', 'HUMANOID_EFFORT_PACE'];
const off = () => { for (const k of ENV) process.env[k] = '0'; };
// the stance step and its grounded lunge (stance.test.ts) are held off: these tests measure the strike's own timing and drive
const STANCE = ['HUMANOID_STANCE_STEP', 'HUMANOID_GROUND_STANCE'];
// (and the adjustable poses, pose-fit.ts: HUMANOID_STROKE_DIR plans the chop's stroke, capped at the hand path's 3.4 m/s)
const FIT = ['HUMANOID_POSE_FIT', 'HUMANOID_TWIST_FIT', 'HUMANOID_STROKE_DIR'];
beforeEach(() => { for (const k of [...STANCE, ...FIT]) process.env[k] = '0'; });
afterEach(() => { for (const k of [...ENV, ...STANCE, ...FIT]) delete process.env[k]; });

/** A one-beat decision whose script beat says `action`. */
function said(action: string, accent = 'snappy'): [SequenceDecision, BeatDecision] {
  const d = structuredClone(KARATE);
  d.plan!.script!.beats[2] = { ...d.plan!.script!.beats[2], action, accent } as never;
  return [d, d.beats.find((b) => b.beatIndex === 2)!];
}

describe('beat effort', () => {
  it('reads the karate chop as load, strike, recover', () => {
    const e = beatEfforts(KARATE);
    expect([0, 1, 2, 3].map((i) => e.get(i)?.role)).toEqual(['plain', 'load', 'strike', 'recover']);
    expect(e.get(2)!.e).toBeGreaterThan(0.9);
    expect(e.get(2)!.combat).toBe(true);
  });
  it('grades by the words, not the pose', () => {
    const score = (a: string, acc?: string) => beatEffortScore(...said(a, acc)).e;
    expect(score('swats the fly away with the right hand')).toBeGreaterThan(0.6);
    expect(score('gently waves hello', 'soft')).toBeLessThan(0.5);
    expect(beatEfforts(said('delivers the punchline with open hands')[0]).get(2)!.role).not.toBe('strike');
    expect(beatEfforts(said('strikes a double biceps flex')[0]).get(2)!.role).not.toBe('strike');
    expect(beatEfforts(said('tightens the guard, ready to strike')[0]).get(2)!.role).not.toBe('strike');
  });
});

describe('strike timing', () => {
  const rowsOf = () => beatRows(KARATE);
  it('strikes fast and short with the body behind it, as real strikes do', () => {
    off();
    const before = rowsOf().find((r) => r.group === 'strike')!.s;
    for (const k of ENV) delete process.env[k];
    const after = rowsOf().find((r) => r.group === 'strike')!.s;
    // real (CMU / Bandai strikes, p50): vPeak 3.85 m/s, 283 ms, pelvis turn 54 deg, the pelvis 100 ms ahead of the hand
    expect(after.vPeak).toBeGreaterThan(Math.max(3.5, before.vPeak + 0.8));
    expect(after.vPeak).toBeLessThan(5);
    expect(after.dur).toBeLessThan(before.dur);
    expect(after.pelvisYaw).toBeGreaterThan(Math.max(30, before.pelvisYaw + 10));
    expect(after.lagPelvis).toBeLessThan(-30);
  });
  it('moves the feet no more than the decision does, and keeps them above the floor', () => {
    /** Largest ankle travel on the floor plane over the strike (its own step included) and the lowest contact. */
    const feet = () => {
      const clip = compileWithEdits(KARATE) as HumanoidClip;
      const strike = clip.keys.filter((k) => k.beatIndex === 2);
      const t0 = strike[0].tMs - 400, t1 = strike[strike.length - 1].tMs + 300;
      const first: Record<string, { x: number; z: number }> = {};
      let slide = 0, low = Infinity;
      for (let t = t0; t <= t1; t += 1000 / 60) {
        const s = sampleClip(clip, t);
        const f = fkFull(s.joints, s.root);
        for (const a of ['l_ankle', 'r_ankle'] as const) {
          const p = f.pos[a];
          first[a] ??= { x: p.x, z: p.z };
          slide = Math.max(slide, Math.hypot(p.x - first[a].x, p.z - first[a].z));
        }
        for (const c of contactPoints(f)) low = Math.min(low, c.y);
      }
      return { slide, low };
    };
    off();
    const before = feet();
    for (const k of ENV) delete process.env[k];
    const after = feet();
    expect(after.slide).toBeLessThan(before.slide + 0.02);
    expect(after.low).toBeGreaterThan(-0.01);
  });
});
