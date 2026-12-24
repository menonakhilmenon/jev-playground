// Macarena / shoe-tying / binoculars metrics (docs/mlb.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/mlb-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind comes from mlb.ts mlbOf(prompt). Sampled pose, 20 ms; measured on the posed body (no staging
// records needed, so the before runs read the same way).
//   macarena:
//     contact: per place, the closest a palm comes to it over the clip (cm; the median of the two hands): sh = the
//              opposite shoulder's top-front, head = the back of the head on its own side, hip = the opposite front
//              hip (the pocket), butt = its own buttock; out = the time an arm is straight out in front at shoulder
//              height (ms)
//     swirl:   the pelvis's circling about the ankles' centre: its widest circle (cm across, the smaller of the two
//              horizontal ranges over a 1.8 s window) and the loops it winds (offsets of 2 cm or more)
//     jumps:   flights (both ankles 4 cm or more up for 120 ms or more); turn = the heading's total change (deg)
//   shoes:
//     kneel:   time with a knee joint within 12 cm of the floor (4 cm over the standing ankles; ms); atShoe = time both fingertips are within 15 cm of the
//              front foot's instep (ms)
//     lace:    while at the shoe: the fingertips' spread range (cm), the pulls (the spread opening by 8 cm or more),
//              the fingertips' path (m)
//   binoculars:
//     atEyes:  time both palms are within 16 cm of the eyes (ms); elbow = the elbows' median height under the
//              shoulders then (cm, + = above)
//     scan:    the head's heading range while at the eyes (deg) and its reversals (15 deg or more)
//     prop:    the palms' median distance to the binoculars' barrels (the clip's record, cm; '-' = no binoculars)
//     point:   time an arm is straight and raised toward something (ms)
//   tier1:  the judge's hard checks (pass, else the failing names); smooth: the smoothness check (pass / fail)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint, PALM_PT, TIPS_PT } from '../src/humanoid/groom.js';
import { eyeOf } from '../src/humanoid/handlook.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { BINO_GEO, mlbOf } from '../src/humanoid/mlb.js';
import { jacketAt } from '../src/humanoid/props.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface MlbMetrics {
  kind: string; durS: number;
  shCm: number; headCm: number; hipCm: number; buttCm: number; outMs: number; swirlCm: number; loops: number; jumps: number; turnDeg: number;
  kneelMs: number; atShoeMs: number; spreadCm: number; pulls: number; pathM: number;
  atEyesMs: number; elbowCm: number; scanDeg: number; scanRev: number; propCm: number | string; pointMs: number;
  tier1: string; smooth: string; smoothDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const sides = ['l', 'r'] as const;
const other = (s: 'l' | 'r') => (s === 'l' ? 'r' : 'l');
const kOf = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
/** A point in a joint's frame (x left, y up, z forward). */
const inF = (f: FkResult, j: 'hips' | 'chest' | 'head', x: number, y: number, z: number) => V(x, y, z).applyQuaternion(f.rot[j]).add(f.pos[j]);
/** The inside angle at the elbow (deg: 180 = straight). */
const elbowAng = (f: FkResult, s: 'l' | 'r') => 180 - (f.pos[`${s}_elbow`].clone().sub(f.pos[`${s}_shoulder`]).angleTo(f.pos[`${s}_wrist`].clone().sub(f.pos[`${s}_elbow`])) * 180) / Math.PI;
const heading = (f: FkResult) => { const v = V(0, 0, 1).applyQuaternion(f.rot.hips); return (Math.atan2(v.x, v.z) * 180) / Math.PI; };
const headYaw = (f: FkResult) => { const v = V(0, 0, 1).applyQuaternion(f.rot.head); return (Math.atan2(v.x, v.z) * 180) / Math.PI; };
const unwrap = (a: number[]) => { const o = [a[0]]; for (let i = 1; i < a.length; i++) { let d = a[i] - a[i - 1]; while (d > 180) d -= 360; while (d < -180) d += 360; o.push(o[i - 1] + d); } return o; };
function reversals(xs: number[], amp: number): number {
  let n = 0, dirn = 0, hi = xs[0], lo = xs[0];
  for (const x of xs) {
    hi = Math.max(hi, x); lo = Math.min(lo, x);
    if (dirn >= 0 && hi - x >= amp) { if (dirn > 0) n++; dirn = -1; lo = x; hi = x; }
    else if (dirn <= 0 && x - lo >= amp) { if (dirn < 0) n++; dirn = 1; hi = x; lo = x; }
  }
  return n;
}

