// Camera / video-game controller / baby-in-the-arms metrics (docs/twohand.md) for saved UI-path runs ({ decision, clip }
// JSON, structural-runs.ts).
//   npx tsx scripts/twohand-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind comes from the prompt (mlb.ts mlbOf: camera / baby; table.ts tableOf: game). Sampled pose,
// 20 ms; the body measures need no staging records (the before runs read the same way), the prop measures read the
// clip's held records ('-' = none).
//   camera:
//     atEye:   time both palms are within 22 cm of the eyes (ms); eyeCm = the right palm's median distance to the right
//              eye then (cm); elbowOut = the elbows' median distance out past the shoulders then (cm, small = tucked)
//     prop:    eyecup = the camera's eyecup to the right eye (median while raised, cm); grip / lens = the right palm to
//              the grip's side, the left palm to the lens's underside (median while held, cm)
//     shots:   shutter presses (clip.mlb shots); zooms; low = the lowest the pelvis gets under its standing height (cm);
//              review = time the camera's back faces the eyes at chest height (ms)
//   game:
//     seated:  time the pelvis rests on a staged seat (its underside within 4 cm of the seat top, ms); onFloor = time
//              the pelvis is within 30 cm of the floor (ms)
//     grip:    time both palms are within 26 cm of each other in front of the belly, between the hips and the chest
//              (ms); padCm = the palms' median distance to the controller's grips (cm, '-' = no controller)
//     thumbs:  the hands' quick motions: local extremes of the palms' height in the hips' frame of 2 mm or more, per s
//              while gripping; sway = the chest's roll range against the hips (deg); lean = its pitch range (deg)
//     tv:      a screen in front (the seat's TV)
//   baby:
//     cradle:  time the left elbow is bent under 125 deg with both palms in front of the belly within 36 cm of each
//              other (ms); elbowCm = the left elbow to the baby's head (median, cm, '-' = no baby); palmCm = the palms
//              to the swaddle's underside (median, cm)
//     rock:    the pelvis's side-to-side frequency (Hz: zero crossings of its lateral offset about its 2 s mean, 1 cm or
//              more) and amplitude (cm); twist = the chest's yaw range against the hips (deg)
//     head:    the head's median pitch below level (deg); pats (clip.mlb pats)
//   tier1:  the judge's hard checks (pass, else the failing names); smooth: the smoothness check (pass / fail)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { eyeOf } from '../src/humanoid/handlook.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { BABY_GEO, CAM_GEO, mlbOf } from '../src/humanoid/mlb.js';
import { tableOf } from '../src/humanoid/table.js';
import { gamepadGrip, jacketAt } from '../src/humanoid/props.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface TwoHandMetrics {
  kind: string; durS: number;
  atEyeMs: number; eyeCm: number; elbowOutCm: number; eyecupCm: number | string; gripCm: number | string; lensCm: number | string; shots: number; zooms: number; lowCm: number; reviewMs: number;
  seatedMs: number; onFloorMs: number; gripMs: number; padCm: number | string; thumbHz: number; swayDeg: number; leanDeg: number; tv: string;
  cradleMs: number; elbowCm: number | string; palmCm: number | string; rockHz: number; rockCm: number; twistDeg: number; headDownDeg: number; pats: number;
  tier1: string; smooth: string; smoothDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const sides = ['l', 'r'] as const;
