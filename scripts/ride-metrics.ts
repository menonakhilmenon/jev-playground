// Ride metrics (docs/ride.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts): a bicycle, a kayak /
// canoe, ice skates.
//   npx tsx scripts/ride-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The sport comes from ride.ts rideOf(prompt). Sampled pose, 20 ms; the prop is the clip's board seat
// (clip.seats[].board, kind bike / kayak / canoe / iceskate). A clip without one (the before runs) is measured on the
// body alone ('-' where a number needs the prop).
//   prop:    the clip draws the ride's prop (yes / no)
//   travel:  the root's path length (m); speed: its median speed while it moves (>= 0.3 m/s; m/s)
//   bike:    cad: the crank's rpm while pedalling (median over the crank turning >= 30 rpm; before: the left ankle's
//            up-and-down cycles a minute over the clip, >= 6 cm swings); pedal: the soles' distance to their pedals'
//            tops while pedalling (cm, median / max over both feet); bars: the fists' distance to their grips while
//            riding (cm, median)
//   kayak:   rate: strokes a minute (the clip's stroke windows; before: the trunk's twist swings beyond +-8 deg, a
//            swing a stroke); yaw: the trunk's twist (deg, p95 of |the shoulder line's yaw - the hip line's|); alt: the share of strokes taken on the other side from the
//            stroke before (the paddle's lower blade's side; '-' with no paddle); shaft: the fists' distance to the
//            shaft's line (cm, median)
//   skate:   strides: pushes a minute (the clip's push windows; before: the feet's lateral spread peaks >= 30 cm);
//            glide: the share of the moving time (root >= 0.5 m/s) with a blade gliding: low (< 2 cm over its standing
//            height), sliding (>= 0.5 m/s) and not pushing out (< 0.35 m/s sideways from under the hips); push: the push foot's line out from under the hips against
//            straight back (deg, median over pushes: 0 = straight back, 90 = straight out to the side; '-' before)
//   tier1:   the judge's hard checks (pass, else the failing names); smooth: the smoothness check; fails: every
//            failing check's name
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Quaternion, Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { RIDE_BIKE, bikeAt, bikeDir, bikeGrip, bikePedal, rideRowAt, type SeatLike } from '../src/humanoid/props.js';
import { rideOf } from '../src/humanoid/ride.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface RideMetrics { sport: string; durS: number; prop: string; travel: number; speed: number; cad: number; pedal: number; pedalMax: number; bars: number; rate: number; yaw: number; alt: number; shaft: number; strides: number; glide: number; push: number; tier1: string; smooth: string; fails: string }

const DT = 20;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], p: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const DEG = 180 / Math.PI;
/** A fist's centre (FK): 2.8 cm out of the palm and 6.8 cm along the fingers from the wrist. */
const fistOf = (f: FkResult, s: 'l' | 'r') => {
  const q = f.rot[`${s}_wrist`], k = s === 'l' ? 1 : -1;
  return f.pos[`${s}_wrist`].clone().addScaledVector(new Vector3(-k, 0, 0).applyQuaternion(q), 0.028).addScaledVector(new Vector3(0, -1, 0).applyQuaternion(q), 0.068);
};
/** Peaks of a series (local maxima at least `prom` above the lowest point since the last peak). */
function peaks(xs: number[], prom: number): number {
  let n = 0, lo = Infinity, hi = -Infinity, up = true;
  for (const x of xs) {
    if (up) { if (x > hi) hi = x; if (hi - x >= prom && hi - lo >= prom) { n++; up = false; lo = x; } else if (x < lo) lo = x; }
    else { if (x < lo) lo = x; if (x - lo >= prom) { up = true; hi = x; } }
  }
  return n;
}

