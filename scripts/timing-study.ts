// Timing study: movement timing statistics of the real mocap clips (out/mocap/clips, data/mocap/catalog.json), and
// optionally of the generated clips for the quality eval set, measured the same way. Offline, deterministic.
// Results feed docs/quality/timing-study.md and the compiler's timing constants (src/humanoid/compile.ts).
//
//   npx tsx scripts/timing-study.ts                 real clips -> out/quality/timing-study.json + tables on stdout
//   npx tsx scripts/timing-study.ts --gen           also the generated eval-set clips (fixed decisions)
//
// Method (30 fps through the engine's sampler, positions smoothed with a 3-frame mean like the scorecard):
//   activity(t) = max body-frame speed of the end effectors (head, wrists, ankles) and the hips' vertical speed.
//   movement    = run with activity >= MOVE_ON that stays above MOVE_OFF (hysteresis); gaps < MERGE_MS merged;
//                 runs < MIN_MOVE_MS dropped. Per movement: duration, the dominant effector's straight-line
//                 displacement D, its peak and mean speed (peak/mean: 1.0 = constant speed, 1.875 = minimum jerk).
//   hold        = gap between consecutive movements; lead-in / lead-out = before the first / after the last.
//   cycles      = dominant period of a wrist's body-frame lateral position while it is above the shoulder (waves),
//                 of the ankle height (walk/march), by autocorrelation.
//   idle        = frames outside movements: per-joint world speed quantiles and the frozen share.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { JOINTS, type HumanoidClip, type JointName, type SequenceDecision, type Vec3 } from '../src/humanoid/types.js';
import { compileClip } from '../src/humanoid/index.js';
import { clipSeries, type MotionSeries } from '../src/humanoid/quality/series.js';
import { bodyTracks, mean, quantile, smooth } from '../src/humanoid/quality/metrics.js';

const MOVE_ON = 0.3;
const MOVE_OFF = 0.12;
const MERGE_MS = 150;
const MIN_MOVE_MS = 200;
const EFFECTORS: JointName[] = ['head', 'l_wrist', 'r_wrist', 'l_ankle', 'r_ankle'];
const J = (j: JointName) => JOINTS.indexOf(j);

interface Movement { t0: number; t1: number; durMs: number; effector: JointName; dispM: number; peak: number; meanSpd: number; peakOverMean: number; peakAt: number }
export interface ClipTiming {
  id: string; label: string; durationMs: number; frozen: number;
  leadInMs: number; leadOutMs: number; moves: Movement[]; holdsMs: number[];
  activeFrac: number; wavePeriodMs?: number; waveCycles?: number; gaitPeriodMs?: number;
  idle: Record<string, { p50: number; p90: number }> & { frozenShare?: { p50: number; p90: number } };
  idleFrozen: number;
}

const sm = (tr: Vec3[], r = 1): Vec3[] => {
  const xs = smooth(tr.map((p) => p[0]), r), ys = smooth(tr.map((p) => p[1]), r), zs = smooth(tr.map((p) => p[2]), r);
  return tr.map((_, i) => [xs[i], ys[i], zs[i]]);
};
const spd = (tr: Vec3[], fps: number) => tr.slice(1).map((p, i) => Math.hypot(p[0] - tr[i][0], p[1] - tr[i][1], p[2] - tr[i][2]) * fps);

/** Dominant period (ms) of x by autocorrelation within [minMs, maxMs]; null when the peak is weak. */
function period(x: number[], fps: number, minMs: number, maxMs: number): number | null {
  if (x.length < 8) return null;
  const m = mean(x);
  const d = x.map((v) => v - m);
  const e = d.reduce((a, b) => a + b * b, 0);
  if (e < 1e-8) return null;
  let best = -1, bestLag = 0;
  const l0 = Math.max(2, Math.round((minMs * fps) / 1000)), l1 = Math.min(x.length - 4, Math.round((maxMs * fps) / 1000));
  const ac: number[] = [];
  for (let lag = l0; lag <= l1; lag++) {
    let s = 0;
    for (let i = 0; i + lag < d.length; i++) s += d[i] * d[i + lag];
    ac[lag] = s / e;
  }
  // first local maximum above 0.25 (the fundamental), else the global max
  for (let lag = l0 + 1; lag < l1; lag++) if (ac[lag] > 0.25 && ac[lag] >= ac[lag - 1] && ac[lag] >= ac[lag + 1]) return (lag * 1000) / fps;
  for (let lag = l0; lag <= l1; lag++) if (ac[lag] > best) { best = ac[lag]; bestLag = lag; }
  return best > 0.25 ? (bestLag * 1000) / fps : null;
}

