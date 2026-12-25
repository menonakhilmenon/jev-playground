// Panic / cry / sneeze metrics (docs/emote.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/emote-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind comes from react.ts reactOf(prompt) with the three switches on (a before run reads the same
// way). Sampled pose, 20 ms; measured on the posed body (no staging records needed):
//   panic:
//     path:    the pelvis's path length (m, xz) and its farthest point from the start (m)
//     speed:   the pelvis's speed (m/s) median over the samples faster than 1 m/s, and the top of its 300 ms average
//     radius:  the path's turning radius (m: speed / the velocity heading's turn rate) median over the samples faster
//              than 1.5 m/s that turn more than 15 deg/s
//     revs:    the turning sense's reversals (the heading's turn rate, 300 ms average, from beyond +25 deg/s to beyond -25)
//     flights: spans with both soles >= 2 cm off the floor for >= 40 ms
//     handsUp: % of the moving samples (> 1 m/s) with both wrists no lower than 8 cm under the head joint (on / by the head)
//     looks:   head-yaw reversals against the chest (>= 15 deg each way)
//     knees:   ms at the end with both palms within 8 cm of a thigh's front (below its middle) and the trunk >= 25 deg forward
//   cry:
//     lean / bow: the trunk's forward lean and the head's bow against the chest (deg, median over the middle 80%)
//     sobs:    peaks of the shoulders' lift (render channel; prominence >= 0.6 cm): count, rate (Hz), median prominence (cm)
//     eyesMs:  ms with a hand point (the heel, the palm, the knuckles, the fingertips) within 3 cm of the face around an eye
//     wipes:   strokes outward under an eye (a hand point: the heel, the knuckles, the fingertips, the palm; within 2.5 cm of the face, 6-9.5 cm up the head frame, moving
//              >= 2.5 cm away from the nose within 600 ms), per side l+r
//     penCm:   the deepest a hand or forearm goes into the head (cm, handInHead)
//   sneeze:
//     backDeg: the head's tip back before the snap (its forward axis's elevation above the start's, max, deg)
//     dropDeg / snapMs / peakDegS: the snap: the elevation's drop from that max to the next min, the time from 90% to
//              10% of it, its peak rate
//     rises:   hitched in-breaths: rising runs of the elevation (>= 3 deg each) in the 2 s before the snap
//     liftCm:  the shoulders' lift before the snap (render channel, max)
//     noseCm:  at the snap (its end +-150 ms) the nearest of the palm's centre and the elbow to the nose (cm), which
//     coverMs: ms with the palm within 6 cm of the nose (or the elbow within 8 cm)
//     shakes:  head-yaw reversals (>= 6 deg) after the snap
//   tier1:  the judge's hard checks (pass, else the failing names); smooth / balance / grounded / sliding / timing:
//           the soft checks (pass / fail)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handInHead, handPoint, offHead, PALM_PT, TIPS_PT } from '../src/humanoid/groom.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { CRY_STAGING, PANIC_STAGING, SNEEZE_STAGING, reactOf } from '../src/humanoid/react.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface EmoteMetrics {
  kind: string; durS: number;
  pathM: number; farM: number; speed: number; vMax: number; radius: number; revs: number; flights: number; handsUp: number; looks: number; kneesMs: number;
  lean: number; bow: number; sobs: number; sobHz: number; sobCm: number; eyesMs: number; wipes: string; penCm: number;
  backDeg: number; dropDeg: number; snapMs: number; peakDegS: number; rises: number; liftCm: number; noseCm: number; coverMs: number; shakes: number;
  tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; failDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const deg = (r: number) => (r * 180) / Math.PI;
const KNUCKLE: readonly number[] = [-0.012, 0.085, 0.012];
const HEEL_PT_M: readonly number[] = [0, 0.012, 0.005];

