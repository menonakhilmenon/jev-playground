// Video input from the web UI: the landmark wire format (src/humanoid/videoguide/wire.ts), the landmark -> clip glue
// (src/server/video.ts videoRun: A+L, Bhd+L with crops, errors) and the HTTP routes (POST /api/humanoid/video,
// GET /api/humanoid/mp/<file>).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Vector3 } from 'three';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { composePose } from '../../src/humanoid/compile.js';
import { JOINTS, type Euler, type JointName } from '../../src/humanoid/types.js';
import { MP, ourLandmarks, type BodyLandmarks, type MpLandmark } from '../../src/humanoid/imagekeys/landmarks.js';
import type { FrameDet } from '../../src/humanoid/videoguide/track.js';
import { VIDEO_MAX_FRAMES, WireError, packDets, personCropBox, sampleTimes, unpackDets, type WireFrame } from '../../src/humanoid/videoguide/wire.js';
import { videoRun } from '../../src/server/video.js';
import { HttpError } from '../../src/server/service.js';
import { createArbiterServer } from '../../src/server/index.js';
import type { BinsReading } from '../../src/humanoid/videoguide/fill.js';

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
function toImage(l: BodyLandmarks): MpLandmark[] {
  const w = toMpWorld(l);
  const hipY = l.lHip.clone().add(l.rHip).multiplyScalar(0.5).y;
  return w.map((p) => ({ x: 0.5 + p.x / 2.2, y: 1 - (hipY - p.y) / 2.2, z: 0, visibility: p.visibility }));
}
const lerpJ = (a: Record<JointName, Euler>, b: Record<JointName, Euler>, u: number) => Object.fromEntries(JOINTS.map((j) => [j, a[j].map((x, i) => x + (b[j][i] - x) * u) as Euler])) as Record<JointName, Euler>;
const REST = composePose({}).joints;
const UP = composePose({ right_arm: 'raise_overhead' }).joints;

/** 25 fps detections: rest -> right arm up -> hold -> down (3.6 s), as the page would send them. */
function synthDets(): FrameDet[] {
  const ease = (u: number) => u * u * (3 - 2 * u);
  return Array.from({ length: 90 }, (_, i) => {
    const t = i / 25;
    const u = t < 0.5 ? 0 : t < 1.5 ? ease(t - 0.5) : t < 2 ? 1 : ease(Math.max(0, Math.min(1, 1 - (t - 2))));
    const l = ourLandmarks(lerpJ(REST, UP, u));
    return { tMs: Math.round((i * 1000) / 25), world: toMpWorld(l), image: toImage(l) };
  });
}
const frames = () => packDets(synthDets());
const noKey = { hasKey: () => false };
const fakeBins = (calls: { n: number }) => async (_png: Buffer): Promise<BinsReading> => {
  calls.n++;
  return { params: { head: { pitch: 10, yaw: 40 } } as never, confidence: {} as never, costUsd: 0.0004, latencyMs: 5, model: 'fake' };
};
const jpeg = async () => (await sharp({ create: { width: 64, height: 128, channels: 3, background: '#888' } }).jpeg().toBuffer()).toString('base64');

describe('video wire format', () => {
  it('packs and unpacks detections (4 decimals; frames without a person stay null)', () => {
    const d = synthDets();
    d[3] = { tMs: d[3].tMs, world: null, image: null };
    const back = unpackDets(packDets(d));
    expect(back).toHaveLength(d.length);
    expect(back[3].world).toBeNull();
    expect(back[10].world![MP.rWrist].x).toBeCloseTo(d[10].world![MP.rWrist].x, 4);
    expect(back[10].image![MP.nose].visibility).toBeCloseTo(0.99, 4);
  });
  it('rejects malformed frames with readable messages', () => {
    const f = frames();
    expect(() => unpackDets([])).toThrow(WireError);
    expect(() => unpackDets([f[1], f[0]])).toThrow(/increase/);
    expect(() => unpackDets([[0, f[0][1]!.slice(0, 10), f[0][2]]])).toThrow(/33 landmarks/);
    expect(() => unpackDets([[0, f[0][1]!.map(() => ['a', 0, 0, 1]), f[0][2]]])).toThrow(/numbers/);
    expect(() => unpackDets(Array.from({ length: VIDEO_MAX_FRAMES + 1 }, (_, i): WireFrame => [i, null, null]))).toThrow(/too many frames/);
  });
  it('samples at 25 fps and caps at 30 s', () => {
    expect(sampleTimes(12).times).toHaveLength(300);
    expect(sampleTimes(12).times[1]).toBe(40);
    expect(sampleTimes(12).capped).toBe(false);
    const long = sampleTimes(45.3);
    expect(long.times).toHaveLength(750);
    expect(long.capped).toBe(true);
  });
  it('crop box: padded around the visible landmarks, inside the frame; null with too few landmarks', () => {
    const img = synthDets()[0].image!;
    const b = personCropBox(img, 640, 480)!;
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.top).toBeGreaterThanOrEqual(0);
    expect(b.left + b.width).toBeLessThanOrEqual(640);
    expect(b.top + b.height).toBeLessThanOrEqual(480);
    const xs = img.map((p) => p.x * 640);
    expect(b.left).toBeLessThanOrEqual(Math.min(...xs));
    expect(personCropBox(img.map((p) => ({ ...p, visibility: 0 })), 640, 480)).toBeNull();
    expect(personCropBox(null, 640, 480)).toBeNull();
  });
});

