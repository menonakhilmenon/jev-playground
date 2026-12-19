// Measured easing (docs/motionlib.md "Measured easing"): per action class, the speed profile of real discrete moves in
// the motion library, and the cubic-bezier that best fits the median progress curve. Offline, deterministic.
//
//   npx tsx scripts/ease-fit.ts [--lib out/sources2/lib-v2] [--out out/sources2/ease-fit.json] [--all]
//
// Leakage: takes that share performer + action with an eval20 reference clip (data/quality/eval-set.json) are left out
// (the strict motionlib exclusion), so the scorecard's real references never shape the easing they are scored against.
// --all keeps them (reported only).
//
// Method (30 fps, body-frame positions through the engine's sampler, 3-frame mean):
//   effector  = the wrist that travels most in the segment (both-hands takes: the larger), the head for bows.
//   movement  = effector speed >= 0.3 m/s, kept while >= 0.12 m/s; then widened to the surrounding speed minima (the
//               true start and stop), and cut at the first speed minimum below 40% of the peak after the peak (so the
//               raise into a wave ends before the oscillation). Kept: 0.25-2.0 s, chord >= 0.15 m.
//   profile   = progress s(u) = projection of (p(t) - p0) on the chord / chord length, u = normalised time; speed = ds/du.
//   stats     = time-to-peak fraction, accel/decel time ratio (tpeak / (1 - tpeak)), peak/mean speed, overshoot (how far
//               the effector goes past the end point in the next 300 ms, / chord) and settle time (back within 2%).
//   fit       = cubic-bezier(x1, y1, x2, y2) minimising the squared error to the median s(u) (21 points); y2 may exceed
//               1 only by the measured median overshoot.
// Output: aggregate statistics only (no frames).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { JOINTS, type JointName, type Vec3 } from '../src/humanoid/types.js';
import { clipSeries } from '../src/humanoid/quality/series.js';
import { bodyTracks, smooth } from '../src/humanoid/quality/metrics.js';
import { trackToClip } from '../src/humanoid/realism/v2.js';
import { keyEasing } from '../src/humanoid/sample.js';
import type { ClipTrack, MotionLibIndex } from '../src/humanoid/motionlib/types.js';
import { leakageExclusion } from '../src/humanoid/motionlib/library.js';
import { EASE_CLASSES, type EaseClass } from '../src/humanoid/ease.js';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const LIB = val('--lib') ?? 'out/sources2/lib-v2';
const OUT = val('--out') ?? 'out/sources2/ease-fit.json';
const FPS = 30;
const J = (j: JointName) => JOINTS.indexOf(j);
const U = Array.from({ length: 21 }, (_, i) => i / 20);

/** Library label -> action class (arm classes are split by direction below). */
function labelClass(label: string): 'wave' | 'raise' | 'point' | 'reach' | 'bow' | 'gesture' | null {
  if (/^(wave.*|bye|byebye)$/.test(label)) return 'wave';
  if (/^(raise-up-.*|respond|high_five)$/.test(label)) return 'raise';
  if (/^(point|signal|guide|give_directions|direct_traffic|call)$/.test(label)) return 'point';
  if (/^(reach|pay)$/.test(label)) return 'reach';
  if (/^(bow|curtsey)$/.test(label)) return 'bow';
  if (/^(talk_gesture|argue|shrug|conduct)$/.test(label)) return 'gesture';
  return null;
}

interface Move { cls: EaseClass; clip: string; durMs: number; chord: number; tpeak: number; peakOverMean: number; overshoot: number; settleMs: number; s: number[] }

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const sm = (tr: Vec3[], r = 1): Vec3[] => {
  const xs = smooth(tr.map((p) => p[0]), r), ys = smooth(tr.map((p) => p[1]), r), zs = smooth(tr.map((p) => p[2]), r);
  return tr.map((_, i) => [xs[i], ys[i], zs[i]]);
};
const interp = (xs: number[], x: number) => { const i = Math.min(xs.length - 2, Math.max(0, Math.floor(x))); const f = x - i; return xs[i] * (1 - f) + xs[i + 1] * f; };
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };

