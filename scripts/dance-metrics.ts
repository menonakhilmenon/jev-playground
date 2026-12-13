// Dance timing metrics (docs/dance.md) over saved runs ({ decision, clip, judge?, row? } JSON, e.g. from the UI-path
// flow): longest pause of the dancing body, beat alignment of the velocity peaks, time to the stance, time at rest.
//
// usage: npx tsx scripts/dance-metrics.ts [--json out.json] [--recompile] <run.json>...
//   --recompile  compile the decision with the current engine (default: the clip as saved)
import { readFileSync, writeFileSync } from 'node:fs';
import { compileWithCustoms } from '../src/humanoid/anchor/stage.js';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fk } from '../src/humanoid/skeleton.js';
import { JOINTS, type HumanoidClip, type JointName } from '../src/humanoid/types.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import type { CompiledClip } from '../src/humanoid/compile.js';

const DT = 10; // ms
/** Legs / root speed under this counts as a pause of the dancing body (m/s, max over hips, knees, ankles). */
export const PAUSE_MS_THRESHOLD = 0.08;
/** Body (any joint) speed under this counts as rest (m/s). */
export const REST_THRESHOLD = 0.3;
/** A velocity peak is on the beat within this many ms of a count. */
export const ALIGN_MS = 60;
const LEGS: JointName[] = ['hips', 'l_knee', 'r_knee', 'l_ankle', 'r_ankle'];

export interface DanceMetrics {
  durationMs: number;
  stanceMs: number;
  danceEndMs: number;
  longestPauseMs: number;
  peaks: number;
  alignCount: number;
  alignHalf: number;
  /** Wrist arrivals (hits) in the dance and the fraction landing within ±60 ms of a count. */
  hits: number;
  hitsOnCount: number;
  restMs: number;
  restHeadMs: number;
  restTailMs: number;
  grid: 'clip' | 'fitted';
}

