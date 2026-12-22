// Walk quality metrics (docs/walk.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/walk-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions. Without it the saved clip is used.
// Per clip, over the walking frames (root speed > 0.15 m/s):
//   slide: horizontal speed of a planted foot's lowest contact point (heel or toe, < 1.2 cm off the floor), cm/s mean
//          and p95, and the summed planted drift (cm per metre walked)
//   pen:   deepest heel/toe below the floor (cm)
//   arm:   upper-arm sagittal swing (deg, shoulder joint X, oscillation p3-p97 about a one-cycle moving mean), wrist fore-aft p2p relative to the pelvis (cm)
//   bob / sway / headBob: pelvis vertical, lateral and head vertical oscillation (cm, about a one-cycle moving mean)
//   yawP / rollP: pelvis yaw / roll p2p (deg); chestYaw: chest world yaw relative to the pelvis p2p
//   knee: stance-knee flexion mean (deg), knee at touchdown (deg), max knee angular speed (deg/s)
//   step: mean step length (m), cadence (steps/min), speed (m/s)
//   jerk: p95 pelvis jerk (m/s^3), headBob p2p (cm)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface WalkMetrics {
  walkS: number; distM: number; slideMean: number; slideP95: number; slidePerM: number; pen: number;
  armL: number; armR: number; wristP2p: number; bob: number; sway: number; yawP: number; rollP: number; chestYaw: number;
  kneeStance: number; kneeTouch: number; kneeVelMax: number; stepM: number; cadence: number; speed: number; jerkP95: number; headBob: number;
}

const DT = 10;
const p2p = (a: number[]) => (a.length ? Math.max(...a) - Math.min(...a) : 0);
const pct = (a: number[], q: number) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

