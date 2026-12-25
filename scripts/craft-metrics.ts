// Pancake flip, easel painting and pool metrics (docs/craft.md) for saved UI-path runs ({ decision, clip } JSON,
// structural-runs.ts).
//   npx tsx scripts/craft-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. Sampled pose, 20 ms; the props are read off the clip's records (clip.held / clip.seats, world), the
// events off clip.handtool[].craft (a before run has none: its counts are 0 / NaN and its props '-').
//   all:      kind (the run's, '-' none); durS; prop (the held record's kind, '-' none)
//   pancake:  tosses      the pancake's flights (its centre 6 cm or more over the pan's, landing back in it);
//             apexCm      the highest flight over the pan; flips the pancake's face turns (its up against the world's
//                         changing sign) over the flights; caught the flights that land within 6 cm of the pan's
//                         centre; gripCm the hand's drift on the handle while held (the wrist's distance to the pan's
//                         centre, max - min); plateCm the pancake's end from the plate's centre (horizontal)
//   canvas:   strokes     the paint's strokes on the canvas (clip seat ink rows between lifts); inkCm their total
//                         length; colours the distinct ones; dips (events); backCm the pelvis's widest step back from
//                         the start; tiltDeg the head's widest roll against the chest; sight (1: the brush held up)
//   pool:     strokes     the cue's practice strokes and the shot (events); trunkDeg (any run) the trunk's deepest
//                         lean (hips to neck from vertical); chinCm the head over the cue under it (its least, down); bridgeCm the
//                         bridge hand's drift while on the cloth (max distance from its spot), bridgeYCm its height
//                         over the cloth (max); cueBallM the cue ball's travel; potted (1: the object ball dropped)
//   tier1: the judge's hard checks (pass, else the failing names); smooth / balance / grounded / sliding / timing:
//   those checks
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { CRAFT_PROPS } from '../src/humanoid/craftprops.js';
import { craftRowAt } from '../src/humanoid/craftprops.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface CraftMetrics {
  kind: string; durS: number; prop: string;
  tosses: number; apexCm: number; flips: number; caught: number; gripCm: number; plateCm: number;
  strokes: number; inkCm: number; colours: number; dips: number; backCm: number; tiltDeg: number; sight: number;
  trunkDeg: number; chinCm: number; bridgeCm: number; bridgeYCm: number; cueBallM: number; potted: number;
  tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; failDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const deg = (r: number) => (r * 180) / Math.PI;
type Held = { object: string; side?: 'l' | 'r'; stroll?: { kind: string; np: number; path: number[][] } };
type Seat = { kind: string; x: number; z: number; yaw: number; craft?: { kind: string; m: number; ink?: number[][]; moving?: { c: number; path: number[][] }[]; table?: { x: number; z: number } } };
type Ht = { kind: string; side: 'l' | 'r'; t0: number; t1: number; craft?: { kind: string; dips?: unknown[]; practice?: unknown[]; shot?: unknown; sight?: unknown; bridge?: [number, number]; down?: [number, number]; stand?: [number, number]; tosses?: unknown[] } };
const pt = (r: number[], i: number) => V(r[1 + 3 * i], r[2 + 3 * i], r[3 + 3 * i]);
/** A seat-frame point in the world. */
const seatW = (S: Seat, x: number, y: number, z: number) => { const a = (S.yaw * Math.PI) / 180; return V(S.x + x * Math.cos(a) + z * Math.sin(a), y, S.z - x * Math.sin(a) + z * Math.cos(a)); };

