// Stepping turns and kneels (docs/turnkneel.md): a turn in place steps round in 2-3 steps (step-pivot: the stance foot
// turns on its toe while the other foot is lifted round), planted feet do not skate under the lively stance, the
// figure ends square and facing the new way.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { compileClip } from '../../src/humanoid/compile.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { TURN_PIVOT, planGait } from '../../src/humanoid/gait.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull, restJoints } from '../../src/humanoid/skeleton.js';
import type { HumanoidClip, RootMove, SequenceDecision } from '../../src/humanoid/types.js';

const old = <T>(f: () => T): T => { TURN_PIVOT.on = false; try { return f(); } finally { TURN_PIVOT.on = true; } };

function dec(prompt: string, beats: { phrase: string; root?: RootMove; turnDeg?: number; legs?: string; head?: string; spine?: string }[], lively?: { seed: number; stance: string }): SequenceDecision {
  const d = makeDecision(prompt, beats.map((b) => ({ phrase: b.phrase, ...(b.legs ? { legs: b.legs } : {}) })));
  beats.forEach((b, i) => {
    d.beats[i] = { ...d.beats[i], root: b.root ?? 'stay', tempo: 'normal', ...(b.turnDeg ? { turnDeg: b.turnDeg } : {}) };
    if (b.head) d.beats[i].poses = { ...d.beats[i].poses, head: b.head };
    if (b.spine) d.beats[i].poses = { ...d.beats[i].poses, spine: b.spine };
  });
  if (lively) d.lively = { ...lively, intensity: 'subtle', headTilt: 'level', probabilities: {}, sampled: [] } as unknown as SequenceDecision['lively'];
  return d;
}

/** Largest drift (m) of a heel / toe while it stays within 3 cm of the floor, and the foot lift-offs, over [t0, t1]. */
function contactStats(c: HumanoidClip, t0 = 0, t1 = c.durationMs): { slide: number; liftoffs: number } {
  let slide = 0, liftoffs = 0;
  const anchor: Record<string, Vector3 | undefined> = {};
  const up = { l: false, r: false };
  for (let t = t0; t <= t1; t += 10) {
    const s = sampleClip(c, t);
    const f = fkFull(s.joints, s.root);
    for (const side of ['l', 'r'] as const) {
      const a = `${side}_ankle` as const;
      const pts = { heel: new Vector3(...FOOT_HEEL).applyQuaternion(f.rot[a]).add(f.pos[a]), toe: new Vector3(...FOOT_TOE).applyQuaternion(f.rot[a]).add(f.pos[a]) };
      const lifted = Math.min(pts.heel.y, pts.toe.y) > 0.025;
      if (lifted && !up[side]) liftoffs++;
      up[side] = lifted;
      for (const [k, p] of Object.entries(pts)) {
        const key = side + k;
        if (p.y >= 0.03) { anchor[key] = undefined; continue; }
        anchor[key] ??= p.clone();
        slide = Math.max(slide, Math.hypot(p.x - anchor[key]!.x, p.z - anchor[key]!.z));
      }
    }
  }
  return { slide, liftoffs };
}

