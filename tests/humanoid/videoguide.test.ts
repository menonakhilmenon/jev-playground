import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { composePose } from '../../src/humanoid/compile.js';
import { JOINTS, type BodyPart, type Euler, type JointName } from '../../src/humanoid/types.js';
import { MP, ourLandmarks, type BodyLandmarks, type MpLandmark } from '../../src/humanoid/imagekeys/landmarks.js';
import { poseError } from '../../src/humanoid/imagekeys/accuracy.js';
import { jointsToParams } from '../../src/humanoid/imagekeys/bins.js';
import { bridge, chooseFlips, cleanTrack, mirrored, type FrameDet } from '../../src/humanoid/videoguide/track.js';
import { flightLift, trackToMotion } from '../../src/humanoid/videoguide/motion.js';
import { alignToBeats, denseClip, fitEasing, keysToClip, selectKeys } from '../../src/humanoid/videoguide/keys.js';
import { fillPose, filledParts } from '../../src/humanoid/videoguide/fill.js';
import { candidateFrames, engineTiming, parseKeyAnswers, parseTimingAnswers } from '../../src/humanoid/videoguide/choose.js';
import { sampleClip } from '../../src/humanoid/sample.js';

/** Our landmark set -> MediaPipe world landmarks (hip-centred, +y down, +z away from the camera). */
function toMpWorld(l: BodyLandmarks, vis = 0.99): MpLandmark[] {
  const hip = l.lHip.clone().add(l.rHip).multiplyScalar(0.5);
  const out: MpLandmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: vis }));
  const put = (i: number, v: Vector3) => { const p = v.clone().sub(hip); out[i] = { x: p.x, y: -p.y, z: -p.z, visibility: vis }; };
  put(MP.nose, l.nose); put(MP.lEar, l.lEar); put(MP.rEar, l.rEar);
  put(MP.lShoulder, l.lShoulder); put(MP.rShoulder, l.rShoulder); put(MP.lElbow, l.lElbow); put(MP.rElbow, l.rElbow);
  put(MP.lWrist, l.lWrist); put(MP.rWrist, l.rWrist);
  put(MP.lIndex, l.lHand); put(MP.lPinky, l.lHand); put(MP.rIndex, l.rHand); put(MP.rPinky, l.rHand);
  put(MP.lHip, l.lHip); put(MP.rHip, l.rHip); put(MP.lKnee, l.lKnee); put(MP.rKnee, l.rKnee);
  put(MP.lAnkle, l.lAnkle); put(MP.rAnkle, l.rAnkle); put(MP.lHeel, l.lAnkle); put(MP.rHeel, l.rAnkle);
  put(MP.lFootIndex, l.lToe); put(MP.rFootIndex, l.rToe);
  return out;
}

/** Orthographic "camera" image (normalized): x right, y down, 2.2 m tall frame; rootY lifts the whole body. */
function toImage(l: BodyLandmarks, rootY = 0): MpLandmark[] {
  const w = toMpWorld(l);
  // world (ours) y of each landmark: undo the hip-centring using the hip height
  const hipY = l.lHip.clone().add(l.rHip).multiplyScalar(0.5).y + rootY;
  return w.map((p) => ({ x: 0.5 + p.x / 2.2, y: 1 - (hipY - p.y) / 2.2, z: 0, visibility: p.visibility }));
}

const lerpJ = (a: Record<JointName, Euler>, b: Record<JointName, Euler>, u: number) => Object.fromEntries(JOINTS.map((j) => [j, a[j].map((x, i) => x + (b[j][i] - x) * u) as Euler])) as Record<JointName, Euler>;
const REST = composePose({}).joints;
const UP = composePose({ right_arm: 'raise_overhead' }).joints;

/** rest (hold 0.5 s) -> arm up (1 s) -> hold 0.5 s -> down (1 s), at 30 fps, as detections. */
function synthDets(): { dets: FrameDet[]; truth: Record<JointName, Euler>[] } {
  const truth: Record<JointName, Euler>[] = [];
  const ease = (u: number) => u * u * (3 - 2 * u);
  for (let i = 0; i <= 90; i++) {
    const t = i / 30;
    const u = t < 0.5 ? 0 : t < 1.5 ? ease(t - 0.5) : t < 2 ? 1 : ease(Math.max(0, 1 - (t - 2)));
    truth.push(lerpJ(REST, UP, u));
  }
  const dets = truth.map((j, i) => { const l = ourLandmarks(j); return { tMs: Math.round((i * 1000) / 30), world: toMpWorld(l), image: toImage(l) }; });
  return { dets, truth };
}