const DEGR = 180 / Math.PI;
/** A point in a joint's frame (x left, y up, z forward). */
const inF = (f: FkResult, j: 'hips' | 'chest' | 'head', x: number, y: number, z: number) => V(x, y, z).applyQuaternion(f.rot[j]).add(f.pos[j]);
const toF = (f: FkResult, j: 'hips' | 'chest', p: Vector3) => p.clone().sub(f.pos[j]).applyQuaternion(f.rot[j].clone().invert());
const elbowAng = (f: FkResult, s: 'l' | 'r') => 180 - f.pos[`${s}_elbow`].clone().sub(f.pos[`${s}_shoulder`]).angleTo(f.pos[`${s}_wrist`].clone().sub(f.pos[`${s}_elbow`])) * DEGR;
/** The chest's roll / pitch / yaw against the hips (deg). */
const rel = (f: FkResult) => {
  const q = f.rot.hips.clone().invert().multiply(f.rot.chest);
  const u = V(0, 1, 0).applyQuaternion(q), fw = V(0, 0, 1).applyQuaternion(q);
  return { roll: Math.atan2(u.x, u.y) * DEGR, pitch: Math.atan2(u.z, u.y) * DEGR, yaw: Math.atan2(fw.x, fw.z) * DEGR };
};
function extremes(xs: number[], amp: number): number {
  let n = 0, dirn = 0, hi = xs[0], lo = xs[0];
  for (const x of xs) {
    hi = Math.max(hi, x); lo = Math.min(lo, x);
    if (dirn >= 0 && hi - x >= amp) { n++; dirn = -1; lo = x; hi = x; }
    else if (dirn <= 0 && x - lo >= amp) { n++; dirn = 1; hi = x; lo = x; }
  }
  return n;
}
type Frame3 = { c: Vector3; x: Vector3; u: Vector3; f: Vector3; P: Vector3[] };
function frameAt(path: { path: number[][] }, t: number): Frame3 {
  const P = jacketAt(path, t);
  const c = P[0], f = P[1].clone().sub(c).normalize(), u0 = P[2].clone().sub(c), u = u0.addScaledVector(f, -u0.dot(f)).normalize(), x = new Vector3().crossVectors(u, f).normalize();
  return { c, x, u, f, P };
}
const fpt = (F: Frame3, x: number, y: number, z: number) => F.c.clone().addScaledVector(F.x, x).addScaledVector(F.u, y).addScaledVector(F.f, z);

export function twoHandKind(prompt: string): 'camera' | 'baby' | 'game' | undefined {
  const m = mlbOf(prompt);
  if (m?.kind === 'camera' || m?.kind === 'baby') return m.kind;
  return tableOf(prompt)?.kind === 'game' ? 'game' : undefined;
}

