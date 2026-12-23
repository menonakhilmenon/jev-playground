// Instrument metrics (docs/instrument.md): the hands on the implied instrument, the stroke rate and size, the head,
// the hold, the seat, the prop.
//   npx tsx scripts/instrument-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions. 10 ms samples over the playing
// window (from 15% of the clip / 0.9 s to 0.7 s before its end). The implied instrument is the same frame the staging
// and the renderer use (props.ts guitarFrame / violinFrame / trumpetFrame on the sampled body; the kit / keyboard in
// front of the seat, or where a seat would be under a standing body: 37 cm behind the ankles).
//   eL / eR   median distance (cm) of the left / right palm from its place on the instrument (guitar: the neck line
//             s 0.10-0.32 m past the body / the strum line over the sound hole; violin: the neck line / the bow line
//             across the strings; trumpet: the left grip / the valves; piano: the key level and band; drums: the stick
//             tip from the nearest drum / cymbal at each stroke)
//   hold      share of the window with both hands within 6 cm (drums: strokes within 8 cm)
//   rate      strokes / s (guitar: strum down-strokes; violin: bow changes; trumpet: valve presses; drums / piano:
//             stick hits / key presses of both hands); amp: the stroke's size (cm: the strum / bow travel p95-p5,
//             the stick lift, the key press)
//   head      the head's pitch down (deg, median; trumpet: the bell's pitch up); look: the share of the window with
//             the face within 25 deg of the instrument's neck / the keys / the snare
//   seat      pelvis (hips joint) height (m, median) and the share of the window seated (< 0.7 m); prop: clip held / seats
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { AIR_NECK, instrumentOf, palmOf, strikePoint, BOW } from '../src/humanoid/instrument.js';
import { GUITAR, KIT, PIANO, TRUMPET, VIOLIN, bowContact, guitarFrame, leftGripOf, seatPoint, trumpetFrame, violinFrame, type KitPiece } from '../src/humanoid/props.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface InstrumentMetrics { kind: string; eL: number; eR: number; hold: number; rate: number; amp: number; head: number; look: number; seatY: number; seated: number; prop: string; dur: number }
const DT = 10;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const segDist = (p: Vector3, a: Vector3, b: Vector3) => { const ab = b.clone().sub(a); const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq())); return p.distanceTo(a.clone().addScaledVector(ab, t)); };
const fwdOf = (f: FkResult) => new Vector3(0, 0, 1).applyQuaternion(f.rot.head);
const eyeOf = (f: FkResult) => new Vector3(0, 0.1, 0.06).applyQuaternion(f.rot.head).add(f.pos.head);
const angTo = (f: FkResult, p: Vector3) => (Math.acos(Math.max(-1, Math.min(1, fwdOf(f).dot(p.clone().sub(eyeOf(f)).normalize())))) * 180) / Math.PI;
/** Oscillation count: direction reversals of x with a hysteresis of h (each down-going reversal = one stroke). */
function strokes(x: number[], h: number): number {
  let n = 0, dir = 0, ext = x[0] ?? 0;
  for (const v of x) {
    if (dir >= 0) { if (v > ext) ext = v; else if (ext - v > h) { if (dir > 0) n++; dir = -1; ext = v; } }
    else { if (v < ext) ext = v; else if (v - ext > h) { dir = 1; ext = v; } }
  }
  return n;
}
/** Local minima of y with a prominence >= h on both sides (a strike / a press): their sample indices. */
function minima(y: number[], h: number): number[] {
  const out: number[] = [];
  let armed = false, hi = -Infinity, lo = Infinity, loI = 0;
  for (let i = 0; i < y.length; i++) {
    const v = y[i];
    if (!armed) { hi = Math.max(hi, v); if (hi - v > h) { armed = true; lo = v; loI = i; } }
    else { if (v < lo) { lo = v; loI = i; } else if (v - lo > h) { out.push(loI); armed = false; hi = v; } }
  }
  return out;
}

