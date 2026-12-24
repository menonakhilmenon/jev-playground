// Stick and ball sport metrics (docs/sport.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/sport-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>.
// Per clip (8 ms samples of the played clip, sampleClip; the stroke from clip.swing when staged):
//   prop:    the props drawn (stick / puck / volleyball / cricket ball / net / pitch / goal / skates), '-' = none
//   slapshot:
//     wind:  the blade's highest point in the wind-up (m) against the shoulders' height there (+ = above)
//     ice:   the blade's lowest point before contact (cm above the ice) and how far behind the puck it was then (cm)
//     vStick: the blade's speed at contact (m/s; peak in the stroke)
//     puck:  the puck's speed off the blade (m/s) and whether it ends in the goal's mouth
//     wt:    the weight shift: the pelvis over the back skate at the top (cm from the feet's middle toward the back), then over the front one after contact (+ toward the target)
//     fol:   the follow-through's blade height (m) and the shaft's heading off the target line (deg)
//     grip:  the bottom hand on the shaft (cm, median / p90)
//   spike:
//     appr:  the approach: steps before the take-off (each foot's strides) and the body's peak speed (m/s)
//     jump:  the jump height (cm: the lower ankle's rise over standing at the apex) and the air time (ms)
//     cont:  the contact height (m: the palm) against the standing reach (m: the palm overhead on the rest pose) and the jump's apex share (contact time - take-off) / air time
//     vHand: the hitting hand's speed at contact (m/s)
//     ball:  the ball's speed off the hand (m/s), its angle (deg, - = down), its clearance over the net's tape (cm), the net
//            ahead of the hand at contact / the body's closest approach to the net over the clip (m)
//     arms:  the bow: the hitting elbow above the shoulder (cm) and the hand behind the head (cm) at its deepest; the other hand above the head (cm)
//     land:  both feet down (ms apart) and the knees' flex (deg) after the landing
//   cricket:
//     run:   the run-up's strides and its peak speed (m/s)
//     bound: the bound's rise (cm: the pelvis) and its length (m)
//     side:  the pelvis's and the shoulders' turn from square at the back foot's landing (deg; 90 = side-on)
//     elbow: the bowling elbow's largest bend (deg) from the arm horizontal behind to the release
//     rel:   the release: the hand's height (m), the upper arm off vertical (deg), the hand's speed (m/s)
//     ball:  the ball's speed (m/s), where it bounces (m short of the far stumps), its height at the stumps (m)
//     fol:   the bowling hand across the body after the release (cm past the midline) and the run-on (m)
//   tier1:   the judge's hard checks (pass, else the failing names); soft: smoothness / foot_sliding / feet_grounded / balance (failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { SPORT_PROPS, SWING_HAND, ballAt, type HeldLike } from '../src/humanoid/props.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { bladeOf } from '../src/humanoid/sport.js';
import { swingOf } from '../src/humanoid/swing.js';
import type { ClipSwingStroke } from '../src/humanoid/compile.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface SportMetrics { kind: string; durS: number; prop: string; a: string; b: string; c: string; d: string; e: string; f: string; g: string; tier1: string; soft: string }

const DT = 8;
const DEG = Math.PI / 180;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const yawOf = (f: FkResult, j: 'hips' | 'chest') => { const v = V(0, 0, 1).applyQuaternion(f.rot[j]); return Math.atan2(v.x, v.z) / DEG; };
const ang = (a: Vector3, b: Vector3) => a.angleTo(b) / DEG;