export function mlbMetrics(clip: HumanoidClip, decision: SequenceDecision): MlbMetrics | undefined {
  const spec = mlbOf(decision.prompt);
  // (the waltz: scripts/waltz-metrics.ts)
  if (!spec || spec.kind === 'waltz') return undefined;
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [];
  for (let i = 0; i <= n; i++) { const sm = sampleClip(clip, i * DT); fr.push(fkFull(sm.joints, sm.root)); }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const sm = res.find((r) => r.name === 'smoothness');
  const out: MlbMetrics = {
    kind: spec.kind, durS: Math.round(clip.durationMs / 100) / 10,
    shCm: NaN, headCm: NaN, hipCm: NaN, buttCm: NaN, outMs: NaN, swirlCm: NaN, loops: NaN, jumps: NaN, turnDeg: NaN,
    kneelMs: NaN, atShoeMs: NaN, spreadCm: NaN, pulls: NaN, pathM: NaN,
    atEyesMs: NaN, elbowCm: NaN, scanDeg: NaN, scanRev: NaN, propCm: NaN, pointMs: NaN,
    tier1: fails.length ? fails.join('+') : 'pass', smooth: !sm ? '-' : sm.pass ? 'pass' : 'fail', smoothDetail: sm && !sm.pass ? sm.detail.slice(0, 300) : '',
  };
  const ground = Math.min(...fr.map((f) => Math.min(f.pos.l_ankle.y, f.pos.r_ankle.y)));
  if (spec.kind === 'macarena') {
    const best = { sh: [Infinity, Infinity], head: [Infinity, Infinity], hip: [Infinity, Infinity], butt: [Infinity, Infinity] } as Record<string, number[]>;
    let outT = 0;
    for (const f of fr) {
      sides.forEach((s, q) => {
        const o = other(s), k = kOf(s), ko = kOf(o);
        const p = handPoint(f, s, PALM_PT);
        best.sh[q] = Math.min(best.sh[q], p.distanceTo(f.pos[`${o}_shoulder`].clone().add(inF(f, 'chest', 0, 0.045, 0.06).sub(f.pos.chest))));
        best.head[q] = Math.min(best.head[q], p.distanceTo(inF(f, 'head', k * 0.045, 0.13, -0.075)));
        best.hip[q] = Math.min(best.hip[q], p.distanceTo(inF(f, 'hips', ko * 0.1, -0.02, 0.125)));
        best.butt[q] = Math.min(best.butt[q], p.distanceTo(inF(f, 'hips', k * 0.085, -0.07, -0.13)));
        const sh = f.pos[`${s}_shoulder`], w = f.pos[`${s}_wrist`];
        const fwd = V(0, 0, 1).applyQuaternion(f.rot.chest);
        if (elbowAng(f, s) >= 150 && Math.abs(w.y - sh.y) < 0.12 && w.clone().sub(sh).dot(fwd) > 0.38) outT += DT / 2;
      });
    }
    out.shCm = r1(med(best.sh) * 100); out.headCm = r1(med(best.head) * 100); out.hipCm = r1(med(best.hip) * 100); out.buttCm = r1(med(best.butt) * 100); out.outMs = outT;
    // the swirl: the pelvis about the ankles' centre, in the heading frame
    const off = fr.map((f) => { const c = f.pos.l_ankle.clone().lerp(f.pos.r_ankle, 0.5); const d = f.pos.hips.clone().sub(c); const h = (heading(f) * Math.PI) / 180; return [d.x * Math.cos(h) - d.z * Math.sin(h), d.x * Math.sin(h) + d.z * Math.cos(h)]; });
    const W = Math.round(1800 / DT);
    let sw = 0;
    for (let i = 0; i + W < off.length; i += 5) {
      const xs = off.slice(i, i + W).map((v) => v[0]), zs = off.slice(i, i + W).map((v) => v[1]);
      sw = Math.max(sw, Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)));
    }
    out.swirlCm = r1(sw * 100);
    // loops: the offset from its 1.2 s moving mean winds round
    const M = Math.round(600 / DT);
    let ang = 0, prev: number | undefined;
    for (let i = M; i < off.length - M; i++) {
      let mx = 0, mz = 0;
      for (let q = i - M; q <= i + M; q++) { mx += off[q][0]; mz += off[q][1]; }
      mx /= 2 * M + 1; mz /= 2 * M + 1;
      const dx = off[i][0] - mx, dz = off[i][1] - mz;
      if (Math.hypot(dx, dz) < 0.02) { prev = undefined; continue; }
      const a = Math.atan2(dz, dx);
      if (prev !== undefined) { let d = a - prev; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; ang += d; }
      prev = a;
    }
    out.loops = r1(Math.abs(ang) / (2 * Math.PI));
    let air = 0, jumps = 0;
    for (const f of fr) { if (f.pos.l_ankle.y - ground >= 0.04 && f.pos.r_ankle.y - ground >= 0.04) air += DT; else { if (air >= 120) jumps++; air = 0; } }
    out.jumps = jumps;
    const hd = unwrap(fr.map(heading));
    out.turnDeg = Math.round(Math.abs(hd[hd.length - 1] - hd[0]));
  } else if (spec.kind === 'shoes') {
    let kneel = 0, at = 0, path = 0, last: Vector3[] | undefined;
    const spread: number[] = [];
    for (const f of fr) {
      if (Math.min(f.pos.l_knee.y, f.pos.r_knee.y) - ground < 0.04) kneel += DT;
      // the front foot: the one further forward in the heading
      const fwd = V(0, 0, 1).applyQuaternion(f.rot.hips).setY(0).normalize();
      const front = f.pos.l_ankle.dot(fwd) >= f.pos.r_ankle.dot(fwd) ? 'l' : 'r';
      const inst = f.pos[`${front}_ankle`].clone().addScaledVector(V(0, 0, 1).applyQuaternion(f.rot[`${front}_ankle`]).setY(0).normalize(), 0.08).add(V(0, 0.03, 0));
      const tips = sides.map((s) => handPoint(f, s, TIPS_PT));
      if (tips.every((p) => p.distanceTo(inst) < 0.15)) {
        at += DT;
        spread.push(tips[0].distanceTo(tips[1]));
        if (last) path += tips[0].distanceTo(last[0]) + tips[1].distanceTo(last[1]);
        last = tips;
      } else last = undefined;
    }
    out.kneelMs = kneel; out.atShoeMs = at; out.pathM = r2(path);
    out.spreadCm = spread.length ? r1((Math.max(...spread) - Math.min(...spread)) * 100) : 0;
    out.pulls = spread.length ? Math.round(reversals(spread, 0.08) / 2 + 0.5) : 0;
  } else if (spec.kind === 'binoculars') {
    let atE = 0, pt = 0;
    const el: number[] = [], hy: number[] = [];
    for (const f of fr) {
      const eye = eyeOf(f);
      const palms = sides.map((s) => handPoint(f, s, PALM_PT));
      if (palms.every((p) => p.distanceTo(eye) < 0.16)) {
        atE += DT;
        for (const s of sides) el.push(f.pos[`${s}_elbow`].y - f.pos[`${s}_shoulder`].y);
        hy.push(headYaw(f));
      }
      for (const s of sides) if (elbowAng(f, s) >= 150 && f.pos[`${s}_wrist`].y > f.pos[`${s}_shoulder`].y - 0.12 && handPoint(f, s, PALM_PT).distanceTo(eye) > 0.3) { pt += DT; break; }
    }
    out.atEyesMs = atE; out.pointMs = pt; out.elbowCm = el.length ? r1(med(el) * 100) : NaN;
    const hu = hy.length ? unwrap(hy) : [];
    out.scanDeg = hu.length ? Math.round(Math.max(...hu) - Math.min(...hu)) : 0;
    out.scanRev = hu.length ? reversals(hu, 15) : 0;
    const B = (clip as { held?: { object: string; mlb?: { path: number[][] } }[] }).held?.find((h) => h.object === 'binoculars');
    if (!B?.mlb) out.propCm = '-';
    else {
      const d: number[] = [];
      for (let i = 0; i <= n; i++) {
        const f = fr[i];
        const P = jacketAt(B.mlb, i * DT);
        const c = P[0], fw = P[1].clone().sub(c).normalize(), u0 = P[2].clone().sub(c), u = u0.addScaledVector(fw, -u0.dot(fw)).normalize(), x = new Vector3().crossVectors(u, fw).normalize();
        const eye = eyeOf(f);
        if (c.distanceTo(eye) > 0.2) continue;
        for (const s of sides) {
          const axisC = c.clone().addScaledVector(x, kOf(s) * BINO_GEO.half);
          const p = handPoint(f, s, PALM_PT).sub(axisC);
          const radial = p.clone().addScaledVector(fw, -p.dot(fw)).length();
          d.push(Math.max(0, radial - BINO_GEO.r));
        }
      }
      out.propCm = d.length ? r1(med(d) * 100) : '-';
    }
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('mlb-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (MlbMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = mlbMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a macarena / shoe-tying / binoculars prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { smoothDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), smoothDetail ? `\n   ${smoothDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
