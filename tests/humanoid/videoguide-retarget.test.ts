import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { composePose } from '../../src/humanoid/compile.js';
import { MP, ourLandmarks, type BodyLandmarks, type MpLandmark } from '../../src/humanoid/imagekeys/landmarks.js';
import { fkFull } from '../../src/humanoid/skeleton.js';
import type { FrameDet } from '../../src/humanoid/videoguide/track.js';
import { clipLean, clipLengths, clipNeckOffset, frameScale, pitchWorld, refineDetections } from '../../src/humanoid/videoguide/refine.js';
import { fitOrtho, posePoints, reprojectFrame, PROJ_POINTS } from '../../src/humanoid/videoguide/reproject.js';
import { RETARGET_LEGACY, clipNoseElevation, videoMotion, type VideoInput } from '../../src/humanoid/videoguide/pipeline.js';
import { cleanTrack } from '../../src/humanoid/videoguide/track.js';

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
  for (const i of [1, 2, 3, 4, 5, 6, 9, 10]) out[i] = { ...out[MP.nose] };
  return out;
}
/** Orthographic image of world landmarks: 0.4 image heights per metre, centred. */
const toImage = (w: MpLandmark[], k = 0.4, aspect = 1): MpLandmark[] => w.map((p) => ({ x: 0.5 + (p.x * k) / aspect, y: 0.5 + p.y * k, z: 0, visibility: p.visibility }));

const ARMS_OUT = composePose({ right_arm: 'wave' }).joints;
const lm = (j = ARMS_OUT) => ourLandmarks(j);

describe('reproject: weak-perspective fit', () => {
  it('recovers scale and translation exactly for an orthographic image of the same points', () => {
    const pts = [new Vector3(0, 0, 0), new Vector3(1, 0, 0.3), new Vector3(0, 2, -0.5), new Vector3(1, 1, 0), new Vector3(-1, 0.5, 0), new Vector3(0.2, -1, 0.1)];
    const tgt = pts.map((p) => [0.3 * p.x + 0.1, 0.3 * p.y - 0.2] as [number, number]);
    const f = fitOrtho(pts, tgt, pts.map(() => 1));
    expect(f.s).toBeCloseTo(0.3, 6);
    expect(f.tx).toBeCloseTo(0.1, 6);
    expect(Math.max(...f.errCm)).toBeLessThan(1e-6);
  });
  it('refuses a fit with too few points', () => {
    const pts = [new Vector3(0, 0, 0), new Vector3(1, 0, 0)];
    expect(Number.isNaN(fitOrtho(pts, [[0, 0], [1, 0]], [1, 1]).s)).toBe(true);
  });
  it('a pose reprojects onto its own image with ~0 error, and a different pose does not', () => {
    const l = lm();
    const img = toImage(toMpWorld(l));
    const r = reprojectFrame(ARMS_OUT, { yaw: 0 }, img, 1);
    // nose and joints are the same definitions on our skeleton
    expect(Math.max(...r.errCm)).toBeLessThan(0.5);
    const r2 = reprojectFrame(composePose({}).joints, { yaw: 0 }, img, 1);
    expect(Math.max(...r2.errCm)).toBeGreaterThan(20);
    expect(posePoints(ARMS_OUT, 0)).toHaveLength(PROJ_POINTS.length);
  });
});

