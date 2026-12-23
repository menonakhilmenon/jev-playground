// Playing an instrument (instrument.ts, compile.ts instrumentSegment, selfcorrect.ts instrumentPart). docs/instrument.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { INSTRUMENT_STAGING, instrumentOf, instrumentRunOf, palmOf, strikePoint } from '../../src/humanoid/instrument.js';
import { instrumentPart } from '../../src/humanoid/direct/selfcorrect.js';
import { instrumentMetrics } from '../../scripts/instrument-metrics.js';
import { heldPlacement, seatPoint } from '../../src/humanoid/props.js';
import { sampleClip } from '../../src/humanoid/sample.js';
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

// the router's picks in the UI-path runs (out/instrument/before, seeds 3601-3606)
const guitar = decision('play the guitar', [
  beat(0, { head: 'look_down', spine: 'twist_left', left_arm: 'cross_chest', right_arm: 'cross_chest' }, { timing: { moveMs: 900, holdMs: 300 } }),
  beat(1, { head: 'nod', left_arm: 'cross_chest', right_arm: 'cross_chest' }, { hold: 'long', timing: { moveMs: 700, holdMs: 1800 } }),
], ['sets up an imaginary guitar', 'plays the imaginary guitar, strumming steadily with the right hand']);
const air = decision('play air guitar', [
  beat(0, { head: 'look_up', spine: 'lean_back', left_arm: 'cross_chest', legs: 'stand_wide' }, { timing: { moveMs: 500, holdMs: 2000 } }),
  beat(1, { head: 'look_up', spine: 'lean_back', left_arm: 'cross_chest', legs: 'stand_wide' }, { timing: { moveMs: 500, holdMs: 2000 } }),
  beat(2, { head: 'nod', spine: 'lean_back', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'stand_wide' }, { timing: { moveMs: 500, holdMs: 2000 } }),
], ['plays four down-up air-guitar strumming cycles', 'leans back into a sustained high-note solo', 'repeats four down-up strumming cycles with a harder riff']);
const violin = decision('play the violin', [
  beat(0, { head: 'tilt_left', spine: 'twist_left', left_arm: 'cross_chest', right_arm: 'cross_chest' }, { timing: { moveMs: 1000, holdMs: 400 } }),
  beat(1, { head: 'tilt_left', left_arm: 'cross_chest', right_arm: 'cross_chest' }, { timing: { moveMs: 1100, holdMs: 1800 } }),
  beat(2, {}, { timing: { moveMs: 800, holdMs: 800 } }),
], ['settles an imaginary violin beneath the chin and begins to play', 'bows the imaginary violin in smooth repeated strokes', 'finishes the phrase and lowers the bow arm']);
const trumpet = decision('play the trumpet', [
  beat(0, { spine: 'proud_chest', left_arm: 'reach_forward', right_arm: 'reach_forward' }, { timing: { moveMs: 900, holdMs: 300 } }),
  beat(1, { head: 'look_down', spine: 'side_bend_right', left_arm: 'reach_forward', right_arm: 'reach_forward' }, { timing: { moveMs: 1600, holdMs: 500 } }),
], ['raises an imaginary trumpet to playing position', 'plays a short trumpet phrase']);
const drums = decision('play the drums', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }, { timing: { moveMs: 700, holdMs: 300 } }),
  beat(1, { head: 'nod', spine: 'lean_forward', left_arm: 'swing_forward', right_arm: 'swing_back' }, { timing: { moveMs: 2100, holdMs: 700 } }),
], ['sets up to play', 'plays a lively drum pattern with alternating strokes']);
const piano = decision('play the piano', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }, { timing: { moveMs: 800, holdMs: 300 } }),
  beat(1, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }, { timing: { moveMs: 1400, holdMs: 1200 } }),
], ['settles into position to play', 'plays an imaginary piano with alternating hands']);

