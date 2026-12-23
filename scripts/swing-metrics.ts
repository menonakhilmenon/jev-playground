// Swing / throw metrics (docs/swing.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/swing-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir> (a quick check of the same decisions; the after numbers are fresh UI runs).
// Per clip (8 ms samples of the played clip, sampleClip; the stroke window from clip.swing, else the whole clip):
//   prop:   the implement drawn (bat / club / racket / frisbee), '-' = none
//   grip:   the second hand on the handle (cm, median / p90 of its grip point's distance to where the drawn handle has
//           it: the butt hand's grip + gap along the axis) over the clip's two-hand windows, and the share within 2 cm
//   vHead:  the implement's head speed (m/s): its peak in the stroke and at contact (bat / club: the sweet spot /
//           the head; racket: the strings' centre); without an implement the faster wrist's peak ('w' marks it)
//   level:  the path through the zone (bat, forehand / backhand): the sweet spot's height spread (cm) over +-30 ms (~1.3 m of its path)
//           around contact, and the axis's pitch from horizontal at contact (deg; - = the head below the hands)
//   seq:    the kinematic sequence: the times (ms, from the stroke's start) of the yaw-rate peaks of the pelvis and the
//           chest and of the speed peak of the hands (the butt hand's wrist; the throwing hand), 'ok' when in that order
//   rot:    the chest's world yaw range over the stroke (deg) and the pelvis's
//   pivot:  the rear foot: its heel's peak lift (deg, the foot's pitch) and its turn (deg) over the stroke
//   fin:    the follow-through's end (the stroke's end): the hands' height over the front shoulder (cm, + = above)
//           and how far they are across the body toward the front shoulder (cm, + = past the chest's midline
//           to its front side); serve / frisbee: the hand's side of the body ('across' when on the other side)
//   disc:   frisbee: the release height (m), the disc's tilt from flat (deg), the launch angle (deg) and speed (m/s)
//   tier1:  the judge's hard checks (pass, else the failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { SWING_HAND, ballAt, type HeldLike } from '../src/humanoid/props.js';
import { handPoint } from '../src/humanoid/groom.js';
import { implementFrame, swingOf } from '../src/humanoid/swing.js';
import type { ClipSwingStroke } from '../src/humanoid/compile.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface SwingMetrics { kind: string; durS: number; prop: string; grip: string; vHead: string; level: string; seq: string; rot: string; pivot: string; fin: string; disc: string; tier1: string }

const DT = 8;
const DEG = Math.PI / 180;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const yawOf = (f: FkResult, j: 'hips' | 'chest') => { const v = V(0, 0, 1).applyQuaternion(f.rot[j]); return Math.atan2(v.x, v.z) / DEG; };
const unwrap = (a: number[]) => { const o = [...a]; for (let i = 1; i < o.length; i++) { while (o[i] - o[i - 1] > 180) o[i] -= 360; while (o[i] - o[i - 1] < -180) o[i] += 360; } return o; };