export function clipTiming(s: MotionSeries, label: string): ClipTiming {
  const fps = s.fps;
  const bt = bodyTracks(s).map((tr) => sm(tr));
  const wt = JOINTS.map((_, j) => sm(s.world.map((f) => f[j])));
  const ws = wt.map((tr) => spd(tr, fps));
  const n = ws[0].length;
  const effS = EFFECTORS.map((j) => spd(bt[J(j)], fps));
  const hipsV = bt[J('hips')].slice(1).map((p, i) => Math.abs(p[1] - bt[J('hips')][i][1]) * fps);
  const act = Array.from({ length: n }, (_, i) => Math.max(hipsV[i], ...effS.map((v) => v[i])));
  // hysteresis segmentation
  const runs: [number, number][] = [];
  let i = 0;
  while (i < n) {
    if (act[i] < MOVE_ON) { i++; continue; }
    let a = i, b = i;
    while (a > 0 && act[a - 1] >= MOVE_OFF) a--;
    while (b + 1 < n && act[b + 1] >= MOVE_OFF) b++;
    const last = runs[runs.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else runs.push([a, b]);
    i = b + 1;
  }
  const merged: [number, number][] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && ((r[0] - last[1]) * 1000) / fps < MERGE_MS) last[1] = r[1];
    else merged.push([...r]);
  }
  const segs = merged.filter(([a, b]) => ((b - a + 1) * 1000) / fps >= MIN_MOVE_MS);
  const moves: Movement[] = segs.map(([a, b]) => {
    // dominant effector: largest path length in the segment
    let best = 0, bj = 0;
    EFFECTORS.forEach((_, k) => {
      let p = 0;
      for (let f = a; f <= b; f++) p += effS[k][f];
      if (p > best) { best = p; bj = k; }
    });
    const tr = bt[J(EFFECTORS[bj])];
    const p0 = tr[a], p1 = tr[b + 1];
    const v = effS[bj].slice(a, b + 1);
    const pk = Math.max(...v);
    const mn = mean(v);
    return {
      t0: (a * 1000) / fps, t1: ((b + 1) * 1000) / fps, durMs: ((b - a + 1) * 1000) / fps,
      effector: EFFECTORS[bj], dispM: Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]),
      peak: pk, meanSpd: mn, peakOverMean: pk / Math.max(mn, 1e-6), peakAt: v.indexOf(pk) / Math.max(1, v.length - 1),
    };
  });
  const dur = s.durationMs;
  const holds = moves.slice(1).map((m, k) => m.t0 - moves[k].t1);
  // frozen + idle (frames outside movements)
  const inMove = new Array(n).fill(false);
  for (const [a, b] of segs) for (let f = a; f <= b; f++) inMove[f] = true;
  let frozen = 0, idleN = 0, idleFrozen = 0;
  const idleSp: Record<string, number[]> = {};
  const IDLE_J: JointName[] = ['hips', 'chest', 'head', 'l_wrist', 'r_wrist', 'l_ankle'];
  for (let f = 0; f < n; f++) {
    const fr = ws.every((v) => v[f] < 0.1);
    if (fr) frozen++;
    if (inMove[f]) continue;
    idleN++;
    if (fr) idleFrozen++;
    for (const j of IDLE_J) (idleSp[j] ??= []).push(ws[J(j)][f]);
    (idleSp.max ??= []).push(Math.max(...ws.map((v) => v[f])));
  }
  const idle = Object.fromEntries(Object.entries(idleSp).map(([k, v]) => [k, { p50: quantile(v, 0.5), p90: quantile(v, 0.9) }])) as ClipTiming['idle'];
  // wave period: wrist lateral position while the wrist is above the shoulder
  let wavePeriodMs: number | undefined, waveCycles: number | undefined;
  for (const side of ['l', 'r'] as const) {
    const w = bt[J(`${side}_wrist`)], sh = bt[J(`${side}_shoulder`)];
    const up = w.map((p, f) => p[1] > sh[f][1] - 0.05);
    const idx = up.map((u, f) => (u ? f : -1)).filter((f) => f >= 0);
    if (idx.length < fps * 0.8) continue;
    // longest contiguous raised run
    let bs = 0, bl = 0, cs = 0;
    for (let k = 1; k <= idx.length; k++) {
      if (k === idx.length || idx[k] !== idx[k - 1] + 1) {
        if (k - cs > bl) { bl = k - cs; bs = cs; }
        cs = k;
      }
    }
    const run = idx.slice(bs, bs + bl);
    if (run.length < fps * 0.8) continue;
    const x = run.map((f) => w[f][0] - sh[f][0]);
    const pr = period(x, fps, 250, 2000);
    if (pr && (!wavePeriodMs || run.length > (waveCycles ?? 0))) {
      wavePeriodMs = pr;
      waveCycles = (run.length * 1000) / fps / pr;
    }
  }
  let gaitPeriodMs: number | undefined;
  if (/walk|march/.test(label)) {
    const y = bt[J('l_ankle')].map((p) => p[1]);
    gaitPeriodMs = period(y, fps, 500, 2500) ?? undefined;
  }
  return {
    id: s.id, label, durationMs: dur, frozen: frozen / n,
    leadInMs: moves.length ? moves[0].t0 : dur, leadOutMs: moves.length ? dur - moves[moves.length - 1].t1 : dur,
    moves, holdsMs: holds, activeFrac: inMove.filter(Boolean).length / n,
    ...(wavePeriodMs ? { wavePeriodMs, waveCycles } : {}), ...(gaitPeriodMs ? { gaitPeriodMs } : {}),
    idle, idleFrozen: idleN ? idleFrozen / idleN : NaN,
  };
}