describe('videoguide: track clean-up', () => {
  it('Viterbi undoes isolated front/back flips and keeps a camera-facing reading', () => {
    const sets = Array.from({ length: 20 }, () => ourLandmarks(REST));
    const noisy = sets.map((l, i) => (i % 7 === 3 ? mirrored(l) : l));
    expect(chooseFlips(noisy, 'auto').filter((f, i) => f !== (i % 7 === 3)).length).toBe(0);
    // all frames read facing away: the camera prior flips them all
    expect(chooseFlips(sets.map(mirrored), 'camera').every(Boolean)).toBe(true);
  });
  it('bridges short low-visibility gaps by interpolation and leaves long ones', () => {
    const vals = [0, 1, 2, 3, 4, 5].map((x) => new Vector3(x, 0, 0));
    const r = bridge(vals.map((v, i) => (i === 2 || i === 3 ? new Vector3(99, 0, 0) : v)), [1, 1, 0, 0, 1, 1], 0.5, 2);
    expect(r.vals[2].x).toBeCloseTo(2);
    expect(r.vals[3].x).toBeCloseTo(3);
    expect(r.conf[2]).toBeCloseTo(0.8);
    const long = bridge(vals, [1, 0, 0, 0, 0, 1], 0.5, 2);
    expect(long.vals[2].x).toBe(2);
  });
  it('clean track -> motion reproduces the synthetic poses (direction error < 6 deg)', () => {
    const { dets, truth } = synthDets();
    const motion = trackToMotion(cleanTrack(dets, { facing: 'camera', smoothMs: 0 }), { aspect: 1 });
    const errs = motion.frames.map((f, i) => poseError({ joints: truth[i] }, { joints: f.joints }).mean);
    expect(Math.max(...errs)).toBeLessThan(6);
    // standing in place: no travel, feet planted
    const last = motion.frames[motion.frames.length - 1];
    expect(Math.hypot(last.root.x, last.root.z)).toBeLessThan(0.05);
    expect(motion.frames.every((f) => f.contact.l && f.contact.r)).toBe(true);
  });
  it('missing detections are filled from neighbours', () => {
    const { dets } = synthDets();
    dets[10] = { ...dets[10], world: null, image: null };
    const tr = cleanTrack(dets, { facing: 'camera' });
    expect(tr[10].missing).toBe(true);
    expect(tr[10].conf.nose).toBeGreaterThan(0.5);
  });
  it('flight lift: a whole-body rise in the image above the local floor becomes root lift', () => {
    const l = ourLandmarks(REST);
    const track = Array.from({ length: 30 }, (_, i) => ({ tMs: i * 33, image: toImage(l, i >= 12 && i < 18 ? 0.2 : 0) })) as never;
    const lift = flightLift(track, 1);
    expect(lift[5]).toBe(0);
    expect(lift[14]).toBeGreaterThan(0.12);
    expect(lift[14]).toBeLessThan(0.26);
  });
});

