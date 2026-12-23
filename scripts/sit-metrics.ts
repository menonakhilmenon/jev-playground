// Chair-sit metrics (docs/sit.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/sit-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// Per clip (10 ms samples, the character frame of the root's yaw):
//   seatS:  longest seated hold (s): pelvis (hips joint) 0.50-0.68 m, at least 30 cm behind the planted ankles, the
//           lower thigh within 25 deg of level and its shin within 25 deg of vertical
//   hipsY / seatY: median pelvis height / pelvis underside (hips - 13.5 cm) over the seated hold (m; a 45 cm seat = 0.45)
//   thigh / shin: median lower-thigh angle below level, shin angle from vertical (deg) over the hold
//   trunk: median hips->neck angle from vertical (deg, + forward) over the hold; lean: max trunk angle on the way down
//   comBack: on the way down while the pelvis is > 8 cm above its seated height, the furthest the centre of mass gets
//            behind the heels (cm; <= 0 = over the feet)
//   cross: the legs crossed in the hold (one knee >= 7 cm above the other and that foot off the floor >= 0.5 s)
//   slide: the largest drift of a flat-planted heel from where it planted (cm); pen: deepest heel / toe below the floor (cm)
//   low: longest hold (s) with the pelvis < 0.75 m that is not a seated hold (a squat / crouch / kneel / floor sit)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import { COM_WEIGHTS } from '../src/humanoid/judge/beats.js';
import { JOINTS, type HumanoidClip, type SequenceDecision } from '../src/humanoid/types.js';

export interface SitMetrics { seatS: number; hipsY: number; seatY: number; thigh: number; shin: number; trunk: number; lean: number; comBack: number; cross: number; slide: number; pen: number; low: number; durS: number }

const DT = 10;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const DEGF = 180 / Math.PI;

export function sitMetrics(clip: HumanoidClip): SitMetrics {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const yaw = (s.root.yaw * Math.PI) / 180;
    const fwd = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const P = f.pos;
    const pt = (side: 'l' | 'r', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[`${side}_ankle`]).add(P[`${side}_ankle`]);
    const heel = { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) }, toe = { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) };
    const com = new Vector3();
    let w = 0;
    for (const j of JOINTS) { com.addScaledVector(P[j], COM_WEIGHTS[j]); w += COM_WEIGHTS[j]; }
    com.multiplyScalar(1 / w);
    const along = (v: Vector3) => v.x * fwd.x + v.z * fwd.z;
    // the lower knee's leg is the supporting one
    const lo: 'l' | 'r' = P.l_knee.y <= P.r_knee.y ? 'l' : 'r';
    const hi: 'l' | 'r' = lo === 'l' ? 'r' : 'l';
    const thigh = Math.atan2(P[`${lo}_hip`].y - P[`${lo}_knee`].y, Math.hypot(P[`${lo}_knee`].x - P[`${lo}_hip`].x, P[`${lo}_knee`].z - P[`${lo}_hip`].z)) * DEGF;
    const shin = Math.atan2(Math.hypot(P[`${lo}_ankle`].x - P[`${lo}_knee`].x, P[`${lo}_ankle`].z - P[`${lo}_knee`].z), P[`${lo}_knee`].y - P[`${lo}_ankle`].y) * DEGF;
    const trunk = Math.atan2(along(P.neck) - along(P.hips), P.neck.y - P.hips.y) * DEGF;
    const ankleAlong = (along(P.l_ankle) + along(P.r_ankle)) / 2;
    const behind = ankleAlong - along(P.hips);
    const heelAlong = Math.min(along(heel.l), along(heel.r));
    const footOff = (s: 'l' | 'r') => Math.min(heel[s].y, toe[s].y) > 0.05;
    const seated = P.hips.y > 0.5 && P.hips.y < 0.68 && behind > 0.3 && Math.abs(thigh) < 25 && shin < 25;
    const crossed = seated && P[`${hi}_knee`].y - P[`${lo}_knee`].y >= 0.07 && footOff(hi);
    return { P, heel, toe, hipsY: P.hips.y, thigh, shin, trunk, seated, crossed, comBehind: heelAlong - along(com) };
  });
  // longest seated run
  let best = [0, -1], run0 = -1;
  for (let i = 0; i <= n; i++) {
    const on = i < n && F[i].seated;
    if (on && run0 < 0) run0 = i;
    if (!on && run0 >= 0) { if (i - run0 > best[1] - best[0] + 1) best = [run0, i - 1]; run0 = -1; }
  }
  const hold = best[1] >= best[0] ? F.slice(best[0], best[1] + 1) : [];
  const hipsY = med(hold.map((f) => f.hipsY));
  // the way down: from the start to the hold (or the lowest point)
  const downEnd = hold.length ? best[0] : F.reduce((m, f, i) => (f.hipsY < F[m].hipsY ? i : m), 0);
  const down = F.slice(0, downEnd + 1);
  const seatH = hold.length ? hipsY : F[downEnd].hipsY;
  const comBack = Math.max(-99, ...down.filter((f) => f.hipsY > seatH + 0.08 && f.hipsY < 0.9).map((f) => f.comBehind * 100));
  // crossed >= 0.5 s
  let cr = 0, crBest = 0;
  for (const f of F) { cr = f.crossed ? cr + DT : 0; crBest = Math.max(crBest, cr); }
  // feet slide: the largest drift of a flat-planted foot (heel and toe both on the floor) from where it planted
  let slide = 0, pen = 0;
  for (const s of ['l', 'r'] as const) {
    let anchor: { x: number; z: number } | undefined;
    for (let i = 0; i < n; i++) {
      pen = Math.min(pen, F[i].heel[s].y, F[i].toe[s].y);
      const h = F[i].heel[s], flat = F[i].heel[s].y < 0.006 && F[i].toe[s].y < 0.006;
      if (!flat) { anchor = undefined; continue; }
      anchor ??= { x: h.x, z: h.z };
      slide = Math.max(slide, Math.hypot(h.x - anchor.x, h.z - anchor.z));
    }
  }
  // longest low hold that is not seated
  let low = 0, lr = 0;
  for (const f of F) { lr = f.hipsY < 0.75 && !f.seated ? lr + DT : 0; low = Math.max(low, lr); }
  return {
    seatS: hold.length * DT / 1000, hipsY, seatY: hipsY - 0.135, thigh: med(hold.map((f) => f.thigh)), shin: med(hold.map((f) => f.shin)),
    trunk: med(hold.map((f) => f.trunk)), lean: Math.max(0, ...down.map((f) => f.trunk)), comBack, cross: crBest >= 500 ? 1 : 0,
    slide: slide * 100, pen: pen * 100, low: low / 1000, durS: clip.durationMs / 1000,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, SitMetrics> = {};
  const keys: (keyof SitMetrics)[] = ['durS', 'seatS', 'hipsY', 'seatY', 'thigh', 'shin', 'trunk', 'lean', 'comBack', 'cross', 'slide', 'pen', 'low'];
  console.log('file'.padEnd(52) + keys.map((k) => k.padStart(8)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = sitMetrics(clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '').replace(/_off$/, '');
    rows[name] = m;
    console.log(name.slice(0, 51).padEnd(52) + keys.map((k) => (Number.isFinite(m[k]) ? m[k].toFixed(k === 'hipsY' || k === 'seatY' ? 2 : 1) : '-').padStart(8)).join(''));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
