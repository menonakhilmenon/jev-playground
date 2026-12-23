// Door metrics (docs/door.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/door-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>.
// Per clip (8 ms samples of the played clip, sampleClip):
//   door:    the door drawn (clip.door / a 'door' seat): its swing and handle ('-' = no door)
//   open:    the leaf's opening range (deg, the largest |turn| of the drawn leaf), and closed again at the end ('shut')
//   hand:    the busy hand's palm to the handle's grip point over the clip's grip windows on a handle (cm, median / p90),
//            and the share within 3 cm ('-' = no door)
//   pen:     the body's deepest penetration of the leaf / the jambs / the wall stubs (cm; capsules on the bones: torso
//            r 12 cm, head 10, upper arm 5, forearm 4, thigh 7, shin 5, foot 4), the busy forearm and hand left out
//            inside its contact windows (on the handle, the knock, the key); and the share of frames over 2 cm; without a
//            drawn door, against a closed one where the staging puts it ('v': virtual)
//   through: the pelvis's travel along the door's normal (m) from the start to the end, and whether it ends past the
//            wall plane (+0.4 m: 'thru'); without a door the plane is the staged one's (1.36 m ahead of the start)
//   knocks:  raps counted on the busy wrist: forward-and-back strokes of >= 2.5 cm (the wrist above 1.2 m) whose
//            forward end is within 2.5 cm of the deepest one of their burst
//   tier1:   the judge's hard checks (pass, else the failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { DOOR, handleGrip, pathAt, type ClipDoor, type DoorGeo } from '../src/humanoid/door.js';
import type { HumanoidClip, JointName, SequenceDecision } from '../src/humanoid/types.js';

export interface DoorMetrics { kind: string; durS: number; door: string; open: string; hand: string; pen: string; through: string; knocks: number; tier1: string }

const DT = 8;
const DEG = Math.PI / 180;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };

/** An oriented box (the door's local frame): centre, half extents, turn about +y (deg). */
interface Box { c: Vector3; h: Vector3; yaw: number }
function boxDist(b: Box, p: Vector3): number {
  const q = yawV(-b.yaw, p.clone().sub(b.c));
  const d = V(Math.abs(q.x) - b.h.x, Math.abs(q.y) - b.h.y, Math.abs(q.z) - b.h.z);
  const out = V(Math.max(d.x, 0), Math.max(d.y, 0), Math.max(d.z, 0)).length();
  return out + Math.min(Math.max(d.x, d.y, d.z), 0);
}
/** The door's solids at a leaf turn (deg): the leaf, the two jambs, the head and the two wall stubs (local frame). */
function solids(hs: number, turn: number): Box[] {
  const half = DOOR.open / 2, H = V(hs * (DOOR.leaf / 2), 0, 0);
  const lc = V(-hs * (DOOR.leaf / 2), DOOR.h / 2, 0);
  const leaf: Box = { c: H.clone().add(yawV(turn, lc)), h: V(DOOR.leaf / 2, DOOR.h / 2, DOOR.t / 2), yaw: turn };
  const o: Box[] = [leaf];
  for (const sg of [-1, 1]) {
    o.push({ c: V(sg * (half + DOOR.jamb / 2), (DOOR.h + DOOR.jamb) / 2, 0), h: V(DOOR.jamb / 2, (DOOR.h + DOOR.jamb) / 2, DOOR.depth / 2), yaw: 0 });
    o.push({ c: V(sg * (half + DOOR.jamb + DOOR.stub / 2), DOOR.wallH / 2, 0), h: V(DOOR.stub / 2, DOOR.wallH / 2, DOOR.depth / 2 - 0.01), yaw: 0 });
  }
  o.push({ c: V(0, DOOR.h + DOOR.jamb / 2 + (DOOR.wallH - DOOR.h - DOOR.jamb) / 2, 0), h: V(DOOR.open / 2, (DOOR.wallH - DOOR.h) / 2, DOOR.depth / 2), yaw: 0 });
  return o;
}
type Seg = [JointName, JointName, number, string];
const SEGS = (s: 'l' | 'r'): Seg[] => [
  ['hips', 'spine', 0.12, 'torso'], ['spine', 'chest', 0.12, 'torso'], ['chest', 'neck', 0.1, 'torso'], ['neck', 'head', 0.06, 'head'],
  ...(['l', 'r'] as const).flatMap((d): Seg[] => [[`${d}_shoulder` as JointName, `${d}_elbow` as JointName, 0.05, d === s ? 'busyUpper' : 'arm'], [`${d}_elbow` as JointName, `${d}_wrist` as JointName, 0.04, d === s ? 'busyFore' : 'arm'], [`${d}_hip` as JointName, `${d}_knee` as JointName, 0.07, 'leg'], [`${d}_knee` as JointName, `${d}_ankle` as JointName, 0.05, 'leg']]),
];

