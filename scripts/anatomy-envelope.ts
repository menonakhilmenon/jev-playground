// Data-driven joint envelope from the real mocap takes (docs/anatomy.md):
//   npx tsx scripts/anatomy-envelope.ts            -> data/anatomy/envelope.json (+ a summary on stdout)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { decodeFrame } from '../src/humanoid/motionlib/track.js';
import { buildEnvelope } from '../src/humanoid/anatomy/envelope.js';
import type { ClipTrack } from '../src/humanoid/motionlib/types.js';

const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString('utf8')) as Record<string, ClipTrack>;
const frames = Object.values(tracks).flatMap((t) => t.frames.map((f) => decodeFrame(f).joints));
const env = buildEnvelope(frames, Object.keys(tracks).length);
mkdirSync('data/anatomy', { recursive: true });
writeFileSync('data/anatomy/envelope.json', JSON.stringify(env, null, 1));
console.log(`${env.takes} takes, ${env.frames} frames`);
for (const [k, p] of Object.entries(env.scalar)) console.log(k.padEnd(14), `p0.5 ${p.p005}  p50 ${p.p50}  p99.5 ${p.p995}  [min ${p.min} max ${p.max}]  n=${p.n}`);
for (const kind of ['shoulder', 'hip'] as const) {
  console.log(`\n${kind} max elevation by plane (p99.5 / max):`);
  for (const b of env.elevByPlane[kind]) console.log(`  plane ${String(b.lo).padStart(4)}..${String(b.hi).padStart(4)}: p99.5 ${b.p995} max ${b.max} n=${b.n}`);
  console.log(`${kind} twist by (elev, plane):`);
  for (const b of env.twistBins[kind]) console.log(`  elev ${b.elev[0]}-${b.elev[1]} plane ${b.plane[0]}..${b.plane[1]}: p0.5 ${b.pct.p005} p50 ${b.pct.p50} p99.5 ${b.pct.p995} n=${b.pct.n}`);
}
