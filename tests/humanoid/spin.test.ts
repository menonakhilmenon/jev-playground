// Spins (docs/spin.md): a spin turns the whole amount the words ask for (360 per revolution), as one turn on the toe
// of one foot (arms in, head spotting), however the plan split it over beats.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { compileClip } from '../../src/humanoid/compile.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { FOOT_TOE, fkFull, restJoints } from '../../src/humanoid/skeleton.js';
import { SPIN_STAGING, planSpin, spinBeatsOf, spotRel } from '../../src/humanoid/spin.js';
import type { HumanoidClip, RootMove, SequenceDecision } from '../../src/humanoid/types.js';

function dec(prompt: string, beats: { phrase: string; root?: RootMove; turnDeg?: number; legs?: string }[]): SequenceDecision {
  const d = makeDecision(prompt, beats.map((b) => ({ phrase: b.phrase, ...(b.legs ? { legs: b.legs } : {}) })));
  beats.forEach((b, i) => { d.beats[i] = { ...d.beats[i], root: b.root ?? 'stay', ...(b.turnDeg ? { turnDeg: b.turnDeg } : {}) }; });
  return d;
}
const off = <T>(f: () => T): T => { SPIN_STAGING.on = false; try { return f(); } finally { SPIN_STAGING.on = true; } };
const endYaw = (c: HumanoidClip) => c.keys[c.keys.length - 1].root.yaw;

// the audit's / fresh runs' plans
const halves = () => dec('spin around', [
  { phrase: 'spins halfway around to face away', root: 'turn_left', turnDeg: 180, legs: 'tiptoe' },
  { phrase: 'completes the spin to face the viewer', root: 'turn_left', turnDeg: 180 },
]);
const undo = () => dec('spin around', [
  { phrase: 'turns halfway around to the right', root: 'turn_right', turnDeg: 180, legs: 'stand_wide' },
  { phrase: 'continues the spin another half turn to face the viewer', root: 'turn_left', turnDeg: 180 },
]);

describe('spin detection', () => {
  it('a spin split over beats is one 360 on the first turning beat, the rest stay', () => {
    const m = spinBeatsOf(halves());
    expect(m.get(0)).toMatchObject({ role: 'spin', turnDeg: 360, kind: 'spin' });
    expect(m.get(1)?.role).toBe('still');
    // a right half + a left half was a turn that undid itself: one turn to the right
    expect(spinBeatsOf(undo()).get(0)).toMatchObject({ role: 'spin', turnDeg: -360 });
  });
  it('counts, kinds, wind-ups and pivot feet', () => {
    expect(spinBeatsOf(dec('spin around twice', [{ phrase: 'spins halfway around to the left', root: 'turn_left' }, { phrase: 'completes the first full turn', root: 'turn_left' }, { phrase: 'finishes the second full spin and settles' }])).get(0)?.turnDeg).toBe(720);
    const w = spinBeatsOf(dec('twirl happily', [{ phrase: 'winds up for a twirl' }, { phrase: 'twirls halfway to the left', root: 'turn_left' }, { phrase: 'completes the twirl and settles facing forward', root: 'turn_left' }]));
    expect(w.get(0)).toBeUndefined();
    expect(w.get(1)).toMatchObject({ role: 'spin', turnDeg: 360, kind: 'twirl' });
    const p = spinBeatsOf(dec('do a pirouette', [{ phrase: 'sinks into a turned-out fourth-position plié' }, { phrase: 'rises onto the left forefoot and draws the right foot to retiré' }, { phrase: 'pivots clockwise through one complete rotation', root: 'turn_right' }, { phrase: 'completes the turn facing front and lands in fourth-position plié', root: 'turn_right' }]));
    expect(p.get(2)).toMatchObject({ role: 'spin', turnDeg: -360, kind: 'pirouette', pivot: 'l' });
    expect(p.get(3)?.role).toBe('still');
  });
  it('turns that are not spins are left alone', () => {
    expect(spinBeatsOf(dec('turn around', [{ phrase: 'turns around on the spot', root: 'turn_left', turnDeg: 180 }])).size).toBe(0);
    expect(spinBeatsOf(dec('turn around and face me again', [{ phrase: 'turns around to face away', root: 'turn_left', turnDeg: 180 }, { phrase: 'turns back to face the viewer', root: 'turn_right', turnDeg: 180 }])).size).toBe(0);
    // "all the way around to face away" is half a turn: stepped round, not half a spin on one foot (it pivoted at 447 deg/s)
    expect(spinBeatsOf(dec('look behind you then turn around', [{ phrase: 'looks over the shoulder' }, { phrase: 'turns all the way around to face away', root: 'turn_left', turnDeg: 180 }])).size).toBe(0);
    expect(spinBeatsOf(dec('spin halfway', [{ phrase: 'spins all the way around to face away', root: 'turn_left', turnDeg: 180 }])).get(0)?.role).toBe('spin');
    // "... to face behind" too (it spun a full 360 on one toe and ended facing the front)
    expect(spinBeatsOf(dec('look behind you then turn around', [{ phrase: 'looks over the left shoulder' }, { phrase: 'turns all the way around to face behind', root: 'turn_left', turnDeg: 180 }])).size).toBe(0);
    expect(spinBeatsOf(dec('twirl your hair', [{ phrase: 'twirls her hair around a finger' }])).size).toBe(0);
  });
});

