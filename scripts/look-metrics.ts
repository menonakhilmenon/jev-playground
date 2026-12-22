// Look / gaze metrics (docs/look.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/look-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json] [--trace]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and write
// { decision, clip } to <outDir>, so before/after compare the same decisions. Without it the saved clip is used.
// Per clip, from the sampled pose (every layer, as rendered) every 10 ms; head direction = the head bone's forward axis
// in the root frame (+yaw = character's left, +pitch = down):
//   yawRange / pitchRange: head yaw / pitch p97-p3 (deg); |yaw| max (yaw only where the face is within 60 deg of level)
//   fix: fixations = head angular speed < 40 deg/s for >= 200 ms; distinct = consecutive fixations > 12 deg apart
//   fixMed: median fixation length (ms; real scans 300-800)
//   turns: head shifts >= 20 deg between fixations; turnPk: median peak head speed over them (deg/s; real 200-400)
//   lead: median ms the head reaches half its turn before the chest does (> 0 = head leads)
//   gazeEye: |eye + head yaw| max (where the eyes point, deg)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface LookMetrics { yawRange: number; yawMax: number; pitchRange: number; fix: number; distinct: number; fixMed: number; turns: number; turnPk: number; lead: number; gazeEye: number }

const DT = 10;
const pct = (a: number[], q: number) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const D = 180 / Math.PI;
const wrap = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

/** Head (and chest) direction in the root frame over the clip, plus the eyes. */
export function lookTrace(clip: HumanoidClip): { t: number; yaw: number; pitch: number; chestYaw: number; eyeYaw: number }[] {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const out = [];
  const fwd = new Vector3();
  for (let i = 0; i < n; i++) {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const dir = (j: 'head' | 'chest') => {
      fwd.set(0, 0, 1).applyQuaternion(f.rot[j]);
      return { yaw: wrap(Math.atan2(fwd.x, fwd.z) * D - s.root.yaw), pitch: Math.asin(Math.max(-1, Math.min(1, -fwd.y))) * D };
    };
    const h = dir('head'), c = dir('chest');
    out.push({ t: i * DT, yaw: h.yaw, pitch: h.pitch, chestYaw: c.yaw, eyeYaw: h.yaw + (s.eyes?.[0] ?? 0) });
  }
  return out;
}

export function lookMetrics(clip: HumanoidClip): LookMetrics {
  const tr = lookTrace(clip);
  const pitch = tr.map((x) => x.pitch);
  // yaw range / max over the frames where the yaw is defined (face not within 30 deg of straight down / up)
  const yaw = tr.map((x) => x.yaw), yawOk = tr.filter((x) => Math.abs(x.pitch) <= 60).map((x) => x.yaw);
  // angular speed, lightly smoothed (3 samples)
  const sp = tr.map((_, i) => {
    const a = tr[Math.max(0, i - 1)], b = tr[Math.min(tr.length - 1, i + 1)];
    const dt = ((Math.min(tr.length - 1, i + 1) - Math.max(0, i - 1)) * DT) / 1000;
    // yaw is degenerate with the face near straight down / up (a deep bow): count only the pitch change there
    const dy = Math.abs(a.pitch) > 60 || Math.abs(b.pitch) > 60 ? 0 : wrap(b.yaw - a.yaw);
    return Math.hypot(dy, b.pitch - a.pitch) / dt;
  });
  // fixations
  const fixes: { a: number; b: number; yaw: number; pitch: number }[] = [];
  let st = -1;
  for (let i = 0; i <= sp.length; i++) {
    const slow = i < sp.length && sp[i] < 40;
    if (slow && st < 0) st = i;
    if (!slow && st >= 0) {
      if ((i - st) * DT >= 200) { const m = Math.floor((st + i) / 2); fixes.push({ a: st, b: i, yaw: yaw[m], pitch: pitch[m] }); }
      st = -1;
    }
  }
  let distinct = fixes.length ? 1 : 0;
  const turnPeaks: number[] = [], leads: number[] = [];
  for (let k = 1; k < fixes.length; k++) {
    const p = fixes[k - 1], q = fixes[k];
    const amp = Math.hypot(q.yaw - p.yaw, q.pitch - p.pitch);
    if (amp > 12) distinct++;
    if (amp < 20) continue;
    let pk = 0;
    for (let i = p.b - 1; i <= q.a; i++) pk = Math.max(pk, sp[i]);
    turnPeaks.push(pk);
    // lead: half-way crossing times of head yaw vs chest yaw over the shift window (yaw turns only)
    const dy = q.yaw - p.yaw;
    const c0 = tr[p.b - 1].chestYaw, c1 = tr[q.a].chestYaw;
    if (Math.abs(dy) > 15 && Math.abs(c1 - c0) > 4) {
      const half = (v0: number, v1: number, get: (i: number) => number) => {
        for (let i = Math.max(0, p.b - 40); i <= Math.min(tr.length - 1, q.a + 40); i++) if ((get(i) - v0) / (v1 - v0) >= 0.5) return i * DT;
        return NaN;
      };
      const th = half(p.yaw, q.yaw, (i) => yaw[i]), tc = half(c0, c1, (i) => tr[i].chestYaw);
      if (Number.isFinite(th) && Number.isFinite(tc)) leads.push(tc - th);
    }
  }
  return {
    yawRange: pct(yawOk, 0.97) - pct(yawOk, 0.03), yawMax: yawOk.length ? Math.max(...yawOk.map(Math.abs)) : 0, pitchRange: pct(pitch, 0.97) - pct(pitch, 0.03),
    fix: fixes.length, distinct, fixMed: pct(fixes.map((f) => (f.b - f.a) * DT), 0.5), turns: turnPeaks.length, turnPk: pct(turnPeaks, 0.5),
    lead: leads.length ? pct(leads, 0.5) : NaN, gazeEye: Math.max(...tr.map((x) => Math.abs(x.eyeYaw))),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, LookMetrics> = {};
  const keys: (keyof LookMetrics)[] = ['yawRange', 'yawMax', 'pitchRange', 'fix', 'distinct', 'fixMed', 'turns', 'turnPk', 'lead', 'gazeEye'];
  console.log('file'.padEnd(44) + keys.map((k) => k.slice(0, 8).padStart(9)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = lookMetrics(clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '');
    rows[name] = m;
    console.log(name.slice(0, 43).padEnd(44) + keys.map((k) => m[k].toFixed(k === 'fix' || k === 'distinct' || k === 'turns' ? 0 : 1).padStart(9)).join(''));
    if (args.includes('--trace')) {
      const tr = lookTrace(clip);
      console.log('  t:yaw/pitch/chest ' + tr.filter((_, i) => i % 10 === 0).map((x) => `${x.t}:${x.yaw.toFixed(0)}/${x.pitch.toFixed(0)}/${x.chestYaw.toFixed(0)}`).join(' '));
    }
  }
  const ms = Object.values(rows);
  const med = (k: keyof LookMetrics) => pct(ms.map((m) => m[k]).filter(Number.isFinite), 0.5);
  console.log('MEDIAN'.padEnd(44) + keys.map((k) => med(k).toFixed(1).padStart(9)).join(''));
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
