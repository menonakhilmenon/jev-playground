// Floor exercise / weight-lifting metrics (docs/gym.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/gym-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir> (a quick check of the same decisions; the after numbers are fresh UI runs).
// Measured from the sampled pose only (10 ms samples), so the before runs (no staging) are measured the same way:
//   plank:  time (s) in a plank: the trunk (hips -> neck) within 35 deg of horizontal, face down, the hips under 0.6 m,
//           both palms or both forearms on the floor and the toes / knees on it
//   angle:  median body-line angle over the floor in the plank (deg; shoulders -> ankles, or -> knees on the knees)
//   line:   median deviation of the body from a straight line in the plank (deg; 180 - the neck-hips-ankle angle)
//   chest:  median over the reps of the trunk's lowest surface point over the floor at the rep's bottom (cm; push-ups),
//           else the clip's lowest
//   flare:  push-ups: the elbows' flare at the bottom, the upper arm seen from above (deg; 0 = along the body toward
//           the feet, 90 = straight out to the side)
//   reps:   counted repetitions: push-ups = plank dips of the shoulders >= 12 cm; sit-ups / crunches = the trunk curling
//           up >= 25 deg (crunch 15) from lying (< 12 deg); curls = elbow flexions from < 50 to > 110 deg (either arm); press = the
//           wrists from under the head's top to >= 12 cm over it; deadlift = the hands from < 0.4 m to > 0.62 m;
//           squat = the hips from over 0.85 m to under 0.72 m and back; bench = the bar from the chest up >= 25 cm
//           over its lowest and back while lying; burpees = jumps (both soles >= 3 cm up) after a plank; a rep counts once it is back down (a last rise
//           that stays up - standing up after the set - is not one)
//   count:  reps / the count the prompt names ("-" when none)
//   curl:   sit-ups / crunches: the median over the reps of the trunk's peak elevation over the floor (deg, hips -> neck)
//   elbow:  curls: the elbow flexion range (deg, min-max over both arms)
//   bar:    the grip midpoint's horizontal spread while the hands are 0.3-0.7 m up (cm; a vertical bar path ~0), while a
//           barbell is in the hands when there is one
//   held:   the share of the clip a dumbbell / barbell is in the hands (clip.held), "-" none; barbell: the grip width's
//           drift (cm; a rigid bar keeps it)
//   tier1:  the judge's hard checks (pass, else the failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import { surfaceClearance } from '../src/humanoid/fall.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface GymMetrics { durS: number; plank: number; angle: number; line: number; chest: number; flare: number; reps: number; count: string; curl: number; elbow: string; bar: number; held: string; tier1: string }

const DT = 10;
const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20 };
const med = (a: number[]) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const DEGF = 180 / Math.PI;
const ang = (a: Vector3, b: Vector3, c: Vector3) => a.clone().sub(b).angleTo(c.clone().sub(b)) * DEGF;

export function namedGymCount(prompt: string): number | undefined {
  const m = prompt.toLowerCase().match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty)\s+(?:\w+\s+)?(?:push[- ]?ups?|sit[- ]?ups?|crunches|burpees?|curls?|deadlifts?|presses|squats|reps)\b/);
  if (!m) return undefined;
  return /^\d+$/.test(m[1]) ? Number(m[1]) : NUM[m[1]];
}
type Kind = 'push' | 'sit' | 'crunch' | 'plank' | 'burpee' | 'curl' | 'press' | 'dead' | 'squat' | 'bench' | 'lift' | 'other';
function kindOf(prompt: string): Kind {
  const p = prompt.toLowerCase();
  if (/burpee/.test(p)) return 'burpee';
  if (/push[- ]?ups?|press[- ]ups?/.test(p)) return 'push';
  if (/sit[- ]?ups?/.test(p)) return 'sit';
  if (/crunch/.test(p)) return 'crunch';
  if (/plank/.test(p)) return 'plank';
  if (/curl/.test(p)) return 'curl';
  if (/dead ?lift/.test(p)) return 'dead';
  if (/bench/.test(p)) return 'bench';
  if (/squat/.test(p)) return 'squat';
  if (/press/.test(p)) return 'press';
  if (/lift|weight/.test(p)) return 'lift';
  return 'other';
}
/**
 * Counts swings of a signal from below lo up above hi: 'full' = only once it is back below lo (a last rise that stays up
 * - standing up after the set - is not one), 'rise' = at the rise (a sit-up set ends sitting up). A start above hi is
 * not one; NaN samples (not in the position) are skipped.
 */
