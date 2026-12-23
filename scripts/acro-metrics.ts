// Acrobatics metrics (docs/acro.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/acro-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// Per clip (10 ms samples; the body surface of fall.ts surfaceClearance; a part is "down" within 2.5 cm of the floor):
//   inv:    largest trunk angle from upright (deg; the hips -> neck line; 180 = upside down)
//   invMs:  time with the trunk past 135 deg (ms)
//   pAbove: largest height of the pelvis above the head joint (m; > 0 = the body is inverted)
//   rotMs:  the longest window with the trunk past 45 deg (ms)
//   hands:  hand contacts (count of separate hand-down windows, both hands; gaps < 80 ms merged) while the trunk is past 45 deg
//   hSlide: largest drift of a down palm over one contact (cm)
//   strad:  largest angle between the two legs (hip -> ankle lines, deg) while the trunk is past 90 deg (any time
//           for the splits)
//   travel: horizontal distance of the pelvis from the start to the end (m)
//   air:    longest time no body part is within 3 cm of the floor (ms)
//   land:   the feet's touch-down order after the inversion (l / r / b = both within 40 ms) and the deepest knee bend
//           within 300 ms of it (deg), e.g. "r-l 38"
//   pen:    deepest surface point below the floor (cm)
//   stand:  ends standing balanced (pelvis > 0.85 m, both feet flat, the CoM inside the feet) (1/0)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import { COM_WEIGHTS, distToHull, type P2 } from '../src/humanoid/judge/beats.js';
import { surfaceClearance } from '../src/humanoid/fall.js';
import { JOINTS, type HumanoidClip, type SequenceDecision } from '../src/humanoid/types.js';

export interface AcroMetrics { durS: number; inv: number; invMs: number; pAbove: number; rotMs: number; hands: number; hSlide: number; strad: number; travel: number; air: number; land: string; pen: number; stand: number }

const DT = 10;
const PALM = new Vector3(0, -0.075, 0.01);