export function swingMetrics(clip: HumanoidClip, decision: SequenceDecision): SwingMetrics {
  const spec = swingOf(decision.prompt);
  const win = ((clip as { swing?: ClipSwingStroke[] }).swing ?? [])[0];
  const kind = win?.kind ?? spec?.kind ?? '?';
  const side: 'l' | 'r' = win?.side ?? spec?.side ?? 'r';
  const nd: 'l' | 'r' = side === 'l' ? 'r' : 'l';
  const heldAll = ((clip as { held?: HeldLike[] }).held ?? []);
  const impH = heldAll.find((h) => ['bat', 'club', 'racket', 'frisbee'].includes(h.object));
  const object = impH?.object as 'bat' | 'club' | 'racket' | 'frisbee' | undefined;
  const butt = impH?.side ?? (kind === 'bat' || kind === 'golf' ? nd : side);
  const frames: { t: number; f: FkResult }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const s = sampleClip(clip, t); frames.push({ t, f: fkFull(s.joints, s.root) }); }
  const at = (t: number) => frames[Math.max(0, Math.min(frames.length - 1, Math.round(t / DT)))];
  const st = win?.strokes[0];
  const [w0, w1] = st ? [st.t0 - 150, st.t1 + 80] : [0, clip.durationMs];
  const inW = frames.filter((x) => x.t >= w0 && x.t <= w1);
  // grip
  let grip = '-';
  if (object && object !== 'frisbee' && win?.implement) {
    const e: number[] = [];
    const sec: 'l' | 'r' = butt === 'l' ? 'r' : 'l';
    for (const fr of frames) {
      const g = win.implement.grips.find(([a, b]) => fr.t >= a && fr.t <= b);
      if (!g) continue;
      const F = implementFrame(fr.f, butt, object);
      const want = F.grip.clone().addScaledVector(F.d, g[2]);
      e.push(handPoint(fr.f, sec, SWING_HAND[object].grip).distanceTo(want) * 100);
    }
    if (e.length) grip = `${r1(med(e))}/${r1(pct(e, 0.9))} ${Math.round((e.filter((x) => x <= 2).length / e.length) * 100)}%`;
  }
  // head speed
  let vHead = '-';
  const headOf = (f: FkResult) => {
    if (!object || object === 'frisbee') return undefined;
    const F = implementFrame(f, butt, object);
    return F.grip.clone().addScaledVector(F.d, SWING_HAND[object].sweet);
  };
  const speeds: { t: number; v: number }[] = [];
  for (let i = 1; i < inW.length - 1; i++) {
    const a = headOf(inW[i - 1].f), b = headOf(inW[i + 1].f);
    if (a && b) speeds.push({ t: inW[i].t, v: a.distanceTo(b) / ((2 * DT) / 1000) });
  }
  const wrist = (f: FkResult, s: 'l' | 'r') => f.pos[`${s}_wrist`];
  if (speeds.length) {
    const pk = Math.max(...speeds.map((x) => x.v));
    const c = st ? speeds.reduce((p, q) => (Math.abs(q.t - st.t) < Math.abs(p.t - st.t) ? q : p)).v : NaN;
    vHead = `${r1(pk)}/${r1(c)}`;
  } else {
    let pk = 0;
    for (let i = 1; i < inW.length - 1; i++) for (const s of ['l', 'r'] as const) pk = Math.max(pk, wrist(inW[i - 1].f, s).distanceTo(wrist(inW[i + 1].f, s)) / ((2 * DT) / 1000));
    vHead = `${r1(pk)}w`;
  }
  // level through the zone
  let level = '-';
  if (st && object && object !== 'frisbee' && (kind === 'bat' || kind === 'rally' || kind === 'forehand' || kind === 'backhand')) {
    const ys: number[] = [];
    for (let t = st.t - 30; t <= st.t + 30; t += DT) ys.push(headOf(at(t).f)!.y);
    const F = implementFrame(at(st.t).f, butt, object);
    level = `${Math.round((Math.max(...ys) - Math.min(...ys)) * 100)}cm ${Math.round(Math.asin(Math.max(-1, Math.min(1, F.d.y))) / DEG)}deg`;
  }
  // the kinematic sequence
  const handSide = object && object !== 'frisbee' ? butt : side;
  const pel = unwrap(inW.map((x) => yawOf(x.f, 'hips'))), che = unwrap(inW.map((x) => yawOf(x.f, 'chest')));
  const rate = (a: number[]) => a.map((_, i) => (i === 0 || i === a.length - 1 ? 0 : Math.abs(a[i + 1] - a[i - 1]) / ((2 * DT) / 1000)));
  const pr = rate(pel), cr = rate(che);
  const hr = inW.map((x, i) => (i === 0 || i === inW.length - 1 ? 0 : wrist(inW[i - 1].f, handSide).distanceTo(wrist(inW[i + 1].f, handSide)) / ((2 * DT) / 1000)));
  const argmax = (a: number[]) => a.reduce((b, v, i) => (v > a[b] ? i : b), 0);
  const tp = inW[argmax(pr)]?.t ?? 0, tc = inW[argmax(cr)]?.t ?? 0, th = inW[argmax(hr)]?.t ?? 0;
  const base = st?.t0 ?? 0;
  const seq = `${tp - base}/${tc - base}/${th - base}${tp < tc && tc < th ? ' ok' : ''} ${Math.round(Math.max(...pr))}/${Math.round(Math.max(...cr))}`;
  const rot = `${Math.round(Math.max(...che) - Math.min(...che))}/${Math.round(Math.max(...pel) - Math.min(...pel))}`;
  // the rear foot's pivot
  const rear: 'l' | 'r' = kind === 'frisbee' ? nd : kind === 'serve' ? side : side;
  const footDir = (f: FkResult) => V(0, 0, 1).applyQuaternion(f.rot[`${rear}_ankle`]);
  const pitch = inW.map((x) => Math.asin(Math.max(-1, Math.min(1, -footDir(x.f).y))) / DEG);
  const fyaw = unwrap(inW.map((x) => { const v = footDir(x.f); return Math.atan2(v.x, v.z) / DEG; }));
  const pivot = `${Math.round(Math.max(...pitch) - pitch[0])}deg ${Math.round(Math.max(...fyaw) - Math.min(...fyaw))}deg`;
  // the follow-through's end
  let fin = '-';
  {
    const fe = at(st?.t1 ?? clip.durationMs * 0.8).f;
    const hands = wrist(fe, handSide);
    const frontSh = fe.pos[`${kind === 'frisbee' ? side : nd}_shoulder`];
    const mid = fe.pos.l_shoulder.clone().add(fe.pos.r_shoulder).multiplyScalar(0.5);
    const across = frontSh.clone().sub(mid).normalize();
    const dy = Math.round((hands.y - frontSh.y) * 100), dx = Math.round(hands.clone().sub(mid).dot(across) * 100);
    fin = kind === 'serve' || kind === 'frisbee' ? `${dy}cm ${dx > 0 ? 'across' : 'same'} ${dx}` : `${dy}cm ${dx}`;
  }
  // the disc's release
  let disc = '-';
  const dH = heldAll.find((h) => h.object === 'frisbee');
  if (dH && dH.ball && dH.t1 > 0) {
    const tr = dH.t1;
    const F = at(tr).f;
    const n = handPoint(F, dH.side, [0, 0, 1]).sub(handPoint(F, dH.side, [0, 0, 0])).normalize();
    const a = ballAt(dH.ball, tr + 17), b = ballAt(dH.ball, tr + 50);
    const v = b.clone().sub(a).divideScalar(0.033);
    disc = `${r1(ballAt(dH.ball, tr).y)}m ${Math.round(Math.acos(Math.min(1, Math.abs(n.y))) / DEG)}deg ${Math.round(Math.atan2(v.y, Math.hypot(v.x, v.z)) / DEG)}deg ${r1(v.length())}m/s`;
  } else if (kind === 'frisbee') {
    // no disc: the throwing hand's fastest point (its height) and its direction
    let best = { t: 0, v: 0 };
    for (let i = 1; i < frames.length - 1; i++) { const v = wrist(frames[i - 1].f, side).distanceTo(wrist(frames[i + 1].f, side)) / ((2 * DT) / 1000); if (v > best.v) best = { t: frames[i].t, v }; }
    const p = wrist(at(best.t).f, side), q = wrist(at(best.t + DT).f, side).sub(wrist(at(best.t - DT).f, side));
    disc = `nodisc ${r1(p.y)}m ${Math.round(Math.atan2(q.y, Math.hypot(q.x, q.z)) / DEG)}deg ${r1(best.v)}m/s`;
  }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((x) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name) && !x.pass).map((x) => x.name);
  return { kind, durS: Math.round(clip.durationMs / 100) / 10, prop: object ?? '-', grip, vHead, level, seq, rot, pivot, fin, disc, tier1: fails.length ? fails.join('+') : 'pass' };
}

const isMain = process.argv[1]?.endsWith('swing-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a) => a.endsWith('.json') && a !== jsonOut);
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, SwingMetrics> = {};
  const cols: (keyof SwingMetrics)[] = ['kind', 'durS', 'prop', 'grip', 'vHead', 'level', 'seq', 'rot', 'pivot', 'fin', 'disc', 'tier1'];
  const w = (c: string) => (c === 'seq' ? 24 : c === 'disc' ? 26 : c === 'grip' ? 13 : c === 'fin' ? 15 : c === 'level' || c === 'pivot' ? 12 : c === 'tier1' ? 16 : 8);
  console.log(['run'.padEnd(30), ...cols.map((c) => String(c).padStart(w(c)))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = swingMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.padEnd(30), ...cols.map((c) => String(m[c]).padStart(w(c)))].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
