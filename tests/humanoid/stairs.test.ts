// Stairs and ladders (stairs.ts, compile.ts stairSegment, props.ts terrainAt, judge/checks.ts ground, selfcorrect.ts
// stairPart). docs/stairs.md.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { compileClip } from '../../src/humanoid/compile.js';
import { STAIRS_STAGING, stairKindOf, stairRunOf } from '../../src/humanoid/stairs.js';
import { STAIRS, terrainAt, rungOf, type SeatLike } from '../../src/humanoid/props.js';
import { stairPart } from '../../src/humanoid/direct/selfcorrect.js';
import { runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../../src/humanoid/skeleton.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/stairs/before, seeds 3701-3706): a march / step_*_forward walk on the flat
const up = decision('walk up the stairs', [
  beat(0, { head: 'look_up' }, { timing: { moveMs: 600, holdMs: 400 } }),
  beat(1, { spine: 'lean_forward', left_arm: 'swing_forward', right_arm: 'swing_back', legs: 'march' }, { root: 'step_forward', steps: 4, timing: { moveMs: 2400, holdMs: 400 } }),
], ['looks upward, ready to climb', 'walks forward with a climbing rhythm']);
const down = decision('walk down the stairs', [
  beat(0, { head: 'look_down' }, { timing: { moveMs: 600, holdMs: 500 } }),
  beat(1, { legs: 'march' }, { root: 'step_forward', steps: 4, timing: { moveMs: 2600, holdMs: 400 } }),
], ['looks down to check the steps', 'walks down the stairs with careful steps']);
const runUp = decision('run up the stairs', [
  beat(0, { spine: 'lean_forward', left_arm: 'swing_back', right_arm: 'swing_forward', legs: 'march' }, { root: 'step_forward', steps: 6, tempo: 'snappy', timing: { moveMs: 2000, holdMs: 300 } }),
], ['runs up the stairs']);
const ladder = decision('climb a ladder', [
  beat(0, { head: 'look_up' }, { timing: { moveMs: 600, holdMs: 400 } }),
  beat(1, { left_arm: 'raise_overhead', right_arm: 'reach_forward', legs: 'march' }, { timing: { moveMs: 2400, holdMs: 400 } }),
], ['looks upward and prepares to climb', 'alternates hands and feet to climb several rungs']);

const old = <T>(f: () => T): T => { STAIRS_STAGING.on = false; try { return f(); } finally { STAIRS_STAGING.on = true; } };
const seatsOf = (c: HumanoidClip) => (c as { seats?: SeatLike[] }).seats;

/** Per 30 fps frame: the sole points' height above the ground under them, per foot, and the ankle speed. */
function feetTrace(c: HumanoidClip) {
  const seats = seatsOf(c);
  const out: { t: number; l: number[]; r: number[]; vl: number; vr: number; rootY: number; hipFlex: { l: number; r: number } }[] = [];
  let prev: Record<'l' | 'r', Vector3> | undefined;
  for (let t = 0; t <= c.durationMs; t += 1000 / 30) {
    const s = sampleClip(c, t);
    const F = fkFull(s.joints, s.root);
    const row = { t, l: [] as number[], r: [] as number[], vl: 0, vr: 0, rootY: s.root.y, hipFlex: { l: 0, r: 0 } };
    for (const side of ['l', 'r'] as const) {
      for (const c0 of [FOOT_HEEL, FOOT_TOE]) {
        const p = new Vector3(...c0).applyQuaternion(F.rot[`${side}_ankle`]).add(F.pos[`${side}_ankle`]);
        row[side].push(p.y - terrainAt(seats, p.x, p.z, p.y));
      }
      const th = F.pos[`${side}_knee`].clone().sub(F.pos[`${side}_hip`]);
      row.hipFlex[side] = (Math.atan2(th.z, -th.y) * 180) / Math.PI;
      if (prev) row[side === 'l' ? 'vl' : 'vr'] = F.pos[`${side}_ankle`].distanceTo(prev[side]) * 30;
    }
    prev = { l: F.pos.l_ankle.clone(), r: F.pos.r_ankle.clone() };
    out.push(row);
  }
  return out;
}

