// Lasso hand before / after (docs/jitter.md "Cycle-driven limbs"): one PNG per run with the circling hand's speed over
// the lasso phase at 60 fps (body frame) and its path seen from above and from the front (horizontally relative to the
// pelvis, height above the floor: the loop and the bounce it rides). "before" is the run's saved clip (a run made by the previous engine), "after"
// its decision compiled by this tree; "after, no secondary" (dashed) for reference.
//   npx tsx scripts/lasso-visual.ts <run.json> <out.png> [--label text]
import { readFileSync } from 'node:fs';
import type { CompiledClip } from '../src/humanoid/compile.js';
import { compileWithCustoms } from '../src/humanoid/anchor/stage.js';
import { sampleClip } from '../src/humanoid/sample.js';
import { fk } from '../src/humanoid/skeleton.js';
import { lassoWindow } from '../src/humanoid/quality/lasso.js';

const [inp, out] = process.argv.slice(2);
const li = process.argv.indexOf('--label');
const label = li > 0 ? process.argv[li + 1] : '';
const run = JSON.parse(readFileSync(inp, 'utf8'));
const clip = compileWithCustoms(run.decision) as CompiledClip;
const w = lassoWindow(clip, run.decision);
if (!w) { console.error('no lasso'); process.exit(1); }
const s = w.side;
const before = run.clip as CompiledClip;
const noSec = { ...clip } as CompiledClip; delete (noSec as { secondary?: unknown }).secondary;
const [a, b] = w.spans[0];
type P = { t: number; h: number[]; rel: number[] };
const trace = (c: CompiledClip): P[] => {
  const o: P[] = [];
  for (let t = a; t <= b; t += 1000 / 60) {
    const x = sampleClip(c, t), p = fk(x.joints, x.root);
    const yaw = (-x.root.yaw * Math.PI) / 180, cs = Math.cos(yaw), sn = Math.sin(yaw);
    const bf = (v: number[]) => { const d = [v[0] - x.root.x, v[1], v[2] - x.root.z]; return [cs * d[0] + sn * d[2], d[1], -sn * d[0] + cs * d[2]]; };
    const h = bf(p[`${s}_wrist`]), hip = bf(p.hips);
    o.push({ t, h, rel: [h[0] - hip[0], h[1], h[2] - hip[2]] });
  }
  return o;
};
const series = { 'before (saved clip)': trace(before), after: trace(clip), 'after, no secondary': trace(noSec) };
const col: Record<string, string> = { 'before (saved clip)': '#c0392b', after: '#1e6fb5', 'after, no secondary': '#999' };
const speed = (ps: P[]) => ps.slice(1).map((p, i) => Math.hypot(p.h[0] - ps[i].h[0], p.h[1] - ps[i].h[1], p.h[2] - ps[i].h[2]) * 60);
const W = 1400, H1 = 300;
const svg: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H1 + 460}"><rect width="100%" height="100%" fill="#fbfaf7"/>`,
  `<text x="10" y="22" font-family="Helvetica" font-size="16" font-weight="600" fill="#222">${label ? label + ' · ' : ''}lasso hand (${s === 'r' ? 'right' : 'left'}) speed, m/s at 60 fps, body frame · ${((b - a) / 1000).toFixed(1)} s of the lasso phase</text>`];
const maxV = Math.max(...Object.values(series).flatMap((p) => speed(p)));
const X = (i: number, n: number) => 50 + (i / (n - 1)) * (W - 70);
const g = clip.dance![0];
for (let c = Math.ceil((a - g.t0Ms) / g.countMs); g.t0Ms + c * g.countMs <= b; c++) {
  const x = 50 + ((g.t0Ms + c * g.countMs - a) / (b - a)) * (W - 70);
  svg.push(`<line x1="${x}" y1="36" x2="${x}" y2="${H1 - 10}" stroke="#e4e4e4"/><text x="${x + 2}" y="${H1 - 12}" font-family="Helvetica" font-size="10" fill="#aaa">count ${c}</text>`);
}
for (const [k, ps] of Object.entries(series)) {
  const v = speed(ps);
  svg.push(`<polyline fill="none" stroke="${col[k]}" stroke-width="${k === 'after, no secondary' ? 1 : 1.8}" ${k === 'after, no secondary' ? 'stroke-dasharray="4 3"' : ''} points="${v.map((x, i) => `${X(i, v.length).toFixed(1)},${(H1 - 20 - (x / maxV) * (H1 - 70)).toFixed(1)}`).join(' ')}"/>`);
}
Object.keys(series).forEach((k, i) => svg.push(`<text x="${60 + i * 180}" y="48" font-family="Helvetica" font-size="13" fill="${col[k]}">— ${k}</text>`));
// path views: top (x, z) and front (x, y), hand relative to the pelvis
const views: [string, number, number][] = [['from above (side-to-side vs forward)', 0, 2], ['from the front (side-to-side vs height above the floor)', 0, 1]];
views.forEach(([name, u, v], vi) => {
  const ox = 40 + vi * 690, oy = H1 + 30, sz = 400;
  const all = Object.values(series).flatMap((p) => p.map((q) => q.rel));
  const cu = (Math.min(...all.map((q) => q[u])) + Math.max(...all.map((q) => q[u]))) / 2, cv = (Math.min(...all.map((q) => q[v])) + Math.max(...all.map((q) => q[v]))) / 2;
  const span = Math.max(...all.map((q) => Math.max(Math.abs(q[u] - cu), Math.abs(q[v] - cv)))) * 2.1;
  svg.push(`<text x="${ox}" y="${oy - 6}" font-family="Helvetica" font-size="13" fill="#333">hand path ${name}, horizontally relative to the pelvis (grid 5 cm)</text><rect x="${ox}" y="${oy}" width="${sz}" height="${sz}" fill="#fff" stroke="#ddd"/>`);
  for (let gq = -10; gq <= 10; gq++) {
    const px = ox + sz / 2 + ((gq * 0.05) / span) * sz;
    if (px > ox && px < ox + sz) svg.push(`<line x1="${px}" y1="${oy}" x2="${px}" y2="${oy + sz}" stroke="#f0f0f0"/><line x1="${ox}" y1="${px - ox + oy}" x2="${ox + sz}" y2="${px - ox + oy}" stroke="#f0f0f0"/>`);
  }
  for (const [k, ps] of Object.entries(series)) {
    if (k === 'after, no secondary') continue;
    svg.push(`<polyline fill="none" stroke="${col[k]}" stroke-opacity="0.8" stroke-width="1.4" points="${ps.map((q) => `${(ox + sz / 2 + ((q.rel[u] - cu) / span) * sz).toFixed(1)},${(oy + sz / 2 - ((q.rel[v] - cv) / span) * sz).toFixed(1)}`).join(' ')}"/>`);
  }
});
svg.push('</svg>');
const sharp = (await import('sharp')).default;
await sharp(Buffer.from(svg.join(''))).png().toFile(out);
console.log(out);
