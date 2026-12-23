// Clap metrics (docs/clap.md): clap count / rate, palm contact, hand height, trunk, knees, head.
//   npx tsx scripts/clap-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions. 10 ms samples.
//   claps   contacts: the hand gap (palm centre to palm centre, or a fingertip to the other palm: a golf clap; face.ts PALM / FINGERTIP) closes under 4 cm after opening over 8 cm
//   rate    claps per second over the clapping span (first to last contact)
//   gap     median palm gap at the contacts (cm)        open   median largest gap between contacts (cm)
//   hand    contact height (palm midpoint) above the chest joint (cm; the chest joint is ~1.30 m on the 1.75 m
//           figure, the chin ~1.50, the head top 1.75)    fwd   contact in front of the chest (cm)
//   trunk   hips->neck line from vertical at the contacts (deg; + = forward hunch, - = arched back)
//   bounce  pelvis height range over the clapping span (cm)      toes  max heel lift (cm)
//   head    head forward below the horizontal at the contacts (deg; + = looking down)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull, FOOT_HEEL, DEG } from '../src/humanoid/skeleton.js';
import { palmPointOf as palmPoint, tipPointOf } from '../src/humanoid/clap.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface ClapMetrics { claps: number; rate: number; gap: number; open: number; hand: number; fwd: number; trunk: number; bounce: number; toes: number; head: number; spanMs: number; dur: number }

const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

export function clapMetrics(clip: HumanoidClip): ClapMetrics {
  const dt = 10;
  const n = Math.floor(clip.durationMs / dt);
  const rows = [] as { gap: number; mid: Vector3; chest: Vector3; trunk: number; hipsY: number; head: number; heel: number; fwdC: Vector3 }[];
  for (let i = 0; i <= n; i++) {
    const s = sampleClip(clip, i * dt);
    const f = fkFull(s.joints, s.root);
    const l = palmPoint(f, 'l'), r = palmPoint(f, 'r');
    const up = f.pos.neck.clone().sub(f.pos.hips);
    const fwdH = new Vector3(0, 0, 1).applyQuaternion(f.rot.hips).setY(0).normalize();
    const trunk = Math.atan2(up.dot(fwdH), up.y) / DEG;
    const hf = new Vector3(0, 0, 1).applyQuaternion(f.rot.head);
    const head = Math.atan2(-hf.y, Math.hypot(hf.x, hf.z)) / DEG;
    const heel = Math.max(...(['l_ankle', 'r_ankle'] as const).map((j) => new Vector3(...FOOT_HEEL).applyQuaternion(f.rot[j]).add(f.pos[j]).y));
    const gap = Math.min(l.distanceTo(r), tipPointOf(f, 'r').distanceTo(l), tipPointOf(f, 'l').distanceTo(r));
    rows.push({ gap, mid: l.clone().add(r).multiplyScalar(0.5), chest: f.pos.chest.clone(), trunk, hipsY: f.pos.hips.y, head, heel, fwdC: fwdH });
  }
  const heel0 = rows[0]?.heel ?? 0;
  // contacts (hysteresis): the gap under 4 cm after being over 8 cm; the contact frame = the gap's minimum
  const contacts: number[] = [];
  const opens: number[] = [];
  let armed = true, best = -1, maxOpen = 0;
  for (let i = 0; i < rows.length; i++) {
    const g = rows[i].gap;
    if (armed) {
      if (g < 0.04) { if (best < 0 || g < rows[best].gap) best = i; }
      else if (best >= 0) { contacts.push(best); if (contacts.length > 1) opens.push(maxOpen); best = -1; armed = false; maxOpen = 0; }
      maxOpen = Math.max(maxOpen, g);
    } else {
      maxOpen = Math.max(maxOpen, g);
      if (g > 0.08) armed = true;
    }
  }
  if (best >= 0) { contacts.push(best); if (contacts.length > 1) opens.push(maxOpen); }
  const c = contacts.map((i) => rows[i]);
  const span = contacts.length ? (contacts[contacts.length - 1] - contacts[0]) * dt : 0;
  const spanRows = contacts.length ? rows.slice(contacts[0], contacts[contacts.length - 1] + 1) : [];
  const ys = spanRows.map((r) => r.hipsY);
  return {
    claps: contacts.length,
    rate: contacts.length > 1 ? (contacts.length - 1) / (span / 1000) : 0,
    gap: med(c.map((r) => r.gap * 100)),
    open: med(opens.map((g) => g * 100)),
    hand: med(c.map((r) => (r.mid.y - r.chest.y) * 100)),
    fwd: med(c.map((r) => r.mid.clone().sub(r.chest).dot(r.fwdC) * 100)),
    trunk: med(c.map((r) => r.trunk)),
    bounce: ys.length ? (Math.max(...ys) - Math.min(...ys)) * 100 : 0,
    toes: Math.max(0, ...rows.map((r) => r.heel - heel0)) * 100,
    head: med(c.map((r) => r.head)),
    spanMs: span,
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
  const rows: (ClapMetrics & { file: string })[] = [];
  const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : '-');
  console.log('file'.padEnd(46), 'claps rate  gap  open  hand  fwd  trunk bounce toes head  span dur');
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8'));
    let clip: HumanoidClip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = clapMetrics(clip);
    rows.push({ file: f, ...m });
    console.log(f.split('/').pop()!.replace(/\.json$/, '').padEnd(46), String(m.claps).padStart(5), f1(m.rate).padStart(4), f1(m.gap).padStart(4), f1(m.open).padStart(5), f1(m.hand).padStart(5), f1(m.fwd).padStart(4), f1(m.trunk).padStart(6), f1(m.bounce).padStart(6), f1(m.toes).padStart(4), f1(m.head).padStart(5), String(m.spanMs).padStart(5), String(m.dur).padStart(5));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
  process.exit(0);
}