describe('stair words', () => {
  it('climbs stairs / a ladder only when the prompt goes up or down them', () => {
    expect(stairKindOf('walk up the stairs')).toMatchObject({ kind: 'up', pace: 'walk' });
    expect(stairKindOf('walk down the stairs')).toMatchObject({ kind: 'down', pace: 'walk' });
    expect(stairKindOf('run up the stairs')).toMatchObject({ kind: 'up', pace: 'run' });
    expect(stairKindOf('go upstairs')).toMatchObject({ kind: 'up' });
    expect(stairKindOf('hurry downstairs')).toMatchObject({ kind: 'down', pace: 'run' });
    expect(stairKindOf('climb the staircase')).toMatchObject({ kind: 'up' });
    expect(stairKindOf('climb a ladder')).toMatchObject({ kind: 'ladder' });
    expect(stairKindOf('walk up five steps')).toMatchObject({ kind: 'up', n: 5 });
    for (const p of ['take three steps forward', 'step forward', 'sit on the stairs', 'fall down the stairs', 'point at the stairs', 'walk across the room', 'climb down a ladder']) expect(stairKindOf(p), p).toBeUndefined();
  });

  it('a get-ready beat stands at the foot of the flight, then the climb; a descent covers the clip from the top', () => {
    expect(stairRunOf(up)!.beats.map((b) => [b.beatIndex, b.role])).toEqual([[0, 'pre'], [1, 'climb']]);
    expect(stairRunOf(down)).toMatchObject({ kind: 'down', startsTop: true });
    expect(stairRunOf(down)!.beats.map((b) => [b.beatIndex, b.role])).toEqual([[0, 'pre'], [1, 'climb']]);
    expect(stairRunOf(ladder)!.beats.map((b) => b.role)).toEqual(['pre', 'climb']);
    // a beat before the climb that is not getting ready (walking to the stairs) plays as before
    const walkTo = decision('walk to the stairs and go up them', [beat(0, {}, { root: 'step_forward', steps: 3 }), beat(1, {}, { root: 'step_forward' })], ['walks over to the stairs', 'climbs up the stairs']);
    expect(stairRunOf(walkTo)!.beats.map((b) => [b.beatIndex, b.role])).toEqual([[1, 'climb']]);
    expect(old(() => stairRunOf(up))).toBeUndefined();
  });
});

describe('walking up the stairs', () => {
  const c = compileClip(up) as HumanoidClip;
  const tr = feetTrace(c);
  const H = STAIRS.n * STAIRS.rise;

  it('stands on a staircase prop and rises one riser per step to the landing (the old flat walk stays on the floor)', () => {
    const st = seatsOf(c)!.find((s) => s.kind === 'stairs')!;
    expect(st).toBeDefined();
    expect(st.n).toBe(STAIRS.n);
    expect(tr[tr.length - 1].rootY - tr[0].rootY).toBeGreaterThan(H - 0.03);
    expect(tr[tr.length - 1].rootY - tr[0].rootY).toBeLessThan(H + 0.03);
    const o = old(() => compileClip(up) as HumanoidClip);
    expect(seatsOf(o)?.some((s) => s.kind === 'stairs')).toBeFalsy();
    expect(Math.abs(sampleClip(o, o.durationMs).root.y - sampleClip(o, 0).root.y)).toBeLessThan(0.05);
  });

  it('plants the feet flat on the treads (no sinking, no hovering) and clears the nosings with a high knee', () => {
    let worstPen = 0, worstHover = 0, peakHip = 0;
    for (const r of tr) {
      for (const s of ['l', 'r'] as const) {
        worstPen = Math.min(worstPen, ...r[s]);
        const v = s === 'l' ? r.vl : r.vr;
        // planted (still): the lowest sole point on the tread
        if (v < 0.05 && r.t > 600) worstHover = Math.max(worstHover, Math.min(...r[s]));
        if (v > 0.3) peakHip = Math.max(peakHip, r.hipFlex[s]);
      }
    }
    expect(worstPen).toBeGreaterThan(-0.012);
    expect(worstHover).toBeLessThan(0.012);
    expect(peakHip).toBeGreaterThan(48);
  });

  it('passes the Tier 1 floor checks on the staircase (penetration, grounding, sliding against the treads)', () => {
    const res = runHumanoidChecks(c, sampleTrace(c, Math.ceil((c.durationMs / 1000) * 30) + 1), up);
    for (const n of ['floor_penetration', 'feet_grounded', 'foot_sliding']) expect(res.find((r) => r.name === n)!.pass, n).toBe(true);
  });

  it('self-correct keeps every staged part of the climbing beats', () => {
    expect(stairPart(up, 1, 'legs')).toBe(true);
    expect(stairPart(up, 1, 'left_arm')).toBe(true);
    expect(stairPart(up, 0, 'head')).toBe(true);
    expect(old(() => stairPart(up, 1, 'legs'))).toBe(false);
  });
});

