// Pull-up, trampoline and lunge metrics (docs/workout.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/workout-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. Sampled pose, 20 ms. Everything is read off the posed body (the bar / trampoline from clip.seats, else
// the defaults: a bar at 2.30 m over the start, no trampoline), so a before run reads the same way.
//   pullup:     reps      the times the chin (face.ts chin point) rises above the bar's top and drops 10 cm below it again
//                         (or ends the clip above it); chinCm the chin over the bar's top at each rep's peak (median);
//                         hangS the time with both feet off the floor by 15 cm or more; gripCm the palms' farthest from
//                         the bar's axis while hanging, 250 ms clear of the catch and the release (the palm centre on
//                         the bar is about 3 cm off its axis: the hand's half thickness and the bar's radius); barGapCm the trunk's (pelvis,
//                         spine, chest, neck spheres) least gap to the bar while hanging; ankles 'crossed' if the ankles
//                         swap sides while hanging; armsTopDeg the elbow bend at the top (median); landed the clip ends
//                         standing on the floor
//   trampoline: bounces   the flights (both ankles 5 cm or more above the bed's rest height for 120 ms or more);
//                         heights each flight's top: the pelvis over its standing height on the bed's rest (m); topM the highest;
//                         dipCm the bed's deepest dip (clip.seats trampoline dips); armsUp the flights whose take-off has
//                         both wrists above the shoulders within 250 ms after; onBedFrac the frames in flight with both
//                         ankles over the bed (radius); tuck the flights where both knees rise above the hips; offBed the
//                         clip ends with both feet on the floor outside the frame
//   lunge:      reps      the times a knee drops below 25 cm; sides the knee that went down (the back leg: l / r);
//                         kneeCm the back knee's surface (joint minus 5.5 cm) at each rep's lowest (median); shinDeg the
//                         front shin from vertical there (median); trunkDeg the trunk's lean (hips->neck from upright,
//                         median); travelM the pelvis's travel start to end; standsUp the clip ends standing
//   all:        durS; tier1 the judge's hard checks (pass, else the failing names); smooth / balance / grounded /
//               sliding / timing: those checks
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { LUNGE_STAGING, PULLUP_STAGING, TRAMPOLINE_STAGING, chinOf, palmOf, workoutHits } from '../src/humanoid/workout.js';
import { PULLUP_BAR, TRAMPOLINE } from '../src/humanoid/workoutprops.js';
import { surfaceSpheres } from '../src/humanoid/celebrate.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface WorkoutMetrics {
  kind: string; durS: number;
  reps: number; chinCm: number; hangS: number; gripCm: number; barGapCm: number; ankles: string; armsTopDeg: number; landed: boolean;
  bounces: number; heights: string; topM: number; dipCm: number; armsUp: number; onBedFrac: number; tuck: number; offBed: boolean;
  sides: string; kneeCm: number; shinDeg: number; trunkDeg: number; travelM: number; standsUp: boolean;
  tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; failDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const deg = (r: number) => (r * 180) / Math.PI;
const bend = (g: FkResult, s: 'l' | 'r') => 180 - deg(g.pos[`${s}_shoulder`].clone().sub(g.pos[`${s}_elbow`]).angleTo(g.pos[`${s}_wrist`].clone().sub(g.pos[`${s}_elbow`])));
const TRUNK = new Set(['hips', 'spine', 'chest', 'neck']);

/** The kind the words name (workout.ts's own word match, whatever the switches: a before run reads the same way). */
export const WORKOUT_KIND = (p: string): string => {
  const sw = [PULLUP_STAGING, TRAMPOLINE_STAGING, LUNGE_STAGING], keep = sw.map((x) => x.on);
  for (const x of sw) x.on = true;
  try { return [...workoutHits(p)].sort((a, b) => a[1] - b[1])[0]?.[0] ?? ''; }
  finally { sw.forEach((x, q) => { x.on = keep[q]; }); }
};

type SeatRec = { kind: string; x: number; z: number; yaw: number; flw?: { h?: number; w?: number; d?: number; dips?: number[][] } };