export function danceMetrics(clip: CompiledClip, bpm: number): DanceMetrics {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const W = Array.from({ length: n }, (_, i) => { const s = sampleClip(clip, i * DT); return fk(s.joints, s.root); });
  const speed = (js: readonly JointName[]) => W.map((w, i) => (i === 0 ? 0 : Math.max(...js.map((j) => Math.hypot(w[j][0] - W[i - 1][j][0], w[j][1] - W[i - 1][j][1], w[j][2] - W[i - 1][j][2]) / (DT / 1000)))));
  const legSp = speed(LEGS), allSp = speed(JOINTS);
  const total = W.map((w, i) => (i === 0 ? 0 : JOINTS.reduce((a, j) => a + Math.hypot(w[j][0] - W[i - 1][j][0], w[j][1] - W[i - 1][j][1], w[j][2] - W[i - 1][j][2]) / (DT / 1000), 0)));
  // stance: hips at the dance height (median of the middle half) and the feet at their dance width
  const mid = W.slice(Math.floor(n * 0.25), Math.floor(n * 0.75));
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const hipsY = med(mid.map((w) => w.hips[1]));
  const width = med(mid.map((w) => Math.hypot(w.l_ankle[0] - w.r_ankle[0], w.l_ankle[2] - w.r_ankle[2])));
  let si = W.findIndex((w) => w.hips[1] <= hipsY + 0.025 && Math.hypot(w.l_ankle[0] - w.r_ankle[0], w.l_ankle[2] - w.r_ankle[2]) >= width * 0.9);
  if (si < 0) si = 0;
  // end of the dancing body: the grid's last count, or (acting clips) the last cycle key
  const grid = clip.dance?.[0];
  const cycleEnd = [...clip.keys].reverse().find((k) => (k as { role?: string }).role === 'cycle')?.tMs;
  const endMs = grid ? grid.t0Ms + grid.counts * grid.countMs : (cycleEnd ?? clip.durationMs);
  const ei = Math.min(n - 1, Math.round(endMs / DT));
  let longest = 0, run = 0;
  for (let i = si; i <= ei; i++) { if (legSp[i] < PAUSE_MS_THRESHOLD) { run += DT; longest = Math.max(longest, run); } else run = 0; }
  // velocity peaks of the whole body in the dance window (local maxima with some prominence, smoothed over 30 ms)
  const sm = total.map((_, i) => (total[Math.max(0, i - 1)] + total[i] + total[Math.min(n - 1, i + 1)]) / 3);
  const win = sm.slice(si, ei + 1);
  const p90 = [...win].sort((a, b) => a - b)[Math.floor(win.length * 0.9)] ?? 0;
  const peaks: number[] = [];
  for (let i = Math.max(si, 3); i <= Math.min(ei, n - 4); i++) {
    if (!(sm[i] >= sm[i - 1] && sm[i] > sm[i + 1] && sm[i] >= 0.3 * p90)) continue;
    // prominence: the signal drops by 15 % of p90 on both sides within 150 ms
    const L = Math.min(...sm.slice(Math.max(0, i - 15), i)), R = Math.min(...sm.slice(i + 1, i + 16));
    if (sm[i] - Math.max(L, R) < 0.15 * p90) continue;
    peaks.push(i * DT);
  }
  const countMs = grid?.countMs ?? 60000 / bpm;
  const alignAt = (t0: number, step: number) => peaks.length ? peaks.filter((t) => { const d = (((t - t0) % step) + step) % step; return Math.min(d, step - d) <= ALIGN_MS; }).length / peaks.length : 0;
  let t0 = grid?.t0Ms ?? 0;
  if (!grid) { let best = -1; for (let o = 0; o < countMs; o += 5) { const a = alignAt(o, countMs); if (a > best) { best = a; t0 = o; } } }
  // arm hits: a wrist arriving (its speed falls to a local minimum under 35 % of a >= 0.8 m/s swing in the last
  // 400 ms); the fraction landing within ALIGN_MS of a count (the same grid / fitted phase as above)
  const wr = speed(['l_wrist', 'r_wrist'] as JointName[]);
  const arrivals: number[] = [];
  for (let i = Math.max(si, 1); i <= Math.min(ei + Math.round(countMs / DT), n - 2); i++) {
    if (!(wr[i] <= wr[i - 1] && wr[i] < wr[i + 1])) continue;
    const pk = Math.max(...wr.slice(Math.max(0, i - 40), i));
    if (pk >= 0.8 && wr[i] <= 0.35 * pk) arrivals.push(i * DT);
  }
  const arriveAt = (t: number) => { const d = (((t - t0) % countMs) + countMs) % countMs; return Math.min(d, countMs - d) <= ALIGN_MS; };
  // rest / settle: still at the start (until some joint moves faster than REST_THRESHOLD, 50 ms average) and
  // everything after the dance's last count (the return to rest, the settle and the final hold)
  const avg = allSp.map((_, i) => allSp.slice(Math.max(0, i - 2), i + 3).reduce((a, x) => a + x, 0) / 5);
  let h = 0; while (h < n && avg[h] < REST_THRESHOLD) h++;
  const tl = Math.min(n - 1, ei);
  return {
    durationMs: clip.durationMs, stanceMs: si * DT, danceEndMs: Math.round(endMs), longestPauseMs: longest, peaks: peaks.length,
    alignCount: +alignAt(t0, countMs).toFixed(3), alignHalf: +alignAt(t0, countMs / 2).toFixed(3),
    hits: arrivals.length, hitsOnCount: arrivals.length ? +(arrivals.filter(arriveAt).length / arrivals.length).toFixed(3) : 0,
    restMs: h * DT + (n - 1 - tl) * DT, restHeadMs: h * DT, restTailMs: (n - 1 - tl) * DT, grid: grid ? 'clip' : 'fitted',
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--json');
  const rows: Record<string, unknown>[] = [];
  for (const f of files) {
    const d = JSON.parse(readFileSync(f, 'utf8'));
    const a = d.decision?.plan?.anchor;
    if (args.includes('--recompile') && a?.card) { try { a.card.dance = JSON.parse(readFileSync(new URL(`../data/anchor/cards/${a.card.id}.json`, import.meta.url), 'utf8')).dance; } catch { /* keep */ } }
    const clip: CompiledClip = args.includes('--recompile') ? (compileWithCustoms(d.decision) as CompiledClip) : d.clip;
    const bpm = a?.card?.rhythm?.bpm ?? 120;
    const m = danceMetrics(clip, bpm);
    const cs = runHumanoidChecks(clip as HumanoidClip, sampleTrace(clip, recommendedSampleCount(clip)), d.decision);
    const hard = cs.filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
    const soft = cs.filter((c) => !c.pass && !(HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
    const anat = cs.find((c) => c.name === 'anatomically_impossible');
    const row = { file: f.split('/').slice(-2).join('/'), move: d.row?.move ?? d.judge?.moveReference?.score ?? null, reward: d.row?.reward ?? d.judge?.reward ?? null, hard, soft, anatomyFail: anat && !anat.pass ? 1 : 0, ...m };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
