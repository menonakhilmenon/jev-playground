// Boxing (box.ts, compile.ts boxSegment, selfcorrect.ts boxPart). docs/box.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { BOX_STAGING, boxOf, boxProgram, boxRunOf, punchesOf } from '../../src/humanoid/box.js';
import { boxPart } from '../../src/humanoid/direct/selfcorrect.js';
import { boxMetrics } from '../../scripts/box-metrics.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { fkFull } from '../../src/humanoid/skeleton.js';
import type { BeatDecision, BodyPart, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'snappy', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/box/before, seeds 3501-3506): cross_chest / cover_face "guards",
// point_forward punches, swing_back wind-ups, fist_pump uppercuts on stand_wide / crouch legs
const jjc = decision('jab jab cross', [
  beat(0, { spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'stand_wide' }, { timing: { moveMs: 800, holdMs: 300 } }),
  beat(1, { spine: 'lean_forward', left_arm: 'point_forward', right_arm: 'cross_chest', legs: 'stand_wide' }, { timing: { moveMs: 600, holdMs: 200 } }),
  beat(2, { spine: 'twist_left', left_arm: 'cross_chest', right_arm: 'point_forward', legs: 'stand_wide' }, { hold: 'long', timing: { moveMs: 600, holdMs: 700 } }),
], ['sets a boxing stance', 'throws two quick left jabs', 'drives a right cross forward']);
const boxer = decision('box like a boxer', [
  beat(0, { spine: 'lean_forward', left_arm: 'cover_face', right_arm: 'cover_face', legs: 'crouch' }, { timing: { moveMs: 800, holdMs: 300 } }),
  beat(1, { spine: 'twist_left', left_arm: 'point_forward', right_arm: 'point_forward', legs: 'stand_wide' }, { timing: { moveMs: 600, holdMs: 200 } }),
  beat(2, { spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'hand_on_chin', legs: 'stand_wide' }, { hold: 'long', timing: { moveMs: 700, holdMs: 800 } }),
], ['sets a boxing stance', 'shadowboxes with quick alternating straight punches', 'draws both hands back into guard and settles']);
const punch = decision('throw a punch', [
  beat(0, { spine: 'twist_right', left_arm: 'cross_chest', right_arm: 'swing_back' }, { timing: { moveMs: 700, holdMs: 300 } }),
  beat(1, { spine: 'twist_left', left_arm: 'cross_chest', right_arm: 'point_forward' }, { hold: 'long', timing: { moveMs: 600, holdMs: 900 } }),
], ['winds up for a punch', 'throws one punch straight forward']);
const upper = decision('an uppercut', [
  beat(0, { spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'rest', legs: 'stand_wide' }, { timing: { moveMs: 800, holdMs: 300 } }),
  beat(1, { spine: 'twist_right', left_arm: 'cross_chest', right_arm: 'fist_pump', legs: 'stand_wide' }, { hold: 'long', timing: { moveMs: 600, holdMs: 900 } }),
], ['sets a compact boxing stance', 'drives the right fist upward in one uppercut']);
const angry = decision('punch the air angrily', [
  beat(0, { spine: 'proud_chest', left_arm: 'cross_chest', right_arm: 'swing_back', legs: 'stand_wide' }, { timing: { moveMs: 700, holdMs: 300 } }),
  beat(1, { spine: 'twist_right', left_arm: 'cross_chest', right_arm: 'point_forward', legs: 'stand_wide' }, { timing: { moveMs: 600, holdMs: 400 } }),
  beat(2, { spine: 'proud_chest', legs: 'stand_wide' }, { hold: 'long', timing: { moveMs: 700, holdMs: 800 } }),
], ['winds up to vent the anger', 'punches the air twice with the right fist', 'drops the arm and holds a tense stance']);

const old = <T>(f: () => T): T => { BOX_STAGING.on = false; try { return f(); } finally { BOX_STAGING.on = true; } };
const J = { kind: 'straight', hand: 'lead' }, C = { kind: 'straight', hand: 'rear' };

