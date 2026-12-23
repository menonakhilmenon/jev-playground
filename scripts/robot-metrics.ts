// Robot metrics (docs/robot.md) for saved UI-path runs ({ decision, clip } JSON).
//   npx tsx scripts/robot-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// Per clip (10 ms samples of sampleClip, every layer on; points = wrists, elbows, head, chest and the nose (12 cm in
// front of the head joint: head turns) in world space):
//   speed(t) = the fastest point's speed. A move is a run of frames >= 0.15 m/s (gaps < 60 ms bridged); the frames
//   between moves (>= 120 ms) are holds.
//   moves:   number of moves (distinct hits); per min = moves / minute; ioi = median time between move starts (ms)
//   t90:     median time (ms) from a move's start to 90 % of its pose change (the largest point displacement)
//   holdV:   median of the fastest point's speed over hold frames (mm/s; 0 = dead still); still = share of the clip's
//            frames (after the first 400 ms) under 20 mm/s
//   elb90:   share of frames (after 400 ms) with both elbows flexed 70-110 deg; elbMed = median elbow flexion (deg)
//   wrist:   median wrist joint deflection (deg, 0 = flat)
//   trunkEnd / headEnd: forward pitch (deg) of hips -> neck and neck -> head over the last 1 s (median)
//   travel:  root distance first -> last frame (m); steps = foot landings; kneeMax = median of the largest knee flexion
//            per step (deg); cad = steps per minute
// Across the runs of one prompt: var = mean pairwise distance (cm) between runs' wrist-to-chest trajectories over
// normalised time (body frame), 0 = the same routine.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const DT = 10;
const median = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const PTS = ['l_wrist', 'r_wrist', 'l_elbow', 'r_elbow', 'head', 'chest', 'nose'] as const;

function frames(clip: HumanoidClip) {
  const n = Math.floor(clip.durationMs / DT) + 1;
  return Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    return { t: i * DT, s, f };
  });
}
type F = ReturnType<typeof frames>[number];
const ang = (a: Vector3, b: Vector3) => (a.angleTo(b) * 180) / Math.PI;

export interface RobotMetrics { moves: number; perMin: number; ioi: number; t90: number; holdV: number; still: number; elb90: number; elbMed: number; wrist: number; trunkEnd: number; headEnd: number; travel: number; steps: number; cad: number; kneeMax: number }