describe('refine: foreshortening-capped depth', () => {
  /** A clip whose MediaPipe world landmarks push the left forearm toward the camera while the image keeps it flat. */
  function clip(n = 30, push = 0.15): FrameDet[] {
    const l = lm();
    return Array.from({ length: n }, (_, i) => {
      const w = toMpWorld(l);
      const image = toImage(w);
      const world = w.map((p) => ({ ...p }));
      // MediaPipe's error: the wrist (and hand) come toward the camera (-z in MediaPipe's frame) by `push` metres
      for (const k of [MP.lWrist, MP.lIndex, MP.lPinky, 21]) world[k] = { ...world[k], z: world[k].z - push };
      return { tMs: i * 40, world, image };
    });
  }
  it('measures one scale per frame and clip bone lengths close to the true ones', () => {
    const dets = clip();
    const s = frameScale(dets[0], 1)!;
    expect(s).toBeCloseTo(0.4, 2);
    const L = clipLengths(dets, 1, dets.map((d) => frameScale(d, 1)));
    expect(L.thigh).toBeCloseTo(0.42, 2);
    expect(L.shin).toBeCloseTo(0.4, 2);
    expect(L.upper_arm).toBeCloseTo(0.29, 2);
  });
  it('flattens a forearm that the image shows at full length, and leaves the rest alone', () => {
    const dets = clip();
    const { dets: out } = refineDetections(dets, 1);
    const v = (w: MpLandmark[], a: number, b: number) => new Vector3(w[b].x - w[a].x, -(w[b].y - w[a].y), -(w[b].z - w[a].z));
    const before = v(dets[5].world!, MP.lElbow, MP.lWrist), after = v(out[5].world!, MP.lElbow, MP.lWrist);
    const truth = v(toMpWorld(lm()), MP.lElbow, MP.lWrist);
    const deg = (a: Vector3, b: Vector3) => (a.angleTo(b) * 180) / Math.PI;
    expect(deg(before, truth)).toBeGreaterThan(20);
    expect(deg(after, truth)).toBeLessThan(3);
    // the other bones keep their direction
    for (const [a, b] of [[MP.rElbow, MP.rWrist], [MP.lHip, MP.lKnee], [MP.rKnee, MP.rAnkle]]) {
      expect(v(out[5].world!, a, b).normalize().dot(v(dets[5].world!, a, b).normalize())).toBeGreaterThan(0.999);
    }
    // visibility and frame times are kept
    expect(out[5].world![MP.lWrist].visibility).toBe(dets[5].world![MP.lWrist].visibility);
    expect(out.map((d) => d.tMs)).toEqual(dets.map((d) => d.tMs));
  });
  it('never adds depth: a bone MediaPipe puts in the image plane stays there', () => {
    const dets = clip(20, 0);
    const { dets: out } = refineDetections(dets, 1);
    for (const k of [MP.lElbow, MP.lWrist, MP.lKnee, MP.rAnkle]) expect(Math.abs(out[3].world![k].z - dets[3].world![k].z)).toBeLessThan(0.01);
  });
  it('keeps a foreshortened bone pointing at the camera (the image allows it)', () => {
    const l = lm(composePose({ right_arm: 'point_forward' }).joints);
    const w = toMpWorld(l);
    const dets: FrameDet[] = Array.from({ length: 20 }, (_, i) => ({ tMs: i * 40, world: w, image: toImage(w) }));
    const { dets: out } = refineDetections(dets, 1);
    const fk = fkFull(composePose({ right_arm: 'point_forward' }).joints, { x: 0, y: 0, z: 0, yaw: 0 });
    const truth = fk.pos.r_wrist.clone().sub(fk.pos.r_elbow).normalize();
    const o = out[0].world!;
    const got = new Vector3(o[MP.rWrist].x - o[MP.rElbow].x, -(o[MP.rWrist].y - o[MP.rElbow].y), -(o[MP.rWrist].z - o[MP.rElbow].z)).normalize();
    expect(got.dot(truth)).toBeGreaterThan(0.98);
  });
  it('frames without a detection pass through', () => {
    const dets = clip(12);
    dets[4] = { tMs: dets[4].tMs, world: null, image: null };
    const { dets: out } = refineDetections(dets, 1);
    expect(out[4]).toBe(dets[4]);
  });
  it('videoMotion: the default retarget lowers a depth-pushed forearm, legacy keeps MediaPipe', () => {
    const dets = clip(30, 0.15);
    const v: VideoInput = { move: 't', dets, files: [], aspect: 1, track: { facing: 'camera' } };
    const elevOf = (m: ReturnType<typeof videoMotion>) => {
      const f = m.frames[10];
      const { pos } = fkFull(f.joints, { x: 0, y: 0, z: 0, yaw: f.root.yaw });
      const d = pos.l_wrist.clone().sub(pos.l_elbow);
      return (Math.asin(d.z / d.length()) * 180) / Math.PI;
    };
    const truth = elevOf(videoMotion({ ...v, dets: clip(30, 0), retarget: RETARGET_LEGACY }));
    expect(Math.abs(elevOf(videoMotion({ ...v, retarget: RETARGET_LEGACY })) - truth)).toBeGreaterThan(20);
    expect(Math.abs(elevOf(videoMotion(v)) - truth)).toBeLessThan(4);
  });
});

