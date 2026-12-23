// Acrobatics (src/humanoid/acro.ts, docs/acro.md): a cartwheel / handstand / forward roll / backflip / splits prompt
// plays a staged whole-body move: the body goes upside down on planted hands (cartwheel, handstand), rolls over its
// back (roll), rotates in the air (flip), slides into a split; before, every run stayed upright (lunge / crouch /
// kick / jump_tuck picks).
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { compileClip, sampleClip } from '../../src/humanoid';
import { sampleTrace } from '../../src/humanoid/sample';
import { ACRO_STAGING, acroKindOf, acroRunOf } from '../../src/humanoid/acro';
import { acroPart } from '../../src/humanoid/direct/selfcorrect';
import { surfaceClearance } from '../../src/humanoid/fall';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../../src/humanoid/skeleton';
import { type SequenceDecision } from '../../src/humanoid/types';

function dec(prompt: string, beats: { action: string; legs: string; spine?: string; root?: string; arms?: string; ms?: number }[]): SequenceDecision {
  return {
    prompt,
    plan: { prompt, beats: beats.map((b, i) => ({ index: i, phrase: b.action })), source: 'llm', script: { character: { emotion: 'neutral', energy: 0.6, style: '', archetype: '', adjectives: [] }, beats: beats.map((b) => ({ action: b.action, body: {} })) } },
    beats: beats.map((b, i) => ({ beatIndex: i, poses: { head: 'neutral', spine: b.spine ?? 'lean_forward', left_arm: b.arms ?? 'raise_overhead', right_arm: b.arms ?? 'raise_overhead', legs: b.legs }, root: b.root ?? 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'long', confidence: 0.7, ...(b.ms ? { timing: { moveMs: b.ms, holdMs: 300 } } : {}) })),
    source: 'llm', confidence: 0.7, latencyMs: 0, costUsd: 0, inputTokens: 0, escalated: false,
  } as unknown as SequenceDecision;
}

const PALM = new Vector3(0, -0.075, 0.01);
function trace(d: SequenceDecision) {
  const clip = compileClip(d);
  const out = [];
  for (let t = 0; t <= clip.durationMs; t += 1000 / 30) {
    const s = sampleClip(clip, t);
    const f = fkFull(s.joints, s.root);
    const pt = (side: 'l' | 'r', v: readonly number[]) => new Vector3(...v).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]);
    const tr = f.pos.neck.clone().sub(f.pos.hips).normalize();
    out.push({
      t, s, f, P: f.pos, c: surfaceClearance(f), trunk: (Math.acos(Math.max(-1, Math.min(1, tr.y))) * 180) / Math.PI,
      palm: { l: PALM.clone().applyQuaternion(f.rot.l_wrist).add(f.pos.l_wrist), r: PALM.clone().applyQuaternion(f.rot.r_wrist).add(f.pos.r_wrist) },
      heel: { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) }, toe: { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) },
    });
  }
  return { clip, out };
}
type T = ReturnType<typeof trace>['out'][number];
const handDown = (x: T, s: 'l' | 'r') => Math.min(x.P[`${s}_wrist`].y - 0.03, x.palm[s].y - 0.016) < 0.025;
const footDown = (x: T, s: 'l' | 'r') => Math.min(x.heel[s].y, x.toe[s].y) < 0.03;
const standing = (x: T) => x.P.hips.y > 0.85 && (['l', 'r'] as const).every((s) => x.heel[s].y < 0.02 && x.toe[s].y < 0.02);
const judge = (clip: ReturnType<typeof compileClip>, d: SequenceDecision) => runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((r) => !r.pass);

const CARTWHEEL = dec('do a cartwheel', [
  { action: 'winds up for a cartwheel', legs: 'stand' },
  { action: 'throws a cartwheel-like sweep to the left', legs: 'lunge_left', spine: 'side_bend_left' },
  { action: 'pushes back upright and settles', legs: 'stand', spine: 'upright', arms: 'rest' },
]);