function movesOf(tr: Vec3[], fps: number): Array<[number, number]> {
  const spd = tr.map((p, i) => (i === 0 ? 0 : norm(sub(p, tr[i - 1])) * fps));
  const runs: Array<[number, number]> = [];
  let i = 0;
  while (i < spd.length) {
    if (spd[i] < 0.3) { i++; continue; }
    let a = i, b = i;
    while (a > 0 && spd[a - 1] >= 0.12) a--;
    while (b < spd.length - 1 && spd[b + 1] >= 0.12) b++;
    // widen to the speed minima around the run
    while (a > 0 && spd[a - 1] < spd[a] && spd[a] > 0.02) a--;
    let pk = a;
    for (let k = a; k <= b; k++) if (spd[k] > spd[pk]) pk = k;
    // cut at the first local minimum below 40% of the peak after the peak
    let e = b;
    for (let k = pk + 1; k < b; k++) if (spd[k] < 0.4 * spd[pk] && spd[k] <= spd[k - 1] && spd[k] <= spd[k + 1]) { e = k; break; }
    if (e === b) while (e < spd.length - 1 && spd[e + 1] < spd[e] && spd[e] > 0.02) e++;
    runs.push([a, e]);
    i = Math.max(b, e) + 1;
  }
  return runs;
}

function measure(tr: Vec3[], a: number, e: number): Omit<Move, 'cls' | 'clip'> | null {
  const durMs = ((e - a) * 1000) / FPS;
  const chordV = sub(tr[e], tr[a]);
  const chord = norm(chordV);
  if (durMs < 250 || durMs > 2000 || chord < 0.15) return null;
  const proj = (p: Vec3) => dot(sub(p, tr[a]), chordV) / (chord * chord);
  const sFrames = tr.slice(a, e + 1).map(proj);
  const s = U.map((u) => interp(sFrames, u * (sFrames.length - 1)));
  const v = sFrames.slice(1).map((x, k) => (x - sFrames[k]) * (sFrames.length - 1));
  let pk = 0;
  for (let k = 0; k < v.length; k++) if (v[k] > v[pk]) pk = k;
  const tpeak = (pk + 0.5) / v.length;
  const after = tr.slice(e, Math.min(tr.length, e + Math.round(0.3 * FPS) + 1)).map(proj);
  const overshoot = Math.max(0, Math.max(...after) - 1);
  let settle = 0;
  for (let k = after.length - 1; k >= 0; k--) if (Math.abs(after[k] - 1) > 0.02) { settle = ((k + 1) * 1000) / FPS; break; }
  return { durMs, chord, tpeak, peakOverMean: Math.max(...v), overshoot, settleMs: Math.min(settle, 300), s };
}

function fitBezier(target: number[], maxY2: number): { bez: [number, number, number, number]; rmse: number } {
  let best: { bez: [number, number, number, number]; rmse: number } = { bez: [0.42, 0, 0.58, 1], rmse: Infinity };
  const steps = (lo: number, hi: number, d: number) => { const o: number[] = []; for (let x = lo; x <= hi + 1e-9; x += d) o.push(Math.round(x * 1000) / 1000); return o; };
  const y2s = steps(1, Math.max(1, maxY2), 0.02);
  for (const x1 of steps(0, 0.9, 0.05)) for (const y1 of steps(0, 0.5, 0.05)) for (const x2 of steps(0.1, 1, 0.05)) for (const y2 of y2s) {
    const fn = keyEasing(`cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`);
    let se = 0;
    for (let k = 0; k < U.length; k++) se += (fn(U[k]) - target[k]) ** 2;
    const rmse = Math.sqrt(se / U.length);
    if (rmse < best.rmse) best = { bez: [x1, y1, x2, y2], rmse };
  }
  return best;
}

