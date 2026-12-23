// Household chore metrics (docs/chores.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/chores-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir> (a quick check of the same decisions; the after numbers are fresh UI runs).
// Measured from the sampled pose (10 ms samples) and the clip's props (clip.seats / clip.held / clip.chore, props.ts
// CHORE_PROPS / CHORE_HAND); a column that needs a prop the before runs do not have is "-":
//   circ:   turns of the working hand (the sponge; no sponge: the working wrist) about its own 1.2 s sliding mean in the
//           plane facing the eyes, unwrapped angle / 2 pi, counted where the radius is >= 1.5 cm (the scrub circles)
//   tool:   the hand-to-tool contact (cm, median over the work): dishes the sponge's face to the plate's face (scrubbing);
//           iron the soleplate to the cloth (stroking); fold the pinch to the folding edge (the fold lifts); water the
//           rose to its pot's centre, horizontally (pouring)
//   strk:   iron: strokes (reversals of the working wrist along the board, >= 8 cm); dishes: plates racked
//   len:    iron: median stroke length (cm, extreme to extreme)
//   onCl:   iron: share of the clip the soleplate is on the cloth (within 1.5 cm of it)
//   folds:  fold: the folds done (the side strips and the half laid over, each reaching flat), "+shake" / "+stack"
//   tilt:   water: the can's largest tilt from upright (deg); pour: seconds poured (tilted past 25 deg); move: the pelvis's
//           travel (m) between the pours
//   tier1:  the judge's hard checks (pass, else the failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import { handPoint } from '../src/humanoid/groom.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { CHORE_HAND, CHORE_PROPS, SHIRT_HINGE, chorePlacement, clothAt, type HeldLike } from '../src/humanoid/props.js';
import { choreOf } from '../src/humanoid/chores.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface ChoreMetrics { durS: number; circ: string; tool: string; strk: string; len: string; onCl: string; folds: string; tilt: string; pour: string; move: string; tier1: string }

const DT = 10;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const f1 = (x: number) => (Number.isFinite(x) ? (Math.round(x * 10) / 10).toFixed(1) : '-');
interface SeatL { kind: string; x: number; z: number; yaw: number; h: number; chore?: { m: number; pots?: number[][] } }
interface ChoreL { kind: string; t0: number; t1: number; plates?: number[][]; pours?: number[][]; folds?: { kind: string; t0: number; t1: number }[]; steps?: number[][]; shift?: number[]; stacked?: number }

/** Extreme-to-extreme reversals of a signal with hysteresis h: [count, the swings' lengths]. */
function swings(xs: number[], h: number): [number, number[]] {
  const ext: number[] = [];
  let dir = 0, hi = xs[0], lo = xs[0];
  for (const x of xs) {
    if (x > hi) hi = x;
    if (x < lo) lo = x;
    if (dir >= 0 && hi - x >= h) { ext.push(hi); dir = -1; lo = x; hi = x; }
    else if (dir <= 0 && x - lo >= h) { ext.push(lo); dir = 1; hi = x; lo = x; }
  }
  const lens = ext.slice(1).map((v, i) => Math.abs(v - ext[i]));
  return [Math.max(0, ext.length - 1), lens];
}