describe('acro: words', () => {
  it('acrobatic prompts are staged; rolls of the eyes, coin flips and split decisions are not', () => {
    const cases: [string, string][] = [['do a cartwheel', 'cartwheel'], ['do two cartwheels', 'cartwheel'], ['do a handstand', 'handstand'], ['do a forward roll', 'roll'], ['do a somersault on the floor', 'roll'], ['do a backflip', 'backflip'], ['do a back tuck', 'backflip'], ['do a front flip', 'frontflip'], ['do the splits', 'splits'], ['drop into a split', 'splits'], ['do a backward roll', 'backroll']];
    for (const [p, k] of cases) expect(acroKindOf(p), p).toBe(k);
    for (const p of ['roll your eyes', 'flip a coin', 'make a split decision', 'split the bill', 'rock and roll', 'flip through a book', 'walk forward', 'stand on one leg', 'eat a banana split'])
      expect(acroKindOf(p), p).toBeUndefined();
  });
  it('the run: set-up beats, the move, the landing; repeats; self-correct keeps every part', () => {
    const r = acroRunOf(CARTWHEEL)!;
    expect(r.kind).toBe('cartwheel');
    expect(r.beats.map((b) => b.role)).toEqual(['prep', 'move', 'finish']);
    expect(r.side).toBe('l');
    expect(acroRunOf(dec('do two cartwheels', [{ action: 'cartwheels twice', legs: 'stand' }]))!.count).toBe(2);
    expect(acroPart(CARTWHEEL, 1, 'legs')).toBe(true);
    expect(acroPart(CARTWHEEL, 2, 'left_arm')).toBe(true);
    expect(acroPart(dec('wave hello', [{ action: 'waves', legs: 'stand' }]), 0, 'legs')).toBe(false);
  });
});