export function rideMetrics(clip: HumanoidClip, decision?: SequenceDecision): RideMetrics | undefined {
  const prompt = decision?.prompt ?? (clip as { prompt?: string }).prompt ?? '';
  const spec = rideOf(prompt);
  if (!spec) return undefined;
  const sport = spec.sport;
  const seat = ((clip as { seats?: SeatLike[] }).seats ?? []).find((s) => s.board);
  const win = (clip as { board?: { t0: number; t1: number; pushes?: [number, number][] }[] }).board?.[0];
  const paths = seat?.board?.paths ?? [];
  const frames: { t: number; f: FkResult; root: { x: number; y: number; z: number; yaw: number } }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const s = sampleClip(clip, t); frames.push({ t, f: fkFull(s.joints, s.root), root: s.root }); }
  // travel, speed
  let travel = 0;
  const vs: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    const d = Math.hypot(frames[i].root.x - frames[i - 1].root.x, frames[i].root.z - frames[i - 1].root.z);
    travel += d;
    if (d / (DT / 1000) >= 0.3) vs.push(d / (DT / 1000));
  }
  const out: RideMetrics = { sport, durS: r1(clip.durationMs / 1000), prop: seat ? 'yes' : 'no', travel: r1(travel), speed: r2(med(vs)), cad: NaN, pedal: NaN, pedalMax: NaN, bars: NaN, rate: NaN, yaw: NaN, alt: NaN, shaft: NaN, strides: NaN, glide: NaN, push: NaN, tier1: '', smooth: '', fails: '' };
  if (sport === 'bike') {
    if (paths.length) {
      const path = paths[0];
      const rpm: number[] = [], ped: number[] = [], bars: number[] = [];
      for (let i = 1; i < frames.length; i++) {
        const fr = frames[i];
        const bp = bikeAt(path, fr.t), b0 = bikeAt(path, frames[i - 1].t);
        const r = ((bp.crank - b0.crank) / 360) / (DT / 60000);
        const pedalling = r >= 30;
        if (pedalling) rpm.push(r);
        for (const s of ['l', 'r'] as const) {
          // the sole's ball (8 cm under the ankle, 12 cm ahead) against the pedal's top
          const ball = new Vector3(0, -0.08, 0.12).applyQuaternion(fr.f.rot[`${s}_ankle`]).add(fr.f.pos[`${s}_ankle`]);
          const top = bikePedal(bp, s).add(bikeDir(bp, 0, RIDE_BIKE.pedalTop, 0));
          if (pedalling) ped.push(ball.distanceTo(top));
          if (pedalling) bars.push(fistOf(fr.f, s).distanceTo(bikeGrip(bp, s)));
        }
      }
      Object.assign(out, { cad: r1(med(rpm)), pedal: r1(med(ped) * 100), pedalMax: r1(ped.length ? Math.max(...ped) * 100 : NaN), bars: r1(med(bars) * 100) });
    } else {
      const n = peaks(frames.map((fr) => fr.f.pos.l_ankle.y), 0.06);
      out.cad = r1(n / (clip.durationMs / 60000));
    }
  } else if (sport === 'kayak' || sport === 'canoe') {
    // the trunk's twist: the shoulder line's yaw against the hip line's
    const tw = frames.map((fr) => {
      const sh = fr.f.pos.l_shoulder.clone().sub(fr.f.pos.r_shoulder), hp = fr.f.pos.l_hip.clone().sub(fr.f.pos.r_hip);
      let d = (Math.atan2(sh.x, sh.z) - Math.atan2(hp.x, hp.z)) * DEG;
      while (d > 180) d -= 360; while (d < -180) d += 360;
      return d;
    });
    out.yaw = r1(pct(tw.map(Math.abs), 0.95));
    const pushes = win?.pushes ?? [];
    if (pushes.length) {
      const span = (pushes[pushes.length - 1][0] - pushes[0][0]) / 60000;
      out.rate = r1(span > 0 ? (pushes.length - 1) / span : NaN);
    } else {
      let n = 0, sg = 0;
      for (const d of tw) { const s = d > 8 ? 1 : d < -8 ? -1 : 0; if (s && s !== sg) { if (sg) n++; sg = s; } }
      out.rate = r1(n / (clip.durationMs / 60000));
    }
    if (paths.length && pushes.length) {
      const path = paths[0];
      const paddleAt = (t: number) => { const r = rideRowAt(path, t); return { yaw: r[3], c: new Vector3(r[7], r[8], r[9]), q: new Quaternion(r[10], r[11], r[12], r[13]).normalize() }; };
      const sides: number[] = [];
      for (const [a, b] of pushes) {
        const p = paddleAt((a + b) / 2);
        const u = new Vector3(1, 0, 0).applyQuaternion(p.q);
        // the lower end of the shaft: its side across the boat (+ = the boat's left)
        const end = u.y < 0 ? u : u.clone().negate();
        const yr = p.yaw / DEG;
        sides.push(Math.sign(end.x * Math.cos(yr) - end.z * Math.sin(yr)));
      }
      let alt = 0;
      for (let i = 1; i < sides.length; i++) if (sides[i] !== sides[i - 1]) alt++;
      out.alt = r2(sides.length > 1 ? alt / (sides.length - 1) : NaN);
      const sh: number[] = [];
      for (const fr of frames) {
        if (fr.t < pushes[0][0] || fr.t > pushes[pushes.length - 1][1]) continue;
        const p = paddleAt(fr.t);
        const u = new Vector3(1, 0, 0).applyQuaternion(p.q);
        for (const s of ['l', 'r'] as const) { const d = fistOf(fr.f, s).sub(p.c); sh.push(d.addScaledVector(u, -d.dot(u)).length()); }
      }
      out.shaft = r1(med(sh) * 100);
    }
  } else {
    const pushes = win?.pushes ?? [];
    const stand = Math.min(frames[0].f.pos.l_ankle.y, frames[0].f.pos.r_ankle.y);
    if (pushes.length) out.strides = r1(pushes.length / ((pushes[pushes.length - 1][1] - pushes[0][0]) / 60000));
    else {
      const spread = frames.map((fr) => { const d = fr.f.pos.l_ankle.clone().sub(fr.f.pos.r_ankle); const y = fr.root.yaw / DEG; return Math.abs(d.x * Math.cos(y) - d.z * Math.sin(y)); });
      const n = peaks(spread, 0.15);
      out.strides = r1(n / (clip.durationMs / 60000));
    }
    let mv = 0, gl = 0;
    for (let i = 1; i < frames.length; i++) {
      const fr = frames[i], pv = frames[i - 1];
      if (Math.hypot(fr.root.x - pv.root.x, fr.root.z - pv.root.z) / (DT / 1000) < 0.5) continue;
      mv++;
      // (a gliding blade: on the ice, sliding on along the travel, not pushing out from under the hips)
      const y = fr.root.yaw / DEG;
      const latV = (s: 'l' | 'r') => { const d = fr.f.pos[`${s}_ankle`].clone().sub(fr.f.pos.hips).sub(pv.f.pos[`${s}_ankle`].clone().sub(pv.f.pos.hips)); return Math.abs(d.x * Math.cos(y) - d.z * Math.sin(y)) / (DT / 1000); };
      if ((['l', 'r'] as const).some((s) => { const a = fr.f.pos[`${s}_ankle`], b = pv.f.pos[`${s}_ankle`]; return a.y < stand + 0.02 && Math.hypot(a.x - b.x, a.z - b.z) / (DT / 1000) >= 0.5 && latV(s) < 0.35; })) gl++;
    }
    out.glide = r2(mv ? gl / mv : NaN);
    if (pushes.length) {
      // the push foot: the one that moves out from under the hips over the window (hips frame)
      const ang: number[] = [];
      for (const [a, b] of pushes) {
        const fa = frames[Math.round(a / DT)], fb = frames[Math.min(frames.length - 1, Math.round(b / DT))];
        if (!fa || !fb) continue;
        const rel = (fr: typeof fa, s: 'l' | 'r') => { const d = fr.f.pos[`${s}_ankle`].clone().sub(fr.f.pos.hips); const y = fr.root.yaw / DEG; return { x: d.x * Math.cos(y) - d.z * Math.sin(y), z: d.x * Math.sin(y) + d.z * Math.cos(y) }; };
        let best: { x: number; z: number } | undefined;
        for (const s of ['l', 'r'] as const) { const p = rel(fa, s), q = rel(fb, s); const d = { x: q.x - p.x, z: q.z - p.z }; if (!best || Math.hypot(d.x, d.z) > Math.hypot(best.x, best.z)) best = d; }
        if (best && Math.hypot(best.x, best.z) > 0.1) ang.push(Math.atan2(Math.abs(best.x), -best.z) * DEG);
      }
      out.push = r1(med(ang));
    }
  }
  const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), decision);
  const hard = res.filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => r.name);
  const fails = res.filter((r) => !r.pass).map((r) => r.name);
  out.tier1 = hard.length ? hard.join(',') : 'pass';
  out.smooth = fails.includes('smoothness') ? 'fail' : 'pass';
  out.fails = fails.length ? fails.join(',') : '-';
  return out;
}

const isMain = process.argv[1]?.endsWith('ride-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, RideMetrics | undefined> = {};
  const cols: (keyof RideMetrics)[] = ['sport', 'durS', 'prop', 'travel', 'speed', 'cad', 'pedal', 'pedalMax', 'bars', 'rate', 'yaw', 'alt', 'shaft', 'strides', 'glide', 'push', 'tier1', 'smooth', 'fails'];
  console.log(['run'.padEnd(26), ...cols.map((c) => String(c).padStart(7))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = rideMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.slice(0, 26).padEnd(26), ...(m ? cols.map((c) => { const v = m[c]; return String(typeof v === 'number' && Number.isNaN(v) ? '-' : v).padStart(7); }) : ['(not a ride prompt)'])].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