export function robotMetrics(clip: HumanoidClip): { m: RobotMetrics; sig: number[] } {
  const F = frames(clip);
  // 'head' is the head joint (the top of the neck): a head turn moves the nose, 12 cm in front of it
  const P = (fr: F, j: (typeof PTS)[number]) => (j === 'nose' ? new Vector3(0, 0.06, 0.12).applyQuaternion(fr.f.rot.head).add(fr.f.pos.head) : fr.f.pos[j]);
  const speed = F.map((fr, i) => (i ? Math.max(...PTS.map((j) => P(fr, j).distanceTo(P(F[i - 1], j)))) / (DT / 1000) : 0));
  const moving = speed.map((v) => v >= 0.15);
  // bridge gaps < 60 ms
  for (let i = 1; i < moving.length; i++) if (!moving[i] && moving[i - 1]) { let k = i; while (k < moving.length && !moving[k]) k++; if (k < moving.length && (k - i) * DT < 60) for (let q = i; q < k; q++) moving[q] = true; i = k; }
  const runs: [number, number][] = [];
  for (let i = 0; i < moving.length; i++) if (moving[i]) { let k = i; while (k + 1 < moving.length && moving[k + 1]) k++; runs.push([i, k]); i = k; }
  const t90s: number[] = [];
  for (const [a, b] of runs) {
    const s0 = Math.max(0, a - 1), s1 = Math.min(F.length - 1, b + 1);
    const dist = (i: number) => Math.max(...PTS.map((j) => P(F[i], j).distanceTo(P(F[s0], j))));
    const tot = dist(s1);
    if (tot < 0.03) continue;
    let k = s0;
    while (k < s1 && dist(k) < 0.9 * tot) k++;
    t90s.push((k - s0) * DT);
  }
  const hold: boolean[] = moving.map(() => false);
  for (let r = 0; r + 1 < runs.length; r++) { const a = runs[r][1] + 1, b = runs[r + 1][0] - 1; if ((b - a + 1) * DT >= 120) for (let q = a; q <= b; q++) hold[q] = true; }
  const from = Math.round(400 / DT);
  const holdV = median(speed.filter((_, i) => hold[i] && i >= from)) * 1000;
  const still = speed.filter((v, i) => i >= from && v < 0.02).length / Math.max(1, F.length - from);
  const elbow = (fr: F, s: 'l' | 'r') => ang(fr.f.pos[`${s}_elbow`].clone().sub(fr.f.pos[`${s}_shoulder`]), fr.f.pos[`${s}_wrist`].clone().sub(fr.f.pos[`${s}_elbow`]));
  const late = F.slice(from);
  const elbs = late.flatMap((fr) => [elbow(fr, 'l'), elbow(fr, 'r')]);
  const elb90 = late.filter((fr) => [elbow(fr, 'l'), elbow(fr, 'r')].every((e) => e >= 70 && e <= 110)).length / Math.max(1, late.length);
  const wrist = median(late.flatMap((fr) => [fr.s.joints.l_wrist, fr.s.joints.r_wrist].map((e) => Math.hypot(e[0], e[1], e[2]))));
  // forward pitch: the facing from the root yaw
  const pitchOf = (fr: F, a: 'hips' | 'neck', b: 'neck' | 'head') => {
    const yaw = ((fr.s.root.yaw ?? 0) * Math.PI) / 180;
    const fw = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const v = fr.f.pos[b].clone().sub(fr.f.pos[a]);
    return (Math.atan2(v.dot(fw), v.y) * 180) / Math.PI;
  };
  const end = F.slice(-Math.round(1000 / DT));
  const trunkEnd = median(end.map((fr) => pitchOf(fr, 'hips', 'neck')));
  const headEnd = median(end.map((fr) => pitchOf(fr, 'neck', 'head'))) - median(F.slice(0, 5).map((fr) => pitchOf(fr, 'neck', 'head')));
  const r0 = F[0].s.root, r1 = F[F.length - 1].s.root;
  const travel = Math.hypot(r1.x - r0.x, r1.z - r0.z);
  // steps: an ankle rising above 3 cm over its standing height and landing again
  let steps = 0;
  const kneeMaxes: number[] = [];
  for (const s of ['l', 'r'] as const) {
    const y0 = F[0].f.pos[`${s}_ankle`].y;
    let up = false, kmax = 0;
    for (const fr of F) {
      const y = fr.f.pos[`${s}_ankle`].y - y0;
      const knee = ang(fr.f.pos[`${s}_knee`].clone().sub(fr.f.pos[`${s}_hip`]), fr.f.pos[`${s}_ankle`].clone().sub(fr.f.pos[`${s}_knee`]));
      if (!up && y > 0.03) { up = true; kmax = 0; }
      if (up) kmax = Math.max(kmax, knee);
      if (up && y < 0.01) { up = false; steps++; kneeMaxes.push(kmax); }
    }
  }
  const moveStarts = runs.map((r) => r[0] * DT);
  const iois = moveStarts.slice(1).map((t, i) => t - moveStarts[i]);
  // signature: wrists relative to the chest in the body frame, 60 points over normalised time
  const sig: number[] = [];
  for (let k = 0; k < 60; k++) {
    const fr = F[Math.round((k / 59) * (F.length - 1))];
    const inv = fr.f.rot.chest.clone().invert();
    for (const j of ['l_wrist', 'r_wrist', 'head'] as const) { const v = fr.f.pos[j].clone().sub(fr.f.pos.chest).applyQuaternion(inv); sig.push(v.x, v.y, v.z); }
  }
  const m: RobotMetrics = {
    moves: t90s.length, perMin: (t90s.length / (clip.durationMs / 60000)), ioi: median(iois), t90: median(t90s), holdV, still, elb90, elbMed: median(elbs), wrist,
    trunkEnd, headEnd, travel, steps, cad: steps / (clip.durationMs / 60000), kneeMax: median(kneeMaxes),
  };
  return { m, sig };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, RobotMetrics> = {};
  const sigs = new Map<string, number[][]>();
  const keys: (keyof RobotMetrics)[] = ['moves', 'perMin', 'ioi', 't90', 'holdV', 'still', 'elb90', 'elbMed', 'wrist', 'trunkEnd', 'headEnd', 'travel', 'steps', 'cad', 'kneeMax'];
  console.log('file'.padEnd(36) + keys.map((k) => k.slice(0, 8).padStart(9)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const { m, sig } = robotMetrics(clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '');
    rows[name] = m;
    const prompt = name.replace(/_s\d+.*$/, '');
    sigs.set(prompt, [...(sigs.get(prompt) ?? []), sig]);
    console.log(name.slice(0, 35).padEnd(36) + keys.map((k) => (Number.isFinite(m[k]) ? (Math.abs(m[k]) < 10 && !Number.isInteger(m[k]) ? m[k].toFixed(2) : m[k].toFixed(0)) : '-').padStart(9)).join(''));
  }
  const variety: Record<string, number> = {};
  for (const [p, ss] of sigs) {
    const d: number[] = [];
    for (let a = 0; a < ss.length; a++) for (let b = a + 1; b < ss.length; b++) { let s = 0; for (let i = 0; i < ss[a].length; i += 3) s += Math.hypot(ss[a][i] - ss[b][i], ss[a][i + 1] - ss[b][i + 1], ss[a][i + 2] - ss[b][i + 2]); d.push((s / (ss[a].length / 3)) * 100); }
    variety[p] = d.reduce((x, y) => x + y, 0) / Math.max(1, d.length);
    // per-prompt medians
    const names = Object.keys(rows).filter((n) => n.replace(/_s\d+.*$/, '') === p);
    console.log(`${p}: var ${variety[p].toFixed(1)} cm | median ` + keys.map((k) => `${k} ${(median(names.map((n) => rows[n][k]).filter(Number.isFinite)) ?? NaN).toFixed(2)}`).join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ rows, variety }, null, 1));
}
