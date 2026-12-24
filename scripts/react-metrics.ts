// Emotional-reaction metrics (docs/react.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/react-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind comes from react.ts reactOf(prompt). Sampled pose, 10 ms; measured on the posed body (no
// staging records needed, so the before runs read the same way):
//   startle:
//     flinch:  the hands' snap up: the first 10 ms frame where both wrists together rise >= 12 cm within 250 ms; latency
//              = the time from that rise's start (the wrists' speed over 0.3 m/s) until they are 15 cm up (ms); amp = the
//              whole rise (cm)
//              and the head pulled back (the head's pitch back against the chest, deg, max within 600 ms); shoulders =
//              the shoulders' lift (render channel, cm, max)
//     back:    the pelvis's travel backward (m, against the start's facing; max), air: frames with both soles >= 2 cm
//              off the floor (ms)
//     chest:   time with a palm within 8 cm of the sternum's front (ms)
//   tantrum:
//     stamps:  foot strikes: an ankle raised >= 7 cm over its standing height, then down to it with >= 0.6 m/s at contact
//     pounds:  fist pounds: a wrist dropping >= 25 cm within 400 ms at a peak >= 1.5 m/s
//     shakes:  head-shake reversals (the head's yaw against the chest turning back after >= 8 deg)
//   laugh:
//     bounce:  the chest's pitch (world) minus its 300 ms moving average; hz = zero crossings / 2 over the time its
//              amplitude envelope is >= 0.6 deg; amp = the median peak (deg) over the bouncing; decay = the amplitude in
//              the last third of the bouncing / the loudest third
//     lean:    the trunk's forward lean at its max (deg: the hips -> neck line from vertical; + = doubled forward), and the
//              most it tips back (the head's pitch up against the chest, deg)
//     point:   time with an arm pointing (the elbow within 30 deg of straight, the wrist >= 0.45 m out from its shoulder,
//              no lower than 25 cm under it; ms)
//     slaps:   palm slaps on a thigh (the palm coming down within 6 cm of the thigh's front, 15-80% of the way to the knee, at >= 0.8 m/s)
//   tier1:  the judge's hard checks (pass, else the failing names); smooth: the smoothness check (pass / fail)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { reactOf } from '../src/humanoid/react.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface ReactMetrics {
  kind: string; durS: number;
  flinchMs: number; flinchCm: number; headBack: number; shoulderCm: number; backM: number; airMs: number; chestMs: number;
  stamps: number; pounds: number; shakes: number;
  hz: number; amp: number; decay: number; leanFwd: number; tipBack: number; pointMs: number; slaps: number;
  tier1: string; smooth: string; smoothDetail: string;
}

const DT = 10;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
/** The angle (deg) a frame's local axis makes, pitch about the body's right axis. */
const pitchOf = (f: FkResult, j: 'chest' | 'head', fw: Vector3) => {
  const u = V(0, 1, 0).applyQuaternion(f.rot[j]);
  return (Math.atan2(u.dot(fw), u.y) * 180) / Math.PI;
};