function cycles(xs: number[], lo: number, hi: number, mode: 'full' | 'rise' = 'full'): number[] {
  const out: number[] = [];
  let armed = false, up = -1;
  xs.forEach((x, i) => {
    if (Number.isNaN(x)) return;
    if (x < lo) { if (up >= 0 && mode === 'full') out.push(up); up = -1; armed = true; }
    else if (armed && x > hi && up < 0) { up = i; armed = false; if (mode === 'rise') out.push(i); }
  });
  return out;
}

export function gymMetrics(clip: HumanoidClip, decision?: SequenceDecision): GymMetrics {
  const prompt = decision?.prompt ?? clip.prompt ?? '';
  const kind = kindOf(prompt);
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const P = f.pos;
    const pt = (j: keyof typeof P, v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[j]).add(P[j]);
    const sole = (side: 'l' | 'r') => Math.min(pt(`${side}_ankle`, FOOT_HEEL).y, pt(`${side}_ankle`, FOOT_TOE).y);
    const palm = (side: 'l' | 'r') => pt(`${side}_wrist`, [0, -0.06, 0.005]);
    const grip = (side: 'l' | 'r') => { const nn = new Vector3(side === 'l' ? -1 : 1, 0, 0).applyQuaternion(f.rot[`${side}_wrist`]); return pt(`${side}_wrist`, [0, -0.075, 0.005]).addScaledVector(nn, 0.025); };
    const trunk = P.neck.clone().sub(P.hips);
    const elev = Math.atan2(trunk.y, Math.hypot(trunk.x, trunk.z)) * DEGF;
    // face down: the chest's forward axis points at the floor
    const fwd = new Vector3(0, 0, 1).applyQuaternion(f.rot.chest);
    const sc = surfaceClearance(f);
    const elbow = (side: 'l' | 'r') => 180 - ang(P[`${side}_shoulder`], P[`${side}_elbow`], P[`${side}_wrist`]);
    return { P, sole: { l: sole('l'), r: sole('r') }, palm: { l: palm('l'), r: palm('r') }, grip: { l: grip('l'), r: grip('r') }, elev, down: fwd.y < -0.5, by: sc.by, elbow: { l: elbow('l'), r: elbow('r') } };
  });
  // the plank frames
  const isPlank = (x: (typeof F)[number]) => {
    if (!(x.down && Math.abs(x.elev) < 35 && x.P.hips.y < 0.6)) return false;
    const palms = x.palm.l.y < 0.06 && x.palm.r.y < 0.06;
    const fore = x.P.l_elbow.y < 0.09 && x.P.r_elbow.y < 0.09;
    const toes = x.sole.l < 0.04 && x.sole.r < 0.04, knees = x.P.l_knee.y < 0.1 && x.P.r_knee.y < 0.1;
    return (palms || fore) && (toes || knees);
  };
  const pl = F.map(isPlank);
  const plankF = F.filter((_, i) => pl[i]);
  const onKnees = (x: (typeof F)[number]) => x.P.l_knee.y < 0.1 && x.P.r_knee.y < 0.1;
  const angle = med(plankF.map((x) => { const sh = x.P.l_shoulder.clone().add(x.P.r_shoulder).multiplyScalar(0.5); const end = onKnees(x) ? x.P.l_knee.clone().add(x.P.r_knee).multiplyScalar(0.5) : x.P.l_ankle.clone().add(x.P.r_ankle).multiplyScalar(0.5); const d = sh.sub(end); return Math.atan2(d.y, Math.hypot(d.x, d.z)) * DEGF; }));
  const line = med(plankF.map((x) => { const end = onKnees(x) ? x.P.l_knee.clone().add(x.P.r_knee).multiplyScalar(0.5) : x.P.l_ankle.clone().add(x.P.r_ankle).multiplyScalar(0.5); return 180 - ang(x.P.neck, x.P.hips, end); }));
  // reps
  let reps = 0, flare = 0;
  let chest = Math.min(...F.map((x) => x.by.trunk));
  const shY = F.map((x, i) => (pl[i] ? (x.P.l_shoulder.y + x.P.r_shoulder.y) / 2 : NaN));
  if (kind === 'push' || kind === 'burpee') {
    // dips of the shoulders in the plank: from a local top down >= 12 cm and back
    const bottoms: number[] = [];
    let top = -Infinity, low = Infinity, li = -1, goingDown = true;
    shY.forEach((y, i) => {
      if (Number.isNaN(y)) { top = -Infinity; low = Infinity; goingDown = true; return; }
      if (goingDown) { if (y > top) top = y; if (y < low) { low = y; li = i; } if (top - low >= 0.12 && y > low + 0.06) { bottoms.push(li); goingDown = false; top = y; } }
      else { if (y > top) top = y; if (top - y > 0.04) { goingDown = true; low = y; li = i; } }
    });
    if (kind === 'push') {
      reps = bottoms.length;
      if (bottoms.length) chest = med(bottoms.map((i) => Math.min(...F.slice(Math.max(0, i - 15), i + 15).map((x) => x.by.trunk))));
      // the elbows' flare at the bottom: the upper arm seen from above, from the body's axis toward the feet (0) to straight out (90)
      flare = med(bottoms.flatMap((i) => (['l', 'r'] as const).map((sd) => {
        const P = F[i].P;
        const ax = P.hips.clone().sub(P.neck).setY(0).normalize();
        const ua = P[`${sd}_elbow`].clone().sub(P[`${sd}_shoulder`]).setY(0);
        const back = ua.dot(ax), lat = ua.clone().addScaledVector(ax, -back).length();
        return Math.atan2(lat, back) * DEGF;
      })));
    }
    else {
      // burpees: jumps (both soles >= 3 cm up for >= 60 ms) after plank frames
      let sawPlank = false, air = 0;
      F.forEach((x, i) => {
        if (pl[i]) sawPlank = true;
        const up = x.sole.l > 0.03 && x.sole.r > 0.03 && x.P.hips.y > 0.8;
        air = up ? air + 1 : 0;
        if (air === 6 && sawPlank) { reps++; sawPlank = false; }
      });
      if (bottoms.length) chest = med(bottoms.map((i) => Math.min(...F.slice(Math.max(0, i - 15), i + 15).map((x) => x.by.trunk))));
    }
  } else if (kind === 'sit' || kind === 'crunch') {
    // the trunk elevation while lying (the hips low)
    const e = F.map((x) => (x.P.hips.y < 0.3 ? x.elev : NaN));
    reps = cycles(e, 12, kind === 'crunch' ? 15 : 25, 'rise').length;
  } else if (kind === 'curl' || kind === 'lift') {
    // either arm (alternating curls count each arm's; both together count once); a press's rack (the elbows bent with the
    // hands at the shoulders) is not a curl: the wrists stay under the shoulders
    const fl = F.map((x) => Math.max(x.P.l_wrist.y < x.P.l_shoulder.y + 0.02 ? x.elbow.l : 0, x.P.r_wrist.y < x.P.r_shoulder.y + 0.02 ? x.elbow.r : 0));
    reps = cycles(fl, 50, 110).length;
  }
  if (kind === 'press' || kind === 'lift') {
    const w = F.map((x) => Math.min(x.P.l_wrist.y, x.P.r_wrist.y) - (x.P.head.y + 0.2));
    reps += cycles(w, -0.02, 0.12).length;
  }
  if (kind === 'dead') reps = cycles(F.map((x) => (x.grip.l.y + x.grip.r.y) / 2), 0.4, 0.62).length;
  if (kind === 'squat') reps = cycles(F.map((x) => -x.P.hips.y), -0.85, -0.72).length;
  if (kind === 'bench') {
    // the bar down to the chest and pressed up: the grip's height over its lowest while lying
    const y = F.map((x) => (x.P.hips.y < 0.75 && x.P.neck.y < 0.75 ? (x.grip.l.y + x.grip.r.y) / 2 : NaN));
    const lo = Math.min(...y.filter((v) => !Number.isNaN(v)));
    reps = cycles(y.map((v) => v - lo), 0.08, 0.25).length;
  }
  if (kind === 'plank') reps = plankF.length ? 1 : 0;
  const want = namedGymCount(prompt);
  // sit-ups: the median over the reps of the trunk's peak elevation (deg over the floor)
  const lyingE = F.map((x) => (x.P.hips.y < 0.3 ? x.elev : NaN));
  const rises = kind === 'sit' || kind === 'crunch' ? cycles(lyingE, 12, kind === 'crunch' ? 15 : 25, 'rise') : [];
  const curl = rises.length ? Math.round(med(rises.map((i) => Math.max(...lyingE.slice(i, i + 120).filter((x) => !Number.isNaN(x)))))) : 0;
  const el = F.flatMap((x) => [x.elbow.l, x.elbow.r]);
  const held0 = ((clip as { held?: { kind: string; t0: number; t1: number }[] }).held ?? []).find((h) => h.kind === 'barbell');
  const inHand = (i: number) => !held0 || (i * DT >= held0.t0 && (held0.t1 < 0 || i * DT <= held0.t1));
  const lifting = F.filter((x, i) => { const y = (x.grip.l.y + x.grip.r.y) / 2; return inHand(i) && y > 0.3 && y < 0.7; }).map((x) => x.grip.l.clone().add(x.grip.r).multiplyScalar(0.5));
  const spread = lifting.length ? Math.max(Math.max(...lifting.map((p) => p.z)) - Math.min(...lifting.map((p) => p.z)), Math.max(...lifting.map((p) => p.x)) - Math.min(...lifting.map((p) => p.x))) : 0;
  const held = ((clip as { held?: { kind: string; t0: number; t1: number }[] }).held ?? []).filter((h) => h.kind === 'dumbbell' || h.kind === 'barbell');
  let heldS = '-';
  if (held.length) {
    const share = Math.max(...held.map((h) => ((h.t1 < 0 ? clip.durationMs : h.t1) - Math.max(0, h.t0)) / clip.durationMs));
    const bar = held.find((h) => h.kind === 'barbell');
    let drift = '';
    if (bar) {
      const ws = F.filter((_, i) => i * DT >= bar.t0 && (bar.t1 < 0 || i * DT <= bar.t1)).map((x) => x.grip.l.distanceTo(x.grip.r));
      drift = ws.length ? `/${((Math.max(...ws) - Math.min(...ws)) * 100).toFixed(1)}` : '';
    }
    heldS = `${Math.round(share * 100)}%${drift}`;
  }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return {
    durS: Math.round(clip.durationMs / 100) / 10, plank: Math.round((plankF.length * DT) / 100) / 10, angle: r1(angle), line: r1(line), chest: r1(chest * 100), flare: Math.round(flare), reps,
    count: want === undefined ? '-' : `${reps}/${want}`, curl, elbow: `${Math.round(Math.min(...el))}-${Math.round(Math.max(...el))}`, bar: r1(spread * 100), held: heldS,
    tier1: fails.length ? fails.join('+') : 'pass',
  };
}

const isMain = process.argv[1]?.endsWith('gym-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a) => a.endsWith('.json') && a !== jsonOut);
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, GymMetrics> = {};
  const cols: (keyof GymMetrics)[] = ['durS', 'plank', 'angle', 'line', 'chest', 'flare', 'reps', 'count', 'curl', 'elbow', 'bar', 'held', 'tier1'];
  console.log(['run'.padEnd(34), ...cols.map((c) => String(c).padStart(7))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    const decision = run.decision;
    let clip = run.clip;
    if (compile) { clip = compile(decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = gymMetrics(clip, decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.padEnd(34), ...cols.map((c) => String(m[c]).padStart(7))].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