describe('boxing words', () => {
  it('names the punches the prompt asks for, exactly', () => {
    expect(punchesOf('jab jab cross')).toEqual([J, J, C]);
    expect(punchesOf('throw a punch')).toEqual([C]);
    expect(punchesOf('an uppercut')).toEqual([{ kind: 'upper', hand: 'rear' }]);
    expect(punchesOf('a left hook')).toEqual([{ kind: 'hook', hand: 'lead' }]);
    expect(punchesOf('throw a one-two')).toEqual([J, C]);
    expect(punchesOf('throw three punches')).toEqual([J, C, J]);
    // punches unnamed or uncounted: a program
    expect(punchesOf('shadowbox')).toBeUndefined();
    expect(punchesOf('punch the air angrily')).toBeUndefined();
    expect(punchesOf('throw some punches')).toBeUndefined();
    expect(punchesOf('cross your arms')).toBeUndefined();
  });
  it('knows boxing from a box, kickboxing and a fist pump', () => {
    for (const p of ['box like a boxer', 'throw a punch', 'jab jab cross', 'shadowbox', 'punch the air angrily', 'an uppercut', 'spar with an invisible opponent']) expect(boxOf(p), p).toBeDefined();
    expect(boxOf('punch the air angrily')?.style).toBe('angry');
    expect(boxOf('box like a boxer')?.style).toBe('box');
    expect(boxOf('box southpaw')?.southpaw).toBe(true);
    for (const p of ['carry a heavy box across the room', 'pick up a box and carry it', 'do some kickboxing', 'punch the air in triumph', 'punch in at work', 'cross your arms', 'wave hello']) expect(boxOf(p), p).toBeUndefined();
  });
  it('runs over the boxing beats, ending at a beat that drops the hands', () => {
    expect(boxRunOf(jjc)?.beats.map((b) => b.role)).toEqual(['box', 'box', 'box']);
    expect(boxRunOf(angry)?.beats.map((b) => b.role)).toEqual(['box', 'box', 'drop']);
    expect(old(() => boxRunOf(jjc))).toBeUndefined();
  });
  it('builds a showcase of combos with a hook and an uppercut when nothing is named', () => {
    const run = boxRunOf(boxer)!;
    const kinds = new Set<string>();
    for (const seed of [3501, 3502, 3503, 3504, 3505, 3506]) {
      const p = boxProgram(run, seed, { endDown: false });
      expect(p.moves.filter((m) => m.kind !== 'slip' && m.kind !== 'duck').length).toBeGreaterThanOrEqual(6);
      for (const m of p.moves) kinds.add(m.kind);
    }
    expect([...kinds]).toEqual(expect.arrayContaining(['straight', 'hook', 'upper']));
  });
});

describe('boxing staging', () => {
  it('jab jab cross: three snapping punches from a guard at the chin, a staggered stance, back to the guard', () => {
    const m = boxMetrics(compileClip(jjc));
    expect(m.punches).toBe(3);
    expect(m.ext).toBeLessThan(110); // 10-90% of the extension (the whole extension 130-150 ms)
    expect(m.ret).toBeLessThan(120);
    expect(m.vPk).toBeGreaterThan(5);
    expect(m.reach).toBeGreaterThan(0.9);
    expect(m.back).toBe(1);
    expect(m.guardY).toBeGreaterThan(-13); // the fists by the cheeks (the head joint is ~5 cm above the chin)
    expect(m.guardD).toBeLessThan(36);
    expect(m.stag).toBeGreaterThan(30);
    expect(m.rot).toBeGreaterThan(35); // the cross turns the trunk
    // the old staging: point_forward / cross_chest picks, no guard, no stance
    const o = boxMetrics(old(() => compileClip(jjc)));
    expect(o.punches === 3 && o.guardY > -13 && o.stag > 30).toBe(false);
  });
  it('box like a boxer: combos, the guard between them, a light bounce', () => {
    const m = boxMetrics(compileClip(boxer));
    expect(m.punches).toBeGreaterThanOrEqual(6);
    expect(m.guardY).toBeGreaterThan(-14);
    expect(m.bnc).toBeGreaterThan(0.8);
    expect(m.bHz).toBeGreaterThan(0.7);
    const o = boxMetrics(old(() => compileClip(boxer)));
    expect(o.punches >= 6 && o.stag > 30 && o.bHz > 0.7).toBe(false);
  });
  it('throw a punch: one cross; an uppercut: one punch rising to the chin', () => {
    expect(boxMetrics(compileClip(punch)).punches).toBe(1);
    const clip = compileClip(upper);
    const m = boxMetrics(clip);
    expect(m.punches).toBe(1);
    // the rear (right) fist rises from below the chest to above the shoulder
    const ys = Array.from({ length: Math.floor(clip.durationMs / 20) }, (_, i) => { const s = sampleClip(clip, i * 20); const f = fkFull(s.joints, s.root); return f.pos.r_wrist.y - f.pos.r_shoulder.y; });
    expect(Math.min(...ys.slice(Math.floor(ys.length * 0.2)))).toBeLessThan(-0.2);
    expect(Math.max(...ys)).toBeGreaterThan(0);
  });
  it('punch the air angrily: a flurry, then the fists come down', () => {
    const clip = compileClip(angry);
    const m = boxMetrics(clip);
    expect(m.punches).toBeGreaterThanOrEqual(4);
    const s = sampleClip(clip, clip.durationMs);
    const f = fkFull(s.joints, s.root);
    expect(f.pos.l_wrist.y).toBeLessThan(f.pos.hips.y + 0.1);
  });
  it('southpaw: the right foot forward', () => {
    const sp = decision('box southpaw', jjc.beats, ['sets a boxing stance', 'throws two quick jabs', 'drives a cross forward']);
    const clip = compileClip(sp);
    const s = sampleClip(clip, 1500);
    const f = fkFull(s.joints, s.root);
    expect(f.pos.r_ankle.z - f.pos.l_ankle.z).toBeGreaterThan(0.25);
    const o = sampleClip(compileClip(jjc), 1500);
    const g = fkFull(o.joints, o.root);
    expect(g.pos.l_ankle.z - g.pos.r_ankle.z).toBeGreaterThan(0.25);
  });
  it('self-correct keeps every part of the run', () => {
    for (const part of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as BodyPart[]) expect(boxPart(jjc, 1, part)).toBe(true);
    expect(old(() => boxPart(jjc, 1, 'left_arm'))).toBe(false);
  });
});
