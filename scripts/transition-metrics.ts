// Transition metrics (docs/transitions.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts): how
// consecutive beats join. Per boundary (the key where one beat's hold ends and the next beat's move starts), sampled
// at 60 fps with every layer on (sampleClip):
//   acc / jerk: peak upper-body joint angular acceleration (deg/s^2) / jerk (deg/s^3) from the start of the motion
//               leading into the join (tStart, see dip) to the next move's arrival + 300 ms
//   pelvisAcc:  peak pelvis (world) acceleration (m/s^2) in the same window
//   moving:     joints that turn > 6 deg in [tB, tB + 900] (the next move's joints)
//   sync:       share of the moving joints whose onset (speed first > 25% of its own window peak) falls within 34 ms
//               of the earliest onset (1 = every joint starts in the same two frames, the robotic all-at-once change)
//   spread:     onset spread of the moving joints (ms, max - min)
//   still:      longest run before the next move's first onset where the whole upper body is near-still (rms joint
//               speed < 8 deg/s): a dead hold (ms)
//   dip:        body speed (summed world-space speed of the hands, elbows, head and chest, m/s, 100 ms box) at its
//               slowest between the first speed peak of the motion leading into the join (from the last hold / rest /
//               cycle key at or before tB: a return to rest's start) and the next move's peak (before its arrival
//               key); ~0.3-0.5 = only the idle layers move (a full stop between the two motions)
//   gap:        the longest near-still run (< 0.6 m/s) from that motion start to the next move's peak (ms)
//   npx tsx scripts/transition-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile compiles each saved decision with THIS checkout's engine (compileWithEdits, as the server does).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Quaternion } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { eulerToQuat, fkFull } from '../src/humanoid/skeleton.js';
import { JOINTS, type HumanoidClip, type JointName, type SequenceDecision } from '../src/humanoid/types.js';

const UPPER: JointName[] = JOINTS.filter((j) => !/hip$|knee|ankle|toe/.test(j) || j === 'hips');
const DT = 1000 / 60;
/** Summed hand/elbow/head/chest speed (m/s) below which the body reads as still (the idle layers alone: ~0.3-0.5). */
const STILL_MS = 0.6;

export interface BoundaryMetrics { beat: number; tB: number; acc: number; jerk: number; pelvisAcc: number; moving: number; sync: number; spread: number; still: number; dip: number; gap: number }

/**
 * Boundaries: tB = tMs of the last key before each beat's first key (beats >= 1); tArrive = the beat's first arrival
 * key (a pose / overshoot key that is not a path, gait, blend or return key, or a jump's apex), capped at tB + 1600.
 */
export function boundaries(clip: HumanoidClip): { beat: number; tB: number; tArrive: number; tStart: number }[] {
  const out: { beat: number; tB: number; tArrive: number; tStart: number }[] = [];
  const seen = new Set<number>();
  const keys = clip.keys as (HumanoidClip['keys'][number] & { role?: string })[];
  keys.forEach((k, i) => {
    if (i === 0 || k.beatIndex < 1 || seen.has(k.beatIndex)) return;
    seen.add(k.beatIndex);
    if (keys[i - 1].beatIndex === k.beatIndex) return;
    const tB = keys[i - 1].tMs;
    const arr = keys.find((x, j) => j >= i && x.beatIndex === k.beatIndex && (x.role === 'apex' || ((x.kind === 'pose' || x.kind === 'overshoot') && !['gait', 'clear', 'blend', 'return', 'cycle'].includes(x.role ?? ''))));
    // the motion leading into the join starts at the last hold / rest / cycle key at or before tB (a return's start)
    let s = i - 1;
    while (s > 0 && !(keys[s].kind === 'hold' || keys[s].kind === 'rest' || keys[s].role === 'cycle')) s--;
    out.push({ beat: k.beatIndex, tB, tArrive: Math.min(tB + 1600, Math.max(tB + 200, arr?.tMs ?? tB + 1200)), tStart: keys[s].tMs });
  });
  return out;
}

const angDeg = (a: Quaternion, b: Quaternion) => (2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))) * 180) / Math.PI;

