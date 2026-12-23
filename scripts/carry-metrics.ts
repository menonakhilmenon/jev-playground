// Carry metrics (docs/carry.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/carry-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// The carry (kind, loaded hand) comes from carry.ts on the decision. 10 ms samples, body frame (the pelvis heading).
// Hold = from the end of the pick-up beat (else the clip start) to the put-down beat (else the end); walk = hold
// frames whose root moves >= 0.2 m/s. Pose metrics are medians over the walk (over the hold when it does not walk):
//   hand    loaded wrist height (cm; front: mean of both; shoulder: wrist minus shoulder height)
//   gap     loaded wrist outside the thigh surface (cm; side / both; thigh radius 7.5 cm about the hip-knee line)
//   swing   loaded wrist fore-aft excursion while walking (cm, p95 - p5 relative to the pelvis)
//   arm     loaded arm (shoulder -> wrist) fore-aft swing angle while walking (deg, p95 - p5; a plain walk ~25-35)
//   lat     trunk (pelvis -> neck) lateral lean (deg, + = away from the load; side / shoulder)
//   back    trunk pitch (deg, + = forward, - = leaning back)
//   free    free upper arm out from the vertical (deg, + = abducted; side / shoulder)
//   step    stride per step while walking (cm), cad = steps / min
//   held    share of hold frames with the hand(s) in the carry's zone
//   slide   worst horizontal travel of a sole while on the floor (cm)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import { carryBeatsOf, loadedSides, type CarrySpec } from '../src/humanoid/carry.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const DT = 10;
const median = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], p: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const D = 180 / Math.PI;

export interface CarryMetrics { kind: string; hand: number; gap: number; swing: number; arm: number; lat: number; back: number; free: number; step: number; cad: number; held: number; slide: number; walkS: number }

