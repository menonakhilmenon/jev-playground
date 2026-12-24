// Juggling / yoga / jacket metrics (docs/jugyoga.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/jugyoga-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind comes from jugyoga.ts jyOf(prompt). Sampled pose, 10 ms; measured on the posed body and the
// clip's held props (a before run has no balls / jacket: those read '-'):
//   juggle:
//     miss:    the ball's centre against its seat on the palm (ON_PALM: r + 1.2 cm out of the palm's middle) at every
//              catch and throw (clip.jugyoga events; cm, max) — a ball caught exactly at the hand reads ~0
//     rate:    throws per second over the cascade (both hands; first to last throw), perHand = rate / 2
//     apex:    the flights' peaks above the head's top (cm, median; the head top = the head joint + 20 cm, rest pose)
//     drops:   balls that ever go under 0.5 m or end the clip off a hand (count)
//     gaze:    the head's pitch up against the chest at the flights' peaks (deg, median; + = up)
//   tree (the frames with one ankle >= 25 cm off the floor):
//     thigh:   the raised sole's centre to the standing thigh's surface (hip -> knee segment, r 6.5 cm; cm, median)
//     turnout: the raised thigh's direction (hip -> knee) in the floor plane from the torso's (chest's) forward toward its side (deg)
//     stand:   the standing knee's straightness (the hip-knee-ankle angle, 180 = straight; deg, median)
//     upMs:    time on one leg (ms); overhead: time with both wrists over the head's top (ms)
//   warrior (the frames with the pelvis within 3 cm of its lowest, the feet >= 0.9 m apart):
//     knee:    the front (more bent) knee's hip-knee-ankle angle (deg, median); overAnkle: the front knee's horizontal
//              offset from its ankle (cm)
//     arms:    each arm's shoulder -> wrist line from horizontal (deg, the worse side), and the two lines' angle from
//              one straight line (deg); stance: the ankles' distance (m); turn: the front foot's yaw from forward (deg)
//   jacket:
//     sleeve:  once both sleeves are on (clip.jugyoga phases 'on'), each sleeve's points against the arm's shoulder /
//              elbow / wrist (cm, max over the samples) and its segments against the bones (deg, max)
//     phases:  the phases staged (count)
//   tier1:  the judge's hard checks (pass, else the failing names); smooth: the smoothness check (pass / fail)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint } from '../src/humanoid/groom.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { JUGGLE, jyOf } from '../src/humanoid/jugyoga.js';
import { ballAt } from '../src/humanoid/props.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface JyMetrics {
  kind: string; durS: number;
  miss: number; rate: number; perHand: number; apex: number; drops: number; balls: number; gaze: number;
  thigh: number; turnout: number; stand: number; upMs: number; overheadMs: number;
  knee: number; overAnkle: number; armTilt: number; armLine: number; stance: number; turn: number;
  sleeveCm: number; sleeveDeg: number; phases: number;
  tier1: string; smooth: string; smoothDetail: string;
}

const DT = 10;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const deg = (r: number) => (r * 180) / Math.PI;
const kneeAng = (f: FkResult, s: 'l' | 'r') => deg(f.pos[`${s}_hip`].clone().sub(f.pos[`${s}_knee`]).angleTo(f.pos[`${s}_ankle`].clone().sub(f.pos[`${s}_knee`])));
/** A point's distance to the segment a -> b. */
const segDist = (p: Vector3, a: Vector3, b: Vector3) => { const ab = b.clone().sub(a); const u = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq())); return p.distanceTo(a.clone().addScaledVector(ab, u)); };
type Win = { kind: string; t0: number; t1: number; throws?: [number, string, number][]; catches?: [number, string, number][]; apex?: number[]; headTop?: number; phases?: Record<string, [number, number]> };
type Held = { object: string; side: 'l' | 'r'; ball?: { r: number; path: number[][] }; jacket?: { path: number[][] } };

