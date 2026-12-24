// Hula hoop, floss and salsa metrics (docs/party.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/party-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. Sampled pose, 20 ms; measured on the posed body (the hoop from its clip.held record), so the before runs
// read the same way.
//   hula:  hoopHz  the hoop's orbit round the waist (rev / s: the centre's angle round the pelvis, unwrapped, over the
//                  spin; NaN = no hoop); revs; hoopDropCm the hoop's height range against the pelvis over the spin (cm:
//                  it stays up); hoopGapCm the ring's worst miss of the waist while riding (cm, + = clear of it);
//          pelvisCm the pelvis's circle (cm: the RMS radius of its horizontal path round its 0.5 s mean); pelvisHz its
//                  rate (rev / s: the path's angle round that mean, unwrapped); armsUpPct the time (%) both wrists are at
//                  shoulder height or above (out / up) while the hoop spins (the whole clip if there is none)
//   floss: swings  the arms' side-to-side swings (the wrists' mean offset from the pelvis across the heading crossing
//                  +-8 cm alternately); swingBpm 60000 / the median swing; armsCm the wrists' side-to-side range (cm);
//          frontBackPct the swings' extremes where one wrist is 10 cm or more in front of the pelvis and the other 5 cm
//                  or more behind it; alternatePct the extremes where the front wrist is the other one from the last
//                  extreme; counterPct the extremes where the pelvis is on the other side from the arms; hipCm the
//                  pelvis's side-to-side range (cm); elbowDeg the elbows' median angle at the extremes (180 = straight)
//   salsa: taps    the feet's touchdowns (an ankle up 8 mm or more off the floor and back); tapMs the median gap
//                  between touchdowns (one count), bpm 60000 / tapMs; groups runs of 3 touchdowns a count apart with a
//                  pause (1.6 counts or more) after; pauseRatio the median pause over tapMs (2 = a count left out);
//          breakCm the pelvis's forward-back range in the heading over the first 8 counts (cm); hipRollDeg the
//                  pelvis's roll range (deg, 5th-95th percentile); turnDeg the heading's net change, turnTravel its
//                  total travel (deg)
//   tier1: the judge's hard checks (pass, else the failing names); smooth / balance / grounded / sliding / timing:
//   those checks
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface PartyMetrics {
  kind: string; durS: number;
  hoopHz: number; revs: number; hoopDropCm: number; hoopGapCm: number; pelvisCm: number; pelvisHz: number; armsUpPct: number;
  swings: number; swingBpm: number; armsCm: number; frontBackPct: number; alternatePct: number; counterPct: number; hipCm: number; elbowDeg: number;
  taps: number; tapMs: number; bpm: number; groups: number; pauseRatio: number; breakCm: number; hipRollDeg: number; turnDeg: number; turnTravel: number;
  tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; failDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], p: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const heading = (f: FkResult) => { const v = V(0, 0, 1).applyQuaternion(f.rot.hips); return Math.atan2(v.x, v.z); };
const unwrap = (a: number[]) => { const o = [a[0]]; for (let i = 1; i < a.length; i++) { let d = a[i] - a[i - 1]; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; o.push(o[i - 1] + d); } return o; };

export const PARTY_KIND = (p: string): string => (/\bhula|\bhoop/.test(p) ? 'hula' : /\bfloss/.test(p) ? 'floss' : /\bsalsa/.test(p) ? 'salsa' : '');

