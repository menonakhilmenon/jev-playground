// Diagnostic: lift a clean perspective-projected rig clip (rest -> pose -> rest) and print per-bone direction errors.
//   npx tsx scripts/lifter/probe.ts <onnx> [right_arm=raise_overhead,left_arm=reach_forward] [camYawDeg]
import { Vector3 } from 'three';
import { composePose } from '../../src/humanoid/compile.js';
import { JOINTS, type Euler, type JointName } from '../../src/humanoid/types.js';
import { rigMp33 } from '../../src/humanoid/videoguide/lifter.js';
import type { FrameDet } from '../../src/humanoid/videoguide/track.js';
import { liftDetections } from '../../src/server/lifter-runtime.js';
const [onnx, spec = 'right_arm=raise_overhead,left_arm=reach_forward', yawS = '0'] = process.argv.slice(2);
const REST = composePose({}).joints;
const UP = composePose(Object.fromEntries(spec.split(',').map((kv) => kv.split('=')))).joints;
const lerpJ = (a: Record<JointName, Euler>, b: Record<JointName, Euler>, u: number) => Object.fromEntries(JOINTS.map((j) => [j, a[j].map((x, i) => x + (b[j][i] - x) * u) as Euler])) as Record<JointName, Euler>;
const f = 0.5 / Math.tan((15 * Math.PI) / 180), aspect = 0.75, yaw = (Number(yawS) * Math.PI) / 180;
const cam = new Vector3(4 * Math.sin(yaw), 1.2, 4 * Math.cos(yaw)), tgt = new Vector3(0, 0.95, 0);
const zf = tgt.clone().sub(cam).normalize(), xr = zf.clone().cross(new Vector3(0, 1, 0)).normalize(), yd = zf.clone().cross(xr);
const dets: FrameDet[] = [], truth: Vector3[][] = [];
for (let i = 0; i < 75; i++) {
  const u = Math.sin((Math.PI * i) / 74);
  const P = rigMp33(lerpJ(REST, UP, u)).map((p) => { const d = p.clone().sub(cam); return new Vector3(d.dot(xr), d.dot(yd), d.dot(zf)); });
  const hip = P[23].clone().add(P[24]).multiplyScalar(0.5);
  truth.push(P.map((p) => p.clone().sub(hip)));
  dets.push({ tMs: i * 40, world: P.map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 })), image: P.map((p) => ({ x: 0.5 + (f * p.x) / p.z / aspect, y: 0.5 + (f * p.y) / p.z, z: 0, visibility: 0.95 })) });
}
const out = await liftDetections(dets, aspect, onnx);
const ang = (a: Vector3, b: Vector3) => (Math.acos(Math.max(-1, Math.min(1, a.dot(b) / (a.length() * b.length())))) * 180) / Math.PI;
const B: Array<[string, number, number]> = [['l_uarm', 11, 13], ['l_farm', 13, 15], ['r_uarm', 12, 14], ['r_farm', 14, 16], ['l_thigh', 23, 25], ['r_thigh', 24, 26], ['l_shin', 25, 27], ['r_shin', 26, 28]];
for (const i of [0, 18, 37]) {
  const w = out[i].world!.map((l) => new Vector3(l.x, l.y, l.z));
  console.log(`frame ${i}: ` + B.map(([n, a, b]) => `${n} ${ang(w[b].clone().sub(w[a]), truth[i][b].clone().sub(truth[i][a])).toFixed(0)}`).join(' '));
}
{
  const i = 37, w = out[i].world!.map((l) => new Vector3(l.x, l.y, l.z));
  const fm = (v: Vector3) => `(${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)})`;
  for (const [n, a, b] of B.slice(0, 4)) console.log(n, 'est', fm(w[b].clone().sub(w[a])), 'truth', fm(truth[i][b].clone().sub(truth[i][a])), 'img', fm(new Vector3(dets[i].image![b].x - dets[i].image![a].x, dets[i].image![b].y - dets[i].image![a].y, 0)));
  console.log('sh', fm(w[11]), fm(truth[i][11]), 'hip', fm(w[23]), fm(truth[i][23]));
}