export function transitionMetrics(clip: HumanoidClip): BoundaryMetrics[] {
  const res: BoundaryMetrics[] = [];
  for (const { beat, tB, tArrive, tStart } of boundaries(clip)) {
    const t0 = Math.max(0, Math.min(tB - 1000, tStart - 200)), t1 = Math.min(clip.durationMs, Math.max(tB + 1200, tArrive));
    const ts: number[] = [];
    for (let t = t0; t <= t1; t += DT) ts.push(t);
    const S = ts.map((t) => sampleClip(clip, t));
    const Q = S.map((s) => Object.fromEntries(UPPER.map((j) => [j, eulerToQuat(s.joints[j], new Quaternion())])) as Record<JointName, Quaternion>);
    const P = S.map((s) => fkFull(s.joints, s.root).pos.hips.clone());
    // per joint speed (deg/s) between frames i-1, i
    const speed: Record<string, number[]> = {};
    for (const j of UPPER) speed[j] = ts.map((_, i) => (i ? (angDeg(Q[i - 1][j], Q[i][j]) * 1000) / DT : 0));
    const inWin = (i: number, a: number, b: number) => ts[i] >= tB + a && ts[i] <= tB + b;
    let acc = 0, jerk = 0, pAcc = 0;
    for (const j of UPPER) {
      const v = speed[j];
      for (let i = 3; i < ts.length; i++) {
        if (ts[i] < tStart || ts[i] > tArrive + 300) continue;
        const a = ((v[i] - v[i - 1]) * 1000) / DT;
        const a0 = ((v[i - 1] - v[i - 2]) * 1000) / DT;
        acc = Math.max(acc, Math.abs(a));
        jerk = Math.max(jerk, (Math.abs(a - a0) * 1000) / DT);
      }
    }
    for (let i = 2; i < ts.length; i++) {
      if (ts[i] < tStart || ts[i] > tArrive + 300) continue;
      const a = P[i].clone().sub(P[i - 1]).sub(P[i - 1].clone().sub(P[i - 2])).length() / (DT / 1000) ** 2;
      pAcc = Math.max(pAcc, a);
    }
    // moving joints of the next move
    const iB = ts.findIndex((t) => t >= tB);
    const iE = ts.length - 1;
    const moving = UPPER.filter((j) => angDeg(Q[iB][j], Q[iE][j]) > 6 || Math.max(...speed[j].slice(iB, iE + 1)) > 60);
    const onsets: number[] = [];
    for (const j of moving) {
      const v = speed[j];
      const lo = ts.findIndex((t) => t >= tB - 200);
      const peak = Math.max(...v.slice(lo));
      const k = v.findIndex((x, i) => i >= lo && x > 0.25 * peak);
      if (k >= 0) onsets.push(ts[k]);
    }
    const first = onsets.length ? Math.min(...onsets) : tB;
    const sync = onsets.length ? onsets.filter((o) => o - first <= 34).length / onsets.length : 0;
    const spread = onsets.length ? Math.max(...onsets) - first : 0;
    const body = ts.map((_, i) => Math.sqrt(UPPER.reduce((a, j) => a + speed[j][i] ** 2, 0) / UPPER.length));
    let still = 0, run = 0;
    for (let i = 1; i < ts.length && ts[i] < first; i++) { run = body[i] < 8 ? run + DT : 0; still = Math.max(still, run); }
    // the lull between the previous motion's peak and the next move's peak (smoothed body speed, 100 ms box)
    // world-space speed (m/s) of the hands, elbows, head and chest, summed: a single joint's gaze flick barely counts
    const PTS = ['l_wrist', 'r_wrist', 'l_elbow', 'r_elbow', 'head', 'chest'] as const;
    const W = S.map((s) => fkFull(s.joints, s.root).pos);
    const lin = ts.map((_, i) => (i ? PTS.reduce((a, p) => a + W[i][p].distanceTo(W[i - 1][p]), 0) / (DT / 1000) : 0));
    lin[0] = lin[1] ?? 0;
    const sm = lin.map((_, i) => { const w = lin.slice(Math.max(0, i - 3), i + 4); return w.reduce((a, x) => a + x, 0) / w.length; });
    // the next move's peak (tB..its arrival key); lull = the slowest the body gets from tB - 300 to that peak (m/s);
    // gap = the longest near-still run (< STILL_MS m/s, the idle layers only) from tB - 1000 to that peak
    let iN = -1;
    sm.forEach((v, i) => { if (inWin(i, 0, tArrive - tB) && (iN < 0 || v > sm[iN])) iN = i; });
    let dip = 0, gap = 0, runG = 0;
    if (iN >= 0) {
      // first local speed peak (> 1 m/s) of the motion that leads into the join; the lull is the slowest point between
      // it and the next move's peak (no earlier peak: the next move is the only motion, no lull: dip = its peak)
      const i0 = ts.findIndex((t) => t >= tStart);
      let iA = -1;
      for (let i = Math.max(1, i0); i < iN; i++) if (sm[i] > 1 && sm[i] >= sm[i - 1] && sm[i] >= sm[i + 1]) { iA = i; break; }
      dip = iA >= 0 ? Math.min(...sm.slice(iA, iN + 1)) : sm[iN];
      for (let i = Math.max(0, i0); i <= iN; i++) { runG = sm[i] < STILL_MS ? runG + DT : 0; gap = Math.max(gap, runG); }
    }
    res.push({ beat, tB, acc, jerk, pelvisAcc: pAcc, moving: moving.length, sync, spread, still, dip, gap });
  }
  return res;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : 0);
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  let register: ((cp: never) => void) | undefined;
  if (re) {
    mkdirSync(re, { recursive: true });
    compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits;
    register = (await import('../src/humanoid/poses.js')).registerCustomPose as never;
  }
  const rows: Record<string, BoundaryMetrics[]> = {};
  const all: BoundaryMetrics[] = [];
  const K = ['acc', 'jerk', 'pelvisAcc', 'moving', 'sync', 'spread', 'still', 'dip', 'gap'] as const;
  console.log('file / boundary'.padEnd(52) + K.map((k) => k.padStart(10)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) {
      for (const b of run.decision.beats) for (const cp of b.customPoses ?? []) register!(cp as never);
      clip = compile(run.decision);
      writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const name = f.split('/').pop()!.replace(/\.json$/, '');
    const m = transitionMetrics(clip);
    rows[name] = m;
    all.push(...m);
    for (const b of m) console.log(`${name.slice(0, 44)} b${b.beat}@${(b.tB / 1000).toFixed(2)}`.padEnd(52) + K.map((k) => (k === 'acc' || k === 'jerk' ? Math.round(b[k]).toString() : b[k].toFixed(k === 'sync' || k === 'dip' ? 2 : 1)).padStart(10)).join(''));
  }
  console.log(`N ${all.length} boundaries`);
  console.log('MEAN'.padEnd(52) + K.map((k) => mean(all.map((b) => b[k])).toFixed(k === 'sync' || k === 'dip' ? 2 : 0).padStart(10)).join(''));
  console.log('P90'.padEnd(52) + K.map((k) => pct(all.map((b) => b[k]), 0.9).toFixed(k === 'sync' || k === 'dip' ? 2 : 0).padStart(10)).join(''));
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
