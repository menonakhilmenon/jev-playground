// Two-handed tool work (tool.ts, compile.ts toolSegment, selfcorrect.ts toolPart). docs/tool.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { TOOL_STAGING, toolOf, toolRunOf } from '../../src/humanoid/tool.js';
import { toolPart } from '../../src/humanoid/direct/selfcorrect.js';
import { toolMetrics } from '../../scripts/tool-metrics.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/index.js';
import { sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { fkFull } from '../../src/humanoid/skeleton.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/tool/before, seed 4001)
const fwd = { head: 'look_down', spine: 'lean_forward' };
const sweep = decision('sweep the floor', [
  beat(0, { ...fwd, left_arm: 'hand_on_hip', right_arm: 'reach_forward' }, { timing: { moveMs: 700, holdMs: 300 } }),
  beat(1, { ...fwd, left_arm: 'hand_on_hip', right_arm: 'reach_forward', legs: 'crouch' }, { hold: 'long', timing: { moveMs: 1200, holdMs: 2400 } }),
], ['looks down and prepares to sweep', 'sweeps the floor with repeated low strokes']);
const mop = decision('mop the floor', [
  beat(0, fwd, { timing: { moveMs: 600, holdMs: 300 } }),
  beat(1, { ...fwd, left_arm: 'reach_forward', right_arm: 'reach_forward' }, { hold: 'none', timing: { moveMs: 2500, holdMs: 400 } }),
], ['looks down at the floor', 'mimes mopping the floor with repeated strokes']);
const rake = decision('rake the leaves', [
  beat(0, fwd, { timing: { moveMs: 600, holdMs: 300 } }),
  beat(1, { ...fwd, left_arm: 'reach_forward', right_arm: 'reach_forward' }, { hold: 'long', timing: { moveMs: 1200, holdMs: 1800 } }),
], ['looks down at the leaves', 'mimes raking the leaves in steady repeated strokes']);
const dig = decision('dig with a shovel', [
  beat(0, { ...fwd, left_arm: 'reach_forward', legs: 'stand_wide' }, { timing: { moveMs: 2400, holdMs: 500 } }),
], ['mimes digging with a shovel for three steady strokes']);
const paint = decision('paint a wall with a roller', [
  beat(0, { head: 'look_right', spine: 'lean_forward' }, { timing: { moveMs: 700, holdMs: 300 } }),
  beat(1, { spine: 'lean_forward', right_arm: 'reach_forward' }, { hold: 'long', timing: { moveMs: 1100, holdMs: 1800 } }),
], ['checks the wall before painting', 'mimes painting the wall with a roller']);
const row = decision('row a boat', [
  beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }, { timing: { moveMs: 1000, holdMs: 300 } }),
  beat(1, { spine: 'lean_back', left_arm: 'swing_back', right_arm: 'swing_back' }, { hold: 'long', timing: { moveMs: 800, holdMs: 2400 } }),
], ['mimes a rowing stroke', 'pulls the imaginary oars back in repeated strokes']);

const old = <T>(f: () => T): T => { TOOL_STAGING.on = false; try { return f(); } finally { TOOL_STAGING.on = true; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const metrics = (d: SequenceDecision) => toolMetrics(clipOf(d), d.prompt);
const heldOf = (c: HumanoidClip) => ((c as HumanoidClip & { held?: { object: string }[] }).held ?? []).map((h) => h.object);
const seatsOf = (c: HumanoidClip) => ((c as HumanoidClip & { seats?: { kind: string }[] }).seats ?? []).map((s) => s.kind);
const fails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass).map((r) => r.name); };

describe('tool words', () => {
  it('names the tool a prompt works with', () => {
    expect(toolOf('sweep the floor')?.kind).toBe('broom');
    expect(toolOf('use a broom')?.kind).toBe('broom');
    expect(toolOf('mop the floor')?.kind).toBe('mop');
    expect(toolOf('rake the leaves')?.kind).toBe('rake');
    expect(toolOf('dig with a shovel')?.kind).toBe('shovel');
    expect(toolOf('dig a hole')?.kind).toBe('shovel');
    expect(toolOf('shovel snow')?.kind).toBe('shovel');
    expect(toolOf('paint a wall with a roller')?.kind).toBe('roller');
    expect(toolOf('row a boat')?.kind).toBe('oars');
  });
  it('leaves the look-alikes alone', () => {
    for (const p of ['sweep someone off their feet', 'dig into the details', 'rowing an argument', 'a heated row', 'get in a row', 'sweep your hair back', 'a sweeping gesture', 'dig in your pocket', 'rake in the money', 'mop your brow', 'paint a picture', 'paint your nails', 'paddle a canoe', 'wave hello']) {
      expect(toolOf(p), p).toBeUndefined();
    }
  });
  it('stages the run of working beats; rowing is seated from the start', () => {
    expect(toolRunOf(sweep)!.beats.map((b) => b.role)).toEqual(['work', 'work']);
    expect(toolRunOf(row)!.seated).toBe(true);
    expect(toolRunOf(dig)!.seated).toBe(false);
    // a beat that walks off ends the run
    const walk = decision('sweep the floor', [sweep.beats[0], sweep.beats[1], beat(2, {}, { root: 'step_forward' })], ['looks down', 'sweeps', 'walks off']);
    expect(toolRunOf(walk)!.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    expect(old(() => toolRunOf(sweep))).toBeUndefined();
  });
  it('self-correct keeps every part of a run beat', () => {
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as BodyPart[]) expect(toolPart(dig, 0, p)).toBe(true);
    expect(old(() => toolPart(dig, 0, 'right_arm'))).toBe(false);
  });
});

