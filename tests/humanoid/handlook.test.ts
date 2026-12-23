// Looking at something held in the hand (handlook.ts, compile.ts handLookSegment, sample.ts gaze pass, props.ts).
// docs/handlook.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { HANDLOOK_STAGING, handLookOf, handLookRunOf, handLookRoutine } from '../../src/humanoid/handlook.js';
import { handLookPart } from '../../src/humanoid/direct/selfcorrect.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { fkFull } from '../../src/humanoid/skeleton.js';
import { handLookMetrics } from '../../scripts/handlook-metrics.js';
import type { BeatDecision, BodyPart, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the audits (2801-2803, 3201-3206): crossed arms / hand on hip / reach picks, a canned look_down
const watch1 = decision('check your watch impatiently', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'cross_chest' }, { tempo: 'snappy', timing: { moveMs: 700, holdMs: 300 } }),
  beat(1, { head: 'look_down', spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'reach_forward' }, { tempo: 'snappy', hold: 'long', timing: { moveMs: 600, holdMs: 800 } }),
  beat(2, { head: 'look_right', spine: 'proud_chest' }, { tempo: 'snappy', hold: 'long', timing: { moveMs: 800, holdMs: 800 } }),
], ['glances down at the wrist', 'taps the watch impatiently', 'drops the arms and looks up with a tight, fed-up posture']);
const watch2 = decision('check your watch impatiently', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'hand_on_hip' }, { timing: { moveMs: 900, holdMs: 500 } }),
  beat(1, { head: 'shake', left_arm: 'cross_chest', right_arm: 'hand_on_hip' }, { tempo: 'snappy', hold: 'long', timing: { moveMs: 800, holdMs: 400 } }),
], ['raises the left wrist to check the watch', 'gives the wrist a quick second look, then lowers it']);
const time = decision('check the time', [
  beat(0, { head: 'look_down', left_arm: 'cross_chest' }, { timing: { moveMs: 800, holdMs: 700 } }),
], ['raises the wrist and checks the time']);
const phone = decision('look at your phone', [
  beat(0, { head: 'look_down', spine: 'lean_forward', right_arm: 'reach_forward' }, { timing: { moveMs: 900, holdMs: 1500 } }),
], ['raises the phone and looks at the screen']);
const book = decision('read a book', [
  beat(0, { head: 'look_down', left_arm: 'cross_chest', right_arm: 'cross_chest' }, { timing: { moveMs: 900, holdMs: 1000 } }),
  beat(1, { head: 'look_down', left_arm: 'cross_chest', right_arm: 'cross_chest' }, { hold: 'long', timing: { moveMs: 600, holdMs: 2600 } }),
], ['opens the book and holds it up', 'reads the page, eyes moving along the lines']);
const hands = decision('look at your hands', [
  beat(0, { head: 'look_down', left_arm: 'reach_forward', right_arm: 'reach_forward' }, { timing: { moveMs: 800, holdMs: 1800 } }),
], ['lifts both hands and studies the palms']);

const old = <T>(f: () => T): T => { HANDLOOK_STAGING.on = false; try { return f(); } finally { HANDLOOK_STAGING.on = true; } };

describe('hand-look words', () => {
  it('names what is looked at and which hand', () => {
    expect(handLookOf('check your watch impatiently')).toMatchObject({ kind: 'watch', side: 'l', impatient: true });
    expect(handLookOf('check the time')).toMatchObject({ kind: 'watch', impatient: false });
    expect(handLookOf('look at your phone')).toMatchObject({ kind: 'phone', side: 'r', scroll: false });
    expect(handLookOf('scroll through your phone')).toMatchObject({ kind: 'phone', scroll: true });
    expect(handLookOf('read a book')?.kind).toBe('book');
    expect(handLookOf('look at your hands')?.kind).toBe('hands');
    expect(handLookOf('check the watch on your right wrist')?.side).toBe('r');
    for (const p of ['watch the sunset', 'dance like nobody is watching', 'answer the phone', 'talk on the phone', 'read the room', 'book a flight', 'throw the book', 'clap your hands', 'wash your hands', 'wave'])
      expect(handLookOf(p)).toBeUndefined();
  });

  it('beat roles: look, look off, lower', () => {
    expect(handLookRunOf(watch1)!.beats.map((b) => b.role)).toEqual(['look', 'look', 'drop']);
    expect(handLookRunOf(watch1)!.beats[1].tapWatch).toBe(true);
    expect(handLookRunOf(watch2)!.beats.map((b) => b.role)).toEqual(['look', 'drop']);
    // a stepping first beat is not staged
    expect(handLookRunOf(decision('check your watch', [beat(0, {}, { root: 'step_forward', steps: 3 })], ['walks while checking the watch']))).toBeUndefined();
  });

  it('self-correct keeps the staged parts', () => {
    expect(handLookPart(watch1, 0, 'left_arm')).toBe(true);
    expect(handLookPart(watch1, 1, 'head')).toBe(true);
    expect(handLookPart(decision('wave', [beat(0, { right_arm: 'wave' })], ['waves']), 0, 'right_arm')).toBe(false);
  });
});