export function twoHandMetrics(clip: HumanoidClip, decision: SequenceDecision, kindIn?: 'camera' | 'baby' | 'game'): TwoHandMetrics | undefined {
  const kind = kindIn ?? twoHandKind(decision.prompt);
  if (!kind) return undefined;
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [];
  for (let i = 0; i <= n; i++) { const sm = sampleClip(clip, i * DT); fr.push(fkFull(sm.joints, sm.root)); }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const sm = res.find((r) => r.name === 'smoothness');
  const out: TwoHandMetrics = {
    kind, durS: Math.round(clip.durationMs / 100) / 10,
    atEyeMs: NaN, eyeCm: NaN, elbowOutCm: NaN, eyecupCm: NaN, gripCm: NaN, lensCm: NaN, shots: NaN, zooms: NaN, lowCm: NaN, reviewMs: NaN,
    seatedMs: NaN, onFloorMs: NaN, gripMs: NaN, padCm: NaN, thumbHz: NaN, swayDeg: NaN, leanDeg: NaN, tv: '',
    cradleMs: NaN, elbowCm: NaN, palmCm: NaN, rockHz: NaN, rockCm: NaN, twistDeg: NaN, headDownDeg: NaN, pats: NaN,
    tier1: fails.length ? fails.join('+') : 'pass', smooth: !sm ? '-' : sm.pass ? 'pass' : 'fail', smoothDetail: sm && !sm.pass ? sm.detail.slice(0, 300) : '',
  };
  const held = (clip as { held?: { object: string; side: 'l' | 'r'; mlb?: { path: number[][] } }[] }).held ?? [];
  const mlbRec = ((clip as { mlb?: { kind: string; shots?: number[]; zooms?: unknown[]; pats?: number[] }[] }).mlb ?? [])[0];
  if (kind === 'camera') {
    let atE = 0, rvT = 0;
    const eyeD: number[] = [], out_: number[] = [], cupD: number[] = [], gripD: number[] = [], lensD: number[] = [];
    const cam = held.find((h) => h.object === 'camera' && h.mlb);
    const stand = fr[0].pos.hips.y;
    let low = 0;
    fr.forEach((f, i) => {
      low = Math.max(low, stand - f.pos.hips.y);
      const eye = eyeOf(f), rEye = inF(f, 'head', -0.032, 0.1, 0.06);
      const palms = sides.map((s) => handPoint(f, s, PALM_PT));
      if (palms.every((p) => p.distanceTo(eye) < 0.22)) {
        atE += DT;
        eyeD.push(palms[1].distanceTo(rEye));
        for (const s of sides) { const d = toF(f, 'chest', f.pos[`${s}_elbow`]).x - toF(f, 'chest', f.pos[`${s}_shoulder`]).x; out_.push(s === 'l' ? d : -d); }
      }
      if (!cam?.mlb) return;
      const F = frameAt(cam.mlb, i * DT);
      const cup = fpt(F, CAM_GEO.eyecup[0], CAM_GEO.eyecup[1], CAM_GEO.eyecup[2] - 0.006);
      if (cup.distanceTo(eye) < 0.15) cupD.push(cup.distanceTo(inF(f, 'head', -0.032, 0.1, 0.108)));
      const gp = fpt(F, -CAM_GEO.w / 2, -0.012, 0.022), lp = fpt(F, 0, CAM_GEO.lensY - CAM_GEO.lensR, CAM_GEO.d / 2 + CAM_GEO.lensL * 0.55);
      if (F.c.distanceTo(f.pos.chest) < 0.6) {
        const dg = Math.max(0, palms[1].distanceTo(gp) - 0.012), dl = Math.max(0, palms[0].distanceTo(lp) - 0.012);
        if (dg < 0.08 && dl < 0.08) { gripD.push(dg); lensD.push(dl); }
      }
      // the back screen to the eyes at chest height
      if (F.c.y < f.pos.chest.y + 0.05 && F.f.dot(F.c.clone().sub(eye).normalize()) > 0.85 && palms[1].distanceTo(gp) < 0.06) rvT += DT;
    });
    out.atEyeMs = atE; out.eyeCm = r1(med(eyeD) * 100); out.elbowOutCm = r1(med(out_) * 100); out.lowCm = r1(low * 100);
    out.eyecupCm = cam ? r1(med(cupD) * 100) : '-'; out.gripCm = cam ? r1(med(gripD) * 100) : '-'; out.lensCm = cam ? r1(med(lensD) * 100) : '-';
    out.shots = mlbRec?.shots?.length ?? 0; out.zooms = mlbRec?.zooms?.length ?? 0; out.reviewMs = cam ? rvT : 0;
  } else if (kind === 'game') {
    const seats = (clip as { seats?: { kind: string; h: number; t0: number; t1: number }[] }).seats ?? [];
    const seat = seats.find((s) => s.h > 0.2 && s.h < 0.7);
    let st = 0, fl = 0, gT = 0;
    const ys: { l: number[]; r: number[] } = { l: [], r: [] };
    const rolls: number[] = [], pitches: number[] = [], padD: number[] = [];
    const pad = held.find((h) => h.object === 'gamepad' && h.mlb);
    fr.forEach((f, i) => {
      const pel = f.pos.hips.y - 0.135;
      if (seat && Math.abs(pel - seat.h) < 0.04) st += DT;
      if (pel < 0.3) fl += DT;
      const palms = sides.map((s) => handPoint(f, s, PALM_PT));
      const loc = palms.map((p) => toF(f, 'hips', p));
      const chestY = toF(f, 'hips', f.pos.chest).y;
      const grip = palms[0].distanceTo(palms[1]) < 0.26 && loc.every((p) => p.z > 0.12 && p.y > -0.05 && p.y < chestY + 0.05);
      if (grip) {
        gT += DT;
        ys.l.push(loc[0].y); ys.r.push(loc[1].y);
        const R = rel(f); rolls.push(R.roll); pitches.push(R.pitch);
      } else { if (ys.l.length && ys.l[ys.l.length - 1] !== Infinity) { ys.l.push(Infinity); ys.r.push(Infinity); } }
      if (pad?.mlb && grip) for (const s of sides) padD.push(palms[s === 'l' ? 0 : 1].distanceTo(gamepadGrip(pad.mlb, i * DT, s)));
    });
    out.seatedMs = st; out.onFloorMs = fl; out.gripMs = gT;
    // the quick hand motions: extremes of 2 mm or more within each gripping run
    let ext = 0;
    for (const s of sides) { let run: number[] = []; for (const y of [...ys[s], Infinity]) { if (y === Infinity) { if (run.length > 5) ext += extremes(run, 0.002); run = []; } else run.push(y); } }
    out.thumbHz = gT > 0 ? r1(ext / 2 / (gT / 1000)) : 0;
    out.swayDeg = rolls.length ? r1(Math.max(...rolls) - Math.min(...rolls)) : 0;
    out.leanDeg = pitches.length ? r1(Math.max(...pitches) - Math.min(...pitches)) : 0;
    out.padCm = pad ? r1(med(padD) * 100) : '-';
    out.tv = seats.some((s) => s.kind === 'gaming') ? 'yes' : 'no';
  } else {
    let cr = 0;
    const baby = held.find((h) => h.object === 'baby' && h.mlb);
    const elD: number[] = [], paD: number[] = [], pitch: number[] = [];
    const lat: number[] = [], yaw: number[] = [];
    fr.forEach((f, i) => {
      const palms = sides.map((s) => handPoint(f, s, PALM_PT));
      const loc = palms.map((p) => toF(f, 'hips', p));
      const chestY = toF(f, 'hips', f.pos.chest).y;
      if (elbowAng(f, 'l') < 125 && palms[0].distanceTo(palms[1]) < 0.36 && loc.every((p) => p.z > 0.1 && p.y > -0.05 && p.y < chestY + 0.08)) cr += DT;
      const hf = V(0, 0, 1).applyQuaternion(f.rot.head);
      pitch.push(Math.asin(Math.max(-1, Math.min(1, -hf.y))) * DEGR);
      const c = f.pos.l_ankle.clone().lerp(f.pos.r_ankle, 0.5);
      const side = f.pos.l_ankle.clone().sub(f.pos.r_ankle).setY(0).normalize();
      lat.push(f.pos.hips.clone().sub(c).dot(side));
      yaw.push(rel(f).yaw);
      if (!baby?.mlb) return;
      const F = frameAt(baby.mlb, i * DT);
      const head = fpt(F, 0, 0, BABY_GEO.head.z);
      elD.push(f.pos.l_elbow.distanceTo(head));
      // the palms to the swaddle's underside (the ellipsoid's surface along the baby's back)
      for (const p of palms) {
        const l = p.clone().sub(fpt(F, 0, 0, BABY_GEO.body.z));
        const q = V(l.dot(F.x) / BABY_GEO.body.rx, l.dot(F.u) / BABY_GEO.body.ry, l.dot(F.f) / BABY_GEO.body.rz);
        paD.push(Math.max(0, (q.length() - 1) * BABY_GEO.body.ry));
      }
    });
    out.cradleMs = cr; out.headDownDeg = r1(med(pitch));
    out.elbowCm = baby ? r1(med(elD) * 100) : '-'; out.palmCm = baby ? r1(med(paD) * 100) : '-';
    // the rock: the lateral offset about its 2 s moving mean
    const M = Math.round(1000 / DT);
    const dev: number[] = [];
    for (let i = M; i < lat.length - M; i++) { let s = 0; for (let q = i - M; q <= i + M; q++) s += lat[q]; dev.push(lat[i] - s / (2 * M + 1)); }
    let cross = 0, amp = 0, last = 0;
    for (const d of dev) { amp = Math.max(amp, Math.abs(d)); if (Math.abs(d) >= 0.01) { const sg = Math.sign(d); if (last && sg !== last) cross++; last = sg; } }
    out.rockHz = dev.length ? r2(cross / 2 / ((dev.length * DT) / 1000)) : 0;
    out.rockCm = r1(amp * 100);
    out.twistDeg = r1(Math.max(...yaw) - Math.min(...yaw));
    out.pats = mlbRec?.pats?.length ?? 0;
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('twohand-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (TwoHandMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = twoHandMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a camera / game controller / baby prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { smoothDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), smoothDetail ? `\n   ${smoothDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