export function choreMetrics(clip: HumanoidClip, decision?: SequenceDecision): ChoreMetrics {
  const prompt = decision?.prompt ?? clip.prompt ?? '';
  const kind = choreOf(prompt)?.kind ?? 'other';
  const seats = (clip as { seats?: SeatL[] }).seats ?? [];
  const held = (clip as { held?: HeldLike[] }).held ?? [];
  const ch = (clip as { chore?: ChoreL[] }).chore?.[0];
  const side: 'l' | 'r' = (held.find((h) => h.object === 'sponge' || h.object === 'iron' || h.object === 'can')?.side as 'l' | 'r') ?? (decision?.beats.some((b) => b.hand === 'left') && !decision?.beats.some((b) => b.hand === 'right') ? 'l' : 'r');
  const seat = seats.find((x) => ['sink', 'ironing', 'laundry', 'plants'].includes(x.kind));
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => { const sm = sampleClip(clip, i * DT); return fkFull(sm.joints, sm.root); });
  const at = (h: HeldLike, i: number) => chorePlacement(h, i * DT, F[i] as unknown as Parameters<typeof chorePlacement>[2]);
  const inW = (i: number, w?: number[][]) => !!w?.some(([a, b]) => i * DT >= a && i * DT <= b);
  // the circles: the working hand (the sponge's face, else the wrist) about its sliding mean, in the plane facing the eyes
  const sponge = held.find((h) => h.object === 'sponge');
  const hp = F.map((f) => (sponge ? handPoint(f, side, CHORE_HAND.sponge.face) : f.pos[`${side}_wrist`].clone()));
  let turns = 0;
  {
    const W = Math.round(600 / DT);
    let prev: number | undefined, acc = 0;
    for (let i = W; i < n - W; i++) {
      const mean = new Vector3();
      for (let q = i - W; q <= i + W; q++) mean.add(hp[q]);
      mean.multiplyScalar(1 / (2 * W + 1));
      const eye = F[i].pos.head;
      const d = hp[i].clone().sub(mean);
      const nrm = mean.clone().sub(eye).normalize(), a = new Vector3().crossVectors(nrm, new Vector3(0, 1, 0)).normalize(), b = new Vector3().crossVectors(a, nrm);
      const x = d.dot(a), y = d.dot(b);
      if (Math.hypot(x, y) < 0.015) { prev = undefined; continue; }
      const ang = Math.atan2(y, x);
      if (prev !== undefined) { let da = ang - prev; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; acc += da; turns = Math.max(turns, Math.abs(acc)); }
      prev = ang;
    }
    turns /= 2 * Math.PI;
  }
  let tool = NaN, strk = '-', len = '-', onCl = '-', folds = '-', tilt = '-', pour = '-', move = '-';
  if (kind === 'dishes') {
    const plates = held.filter((h) => h.object === 'plate');
    const ds: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = plates.find((h) => i * DT >= h.t0 && i * DT <= h.t1);
      if (!p || !sponge) continue;
      const pl = at(p, i), N = new Vector3(0, 1, 0).applyQuaternion(pl.quat);
      const sp = hp[i];
      // (scrubbing: the sponge within the plate's rim)
      if (sp.clone().sub(pl.pos).projectOnPlane(N).length() > CHORE_PROPS.plate.r) continue;
      ds.push(Math.abs(sp.clone().sub(pl.pos).dot(N)) - CHORE_PROPS.plate.t / 2);
    }
    tool = med(ds) * 100;
    strk = String(ch?.plates?.length ?? 0);
  } else if (kind === 'iron') {
    const iron = held.find((h) => h.object === 'iron');
    const top = CHORE_PROPS.board.top + 0.004;
    const xs: number[] = [];
    let on = 0;
    const ds: number[] = [];
    const axis = new Vector3(1, 0, 0).applyAxisAngle(new Vector3(0, 1, 0), ((seat?.yaw ?? 0) * Math.PI) / 180);
    for (let i = 0; i < n; i++) {
      xs.push(F[i].pos[`${side}_wrist`].dot(axis));
      if (!iron) continue;
      const sole = at(iron, i).pos;
      const d = Math.abs(sole.y - top);
      if (d < 0.015) on++;
      if (!inW(i, ch?.shift ? [ch.shift] : undefined)) ds.push(d);
    }
    const [c, ls] = swings(xs, 0.08);
    strk = String(c); len = f1(med(ls) * 100);
    tool = med(ds) * 100;
    onCl = iron ? `${Math.round((on / n) * 100)}%` : '-';
  } else if (kind === 'fold') {
    const sh = held.find((h) => h.object === 'shirt');
    if (sh?.cloth) {
      const S = CHORE_PROPS.shirt, hx = SHIRT_HINGE.x, hy = SHIRT_HINGE.y;
      const ds: number[] = [];
      for (const fw of ch?.folds ?? []) {
        for (let i = Math.ceil(fw.t0 / DT); i <= Math.floor(fw.t1 / DT) && i < n; i++) {
          const c = clothAt(sh.cloth.path, i * DT);
          const pl = at(sh, i);
          const W = (p: Vector3) => p.applyQuaternion(pl.quat).add(pl.pos);
          if (fw.kind === 'side') {
            for (const [sx, v, hand] of [[1, c.sl, 'l'], [-1, c.sr, 'r']] as const) {
              if (v <= 0.02 || v >= 0.7) continue;
              const th = Math.PI * v, r = S.sw - 0.012;
              const e = W(new Vector3(sx * (hx + r * Math.cos(th)), -0.24, r * Math.sin(th)));
              ds.push(handPoint(F[i], hand, CHORE_HAND.pinch).distanceTo(e));
            }
          } else if (c.half > 0.02 && c.half < 0.68) {
            const th = Math.PI * c.half;
            for (const [sx, hand] of [[1, 'l'], [-1, 'r']] as const) {
              const e = W(new Vector3(sx * 0.06, hy - hy * Math.cos(th), -hy * Math.sin(th)));
              ds.push(handPoint(F[i], hand, CHORE_HAND.pinch).distanceTo(e));
            }
          }
        }
      }
      tool = med(ds) * 100;
      const end = clothAt(sh.cloth.path, clip.durationMs);
      const done = (end.sl > 0.98 ? 1 : 0) + (end.sr > 0.98 ? 1 : 0) + (end.half > 0.98 ? 1 : 0);
      const shook = sh.cloth.path.some((r) => r[5] > 0.5);
      folds = `${done}${shook ? '+shake' : ''}${end.go > 0.98 ? '+stack' : ''}`;
    } else folds = '0';
  } else if (kind === 'water') {
    const can = held.find((h) => h.object === 'can');
    if (can) {
      let mx = 0, poured = 0;
      const ds: number[] = [];
      const pots = (seat?.chore?.pots ?? []).map(([x, z]) => {
        const y = ((seat!.yaw ?? 0) * Math.PI) / 180;
        return new Vector3(seat!.x + x * Math.cos(y) + z * Math.sin(y), 0, seat!.z - x * Math.sin(y) + z * Math.cos(y));
      });
      for (let i = 0; i < n; i++) {
        const pl = at(can, i);
        const up = new Vector3(0, 1, 0).applyQuaternion(pl.quat);
        const a = (Math.acos(Math.max(-1, Math.min(1, up.y))) * 180) / Math.PI;
        mx = Math.max(mx, a);
        if (a > 25) {
          poured++;
          const rose = handPoint(F[i], can.side as 'l' | 'r', CHORE_HAND.can.spout.tip);
          if (pots.length) ds.push(Math.min(...pots.map((p) => Math.hypot(rose.x - p.x, rose.z - p.z))));
        }
      }
      tilt = f1(mx); pour = f1((poured * DT) / 1000); tool = med(ds) * 100;
    }
    const hx = F.map((f) => f.pos.hips.clone().setY(0));
    move = f1(hx[0].distanceTo(hx[n - 1]));
  }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  return { durS: Math.round(clip.durationMs / 100) / 10, circ: f1(turns), tool: f1(tool), strk, len, onCl, folds, tilt, pour, move, tier1: fails.length ? fails.join('+') : 'pass' };
}

const isMain = process.argv[1]?.endsWith('chores-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a) => a.endsWith('.json') && a !== jsonOut);
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, ChoreMetrics> = {};
  const cols: (keyof ChoreMetrics)[] = ['durS', 'circ', 'tool', 'strk', 'len', 'onCl', 'folds', 'tilt', 'pour', 'move', 'tier1'];
  console.log(['run'.padEnd(30), ...cols.map((c) => String(c).padStart(7))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = choreMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.padEnd(30), ...cols.map((c) => String(m[c]).padStart(7))].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
