// Moonwalk / tai chi / stretch metrics (docs/flow.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/flow-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind comes from flow.ts flowOf(prompt). Sampled pose, 20 ms; measured on the posed body (no staging
// records needed, so the before runs read the same way). "Flat" = an ankle within 2 cm of its standing height, "up" =
// 3 cm or more over it.
//   moonwalk:
//     travel:  the pelvis's net travel backward (m, against the start's facing); speed = its mean speed (m/s) over the
//              time it moves back faster than 0.1 m/s; glide = that time (s)
//     slide:   the fraction of the clip with one foot flat and gliding back (>= 0.15 m/s horizontal, against the facing)
//              while the other is up (on its toe); slides = such glides of >= 150 ms
//     toe:     time with both ankles >= 6 cm up (a toe stand, ms)
//   tai chi:
//     wrist:   the wrists' peak speed and their 95th percentile (m/s); jerk = the wrists' 95th percentile acceleration (m/s^2)
//     shift:   the pelvis's side-to-side range in the heading frame (m), its reversals (>= 4 cm swings)
//     knees:   the mean knee angle (deg, 180 = straight) over the middle 80% of the clip; up = time with a wrist above the
//              shoulders' height (ms); circles = a wrist's height reversals of >= 15 cm (both hands)
//   stretch:
//     quad:    per leg, the time its ankle is >= 0.55 m off the floor behind the knee (the heel to the glute, ms) and
//              the same-side palm's median distance to that foot (the segment ankle -> toe ball, cm) then
//     calf:    time with the feet >= 0.55 m apart front to back, the back leg straight (>= 165 deg), its heel down and the front knee bent (<= 140 deg; ms)
//     ham:     the trunk's max hinge (hips -> neck from vertical, deg) and the time, the front leg straight (>= 160 deg), a palm
//              is within 11 cm of the front thigh's lower half (the bone line: the palm rests on the thigh's top; ms)
//     across:  time with a wrist across the midline at chest height or above, the other hand on that arm (ms)
//   tier1:  the judge's hard checks (pass, else the failing names); smooth: the smoothness check (pass / fail)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { FOOT_TOE, fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { flowOf } from '../src/humanoid/flow.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface FlowMetrics {
  kind: string; durS: number;
  travelM: number; speed: number; glideS: number; slideFrac: number; slides: number; toeMs: number;
  wristPeak: number; wristP95: number; jerkP95: number; shiftM: number; shifts: number; kneeAng: number; upMs: number; circles: number;
  quadMs: string; quadCm: string; calfMs: number; hamHinge: number; hamMs: number; acrossMs: number;
  tier1: string; smooth: string; smoothDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], p: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const segDist = (p: Vector3, a: Vector3, b: Vector3) => { const ab = b.clone().sub(a); const u = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq())); return p.distanceTo(a.clone().addScaledVector(ab, u)); };
/** The knee's inside angle (deg: 180 = straight). */
const kneeAng = (f: FkResult, s: 'l' | 'r') => 180 - (f.pos[`${s}_knee`].clone().sub(f.pos[`${s}_hip`]).angleTo(f.pos[`${s}_ankle`].clone().sub(f.pos[`${s}_knee`])) * 180) / Math.PI;
/** Reversals of a series with swings of at least `amp`. */
function reversals(xs: number[], amp: number): number {
  let n = 0, dirn = 0, hi = xs[0], lo = xs[0];
  for (const x of xs) {
    hi = Math.max(hi, x); lo = Math.min(lo, x);
    if (dirn >= 0 && hi - x >= amp) { if (dirn > 0) n++; dirn = -1; lo = x; hi = x; }
    else if (dirn <= 0 && x - lo >= amp) { if (dirn < 0) n++; dirn = 1; hi = x; lo = x; }
  }
  return n;
}