export function acroMetrics(clip: HumanoidClip): AcroMetrics {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const P = f.pos;
    const pt = (side: 'l' | 'r', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[`${side}_ankle`]).add(P[`${side}_ankle`]);
    const heel = { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) };
    const toe = { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) };
    const palm = { l: PALM.clone().applyQuaternion(f.rot.l_wrist).add(P.l_wrist), r: PALM.clone().applyQuaternion(f.rot.r_wrist).add(P.r_wrist) };
    const com = new Vector3();
    let w = 0;
    for (const j of JOINTS) { com.addScaledVector(P[j], COM_WEIGHTS[j]); w += COM_WEIGHTS[j]; }
    com.multiplyScalar(1 / w);
    const c = surfaceClearance(f);
    const tr = P.neck.clone().sub(P.hips).normalize();
    const trunk = (Math.acos(Math.max(-1, Math.min(1, tr.y))) * 180) / Math.PI;
    const legAng = (() => { const a = P.l_ankle.clone().sub(P.l_hip).normalize(), b = P.r_ankle.clone().sub(P.r_hip).normalize(); return (Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) * 180) / Math.PI; })();
    // hand down: the wrist / palm surface within 2.5 cm of the floor
    const handDown = { l: Math.min(P.l_wrist.y - 0.03, palm.l.y - 0.016) < 0.025, r: Math.min(P.r_wrist.y - 0.03, palm.r.y - 0.016) < 0.025 };
    const footDown = { l: Math.min(heel.l.y, toe.l.y) < 0.03, r: Math.min(heel.r.y, toe.r.y) < 0.03 };
    const feetPts: P2[] = [];
    for (const sd of ['l', 'r'] as const) if (Math.min(heel[sd].y, toe[sd].y) < 0.03) feetPts.push([heel[sd].x, heel[sd].z], [toe[sd].x, toe[sd].z]);
    const comOut = feetPts.length ? distToHull([com.x, com.z], feetPts) : Infinity;
    const knee = { l: s.joints.l_knee[0], r: s.joints.r_knee[0] };
    return { P, heel, toe, palm, c, trunk, legAng, handDown, footDown, comOut, knee, hy: P.hips.y };
  });
  const inv = Math.max(...F.map((f) => f.trunk));
  const invMs = F.filter((f) => f.trunk > 135).length * DT;
  const pAbove = Math.max(...F.map((f) => f.P.hips.y - f.P.head.y));
  let rotMs = 0, run = 0;
  for (const f of F) { run = f.trunk > 45 ? run + DT : 0; rotMs = Math.max(rotMs, run); }
  // hand contacts and slide
  let hands = 0, hSlide = 0;
  for (const s of ['l', 'r'] as const) {
    let anchor: Vector3 | undefined;
    let off = 99;
    for (const f of F) {
      if (!f.handDown[s]) { off++; if (off > 8) anchor = undefined; continue; }
      // (a lift-off flicker shorter than 80 ms is the same contact)
      off = 0;
      if (!anchor) { anchor = f.palm[s].clone(); if (f.trunk > 45) hands++; continue; }
      hSlide = Math.max(hSlide, Math.hypot(f.palm[s].x - anchor.x, f.palm[s].z - anchor.z));
    }
  }
  const splits = /\bsplits?\b/i.test(clip.prompt ?? '');
  const strad = Math.max(0, ...F.filter((f) => splits || f.trunk > 90).map((f) => f.legAng));
  const travel = Math.hypot(F[n - 1].P.hips.x - F[0].P.hips.x, F[n - 1].P.hips.z - F[0].P.hips.z);
  let air = 0; run = 0;
  for (const f of F) { run = f.c.min > 0.03 ? run + DT : 0; air = Math.max(air, run); }
  // landing: after the last frame past 135 deg (or the air peak), the first foot down
  let iInv = -1;
  F.forEach((f, i) => { if (f.trunk > 135) iInv = i; });
  let land = '-';
  if (iInv >= 0) {
    let il = -1, ir = -1;
    for (let i = iInv; i < n; i++) { if (il < 0 && F[i].footDown.l) il = i; if (ir < 0 && F[i].footDown.r) ir = i; }
    if (il >= 0 || ir >= 0) {
      const a = il < 0 ? ir : ir < 0 ? il : Math.min(il, ir);
      const order = il >= 0 && ir >= 0 && Math.abs(il - ir) * DT <= 40 ? 'b' : il >= 0 && (ir < 0 || il < ir) ? `l-${ir >= 0 ? 'r' : '?'}` : `r-${il >= 0 ? 'l' : '?'}`;
      let kb = 0;
      for (let i = a; i < Math.min(n, a + 30); i++) kb = Math.max(kb, F[i].knee.l, F[i].knee.r);
      land = `${order} ${Math.round(kb)}`;
    }
  }
  const pen = Math.min(0, ...F.map((f) => f.c.min)) * 100;
  const L = F[n - 1];
  const flat = (['l', 'r'] as const).every((s) => L.heel[s].y < 0.01 && L.toe[s].y < 0.01);
  const stand = L.hy > 0.85 && flat && L.comOut <= 0.0 ? 1 : 0;
  return { durS: clip.durationMs / 1000, inv, invMs, pAbove, rotMs, hands, hSlide: hSlide * 100, strad, travel, air, land, pen, stand };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, AcroMetrics> = {};
  const keys: (keyof AcroMetrics)[] = ['durS', 'inv', 'invMs', 'pAbove', 'rotMs', 'hands', 'hSlide', 'strad', 'travel', 'air', 'land', 'pen', 'stand'];
  console.log('file'.padEnd(36) + keys.map((k) => k.padStart(k === 'land' ? 9 : 7)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = acroMetrics(clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '').replace(/_off$/, '');
    rows[name] = m;
    console.log(name.slice(0, 35).padEnd(36) + keys.map((k) => { const v = m[k]; return (typeof v === 'number' ? v.toFixed(k === 'pAbove' || k === 'travel' ? 2 : k === 'durS' || k === 'hSlide' || k === 'pen' ? 1 : 0) : v || '-').padStart(k === 'land' ? 9 : 7); }).join(''));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