describe('videoRun (landmarks -> clip)', () => {
  it('A+L: a clip that follows the video, one beat, free code judges, no cost', async () => {
    const r = await videoRun({ aspect: 4 / 3, frames: frames(), name: 'raise.mp4' }, noKey);
    expect(r.video.variant).toBe('A+L');
    expect(r.video.layers).toEqual(['anatomy', 'ground', 'c1', 'idle', 'lively']);
    expect(r.video.frames).toBe(90);
    expect(r.video.fps).toBe(25);
    expect(r.video.keys.length).toBeGreaterThanOrEqual(3);
    expect(r.video.headFillFrames.length).toBe(new Set(r.video.keys.map((k) => k.index)).size);
    expect(r.prompt).toBe('Motion from video (raise.mp4)');
    expect(r.decision.beats).toHaveLength(1);
    expect(r.decision.costUsd).toBe(0);
    expect(r.clip.durationMs).toBeGreaterThan(3000);
    expect(r.clip.id).toMatch(/^vglayer_/);
    expect(r.judge?.clipId).toBe(r.clip.id);
    expect(r.judge?.tier1.length).toBeGreaterThan(3);
    // the arm goes up in the middle of the clip
    const mid = r.clip.keys.find((k) => k.tMs >= 1500 && k.tMs <= 2100)!;
    expect(Math.abs(mid.joints.r_shoulder[0]) + Math.abs(mid.joints.r_shoulder[2])).toBeGreaterThan(60);
  });
  it('the prompt names the run and its style words drive the style idle (off = plain idle)', async () => {
    const on = await videoRun({ aspect: 1, frames: frames(), prompt: 'tired arm raise' }, noKey);
    const off = await videoRun({ aspect: 1, frames: frames(), prompt: 'tired arm raise', styleIdle: false }, noKey);
    expect(on.prompt).toBe('tired arm raise');
    expect(on.clip.id).not.toBe(off.clip.id);
    expect(on.clip.keys).toEqual(off.clip.keys);
    expect(JSON.stringify((on.clip as { idle?: unknown }).idle)).not.toBe(JSON.stringify((off.clip as { idle?: unknown }).idle));
  });
  it("the rig lifter is the default 3D source; lift: 'mediapipe' skips it; errors are readable", async () => {
    let calls = 0;
    const lift = async (d: FrameDet[]) => { calls++; return d; };
    const r = await videoRun({ aspect: 4 / 3, frames: frames() }, { ...noKey, lift });
    expect(calls).toBe(1);
    expect(r.video.lift?.model).toBe('rig-lifter');
    const explicit = await videoRun({ aspect: 4 / 3, frames: frames(), lift: 'rig-lifter' }, { ...noKey, lift });
    expect(calls).toBe(2);
    expect(explicit.video.lift?.model).toBe('rig-lifter');
    const plain = await videoRun({ aspect: 4 / 3, frames: frames(), lift: 'mediapipe' }, { ...noKey, lift });
    expect(calls).toBe(2);
    expect(plain.video.lift).toBeUndefined();
    await expect(videoRun({ aspect: 1, frames: frames(), lift: 'x' as never }, noKey)).rejects.toMatchObject({ status: 400 });
    const broken = async () => { throw new Error('model missing'); };
    await expect(videoRun({ aspect: 1, frames: frames(), lift: 'rig-lifter' }, { ...noKey, lift: broken })).rejects.toMatchObject({ status: 503 });
    const fallback = await videoRun({ aspect: 1, frames: frames() }, { ...noKey, lift: broken });
    expect(fallback.video.lift).toBeUndefined();
    expect(fallback.video.warnings.join(' ')).toMatch(/rig lifter could not run/);
  });
  it('errors: no person, too few frames with a person, bad aspect', async () => {
    const none = frames().map((f): WireFrame => [f[0], null, null]);
    await expect(videoRun({ aspect: 1, frames: none }, noKey)).rejects.toMatchObject({ status: 422, message: 'No person found in the video.' });
    const few = frames().map((f, i): WireFrame => (i % 10 ? [f[0], null, null] : f));
    await expect(videoRun({ aspect: 1, frames: few }, noKey)).rejects.toMatchObject({ status: 422 });
    await expect(videoRun({ aspect: 0, frames: frames() }, noKey)).rejects.toBeInstanceOf(HttpError);
    await expect(videoRun({ aspect: 1, frames: 'x' as never }, noKey)).rejects.toMatchObject({ status: 400 });
  });
  it('Bhd+L: one reading per key-frame crop, head filled, cost summed; needs the key', async () => {
    const a = await videoRun({ aspect: 1, frames: frames() }, noKey);
    const j = await jpeg();
    const crops = a.video.headFillFrames.map((index) => ({ index, jpeg: j }));
    await expect(videoRun({ aspect: 1, frames: frames(), headFill: { crops } }, noKey)).rejects.toMatchObject({ status: 503 });
    const calls = { n: 0 };
    const b = await videoRun({ aspect: 1, frames: frames(), headFill: { crops } }, { hasKey: () => true, readBins: fakeBins(calls) });
    expect(calls.n).toBe(crops.length);
    expect(b.video.variant).toBe('Bhd+L');
    expect(b.video.headFill?.read).toBe(crops.length);
    expect(b.video.headFill?.costUsd).toBeCloseTo(0.0004 * crops.length, 6);
    expect(b.decision.costUsd).toBeCloseTo(0.0004 * crops.length, 6);
    expect(b.clip.id).not.toBe(a.clip.id);
    // only the head moved
    const k = 1;
    expect(b.clip.keys[k].joints.r_shoulder).toEqual(a.clip.keys[k].joints.r_shoulder);
    expect(b.clip.keys[k].joints.neck).not.toEqual(a.clip.keys[k].joints.neck);
  });
  it('Bhd+L rejects crops that are not key frames or not JPEGs', async () => {
    const a = await videoRun({ aspect: 1, frames: frames() }, noKey);
    const deps = { hasKey: () => true, readBins: fakeBins({ n: 0 }) };
    const notKey = [...Array(90).keys()].find((i) => !a.video.headFillFrames.includes(i))!;
    await expect(videoRun({ aspect: 1, frames: frames(), headFill: { crops: [{ index: notKey, jpeg: await jpeg() }] } }, deps)).rejects.toMatchObject({ status: 400 });
    const png = (await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).png().toBuffer()).toString('base64');
    await expect(videoRun({ aspect: 1, frames: frames(), headFill: { crops: [{ index: a.video.headFillFrames[0], jpeg: png }] } }, deps)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/JPEG/) });
    const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('not really an image')]).toString('base64');
    await expect(videoRun({ aspect: 1, frames: frames(), headFill: { crops: [{ index: a.video.headFillFrames[0], jpeg: fakeJpeg }] } }, deps)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/readable/) });
  });
});

