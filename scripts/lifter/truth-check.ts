// Sanity check of the truth convention (camera frame, MediaPipe world axes) on GT renders: per frame, fit MediaPipe's 2D
// with the truth's projection as is / labels swapped / x-reflected; the reflected fits must lose on asymmetric moves.
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../../src/humanoid/sample.js';
import { rigMp33 } from '../../src/humanoid/videoguide/lifter.js';
import type { FrameDet } from '../../src/humanoid/videoguide/track.js';
const SW = [0, 4, 5, 6, 1, 2, 3, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17, 20, 19, 22, 21, 24, 23, 26, 25, 28, 27, 30, 29, 32, 31];
const KS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const z = new Vector3(0, 0.12, 1).normalize(), x = new Vector3(0, 1, 0).cross(z).normalize(), y = new Vector3().crossVectors(z, x);
for (const seq of process.argv.slice(2)) {
  const take = seq.split('__')[0];
  const clip = { ...JSON.parse(readFileSync(`out/mocap/clips/${take}.json`, 'utf8')), recorded: true };
  const dets = JSON.parse(readFileSync(`out/video-guided/gt/${seq}/dets.json`, 'utf8')) as FrameDet[];
  const wins = [0, 0, 0, 0];
  dets.forEach((d) => {
    if (!d.image) return;
    const s = sampleClip(clip, d.tMs);
    const P = rigMp33(s.joints, s.root).map((p) => [p.dot(x), -p.dot(y)]); // image right, down
    const im = d.image.map((l) => [l.x * 0.75, l.y]);
    const fit = (perm: number[], refl: number) => {
      const A = KS.map((k) => [refl * P[perm[k]][0], P[perm[k]][1]]), B = KS.map((k) => im[k]);
      const ma = [0, 1].map((c) => A.reduce((t, a) => t + a[c], 0) / A.length), mb = [0, 1].map((c) => B.reduce((t, b) => t + b[c], 0) / B.length);
      let num = 0, den = 0;
      A.forEach((a, i) => { num += (a[0] - ma[0]) * (B[i][0] - mb[0]) + (a[1] - ma[1]) * (B[i][1] - mb[1]); den += (a[0] - ma[0]) ** 2 + (a[1] - ma[1]) ** 2; });
      const sc = num / den;
      return A.reduce((t, a, i) => t + Math.hypot(sc * (a[0] - ma[0]) - (B[i][0] - mb[0]), sc * (a[1] - ma[1]) - (B[i][1] - mb[1])), 0);
    };
    const id = Array.from({ length: 33 }, (_, k) => k);
    const e = [fit(id, 1), fit(SW, 1), fit(id, -1), fit(SW, -1)];
    wins[e.indexOf(Math.min(...e))]++;
  });
  console.log(seq, 'best fit counts [as is, swapped, reflected, reflected+swapped]:', wins.join(' '));
}