describe('spin staging', () => {
  it('the old engine ended "spin around" facing away or not turned at all; now a full turn, facing front', () => {
    expect(Math.abs(off(() => endYaw(compileClip(halves()))))).toBeLessThan(200);
    expect(off(() => endYaw(compileClip(undo())))).toBe(0);
    expect(endYaw(compileClip(halves()))).toBeCloseTo(360, 0);
    expect(endYaw(compileClip(undo()))).toBeCloseTo(-360, 0);
  });

  it('turns about the pivot toe: the toe stays put, the free foot is off the floor, the arms in, the head spots', () => {
    const p = planSpin({ startJoints: restJoints(), startBase: { x: 0, z: 0, yaw: 0 }, target: restJoints(), turnDeg: 360, kind: 'spin' });
    expect(p.endBase.yaw).toBe(360);
    expect(p.landed).toBe(true);
    const [a, b] = p.turnMs;
    const toe = (j: typeof p.frames[number], s: 'l' | 'r') => {
      const f = fkFull(j.joints, { ...j.base, y: 0 });
      return new Vector3(...FOOT_TOE).applyQuaternion(f.rot[`${s}_ankle`]).add(f.pos[`${s}_ankle`]);
    };
    const turning = p.frames.filter((f) => f.tMs > a + 200 && f.tMs < b - 50);
    const t0 = toe(turning[0], p.pivot);
    const free = p.pivot === 'l' ? 'r' : 'l';
    for (const f of turning) {
      const t = toe(f, p.pivot);
      expect(Math.hypot(t.x - t0.x, t.z - t0.z)).toBeLessThan(0.005);
      expect(toe(f, free).y - t.y).toBeGreaterThan(0.05);
      // elbows bent (arms pulled in)
      expect(f.joints.l_elbow[0]).toBeLessThan(-60);
    }
    // spotting: the head stays behind the body (up to the neck's range), then whips round ahead of it
    const rel = turning.map((f) => f.joints.neck[1] + f.joints.head[1] + f.joints.spine[1] + f.joints.chest[1]);
    expect(Math.min(...rel)).toBeLessThan(-60);
    expect(Math.max(...rel)).toBeGreaterThan(60);
    expect(spotRel(0, 80)).toBeCloseTo(0);
    expect(spotRel(360, 80)).toBeCloseTo(0);
  });

  it('the shown clip keeps the pivot toe still under the lively stance', () => {
    const d = halves();
    d.lively = { seed: 7, stance: 'hip_out_left', intensity: 'subtle', headTilt: 'level', probabilities: {}, sampled: [] };
    const clip = compileClip(d);
    const w = clip.real![0];
    let prev: Vector3[] | undefined, slide = 0;
    for (let t = w.t0; t <= w.t1; t += 10) {
      const s = sampleClip(clip, t);
      const f = fkFull(s.joints, s.root);
      const pts = (['l', 'r'] as const).map((sd) => new Vector3(...FOOT_TOE).applyQuaternion(f.rot[`${sd}_ankle`]).add(f.pos[`${sd}_ankle`]));
      if (prev) pts.forEach((p, i) => { if (p.y < 0.01 && prev![i].y < 0.01) slide = Math.max(slide, Math.hypot(p.x - prev![i].x, p.z - prev![i].z)); });
      prev = pts;
    }
    expect(slide).toBeLessThan(0.012);
  });
});
