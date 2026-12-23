// Fall / get-up metrics (docs/fall.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/fall-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// Per clip (10 ms samples; the body surface of fall.ts surfaceClearance; "down" = a part other than the feet within
// 2.5 cm of the floor):
//   floor:  the pelvis reaches the floor zone (hips joint < 0.35 m, or knees + hands down: all fours) (1/0)
//   minHy:  lowest pelvis (hips joint) height (m)
//   vDown:  peak pelvis descent speed (m/s, 50 ms window) before the first contact
//   tOut:   time (ms) the centre of mass spends > 5 cm outside the feet's support before the first non-foot contact
//   reach:  hands reach before contact: a hand < 0.3 m above the floor (or its wrist ahead / behind the shoulders by
//           > 25 cm) at the first non-foot contact (1/0)
//   order:  first-contact order of knee / hand / pelvis / trunk / head (initials, e.g. "KH", "PH")
//   pen:    deepest surface point below the floor (cm)
//   phases: get-up phases seen after the lowest point (L lying, S sitting, F all fours, K kneeling / half kneel, U up)
//   stand:  ends standing balanced (pelvis > 0.85 m, both feet flat, CoM inside the feet) (1/0)
//   slide:  largest drift of a flat-planted foot (cm)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import { COM_WEIGHTS, distToHull, type P2 } from '../src/humanoid/judge/beats.js';
import { surfaceClearance } from '../src/humanoid/fall.js';
import { JOINTS, type HumanoidClip, type SequenceDecision } from '../src/humanoid/types.js';

export interface FallMetrics { durS: number; floor: number; minHy: number; vDown: number; tOut: number; reach: number; order: string; pen: number; phases: string; stand: number; slide: number }

const DT = 10;

export function fallMetrics(clip: HumanoidClip): FallMetrics {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const P = f.pos;
    const pt = (side: 'l' | 'r', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[`${side}_ankle`]).add(P[`${side}_ankle`]);
    const heel = { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) };
    const toe = { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) };
    const com = new Vector3();
    let w = 0;
    for (const j of JOINTS) { com.addScaledVector(P[j], COM_WEIGHTS[j]); w += COM_WEIGHTS[j]; }
    com.multiplyScalar(1 / w);
    const c = surfaceClearance(f);
    const yaw = (s.root.yaw * Math.PI) / 180;
    const fwd = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const along = (v: Vector3) => v.x * fwd.x + v.z * fwd.z;
    const handLow = c.by.hand < 0.3;
    const handOut = (['l', 'r'] as const).some((sd) => Math.abs(along(P[`${sd}_wrist`]) - along(P[`${sd}_shoulder`])) > 0.25 && P[`${sd}_wrist`].y < P[`${sd}_shoulder`].y + 0.2);
    const feetPts: P2[] = [];
    for (const sd of ['l', 'r'] as const) if (Math.min(heel[sd].y, toe[sd].y) < 0.03) feetPts.push([heel[sd].x, heel[sd].z], [toe[sd].x, toe[sd].z]);
    const comOut = feetPts.length ? distToHull([com.x, com.z], feetPts) : Infinity;
    return { P, heel, toe, c, hy: P.hips.y, headY: P.head.y, handLow, handOut, comOut, com };
  });
  const down = (f: (typeof F)[number], part: 'knee' | 'hand' | 'pelvis' | 'trunk' | 'head') => f.c.by[part] < 0.025;
  const anyDown = (f: (typeof F)[number]) => (['knee', 'hand', 'pelvis', 'trunk', 'head'] as const).some((p) => down(f, p));
  const i0 = F.findIndex(anyDown);
  const fours = (f: (typeof F)[number]) => down(f, 'knee') && down(f, 'hand');
  const floor = F.some((f) => f.hy < 0.35 || fours(f)) ? 1 : 0;
  const minHy = Math.min(...F.map((f) => f.hy));
  let vDown = 0;
  const lim = i0 < 0 ? n : i0 + 1;
  for (let i = 5; i < lim; i++) vDown = Math.max(vDown, (F[i - 5].hy - F[i].hy) / 0.05);
  let tOut = 0;
  for (let i = 0; i < (i0 < 0 ? 0 : i0); i++) if (F[i].comOut > 0.05) tOut += DT;
  const reach = i0 >= 0 && (F[i0].handLow || F[i0].handOut || down(F[i0], 'hand')) ? 1 : 0;
  // contact order
  const order: string[] = [];
  const first: Record<string, number> = {};
  F.forEach((f, i) => { for (const [p, ch] of [['knee', 'K'], ['hand', 'H'], ['pelvis', 'P'], ['trunk', 'T'], ['head', 'X']] as const) if (first[ch] === undefined && down(f, p)) first[ch] = i; });
  for (const [ch] of Object.entries(first).sort((a, b) => a[1] - b[1])) order.push(ch);
  // penetration
  const pen = Math.min(0, ...F.map((f) => f.c.min)) * 100;
  // phases after the lowest point
  const lo = F.reduce((m, f, i) => (f.hy < F[m].hy ? i : m), 0);
  let phases = '';
  for (let i = lo; i < n; i++) {
    const f = F[i];
    const ph = f.hy > 0.85 ? 'U' : f.hy < 0.35 && f.headY < 0.45 ? 'L' : f.hy < 0.35 ? 'S' : fours(f) ? 'F' : down(f, 'knee') ? 'K' : '';
    if (ph && phases[phases.length - 1] !== ph) phases += ph;
  }
  const L = F[n - 1];
  const flat = (['l', 'r'] as const).every((s) => L.heel[s].y < 0.01 && L.toe[s].y < 0.01);
  const stand = L.hy > 0.85 && flat && L.comOut <= 0.0 ? 1 : 0;
  let slide = 0;
  for (const s of ['l', 'r'] as const) {
    let anchor: { x: number; z: number } | undefined;
    for (let i = 0; i < n; i++) {
      const h = F[i].heel[s], isFlat = F[i].heel[s].y < 0.006 && F[i].toe[s].y < 0.006;
      if (!isFlat) { anchor = undefined; continue; }
      anchor ??= { x: h.x, z: h.z };
      slide = Math.max(slide, Math.hypot(h.x - anchor.x, h.z - anchor.z));
    }
  }
  return { durS: clip.durationMs / 1000, floor, minHy, vDown, tOut, reach, order: order.join(''), pen, phases, stand, slide: slide * 100 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, FallMetrics> = {};
  const keys: (keyof FallMetrics)[] = ['durS', 'floor', 'minHy', 'vDown', 'tOut', 'reach', 'order', 'pen', 'phases', 'stand', 'slide'];
  console.log('file'.padEnd(44) + keys.map((k) => k.padStart(k === 'phases' ? 9 : 7)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = fallMetrics(clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '').replace(/_off$/, '');
    rows[name] = m;
    console.log(name.slice(0, 43).padEnd(44) + keys.map((k) => { const v = m[k]; return (typeof v === 'number' ? v.toFixed(k === 'minHy' || k === 'vDown' ? 2 : k === 'tOut' ? 0 : 1) : v || '-').padStart(k === 'phases' ? 9 : 7); }).join(''));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