describe('the watch check', () => {
  it('old: no wrist comes up to be looked at', () => {
    for (const d of [watch1, watch2]) {
      const m = old(() => handLookMetrics(d, compileClip(d)))!;
      expect(m.looks).toBe(0);
      expect(m.bestErr).toBeGreaterThan(20);
      expect(m.taps).toBe(0);
    }
  });

  it('the forearm across the body, the face up to the eyes, the gaze on it; impatient glances, sigh, foot tap', () => {
    for (const d of [watch1, watch2]) {
      const clip = compileClip(d);
      const m = handLookMetrics(d, clip)!;
      expect(m.looks).toBeGreaterThanOrEqual(3);
      expect(m.offs).toBeGreaterThanOrEqual(1);
      expect(m.gerr).toBeLessThan(3);
      expect(m.elb).toBeGreaterThan(85); expect(m.elb).toBeLessThan(110);
      expect(Math.abs(m.fore)).toBeLessThan(20);
      expect(m.face).toBeLessThan(20);
      expect(m.hand).toBeGreaterThan(118); expect(m.hand).toBeLessThan(138);
      expect(m.dist).toBeGreaterThan(25); expect(m.dist).toBeLessThan(45);
      expect(m.hold).toBeLessThan(900);
      expect(m.taps).toBeGreaterThanOrEqual(3);
      expect(m.sigh).toBeGreaterThan(1.5);
      // it ends with the arm down
      const s = sampleClip(clip, clip.durationMs);
      expect(fkFull(s.joints, s.root).pos.l_wrist.y).toBeLessThan(1.0);
    }
  });

  it('a plain check: up, one brief hold, down; no tapping', () => {
    const clip = compileClip(time);
    const m = handLookMetrics(time, clip)!;
    expect(m.looks).toBe(1);
    expect(m.hold).toBeGreaterThanOrEqual(800);
    expect(m.taps).toBe(0);
    expect(m.sigh).toBe(0);
    const s = sampleClip(clip, clip.durationMs);
    expect(fkFull(s.joints, s.root).pos.l_wrist.y).toBeLessThan(1.0);
  });

  it('the free hand taps the watch face when the words say so', () => {
    const run = handLookRunOf(watch1)!;
    const res = handLookRoutine({ run, from: compileClip(watch1).keys[0].joints as never, rest: compileClip(watch1).keys[0].joints as never });
    const near = res.keys.some((k) => {
      const f = fkFull(k.joints, { x: 0, y: 0, z: 0, yaw: 0 });
      return f.pos.r_wrist.distanceTo(f.pos.l_wrist) < 0.16;
    });
    expect(near).toBe(true);
  });
});

describe('phone, book, hands', () => {
  it('old: never looked at', () => {
    // (a reach_forward phone hand is out at arm's length; no book is held up; the hands are never looked at)
    for (const d of [phone, book, hands]) {
      const m = old(() => handLookMetrics(d, compileClip(d)))!;
      expect(m.looks === 0 || m.dist > 45).toBe(true);
    }
  });

  it('held up in front of the eyes and looked at; props in the hands', () => {
    const p = handLookMetrics(phone, compileClip(phone))!;
    expect(p.looks).toBe(1);
    expect(p.dist).toBeGreaterThan(25); expect(p.dist).toBeLessThan(40);
    expect(p.gerr).toBeLessThan(3);
    expect(p.frac).toBeGreaterThan(0.6);
    const bc = compileClip(book);
    const b = handLookMetrics(book, bc)!;
    expect(b.looks).toBe(1);
    expect(b.frac).toBeGreaterThan(0.7);
    expect(b.dist).toBeLessThan(45);
    expect((bc as { held?: { object: string }[] }).held?.[0]?.object).toBe('book');
    expect((compileClip(phone) as { held?: { object: string }[] }).held?.[0]?.object).toBe('phone');
    const h = handLookMetrics(hands, compileClip(hands))!;
    expect(h.looks).toBe(1);
    expect(h.gerr).toBeLessThan(3);
  });

  it('a book read long enough turns a page; the hands turn over', () => {
    const r = handLookRoutine({ run: handLookRunOf(book)!, from: compileClip(book).keys[0].joints as never, rest: compileClip(book).keys[0].joints as never });
    expect(r.counts.turns).toBeGreaterThanOrEqual(1);
  });
});