export function walkMetrics(clip: HumanoidClip): WalkMetrics | null {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const pt = (side: 'l' | 'r', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]);
    return { s, f, heel: { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) }, toe: { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) } };
  });
  // root speed (smoothed over 0.3 s)
  const W = 15;
  const speed = F.map((_, i) => {
    const a = F[Math.max(0, i - W)].s.root, b = F[Math.min(n - 1, i + W)].s.root;
    return Math.hypot(b.x - a.x, b.z - a.z) / (((Math.min(n - 1, i + W) - Math.max(0, i - W)) * DT) / 1000);
  });
  const walking = speed.map((v) => v > 0.15);
  const idx = walking.flatMap((w, i) => (w ? [i] : []));
  if (idx.length < 30) return null;
  const slides: number[] = [];
  let drift = 0, pen = 0;
  const touch: number[] = [], stanceKnee: number[] = [];
  let steps = 0;
  for (const side of ['l', 'r'] as const) {
    let prevPlanted = false;
    for (let i = 1; i < n; i++) {
      pen = Math.min(pen, F[i].heel[side].y, F[i].toe[side].y);
      // each contact point (heel, toe) on its own: on the floor (< 8 mm) in both frames -> its horizontal speed is slide
      let any = false;
      for (const pts of [F[i].heel, F[i].toe] as const) {
        const prev = pts === F[i].heel ? F[i - 1].heel : F[i - 1].toe;
        const c = pts[side], c0 = prev[side];
        if (c.y < 0.008 && c0.y < 0.008) {
          any = true;
          if (walking[i]) { const d = Math.hypot(c.x - c0.x, c.z - c0.z); slides.push((d / (DT / 1000)) * 100); drift += d; }
        }
      }
      const planted = any;
      if (walking[i] && planted) stanceKnee.push(F[i].s.joints[`${side}_knee`][0]);
      if (walking[i] && planted && !prevPlanted) { touch.push(F[i].s.joints[`${side}_knee`][0]); steps++; }
      prevPlanted = planted;
    }
  }
  const J = (k: number) => F[k].s.joints;
  // oscillation p2p (p3-p97) about a one-cycle (+-0.55 s) moving mean: pose transitions inside the walk do not count
  const osc = (v: (k: number) => number) => {
    const d = idx.map((i) => { let m = 0, c = 0; for (let k = Math.max(0, i - 55); k <= Math.min(n - 1, i + 55); k++) { m += v(k); c++; } return v(i) - m / c; });
    return pct(d, 0.97) - pct(d, 0.03);
  };
  const armL = osc((k) => J(k).l_shoulder[0]), armR = osc((k) => J(k).r_shoulder[0]);
  // pelvis frame quantities
  const hips = F.map((x) => x.f.pos.hips);
  const yawOf = (k: number) => F[k].s.root.yaw * Math.PI / 180;
  const wrist: number[] = [];
  for (const i of idx) {
    const y = yawOf(i);
    const fwd = [Math.sin(y), Math.cos(y)];
    for (const side of ['l', 'r'] as const) {
      const w = F[i].f.pos[`${side}_wrist`];
      wrist.push(((w.x - hips[i].x) * fwd[0] + (w.z - hips[i].z) * fwd[1]) * 100);
    }
  }
  const M = 55; // ~1.1 s moving mean (one gait cycle)
  const lat: number[] = [];
  for (const i of idx) {
    let mx = 0, mz = 0, c = 0;
    for (let k = Math.max(0, i - M); k <= Math.min(n - 1, i + M); k++) { mx += hips[k].x; mz += hips[k].z; c++; }
    const y = yawOf(i);
    lat.push(((hips[i].x - mx / c) * Math.cos(y) - (hips[i].z - mz / c) * Math.sin(y)) * 100);
  }
  const chestYaw = idx.map((i) => { const q = F[i].f.rot.hips.clone().invert().multiply(F[i].f.rot.chest); const v = new Vector3(0, 0, 1).applyQuaternion(q); return Math.atan2(v.x, v.z) * 180 / Math.PI; });
  const kneeVel: number[] = [];
  for (const i of idx) if (i > 0) for (const s of ['l', 'r'] as const) kneeVel.push(Math.abs(J(i)[`${s}_knee`][0] - J(i - 1)[`${s}_knee`][0]) / (DT / 1000));
  const jerk: number[] = [];
  for (const i of idx) if (i >= 3) {
    const d = (k: number) => hips[k];
    const j = new Vector3().copy(d(i)).addScaledVector(d(i - 1), -3).addScaledVector(d(i - 2), 3).addScaledVector(d(i - 3), -1).multiplyScalar(1 / (DT / 1000) ** 3);
    jerk.push(j.length());
  }
  const walkS = (idx.length * DT) / 1000;
  let distM = 0;
  for (let k = 1; k < idx.length; k++) { const a = F[idx[k - 1]].s.root, b = F[idx[k]].s.root; if (idx[k] === idx[k - 1] + 1) distM += Math.hypot(b.x - a.x, b.z - a.z); }
  return {
    walkS, distM, slideMean: mean(slides), slideP95: pct(slides, 0.95), slidePerM: distM > 0 ? (drift * 100) / distM : 0, pen: pen * 100,
    armL, armR, wristP2p: p2p(wrist), bob: osc((k) => hips[k].y) * 100, sway: pct(lat, 0.97) - pct(lat, 0.03),
    yawP: p2p(idx.map((i) => J(i).hips[1])), rollP: p2p(idx.map((i) => J(i).hips[2])), chestYaw: p2p(chestYaw),
    kneeStance: mean(stanceKnee), kneeTouch: mean(touch), kneeVelMax: pct(kneeVel, 0.99), stepM: steps ? distM / steps : 0, cadence: walkS ? (steps / walkS) * 60 : 0,
    speed: walkS ? distM / walkS : 0, jerkP95: pct(jerk, 0.95), headBob: osc((k) => F[k].f.pos.head.y) * 100,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, WalkMetrics | null> = {};
  const keys: (keyof WalkMetrics)[] = ['walkS', 'speed', 'stepM', 'cadence', 'slideMean', 'slideP95', 'slidePerM', 'pen', 'armL', 'armR', 'wristP2p', 'bob', 'sway', 'yawP', 'rollP', 'chestYaw', 'kneeStance', 'kneeTouch', 'kneeVelMax', 'jerkP95', 'headBob'];
  console.log('file'.padEnd(44) + keys.map((k) => k.slice(0, 8).padStart(9)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = walkMetrics(clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '');
    rows[name] = m;
    console.log(name.slice(0, 43).padEnd(44) + (m ? keys.map((k) => m[k].toFixed(2).padStart(9)).join('') : '   (no walk)'));
  }
  const ms = Object.values(rows).filter((m): m is WalkMetrics => !!m);
  console.log('MEAN'.padEnd(44) + keys.map((k) => mean(ms.map((m) => m[k])).toFixed(2).padStart(9)).join(''));
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
