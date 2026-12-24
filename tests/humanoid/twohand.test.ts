// A camera at the eye, a game controller on the sofa, a baby in the arms (mlb.ts cameraProg / babyProg, table.ts
// gameProgram, compile.ts mlbSegment / tableSegment, props.ts camera / baby / gamepad / gaming). docs/twohand.md.
// With HUMANOID_CAMERA=0 / HUMANOID_GAMEPAD=0 / HUMANOID_BABY=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { BABY_STAGING, CAMERA_STAGING, mlbOf, mlbRunOf, type ClipMlb } from '../../src/humanoid/mlb.js';
import { GAMEPAD_STAGING, tableOf, tableRunOf, type ClipTable } from '../../src/humanoid/table.js';
import { phoneOf } from '../../src/humanoid/phone.js';
import { mlbPart, tablePart } from '../../src/humanoid/direct/selfcorrect.js';
import { twoHandMetrics } from '../../scripts/twohand-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/hold2/before, seed 7201)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const cam = decision('take a photo with a camera', [
  beat(0, { left_arm: 'reach_forward', right_arm: 'reach_forward' }, t(900, 400)),
  beat(1, { head: 'look_down' }, t(800, 600)),
], ['raises the camera to the eye', 'looks at the photo']);
const game = decision('play video games with a controller', [
  beat(0, { legs: 'sit', left_arm: 'reach_down', right_arm: 'reach_down' }, t(1000, 600)),
  beat(1, { spine: 'lean_forward' }, t(900, 900)),
], ['sits down holding the controller', 'leans in, thumbs racing']);
const baby = decision('rock a baby in your arms', [
  beat(0, { left_arm: 'cross_chest', right_arm: 'cross_chest' }, t(900, 800)),
  beat(1, { spine: 'sway_side' }, t(1200, 900)),
], ['cradles the baby against the chest', 'rocks gently side to side']);

/** Runs f with the staging off (restoring whatever it was). */
const old = <T>(f: () => T): T => {
  const was = [CAMERA_STAGING.on, GAMEPAD_STAGING.on, BABY_STAGING.on];
  CAMERA_STAGING.on = GAMEPAD_STAGING.on = BABY_STAGING.on = false;
  try { return f(); } finally { [CAMERA_STAGING.on, GAMEPAD_STAGING.on, BABY_STAGING.on] = was; }
};
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const mlbOfClip = (c: HumanoidClip) => (c as { mlb?: ClipMlb[] }).mlb?.[0];
const tableOfClip = (c: HumanoidClip) => (c as { table?: ClipTable[] }).table?.[0];
const heldOf = (c: HumanoidClip, o: string) => (c as { held?: { object: string; mlb?: { path: number[][] } }[] }).held?.find((h) => h.object === o);

describe('camera / controller / baby words', () => {
  it('names a camera, a video game and a baby in the arms', () => {
    for (const p of ['take a photo with a camera', 'take a picture', 'photograph something', 'snap a photo', 'take pictures of the sunset', 'use a camera']) expect(mlbOf(p)?.kind, p).toBe('camera');
    for (const p of ['play video games with a controller', 'play video games', 'game on the console', 'play the xbox', 'play video games on the couch']) expect(tableOf(p)?.kind, p).toBe('game');
    for (const p of ['rock a baby in your arms', 'hold a baby', 'cradle a baby', 'rock a baby to sleep', 'soothe a crying baby']) expect(mlbOf(p)?.kind, p).toBe('baby');
  });
  it('leaves look-alikes alone, and the phone (a selfie, a photo with the phone) to phone.ts', () => {
    for (const p of ['camera shy', 'photographic memory', 'smile for the camera', 'look at the camera', 'pose for a photo', 'paint a picture', 'take a shot of tequila', 'get the picture', 'take a photo with your phone', 'take a selfie', 'baby steps', 'cry like a baby', 'sleep like a baby', 'rock out', 'rock and roll', 'rock climb', 'hold me baby', 'babysit', 'game over', 'play the game of life'])
      expect(mlbOf(p), p).toBeUndefined();
    for (const p of ['game over', 'play the game of life', 'play a board game', 'play cards', 'play the piano']) expect(tableOf(p), p).toBeUndefined();
    expect(phoneOf('take a selfie')?.kind).toBe('selfie');
  });
});