// ---------------------------------------------------------------------------------------------------------------
const GROUP: Record<string, string> = {
  bye: 'wave/bye', byebye: 'wave/bye', wave: 'wave/bye', 'wave-right-hand': 'wave/bye', 'wave-left-hand': 'wave/bye', 'wave-both-hands': 'wave/bye',
  bow: 'bow/curtsey', curtsey: 'bow/curtsey', sit: 'sit/get up', 'raise-up-right-hand': 'raise hands', 'raise-up-both-hands': 'raise hands', respond: 'raise hands',
  shrug: 'shrug', stretch: 'stretch', walk: 'walk/step', 'walk-left': 'walk/step', march: 'walk/step', guide: 'point/guide', call: 'point/guide',
  kick: 'kick/punch', punch: 'kick/punch', idle: 'idle', jump: 'jump', exercise: 'other', pick_up: 'other', duck: 'other', peekaboo: 'other', dance: 'other', 'dance-short': 'other',
};

function summarize(ts: ClipTiming[]) {
  const q = (xs: number[]) => (xs.length ? { p25: quantile(xs, 0.25), p50: quantile(xs, 0.5), p75: quantile(xs, 0.75), n: xs.length } : null);
  const mv = ts.flatMap((t) => t.moves);
  return {
    clips: ts.length,
    durationMs: q(ts.map((t) => t.durationMs)),
    frozen: q(ts.map((t) => t.frozen)),
    leadInMs: q(ts.map((t) => t.leadInMs)),
    leadOutMs: q(ts.map((t) => t.leadOutMs)),
    movesPerClip: q(ts.map((t) => t.moves.length)),
    moveMs: q(mv.map((m) => m.durMs)),
    holdMs: q(ts.flatMap((t) => t.holdsMs)),
    dispM: q(mv.map((m) => m.dispM)),
    peakSpeed: q(mv.map((m) => m.peak)),
    peakOverMean: q(mv.map((m) => m.peakOverMean)),
    peakAt: q(mv.map((m) => m.peakAt)),
    wavePeriodMs: q(ts.flatMap((t) => (t.wavePeriodMs ? [t.wavePeriodMs] : []))),
    waveCycles: q(ts.flatMap((t) => (t.waveCycles ? [t.waveCycles] : []))),
    gaitPeriodMs: q(ts.flatMap((t) => (t.gaitPeriodMs ? [t.gaitPeriodMs] : []))),
    idleFrozen: q(ts.map((t) => t.idleFrozen).filter(Number.isFinite)),
    activeFrac: q(ts.map((t) => t.activeFrac)),
  };
}