function main() {
  const index = JSON.parse(readFileSync(join(LIB, 'index.json'), 'utf8')) as MotionLibIndex;
  const tracks = JSON.parse(gunzipSync(readFileSync(join(LIB, 'tracks.json.gz'))).toString('utf8')) as Record<string, ClipTrack>;
  const evalIds = (JSON.parse(readFileSync('data/quality/eval-set.json', 'utf8')) as { items: { id: string }[] }).items.map((x) => x.id);
  const excl = argv.includes('--all') ? [] : evalIds.filter((id) => index.clips.some((c) => c.id === id)).map((id) => leakageExclusion(id, 'performer_action', index));
  const excludedClips = new Set(index.clips.filter((c) => excl.some((f) => f({ clip: c.id } as never))).map((c) => c.id));
  const moves: Move[] = [];
  const used = new Set<string>();
  for (const c of index.clips) {
    const lc = labelClass(c.label);
    if (!lc || excludedClips.has(c.id) || !tracks[c.id]) continue;
    const series = clipSeries(trackToClip(tracks[c.id]), FPS);
    const body = bodyTracks(series);
    const eff: JointName[] = lc === 'bow' ? ['head'] : ['l_wrist', 'r_wrist'];
    // the effector(s) that travel: both wrists in two-handed takes, else the one with the larger path
    const path = (j: JointName) => { const t = body[J(j)]; let s = 0; for (let k = 1; k < t.length; k++) s += norm(sub(t[k], t[k - 1])); return s; };
    const lens = eff.map(path);
    const chosen = eff.filter((_, k) => lens[k] >= 0.6 * Math.max(...lens));
    for (const j of chosen) {
      const tr = sm(body[J(j)], 1);
      for (const [a, e] of movesOf(tr, FPS)) {
        const m = measure(tr, a, e);
        if (!m) continue;
        const dy = tr[e][1] - tr[a][1];
        // arm classes by direction: a move that ends clearly higher is the raise (into the wave / signal), one that
        // ends clearly lower is the lowering; the rest are the gesture strokes of the class
        let cls: EaseClass | 'other';
        if (lc === 'bow') cls = dy < -0.1 ? 'bow' : 'bow_up';
        else if (dy < -0.15) cls = 'lower';
        else if (lc === 'wave') cls = dy > 0.15 ? 'wave' : 'other';
        else if (lc === 'raise') cls = dy > 0.15 ? 'raise' : 'other';
        else cls = lc;
        if (cls === 'other') continue;
        moves.push({ cls: cls as EaseClass, clip: c.id, ...m });
        used.add(c.id);
      }
    }
  }
  const out: Record<string, unknown> = {};
  const fits: Record<string, [number, number, number, number]> = {};
  for (const cls of [...EASE_CLASSES, 'all' as const]) {
    const ms = cls === 'all' ? moves : moves.filter((m) => m.cls === cls);
    if (ms.length < 8) { out[cls] = { n: ms.length, note: 'too few moves' }; continue; }
    const med = U.map((_, k) => median(ms.map((m) => m.s[k])));
    const ov = median(ms.map((m) => m.overshoot));
    const fit = fitBezier(med, 1 + Math.min(0.1, ov));
    const generic = keyEasing('ease_in_out');
    const rmseGeneric = Math.sqrt(U.reduce((a, u, k) => a + (generic(u) - med[k]) ** 2, 0) / U.length);
    fits[cls] = fit.bez;
    out[cls] = {
      n: ms.length, clips: new Set(ms.map((m) => m.clip)).size,
      durMs: [q(ms.map((m) => m.durMs), 0.25), median(ms.map((m) => m.durMs)), q(ms.map((m) => m.durMs), 0.75)].map(Math.round),
      chordM: +median(ms.map((m) => m.chord)).toFixed(3),
      tpeak: [q(ms.map((m) => m.tpeak), 0.25), median(ms.map((m) => m.tpeak)), q(ms.map((m) => m.tpeak), 0.75)].map((x) => +x.toFixed(3)),
      accelDecel: +median(ms.map((m) => m.tpeak / Math.max(0.02, 1 - m.tpeak))).toFixed(3),
      peakOverMean: +median(ms.map((m) => m.peakOverMean)).toFixed(3),
      overshoot: { p50: +ov.toFixed(3), p75: +q(ms.map((m) => m.overshoot), 0.75).toFixed(3), share: +(ms.filter((m) => m.overshoot > 0.02).length / ms.length).toFixed(3) },
      settleMs: Math.round(median(ms.map((m) => m.settleMs))),
      medianProgress: med.map((x) => +x.toFixed(3)),
      fit: { bezier: `cubic-bezier(${fit.bez.join(', ')})`, rmse: +fit.rmse.toFixed(4), rmseEaseInOut: +rmseGeneric.toFixed(4) },
    };
  }
  mkdirSync(OUT.replace(/\/[^/]+$/, ''), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ lib: LIB, clips: used.size, excludedClips: excludedClips.size, moves: moves.length, classes: out }, null, 1));
  for (const [k, v] of Object.entries(out)) {
    const o = v as { n: number; tpeak?: number[]; accelDecel?: number; peakOverMean?: number; overshoot?: { p50: number; share: number }; durMs?: number[]; fit?: { bezier: string; rmse: number; rmseEaseInOut: number } };
    console.log(`${k.padEnd(8)} n=${String(o.n).padStart(4)} ${o.fit ? `tpeak ${o.tpeak![1]} a/d ${o.accelDecel} p/m ${o.peakOverMean} ov ${o.overshoot!.p50} (${o.overshoot!.share}) dur ${o.durMs![1]} ${o.fit.bezier} rmse ${o.fit.rmse} (ease_in_out ${o.fit.rmseEaseInOut})` : 'too few'}`);
  }
  console.log(JSON.stringify(fits));
}

main();