describe('stepping turns', () => {
  const gait = (turnDeg: number) => planGait({ move: 'turn_left', startJoints: restJoints(), startBase: { x: 0, z: 0, yaw: 0 }, target: restJoints(), steps: 1, strideM: 0, turnDeg, stepMs: 460, upperMs: 400, lead: 'l', swing: { l: true, r: true } });

  it('180 deg is 2 stepping moves and the closing step (the old shuffle took 4 and the closing step); 90 is 1 + 1', () => {
    expect(gait(180).footsteps.length).toBe(3);
    expect(gait(90).footsteps.length).toBe(2);
    expect(old(() => gait(180).footsteps.length)).toBe(5);
    expect(old(() => gait(90).footsteps.length)).toBe(3);
    // the inside foot opens toward the new heading first, the feet end side by side facing it
    const g = gait(180);
    expect(g.footsteps[0]).toMatchObject({ foot: 'l', yaw: 90 });
    expect(g.footsteps.slice(-2).map((s) => s.yaw)).toEqual([180, 180]);
  });

  it('the stance foot pivots on its toe while the other foot is up; the swing foot is lifted before it moves', () => {
    const g = gait(180);
    expect(g.pivots?.length).toBe(2);
    const toe = (k: number, side: 'l' | 'r') => { const fr = g.frames[k]; const f = fkFull(fr.joints, { x: fr.base.x, y: 0, z: fr.base.z, yaw: fr.base.yaw }); return new Vector3(...FOOT_TOE).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]); };
    for (const p of g.pivots!) {
      const ks = g.frames.map((f, k) => [f.tMs, k] as const).filter(([t]) => t >= p.t0 && t <= p.t1).map(([, k]) => k);
      const ref = toe(ks[0], p.foot);
      for (const k of ks) expect(toe(k, p.foot).distanceTo(ref)).toBeLessThan(0.012);
    }
    for (const w of g.swings) {
      const ks = g.frames.map((f, k) => [f.tMs, k] as const).filter(([t]) => t >= w.t0 && t <= w.t1).map(([, k]) => k);
      const ref = toe(ks[0], w.foot);
      for (const k of ks) {
        const p = toe(k, w.foot);
        if (Math.hypot(p.x - ref.x, p.z - ref.z) > 0.01 && k !== ks[ks.length - 1]) expect(p.y).toBeGreaterThan(0.02);
      }
    }
  });

  it('under the lively stance the planted feet do not skate (old shuffle: 7-10 cm), and the turn ends square', () => {
    for (const [stance, deg] of [['hip_out_left', 180], ['hip_out_right', 90]] as const) {
      const d = () => dec('turn around', [{ phrase: 'turns around on the spot', root: 'turn_left', turnDeg: deg, legs: 'stand_wide' }], { seed: deg === 180 ? 2201 : 2206, stance });
      const c = compileClip(d());
      const st = contactStats(c);
      expect(st.slide, `${stance} ${deg}`).toBeLessThan(0.015);
      expect(st.liftoffs).toBe(deg === 180 ? 3 : 2);
      expect(old(() => contactStats(compileClip(d())).slide)).toBeGreaterThan(0.03);
      const end = sampleClip(c, c.durationMs);
      expect(end.root.yaw).toBeCloseTo(deg, 0);
      const f = fkFull(end.joints, end.root);
      const fy = (s: 'l' | 'r') => { const a = `${s}_ankle` as const; const v = new Vector3(...FOOT_TOE).applyQuaternion(f.rot[a]).sub(new Vector3(...FOOT_HEEL).applyQuaternion(f.rot[a])); return Math.atan2(v.x, v.z) * 180 / Math.PI; };
      // both feet face the new way (the lively stance turns them out a little either side)
      for (const s of ['l', 'r'] as const) expect(Math.abs(((fy(s) - deg + 540) % 360) - 180)).toBeLessThan(25);
    }
  });

  it('a look / twist toward the turn picked for "turns left" is not held after it (the head and chest lead the turn)', () => {
    const c = compileClip(dec('turn around', [{ phrase: 'turns around on the spot', root: 'turn_left', turnDeg: 180, head: 'look_left', spine: 'twist_left' }]));
    const end = c.keys[c.keys.length - 1].joints;
    expect(Math.abs(end.head[1]) + Math.abs(end.neck[1]) + Math.abs(end.chest[1]) + Math.abs(end.spine[1])).toBeLessThan(3);
    // the words ask for a look: kept
    const l = compileClip(dec('turn and look left', [{ phrase: 'turns and looks over the left shoulder', root: 'turn_left', turnDeg: 90, head: 'look_left' }]));
    expect(l.keys[l.keys.length - 1].joints.head[1]).toBeGreaterThan(20);
    // the head faces ahead of the pelvis while turning
    const mid = sampleClip(c, c.durationMs * 0.35);
    const fm = fkFull(mid.joints, mid.root);
    const yaw = (q: import('three').Quaternion) => { const v = new Vector3(0, 0, 1).applyQuaternion(q); return Math.atan2(v.x, v.z) * 180 / Math.PI; };
    expect(yaw(fm.rot.head) - yaw(fm.rot.hips)).toBeGreaterThan(8);
  });
});