export function reactMetrics(clip: HumanoidClip, decision: SequenceDecision): ReactMetrics | undefined {
  const spec = reactOf(decision.prompt);
  if (!spec) return undefined;
  const n = Math.floor(clip.durationMs / DT);
  const fr: { t: number; f: FkResult; sh: number }[] = [];
  for (let i = 0; i <= n; i++) { const sm = sampleClip(clip, i * DT); fr.push({ t: i * DT, f: fkFull(sm.joints, sm.root), sh: Math.max(...(sm.shoulders ?? [0, 0])) }); }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const sm = res.find((r) => r.name === 'smoothness');
  const out: ReactMetrics = {
    kind: spec.kind + (spec.point ? '+point' : '') + (spec.big ? '+big' : ''), durS: Math.round(clip.durationMs / 100) / 10,
    flinchMs: NaN, flinchCm: NaN, headBack: NaN, shoulderCm: NaN, backM: NaN, airMs: NaN, chestMs: NaN, stamps: NaN, pounds: NaN, shakes: NaN,
    hz: NaN, amp: NaN, decay: NaN, leanFwd: NaN, tipBack: NaN, pointMs: NaN, slaps: NaN,
    tier1: fails.length ? fails.join('+') : 'pass', smooth: !sm ? '-' : sm.pass ? 'pass' : 'fail', smoothDetail: sm && !sm.pass ? sm.detail.slice(0, 300) : '',
  };
  const f0 = fr[0].f;
  const fw0 = V(0, 0, 1).applyQuaternion(f0.rot.hips).setY(0).normalize();
  const fwOf = (f: FkResult) => V(0, 0, 1).applyQuaternion(f.rot.hips).setY(0).normalize();
  const wristY = (f: FkResult) => (f.pos.l_wrist.y + f.pos.r_wrist.y) / 2;
  // the head's pitch against the chest (+ = back / chin up)
  const headUp = (f: FkResult) => { const fw = fwOf(f); return -(pitchOf(f, 'head', fw) - pitchOf(f, 'chest', fw)); };
  const soles = (f: FkResult) => Math.min(f.pos.l_ankle.y, f.pos.r_ankle.y);
  const sole0 = soles(f0);
  if (spec.kind === 'startle') {
    // the snap: the first window where the wrists rise >= 12 cm within 250 ms
    let on = -1;
    for (let i = 0; i + 25 < fr.length; i++) if (wristY(fr[i + 25].f) - wristY(fr[i].f) >= 0.12) { on = i; break; }
    if (on >= 0) {
      let a = on; while (a + 1 < fr.length && Math.abs(wristY(fr[a + 1].f) - wristY(fr[a].f)) / (DT / 1000) < 0.3) a++;
      let pk = a; for (let i = a; i < Math.min(fr.length, a + 80); i++) if (wristY(fr[i].f) > wristY(fr[pk].f)) pk = i;
      const rise = wristY(fr[pk].f) - wristY(fr[a].f);
      let e = a; while (e < pk && wristY(fr[e].f) - wristY(fr[a].f) < Math.min(0.15, 0.9 * rise)) e++;
      out.flinchMs = (e - a) * DT; out.flinchCm = r1(rise * 100);
      const base = headUp(fr[a].f);
      out.headBack = r1(Math.max(...fr.slice(a, a + 60).map((r) => headUp(r.f) - base)));
    }
    out.shoulderCm = r1(Math.max(...fr.map((r) => r.sh)) * 100);
    const p0 = f0.pos.hips;
    out.backM = r2(Math.max(0, ...fr.map((r) => -r.f.pos.hips.clone().sub(p0).dot(fw0))));
    out.airMs = fr.filter((r) => soles(r.f) - sole0 >= 0.02 && Math.max(r.f.pos.l_ankle.y, r.f.pos.r_ankle.y) - sole0 >= 0.02 && Math.abs(r.f.pos.l_ankle.y - r.f.pos.r_ankle.y) < 0.05).length * DT;
    out.chestMs = fr.filter((r) => {
      const C = r.f.pos.chest.clone().add(V(0, 0.08, 0).applyQuaternion(r.f.rot.chest)).add(V(0, 0, 0.13).applyQuaternion(r.f.rot.chest));
      return (['l', 'r'] as const).some((s) => handPoint(r.f, s, PALM_PT).distanceTo(C) < 0.08);
    }).length * DT;
  }
  if (spec.kind === 'tantrum') {
    let stamps = 0;
    for (const s of ['l', 'r'] as const) {
      const y = fr.map((r) => r.f.pos[`${s}_ankle`].y);
      const y0 = med(y);
      let up = false;
      for (let i = 1; i < y.length; i++) {
        if (y[i] - y0 >= 0.07) up = true;
        if (up && y[i] - y0 < 0.012) { const v = (y[i - 1] - y[i]) / (DT / 1000); const v2 = i > 1 ? (y[i - 2] - y[i - 1]) / (DT / 1000) : 0; if (Math.max(v, v2) >= 0.6) stamps++; up = false; }
      }
    }
    out.stamps = stamps;
    let pounds = 0;
    for (const s of ['l', 'r'] as const) {
      const y = fr.map((r) => r.f.pos[`${s}_wrist`].y);
      let i = 0;
      while (i < y.length - 1) {
        // a drop: from a local high, down >= 25 cm within 400 ms at a peak >= 1.5 m/s
        let j = i, vmax = 0;
        while (j + 1 < y.length && y[j + 1] < y[j] && j - i < 40) { vmax = Math.max(vmax, (y[j] - y[j + 1]) / (DT / 1000)); j++; }
        if (y[i] - y[j] >= 0.25 && vmax >= 1.5) pounds++;
        i = Math.max(i + 1, j);
      }
    }
    out.pounds = pounds;
    // head-shake reversals (yaw of the head against the chest)
    const yaw = fr.map((r) => { const q = r.f.rot.chest.clone().invert().multiply(r.f.rot.head); const z = V(0, 0, 1).applyQuaternion(q); return (Math.atan2(z.x, z.z) * 180) / Math.PI; });
    let shakes = 0, dirn = 0, hi = yaw[0], lo = yaw[0];
    for (const v of yaw) {
      if (dirn === 0) { hi = Math.max(hi, v); lo = Math.min(lo, v); if (hi - v >= 8) { dirn = -1; lo = v; } else if (v - lo >= 8) { dirn = 1; hi = v; } }
      else if (dirn === 1) { if (v > hi) hi = v; else if (hi - v >= 8) { shakes++; dirn = -1; lo = v; } }
      else if (v < lo) lo = v;
      else if (v - lo >= 8) { shakes++; dirn = 1; hi = v; }
    }
    out.shakes = shakes;
  }
  if (spec.kind === 'laugh') {
    const p = fr.map((r) => pitchOf(r.f, 'chest', fwOf(r.f)));
    const W = 15;
    const hp = p.map((v, i) => { let s = 0, c = 0; for (let k = Math.max(0, i - W); k <= Math.min(p.length - 1, i + W); k++) { s += p[k]; c++; } return v - s / c; });
    const env = hp.map((_, i) => { let m = 0; for (let k = Math.max(0, i - W); k <= Math.min(hp.length - 1, i + W); k++) m = Math.max(m, Math.abs(hp[k])); return m; });
    const on = env.map((e) => e >= 0.6);
    const idx = on.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
    if (idx.length > 20) {
      let zc = 0;
      for (let i = 1; i < hp.length; i++) if (on[i] && on[i - 1] && Math.sign(hp[i]) !== Math.sign(hp[i - 1])) zc++;
      out.hz = r1(zc / 2 / (idx.length * DT / 1000));
      const peaks: [number, number][] = [];
      for (let i = 1; i < hp.length - 1; i++) if (on[i] && hp[i] > 0 && hp[i] >= hp[i - 1] && hp[i] > hp[i + 1]) peaks.push([i, hp[i]]);
      out.amp = r1(med(peaks.map((x) => x[1])));
      const a = idx[0], b = idx[idx.length - 1], third = (b - a) / 3;
      // (the loudest third: the point-and-laugh's snicker makes the first third the quiet one)
      const thirds = [0, 1, 2].map((q) => med(peaks.filter((x) => x[0] >= a + q * third && x[0] <= a + (q + 1) * third).map((x) => x[1])));
      out.decay = r2(thirds[2] / Math.max(...thirds.filter((v) => Number.isFinite(v))));
    } else { out.hz = 0; out.amp = 0; }
    out.leanFwd = r1(Math.max(...fr.map((r) => { const d = r.f.pos.neck.clone().sub(r.f.pos.hips); return (Math.atan2(d.dot(fwOf(r.f)), d.y) * 180) / Math.PI; })));
    out.tipBack = r1(Math.max(...fr.map((r) => headUp(r.f))));
    out.pointMs = fr.filter((r) => (['l', 'r'] as const).some((s) => {
      const sh = r.f.pos[`${s}_shoulder`], el = r.f.pos[`${s}_elbow`], w = r.f.pos[`${s}_wrist`];
      const ang = (el.clone().sub(sh).angleTo(w.clone().sub(el)) * 180) / Math.PI;
      return ang < 30 && w.distanceTo(sh) >= 0.45 && w.y >= sh.y - 0.25;
    })).length * DT;
    let slaps = 0;
    for (const s of ['l', 'r'] as const) for (const leg of ['l', 'r'] as const) {
      let near = false;
      for (let i = 1; i < fr.length; i++) {
        const f = fr[i].f, g = fr[i - 1].f;
        const hip = f.pos[`${leg}_hip`], knee = f.pos[`${leg}_knee`];
        const fw = fwOf(f);
        const P = handPoint(f, s, PALM_PT), Pg = handPoint(g, s, PALM_PT);
        let d = Infinity;
        for (let u = 0.15; u <= 0.8; u += 0.05) d = Math.min(d, P.distanceTo(hip.clone().lerp(knee, u).addScaledVector(fw, 0.075)));
        const v = (Pg.y - P.y) / (DT / 1000);
        if (d < 0.06 && !near) { if (v >= 0.8 || (i > 1 && (handPoint(fr[i - 2].f, s, PALM_PT).y - Pg.y) / (DT / 1000) >= 0.8)) slaps++; near = true; }
        if (d > 0.09) near = false;
      }
    }
    out.slaps = slaps;
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('react-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (ReactMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = reactMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a reaction prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { smoothDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v))));
    console.log(file.split('/').pop(), JSON.stringify(keep), smoothDetail ? `\n   ${smoothDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