describe('acro: cartwheel', () => {
  it('goes fully upside down on its hands, hand-hand-foot-foot, travels sideways, ends standing (before: a lunge, never past 60 deg)', () => {
    expect(ACRO_STAGING.on).toBe(true);
    const { clip, out } = trace(CARTWHEEL);
    expect(clip.acro?.length).toBe(1);
    // inverted: the pelvis well above the head, the trunk past 170 deg
    expect(Math.max(...out.map((x) => x.trunk))).toBeGreaterThan(170);
    expect(Math.max(...out.map((x) => x.P.hips.y - x.P.head.y))).toBeGreaterThan(0.45);
    // while upside down both hands are on the floor, and neither foot is
    const top = out.filter((x) => x.trunk > 170);
    expect(top.length).toBeGreaterThan(2);
    for (const x of top) { expect(handDown(x, 'l') || handDown(x, 'r')).toBe(true); expect(footDown(x, 'l') || footDown(x, 'r')).toBe(false); }
    // the order of first contacts after the lunge: lead (left) hand, right hand, then the right foot, the left foot
    const i0 = out.findIndex((x) => x.trunk > 45);
    const first = (f: (x: T) => boolean, from: number) => out.findIndex((x, i) => i >= from && f(x));
    const hl = first((x) => handDown(x, 'l'), i0), hr = first((x) => handDown(x, 'r'), i0);
    const inv = out.findIndex((x) => x.trunk > 150);
    const fr = first((x) => footDown(x, 'r'), inv), fl = first((x) => footDown(x, 'l'), inv);
    expect(hl).toBeGreaterThan(0);
    expect(hr).toBeGreaterThan(hl);
    expect(fr).toBeGreaterThan(hr);
    expect(fl).toBeGreaterThan(fr);
    // the loaded palms do not slide (< 6 cm over a contact)
    for (const s of ['l', 'r'] as const) {
      const down = out.filter((x) => handDown(x, s) && x.trunk > 45);
      const xs = down.map((x) => x.palm[s].x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.06);
    }
    // travels to the left (+x) 1.8-2.8 m, the rotation (trunk past 45 deg) in 0.8-1.4 s
    expect(out[out.length - 1].P.hips.x - out[0].P.hips.x).toBeGreaterThan(1.8);
    expect(out[out.length - 1].P.hips.x - out[0].P.hips.x).toBeLessThan(2.8);
    const rot = out.filter((x) => x.trunk > 45).length / 30;
    expect(rot).toBeGreaterThan(0.8);
    expect(rot).toBeLessThan(1.4);
    // the legs straddle over the top (> 110 deg apart)
    const strad = Math.max(...top.map((x) => (x.P.l_ankle.clone().sub(x.P.l_hip).normalize().angleTo(x.P.r_ankle.clone().sub(x.P.r_hip).normalize()) * 180) / Math.PI));
    expect(strad).toBeGreaterThan(110);
    // never through the floor, ends standing; the judge passes
    expect(Math.min(...out.map((x) => x.c.min))).toBeGreaterThan(-0.025);
    expect(standing(out[out.length - 1])).toBe(true);
    expect(judge(clip, CARTWHEEL).map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
  });
});

const trunkMax = (out: T[]) => Math.max(...out.map((x) => x.trunk));
const minClear = (out: T[]) => Math.min(...out.map((x) => x.c.min));

describe('acro: handstand, roll, flip, splits', () => {
  it('handstand: kicks up, holds inverted on locked arms with the legs together, steps down and stands (before: <= 51 deg)', () => {
    const d = dec('do a handstand', [
      { action: 'kicks up into a handstand', legs: 'kick_right', spine: 'lean_forward' },
      { action: 'holds the handstand, wobbling', legs: 'stand' },
      { action: 'steps down and stands', legs: 'stand', spine: 'upright', arms: 'rest' },
    ]);
    const { clip, out } = trace(d);
    const top = out.filter((x) => x.trunk > 160);
    // held upside down >= 1.2 s, both hands on the floor, no foot on it, the legs together (ankles < 25 cm apart)
    expect(top.length / 30).toBeGreaterThan(1.2);
    for (const x of top) {
      expect(handDown(x, 'l') && handDown(x, 'r')).toBe(true);
      expect(footDown(x, 'l') || footDown(x, 'r')).toBe(false);
      expect(x.P.l_ankle.distanceTo(x.P.r_ankle)).toBeLessThan(0.25);
      expect(x.P.hips.y - x.P.head.y).toBeGreaterThan(0.45);
    }
    // the elbows nearly straight while held (shoulder-wrist > 0.47 m of the 0.55 reach)
    const arm = Math.min(...top.map((x) => Math.min(x.P.l_shoulder.distanceTo(x.P.l_wrist), x.P.r_shoulder.distanceTo(x.P.r_wrist))));
    expect(arm).toBeGreaterThan(0.47);
    expect(minClear(out)).toBeGreaterThan(-0.03);
    expect(standing(out[out.length - 1])).toBe(true);
    expect(judge(clip, d).map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
  });

  it('forward roll: squat, hands down, over the back (hips over the head) and up to standing, ~1.2 m on', () => {
    const d = dec('do a forward roll', [
      { action: 'crouches and tucks', legs: 'squat' },
      { action: 'rolls forward over the back', legs: 'crouch', spine: 'lean_forward' },
      { action: 'comes up to stand', legs: 'stand', spine: 'upright', arms: 'rest' },
    ]);
    const { clip, out } = trace(d);
    expect(trunkMax(out)).toBeGreaterThan(170);
    // upside down near the floor (a roll, not a handstand): the pelvis below 0.75 m whenever the trunk is past 150
    for (const x of out.filter((y) => y.trunk > 150)) expect(x.P.hips.y).toBeLessThan(0.75);
    // the back on the floor at some point (the spine / chest joint within 15 cm of it)
    expect(Math.min(...out.map((x) => Math.min(x.P.spine.y, x.P.chest.y)))).toBeLessThan(0.15);
    const trav = out[out.length - 1].P.hips.z - out[0].P.hips.z;
    expect(trav).toBeGreaterThan(0.9);
    expect(trav).toBeLessThan(1.6);
    expect(minClear(out)).toBeGreaterThan(-0.025);
    expect(standing(out[out.length - 1])).toBe(true);
    expect(judge(clip, d).map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
  });

  it('backflip: crouch, take off, a full backward rotation in the air, lands on both feet with bent knees', () => {
    const d = dec('do a backflip', [
      { action: 'crouches and swings the arms', legs: 'crouch' },
      { action: 'launches into a backflip', legs: 'jump_tuck', spine: 'upright' },
      { action: 'lands and stands', legs: 'stand', spine: 'upright', arms: 'rest' },
    ]);
    const { clip, out } = trace(d);
    const air = out.filter((x) => !footDown(x, 'l') && !footDown(x, 'r') && !handDown(x, 'l') && !handDown(x, 'r'));
    expect(air.length / 30).toBeGreaterThan(0.45);
    expect(air.length / 30).toBeLessThan(0.8);
    // inverted in the air, the hips well up (CMU: the hips peak ~1.45 m)
    expect(Math.max(...air.map((x) => x.trunk))).toBeGreaterThan(165);
    expect(Math.max(...air.map((x) => x.P.hips.y))).toBeGreaterThan(1.3);
    // a backward rotation: the head goes back (-z) over the top — the head behind the hips when inverted
    const inv = air.find((x) => x.trunk > 165)!;
    expect(inv.P.head.y).toBeLessThan(inv.P.hips.y);
    const pre = out.filter((x) => x.t < air[0].t);
    const mid = out.filter((x) => x.t > air[0].t && x.trunk > 60 && x.trunk < 120)[0];
    // a quarter of the way round the chest faces up (back rotation), not down
    expect(mid.P.neck.z).toBeLessThan(mid.P.hips.z + 0.05);
    expect(pre.length).toBeGreaterThan(10);
    // lands with both feet together, knees bent > 45 deg, ends standing behind the start
    const land = out.findIndex((x) => x.t > air[air.length - 1].t);
    const knee = (x: T, s: 'l' | 'r') => 180 - (x.P[`${s}_hip`].clone().sub(x.P[`${s}_knee`]).angleTo(x.P[`${s}_ankle`].clone().sub(x.P[`${s}_knee`])) * 180) / Math.PI;
    expect(Math.max(...out.slice(land, land + 12).map((x) => Math.min(knee(x, 'l'), knee(x, 'r'))))).toBeGreaterThan(45);
    expect(out[out.length - 1].P.hips.z).toBeLessThan(out[0].P.hips.z - 0.3);
    expect(minClear(out)).toBeGreaterThan(-0.02);
    expect(standing(out[out.length - 1])).toBe(true);
    expect(judge(clip, d).map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
  });

  it('splits: slides down into a front split (legs > 140 deg apart, the seat near the floor, hands down) and stays down', () => {
    const d = dec('do the splits', [
      { action: 'slides into the splits', legs: 'lunge_left', spine: 'upright' },
      { action: 'holds the splits', legs: 'stand_wide' },
    ]);
    const { clip, out } = trace(d);
    const L = out[out.length - 1];
    const ang = (L.P.l_ankle.clone().sub(L.P.l_hip).angleTo(L.P.r_ankle.clone().sub(L.P.r_hip)) * 180) / Math.PI;
    expect(ang).toBeGreaterThan(140);
    expect(L.P.hips.y).toBeLessThan(0.35);
    // one foot ahead, one behind (a front split)
    expect(Math.abs(L.P.l_ankle.z - L.P.r_ankle.z)).toBeGreaterThan(1.2);
    expect(Math.max(L.palm.l.y, L.palm.r.y)).toBeLessThan(0.1);
    expect(minClear(out)).toBeGreaterThan(-0.02);
    expect(clip.acro?.[0].kind).toBe('splits');
    expect(judge(clip, d).map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
  });

  it('HUMANOID_ACRO off: the beats play their picks (no acro window)', () => {
    ACRO_STAGING.on = false;
    try { expect(compileClip(CARTWHEEL).acro).toBeUndefined(); } finally { ACRO_STAGING.on = true; }
  });
});
