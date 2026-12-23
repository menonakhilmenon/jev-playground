// One-foot hopping / skipping metrics (docs/hop.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/hop-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir> (a quick check of the same decisions; the after numbers are fresh UI runs).
// Per clip (10 ms samples; a foot is "down" when its sole's lowest point (heel / toe) is within 2.5 cm of the floor,
// "airborne" when neither foot is down for >= 40 ms):
//   hops:   airborne phases with the same single foot down just before and just after (one-foot hops)
//   air2:   airborne phases landing on both feet (a hopscotch double landing / a two-foot jump)
//   flight: median airborne time over all phases (ms)
//   clear:  median, over the hops, of the stance foot's highest sole point in the flight (cm over the floor)
//   free:   median, over the hops, of the free foot's lowest sole point at its highest (cm over the floor)
//   knee:   median free-knee flexion over the hops (deg, thigh vs shin)
//   rate:   hops per second from the first take-off to the last landing
//   count:  hops / the count the prompt names ("three times"), "-" when none is named
//   alt:    share of consecutive hops on alternating feet (skipping: 1)
//   travel: the pelvis' horizontal distance from the start to the end (m)
//   one:    the longest window with exactly one foot down (s)
//   sway:   the CoM's horizontal RMS about its mean in that window (cm; a held balance makes small corrections)
//   tier1:  the judge's hard checks (pass, else the failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import { COM_WEIGHTS } from '../src/humanoid/judge/beats.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { JOINTS, type HumanoidClip, type SequenceDecision } from '../src/humanoid/types.js';

export interface HopMetrics { durS: number; hops: number; air2: number; flight: number; clear: number; free: number; knee: number; rate: number; count: string; alt: number; travel: number; one: number; sway: number; tier1: string }