export function flowMetrics(clip: HumanoidClip, decision: SequenceDecision): FlowMetrics | undefined {
  const spec = flowOf(decision.prompt);
  if (!spec) return undefined;
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [];
  for (let i = 0; i <= n; i++) { const sm = sampleClip(clip, i * DT); fr.push(fkFull(sm.joints, sm.root)); }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const sm = res.find((r) => r.name === 'smoothness');
  const out: FlowMetrics = {
    kind: spec.kind, durS: Math.round(clip.durationMs / 100) / 10,
    travelM: NaN, speed: NaN, glideS: NaN, slideFrac: NaN, slides: NaN, toeMs: NaN,
    wristPeak: NaN, wristP95: NaN, jerkP95: NaN, shiftM: NaN, shifts: NaN, kneeAng: NaN, upMs: NaN, circles: NaN,
    quadMs: '', quadCm: '', calfMs: NaN, hamHinge: NaN, hamMs: NaN, acrossMs: NaN,
    tier1: fails.length ? fails.join('+') : 'pass', smooth: !sm ? '-' : sm.pass ? 'pass' : 'fail', smoothDetail: sm && !sm.pass ? sm.detail.slice(0, 300) : '',
  };
  const f0 = fr[0];
  const fw = V(0, 0, 1).applyQuaternion(f0.rot.hips).setY(0).normalize();
  const side = V(fw.z, 0, -fw.x);
  const stand = Math.min(f0.pos.l_ankle.y, f0.pos.r_ankle.y);
  const up = (f: FkResult, s: 'l' | 'r') => f.pos[`${s}_ankle`].y - stand;
  const dt = DT / 1000;
  if (spec.kind === 'moonwalk') {
    out.travelM = r2(-f0.pos.hips.clone().sub(fr[fr.length - 1].pos.hips).negate().dot(fw));
    let gl = 0, gd = 0, sl = 0, run = 0, slides = 0, toe = 0;
    for (let i = 1; i < fr.length; i++) {
      const v = fr[i].pos.hips.clone().sub(fr[i - 1].pos.hips).dot(fw) / dt;
      if (v < -0.1) { gl += DT; gd += -v * dt; }
      let gliding = false;
      for (const s of ['l', 'r'] as const) {
        const o = s === 'l' ? 'r' : 'l';
        const va = fr[i].pos[`${s}_ankle`].clone().sub(fr[i - 1].pos[`${s}_ankle`]).dot(fw) / dt;
        if (up(fr[i], s) <= 0.02 && va <= -0.15 && up(fr[i], o) >= 0.03) gliding = true;
      }
      if (gliding) { sl += DT; run += DT; } else { if (run >= 150) slides++; run = 0; }
      if (up(fr[i], 'l') >= 0.06 && up(fr[i], 'r') >= 0.06) toe += DT;
    }
    if (run >= 150) slides++;
    out.glideS = r1(gl / 1000); out.speed = r2(gl ? gd / (gl / 1000) : 0); out.slideFrac = r2(sl / clip.durationMs); out.slides = slides; out.toeMs = toe;
  } else if (spec.kind === 'taichi') {
    const sp: number[] = [], ac: number[] = [];
    for (const s of ['l', 'r'] as const) {
      const vs: Vector3[] = [];
      for (let i = 1; i < fr.length; i++) { const v = fr[i].pos[`${s}_wrist`].clone().sub(fr[i - 1].pos[`${s}_wrist`]).divideScalar(dt); vs.push(v); sp.push(v.length()); }
      for (let i = 1; i < vs.length; i++) ac.push(vs[i].clone().sub(vs[i - 1]).length() / dt);
    }
    out.wristPeak = r2(Math.max(...sp)); out.wristP95 = r2(pct(sp, 0.95)); out.jerkP95 = r1(pct(ac, 0.95));
    const lat = fr.map((f) => f.pos.hips.clone().sub(f0.pos.hips).dot(side));
    out.shiftM = r2(Math.max(...lat) - Math.min(...lat)); out.shifts = reversals(lat, 0.04);
    const mid = fr.slice(Math.floor(fr.length * 0.1), Math.floor(fr.length * 0.9));
    out.kneeAng = r1(mid.reduce((a, f) => a + (kneeAng(f, 'l') + kneeAng(f, 'r')) / 2, 0) / Math.max(1, mid.length));
    let upT = 0;
    for (const f of fr) { const shY = (f.pos.l_shoulder.y + f.pos.r_shoulder.y) / 2; if (f.pos.l_wrist.y > shY || f.pos.r_wrist.y > shY) upT += DT; }
    out.upMs = upT;
    out.circles = reversals(fr.map((f) => f.pos.l_wrist.y), 0.15) + reversals(fr.map((f) => f.pos.r_wrist.y), 0.15);
  } else {
    const qMs: string[] = [], qCm: string[] = [];
    for (const s of ['l', 'r'] as const) {
      let ms = 0;
      const d: number[] = [];
      for (const f of fr) {
        const an = f.pos[`${s}_ankle`], kn = f.pos[`${s}_knee`];
        if (an.y - stand < 0.55 || an.clone().sub(kn).dot(fw) > 0) continue;
        ms += DT;
        const toe = an.clone().add(V(FOOT_TOE[0], FOOT_TOE[1], FOOT_TOE[2]).applyQuaternion(f.rot[`${s}_ankle`]));
        d.push(segDist(handPoint(f, s, PALM_PT), an, toe));
      }
      qMs.push(`${s}:${ms}`); qCm.push(`${s}:${d.length ? r1(med(d) * 100) : '-'}`);
    }
    out.quadMs = qMs.join(' '); out.quadCm = qCm.join(' ');
    let calf = 0, ham = 0, hinge = 0, across = 0;
    for (const f of fr) {
      const zl = f.pos.l_ankle.clone().sub(f.pos.hips).dot(fw), zr = f.pos.r_ankle.clone().sub(f.pos.hips).dot(fw);
      const tr = f.pos.neck.clone().sub(f.pos.hips);
      hinge = Math.max(hinge, (Math.acos(Math.max(-1, Math.min(1, tr.y / tr.length()))) * 180) / Math.PI * Math.sign(tr.dot(fw) || 1));
      if (Math.abs(zl - zr) >= 0.55) {
        const back = zl < zr ? 'l' : 'r', fr2 = back === 'l' ? 'r' : 'l';
        if (kneeAng(f, back) >= 165 && kneeAng(f, fr2) <= 140 && up(f, back) <= 0.02) calf += DT;
        const kn = f.pos[`${fr2}_knee`], hp = f.pos[`${fr2}_hip`];
        if (kneeAng(f, fr2) >= 160 && (['l', 'r'] as const).some((h) => segDist(handPoint(f, h, PALM_PT), hp.clone().lerp(kn, 0.5), kn) <= 0.11)) ham += DT;
      }
      const chestY = f.pos.chest.y;
      for (const s of ['l', 'r'] as const) {
        const o = s === 'l' ? 'r' : 'l';
        const w = f.pos[`${s}_wrist`];
        const x = w.clone().sub(f.pos.chest).dot(side) * (s === 'l' ? 1 : -1);
        if (x < -0.05 && w.y >= chestY && handPoint(f, o, PALM_PT).distanceTo(f.pos[`${s}_elbow`].clone().lerp(w, 0.2)) < 0.12) across += DT;
      }
    }
    out.calfMs = calf; out.hamHinge = r1(hinge); out.hamMs = ham; out.acrossMs = across;
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('flow-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (FlowMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = flowMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a moonwalk / tai chi / stretch prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { smoothDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), smoothDetail ? `\n   ${smoothDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
