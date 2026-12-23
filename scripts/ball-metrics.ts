// Ball-play metrics (docs/ball.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/ball-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir> (a quick check of the same decisions; the after numbers are fresh UI runs).
// Per clip (20 ms samples of the played clip, sampleClip; the ball from clip.held 'ball', props.ts ballAt):
//   ball:   the ball drawn (its type), '-' = none
//   hold:   hand-to-ball contact error while held (cm, median / p90): | palm centre to the ball's centre - r | of each
//           hand the run says is on the ball (clip.ball contacts)
//   catch:  the hands' midpoint at the catch vs the predicted point of contact (cm) (catch / bounce)
//   gaze:   the head's forward direction vs the direction from the eyes to the ball (deg, median) while tracking it
//           (catch: its flight; kick: the approach to just after the contact; dribble / bounce: the whole clip; shoot:
//           to the rim up to the release)
//   down:   seconds the gaze is pitched more than 35 deg down (a head-down hold)
//   bounce: floor bounces of the ball's path (y at r, falling then rising) and their rate (/s) over the bounces' span
//   floor:  ball-floor matching: the path's bounces vs the run's planned bounces (max time offset ms), and the deepest
//           the ball goes under the floor (cm)
//   kick:   the kicking foot's instep (ankle frame [0, -0.015, 0.1]) to the ball's surface at its closest (cm) and how
//           long it is within 3 cm (ms); the ball's speed after (m/s)
//   arc:    the release (dribble excluded): launch angle (deg), speed (m/s); shoot: the miss at the rim (cm, the ball's
//           centre to the rim's centre where it falls through the rim's height)
//   reach:  catch: the furthest the hands' midpoint gets in front of the chest (cm) and how long the palms are within
//           30 cm of each other in front of the body (s)
//   tier1:  the judge's hard checks (pass, else the failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { ballAt, type HeldLike } from '../src/humanoid/props.js';
import { PALM_PT, handPoint } from '../src/humanoid/groom.js';
import { HOOP, ballOf, throwsBall, type ClipBall } from '../src/humanoid/ball.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface BallMetrics { kind: string; durS: number; ball: string; hold: string; catchErr: number; gaze: number; down: number; bounces: number; rate: number; floor: string; kick: string; arc: string; reach: string; tier1: string }

const DT = 20;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => Math.round(x * 100) / 100;
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const eyeOf = (f: FkResult) => V(0, 0.1, 0.06).applyQuaternion(f.rot.head).add(f.pos.head);
const fwdOf = (f: FkResult) => V(0, 0, 1).applyQuaternion(f.rot.head).normalize();