/** Least-squares fit T = a + b * D over movements with a single dominant reach (D >= 0.1 m). */
function fitFitts(mv: Movement[]) {
  const pts = mv.filter((m) => m.dispM >= 0.1 && m.durMs <= 2500);
  const xs = pts.map((m) => m.dispM), ys = pts.map((m) => m.durMs);
  const mx = mean(xs), my = mean(ys);
  let sxy = 0, sxx = 0;
  for (let k = 0; k < xs.length; k++) { sxy += (xs[k] - mx) * (ys[k] - my); sxx += (xs[k] - mx) ** 2; }
  const b = sxy / sxx, a = my - b * mx;
  // binned medians
  const bins = [[0.1, 0.25], [0.25, 0.4], [0.4, 0.6], [0.6, 0.9], [0.9, 3]].map(([lo, hi]) => {
    const sel = pts.filter((m) => m.dispM >= lo && m.dispM < hi);
    return { lo, hi, n: sel.length, durP50: quantile(sel.map((m) => m.durMs), 0.5), avgSpeedP50: quantile(sel.map((m) => m.dispM / (m.durMs / 1000)), 0.5), peakP50: quantile(sel.map((m) => m.peak), 0.5) };
  });
  return { a, b, n: pts.length, bins };
}

const argv = process.argv.slice(2);
const catalog = JSON.parse(readFileSync('data/mocap/catalog.json', 'utf8')) as { id: string; label: string }[];
const real: ClipTiming[] = catalog.map((c) => clipTiming(clipSeries({ ...(JSON.parse(readFileSync(`out/mocap/clips/${c.id}.json`, 'utf8')) as HumanoidClip), recorded: true }), c.label));
const groups = [...new Set(Object.values(GROUP))];
const byGroup = Object.fromEntries(groups.map((g) => [g, summarize(real.filter((t) => GROUP[t.label] === g))]));
const out: Record<string, unknown> = { all: summarize(real), byGroup, fitts: fitFitts(real.flatMap((t) => t.moves)), clips: real };

if (argv.includes('--gen')) {
  const dec = JSON.parse(readFileSync('data/quality/decisions.json', 'utf8')) as { entries: Record<string, { decision: SequenceDecision }> };
  const evalSet = JSON.parse(readFileSync('data/quality/eval-set.json', 'utf8')) as { items: { id: string; label: string }[] };
  const gen = evalSet.items.map((it) => clipTiming(clipSeries(compileClip(dec.entries[it.id].decision)), it.label));
  const realEval = evalSet.items.map((it) => real.find((r) => r.id === it.id)!);
  out.gen = { all: summarize(gen), realEval: summarize(realEval), fitts: fitFitts(gen.flatMap((t) => t.moves)), clips: gen };
}

const f0 = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '–' : Math.round(v).toString());
const f2 = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(2));
type S = ReturnType<typeof summarize>;
const cell = (x: { p25: number; p50: number; p75: number } | null, f = f0) => (x ? `${f(x.p50)} (${f(x.p25)}–${f(x.p75)})` : '–');
const row = (name: string, s: S) =>
  `| ${name} | ${s.clips} | ${cell(s.durationMs)} | ${cell(s.frozen, f2)} | ${cell(s.leadInMs)} | ${cell(s.leadOutMs)} | ${cell(s.movesPerClip, f2)} | ${cell(s.moveMs)} | ${cell(s.holdMs)} | ${cell(s.dispM, f2)} | ${cell(s.peakSpeed, f2)} | ${cell(s.peakOverMean, f2)} | ${cell(s.wavePeriodMs)} | ${cell(s.waveCycles, f2)} | ${cell(s.gaitPeriodMs)} | ${cell(s.idleFrozen, f2)} |`;
