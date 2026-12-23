// Push / pull and sneak metrics (docs/push.md, docs/sneak.md) for saved UI-path runs ({ decision, clip } JSON).
//   npx tsx scripts/effort-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// Per clip (10 ms samples, character frame from the root yaw):
//  push / pull (over the effort window: the beats whose words push / pull / brace, from effort.ts's run detection, or
//  the whole clip when it finds none):
//   handY:   median wrist height (cm) over the frames with the hands on (push: both wrists >= 25 cm in front of the
//            pelvis; pull: their mean >= 8 cm)
//   on:      share of the window with the hands on
//   lean:    median angle (deg, + = forward) of the line from the rear ankle to the head, hands-on frames; p90 / p10
//   bend:    median distance (cm) of the hips / chest from that line (0 = a straight body line)
//   stag:    median fore-aft distance between the ankles (cm), hands-on frames
//   elbow0 / elbow1: mean elbow flexion (deg) at the start / end of each pulse (hands-on runs split at elbow minima /
//            maxima); ext = median per-pulse change (push: + = extending, pull: + = bending in); elbMax = the window's
//            largest elbow flexion (a drawer's pull ends with the hands by the hips, not "on")
//   prog:    pelvis travel (cm) along the facing over the window (+ forward)
//   slide:   summed horizontal drift (cm) of foot contact points on the floor (< 8 mm) in consecutive frames
//  sneak (over the walking frames: pelvis speed >= 5 cm/s; per beat for persistence):
//   drop:    standing pelvis height (the clip's first frame) minus the median pelvis height while walking (cm)
//   stepCm / cad: median step length (cm, ankle travel per landing) / steps per minute
//   toe1:    share of landings whose toe touches before the heel (>= 2 frames of toe contact first)
//   liftCm:  median peak swing-ankle lift (cm above its planted height)
//   handUp:  median wrist height above the pelvis (cm) while walking
//   beatsOk: beats (of the beats after the first) whose median pelvis drop >= 6 cm and wrists >= 15 cm above the pelvis
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import { effortBeatsOf, effortKindOf } from '../src/humanoid/effort.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const DT = 10;
const median = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

function frames(clip: HumanoidClip) {
  const n = Math.floor(clip.durationMs / DT) + 1;
  return Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const yaw = ((s.root.yaw ?? 0) * Math.PI) / 180;
    const fw = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const pt = (sd: 'l' | 'r', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[`${sd}_ankle`]).add(f.pos[`${sd}_ankle`]);
    return { t: i * DT, s, f, fw, heel: { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) }, toe: { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) } };
  });
}
type F = ReturnType<typeof frames>[number];

function slideOf(F: F[]): number {
  let slide = 0;
  for (let i = 1; i < F.length; i++) for (const sd of ['l', 'r'] as const) for (const p of ['heel', 'toe'] as const) {
    const c = F[i][p][sd], c0 = F[i - 1][p][sd];
    if (c.y < 0.008 && c0.y < 0.008) slide += Math.hypot(c.x - c0.x, c.z - c0.z) * 100;
  }
  return slide;
}

/** Beat time windows [t0, t1] from the clip's keys. */
function beatWindows(clip: HumanoidClip): Map<number, [number, number]> {
  const m = new Map<number, [number, number]>();
  for (const k of clip.keys as { tMs: number; beatIndex: number }[]) {
    if (k.beatIndex < 0) continue;
    const w = m.get(k.beatIndex);
    if (!w) m.set(k.beatIndex, [k.tMs, k.tMs]); else w[1] = Math.max(w[1], k.tMs);
  }
  // a beat starts where the previous ended
  const ids = [...m.keys()].sort((a, b) => a - b);
  ids.forEach((b, i) => { if (i > 0) m.get(b)![0] = m.get(ids[i - 1])![1]; });
  return m;
}

