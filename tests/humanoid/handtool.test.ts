// One-handed tool work: vacuuming and hammering (handtool.ts, compile.ts handToolSegment, props.ts HANDTOOL_HAND /
// WORKBENCH / nailHeadAt, selfcorrect.ts handToolPart). docs/handtool.md. With HUMANOID_TOOL_V2=0 (or HUMANOID_VACUUM=0 /
// HUMANOID_HAMMER=0) the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { HANDTOOL_STAGING, handToolOf, handToolRunOf } from '../../src/humanoid/handtool.js';
import { handToolPart } from '../../src/humanoid/direct/selfcorrect.js';
import { toolOf } from '../../src/humanoid/tool.js';
import { handToolMetrics } from '../../scripts/handtool-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], seed = 5501): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
  lively: { seed, stance: 'square', intensity: 'subtle', headTilt: 'level' },
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/vachammer/before, seed 5501)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const down = { head: 'look_down', spine: 'lean_forward' } as const;
const vacuum = decision('vacuum the floor', [
  beat(0, down, t(700, 300)),
  beat(1, { ...down, right_arm: 'reach_forward' }, t(1600, 400)),
], ['looks down and prepares to clean', 'mimes pushing a vacuum cleaner forward and pulling it back twice']);
const hammer = decision('hammer a nail', [
  beat(0, { ...down, left_arm: 'reach_forward' }, t(700, 300)),
  beat(1, { ...down, left_arm: 'reach_forward', right_arm: 'raise_overhead' }, t(800, 1800)),
], ['looks down to locate the nail', 'hammers the nail with three right-arm strikes']);
const hammer2 = decision('hammer a nail', hammer.beats, ['looks down to locate the nail', 'hammers the nail'], 5504);

/** Runs f with the staging off (restoring whatever it was: under HUMANOID_TOOL_V2=0 it stays off). */
const old = <T>(f: () => T): T => { const was = HANDTOOL_STAGING.on; HANDTOOL_STAGING.on = false; try { return f(); } finally { HANDTOOL_STAGING.on = was; } };
const clips = new Map<string, HumanoidClip>();
const key = (d: SequenceDecision) => `${d.prompt}#${(d as { lively?: { seed: number } }).lively?.seed}`;
const clipOf = (d: SequenceDecision) => { if (!clips.has(key(d))) clips.set(key(d), compileClip(d)); return clips.get(key(d))!; };
const m = (d: SequenceDecision) => handToolMetrics(clipOf(d), d)!;
const heldOf = (c: HumanoidClip) => (c as { held?: { object: string; side: string }[] }).held ?? [];
const seatOf = (c: HumanoidClip) => (c as { seats?: { kind: string; nail?: unknown }[] }).seats?.[0];
const hardFails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => `${r.name}: ${r.detail}`); };

describe('handtool words', () => {
  it('reads the work', () => {
    for (const p of ['vacuum the floor', 'vacuum the carpet', 'hoover', 'hoover the rug', 'vacuum the living room']) expect(handToolOf(p)?.kind, p).toBe('vacuum');
    for (const p of ['hammer a nail', 'hammer nails into a board', 'nail two boards together with a hammer']) expect(handToolOf(p)?.kind, p).toBe('hammer');
    expect(handToolOf('hammer a nail', 'left')).toMatchObject({ kind: 'hammer', side: 'l' });
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['hammer it home', 'hammer out a deal', 'get hammered', 'nail it', 'nail the interview', 'MC Hammer dance', 'do the hammer time dance', 'vacuum seal the bag', 'float in a vacuum', 'hammer throw', 'do hammer curls', 'walk forward', 'paint your nails'])
      expect(handToolOf(p), p).toBeUndefined();
  });
  it('the tool.ts prompts stay with tool.ts', () => {
    for (const p of ['sweep the floor', 'mop the floor', 'rake the leaves', 'dig a hole']) { expect(handToolOf(p), p).toBeUndefined(); expect(toolOf(p), p).toBeDefined(); }
  });
});

describe('handtool runs', () => {
  it('stage the whole clip; self-correct keeps every part', () => {
    expect(handToolRunOf(vacuum)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(handToolPart(hammer, 1, p)).toBe(true);
    expect(old(() => handToolRunOf(vacuum))).toBeUndefined();
    const was = HANDTOOL_STAGING.hammer; HANDTOOL_STAGING.hammer = false;
    try { expect(handToolRunOf(hammer)).toBeUndefined(); expect(handToolRunOf(vacuum)).toBeDefined(); } finally { HANDTOOL_STAGING.hammer = was; }
  });
});

describe('vacuuming', () => {
  it('an upright vacuum on the floor, pushed and pulled in long strokes while walking, then a turn', () => {
    const c = clipOf(vacuum);
    expect(heldOf(c).some((h) => h.object === 'vacuum')).toBe(true);
    const r = m(vacuum);
    expect(r.tool).toBe('yes');
    expect(r.floor).toBeLessThan(1.5);
    expect(r.floorMax).toBeLessThan(6);
    expect(r.strokes).toBeGreaterThanOrEqual(4);
    expect(r.len).toBeGreaterThanOrEqual(50);
    expect(r.len).toBeLessThanOrEqual(75);
    expect(r.travel).toBeGreaterThanOrEqual(1);
    expect(r.turn).toBeGreaterThanOrEqual(120);
    expect(hardFails(vacuum)).toEqual([]);
  });
});

describe('hammering', () => {
  it('at a workbench: the nail held, set with taps, then driven flush with full strokes on its head', () => {
    for (const d of [hammer, hammer2]) {
      const c = clipOf(d);
      expect(seatOf(c)?.kind).toBe('workbench');
      expect(seatOf(c)?.nail).toBeDefined();
      expect(heldOf(c).find((h) => h.object === 'hammer')?.side).toBe('r');
      const r = m(d);
      expect(r.strikes).toBeGreaterThanOrEqual(6);
      expect(r.strikes).toBeLessThanOrEqual(10);
      expect(r.missMax).toBeLessThan(1);
      expect(r.speed).toBeGreaterThanOrEqual(3);
      expect(r.speedMax).toBeLessThan(7);
      expect(r.depth).toBeGreaterThanOrEqual(4);
      expect(r.sinks).toBeGreaterThanOrEqual(6);
      expect(hardFails(d)).toEqual([]);
    }
  });
});
