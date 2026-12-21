// Diagnostic: signed depth-elevation error (est - truth, deg; + = tipped toward the camera) of trunk / thigh / shin on GT, direct.
//   npx tsx scripts/lifter/elev-bias.ts <model: mediapipe | vision3d | lifter-...>
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../../src/humanoid/sample.js';
import { fkFull } from '../../src/humanoid/skeleton.js';
import { fromMediaPipe } from '../../src/humanoid/imagekeys/landmarks.js';
import { cleanTrack } from '../../src/humanoid/videoguide/track.js';
const model = process.argv[2];
const R = '';
const out: Record<string, number[]> = { trunk: [], thigh: [], shin: [] };
for (const take of ['cmu_13_29_jumping_jacks','cmu_113_25_walk','cmu_143_25_waving','cmu_113_02_bow','cmu_143_18_sit_getup','cmu_143_34_chicken_dance','cmu_113_16_shrug']) for (const view of ['front','front34']) {
  const clip = { ...JSON.parse(readFileSync(`${R}out/mocap/clips/${take}.json`, 'utf8')), recorded: true };
  const dets = JSON.parse(readFileSync(model === 'mediapipe' ? `${R}out/video-guided/gt/${take}__${view}/dets.json` : `${R}out/bakeoff/dets/${model}/gt_${take}__${view}.json`, 'utf8'));
  const az = (view === 'front' ? 0 : -35) * Math.PI / 180;
  const z = new Vector3(Math.sin(az), 0.12, Math.cos(az)).normalize(), x = new Vector3(0, 1, 0).cross(z).normalize(), y = new Vector3().crossVectors(z, x);
  const tr = cleanTrack(dets, { facing: 'camera', smoothMs: 0 });
  tr.forEach((f, i) => {
    const s = sampleClip(clip, dets[i].tMs); const { pos } = fkFull(s.joints, s.root);
    const cam = (v: Vector3) => new Vector3(v.dot(x), v.dot(y), v.dot(z));
    const el = (v: Vector3) => Math.asin(v.z / v.length()) * 180 / Math.PI;
    const l = f.landmarks;
    const mid = (a: Vector3, b: Vector3) => a.clone().add(b).multiplyScalar(0.5);
    out.trunk.push(el(mid(l.lShoulder, l.rShoulder).sub(mid(l.lHip, l.rHip))) - el(cam(pos.neck.clone().sub(pos.hips))));
    out.thigh.push(el(l.lKnee.clone().sub(l.lHip)) - el(cam(pos.l_knee.clone().sub(pos.l_hip))), el(l.rKnee.clone().sub(l.rHip)) - el(cam(pos.r_knee.clone().sub(pos.r_hip))));
    out.shin.push(el(l.lAnkle.clone().sub(l.lKnee)) - el(cam(pos.l_ankle.clone().sub(pos.l_knee))), el(l.rAnkle.clone().sub(l.rKnee)) - el(cam(pos.r_ankle.clone().sub(pos.r_knee))));
  });
}
const mu = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
console.log(model, Object.entries(out).map(([k, v]) => `${k} signed elev err ${mu(v).toFixed(1)} (|.| ${mu(v.map(Math.abs)).toFixed(1)})`).join('; '));
