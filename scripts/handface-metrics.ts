// Hand-to-face metrics (docs/handface.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/handface-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and write
// { decision, clip } to <outDir>, so before/after compare the same decisions. Without it the saved clip is used.
// From the sampled pose (every layer, as rendered), every 20 ms:
//   per beat with a face-touch arm pose (face.ts FACE_TOUCH): over the hold (the beat's arrival key to its last key
//   before the return / next beat) the median hand point (palm / fingertips) to face point distance `dist` (cm; the
//   palm is 1.5 cm thick, so ~2 cm = touching; the window is shifted by the arm's overlap lag), its p90, and the deepest hand / forearm point inside the head `pen` (cm)
//   per clip: penClip = deepest hand / forearm point inside the head anywhere in the clip (cm; transitions included);
//   faceMs = longest stretch a palm or fingertip stays within 5 cm of any face spot (did a hand reach the face)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { sampleClip } from '../src/humanoid/sample.js';
import { resolvePoses } from '../src/humanoid/poses.js';
import { FACE_TOUCH, measureTouch, nearestFaceTouch } from '../src/humanoid/face.js';
import { FACE_TOUCH as FT } from '../src/humanoid/face.js';
import type { HumanoidClip, PoseKey, SequenceDecision } from '../src/humanoid/types.js';

const DT = 20;
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

export interface TouchRow { beat: number; side: 'l' | 'r'; pose: string; t0: number; t1: number; dist: number; distP90: number; pen: number }
export interface HandFaceMetrics { touches: TouchRow[]; faceMs: number; faceSpot: string; arms: string; penClip: number }

/** Hold window of beat b: its arrival key (kind pose, not a clearance / return) to its last key before a return. */
export function holdWindow(keys: (PoseKey & { role?: string })[], b: number): [number, number] | undefined {
  const ks = keys.filter((k) => k.beatIndex === b);
  const i0 = ks.findIndex((k) => k.kind === 'pose' && !['clear', 'return', 'blend'].includes(k.role ?? ''));
  if (i0 < 0) return undefined;
  let i1 = i0;
  while (i1 + 1 < ks.length && ks[i1 + 1].role !== 'return' && ks[i1 + 1].kind !== 'anticipation') i1++;
  const t1 = i1 > i0 ? ks[i1].tMs : (keys[keys.indexOf(ks[i0]) + 1]?.tMs ?? ks[i0].tMs);
  return [ks[i0].tMs, t1];
}

export function handFaceMetrics(d: SequenceDecision, clip: HumanoidClip): HandFaceMetrics {
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const eff = resolvePoses(beats);
  const touches: TouchRow[] = [];
  beats.forEach((b, i) => {
    for (const side of ['l', 'r'] as const) {
      const pose = eff[i][side === 'l' ? 'left_arm' : 'right_arm'];
      const t = FACE_TOUCH[pose];
      if (!t) continue;
      const w0 = holdWindow(clip.keys, b.beatIndex);
      if (!w0) continue;
      // the arm's keyed hold, shifted by its overlap lag (sample.ts: the layered arm arrives / leaves that much later)
      const lagMs = (clip as { lagMs?: Record<string, number> }).lagMs ?? {};
      const lag = Math.max(0, ...['shoulder', 'elbow', 'wrist'].map((j) => lagMs[`${side}_${j}`] ?? 0));
      const w = [w0[0] + lag, Math.min(clip.durationMs, w0[1] + lag)];
      const ds: number[] = [];
      let pen = -Infinity;
      for (let tt = w[0]; tt <= w[1]; tt += DT) {
        const s = sampleClip(clip, tt);
        const m = measureTouch(s.joints, s.root, side, t);
        ds.push(m.dist);
        pen = Math.max(pen, m.pen);
      }
      touches.push({ beat: b.beatIndex, side, pose, t0: w[0], t1: w[1], dist: pct(ds, 0.5) * 100, distP90: pct(ds, 0.9) * 100, pen: pen * 100 });
    }
  });
  let best = 0, run = 0, spot = '', penClip = -Infinity;
  const spots: Record<string, number> = {};
  for (let t = 0; t <= clip.durationMs; t += DT) {
    const s = sampleClip(clip, t);
    const n = nearestFaceTouch(s.joints, s.root);
    for (const side of ['l', 'r'] as const) penClip = Math.max(penClip, measureTouch(s.joints, s.root, side, FT.cover_face).pen);
    if (n.d < 0.05) { run += DT; spots[n.spot] = (spots[n.spot] ?? 0) + 1; } else run = 0;
    best = Math.max(best, run);
  }
  spot = Object.entries(spots).sort((a, b) => b[1] - a[1])[0]?.[0] ?? '-';
  const arms = eff.map((e) => `${e.left_arm}/${e.right_arm}`).join(' | ');
  return { touches, faceMs: best, faceSpot: spot, arms, penClip: penClip * 100 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, HandFaceMetrics> = {};
  const all: TouchRow[] = [];
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = handFaceMetrics(run.decision, clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '');
    rows[name] = m;
    all.push(...m.touches);
    const tt = m.touches.map((x) => `b${x.beat}${x.side}:${x.pose} d=${x.dist.toFixed(1)}/${x.distP90.toFixed(1)} pen=${x.pen.toFixed(1)}`).join('  ');
    console.log(`${name.slice(0, 40).padEnd(41)} faceMs=${String(m.faceMs).padStart(5)} (${m.faceSpot.padEnd(8)}) penClip=${m.penClip.toFixed(1)} ${tt || '-'}\n${''.padEnd(43)}arms: ${m.arms}`);
  }
  if (all.length) {
    console.log(`TOUCH BEATS ${all.length}: dist med ${pct(all.map((x) => x.dist), 0.5).toFixed(1)} cm, p90-of-holds med ${pct(all.map((x) => x.distP90), 0.5).toFixed(1)}, max ${Math.max(...all.map((x) => x.dist)).toFixed(1)}; ` +
      `<=4 cm ${all.filter((x) => x.dist <= 4).length}/${all.length}; pen max ${Math.max(...all.map((x) => x.pen)).toFixed(1)} cm, >1.5 cm ${all.filter((x) => x.pen > 1.5).length}`);
  }
  const fm = Object.values(rows).map((r) => r.faceMs);
  const pc = Object.values(rows).map((r) => r.penClip);
  console.log(`CLIPS ${fm.length}: hand at face >= 400 ms ${fm.filter((x) => x >= 400).length}/${fm.length}, faceMs med ${pct(fm, 0.5)}; hand/forearm into the head anywhere > 2.5 cm: ${pc.filter((x) => x > 2.5).length}/${pc.length} (max ${Math.max(...pc).toFixed(1)})`);
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
