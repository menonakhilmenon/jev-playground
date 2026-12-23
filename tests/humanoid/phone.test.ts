// Phone calls and selfies (phone.ts, compile.ts phoneSegment, props.ts PHONE_HAND / phoneScreenOf, handlook.ts gaze kinds
// 'call' / 'selfie', selfcorrect.ts phonePart). docs/phone.md. With HUMANOID_PHONE=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { PHONE_STAGING, phoneOf, phoneRunOf } from '../../src/humanoid/phone.js';
import { handLookOf } from '../../src/humanoid/handlook.js';
import { phonePart } from '../../src/humanoid/direct/selfcorrect.js';
import { phoneMetrics } from '../../scripts/phone-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/phone/before, seed 5401)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const talk = decision('talk on the phone', [
  beat(0, { head: 'look_left', spine: 'side_bend_left', left_arm: 'hand_to_ear', right_arm: 'hand_on_hip' }, t(900, 400)),
  beat(1, { head: 'nod', spine: 'lean_forward', left_arm: 'hand_to_ear' }, t(1000, 1100)),
  beat(2, {}, t(800, 800)),
], ['brings an imaginary phone to the left ear', 'talks into the imaginary phone, then listens', 'lowers the imaginary phone and relaxes']);
const answer = decision('answer the phone', [
  beat(0, { head: 'look_right', spine: 'side_bend_right' }, t(650, 350)),
  beat(1, { head: 'tilt_right', left_arm: 'hand_on_hip', right_arm: 'hand_to_ear' }, t(1000, 800)),
], ['notices an incoming call and turns to listen', 'raises the right hand to the ear to answer']);
const make = decision('make a phone call', [
  beat(0, { head: 'look_right', spine: 'lean_forward', right_arm: 'hand_to_ear' }, t(900, 300)),
  beat(1, { head: 'shake', left_arm: 'arm_out_side', right_arm: 'hand_to_ear' }, t(900, 600)),
], ['brings the right hand to the ear to make a call', 'speaks into the call with a small nod and an open-handed gesture']);
const selfie = decision('take a selfie', [
  beat(0, { head: 'tilt_left', right_arm: 'point_forward' }, t(900, 300)),
  beat(1, { head: 'tilt_left', right_arm: 'point_forward' }, t(400, 1000)),
], ['raises the right arm to frame an imaginary selfie', 'holds a cheerful selfie pose']);
const leftTalk = decision('talk on the phone with your left hand', talk.beats, ['brings the phone up', 'talks', 'lowers it']);