describe('walking down and running up', () => {
  it('a descent starts on the landing, reaches down toe first and ends on the floor', () => {
    const c = compileClip(down) as HumanoidClip;
    const tr = feetTrace(c);
    const H = STAIRS.n * STAIRS.rise;
    expect(tr[0].rootY - tr[tr.length - 1].rootY).toBeGreaterThan(H - 0.03);
    // a landing: the toe touches before the heel (heel up > 3 cm while the toe is down)
    const toeFirst = tr.filter((r) => (['l', 'r'] as const).some((s) => r[s][1] < 0.01 && r[s][0] > 0.03 && (s === 'l' ? r.vl : r.vr) < 0.4)).length;
    expect(toeFirst).toBeGreaterThan(5);
    expect(Math.min(...tr.flatMap((r) => [...r.l, ...r.r]))).toBeGreaterThan(-0.012);
  });

  it('running up the stairs is quicker and leans further in than walking', () => {
    const w = compileClip(up) as HumanoidClip, r = compileClip(runUp) as HumanoidClip;
    const climbTime = (c: HumanoidClip) => {
      const ys = feetTrace(c).map((x) => x.rootY), y0 = ys[0], y1 = ys[ys.length - 1];
      const a = ys.findIndex((y) => y > y0 + 0.05), b = ys.findIndex((y) => y > y1 - 0.05);
      return b - a;
    };
    expect(climbTime(r)).toBeLessThan(climbTime(w) * 0.75);
    const lean = (c: HumanoidClip, t: number) => { const s = sampleClip(c, t); const F = fkFull(s.joints, s.root); const v = F.pos.neck.clone().sub(F.pos.hips); return (Math.atan2(v.z, v.y) * 180) / Math.PI; };
    expect(lean(r, r.durationMs * 0.45)).toBeGreaterThan(lean(w, w.durationMs * 0.5) + 4);
  });
});

describe('climbing a ladder', () => {
  it('the hands grasp rungs in front of the face, the feet stand on rungs, the body rises', () => {
    const c = compileClip(ladder) as HumanoidClip;
    const st = seatsOf(c)!.find((s) => s.kind === 'ladder')!;
    expect(st).toBeDefined();
    const s1 = sampleClip(c, c.durationMs * 0.7);
    const F = fkFull(s1.joints, s1.root);
    expect(F.pos.l_ankle.y).toBeGreaterThan(0.5);
    // the hands up on the rungs: one above the shoulders, the other at least at the chest, each near a rung
    const rungYs = Array.from({ length: st.n ?? 0 }, (_, i) => rungOf(i + 1).top - 0.016);
    const ws = (['l', 'r'] as const).map((s) => F.pos[`${s}_wrist`]);
    expect(Math.max(...ws.map((w) => w.y))).toBeGreaterThan(F.pos.l_shoulder.y);
    expect(Math.min(...ws.map((w) => w.y))).toBeGreaterThan(F.pos.chest.y);
    for (const w of ws) expect(Math.min(...rungYs.map((y) => Math.abs(y - w.y)))).toBeLessThan(0.12);
    const res = runHumanoidChecks(c, sampleTrace(c, Math.ceil((c.durationMs / 1000) * 30) + 1), ladder);
    expect(res.find((r) => r.name === 'floor_penetration')!.pass).toBe(true);
  });
});

describe('terrain', () => {
  it('is the floor without a climb prop, the treads on a staircase', () => {
    expect(terrainAt(undefined, 0.3, 1)).toBe(0);
    expect(terrainAt([{ kind: 'chair', x: 0, z: 0, yaw: 0, h: 0.44, t0: 0, t1: -1 }], 0, 0)).toBe(0);
    const st: SeatLike = { kind: 'stairs', x: 0, z: 1, yaw: 0, h: 1.36, t0: 0, t1: -1, n: 8 };
    expect(terrainAt([st], 0, 0.9)).toBe(0);
    expect(terrainAt([st], 0, 1.1)).toBeCloseTo(0.17);
    expect(terrainAt([st], 0, 1 + 2.5 * 0.28)).toBeCloseTo(0.51);
    expect(terrainAt([st], 0, 1 + 7 * 0.28 + 0.5)).toBeCloseTo(1.36);
    // turned round (a descent's flight runs toward -Z of the prop's yaw)
    const dn: SeatLike = { ...st, yaw: 180 };
    expect(terrainAt([dn], 0, 1 - 1.1)).toBeCloseTo(0.68);
  });
});
