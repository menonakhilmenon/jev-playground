// Waltz and macarena-length metrics (docs/waltz.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/waltz-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. Sampled pose, 20 ms; measured on the posed body (no staging records needed, so the before runs read
// the same way).
//   waltz:
//     steps:  foot landings (an ankle moving over the floor at 0.25 m/s or more until it stops, under 0.08 m/s, 8 cm
//             or more from where it set off);
//             stepMs = the median interval between landings, bpm = 60000 / stepMs
//     box:    box steps: 6 landings in a row with the heading turning < 20 deg, both feet back within 12 cm of where
//             they stood before the first, the pelvis covering 18 cm or more forward-back and sideways in the heading
//     bar:    3/4: the pelvis's low points (a local minimum 2 cm or more under its neighbours' maxima within half a
//             bar): their median spacing over stepMs (3 = one low per three steps)
//     rise:   the pelvis height's range per 3-step bar (cm; the median over the bars while stepping)
//     frame:  time the closed frame is held (ms: the left palm 8 cm or more above its shoulder and 15 cm or more out to
//             the side, the right palm 18 cm or more in front of the chest and within 20 cm of its height); in the
//             frame: the left palm's height to the eyes (cm, + = above), the elbows' height to the shoulders (cm,
//             median of both), the palms' wobble in the chest frame (cm: the larger of the two hands' RMS from their
//             mean, away from taking it up / letting it go)
//     turn:   the heading's total travel (deg, unwrapped |change| summed over 1 s windows) and the net change; travel =
//             the pelvis's path (m)
//   macarena: the length (s), the judge's timing check, the palms' contact (mlb-metrics.ts: shoulder / head / hip /
//             buttock, cm), the swirl (cm across), the jumps
//   tier1:  the judge's hard checks (pass, else the failing names); smooth: the smoothness check; timing: the timing check
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { eyeOf } from '../src/humanoid/handlook.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { mlbMetrics } from './mlb-metrics.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface WaltzMetrics {
  kind: string; durS: number;
  steps: number; stepMs: number; bpm: number; box: number; barRatio: number; riseCm: number;
  frameMs: number; lhEyeCm: number; elbowCm: number; wobbleCm: number; turnDeg: number; netTurn: number; travelM: number;
  shCm: number; headCm: number; hipCm: number; buttCm: number; swirlCm: number; jumps: number;
  tier1: string; smooth: string; timing: string; smoothDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const heading = (f: FkResult) => { const v = V(0, 0, 1).applyQuaternion(f.rot.hips); return (Math.atan2(v.x, v.z) * 180) / Math.PI; };
const unwrap = (a: number[]) => { const o = [a[0]]; for (let i = 1; i < a.length; i++) { let d = a[i] - a[i - 1]; while (d > 180) d -= 360; while (d < -180) d += 360; o.push(o[i - 1] + d); } return o; };
/** A point in the chest's frame (x left, y up, z forward). */
const toChest = (f: FkResult, p: Vector3) => p.clone().sub(f.pos.chest).applyQuaternion(f.rot.chest.clone().invert());

const WALTZ_W = /\bwaltz|\bballroom/;

export function waltzMetrics(clip: HumanoidClip, decision: SequenceDecision): WaltzMetrics | undefined {
  const p = decision.prompt.toLowerCase();
  const kind = /\bmacarena\b/.test(p) ? 'macarena' : WALTZ_W.test(p) ? 'waltz' : '';
  if (!kind) return undefined;
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const sm = res.find((r) => r.name === 'smoothness');
  const tm = res.find((r) => r.name === 'timing');
  const out: WaltzMetrics = {
    kind, durS: Math.round(clip.durationMs / 100) / 10,
    steps: NaN, stepMs: NaN, bpm: NaN, box: NaN, barRatio: NaN, riseCm: NaN, frameMs: NaN, lhEyeCm: NaN, elbowCm: NaN, wobbleCm: NaN, turnDeg: NaN, netTurn: NaN, travelM: NaN,
    shCm: NaN, headCm: NaN, hipCm: NaN, buttCm: NaN, swirlCm: NaN, jumps: NaN,
    tier1: fails.length ? fails.join('+') : 'pass', smooth: !sm ? '-' : sm.pass ? 'pass' : 'fail', timing: !tm ? '-' : tm.pass ? 'pass' : 'fail', smoothDetail: sm && !sm.pass ? sm.detail.slice(0, 300) : '',
  };
  if (kind === 'macarena') {
    const m = mlbMetrics(clip, decision);
    if (m) Object.assign(out, { shCm: m.shCm, headCm: m.headCm, hipCm: m.hipCm, buttCm: m.buttCm, swirlCm: m.swirlCm, jumps: m.jumps });
    return out;
  }
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [];
  for (let i = 0; i <= n; i++) { const s = sampleClip(clip, i * DT); fr.push(fkFull(s.joints, s.root)); }
  const ground = Math.min(...fr.map((f) => Math.min(f.pos.l_ankle.y, f.pos.r_ankle.y)));
  // steps: landings
  const land: { i: number; s: 'l' | 'r'; at: Vector3 }[] = [];
  for (const s of ['l', 'r'] as const) {
    // a step: the ankle moving over the floor (0.25 m/s or more) until it stops (under 0.08 m/s), 8 cm or more from where it rose
    let up = -1;
    const a = (i: number) => fr[i].pos[`${s}_ankle`];
    const sp = (i: number) => Math.hypot(a(i).x - a(i - 1).x, a(i).z - a(i - 1).z) / (DT / 1000);
    for (let i = 1; i <= n; i++) {
      const v = sp(i);
      if (up < 0 && v >= 0.25) up = i - 1;
      else if (up >= 0 && v < 0.08) {
        const d = Math.hypot(a(i).x - a(up).x, a(i).z - a(up).z);
        if (d >= 0.08) land.push({ i, s, at: a(i).clone() });
        up = -1;
      }
    }
  }
  land.sort((x, y) => x.i - y.i);
  out.steps = land.length;
  const gaps = land.slice(1).map((x, q) => (x.i - land[q].i) * DT).filter((g) => g >= 200);
  out.stepMs = Math.round(med(gaps));
  out.bpm = r1(60000 / out.stepMs);
  const hd = unwrap(fr.map(heading));
  // box steps
  let box = 0;
  for (let q = 0; q + 6 <= land.length;) {
    const w = land.slice(q, q + 6);
    const i0 = Math.max(0, w[0].i - Math.round(500 / DT)), i1 = w[5].i;
    const turn = Math.max(...hd.slice(i0, i1 + 1)) - Math.min(...hd.slice(i0, i1 + 1));
    const i2 = Math.min(n, i1 + Math.round(300 / DT));
    const back = (['l', 'r'] as const).every((s) => fr[i0].pos[`${s}_ankle`].distanceTo(fr[i2].pos[`${s}_ankle`]) < 0.12);
    const h0 = (hd[i0] * Math.PI) / 180, fw = V(Math.sin(h0), 0, Math.cos(h0)), sd = V(Math.cos(h0), 0, -Math.sin(h0));
    const pf = fr.slice(i0, i1 + 1).map((f) => f.pos.hips.dot(fw)), ps = fr.slice(i0, i1 + 1).map((f) => f.pos.hips.dot(sd));
    const ok = turn < 20 && back && Math.max(...pf) - Math.min(...pf) >= 0.18 && Math.max(...ps) - Math.min(...ps) >= 0.18;
    if (ok) { box++; q += 6; } else q++;
  }
  out.box = box;
  // 3/4: the pelvis's low points
  const hy = fr.map((f) => f.pos.hips.y);
  const half = Math.max(5, Math.round((1.5 * (out.stepMs || 700)) / DT));
  const lows: number[] = [];
  const s0 = land.length ? Math.max(0, land[0].i - half) : 0, s1 = land.length ? Math.min(n, land[land.length - 1].i + half) : n;
  for (let i = Math.max(s0, 1); i < s1; i++) {
    const a = Math.max(0, i - half), z = Math.min(n, i + half);
    const win = hy.slice(a, z + 1);
    if (hy[i] > Math.min(...win) + 1e-9) continue;
    if (Math.max(...hy.slice(a, i + 1)) - hy[i] >= 0.02 && Math.max(...hy.slice(i, z + 1)) - hy[i] >= 0.02 && (!lows.length || i - lows[lows.length - 1] > 3)) lows.push(i);
  }
  const lg = lows.slice(1).map((x, q) => (x - lows[q]) * DT);
  out.barRatio = lows.length >= 2 && out.stepMs ? r2(med(lg) / out.stepMs) : 0;
  // rise and fall: the pelvis's range per bar of three steps
  const rng: number[] = [];
  for (let q = 0; q + 3 < land.length; q += 3) { const seg = hy.slice(land[q].i, land[q + 3].i + 1); rng.push(Math.max(...seg) - Math.min(...seg)); }
  out.riseCm = r1(med(rng) * 100);
  // the frame
  let frame = 0;
  const eyeD: number[] = [], elb: number[] = [];
  const lp: Vector3[] = [], rp: Vector3[] = [];
  const inF: boolean[] = [];
  for (const f of fr) {
    const L = handPoint(f, 'l', PALM_PT), R = handPoint(f, 'r', PALM_PT);
    const lc = toChest(f, L), rc = toChest(f, R), slc = toChest(f, f.pos.l_shoulder);
    const inFrame = L.y - f.pos.l_shoulder.y >= 0.08 && lc.x - slc.x >= 0.15 && rc.z >= 0.18 && Math.abs(rc.y) <= 0.2;
    inF.push(inFrame);
    if (!inFrame) continue;
    frame += DT;
    eyeD.push(L.y - eyeOf(f).y);
    for (const s of ['l', 'r'] as const) elb.push(f.pos[`${s}_elbow`].y - f.pos[`${s}_shoulder`].y);
    // (the wobble: away from the frame's taking up and letting go, 300 ms either side)
    const i = inF.length - 1, M = Math.round(300 / DT);
    let held = i >= M;
    for (let q = i - M; held && q < i; q++) held = inF[q];
    if (held) { lp.push(lc); rp.push(rc); }
  }
  // (and the last 300 ms before it lets go)
  const cut = Math.round(300 / DT);
  lp.splice(Math.max(0, lp.length - cut)); rp.splice(Math.max(0, rp.length - cut));
  out.frameMs = frame;
  out.lhEyeCm = r1(med(eyeD) * 100);
  out.elbowCm = r1(med(elb) * 100);
  const rms = (ps: Vector3[]) => { if (!ps.length) return NaN; const m = ps.reduce((a, b) => a.add(b), V(0, 0, 0)).multiplyScalar(1 / ps.length); return Math.sqrt(ps.reduce((a, b) => a + b.distanceToSquared(m), 0) / ps.length); };
  out.wobbleCm = r1(Math.max(rms(lp), rms(rp)) * 100);
  // turning and travel
  let tt = 0;
  const W = Math.round(1000 / DT);
  for (let i = W; i <= n; i += W) tt += Math.abs(hd[i] - hd[i - W]);
  out.turnDeg = Math.round(tt);
  out.netTurn = Math.round(hd[n] - hd[0]);
  let path = 0;
  for (let i = 5; i <= n; i += 5) path += Math.hypot(fr[i].pos.hips.x - fr[i - 5].pos.hips.x, fr[i].pos.hips.z - fr[i - 5].pos.hips.z);
  out.travelM = r2(path);
  void ground;
  return out;
}

const isMain = process.argv[1]?.endsWith('waltz-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (WaltzMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = waltzMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a waltz / macarena prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { smoothDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), smoothDetail ? `\n   ${smoothDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