export function pushMetrics(d: SequenceDecision, clip: HumanoidClip) {
  const F = frames(clip);
  const kind = effortKindOf(d.prompt ?? '') ?? 'push';
  const pull = kind !== 'push';
  const eff = effortBeatsOf(d as never);
  const bw = beatWindows(clip);
  const ids = [...eff.keys()];
  const t0 = ids.length ? Math.min(...ids.map((b) => bw.get(b)?.[0] ?? 0)) : 0;
  const t1 = ids.length ? Math.max(...ids.map((b) => bw.get(b)?.[1] ?? clip.durationMs)) : clip.durationMs;
  const W = F.filter((x) => x.t >= t0 && x.t <= t1);
  const fwdOf = (x: F, p: Vector3) => p.clone().sub(x.f.pos.hips).dot(x.fw);
  const handsOn = (x: F) => (pull ? (fwdOf(x, x.f.pos.l_wrist) + fwdOf(x, x.f.pos.r_wrist)) / 2 >= 0.08 : Math.min(fwdOf(x, x.f.pos.l_wrist), fwdOf(x, x.f.pos.r_wrist)) >= 0.25);
  const on = W.filter(handsOn);
  const handY = median(on.map((x) => ((x.f.pos.l_wrist.y + x.f.pos.r_wrist.y) / 2) * 100));
  const lineOf = (x: F) => {
    // rear ankle: the one further back along the facing
    const al = x.f.pos.l_ankle, ar = x.f.pos.r_ankle;
    const rear = al.dot(x.fw) < ar.dot(x.fw) ? al : ar;
    const front = rear === al ? ar : al;
    // a pull's line runs from the front ankle (the body leans back over it)
    const a = pull ? front : rear;
    const h = x.f.pos.head;
    const dz = h.clone().sub(a).dot(x.fw), dy = h.y - a.y;
    const deg = (Math.atan2(dz, dy) * 180) / Math.PI;
    const u = h.clone().sub(a).normalize();
    const dist = (p: Vector3) => { const v = p.clone().sub(a); return v.sub(u.clone().multiplyScalar(v.dot(u))).length(); };
    return { deg, bend: Math.max(dist(x.f.pos.hips), dist(x.f.pos.chest)) * 100, stag: Math.abs(al.clone().sub(ar).dot(x.fw)) * 100 };
  };
  const L = on.map(lineOf);
  const elbow = (x: F) => (-x.s.joints.l_elbow[0] - x.s.joints.r_elbow[0]) / 2;
  // pulses: elbow extremes along the hands-on frames (push: from a max to the next min; pull: min to max)
  const E = on.map(elbow);
  const ext: number[] = [];
  const e0: number[] = [], e1: number[] = [];
  {
    // zig-zag turning points (a reversal of >= 12 deg from the running extreme)
    const ex: number[] = [0];
    let dir = 0, cand = 0;
    for (let i = 1; i < E.length; i++) {
      if (dir >= 0 && E[i] >= E[cand]) { if (dir > 0 || E[i] > E[cand]) cand = i; }
      if (dir <= 0 && E[i] <= E[cand]) { if (dir < 0 || E[i] < E[cand]) cand = i; }
      if (dir >= 0 && E[cand] - E[i] >= 12) { if (dir > 0) ex.push(cand); else ex[0] = cand; dir = -1; cand = i; }
      else if (dir <= 0 && E[i] - E[cand] >= 12) { if (dir < 0) ex.push(cand); else ex[0] = cand; dir = 1; cand = i; }
    }
    ex.push(cand);
    for (let i = 0; i + 1 < ex.length; i++) {
      const a = E[ex[i]], b = E[ex[i + 1]];
      if (!pull && a > b) { ext.push(a - b); e0.push(a); e1.push(b); }
      if (pull && b > a) { ext.push(b - a); e0.push(a); e1.push(b); }
    }
  }
  const prog = W.length ? (W[W.length - 1].f.pos.hips.clone().sub(W[0].f.pos.hips).dot(W[0].fw)) * 100 : 0;
  return {
    on: W.length ? on.length / W.length : 0, handY, lean: median(L.map((l) => l.deg)), lean90: pct(L.map((l) => l.deg), 0.9), lean10: pct(L.map((l) => l.deg), 0.1),
    bend: median(L.map((l) => l.bend)), stag: median(L.map((l) => l.stag)), pulses: ext.length, elbow0: median(e0), elbow1: median(e1), ext: median(ext), elbMax: Math.max(...W.map(elbow)), prog, slide: slideOf(F), wslide: slideOf(W),
  };
}

