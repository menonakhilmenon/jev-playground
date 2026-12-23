// Desk / table / counter task metrics (docs/table.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/table-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir> (a quick check of the same decisions; the after numbers are fresh UI runs).
// Measured from the sampled pose (10 ms samples) and the clip's props (clip.seats / clip.held, props.ts TABLE_PROPS /
// TABLE_HAND), so the before runs (no props) are measured the same way where a column does not need a prop:
//   seated: share of the clip seated (the pelvis 0.50-0.66 m up, the feet >= 30 cm ahead of it)
//   kb:     typing: median distance (cm) of the palms to the keyboard's top (both hands, the frames on the keys); "-" no keyboard
//   tap/s:  keystroke rate: down-up reversals of the wrists' height >= 3 mm (both hands) per second of the clip
//   gaze:   typing: share of the clip the eyes are within 12 deg of the monitor's centre; "-" no monitor
//   stirR:  stirring: median radius (cm) of the ladle's bowl about the pot's centre while it is in the pot (no pot: of the
//           working wrist's horizontal path about its mean, a 1.5 s window, sliding)
//   rev/s:  stirring: the bowl's turns about the pot's centre per second in the pot (no pot: the wrist's about that mean
//           per second of the clip; unwrapped angle / 2 pi)
//   inPot:  share of the clip the ladle's bowl is inside the pot (radius and height); "-" no pot / ladle
//   mouth:  contacts at the mouth: episodes the held thing's point (the fork's tines, the spoon's bowl, the cup's rim; no
//           prop: the working hand's fingertips) is within 3 cm of the lips (a gap >= 300 ms between episodes)
//   bites:  eating: the contacts preceded (since the last one) by the point going >= 25 cm below the lips (back to the plate)
//   pitch:  drinking: the head's pitch (deg, + = tipped back; the face's forward axis over horizontal) at the contacts, median
//   lips:   drinking: median distance (cm) of the cup's rim (no cup: the fingertips) to the lips at the contacts' closest
//   tier1:  the judge's hard checks (pass, else the failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { TABLE_HAND, TABLE_PROPS, utensilPoint } from '../src/humanoid/props.js';
import { MOUTH } from '../src/humanoid/table.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface TableMetrics { durS: number; seated: string; kb: string; tap: number; gaze: string; stirR: string; rev: string; inPot: string; mouth: number; bites: string; pitch: string; lips: string; tier1: string }

const DT = 10;
const DEGF = 180 / Math.PI;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const f1 = (x: number) => (Number.isFinite(x) ? (Math.round(x * 10) / 10).toFixed(1) : '-');
type Kind = 'type' | 'stir' | 'eat' | 'drink' | 'other';
function kindOf(p: string): Kind {
  const s = p.toLowerCase();
  if (/\btyp|keyboard|computer|laptop/.test(s)) return 'type';
  if (/\bstir|\bcook|\bpot\b/.test(s)) return 'stir';
  if (/\beat|\bfork|\bsoup|\bspoon/.test(s)) return 'eat';
  if (/\bdrink|\bsip|\bcup\b|\bmug\b|\bglass\b|\bcoffee|\btea\b/.test(s)) return 'drink';
  return 'other';
}
interface SeatL { kind: string; x: number; z: number; yaw: number; h: number }
interface HeldL { object: string; side: 'l' | 'r' }

/** Down-up reversals of a signal with hysteresis `h`. */
function reversals(xs: number[], h: number): number {
  let n = 0, dir = 0, ext = xs[0];
  for (const x of xs) {
    if (dir >= 0) { if (x > ext) ext = x; else if (ext - x >= h) { if (dir > 0) n++; dir = -1; ext = x; } }
    if (dir < 0) { if (x < ext) ext = x; else if (x - ext >= h) { dir = 1; ext = x; } }
    if (dir === 0 && Math.abs(x - ext) >= h) { dir = x > ext ? 1 : -1; ext = x; }
  }
  return n;
}

