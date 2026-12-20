import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { composePose } from '../../src/humanoid/compile.js';
import { MP, ourLandmarks, type BodyLandmarks, type MpLandmark } from '../../src/humanoid/imagekeys/landmarks.js';
import type { FrameDet } from '../../src/humanoid/videoguide/track.js';
import { DEPTH_BONES, applyDepthSign, decideSigns, mirrorDet, type DepthSamples } from '../../src/humanoid/videoguide/depthsign.js';

/** Our landmark set -> MediaPipe world landmarks (hip-centred, +y down, +z away from the camera). */
function toMpWorld(l: BodyLandmarks): MpLandmark[] {
  const hip = l.lHip.clone().add(l.rHip).multiplyScalar(0.5);
  const out: MpLandmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.99 }));
  const put = (i: number, v: Vector3) => { const p = v.clone().sub(hip); out[i] = { x: p.x, y: -p.y, z: -p.z, visibility: 0.99 }; };
  put(MP.nose, l.nose); put(MP.lEar, l.lEar); put(MP.rEar, l.rEar);
  put(MP.lShoulder, l.lShoulder); put(MP.rShoulder, l.rShoulder); put(MP.lElbow, l.lElbow); put(MP.rElbow, l.rElbow);
  put(MP.lWrist, l.lWrist); put(MP.rWrist, l.rWrist);
  put(MP.lIndex, l.lHand); put(MP.lPinky, l.lHand); put(MP.rIndex, l.rHand); put(MP.rPinky, l.rHand);
  put(MP.lHip, l.lHip); put(MP.rHip, l.rHip); put(MP.lKnee, l.lKnee); put(MP.rKnee, l.rKnee);
  put(MP.lAnkle, l.lAnkle); put(MP.rAnkle, l.rAnkle); put(MP.lHeel, l.lAnkle); put(MP.rHeel, l.rAnkle);
  put(MP.lFootIndex, l.lToe); put(MP.rFootIndex, l.rToe);
  for (const i of [1, 2, 3, 4, 5, 6, 9, 10]) out[i] = { ...out[MP.nose] };
  return out;
}
const toImage = (w: MpLandmark[]): MpLandmark[] => w.map((p) => ({ x: 0.5 + p.x * 0.4, y: 0.5 + p.y * 0.4, z: 0, visibility: p.visibility }));

/** A clip of one pose; the true world has the left forearm pointing toward the camera; MediaPipe's has it away. */
function setup(n = 10) {
  const truth = toMpWorld(ourLandmarks(composePose({}).joints));
  // left forearm: wrist 0.15 m nearer than the elbow (MediaPipe: -z = nearer)
  truth[MP.lWrist] = { ...truth[MP.lWrist], z: truth[MP.lElbow].z - 0.15 };
  for (const k of [MP.lIndex, MP.lPinky, 21]) truth[k] = { ...truth[k], z: truth[MP.lWrist].z };
  const mp = truth.map((l, k) => ([MP.lWrist, MP.lIndex, MP.lPinky, 21].includes(k) ? { ...l, z: truth[MP.lElbow].z + 0.15 } : l));
  const dets: FrameDet[] = Array.from({ length: n }, (_, i) => ({ tMs: i * 33, world: mp, image: toImage(truth) }));
  // disparity = -(true z) (nearer = higher), sampled along each bone's segment
  const zAt = (k: number) => (k === -1 ? (truth[23].z + truth[24].z) / 2 : k === -2 ? (truth[11].z + truth[12].z) / 2 : truth[k].z);
  const frame = {
    lm: truth.map((l) => -l.z),
    seg: DEPTH_BONES.map((b) => Array.from({ length: 11 }, (_, j) => -(zAt(b.a) + (j / 10) * (zAt(b.b) - zAt(b.a))) + 0.002 * Math.sin(j * 7))),
    fg: [-0.2, 0, 0.2] as [number, number, number],
  };
  const S: DepthSamples = { model: 'test', frames: dets.map(() => frame) };
  return { dets, S, truth };
}

describe('depthsign: depth-model sign for each bone', () => {
  it('decides the left forearm points toward the camera, confidently', () => {
    const { dets, S } = setup();
    const d = decideSigns(dets, S)[3];
    expect(d.l_forearm.sign).toBe(1);
    expect(d.l_forearm.conf).toBeGreaterThan(5);
  });
  it("mode 'sign' flips MediaPipe's forearm depth and keeps its magnitude; other bones unchanged", () => {
    const { dets, S } = setup();
    const r = applyDepthSign(dets, S, 1, { mode: 'sign', facing: 'auto' });
    const w = r.dets[3].world!;
    expect(w[MP.lWrist].z - w[MP.lElbow].z).toBeCloseTo(-0.15, 6);
    // the hand follows the wrist
    expect(w[MP.lIndex].z - w[MP.lWrist].z).toBeCloseTo(0, 6);
    expect(w[MP.rWrist].z).toBeCloseTo(dets[3].world![MP.rWrist].z, 6);
    expect(w[MP.lWrist].x).toBe(dets[3].world![MP.lWrist].x);
  });
  it('mirrorDet swaps sides, negates depth and is its own inverse', () => {
    const { dets } = setup();
    const m = mirrorDet(dets[0]);
    expect(m.world![MP.lWrist].z).toBeCloseTo(-dets[0].world![MP.rWrist].z, 9);
    expect(m.image![MP.lWrist].x).toBe(dets[0].image![MP.rWrist].x);
    const mm = mirrorDet(m);
    mm.world!.forEach((l, k) => expect(l.z).toBeCloseTo(dets[0].world![k].z, 9));
  });
  it("mode 'decide' leaves the detections unchanged", () => {
    const { dets, S } = setup();
    const r = applyDepthSign(dets, S, 1, { mode: 'decide', facing: 'auto' });
    expect(r.dets[0].world).toEqual(dets[0].world);
  });
});