describe('sweeping, mopping and raking', () => {
  it('sweep: both hands on the broom, the head on the floor, ~1 s strokes, the trunk bent', () => {
    const m = metrics(sweep);
    expect(m.grip).toBeLessThan(5);
    expect(m.head).toBeLessThan(5);
    expect(m.on).toBeGreaterThan(0.85);
    expect(m.rate).toBeGreaterThan(0.5);
    expect(m.rate).toBeLessThan(1.5);
    expect(m.trunk).toBeGreaterThan(18);
    expect(m.trunk).toBeLessThan(40);
    expect(heldOf(clipOf(sweep))).toContain('broom');
    // the old behaviour: one arm forward, nothing held, the implied head off the floor
    const o = toolMetrics(old(() => compileClip(sweep)), sweep.prompt);
    expect(o.head).toBeGreaterThan(20);
    expect(heldOf(old(() => compileClip(sweep)))).not.toContain('broom');
  });
  it('sweep: the top hand at the chest (elbow down), the lower hand by the hip', () => {
    const c = clipOf(sweep);
    const s = sampleClip(c, 3000), f = fkFull(s.joints, s.root);
    expect(f.pos.l_wrist.y).toBeLessThan(f.pos.l_shoulder.y);
    expect(f.pos.l_elbow.y).toBeLessThan(f.pos.l_wrist.y + 0.02);
    expect(f.pos.r_wrist.y).toBeLessThan(f.pos.l_wrist.y - 0.15);
  });
  it('mop and rake: the head on the floor, strokes, the props drawn', () => {
    const mm = metrics(mop), mr = metrics(rake);
    expect(mm.grip).toBeLessThan(5);
    expect(mm.on).toBeGreaterThan(0.85);
    expect(mm.n).toBeGreaterThan(3);
    expect(mr.grip).toBeLessThan(5);
    expect(mr.on).toBeGreaterThan(0.6);
    expect(mr.n).toBeGreaterThan(1);
    expect(heldOf(clipOf(mop))).toContain('mop');
    expect(heldOf(clipOf(rake))).toContain('rake');
  });
});

describe('digging, painting, rowing', () => {
  it('dig: the blade in the ground, a stomp on the step, a squat lift, a twist and a toss onto a pile', () => {
    const m = metrics(dig);
    expect(m.grip).toBeLessThan(5);
    expect(m.stomp).toBeGreaterThan(0);
    expect(m.squat).toBeGreaterThan(8);
    expect(m.twist).toBeGreaterThan(25);
    expect(heldOf(clipOf(dig))).toEqual(expect.arrayContaining(['shovel', 'dirt']));
    expect(seatsOf(clipOf(dig))).toContain('pile');
    const o = toolMetrics(old(() => compileClip(dig)), dig.prompt);
    expect(o.stomp).toBe(0);
  });
  it('roller: the roller on the wall, up and down strokes, paint left on the wall', () => {
    const m = metrics(paint);
    expect(m.grip).toBeLessThan(3);
    expect(m.head).toBeLessThan(4);
    expect(m.on).toBeGreaterThan(0.8);
    expect(m.n).toBeGreaterThan(3);
    expect(m.squat).toBeGreaterThan(10);
    expect(seatsOf(clipOf(paint))).toEqual(expect.arrayContaining(['wall', 'paint']));
    expect(heldOf(clipOf(paint))).toContain('roller');
  });
  it('row: seated in a boat, both hands on the oars, the stroke cycling', () => {
    const c = clipOf(row);
    const m = metrics(row);
    expect(m.seat).toBeGreaterThan(0.95);
    expect(m.grip).toBeLessThan(2);
    expect(m.n).toBeGreaterThan(1);
    expect(seatsOf(c)).toContain('boat');
    expect(heldOf(c).filter((h) => h === 'oar')).toHaveLength(2);
    // the catch leans forward, the finish leans back
    let lo = Infinity, hi = -Infinity;
    for (let t = 1500; t < c.durationMs - 500; t += 30) { const s = sampleClip(c, t), f = fkFull(s.joints, s.root); const dz = f.pos.neck.z - f.pos.hips.z; lo = Math.min(lo, dz); hi = Math.max(hi, dz); }
    expect(hi - lo).toBeGreaterThan(0.2);
    const o = toolMetrics(old(() => compileClip(row)), row.prompt);
    expect(o.seat).toBeLessThan(0.05);
  });
});

describe('the judge', () => {
  it('passes the Tier-1 checks on every staged tool clip', () => {
    for (const d of [sweep, mop, rake, dig, paint, row]) expect(fails(d), d.prompt).toEqual([]);
  });
});