export function sneakMetrics(clip: HumanoidClip) {
  const F = frames(clip);
  const stand = F[0].f.pos.hips.y;
  const speed = F.map((x, i) => (i === 0 ? 0 : Math.hypot(x.f.pos.hips.x - F[i - 1].f.pos.hips.x, x.f.pos.hips.z - F[i - 1].f.pos.hips.z) / (DT / 1000)));
  const walk = F.filter((_, i) => speed[i] >= 0.05);
  const drop = (stand - median(walk.map((x) => x.f.pos.hips.y))) * 100;
  const handUp = median(walk.map((x) => ((x.f.pos.l_wrist.y + x.f.pos.r_wrist.y) / 2 - x.f.pos.hips.y) * 100));
  // landings: a foot from airborne (both contact points > 1.2 cm) to a contact; which point touched first
  const steps: number[] = [], toeFirst: boolean[] = [], lifts: number[] = [], landT: number[] = [];
  for (const sd of ['l', 'r'] as const) {
    let air = false, takeoff = 0, peak = 0, base = F[0].f.pos[`${sd}_ankle`].y, off = F[0].f.pos[`${sd}_ankle`].clone();
    for (let i = 0; i < F.length; i++) {
      const h = F[i].heel[sd].y, tt = F[i].toe[sd].y;
      const up = h > 0.012 && tt > 0.012;
      if (!air && up) { air = true; takeoff = i; peak = 0; off = F[i].f.pos[`${sd}_ankle`].clone(); }
      if (air) peak = Math.max(peak, F[i].f.pos[`${sd}_ankle`].y - base);
      if (air && !up) {
        air = false;
        if ((i - takeoff) * DT < 120) continue;
        // which touched first: look at the landing frame and the next two
        const toeDown = tt <= 0.012 && h > 0.012;
        toeFirst.push(toeDown && (F[Math.min(F.length - 1, i + 1)].heel[sd].y > 0.008 || F[Math.min(F.length - 1, i + 2)].heel[sd].y > 0.004));
        const a = F[i].f.pos[`${sd}_ankle`];
        steps.push(Math.hypot(a.x - off.x, a.z - off.z) * 100);
        lifts.push(peak * 100);
        landT.push(F[i].t);
      }
      if (!air && !up) base = Math.min(base, F[i].f.pos[`${sd}_ankle`].y + 0.0) || base;
    }
  }
  landT.sort((a, b) => a - b);
  const cad = landT.length >= 2 ? ((landT.length - 1) / ((landT[landT.length - 1] - landT[0]) / 1000)) * 60 : 0;
  // persistence per beat
  const bw = beatWindows(clip);
  const ids = [...bw.keys()].sort((a, b) => a - b);
  let ok = 0, tot = 0;
  for (const b of ids.slice(1)) {
    const [a, z] = bw.get(b)!;
    const X = F.filter((x) => x.t >= a && x.t <= z);
    if (!X.length) continue;
    tot++;
    const dd = (stand - median(X.map((x) => x.f.pos.hips.y))) * 100;
    const hu = median(X.map((x) => ((x.f.pos.l_wrist.y + x.f.pos.r_wrist.y) / 2 - x.f.pos.hips.y) * 100));
    if (dd >= 6 && hu >= 15) ok++;
  }
  return { drop, stepCm: median(steps), cad, toe1: toeFirst.length ? toeFirst.filter(Boolean).length / toeFirst.length : 0, liftCm: median(lifts), handUp, beatsOk: `${ok}/${tot}`, slide: slideOf(F) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, unknown> = {};
  const fmt = (v: unknown) => (typeof v === 'number' ? (Number.isNaN(v) ? '-' : Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) < 1.5 ? 2 : 1)) : String(v));
  let header = '';
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const sneak = /\b(?:sneak\w*|tiptoe\w*|creep\w*|crept|stealth\w*|prowl\w*)\b/i.test(run.decision.prompt ?? '');
    const m = sneak ? sneakMetrics(clip) : pushMetrics(run.decision, clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '').replace(/_off$/, '');
    rows[name] = m;
    const h = 'file'.padEnd(34) + Object.keys(m).map((k) => k.slice(0, 7).padStart(8)).join('');
    if (h !== header) { console.log(h); header = h; }
    console.log(name.slice(0, 33).padEnd(34) + Object.values(m).map((v) => fmt(v).padStart(8)).join(''));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