describe('videoguide: keys', () => {
  const { dets } = synthDets();
  const motion = trackToMotion(cleanTrack(dets, { facing: 'camera' }), { aspect: 1 });
  it('code keys land on the holds / extremes (within 120 ms)', () => {
    const keys = selectKeys(motion);
    const near = (t: number) => Math.min(...keys.map((k) => Math.abs(k.tMs - t)));
    for (const t of [500, 1500, 2000, 3000]) expect(near(t)).toBeLessThanOrEqual(120);
    expect(keys.length).toBeLessThan(12);
  });
  it('the key clip reproduces the motion it was cut from', () => {
    const keys = selectKeys(motion);
    const clip = keysToClip('raise', motion, keys, { idle: 0, overlap: 0 });
    const errs = motion.frames.map((f) => poseError({ joints: f.joints }, sampleClip(clip, f.tMs - motion.frames[0].tMs)).mean);
    expect(errs.reduce((a, b) => a + b, 0) / errs.length).toBeLessThan(4);
  });
  it('fitted easing of a smoothstep segment is not linear', () => {
    const keys = selectKeys(motion);
    const a = keys.find((k) => Math.abs(k.tMs - 500) < 120)!, b = keys.find((k) => Math.abs(k.tMs - 1500) < 120)!;
    const fit = fitEasing(motion, a.index, b.index);
    expect(fit.easing).not.toBe('linear');
  });
  it('dense playback keeps every frame, recorded', () => {
    const c = denseClip('x', motion);
    expect(c.keys.length).toBe(motion.frames.length);
    expect(c.recorded).toBe(true);
  });
  it('beat alignment snaps near-beat keys only', () => {
    expect(alignToBeats([0, 480, 760, 1010], 500, 0, 60)).toEqual([0, 500, 760, 1000]);
  });
});

describe('videoguide: decision-model fill-in and key choice', () => {
  const motion = trackToMotion(cleanTrack(synthDets().dets, { facing: 'camera' }), { aspect: 1 });
  const video = composePose({ right_arm: 'wave', left_arm: 'raise_overhead' }).joints;
  const bins = jointsToParams(composePose({ spine: 'bow', head: 'look_down', legs: 'crouch' }).joints);
  it("'theory' takes head, trunk and knees from the bins and keeps the video arm directions", () => {
    const out = fillPose(video, bins, { policy: 'theory' });
    // arms keep the video's world (body-frame) directions although the trunk was re-bent
    const e = poseError({ joints: video }, { joints: out });
    expect(e.perGroup.upper_arm).toBeLessThan(3);
    expect(e.perGroup.forearm).toBeLessThan(3);
    expect(out.chest[0] + out.spine[0] + out.hips[0]).toBeCloseTo(bins.spine.lean, 0);
    expect(out.l_knee[0]).toBeCloseTo(bins.leftLeg.kneeFlex, 0);
    expect(out.neck[0] + out.head[0]).toBeCloseTo(bins.head.pitch, 0);
  });
  it('low-confidence arms come from the bins; verified policy leaves matching parts alone', () => {
    const lowArm = fillPose(video, bins, { policy: 'theory', conf: { right_arm: 0.1 } });
    expect(lowArm.r_shoulder).not.toEqual(video.r_shoulder);
    const ver = fillPose(video, bins, { policy: 'verified', verified: { head: 0.9, spine: 0.9, legs: 0.2, left_arm: 0.9, right_arm: 0.9 } });
    expect(ver.chest).toEqual(video.chest);
    expect(ver.l_knee).not.toEqual(video.l_knee);
    expect(filledParts({ policy: 'verified', verified: { legs: 0.2 } as Partial<Record<BodyPart, number>> })).toEqual(['legs']);
  });
  it('key / timing answers map to keys and engine times', () => {
    const cands = candidateFrames(motion.frames, 333, 24);
    expect(cands[0]).toBe(0);
    expect(cands[cands.length - 1]).toBe(motion.frames.length - 1);
    const byName: Record<string, never> = {};
    cands.forEach((_, i) => ((byName as Record<string, unknown>)[`frame_${i + 1}_key`] = { type: 'predicate', name: '', probability: i === 4 ? 0.9 : 0.1 }));
    const { keep } = parseKeyAnswers({ byName }, cands);
    expect(keep).toEqual([cands[0], cands[4], cands[cands.length - 1]]);
    const timing = parseTimingAnswers({ byName: { [`key_5_tempo`]: { type: 'choice', name: '', choice: 'slow', confidence: 1, probabilities: [] }, [`key_5_hold`]: { type: 'choice', name: '', choice: 'long', confidence: 1, probabilities: [] } } as never }, [1, 5, cands.length]);
    expect(timing[1]).toEqual({ tempo: 'slow', hold: 'long' });
    const { keys, times } = engineTiming(motion.frames, keep, timing);
    expect(keys.length).toBe(4); // key 5 gets a hold key
    expect(times.every((t, i) => i === 0 || t > times[i - 1])).toBe(true);
  });
});