const old = <T>(f: () => T): T => { INSTRUMENT_STAGING.on = false; try { return f(); } finally { INSTRUMENT_STAGING.on = true; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const metrics = (d: SequenceDecision) => instrumentMetrics(clipOf(d), d.prompt);
const heldOf = (c: HumanoidClip) => ((c as HumanoidClip & { held?: { object: string }[] }).held ?? []).map((h) => h.object);
const seatsOf = (c: HumanoidClip) => ((c as HumanoidClip & { seats?: { kind: string }[] }).seats ?? []).map((s) => s.kind);

describe('instrument words', () => {
  it('names the instrument a prompt plays', () => {
    expect(instrumentOf('play the guitar')).toEqual({ kind: 'guitar', air: false });
    expect(instrumentOf('play air guitar')).toEqual({ kind: 'guitar', air: true });
    expect(instrumentOf('strum a ukulele')?.kind).toBe('guitar');
    expect(instrumentOf('play the drums')?.kind).toBe('drums');
    expect(instrumentOf('a drum solo')?.kind).toBe('drums');
    expect(instrumentOf('play the violin')?.kind).toBe('violin');
    expect(instrumentOf('play the fiddle')?.kind).toBe('violin');
    expect(instrumentOf('play the piano')?.kind).toBe('piano');
    expect(instrumentOf('play the trumpet')?.kind).toBe('trumpet');
  });
  it('leaves a fidget, a carried instrument and a fiddling hand alone', () => {
    expect(instrumentOf('drum your fingers on the table')).toBeUndefined();
    expect(instrumentOf('carry a guitar across the room')).toBeUndefined();
    expect(instrumentOf('push the piano')).toBeUndefined();
    expect(instrumentOf('fiddle with your phone')).toBeUndefined();
    expect(instrumentOf('type on a keyboard')).toBeUndefined();
    expect(instrumentOf('wave hello')).toBeUndefined();
  });
  it('stages the run of playing beats (a drop beat lowers; a violin\'s "bows" is playing; a seated run is seated)', () => {
    const v = instrumentRunOf(violin)!;
    expect(v.beats.map((b) => b.role)).toEqual(['play', 'play', 'drop']);
    expect(instrumentRunOf(drums)!.seated).toBe(true);
    expect(instrumentRunOf(air)!.beats.map((b) => !!b.solo)).toEqual([false, true, false]);
    // a beat that walks off ends the run
    const walk = decision('play the trumpet', [trumpet.beats[0], trumpet.beats[1], beat(2, {}, { root: 'step_forward' })], ['raises the trumpet', 'plays a phrase', 'walks off']);
    expect(instrumentRunOf(walk)!.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    expect(old(() => instrumentRunOf(guitar))).toBeUndefined();
  });
  it('self-correct keeps every part of a run beat', () => {
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as BodyPart[]) expect(instrumentPart(guitar, 1, p)).toBe(true);
    expect(old(() => instrumentPart(guitar, 1, 'right_arm'))).toBe(false);
  });
});

describe('playing the guitar', () => {
  it('holds the guitar: the fretting hand on the neck, the strumming hand over the sound hole, a strum on the beat', () => {
    const m = metrics(guitar);
    expect(m.eL).toBeLessThan(3);
    expect(m.eR).toBeLessThan(3);
    expect(m.hold).toBeGreaterThan(0.9);
    expect(m.rate).toBeGreaterThan(1.4);
    expect(m.rate).toBeLessThan(4.5);
    expect(m.amp).toBeGreaterThan(8);
    expect(m.look).toBeGreaterThan(0.08);
    expect(heldOf(clipOf(guitar))).toContain('guitar');
    // the old behaviour: crossed arms, no guitar, no strum
    const o = instrumentMetrics(old(() => compileClip(guitar)), guitar.prompt);
    expect(o.eL).toBeGreaterThan(12);
    expect(o.hold).toBeLessThan(0.1);
    expect(heldOf(old(() => compileClip(guitar)))).not.toContain('guitar');
  });
  it('the fretting elbow is bent ~90-110 deg and the hand is ~40-55 cm out along the neck', () => {
    const c = clipOf(guitar);
    const s = sampleClip(c, 3000);
    const f = fkFull(s.joints, s.root);
    const sh = f.pos.l_shoulder, el = f.pos.l_elbow, wr = f.pos.l_wrist;
    const ang = (Math.acos(sh.clone().sub(el).normalize().dot(wr.clone().sub(el).normalize())) * 180) / Math.PI;
    expect(180 - ang).toBeGreaterThan(75);
    expect(180 - ang).toBeLessThan(120);
    const g = heldPlacement({ object: 'guitar', kind: 'guitar', side: 'l', t0: 0, t1: -1 }, f);
    const palm = palmOf(f, 'l');
    expect(palm.distanceTo(g.pos)).toBeGreaterThan(0.4);
    expect(palm.distanceTo(g.pos)).toBeLessThan(0.62);
  });
  it('air guitar: no prop, a wide stance, a solo leaning back, faster strums', () => {
    const c = clipOf(air);
    const m = metrics(air);
    expect(heldOf(c)).not.toContain('guitar');
    expect(m.rate).toBeGreaterThan(3);
    const s0 = sampleClip(c, 2500), f0 = fkFull(s0.joints, s0.root);
    expect(Math.abs(f0.pos.l_ankle.x - f0.pos.r_ankle.x)).toBeGreaterThan(0.3);
    // the windmill: the strumming hand goes over the head at least once
    let over = false;
    for (let t = 0; t < c.durationMs; t += 20) { const s = sampleClip(c, t); const f = fkFull(s.joints, s.root); if (f.pos.r_wrist.y > f.pos.head.y) over = true; }
    expect(over).toBe(true);
  });
});

describe('playing the violin and the trumpet', () => {
  it('violin: the left hand under the neck, the bow sawing across the strings, the bow and violin drawn', () => {
    const m = metrics(violin);
    expect(m.eL).toBeLessThan(3);
    expect(m.eR).toBeLessThan(4);
    expect(m.hold).toBeGreaterThan(0.85);
    expect(m.rate).toBeGreaterThan(0.6);
    expect(m.amp).toBeGreaterThan(20);
    expect(heldOf(clipOf(violin))).toEqual(expect.arrayContaining(['violin', 'bow']));
    // the drop beat lowers it: the hands back down at the end
    const c = clipOf(violin);
    const s = sampleClip(c, c.durationMs), f = fkFull(s.joints, s.root);
    expect(f.pos.r_wrist.y).toBeLessThan(f.pos.hips.y + 0.1);
  });
  it('trumpet: both hands at the mouth, the bell forward, valve presses', () => {
    const m = metrics(trumpet);
    expect(m.eL).toBeLessThan(2);
    expect(m.eR).toBeLessThan(2);
    expect(m.rate).toBeGreaterThan(1.2);
    expect(heldOf(clipOf(trumpet))).toContain('trumpet');
    const o = instrumentMetrics(old(() => compileClip(trumpet)), trumpet.prompt);
    expect(o.eR).toBeGreaterThan(10);
  });
});

describe('playing the drums and the piano (seated)', () => {
  it('drums: seated on a stool at a kit, sticks striking the drums and cymbals, the kick pedal', () => {
    const c = clipOf(drums);
    const m = metrics(drums);
    expect(seatsOf(c)).toContain('drums');
    expect(heldOf(c).filter((h) => h === 'stick')).toHaveLength(2);
    expect(m.seated).toBeGreaterThan(0.95);
    expect(m.rate).toBeGreaterThan(2);
    expect(m.hold).toBeGreaterThan(0.85);
    // it opens seated (no standing up inside the kit)
    const s0 = sampleClip(c, 0), f0 = fkFull(s0.joints, s0.root);
    expect(f0.pos.hips.y).toBeLessThan(0.7);
    expect(strikePoint('snare').y).toBeGreaterThan(0.65);
    const o = instrumentMetrics(old(() => compileClip(drums)), drums.prompt);
    expect(o.seated).toBeLessThan(0.05);
  });
  it('piano: seated on a bench, both hands on the keys at ~73 cm, pressing, the head down to them', () => {
    const c = clipOf(piano);
    const m = metrics(piano);
    expect(seatsOf(c)).toContain('piano');
    expect(m.seated).toBeGreaterThan(0.95);
    expect(m.eL).toBeLessThan(2.5);
    expect(m.eR).toBeLessThan(2.5);
    expect(m.rate).toBeGreaterThan(3);
    expect(m.head).toBeGreaterThan(12);
    const seat = (c as HumanoidClip & { seats?: { x: number; z: number; yaw: number }[] }).seats![0];
    const s = sampleClip(c, 3000), f = fkFull(s.joints, s.root);
    const keys = seatPoint(seat, 0, 0.73, 0.33);
    expect(Math.abs(f.pos.l_wrist.y - keys.y)).toBeLessThan(0.12);
    const o = instrumentMetrics(old(() => compileClip(piano)), piano.prompt);
    expect(o.seated).toBeLessThan(0.05);
  });
});