export function carryMetrics(decision: SequenceDecision, clip: HumanoidClip, specIn?: CarrySpec): CarryMetrics | undefined {
  const info = carryBeatsOf(decision);
  const spec = specIn ?? [...info.values()][0]?.spec;
  if (!spec) return undefined;
  const keys = clip.keys as { beatIndex: number; tMs: number }[];
  const pick = [...info.entries()].find(([, c]) => c.role === 'pick')?.[0];
  const put = [...info.entries()].find(([, c]) => c.role === 'put')?.[0];
  const beatEnd = (b: number) => Math.max(...keys.filter((k) => k.beatIndex === b).map((k) => k.tMs));
  const beatStart = (b: number) => Math.min(...keys.filter((k) => k.beatIndex === b).map((k) => k.tMs));
  // (the pick-up's rise may be in the next beat: the hold starts once the hand has come up from the reach)
  const h0 = pick !== undefined && keys.some((k) => k.beatIndex === pick) ? beatEnd(pick) : 0;
  const h1 = put !== undefined && keys.some((k) => k.beatIndex === put) ? beatStart(put) : clip.durationMs;
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const fw = new Vector3(0, 0, 1).applyQuaternion(f.rot.hips); fw.y = 0; fw.normalize();
    const lf = new Vector3(fw.z, 0, -fw.x); // character left
    const loc = (p: Vector3) => { const d = p.clone().sub(f.pos.hips); return { x: d.dot(lf), y: p.y, z: d.dot(fw) }; };
    const pt = (side: 'l' | 'r', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]);
    return { t: i * DT, s, f, loc, heel: { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) }, toe: { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) } };
  });
  const speed = F.map((x, i) => { const a = F[Math.max(0, i - 10)], b = F[Math.min(n - 1, i + 10)]; return Math.hypot(b.f.pos.hips.x - a.f.pos.hips.x, b.f.pos.hips.z - a.f.pos.hips.z) / ((b.t - a.t) / 1000 || 1); });
  const hold = F.filter((x) => x.t >= h0 && x.t <= h1);
  const walk = hold.filter((x) => speed[F.indexOf(x)] >= 0.2);
  const use = walk.length >= 20 ? walk : hold;
  const loaded = loadedSides(spec);
  const ls = loaded[0];
  const k = ls === 'l' ? 1 : -1;
  const free = ls === 'l' ? 'r' : 'l';
  const wr = (x: typeof F[0], s: 'l' | 'r') => x.loc(x.f.pos[`${s}_wrist`]);
  const handOf = (x: typeof F[0]) => spec.kind === 'front' ? (wr(x, 'l').y + wr(x, 'r').y) / 2 * 100 : spec.kind === 'shoulder' ? (wr(x, ls).y - x.f.pos[`${ls}_shoulder`].y) * 100 : wr(x, ls).y * 100;
  const gapOf = (x: typeof F[0], s: 'l' | 'r') => { const kk = s === 'l' ? 1 : -1; return (kk * wr(x, s).x - kk * x.loc(x.f.pos[`${s}_hip`]).x - 0.075) * 100; };
  const trunk = (x: typeof F[0]) => { const a = x.loc(x.f.pos.hips), b = x.loc(x.f.pos.neck); const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z; return { lat: Math.atan2(dx, dy) * D, back: Math.atan2(dz, dy) * D }; };
  const inZone = (x: typeof F[0]) => {
    const side = (s: 'l' | 'r') => { const w = wr(x, s); return w.y > 0.62 && w.y < 1.02 && gapOf(x, s) > 0 && Math.abs(w.z) < 0.2; };
    if (spec.kind === 'side') return side(ls);
    if (spec.kind === 'both') return side('l') && side('r');
    if (spec.kind === 'front') { const hy = x.f.pos.hips.y; return (['l', 'r'] as const).every((s) => { const w = wr(x, s); return w.z > 0.15 && w.z < 0.45 && w.y > hy - 0.08 && w.y < hy + 0.38 && Math.abs(w.x) < 0.32; }); }
    return wr(x, ls).y > x.f.pos[`${ls}_shoulder`].y - 0.12;
  };
  const fz = walk.map((x) => wr(x, ls).z);
  const fa = walk.map((x) => { const a = x.loc(x.f.pos[`${ls}_shoulder`]), b = wr(x, ls); return Math.atan2(b.z - a.z, a.y - b.y) * D; });
  // steps: sole lifts (>= 3 cm) during the walk window
  let steps = 0;
  const walkT = walk.length * DT / 1000;
  for (const s of ['l', 'r'] as const) {
    let up = false;
    for (const x of walk) { const h = Math.min(x.heel[s].y, x.toe[s].y); if (!up && h > 0.03) { up = true; steps++; } else if (up && h < 0.01) up = false; }
  }
  let dist = 0;
  for (let i = 1; i < walk.length; i++) if (walk[i].t - walk[i - 1].t <= DT) dist += Math.hypot(walk[i].f.pos.hips.x - walk[i - 1].f.pos.hips.x, walk[i].f.pos.hips.z - walk[i - 1].f.pos.hips.z);
  // foot slide
  let slide = 0;
  for (const s of ['l', 'r'] as const) {
    let a: Vector3 | undefined;
    for (const x of F) {
      const on = Math.min(x.heel[s].y, x.toe[s].y) < 0.01;
      const m = x.heel[s].clone().add(x.toe[s]).multiplyScalar(0.5);
      if (on) { if (!a) a = m; slide = Math.max(slide, Math.hypot(m.x - a.x, m.z - a.z) * 100); } else a = undefined;
    }
  }
  return {
    kind: `${spec.kind}${spec.kind === 'side' || spec.kind === 'shoulder' ? `-${ls}` : ''}`,
    hand: median(use.map(handOf)),
    gap: spec.kind === 'side' || spec.kind === 'both' ? median(use.map((x) => Math.min(...loaded.map((s) => gapOf(x, s))))) : NaN,
    swing: fz.length ? (pct(fz, 0.95) - pct(fz, 0.05)) * 100 : NaN,
    arm: fa.length ? pct(fa, 0.95) - pct(fa, 0.05) : NaN,
    lat: median(use.map((x) => trunk(x).lat * -k)),
    back: median(use.map((x) => trunk(x).back)),
    free: spec.kind === 'side' || spec.kind === 'shoulder' ? median(use.map((x) => { const a = x.loc(x.f.pos[`${free}_shoulder`]), b = x.loc(x.f.pos[`${free}_elbow`]); const kk = free === 'l' ? 1 : -1; return Math.atan2(kk * (b.x - a.x), a.y - b.y) * D; })) : NaN,
    step: steps ? (dist / steps) * 100 : NaN,
    cad: walkT > 0.3 ? (steps / walkT) * 60 : NaN,
    held: hold.length ? hold.filter(inZone).length / hold.length : NaN,
    slide,
    walkS: walkT,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const cols = ['kind', 'hand', 'gap', 'swing', 'arm', 'lat', 'back', 'free', 'step', 'cad', 'held', 'slide', 'walkS'] as const;
  const rows: Record<string, CarryMetrics | undefined> = {};
  console.log('file'.padEnd(42) + cols.map((c) => c.padStart(c === 'kind' ? 8 : 7)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = carryMetrics(run.decision, clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '').replace(/_off$/, '');
    rows[name] = m;
    if (!m) { console.log(name.slice(-41).padEnd(42) + '  (no carry)'); continue; }
    console.log(name.slice(-41).padEnd(42) + cols.map((c) => (c === 'kind' ? String(m[c]).padStart(8) : (Number.isNaN(m[c]) ? '-' : (m[c] as number).toFixed(c === 'held' ? 2 : 1)).padStart(7))).join(''));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