/** Runs f with the staging off (restoring whatever it was: under HUMANOID_PHONE=0 it stays off). */
const old = <T>(f: () => T): T => { const was = PHONE_STAGING.on; PHONE_STAGING.on = false; try { return f(); } finally { PHONE_STAGING.on = was; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
type PhoneRec = { kind: string; side: string; ear?: number[]; screen?: number[][]; taps?: number[]; shots?: number[]; poses?: number[][]; gestures?: number; nods?: number; steps?: number[][]; ring?: number; dyn: boolean };
const phoneOfClip = (c: HumanoidClip) => (c as { phone?: PhoneRec[] }).phone?.[0];
const heldOf = (c: HumanoidClip) => (c as { held?: { object: string; kind: string; side: string; t0: number; t1: number }[] }).held ?? [];
const gazeOf = (c: HumanoidClip) => (c as { gaze?: { kind: string }[] }).gaze ?? [];

describe('phone words', () => {
  it('names the call / the selfie, the ring, the dialling and the hand', () => {
    expect(phoneOf('talk on the phone')).toMatchObject({ kind: 'call', ring: false, dial: false, side: 'r' });
    expect(phoneOf('answer the phone')).toMatchObject({ kind: 'call', ring: true });
    expect(phoneOf('pick up the phone')).toMatchObject({ kind: 'call', ring: true });
    expect(phoneOf('make a phone call')).toMatchObject({ kind: 'call', dial: true });
    expect(phoneOf('call someone')).toMatchObject({ kind: 'call', dial: true });
    expect(phoneOf('call your mom')).toMatchObject({ kind: 'call', dial: true });
    expect(phoneOf('chat on the phone happily')?.kind).toBe('call');
    expect(phoneOf('take a selfie')?.kind).toBe('selfie');
    expect(phoneOf('snap a selfie with friends')?.kind).toBe('selfie');
    expect(phoneOf('talk on the phone with your left hand')?.side).toBe('l');
  });
  it('leaves look-alikes and moving prompts alone', () => {
    for (const p of ['phone it in', 'call it a day', 'call out to a friend', 'a close call', 'selfie stick ad', 'advertise a selfie stick', 'call a dog', 'call the dog over', 'talk to someone in person', 'walk while talking on the phone', 'look at your phone', 'text someone', 'send a text', 'throw the phone', 'wave hello'])
      expect(phoneOf(p), p).toBeUndefined();
  });
  it('texting stays with the hand-look staging', () => {
    expect(handLookOf('text someone')?.kind).toBe('phone');
    expect(handLookOf('send a text')?.kind).toBe('phone');
    expect(handLookOf('talk on the phone')).toBeUndefined();
    expect(handLookOf('take a selfie')).toBeUndefined();
  });
});

describe('phone runs', () => {
  it('stage the whole clip; self-correct keeps every part', () => {
    expect(phoneRunOf(talk)?.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(phonePart(talk, 1, p)).toBe(true);
    expect(phoneRunOf(decision('wave hello', [beat(0, {})], ['waves']))).toBeUndefined();
    expect(old(() => phoneRunOf(talk))).toBeUndefined();
    expect(old(() => phoneOfClip(compileClip(talk)))).toBeUndefined();
  });
});

describe('a phone call', () => {
  it('holds the phone flat on the ear, out of the head, the free hand talking, the body shifting and turning', () => {
    const c = clipOf(talk);
    const ph = phoneOfClip(c)!;
    expect(ph).toMatchObject({ kind: 'call', side: 'r', dyn: true });
    expect(heldOf(c).find((h) => h.object === 'phone')).toMatchObject({ kind: 'call', side: 'r' });
    expect(ph.ear![1] - ph.ear![0]).toBeGreaterThan(4000);
    expect(ph.steps!.length).toBeGreaterThanOrEqual(1);
    expect(ph.nods!).toBeGreaterThanOrEqual(1);
    const m = phoneMetrics(c, talk)!;
    expect(m.phone).toBe('yes');
    expect(m.ear).toBeLessThanOrEqual(1.2);
    expect(m.atEar).toBeGreaterThan(0.3);
    expect(m.pen).toBeLessThanOrEqual(0);
    expect(m.gest).toBeGreaterThanOrEqual(4);
    expect(m.tier1).toBe('pass');
    // the call ends with a glance at the screen and a tap (the eyes on it)
    expect(ph.taps!.length).toBeGreaterThanOrEqual(1);
    expect(gazeOf(c).some((g) => g.kind === 'call')).toBe(true);
    expect(m.gaze).toBeLessThan(3);
  });
  it('answering: a ring, a look, a tap to answer; dialling: the taps first', () => {
    const a = clipOf(answer), pa = phoneOfClip(a)!;
    expect(pa.ring).toBeDefined();
    expect(pa.taps!.length).toBe(2);
    expect(pa.screen!.length).toBe(2);
    expect(phoneMetrics(a, answer)!.tier1).toBe('pass');
    const k = clipOf(make), pk = phoneOfClip(k)!;
    expect(pk.ring).toBeUndefined();
    expect(pk.taps!.length).toBeGreaterThanOrEqual(5);
    const mk = phoneMetrics(k, make)!;
    expect(mk.pen).toBeLessThanOrEqual(0);
    expect(mk.tier1).toBe('pass');
  });
  it('mirrors for the left hand', () => {
    const c = clipOf(leftTalk);
    expect(phoneOfClip(c)?.side).toBe('l');
    const m = phoneMetrics(c, leftTalk)!;
    expect(m.ear).toBeLessThanOrEqual(1.2);
    expect(m.pen).toBeLessThanOrEqual(0);
  });
});

describe('a selfie', () => {
  it('raises the phone high in front, the screen to the face, the eyes on it, a shot and a look at the photo', () => {
    const c = clipOf(selfie);
    const ph = phoneOfClip(c)!;
    expect(ph.kind).toBe('selfie');
    expect(ph.shots!.length).toBeGreaterThanOrEqual(1);
    expect(heldOf(c).find((h) => h.object === 'phone')?.kind).toBe('selfie');
    const m = phoneMetrics(c, selfie)!;
    expect(m.elev).toBeGreaterThan(33);
    expect(m.elev).toBeLessThan(52);
    expect(m.hi).toBeGreaterThan(1.5);
    expect(m.gaze).toBeLessThan(3);
    expect(m.pen).toBeLessThan(0);
    expect(m.tier1).toBe('pass');
    expect(gazeOf(c).some((g) => g.kind === 'selfie')).toBe(true);
    // the photo looked at after (a glance at the screen once the arm is down)
    expect(ph.screen!.some((w) => w[0] > ph.poses![ph.poses!.length - 1][1])).toBe(true);
  });
});
