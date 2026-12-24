// Mount metrics (docs/mount.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts): a car, a horse, a
// lasso.
//   npx tsx scripts/mount-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The mount comes from mount.ts mountOf(prompt). Sampled pose, 20 ms; the prop is the clip's board seat
// (clip.seats[].board, kind car / horse / lasso). A clip without one (the before runs) is measured on the body alone
// ('-' where a number needs the prop).
//   prop:    the clip draws the mount (yes / no)
//   travel:  the root's path length (m); vmax: its top speed (m/s, over 200 ms)
//   seat:    the pelvis's underside over the seat (cm, median: the car's cushion, the horse's saddle; '-' before); hipY:
//            the hips joint's median height (m: 0.95 standing)
//   car:     wheel: the steering wheel's turn range (deg, min..max); rim: the fists to their rim spots while gripping
//            (cm, median / max); ten2: the fists' clock angles at rest (deg, left / right: -60 / 60 is 10 and 2);
//            look: the head's largest turn from the car's heading (deg, the shoulder check); pedal: the right ball to the
//            surface of the pad it is over (cm, median)
//   horse:   gaits: the seconds at a walk / trot / canter (weight >= 0.5); post: the pelvis's rise and fall over the
//            saddle at the trot (cm, p95 - p5) and its rate (rises a second); stir: the ankles over their treads (cm,
//            the largest miss against the planned 8.5); rein: the fists to their rein spots (cm, median); knee: the knees'
//            least spread out from the horse's centre line (cm)
//   lasso:   revs: the wrist's turns round the head while above it (the audit's measure); rate: those turns a second
//            over the overhead span; over: the overhead span (s); dir: the turn's sense from above (ccw / cw); loop: the
//            loop's largest radius (m); throw: the loop's flight (m, from the roper's spot to where it lands); caught:
//            the loop ends round the horns (yes / no)
//   tier1:   the judge's hard checks (pass, else the failing names); fails: every failing check of the hard checks +
//            smoothness, balance, feet_grounded, foot_sliding, timing
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { mountOf } from '../src/humanoid/mount.js';
import { MOUNT_CAR, MOUNT_HORSE, MOUNT_LASSO, MOUNT_ROW, carPad, carRim, mountRowAt } from '../src/humanoid/mountprops.js';
import { ballOf } from '../src/humanoid/ride.js';
import type { SeatLike } from '../src/humanoid/props.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface MountMetrics {
  sport: string; durS: number; prop: string; travel: number; vmax: number; seat: number; hipY: number;
  wheel: string; rim: number; rimMax: number; ten2: string; look: number; pedal: number;
  gaits: string; post: number; postRate: number; stir: number; rein: number; knee: number;
  revs: number; rate: number; over: number; dir: string; loop: number; throw: number; caught: string;
  tier1: string; fails: string;
}

const DT = 20;
const DEGR = 180 / Math.PI;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], p: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const fistOf = (f: FkResult, s: 'l' | 'r') => {
  const q = f.rot[`${s}_wrist`], k = s === 'l' ? 1 : -1;
  return f.pos[`${s}_wrist`].clone().addScaledVector(new Vector3(-k, 0, 0).applyQuaternion(q), 0.028).addScaledVector(new Vector3(0, -1, 0).applyQuaternion(q), 0.068);
};
const toLocal = (r: readonly number[], p: Vector3) => { const a = (-r[3] * Math.PI) / 180, dx = p.x - r[1], dz = p.z - r[2]; return new Vector3(dx * Math.cos(a) + dz * Math.sin(a), p.y, -dx * Math.sin(a) + dz * Math.cos(a)); };
const wrapD = (d: number) => { let x = d % 360; if (x > 180) x -= 360; if (x < -180) x += 360; return x; };