export function ballMetrics(clip: HumanoidClip, decision: SequenceDecision): BallMetrics {
  const spec = ballOf(decision.prompt);
  const kind = spec?.kind ?? (throwsBall(decision.prompt) ? 'throw' : '?');
  const held = ((clip as { held?: HeldLike[] }).held ?? []).find((h) => h.object === 'ball' && h.ball);
  const win = ((clip as { ball?: ClipBall[] }).ball ?? [])[0];
  const r = held?.ball?.r ?? 0.1;
  const n = Math.floor(clip.durationMs / DT);
  const frames: { t: number; f: FkResult; c?: Vector3 }[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i * DT;
    const s = sampleClip(clip, t);
    frames.push({ t, f: fkFull(s.joints, s.root), ...(held?.ball ? { c: ballAt(held.ball, t) } : {}) });
  }
  // hold error
  const hold: number[] = [];
  if (win && held) for (const fr of frames) {
    const c = win.contacts.find(([a, b, w]) => fr.t >= a && fr.t <= b && !w.endsWith('foot'));
    if (!c || !fr.c) continue;
    for (const s of c[2] === 'both' ? (['l', 'r'] as const) : [c[2] as 'l' | 'r']) hold.push(Math.abs(handPoint(fr.f, s, PALM_PT).distanceTo(fr.c) - r) * 100);
  }
  // catch at the predicted point
  let catchErr = NaN;
  const ce = win?.events.catch;
  if (ce) {
    const fr = frames.reduce((a, b) => (Math.abs(b.t - ce.t) < Math.abs(a.t - ce.t) ? b : a));
    const mid = handPoint(fr.f, 'l', PALM_PT).add(handPoint(fr.f, 'r', PALM_PT)).multiplyScalar(0.5);
    catchErr = mid.distanceTo(V(...ce.at)) * 100;
  }
  // gaze
  const gz: number[] = [];
  let down = 0;
  const rel = win?.events.release ?? Infinity;
  const hoopSeat = ((clip as { seats?: { kind: string; x: number; z: number; h: number }[] }).seats ?? []).find((s) => s.kind === 'hoop');
  for (const fr of frames) {
    const e = eyeOf(fr.f), fw = fwdOf(fr.f);
    if (Math.asin(Math.max(-1, Math.min(1, fw.y))) < -35 * (Math.PI / 180)) down += DT / 1000;
    if (!fr.c || !held) continue;
    let tgt: Vector3 | undefined;
    if (kind === 'catch' && fr.t >= held.t0 && ce && fr.t <= ce.t) tgt = fr.c;
    else if (kind === 'kick' && win?.events.kick !== undefined && fr.t <= win.events.kick + 300) tgt = fr.c;
    else if (kind === 'dribble' || kind === 'bounce') tgt = fr.c;
    else if (kind === 'shoot' && hoopSeat && fr.t <= rel) tgt = V(hoopSeat.x, hoopSeat.h, hoopSeat.z);
    if (!tgt) continue;
    gz.push(fw.angleTo(tgt.clone().sub(e)) / (Math.PI / 180));
  }
  // bounces of the path
  let bounces = 0, rate = 0, floor = '-';
  if (held?.ball) {
    const p = held.ball.path;
    const bt: number[] = [];
    let minY = Infinity;
    for (let i = 1; i + 1 < p.length; i++) {
      minY = Math.min(minY, p[i][2] - r);
      if (p[i][2] - r < 0.012 && p[i][2] <= p[i - 1][2] && p[i][2] < p[i + 1][2]) bt.push(p[i][0]);
    }
    const inClip = bt.filter((t) => t <= clip.durationMs);
    bounces = inClip.length;
    rate = inClip.length > 1 ? r2((inClip.length - 1) / ((inClip[inClip.length - 1] - inClip[0]) / 1000)) : 0;
    const plan = (win?.bounces ?? []).filter((t) => t <= clip.durationMs);
    const off = plan.length ? Math.max(...plan.map((t) => Math.min(...inClip.map((x) => Math.abs(x - t)), 9999))) : 0;
    floor = `${inClip.length}/${plan.length} ${Math.round(off)}ms ${r1(Math.min(0, minY) * 100)}cm`;
  }
  // kick contact
  let kick = '-';
  if (kind === 'kick' && held?.ball && win?.events.kick !== undefined) {
    const s = spec!.side;
    let best = Infinity, near = 0;
    for (let t = win.events.kick - 200; t <= win.events.kick + 200; t += 5) {
      const sm = sampleClip(clip, t);
      const f = fkFull(sm.joints, sm.root);
      const inst = V(0, -0.015, 0.1).applyQuaternion(f.rot[`${s}_ankle`]).add(f.pos[`${s}_ankle`]);
      const d = inst.distanceTo(ballAt(held.ball, t)) - r;
      best = Math.min(best, Math.abs(d));
      if (Math.abs(d) < 0.03) near += 5;
    }
    const k = win.events.kick;
    const v = ballAt(held.ball, k + 100).distanceTo(ballAt(held.ball, k + 50)) / 0.05;
    kick = `${r1(best * 100)}cm ${near}ms ${r1(v)}m/s`;
  }
  // release arc
  let arc = '-';
  if (held?.ball && Number.isFinite(rel) && kind !== 'dribble' && kind !== 'bounce') {
    const a = ballAt(held.ball, rel + 17), b = ballAt(held.ball, rel + 50);
    const v = b.clone().sub(a).divideScalar(0.033);
    const ang = Math.atan2(v.y, Math.hypot(v.x, v.z)) / (Math.PI / 180);
    arc = `${Math.round(ang)}deg ${r1(v.length())}m/s`;
    if (kind === 'shoot' && hoopSeat) {
      let miss = NaN;
      const p = held.ball.path;
      for (let i = 1; i < p.length; i++) if (p[i][0] > rel && p[i - 1][2] >= HOOP.rim && p[i][2] < HOOP.rim) { const u = (p[i - 1][2] - HOOP.rim) / (p[i - 1][2] - p[i][2]); const x = p[i - 1][1] + (p[i][1] - p[i - 1][1]) * u, z = p[i - 1][3] + (p[i][3] - p[i - 1][3]) * u; miss = Math.hypot(x - hoopSeat.x, z - hoopSeat.z) * 100; break; }
      arc += ` miss ${r1(miss)}cm`;
    }
  }
  // reach (catch)
  let reach = '-';
  if (kind === 'catch') {
    let far = -Infinity, together = 0;
    for (const fr of frames) {
      const l = handPoint(fr.f, 'l', PALM_PT), rr = handPoint(fr.f, 'r', PALM_PT);
      const mid = l.clone().add(rr).multiplyScalar(0.5);
      const fw = V(0, 0, 1).applyQuaternion(fr.f.rot.chest);
      const ahead = mid.clone().sub(fr.f.pos.chest).dot(fw);
      far = Math.max(far, ahead);
      if (l.distanceTo(rr) < 0.3 && ahead > 0.2) together += DT / 1000;
    }
    reach = `${Math.round(far * 100)}cm ${r1(together)}s`;
  }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((x) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name) && !x.pass).map((x) => x.name);
  return {
    kind, durS: r2(clip.durationMs / 1000), ball: held?.ball?.type ?? '-', hold: hold.length ? `${r1(med(hold))}/${r1(pct(hold, 0.9))}` : '-', catchErr: r1(catchErr), gaze: r1(med(gz)), down: r2(down),
    bounces, rate, floor, kick, arc, reach, tier1: fails.length ? fails.join('+') : 'pass',
  };
}

const isMain = process.argv[1]?.endsWith('ball-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a) => a.endsWith('.json') && a !== jsonOut);
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, BallMetrics> = {};
  const cols: (keyof BallMetrics)[] = ['kind', 'durS', 'ball', 'hold', 'catchErr', 'gaze', 'down', 'bounces', 'rate', 'floor', 'kick', 'arc', 'reach', 'tier1'];
  const w = (c: string) => (c === 'floor' || c === 'kick' || c === 'arc' ? 22 : c === 'reach' ? 11 : 8);
  console.log(['run'.padEnd(28), ...cols.map((c) => String(c).padStart(w(c)))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    const decision = run.decision;
    let clip = run.clip;
    if (compile) { clip = compile(decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = ballMetrics(clip, decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.padEnd(28), ...cols.map((c) => String(m[c]).padStart(w(c)))].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