console.log('| group | clips | duration ms | frozen | lead-in ms | lead-out ms | moves/clip | move ms | hold ms | disp m | peak m/s | peak/mean | wave period ms | wave cycles | gait period ms | idle frozen |');
console.log('|' + '---|'.repeat(16));
console.log(row('**all real**', out.all as S));
for (const g of groups) console.log(row(g, byGroup[g]));
if (out.gen) {
  const g = out.gen as { all: S; realEval: S };
  console.log(row('**eval real (20)**', g.realEval));
  console.log(row('**eval generated (20)**', g.all));
}
const ft = out.fitts as ReturnType<typeof fitFitts>;
console.log(`\nFitts-like fit (real, n=${ft.n}): T = ${f0(ft.a)} ms + ${f0(ft.b)} ms/m * D`);
for (const b of ft.bins) console.log(`  D ${b.lo}-${b.hi} m: n=${b.n} T p50 ${f0(b.durP50)} ms, avg speed p50 ${f2(b.avgSpeedP50)} m/s, peak p50 ${f2(b.peakP50)} m/s`);
if (out.gen) {
  const gf = (out.gen as { fitts: ReturnType<typeof fitFitts> }).fitts;
  console.log(`Fitts-like fit (generated, n=${gf.n}): T = ${f0(gf.a)} ms + ${f0(gf.b)} ms/m * D`);
  for (const b of gf.bins) console.log(`  D ${b.lo}-${b.hi} m: n=${b.n} T p50 ${f0(b.durP50)} ms, avg speed p50 ${f2(b.avgSpeedP50)} m/s, peak p50 ${f2(b.peakP50)} m/s`);
}
// idle speeds (world, frames outside movements)
const idleJ = ['hips', 'chest', 'head', 'l_wrist', 'r_wrist', 'l_ankle', 'max'];
const idleRow = (name: string, ts: ClipTiming[]) => `| ${name} | ${idleJ.map((j) => { const xs = ts.map((t) => t.idle[j]?.p50).filter((v) => Number.isFinite(v)) as number[]; const ys = ts.map((t) => t.idle[j]?.p90).filter((v) => Number.isFinite(v)) as number[]; return `${f2(quantile(xs, 0.5))} / ${f2(quantile(ys, 0.5))}`; }).join(' | ')} |`;
console.log(`\nIdle (outside movements) world speed m/s, median over clips of per-clip p50 / p90:`);
console.log(`| set | ${idleJ.join(' | ')} |\n|${'---|'.repeat(idleJ.length + 1)}`);
console.log(idleRow('all real', real));
console.log(idleRow('idle clip', real.filter((t) => t.label === 'idle')));
if (out.gen) console.log(idleRow('generated', (out.gen as { clips: ClipTiming[] }).clips));
if (argv.includes('--clips')) for (const t of [...real, ...((out.gen as { clips?: ClipTiming[] })?.clips ?? [])]) console.log(`${t.id.padEnd(36)} dur ${f0(t.durationMs)} frozen ${f2(t.frozen)} in ${f0(t.leadInMs)} out ${f0(t.leadOutMs)} moves ${t.moves.map((m) => `${f0(m.durMs)}ms/${f2(m.dispM)}m/${m.effector}/pk${f2(m.peak)}`).join(' ')} holds ${t.holdsMs.map(f0).join(',')}${t.wavePeriodMs ? ` wave ${f0(t.wavePeriodMs)}ms x${f2(t.waveCycles)}` : ''}${t.gaitPeriodMs ? ` gait ${f0(t.gaitPeriodMs)}` : ''}`);
if (!existsSync('out/quality')) mkdirSync('out/quality', { recursive: true });
writeFileSync(`out/quality/timing-study${argv.includes('--gen') ? '' : '-real'}.json`, JSON.stringify(out, null, 1));