export function jyMetrics(clip: HumanoidClip, decision: SequenceDecision): JyMetrics | undefined {
  const spec = jyOf(decision.prompt);
  if (!spec) return undefined;
  const n = Math.floor(clip.durationMs / DT);
  const fr: { t: number; f: FkResult }[] = [];
  for (let i = 0; i <= n; i++) { const sm = sampleClip(clip, i * DT); fr.push({ t: i * DT, f: fkFull(sm.joints, sm.root) }); }
  const fAt = (t: number) => { const sm = sampleClip(clip, t); return fkFull(sm.joints, sm.root); };
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const sm = res.find((r) => r.name === 'smoothness');
  const out: JyMetrics = {
    kind: spec.kind, durS: Math.round(clip.durationMs / 100) / 10,
    miss: NaN, rate: NaN, perHand: NaN, apex: NaN, drops: NaN, balls: 0, gaze: NaN,
    thigh: NaN, turnout: NaN, stand: NaN, upMs: NaN, overheadMs: NaN,
    knee: NaN, overAnkle: NaN, armTilt: NaN, armLine: NaN, stance: NaN, turn: NaN,
    sleeveCm: NaN, sleeveDeg: NaN, phases: 0,
    tier1: fails.length ? fails.join('+') : 'pass', smooth: !sm ? '-' : sm.pass ? 'pass' : 'fail', smoothDetail: sm && !sm.pass ? sm.detail.slice(0, 300) : '',
  };
  const win = ((clip as { jugyoga?: Win[] }).jugyoga ?? [])[0];
  const held = ((clip as { held?: Held[] }).held ?? []) as Held[];
  const fw = (f: FkResult) => V(0, 0, 1).applyQuaternion(f.rot.hips).setY(0).normalize();
  const headUp = (f: FkResult) => {
    const ax = V(1, 0, 0).applyQuaternion(f.rot.chest);
    const hf = V(0, 0, 1).applyQuaternion(f.rot.head), cf = V(0, 0, 1).applyQuaternion(f.rot.chest);
    const a = deg(Math.atan2(hf.clone().cross(cf).dot(ax), hf.dot(cf)));
    return a;
  };
  if (spec.kind === 'juggle') {
    const balls = held.filter((h) => h.object === 'ball' && h.ball);
    out.balls = balls.length;
    if (!balls.length || !win?.throws) return out;
    const seat = (f: FkResult, s: 'l' | 'r') => handPoint(f, s, [JUGGLE.r + 0.012, 0.072, 0.008]);
    let miss = 0;
    for (const [t, h, b] of [...win.throws, ...win.catches!]) {
      const p = ballAt(balls[b].ball!, t);
      miss = Math.max(miss, p.distanceTo(seat(fAt(t), h as 'l' | 'r')));
    }
    out.miss = r1(miss * 100);
    const th = win.throws.map((x) => x[0]);
    out.rate = r2((th.length - 1) / ((th[th.length - 1] - th[0]) / 1000));
    out.perHand = r2(out.rate / 2);
    out.apex = r1(med((win.apex ?? []).map((a) => a - (win.headTop ?? 0))) * 100);
    let drops = 0;
    for (const b of balls) {
      const ys = b.ball!.path.map((q) => q[2]);
      const end = ballAt(b.ball!, clip.durationMs);
      const fe = fAt(clip.durationMs);
      const nearHand = Math.min(handPoint(fe, 'l', [0, 0.06, 0]).distanceTo(end), handPoint(fe, 'r', [0, 0.06, 0]).distanceTo(end));
      if (Math.min(...ys) < 0.5 || nearHand > 0.12) drops++;
    }
    out.drops = drops;
    // the gaze at the peaks: the head's pitch up against the chest midway through each flight
    const g: number[] = [];
    for (let i = 0; i < win.throws.length; i++) { const c = win.catches![i]; g.push(headUp(fAt((win.throws[i][0] + c[0]) / 2))); }
    out.gaze = r1(med(g));
  } else if (spec.kind === 'tree') {
    const up = fr.filter((r) => Math.abs(r.f.pos.l_ankle.y - r.f.pos.r_ankle.y) >= 0.25);
    out.upMs = up.length * DT;
    out.overheadMs = fr.filter((r) => Math.min(r.f.pos.l_wrist.y, r.f.pos.r_wrist.y) > r.f.pos.head.y + 0.2).length * DT;
    if (!up.length) return out;
    const th: number[] = [], to: number[] = [], st: number[] = [];
    for (const { f } of up) {
      const ru: 'l' | 'r' = f.pos.l_ankle.y > f.pos.r_ankle.y ? 'l' : 'r', sd: 'l' | 'r' = ru === 'l' ? 'r' : 'l';
      const sole = V(0, -0.08, 0.05).applyQuaternion(f.rot[`${ru}_ankle`]).add(f.pos[`${ru}_ankle`]);
      th.push(segDist(sole, f.pos[`${sd}_hip`], f.pos[`${sd}_knee`]) - 0.065);
      const thigh = f.pos[`${ru}_knee`].clone().sub(f.pos[`${ru}_hip`]).setY(0);
      // (from the torso's facing: the chest's forward; the pelvis may open a little toward the raised knee)
      const F = V(0, 0, 1).applyQuaternion(f.rot.chest).setY(0).normalize(), side = V(ru === 'l' ? 1 : -1, 0, 0).applyQuaternion(f.rot.chest).setY(0).normalize();
      to.push(deg(Math.atan2(thigh.dot(side), thigh.dot(F))));
      st.push(kneeAng(f, sd));
    }
    out.thigh = r1(med(th) * 100); out.turnout = r1(med(to)); out.stand = r1(med(st));
  } else if (spec.kind === 'warrior') {
    const wide = fr.filter((r) => r.f.pos.l_ankle.distanceTo(r.f.pos.r_ankle) >= 0.9);
    if (!wide.length) {
      out.stance = r2(Math.max(...fr.map((r) => r.f.pos.l_ankle.distanceTo(r.f.pos.r_ankle))));
      out.knee = r1(Math.min(...fr.map((r) => Math.min(kneeAng(r.f, 'l'), kneeAng(r.f, 'r')))));
      return out;
    }
    const lo = Math.min(...wide.map((r) => r.f.pos.hips.y));
    const H = wide.filter((r) => r.f.pos.hips.y <= lo + 0.03);
    const kn: number[] = [], oa: number[] = [], tilt: number[] = [], line: number[] = [], stc: number[] = [], tu: number[] = [];
    for (const { f } of H) {
      const s: 'l' | 'r' = kneeAng(f, 'l') < kneeAng(f, 'r') ? 'l' : 'r';
      kn.push(kneeAng(f, s));
      oa.push(Math.hypot(f.pos[`${s}_knee`].x - f.pos[`${s}_ankle`].x, f.pos[`${s}_knee`].z - f.pos[`${s}_ankle`].z));
      const la = f.pos.l_wrist.clone().sub(f.pos.l_shoulder), ra = f.pos.r_wrist.clone().sub(f.pos.r_shoulder);
      tilt.push(Math.max(Math.abs(deg(Math.asin(la.y / la.length()))), Math.abs(deg(Math.asin(ra.y / ra.length())))));
      line.push(180 - deg(la.angleTo(ra)));
      stc.push(f.pos.l_ankle.distanceTo(f.pos.r_ankle));
      const toe = V(0, 0, 1).applyQuaternion(f.rot[`${s}_ankle`]).setY(0).normalize();
      tu.push(deg(toe.angleTo(fw(f))));
    }
    out.knee = r1(med(kn)); out.overAnkle = r1(med(oa) * 100); out.armTilt = r1(med(tilt)); out.armLine = r1(med(line)); out.stance = r2(med(stc)); out.turn = r1(med(tu));
  } else {
    const jk = held.find((h) => h.object === 'jacket' && h.jacket);
    out.phases = Object.keys(win?.phases ?? {}).length;
    if (!jk || !win?.phases?.on) return out;
    // the sleeves' points: the last 6 points of a sample (l: shoulder, elbow, cuff; r: the same)
    const rows = jk.jacket!.path.filter((r) => r[0] >= win.phases!.on[0] && r[0] <= win.phases!.on[1]);
    let cm = 0, dg = 0;
    for (const row of rows) {
      const f = fAt(row[0]);
      const pts = (k: number) => V(row[row.length - 18 + 3 * k], row[row.length - 17 + 3 * k], row[row.length - 16 + 3 * k]);
      for (const [q, s] of [[0, 'l'], [3, 'r']] as const) {
        const A = pts(q), B = pts(q + 1), Cc = pts(q + 2);
        const S = f.pos[`${s}_shoulder`], E = f.pos[`${s}_elbow`], W = f.pos[`${s}_wrist`];
        cm = Math.max(cm, A.distanceTo(S), B.distanceTo(E), segDist(Cc, E, W.clone().addScaledVector(W.clone().sub(E).normalize(), 0.03)));
        dg = Math.max(dg, deg(B.clone().sub(A).angleTo(E.clone().sub(S))), deg(Cc.clone().sub(B).angleTo(W.clone().sub(E))));
      }
    }
    out.sleeveCm = r1(cm * 100); out.sleeveDeg = r1(dg);
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('jugyoga-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (JyMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = jyMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a juggling / yoga / jacket prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { smoothDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([k, v]) => !(typeof v === 'number' && Number.isNaN(v)) && !(k === 'balls' && v === 0) && !(k === 'phases' && v === 0)));
    console.log(file.split('/').pop(), JSON.stringify(keep), smoothDetail ? `\n   ${smoothDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
