// Rig lifter runtime (src/server/lifter-runtime.ts): the committed ONNX loads in onnxruntime-node and lifts a clean,
// perspective-projected rig clip back to 3D (docs/video-guided-results/lifter.md). Skipped if the model is absent.
import { existsSync } from 'node:fs';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { composePose } from '../../src/humanoid/compile.js';
import { JOINTS, type Euler, type JointName } from '../../src/humanoid/types.js';
import { rigMp33 } from '../../src/humanoid/videoguide/lifter.js';
import type { MpLandmark } from '../../src/humanoid/imagekeys/landmarks.js';
import type { FrameDet } from '../../src/humanoid/videoguide/track.js';
import { RIG_LIFTER_DEFAULT, liftDetections, runLifter } from '../../src/server/lifter-runtime.js';

const MODEL = RIG_LIFTER_DEFAULT;
const REST = composePose({}).joints;
const UP = composePose({ right_arm: 'wave', left_arm: 'arm_out_side', spine: 'lean_forward' }).joints;
const lerpJ = (a: Record<JointName, Euler>, b: Record<JointName, Euler>, u: number) => Object.fromEntries(JOINTS.map((j) => [j, a[j].map((x, i) => x + (b[j][i] - x) * u) as Euler])) as Record<JointName, Euler>;

/** A 3 s clip (rest -> wave + left arm out + lean forward -> rest) seen by a camera 4 m in front, 1.2 m high, fov 30. */
function clip(): { dets: FrameDet[]; truth: Vector3[][] } {
  const f = 0.5 / Math.tan((15 * Math.PI) / 180), aspect = 0.75;
  const cam = new Vector3(0, 1.2, 4), tgt = new Vector3(0, 0.95, 0);
  const zf = tgt.clone().sub(cam).normalize(), xr = zf.clone().cross(new Vector3(0, 1, 0)).normalize(), yd = zf.clone().cross(xr);
  const dets: FrameDet[] = [], truth: Vector3[][] = [];
  for (let i = 0; i < 75; i++) {
    const u = Math.sin((Math.PI * i) / 74);
    const P = rigMp33(lerpJ(REST, UP, u)).map((p) => { const d = p.clone().sub(cam); return new Vector3(d.dot(xr), d.dot(yd), d.dot(zf)); });
    const image: MpLandmark[] = P.map((p) => ({ x: 0.5 + (f * p.x) / p.z / aspect, y: 0.5 + (f * p.y) / p.z, z: 0, visibility: 0.95 }));
    const hip = P[23].clone().add(P[24]).multiplyScalar(0.5);
    truth.push(P.map((p) => p.clone().sub(hip)));
    dets.push({ tMs: i * 40, world: image.map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 })), image });
  }
  return { dets, truth };
}

describe.skipIf(!existsSync(MODEL))('rig lifter runtime (onnxruntime-node)', () => {
  it('recovers the 3D arm directions of a clean projected clip and is deterministic', async () => {
    const { dets, truth } = clip();
    const out = await liftDetections(dets, 0.75, MODEL);
    const ang = (a: Vector3, b: Vector3) => (Math.acos(Math.max(-1, Math.min(1, a.dot(b) / (a.length() * b.length())))) * 180) / Math.PI;
    const errs: number[] = [];
    let signOk = 0, signN = 0;
    out.forEach((d, i) => {
      const w = d.world!.map((l) => new Vector3(l.x, l.y, l.z));
      for (const [a, b] of [[11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [24, 26], [25, 27], [26, 28]]) {
        const e = w[b].clone().sub(w[a]), t = truth[i][b].clone().sub(truth[i][a]);
        errs.push(ang(e, t));
        if (Math.abs(t.z / t.length()) > 0.35) { signN++; if (Math.sign(e.z) === Math.sign(t.z)) signOk++; }
      }
      expect(d.image).toBe(dets[i].image);
    });
    const mean = errs.reduce((s, x) => s + x, 0) / errs.length;
    // a sanity bound for the runtime and the input/output conventions (this model: 11.1 deg, 87% of signs right);
    // accuracy is measured on GT (docs/video-guided-results/lifter.md)
    expect(mean).toBeLessThan(20);
    expect(signN).toBeGreaterThan(20);
    expect(signOk / signN).toBeGreaterThan(0.65);
    const again = await liftDetections(dets, 0.75, MODEL);
    expect(again[30].world).toEqual(out[30].world);
  });

  it('one output frame per input frame, also for clips shorter than the receptive field', async () => {
    for (const n of [1, 5, 200]) {
      const y = await runLifter(new Float32Array(n * 33 * 3), n, MODEL);
      expect(y.length).toBe(n * 33 * 3);
    }
  });
});