export function sportMetrics(clip: HumanoidClip, decision: SequenceDecision): SportMetrics {
  const spec = swingOf(decision.prompt);
  const win = ((clip as { swing?: ClipSwingStroke[] }).swing ?? [])[0];
  const kind = win?.kind ?? (spec?.kind && ['slapshot', 'spike', 'cricket'].includes(spec.kind) ? spec.kind : '?');
  const side: 'l' | 'r' = win?.side ?? spec?.side ?? 'r';
  const nd: 'l' | 'r' = side === 'l' ? 'r' : 'l';
  const held = (clip as { held?: HeldLike[] }).held ?? [];
  const seats = (clip as { seats?: { kind: string; x: number; z: number; yaw: number }[] }).seats ?? [];
  const props = [...held.map((h) => (h.object === 'ball' ? h.ball?.type ?? 'ball' : h.object)), ...seats.map((s) => s.kind)];
  const frames: { t: number; f: FkResult }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const s = sampleClip(clip, t); frames.push({ t, f: fkFull(s.joints, s.root) }); }
  const at = (t: number) => frames[Math.max(0, Math.min(frames.length - 1, Math.round(t / DT)))];
  const wristV = (s: 'l' | 'r', t: number) => at(t + DT).f.pos[`${s}_wrist`].distanceTo(at(t - DT).f.pos[`${s}_wrist`]) / ((2 * DT) / 1000);
  const ballH = held.find((h) => h.object === 'ball' && h.ball);
  const st = win?.strokes[0];
  const rest = frames[0].f;
  const standAnkle = Math.min(rest.pos.l_ankle.y, rest.pos.r_ankle.y);
  let a = '-', b = '-', c = '-', d = '-', e = '-', f = '-', g = '-';
  if (kind === 'slapshot' && st) {
    const top = nd;
    const blade = (t: number) => bladeOf(at(t).f, top);
    // the wind-up: the blade's highest point before the downswing
    let hi = { y: -1, t: 0 };
    for (const fr of frames) if (fr.t < st.t0 + 60 && fr.t > st.t0 - 1600) { const B = bladeOf(fr.f, top); const y = Math.max(B.heel.y, B.mid.y); if (y > hi.y) hi = { y, t: fr.t }; }
    const shY = (at(hi.t).f.pos.l_shoulder.y + at(hi.t).f.pos.r_shoulder.y) / 2;
    a = `${r2(hi.y)}m ${hi.y >= shY ? '+' : ''}${Math.round((hi.y - shY) * 100)}cm`;
    const puck = ballH ? ballAt(ballH.ball!, st.t) : undefined;
    // the ice contact: the blade's lowest point in the downswing before contact
    let lo = { y: 9, t: 0 };
    for (const fr of frames) if (fr.t >= st.t0 && fr.t <= st.t + 8) { const B = bladeOf(fr.f, top); const y = Math.min(B.heel.y, B.mid.y) - SWING_HAND.stick.blade.h * 0; if (y < lo.y) lo = { y, t: fr.t }; }
    const Bl = blade(lo.t);
    const tgt = V(side === 'r' ? 1 : -1, 0, 0);
    const behind = puck ? Bl.mid.clone().sub(puck).dot(tgt) * 100 : NaN;
    b = `${Math.round(lo.y * 100)}cm ${Math.round(behind)}cm@${lo.t - st.t}ms`;
    const vb = (t: number) => blade(t + DT).mid.distanceTo(blade(t - DT).mid) / ((2 * DT) / 1000);
    let pk = 0; for (const fr of frames) if (fr.t >= st.t0 && fr.t <= st.t1) pk = Math.max(pk, vb(fr.t));
    c = `${r1(vb(st.t))}/${r1(pk)}`;
    if (ballH) {
      const p0 = ballAt(ballH.ball!, st.t + 20), p1 = ballAt(ballH.ball!, st.t + 120);
      const end = ballAt(ballH.ball!, clip.durationMs);
      const goal = seats.find((s) => s.kind === 'hockey_goal');
      const inGoal = goal ? Math.abs(end.z - goal.z) < SPORT_PROPS.goal.w / 2 && end.y < SPORT_PROPS.goal.h && Math.abs(end.x - goal.x) < 1.2 : false;
      d = `${r1(p1.distanceTo(p0) / 0.1)}m/s ${inGoal ? 'goal' : 'miss'}`;
    }
    const mid = (t: number) => at(t).f.pos.l_ankle.clone().add(at(t).f.pos.r_ankle).multiplyScalar(0.5);
    const shift = (t: number) => at(t).f.pos.hips.clone().sub(mid(t)).dot(tgt) * 100;
    e = `${Math.round(shift(hi.t))}/${Math.round(shift(st.t + 150))}cm`;
    const Bf = blade(st.t1);
    // (the shaft's heading on the ice against the line to the target)
    const hd = Math.atan2(Bf.d.z, Bf.d.x * tgt.x) / DEG;
    f = `${r2(Bf.mid.y)}m ${Math.round(Math.abs(hd))}deg`;
    // the bottom hand on the shaft
    const er: number[] = [];
    for (const fr of frames) { const gr = win.implement?.grips.find(([x, y]) => fr.t >= x && fr.t <= y); if (!gr) continue; const B = bladeOf(fr.f, top); er.push(handPoint(fr.f, side, SWING_HAND.stick.grip).distanceTo(B.grip.clone().addScaledVector(B.d, gr[2])) * 100); }
    g = er.length ? `${r1(med(er))}/${r1(pct(er, 0.9))}cm` : '-';
  } else if (kind === 'spike' && st) {
    const air = (win.air ?? []).filter(([x, y]) => y - x > 400).sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]))[0];
    const tk = air?.[0] ?? st.t - 300, tl = air?.[1] ?? st.t + 300;
    // the approach: foot strides before the take-off, the root's peak speed
    const steps = (win.air ?? []).filter(([x, y]) => y <= tk + 10 && y - x < 400).length;
    let vmax = 0; for (const fr of frames) if (fr.t > 200 && fr.t < tk) { const p = at(fr.t + DT).f.pos.hips, q = at(fr.t - DT).f.pos.hips; vmax = Math.max(vmax, Math.hypot(p.x - q.x, p.z - q.z) / ((2 * DT) / 1000)); }
    a = `${steps}st ${r1(vmax)}m/s`;
    let top = 0; for (const fr of frames) if (fr.t > tk && fr.t < tl) top = Math.max(top, Math.min(fr.f.pos.l_ankle.y, fr.f.pos.r_ankle.y) - standAnkle);
    b = `${Math.round(top * 100)}cm ${Math.round(tl - tk)}ms`;
    // the standing reach: the palm with the arm straight up on the rest pose (the shoulder + the arm's length)
    const sh = rest.pos[`${side}_shoulder`], arm = sh.distanceTo(rest.pos[`${side}_elbow`]) + rest.pos[`${side}_elbow`].distanceTo(rest.pos[`${side}_wrist`]) + 0.07;
    const reach = sh.y + arm;
    const cg = at(st.t).f;
    const hc = handPoint(cg, side, PALM_PT);
    c = `${r2(hc.y)}/${r2(reach)}m ${r2((st.t - tk) / (tl - tk))}`;
    d = `${r1(wristV(side, st.t))}`;
    if (ballH) {
      const p0 = ballAt(ballH.ball!, st.t + 16), p1 = ballAt(ballH.ball!, st.t + 66);
      const v = p1.clone().sub(p0).divideScalar(0.05);
      const net = seats.find((s) => s.kind === 'volleyball_net');
      let clr = NaN;
      if (net) for (let t = st.t; t < st.t + 600; t += 4) { const p = ballAt(ballH.ball!, t), q = ballAt(ballH.ball!, t + 4); if ((p.z - net.z) * (q.z - net.z) <= 0) { clr = (p.y - SPORT_PROPS.net.top) * 100; break; } }
      // (how far the hand is short of the net at contact; the body's closest approach to it over the clip, m: - = through it)
      const dn = net ? r2(net.z - hc.z) : NaN;
      let near = 9;
      if (net) for (const fr of frames) for (const p of Object.values(fr.f.pos)) near = Math.min(near, net.z - p.z);
      e = `${r1(v.length())}m/s ${Math.round(Math.atan2(v.y, Math.hypot(v.x, v.z)) / DEG)}deg ${Math.round(clr)}cm net${dn}/${r2(near)}m`;
    }
    // the bow: the hitting elbow over the shoulder, the hand behind the head; the other hand over the head
    let bow = { e: -9, h: -9, o: -9 };
    for (const fr of frames) if (fr.t > tk && fr.t < st.t) {
      const F = fr.f;
      const fwd = V(0, 0, 1).applyQuaternion(F.rot.chest);
      const eh = (F.pos[`${side}_elbow`].y - F.pos[`${side}_shoulder`].y) * 100;
      const hb = -handPoint(F, side, PALM_PT).sub(F.pos.head).dot(fwd) * 100;
      const oh = (handPoint(F, nd, PALM_PT).y - F.pos.head.y) * 100;
      if (hb > bow.h) bow = { e: eh, h: hb, o: Math.max(bow.o, oh) };
      bow.o = Math.max(bow.o, oh);
    }
    f = `${Math.round(bow.e)}/${Math.round(bow.h)}/${Math.round(bow.o)}cm`;
    // the landing: both ankles down, the knees' flex at the deepest after it
    const down = (s: 'l' | 'r') => frames.find((fr) => fr.t > (tk + tl) / 2 && fr.f.pos[`${s}_ankle`].y - standAnkle < 0.03)?.t ?? NaN;
    let kf = 0;
    for (const fr of frames) if (fr.t > tl && fr.t < tl + 500) { const F = fr.f; for (const s of ['l', 'r'] as const) kf = Math.max(kf, 180 - ang(F.pos[`${s}_hip`].clone().sub(F.pos[`${s}_knee`]), F.pos[`${s}_ankle`].clone().sub(F.pos[`${s}_knee`]))); }
    g = `${Math.round(Math.abs(down('l') - down('r')))}ms ${Math.round(kf)}deg`;
  } else if (kind === 'cricket' && st) {
    const tB = st.t0, tR = st.t;
    const steps = (win.air ?? []).filter(([, y]) => y <= tB - 200).length;
    let vmax = 0; for (const fr of frames) if (fr.t > 200 && fr.t < tB) { const p = at(fr.t + DT).f.pos.hips, q = at(fr.t - DT).f.pos.hips; vmax = Math.max(vmax, Math.hypot(p.x - q.x, p.z - q.z) / ((2 * DT) / 1000)); }
    a = `${steps}st ${r1(vmax)}m/s`;
    // the bound: the pelvis's rise over its run-up height, its length
    const bAir = (win.air ?? []).filter(([x, y]) => y >= tB - 60 && y <= tB + 60).sort((x, y) => x[0] - y[0])[0];
    let bnd = '-';
    if (bAir) {
      const y0 = at(bAir[0] - 120).f.pos.hips.y;
      let hy = 0; for (const fr of frames) if (fr.t >= bAir[0] - 120 && fr.t <= tB) hy = Math.max(hy, fr.f.pos.hips.y - y0);
      bnd = `${Math.round(hy * 100)}cm ${r2(at(tB).f.pos.hips.z - at(bAir[0] - 120).f.pos.hips.z)}m`;
    }
    b = bnd;
    const fB = at(tB).f;
    c = `${Math.round(-yawOf(fB, 'hips') * (side === 'r' ? 1 : -1))}/${Math.round(-yawOf(fB, 'chest') * (side === 'r' ? 1 : -1))}`;
    let eb = 0;
    let horiz = tB;
    for (const fr of frames) if (fr.t >= tB && fr.t <= tR) { const u = fr.f.pos[`${side}_elbow`].clone().sub(fr.f.pos[`${side}_shoulder`]).normalize(); if (u.y > -0.05) { horiz = fr.t; break; } }
    for (const fr of frames) if (fr.t >= horiz && fr.t <= tR + 8) { const F = fr.f; eb = Math.max(eb, 180 - ang(F.pos[`${side}_shoulder`].clone().sub(F.pos[`${side}_elbow`]), F.pos[`${side}_wrist`].clone().sub(F.pos[`${side}_elbow`]))); }
    d = `${Math.round(eb)}deg`;
    const fR = at(tR).f;
    const up = fR.pos[`${side}_wrist`].clone().sub(fR.pos[`${side}_shoulder`]).normalize();
    e = `${r2(handPoint(fR, side, PALM_PT).y)}m ${Math.round(ang(up, V(0, 1, 0)))}deg ${r1(wristV(side, tR))}m/s`;
    if (ballH) {
      const p0 = ballAt(ballH.ball!, tR + 16), p1 = ballAt(ballH.ball!, tR + 66);
      const pitch = seats.find((s) => s.kind === 'cricket_pitch');
      const sz = pitch ? pitch.z + SPORT_PROPS.pitch.len - SPORT_PROPS.pitch.crease : NaN;
      let bz = NaN, hs = NaN;
      for (let t = tR; t < tR + 1500; t += 2) { const p = ballAt(ballH.ball!, t), q = ballAt(ballH.ball!, t + 2), r = ballAt(ballH.ball!, t + 4); if (Number.isNaN(bz) && q.y < p.y && q.y <= r.y && q.y < 0.1) bz = q.z; if ((p.z - sz) * (q.z - sz) <= 0) { hs = p.y; break; } }
      f = `${r1(p1.distanceTo(p0) / 0.05)}m/s ${r1(sz - bz)}m ${r2(hs)}m`;
    }
    // the follow-through: the bowling wrist past the chest's midline toward the other side, the run-on
    let ac = -99;
    for (const fr of frames) if (fr.t > tR && fr.t < tR + 500) { const F = fr.f; const left = V(1, 0, 0).applyQuaternion(F.rot.chest).multiplyScalar(side === 'r' ? 1 : -1); ac = Math.max(ac, F.pos[`${side}_wrist`].clone().sub(F.pos.chest).dot(left) * 100); }
    const runOn = at(clip.durationMs).f.pos.hips.clone().setY(0).distanceTo(at(tR).f.pos.hips.clone().setY(0));
    g = `${Math.round(ac)}cm ${r1(runOn)}m`;
  }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((x) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name) && !x.pass).map((x) => x.name);
  const soft = res.filter((x) => ['smoothness', 'foot_sliding', 'feet_grounded', 'balance'].includes(x.name) && !x.pass).map((x) => x.name);
  return { kind, durS: Math.round(clip.durationMs / 100) / 10, prop: props.length ? [...new Set(props)].join('+') : '-', a, b, c, d, e, f, g, tier1: fails.length ? fails.join('+') : 'pass', soft: soft.length ? soft.join('+') : 'ok' };
}

