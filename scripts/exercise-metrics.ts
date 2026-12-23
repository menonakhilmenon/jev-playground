// Rhythmic exercise metrics (docs/exercise.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/exercise-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// Per clip (10 ms samples, world space, character frame from the root yaw):
//   flights / fHz / apexCm: intervals with both feet >= 1.5 cm off the floor (>= 60 ms); rate between the first and
//            last take-off; apex = median of each flight's highest lowest-foot point
//   pen:     lowest foot point (cm; < 0 = through the floor)
//   spread:  ankle-to-ankle lateral distance (cm) p5 / p95; opens = peaks of spread >= closed + 15 cm
//   up:      both wrists above the head top (peaks); couple = correlation of spread with the mean wrist height
//            (+1 = arms up as the feet land wide)
//   slide:   summed horizontal drift (cm) of foot contact points on the floor (< 8 mm) in consecutive frames
//   bounce:  pelvis height p2p (cm); squats = pelvis-drop peaks >= 20 cm below standing, sqDepth = median drop,
//            heel = p95 heel height (cm) at the squat bottoms; armFwd = median wrist forward of the pelvis (cm) there
//   loopsF / loopsB: wrist turns about the shoulder in the side (y-z) plane, forward (over the top) / backward,
//            mean of both arms
//   knee:    knee-lift peaks (>= 8 cm), kneeCm = median peak height above the standing knee, kHz = lifts/s
//   wristHip: median wrist height above the pelvis (cm) while airborne/cycling; elbow = mean elbow flexion (deg)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface ExerciseMetrics {
  dur: number; flights: number; fHz: number; apexCm: number; pen: number; spread5: number; spread95: number; opens: number;
  up: number; couple: number; slide: number; bounce: number; squats: number; sqDepth: number; heel: number; armFwd: number;
  loopsF: number; loopsB: number; knee: number; kneeCm: number; kHz: number; wristHip: number; elbow: number;
}

const DT = 10;
const median = (a: number[]) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
function peaks(v: number[], min: number, prom: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < v.length - 1; i++) {
    if (!(v[i] >= min && v[i] >= v[i - 1] && v[i] > v[i + 1])) continue;
    let l = i, lo = v[i];
    while (l > 0 && v[l - 1] <= v[l] + 1e-9) { l--; lo = Math.min(lo, v[l]); if (v[i] - lo >= prom) break; }
    let r = i, ro = v[i];
    while (r < v.length - 1 && v[r + 1] <= v[r] + 1e-9) { r++; ro = Math.min(ro, v[r]); if (v[i] - ro >= prom) break; }
    if (v[i] - lo >= prom && v[i] - ro >= prom) out.push(i);
  }
  return out;
}
/** Rising crossings of `hi` with hysteresis (back below `lo` before the next one counts). */
function crossings(v: number[], hi: number, lo: number): number {
  let n = 0, above = false;
  for (const x of v) { if (!above && x >= hi) { n++; above = true; } else if (above && x < lo) above = false; }
  return n;
}
const corr = (a: number[], b: number[]) => {
  if (a.length < 3) return 0;
  const ma = a.reduce((x, y) => x + y, 0) / a.length, mb = b.reduce((x, y) => x + y, 0) / b.length;
  let sab = 0, sa = 0, sb = 0;
  for (let k = 0; k < a.length; k++) { sab += (a[k] - ma) * (b[k] - mb); sa += (a[k] - ma) ** 2; sb += (b[k] - mb) ** 2; }
  return sa > 1e-9 && sb > 1e-9 ? sab / Math.sqrt(sa * sb) : 0;
};