/** The kind the words name (react.ts's word match with the emotions' switches on: a before run reads the same way). */
export const EMOTE_KIND = (p: string): string => {
  const sw = [PANIC_STAGING, CRY_STAGING, SNEEZE_STAGING], keep = sw.map((x) => x.on);
  for (const x of sw) x.on = true;
  try { const k = reactOf(p)?.kind; return k === 'panic' || k === 'cry' || k === 'sneeze' ? k : ''; }
  finally { sw.forEach((x, q) => { x.on = keep[q]; }); }
};
/** A world point in the head's frame. */
const inHead = (f: FkResult, p: Vector3) => p.clone().sub(f.pos.head).applyQuaternion(f.rot.head.clone().invert());
/** Reversals of a signal past +-th. */
function reversals(xs: number[], th: number): number {
  let side = 0, n = 0;
  for (const x of xs) { const s = x > th ? 1 : x < -th ? -1 : 0; if (s && s !== side) { if (side) n++; side = s; } }
  return n;
}
/** Peaks of a signal with at least this prominence (against the lowest point on either side before a higher one). */
function peaks(xs: number[], prom: number): { i: number; p: number }[] {
  const out: { i: number; p: number }[] = [];
  for (let i = 1; i + 1 < xs.length; i++) {
    if (!(xs[i] >= xs[i - 1] && xs[i] > xs[i + 1])) continue;
    let lo = xs[i], lo2 = xs[i];
    for (let a = i - 1; a >= 0 && xs[a] <= xs[i]; a--) lo = Math.min(lo, xs[a]);
    for (let b = i + 1; b < xs.length && xs[b] <= xs[i]; b++) lo2 = Math.min(lo2, xs[b]);
    const p = xs[i] - Math.max(lo, lo2);
    if (p >= prom) out.push({ i, p });
  }
  return out;
}
/** A head-yaw signal against the chest (deg, + left). */
const headYaw = (f: FkResult) => {
  const h = V(0, 0, 1).applyQuaternion(f.rot.head), c = V(0, 0, 1).applyQuaternion(f.rot.chest);
  return deg(Math.atan2(h.x, h.z) - Math.atan2(c.x, c.z));
};