const DT = 10;
const DOWN = 0.025;
const NUM: Record<string, number> = { once: 1, one: 1, twice: 2, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const med = (a: number[]) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

export function namedCount(prompt: string): number | undefined {
  const m = prompt.toLowerCase().match(/\b(once|twice|one|two|three|four|five|six|seven|eight|nine|ten|\d+)(?: times?| hops?)\b/);
  if (!m) return undefined;
  return /^\d+$/.test(m[1]) ? Number(m[1]) : NUM[m[1]];
}

export function hopMetrics(clip: HumanoidClip, decision?: SequenceDecision): HopMetrics {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const P = f.pos;
    const sole = (side: 'l' | 'r') => Math.min(...[FOOT_HEEL, FOOT_TOE].map((v) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[`${side}_ankle`]).add(P[`${side}_ankle`]).y));
    const h = { l: sole('l'), r: sole('r') };
    const com = new Vector3();
    let w = 0;
    for (const j of JOINTS) { com.addScaledVector(P[j], COM_WEIGHTS[j]); w += COM_WEIGHTS[j]; }
    com.multiplyScalar(1 / w);
    const kneeAng = (side: 'l' | 'r') => {
      const a = P[`${side}_hip`].clone().sub(P[`${side}_knee`]).normalize(), b = P[`${side}_ankle`].clone().sub(P[`${side}_knee`]).normalize();
      return 180 - (Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) * 180) / Math.PI;
    };
    return { h, down: { l: h.l < DOWN, r: h.r < DOWN }, com, hips: P.hips.clone(), knee: { l: kneeAng('l'), r: kneeAng('r') } };
  });
  const code = (i: number) => (F[i].down.l && F[i].down.r ? 'b' : F[i].down.l ? 'l' : F[i].down.r ? 'r' : 'a');
  // runs of the contact code
  const runs: { c: string; i0: number; i1: number }[] = [];
  for (let i = 0; i < n; i++) { const c = code(i); if (runs.length && runs[runs.length - 1].c === c) runs[runs.length - 1].i1 = i; else runs.push({ c, i0: i, i1: i }); }
  // drop airborne flickers shorter than 40 ms (merge into the neighbours)
  const air = runs.filter((r, k) => r.c === 'a' && (r.i1 - r.i0 + 1) * DT >= 40 && k > 0 && k < runs.length - 1);
  const hops: { side: string; t0: number; t1: number; free: number; knee: number; clear: number }[] = [];
  let air2 = 0;
  for (const a of air) {
    const k = runs.indexOf(a);
    const before = runs[k - 1].c, after = runs[k + 1].c;
    if (after === 'b') air2++;
    if ((before === 'l' || before === 'r') && after === before) {
      const fs = before === 'l' ? 'r' : 'l';
      // the free foot over the stance before, the flight and the landing after
      const i0 = runs[k - 1].i0, i1 = runs[k + 1].i1;
      let fmax = 0; const kn: number[] = [];
      for (let i = i0; i <= i1; i++) { fmax = Math.max(fmax, F[i].h[fs]); kn.push(F[i].knee[fs]); }
      let cl = 0;
      for (let i = a.i0; i <= a.i1; i++) cl = Math.max(cl, F[i].h[before as 'l' | 'r']);
      hops.push({ side: before, t0: a.i0 * DT, t1: a.i1 * DT, free: fmax * 100, knee: med(kn), clear: cl * 100 });
    }
  }
  const flights = air.map((a) => (a.i1 - a.i0 + 1) * DT);
  const span = hops.length > 1 ? (hops[hops.length - 1].t1 - hops[0].t0) / 1000 : 0;
  const rate = hops.length > 1 ? (hops.length - 1) / span : 0;
  let alt = 0;
  for (let k = 1; k < hops.length; k++) if (hops[k].side !== hops[k - 1].side) alt++;
  const want = decision ? namedCount(decision.prompt) : undefined;
  const one = runs.filter((r) => r.c === 'l' || r.c === 'r').sort((a, b) => (b.i1 - b.i0) - (a.i1 - a.i0))[0];
  let sway = 0;
  if (one) {
    const pts = F.slice(one.i0, one.i1 + 1).map((f) => f.com);
    const m = pts.reduce((a, p) => a.add(p), new Vector3()).multiplyScalar(1 / pts.length);
    sway = Math.sqrt(pts.reduce((a, p) => a + (p.x - m.x) ** 2 + (p.z - m.z) ** 2, 0) / pts.length) * 100;
  }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return {
    durS: r2(clip.durationMs / 1000), hops: hops.length, air2, flight: med(flights), clear: Math.round(med(hops.map((h) => h.clear)) * 10) / 10, free: Math.round(med(hops.map((h) => h.free)) * 10) / 10, knee: Math.round(med(hops.map((h) => h.knee))),
    rate: r2(rate), count: want === undefined ? '-' : `${hops.length}/${want}`, alt: hops.length > 1 ? r2(alt / (hops.length - 1)) : 0,
    travel: r2(Math.hypot(F[n - 1].hips.x - F[0].hips.x, F[n - 1].hips.z - F[0].hips.z)), one: one ? r2(((one.i1 - one.i0 + 1) * DT) / 1000) : 0, sway: Math.round(sway * 10) / 10,
    tier1: fails.length ? fails.join('+') : 'pass',
  };
}

const isMain = process.argv[1]?.endsWith('hop-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a) => a.endsWith('.json') && a !== jsonOut);
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, HopMetrics> = {};
  const cols: (keyof HopMetrics)[] = ['durS', 'hops', 'air2', 'flight', 'clear', 'free', 'knee', 'rate', 'count', 'alt', 'travel', 'one', 'sway', 'tier1'];
  console.log(['run'.padEnd(46), ...cols.map((c) => String(c).padStart(7))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    const decision = run.decision;
    let clip = run.clip;
    if (compile) { clip = compile(decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = hopMetrics(clip, decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.padEnd(46), ...cols.map((c) => String(m[c]).padStart(7))].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