export function workoutMetrics(clip: HumanoidClip, decision: SequenceDecision): WorkoutMetrics | undefined {
  const kind = WORKOUT_KIND(decision.prompt.toLowerCase());
  if (!kind) return undefined;
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass);
  const ck = (n: string) => { const r = res.find((x) => x.name === n); return !r ? '-' : r.pass ? 'pass' : 'fail'; };
  const soft = ['smoothness', 'balance', 'feet_grounded', 'foot_sliding', 'timing'].map((n) => res.find((x) => x.name === n)).filter((r) => r && !r.pass);
  const out: WorkoutMetrics = {
    kind, durS: r1(clip.durationMs / 1000),
    reps: NaN, chinCm: NaN, hangS: NaN, gripCm: NaN, barGapCm: NaN, ankles: '', armsTopDeg: NaN, landed: false,
    bounces: NaN, heights: '', topM: NaN, dipCm: NaN, armsUp: NaN, onBedFrac: NaN, tuck: NaN, offBed: false,
    sides: '', kneeCm: NaN, shinDeg: NaN, trunkDeg: NaN, travelM: NaN, standsUp: false,
    tier1: fails.length ? fails.map((r) => r.name).join('+') : 'pass', smooth: ck('smoothness'), balance: ck('balance'), grounded: ck('feet_grounded'), sliding: ck('foot_sliding'), timing: ck('timing'),
    failDetail: [...fails, ...soft].map((r) => `${r!.name}: ${r!.detail.slice(0, 160)}`).join(' | '),
  };
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [];
  for (let i = 0; i <= n; i++) { const s = sampleClip(clip, i * DT); fr.push(fkFull(s.joints, s.root)); }
  const first = fr[0], last = fr[n];
  const seats = ((clip as { seats?: SeatRec[] }).seats ?? []);
  const ankY = (g: FkResult) => Math.min(g.pos.l_ankle.y, g.pos.r_ankle.y);
  const a0 = ankY(first);

  if (kind === 'pullup') {
    const seat = seats.find((s) => s.kind === 'pullup_bar');
    const bar = { y: seat?.flw?.h ?? PULLUP_BAR.h, z: seat ? seat.z : first.pos.hips.z, x: seat ? seat.x : first.pos.hips.x, r: PULLUP_BAR.r };
    const top = bar.y + bar.r;
    const peaks: number[] = [], tops: number[] = [];
    let up = false, best = -Infinity, bi = 0;
    for (let i = 0; i <= n; i++) {
      const c = chinOf(fr[i]).y - top;
      if (!up && c > 0) { up = true; best = c; bi = i; }
      else if (up && c > best) { best = c; bi = i; }
      if (up && (c < -0.1 || i === n)) { peaks.push(best); tops.push(bi); up = false; }
    }
    out.reps = peaks.length; out.chinCm = r1(med(peaks) * 100);
    out.armsTopDeg = Math.round(med(tops.map((i) => (bend(fr[i], 'l') + bend(fr[i], 'r')) / 2)));
    let hang = 0, grip = 0, gap = Infinity, crossed = false;
    const off = fr.map((g) => ankY(g) - a0 >= 0.15), edge = Math.round(250 / DT);
    for (let i = 0; i <= n; i++) {
      if (!off[i]) continue;
      hang++;
      const g = fr[i];
      // (the grip: away from the stretch's ends, the catch and the release)
      const held = off.slice(Math.max(0, i - edge), i + edge + 1).every(Boolean);
      if (held) for (const s of ['l', 'r'] as const) { const p = palmOf(g, s); grip = Math.max(grip, Math.hypot(p.y - bar.y, p.z - bar.z)); }
      for (const q of surfaceSpheres(g)) if (TRUNK.has(q.j)) gap = Math.min(gap, Math.hypot(q.c.y - bar.y, q.c.z - bar.z) - q.r - bar.r);
      if (g.pos.l_ankle.x - bar.x < g.pos.r_ankle.x - bar.x) crossed = true;
    }
    out.hangS = r1(hang * DT / 1000); out.gripCm = hang ? r1(grip * 100) : NaN; out.barGapCm = hang ? r1(gap * 100) : NaN;
    out.ankles = hang ? (crossed ? 'crossed' : 'apart') : '';
    out.landed = ankY(last) - a0 < 0.02 && last.pos.hips.y > first.pos.hips.y - 0.05;
  }

  if (kind === 'trampoline') {
    const seat = seats.find((s) => s.kind === 'trampoline');
    const bedY = seat?.flw?.h ?? 0, bedR = seat?.flw?.d ?? TRAMPOLINE.bed, frameR = seat?.flw?.w ?? TRAMPOLINE.frame;
    const loc = (p: Vector3) => (seat ? Math.hypot(p.x - seat.x, p.z - seat.z) : Infinity);
    const rest = a0 + bedY;
    const fl: [number, number][] = [];
    let s0 = -1;
    for (let i = 0; i <= n; i++) {
      const air = ankY(fr[i]) - rest > 0.05;
      if (air && s0 < 0) s0 = i;
      if ((!air || i === n) && s0 >= 0) { if ((i - s0) * DT >= 120) fl.push([s0, i]); s0 = -1; }
    }
    out.bounces = fl.length;
    // (a flight's height: the pelvis's top over its standing height on the bed at rest, so a tuck reads the same)
    const hs = fl.map(([a, b]) => Math.max(...fr.slice(a, b).map((g) => g.pos.hips.y - first.pos.hips.y - bedY)));
    out.heights = hs.map((h) => h.toFixed(2)).join(' '); out.topM = r2(hs.length ? Math.max(...hs) : 0);
    out.dipCm = r1(seat?.flw?.dips?.length ? Math.max(...seat.flw.dips.map((d) => d[3])) * 100 : 0);
    let arms = 0, tuck = 0, inAir = 0, over = 0;
    for (const [a, b] of fl) {
      if (fr.slice(a, Math.min(b, a + Math.round(250 / DT)) + 1).some((g) => g.pos.l_wrist.y > g.pos.l_shoulder.y && g.pos.r_wrist.y > g.pos.r_shoulder.y)) arms++;
      if (fr.slice(a, b).some((g) => g.pos.l_knee.y > g.pos.hips.y && g.pos.r_knee.y > g.pos.hips.y)) tuck++;
      for (let i = a; i < b; i++) { inAir++; if (loc(fr[i].pos.l_ankle) < bedR && loc(fr[i].pos.r_ankle) < bedR) over++; }
    }
    out.armsUp = arms; out.tuck = tuck; out.onBedFrac = r2(inAir ? over / inAir : NaN);
    out.offBed = ankY(last) - a0 < 0.02 && loc(last.pos.l_ankle) > frameR && loc(last.pos.r_ankle) > frameR;
  }

  if (kind === 'lunge') {
    const lows: { i: number; s: 'l' | 'r' }[] = [];
    let cur: { i: number; s: 'l' | 'r'; y: number } | undefined;
    for (let i = 0; i <= n; i++) {
      const g = fr[i], s = g.pos.l_knee.y < g.pos.r_knee.y ? 'l' : 'r', y = g.pos[`${s}_knee`].y;
      if (y < 0.25) { if (!cur) cur = { i, s, y }; else if (y < cur.y) { cur.i = i; cur.s = s; cur.y = y; } }
      else if (cur && y > 0.3) { lows.push(cur); cur = undefined; }
    }
    if (cur) lows.push(cur);
    out.reps = lows.length; out.sides = lows.map((l) => l.s).join('');
    out.kneeCm = r1(med(lows.map((l) => fr[l.i].pos[`${l.s}_knee`].y - 0.055)) * 100);
    out.shinDeg = Math.round(med(lows.map((l) => { const f = l.s === 'l' ? 'r' : 'l', g = fr[l.i], v = g.pos[`${f}_knee`].clone().sub(g.pos[`${f}_ankle`]); return deg(v.angleTo(new Vector3(0, 1, 0))); })));
    out.trunkDeg = Math.round(med(lows.map((l) => deg(fr[l.i].pos.neck.clone().sub(fr[l.i].pos.hips).angleTo(new Vector3(0, 1, 0))))));
    out.travelM = r2(Math.hypot(last.pos.hips.x - first.pos.hips.x, last.pos.hips.z - first.pos.hips.z));
    out.standsUp = last.pos.hips.y > first.pos.hips.y - 0.05;
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('workout-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (WorkoutMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = workoutMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a pull-up / trampoline / lunge prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { failDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), failDetail ? `\n   ${failDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