const isMain = process.argv[1]?.endsWith('sport-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((x) => x.endsWith('.json') && x !== jsonOut);
  let compile: ((dd: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, SportMetrics> = {};
  const head: Record<string, string[]> = { slapshot: ['wind', 'ice', 'vStick', 'puck', 'wt', 'fol', 'grip'], spike: ['appr', 'jump', 'cont', 'vHand', 'ball', 'arms', 'land'], cricket: ['run', 'bound', 'side', 'elbow', 'rel', 'ball', 'fol'] };
  let lastKind = '';
  for (const fl of files) {
    const run = JSON.parse(readFileSync(fl, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${fl.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = sportMetrics(clip, run.decision);
    const name = fl.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    if (m.kind !== lastKind) { console.log(['run'.padEnd(34), 'kind'.padStart(8), 'durS'.padStart(5), 'prop'.padStart(30), ...(head[m.kind] ?? ['a', 'b', 'c', 'd', 'e', 'f', 'g']).map((x) => x.padStart(14)), 'tier1'.padStart(10), 'soft'.padStart(12)].join(' ')); lastKind = m.kind; }
    console.log([name.padEnd(34), m.kind.padStart(8), String(m.durS).padStart(5), m.prop.padStart(30), ...[m.a, m.b, m.c, m.d, m.e, m.f, m.g].map((x) => x.padStart(14)), m.tier1.padStart(10), m.soft.padStart(12)].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
