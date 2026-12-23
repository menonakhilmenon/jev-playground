// Stomp metrics (docs/stomp.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/stomp-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json] [--events]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// Per clip (10 ms samples, world space). A foot event = the sole (lower of heel / toe) rises >= 5 cm and comes back
// down (< 1 cm); per event:
//   thigh   peak thigh angle from vertical (deg; 90 = horizontal)
//   apexCm  sole apex height
//   vDown   sole descent speed over the last 40 ms before contact (m/s)
//   flat    |heel - toe| height at contact (cm; 0 = flat-footed)
//   dip     pelvis drop in the 300 ms after contact (cm, from its height at contact)
//   slide   horizontal travel of the foot from contact to +300 ms (cm; or to its next lift)
//   travel  horizontal distance between lift-off and contact (cm; ~0 = on the spot, a stride = a step)
//   jolt    forward trunk pitch gained in the 250 ms after contact (deg; hips -> neck line)
// stomps = events with thigh >= 45 deg and vDown >= 1 m/s. Clip: elbow = mean elbow flexion (deg) over the events.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const DT = 10;
const median = (a: number[]) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

export interface StompEvent { foot: 'l' | 'r'; tMs: number; thigh: number; apexCm: number; vDown: number; flat: number; dip: number; slide: number; travel: number; jolt: number }
export interface StompMetrics { events: number; stomps: number; thigh: number; vDown: number; flat: number; dip: number; slide: number; travel: number; jolt: number; elbow: number; list: StompEvent[] }

export function stompMetrics(clip: HumanoidClip): StompMetrics {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const pt = (side: 'l' | 'r', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]);
    return { s, f, heel: { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) }, toe: { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) } };
  });
  const sole = (i: number, s: 'l' | 'r') => Math.min(F[i].heel[s].y, F[i].toe[s].y);
  const mid = (i: number, s: 'l' | 'r') => F[i].heel[s].clone().add(F[i].toe[s]).multiplyScalar(0.5);
  const pitch = (i: number) => { const d = F[i].f.pos.neck.clone().sub(F[i].f.pos.hips); const yaw = F[i].s.root.yaw ?? 0; const fw = d.x * Math.sin(yaw) + d.z * Math.cos(yaw); return (Math.atan2(fw, d.y) * 180) / Math.PI; };
  const list: StompEvent[] = [];
  const elb: number[] = [];
  for (const s of ['l', 'r'] as const) {
    let i = 0;
    while (i < n) {
      if (sole(i, s) < 0.05) { i++; continue; }
      // lift-off: back to the last frame near the floor
      let a = i; while (a > 0 && sole(a, s) > 0.01) a--;
      let c = i; while (c < n - 1 && sole(c, s) > 0.01) c++;
      if (c >= n - 1) break;
      let thigh = 0, apex = 0;
      for (let k = a; k <= c; k++) {
        const d = F[k].f.pos[`${s}_knee`].clone().sub(F[k].f.pos[`${s}_hip`]).normalize();
        thigh = Math.max(thigh, (Math.acos(Math.max(-1, Math.min(1, -d.y))) * 180) / Math.PI);
        apex = Math.max(apex, sole(k, s));
        elb.push((-F[k].s.joints.l_elbow[0] - F[k].s.joints.r_elbow[0]) / 2);
      }
      const b4 = Math.max(a, c - 4);
      const m = (k: number) => (mid(k, s).y);
      const vDown = (m(b4) - m(c)) / ((c - b4) * DT / 1000);
      const flat = Math.abs(F[c].heel[s].y - F[c].toe[s].y) * 100;
      let e = Math.min(n - 1, c + 30);
      for (let k = c + 1; k <= e; k++) if (sole(k, s) > 0.02) { e = k - 1; break; }
      const p0 = mid(c, s), p1 = mid(e, s), l0 = mid(a, s);
      let low = F[c].f.pos.hips.y, jolt = 0;
      const pc = pitch(c);
      for (let k = c; k <= Math.min(n - 1, c + 30); k++) low = Math.min(low, F[k].f.pos.hips.y);
      for (let k = c; k <= Math.min(n - 1, c + 25); k++) jolt = Math.max(jolt, pitch(k) - pc);
      list.push({ foot: s, tMs: c * DT, thigh, apexCm: apex * 100, vDown, flat, dip: (F[c].f.pos.hips.y - low) * 100, slide: Math.hypot(p1.x - p0.x, p1.z - p0.z) * 100, travel: Math.hypot(p0.x - l0.x, p0.z - l0.z) * 100, jolt });
      i = c + 1;
    }
  }
  list.sort((x, y) => x.tMs - y.tMs);
  const st = list.filter((e) => e.thigh >= 45 && e.vDown >= 1);
  const use = st.length ? st : list;
  const md = (k: keyof StompEvent) => median(use.map((e) => e[k] as number));
  return { events: list.length, stomps: st.length, thigh: md('thigh'), vDown: md('vDown'), flat: md('flat'), dip: md('dip'), slide: md('slide'), travel: md('travel'), jolt: md('jolt'), elbow: elb.length ? elb.reduce((x, y) => x + y, 0) / elb.length : 0, list };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const keys = ['events', 'stomps', 'thigh', 'vDown', 'flat', 'dip', 'slide', 'travel', 'jolt', 'elbow'] as const;
  const rows: Record<string, StompMetrics> = {};
  console.log('file'.padEnd(46) + keys.map((k) => k.padStart(7)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = stompMetrics(clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '');
    rows[name] = m;
    console.log(name.slice(0, 45).padEnd(46) + keys.map((k) => (Number.isInteger(m[k]) ? String(m[k]) : (m[k] as number).toFixed(2)).padStart(7)).join(''));
    if (args.includes('--events')) for (const e of m.list) console.log(`   ${e.foot} t=${e.tMs} thigh=${e.thigh.toFixed(0)} apex=${e.apexCm.toFixed(1)} v=${e.vDown.toFixed(2)} flat=${e.flat.toFixed(1)} dip=${e.dip.toFixed(1)} slide=${e.slide.toFixed(1)} travel=${e.travel.toFixed(0)} jolt=${e.jolt.toFixed(1)}`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