export function partyMetrics(clip: HumanoidClip, decision: SequenceDecision): PartyMetrics | undefined {
  const kind = PARTY_KIND(decision.prompt.toLowerCase());
  if (!kind) return undefined;
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass);
  const ck = (n: string) => { const r = res.find((x) => x.name === n); return !r ? '-' : r.pass ? 'pass' : 'fail'; };
  const soft = ['smoothness', 'balance', 'feet_grounded', 'foot_sliding', 'timing'].map((n) => res.find((x) => x.name === n)).filter((r) => r && !r.pass);
  const out: PartyMetrics = {
    kind, durS: Math.round(clip.durationMs / 100) / 10,
    hoopHz: NaN, revs: NaN, hoopDropCm: NaN, hoopGapCm: NaN, pelvisCm: NaN, pelvisHz: NaN, armsUpPct: NaN,
    swings: NaN, swingBpm: NaN, armsCm: NaN, frontBackPct: NaN, alternatePct: NaN, counterPct: NaN, hipCm: NaN, elbowDeg: NaN,
    taps: NaN, tapMs: NaN, bpm: NaN, groups: NaN, pauseRatio: NaN, breakCm: NaN, hipRollDeg: NaN, turnDeg: NaN, turnTravel: NaN,
    tier1: fails.length ? fails.map((r) => r.name).join('+') : 'pass', smooth: ck('smoothness'), balance: ck('balance'), grounded: ck('feet_grounded'), sliding: ck('foot_sliding'), timing: ck('timing'),
    failDetail: [...fails, ...soft].map((r) => `${r!.name}: ${r!.detail.slice(0, 160)}`).join(' | '),
  };
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [];
  for (let i = 0; i <= n; i++) { const s = sampleClip(clip, i * DT); fr.push(fkFull(s.joints, s.root)); }
  const hd = unwrap(fr.map(heading));
  /** A point in the heading frame round the pelvis (x left, z forward). */
  const loc = (i: number, p: Vector3) => { const h = hd[i], d = p.clone().sub(fr[i].pos.hips); return { x: d.x * Math.cos(h) - d.z * Math.sin(h), y: d.y, z: d.x * Math.sin(h) + d.z * Math.cos(h) }; };

  if (kind === 'hula') {
    const rec = (clip as { held?: { object: string; mlb?: { path: number[][] } }[] }).held?.find((h) => h.object === 'hoop')?.mlb?.path;
    const ph = (clip as { mlb?: { phases?: Record<string, [number, number]> }[] }).mlb?.[0]?.phases;
    const [a0, a1] = ph?.spin ?? [0, clip.durationMs];
    const ia = Math.ceil(a0 / DT), ib = Math.min(n, Math.floor(a1 / DT));
    if (rec?.length) {
      const at = (t: number) => { let q = 0; while (q + 1 < rec.length && rec[q + 1][0] <= t) q++; return V(rec[q][1], rec[q][2], rec[q][3]); };
      const ang: number[] = [], dy: number[] = [], gap: number[] = [];
      for (let i = ia; i <= ib; i++) {
        const c = at(i * DT), h = fr[i].pos.hips;
        ang.push(Math.atan2(c.x - h.x, c.z - h.z));
        dy.push(c.y - h.y);
      }
      const st = ph?.steady;
      if (st) for (let i = Math.ceil(st[0] / DT); i <= Math.floor(st[1] / DT); i++) {
        // the ring's nearest point to the pelvis's vertical axis at the waist: + = clear of a 15 x 12 cm waist
        const c = at(i * DT), h = fr[i].pos.hips;
        const d = V(c.x - h.x, 0, c.z - h.z), L = d.length();
        const phi = Math.atan2(-d.x, -d.z);
        const wr = (0.15 * 0.12) / Math.hypot(0.12 * Math.sin(phi), 0.15 * Math.cos(phi));
        gap.push(0.5 - L - wr - 0.013);
      }
      const u = unwrap(ang);
      out.revs = r1(Math.abs(u[u.length - 1] - u[0]) / (2 * Math.PI));
      const stA = st ? Math.ceil(st[0] / DT) - ia : 0, stB = st ? Math.floor(st[1] / DT) - ia : u.length - 1;
      out.hoopHz = r2(Math.abs(u[stB] - u[stA]) / (2 * Math.PI) / (((stB - stA) * DT) / 1000));
      out.hoopDropCm = r1((Math.max(...dy) - Math.min(...dy)) * 100);
      out.hoopGapCm = gap.length ? r1(Math.min(...gap) * 100) : NaN;
    }
    // the pelvis's circle round its 0.5 s mean
    const W = Math.round(250 / DT);
    const rad: number[] = [], pang: number[] = [];
    for (let i = Math.max(ia, W); i <= Math.min(ib, n - W); i++) {
      let mx = 0, mz = 0;
      for (let q = i - W; q <= i + W; q++) { mx += fr[q].pos.hips.x; mz += fr[q].pos.hips.z; }
      mx /= 2 * W + 1; mz /= 2 * W + 1;
      const dx = fr[i].pos.hips.x - mx, dz = fr[i].pos.hips.z - mz;
      rad.push(dx * dx + dz * dz);
      pang.push(Math.atan2(dx, dz));
    }
    out.pelvisCm = r1(Math.sqrt(rad.reduce((a, b) => a + b, 0) / Math.max(1, rad.length)) * 100);
    const pu = pang.length ? unwrap(pang) : [0];
    out.pelvisHz = r2(Math.abs(pu[pu.length - 1] - pu[0]) / (2 * Math.PI) / Math.max(0.001, (pu.length * DT) / 1000));
    let up = 0;
    for (let i = ia; i <= ib; i++) { const f = fr[i]; if (f.pos.l_wrist.y >= f.pos.l_shoulder.y - 0.05 && f.pos.r_wrist.y >= f.pos.r_shoulder.y - 0.05) up++; }
    out.armsUpPct = Math.round((100 * up) / Math.max(1, ib - ia + 1));
    return out;
  }

  if (kind === 'floss') {
    const mx = fr.map((f, i) => (loc(i, f.pos.l_wrist).x + loc(i, f.pos.r_wrist).x) / 2);
    const hipX = fr.map((f, i) => { const d = f.pos.hips.clone().sub(fr[0].pos.hips); const h = hd[i]; return d.x * Math.cos(h) - d.z * Math.sin(h); });
    // the extremes: alternate crossings of +-8 cm, the extreme the furthest sample between
    const ext: number[] = [];
    let sgn = 0, best = -1;
    for (let i = 0; i <= n; i++) {
      const s = mx[i] > 0.08 ? 1 : mx[i] < -0.08 ? -1 : 0;
      if (s && s !== sgn) { if (best >= 0) ext.push(best); sgn = s; best = i; }
      else if (s && s === sgn && Math.abs(mx[i]) > Math.abs(mx[best])) best = i;
    }
    if (best >= 0 && sgn) ext.push(best);
    out.swings = Math.max(0, ext.length - 1);
    out.swingBpm = ext.length >= 2 ? r1(60000 / (med(ext.slice(1).map((x, q) => x - ext[q])) * DT)) : NaN;
    out.armsCm = r1((Math.max(...mx) - Math.min(...mx)) * 100);
    let fb = 0, alt = 0, cnt = 0;
    let lastFront = '';
    const elb: number[] = [];
    for (const i of ext) {
      const f = fr[i];
      const zl = loc(i, f.pos.l_wrist).z, zr = loc(i, f.pos.r_wrist).z;
      const front = zl > zr ? 'l' : 'r';
      if (Math.max(zl, zr) >= 0.1 && Math.min(zl, zr) <= -0.05) fb++;
      if (lastFront && front !== lastFront) alt++;
      lastFront = front;
      if (Math.sign(hipX[i] - med(hipX)) === -Math.sign(mx[i])) cnt++;
      for (const s of ['l', 'r'] as const) {
        const a = f.pos[`${s}_shoulder`].clone().sub(f.pos[`${s}_elbow`]), b = f.pos[`${s}_wrist`].clone().sub(f.pos[`${s}_elbow`]);
        elb.push((a.angleTo(b) * 180) / Math.PI);
      }
    }
    out.frontBackPct = ext.length ? Math.round((100 * fb) / ext.length) : 0;
    out.alternatePct = ext.length > 1 ? Math.round((100 * alt) / (ext.length - 1)) : 0;
    out.counterPct = ext.length ? Math.round((100 * cnt) / ext.length) : 0;
    out.hipCm = r1((pct(hipX, 0.95) - pct(hipX, 0.05)) * 100);
    out.elbowDeg = Math.round(med(elb));
    return out;
  }

  // salsa: touchdowns
  const ground = Math.min(...fr.map((f) => Math.min(f.pos.l_ankle.y, f.pos.r_ankle.y)));
  const td: number[] = [];
  for (const s of ['l', 'r'] as const) {
    let up = false;
    for (let i = 0; i <= n; i++) {
      const y = fr[i].pos[`${s}_ankle`].y - ground;
      // (a flat foot's ankle sits at its own height: up = 8 mm over the lowest the ankle stood in the last second)
      const w0 = Math.max(0, i - Math.round(1000 / DT));
      let lo = Infinity;
      for (let q = w0; q <= i; q++) lo = Math.min(lo, fr[q].pos[`${s}_ankle`].y - ground);
      if (!up && y - lo >= 0.008) up = true;
      else if (up && y - lo < 0.003) { td.push(i); up = false; }
    }
  }
  td.sort((a, b) => a - b);
  out.taps = td.length;
  const gaps = td.slice(1).map((x, q) => (x - td[q]) * DT).filter((g) => g >= 120);
  const short = med(gaps.filter((g) => g < 1.4 * pct(gaps, 0.2)));
  out.tapMs = Math.round(short);
  out.bpm = r1(60000 / short);
  const longs = gaps.filter((g) => g >= 1.6 * short);
  out.pauseRatio = r2(med(longs) / short);
  let groups = 0;
  for (let q = 0; q + 3 < td.length + 1; q++) {
    const g1 = (td[q + 1] - td[q]) * DT, g2 = (td[q + 2] - td[q + 1]) * DT;
    const g3 = q + 3 < td.length ? (td[q + 3] - td[q + 2]) * DT : Infinity;
    if (q + 2 < td.length && g1 < 1.4 * short && g2 < 1.4 * short && g3 >= 1.6 * short) { groups++; q += 2; }
  }
  out.groups = groups;
  const i8 = td.length ? Math.min(n, td[0] + Math.round((8 * short) / DT)) : n;
  const h0 = td.length ? hd[td[0]] : hd[0];
  const fw = V(Math.sin(h0), 0, Math.cos(h0));
  const pf = fr.slice(td.length ? Math.max(0, td[0] - 10) : 0, i8 + 1).map((f) => f.pos.hips.dot(fw));
  out.breakCm = r1((Math.max(...pf) - Math.min(...pf)) * 100);
  const roll = fr.map((f) => { const x = V(1, 0, 0).applyQuaternion(f.rot.hips); return (Math.asin(Math.max(-1, Math.min(1, x.y))) * 180) / Math.PI; });
  out.hipRollDeg = r1(pct(roll, 0.95) - pct(roll, 0.05));
  out.turnDeg = Math.round(((hd[n] - hd[0]) * 180) / Math.PI);
  let tt = 0;
  const W = Math.round(500 / DT);
  for (let i = W; i <= n; i += W) tt += Math.abs(hd[i] - hd[i - W]);
  out.turnTravel = Math.round((tt * 180) / Math.PI);
  return out;
}

const isMain = process.argv[1]?.endsWith('party-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (PartyMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = partyMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a hula hoop / floss / salsa prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { failDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), failDetail ? `\n   ${failDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