export function craftMetrics(clip: HumanoidClip, decision?: SequenceDecision): CraftMetrics {
  const c = clip as HumanoidClip & { held?: Held[]; seats?: Seat[]; handtool?: Ht[] };
  const ht = c.handtool?.find((h) => h.craft);
  const held = c.held?.find((h) => h.stroll && ['pancake', 'canvas', 'pool'].includes(h.stroll.kind));
  const seat = c.seats?.find((s) => s.craft);
  const kind = ht?.craft?.kind ?? '-';
  const poses: { t: number; g: FkResult }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const s = sampleClip(clip, t); poses.push({ t, g: fkFull(s.joints, s.root) }); }
  const m: CraftMetrics = {
    kind, durS: r1(clip.durationMs / 1000), prop: held?.stroll?.kind ?? '-',
    tosses: 0, apexCm: NaN, flips: 0, caught: 0, gripCm: NaN, plateCm: NaN,
    strokes: 0, inkCm: NaN, colours: 0, dips: ht?.craft?.dips?.length ?? 0, backCm: NaN, tiltDeg: NaN, sight: ht?.craft?.sight ? 1 : 0,
    trunkDeg: NaN, chinCm: NaN, bridgeCm: NaN, bridgeYCm: NaN, cueBallM: NaN, potted: 0,
    tier1: '', smooth: '', balance: '', grounded: '', sliding: '', timing: '', failDetail: '',
  };
  const p0 = poses[0].g;
  // (the trunk's lean on any run: a before run's bend reads the same way)
  let trunk0 = 0;
  for (const { g } of poses) { const sp = g.pos.neck.clone().sub(g.pos.hips).normalize(); trunk0 = Math.max(trunk0, deg(Math.acos(Math.max(-1, Math.min(1, sp.y))))); }
  m.trunkDeg = r1(trunk0);
  if (kind === 'pancake' && held?.stroll) {
    const path = held.stroll.path;
    let inAir = false, apex = 0, prevUp = 0, flipsHere = 0, upAtStart = 0;
    let dMin = Infinity, dMax = -Infinity;
    const s = ht!.side;
    for (const { t, g } of poses) {
      const r = craftRowAt(path, t);
      const pan = pt(r, 0), ck = pt(r, 3), up = pt(r, 4).sub(ck);
      const h = ck.y - pan.y, horiz = Math.hypot(ck.x - pan.x, ck.z - pan.z);
      if (t > ht!.t0 + 1500 && t < ht!.t1 - 1500) { const d = g.pos[`${s}_wrist`].distanceTo(pan); dMin = Math.min(dMin, d); dMax = Math.max(dMax, d); }
      if (!inAir && h > 0.06 && horiz < 0.2) { inAir = true; apex = h; flipsHere = 0; upAtStart = Math.sign(up.y); prevUp = upAtStart; }
      if (inAir) {
        apex = Math.max(apex, h);
        const su = Math.sign(up.y);
        if (su && su !== prevUp) { flipsHere++; prevUp = su; }
        if (h < 0.025) {
          inAir = false; m.tosses++; m.apexCm = Math.max(Number.isFinite(m.apexCm) ? m.apexCm : 0, r1(apex * 100));
          if (horiz < 0.06) m.caught++;
          if (Math.sign(up.y) !== upAtStart) m.flips++;
          void flipsHere;
        }
      }
    }
    m.gripCm = r1((dMax - dMin) * 100);
    if (seat?.craft) {
      const P = CRAFT_PROPS.stove.plate, k = seat.craft.m;
      const pl = seatW(seat, -k * P.x, 0, P.z);
      const r = craftRowAt(path, clip.durationMs), ck = pt(r, 3);
      m.plateCm = r1(Math.hypot(ck.x - pl.x, ck.z - pl.z) * 100);
    }
  }
  if (kind === 'canvas') {
    const ink = seat?.craft?.ink ?? [];
    let len = 0, prev: number[] | undefined;
    const cols = new Set<number>();
    for (const r of ink) {
      if (r[3] < 0) { prev = undefined; continue; }
      if (!prev) m.strokes++;
      else len += Math.hypot(r[1] - prev[1], r[2] - prev[2]);
      cols.add(r[3]); prev = r;
    }
    m.inkCm = r1(len * 100); m.colours = cols.size;
    const a = (c.keys[0] as { root?: { yaw?: number } } | undefined)?.root?.yaw ?? 0;
    const fwd = V(Math.sin((a * Math.PI) / 180), 0, Math.cos((a * Math.PI) / 180));
    let back = 0, tilt = 0;
    for (const { g } of poses) {
      back = Math.max(back, -g.pos.hips.clone().sub(p0.pos.hips).dot(fwd));
      const hx = V(1, 0, 0).applyQuaternion(g.rot.head), cx = V(1, 0, 0).applyQuaternion(g.rot.chest);
      tilt = Math.max(tilt, Math.abs(deg(Math.asin(Math.max(-1, Math.min(1, hx.y - cx.y))))));
    }
    m.backCm = r1(back * 100); m.tiltDeg = r1(tilt);
  }
  if (kind === 'pool' && held?.stroll) {
    const cr = ht!.craft!;
    m.strokes = (cr.practice?.length ?? 0) + (cr.shot ? 1 : 0);
    const fs = ht!.side === 'l' ? 'r' : 'l';
    const cloth = CRAFT_PROPS.pool.cloth;
    let chin = Infinity, drift = 0, by = -Infinity;
    const [b0, b1] = cr.bridge ?? [0, -1];
    let spot: Vector3 | undefined;
    for (const { t, g } of poses) {
      if (t >= b0 + 100 && t <= b1 - 100) {
        const w = g.pos[`${fs}_wrist`];
        if (!spot) spot = w.clone();
        drift = Math.max(drift, w.distanceTo(spot)); by = Math.max(by, w.y - cloth);
        const r = craftRowAt(held.stroll.path, t), tip = pt(r, 0), butt = pt(r, 1);
        // the cue's height under the head (its nearest point in plan)
        const hd = g.pos.head, ax = tip.clone().sub(butt), L = ax.length(); ax.normalize();
        const u = Math.max(0, Math.min(L, V(hd.x - butt.x, 0, hd.z - butt.z).dot(V(ax.x, 0, ax.z).normalize()) / Math.max(1e-6, Math.hypot(ax.x, ax.z))));
        chin = Math.min(chin, hd.y - (butt.y + ax.y * u));
      }
    }
    m.chinCm = r1(chin * 100); m.bridgeCm = r1(drift * 100); m.bridgeYCm = r1(by * 100);
    const cb = seat?.craft?.moving?.find((x) => x.c === 0)?.path, ob = seat?.craft?.moving?.find((x) => x.c !== 0)?.path;
    if (cb?.length) m.cueBallM = r2(Math.hypot(cb[cb.length - 1][1] - cb[0][1], cb[cb.length - 1][3] - cb[0][3]));
    if (ob?.length) m.potted = ob[ob.length - 1][2] < cloth ? 1 : 0;
  }
  const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), decision);
  const hard = res.filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name));
  m.tier1 = hard.length ? hard.map((r) => r.name).join(',') : 'pass';
  const st = (n: string) => (res.find((r) => r.name === n)?.pass === false ? 'FAIL' : 'pass');
  m.smooth = st('smoothness'); m.balance = st('balance'); m.grounded = st('feet_grounded'); m.sliding = st('foot_sliding'); m.timing = st('timing');
  m.failDetail = res.filter((r) => !r.pass).map((r) => `${r.name}: ${(r.detail ?? '').slice(0, 160)}`).join(' | ');
  return m;
}

const isMain = process.argv[1] && /craft-metrics\.ts$/.test(process.argv[1]);
if (isMain) {
  const args = process.argv.slice(2);
  const opt = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && !['--recompile', '--json'].includes(args[i - 1]));
  const rows: (CraftMetrics & { file: string })[] = [];
  const compile = re ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (re) mkdirSync(re, { recursive: true });
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    const clip = compile ? compile(run.decision) : run.clip;
    if (re) writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    rows.push({ file: f.split('/').pop()!, ...craftMetrics(clip, run.decision) });
  }
  const cols: (keyof CraftMetrics)[] = ['kind', 'durS', 'prop', 'tosses', 'apexCm', 'flips', 'caught', 'gripCm', 'plateCm', 'strokes', 'inkCm', 'colours', 'dips', 'backCm', 'tiltDeg', 'sight', 'trunkDeg', 'chinCm', 'bridgeCm', 'bridgeYCm', 'cueBallM', 'potted', 'tier1', 'smooth', 'balance', 'grounded', 'sliding', 'timing'];
  console.log(['file', ...cols].join('\t'));
  for (const r of rows) console.log([r.file, ...cols.map((k) => String(r[k]))].join('\t'));
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