export function mountMetrics(clip: HumanoidClip, decision?: SequenceDecision): MountMetrics | undefined {
  const prompt = decision?.prompt ?? (clip as { prompt?: string }).prompt ?? '';
  const spec = mountOf(prompt);
  if (!spec) return undefined;
  const sport = spec.sport;
  const seat = ((clip as { seats?: SeatLike[] }).seats ?? []).find((s) => s.board && s.board.kind === sport);
  const path = seat?.board?.paths?.[0] ?? [];
  const frames: { t: number; f: FkResult; root: { x: number; y: number; z: number; yaw: number }; row?: number[] }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const s = sampleClip(clip, t); frames.push({ t, f: fkFull(s.joints, s.root), root: s.root, ...(path.length ? { row: mountRowAt(path, t) } : {}) }); }
  let travel = 0, vmax = 0;
  for (let i = 1; i < frames.length; i++) travel += Math.hypot(frames[i].root.x - frames[i - 1].root.x, frames[i].root.z - frames[i - 1].root.z);
  for (let i = 10; i < frames.length; i++) vmax = Math.max(vmax, Math.hypot(frames[i].root.x - frames[i - 10].root.x, frames[i].root.z - frames[i - 10].root.z) / ((10 * DT) / 1000));
  const out: MountMetrics = { sport, durS: r1(clip.durationMs / 1000), prop: seat ? 'yes' : 'no', travel: r1(travel), vmax: r1(vmax), seat: NaN, hipY: r2(med(frames.map((x) => x.f.pos.hips.y))), wheel: '-', rim: NaN, rimMax: NaN, ten2: '-', look: NaN, pedal: NaN, gaits: '-', post: NaN, postRate: NaN, stir: NaN, rein: NaN, knee: NaN, revs: NaN, rate: NaN, over: NaN, dir: '-', loop: NaN, throw: NaN, caught: '-', tier1: '', fails: '' };
  const S = 7;
  if (sport === 'car' && path.length) {
    const K = MOUNT_CAR;
    out.seat = r1(med(frames.map((x) => (x.f.pos.hips.y - 0.135 - K.seat) * 100)));
    const th = frames.map((x) => x.row![S]);
    out.wheel = `${Math.round(Math.min(...th))}..${Math.round(Math.max(...th))}`;
    // each fist's nearest rim spot (car frame) and its clock angle
    const rims: number[] = [], rest: { l: number[]; r: number[] } = { l: [], r: [] };
    let look = 0;
    for (const x of frames) {
      const r = x.row!;
      for (const s of ['l', 'r'] as const) {
        const p = toLocal(r, fistOf(x.f, s));
        let best = Infinity, bphi = 0;
        for (let phi = -180; phi < 180; phi += 2) { const d = carRim(phi, 0.012).p.distanceTo(p); if (d < best) { best = d; bphi = phi; } }
        rims.push(best * 100);
        if (Math.abs(r[S]) < 2 && x.t < 2000) rest[s].push(bphi);
      }
      const hq = x.f.rot.head, fw = new Vector3(0, 0, 1).applyQuaternion(hq);
      look = Math.max(look, Math.abs(wrapD(Math.atan2(fw.x, fw.z) * DEGR - r[3])));
    }
    // the right ball to the surface of the pad it is over (the gas or the brake: the nearer across)
    const ped: number[] = [];
    for (const x of frames) {
      const r = x.row!, b = toLocal(r, ballOf(x.f, 'r'));
      const pads = (['gas', 'brake'] as const).map((w, i) => carPad(w, r[S + 3 + i]));
      const pd = pads.reduce((a, c) => (Math.abs(b.x - c.c.x) < Math.abs(b.x - a.c.x) ? c : a));
      if (Math.abs(b.x - pd.c.x) > 0.05) continue;
      const n = new Vector3(0, Math.cos(pd.tilt * Math.PI / 180), -Math.sin(pd.tilt * Math.PI / 180));
      ped.push(Math.abs(b.clone().sub(pd.c).dot(n)) * 100);
    }
    out.pedal = r1(med(ped));
    out.rim = r1(med(rims)); out.rimMax = r1(Math.max(...rims));
    out.ten2 = `${Math.round(med(rest.l))}/${Math.round(med(rest.r))}`;
    out.look = Math.round(look);
  }
  if (sport === 'horse' && path.length) {
    const H = MOUNT_HORSE;
    const g = { walk: 0, trot: 0, canter: 0 };
    const rise: number[] = [], stir: number[] = [], rein: number[] = [], knee: number[] = [];
    let rises = 0, trotT = 0, up = false;
    for (const x of frames) {
      const r = x.row!;
      if (r[S] >= 0.5) g.walk += DT; if (r[S + 1] >= 0.5) g.trot += DT; if (r[S + 2] >= 0.5) g.canter += DT;
      const over = x.f.pos.hips.y - 0.135 - (H.seat + r[4]);
      if (r[S + 1] >= 0.8) { rise.push(over * 100); trotT += DT; if (!up && over > 0.05) { rises++; up = true; } if (up && over < 0.02) up = false; }
      for (const s of ['l', 'r'] as const) {
        stir.push(Math.abs(x.f.pos[`${s}_ankle`].y - (H.stirrup.y + r[4] + 0.085)) * 100);
        knee.push(Math.abs(toLocal(r, x.f.pos[`${s}_knee`]).x) * 100);
      }
      const P = S + MOUNT_ROW.horse.s;
      for (const [s, i] of [['l', 0], ['r', 1]] as const) rein.push(fistOf(x.f, s).distanceTo(new Vector3(r[P + 3 * i], r[P + 3 * i + 1], r[P + 3 * i + 2])) * 100);
    }
    out.seat = r1(med(frames.map((x) => (x.f.pos.hips.y - 0.135 - (H.seat + x.row![4])) * 100)));
    out.gaits = `${r1(g.walk / 1000)}/${r1(g.trot / 1000)}/${r1(g.canter / 1000)}`;
    out.post = r1(pct(rise, 0.95) - pct(rise, 0.05)); out.postRate = r2(rises / Math.max(1e-3, trotT / 1000));
    out.stir = r1(Math.max(...stir)); out.rein = r1(med(rein)); out.knee = r1(Math.min(...knee));
  }
  if (sport === 'lasso') {
    // the wrist's turns round the head while it is above the head (the audit's measure; prop or not)
    let ang: number | undefined, sum = 0, overMs = 0;
    for (const x of frames) {
      const w = x.f.pos.r_wrist, h = x.f.pos.head;
      if (w.y < h.y + 0.05) { ang = undefined; continue; }
      overMs += DT;
      const a = Math.atan2(w.z - h.z, w.x - h.x) * DEGR;
      if (ang !== undefined) sum += wrapD(a - ang);
      ang = a;
    }
    // (atan2(z, x) from above, x left / z ahead: + is counterclockwise seen from above)
    out.revs = r2(Math.abs(sum) / 360); out.over = r1(overMs / 1000); out.rate = r2(Math.abs(sum) / 360 / Math.max(1e-3, overMs / 1000));
    out.dir = Math.abs(sum) < 36 ? '-' : sum < 0 ? 'ccw' : 'cw';
    if (path.length) {
      const P = S + MOUNT_ROW.lasso.s;
      let loop = 0;
      for (const x of frames) loop = Math.max(loop, x.row![S + 1]);
      const last = frames[frames.length - 1].row!;
      const c = new Vector3(last[P + 6], last[P + 7], last[P + 8]), dm = new Vector3(last[P + 9], last[P + 10], last[P + 11]);
      const horns = dm.clone().add(new Vector3(0, MOUNT_LASSO.dummy.horns, 0));
      out.loop = r2(loop); out.throw = r1(Math.hypot(c.x - last[1], c.z - last[2]));
      out.caught = last[S] === 3 && Math.hypot(c.x - horns.x, c.z - horns.z) < 0.45 && last[S + 1] < 0.3 ? 'yes' : 'no';
    }
  }
  const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), decision);
  const hard = res.filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => r.name);
  out.tier1 = hard.length ? hard.join('+') : 'pass';
  out.fails = res.filter((r) => !r.pass && ((HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) || ['smoothness', 'balance', 'feet_grounded', 'foot_sliding', 'timing'].includes(r.name))).map((r) => r.name).join('+') || '-';
  return out;
}

const isMain = process.argv[1]?.endsWith('mount-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, MountMetrics | undefined> = {};
  const colsOf = (s: string): (keyof MountMetrics)[] => ['durS', 'prop', 'travel', 'vmax', 'seat', 'hipY', ...(s === 'car' ? ['wheel', 'rim', 'rimMax', 'ten2', 'look', 'pedal'] : s === 'horse' ? ['gaits', 'post', 'postRate', 'stir', 'rein', 'knee'] : ['revs', 'rate', 'over', 'dir', 'loop', 'throw', 'caught']) as (keyof MountMetrics)[], 'tier1', 'fails'];
  let head = '';
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = mountMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    if (!m) { console.log(`${name}: (not a mount prompt)`); continue; }
    const cols = colsOf(m.sport);
    const h = ['run'.padEnd(30), ...cols.map((c) => String(c).padStart(8))].join(' ');
    if (h !== head) { console.log(h); head = h; }
    console.log([name.slice(0, 30).padEnd(30), ...cols.map((c) => { const v = m[c]; return String(typeof v === 'number' && Number.isNaN(v) ? '-' : v).padStart(8); })].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
