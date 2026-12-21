// Stage 2 rig lifter (docs/video-guided-results/lifter.md): landmark definitions, input normalisation, output
// decoding (src/humanoid/videoguide/lifter.ts) and the lifter retarget config (refine rebuild: false).
import { describe, expect, it } from 'vitest';
import { composePose } from '../../src/humanoid/compile.js';
import { MP, ourLandmarks, type MpLandmark } from '../../src/humanoid/imagekeys/landmarks.js';
import { bodySize2d, lifterInput, rigMp33, withLiftedWorld } from '../../src/humanoid/videoguide/lifter.js';
import { refineDetections } from '../../src/humanoid/videoguide/refine.js';
import type { FrameDet } from '../../src/humanoid/videoguide/track.js';

const WAVE = composePose({ right_arm: 'wave' }).joints;

/** Orthographic front image of rigMp33 (0.35 image heights per metre, hip at (0.5, 0.55)). */
function frontDet(joints = WAVE, tMs = 0, k = 0.35, aspect = 0.75): FrameDet {
  const P = rigMp33(joints);
  const hip = P[23].clone().add(P[24]).multiplyScalar(0.5);
  const image: MpLandmark[] = P.map((p) => ({ x: 0.5 + ((p.x - hip.x) * k) / aspect, y: 0.55 - (p.y - hip.y) * k, z: 0, visibility: 0.9 }));
  const world: MpLandmark[] = P.map((p) => ({ x: p.x - hip.x, y: -(p.y - hip.y), z: -(p.z - hip.z), visibility: 0.9 }));
  return { tMs, world, image };
}

describe('rig lifter landmarks', () => {
  it('rigMp33 uses ourLandmarks() definitions for every point the retarget reads', () => {
    const P = rigMp33(WAVE);
    const l = ourLandmarks(WAVE);
    const near = (a: { distanceTo(b: unknown): number }, b: unknown) => expect(a.distanceTo(b)).toBeLessThan(1e-9);
    near(P[MP.nose], l.nose); near(P[MP.lEar], l.lEar); near(P[MP.rEar], l.rEar);
    near(P[MP.lShoulder], l.lShoulder); near(P[MP.rWrist], l.rWrist); near(P[MP.lHip], l.lHip); near(P[MP.rAnkle], l.rAnkle);
    near(P[MP.lIndex].clone().add(P[MP.lPinky]).multiplyScalar(0.5), l.lHand);
    near(P[MP.rIndex].clone().add(P[MP.rPinky]).multiplyScalar(0.5), l.rHand);
    near(P[MP.lFootIndex], l.lToe); near(P[MP.rFootIndex], l.rToe);
  });

  it('input is hip-centred and invariant to image scale and position; visibility is channel 3', () => {
    const a = lifterInput([frontDet(WAVE, 0, 0.35)], 0.75).data;
    const shifted = frontDet(WAVE, 0, 0.2);
    shifted.image = shifted.image!.map((l) => ({ ...l, x: l.x + 0.1, y: l.y - 0.05 }));
    const b = lifterInput([shifted], 0.75).data;
    for (let i = 0; i < a.length; i++) expect(b[i]).toBeCloseTo(a[i], 5);
    const hipX = (a[23 * 3] + a[24 * 3]) / 2, hipY = (a[23 * 3 + 1] + a[24 * 3 + 1]) / 2;
    expect(Math.abs(hipX) + Math.abs(hipY)).toBeLessThan(1e-6);
    expect(a[2]).toBeCloseTo(0.9, 6);
    // the body size in the normalised input is 1 (one frame: the clip median is that frame)
    const p = Array.from({ length: 33 }, (_, k) => [a[k * 3], a[k * 3 + 1]] as [number, number]);
    expect(bodySize2d(p)).toBeCloseTo(1, 5);
  });

  it('missing frames copy the nearest detection with visibility 0', () => {
    const d0 = frontDet(WAVE, 0), d2 = frontDet(WAVE, 80);
    const { data, frames } = lifterInput([d0, { tMs: 40, world: null, image: null }, d2], 0.75);
    expect(frames).toBe(3);
    const f = (i: number, k: number, c: number) => data[(i * 33 + k) * 3 + c];
    expect(f(1, 15, 0)).toBeCloseTo(f(0, 15, 0), 6);
    expect(f(1, 15, 2)).toBe(0);
  });

  it('lifted detections keep the image landmarks and visibility and replace world; empty frames stay empty', () => {
    const dets: FrameDet[] = [frontDet(WAVE, 0), { tMs: 40, world: null, image: null }];
    const y = new Float32Array(2 * 33 * 3).map((_, i) => i / 1000);
    const out = withLiftedWorld(dets, y);
    expect(out[0].image).toBe(dets[0].image);
    const w = out[0].world![5];
    expect(w.x).toBeCloseTo(0.015, 6); expect(w.y).toBeCloseTo(0.016, 6); expect(w.z).toBeCloseTo(0.017, 6); expect(w.visibility).toBe(0.9);
    expect(out[1].world).toBeNull();
  });

  it('refine with rebuild: false leaves world landmarks as they are (no level)', () => {
    const dets = [frontDet(WAVE, 0), frontDet(WAVE, 40)];
    const r = refineDetections(dets, 0.75, { rebuild: false });
    expect(r.dets).toEqual(dets);
  });

  it('refine raiseAbove: a shrunk but committed depth is raised to the foreshortening bound', () => {
    const REACH = composePose({ left_arm: 'reach_forward' }).joints;
    const truth = frontDet(REACH);
    // the 3D source halves every depth (as an averaging regression does on ambiguous bones)
    const shrunk: FrameDet = { ...truth, world: truth.world!.map((l) => ({ ...l, z: l.z * 0.5 })) };
    const dets = Array.from({ length: 12 }, (_, i) => ({ ...shrunk, tMs: i * 40 }));
    const dir = (w: MpLandmark[]) => { const a = w[MP.lShoulder], b = w[MP.lElbow]; const v = [b.x - a.x, b.y - a.y, b.z - a.z]; const n = Math.hypot(...v); return v.map((x) => x / n); };
    const errDeg = (w: MpLandmark[]) => { const a = dir(w), b = dir(truth.world!); return (Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180) / Math.PI; };
    const capped = refineDetections(dets, 0.75, {}).dets[0].world!;
    const raised = refineDetections(dets, 0.75, { raiseAbove: 0.2 }).dets[0].world!;
    expect(errDeg(raised)).toBeLessThan(errDeg(capped));
    expect(errDeg(raised)).toBeLessThan(5);
  });
});