export function emoteMetrics(clip: HumanoidClip, decision: SequenceDecision): EmoteMetrics | undefined {
  const kind = EMOTE_KIND(decision.prompt.toLowerCase());
  if (!kind) return undefined;
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass);
  const ck = (n: string) => { const r = res.find((x) => x.name === n); return !r ? '-' : r.pass ? 'pass' : 'fail'; };
  const soft = ['smoothness', 'balance', 'feet_grounded', 'foot_sliding', 'timing'].map((n) => res.find((x) => x.name === n)).filter((r) => r && !r.pass);
  const out: EmoteMetrics = {
    kind, durS: Math.round(clip.durationMs / 100) / 10,
    pathM: NaN, farM: NaN, speed: NaN, vMax: NaN, radius: NaN, revs: NaN, flights: NaN, handsUp: NaN, looks: NaN, kneesMs: NaN,
    lean: NaN, bow: NaN, sobs: NaN, sobHz: NaN, sobCm: NaN, eyesMs: NaN, wipes: '', penCm: NaN,
    backDeg: NaN, dropDeg: NaN, snapMs: NaN, peakDegS: NaN, rises: NaN, liftCm: NaN, noseCm: NaN, coverMs: NaN, shakes: NaN,
    tier1: fails.length ? fails.map((r) => r.name).join('+') : 'pass', smooth: ck('smoothness'), balance: ck('balance'), grounded: ck('feet_grounded'), sliding: ck('foot_sliding'), timing: ck('timing'),
    failDetail: [...fails, ...soft].map((r) => `${r!.name}: ${r!.detail.slice(0, 160)}`).join(' | '),
  };
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [], shl: number[] = [];
  for (let i = 0; i <= n; i++) { const s = sampleClip(clip, i * DT); fr.push(fkFull(s.joints, s.root)); shl.push(Math.max(...(s.shoulders ?? [0, 0]))); }
  const lean = (f: FkResult) => { const d = f.pos.neck.clone().sub(f.pos.hips); const fw = V(0, 0, 1).applyQuaternion(f.rot.hips).setY(0).normalize(); return deg(Math.atan2(d.dot(fw), d.y)); };
  const elev = (f: FkResult) => deg(Math.asin(Math.max(-1, Math.min(1, V(0, 0, 1).applyQuaternion(f.rot.head).y))));
  const pen = Math.max(...fr.map((f) => Math.max(handInHead(f, 'l'), handInHead(f, 'r'))));
  if (kind === 'panic') {
    let path = 0, far = 0;
    const sp: number[] = [], hd: number[] = [];
    for (let i = 1; i <= n; i++) {
      const a = fr[i - 1].pos.hips, b = fr[i].pos.hips;
      const d = Math.hypot(b.x - a.x, b.z - a.z);
      path += d; far = Math.max(far, Math.hypot(b.x - fr[0].pos.hips.x, b.z - fr[0].pos.hips.z));
      sp.push(d / (DT / 1000)); hd.push(Math.atan2(b.x - a.x, b.z - a.z));
    }
    const W = 2 * Math.round(150 / DT);
    const avg = (xs: number[], i: number) => { let s = 0, c = 0; for (let q = Math.max(0, i - W / 2); q <= Math.min(xs.length - 1, i + W / 2); q++) { s += xs[q]; c++; } return s / c; };
    const vs = sp.map((_, i) => avg(sp, i));
    // the heading's turn rate (deg/s), unwrapped, 300 ms average
    const un: number[] = []; let acc = 0;
    for (let i = 0; i < hd.length; i++) { if (i) { let d = hd[i] - hd[i - 1]; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; acc += sp[i] > 0.3 ? d : 0; } un.push(acc); }
    const om = un.map((_, i) => { const a = Math.max(0, i - W / 2), b = Math.min(un.length - 1, i + W / 2); return deg(un[b] - un[a]) / (((b - a) * DT) / 1000 || 1); });
    const rad: number[] = [];
    for (let i = 0; i < om.length; i++) if (vs[i] > 1.5 && Math.abs(om[i]) > 15) rad.push(vs[i] / (Math.abs(om[i]) * Math.PI / 180));
    const moving = vs.map((v) => v > 1);
    let up = 0, mv = 0;
    for (let i = 0; i < moving.length; i++) if (moving[i]) { mv++; const f = fr[i + 1]; if (Math.min(f.pos.l_wrist.y, f.pos.r_wrist.y) >= f.pos.head.y - 0.08) up++; }
    const sole0 = Math.min(fr[0].pos.l_ankle.y, fr[0].pos.r_ankle.y);
    let fl = 0, run = 0;
    for (const f of fr) { if (Math.min(f.pos.l_ankle.y, f.pos.r_ankle.y) - sole0 >= 0.02) run += DT; else { if (run >= 40) fl++; run = 0; } }
    let kn = 0;
    for (let i = n; i >= 0; i--) {
      const f = fr[i];
      const on = (['l', 'r'] as const).every((s) => { const p = handPoint(f, s, PALM_PT); return (['l', 'r'] as const).some((leg) => { const hip = f.pos[`${leg}_hip`], knee = f.pos[`${leg}_knee`]; const ab = knee.clone().sub(hip); const u = Math.max(0, Math.min(1, p.clone().sub(hip).dot(ab) / ab.lengthSq())); return u >= 0.45 && p.distanceTo(hip.clone().addScaledVector(ab, u)) <= 0.08 + 0.06; }); });
      if (!on || lean(f) < 25) break;
      kn += DT;
    }
    Object.assign(out, { pathM: r1(path), farM: r1(far), speed: r2(med(sp.filter((v) => v > 1))), vMax: r2(Math.max(...vs)), radius: r2(med(rad)), revs: reversals(om, 25), flights: fl, handsUp: mv ? Math.round((100 * up) / mv) : 0, looks: reversals(fr.map(headYaw), 15), kneesMs: kn });
  } else if (kind === 'cry') {
    const a = Math.floor(n * 0.1), b = Math.ceil(n * 0.9);
    const mid = fr.slice(a, b);
    const bow = (f: FkResult) => { const h = V(0, 0, 1).applyQuaternion(f.rot.head), c = V(0, 0, 1).applyQuaternion(f.rot.chest); return deg(Math.asin(c.y) - Math.asin(h.y)); };
    const pk = peaks(shl, 0.006);
    const hzv = pk.length >= 2 ? (pk.length - 1) / (((pk[pk.length - 1].i - pk[0].i) * DT) / 1000) : NaN;
    // the hand points near the face around an eye
    const pts = [HEEL_PT_M, PALM_PT, KNUCKLE, TIPS_PT];
    let eyes = 0;
    for (const f of fr) {
      const near = (['l', 'r'] as const).some((s) => pts.some((e) => { const p = handPoint(f, s, e); const l = inHead(f, p); return offHead(f, p) <= 0.03 && l.y >= 0.06 && l.y <= 0.13 && Math.abs(l.x) >= 0.01 && Math.abs(l.x) <= 0.075 && l.z > 0; }));
      if (near) eyes += DT;
    }
    // the wipes: a knuckle / fingertip / palm point under an eye moving out from the nose
    const wipes: Record<'l' | 'r', number> = { l: 0, r: 0 };
    for (const s of ['l', 'r'] as const) {
      let start = -1, x0 = 0, t0 = 0, cnt = 0;
      for (let i = 0; i <= n; i++) {
        const f = fr[i];
        let best: number | undefined;
        for (const e of [HEEL_PT_M, KNUCKLE, TIPS_PT, PALM_PT]) { const p = handPoint(f, s, e); const l = inHead(f, p); if (offHead(f, p) <= 0.025 && l.y >= 0.06 && l.y <= 0.095 && l.z > 0) best = best === undefined ? Math.abs(l.x) : Math.min(best, Math.abs(l.x)); }
        if (best === undefined) { start = -1; continue; }
        if (start < 0 || best < x0) { start = i; x0 = best; t0 = i * DT; continue; }
        if (best - x0 >= 0.025 && i * DT - t0 <= 600) { cnt++; start = -1; }
      }
      wipes[s] = cnt;
    }
    Object.assign(out, { lean: r1(med(mid.map(lean))), bow: r1(med(mid.map(bow))), sobs: pk.length, sobHz: r2(hzv), sobCm: r1(med(pk.map((p) => p.p)) * 100), eyesMs: eyes, wipes: `${wipes.l}+${wipes.r}`, penCm: r1(pen * 100) });
  } else {
    const e0 = elev(fr[0]);
    const el = fr.map((f) => elev(f) - e0);
    // the snap: the steepest drop of the elevation
    const rate = el.map((x, i) => (i ? (x - el[i - 1]) / (DT / 1000) : 0));
    let iS = 1;
    for (let i = 1; i <= n; i++) if (rate[i] < rate[iS]) iS = i;
    let iMax = iS; for (let i = iS; i >= 0 && i >= iS - Math.round(1500 / DT); i--) if (el[i] > el[iMax]) iMax = i;
    let iMin = iS; for (let i = iS; i <= n && i <= iS + Math.round(600 / DT); i++) if (el[i] < el[iMin]) iMin = i;
    const drop = el[iMax] - el[iMin];
    let a90 = iMax, a10 = iMin;
    for (let i = iMax; i <= iMin; i++) if (el[i] <= el[iMax] - 0.1 * drop) { a90 = i; break; }
    for (let i = iMax; i <= iMin; i++) if (el[i] <= el[iMax] - 0.9 * drop) { a10 = i; break; }
    // hitched rises before the snap
    let rises = 0, runUp = 0;
    for (let i = Math.max(1, iMax - Math.round(2000 / DT)); i <= iMax; i++) {
      const d = el[i] - el[i - 1];
      if (d > 0.15) runUp += d; else { if (runUp >= 3) rises++; runUp = 0; }
    }
    if (runUp >= 3) rises++;
    const nose = (f: FkResult) => V(0, 0.072, 0.1).applyQuaternion(f.rot.head).add(f.pos.head);
    const side = (['l', 'r'] as const);
    let best = Infinity, cover = 0;
    for (let i = 0; i <= n; i++) {
      const f = fr[i], np = nose(f);
      const dh = Math.min(...side.map((s) => handPoint(f, s, PALM_PT).distanceTo(np)));
      const de = Math.min(...side.map((s) => f.pos[`${s}_elbow`].distanceTo(np)));
      if (dh <= 0.06 || de <= 0.08) cover += DT;
      if (Math.abs(i - iMin) * DT <= 150 || Math.abs(i - a10) * DT <= 150) best = Math.min(best, dh, de);
    }
    const after = fr.slice(iMin).map(headYaw);
    Object.assign(out, { backDeg: r1(el[iMax]), dropDeg: r1(drop), snapMs: (a10 - a90) * DT, peakDegS: Math.round(-rate[iS]), rises, liftCm: r1(Math.max(...shl.slice(0, iMax + 1)) * 100), noseCm: r1(best * 100), coverMs: cover, shakes: reversals(after.map((x) => x - after[0]), 6), penCm: r1(pen * 100) });
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('emote-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (EmoteMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = emoteMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a panic / cry / sneeze prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { failDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), failDetail ? `\n   ${failDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