describe('video routes', () => {
  it('POST /api/humanoid/video (JSON landmarks only) and GET /api/humanoid/mp/<whitelisted file>', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'video-route-'));
    const { server } = createArbiterServer({ hasApiKey: () => false, offlineJudge: true, log: () => {}, humanoid: { statePath: join(dir, 'state.json'), capturer: null, log: () => {} }, ratings: { dir } });
    await new Promise<void>((r) => server.listen(0, r));
    const url = `http://localhost:${(server.address() as AddressInfo).port}`;
    try {
      const ok = await fetch(`${url}/api/humanoid/video`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ aspect: 1, frames: frames() }) });
      expect(ok.status).toBe(200);
      const run = await ok.json();
      expect(run.video.variant).toBe('A+L');
      expect(run.clip.keys.length).toBeGreaterThan(2);
      const upload = await fetch(`${url}/api/humanoid/video`, { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]) });
      expect(upload.status).toBe(415);
      const none = await fetch(`${url}/api/humanoid/video`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ aspect: 1, frames: frames().map((f) => [f[0], null, null]) }) });
      expect(none.status).toBe(422);
      expect((await none.json()).error).toMatch(/No person/);
      const g = await fetch(`${url}/api/humanoid/mp/vision_wasm_internal.wasm`);
      expect(g.status).toBe(200);
      expect(g.headers.get('content-type')).toBe('application/wasm');
      await g.body?.cancel();
      expect((await fetch(`${url}/api/humanoid/mp/package.json`)).status).toBe(404);
      expect((await fetch(`${url}/api/humanoid/mp/..%2F..%2Fpackage.json`)).status).toBe(404);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