export function doorMetrics(clip: HumanoidClip, decision: SequenceDecision): DoorMetrics {
  const cd = ((clip as { door?: ClipDoor[] }).door ?? [])[0];
  const seat = ((clip as { seats?: { kind: string; x: number; z: number; yaw: number; door?: { hinge: 1 | -1; handle: 'lever' | 'knob'; path: number[][]; press: number[][] } }[] }).seats ?? []).find((x) => x.kind === 'door');
  const hand = (decision.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right') === 'left' ? 'l' : 'r') as 'l' | 'r';
  const s: 'l' | 'r' = cd?.side ?? hand;
  const frames: { t: number; f: FkResult }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const x = sampleClip(clip, t); frames.push({ t, f: fkFull(x.joints, x.root) }); }
  // the door's frame (world -> local): without a door, the staged one's place ahead of the start
  const r0 = frames[0].f.pos.hips;
  const dx = seat?.x ?? r0.x, dz = seat?.z ?? r0.z + DOOR.dist, dyaw = seat?.yaw ?? 0;
  const loc = (p: Vector3) => yawV(-dyaw, V(p.x - dx, p.y, p.z - dz));
  // open
  let open = '-';
  if (seat?.door) {
    const m = Math.max(...seat.door.path.map((x) => Math.abs(x[1])));
    const end = Math.abs(pathAt(seat.door.path, clip.durationMs));
    open = `${Math.round(m)}${end < 1 ? ' shut' : ` ${Math.round(end)}`}`;
  }
  // hand on the handle
  let handS = '-';
  if (seat?.door && cd) {
    const G: DoorGeo = { z: 0, hs: seat.door.hinge, sigma: cd.door.sigma, handle: seat.door.handle, push: cd.swing === 'push' };
    const e: number[] = [];
    for (const fr of frames) {
      const g = cd.grips.find(([a, b]) => fr.t >= a && fr.t <= b);
      if (!g || (cd.events.key && Math.abs(g[0] - cd.events.key.in) < 2)) continue;
      const turn = pathAt(seat.door.path, fr.t);
      // the inside lever when closing it behind (the same face, from the other side of the leaf)
      const want = handleGrip(G, Math.abs(turn), 1, pathAt(seat.door.press, fr.t));
      e.push(loc(handPoint(fr.f, s, PALM_PT)).distanceTo(want) * 100);
    }
    if (e.length) handS = `${r1(med(e))}/${r1(pct(e, 0.9))} ${Math.round((e.filter((x) => x <= 3).length / e.length) * 100)}%`;
  }
  // penetration
  // (without a door: a closed one where the staging puts it, so walking 'through' it shows)
  let pen = '-';
  {
    const hinge = seat?.door?.hinge ?? (s === 'l' ? -1 : 1);
    const path = seat?.door?.path ?? [[0, 0]];
    const contact = (t: number) => (cd?.grips ?? []).some(([a, b]) => t >= a - 150 && t <= b + 150) || (cd?.events.knocks ?? []).some((k) => Math.abs(t - k) < 400);
    let worst = 0, over = 0;
    for (const fr of frames) {
      const B = solids(hinge, pathAt(path, fr.t));
      let m = 0;
      for (const [a, b, r, tag] of SEGS(s)) {
        if (tag === 'busyFore' && contact(fr.t)) continue;
        const pa = loc(fr.f.pos[a]), pb = loc(fr.f.pos[b]);
        for (let i = 0; i <= 4; i++) { const p = pa.clone().lerp(pb, i / 4); for (const bx of B) { const d = r - boxDist(bx, p); if (d > m) { m = d; if (process.env.DOOR_DEBUG && d > 0.02) console.log('  pen', fr.t, a, b, tag, Math.round(d * 1000) / 10, B.indexOf(bx)); } } }
      }
      if (!contact(fr.t)) {
        const p = loc(handPoint(fr.f, s, PALM_PT));
        for (const bx of B) m = Math.max(m, 0.035 - boxDist(bx, p));
      }
      const po = loc(handPoint(fr.f, s === 'l' ? 'r' : 'l', PALM_PT));
      for (const bx of B) m = Math.max(m, 0.035 - boxDist(bx, po));
      worst = Math.max(worst, m);
      if (m > 0.02) over++;
    }
    pen = `${r1(worst * 100)} ${Math.round((over / frames.length) * 100)}%${seat?.door ? '' : 'v'}`;
  }
  // travel through the doorway
  const zs = frames.map((x) => loc(x.f.pos.hips).z);
  const travel = zs[zs.length - 1] - zs[0];
  const through = `${r1(travel)}${zs[zs.length - 1] > 0.4 ? ' thru' : ''}`;
  // knocks on the busy wrist: strokes toward the door (local +z) and back
  let knocks = 0;
  {
    const w = frames.map((x) => ({ t: x.t, p: loc(x.f.pos[`${s}_wrist`]) }));
    // turning points of z (forward maxima / minima), above 1.2 m
    const ext: { i: number; max: boolean }[] = [];
    for (let i = 1; i < w.length - 1; i++) {
      const a = w[i - 1].p.z, b = w[i].p.z, c = w[i + 1].p.z;
      if (b >= a && b > c) ext.push({ i, max: true });
      else if (b <= a && b < c) ext.push({ i, max: false });
    }
    const strokes: { i: number; z: number }[] = [];
    for (let e = 1; e < ext.length - 1; e++) {
      if (!ext[e].max || w[ext[e].i].p.y < 1.2) continue;
      const z = w[ext[e].i].p.z, before = w[ext[e - 1].i].p.z, after = w[ext[e + 1].i].p.z;
      if (z - before >= 0.025 && z - after >= 0.025) strokes.push({ i: ext[e].i, z });
    }
    // bursts (strokes within 600 ms); count those near the burst's deepest
    let b0 = 0;
    for (let i = 0; i <= strokes.length; i++) {
      if (i === strokes.length || (i > b0 && w[strokes[i].i].t - w[strokes[i - 1].i].t > 600)) {
        const burst = strokes.slice(b0, i);
        const zm = Math.max(...burst.map((x) => x.z));
        if (burst.length >= 2) knocks += burst.filter((x) => zm - x.z <= 0.025).length;
        b0 = i;
      }
    }
  }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((x) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name) && !x.pass).map((x) => x.name);
  return { kind: cd ? `${cd.kind}${cd.closeBehind ? '+close' : ''}${cd.unlock ? '+unlock' : ''}` : '-', durS: Math.round(clip.durationMs / 100) / 10, door: cd ? `${cd.swing} ${cd.handle}` : '-', open, hand: handS, pen, through, knocks, tier1: fails.length ? fails.join('+') : 'pass' };
}

const isMain = process.argv[1]?.endsWith('door-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a) => a.endsWith('.json') && a !== jsonOut);
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, DoorMetrics> = {};
  const cols: (keyof DoorMetrics)[] = ['kind', 'durS', 'door', 'open', 'hand', 'pen', 'through', 'knocks', 'tier1'];
  const w = (c: string) => (c === 'kind' ? 13 : c === 'door' ? 11 : c === 'hand' ? 13 : c === 'tier1' ? 22 : c === 'through' ? 9 : 8);
  console.log(['run'.padEnd(36), ...cols.map((c) => String(c).padStart(w(c)))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = doorMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.padEnd(36), ...cols.map((c) => String(m[c]).padStart(w(c)))].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