describe('runs', () => {
  it('stage the whole clip; self-correct keeps every part; off = the old clip', () => {
    expect(mlbRunOf(cam)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    expect(tableRunOf(game)?.spec.kind).toBe('game');
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) { expect(mlbPart(baby, 1, p)).toBe(true); expect(tablePart(game, 0, p)).toBe(true); }
    for (const d of [cam, baby]) {
      expect(old(() => mlbRunOf(d))).toBeUndefined();
      expect(old(() => mlbOfClip(compileClip(d)))).toBeUndefined();
    }
    expect(old(() => tableRunOf(game))).toBeUndefined();
    expect(old(() => tableOfClip(compileClip(game)))).toBeUndefined();
  });
});

describe('a camera', () => {
  it('raises a DSLR from the strap to the right eye with the elbows tucked, zooms, shoots 3-4 frames, reviews the back screen, lowers it', () => {
    const c = clipOf(cam);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('camera');
    expect(f.shots!.length).toBeGreaterThanOrEqual(3);
    expect(f.zooms!.length).toBe(2);
    for (const k of ['raise', 'shot1', 'shot2', 'review', 'lower']) expect(f.phases?.[k], k).toBeDefined();
    expect(f.dyn.length).toBeGreaterThanOrEqual(2);
    expect(heldOf(c, 'camera')!.mlb!.path[0].length).toBe(1 + 6 * 3);
    expect(c.durationMs).toBeLessThanOrEqual(15000);
    const m = twoHandMetrics(c, cam)!;
    expect(m.atEyeMs).toBeGreaterThanOrEqual(5000);
    expect(m.eyecupCm as number).toBeLessThanOrEqual(1);
    expect(m.gripCm as number).toBeLessThanOrEqual(1);
    expect(m.lensCm as number).toBeLessThanOrEqual(1);
    expect(m.elbowOutCm).toBeLessThanOrEqual(2);
    expect(m.reviewMs).toBeGreaterThanOrEqual(900);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('a video game', () => {
  it('sits on the sofa facing a TV, the controller in both hands at the belly, presses, leans into turns, an ending', () => {
    const c = clipOf(game);
    const f = tableOfClip(c)!;
    expect(f.kind).toBe('game');
    expect(f.taps!).toBeGreaterThanOrEqual(40);
    expect(f.tilts!.length).toBeGreaterThanOrEqual(2);
    expect(f.excite).toBeDefined();
    expect(['win', 'lose']).toContain(f.end);
    expect(heldOf(c, 'gamepad')!.mlb!.path[0].length).toBe(1 + 5 * 3);
    const m = twoHandMetrics(c, game)!;
    expect(m.seatedMs).toBeGreaterThanOrEqual(c.durationMs - 100);
    expect(m.onFloorMs).toBe(0);
    expect(m.gripMs).toBeGreaterThanOrEqual(8000);
    expect(m.padCm as number).toBeLessThanOrEqual(1);
    expect(m.thumbHz).toBeGreaterThanOrEqual(3);
    expect(m.swayDeg).toBeGreaterThanOrEqual(8);
    expect(m.tv).toBe('yes');
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('a baby in the arms', () => {
  it('cradles a swaddled baby from the start (the head by the left elbow), rocks ~0.5-0.8 Hz with the weight shifting, looks down, pats', () => {
    const c = clipOf(baby);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('baby');
    expect(f.t0).toBe(0);
    expect(f.pats!.length).toBeGreaterThanOrEqual(4);
    expect(f.rocks!.length).toBeGreaterThanOrEqual(10);
    for (const k of ['rock', 'pat', 'sleep', 'still']) expect(f.phases?.[k], k).toBeDefined();
    const m = twoHandMetrics(c, baby)!;
    expect(m.cradleMs).toBeGreaterThanOrEqual(c.durationMs - 100);
    expect(m.elbowCm as number).toBeLessThanOrEqual(11);
    expect(m.palmCm as number).toBeLessThanOrEqual(2.5);
    expect(m.rockHz).toBeGreaterThanOrEqual(0.45);
    expect(m.rockHz).toBeLessThanOrEqual(0.8);
    expect(m.rockCm).toBeGreaterThanOrEqual(2.5);
    expect(m.headDownDeg).toBeGreaterThanOrEqual(25);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});