export function tableMetrics(clip: HumanoidClip, decision?: SequenceDecision): TableMetrics {
  const prompt = decision?.prompt ?? clip.prompt ?? '';
  const kind = kindOf(prompt);
  const seats = ((clip as { seats?: SeatL[] }).seats ?? []);
  const held = ((clip as { held?: HeldL[] }).held ?? []);
  const seat = seats.find((x) => ['computer', 'writing', 'dining', 'dining_soup', 'stove'].includes(x.kind));
  const ut = held.find((h) => ['fork', 'spoon', 'ladle', 'cup', 'mug', 'glass', 'pen'].includes(h.object));
  const side: 'l' | 'r' = ut?.side ?? (decision?.beats.some((b) => b.hand === 'left') && !decision?.beats.some((b) => b.hand === 'right') ? 'l' : 'r');
  /** A seat-frame point in the world. */
  const W = (lx: number, ly: number, lz: number) => {
    const y = ((seat?.yaw ?? 0) * Math.PI) / 180, c = Math.cos(y), s = Math.sin(y);
    return new Vector3(seat!.x + lx * c + lz * s, ly, seat!.z - lx * s + lz * c);
  };
  const T = TABLE_PROPS;
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const sm = sampleClip(clip, i * DT);
    const f = fkFull(sm.joints, sm.root);
    const P = f.pos;
    const pt = (j: keyof typeof P, v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[j]).add(P[j]);
    const hand = (sd: 'l' | 'r', e: readonly number[]) => {
      const q = f.rot[`${sd}_wrist`], o = P[`${sd}_wrist`];
      return o.clone().addScaledVector(new Vector3(sd === 'l' ? -1 : 1, 0, 0).applyQuaternion(q), e[0]).addScaledVector(new Vector3(0, -1, 0).applyQuaternion(q), e[1]).addScaledVector(new Vector3(0, 0, 1).applyQuaternion(q), e[2]);
    };
    const yaw = (sm.root.yaw * Math.PI) / 180, fw = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const ank = P.l_ankle.clone().add(P.r_ankle).multiplyScalar(0.5);
    const seated = P.hips.y > 0.5 && P.hips.y < 0.66 && ank.clone().sub(P.hips).dot(fw) > 0.3;
    const mouth = pt('head', MOUTH);
    const eye = pt('head', [0, 0.1, 0.06]);
    const look = new Vector3(0, 0, 1).applyQuaternion(f.rot.head).normalize();
    const eff = ut ? hand(ut.side, ut.object === 'cup' || ut.object === 'mug' || ut.object === 'glass' ? TABLE_HAND[ut.object].lip : utensilPoint(ut.object as 'fork')) : hand(side, [0, 0.11, 0.005]);
    return { P, seated, mouth, eye, look, eff, palm: { l: hand('l', [0, 0.06, 0.005]), r: hand('r', [0, 0.06, 0.005]) }, wrist: { l: P.l_wrist.clone(), r: P.r_wrist.clone() } };
  });
  const durS = clip.durationMs / 1000;
  const seatedShare = F.filter((x) => x.seated).length / n;
  // typing
  let kb = '-', gaze = '-';
  if (seat?.kind === 'computer') {
    const K = T.keyboard, c = W(0, T.desk.top + K.h, T.desk.near + K.z);
    const ds: number[] = [];
    for (const x of F) for (const sd of ['l', 'r'] as const) {
      const p = x.palm[sd];
      // distance to the keyboard's top face (a box 44 x 14 cm)
      const lx = Math.max(0, Math.abs(p.x - c.x) - K.w / 2), lz = Math.max(0, Math.abs(p.z - c.z) - K.d / 2);
      const d = Math.hypot(lx, lz, p.y - c.y);
      if (d < 0.1) ds.push(d);
    }
    kb = f1(med(ds) * 100);
    const scr = W(0, T.desk.top + T.monitor.y, T.desk.near + T.monitor.z);
    gaze = `${Math.round((F.filter((x) => x.look.angleTo(scr.clone().sub(x.eye)) * DEGF < 12).length / n) * 100)}%`;
  }
  const tap = Math.round(((reversals(F.map((x) => x.wrist.l.y), 0.003) + reversals(F.map((x) => x.wrist.r.y), 0.003)) / durS) * 10) / 10;
  // stirring
  let stirR = '-', rev = '-', inPot = '-';
  if (kind === 'stir') {
    const w = F.map((x) => x.wrist[side]);
    const win = Math.round(1500 / DT);
    const rs: number[] = [];
    let ang = 0, prev: number | undefined;
    const stirFrames: number[] = [];
    for (let i = 0; i + win < n; i += Math.round(win / 3)) {
      const seg = w.slice(i, i + win);
      const cx = seg.reduce((a, p) => a + p.x, 0) / seg.length, cz = seg.reduce((a, p) => a + p.z, 0) / seg.length;
      rs.push(med(seg.map((p) => Math.hypot(p.x - cx, p.z - cz))));
    }
    // the turns: the angle about a 1.5 s running centre, unwrapped (only while the wrist is on a circle >= 1.5 cm)
    for (let i = 0; i < n; i++) {
      const a0 = Math.max(0, i - win / 2), a1 = Math.min(n, i + win / 2);
      const seg = w.slice(a0, a1);
      const cx = seg.reduce((a, p) => a + p.x, 0) / seg.length, cz = seg.reduce((a, p) => a + p.z, 0) / seg.length;
      const r = Math.hypot(w[i].x - cx, w[i].z - cz);
      if (r < 0.015) { prev = undefined; continue; }
      const a = Math.atan2(w[i].z - cz, w[i].x - cx);
      if (prev !== undefined) { let d = a - prev; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; ang += d; stirFrames.push(i); }
      prev = a;
    }
    stirR = f1(med(rs) * 100);
    rev = (Math.abs(ang) / (2 * Math.PI) / durS).toFixed(2);
    if (seat?.kind === 'stove' && ut?.object === 'ladle') {
      const c = W(T.pot.x, T.stove.top, T.stove.near + T.pot.z);
      const inside = F.map((x) => Math.hypot(x.eff.x - c.x, x.eff.z - c.z) < T.pot.r && x.eff.y > c.y && x.eff.y < c.y + T.pot.h);
      inPot = `${Math.round((inside.filter(Boolean).length / n) * 100)}%`;
      // with a pot: the ladle's bowl about the pot's centre, over the frames it is in the pot
      const rr: number[] = [];
      let turn = 0, pa: number | undefined, nIn = 0;
      F.forEach((x, i) => {
        if (!inside[i]) { pa = undefined; return; }
        nIn++;
        rr.push(Math.hypot(x.eff.x - c.x, x.eff.z - c.z));
        const a = Math.atan2(x.eff.z - c.z, x.eff.x - c.x);
        if (pa !== undefined) { let d = a - pa; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; turn += d; }
        pa = a;
      });
      if (nIn > 10) { stirR = f1(med(rr) * 100); rev = (Math.abs(turn) / (2 * Math.PI) / (nIn * DT / 1000)).toFixed(2); }
    }
  }
  // contacts at the mouth
  const near = F.map((x) => x.eff.distanceTo(x.mouth));
  const eps: [number, number][] = [];
  let open: number | undefined, lastEnd = -1e9;
  near.forEach((d, i) => {
    if (d < (ut?.object === 'ladle' ? 0.045 : 0.03)) { if (open === undefined) { if (eps.length && (i - lastEnd) * DT < 300) open = eps.pop()![0]; else open = i; } }
    else if (open !== undefined) { eps.push([open, i]); lastEnd = i; open = undefined; }
  });
  if (open !== undefined) eps.push([open, n - 1]);
  let bites = 0, prevEnd = 0;
  for (const [a] of eps) {
    if (F.slice(prevEnd, a).some((x) => x.mouth.y - x.eff.y >= 0.25)) bites++;
    prevEnd = a;
  }
  const pitches: number[] = [], lips: number[] = [];
  for (const [a, b] of eps) {
    const mid = F.slice(a, b + 1);
    pitches.push(med(mid.map((x) => Math.asin(Math.max(-1, Math.min(1, x.look.y))) * DEGF)));
    lips.push(Math.min(...near.slice(a, b + 1)));
  }
  if (kind === 'drink' && !eps.length) lips.push(Math.min(...near));
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  return {
    durS: Math.round(durS * 10) / 10, seated: `${Math.round(seatedShare * 100)}%`, kb, tap, gaze, stirR, rev, inPot, mouth: eps.length,
    bites: kind === 'eat' ? String(bites) : '-', pitch: kind === 'drink' ? f1(med(pitches)) : '-', lips: kind === 'drink' ? f1(med(lips) * 100) : '-',
    tier1: fails.length ? fails.join('+') : 'pass',
  };
}

const isMain = process.argv[1]?.endsWith('table-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a) => a.endsWith('.json') && a !== jsonOut);
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, TableMetrics> = {};
  const cols: (keyof TableMetrics)[] = ['durS', 'seated', 'kb', 'tap', 'gaze', 'stirR', 'rev', 'inPot', 'mouth', 'bites', 'pitch', 'lips', 'tier1'];
  console.log(['run'.padEnd(34), ...cols.map((c) => String(c === 'tap' ? 'tap/s' : c === 'rev' ? 'rev/s' : c).padStart(7))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    const decision = run.decision;
    let clip = run.clip;
    if (compile) { clip = compile(decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = tableMetrics(clip, decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.padEnd(34), ...cols.map((c) => String(m[c]).padStart(7))].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