describe('head calibration (noseElevDeg)', () => {
  /** A still clip of a level head whose detector reads the nose `elev` degrees above the ear line. */
  const still = (elev: number, n = 12): FrameDet[] => {
    const w = toMpWorld(ourLandmarks(composePose({}).joints, undefined, elev));
    return Array.from({ length: n }, (_, i) => ({ tMs: i * 40, world: w, image: toImage(w) }));
  };
  const headPitch = (joints: Parameters<typeof fkFull>[0]) => {
    const { rot } = fkFull(joints, { x: 0, y: 0, z: 0, yaw: 0 });
    const fwd = new Vector3(0, 0, 1).applyQuaternion(rot.head);
    return (Math.asin(-fwd.y) * 180) / Math.PI; // + = looking down
  };
  const truth = headPitch(composePose({}).joints);
  const pitch = (m: ReturnType<typeof videoMotion>) => headPitch(m.frames[5].joints) - truth;
  it('clipNoseElevation reads the clip median, clamped', () => {
    const v: VideoInput = { move: 't', dets: still(20), files: [], aspect: 1, track: { facing: 'camera' } };
    expect(Math.abs(clipNoseElevation(cleanTrack(v.dets, v.track)) - 20)).toBeLessThan(2);
    expect(clipNoseElevation(cleanTrack(still(40), v.track))).toBe(25);
  });
  it('a nose read 20 deg high looks up 25 deg with our rest geometry, and level with the video default', () => {
    const v: VideoInput = { move: 't', dets: still(20), files: [], aspect: 1, track: { facing: 'camera' } };
    expect(pitch(videoMotion({ ...v, retarget: RETARGET_LEGACY }))).toBeLessThan(-20);
    expect(Math.abs(pitch(videoMotion(v)))).toBeLessThan(4);
    // (2.7 deg is the retarget's own neck offset at rest: the shoulder centre sits 1 cm behind the neck joint)
    expect(Math.abs(pitch(videoMotion({ ...v, retarget: { refine: {}, noseElevDeg: 20 } })))).toBeLessThan(3);
  });
});

describe('level: camera pitch / lean toward the camera', () => {
  it('pitchWorld rotates about the camera x axis and clipLean measures it back', () => {
    const w = toMpWorld(ourLandmarks(composePose({}).joints));
    const dets: FrameDet[] = Array.from({ length: 20 }, (_, i) => ({ tMs: i * 40, world: pitchWorld(w, -10), image: toImage(w) }));
    // pitchWorld(-10) tips the top of the body 10 deg toward the camera
    expect(clipLean(dets, 1)).toBeCloseTo(10 + clipLean(dets.map((d) => ({ ...d, world: w })), 1)!, 1);
    const { dets: out, info } = refineDetections(dets, 1, { level: true });
    expect(info.lean).toBeCloseTo(clipLean(dets, 1)!, 1);
    expect(Math.abs(clipLean(out, 1)!)).toBeLessThan(0.5);
  });
  it('needs upright frames: a clip without them is left alone', () => {
    const w = toMpWorld(ourLandmarks(composePose({}).joints));
    const dets: FrameDet[] = Array.from({ length: 10 }, (_, i) => ({ tMs: i * 40, world: w, image: toImage(w) }));
    expect(refineDetections(dets, 1, { level: true }).info.lean).toBeUndefined();
  });
});

describe('neck: face forward offset', () => {
  it('moves the face back by the clip median and keeps the head orientation', () => {
    const w = toMpWorld(ourLandmarks(composePose({}).joints));
    // MediaPipe-like: the face 10 cm in front of where our rest head puts it (MediaPipe +z = away from the camera)
    const fw = w.map((l, k) => (k <= 10 ? { ...l, z: l.z - 0.1 } : l));
    const dets: FrameDet[] = Array.from({ length: 12 }, (_, i) => ({ tMs: i * 40, world: fw, image: toImage(fw) }));
    expect(clipNeckOffset(dets)! - clipNeckOffset(dets.map((d) => ({ ...d, world: w })))!).toBeCloseTo(0.1, 2);
    const { dets: out, info } = refineDetections(dets, 1, { neck: true });
    expect(info.neckBack).toBeCloseTo(clipNeckOffset(dets)!, 3);
    // ear -> nose vector (the head's orientation) unchanged
    const v = (x: MpLandmark[], a: number, b: number) => new Vector3(x[b].x - x[a].x, x[b].y - x[a].y, x[b].z - x[a].z);
    expect(v(out[3].world!, MP.lEar, MP.nose).distanceTo(v(fw, MP.lEar, MP.nose))).toBeLessThan(1e-9);
    expect(Math.abs(clipNeckOffset(out)!)).toBeLessThan(0.02);
  });
});