export function instrumentMetrics(clip: HumanoidClip, prompt: string): InstrumentMetrics {
  const spec = instrumentOf(prompt)!;
  const kind = spec.kind;
  const t0 = Math.max(900, 0.15 * clip.durationMs), t1 = clip.durationMs - 700;
  const fs: FkResult[] = [];
  for (let t = t0; t <= t1; t += DT) { const s = sampleClip(clip, t); fs.push(fkFull(s.joints, s.root)); }
  const seats = (clip as HumanoidClip & { seats?: { kind: string; x: number; z: number; yaw: number }[] }).seats ?? [];
  const held = (clip as HumanoidClip & { held?: { object: string }[] }).held ?? [];
  // the seat (the kit / the keyboard's frame): the clip's, else where a chair run would put it under these feet
  let seat = seats[0] as { x: number; z: number; yaw: number } | undefined;
  if (!seat && (kind === 'drums' || kind === 'piano')) {
    const s0 = sampleClip(clip, 0);
    const f0 = fkFull(s0.joints, s0.root);
    const yaw = s0.root.yaw ?? 0, r = (yaw * Math.PI) / 180;
    const mid = f0.pos.l_ankle.clone().add(f0.pos.r_ankle).multiplyScalar(0.5);
    seat = { x: mid.x - 0.368 * Math.sin(r), z: mid.z - 0.368 * Math.cos(r), yaw };
  }
  const eL: number[] = [], eR: number[] = [], ok: boolean[] = [], head: number[] = [], look: boolean[] = [], hipsY: number[] = [];
  const along: number[] = [], yL: number[] = [], yR: number[] = [], tips: { l: Vector3[]; r: Vector3[] } = { l: [], r: [] };
  for (const f of fs) {
    const pl = palmOf(f, 'l'), pr = palmOf(f, 'r');
    hipsY.push(f.pos.hips.y);
    const fw = fwdOf(f);
    head.push((Math.asin(Math.max(-1, Math.min(1, -fw.y))) * 180) / Math.PI);
    if (kind === 'guitar') {
      const F = guitarFrame(f, spec.air ? AIR_NECK : GUITAR.neckUp);
      const a = leftGripOf('guitar', F, 0.1), b = leftGripOf('guitar', F, 0.32);
      const hole = F.o.clone().addScaledVector(F.n, GUITAR.hole).addScaledVector(F.t, GUITAR.top + 0.04);
      const el = segDist(pl, a, b), er = segDist(pr, hole.clone().addScaledVector(F.u, -0.09), hole.clone().addScaledVector(F.u, 0.09));
      eL.push(el); eR.push(er); ok.push(el < 0.06 && er < 0.06);
      along.push(pr.clone().sub(hole).dot(F.u));
      look.push(angTo(f, pl) < 25);
    } else if (kind === 'violin') {
      const F = violinFrame(f);
      const a = leftGripOf('violin', F, VIOLIN.neck[0] - 0.03), b = leftGripOf('violin', F, VIOLIN.neck[1] + 0.03);
      const c = bowContact(F), bdir = F.u.clone().negate();
      const el = segDist(pl, a, b);
      const er = segDist(pr, c.clone().addScaledVector(bdir, 0.06).addScaledVector(F.t, 0.03), c.clone().addScaledVector(bdir, BOW.far + 0.06).addScaledVector(F.t, 0.03));
      eL.push(el); eR.push(er); ok.push(el < 0.06 && er < 0.06);
      along.push(pr.clone().sub(c).dot(bdir));
      look.push(angTo(f, pl) < 25);
    } else if (kind === 'trumpet') {
      const F = trumpetFrame(f);
      const valves = F.o.clone().addScaledVector(F.n, TRUMPET.valves);
      const rT = valves.clone().addScaledVector(F.n, -0.05).addScaledVector(F.t, 0.03).addScaledVector(F.u, -0.04);
      const el = pl.distanceTo(leftGripOf('trumpet', F)), er = pr.distanceTo(rT);
      eL.push(el); eR.push(er); ok.push(el < 0.06 && er < 0.06);
      along.push(pr.clone().sub(valves).dot(F.t));
      // (the bell's pitch up)
      head[head.length - 1] = (Math.asin(F.n.y) * 180) / Math.PI;
      look.push(true);
    } else if (kind === 'piano') {
      const kl = seatPoint(seat!, 0, PIANO.keysY, PIANO.keysZ), kr = seatPoint(seat!, 0, PIANO.keysY, PIANO.keysZ + PIANO.keysD);
      const keyErr = (p: Vector3) => {
        // above the keys (palm ~5 cm over the tops) inside the keyboard's band
        const dy = Math.abs(p.y - (PIANO.keysY + 0.048));
        const zc = p.clone().sub(kl), dirZ = kr.clone().sub(kl).normalize();
        const z = zc.dot(dirZ), dz = z < 0 ? -z : z > PIANO.keysD ? z - PIANO.keysD : 0;
        const xw = Math.abs(zc.clone().addScaledVector(dirZ, -z).setY(0).length());
        const dx = Math.max(0, xw - PIANO.width / 2);
        return Math.hypot(dy, dz, dx);
      };
      const el = keyErr(pl), er = keyErr(pr);
      eL.push(el); eR.push(er); ok.push(el < 0.06 && er < 0.06);
      yL.push(pl.y); yR.push(pr.y);
      look.push(angTo(f, kl.clone().lerp(kr, 0.4).setY(PIANO.keysY)) < 25);
    } else {
      // drums: the stick tip (the palm + the fingers' axis x the stick)
      for (const s of ['l', 'r'] as const) {
        const z = new Vector3(0, -1, 0).applyQuaternion(f.rot[`${s}_wrist`]).normalize();
        tips[s].push(palmOf(f, s).addScaledVector(z, 0.32));
      }
      yL.push(tips.l[tips.l.length - 1].y); yR.push(tips.r[tips.r.length - 1].y);
      look.push(angTo(f, seatPoint(seat!, strikePoint('snare').x, strikePoint('snare').y, strikePoint('snare').z)) < 25);
    }
  }
  const dur = (fs.length * DT) / 1000;
  let rate = NaN, amp = NaN;
  if (kind === 'guitar' || kind === 'violin') { rate = strokes(along, kind === 'guitar' ? 0.015 : 0.03) * (kind === 'violin' ? 2 : 1) / dur; amp = (pct(along, 0.95) - pct(along, 0.05)) * 100; }
  if (kind === 'trumpet') { rate = strokes(along, 0.004) / dur; amp = (pct(along, 0.95) - pct(along, 0.05)) * 100; }
  if (kind === 'piano' || kind === 'drums') {
    const h = kind === 'piano' ? 0.006 : 0.04;
    const mL = minima(yL, h), mR = minima(yR, h);
    rate = (mL.length + mR.length) / dur;
    amp = (pct(yR, 0.95) - pct(yR, 0.05) + pct(yL, 0.95) - pct(yL, 0.05)) * 50;
    if (kind === 'drums') {
      // each stroke's tip vs the nearest piece
      const pieces = (Object.keys(KIT).filter((k) => k !== 'kick') as KitPiece[]).map((p) => { const q = strikePoint(p); return seatPoint(seat!, q.x, q.y, q.z); });
      const near = (p: Vector3) => Math.min(...pieces.map((q) => p.distanceTo(q)));
      const dl = mL.map((i) => near(tips.l[i])), dr = mR.map((i) => near(tips.r[i]));
      eL.push(...dl); eR.push(...dr);
      const all = [...dl, ...dr];
      ok.push(...all.map((d) => d < 0.08));
    }
  }
  return {
    kind: spec.air ? `air_${kind}` : kind,
    eL: med(eL) * 100, eR: med(eR) * 100,
    hold: ok.length ? ok.filter(Boolean).length / ok.length : NaN,
    rate, amp, head: med(head), look: look.filter(Boolean).length / Math.max(1, look.length),
    seatY: med(hipsY), seated: hipsY.filter((y) => y < 0.7).length / Math.max(1, hipsY.length),
    prop: [...held.map((h) => h.object), ...seats.map((s) => s.kind)].filter((x, i, a) => a.indexOf(x) === i).join('+') || '-',
    dur: clip.durationMs,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: (InstrumentMetrics & { file: string })[] = [];
  const f0 = (x: number) => (Number.isFinite(x) ? x.toFixed(0) : '-');
  const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : '-');
  const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '-');
  console.log('file'.padEnd(30), 'kind        eL    eR  hold  rate   amp  head  look seatY seat  dur  prop');
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8'));
    let clip: HumanoidClip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = instrumentMetrics(clip, run.decision.prompt);
    rows.push({ file: f, ...m });
    console.log(f.split('/').pop()!.replace(/_off\.json$|\.json$/, '').replace(/^play_(the_)?/, '').slice(0, 29).padEnd(30), m.kind.padEnd(10), f1(m.eL).padStart(5), f1(m.eR).padStart(5), f2(m.hold).padStart(5), f1(m.rate).padStart(5), f1(m.amp).padStart(5), f0(m.head).padStart(5), f2(m.look).padStart(5), f2(m.seatY).padStart(5), f2(m.seated).padStart(4), String(m.dur).padStart(5), ' ' + m.prop);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
  process.exit(0);
}