export function exerciseMetrics(clip: HumanoidClip): ExerciseMetrics {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const yaw = s.root.yaw ?? 0;
    const side = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw)), fw = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const pt = (sd: 'l' | 'r', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[`${sd}_ankle`]).add(f.pos[`${sd}_ankle`]);
    return { s, f, side, fw, heel: { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) }, toe: { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) } };
  });
  const low = (x: typeof F[number], sd: 'l' | 'r') => Math.min(x.heel[sd].y, x.toe[sd].y) * 100;
  const footLow = F.map((x) => Math.min(low(x, 'l'), low(x, 'r')));
  const pen = Math.min(...footLow);
  // flights
  const air = footLow.map((y) => y >= 1.5);
  const fl: [number, number][] = [];
  for (let i = 0; i < n; i++) if (air[i]) { let j = i; while (j + 1 < n && air[j + 1]) j++; if ((j - i + 1) * DT >= 60) fl.push([i, j]); i = j; }
  const apexCm = median(fl.map(([a, b]) => Math.max(...footLow.slice(a, b + 1))));
  const fHz = fl.length >= 2 && fl[fl.length - 1][0] > fl[0][0] ? (fl.length - 1) / (((fl[fl.length - 1][0] - fl[0][0]) * DT) / 1000) : 0;
  // spread
  const spread = F.map((x) => Math.abs(x.f.pos.l_ankle.clone().sub(x.f.pos.r_ankle).dot(x.side)) * 100);
  const spread5 = pct(spread, 0.05), spread95 = pct(spread, 0.95);
  const opens = crossings(spread, spread5 + 20, spread5 + 8);
  // arms
  const headTop = F.map((x) => x.f.pos.head.y * 100 + 12);
  const wristY = F.map((x) => ((x.f.pos.l_wrist.y + x.f.pos.r_wrist.y) / 2) * 100);
  const upSig = F.map((x, i) => Math.min(x.f.pos.l_wrist.y, x.f.pos.r_wrist.y) * 100 - headTop[i]);
  const up = crossings(upSig, 0, -20);
  const couple = corr(spread, wristY);
  // slide
  let slide = 0;
  for (let i = 1; i < n; i++) for (const sd of ['l', 'r'] as const) for (const p of ['heel', 'toe'] as const) {
    const c = F[i][p][sd], c0 = F[i - 1][p][sd];
    if (c.y < 0.008 && c0.y < 0.008) slide += Math.hypot(c.x - c0.x, c.z - c0.z) * 100;
  }
  const py = F.map((x) => x.f.pos.hips.y * 100);
  const bounce = pct(py, 0.98) - pct(py, 0.02);
  // squats
  const stand = pct(py, 0.9);
  const drop = py.map((y) => stand - y);
  // squat bottoms: the deepest frame of each excursion past 20 cm (hysteresis back above 8 cm)
  const sq: number[] = [];
  for (let i = 0, k = -1; i < n; i++) {
    if (drop[i] >= 20) { if (k < 0 || drop[i] > drop[k]) k = i; }
    else if (drop[i] < 8 && k >= 0) { sq.push(k); k = -1; }
    if (i === n - 1 && k >= 0) sq.push(k);
  }
  const sqDepth = median(sq.map((i) => drop[i]));
  const heel = pct(sq.map((i) => Math.max(F[i].heel.l.y, F[i].heel.r.y) * 100), 0.95);
  const armFwd = median(sq.map((i) => ((F[i].f.pos.l_wrist.clone().add(F[i].f.pos.r_wrist).multiplyScalar(0.5).sub(F[i].f.pos.hips)).dot(F[i].fw)) * 100));
  // arm loops: wrist angle about the shoulder in the (up, forward) plane, unwrapped
  const loops = (sd: 'l' | 'r') => {
    let tot = 0, fwd = 0, bwd = 0, prev: number | undefined;
    for (const x of F) {
      const d = x.f.pos[`${sd}_wrist`].clone().sub(x.f.pos[`${sd}_shoulder`]);
      const a = Math.atan2(d.dot(x.fw), d.y);
      if (prev !== undefined) { let da = a - prev; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; tot += da; if (da > 0) fwd += da; else bwd -= da; }
      prev = a;
    }
    // forward / backward turns (signed net would cancel forward-then-backward circles); small wobble excluded
    void tot;
    return [fwd / (2 * Math.PI), bwd / (2 * Math.PI)];
  };
  // knees
  const k0 = { l: F[0].f.pos.l_knee.y - F[0].f.pos.hips.y, r: F[0].f.pos.r_knee.y - F[0].f.pos.hips.y };
  const kl = F.map((x) => (x.f.pos.l_knee.y - x.f.pos.hips.y - k0.l) * 100), kr = F.map((x) => (x.f.pos.r_knee.y - x.f.pos.hips.y - k0.r) * 100);
  const kp = [...peaks(kl, 8, 4).map((i) => ({ i, v: kl[i] })), ...peaks(kr, 8, 4).map((i) => ({ i, v: kr[i] }))].sort((a, b) => a.i - b.i);
  const kHz = kp.length >= 2 && kp[kp.length - 1].i > kp[0].i ? (kp.length - 1) / (((kp[kp.length - 1].i - kp[0].i) * DT) / 1000) : 0;
  const win = fl.length ? F.slice(fl[0][0], fl[fl.length - 1][1] + 1) : F;
  const wristHip = median(win.map((x) => ((x.f.pos.l_wrist.y + x.f.pos.r_wrist.y) / 2 - x.f.pos.hips.y) * 100));
  const elbow = win.reduce((a, x) => a + (-x.s.joints.l_elbow[0] - x.s.joints.r_elbow[0]) / 2, 0) / win.length;
  return {
    dur: clip.durationMs, flights: fl.length, fHz, apexCm, pen, spread5, spread95, opens, up, couple, slide, bounce, squats: sq.length, sqDepth, heel, armFwd,
    loopsF: (loops('l')[0] + loops('r')[0]) / 2, loopsB: (loops('l')[1] + loops('r')[1]) / 2, knee: kp.length, kneeCm: median(kp.map((p) => p.v)), kHz, wristHip, elbow,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const keys: (keyof ExerciseMetrics)[] = ['dur', 'flights', 'fHz', 'apexCm', 'pen', 'spread5', 'spread95', 'opens', 'up', 'couple', 'slide', 'bounce', 'squats', 'sqDepth', 'heel', 'armFwd', 'loopsF', 'loopsB', 'knee', 'kneeCm', 'kHz', 'wristHip', 'elbow'];
  const rows: Record<string, ExerciseMetrics> = {};
  console.log('file'.padEnd(34) + keys.map((k) => k.slice(0, 7).padStart(8)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = exerciseMetrics(clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '').replace(/_off$/, '');
    rows[name] = m;
    console.log(name.slice(0, 33).padEnd(34) + keys.map((k) => (Number.isInteger(m[k]) ? String(m[k]) : m[k].toFixed(1)).padStart(8)).join(''));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
