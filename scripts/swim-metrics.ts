// Swim metrics (docs/swim.md): the body's angle to the water, the arm stroke rate and the arms' phase, the hands'
// path under / over the water, the breaths, the kick and the travel.
//   npx tsx scripts/swim-metrics.ts <run.json>... [--json out.json]
// 10 ms samples over the window (from 10% of the clip to 0.3 s before its end). The waterline is the pool's (clip.seats
// 'pool' h); a clip without a pool has no water and the water columns read '-'.
//   trunk   the trunk's angle to the horizontal (deg, median of hips -> neck: 0 = lying flat, 90 = upright)
//   rate    arm cycles a minute (each hand's travel along the trunk's axis, or across it when it sculls more than it
//           strokes; reversals with 12 cm hysteresis, the two hands' mean)
//   phase   the arms' phase difference (deg: 0 = together, 180 = alternating), from the lag of the best correlation of
//           the two hands' along-axis signals within one cycle
//   above   share of the time a hand is over the water (wrist above the waterline, the two hands' mean); hi / lo: the
//           highest a wrist gets over the water / the deepest under it (cm)
//   breaths mouth-out episodes (the mouth point over the water for >= 120 ms after being under); out: share of the
//           time the mouth is over the water
//   kick    kicks a second per leg (the ankle's travel along the pelvis' front axis from its hip, reversals with 5 cm
//           hysteresis)
//   travel  the root's horizontal distance start -> end (m), speed (m/s)
//   surface share of the time the trunk's middle is within the judge's band about the waterline (judge/checks.ts SWIM_SURFACE)
import { readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { SWIM_SURFACE } from '../src/humanoid/judge/checks.js';
import { swimOf } from '../src/humanoid/swim.js';
import type { HumanoidClip } from '../src/humanoid/types.js';

export interface SwimMetrics { stroke: string; water: boolean; trunk: number; rate: number; phase: number; above: number; hi: number; lo: number; breaths: number; out: number; kick: number; travel: number; speed: number; surface: number; dur: number }
const DT = 10;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
/** Down-going reversals of x with hysteresis h (one per cycle). */
function reversals(x: number[], h: number): number {
  let n = 0, dir = 0, ext = x[0] ?? 0;
  for (const v of x) {
    if (dir >= 0) { if (v > ext) ext = v; else if (ext - v > h) { if (dir > 0) n++; dir = -1; ext = v; } }
    else { if (v < ext) ext = v; else if (v - ext > h) { dir = 1; ext = v; } }
  }
  return n;
}
function corr(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  const ma = a.slice(0, n).reduce((s, x) => s + x, 0) / n, mb = b.slice(0, n).reduce((s, x) => s + x, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; sab += da * db; saa += da * da; sbb += db * db; }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

export function swimMetrics(clip: HumanoidClip, prompt: string): SwimMetrics {
  const stroke = swimOf(prompt)?.stroke ?? 'free';
  const pool = ((clip as HumanoidClip & { seats?: { kind: string; h: number }[] }).seats ?? []).find((s) => s.kind === 'pool');
  const W = pool?.h;
  const t0 = 0.1 * clip.durationMs, t1 = clip.durationMs - 300;
  const fs: FkResult[] = [];
  const roots: { x: number; z: number }[] = [];
  for (let t = t0; t <= t1; t += DT) { const s = sampleClip(clip, t); fs.push(fkFull(s.joints, s.root)); roots.push({ x: s.root.x, z: s.root.z }); }
  const trunk: number[] = [], along: Record<'l' | 'r', number[]> = { l: [], r: [] }, side: Record<'l' | 'r', number[]> = { l: [], r: [] }, kickX: Record<'l' | 'r', number[]> = { l: [], r: [] };
  let above = 0, hi = -Infinity, lo = Infinity, out = 0, breaths = 0, surf = 0;
  let mouthUp = false, upMs = 0, wasDown = false;
  for (const f of fs) {
    const ax = f.pos.neck.clone().sub(f.pos.hips);
    trunk.push((Math.atan2(ax.y, Math.hypot(ax.x, ax.z)) * 180) / Math.PI);
    const axis = ax.clone().normalize();
    const mid = f.pos.l_shoulder.clone().add(f.pos.r_shoulder).multiplyScalar(0.5);
    const across = f.pos.l_shoulder.clone().sub(f.pos.r_shoulder).normalize();
    for (const s of ['l', 'r'] as const) { along[s].push(f.pos[`${s}_wrist`].clone().sub(mid).dot(axis)); side[s].push(f.pos[`${s}_wrist`].clone().sub(mid).dot(across) * (s === 'l' ? 1 : -1)); }
    const front = new Vector3(0, 0, 1).applyQuaternion(f.rot.hips);
    for (const s of ['l', 'r'] as const) kickX[s].push(f.pos[`${s}_ankle`].clone().sub(f.pos[`${s}_hip`]).dot(front));
    if (W !== undefined) {
      for (const s of ['l', 'r'] as const) { const y = f.pos[`${s}_wrist`].y - W; if (y > 0) above += 0.5; hi = Math.max(hi, y); lo = Math.min(lo, y); }
      const mouth = new Vector3(0, 0.04, 0.1).applyQuaternion(f.rot.head).add(f.pos.head);
      const up = mouth.y > W;
      if (up) out++;
      if (up) { upMs += DT; if (!mouthUp && upMs >= 120 && wasDown) { breaths++; mouthUp = true; } }
      else { upMs = 0; mouthUp = false; wasDown = true; }
      const m = (f.pos.hips.y + f.pos.neck.y) / 2 - W;
      if (m >= -SWIM_SURFACE.below && m <= SWIM_SURFACE.above) surf++;
    }
  }
  const secs = (fs.length * DT) / 1000;
  // (sculling hands move across the body, not along it: the larger of the two counts)
  const aCyc = (reversals(along.l, 0.12) + reversals(along.r, 0.12)) / 2, sCyc = (reversals(side.l, 0.12) + reversals(side.r, 0.12)) / 2;
  const sig = sCyc > aCyc ? side : along;
  const cycles = Math.max(aCyc, sCyc);
  const rate = (cycles / secs) * 60;
  // phase: the lag (within one cycle) of the best correlation between the two hands
  let phase = NaN;
  if (cycles >= 1) {
    const T = Math.round((secs / cycles) * 1000 / DT);
    let best = -Infinity, lag = 0;
    for (let k = 0; k < T; k++) { const c = corr(sig.l.slice(0, sig.l.length - T), sig.r.slice(k, k + sig.l.length - T)); if (c > best) { best = c; lag = k; } }
    const ph = (360 * lag) / T;
    phase = ph > 180 ? 360 - ph : ph;
  }
  const kick = ((reversals(kickX.l, 0.05) + reversals(kickX.r, 0.05)) / 2) / secs;
  const a = roots[0], z = roots[roots.length - 1];
  const travel = Math.hypot(z.x - a.x, z.z - a.z);
  const n = fs.length;
  const r = (x: number, k = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** k) / 10 ** k : NaN);
  return {
    stroke, water: W !== undefined, trunk: r(med(trunk), 1), rate: r(rate, 1), phase: r(phase, 0), above: W !== undefined ? r(above / n) : NaN, hi: W !== undefined ? r(hi * 100, 0) : NaN, lo: W !== undefined ? r(lo * 100, 0) : NaN,
    breaths: W !== undefined ? breaths : NaN, out: W !== undefined ? r(out / n) : NaN, kick: r(kick), travel: r(travel), speed: r(travel / secs), surface: W !== undefined ? r(surf / n) : NaN, dur: clip.durationMs,
  };
}

const isMain = process.argv[1]?.endsWith('swim-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json');
  const rows: (SwimMetrics & { file: string; prompt: string })[] = [];
  const f = (x: number) => (Number.isFinite(x) ? String(x) : '-');
  console.log(['file', 'stroke', 'trunk', 'rate', 'phase', 'above', 'hi', 'lo', 'breaths', 'out', 'kick', 'travel', 'speed', 'surface', 'dur'].join('\t'));
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { prompt?: string; decision?: { prompt?: string }; clip: HumanoidClip };
    const prompt = run.prompt ?? run.decision?.prompt ?? run.clip.prompt ?? '';
    const m = swimMetrics(run.clip, prompt);
    rows.push({ ...m, file: file.split('/').pop()!, prompt });
    console.log([file.split('/').pop(), m.stroke, f(m.trunk), f(m.rate), f(m.phase), f(m.above), f(m.hi), f(m.lo), f(m.breaths), f(m.out), f(m.kick), f(m.travel), f(m.speed), f(m.surface), m.dur].join('\t'));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
